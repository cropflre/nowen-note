import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import {
  addUsers, DESKTOP_SECRET, removeDirectory, startBackend, startFakeNas, syncTables,
  type FakeNas, type TestBackend,
} from "./helpers/syncBoundary";

// 服务器部署（Docker / NAS / 独立 Node）没有桌面专属能力：本机同步管理接口、同步引擎、本机剪藏。
// 用例启动真实生产入口，任何出站请求都会被替身服务器记录下来。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-boundary-"));
const credentialsFile = path.join(directory, ".sync_credentials.json");
const LEGACY_PROFILE = "legacy-profile";
const LEGACY_NOTE = "legacy-pending-note";
const PENDING_ATTACHMENT = "11111111-1111-4111-8111-111111111111";

let nas: FakeNas;
let server: TestBackend;
/** 每一种身份都不能使用桌面专属能力。 */
let identities: Array<[name: string, headers: Record<string, string>, anonymous: boolean]> = [];
let alice: Record<string, string> = {};
let bob: Record<string, string> = {};
let admin: Record<string, string> = {};

before(async () => {
  nas = await startFakeNas();
  server = await startBackend({ directory });
  const db = server.database();
  addUsers(db, [
    { id: "root", role: "admin" }, { id: "alice" }, { id: "bob" }, { id: "disabled" },
  ]);
  admin = await server.login("root");
  alice = await server.login("alice");
  bob = await server.login("bob");
  const disabled = await server.login("disabled");
  db.prepare("UPDATE users SET isDisabled = 1 WHERE id = 'disabled'").run();

  const apiTokens = await import("../src/lib/api-tokens");
  const issueToken = (userId: string, resourceMode: string) => {
    const raw = apiTokens.generateApiTokenRaw();
    db.prepare("INSERT INTO api_tokens (id, userId, name, tokenHash, scopes, resourceMode) VALUES (?, ?, 'fixture', ?, ?, ?)")
      .run(`${userId}-${resourceMode}`, userId, apiTokens.hashApiToken(raw), JSON.stringify(apiTokens.API_TOKEN_SCOPES), resourceMode);
    return { Authorization: `Bearer ${raw}` };
  };
  identities = [
    ["未登录", {}, true],
    ["已停用账号", disabled, true],
    ["普通用户", alice, false],
    ["管理员", admin, false],
    ["普通用户的不限资源令牌", issueToken("alice", "unrestricted"), false],
    ["普通用户的限定资源令牌", issueToken("alice", "restricted"), false],
    ["管理员的不限资源令牌", issueToken("root", "unrestricted"), false],
  ];
});

after(async () => {
  await server?.stop();
  await nas?.close();
  removeDirectory(directory);
});

/** 从路由器读取完整清单，以后新增的接口会自动纳入检查。 */
async function managementRoutes(): Promise<Array<{ method: string; path: string; body?: unknown }>> {
  const { default: router } = await import("../src/routes/sync-local");
  const bodies: Record<string, unknown> = {
    "/settings/server": { serverUrl: nas.origin, name: "probe", remoteUserId: "nas-user", token: "probe-token" },
    "/settings/server/login": { serverUrl: nas.origin, username: "probe", password: "probe-password" },
    "/lite-migration": { serverUrl: nas.origin, token: "probe-token" },
    "/conflicts/:id/resolve": { resolution: "local" },
    "/conflicts/:id/fork": { side: "local" },
  };
  const routes = router.routes.filter(({ method }) => method !== "ALL").map(({ method, path: route }) => ({
    method,
    path: `/api/sync/local${route.replace(":scopeKey", "personal").replace(":action", "apply").replace(":id", "conflict")}`,
    ...(method === "GET" ? {} : { body: bodies[route] ?? {} }),
  }));
  assert.ok(routes.length >= 23, `接口清单不完整：${routes.length}`);
  return routes;
}

const snapshot = () => ({
  tables: syncTables(server.database()),
  credentials: fs.existsSync(credentialsFile) ? fs.readFileSync(credentialsFile, "utf8") : null,
});

test("DCC-006: 服务器上的任何身份都不能使用本机同步管理接口，拒绝发生在写库、存凭据和出站之前", async () => {
  const before = snapshot();
  const allowed: string[] = [];
  const codes = new Set<string>();
  for (const [name, headers, anonymous] of identities) {
    for (const { method, path: url, body } of await managementRoutes()) {
      const response = await server.call(method, url, headers, body);
      const denied = anonymous ? [401, 403].includes(response.status) : [403, 404].includes(response.status);
      if (!denied) allowed.push(`${name} ${method} ${url} → ${response.status}`);
      if (denied && !anonymous && !name.includes("令牌")) codes.add(`${response.status} ${response.body.code}`);
      assert.doesNotMatch(JSON.stringify(response.body), /probe-token|probe-password/);
    }
  }
  assert.deepEqual(allowed, []);
  assert.deepEqual([...codes], ["404 SYNC_LOCAL_DESKTOP_ONLY"], "登录用户应得到同一个明确的错误码");
  assert.deepEqual(snapshot(), before, "拒绝的请求不能改动同步表或凭据文件");
  assert.deepEqual(nas.requests, [], "拒绝的请求不能触发出站访问");
});

test("DCC-006: 请求头、来源地址和路径写法都不能让服务器变成桌面后端", async () => {
  const before = snapshot();
  const login = { serverUrl: nas.origin, username: "probe", password: "probe-password" };
  const forged: Array<Record<string, string>> = [
    { "X-Nowen-Desktop-Secret": DESKTOP_SECRET },
    { "X-Nowen-Desktop-Secret": "" },
    { "X-Forwarded-For": "127.0.0.1", "X-Real-IP": "127.0.0.1" },
    { "X-User-Id": "root", "X-Auth-Mode": "login", "X-Session-Id": "forged" },
    { "User-Agent": "Nowen Desktop Electron", "X-Client-Platform": "electron" },
  ];
  const paths = [
    "/api/sync/local/settings/server/login", "/api/sync/local/settings/server/login/", "/api/sync//local/settings/server/login",
    "/public/api/sync/local/settings/server/login", "/publicapi/sync/local/settings/server/login",
    "/api/sync/%6cocal/settings/server/login", "/api/sync/local/settings/server/login?desktop=1",
  ];
  for (const headers of [{}, ...forged]) {
    for (const url of paths) {
      const response = await server.call("POST", url, { ...headers, ...admin }, login);
      assert.ok(response.status >= 400 && response.status < 500, `${url} ${JSON.stringify(headers)} → ${response.status}`);
    }
  }
  // Host 头要用底层请求才能伪造。
  const status = await new Promise<number>((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1", port: server.port, method: "POST", path: "/api/sync/local/settings/server/login",
      headers: { ...admin, Host: "localhost", "Content-Type": "application/json" },
    }, (response) => { response.resume(); resolve(response.statusCode ?? 0); });
    request.on("error", reject);
    request.end(JSON.stringify(login));
  });
  assert.equal(status, 404);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(nas.requests, []);
});

test("DCC-006: 服务器没有本机剪藏和桌面账号入口", async () => {
  const origin = `chrome-extension://${"a".repeat(32)}`;
  for (const [url, body] of [
    ["/api/local/clipper/discover", {}],
    ["/api/local/clipper/connect", { code: "123456" }],
    ["/api/auth/desktop/bootstrap-local", {}],
    ["/api/auth/desktop/reset-local", { username: "desktop", password: "x".repeat(32) }],
  ] as const) {
    const response = await server.call("POST", url, {
      ...admin, Origin: origin, "X-Nowen-Desktop-Secret": DESKTOP_SECRET, "X-Nowen-Desktop-Allow-Create": "1",
    }, body);
    assert.equal(response.status, 403, `${url} → ${response.status}`);
  }
  assert.equal(server.database().prepare("SELECT 1 FROM users WHERE username = 'desktop'").get(), undefined);
});

test("DCC-006 / DCC-005: 遗留的本机同步配置不会自动生效，数据全部保留并给出诊断状态", async () => {
  const book = await server.call("POST", "/api/notebooks", admin, { name: "遗留目录" });
  const blobNote = await server.call("POST", "/api/notes", admin, { notebookId: book.body.id, title: "待下载附件", content: "", contentText: "" });
  assert.equal(blobNote.status, 201, JSON.stringify(blobNote.body));
  const team = await server.call("POST", "/api/workspaces", admin, { name: "真实工作区" });
  assert.equal(team.status, 201, JSON.stringify(team.body));
  await server.stop();
  const db = server.database();
  db.transaction(() => {
    db.prepare(`
      INSERT INTO sync_profiles (id, name, serverUrl, remoteUserId, localUserId, enabled, bootstrapStatus, bootstrapReadyAt)
      VALUES (?, 'legacy', ?, 'nas-user', 'alice', 1, 'ready', datetime('now'))
    `).run(LEGACY_PROFILE, nas.origin);
    db.prepare("INSERT INTO sync_devices (id, profileId, platform) VALUES ('legacy-device', ?, 'linux')").run(LEGACY_PROFILE);
    db.prepare("INSERT OR REPLACE INTO sync_device_identity (singletonKey, deviceId, platform) VALUES (1, 'legacy-device', 'linux')").run();
    db.prepare(`
      INSERT INTO sync_outbox (id, mutationId, profileId, scopeKey, deviceId, entityType, entityId, operation, payload)
      VALUES ('legacy-outbox', 'legacy-mutation', ?, 'personal', 'legacy-device', 'note', ?, 'upsert', '{"content":"遗留正文"}')
    `).run(LEGACY_PROFILE, LEGACY_NOTE);
    db.prepare(`
      INSERT INTO sync_conflicts (id, profileId, scopeKey, entityType, entityId, localPayload, remotePayload)
      VALUES ('conflict', ?, 'personal', 'note', ?, '{"title":"本机"}', '{"title":"远端"}')
    `).run(LEGACY_PROFILE, LEGACY_NOTE);
    db.prepare("INSERT INTO sync_workspace_scopes (profileId, scopeKey, workspaceId, role, canWrite) VALUES (?, ?, ?, 'admin', 1)")
      .run(LEGACY_PROFILE, `workspace:${team.body.id}`, team.body.id);
    // 触发器此时已能看到启用的配置，先压住，只写入用例需要的行。
    db.prepare("UPDATE sync_v2_suppression SET suppressed = 1").run();
    db.prepare("INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path) VALUES (?, ?, 'root', 'a.png', 'image/png', 3, ?)")
      .run(PENDING_ATTACHMENT, blobNote.body.id, `pending-sync:${PENDING_ATTACHMENT}`);
    db.prepare("UPDATE sync_v2_suppression SET suppressed = 0").run();
  })();
  db.close();
  fs.writeFileSync(credentialsFile, JSON.stringify({
    [LEGACY_PROFILE]: {
      profileId: LEGACY_PROFILE, serverUrl: nas.origin, token: "legacy-token", refreshToken: "legacy-refresh",
      remoteUserId: "nas-user", updatedAt: "2026-01-01T00:00:00.000Z",
    },
  }));
  const credentials = fs.readFileSync(credentialsFile, "utf8");

  // 连续启动两次：隔离必须是幂等的，不能第二次又恢复。
  for (let boot = 0; boot < 2; boot += 1) {
    if (boot > 0) await server.stop();
    server = await startBackend({ directory });
    alice = await server.login("alice");
    bob = await server.login("bob");
    admin = await server.login("root");
    for (const headers of [alice, bob]) {
      const folder = await server.call("POST", "/api/notebooks", headers, { name: `目录 ${boot}` });
      assert.equal(folder.status, 201, JSON.stringify(folder.body));
      const note = await server.call("POST", "/api/notes", headers, {
        notebookId: folder.body.id, title: `笔记 ${boot}`, content: "正文", contentText: "正文", contentFormat: "markdown",
      });
      assert.equal(note.status, 201, JSON.stringify(note.body));
      assert.equal((await server.call("PUT", `/api/notes/${note.body.id}`, headers, { title: `改名 ${boot}`, version: note.body.version })).status, 200);
      await server.call("GET", "/api/ai/profiles/available", headers);
    }
    // 引擎启动后会立刻请求远端；留出足够时间再检查。
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    assert.deepEqual(nas.requests, [], "遗留配置不能让服务器访问远端");
    assert.equal(/runtime\.server-runtime-suspended .*conflictCount=1 pendingCount=1/.test(server.output()), boot === 0,
      `停用时留下一条日志，之后启动不再重复：${server.output()}`);

    const tables = syncTables(server.database());
    assert.deepEqual(
      (tables.sync_outbox as Array<{ id: string; status: string; payload: string }>).map(({ id, status, payload }) => ({ id, status, payload })),
      [{ id: "legacy-outbox", status: "pending", payload: '{"content":"遗留正文"}' }],
      "遗留队列原样保留，且服务器用户的修改不再进入桌面队列",
    );
    assert.equal((tables.sync_conflicts as Array<{ id: string }>)[0]?.id, "conflict");
    const [profile] = tables.sync_profiles as Array<Record<string, unknown>>;
    assert.equal(profile.id, LEGACY_PROFILE);
    assert.equal(profile.serverUrl, nas.origin);
    assert.equal(profile.localUserId, "alice");
    assert.equal(fs.readFileSync(credentialsFile, "utf8"), credentials, "凭据文件原样保留");
  }

  const pending = await server.call("GET", `/api/attachments/${PENDING_ATTACHMENT}`, await server.login("root"));
  assert.ok(pending.status >= 400, "未下载的附件不能触发服务器访问远端");
  assert.deepEqual(nas.requests, []);

  assert.equal((await server.call("GET", "/api/diagnostics/server", alice)).status, 403);
  const report = await server.call("GET", "/api/diagnostics/server", admin);
  assert.equal(report.status, 200, JSON.stringify(report.body));
  assert.deepEqual(report.body.legacyDesktopSync, { profiles: 1, pendingMutations: 1, unresolvedConflicts: 1, workspaces: 1 });
  assert.doesNotMatch(JSON.stringify(report.body), /legacy-token|legacy-refresh|遗留正文/);
  assert.doesNotMatch(server.output(), /legacy-token|legacy-refresh|遗留正文/);
});

test("DCC-001 / DCC-006: 服务器仍为手机和桌面客户端提供 Sync V2，且账号之间互不可见", async () => {
  const push = async (headers: Record<string, string>, id: string, title: string) => {
    const response = await server.call("POST", "/api/sync/v2/push", headers, {
      scopeKey: "personal",
      deviceId: `device-${id}`,
      mutations: [
        { mutationId: `m-book-${id}`, entityType: "notebook", entityId: `book-${id}`, operation: "upsert", payload: { id: `book-${id}`, name: title } },
        {
          mutationId: `m-note-${id}`, entityType: "note", entityId: `note-${id}`, operation: "upsert",
          payload: { id: `note-${id}`, notebookId: `book-${id}`, title, content: `正文 ${title}`, contentText: `正文 ${title}`, contentFormat: "markdown", version: 1 },
        },
      ],
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.deepEqual(response.body.results.map((item: { status: string }) => item.status), ["applied", "applied"]);
  };
  await push(alice, "alice", "爱丽丝");
  await push(bob, "bob", "鲍勃");
  const read = async (headers: Record<string, string>) => {
    const items: Array<{ entityType: string; entityId: string; payload: Record<string, unknown> }> = [];
    let cursor: string | null = null;
    let sequence = 0;
    do {
      const query = new URLSearchParams({ scopeKey: "personal", ...(cursor ? { cursor, snapshotSequence: String(sequence) } : {}) });
      const page = await server.call("GET", `/api/sync/v2/snapshot?${query}`, headers);
      assert.equal(page.status, 200, JSON.stringify(page.body));
      items.push(...page.body.items);
      cursor = page.body.hasMore ? page.body.nextCursor : null;
      sequence = page.body.snapshotSequence;
    } while (cursor);
    return items;
  };
  const [aliceItems, bobItems] = [await read(alice), await read(bob)];
  assert.equal(aliceItems.find((item) => item.entityId === "note-alice")?.payload.content, "正文 爱丽丝");
  assert.equal(bobItems.find((item) => item.entityId === "note-bob")?.payload.content, "正文 鲍勃");
  assert.equal(aliceItems.some((item) => item.entityId.includes("bob")), false);
  assert.equal(bobItems.some((item) => item.entityId.includes("alice")), false);
  assert.equal((await server.call("GET", "/api/sync/v2/scopes", alice)).status, 200);
  assert.deepEqual(nas.requests, []);
});
