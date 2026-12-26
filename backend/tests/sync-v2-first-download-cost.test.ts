import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { Hono } from "hono";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-first-download-"));
process.env.DB_PATH = path.join(temp, "server.db");
process.env.ELECTRON_USER_DATA = temp;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const REMOTE_USER = "first-download-remote";
const LOCAL_USER = "first-download-local";
const NOTES = 30;
const opened: Database.Database[] = [];

test.after(async () => {
  for (const db of opened) db.close();
  (await import("../src/db/schema")).closeDb();
  fs.rmSync(temp, { recursive: true, force: true });
});

const modules = async () => ({
  ...(await import("../src/db/schema")),
  ...(await import("../src/sync/remote")),
  ...(await import("../src/sync/liteMigration")),
  ...(await import("../src/sync/engine")),
  ...(await import("../src/sync/device")),
  ...(await import("../src/sync/profile")),
  ...(await import("../src/lib/searchIndex")),
  routes: (await import("../src/routes/sync-v2")).default,
});

const count = (db: Database.Database, sql: string, ...args: unknown[]) =>
  Number((db.prepare(sql).get(...args) as { c: number }).c);

const addNote = (db: Database.Database, id: string, notebookId = "server-book") => db.prepare(`
  INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version, createdAt, updatedAt)
  VALUES (?, ?, ?, ?, ?, ?, 'markdown', 1, datetime('now'), datetime('now'))
`).run(id, REMOTE_USER, notebookId, `标题 ${id}`, `正文 ${id}`, `正文 ${id}`);

interface Ends { server: Database.Database; local: Database.Database }

/** 每个用例一套全新的服务端数据和一个空的本机库；两端走真实路由和真实客户端。 */
let round = 0;
async function setup(options: {
  /** 每个请求发出前调用：改写地址可以模拟旧版服务端，改服务端数据可以模拟另一台设备同时在写。 */
  before?: (url: URL, ends: Ends, body?: string) => void;
} = {}) {
  const loaded = await modules();
  const server = loaded.getDb();
  server.exec("DELETE FROM users");
  for (const table of ["attachment_folders", "asset_sync_metadata", "sync_v2_clients", "sync_v2_snapshot_sessions", "sync_changes_v2"]) {
    server.exec(`DELETE FROM ${table}`);
  }
  round += 1;
  const file = path.join(temp, `client-${round}.db`);
  await server.backup(file);
  const local = new Database(file);
  opened.push(local);
  local.pragma("foreign_keys = ON");
  loaded.ensureNormalizedSearchFts(local);
  local.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(LOCAL_USER, LOCAL_USER);

  server.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(REMOTE_USER, REMOTE_USER);
  server.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('server-book', ?, '服务器目录')").run(REMOTE_USER);
  for (let index = 0; index < NOTES; index += 1) addNote(server, `note-${String(index).padStart(2, "0")}`);
  for (const id of ["note-01", "note-02", "note-03"]) {
    server.prepare("INSERT INTO favorites (userId, noteId) VALUES (?, ?)").run(REMOTE_USER, id);
  }
  server.prepare("INSERT INTO attachment_folders (id, userId, name) VALUES ('server-folder', ?, '附件目录')").run(REMOTE_USER);

  const app = new Hono();
  app.use("*", async (c, next) => { c.req.raw.headers.set("X-User-Id", REMOTE_USER); await next(); });
  app.route("/api/sync/v2", loaded.routes);

  /** 每篇笔记的正文被下发了几次。 */
  const bodies = new Map<string, number>();
  const client = new loaded.SyncRemoteClient({ serverUrl: "http://first-download.test", token: "fixture" }, {
    fetchImpl: async (url, init) => {
      const target = new URL(url);
      options.before?.(target, { server, local }, init?.body);
      const response = await app.request(target.toString(), init as RequestInit);
      if (target.pathname.endsWith("/snapshot")) {
        const page = await response.clone().json() as { items?: Array<{ entityType: string; entityId: string; payload?: Record<string, unknown> }> };
        for (const item of page.items ?? []) {
          if (item.entityType === "note" && typeof item.payload?.content === "string") bodies.set(item.entityId, (bodies.get(item.entityId) ?? 0) + 1);
        }
      }
      return response as never;
    },
  });
  const download = () => loaded.runLiteMigration({
    db: local, remoteUrl: "http://first-download.test", userId: LOCAL_USER, remoteUserId: REMOTE_USER, client, pageSize: 7,
  });
  const engine = (profileId: string) => new loaded.SyncEngine({
    db: local, profileId, deviceId: loaded.ensureDevice(local, { profileId }).id, userId: LOCAL_USER, client,
    intervalMs: 0, scheduler: { setTimeout: () => 0, clearTimeout: () => {} },
  });
  return { ...loaded, server, local, bodies, download, engine };
}

/** 从头开始读快照的次数：第 1 次是下载，第 2 次是核对完整性。 */
const passes = (action: Record<number, (ends: Ends) => void>) => {
  let started = 0;
  return (url: URL, ends: Ends) => {
    if (url.pathname.endsWith("/snapshot") && !url.searchParams.has("cursor")) action[started += 1]?.(ends);
  };
};

test("DCC-005: the first download fetches each note body once and still binds the tree and attachment folders", async () => {
  const { local, bodies, download, engine, getSyncState, server } = await setup();
  const progress = await download();
  assert.equal(progress.stage, "complete", String(progress.error));
  const sync = engine(progress.profileId!);
  try {
    const status = await sync.syncOnce();
    assert.equal(status.lastError, null, JSON.stringify(status));
  } finally { sync.stop(); }

  assert.equal(count(local, "SELECT COUNT(*) AS c FROM notes WHERE userId = ?", LOCAL_USER), NOTES);
  assert.equal(bodies.size, NOTES);
  assert.deepEqual([...new Set(bodies.values())], [1], "正文只应下载一次");
  // 树和附件目录都已绑定，游标与服务端一致，之后只走增量。
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM asset_sync_bindings WHERE profileId = ? AND ready = 1", progress.profileId), 1);
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM attachment_folders WHERE id = 'server-folder' AND userId = ?", LOCAL_USER), 1);
  assert.match((server.prepare("SELECT entitySet FROM sync_v2_clients").get() as { entitySet: string }).entitySet, /attachment_organization/);
  assert.equal(getSyncState(local, progress.profileId!)?.lastSequence, count(server, "SELECT MAX(sequence) AS c FROM sync_changes_v2"));
});

test("DCC-005: a server that ignores the content filter still completes the first download", async () => {
  const { local, bodies, download, engine } = await setup({
    before: (url) => url.searchParams.delete("payloads"),
  });
  const progress = await download();
  assert.equal(progress.stage, "complete", String(progress.error));
  const sync = engine(progress.profileId!);
  try {
    const status = await sync.syncOnce();
    assert.equal(status.lastError, null, JSON.stringify(status));
  } finally { sync.stop(); }
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM notes WHERE userId = ?", LOCAL_USER), NOTES);
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM asset_sync_bindings WHERE ready = 1"), 1);
  assert.ok([...bodies.values()].every((times) => times > 1), "旧服务端仍会重复下发正文");
});

test("DCC-002: favourites downloaded from another account id are not queued for upload again", async () => {
  const { local, download } = await setup();
  const progress = await download();
  assert.equal(progress.stage, "complete", String(progress.error));
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM favorites WHERE userId = ?", LOCAL_USER), 3);
  assert.deepEqual(local.prepare("SELECT entityType, entityId FROM sync_outbox").all(), []);
});

test("DCC-007: a note deleted on the server during the first download is not uploaded again as a new note", async () => {
  const { local, server, download, engine } = await setup({
    // 正文已经下载完，核对完整性之前，另一台设备彻底删除了一篇。
    before: passes({ 2: ({ server }) => server.prepare("DELETE FROM notes WHERE id = 'note-05'").run() }),
  });
  const progress = await download();
  assert.equal(progress.stage, "complete", String(progress.error));
  assert.equal(count(server, "SELECT COUNT(*) AS c FROM notes"), NOTES - 1);
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM sync_outbox WHERE entityType = 'note'"), 0, "已删除的笔记不能再传回去");
  const sync = engine(progress.profileId!);
  try {
    const status = await sync.syncOnce();
    assert.equal(status.lastError, null, JSON.stringify(status));
  } finally { sync.stop(); }
  assert.equal(count(server, "SELECT COUNT(*) AS c FROM notes WHERE id = 'note-05'"), 0);
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM notes WHERE id = 'note-05'"), 0);
});

test("DCC-005: notes added or deleted on the server during the first download do not fail its completeness check", async () => {
  let pages = 0;
  const { local, download, engine } = await setup({
    before: (url, { server }) => {
      if (!url.pathname.endsWith("/snapshot") || (pages += 1) !== 4) return;
      // 下载到一半：新笔记排在已下载的部分里，另一篇还没下载到就被删除。
      addNote(server, "note-00-new");
      server.prepare("DELETE FROM notes WHERE id = 'note-29'").run();
    },
  });
  const progress = await download();
  assert.equal(progress.stage, "complete", `${progress.error} ${JSON.stringify(progress.verification)}`);
  const sync = engine(progress.profileId!);
  try {
    const status = await sync.syncOnce();
    assert.equal(status.lastError, null, JSON.stringify(status));
  } finally { sync.stop(); }
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM notes WHERE id = 'note-00-new' AND content = '正文 note-00-new'"), 1);
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM notes"), NOTES);
});

test("DCC-005: a note that never arrived still fails the completeness check", async () => {
  const { download } = await setup({
    // 服务器上一直都在、没有变更记录，本机却没有：这才是真的缺失。
    before: passes({ 2: ({ local }) => {
      local.exec("PRAGMA foreign_keys = OFF; DELETE FROM notes WHERE id = 'note-07'; PRAGMA foreign_keys = ON");
    } }),
  });
  const progress = await download();
  assert.equal(progress.stage, "failed");
  assert.deepEqual(progress.verification?.missingSample, ["note:note-07"]);
});

test("DCC-005: attachment folders are bound only at a position whose changes are already saved locally", async () => {
  const acknowledged: Array<{ sequence: number; local: number; missing: number }> = [];
  let armed = false;
  const { local, download, engine, getSyncState } = await setup({
    before: (url, ends, body) => {
      const folders = url.searchParams.get("entityTypes")?.includes("attachment_organization");
      if (armed && folders && url.pathname.endsWith("/snapshot")) {
        // 本轮刚拉取完，绑定开始前另一台设备又写了一篇。
        armed = false;
        addNote(ends.server, "note-late");
      }
      if (!folders || !url.pathname.endsWith("/ack")) return;
      const { sequence } = JSON.parse(body!) as { sequence: number };
      const changed = ends.server.prepare("SELECT DISTINCT entityId FROM sync_changes_v2 WHERE entityType = 'note' AND operation = 'upsert' AND sequence <= ?")
        .all(sequence) as Array<{ entityId: string }>;
      acknowledged.push({
        sequence,
        local: getSyncState(ends.local, profileId)?.lastSequence ?? 0,
        missing: changed.filter(({ entityId }) => !ends.local.prepare("SELECT 1 FROM notes WHERE id = ?").get(entityId)).length,
      });
    },
  });
  const progress = await download();
  const profileId = progress.profileId!;
  armed = true;
  const sync = engine(profileId);
  try {
    let status = await sync.syncOnce();
    assert.equal(status.lastError, null, JSON.stringify(status));
    assert.equal(acknowledged.length, 0, "新笔记还没落库，不能确认到它之后的位置");
    status = await sync.syncOnce();
    assert.equal(status.lastError, null, JSON.stringify(status));
  } finally { sync.stop(); }
  assert.ok(acknowledged.length > 0);
  assert.ok(acknowledged.every((item) => item.missing === 0 && item.local >= item.sequence), JSON.stringify(acknowledged));
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM notes WHERE id = 'note-late'"), 1);
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM asset_sync_bindings WHERE ready = 1"), 1);
});

test("DCC-004: local edits and local folders made before the binding reach the server in the same round", async () => {
  const { local, server, download, engine } = await setup();
  const progress = await download();
  local.prepare("UPDATE notes SET content = '本机修改', contentText = '本机修改', version = version + 1 WHERE id = 'note-10'").run();
  local.prepare("INSERT INTO attachment_folders (id, userId, name) VALUES ('local-folder', ?, '本机目录')").run(LOCAL_USER);
  const sync = engine(progress.profileId!);
  try {
    const status = await sync.syncOnce();
    assert.equal(status.lastError, null, JSON.stringify(status));
  } finally { sync.stop(); }
  assert.equal((server.prepare("SELECT content FROM notes WHERE id = 'note-10'").get() as { content: string }).content, "本机修改");
  assert.equal((server.prepare("SELECT name FROM attachment_folders WHERE id = 'local-folder'").get() as { name: string } | undefined)?.name, "本机目录");
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM sync_outbox"), 0);
});

test("DCC-004: a note edited on both sides before the folders are bound keeps the local text and one conflict", async () => {
  const { local, server, download, engine } = await setup();
  const { profileId } = await download();
  const edit = (db: Database.Database, id: string, text: string) =>
    db.prepare("UPDATE notes SET content = ?, contentText = ?, version = version + 1 WHERE id = ?").run(text, text, id);
  edit(server, "note-11", "服务器修改"); edit(local, "note-11", "本机修改");
  edit(server, "note-12", "只有服务器修改");
  const sync = engine(profileId!);
  try {
    const status = await sync.syncOnce();
    assert.equal(status.lastError, null, JSON.stringify(status));
  } finally { sync.stop(); }
  const text = (db: Database.Database, id: string) => (db.prepare("SELECT content FROM notes WHERE id = ?").get(id) as { content: string }).content;
  assert.equal(text(local, "note-11"), "本机修改");
  assert.equal(text(server, "note-11"), "服务器修改");
  assert.equal(text(local, "note-12"), "只有服务器修改");
  const conflicts = local.prepare("SELECT entityId, localPayload, remotePayload FROM sync_conflicts WHERE status = 'unresolved'")
    .all() as Array<{ entityId: string; localPayload: string; remotePayload: string }>;
  assert.deepEqual(conflicts.map((row) => [row.entityId, JSON.parse(row.localPayload).content, JSON.parse(row.remotePayload).content]),
    [["note-11", "本机修改", "服务器修改"]]);
});

test("DCC-006: asking for ids only returns the same entities as the full snapshot and hides what a member may not see", async () => {
  const { server, routes } = await setup();
  const member = "first-download-member", workspace = "first-download-space";
  const { createKnowledgeChild } = await import("../src/services/knowledgeTree");
  const { restrictKnowledgeNodeAccess } = await import("../src/services/knowledgeAccessPolicy");
  server.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(member, member);
  server.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, '空间', ?)").run(workspace, REMOTE_USER);
  for (const [userId, role] of [[REMOTE_USER, "owner"], [member, "editor"]]) {
    server.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES (?, ?, ?)").run(workspace, userId, role);
  }
  const create = (parentId: string | null, nodeType: "folder" | "markdown", title: string) =>
    createKnowledgeChild({ actorUserId: REMOTE_USER, workspaceId: workspace, parentId, nodeType, title, db: server });
  const open = create(null, "folder", "公开"), visible = create(open.id, "markdown", "公开笔记");
  const secret = create(null, "folder", "受限"), hidden = create(secret.id, "markdown", "受限笔记");
  restrictKnowledgeNodeAccess({ nodeId: secret.id, actorUserId: REMOTE_USER, db: server });

  const read = async (userId: string, query: string) => {
    const items: Array<{ entityType: string; entityId: string; payload?: unknown }> = [];
    let cursor = "";
    do {
      const response = await routes.request(`/snapshot?scopeKey=workspace:${workspace}&limit=2${query}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
        { headers: { "X-User-Id": userId } });
      assert.equal(response.status, 200, await response.clone().text());
      const page = await response.json() as { items: typeof items; nextCursor: string | null };
      items.push(...page.items);
      cursor = page.nextCursor ?? "";
    } while (cursor);
    return items;
  };
  const ids = (items: Array<{ entityType: string; entityId: string }>) => items.map((item) => `${item.entityType}:${item.entityId}`);
  for (const userId of [REMOTE_USER, member]) {
    const full = await read(userId, ""), outline = await read(userId, "&payloads="), notes = await read(userId, "&payloads=note");
    assert.deepEqual(ids(outline), ids(full));
    assert.deepEqual(ids(notes), ids(full));
    assert.ok(full.every((item) => item.payload));
    assert.ok(outline.every((item) => !("payload" in item)));
    assert.ok(notes.every((item) => Boolean(item.payload) === (item.entityType === "note")));
    assert.ok(ids(outline).includes(`note:${visible.resourceId}`));
    assert.equal(ids(outline).includes(`note:${hidden.resourceId}`), userId === REMOTE_USER);
  }
  const outsider = await routes.request(`/snapshot?scopeKey=workspace:${workspace}&payloads=`, { headers: { "X-User-Id": LOCAL_USER } });
  assert.equal(outsider.status, 403);
});

test("DCC-005: reading selected local entities matches reading everything and filtering", async () => {
  const { local, download } = await setup();
  await download();
  const { listLocalIds, readLocalState } = await import("../src/sync/bootstrap");
  local.prepare("INSERT INTO tags (id, userId, name) VALUES ('tag-1', ?, '标签')").run(LOCAL_USER);
  local.prepare("INSERT INTO note_tags (noteId, tagId) VALUES ('note-02', 'tag-1')").run();
  local.prepare("INSERT INTO tasks (id, userId, title) VALUES ('task-1', ?, '任务')").run(LOCAL_USER);
  local.prepare("INSERT INTO task_reminders (id, taskId, userId, offsetMinutes) VALUES ('reminder-1', 'task-1', ?, 5)").run(LOCAL_USER);
  local.prepare("INSERT INTO diaries (id, userId, contentText) VALUES ('diary-1', ?, '日记')").run(LOCAL_USER);
  local.prepare("INSERT INTO mindmaps (id, userId, title, data) VALUES ('map-1', ?, '脑图', '{}')").run(LOCAL_USER);
  local.prepare(`INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path)
    VALUES ('file-1', 'note-02', ?, 'a.png', 'image/png', 1, 'a.png')`).run(LOCAL_USER);
  for (const type of ["notebook", "tag", "note", "note_tag", "favorite", "attachment", "task", "task_reminder", "diary", "mindmap"] as const) {
    const all = readLocalState(local, LOCAL_USER, type);
    assert.ok(all.length > 0, `${type} 没有样本`);
    assert.deepEqual([...listLocalIds(local, LOCAL_USER, type)].sort(), all.map((item) => item.entityId).sort());
    const picked = [all[0].entityId, `${type}-missing:x`];
    assert.deepEqual(readLocalState(local, LOCAL_USER, type, picked), [all[0]]);
    assert.deepEqual(readLocalState(local, LOCAL_USER, type, []), []);
    assert.deepEqual(readLocalState(local, REMOTE_USER, type, picked), []);
  }
});

test("DCC-005: a larger page of notes compiles no extra statements, and one failing note undoes the whole page", async () => {
  const { local, download } = await setup();
  const { profileId } = await download();
  const { applyRemoteChanges } = await import("../src/sync/applyLocal");
  const page = (prefix: string, size: number, notebookId = "server-book") => Array.from({ length: size }, (_, index) => ({
    entityType: "note" as const, entityId: `${prefix}-${index}`, operation: "upsert" as const,
    payload: { notebookId, title: `${prefix} ${index}`, content: `${prefix}正文`, contentText: `${prefix}正文`, contentFormat: "markdown", version: 1 },
  }));
  const found = (text: string) => count(local, "SELECT COUNT(*) AS c FROM notes_search_fts WHERE notes_search_fts MATCH ?", `"${text}"`);
  const options = { userId: LOCAL_USER, profileId };

  // 逐篇编译语句、逐篇开保存点，曾让一万篇的首次下载多花十几秒。
  let calls = 0;
  for (const method of ["prepare", "transaction"] as const) {
    const original = local[method] as (...args: never[]) => unknown;
    Object.defineProperty(local, method, { configurable: true, value: (...args: never[]) => { calls += 1; return original.apply(local, args); } });
  }
  const cost = (prefix: string, size: number) => {
    calls = 0;
    applyRemoteChanges(local, page(prefix, size), options);
    return calls;
  };
  cost("预热", 1);
  assert.equal(cost("大批量", 40), cost("小批量", 2));
  assert.equal(found("大批量正文"), 40);

  // 同编号的记录已在本机别处：是另一个本机账号的就跳过，不改写对方的数据；在工作区里的说明归属对不上，整页撤回。
  // 核对用的语句是复用的，每一条都要按当前这行和当前账号重新判断，前面的成功了也不能放过后面的。
  const { runChangeFeedSuppressed } = await import("../src/sync/suppression");
  const foreignOwner = "foreign-local-owner";
  local.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(foreignOwner, foreignOwner, "x");
  local.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, ?, ?)").run("local-team", "团队", LOCAL_USER);
  // 这些记录代表已经同步好的内容，不是还没上传的本机修改。
  local.transaction(() => runChangeFeedSuppressed(local, () => {
    for (const [noteId, owner, workspaceId] of [["foreign-local-note", foreignOwner, null], ["team-note", LOCAL_USER, "local-team"]]) {
      local.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES (?, ?, ?, ?)").run(`${noteId}-book`, owner, workspaceId, "别处");
      local.prepare("INSERT INTO notes (id, userId, workspaceId, notebookId, title, content, contentText, contentFormat) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(noteId, owner, workspaceId, `${noteId}-book`, "别处", "别处的正文", "别处的正文", "markdown");
    }
  }))();
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM sync_outbox WHERE entityId IN ('foreign-local-note', 'team-note')"), 0);
  const elsewhere = () => local.prepare("SELECT * FROM notes WHERE id IN ('foreign-local-note', 'team-note') ORDER BY id").all();
  const before = elsewhere();
  const samePageAs = (entityId: string, prefix: string) => [...page(prefix, 2), { ...page(prefix, 1)[0], entityId }];

  const partial = applyRemoteChanges(local, samePageAs("foreign-local-note", "别人的编号"), options);
  assert.deepEqual([partial.applied, partial.skipped], [2, 1]);
  assert.equal(found("别人的编号正文"), 2);

  assert.throws(() => applyRemoteChanges(local, samePageAs("team-note", "归属不符"), options),
    (error: unknown) => (error as { code?: string; diagnostic?: { reason?: string } }).code === "DATA_STRUCTURE"
      && (error as { diagnostic?: { reason?: string } }).diagnostic?.reason === "WORKSPACE_TRANSFER_PARTIAL_PROOF");
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM notes WHERE id LIKE '归属不符%'"), 0);
  assert.equal(found("归属不符正文"), 0);
  assert.deepEqual(elsewhere(), before);

  assert.throws(() => applyRemoteChanges(local, [...page("半途失败", 3), ...page("缺目录", 1, "no-such-folder")], options));
  assert.equal(count(local, "SELECT COUNT(*) AS c FROM notes WHERE id LIKE '半途失败%'"), 0);
  assert.equal(found("半途失败正文"), 0);
});
