import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
const docker = (...args) => execFileSync("docker", args, {
  cwd, encoding: "utf8", timeout: 65000,
  env: { ...process.env, WORKBUDDY_CLI_DIR: "/example/linux-bundle" },
}).trim();

test("AI overlays only extend the Nowen service and never publish worker ports", {
  skip: spawnSync("docker", ["compose", "version"]).status !== 0,
}, () => {
  for (const providers of [["doubao"], ["workbuddy"], ["doubao", "workbuddy"]]) {
    const files = ["docker-compose.yml", ...providers.map(name => "docker-compose." + name + ".yml")];
    const result = JSON.parse(docker("compose", ...files.flatMap(file => ["-f", file]), "config", "--format", "json"));
    assert.deepEqual(Object.keys(result.services), ["nowen-note"]);
    const app = result.services["nowen-note"];
    assert.equal(app.build.target, "ai");
    assert.deepEqual(app.ports.map(port => port.target), [3001]);
    assert.ok(app.volumes.some(v => v.target === "/app/data"));
    for (const name of providers) {
      assert.equal(app.environment["NOWEN_EMBED_" + name.toUpperCase()], "1");
      assert.equal(app.build.args["WITH_" + name.toUpperCase()], "1");
      assert.ok(app.volumes.some(v => v.target === "/opt/nowen-ai/" + name + "/profile"));
    }
  }
});

// Optional read-only fixture for images built with both providers.
function fakeWorkBuddy() {
  const dir = mkdtempSync(join(tmpdir(), "nowen-wb-fixture-"));
  chmodSync(dir, 0o755);
  for (const child of ["bin", "dist"]) mkdirSync(join(dir, child));
  writeFileSync(join(dir, "dist/codebuddy-lite-wb.mjs"), "");
  writeFileSync(join(dir, "bin/codebuddy"), `
    const fs = require("node:fs"), http = require("node:http");
    if (process.getuid() !== 1001 || process.env.JWT_SECRET || process.env.NOWEN_WORKBUDDY_RUNNER_TOKEN ||
        fs.existsSync("/app/data") || fs.existsSync("/opt/nowen-ai/doubao/profile/.local")) process.exit(1);
    const file = process.env.CODEBUDDY_CONFIG_DIR + "/mock-session";
    http.createServer((req, res) => {
      if (req.headers.authorization !== "Bearer " + process.env.CODEBUDDY_GATEWAY_PASSWORD) return res.writeHead(403).end();
      let data;
      if (req.url === "/api/v1/health") data = { pid: process.pid };
      if (req.url === "/api/v1/auth/account/status") data = { authenticated: fs.existsSync(file) };
      if (req.url === "/api/v1/auth/account/login" && req.method === "POST") {
        fs.writeFileSync(file, "mock");
        data = { success: true, authUrl: "https://www.workbuddy.cn/login?state=mock" };
      }
      res.end(JSON.stringify({data}));
    }).listen(Number(process.argv[process.argv.indexOf("--port")+1]), "127.0.0.1");
  `, { mode: 0o755 });
  return dir;
}

// Uses a throwaway container with no issued API keys or personal notes.
const image = process.env.NOWEN_TEST_AI_IMAGE;
test("one container serves the web account API while Doubao cannot open the note database", {
  skip: !image, timeout: 180000,
}, async t => {
  const fixture = process.env.NOWEN_TEST_WORKBUDDY === "1" && fakeWorkBuddy();
  if (fixture) t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const id = docker("run", "-d", "--rm", "--network", "none", "--name", "nowen-ai-test-" + randomUUID(),
    "-e", "NOWEN_EMBED_DOUBAO=1", "-e", "DISABLE_MDNS=1", "-e", "DB_PATH=/app/data/nowen-note.db",
    ...(fixture ? ["-v", fixture + ":/opt/nowen-ai/workbuddy/opt/workbuddy-cli:ro", "-v", "/opt/nowen-ai/workbuddy/profile"] : []),
    "-v", "/opt/nowen-ai/doubao/profile", image);
  try {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (docker("inspect", "--format", "{{.State.Health.Status}}", id) === "healthy") break;
      await delay(1000);
    }
    assert.equal(docker("inspect", "--format", "{{.State.Health.Status}}", id), "healthy");
    const run = (script, uid = "0") => docker("exec", "-w", "/", "-u", uid, id, "node", "-e", script);
    run(`
      const assert = require("node:assert/strict"), fs = require("node:fs");
      assert.equal(process.getuid(), 1000);
      for (const path of ["/app/data/nowen-note.db", "/app/data/.jwt_secret", "/app/backend"]) {
        assert.throws(() => fs.statSync(path), { code: "EACCES" });
      }
      fs.accessSync("/opt/nowen-ai/doubao/profile", fs.constants.W_OK);
    `, "1000:1000");
    run(`
      const assert = require("node:assert/strict");
      (async () => {
        const url = "http://127.0.0.1:3001/api/";
        assert.equal((await fetch("http://127.0.0.1:37922/health")).status, 401);
        const address = url + "ai/doubao-account";
        assert.equal((await fetch(address)).status, 401);
        const login = await fetch(url + "auth/register", {
          method:"POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({username:"checkuser",password:"Nowen9!" + crypto.randomUUID()})
        });
        assert.equal(login.status,201);
        const { token } = await login.json();
        const res = await fetch(address,{ headers:{Authorization:"Bearer "+token} });
        assert.equal(res.status,200);
        const status = await res.json();
        assert.equal(status.available,true);
        assert.equal(status.state,"signedOut");
        assert.equal(status.enabled,false);

        if (${Boolean(fixture)}) {
          const wb = url + "ai/workbuddy-account";
          const headers = { Authorization: "Bearer " + token, "Content-Type":"application/json" };
          const state = async () => (await fetch(wb, {headers})).json();
          assert.equal((await state()).state, "signedOut");
          const auth = await (await fetch(wb + "/login",{method:"POST",headers,body:"{}"})).json();
          assert.equal(auth.authUrl, "https://www.workbuddy.cn/login?state=mock");
          for (let i=0;i<15 && (await state()).state==="pending";i++) {
            await new Promise(r => setTimeout(r,250));
          }
          assert.equal((await state()).state, "signedIn");
        }

        // Kill only the worker in this throwaway container. The main process
        // must renew its private token and serve the same user after restart.
        const fs = require("node:fs");
        const worker = fs.readdirSync("/proc").find(pid => {
          if (!/^\\d+$/.test(pid)) return false;
          try {
            const path = "/proc/" + pid;
            return fs.statSync(path).uid === 1000 &&
              fs.readFileSync(path + "/cmdline","utf8").split("\\0")[1] === "/opt/nowen-ai/doubao/worker.cjs";
          } catch { return false; }
        });
        assert.ok(worker);
        process.kill(Number(worker),"SIGKILL");
        for (let i=0;i<25;i++) {
          await new Promise(r => setTimeout(r,400));
          const current = await fetch(address,{ headers:{Authorization:"Bearer "+token} });
          if ((await current.json()).available) return;
        }
        assert.fail("worker did not recover");
      })();
    `);
    assert.equal(docker("exec", "-w", "/", "-u", "1000:1000", id, "/opt/nowen-ai/bin/node", "-e", `
      const r = require("node:child_process").spawnSync("/home/node/cli/node_modules/.bin/doubao",
        ["auth","status","--verify"],{encoding:"utf8",timeout:20000,
          env:{HOME:"/opt/nowen-ai/doubao/profile", XDG_DATA_HOME:"/opt/nowen-ai/doubao/profile/.local/share",PATH:"/opt/nowen-ai/bin:/usr/bin:/bin"}});
      console.log(r.status === 4 || /login_required/.test(r.stdout + r.stderr));
    `), "true");
  } finally { docker("rm", "-f", id); }
});
