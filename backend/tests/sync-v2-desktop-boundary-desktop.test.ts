import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import {
  addUsers, desktopAccount, DESKTOP_SECRET, PASSWORD, removeDirectory, startBackend, startFakeNas, waitFor, type TestBackend,
} from "./helpers/syncBoundary";

// 可信桌面后端要保留完整的本机同步能力，同时本机账号之间、远端与本机权限之间必须隔离。
// NAS 与桌面都是真实生产入口的独立进程，只在回环地址通信。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-sync-desktop-"));
const nasDirectory = path.join(root, "nas");
const desktopDirectory = path.join(root, "desktop");
const credentialsFile = path.join(desktopDirectory, ".sync_credentials.json");
type Headers = Record<string, string>;

let nas: TestBackend;
let desktop: TestBackend;
let nasPort = 0;
let carol: Headers;
let me: { id: string; headers: Headers };

const SYNC = "/api/sync/local";
const settings = async (headers: Headers) => (await desktop.call("GET", `${SYNC}/settings`, headers)).body;
const diagnostics = async (headers: Headers) => (await desktop.call("GET", `${SYNC}/diagnostics`, headers)).body;
const syncNow = (headers: Headers) => desktop.call("POST", `${SYNC}/sync-now`, headers, {});
const connect = (headers: Headers, username: string) =>
  desktop.call("POST", `${SYNC}/settings/server/login`, headers, { serverUrl: nas.origin, username, password: PASSWORD });

async function connectAndBootstrap(headers: Headers, username: string): Promise<void> {
  const login = await connect(headers, username);
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.authorized, true);
  if (!login.body.bootstrapRequired) return;
  const ready = await desktop.call("POST", `${SYNC}/bootstrap`, headers, {});
  assert.equal(ready.status, 200, JSON.stringify(ready.body));
  assert.equal(ready.body.status, "ready");
  assert.equal(ready.body.engineRunning, true);
}

async function createNote(backend: TestBackend, headers: Headers, title: string, content: string) {
  const book = await backend.call("POST", "/api/notebooks", headers, { name: `目录 ${title}` });
  assert.equal(book.status, 201, JSON.stringify(book.body));
  const note = await backend.call("POST", "/api/notes", headers, {
    notebookId: book.body.id, title, content, contentText: content, contentFormat: "markdown",
  });
  assert.equal(note.status, 201, JSON.stringify(note.body));
  return note.body as { id: string; notebookId: string; version: number };
}

async function editNote(backend: TestBackend, headers: Headers, id: string, content: string): Promise<void> {
  const current = await backend.call("GET", `/api/notes/${id}`, headers);
  const saved = await backend.call("PUT", `/api/notes/${id}`, headers, {
    content, contentText: content, contentFormat: "markdown", version: current.body.version,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
}

/** 保存 Markdown 时服务端会在段落末尾补隐藏的块标记，比较正文前先去掉。 */
const plain = (markdown: string) => markdown.replace(/[ \t]*\^blk_[0-9a-f-]+$/gm, "");
const contentOf = async (backend: TestBackend, headers: Headers, id: string): Promise<string | null> => {
  const { status, body } = await backend.call("GET", `/api/notes/${id}`, headers);
  return status === 200 ? plain(body.content) : null;
};

before(async () => {
  fs.mkdirSync(nasDirectory);
  fs.mkdirSync(desktopDirectory);
  nas = await startBackend({ directory: nasDirectory });
  nasPort = nas.port;
  addUsers(nas.database(), [{ id: "nas-alice" }, { id: "nas-carol" }]);
  desktop = await startBackend({ directory: desktopDirectory, desktop: true });
  me = await desktopAccount(desktop);
  addUsers(desktop.database(), [{ id: "bob" }]);
});

after(async () => {
  await desktop?.stop();
  await nas?.stop();
  removeDirectory(root);
});

test("DCC-001 / DCC-003 / DCC-004 / DCC-005: 桌面连接 NAS 后双向同步，断网修改恢复后补传，冲突保留两边", async () => {
  assert.equal((await settings(me.headers)).mode, "device-only");
  const alice = await nas.login("nas-alice");
  const nasBytes = Buffer.from("nas attachment bytes");
  const localBytes = Buffer.from("desktop attachment bytes");
  const remoteNote = await createNote(nas, alice, "NAS 笔记", "NAS 正文");
  const remoteFile = await nas.upload(alice, remoteNote.id, "nas.bin", nasBytes);
  await editNote(nas, alice, remoteNote.id, `NAS 正文 ![](/api/attachments/${remoteFile})`);
  const localNote = await createNote(desktop, me.headers, "本机笔记", "本机正文");
  const localFile = await desktop.upload(me.headers, localNote.id, "local.bin", localBytes);
  await editNote(desktop, me.headers, localNote.id, `本机正文 ![](/api/attachments/${localFile})`);

  await connectAndBootstrap(me.headers, "nas-alice");
  assert.equal((await settings(me.headers)).mode, "server");
  await waitFor(async () => {
    await syncNow(me.headers);
    return (await nas.download(alice, localFile))?.equals(localBytes) === true
      && (await desktop.download(me.headers, remoteFile))?.equals(nasBytes) === true;
  }, "正文与附件应双向到达");
  assert.equal(await contentOf(desktop, me.headers, remoteNote.id), `NAS 正文 ![](/api/attachments/${remoteFile})`);
  assert.equal(await contentOf(nas, alice, localNote.id), `本机正文 ![](/api/attachments/${localFile})`);

  // 断网：桌面照常写入，恢复后补传，附件和队列都不丢。
  await nas.stop();
  await editNote(desktop, me.headers, localNote.id, "断网期间的修改");
  const offlineBytes = Buffer.from("offline attachment bytes");
  const offlineFile = await desktop.upload(me.headers, localNote.id, "offline.bin", offlineBytes);
  assert.ok((await diagnostics(me.headers)).pendingMutations > 0);
  nas = await startBackend({ directory: nasDirectory, port: nasPort });
  const aliceAgain = await nas.login("nas-alice");
  await waitFor(async () => {
    await syncNow(me.headers);
    return await contentOf(nas, aliceAgain, localNote.id) === "断网期间的修改"
      && (await nas.download(aliceAgain, offlineFile))?.equals(offlineBytes) === true
      && (await diagnostics(me.headers)).pendingMutations === 0;
  }, "断网期间的修改与附件应在恢复后补传", 60_000);

  // 冲突：两边各自离线修改同一篇，任何一边都不能被覆盖。
  await nas.stop();
  await editNote(desktop, me.headers, remoteNote.id, "桌面版本");
  const elsewhere = await startBackend({ directory: nasDirectory });
  await editNote(elsewhere, await elsewhere.login("nas-alice"), remoteNote.id, "NAS 版本");
  await elsewhere.stop();
  nas = await startBackend({ directory: nasDirectory, port: nasPort });
  const aliceFinal = await nas.login("nas-alice");
  await waitFor(async () => {
    await syncNow(me.headers);
    return (await diagnostics(me.headers)).conflictCount === 1;
  }, "应记录一条冲突", 60_000);
  const conflicts = await desktop.call("GET", `${SYNC}/conflicts`, me.headers);
  const detail = await desktop.call("GET", `${SYNC}/conflicts/${conflicts.body.items[0].id}`, me.headers);
  assert.equal(plain(detail.body.local.content), "桌面版本");
  assert.equal(plain(detail.body.remote.content), "NAS 版本");
  assert.equal(await contentOf(nas, aliceFinal, remoteNote.id), "NAS 版本");
  const resolved = await desktop.call("POST", `${SYNC}/conflicts/${detail.body.id}/resolve`, me.headers, { resolution: "keep-local" });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
  await waitFor(async () => {
    await syncNow(me.headers);
    return await contentOf(nas, aliceFinal, remoteNote.id) === "桌面版本";
  }, "解决后的版本应到达 NAS");
});

test("DCC-003 / DCC-004: 关闭同步期间的修改在重新连接后补传，只有两边都改过的才算冲突", async () => {
  const alice = await nas.login("nas-alice");
  const mine = await createNote(desktop, me.headers, "只在本机修改", "停用前");
  const both = await createNote(desktop, me.headers, "两边都修改", "停用前");
  await waitFor(async () => {
    await syncNow(me.headers);
    return await contentOf(nas, alice, mine.id) === "停用前" && await contentOf(nas, alice, both.id) === "停用前"
      && (await diagnostics(me.headers)).pendingMutations === 0;
  }, "停用前的笔记应先到达 NAS");
  assert.equal((await desktop.call("POST", `${SYNC}/settings/disable`, me.headers, {})).body.mode, "device-only");
  const preserved = (await settings(me.headers)).profiles;
  const prepare = await desktop.call("POST", `${SYNC}/settings/server/login`, me.headers, {
    serverUrl: nas.origin, username: "nas-carol", password: PASSWORD, independentLibrary: true,
  });
  assert.equal(prepare.status, 200);
  assert.match(prepare.body.library.id, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(prepare.body), ["library"]);
  assert.deepEqual(Object.keys(prepare.body.library).sort(), ["id", "serverUrl", "username"]);
  assert.deepEqual((await settings(me.headers)).profiles, preserved);
  const denied = await connect(me.headers, "nas-carol");
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  assert.equal(denied.body.code, "SCOPE_FORBIDDEN");
  assert.deepEqual((await settings(me.headers)).profiles, preserved);
  assert.equal((await settings(me.headers)).activeProfile, null);
  carol = await nas.login("nas-carol");
  assert.equal(await contentOf(nas, carol, mine.id), null);
  const created = await createNote(desktop, me.headers, "停用期间新建", "停用期间新建的正文");
  await editNote(desktop, me.headers, mine.id, "停用期间第一次修改");
  await editNote(desktop, me.headers, mine.id, "停用期间第二次修改");
  await editNote(desktop, me.headers, both.id, "本机的修改");
  await editNote(nas, alice, both.id, "NAS 的修改");

  await connectAndBootstrap(me.headers, "nas-alice");
  await waitFor(async () => {
    await syncNow(me.headers);
    return await contentOf(nas, alice, created.id) === "停用期间新建的正文" && await contentOf(nas, alice, mine.id) === "停用期间第二次修改";
  }, "停用期间的新建和修改都要到达 NAS", 10_000);
  assert.equal(await contentOf(desktop, me.headers, mine.id), "停用期间第二次修改", "本机正文不能退回旧内容");
  const open = (await desktop.call("GET", `${SYNC}/conflicts`, me.headers)).body.items as Array<{ id: string; entityId: string }>;
  assert.deepEqual(open.map((item) => item.entityId), [both.id]);
  const detail = await desktop.call("GET", `${SYNC}/conflicts/${open[0].id}`, me.headers);
  assert.deepEqual([plain(detail.body.local.content), plain(detail.body.remote.content)], ["本机的修改", "NAS 的修改"]);

  // 之后照常编辑，不会因为版本号对不上再冒出冲突。
  await editNote(desktop, me.headers, mine.id, "重新连接后继续修改");
  await waitFor(async () => {
    await syncNow(me.headers);
    return await contentOf(nas, alice, mine.id) === "重新连接后继续修改";
  }, "重新连接后的修改应正常上传");
  assert.equal((await diagnostics(me.headers)).conflictCount, 1);
});

test("DCC-006: 同一台电脑上的两个本机账号互相看不到同步配置，数据也不会混进对方的远端账号", async () => {
  const alice = await nas.login("nas-alice");

  const bob = await desktop.login("bob");
  assert.equal((await settings(me.headers)).mode, "server");
  const before = { credentials: fs.readFileSync(credentialsFile, "utf8"), profiles: desktop.database().prepare("SELECT * FROM sync_profiles").all() };

  // 另一个本机账号的个人数据不能进入当前同步关系的队列。
  const secret = "鲍勃的私人正文";
  const bobNote = await createNote(desktop, bob, "鲍勃的笔记", secret);
  const bobFile = await desktop.upload(bob, bobNote.id, "bob.bin", Buffer.from("bob bytes"));
  const tag = await desktop.call("POST", "/api/tags", bob, { name: "鲍勃标签" });
  assert.equal(tag.status, 201, JSON.stringify(tag.body));
  await desktop.call("POST", `/api/tags/note/${bobNote.id}/tag/${tag.body.id}`, bob, {});
  assert.equal((await desktop.call("POST", "/api/tasks", bob, { title: "鲍勃的待办" })).status, 201);
  const captured = desktop.database().prepare("SELECT entityType, entityId FROM sync_outbox WHERE payload LIKE '%鲍勃%' OR entityId LIKE ? OR entityId = ?")
    .all(`%${bobNote.id}%`, bobFile);
  assert.deepEqual(captured, [], "其他本机账号的个人数据不能进入队列");
  await syncNow(me.headers);
  assert.equal(nas.database().prepare("SELECT 1 FROM notes WHERE id = ?").get(bobNote.id), undefined);
  assert.equal(nas.database().prepare("SELECT 1 FROM tasks WHERE title = '鲍勃的待办'").get(), undefined);

  // 看不到、改不了、停不掉对方的同步关系。
  const seen = await settings(bob);
  assert.equal(seen.mode, "device-only");
  assert.deepEqual(seen.profiles, []);
  assert.equal((await diagnostics(bob)).serverUrl, null);
  for (const [method, url, body] of [
    ["POST", `${SYNC}/settings/disable`, {}], ["POST", `${SYNC}/bootstrap/reset`, {}], ["POST", `${SYNC}/bootstrap`, {}],
    ["POST", `${SYNC}/sync-now`, {}], ["GET", `${SYNC}/engine`, undefined], ["GET", `${SYNC}/bootstrap`, undefined],
    ["GET", `${SYNC}/scopes`, undefined], ["GET", `${SYNC}/conflicts`, undefined], ["GET", `${SYNC}/lite-migration`, undefined],
  ] as const) {
    const response = await desktop.call(method, url, bob, body);
    assert.doesNotMatch(JSON.stringify(response.body), new RegExp(`${nas.port}|nas-alice`), `${method} ${url} 不能带出对方的配置`);
  }
  assert.equal((await settings(me.headers)).mode, "server");
  assert.equal((await settings(me.headers)).engineRunning, true, "其他账号不能停掉正在运行的同步");
  assert.deepEqual(desktop.database().prepare("SELECT * FROM sync_profiles").all(), before.profiles);
  assert.equal(fs.readFileSync(credentialsFile, "utf8"), before.credentials);

  // 同一个远端账号在本机只有一份副本：不管只填编号还是真的登录，都不能接管对方的同步关系。
  for (const claimed of [
    await desktop.call("POST", `${SYNC}/settings/server`, bob, { serverUrl: nas.origin, remoteUserId: "nas-alice" }),
    await connect(bob, "nas-alice"),
  ]) {
    assert.equal(claimed.status, 403, JSON.stringify(claimed.body));
    assert.equal(claimed.body.code, "SCOPE_FORBIDDEN");
  }
  assert.deepEqual(desktop.database().prepare("SELECT * FROM sync_profiles").all(), before.profiles);
  assert.equal(fs.readFileSync(credentialsFile, "utf8"), before.credentials);

  // 用自己的账号连接：各归各的远端账号。
  await connectAndBootstrap(bob, "nas-carol");
  await waitFor(async () => {
    await syncNow(bob);
    return await contentOf(nas, carol, bobNote.id) === secret;
  }, "鲍勃的笔记应到达他自己的远端账号");
  assert.equal(await contentOf(nas, alice, bobNote.id), null);
  const mine = await createNote(desktop, me.headers, "暂停期间", "暂停期间的正文");
  await syncNow(bob);
  assert.equal(nas.database().prepare("SELECT 1 FROM notes WHERE id = ?").get(mine.id), undefined, "我的笔记不能进入鲍勃的远端账号");
  const paused = await settings(me.headers);
  assert.equal(paused.mode, "device-only");
  assert.equal(paused.profiles.length, 1);

  // 换回自己的账号：暂停期间的修改仍会补传，鲍勃的配置原样保留。
  await connectAndBootstrap(me.headers, "nas-alice");
  await waitFor(async () => {
    await syncNow(me.headers);
    return await contentOf(nas, alice, mine.id) === "暂停期间的正文";
  }, "暂停期间的笔记应在重新连接后补传");
  assert.equal((await settings(bob)).profiles.length, 1);
});

test("DCC-006: 桌面后端只接受本机直连的登录会话", async () => {
  const send = (options: http.RequestOptions) => new Promise<number>((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1", port: desktop.port, method: "GET", path: `${SYNC}/settings`, ...options,
    }, (response) => { response.resume(); resolve(response.statusCode ?? 0); });
    request.on("error", reject);
    request.end();
  });
  const own = `127.0.0.1:${desktop.port}`;
  assert.equal(await send({ headers: { ...me.headers, Host: own } }), 200);
  assert.equal(await send({ headers: { ...me.headers, Host: "attacker.example" } }), 403, "DNS 重绑定");
  assert.equal(await send({ headers: { ...me.headers, Host: `localhost:${desktop.port}` } }), 403);
  for (const name of ["Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Real-IP"]) {
    assert.equal(await send({ headers: { ...me.headers, Host: own, [name]: "127.0.0.1" } }), 403, name);
  }
  const lan = Object.values(os.networkInterfaces()).flat().find((item) => item?.family === "IPv4" && !item.internal)?.address;
  if (lan) assert.equal(await send({ host: lan, headers: { ...me.headers, Host: own } }), 403, "局域网来源");

  const apiTokens = await import("../src/lib/api-tokens");
  for (const resourceMode of ["restricted", "unrestricted"]) {
    const raw = apiTokens.generateApiTokenRaw();
    desktop.database().prepare("INSERT INTO api_tokens (id, userId, name, tokenHash, scopes, resourceMode) VALUES (?, ?, 'fixture', ?, ?, ?)")
      .run(`desktop-${resourceMode}`, me.id, apiTokens.hashApiToken(raw), JSON.stringify(apiTokens.API_TOKEN_SCOPES), resourceMode);
    assert.equal(await send({ headers: { Authorization: `Bearer ${raw}`, Host: own } }), 403, `个人令牌 ${resourceMode}`);
  }
});

test("DCC-006: 不合规的服务器地址和重定向在带出凭据之前被拒绝", async () => {
  const stolen = await startFakeNas();
  try {
    for (const status of [301, 302, 303, 307, 308]) {
      const redirecting = await startFakeNas((req, res) => {
        res.writeHead(status, { Location: `${stolen.origin}${req.url}` });
        res.end();
        return true;
      });
      try {
        const login = await desktop.call("POST", `${SYNC}/settings/server/login`, me.headers, {
          serverUrl: redirecting.origin, username: "nas-alice", password: PASSWORD,
        });
        assert.ok(login.status >= 400, `登录 ${status} → ${login.status}`);
        assert.doesNotMatch(JSON.stringify(login.body), new RegExp(PASSWORD));
        const migration = await desktop.call("POST", `${SYNC}/lite-migration`, me.headers, { serverUrl: redirecting.origin, token: "remote-token" });
        assert.ok(migration.status >= 400, `迁移 ${status} → ${migration.status}`);
        assert.equal(redirecting.requests.length, 2, "重定向不重试");
      } finally {
        await redirecting.close();
      }
    }
    assert.deepEqual(stolen.requests, [], "密码和令牌不能跟随重定向发到别的地址");
    const target = new URL(stolen.origin);
    for (const serverUrl of [
      "file:///etc/hosts", "ftp://127.0.0.1", "javascript:alert(1)", "http://", "http:///x",
      `http://user:pass@${target.host}`, `${stolen.origin}/?next=1`, `${stolen.origin}/#x`,
    ]) {
      for (const [url, body] of [
        [`${SYNC}/settings/server/login`, { serverUrl, username: "nas-alice", password: PASSWORD }],
        [`${SYNC}/settings/server`, { serverUrl, token: "remote-token" }],
        [`${SYNC}/lite-migration`, { serverUrl, token: "remote-token" }],
      ] as const) {
        const response = await desktop.call("POST", url, me.headers, body);
        assert.equal(response.status, 400, `${url} ${serverUrl} → ${response.status}`);
      }
    }
    assert.deepEqual(stolen.requests, []);
  } finally {
    await stolen.close();
  }
  assert.equal((await settings(me.headers)).activeProfile.serverUrl, nas.origin, "失败的连接不能改动现有同步关系");
  assert.doesNotMatch(desktop.output(), new RegExp(`${PASSWORD}|remote-token|鲍勃的私人正文`));
});

test("DCC-006: 独立账号库重启后只收发自己的正文和附件，切回后原库仍可用", async () => {
  const { openLibraries } = createRequire(path.join(__dirname, "../package.json"))("../electron/accountLibraries.js");
  const folder = fs.mkdtempSync(path.join(root, "libraries-"));
  const server = await startBackend({ directory: folder });
  let client: TestBackend | undefined;
  try {
    addUsers(server.database(), [{ id: "first" }, { id: "second" }]);
    const original = await server.login("first");
    const note = await createNote(server, original, "原笔记", "原正文");
    const bytes = Buffer.from("first library only");
    const file = await server.upload(original, note.id, "private.bin", bytes);
    const content = `原正文 ![](/api/attachments/${file})`;
    await editNote(server, original, note.id, content);
    const url = `${SYNC}/settings/server/login`;
    const input = (username: string) => ({ serverUrl: server.origin, username, password: PASSWORD });
    const prepare = async (username: string) => {
      const result = await desktop.call("POST", url, me.headers, { ...input(username), independentLibrary: true });
      assert.equal(result.status, 200);
      return result.body.library;
    };
    const first = await prepare("first");
    const second = await prepare("second");
    assert.notEqual(first.id, second.id);
    async function launch(target: string | { id: string }) {
      await client?.stop();
      openLibraries(folder).select(target);
      const active = openLibraries(folder).active;
      client = await startBackend({ directory: active.data, desktop: true, env: { NOWEN_DESKTOP_LIBRARY_ID: active.id } });
      const { headers } = await desktopAccount(client);
      return { backend: client, headers };
    }
    const a = await launch(first);
    const wrong = await a.backend.call("POST", url, a.headers, input("second"));
    assert.equal(wrong.status, 403);
    assert.equal(fs.existsSync(path.join(a.backend.directory, ".sync_credentials.json")), false);
    const connectLibrary = async ({ backend, headers }: typeof a, username: string) => {
      assert.equal((await backend.call("POST", url, headers, input(username))).status, 200);
      const result = await backend.call("POST", `${SYNC}/bootstrap`, headers, {});
      assert.equal(result.body.status, "ready", JSON.stringify(result.body));
    };
    await connectLibrary(a, "first");
    assert.equal(await contentOf(a.backend, a.headers, note.id), content);
    await waitFor(async () => (await a.backend.download(a.headers, file))?.equals(bytes) === true, "原库附件应可读");
    const b = await launch(second);
    await connectLibrary(b, "second");
    assert.equal(await contentOf(b.backend, b.headers, note.id), null);
    assert.equal(await b.backend.download(b.headers, file), null);
    const other = await createNote(b.backend, b.headers, "另一库", "另一库正文");
    const otherAuth = await server.login("second");
    await waitFor(async () => {
      await b.backend.call("POST", `${SYNC}/sync-now`, b.headers, {});
      return await contentOf(server, otherAuth, other.id) === "另一库正文";
    }, "第二个账号应能独立上传");
    assert.equal(await contentOf(server, otherAuth, note.id), null);
    assert.equal(await server.download(otherAuth, file), null);
    const restored = await launch(first.id);
    assert.equal(await contentOf(restored.backend, restored.headers, note.id), content);
    assert.ok((await restored.backend.download(restored.headers, file))?.equals(bytes));
    assert.equal(await contentOf(restored.backend, restored.headers, other.id), null);
    assert.equal(await contentOf(server, original, other.id), null);
  } finally {
    await client?.stop();
    await server.stop();
  }
});

test("DCC-006: 旧版账号改名后可读原笔记和附件，已补建的空账号不能读取它们", async () => {
  const directory = fs.mkdtempSync(path.join(root, "legacy-"));
  let client = await startBackend({ directory, desktop: true });
  try {
    const owner = await desktopAccount(client);
    const note = await createNote(client, owner.headers, "升级前", "保留原文");
    const bytes = Buffer.from("legacy attachment bytes");
    const file = await client.upload(owner.headers, note.id, "legacy.bin", bytes);
    const db = client.database();
    db.prepare("UPDATE users SET username = 'legacy-owner' WHERE id = ?").run(owner.id);
    // 重现 1.6.7 已经执行过恢复的情况，两个 ID 共存。
    db.prepare(`INSERT INTO users (id, username, passwordHash, role)
      SELECT 'new-id', 'desktop', passwordHash, role FROM users WHERE id = ?`).run(owner.id);
    await client.stop();
    client = await startBackend({ directory, desktop: true });
    const replacement = await desktopAccount(client);
    assert.equal(replacement.id, "new-id");
    assert.equal(await contentOf(client, replacement.headers, note.id), null);
    assert.equal(await client.download(replacement.headers, file), null);

    const result = await client.call("POST", "/api/auth/desktop/bootstrap-local", {
      "X-Nowen-Desktop-Secret": DESKTOP_SECRET,
      "X-Nowen-Desktop-Resume-Renamed": "1",
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.user.id, owner.id);
    const headers = { Authorization: `Bearer ${result.body.token}` };
    assert.equal(await contentOf(client, headers, note.id), "保留原文");
    assert.deepEqual(await client.download(headers, file), bytes);
  } finally {
    await client.stop();
  }
});
