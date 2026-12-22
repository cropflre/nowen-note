import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeLocalRepository } from "../nativeLocalRepository";
import { MobileSyncEngine } from "../mobileSyncEngine";
import { decideLegacyFavorites, listLegacyFavoriteIds, prepareLegacyFavorites } from "../nativeLegacyFavorites";
import type { NativeDatabase } from "../nativeDatabase";
import type { MobileSyncAppliedDetail } from "../mobileSyncStatus";

interface SqliteDatabase {
  run(sql: string, values?: unknown[]): void;
  getRowsModified(): number;
  prepare(sql: string): { bind(values: unknown[]): void; step(): boolean; getAsObject(): Record<string, unknown>; free(): void };
  export(): Uint8Array;
  close(): void;
}
const require = createRequire(import.meta.url);
const initSqlJs = require("sql.js") as (options: { wasmBinary: Uint8Array }) => Promise<{ Database: new (bytes?: Uint8Array) => SqliteDatabase }>;
let SQLite: Awaited<ReturnType<typeof initSqlJs>>;
let sqlite: SqliteDatabase;
let db: NativeDatabase;
let repository: NativeLocalRepository;
const scope = { scopeKey: "personal", workspaceId: null, workspaceName: null, role: null, canWrite: true, accessFingerprint: "test" };

function connect(bytes?: Uint8Array): NativeDatabase {
  sqlite = new SQLite.Database(bytes);
  sqlite.run("PRAGMA foreign_keys=ON");
  return {
    async run(sql, values = []) { sqlite.run(sql, values); return { changes: sqlite.getRowsModified() }; },
    async query<T>(sql: string, values: unknown[] = []) {
      const statement = sqlite.prepare(sql);
      try { statement.bind(values); const rows: T[] = []; while (statement.step()) rows.push(statement.getAsObject() as T); return rows; }
      finally { statement.free(); }
    },
    async transaction(work) {
      sqlite.run("BEGIN");
      try { const result = await work(db); sqlite.run("COMMIT"); return result; }
      catch (error) { sqlite.run("ROLLBACK"); throw error; }
    },
    async close() { sqlite.close(); },
  };
}
const open = (userId = "user") => new NativeLocalRepository({ db, attachments: {} as never, accountId: "account", userId, getScopeKey: () => "personal" });
const reopen = async () => { const bytes = sqlite.export(); await db.close(); db = connect(bytes); repository = open(); };
const outbox = () => db.query<{ entityType: string; entityId: string; operation: string; mutationId: string; payload: string | null }>(
  "SELECT entityType,entityId,operation,mutationId,payload FROM sync_outbox ORDER BY createdAt,rowid");
const conflicts = () => db.query("SELECT id FROM sync_conflicts WHERE status='unresolved'");
/** 绕过仓库写入，相当于已经从服务器拉下来的笔记；legacy 是停用的旧收藏列。 */
const synced = (id: string, legacy = 0) => db.run(
  "INSERT INTO notes (id,userId,notebookId,title,content,contentText,isFavorite,version,createdAt,updatedAt) VALUES (?,'user','book',?,'{}','正文',?,7,'created','updated')", [id, id, legacy]);

// 引擎只在当前登录身份与本机数据所属账号一致时才发请求。
beforeEach(() => { localStorage.setItem("nowen-token", "token"); });
beforeAll(async () => { SQLite = await initSqlJs({ wasmBinary: readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")) }); });
beforeEach(async () => {
  db = connect();
  const source = readFileSync(require.resolve("../nativeDatabase.ts"), "utf8");
  const scopeCheck = source.match(/const SCOPE_CHECK = `([\s\S]*?)`;/)![1];
  const entityTypes = source.match(/const ENTITY_TYPE_CHECK = `([\s\S]*?)`;/)![1];
  for (const [, sql] of source.matchAll(/`(CREATE TABLE IF NOT EXISTS [\s\S]*?)`/g)) {
    sqlite.run(sql.replaceAll("${SCOPE_CHECK}", scopeCheck).replaceAll("${ENTITY_TYPE_CHECK}", entityTypes));
  }
  await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','test','http://server','user',1,'now','now')");
  await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','now')");
  await db.run("INSERT INTO notebooks (id,userId,name,createdAt,updatedAt) VALUES ('book','user','本子','now','now')");
  repository = open();
});
afterEach(async () => { await db.close(); vi.unstubAllGlobals(); });

describe("手机本机收藏", () => {
  it("DCC-002: 切换收藏只写收藏表并只入队收藏，版本号和修改时间不变", async () => {
    await synced("n1"); await synced("n2");
    await repository.notes.update("n1", { isFavorite: 1 });
    expect(await repository.notes.get("n1")).toMatchObject({ isFavorite: 1, version: 7, updatedAt: "updated" });
    expect((await repository.notes.list({ favoriteOnly: true })).map((note) => note.id)).toEqual(["n1"]);
    expect((await repository.notes.list()).find((note) => note.id === "n1")).toMatchObject({ isFavorite: 1 });
    expect((await repository.searchNotes("n1"))[0]).toMatchObject({ isFavorite: 1 });
    expect(await outbox()).toMatchObject([{ entityType: "favorite", entityId: "user:n1", operation: "upsert" }]);

    await repository.notes.update("n1", { isFavorite: 1 });
    expect(await outbox()).toHaveLength(1);
    await repository.notes.update("n1", { isFavorite: 0 });
    expect(await repository.notes.get("n1")).toMatchObject({ isFavorite: 0, version: 7 });
    expect(await repository.notes.list({ favoriteOnly: true })).toEqual([]);
    const rows = await outbox();
    expect(rows.map((row) => row.operation)).toEqual(["upsert", "delete"]);
    expect(rows.every((row) => row.mutationId.length <= 128)).toBe(true);
  });

  it("DCC-002: 收藏和正文一起改时两种操作都入队，停用的旧列保持原值", async () => {
    await synced("n1", 1);
    await repository.notes.update("n1", { isFavorite: 1, title: "新标题" });
    expect(await repository.notes.get("n1")).toMatchObject({ isFavorite: 1, title: "新标题", version: 8 });
    const rows = await outbox();
    expect(rows.map((row) => row.entityType).sort()).toEqual(["favorite", "note"]);
    // 还没升级的旧版手机仍读这一列，不能借着改标题把它清掉。
    expect(JSON.parse(rows.find((row) => row.entityType === "note")!.payload!)).toMatchObject({ isFavorite: 1 });
    expect((await db.query<{ isFavorite: number }>("SELECT isFavorite FROM notes WHERE id='n1'"))[0].isFavorite).toBe(1);
  });

  it("DCC-002: 新建并收藏时笔记先入队，收藏后入队，重新打开后都还在", async () => {
    await repository.notes.create({ id: "new", notebookId: "book", isFavorite: 1 });
    expect((await outbox()).map((row) => row.entityType)).toEqual(["note", "favorite"]);
    await reopen();
    expect(await repository.notes.get("new")).toMatchObject({ isFavorite: 1 });
    expect((await outbox()).map((row) => row.entityType)).toEqual(["note", "favorite"]);
  });

  it("DCC-006: 换成另一个用户后看不到上一个用户的收藏", async () => {
    await synced("n1");
    await repository.notes.update("n1", { isFavorite: 1 });
    const other = open("other");
    expect(await other.notes.list({ favoriteOnly: true })).toEqual([]);
    expect(await other.notes.get("n1")).toMatchObject({ isFavorite: 0 });
  });
});

describe("旧版手机留下的收藏", () => {
  it("DCC-002: 仅此设备的旧收藏直接转入，只转一次", async () => {
    await synced("old", 1); await synced("plain");
    await prepareLegacyFavorites(db, { userId: "user", deviceOnly: true });
    expect((await repository.notes.list({ favoriteOnly: true })).map((note) => note.id)).toEqual(["old"]);
    expect(await outbox()).toEqual([]);
    await repository.notes.update("old", { isFavorite: 0 });
    await prepareLegacyFavorites(db, { userId: "user", deviceOnly: true });
    expect(await repository.notes.list({ favoriteOnly: true })).toEqual([]);
  });

  it("DCC-006: 账号空间的名单在第一次拉取前固定，之后旧列变化不影响它", async () => {
    await synced("old", 1); await synced("both", 1); await synced("later"); await synced("gone", 1);
    await db.run("INSERT INTO favorites (scopeKey,userId,noteId,createdAt) VALUES ('personal','user','both','now')");
    await prepareLegacyFavorites(db, { userId: "user", deviceOnly: false });
    await db.run("UPDATE notes SET isFavorite=CASE id WHEN 'later' THEN 1 ELSE 0 END");
    await db.run("UPDATE notes SET isTrashed=1 WHERE id='gone'");
    await prepareLegacyFavorites(db, { userId: "user", deviceOnly: false });
    expect(await listLegacyFavoriteIds(db, "user", "personal")).toEqual(["old"]);
    expect(await repository.notes.list({ favoriteOnly: true })).toHaveLength(1);
  });

  it("DCC-002: 选择加入或忽略后不再提示，加入走正常的收藏入口", async () => {
    await synced("a", 1); await synced("b", 1);
    await prepareLegacyFavorites(db, { userId: "user", deviceOnly: false });
    await decideLegacyFavorites(db, repository, "personal", ["a"], true);
    expect(await listLegacyFavoriteIds(db, "user", "personal")).toEqual(["b"]);
    expect((await outbox()).map((row) => row.entityId)).toEqual(["user:a"]);
    await decideLegacyFavorites(db, repository, "personal", ["b"], false);
    await reopen();
    await prepareLegacyFavorites(db, { userId: "user", deviceOnly: false });
    expect(await listLegacyFavoriteIds(db, "user", "personal")).toEqual([]);
    expect((await repository.notes.list({ favoriteOnly: true })).map((note) => note.id)).toEqual(["a"]);
    // 之后自己取消了收藏，不会又被当成旧收藏提示。
    await repository.notes.update("a", { isFavorite: 0 });
    expect(await listLegacyFavoriteIds(db, "user", "personal")).toEqual([]);
  });
});

describe("收藏的同步", () => {
  type Internals = {
    push: (value: typeof scope) => Promise<void>;
    applyEntries: (value: typeof scope, entries: unknown[], bootstrap: boolean) => Promise<void>;
    pruneWorkspaceSnapshot: (value: typeof scope, seen: Map<string, Set<string>>) => Promise<void>;
  };
  const applied: MobileSyncAppliedDetail[] = [];
  const engine = () => Object.assign(new MobileSyncEngine({ db, attachments: { remove: async () => undefined } as never, serverUrl: "http://server", token: "token",
    userId: "user", profileId: "profile", deviceId: "device", onApplied: (detail) => applied.push(detail) }), { stopped: false }) as unknown as Internals;
  const favorite = (noteId: string, payload: Record<string, unknown> = { userId: "user", noteId }) => ({ entityType: "favorite", entityId: `user:${noteId}`, payload });
  const reject = (code: string) => vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => ({
    ok: true, json: async () => ({ serverSequence: 1, results: (JSON.parse(String(init.body)).mutations as Array<{ mutationId: string; entityType: string }>)
      .map((mutation) => mutation.entityType === "favorite" ? { mutationId: mutation.mutationId, status: "rejected", code } : { mutationId: mutation.mutationId, status: "rejected", code: "SERVER_ERROR" }) }),
  })));
  beforeEach(() => { applied.length = 0; });

  it("DCC-004: 电脑新增和取消收藏都生效，并通知已打开的笔记", async () => {
    await synced("n1");
    await engine().applyEntries(scope, [favorite("n1")], false);
    expect(await repository.notes.get("n1")).toMatchObject({ isFavorite: 1, version: 7 });
    expect(applied.at(-1)?.noteIds).toEqual(["n1"]);
    await engine().applyEntries(scope, [favorite("n1", { __delete: true })], false);
    expect(await repository.notes.get("n1")).toMatchObject({ isFavorite: 0 });
    expect(applied.at(-1)?.noteIds).toEqual(["n1"]);
    expect(applied.at(-1)?.deletedNoteIds).toEqual([]);
  });

  it.each([false, true])("DCC-004: 本机有待推送的收藏时保留本机，不产生冲突（首次快照=%s）", async (bootstrap) => {
    await synced("on"); await synced("off");
    await repository.notes.update("on", { isFavorite: 1 });
    await db.run("INSERT INTO favorites (scopeKey,userId,noteId,createdAt) VALUES ('personal','user','off','now')");
    await repository.notes.update("off", { isFavorite: 0 });
    await engine().applyEntries(scope, [favorite("on", { __delete: true }), favorite("off")], bootstrap);
    expect((await repository.notes.list({ favoriteOnly: true })).map((note) => note.id)).toEqual(["on"]);
    expect(await conflicts()).toEqual([]);
    expect(await outbox()).toHaveLength(2);
  });

  it("DCC-004: 快照清理保留待推送的收藏，清掉服务器没有的收藏", async () => {
    await synced("pending"); await synced("stale");
    await repository.notes.update("pending", { isFavorite: 1 });
    await db.run("INSERT INTO favorites (scopeKey,userId,noteId,createdAt) VALUES ('personal','user','stale','now')");
    await engine().pruneWorkspaceSnapshot(scope, new Map([["note", new Set(["pending", "stale"])], ["notebook", new Set(["book"])]]));
    expect((await repository.notes.list({ favoriteOnly: true })).map((note) => note.id)).toEqual(["pending"]);
  });

  it("DCC-004: 笔记自己还没推上去时，被拒的收藏保留重试", async () => {
    await repository.notes.create({ id: "new", notebookId: "book", isFavorite: 1 });
    reject("MISSING_DEPENDENCY");
    await engine().push(scope);
    expect((await outbox()).map((row) => row.entityType)).toEqual(["note", "favorite"]);
    expect(await repository.notes.get("new")).toMatchObject({ isFavorite: 1 });
  });

  it("DCC-004: 笔记在服务器上已不存在时丢弃这条收藏，不进冲突中心", async () => {
    await synced("gone");
    await repository.notes.update("gone", { isFavorite: 1 });
    reject("MISSING_DEPENDENCY");
    await engine().push(scope);
    expect(await outbox()).toEqual([]);
    expect(await conflicts()).toEqual([]);
    expect(await repository.notes.get("gone")).toMatchObject({ isFavorite: 0 });
  });

  it("DCC-004: 笔记不在本机时跳过它的收藏，不让整轮同步失败", async () => {
    await synced("n1");
    await engine().applyEntries(scope, [favorite("missing"), favorite("n1")], false);
    expect((await repository.notes.list({ favoriteOnly: true })).map((note) => note.id)).toEqual(["n1"]);
  });

  it("DCC-004: 只有停用的旧收藏列不同时，不算笔记冲突", async () => {
    await synced("n1");
    await repository.notes.update("n1", { title: "改过" });
    const local = (await db.query<Record<string, unknown>>("SELECT * FROM notes WHERE id='n1'"))[0];
    await engine().applyEntries(scope, [{ entityType: "note", entityId: "n1", payload: { ...local, isFavorite: 1 } }], true);
    expect(await conflicts()).toEqual([]);
  });
});
