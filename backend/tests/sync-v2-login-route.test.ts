import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Hono } from "hono";
import { mountDesktopSync } from "./helpers/desktopRuntime";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-v2-login-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

let app: Hono;
let closeDb: () => void;
let getDb: typeof import("../src/db/schema").getDb;
let getRemoteCredential: typeof import("../src/sync/credentials").getRemoteCredential;
const originalFetch = globalThis.fetch;

test.before(async () => {
  const [routes, schema, credentials] = await Promise.all([
    import("../src/routes/sync-local"),
    import("../src/db/schema"),
    import("../src/sync/credentials"),
  ]);
  closeDb = schema.closeDb;
  getDb = schema.getDb;
  getRemoteCredential = credentials.getRemoteCredential;
  for (const id of ["local-user", "another-local-user", "refresh-user", "migration-user", "move-user"]) {
    getDb().prepare("INSERT OR IGNORE INTO users (id, username, passwordHash, role) VALUES (?, ?, 'x', 'user')").run(id, id);
  }
  app = mountDesktopSync(routes.default);
});

test.after(() => {
  globalThis.fetch = originalFetch;
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function login(body: Record<string, unknown>, localId = "local-user") {
  const response = await app.request("/api/sync/local/settings/server/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": localId },
    body: JSON.stringify(body),
  });
  return { response, json: await response.json() as any };
}

test('concurrent local downloads cannot mutate the same migration or persist rejected credentials', async () => {
  let release!: (response: Response) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered=resolve; });
  globalThis.fetch = (async () => { entered(); return new Promise<Response>(resolve => { release=resolve; }); }) as typeof fetch;
  const request = () => app.request('/api/sync/local/lite-migration', {
    method:'POST',headers:{'Content-Type':'application/json','X-User-Id':'local-user'},
    body:JSON.stringify({serverUrl:'https://migration.test',token:'rejected-token'}),
  });
  const first=request(); await started;
  const second=await request();
  assert.equal(second.status,409);
  release(Response.json({code:'TOKEN_INVALID'},{status:401}));
  assert.equal((await first).status,500);
  assert.equal((getDb().prepare('SELECT COUNT(*) AS count FROM sync_profiles').get() as {count:number}).count,0);
  globalThis.fetch=originalFetch;
});

test("远端账号登录支持 2FA，并只持久化 Token 后建立授权 Profile", async () => {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    requests.push({ url, body });
    if (url.endsWith("/api/auth/login")) {
      return Response.json({ requires2FA: true, ticket: "ticket-1", username: "alice" });
    }
    return Response.json({
      token: "remote-access-token",
      user: { id: "remote-user-1", username: "alice" },
    });
  }) as typeof fetch;

  const first = await login({
    serverUrl: "https://notes.example.com/",
    username: "alice",
    password: "top-secret-password",
  });
  assert.equal(first.response.status, 200);
  assert.equal(first.json.requiresTwoFactor, true);
  assert.equal(first.json.ticket, "ticket-1");
  assert.equal(getDb().prepare("SELECT COUNT(*) AS count FROM sync_profiles").get().count, 0);

  const second = await login({
    serverUrl: "https://notes.example.com",
    ticket: first.json.ticket,
    code: "123456",
  });
  assert.equal(second.response.status, 200);
  assert.equal(second.json.authorized, true);
  assert.equal(second.json.bootstrapRequired, true);
  assert.equal(second.json.engineRunning, false);

  const profile = getDb().prepare(`
    SELECT id, serverUrl, remoteUserId, enabled FROM sync_profiles WHERE enabled = 1
  `).get() as { id: string; serverUrl: string; remoteUserId: string; enabled: number };
  assert.equal(profile.serverUrl, "https://notes.example.com");
  assert.equal(profile.remoteUserId, "remote-user-1");
  assert.equal(getRemoteCredential(profile.id)?.token, "remote-access-token");

  const stored = fs.readFileSync(path.join(tmpDir, ".sync_credentials.json"), "utf8");
  assert.equal(stored.includes("top-secret-password"), false, "密码不得写入本地凭据文件");
  assert.deepEqual(requests.map((item) => item.url), [
    "https://notes.example.com/api/auth/login",
    "https://notes.example.com/api/auth/2fa/verify",
    "https://notes.example.com/api/version",
  ]);
  assert.deepEqual(requests[0].body, { username: "alice", password: "top-secret-password" });
  assert.deepEqual(requests[1].body, { ticket: "ticket-1", code: "123456" });

  const settings = await app.request("/api/sync/local/settings", {
    headers: { "X-User-Id": "local-user" },
  });
  const settingsJson = await settings.json() as any;
  assert.equal(settingsJson.authorized, true);
  assert.equal(settingsJson.authorizationState, "ready");
  assert.equal(settingsJson.activeProfile?.remoteUserId, "remote-user-1");
});

test("DCC-003: Sync V2 持久化 refreshToken，在 15 分钟 Access Token 过期后自动续期并保持数据与连接不中断", async () => {
  const {
    createRemoteClientForProfile,
    createBlobClientForProfile,
    saveRemoteCredential,
  } = await import("../src/sync/credentials");
  const { createProfile, switchActiveProfile } = await import("../src/sync/profile");
  const { SyncRealtimeSubscription } = await import("../src/sync/realtime");

  let refreshCount = 0;
  let currentValidToken = "access-token-v1";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url.endsWith("/api/auth/login")) {
      return Response.json({
        token: "access-token-v1",
        refreshToken: "refresh-token-30d",
        user: { id: "remote-refresh-user", username: "bob" },
      });
    }
    if (url.endsWith("/api/auth/refresh")) {
      const body = JSON.parse(String(init?.body || "{}")) as { refreshToken?: string };
      if (body.refreshToken !== "refresh-token-30d") {
        return Response.json({ code: "REFRESH_TOKEN_INVALID" }, { status: 401 });
      }
      refreshCount += 1;
      currentValidToken = "access-token-v2";
      return Response.json({ token: currentValidToken });
    }
    if (headers.get("Authorization") !== `Bearer ${currentValidToken}`) {
      return Response.json({ code: "TOKEN_INVALID" }, { status: 401 });
    }
    if (url.endsWith("/api/me")) return Response.json({ id: "remote-refresh-user" });
    if (url.includes("/api/sync/v2/scopes")) {
      return Response.json({ items: [{ scopeKey: "personal", workspaceId: null, workspaceName: null, role: null, canWrite: true, accessFingerprint: "fp" }] });
    }
    if (url.includes("/api/sync/v2/blob/")) {
      return new Response(null, { status: 200, headers: { "X-Blob-Size": "48" } });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;

  const res = await login({
    serverUrl: "https://refresh-sync.example.com",
    username: "bob",
    password: "bob-password",
  }, "refresh-user");
  assert.equal(res.response.status, 200);
  const profileId = res.json.profile.id as string;
  assert.equal(getRemoteCredential(profileId)?.token, "access-token-v1");
  assert.equal((getRemoteCredential(profileId) as any)?.refreshToken, "refresh-token-30d");

  // 模拟 15 分钟后 access-token-v1 过期
  currentValidToken = "access-token-v2";
  const remoteClient = createRemoteClientForProfile(profileId, "https://refresh-sync.example.com")!;
  const blobClient = createBlobClientForProfile(profileId, "https://refresh-sync.example.com")!;

  // 并发触发 remote + blob 401：应合并为 1 次 /api/auth/refresh 且两端都无感成功
  const [scopes, exists] = await Promise.all([
    remoteClient.listScopes(),
    blobClient.exists("att-1"),
  ]);
  assert.equal(scopes.length, 1);
  assert.equal(exists, true);
  assert.equal(refreshCount, 1, "并发 401 应只发一次 refresh 请求");
  assert.equal(getRemoteCredential(profileId)?.token, "access-token-v2");

  // Realtime 重连时应拿到刷新后的新 token
  const seenWsUrls: string[] = [];
  class FakeWebSocket {
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((e: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(url: string) { seenWsUrls.push(url); }
    close() { this.readyState = 3; }
  }
  const rt = new SyncRealtimeSubscription({
    serverUrl: "https://refresh-sync.example.com",
    token: "access-token-v1",
    getToken: () => getRemoteCredential(profileId)?.token ?? null,
    onNotice: () => {},
    webSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
  });
  rt.start();
  rt.stop();
  assert.match(seenWsUrls[0], /token=access-token-v2/, "WebSocket 重连必须使用续期后的最新 token");

  // Refresh 期间网络抖动应归类为可重试 NETWORK_UNAVAILABLE，绝不误判为 AUTH_EXPIRED 踢出登录
  const p2 = createProfile(getDb(), { name: "NetFlaky", serverUrl: "https://flaky.example.com" });
  switchActiveProfile(getDb(), p2.id);
  saveRemoteCredential({
    profileId: p2.id,
    serverUrl: "https://flaky.example.com",
    token: "stale-token",
    refreshToken: "valid-refresh",
  } as any);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/api/auth/refresh")) throw new TypeError("Tailscale DERP timeout");
    return Response.json({ code: "TOKEN_INVALID" }, { status: 401 });
  }) as typeof fetch;
  const flakyClient = createRemoteClientForProfile(p2.id, "https://flaky.example.com")!;
  await assert.rejects(
    () => flakyClient.listScopes(),
    (error: any) => error?.code === "NETWORK_UNAVAILABLE",
    "刷新凭据时的网络超时不得误判为 AUTH_EXPIRED",
  );

  // Refresh Token 本身被服务端拒绝（401）时，才应明确上报 AUTH_EXPIRED 要求重新登录
  globalThis.fetch = (async () => Response.json({ code: "REFRESH_TOKEN_EXPIRED" }, { status: 401 })) as typeof fetch;
  await assert.rejects(
    () => flakyClient.listScopes(),
    (error: any) => error?.code === "AUTH_EXPIRED",
    "Refresh Token 已失效时应返回 AUTH_EXPIRED",
  );
  globalThis.fetch = originalFetch;
});

test("Lite 首次下载续期后拒绝不同账号，重试时可保存原账号的新凭据", async (t) => {
  const { stopSyncEngine } = await import("../src/sync/runtime");
  t.after(() => {
    stopSyncEngine();
    globalThis.fetch = originalFetch;
  });
  const serverUrl = "https://migration-refresh.test";
  let renewedUser = "other-nas-user";
  let renewedPlanCalls = 0;
  globalThis.fetch = (async (input, init) => {
    const route = new URL(String(input)).pathname;
    const auth = new Headers(init?.headers).get("Authorization");
    if (route === "/api/me") {
      return Response.json({ id: auth === "Bearer renewed" ? renewedUser : "original-nas-user" });
    }
    if (route === "/api/auth/refresh") {
      return Response.json({ token: "renewed", refreshToken: "renewed-refresh" });
    }
    if (auth !== "Bearer renewed") return Response.json({}, { status: 401 });
    if (route === "/api/sync/v2/plan") {
      renewedPlanCalls++;
      return Response.json({ serverSequence: 0, notebookCount: 0, noteCount: 0, tagCount: 0 });
    }
    if (route === "/api/sync/v2/snapshot") {
      return Response.json({ snapshotSequence: 0, items: [], hasMore: false, nextCursor: null });
    }
    if (route === "/api/sync/v2/changes") {
      return Response.json({ items: [], nextSequence: 0, serverSequence: 0, hasMore: false });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const request = () => app.request("/api/sync/local/lite-migration", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": "migration-user" },
    body: JSON.stringify({ serverUrl, token: "initial", refreshToken: "initial-refresh" }),
  });

  const refused = await (await request()).json() as { stage: string; errorCode: string };
  assert.equal(refused.stage, "auth_required");
  assert.equal(refused.errorCode, "AUTH_EXPIRED");
  assert.equal(renewedPlanCalls, 0);
  assert.equal(getDb().prepare("SELECT 1 FROM sync_profiles WHERE serverUrl=?").get(serverUrl), undefined);

  renewedUser = "original-nas-user";
  const completed = await (await request()).json() as { stage: string; profileId: string };
  assert.equal(completed.stage, "complete");
  assert.equal(getRemoteCredential(completed.profileId)?.token, "renewed");
  assert.equal(getRemoteCredential(completed.profileId)?.refreshToken, "renewed-refresh");
  assert.equal(getRemoteCredential(completed.profileId)?.remoteUserId, "original-nas-user");
});

test("DCC-006: 换址登录只复用同实例同账号的配置，保留游标并隔离旧凭据", async (t) => {
  const { advanceSyncState, getSyncState } = await import("../src/sync/profile");
  const { createRemoteClientForProfile } = await import("../src/sync/credentials");
  const { stopSyncEngine } = await import("../src/sync/runtime");
  t.after(() => { globalThis.fetch = originalFetch; stopSyncEngine(); });
  let instance = "22997f9d-0518-4363-ab72-b9712149891a";
  let account = "remote-980";
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/version") {
      assert.equal(new Headers(init?.headers).has("Authorization"), false);
      return Response.json({ serverInstanceId: instance });
    }
    return Response.json({ user: { id: account }, token: url.host });
  };
  const connect = (serverUrl: string) => login({ serverUrl, username: "test", password: "test" }, "move-user");
  const old = (await connect("http://nas.test")).json;
  advanceSyncState(getDb(), old.profile.id, 38);
  getDb().prepare(`INSERT INTO sync_outbox
    (id, mutationId, profileId, scopeKey, deviceId, entityType, entityId, operation, status)
    VALUES ('preserved', 'pending-980', ?, 'personal', ?, 'knowledge_tree_node', 'notebook:pending', 'delete', 'failed')`)
    .run(old.profile.id, old.deviceId);
  const oldClient = createRemoteClientForProfile(old.profile.id, "http://nas.test")!;
  await app.request("/api/sync/local/settings/disable", { method: "POST", headers: { "X-User-Id": "move-user" } });
  const next = (await connect("https://notes.test")).json;
  assert.equal(next.profile.id, old.profile.id);
  assert.equal(next.profile.serverUrl, "https://notes.test");
  assert.equal(next.reusedAddress, true);
  assert.equal(getDb().prepare("SELECT profileId FROM sync_outbox WHERE id = 'preserved'").pluck().get(), next.profile.id);
  await assert.rejects(oldClient.listScopes());
  const otherOwner = await app.request("/api/sync/local/settings/server/login", {
    method: "POST", headers: { "Content-Type": "application/json", "X-User-Id": "another-local-user" },
    body: JSON.stringify({ serverUrl: "https://notes.test", username: "test", password: "test" }),
  });
  assert.equal(otherOwner.status, 403);
  assert.equal(next.deviceId, old.deviceId);
  assert.equal(getSyncState(getDb(), next.profile.id)?.lastSequence, 38);
  assert.equal(getRemoteCredential(next.profile.id)?.token, "notes.test");
  assert.equal(createRemoteClientForProfile(next.profile.id, "http://nas.test"), null);
  // 若换址事务在凭据落盘后意外中断，设置不得将旧地址误报为已授权。
  getDb().prepare("UPDATE sync_profiles SET serverUrl = ? WHERE id = ?").run("http://nas.test", next.profile.id);
  const disconnected = await app.request("/api/sync/local/settings", { headers: { "X-User-Id": "move-user" } });
  assert.equal((await disconnected.json() as any).authorized, false);
  getDb().prepare("UPDATE sync_profiles SET serverUrl = ? WHERE id = ?").run("https://notes.test", next.profile.id);
  account = "another-user";
  assert.equal((await connect("https://other.test")).response.status, 403);
  account = "remote-980";
  instance = "bd1815d2-873a-4ae6-9b06-d2899c999134";
  assert.equal((await connect("https://another.test")).response.status, 403);
  assert.equal((await connect("https://notes.test")).response.status, 409);
  assert.equal(getRemoteCredential(old.profile.id)?.token, "notes.test");
  instance = "";
  assert.equal((await connect("https://notes.test")).response.status, 409);
  instance = "22997f9d-0518-4363-ab72-b9712149891a";
  // 旧版配置尚未落库实例号，换址时可从仍可访问的原地址补查。
  getDb().prepare("UPDATE sync_profiles SET serverInstanceId = NULL WHERE serverUrl = 'https://notes.test'").run();
  const legacy = getDb().prepare("SELECT id FROM sync_profiles WHERE serverUrl = 'https://notes.test'").pluck().get();
  assert.equal((await connect("https://legacy.test")).json.profile.id, legacy);
  assert.equal((await connect("http://downgrade.test")).response.status, 403);
});

test("DCC-006: 旧版同步配置首次按地址查找时先补齐实例身份列", async () => {
  const { default: Database } = await import("better-sqlite3");
  const { findProfileByServer } = await import("../src/sync/profile");
  const legacy = new Database(":memory:");
  try {
    legacy.exec(`CREATE TABLE sync_profiles (id TEXT PRIMARY KEY, serverUrl TEXT, remoteUserId TEXT, localUserId TEXT);
      INSERT INTO sync_profiles VALUES ('old', 'https://legacy.test', 'remote', 'owner');`);
    const profile = findProfileByServer(legacy, "https://legacy.test/", "remote", "owner");
    assert.equal(profile?.id, "old");
    assert.equal(profile?.serverInstanceId, null);
    legacy.prepare("UPDATE sync_profiles SET serverInstanceId = ? WHERE id = ?").run("instance", "old");
    assert.equal(findProfileByServer(legacy, "https://legacy.test", "remote", "owner")?.serverInstanceId, "instance");
  } finally {
    legacy.close();
  }
});

test("DCC-006: 续期返回其他账号时不替换同步凭据", async () => {
  const { saveRemoteCredential, refreshRemoteCredential } = await import("../src/sync/credentials");
  const profileId = "refresh-identity-check";
  saveRemoteCredential({ profileId, serverUrl: "https://refresh.test", token: "initial", refreshToken: "refresh", remoteUserId: "alice" });
  const token = await refreshRemoteCredential(profileId, async (input) => String(input).endsWith("/api/me")
    ? Response.json({ id: "bob" }) : Response.json({ token: "other" }));
  assert.equal(token, null);
  assert.equal(getRemoteCredential(profileId)?.token, "initial");
});

test("DCC-006: 旧接口不能伪报账号或在原库保存另一个账号的令牌", async (t) => {
  t.after(() => { globalThis.fetch = originalFetch; });
  const db = getDb();
  const localId = "another-local-user";
  const serverUrl = "https://legacy-token.test";
  const request = (token: string, remoteUserId: string) => app.request("/api/sync/local/settings/server", {
    method: "POST", headers: { "Content-Type": "application/json", "X-User-Id": localId },
    body: JSON.stringify({ serverUrl, token, remoteUserId }),
  });
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith("/api/version")) return Response.json({ serverInstanceId: "nas-1" });
    const id = new Headers(init?.headers).get("Authorization") === "Bearer a" ? "alice" : "bob";
    return Response.json({ id });
  };
  const first = await request("a", "alice");
  assert.equal(first.status, 200);
  const profileId = (await first.json() as any).profile.id;
  const before = db.prepare("SELECT * FROM sync_profiles WHERE localUserId=?").all(localId);
  assert.equal((await request("b", "alice")).status, 403);
  assert.equal((await request("b", "bob")).status, 403);
  assert.equal((await request("", "bob")).status, 403);
  assert.equal(getRemoteCredential(profileId)?.token, "a");
  assert.deepEqual(db.prepare("SELECT * FROM sync_profiles WHERE localUserId=?").all(localId), before);
});

test("lite-migration 成功后持久化远端 @username，且 /settings 暴露引擎状态与错误字段", async (t) => {
  const { stopSyncEngine } = await import("../src/sync/runtime");
  t.after(() => {
    stopSyncEngine();
    globalThis.fetch = originalFetch;
  });
  const db = getDb();
  const localId = "migration-display-user";
  db.prepare("INSERT OR IGNORE INTO users (id, username, passwordHash, role) VALUES (?, ?, 'x', 'admin')").run(localId, localId);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/api/me")) return Response.json({ id: "remote-zhangsan", username: "zhangsan" });
    if (url.endsWith("/api/version")) return Response.json({ serverInstanceId: "nas-display-1" });
    if (url.includes("/api/sync/v2/plan")) {
      return Response.json({ serverSequence: 1, minAvailableSequence: 0, resetRequired: false, notebookCount: 0, noteCount: 0, tagCount: 0 });
    }
    if (url.includes("/api/sync/v2/snapshot")) {
      return Response.json({ snapshotSequence: 1, items: [], nextCursor: null, hasMore: false });
    }
    if (url.includes("/api/sync/v2/changes")) {
      return Response.json({ serverSequence: 1, nextSequence: 1, hasMore: false, resetRequired: false, items: [] });
    }
    if (url.includes("/api/sync/v2/ack")) return Response.json({ lastSequence: 1, accessFingerprint:"personal" });
    if (url.includes("/api/sync/v2/scopes")) return Response.json({ items: [] });
    return Response.json({ error: "unexpected " + url }, { status: 404 });
  }) as typeof fetch;

  const migration = await app.request("/api/sync/local/lite-migration", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-User-Id": localId },
    body: JSON.stringify({ serverUrl: "https://nas-display.test", token: "tok-zhangsan" }),
  });
  assert.equal(migration.status, 200);
  const progress = await migration.json() as any;
  assert.equal(progress.stage, "complete");

  const settingsRes = await app.request("/api/sync/local/settings", {
    headers: { "X-User-Id": localId },
  });
  assert.equal(settingsRes.status, 200);
  const settings = await settingsRes.json() as any;
  assert.equal(settings.activeProfile?.name, "@zhangsan");
  assert.equal(settings.activeProfile?.remoteUserId, "remote-zhangsan");
  assert.ok(["disabled", "idle", "syncing", "offline", "error", "conflict"].includes(settings.engineState));
  assert.ok(settings.lastError === null || typeof settings.lastError === "string");
});
