import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileSyncEngine } from "../mobileSyncEngine";
import { openNativeDatabase, type NativeDatabase } from "../nativeDatabase";
import { deferRun } from "../nativeDeferredWrites";

const fixture = vi.hoisted(() => ({ raw: undefined as unknown as DatabaseSync, calls: [] as string[] }));
const { DatabaseSync: SQLiteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
vi.mock("@capacitor-community/sqlite", () => ({
  CapacitorSQLite: {},
  SQLiteConnection: class {
    async checkConnectionsConsistency() { return { result: true }; }
    async isConnection() { return { result: false }; }
    async closeConnection() {}
    async createConnection() {
      const call = <T>(name: string, work: () => T) => { fixture.calls.push(name); return work(); };
      return {
        isDBOpen: async () => ({ result: true }),
        close: async () => {},
        execute: async (sql: string) => call(sql, () => { fixture.raw.exec(sql); return {}; }),
        run: async (sql: string, values: never[] = []) => call(sql, () => ({ changes: { changes: Number(fixture.raw.prepare(sql).run(...values).changes) } })),
        query: async (sql: string, values: never[] = []) => call(sql, () => ({ values: fixture.raw.prepare(sql).all(...values) })),
        // 和插件一样逐条执行，遇到第一条错误就停下。
        executeSet: async (set: Array<{ statement: string; values: never[] }>, transaction: boolean) => call(`batch ${set.length} ${transaction}`, () => {
          for (const { statement, values } of set) fixture.raw.prepare(statement).run(...values);
          return { changes: { changes: 0 } };
        }),
      };
    }
  },
}));

const meta = "INSERT INTO native_runtime_meta (key,value,updatedAt) VALUES (?,?,'now')";
const stored = () => fixture.raw.prepare("SELECT key FROM native_runtime_meta WHERE key LIKE 'k%' ORDER BY rowid").all().map((row) => row.key);

describe("手机本机库的批量写入", () => {
  let db: NativeDatabase;
  beforeEach(async () => {
    Reflect.deleteProperty(globalThis, "__nowenNoteNativeDatabaseState");
    fixture.raw = new SQLiteDatabase(":memory:");
    db = await openNativeDatabase("batch-account");
    fixture.calls.length = 0;
  });
  afterEach(async () => {
    await db.close();
    fixture.raw.close();
    Reflect.deleteProperty(globalThis, "__nowenNoteNativeDatabaseState");
    vi.restoreAllMocks();
  });

  it("事务里不需要结果的写入攒成一批发出，读取和提交之前都先写进去", async () => {
    await db.transaction(async (tx) => {
      await deferRun(tx, meta, ["k1", "a"]);
      await deferRun(tx, meta, ["k2", "b"]);
      expect(fixture.calls).toEqual(["BEGIN IMMEDIATE"]);
      expect(await tx.query("SELECT value FROM native_runtime_meta WHERE key='k2'")).toEqual([{ value: "b" }]);
      await deferRun(tx, "UPDATE native_runtime_meta SET value='c' WHERE key='k1'");
      expect((await tx.run("DELETE FROM native_runtime_meta WHERE key='k1' AND value='c'")).changes).toBe(1);
      await deferRun(tx, meta, ["k3", "d"]);
    });
    expect(stored()).toEqual(["k2", "k3"]);
    expect(fixture.calls.map((call) => call.split(" ").slice(0, 2).join(" "))).toEqual([
      "BEGIN IMMEDIATE", "batch 2", "SELECT value", "batch 1", "DELETE FROM", "batch 1", "COMMIT"]);
    expect(fixture.calls.filter((call) => call.startsWith("batch")).every((call) => call.endsWith("false"))).toBe(true);
  });

  it("一批里任何一条失败，或回调自己失败，整个事务都回滚，后面的写入不会漏进库里", async () => {
    await expect(db.transaction(async (tx) => {
      await deferRun(tx, meta, ["k1", "a"]);
      await deferRun(tx, meta, ["k1", "重复主键"]);
      await deferRun(tx, meta, ["k2", "b"]);
    })).rejects.toThrow();
    await expect(db.transaction(async (tx) => {
      await deferRun(tx, meta, ["k3", null]);
      await tx.query("SELECT 1").catch(() => undefined);
      await deferRun(tx, meta, ["k4", "d"]);
    })).rejects.toThrow();
    await expect(db.transaction(async (tx) => {
      await deferRun(tx, meta, ["k5", "e"]);
      throw new Error("用户取消");
    })).rejects.toThrow("用户取消");
    expect(stored()).toEqual([]);
    await db.run(meta, ["k6", "f"]);
    expect(stored()).toEqual(["k6"]);
  });

  it("攒得太多时分批发出，不会把整库正文塞进一条消息", async () => {
    await db.transaction(async (tx) => {
      for (let i = 0; i < 1200; i++) await deferRun(tx, meta, [`k${i}`, "a"]);
      await deferRun(tx, meta, ["k-big-1", "字".repeat(700_000)]);
      await deferRun(tx, meta, ["k-big-2", "字".repeat(700_000)]);
      await deferRun(tx, meta, ["k-end", "a"]);
    });
    const batches = fixture.calls.filter((call) => call.startsWith("batch")).map((call) => Number(call.split(" ")[1]));
    expect(batches.reduce((sum, size) => sum + size, 0)).toBe(1203);
    expect(batches.length).toBeGreaterThan(2);
    expect(Math.max(...batches)).toBeLessThanOrEqual(500);
    expect(stored()).toHaveLength(1203);
  });

  it("首次同步一整页只发少量原生调用，结果与服务器一致", async () => {
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('p1','acc','https://nas.example.com','u1',1,'now','now')");
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('p1','d1','android','now')");
    await db.run("INSERT INTO sync_state (profileId,scopeKey) VALUES ('p1','personal')");
    const engine = new MobileSyncEngine({ db, attachments: {} as never, serverUrl: "https://nas.example.com", token: "t", userId: "u1", profileId: "p1", deviceId: "d1" });
    const node = (type: string, id: string, parentId: string | null, nodeType: string) => ({ entityType: "knowledge_tree_node", entityId: `${type}:${id}`, payload: {
      id: `${type}:${id}`, userId: "u1", workspaceId: null, parentId, nodeType, resourceType: type, resourceId: id, sortOrder: 0, isDeleted: 0, deletedAt: null, createdAt: "now", updatedAt: "now" } });
    const items = [
      { entityType: "notebook", entityId: "child", payload: { name: "子目录", parentId: "root" } },
      { entityType: "notebook", entityId: "root", payload: { name: "根目录" } },
      { entityType: "tag", entityId: "t1", payload: { name: "标签" } },
      ...Array.from({ length: 60 }, (_, i) => ({ entityType: "note", entityId: `n${i}`, payload: { notebookId: "child", title: `笔记 ${i}`, content: `正文 ${i}`, contentText: `正文 ${i}`, contentFormat: "markdown", version: i + 1 } })),
      ...Array.from({ length: 60 }, (_, i) => ({ entityType: "note_tag", entityId: `n${i}:t1`, payload: { noteId: `n${i}`, tagId: "t1" } })),
      ...Array.from({ length: 20 }, (_, i) => ({ entityType: "favorite", entityId: `u1:n${i}`, payload: { noteId: `n${i}`, createdAt: "now" } })),
      ...Array.from({ length: 20 }, (_, i) => ({ entityType: "attachment", entityId: `a${i}`, payload: { noteId: `n${i}`, filename: `${i}.png`, size: i } })),
      node("notebook", "root", null, "folder"), node("notebook", "child", "notebook:root", "folder"),
      ...Array.from({ length: 60 }, (_, i) => node("note", `n${i}`, "notebook:child", "markdown")),
    ];
    const internal = engine as unknown as { treeSubscribed: boolean; request: (path: string) => Promise<unknown>; bootstrap: (scope: unknown) => Promise<void> };
    internal.treeSubscribed = true;
    internal.request = vi.fn(async (path: string) => path.startsWith("/snapshot") ? { snapshotSequence: 7, nextCursor: null, items } : {});
    fixture.calls.length = 0;
    await internal.bootstrap({ scopeKey: "personal", workspaceId: null, workspaceName: null, role: "owner", canWrite: true, accessFingerprint: "fp" });

    // 280 多条记录：逐条读写要发一千次左右，每次在手机上可能要等几十毫秒。
    expect(fixture.calls.length).toBeLessThan(45);
    const all = (sql: string) => fixture.raw.prepare(sql).all().map((row) => ({ ...row }));
    expect(all("SELECT id,parentId FROM notebooks ORDER BY id")).toEqual([{ id: "child", parentId: "root" }, { id: "root", parentId: null }]);
    expect(all("SELECT id,title,content,version FROM notes ORDER BY version")).toEqual(Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, title: `笔记 ${i}`, content: `正文 ${i}`, version: i + 1 })));
    expect(all("SELECT COUNT(*) n FROM note_tags")).toEqual([{ n: 60 }]);
    expect(all("SELECT COUNT(*) n FROM favorites")).toEqual([{ n: 20 }]);
    expect(all("SELECT COUNT(*) n FROM attachments WHERE transferStatus='pending_download' AND available=0")).toEqual([{ n: 20 }]);
    expect(all("SELECT COUNT(*) n FROM native_knowledge_tree_nodes")).toEqual([{ n: 62 }]);
    expect(all("SELECT lastSequence FROM sync_state")).toEqual([{ lastSequence: 7 }]);
  });

  it("团队空间首次同步后清理本机多余记录，关联超过三万多条也不会失败", async () => {
    const scope = { scopeKey: "workspace:w1", workspaceId: "w1", workspaceName: "团队", role: "owner", canWrite: true, accessFingerprint: "fp" };
    const removed: string[] = [];
    const engine = new MobileSyncEngine({ db, attachments: { remove: async (id: string) => { removed.push(id); } } as never, serverUrl: "https://nas.example.com", token: "t", userId: "u1", profileId: "p1", deviceId: "d1" });
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('p1','acc','https://nas.example.com','u1',1,'now','now')");
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('p1','d1','android','now')");
    await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('b','workspace:w1','w1','u1','目录','now','now')");
    for (const id of ["keep", "gone", "waiting"]) {
      await db.run("INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,title,createdAt,updatedAt) VALUES (?,'workspace:w1','w1','u1','b','标题','now','now')", [id]);
      await db.run("INSERT INTO tags (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES (?,'workspace:w1','w1','u1',?,'now','now')", [id, id]);
      await db.run("INSERT INTO note_tags (scopeKey,workspaceId,noteId,tagId,createdAt) VALUES ('workspace:w1','w1',?,?,'now')", [id, id]);
    }
    await db.run("INSERT INTO attachments (id,scopeKey,workspaceId,noteId,userId,filename,mimeType,size,available,transferStatus,createdAt,updatedAt) VALUES ('old-file','workspace:w1','w1','gone','u1','a.png','image/png',1,0,'pending_download','now','now')");
    for (const [type, id] of [["note", "waiting"], ["tag", "waiting"], ["note_tag", "waiting:waiting"]]) await db.run("INSERT INTO sync_outbox (id,mutationId,profileId,deviceId,scopeKey,entityType,entityId,operation,status,retryCount,createdAt) VALUES (?,?,'p1','d1','workspace:w1',?,?,'upsert','pending',0,'now')", [`o-${type}`, `m-${type}`, type, id]);
    const seen = new Map<string, Set<string>>([["note", new Set(["keep"])], ["notebook", new Set(["b"])], ["tag", new Set(["keep"])],
      ["note_tag", new Set(["keep:keep", ...Array.from({ length: 40_000 }, (_, i) => `n${i}:keep`)])]]);
    await (engine as unknown as { pruneWorkspaceSnapshot: (target: unknown, ids: unknown) => Promise<void> }).pruneWorkspaceSnapshot(scope, seen);
    const ids = (sql: string) => fixture.raw.prepare(sql).all().map((row) => row.id);
    expect(ids("SELECT id FROM notes ORDER BY id")).toEqual(["keep", "waiting"]);
    expect(ids("SELECT id FROM tags ORDER BY id")).toEqual(["keep", "waiting"]);
    expect(ids("SELECT noteId || ':' || tagId AS id FROM note_tags ORDER BY 1")).toEqual(["keep:keep", "waiting:waiting"]);
    expect(removed).toEqual(["old-file"]);
  });
});
