/**
 * 撤权团队空间「复制到个人空间」的附件回归（1.6.5），电脑一侧。
 *
 * 修复前：复制出的附件行带着团队的 workspaceId，从不登记上传（元数据回流后还被记成 synced）；
 * 笔记正文仍指向团队附件，连执行复制的电脑都打不开。修复迁移负责已经复制过的旧记录。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";
import * as Y from "yjs";
import { mountDesktopSync } from "./helpers/desktopRuntime";

process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const USER = "copy-user";
const WORKSPACE = "copy-team";
const SCOPE = `workspace:${WORKSPACE}`;

let db: Database.Database;
let sync: typeof import("../src/sync/index.js");
let storage: typeof import("../src/services/attachment-storage");
let copy: typeof import("../src/sync/workspaceScopes").copyWorkspaceScopeToPersonal;
let migrations: typeof import("../src/db/migrations").MIGRATIONS;
let profileId = "";

const url = (id: string) => `/api/attachments/${id}`;
const richText = (...ids: string[]) =>
  JSON.stringify({ type: "doc", content: ids.map((id) => ({ type: "image", attrs: { src: url(id) } })) });
const row = (sql: string, ...params: unknown[]) => db.prepare(sql).get(...params) as Record<string, any> | undefined;
const rows = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as Array<Record<string, any>>;
const noteRow = (id: string) => row("SELECT * FROM notes WHERE id = ?", id)!;
const attachmentRow = (id: string) => row("SELECT * FROM attachments WHERE id = ?", id)!;
const uploadState = (id: string) => row("SELECT status, remoteOnly, remoteConfirmed FROM attachment_sync_state WHERE attachmentId = ?", id);

function notebook(workspaceId: string | null) {
  const id = randomUUID();
  db.prepare("INSERT INTO notebooks (id, userId, workspaceId, name) VALUES (?, ?, ?, '本子')").run(id, USER, workspaceId);
  return id;
}

function note(notebookId: string, workspaceId: string | null, content: string, extra: { title?: string; format?: string; text?: string } = {}) {
  const id = randomUUID();
  db.prepare(`INSERT INTO notes (id, userId, workspaceId, notebookId, title, content, contentText, contentFormat)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, USER, workspaceId, notebookId, extra.title ?? "笔记", content, extra.text ?? "", extra.format ?? "tiptap-json");
  return id;
}

/** 直接写一行附件；`downloaded: false` 表示内容还没下载到本机。 */
async function attachment(noteId: string, workspaceId: string | null, options: { id?: string; path?: string; downloaded?: boolean } = {}) {
  const id = options.id ?? randomUUID();
  const path = options.path ?? (options.downloaded === false ? `pending-sync:${id}` : `2026/12/${id}.bin`);
  if (options.downloaded !== false && !options.path) await storage.writeAttachmentObject(path, randomBytes(64));
  db.prepare(`INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, workspaceId)
    VALUES (?, ?, ?, 'file.bin', 'application/octet-stream', 64, ?, ?)`).run(id, noteId, USER, path, workspaceId);
  return { id, path };
}

/** 团队内容已经同步到本机、随后被移出团队：本机副本原样保留。 */
function revokedDevice(): void {
  db.exec(`
    DELETE FROM sync_conflicts; DELETE FROM sync_outbox; DELETE FROM sync_state; DELETE FROM sync_workspace_scopes;
    DELETE FROM sync_profile_devices; DELETE FROM sync_device_identity; DELETE FROM sync_devices; DELETE FROM sync_profiles;
    DELETE FROM mindmaps; DELETE FROM attachments; DELETE FROM notes; DELETE FROM notebooks;
  `);
  profileId = sync.createProfile(db, { name: "NAS", serverUrl: "http://nas.test", localUserId: USER }).id;
  sync.switchActiveProfile(db, profileId);
  sync.ensureDevice(db, { profileId, platform: "darwin" });
  sync.markBootstrapReady(db, profileId, 0);
  db.prepare(`INSERT INTO sync_workspace_scopes (profileId, scopeKey, workspaceId, workspaceName, role, canWrite, accessStatus)
    VALUES (?, ?, ?, '团队', 'editor', 0, 'access_revoked')`).run(profileId, SCOPE, WORKSPACE);
}

const outboxFor = (entityType: string, entityId: string) =>
  rows("SELECT operation, baseVersion, payload FROM sync_outbox WHERE entityType = ? AND entityId = ? ORDER BY rowid", entityType, entityId)
    .map((item) => ({ ...item, payload: item.payload ? JSON.parse(item.payload) : null }));

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap");
  const schema = await import("../src/db/schema");
  db = schema.getDb();
  sync = await import("../src/sync/index.js");
  storage = await import("../src/services/attachment-storage");
  copy = (await import("../src/sync/workspaceScopes")).copyWorkspaceScopeToPersonal;
  migrations = (await import("../src/db/migrations")).MIGRATIONS;
  storage.ensureAttachmentsDir();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(USER, USER);
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES (?, '团队', ?)").run(WORKSPACE, USER);
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('copy-active', '在职团队', ?)").run(USER);
});

test("DCC-001: copying a revoked team space gives the copies their own uploadable attachments", async () => {
  revokedDevice();
  const team = notebook(WORKSPACE);
  const first = note(team, WORKSPACE, "{}", { title: "甲" });
  const second = note(team, WORKSPACE, "{}", { title: "乙", format: "markdown" });
  const own = await attachment(first, WORKSPACE);
  const other = await attachment(second, WORKSPACE);
  const notDownloaded = await attachment(first, WORKSPACE, { downloaded: false });
  // 甲还引用了乙的附件；乙是 Markdown，正文和纯文本里都有链接。
  db.prepare("UPDATE notes SET content = ?, contentText = ? WHERE id = ?")
    .run(richText(own.id, other.id, notDownloaded.id), `图 ${url(own.id)}`, first);
  db.prepare("UPDATE notes SET content = ?, contentText = ? WHERE id = ?")
    .run(`![图](${url(other.id)})`, `![图](${url(other.id)})`, second);
  db.prepare("INSERT INTO mindmaps (id, userId, workspaceId, title, data) VALUES (?, ?, ?, '导图', ?)")
    .run(randomUUID(), USER, WORKSPACE, JSON.stringify({ root: { image: url(own.id) } }));
  const originals = rows("SELECT * FROM notes WHERE workspaceId = ? ORDER BY id", WORKSPACE);
  db.prepare("DELETE FROM sync_outbox").run();

  const copied = copy(db, WORKSPACE, USER);
  assert.equal(copied.attachments, 2, "没下载到本机的附件不复制");

  const personal = (title: string) => row("SELECT * FROM notes WHERE workspaceId IS NULL AND title = ?", `${title}（工作区副本）`)!;
  const [copyFirst, copySecond] = [personal("甲"), personal("乙")];
  const copyOf = (original: { path: string }) =>
    row("SELECT * FROM attachments WHERE path = ? AND workspaceId IS NULL", original.path)!;
  const [copyOwn, copyOther] = [copyOf(own), copyOf(other)];
  assert.equal(copyOwn.noteId, copyFirst.id);
  assert.equal(copyOther.noteId, copySecond.id);

  assert.equal(copyFirst.content, richText(copyOwn.id, copyOther.id, notDownloaded.id), "正文改指向复制出的附件");
  assert.equal(copyFirst.contentText, `图 ${url(copyOwn.id)}`);
  assert.equal(copySecond.content, `![图](${url(copyOther.id)})`);
  assert.match(row("SELECT data FROM mindmaps WHERE workspaceId IS NULL")!.data, new RegExp(copyOwn.id));
  assert.deepEqual(rows("SELECT * FROM notes WHERE workspaceId = ? ORDER BY id", WORKSPACE), originals, "团队原件不动");

  for (const file of [copyOwn, copyOther]) {
    assert.deepEqual(uploadState(file.id), { status: "pending", remoteOnly: 0, remoteConfirmed: 0 });
    const [pushed] = outboxFor("attachment", file.id);
    assert.equal(pushed.payload.workspaceId ?? null, null);
  }
  const references = rows("SELECT attachmentId, noteId FROM attachment_references WHERE noteId IN (?, ?)", copyFirst.id, copySecond.id)
    .map((item) => `${item.attachmentId}@${item.noteId}`).sort();
  // 引用表照实记录正文：没复制的那个仍指向团队附件。
  assert.deepEqual(references, [
    `${copyOwn.id}@${copyFirst.id}`, `${copyOther.id}@${copyFirst.id}`, `${notDownloaded.id}@${copyFirst.id}`,
    `${copyOther.id}@${copySecond.id}`,
  ].sort());
});

test("DCC-001: copies made by an older version are relinked and queued for upload once", async () => {
  revokedDevice();
  const team = notebook(WORKSPACE);
  const teamNote = note(team, WORKSPACE, "{}");
  const [echoed, waiting] = [await attachment(teamNote, WORKSPACE), await attachment(teamNote, WORKSPACE)];
  db.prepare("UPDATE notes SET content = ? WHERE id = ?").run(richText(echoed.id, waiting.id), teamNote);

  // 旧版本复制后的样子：副本正文仍指向团队附件。
  const mine = notebook(null);
  const copyNote = note(mine, null, richText(echoed.id, waiting.id), { title: "笔记（工作区副本）" });
  const markdownCopy = note(mine, null, `![图](${url(echoed.id)})`, { title: "随笔", format: "markdown" });
  // 元数据已经回流：workspaceId 被服务端覆盖为空，状态假 synced。
  const echoedCopy = await attachment(copyNote, null, { path: echoed.path });
  db.prepare("INSERT OR REPLACE INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly) VALUES (?, ?, 'synced', 0)")
    .run(echoedCopy.id, profileId);
  // 还没回流：仍带团队的 workspaceId，没有上传状态。
  const waitingCopy = await attachment(copyNote, WORKSPACE, { path: waiting.path });
  db.prepare("DELETE FROM attachment_sync_state WHERE attachmentId = ?").run(waitingCopy.id);
  // 与团队附件无关的个人附件，不能被重传。
  const unrelated = await attachment(copyNote, null);
  db.prepare("INSERT OR REPLACE INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly) VALUES (?, ?, 'synced', 0)")
    .run(unrelated.id, profileId);
  // Markdown 副本打开过：协同状态里还是旧链接。
  const doc = new Y.Doc();
  doc.getText("content").insert(0, `![图](${url(echoed.id)}) 之后手写的内容`);
  db.prepare("INSERT INTO note_ysnapshots (noteId, snapshot_blob, updatesMergedTo) VALUES (?, ?, 0)")
    .run(markdownCopy, Buffer.from(Y.encodeStateAsUpdate(doc)));
  // 仍在协作的团队空间：个人笔记引用团队附件、两处共用同一文件，都不是复制残留。
  db.prepare(`INSERT INTO sync_workspace_scopes (profileId, scopeKey, workspaceId, workspaceName, role, canWrite, accessStatus)
    VALUES (?, 'workspace:copy-active', 'copy-active', '在职团队', 'editor', 1, 'active')`).run(profileId);
  const activeFile = await attachment(note(notebook("copy-active"), "copy-active", "{}"), "copy-active");
  const keptNote = note(mine, null, richText(activeFile.id), { title: "引用在职团队图片" });
  const keptFile = await attachment(keptNote, null, { path: activeFile.path });
  db.prepare("INSERT OR REPLACE INTO attachment_sync_state (attachmentId, profileId, status, remoteOnly) VALUES (?, ?, 'synced', 0)")
    .run(keptFile.id, profileId);
  db.prepare("DELETE FROM sync_outbox").run();
  const before = noteRow(copyNote);
  const keptBefore = noteRow(keptNote);
  const teamBefore = noteRow(teamNote);

  const migration = migrations.find((item) => item.name === "copied-workspace-attachment-repair");
  assert.ok(migration, "缺少复制副本修复迁移");
  db.transaction(() => migration.up(db as never))();

  assert.equal(noteRow(copyNote).content, richText(echoedCopy.id, waitingCopy.id));
  assert.equal(noteRow(copyNote).version, before.version + 1);
  assert.equal(noteRow(markdownCopy).content, `![图](${url(echoedCopy.id)})`);
  assert.deepEqual(noteRow(teamNote), teamBefore, "团队原件不动");
  for (const file of [echoedCopy, waitingCopy]) {
    assert.equal(attachmentRow(file.id).workspaceId, null);
    assert.deepEqual(uploadState(file.id), { status: "pending", remoteOnly: 0, remoteConfirmed: 0 });
  }
  assert.equal(uploadState(unrelated.id)?.status, "synced");
  assert.equal(uploadState(keptFile.id)?.status, "synced");
  assert.deepEqual(noteRow(keptNote), keptBefore);
  const [pushed] = outboxFor("note", copyNote);
  assert.equal(pushed.baseVersion, before.version, "按原版本号推送，不覆盖别处的修改");
  assert.equal(pushed.payload.content, richText(echoedCopy.id, waitingCopy.id));
  assert.ok(row("SELECT 1 FROM attachment_references WHERE attachmentId = ? AND noteId = ?", echoedCopy.id, copyNote));

  const rebuilt = new Y.Doc();
  Y.applyUpdate(rebuilt, row("SELECT snapshot_blob FROM note_ysnapshots WHERE noteId = ?", markdownCopy)!.snapshot_blob);
  for (const update of rows("SELECT update_blob FROM note_yupdates WHERE noteId = ? ORDER BY id", markdownCopy)) {
    Y.applyUpdate(rebuilt, update.update_blob);
  }
  assert.equal(rebuilt.getText("content").toString(), `![图](${url(echoedCopy.id)}) 之后手写的内容`, "协同状态只换链接");

  const versions = rows("SELECT id, version FROM notes ORDER BY id");
  db.transaction(() => migration.up(db as never))();
  assert.deepEqual(rows("SELECT id, version FROM notes ORDER BY id"), versions, "再跑一遍不改任何笔记");
});

test("DCC-001 / DCC-007: copied diaries own their attachments, and deleting the original keeps their files", async () => {
  revokedDevice();
  db.exec("DELETE FROM diary_attachments; DELETE FROM diaries;");
  const diaryId = randomUUID();
  const image = randomUUID();
  const missing = randomUUID();
  const file = randomUUID();
  db.prepare("INSERT INTO diaries (id, userId, contentText, mood, images, media, attachments, workspaceId) VALUES (?, ?, '团队说说', '', ?, ?, ?, ?)")
    .run(diaryId, USER, JSON.stringify([image, missing]), JSON.stringify([{ id: image, type: "image" }, { id: missing, type: "image" }]),
      JSON.stringify([{ id: file, filename: "合同.pdf", mimeType: "application/pdf", size: 3 }]), WORKSPACE);
  const paths = { [image]: `2026/12/diary-${image}.png`, [file]: `2026/12/diary-${file}.pdf` };
  for (const [id, kind] of [[image, "media"], [file, "file"]]) {
    await storage.writeAttachmentObject(paths[id], randomBytes(32));
    db.prepare("INSERT INTO diary_attachments (id, diaryId, userId, workspaceId, mimeType, size, path, kind) VALUES (?, ?, ?, ?, 'image/png', 32, ?, ?)")
      .run(id, diaryId, USER, WORKSPACE, paths[id], kind);
  }

  copy(db, WORKSPACE, USER);
  const personal = row("SELECT * FROM diaries WHERE workspaceId IS NULL AND contentText = '团队说说'")!;
  const media = JSON.parse(personal.media) as Array<{ id: string }>;
  const files = JSON.parse(personal.attachments) as Array<{ id: string }>;
  assert.deepEqual(JSON.parse(personal.images), media.map((item) => item.id));
  assert.equal(media[1].id, missing, "没下载到本机的附件保持原引用");
  assert.notEqual(media[0].id, image);
  assert.notEqual(files[0].id, file);
  const copies = rows("SELECT id, diaryId, workspaceId, path FROM diary_attachments WHERE diaryId = ? ORDER BY kind DESC", personal.id);
  assert.deepEqual(copies, [
    { id: media[0].id, diaryId: personal.id, workspaceId: null, path: paths[image] },
    { id: files[0].id, diaryId: personal.id, workspaceId: null, path: paths[file] },
  ]);

  // 原件经网页接口删除：两份共用的文件保留给副本。
  const { default: diaryRouter } = await import("../src/routes/diary");
  const app = new Hono();
  app.route("/api/diary", diaryRouter);
  const workspaceRole = db.prepare("INSERT OR IGNORE INTO workspace_members(workspaceId,userId,role) VALUES (?, ?, 'owner')");
  workspaceRole.run(WORKSPACE, USER);
  const removed = await app.request(`/api/diary/${diaryId}`, { method: "DELETE", headers: { "X-User-Id": USER } });
  assert.equal(removed.status, 200);
  for (const path of Object.values(paths)) assert.ok((await storage.readAttachmentObject(path))?.length, path);
  // 副本也删掉后，文件不再有记录使用，随之清理。
  assert.equal((await app.request(`/api/diary/${personal.id}`, { method: "DELETE", headers: { "X-User-Id": USER } })).status, 200);
  for (const path of Object.values(paths)) assert.equal(await storage.readAttachmentObject(path).catch(() => null), null, path);
  db.prepare("DELETE FROM workspace_members WHERE workspaceId = ? AND userId = ?").run(WORKSPACE, USER);
});


test("legacy revoked recovery separates 2076/29 across scopes, exports only owned retained intents and copies reverse-ordered trees exactly once", async () => {
  revokedDevice();
  const { SYNC_PERSONAL_SCOPE_KEY: personal } = await import("../src/sync/constants");
  const root = notebook(WORKSPACE), child = notebook(WORKSPACE), grandchild = notebook(WORKSPACE);
  db.prepare("UPDATE notebooks SET parentId=?, name='child', createdAt='2020-02-01' WHERE id=?").run(root, child);
  db.prepare("UPDATE notebooks SET parentId=?, name='grandchild', createdAt='2020-01-01' WHERE id=?").run(child, grandchild);
  db.prepare("UPDATE notebooks SET name='root', createdAt='2020-03-01' WHERE id=?").run(root);
  note(grandchild, WORKSPACE, "independent local content", { title: "historical-note", format: "markdown" });
  db.prepare("UPDATE notebooks SET isDeleted=1,deletedAt='2020-04-01' WHERE id=?").run(root);
  db.prepare("DELETE FROM sync_outbox").run();
  db.prepare("DELETE FROM sync_conflicts").run();
  const deviceId = sync.getInstallationDeviceId(db);
  const [personalConflicts, revokedConflicts] = [[], []] as [string[], string[]];
  db.transaction(() => {
    for (const [scopeKey, pending, conflicts, conflictIds] of [[personal, 1706, 2, personalConflicts], [SCOPE, 370, 27, revokedConflicts]] as const) {
      for (let i=0; i<pending; i++) sync.enqueueMutation(db,{profileId, scopeKey, deviceId, entityType:"knowledge_tree_node",entityId:`pending-${scopeKey}-${i}`,operation:"upsert",payload:{ marker:`local-${i}` }});
      for (let i=0; i<conflicts; i++) conflictIds.push(sync.recordConflict(db,{profileId,scopeKey,entityType:"knowledge_tree_node",entityId:`conflict-${scopeKey}-${i}`,localPayload:{ marker:"local" },remotePayload:{ marker:"remote" }}));
    }
  })();
  const api = mountDesktopSync((await import("../src/routes/sync-local")).default);
  const req = (path: string, method = "GET", body?: unknown, userId = USER) => api.request("/api/sync/local"+path,{method,headers:{"X-User-Id":userId,"Content-Type":"application/json"},...(body ? {body:JSON.stringify(body)} : {})});
  const outboxBefore = rows("SELECT * FROM sync_outbox WHERE profileId=? ORDER BY rowid", profileId);
  const conflictsBefore = rows("SELECT * FROM sync_conflicts WHERE profileId=? ORDER BY rowid", profileId);
  const conflictsResponse = await req("/conflicts");
  assert.equal(conflictsResponse.status,200);
  const list = await conflictsResponse.json() as any;
  assert.equal(list.total,29);
  assert.equal(list.recovery.activePendingMutations,1706);
  assert.equal(list.recovery.frozenPendingMutations,370);
  assert.equal(list.recovery.activeConflicts,2);
  assert.equal(list.recovery.frozenConflicts,27);
  assert.equal(list.items.filter((item:any)=>item.scopeDisposition==="access_revoked").length,27);
  assert.equal((await req("/knowledge-tree/repair/preview","POST",{strategy:"keep-remote",conflictIds:[personalConflicts[0],revokedConflicts[0]]})).status,409);
  assert.equal((await req("/conflicts/"+revokedConflicts[0]+"/resolve","POST",{resolution:"keep-local"})).status,409);
  const scopeList = await (await req("/scopes")).json() as any;
  assert.equal(scopeList.profileId,profileId);
  assert.equal(scopeList.recovery.frozenPendingMutations,370);
  assert.equal(scopeList.recovery.frozenConflicts,27);
  const scopeSummary = scopeList.items.find((item:any) => item.scopeKey === SCOPE);
  assert.equal(scopeSummary.profileId,profileId);
  assert.equal(scopeSummary.accessStatus,"access_revoked");
  assert.equal(scopeSummary.pendingMutations,370);
  assert.equal(scopeSummary.inflightMutations,0);
  assert.equal(scopeSummary.conflictCount,27);
  assert.ok("lastSyncAt" in scopeSummary);
  const otherScopes = await (await req("/scopes","GET",undefined,"other-account")).json() as any;
  assert.deepEqual(otherScopes,{profileId:null,items:[]});
  const exportPath = "/scopes/"+encodeURIComponent(SCOPE)+"/export";
  assert.equal((await req(exportPath,"GET",undefined,"other-account")).status,403);
  assert.equal((await req(exportPath+"?profileId=wrong-profile")).status,409);
  assert.equal((await req("/scopes/"+encodeURIComponent(SCOPE)+"/copy-to-personal?profileId=wrong-profile","POST")).status,409);
  assert.equal((await req(exportPath+"?profileId="+encodeURIComponent(profileId))).status,200);
  const exported = await (await req(exportPath)).json() as any;
  assert.equal(exported.recovery.pendingMutations.length,370);
  assert.equal(exported.recovery.conflicts.length,27);
  assert.equal(JSON.parse(exported.recovery.conflicts[0].remotePayload).marker,"remote");
  const result = await req("/scopes/"+encodeURIComponent(SCOPE)+"/copy-to-personal","POST");
  assert.equal(result.status,200,await result.clone().text());
  const first = await result.json() as any;
  assert.equal(first.copied.notebooks,3);
  const copies = rows("SELECT * FROM notebooks WHERE workspaceId IS NULL AND userId=? ORDER BY name",USER);
  const copiedRoot = copies.find(r=>r.name.startsWith("root"));
  const copiedChild = copies.find(r=>r.name.startsWith("child"));
  const copiedGrandchild = copies.find(r=>r.name.startsWith("grandchild"));
  assert.equal(copiedRoot?.isDeleted,1);
  assert.equal(copiedChild?.parentId,copiedRoot?.id);
  assert.equal(copiedGrandchild?.parentId,copiedChild?.id);
  assert.equal(row("SELECT content FROM notes WHERE notebookId=?",copiedGrandchild?.id)?.content,"independent local content");
  const retry = await (await req("/scopes/"+encodeURIComponent(SCOPE)+"/copy-to-personal","POST")).json() as any;
  assert.equal(retry.copied.alreadyCopied,true);
  assert.equal(rows("SELECT * FROM notebooks WHERE workspaceId IS NULL AND userId=?",USER).length,3);
  for(const item of outboxBefore) assert.deepEqual(row("SELECT * FROM sync_outbox WHERE id=?",item.id),item);
  assert.deepEqual(rows("SELECT * FROM sync_conflicts WHERE profileId=? ORDER BY rowid",profileId),conflictsBefore);
});
