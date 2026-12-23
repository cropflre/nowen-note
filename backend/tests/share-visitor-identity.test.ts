import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import jwt from "jsonwebtoken";

// 公开分享接口挂在登录中间件之前：请求自带的身份头一律不可信，只认验证通过的登录令牌。
// 这里启动真实的生产入口，中间件顺序有变化时用例才能发现。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-share-identity-"));
const SECRET = "share-visitor-identity-fixture-secret";
const SHARE_PASSWORD = "share-fixture-password";
Object.assign(process.env, { NODE_ENV: "test", DB_PATH: path.join(directory, "test.db"), ELECTRON_USER_DATA: directory, JWT_SECRET: SECRET, DISABLE_MDNS: "1" });

const OWNER = "share-owner";
const VISITOR = "share-visitor";
const HOUR = 3_600_000;
const FORGED: Record<string, string>[] = [
  { "X-User-Id": "anything" },
  { "X-User-Id": OWNER },
  { "x-user-id": OWNER, "X-Session-Id": `${OWNER}-session`, "X-Auth-Mode": "login", "X-Api-Token-Id": "token", "X-Api-Resource-Mode": "unrestricted", "X-Api-Scopes": "notes:write" },
];

let server: ChildProcess;
let origin = "";
let output = "";
let ownerLogin = "";
let visitorLogin = "";
let notebookId = "";
/** 每一项都不能当作登录凭证。 */
let rejectedLogins: Array<[reason: string, token: string]> = [];

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  const schema = await import("../src/db/schema");
  const apiTokens = await import("../src/lib/api-tokens");
  const auth = await import("../src/lib/auth-security");
  const db = schema.getDb();
  apiTokens.initApiTokensTable(db);

  const addUser = db.prepare("INSERT INTO users (id, username, passwordHash, role, tokenVersion, isDisabled) VALUES (?, ?, 'fixture', ?, ?, ?)");
  addUser.run(OWNER, OWNER, "admin", 0, 0);
  addUser.run(VISITOR, VISITOR, "user", 3, 0);
  addUser.run("share-disabled", "share-disabled", "user", 0, 1);
  const addSession = db.prepare("INSERT INTO user_sessions (id, userId, expiresAt, revokedAt) VALUES (?, ?, ?, ?)");
  const later = new Date(Date.now() + HOUR).toISOString();
  const earlier = new Date(Date.now() - HOUR).toISOString();
  addSession.run(`${OWNER}-session`, OWNER, later, null);
  addSession.run(`${VISITOR}-session`, VISITOR, later, null);
  addSession.run("disabled-session", "share-disabled", later, null);
  addSession.run("revoked-session", VISITOR, later, earlier);
  addSession.run("expired-session", VISITOR, earlier, null);
  const apiToken = apiTokens.generateApiTokenRaw();
  db.prepare("INSERT INTO api_tokens (id, userId, name, tokenHash, scopes, resourceMode) VALUES ('token', ?, 'fixture', ?, ?, 'unrestricted')")
    .run(VISITOR, apiTokens.hashApiToken(apiToken), JSON.stringify(["notes:read", "notes:write"]));
  schema.closeDb();

  const visitor = { userId: VISITOR, username: VISITOR, tokenVersion: 3, jti: `${VISITOR}-session` };
  const claims = { typ: "login", userId: VISITOR, username: VISITOR, tver: 3, jti: `${VISITOR}-session` };
  ownerLogin = auth.signLoginToken({ userId: OWNER, username: OWNER, tokenVersion: 0, jti: `${OWNER}-session` });
  visitorLogin = auth.signLoginToken(visitor);
  rejectedLogins = [
    ["不是令牌", OWNER],
    ["其它密钥签发", jwt.sign(claims, "another-secret-that-is-long-enough", { expiresIn: "1h" })],
    ["没有签名", jwt.sign(claims, "", { algorithm: "none" })],
    ["已过期", jwt.sign(claims, SECRET, { expiresIn: -10 })],
    ["续期令牌", auth.signRefreshToken(visitor)],
    ["二次验证令牌", auth.signSudoToken(VISITOR, 3)],
    ["分享访问令牌", auth.signShareAccessToken({ shareId: "share", noteId: "note" })],
    ["API Token", apiToken],
    ["改密码前的令牌", auth.signLoginToken({ ...visitor, tokenVersion: 2 })],
    ["账号已禁用", auth.signLoginToken({ userId: "share-disabled", username: "share-disabled", tokenVersion: 0, jti: "disabled-session" })],
    ["账号不存在", auth.signLoginToken({ userId: "share-deleted", username: "share-deleted", tokenVersion: 0 })],
    ["会话已下线", auth.signLoginToken({ ...visitor, jti: "revoked-session" })],
    ["会话已过期", auth.signLoginToken({ ...visitor, jti: "expired-session" })],
    ["会话属于别人", auth.signLoginToken({ ...visitor, jti: `${OWNER}-session` })],
  ];

  const port = await new Promise<number>((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(free));
    });
  });
  origin = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(port) };
  delete env.NODE_TEST_CONTEXT;
  server = spawn(process.execPath, ["--import", "tsx", path.resolve(__dirname, "../src/index.hardened.ts")], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (chunk) => { output += chunk; });
  server.stderr!.on("data", (chunk) => { output += chunk; });
  const deadline = Date.now() + 30_000;
  while (!(await fetch(`${origin}/api/health`).then((response) => response.ok, () => false))) {
    assert.ok(Date.now() < deadline && server.exitCode === null, output.slice(-3000));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  notebookId = (await owner("POST", "/api/notebooks", { name: "分享用例" })).body.id;
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((resolve) => server.once("close", resolve));
  }
  fs.rmSync(directory, { recursive: true, force: true });
});

let requests = 0;
async function call(method: string, url: string, headers: Record<string, string> = {}, body?: unknown): Promise<{ status: number; body: any }> {
  requests += 1;
  const response = await fetch(origin + url, {
    method,
    // 分享接口按来源地址限流，每次换一个来源，用例之间互不影响。
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `198.51.100.${requests % 250}`, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
const owner = (method: string, url: string, body?: unknown) => call(method, url, { Authorization: `Bearer ${ownerLogin}` }, body);

type Kind = "note" | "mindmap";
interface Fixture { kind: Kind; id: string; token: string }
const mindmap = (text: string) => JSON.stringify({ root: { id: "root", text, children: [] } });

async function createShare(kind: Kind, permission: string, password?: string): Promise<Fixture> {
  const resource = kind === "note"
    ? await owner("POST", "/api/notes", { notebookId, title: "原标题", content: "原正文", contentText: "原正文", contentFormat: "markdown" })
    : await owner("POST", "/api/mindmaps", { title: "原标题", data: mindmap("原正文") });
  assert.equal(resource.status, 201, JSON.stringify(resource.body));
  const share = await owner("POST", "/api/shares", { [kind === "note" ? "noteId" : "mindmapId"]: resource.body.id, permission, password });
  assert.equal(share.status, 201, JSON.stringify(share.body));
  return { kind, id: resource.body.id, token: share.body.shareToken };
}

/** 作者看到的内容；笔记连同版本号一起比较，任何写入都能看出来。 */
async function stored({ kind, id }: Fixture): Promise<unknown> {
  const { status, body } = await owner("GET", kind === "note" ? `/api/notes/${id}` : `/api/mindmaps/${id}`);
  assert.equal(status, 200);
  return kind === "note" ? [body.title, body.content, body.version] : [body.title, body.data, body.updatedAt];
}

const edit = ({ kind, token }: Fixture, headers: Record<string, string>) => call("PUT", `/api/shared/${token}/content`, headers, {
  guestName: "访客昵称", title: "新标题",
  ...(kind === "note" ? { content: "新正文", contentText: "新正文", version: 1 } : { mindmapData: mindmap("新正文") }),
});
const comment = ({ token }: Fixture, headers: Record<string, string>, guestName?: string) =>
  call("POST", `/api/shared/${token}/comments`, headers, { content: "评论内容", guestName });

for (const [kind, label] of [["note", "笔记"], ["mindmap", "思维导图"]] as const) {
  test(`${label}分享：需登录才能编辑时，自带身份头不算登录`, async () => {
    const share = await createShare(kind, "edit_auth");
    const original = await stored(share);
    for (const headers of [{}, ...FORGED]) {
      const reply = await edit(share, headers);
      assert.equal(reply.status, 401, JSON.stringify(headers));
      assert.equal(reply.body.code, "LOGIN_REQUIRED");
    }
    assert.deepEqual(await stored(share), original);
  });

  test(`${label}分享：自带身份头不能以别人的名义评论`, async () => {
    const share = await createShare(kind, "comment");
    for (const headers of FORGED) {
      const anonymous = await comment(share, headers);
      assert.equal(anonymous.status, 400, JSON.stringify(headers));
      assert.equal(anonymous.body.code, "GUEST_NAME_REQUIRED");
      const named = await comment(share, headers, "访客昵称");
      assert.equal(named.status, 201);
      assert.deepEqual([named.body.isGuest, named.body.userId, named.body.guestName], [true, null, "访客昵称"]);
    }
    const listed = (await call("GET", `/api/shared/${share.token}/comments`)).body as Array<{ userId: string | null }>;
    assert.deepEqual(listed.map((item) => item.userId), FORGED.map(() => null));
  });

  test(`${label}分享：登录令牌有效时按令牌里的账号处理`, async () => {
    const share = await createShare(kind, "edit_auth");
    // 同时伪造作者身份头，生效的仍然是令牌里的账号。
    const headers = { "X-Login-Token": visitorLogin, "X-User-Id": OWNER };
    const saved = await edit(share, headers);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await stored(share) as string[])[0], "新标题");
    const posted = await comment(share, headers);
    assert.equal(posted.status, 201, JSON.stringify(posted.body));
    assert.deepEqual([posted.body.isGuest, posted.body.userId, posted.body.username], [false, VISITOR, VISITOR]);
  });

  test(`${label}分享：无效的登录令牌一律拒绝，不降级成访客`, async () => {
    const share = await createShare(kind, "edit_auth");
    const original = await stored(share);
    for (const [reason, token] of rejectedLogins) {
      for (const headers of [{ "X-Login-Token": token }, { "X-Login-Token": token, "X-User-Id": OWNER }]) {
        const edited = await edit(share, headers);
        assert.deepEqual([edited.status, edited.body.code], [401, "LOGIN_REQUIRED"], reason);
        const posted = await comment(share, headers, "访客昵称");
        assert.deepEqual([posted.status, posted.body.code], [401, "LOGIN_REQUIRED"], reason);
      }
    }
    assert.deepEqual(await stored(share), original);
    assert.deepEqual((await call("GET", `/api/shared/${share.token}/comments`)).body, []);
  });

  test(`${label}分享：密码和登录分别验证，不能互相代替`, async () => {
    const share = await createShare(kind, "edit_auth", SHARE_PASSWORD);
    const original = await stored(share);
    const verified = await call("POST", `/api/shared/${share.token}/verify`, {}, { password: SHARE_PASSWORD });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    const password = { Authorization: `Bearer ${verified.body.accessToken}` };
    const login = { "X-Login-Token": visitorLogin };
    assert.equal((await edit(share, { ...password, "X-User-Id": OWNER })).body.code, "LOGIN_REQUIRED");
    assert.equal((await edit(share, login)).body.code, "SHARE_PASSWORD_REQUIRED");
    assert.equal((await edit(share, { ...login, Authorization: `Bearer ${visitorLogin}` })).body.code, "SHARE_ACCESS_TOKEN_INVALID");
    assert.deepEqual(await stored(share), original);
    const saved = await edit(share, { ...password, ...login });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
  });
}

test("登录前的接口出错时，不会记到请求自称的账号名下", async () => {
  const requestId = "share-identity-forged-log";
  const headers = { "X-User-Id": OWNER, "X-Request-Id": requestId };
  assert.equal((await call("GET", "/api/shared/not-a-share", headers)).status, 404);
  assert.equal((await call("POST", "/api/auth/login", headers, { username: "nobody", password: "wrong-password" })).status, 401);
  const logged = async (scope: string) => (await owner("GET", `/api/logs/errors?scope=${scope}&search=${requestId}`)).body.logs as Array<{ userId: string }>;
  assert.deepEqual(await logged("mine"), []);
  // 日志确实写了，只是不属于任何账号。
  assert.deepEqual((await logged("all")).map((entry) => entry.userId), ["", ""]);
});
