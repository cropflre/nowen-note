import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { SQLInputValue } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";

// node:sqlite is available on Node >=22.13; keep older frontend-only runners usable.
let DatabaseSync: typeof import("node:sqlite").DatabaseSync | undefined;
try { ({ DatabaseSync } = createRequire(import.meta.url)("node:sqlite")); } catch { /* Covered by the suite skip below. */ }

const mocks = vi.hoisted(() => ({
  engine: { start: vi.fn(), stop: vi.fn(), requestSync: vi.fn(), syncNow: vi.fn(), retryAttachments: vi.fn() },
  secure: new Map<string, string>(),
}));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
vi.mock("@capacitor/app", () => ({ App: { addListener: vi.fn(async () => ({ remove: vi.fn() })) } }));
vi.mock("@capacitor/network", () => ({ Network: { addListener: vi.fn(async () => ({ remove: vi.fn() })) } }));
vi.mock("@aparajita/capacitor-secure-storage", () => ({ SecureStorage: {
  setKeyPrefix: async () => undefined, get: async (key: string) => mocks.secure.get(key) ?? null,
  set: async (key: string, value: string) => { mocks.secure.set(key, value); },
} }));
// 真实的手机表结构，每个库一份内存数据。
vi.mock("@capacitor-community/sqlite", () => {
  const files = new Map<string, import("node:sqlite").DatabaseSync>();
  return { CapacitorSQLite: {}, SQLiteConnection: class {
    connections = new Map();
    async checkConnectionsConsistency() { return { result: true }; }
    async isConnection(name: string) { return { result: this.connections.has(name) }; }
    async retrieveConnection(name: string) { return this.connections.get(name); }
    async createConnection(name: string) {
      const sqlite = files.get(name) ?? new DatabaseSync!(":memory:");
      files.set(name, sqlite);
      const raw = {
        isDBOpen: async () => ({ result: true }),
        execute: async (sql: string) => { sqlite.exec(sql); },
        query: async (sql: string, values: SQLInputValue[] = []) => ({ values: sqlite.prepare(sql).all(...values) }),
        run: async (sql: string, values: SQLInputValue[] = []) => {
          const result = sqlite.prepare(sql).run(...values);
          return { changes: { changes: Number(result.changes), lastId: Number(result.lastInsertRowid) } };
        },
        close: async () => undefined,
      };
      this.connections.set(name, raw);
      return raw;
    }
    async closeConnection(name: string) { this.connections.delete(name); }
  } };
});
vi.mock("@/lib/nativeAttachmentStore", () => ({ createNativeAttachmentStore: async () => ({
  read: async () => new Blob(["image"]), save: async ({ attachmentId }: { attachmentId: string }) => ({ path: attachmentId, size: 5, sha256: "hash" }),
}) }));
vi.mock("@/lib/api.impl", () => ({
  getCurrentWorkspace: () => "personal", getServerUrl: () => "https://notes.example.com",
  setCurrentWorkspace: vi.fn(), SERVER_URL_CHANGED_EVENT: "nowen:server-url-changed",
}));
vi.mock("@/lib/localStore", () => ({
  getAllNotebooks: async () => [], getAllNotes: async () => [], getAllOfflineAttachmentJobs: async () => [],
  getAllTags: async () => [], getOfflineAttachmentsByNote: async () => [], setCurrentUser: vi.fn(),
}));
vi.mock("@/lib/mobileServerEndpointRuntime", () => ({
  createMobileServerEndpointRuntime: () => ({ beforeSync: async () => {}, refresh: async () => {}, networkChanged: async () => {}, recover: vi.fn(), dispose: vi.fn() }),
}));
vi.mock("@/lib/mobileSyncRealtime", () => ({ installMobileSyncRealtime: () => vi.fn() }));
vi.mock("@/lib/mobileLocalFirstBridge", () => ({ installMobileLocalFirstBridge: () => vi.fn() }));
vi.mock("@/lib/mobileSyncEngine", () => ({ createMobileSyncEngine: () => mocks.engine }));
vi.mock("@/lib/nativeLocalRepository", () => ({ createNativeLocalRepository: () => ({
  backfillNoteTypesFromCachedTreeSnapshots: async () => 0, warmAttachmentUrls: async () => undefined,
}) }));
vi.mock("@/lib/syncLocalApi", () => ({ setSyncLocalAdminAdapter: vi.fn(), SYNC_CONFLICT_ENTITY_TYPES: [] }));
vi.mock("@/lib/offlineQueue", () => ({ clearQueue: vi.fn(), getQueue: () => [] }));
vi.mock("@/lib/localRepository", () => ({ newLocalId: () => randomUUID(), setLocalRepository: vi.fn(), setLocalRepositoryStarting: vi.fn() }));

import { initializeMobileLocalFirstRuntime } from "@/lib/mobileLocalFirstRuntime";
import { MOBILE_LOCAL_ACCOUNT_ID } from "@/lib/mobileLocalMode";
import { openNativeDatabase } from "@/lib/nativeDatabase";

describe.skipIf(!DatabaseSync)("第一次登录时导入「仅此设备」空间", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android", platform: "android" } });
  });

  it("DCC-012: 图片只排一次队，而且排在所属笔记后面，服务器不会因为笔记还没到而拒收", async () => {
    const stamp = "2026-10-07T00:00:00Z", device = await openNativeDatabase(MOBILE_LOCAL_ACCOUNT_ID);
    await device.run("INSERT INTO notebooks (id,scopeKey,userId,name,createdAt,updatedAt) VALUES ('b1','personal','guest','Book',?,?)", [stamp,stamp]);
    await device.run("INSERT INTO notes (id,scopeKey,userId,notebookId,title,content,createdAt,updatedAt) VALUES ('n1','personal','guest','b1','带图','![图](/api/attachments/a1)',?,?)", [stamp,stamp]);
    await device.run("INSERT INTO attachments (id,noteId,userId,filename,mimeType,size,hash,localPath,available,transferStatus,createdAt,updatedAt) VALUES ('a1','n1','guest','图.png','image/png',5,'hash','a1',1,'local',?,?)", [stamp,stamp]);
    await device.close();
    localStorage.setItem("nowen-token", `header.${btoa(JSON.stringify({ userId: "user-1" }))}.signature`);

    await initializeMobileLocalFirstRuntime();

    expect(mocks.engine.start).toHaveBeenCalled();
    const db = await openNativeDatabase("https://notes.example.com\nuser-1");
    const queue = await db.query<{ entityType: string }>("SELECT entityType FROM sync_outbox ORDER BY createdAt,rowid");
    expect(queue.map((row) => row.entityType)).toEqual(["notebook", "note", "attachment"]);
  });
});
