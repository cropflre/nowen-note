import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL as NodeURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openNativeDatabase, type NativeDatabase } from "../nativeDatabase";
import { NativeLocalRepository } from "../nativeLocalRepository";
import { MobileSyncEngine } from "../mobileSyncEngine";
import { shouldUseAndroidNativeHttp } from "../androidNativeHttpBridge";
import { getExcelDocument } from "../excelApi";
import { getSheet } from "../sheetApi";

const fixture = vi.hoisted(() => ({ raw: undefined as unknown as DatabaseSync }));
const { DatabaseSync: SQLiteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: () => true,
    getPlatform: () => "android",
  },
  CapacitorHttp: {
    request: vi.fn(),
  },
}));

vi.mock("@capacitor-community/sqlite", () => ({
  CapacitorSQLite: {},
  SQLiteConnection: class {
    async checkConnectionsConsistency() { return { result: true }; }
    async isConnection() { return { result: false }; }
    async closeConnection() {}
    async createConnection() {
      return {
        isDBOpen: async () => ({ result: true }),
        close: async () => {},
        execute: async (sql: string) => { fixture.raw.exec(sql); return {}; },
        run: async (sql: string, values: never[] = []) => ({ changes: fixture.raw.prepare(sql).run(...values) }),
        query: async (sql: string, values: never[] = []) => ({ values: fixture.raw.prepare(sql).all(...values) }),
        executeSet: async (set: Array<{ statement: string; values: never[] }>) => { for (const { statement, values } of set) fixture.raw.prepare(statement).run(...values); return {}; },
      };
    }
  },
}));

function buildLegacyV13NotesWithoutNoteType(raw: DatabaseSync) {
  raw.exec("PRAGMA foreign_keys=ON");
  const source = readFileSync(new NodeURL("../nativeDatabase.ts", import.meta.url), "utf8");
  const scope = source.match(/const SCOPE_CHECK = `([\s\S]*?)`;/)![1];
  const types = source.match(/const ENTITY_TYPE_CHECK = `([\s\S]*?)`;/)![1];
  for (let [, sql] of source.matchAll(/`(CREATE TABLE IF NOT EXISTS [\s\S]*?)`/g)) {
    if (sql.startsWith("CREATE TABLE IF NOT EXISTS notes")) {
      sql = sql.replace(/\n\s*noteType TEXT NOT NULL DEFAULT 'normal',/, "");
    }
    raw.exec(sql.replaceAll("${SCOPE_CHECK}", scope).replaceAll("${ENTITY_TYPE_CHECK}", types));
  }
  raw.exec("PRAGMA user_version=13;");
}

function makeNativeDbWrapper(raw: DatabaseSync): NativeDatabase {
  const db: NativeDatabase = {
    async run(sql, values = []) {
      const res = raw.prepare(sql).run(...(values as never[]));
      return { changes: Number(res.changes ?? 0), lastId: res.lastInsertRowid ? Number(res.lastInsertRowid) : undefined };
    },
    async query<T>(sql: string, values: unknown[] = []) {
      return raw.prepare(sql).all(...(values as never[])) as T[];
    },
    async transaction(work) {
      return work(db);
    },
    async close() {},
  };
  return db;
}

describe("Android Excel/Sheet noteType persistence and native HTTP routing", () => {
  beforeEach(() => {
    Reflect.deleteProperty(globalThis, "__nowenNoteNativeDatabaseState");
    fixture.raw = new SQLiteDatabase(":memory:");
    localStorage.clear();
    localStorage.setItem("nowen-server-url", "https://nas.example.com:8443");
    localStorage.setItem("nowen-token", "test-token");
  });

  afterEach(() => {
    fixture.raw.close();
    Reflect.deleteProperty(globalThis, "__nowenNoteNativeDatabaseState");
    vi.restoreAllMocks();
  });

  it("adds noteType column to legacy schema v13 SQLite without bumping user_version or touching pending writes", async () => {
    buildLegacyV13NotesWithoutNoteType(fixture.raw);
    fixture.raw.exec(`
      INSERT INTO notebooks (id,userId,name,createdAt,updatedAt) VALUES ('nb-1','u1','Default','now','now');
      INSERT INTO notes (id,userId,notebookId,title,content,contentText,contentFormat,version,createdAt,updatedAt)
        VALUES ('excel-1','u1','nb-1','销售表','{}','A1','tiptap-json',2,'now','now');
    `);

    const db = await openNativeDatabase("legacy-excel-upgrade");
    try {
      const columns = fixture.raw.prepare("PRAGMA table_info(notes)").all() as Array<{ name: string }>;
      expect(columns.some((col) => col.name === "noteType")).toBe(true);
      expect(fixture.raw.prepare("PRAGMA user_version").get()).toEqual({ user_version: 13 });
      const row = fixture.raw.prepare("SELECT id, title, noteType, version FROM notes WHERE id='excel-1'").get() as Record<string, unknown>;
      expect(row).toEqual({ id: "excel-1", title: "销售表", noteType: "normal", version: 2 });
    } finally {
      await db.close();
    }
  });

  it("persists note_type from Sync V2 snapshot into Android SQLite and exposes noteType in list/get/search", async () => {
    const db = await openNativeDatabase("excel-sync-account");
    try {
      await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('p1','acc','https://nas.example.com:8443','u1',1,'now','now')");
      await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('p1','d1','android','now')");
      await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('nb-1','personal',NULL,'u1','Default','now','now')");

      const engine = new MobileSyncEngine({
        db,
        attachments: {} as never,
        serverUrl: "https://nas.example.com:8443",
        token: "test-token",
        userId: "u1",
        profileId: "p1",
        deviceId: "d1",
      });

      const scope = {
        scopeKey: "personal",
        workspaceId: null,
        workspaceName: null,
        role: "owner",
        canWrite: true,
        accessFingerprint: "fp",
      };

      await (engine as unknown as { applyEntity: (...args: unknown[]) => Promise<void> }).applyEntity(
        db,
        scope,
        {
          entityType: "note",
          entityId: "excel-note-1",
          payload: {
            id: "excel-note-1",
            userId: "u1",
            notebookId: "nb-1",
            title: "季度预算表",
            content: "{}",
            contentText: "预算 汇总",
            contentFormat: "tiptap-json",
            note_type: "excel",
            version: 3,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-02T00:00:00.000Z",
          },
        },
      );

      await (engine as unknown as { applyEntity: (...args: unknown[]) => Promise<void> }).applyEntity(
        db,
        scope,
        {
          entityType: "note",
          entityId: "sheet-note-1",
          payload: {
            id: "sheet-note-1",
            userId: "u1",
            notebookId: "nb-1",
            title: "轻量表格",
            content: "{}",
            contentText: "列1",
            contentFormat: "tiptap-json",
            note_type: "sheet",
            version: 1,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-02T00:00:00.000Z",
          },
        },
      );

      const repo = new NativeLocalRepository({
        db,
        attachments: {} as never,
        accountId: "excel-sync-account",
        userId: "u1",
        getScopeKey: () => "personal",
      });

      const listed = await repo.listNotesForWorkspace("personal");
      expect(listed.find((item) => item.id === "excel-note-1")?.noteType).toBe("excel");
      expect(listed.find((item) => item.id === "sheet-note-1")?.noteType).toBe("sheet");

      const detail = await repo.notes.get("excel-note-1");
      expect(detail?.noteType).toBe("excel");
    } finally {
      await db.close();
    }
  });

  it("backfills legacy normal noteType in SQLite from server tree metadata without bumping version or enqueuing Outbox", async () => {
    const db = await openNativeDatabase("excel-backfill-account");
    try {
      await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('nb-1','personal',NULL,'u1','Default','now','now')");
      await db.run(`INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,title,content,contentText,contentFormat,version,createdAt,updatedAt)
        VALUES ('excel-legacy','personal',NULL,'u1','nb-1','旧同步Excel','{}','A1','tiptap-json',5,'2026-12-01','2026-12-01')`);

      const repo = new NativeLocalRepository({
        db,
        attachments: {} as never,
        accountId: "excel-backfill-account",
        userId: "u1",
        getScopeKey: () => "personal",
      });

      const updated = await repo.backfillRemoteNoteTypes("personal", [
        { noteId: "excel-legacy", noteType: "excel" },
      ]);
      expect(updated).toBe(1);

      const healed = await repo.notes.get("excel-legacy");
      expect(healed?.noteType).toBe("excel");
      expect(healed?.version).toBe(5);
      expect(healed?.updatedAt).toBe("2026-12-01");
      expect(await db.query("SELECT * FROM sync_outbox")).toHaveLength(0);

      // Also verify offline startup backfill from cached server knowledge tree snapshots.
      await db.run(`INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,title,content,contentText,contentFormat,version,createdAt,updatedAt)
        VALUES ('sheet-legacy','personal',NULL,'u1','nb-1','旧轻量表','{}','B1','tiptap-json',2,'2026-12-01','2026-12-01')`);
      await db.run(
        "INSERT INTO native_runtime_meta (key,value,updatedAt) VALUES ('knowledgeTreeSnapshot:v1:personal:0',?,'now')",
        [JSON.stringify([
          { id: "note:sheet-legacy", resourceType: "note", resourceId: "sheet-legacy", noteType: "sheet", workspaceId: null },
        ])],
      );
      expect(await repo.backfillNoteTypesFromCachedTreeSnapshots()).toBe(1);
      expect((await repo.notes.get("sheet-legacy"))?.noteType).toBe("sheet");
      expect((await repo.notes.get("sheet-legacy"))?.version).toBe(2);
      expect(await db.query("SELECT * FROM sync_outbox")).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it("读目录时只改类型真正不同的笔记，类型都对就不写本机库", async () => {
    const db = await openNativeDatabase("excel-backfill-writes");
    try {
      await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('nb-1','personal',NULL,'u1','Default','now','now')");
      for (let i = 0; i < 40; i++) {
        await db.run(`INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,title,content,contentText,contentFormat,noteType,createdAt,updatedAt)
          VALUES (?,'personal',NULL,'u1','nb-1','标题','{}','','tiptap-json',?,'2026-12-01','2026-12-01')`, [`n${i}`, i === 0 ? "excel" : i === 1 ? "sheet" : "normal"]);
      }
      const repo = new NativeLocalRepository({ db, attachments: {} as never, accountId: "excel-backfill-writes", userId: "u1", getScopeKey: () => "personal" });
      const remote = Array.from({ length: 40 }, (_, i) => ({ noteId: `n${i}`, noteType: i === 0 ? "excel" : i === 1 ? "sheet" : "normal" }));
      const prepare = vi.spyOn(fixture.raw, "prepare"), exec = vi.spyOn(fixture.raw, "exec");
      expect(await repo.backfillRemoteNoteTypes("personal", remote)).toBe(0);
      expect(exec).not.toHaveBeenCalled();
      expect(prepare.mock.calls.filter(([sql]) => !/^\s*SELECT/i.test(sql))).toEqual([]);
      expect(prepare).toHaveBeenCalledTimes(1);

      // 服务器把 n1 改回普通笔记、n2 是手机漏记的表格；手机上没有的笔记不影响。
      remote[1].noteType = "normal"; remote[2].noteType = "excel"; remote.push({ noteId: "missing", noteType: "sheet" });
      prepare.mockClear();
      expect(await repo.backfillRemoteNoteTypes("personal", remote)).toBe(2);
      expect(prepare.mock.calls.filter(([sql]) => sql.startsWith("UPDATE"))).toHaveLength(1);
      expect((await repo.notes.get("n1"))?.noteType).toBe("normal");
      expect((await repo.notes.get("n2"))?.noteType).toBe("excel");
    } finally {
      vi.restoreAllMocks();
      await db.close();
    }
  });

  it("启动时用旧快照修补类型只做一次，之后不再整份读快照", async () => {
    const db = await openNativeDatabase("excel-backfill-once");
    try {
      await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('nb-1','personal',NULL,'u1','Default','now','now')");
      await db.run(`INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,title,content,contentText,contentFormat,createdAt,updatedAt)
        VALUES ('old','personal',NULL,'u1','nb-1','旧表','{}','','tiptap-json','2026-12-01','2026-12-01')`);
      await db.run("INSERT INTO native_runtime_meta (key,value,updatedAt) VALUES ('knowledgeTreeSnapshot:v1:personal:0',?,'now')",
        [JSON.stringify([{ id: "note:old", resourceType: "note", resourceId: "old", noteType: "sheet", workspaceId: null }])]);
      const repo = new NativeLocalRepository({ db, attachments: {} as never, accountId: "excel-backfill-once", userId: "u1", getScopeKey: () => "personal" });
      expect(await repo.backfillNoteTypesFromCachedTreeSnapshots()).toBe(1);
      const prepare = vi.spyOn(fixture.raw, "prepare");
      expect(await repo.backfillNoteTypesFromCachedTreeSnapshots()).toBe(0);
      expect(prepare.mock.calls.filter(([sql]) => sql.includes("knowledgeTreeSnapshot"))).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      await db.close();
    }
  });

  it("routes GET /excels/:id and GET /sheets/:id through Android native HTTP by sending Accept: application/json", async () => {
    const captured: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      captured.push({ input, init });
      if (String(input).includes("/excels/")) {
        return new Response(JSON.stringify({
          noteId: "n1",
          title: "Excel",
          workspaceId: null,
          data: { id: "wb", sheets: {} },
          revision: 1,
          updatedAt: "now",
          canEdit: true,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({
        noteId: "n2",
        title: "Sheet",
        workspaceId: null,
        data: { columns: [], rows: [], cells: {} },
        updatedAt: "now",
        canEdit: true,
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    await getExcelDocument("n1");
    await getSheet("n2");

    expect(captured).toHaveLength(2);
    expect(shouldUseAndroidNativeHttp(captured[0].input, captured[0].init)).toBe(true);
    expect(shouldUseAndroidNativeHttp(captured[1].input, captured[1].init)).toBe(true);
  });
});

// Keep helper referenced for future direct-sqlite scenarios without unused lint noise.
void makeNativeDbWrapper;
