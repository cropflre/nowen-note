import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

const workers = {
  doubao: { port: 37922, uid: 1000, entry: "/home/node/cli/node_modules/.bin/doubao" },
  workbuddy: { port: 37921, uid: 1001, entry: "/opt/nowen-ai/workbuddy/opt/workbuddy-cli/bin/codebuddy" },
};
type Provider = keyof typeof workers;
const connections = new Map<Provider, { url: string; token: string }>();

// Prefer the private in-process configuration over stale sidecar settings.
// Never export tokens to the web process environment or pass them in argv.
export function embeddedRunner(provider: Provider) {
  return connections.get(provider);
}

function privateAppDirectory() {
  const app = statSync("/app", { throwIfNoEntry: false });
  return app?.uid === 0 && (app.mode & 0o077) === 0 &&
    [process.env.DB_PATH, process.env.NOWEN_DATA_DIR, process.env.BACKUP_DIR]
      .every(path => !path || resolve(path).startsWith("/app/"));
}

export function startEmbeddedAI() {
  const stops: Array<() => void> = [];
  for (const provider of Object.keys(workers) as Provider[]) {
    const name = provider.toUpperCase();
    if (process.env["NOWEN_EMBED_" + name] !== "1") continue;
    const root = "/opt/nowen-ai/" + provider;
    const { port, uid, entry } = workers[provider];
    const prefix = "NOWEN_" + name + "_RUNNER_";
    if (process.platform !== "linux" || process.getuid?.() !== 0 || !existsSync(root + "/worker.cjs") ||
        !existsSync(entry) || !privateAppDirectory()) {
      console.warn("[ai] %s requires the single-container AI image, CLI and a private /app", provider);
      continue;
    }
    let child: ChildProcess | undefined;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    let failures = 0;
    const start = () => {
      const started = Date.now();
      const token = randomBytes(32).toString("hex");
      const retry = () => {
        connections.delete(provider);
        if (stopped) return;
        if (Date.now() - started > 60000) failures = 0;
        const delay = Math.min(60000, 1000 * 2 ** Math.min(6, failures++));
        console.warn("[ai] %s worker unavailable, retrying in %d ms", provider, delay);
        timer = setTimeout(start, delay).unref();
      };
      try {
        child = spawn("/opt/nowen-ai/bin/setpriv", [
          "--reuid=" + uid, "--regid=" + uid, "--clear-groups",
          "--no-new-privs", "/opt/nowen-ai/bin/node", root + "/worker.cjs",
        ], {
          cwd: root + "/profile", stdio: "ignore", shell: false,
          env: {
            HOME: root + "/profile", PATH: "/opt/nowen-ai/bin:/usr/bin:/bin", LANG: "C.UTF-8",
            [prefix + "PROFILE"]: root + "/profile", [prefix + "HOST"]: "127.0.0.1",
            [prefix + "PORT"]: String(port), [prefix + "TOKEN"]: token,
            ["NOWEN_" + name + "_CLI_ENTRY"]: entry,
            ...(provider === "doubao" ? { NOWEN_DOUBAO_ISOLATED: "1", NOWEN_DOUBAO_NPM: "1" } : {}),
          },
        });
        child.once("error", () => { /* close handles failed spawn as well */ });
        child.once("close", retry);
        connections.set(provider, { url: "http://127.0.0.1:" + port, token });
      } catch { retry(); }
    };
    stops.push(() => {
      stopped = true;
      clearTimeout(timer);
      connections.delete(provider);
      child?.kill("SIGTERM");
    });
    start();
  }
  return () => { for (const stop of stops) stop(); };
}
