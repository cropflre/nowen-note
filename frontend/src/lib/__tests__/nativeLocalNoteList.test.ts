import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api, getCurrentWorkspace } from "../api";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "../knowledgeTreeApi";
import { installMobileLocalFirstBridge } from "../mobileLocalFirstBridge";
import { NativeLocalRepository } from "../nativeLocalRepository";
import { MOBILE_SYNC_STATUS_CHANGED_EVENT } from "../mobileSyncStatus";
import { readNativeNoteSyncReceipt, nativeReceiptKey } from "../mobileNoteSyncReceipt";
import type { NativeDatabase } from "../nativeDatabase";
import { listLegacyFavoriteIds, prepareLegacyFavorites } from "../nativeLegacyFavorites";
import { getLegacyFavoritesSource } from "../legacyFavoritesPrompt";

interface SqliteDatabase {
  run(sql: string, values?: unknown[]): void;
  getRowsModified(): number;
  prepare(sql: string): { bind(values: unknown[]): void; step(): boolean; getAsObject(): Record<string, unknown>; free(): void };
  close(): void;
}
const require = createRequire(import.meta.url);
const initSqlJs = require("sql.js") as (options: { wasmBinary: Uint8Array }) => Promise<{ Database: new () => SqliteDatabase }>;
let SQLite: Awaited<ReturnType<typeof initSqlJs>>;
let sqlite: SqliteDatabase;
let db: NativeDatabase;
let repository: NativeLocalRepository;
let bridgeResults: unknown[][];

beforeAll(async () => { SQLite = await initSqlJs({ wasmBinary: readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")) }); });
beforeEach(async () => {
  sqlite = new SQLite.Database();
  bridgeResults = [];
  db = {
    async run(sql, values = []) { sqlite.run(sql, values); return { changes: sqlite.getRowsModified() }; },
    async query<T>(sql: string, values: unknown[] = []) {
      const statement = sqlite.prepare(sql);
      try {
        statement.bind(values);
        const rows: T[] = [];
        while (statement.step()) rows.push(statement.getAsObject() as T);
        // Capture the raw query result that the native bridge would serialize.
        bridgeResults.push(rows);
        return rows;
      } finally { statement.free(); }
    },
    async transaction(work) { return work(db); },
    async close() { sqlite.close(); },
  };
  const source = readFileSync(require.resolve("../nativeDatabase.ts"), "utf8");
  const scopeCheck = source.match(/const SCOPE_CHECK = `([\s\S]*?)`;/)![1];
  const entityTypes = source.match(/const ENTITY_TYPE_CHECK = `([\s\S]*?)`;/)![1];
  for (const [, sql] of source.matchAll(/`(CREATE TABLE IF NOT EXISTS [\s\S]*?)`/g)) {
    sqlite.run(sql.replaceAll("${SCOPE_CHECK}", scopeCheck).replaceAll("${ENTITY_TYPE_CHECK}", entityTypes));
  }
  await db.run("INSERT INTO notebooks (id,userId,name,createdAt,updatedAt) VALUES ('book','user','Book','now','now')");
  repository = new NativeLocalRepository({ db, attachments: {} as never, accountId: "account", userId: "user", getScopeKey: () => "personal" });
});
afterEach(async () => { await db.close(); });

async function insertNote(id: string, content = "full body", contentText = "preview", title = id) {
  await db.run(`INSERT INTO notes (id,userId,notebookId,title,content,contentText,contentFormat,colorMark,isPinned,isFavorite,version,sortOrder,createdAt,updatedAt)
    VALUES (?,'user','book',?,?,?,'markdown','blue',1,0,7,3,'created','updated')`, [id,title,content,contentText]);
  await db.run("INSERT INTO favorites (userId,noteId,createdAt) VALUES ('user',?,'now')", [id]);
}

describe("PR #821 native committed-write receipt notifications", () => {
  it("refreshes both Markdown and rich-text notes only after new Outbox commits", async () => {
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','A','https://example.com','user',1,'now','now')");
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','now')");
    for (const format of ["markdown", "tiptap-json"]) {
    const noteId = "receipt-" + format;
    await insertNote(noteId);
    await db.run("UPDATE notes SET contentFormat=? WHERE id=?", [format, noteId]);
    await db.run("INSERT INTO native_runtime_meta (key,value,updatedAt) VALUES (?,?,?)", [
      nativeReceiptKey("profile", noteId),
      JSON.stringify({ mutationId:"previous-ack", serverVersion:7 }), "now",
    ]);
    expect((await readNativeNoteSyncReceipt(db, "profile", noteId)).phase).toBe("confirmed");
    const observed: Array<Promise<string>> = [];
    const onChanged = () => observed.push(
      readNativeNoteSyncReceipt(db, "profile", noteId).then((result) => result.phase),
    );
    window.addEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, onChanged);
    try {
      await repository.notes.update(noteId, { content:"new local text" });
      expect(observed).toHaveLength(1);
      expect(await observed[0]).toBe("pending");
      const rows = await db.query<{mutationId:string}>(
        "SELECT mutationId FROM sync_outbox WHERE entityType='note' AND entityId=?", [noteId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].mutationId).not.toBe("previous-ack");
    } finally {
      window.removeEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, onChanged);
    }
    }
  });
});

describe("native attachment upload source", () => {
  it("DCC-007: attachment mutations tell the server whether the file was uploaded by hand", async () => {
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','A','https://example.com','user',1,'now','now')");
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','now')");
    await insertNote("holder");
    const files = {
      save: async ({ attachmentId: id }: { attachmentId: string }) =>
        ({ attachmentId:id, path:`files/${id}`, size:3, sha256:"abc", mtime:0, uri:`file:///${id}` }),
      resolveUrl: async () => null,
      remove: async () => undefined,
    };
    const writer = new NativeLocalRepository({ db, attachments: files as never, accountId: "account", userId: "user", getScopeKey: () => "personal" });
    await writer.attachments.save({ id:"inline", noteId:"holder", filename:"photo.jpg", mimeType:"image/jpeg", blob:new Blob(["img"]) });
    await writer.attachments.save({ id:"manual", noteId:"holder", filename:"contract.pdf", mimeType:"application/pdf", blob:new Blob(["pdf"]), uploadSource:"file_manager" });
    const rows = await db.query<{ entityId: string; payload: string }>("SELECT entityId,payload FROM sync_outbox WHERE entityType='attachment'");
    const payloads = new Map(rows.map((row) => [row.entityId, JSON.parse(row.payload) as Record<string, unknown>]));
    // 缺少这个键会被服务端当成旧客户端的「来源未知」，手机上的每张图都不能再自动清理。
    expect(payloads.get("inline")).toHaveProperty("uploadSource", null);
    expect(payloads.get("manual")).toHaveProperty("uploadSource", "file_manager");
  });
});

describe("files shared from other apps", () => {
  it("DCC-007: 手机上已有的文件不读进网页，直接成为等待上传的附件", async () => {
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','A','https://example.com','user',1,'now','now')");
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','now')");
    await insertNote("target");
    const copied: unknown[] = [];
    const files = {
      copyIn: async (input: { attachmentId: string; size: number; sha256: string }) => { copied.push(input); return { attachmentId:input.attachmentId, path:`files/${input.attachmentId}`, size:input.size, sha256:input.sha256, mtime:0, uri:"" }; },
      resolveUrl: async () => null,
      remove: async () => undefined,
    };
    const writer = new NativeLocalRepository({ db, attachments: files as never, accountId: "account", userId: "user", getScopeKey: () => "personal" });
    await writer.attachments.save({ id:"shared", noteId:"target", filename:"clip.mp4", mimeType:"video/mp4", file:{ path:"pending-share-imports/p/i.mp4", size:9, sha256:"def" } });
    expect(copied).toEqual([{ attachmentId:"shared", path:"pending-share-imports/p/i.mp4", size:9, sha256:"def" }]);
    expect(await db.query("SELECT noteId,filename,mimeType,size,hash,available,transferStatus FROM attachments WHERE id='shared'"))
      .toEqual([{ noteId:"target", filename:"clip.mp4", mimeType:"video/mp4", size:9, hash:"def", available:1, transferStatus:"pending_upload" }]);
    expect(await db.query("SELECT operation FROM sync_outbox WHERE entityType='attachment' AND entityId='shared'")).toEqual([{ operation:"upsert" }]);
  });
});

describe("native receipt attachment upload evidence", () => {
  const phase = async (noteId: string) => (await readNativeNoteSyncReceipt(db, "profile", noteId)).phase;
  const setTransfer = (id: string, status: string, available = 1) =>
    db.run("UPDATE attachments SET transferStatus=?,available=? WHERE id=?", [status, available, id]);
  /** A note whose own mutation is already ACKed, plus an image saved through the real repository. */
  async function ackedNoteWithImage(noteId: string, attachmentId: string) {
    await insertNote(noteId);
    await db.run("INSERT INTO native_runtime_meta (key,value,updatedAt) VALUES (?,?,?)", [
      nativeReceiptKey("profile", noteId), JSON.stringify({ mutationId:"note-ack", serverVersion:9 }), "now",
    ]);
    const files = {
      save: async ({ attachmentId: id }: { attachmentId: string }) =>
        ({ attachmentId:id, path:`files/${id}`, size:3, sha256:"abc", mtime:0, uri:`file:///${id}` }),
      resolveUrl: async () => null,
      remove: async () => undefined,
    };
    const writer = new NativeLocalRepository({ db, attachments: files as never, accountId: "account", userId: "user", getScopeKey: () => "personal" });
    await writer.attachments.save({ id:attachmentId, noteId, filename:"photo.jpg", mimeType:"image/jpeg", blob:new Blob(["img"]) });
  }
  beforeEach(async () => {
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','A','https://example.com','user',1,'now','now')");
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','now')");
  });

  it("keeps the native receipt pending until this note's attachment bytes reach the server", async () => {
    await ackedNoteWithImage("photo-note", "photo");
    // The attachment metadata mutation is still queued.
    expect(await phase("photo-note")).toBe("pending");
    // Metadata ACK dequeues the mutation, but the bytes are still only on this device.
    await db.run("DELETE FROM sync_outbox WHERE entityType='attachment' AND entityId='photo'");
    expect(await phase("photo-note")).toBe("pending");
    await setTransfer("photo", "uploading");
    expect(await phase("photo-note")).toBe("pending");
    await setTransfer("photo", "uploaded");
    expect(await readNativeNoteSyncReceipt(db, "profile", "photo-note")).toMatchObject({
      phase: "confirmed", acknowledgedRevision: 9,
    });
  });

  it("reports a failed attachment upload as a sync error, not cloud confirmation", async () => {
    await ackedNoteWithImage("photo-note", "photo");
    await db.run("UPDATE sync_outbox SET status='failed',lastError='NETWORK_UNAVAILABLE' WHERE entityType='attachment'");
    expect(await phase("photo-note")).toBe("error");
    await db.run("DELETE FROM sync_outbox WHERE entityType='attachment'");
    // Upload failed while the local bytes are still available for retry.
    await setTransfer("photo", "failed");
    expect(await phase("photo-note")).toBe("error");
    await db.run("INSERT INTO sync_conflicts (id,profileId,scopeKey,entityType,entityId,createdAt) VALUES ('conflict','profile','personal','note','photo-note','now')");
    expect(await phase("photo-note")).toBe("conflict");
  });

  it("ignores download-only attachment states and other notes' uploads", async () => {
    await ackedNoteWithImage("photo-note", "photo");
    await ackedNoteWithImage("other-note", "other-photo");
    await db.run("DELETE FROM sync_outbox WHERE entityType='attachment'");
    await setTransfer("photo", "uploaded");
    expect(await phase("photo-note")).toBe("confirmed");
    expect(await phase("other-note")).toBe("pending");
    // The server already holds these bytes; only this device's copy is missing.
    for (const status of ["pending_download", "downloading", "failed", "remote"]) {
      await setTransfer("photo", status, 0);
      expect(await phase("photo-note")).toBe("confirmed");
    }
    await setTransfer("photo", "ready");
    expect(await phase("photo-note")).toBe("confirmed");
  });
});

describe("移动端目录筛选", () => {
  let restore: (() => void) | undefined;
  beforeEach(async () => {
    vi.stubGlobal("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android" });
    localStorage.clear();
    await db.run(`INSERT INTO notebooks (id,userId,name,parentId,createdAt,updatedAt) VALUES
      ('child','user','子目录','book','now','now'), ('other','user','其他',NULL,'now','now')`);
    for (const id of ["direct", "nested", "outside"]) await insertNote(id);
    await db.run("UPDATE notes SET notebookId='child', updatedAt='a' WHERE id='nested'");
    await db.run("UPDATE notes SET notebookId='other', updatedAt='z' WHERE id='outside'");
  });
  afterEach(() => {
    restore?.();
    restore = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const ids = async (params?: Record<string, string>) => (await api.getNotes(params)).map((item) => item.id);
  const node = (id: string, parentId: string | null, resourceId: string, resourceType = "note") => ({
    id, parentId, resourceId, resourceType, workspaceId: null, isDeleted: 0, isPasswordProtected: 0,
    access: { capabilities: { canView: true } },
  }) as KnowledgeTreeNode;

  it("DCC-009: 仅此设备按目录筛选后再分页，切换目录和全部笔记不残留筛选", async () => {
    restore = installMobileLocalFirstBridge(repository, db, "user");
    const folder = { treeParentId: "notebook:book" };
    expect(await ids(folder)).toEqual(["direct", "nested"]);
    expect(await ids({ ...folder, includeDescendants: "0" })).toEqual(["direct"]);
    expect(await ids({ ...folder, limit: "1", offset: "1" })).toEqual(["nested"]);
    expect(await ids({ notebookId: "book" })).toEqual(["direct", "nested"]);
    expect(await ids({ notebookId: "book", includeDescendants: "0" })).toEqual(["direct"]);
    expect(await ids({ treeParentId: "notebook:other" })).toEqual(["outside"]);
    expect(await ids({ treeParentId: "notebook:missing" })).toEqual([]);
    expect(await ids({ treeParentId: "unknown" })).toEqual([]);
    expect(await ids()).toEqual(["outside", "direct", "nested"]);
  });

  it("DCC-006: 登录后按知识树实际父链筛选，离线快照不混入其他目录或受保护笔记", async () => {
    localStorage.setItem("nowen-token", "test");
    const nodes = [
      node("folder", null, "book", "notebook"),
      node("doc", "folder", "direct"),
      node("subdoc", "doc", "nested"),
      node("elsewhere", null, "outside"),
      node("empty", null, "other", "notebook"),
      { ...node("locked", "folder", "child", "notebook"), isPasswordProtected: 1 },
      node("private-node", "locked", "private"),
    ];
    await insertNote("private");
    const remote = vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockResolvedValue({ nodes });
    restore = installMobileLocalFirstBridge(repository, db, "user");
    const folder = { treeParentId: "folder" };
    expect(await ids(folder)).toEqual(["direct", "nested"]);
    expect(remote).toHaveBeenCalledTimes(1);
    expect(await ids({ ...folder, includeDescendants: "0" })).toEqual(["direct"]);
    expect(await ids({ treeParentId: "empty" })).toEqual([]);
    expect(await ids({ treeParentId: "root", includeDescendants: "0" })).toEqual(["outside"]);
    expect(await ids({ treeParentId: "missing" })).toEqual([]);
    remote.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await ids(folder)).toEqual(["direct", "nested"]);
    await repository.notes.create({ id: "draft", notebookId: "book" });
    expect(await ids(folder)).toContain("draft");
    expect(await ids({ treeParentId: "empty" })).toEqual([]);
  });

  it("DCC-002: 目录里的星标以本机收藏为准，不用等推送", async () => {
    localStorage.setItem("nowen-token", "test");
    await db.run("DELETE FROM favorites WHERE noteId='direct'");
    const nodes = [node("folder", null, "book", "notebook"), node("a", "folder", "direct"), { ...node("b", "folder", "nested"), isFavorite: 1 }];
    const remote = vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockResolvedValue({ nodes });
    vi.spyOn(knowledgeTreeApi, "list").mockResolvedValue({ nodes });
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','A','https://example.com','user',1,'now','now')");
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','now')");
    restore = installMobileLocalFirstBridge(repository, db, "user");
    await api.updateNote("direct", { isFavorite: 1 });
    await api.updateNote("nested", { isFavorite: 0 });
    const stars = async () => Object.fromEntries((await knowledgeTreeApi.listForWorkspace("personal")).nodes.filter((item) => item.resourceType === "note").map((item) => [item.resourceId, item.isFavorite]));
    expect(await stars()).toEqual({ direct: 1, nested: 0 });
    remote.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await stars()).toEqual({ direct: 1, nested: 0 });
  });

  it("DCC-009: 旧版收藏提示不露出锁着的目录里的标题，换空间后只看当前空间", async () => {
    localStorage.setItem("nowen-token", "test");
    await db.run("DELETE FROM favorites");
    await db.run("UPDATE notes SET isFavorite=1 WHERE id IN ('direct','nested')");
    await prepareLegacyFavorites(db, { userId: "user", deviceOnly: false });
    vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockResolvedValue({ nodes: [
      node("folder", null, "book", "notebook"), node("a", "folder", "direct"),
      { ...node("locked", "folder", "child", "notebook"), isPasswordProtected: 1 }, node("b", "locked", "nested"),
    ] });
    restore = installMobileLocalFirstBridge(repository, db, "user");
    const source = getLegacyFavoritesSource()!;
    expect(await source.list()).toEqual([{ id: "direct", title: "direct" }]);
    localStorage.setItem("nowen-current-workspace", "team");
    expect(await source.list()).toEqual([]);
    localStorage.setItem("nowen-current-workspace", "personal");
    await source.decide(["direct"], true);
    expect(await source.list()).toEqual([]);
    // 锁着的那篇没有替用户决定，解锁后还会提示。
    expect(await listLegacyFavoriteIds(db, "user", "personal")).toEqual(["nested"]);
    restore(); restore = undefined;
    expect(getLegacyFavoritesSource()).toBeNull();
  });

  async function prepareTeam() {
    localStorage.setItem("nowen-token", "test");
    localStorage.setItem("nowen-current-workspace", "team");
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','A','https://example.com','user',1,'now','now')");
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','now')");
    await db.run("INSERT INTO sync_workspace_scopes (profileId,scopeKey,workspaceId,workspaceName,role,canWrite,accessFingerprint,updatedAt) VALUES ('profile','workspace:team','team','Team','editor',1,'access','now')");
    await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('team-book','workspace:team','team','user','Team','now','now')");
  }

  it("DCC-006: 精简模式切换后目录、新建候选与收藏跟随当前工作区", async () => {
    await prepareTeam();
    await db.run("INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,createdAt,updatedAt) VALUES ('star','workspace:team','team','user','team-book','now','now')");
    await db.run("INSERT INTO favorites (scopeKey,workspaceId,userId,noteId,createdAt) VALUES ('workspace:team','team','user','star','now')");
    const remote = vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockImplementation(async (workspaceId) => ({
      nodes: workspaceId === "team"
        ? [node("folder", null, "team-book", "notebook"), node("doc", "folder", "star")].map(item => ({ ...item, workspaceId: "team" }))
        : [node("personal", null, "book", "notebook"), node("doc", "personal", "direct")],
    }));
    restore = installMobileLocalFirstBridge(repository, db, "user");
    expect((await api.getNotebooks()).map(item => item.id)).toEqual(["team-book"]);
    expect(await ids({ isFavorite: "1" })).toEqual(["star"]);
    expect((await api.getNotebooks("personal")).some(item => item.id === "book")).toBe(true);
    localStorage.setItem("nowen-current-workspace", "personal");
    expect((await api.getNotebooks()).some(item => item.id === "team-book")).toBe(false);
    expect(await ids({ isFavorite: "1" })).toEqual(["direct"]);
    remote.mockRejectedValue(new TypeError("Failed to fetch"));
    localStorage.setItem("nowen-current-workspace", "team");
    expect(await ids({ isFavorite: "1" })).toEqual(["star"]);
    await db.run("UPDATE sync_workspace_scopes SET accessStatus='access_revoked' WHERE workspaceId='team'");
    expect(await api.getWorkspaces()).toEqual([]);
    await expect(ids({ isFavorite: "1" })).rejects.toThrow("离线访问权未确认");
  });

  it("DCC-002 / DCC-006: 工作区新建笔记在切回个人空间后保留原目录与待同步归属", async () => {
    await prepareTeam();
    const signedIn = new NativeLocalRepository({ db, attachments: {} as never, accountId: "account", userId: "user", getScopeKey: getCurrentWorkspace });
    restore = installMobileLocalFirstBridge(signedIn, db, "user");
    const [folder] = await api.getNotebooks();
    const created = await api.createNote({ notebookId: folder.id, workspaceId: folder.workspaceId, title: "draft", contentFormat: "markdown", content: "draft body" });
    localStorage.setItem("nowen-current-workspace", "personal");
    expect((await signedIn.notes.list({})).map(item => item.id)).not.toContain(created.id);
    expect((await signedIn.searchNotes("draft")).map(item => item.id)).not.toContain(created.id);
    expect(await db.query("SELECT scopeKey,notebookId,content FROM notes WHERE id=?", [created.id])).toEqual([
      { scopeKey: "workspace:team", notebookId: "team-book", content: "draft body" },
    ]);
    expect(await db.query("SELECT scopeKey,status FROM sync_outbox WHERE entityId=?", [created.id])).toEqual([
      { scopeKey: "workspace:team", status: "pending" },
    ]);
    localStorage.setItem("nowen-current-workspace", "team");
    expect((await signedIn.searchNotes("draft")).map(item => item.id)).toEqual([created.id]);
    await db.run("UPDATE sync_workspace_scopes SET canWrite=0 WHERE workspaceId='team'");
    await expect(api.createNote({ notebookId: folder.id, title: "read-only" })).rejects.toThrow("只读");
    expect(await db.query("SELECT entityId FROM sync_outbox")).toEqual([{ entityId: created.id }]);
  });

  it("DCC-006: 目录筛选使用当前工作区的树和笔记", async () => {
    localStorage.setItem("nowen-token", "test");
    localStorage.setItem("nowen-current-workspace", "team");
    await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('book','workspace:team','team','user','Team','now','now')");
    await db.run("INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,createdAt,updatedAt) VALUES ('team-note','workspace:team','team','user','book','now','now')");
    const nodes = [node("folder", null, "book", "notebook"), node("doc", "folder", "team-note")]
      .map((item) => ({ ...item, workspaceId: "team" }));
    vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockResolvedValue({ nodes });
    restore = installMobileLocalFirstBridge(repository, db, "user");
    expect(await ids({ treeParentId: "folder" })).toEqual(["team-note"]);
  });
});

describe("native note list bridge payloads", () => {
  it("bounds raw list results for many large notes while detail reads preserve the entire body", async () => {
    const body = "正文".repeat(64_000);
    const text = "预览".repeat(8_000);
    for (let index = 0; index < 64; index++) await insertNote(`note-${index}`, body, text);
    const notes = await repository.listNotesForWorkspace(undefined);
    expect(notes).toHaveLength(64);
    for (const note of notes) {
      expect(Object.keys(note)).not.toContain("content");
      expect(note.contentText).toBe(text.slice(0,2000));
      expect(note).toMatchObject({ notebookId:"book",contentFormat:"markdown",colorMark:"blue",isPinned:1,isFavorite:1,version:7,sortOrder:3,createdAt:"created",updatedAt:"updated" });
    }
    expect(JSON.stringify(bridgeResults[0]).length).toBeLessThan(160_000);
    const tree = await repository.listNotesForWorkspace(undefined, { metadataOnly: true });
    expect(tree.map(row => row.id)).toEqual(notes.map(row => row.id));
    expect(tree.every(row => row.contentText === "" && !("content" in row))).toBe(true);
    const detail = await repository.notes.get("note-0");
    expect(detail?.content).toBe(body);
    expect(detail?.contentText).toBe(text);
    expect((await repository.notes.list({ limit:2,offset:2 })).map((note) => note.id)).toEqual(notes.slice(2,4).map((note) => note.id));
  });

  it("DCC-007: 本机标签计数排除回收站，保留原关联供恢复", async () => {
    await insertNote("moved");
    await db.run("INSERT INTO tags (id,userId,name,createdAt,updatedAt) VALUES ('a','user','测试','now','now')");
    await db.run("INSERT INTO note_tags (noteId,tagId,createdAt) VALUES ('moved','a','now')");
    await db.run("UPDATE notes SET isTrashed=1 WHERE id='moved'");
    expect((await repository.tags.list())[0].noteCount).toBe(0);
    expect(await repository.listTagsForWorkspace("personal")).toEqual([]);
    await db.run("UPDATE notes SET isTrashed=0 WHERE id='moved'");
    expect((await repository.listTagsForWorkspace("personal"))[0].noteCount).toBe(1);
  });

  it("bounds single and multiple tag lists and still requires every selected tag", async () => {
    await insertNote("both", "x".repeat(1_000_000), "y".repeat(50_000));
    await insertNote("one");
    for (const tagId of ["a","b"]) await db.run("INSERT INTO tags (id,userId,name,createdAt,updatedAt) VALUES (?,'user',?,'now','now')", [tagId,tagId]);
    for (const [noteId,tagId] of [["both","a"],["both","b"],["one","a"]]) {
      await db.run("INSERT INTO note_tags (noteId,tagId,createdAt) VALUES (?,?,'now')", [noteId,tagId]);
    }
    const single = await repository.notes.list({ tagId:"a" });
    const multiple = await repository.listNotesWithTags(["a","b","a"]);
    expect(single).toHaveLength(2);
    expect(multiple.map((note) => note.id)).toEqual(["both"]);
    for (const rows of bridgeResults) for (const row of rows as Record<string, unknown>[]) {
      expect(Object.keys(row)).not.toContain("content");
      expect(String(row.contentText).length).toBeLessThanOrEqual(2000);
    }
  });

  it("searches beyond the preview boundary and returns a bounded excerpt around the match", async () => {
    await insertNote("late", "x".repeat(1_000_000), `${"前".repeat(12_000)}Needle${"后".repeat(12_000)}`, "other");
    await insertNote("title", "large body", "title-only preview", "NEEDLE in title");
    await insertNote("both", "large body", "针在正文里", "标题也有针");
    const results = await repository.searchNotes("needle");
    expect(results.find((note) => note.id === "late")).toMatchObject({ snippet:`${"前".repeat(60)}Needle${"后".repeat(100)}`,matchedField:"content" });
    expect(results.find((note) => note.id === "title")).toMatchObject({ snippet:"title-only preview",matchedField:"title" });
    expect(JSON.stringify(bridgeResults[0]).length).toBeLessThan(2000);
    expect((await repository.searchNotes("针"))[0]).toMatchObject({ id:"both",matchedField:"title+content" });
    expect(await repository.searchNotes("   ")).toEqual([]);
    expect(await repository.searchNotes("absent")).toEqual([]);
  });

  it("keeps scope, trash, archive and full-text filters on lightweight list results", async () => {
    for (const id of ["normal","trashed","archived"]) await insertNote(id, "body", `${"x".repeat(4000)}late-hit`);
    await db.run("UPDATE notes SET isTrashed=1 WHERE id='trashed'");
    await db.run("UPDATE notes SET isArchived=1 WHERE id='archived'");
    await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('book','workspace:team','team','user','Team','now','now')");
    await db.run("INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,createdAt,updatedAt) VALUES ('team-note','workspace:team','team','user','book','now','now')");
    expect((await repository.notes.list({ keyword:"late-hit" })).map((note) => note.id)).toEqual(["normal"]);
    expect((await repository.notes.list({ trashedOnly:true })).map((note) => note.id)).toEqual(["trashed"]);
    expect(await repository.notes.list({ includeArchived:true })).toHaveLength(2);
    expect((await repository.listNotesForWorkspace("team")).map((note) => note.id)).toEqual(["team-note"]);
  });
});
