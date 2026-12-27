// 性能基线的共用部分：隔离的数据目录、启动生产后端、统计分位数、记录环境。
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const here = path.dirname(fileURLToPath(import.meta.url));

/** `--name value` 与 `--flag` 两种写法。 */
export function options(defaults) {
  const values = { ...defaults };
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index].replace(/^--/, "");
    if (!(name in defaults)) throw new Error(`未知参数 ${args[index]}，可用：${Object.keys(defaults).join(" ")}`);
    values[name] = typeof defaults[name] === "boolean" ? true : args[index += 1];
  }
  return values;
}

/** 固定种子的随机数：每次生成的库逐字相同。 */
export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function stats(samples, digits = 1) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (ratio) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
  const round = (value) => Number(value.toFixed(digits));
  if (!sorted.length) return { n: 0 };
  return { n: sorted.length, p50: round(at(0.5)), p95: round(at(0.95)), p99: round(at(0.99)), max: round(sorted.at(-1)) };
}

export function environment(root) {
  const run = (command, args, cwd) => { try { return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
  return {
    measuredAt: new Date().toISOString(),
    commit: process.env.NOWEN_PERF_COMMIT || run("git", ["rev-parse", "HEAD"], root),
    dirty: process.env.NOWEN_PERF_COMMIT ? false : Boolean(run("git", ["status", "--porcelain", "--", "backend/src", "frontend/src"], root)),
    version: JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version,
    node: process.version, os: `${os.type()} ${os.release()} ${os.arch()}`,
    cpu: os.cpus()[0]?.model, cores: os.cpus().length, memoryGB: Math.round(os.totalmem() / 2 ** 30),
    load: os.loadavg().map((value) => Number(value.toFixed(2))),
  };
}

export const freePort = () => new Promise((resolve) => {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

/** 复制一份已生成的库再测，原件不变。APFS、Btrfs 等文件系统上是写时复制，几乎不占时间和空间。 */
export function cloneLibrary(source) {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-perf-"));
  fs.cpSync(source, target, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  return target;
}

/** 用生产构建启动后端，只监听本机。probe() 取事件循环延迟、CPU 和内存。 */
export async function startServer({ root, data, wrapper = [], nodeArgs = [], env = {} }) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const command = [...wrapper, process.execPath, ...nodeArgs, "--import", pathToFileURL(path.join(here, "server-probe.mjs")).href, path.join(root, "backend/dist/index.js")];
  const started = performance.now();
  const child = spawn(command[0], command.slice(1), {
    cwd: data,
    env: {
      PATH: process.env.PATH, HOME: data, TMPDIR: process.env.TMPDIR, TZ: "Asia/Shanghai", LANG: "zh_CN.UTF-8",
      ...(process.env.ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE } : {}),
      NODE_ENV: "production", PORT: String(port), DB_PATH: path.join(data, "nowen-note.db"), FRONTEND_DIST: path.join(root, "frontend/dist"),
      JWT_SECRET: "performance-baseline-only-secret-0123456789", DISABLE_MDNS: "1", BACKUP_AUTO_ENABLED: "false", CALENDAR_EXPORT_TIMER_DISABLED: "1", ...env,
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { log = (log + chunk).slice(-20_000); });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  for (;;) {
    if (child.exitCode !== null) throw new Error(`后端没有启动：\n${log}`);
    if (await fetch(`${url}/api/health`).then((response) => response.ok, () => false)) break;
    if (performance.now() - started > 300_000) { child.kill("SIGKILL"); throw new Error(`后端启动超时：\n${log}`); }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return {
    url, startupMs: Math.round(performance.now() - started), log: () => log,
    probe: () => new Promise((resolve) => { child.once("message", resolve); child.send("probe"); }),
    async stop() {
      child.kill();
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await exited; clearTimeout(timer);
    },
  };
}

/** 合成账号登录，返回带令牌的请求函数。 */
export async function signIn(url, account) {
  const response = await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(account) });
  if (!response.ok) throw new Error(`登录失败：${response.status}`);
  const session = await response.json();
  const call = async (route, { method = "GET", body, headers } = {}) => {
    const answer = await fetch(`${url}/api${route}`, {
      method, headers: { authorization: `Bearer ${session.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await answer.text();
    if (!answer.ok) throw new Error(`${method} ${route.split("?")[0]} → ${answer.status} ${text.slice(0, 160)}`);
    return { data: JSON.parse(text), bytes: Buffer.byteLength(text) };
  };
  return { session, call };
}
