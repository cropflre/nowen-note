import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import bcrypt from "bcryptjs";
import Database from "better-sqlite3";

/**
 * 桌面能力边界用例共用的进程级环境：真实生产入口 + 临时数据库 + 合成账号 + 只在本机监听的替身 NAS。
 * 不访问任何外部地址，也不读取真实用户数据。
 */

/** 桌面外壳启动内嵌后端时传入的本机密钥；服务器部署没有它。 */
export const DESKTOP_SECRET = "desktop-boundary-fixture-secret";
export const PASSWORD = "fixture-password";

export interface HttpResult { status: number; body: any }

export interface TestBackend {
  origin: string;
  port: number;
  directory: string;
  output(): string;
  database(): Database.Database;
  call(method: string, url: string, headers?: Record<string, string>, body?: unknown): Promise<HttpResult>;
  login(username: string, password?: string): Promise<Record<string, string>>;
  upload(headers: Record<string, string>, noteId: string, name: string, bytes: Uint8Array): Promise<string>;
  download(headers: Record<string, string>, attachmentId: string): Promise<Buffer | null>;
  stop(): Promise<void>;
}

export async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * 启动真实生产入口。
 *
 * 服务器模式也设置 ELECTRON_USER_DATA：部分部署脚本把它当数据目录用，
 * 只有桌面外壳传入的本机密钥才能说明这是桌面内嵌后端。
 */
export async function startBackend(options: {
  directory: string;
  desktop?: boolean;
  /** 断网恢复要在原端口重新启动。 */
  port?: number;
  env?: Record<string, string>;
}): Promise<TestBackend> {
  const { directory } = options;
  const port = options.port ?? await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "test",
    PORT: String(port),
    DB_PATH: path.join(directory, "test.db"),
    ELECTRON_USER_DATA: directory,
    JWT_SECRET: `boundary-fixture-secret-${path.basename(directory)}`,
    DISABLE_MDNS: "1",
    ...options.env,
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.ELECTRON_LOCAL_ACCOUNT_SECRET;
  if (options.desktop) env.ELECTRON_LOCAL_ACCOUNT_SECRET = DESKTOP_SECRET;

  let output = "";
  const child: ChildProcess = spawn(
    process.execPath,
    ["--import", "tsx", path.resolve(__dirname, "../../src/index.hardened.ts")],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout!.on("data", (chunk) => { output += chunk; });
  child.stderr!.on("data", (chunk) => { output += chunk; });
  const deadline = Date.now() + 40_000;
  while (!(await fetch(`${origin}/api/health`).then((response) => response.ok, () => false))) {
    assert.ok(Date.now() < deadline && child.exitCode === null, output.slice(-3000));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const opened: Database.Database[] = [];
  const backend: TestBackend = {
    origin,
    port,
    directory,
    output: () => output,
    database: () => {
      const db = new Database(path.join(directory, "test.db"));
      db.pragma("busy_timeout = 5000");
      opened.push(db);
      return db;
    },
    call: async (method, url, headers = {}, body) => {
      const response = await fetch(origin + url, {
        method,
        // 服务端 5 秒就关掉空闲连接，机器忙时复用它会偶发 fetch failed。
        headers: { Connection: "close", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let parsed: unknown = text;
      try { parsed = JSON.parse(text); } catch { /* 非 JSON 响应保留原文 */ }
      return { status: response.status, body: parsed };
    },
    login: async (username, password = PASSWORD) => {
      const { status, body } = await backend.call("POST", "/api/auth/login", {}, { username, password });
      assert.equal(status, 200, JSON.stringify(body));
      return { Authorization: `Bearer ${body.token}` };
    },
    upload: async (headers, noteId, name, bytes) => {
      const form = new FormData();
      form.set("noteId", noteId);
      form.set("file", new File([bytes], name, { type: "application/octet-stream" }));
      const response = await fetch(`${origin}/api/attachments`, { method: "POST", headers, body: form });
      const text = await response.text();
      assert.equal(response.status, 201, text);
      return JSON.parse(text).id;
    },
    download: async (headers, attachmentId) => {
      const response = await fetch(`${origin}/api/attachments/${attachmentId}`, { headers });
      const bytes = Buffer.from(await response.arrayBuffer());
      return response.ok ? bytes : null;
    },
    stop: async () => {
      for (const db of opened.splice(0)) db.close();
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    },
  };
  return backend;
}

/** 直接写入合成账号；密码统一为 PASSWORD，登录走真实接口。 */
export function addUsers(
  db: Database.Database,
  users: Array<{ id: string; role?: string; disabled?: boolean }>,
): void {
  const passwordHash = bcrypt.hashSync(PASSWORD, 4);
  const insert = db.prepare(`
    INSERT INTO users (id, username, passwordHash, role, isDisabled, mustChangePassword)
    VALUES (?, ?, ?, ?, ?, 0)
  `);
  for (const user of users) insert.run(user.id, user.id, passwordHash, user.role ?? "user", user.disabled ? 1 : 0);
}

/** 以桌面外壳的方式取得托管账号：首次启动由外壳凭本机密钥创建。 */
export async function desktopAccount(backend: TestBackend): Promise<{ id: string; headers: Record<string, string> }> {
  const { status, body } = await backend.call("POST", "/api/auth/desktop/bootstrap-local", {
    "X-Nowen-Desktop-Secret": DESKTOP_SECRET, "X-Nowen-Desktop-Allow-Create": "1",
  }, {});
  assert.equal(status, 200, JSON.stringify(body));
  return { id: body.user.id, headers: { Authorization: `Bearer ${body.token}` } };
}

export interface FakeNas {
  origin: string;
  requests: Array<{ method: string; url: string; authorization: string | null; body: string }>;
  close(): Promise<void>;
}

/** 替身远端服务器：记录收到的每一个请求；任何出站都会留下记录。 */
export async function startFakeNas(
  handler?: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => boolean | void,
): Promise<FakeNas> {
  const requests: FakeNas["requests"] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({
      method: req.method ?? "", url: req.url ?? "", authorization: req.headers.authorization ?? null, body,
    });
    if (handler?.(req, res, body)) return;
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const route = (req.url ?? "").split("?")[0];
    if (route === "/api/auth/login") {
      return reply(200, { token: "nas-token", refreshToken: "nas-refresh", user: { id: "nas-user", username: "nas" } });
    }
    if (route === "/api/me") return reply(200, { id: "nas-user", username: "nas" });
    if (route === "/api/sync/v2/scopes") {
      return reply(200, {
        items: [{
          scopeKey: "personal", workspaceId: null, workspaceName: null, role: null,
          canWrite: true, accessFingerprint: "nas-fingerprint",
        }],
      });
    }
    return reply(404, { error: "not found" });
  });
  server.on("upgrade", (req, socket) => {
    requests.push({ method: "UPGRADE", url: (req.url ?? "").split("?")[0], authorization: null, body: "" });
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

/** 桌面同步引擎使用的全部表；服务端 Sync V2 的 Change Feed 与会话表（sync_changes_v2、sync_v2_*）不在此列。 */
export function syncTables(db: Database.Database): Record<string, unknown[]> {
  const tables = db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table'
      AND (name GLOB 'sync_*' OR name GLOB '*attachment_sync*' OR name GLOB 'asset_sync*' OR name = 'lite_migration_state')
      AND name NOT GLOB 'sync_changes*' AND name NOT GLOB 'sync_v2_*'
    ORDER BY name
  `).all() as Array<{ name: string }>;
  assert.ok(["sync_profiles", "sync_outbox"].every((name) => tables.some((table) => table.name === name)));
  return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM ${name}`).all()]));
}

export async function waitFor(condition: () => boolean | Promise<boolean>, message: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function removeDirectory(directory: string): void {
  fs.rmSync(directory, { recursive: true, force: true });
}
