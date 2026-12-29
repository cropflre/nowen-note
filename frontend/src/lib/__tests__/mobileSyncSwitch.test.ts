import { createRequire } from "node:module";
import type { SQLInputValue } from "node:sqlite";
import { randomUUID, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeMobileLocalFirstRuntime } from "../mobileLocalFirstRuntime";
import { connectSyncServer, disableSync, fetchAttachmentUploads, fetchSyncDiagnostics, fetchSyncSettings, forkConflict, retryAttachmentUploads, triggerSyncNow } from "../syncLocalApi";
import { setReadableNotes } from "../mobileSyncOverview";
import { getLocalRepository } from "../localRepository";
import { openNativeDatabase } from "../nativeDatabase";
import { isMobileSyncEnabled, MOBILE_SYNC_STATUS_CHANGED_EVENT } from "../mobileSyncStatus";
import { installMobileLocalModuleBridge } from "../mobileLocalModuleBridge";
import { api } from "../api";
import {
  enterMobileLocalMode,
  hasSavedMobileAccountSession,
  MOBILE_LOCAL_ACCOUNT_ID,
  resumeMobileAccountMode,
} from "../mobileLocalMode";
import { MobileLocalModeRemoteRequestError } from "../mobileLocalModeError";

let DatabaseSync: typeof import("node:sqlite").DatabaseSync | undefined;
try { ({ DatabaseSync } = createRequire(import.meta.url)("node:sqlite")); } catch { /* Run on Node >=22.13. */ }
const mocks = vi.hoisted(() => ({
  databases: new Map<string, any>(),
  createDatabase: null as null | (() => any),
  credentials: new Map<string, string>(),
  listeners: new Map<string, (...args: any[]) => void>(),
  fetch: vi.fn(),
  queue: [] as Array<Record<string, unknown>>,
}));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
vi.mock("@capacitor-community/sqlite", () => ({
  CapacitorSQLite: {},
  SQLiteConnection: class {
    connections = new Map();
    async checkConnectionsConsistency() { return { result: true }; }
    async isConnection(name: string) { return { result: this.connections.has(name) }; }
    async retrieveConnection(name: string) { return this.connections.get(name); }
    async createConnection(name: string) {
      const sqlite = mocks.databases.get(name) || mocks.createDatabase!();
      mocks.databases.set(name, sqlite);
      const raw = {
        isDBOpen: async () => ({ result: true }),
        execute: async (sql: string) => { sqlite.exec(sql); },
        query: async (sql: string, values: SQLInputValue[] = []) => ({ values: sqlite.prepare(sql).all(...values) }),
        run: async (sql: string, values: SQLInputValue[] = []) => {
          const result = sqlite.prepare(sql).run(...values);
          return { changes: { changes: Number(result.changes), lastId: Number(result.lastInsertRowid) } };
        },
        executeSet: async (set: Array<{ statement: string; values: SQLInputValue[] }>) => { for (const { statement, values } of set) sqlite.prepare(statement).run(...values); },
        close: async () => undefined,
      };
      this.connections.set(name, raw); return raw;
    }
    async closeConnection(name: string) { this.connections.delete(name); }
  },
}));
vi.mock("@aparajita/capacitor-secure-storage", () => ({ SecureStorage: {
  setKeyPrefix: async () => undefined,
  get: async (key: string) => mocks.credentials.get(key) ?? null,
  set: async (key: string, value: string) => { mocks.credentials.set(key, value); },
} }));
const listen = async (event: string, callback: (...args: any[]) => void) => {
  mocks.listeners.set(event, callback); return { remove: async () => undefined };
};
vi.mock("@capacitor/app", () => ({ App: { addListener: (...args: Parameters<typeof listen>) => listen(...args) } }));
vi.mock("@capacitor/network", () => ({ Network: {
  getStatus: async () => ({ connected: true, connectionType: "wifi" }),
  addListener: (...args: Parameters<typeof listen>) => listen(...args),
} }));
vi.mock("../serverEndpointResolver", () => ({ ServerEndpointResolver: class {
  resolve = async () => undefined;
  dispose = () => undefined;
} }));
vi.mock("../lanDiscovery", () => ({ getLanDiscovery: () => ({}) }));
vi.mock("../api.impl", () => ({
  getCurrentWorkspace: () => "personal", getServerUrl: () => "https://notes.example.com",
  setCurrentWorkspace: vi.fn(), SERVER_URL_CHANGED_EVENT: "nowen:server-url-changed",
}));
vi.mock("../api", () => ({ getBaseUrl: () => "/api", api: { attachments: {}, files: {}, attachmentFolders: {}, dataFile: {} } }));
// Mobile Sync V2 now delegates every request through the shared token-refresh
// transport. Mode-switch tests are about SQLite/outbox lifecycle, not refresh
// itself (covered by mobileSyncEndpoint.test.ts), so delegate to the passed
// fetch implementation rather than silently dropping transport requests.
vi.mock("../authSession", async (original) => ({
  ...(await original<typeof import("../authSession")>()),
  getAccessToken: () => localStorage.getItem("nowen-token"),
  fetchWithAuthRefresh: (url: string, init: RequestInit, _apiBase: string, fetchImpl: typeof fetch) =>
    fetchImpl(url, init),
}));
vi.mock("../mobileLocalFirstBridge", () => ({ installMobileLocalFirstBridge: () => () => undefined }));
vi.mock("../mobileLocalAccountMigration", () => ({ migrateMobileLocalAccount: async () => undefined }));
vi.mock("../localStore", () => ({
  getAllNotebooks: async () => [], getAllNotes: async () => [], getAllOfflineAttachmentJobs: async () => [],
  getAllTags: async () => [], getOfflineAttachmentsByNote: async () => [], setCurrentUser: vi.fn(),
}));
vi.mock("../offlineQueue", () => ({ getQueue: () => mocks.queue, clearQueue: () => { mocks.queue = []; } }));
vi.mock("../nativeAttachmentStore", () => ({ createNativeAttachmentStore: async () => ({
  resolveUrl: async () => null,
  save: async ({ attachmentId }: { attachmentId: string }) => ({ path: attachmentId, size: 5, sha256: "hash" }),
  read: async () => new Blob(["image"]),
  exists: async (id: string) => !id.startsWith("gone"),
}) }));

let accountId: string;
let userId: string;
const serverUrl = "https://notes.example.com";
const token = (suffix: string) => `header.${btoa(JSON.stringify({ userId }))}.${suffix}`;
beforeEach(async () => {
  vi.useFakeTimers(); localStorage.clear(); mocks.fetch.mockReset(); mocks.listeners.clear(); mocks.queue = [];
  vi.stubGlobal("crypto", webcrypto);
  Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
  mocks.createDatabase = () => new DatabaseSync!(":memory:");
  userId = randomUUID(); accountId = `${serverUrl}\n${userId}`;
  localStorage.setItem("nowen-token", token("initial"));
  mocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    let payload: unknown;
    if (url.endsWith("/scopes")) payload = { items: [{ scopeKey: "personal", workspaceId: null, workspaceName: null, role: null, canWrite: true, accessFingerprint: "test" }] };
    else if (url.includes("/plan?")) payload = { entityTypes: ["notebook","note","tag","note_tag","favorite","attachment","task","task_reminder","diary","mindmap"] };
    else if (url.includes("/push?")) {
      const { mutations } = JSON.parse(String(init?.body));
      payload = { serverSequence: 1, results: mutations.map(({ mutationId, baseVersion, payload: note }: { mutationId: string; baseVersion?: number; payload?: {version?:number} }) => ({
        mutationId, status: "applied", version: baseVersion == null ? note?.version || 1 : baseVersion + 1,
      })) };
    } else if (url.includes("/changes?")) payload = { resetRequired: false, nextSequence: 1, items: [] };
    else if (url.includes("/ack")) payload = {};
    else if (url.includes("/blob/")) {
      if (init?.method === "HEAD") return new Response(null, { status: 404 });
      const attachmentId = decodeURIComponent(new URL(url).pathname.split("/").pop()!);
      return Response.json({ attachmentId, stored: true, size: 5, hash: "hash" });
    }
    else throw new Error(`Unexpected request: ${url}`);
    return { ok: true, json: async () => payload };
  });
  vi.stubGlobal("fetch", mocks.fetch);
  await initializeMobileLocalFirstRuntime();
  const db = await openNativeDatabase(accountId);
  const [{ id }] = await db.query<{ id: string }>("SELECT id FROM sync_profiles");
  await db.run("INSERT INTO sync_state (profileId,scopeKey,lastSequence,accessFingerprint) VALUES (?,'personal',1,'test')", [id]);
});
afterEach(() => {
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "Capacitor");
  for (const sqlite of mocks.databases.values()) sqlite.close();
  mocks.databases.clear();
});

describe.skipIf(!DatabaseSync)("Android sync switch with real SQLite, repository and engine", () => {
  it("DCC-004: Android conflict center keeps both and resolves the original while offline", async () => {
    await disableSync();
    const db = await openNativeDatabase(accountId);
    const repo = getLocalRepository()!;
    const book = await repo.notebooks.create({ id: randomUUID(), name: "Book" });
    const created = await repo.notes.create({ id: randomUUID(), notebookId: book.id, title: "Test", content: "phone", contentFormat: "markdown" });
    const [note] = await db.query<{id:string}>("SELECT * FROM notes WHERE id=?", [created.id]);
    const [{ id: profileId }] = await db.query<{id:string}>("SELECT id FROM sync_profiles");
    const id = randomUUID();
    await db.run(`INSERT INTO sync_conflicts (id,profileId,scopeKey,entityType,entityId,remoteVersion,localPayload,remotePayload,createdAt)
      VALUES (?,?,'personal','note',?,12,?,?,'now')`, [id,profileId,note.id,JSON.stringify(note),JSON.stringify({...note,content:"computer",version:12})]);
    const result = await forkConflict(id, "remote", undefined, true);
    expect(result.resolvedOriginal).toBe(true);
    expect((await repo.notes.get(result.noteId))?.content).toBe("computer");
    expect(await repo.notes.get(note.id)).toMatchObject({ content:"phone", version:13 });
    expect(await db.query("SELECT status FROM sync_conflicts WHERE id=?", [id])).toEqual([{status:"resolved"}]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("keeps edits queued without network traffic across reinitialization, then uploads them on enable", async () => {
    await disableSync();
    const repo = getLocalRepository()!;
    const book = await repo.notebooks.create({ id: randomUUID(), name: "Book" });
    const note = await repo.notes.create({ id: randomUUID(), notebookId: book.id, title: "Local", content: "first" });
    await repo.notes.update(note.id, { content: "edited while disabled" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(isMobileSyncEnabled()).toBe(false);
    const db = await openNativeDatabase(accountId);
    expect(await db.query("SELECT * FROM sync_outbox")).toHaveLength(3);

    // Same account/database, new runtime as after restarting or refreshing credentials.
    localStorage.setItem("nowen-token", token("refreshed"));
    await initializeMobileLocalFirstRuntime();
    expect((await fetchSyncSettings()).mode).toBe("device-only");
    mocks.listeners.get("networkStatusChange")!({ connected: true });
    mocks.listeners.get("appStateChange")!({ isActive: true });
    await getLocalRepository()!.sync.requestSync();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect((await getLocalRepository()!.notes.get(note.id))?.content).toBe("edited while disabled");

    await connectSyncServer({ serverUrl });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await fetchSyncSettings()).mode).toBe("server");
    const push = mocks.fetch.mock.calls.find(([url]) => String(url).includes("/push?"));
    expect(JSON.parse(push![1].body).mutations.map((item: any) => item.payload.content)).toContain("edited while disabled");
    expect(await (await openNativeDatabase(accountId)).query("SELECT * FROM sync_outbox")).toHaveLength(0);
  });
  it("DCC-002: 本机库就绪前断网写下的笔记，下次就绪时转成待同步记录，不会被清掉；本机已经更新过的旧内容不再提交", async () => {
    await disableSync();
    const repo = getLocalRepository()!;
    const book = await repo.notebooks.create({ id: randomUUID(), name: "Book" });
    const [newer, waiting, untouched] = await Promise.all(["newer", "waiting", "untouched"].map((title) => repo.notes.create({ id: randomUUID(), notebookId: book.id, title, content: title })));
    const db = await openNativeDatabase(accountId);
    await db.run("DELETE FROM sync_outbox WHERE entityId<>?", [waiting.id]);
    await db.run("UPDATE notes SET version=5 WHERE id IN (?,?)", [newer.id, untouched.id]);
    localStorage.removeItem("nowen-token");
    await initializeMobileLocalFirstRuntime();
    const item = (type: string, noteId: string, body: Record<string, unknown>) => ({ id: randomUUID(), type, noteId, url: "/notes", method: "PUT", body, enqueuedAt: Date.now(), retryCount: 0 });
    const made = randomUUID();
    mocks.queue = [
      item("createNote", made, { id: made, notebookId: book.id, title: "刚登录时写的", content: "x" }),
      item("updateNote", untouched.id, { title: "untouched", content: "刚登录时改的", version: 5 }),
      item("updateNote", newer.id, { title: "newer", content: "旧内容", version: 4 }),
      item("updateNote", waiting.id, { title: "waiting", content: "旧内容", version: 1 }),
    ];
    localStorage.setItem("nowen-token", token("again"));
    await initializeMobileLocalFirstRuntime();
    const outbox = await (await openNativeDatabase(accountId)).query<{ entityId: string; baseVersion: number | null; payload: string }>("SELECT entityId,baseVersion,payload FROM sync_outbox");
    expect(outbox.filter((row) => row.entityId === made)).toHaveLength(1);
    const edited = outbox.filter((row) => row.entityId === untouched.id);
    expect(edited.map((row) => [row.baseVersion, JSON.parse(row.payload).content])).toEqual([[5, "刚登录时改的"]]);
    expect(outbox.filter((row) => row.entityId === newer.id)).toHaveLength(0);
    expect(outbox.filter((row) => row.entityId === waiting.id).map((row) => JSON.parse(row.payload).content)).toEqual(["waiting"]);
    expect(mocks.queue).toEqual([]);
  });

  it("DCC-009: device-only space sends nothing to the server; returning to the saved account keeps its notes and queued edits", async () => {
    localStorage.setItem("nowen-server-url", serverUrl);
    const accountOutbox = async () => (await openNativeDatabase(accountId))
      .query<{ mutationId: string }>("SELECT mutationId FROM sync_outbox ORDER BY createdAt, mutationId");
    await disableSync();
    const accountRepo = getLocalRepository()!;
    const book = await accountRepo.notebooks.create({ id: randomUUID(), name: "Book" });
    const note = await accountRepo.notes.create({ id: randomUUID(), notebookId: book.id, title: "Synced", content: "first" });
    await accountRepo.notes.update(note.id, { content: "edited while paused" });
    const queued = await accountOutbox();
    expect(queued).toHaveLength(3);

    enterMobileLocalMode();
    await initializeMobileLocalFirstRuntime();
    const deviceRepo = getLocalRepository()!;
    expect(deviceRepo).not.toBe(accountRepo);
    expect(await deviceRepo.notes.get(note.id)).toBeNull();
    const deviceBook = await deviceRepo.notebooks.create({ id: randomUUID(), name: "Device" });
    await deviceRepo.notes.create({ id: randomUUID(), notebookId: deviceBook.id, title: "Device only" });
    await deviceRepo.sync.requestSync();
    await expect(connectSyncServer({ serverUrl })).rejects.toBeInstanceOf(MobileLocalModeRemoteRequestError);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch).not.toHaveBeenCalled();
    // Account rows are never written into the guest database, and the account queue is untouched.
    const deviceDb = await openNativeDatabase(MOBILE_LOCAL_ACCOUNT_ID);
    expect(await deviceDb.query("SELECT id FROM notes WHERE id=?", [note.id])).toHaveLength(0);
    expect(await deviceDb.query("SELECT id FROM notebooks WHERE id=?", [book.id])).toHaveLength(0);
    expect(await accountOutbox()).toEqual(queued);

    expect(hasSavedMobileAccountSession()).toBe(true);
    expect(resumeMobileAccountMode()).toBe(true);
    await initializeMobileLocalFirstRuntime();
    expect((await getLocalRepository()!.notes.get(note.id))?.content).toBe("edited while paused");
    expect((await fetchSyncSettings()).mode).toBe("device-only");
    expect(await accountOutbox()).toEqual(queued);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch).not.toHaveBeenCalled();

    await connectSyncServer({ serverUrl });
    await vi.advanceTimersByTimeAsync(1000);
    const push = mocks.fetch.mock.calls.find(([url]) => String(url).includes("/push?"));
    expect(JSON.parse(push![1].body).mutations.map((item: { payload: { content?: string } }) => item.payload.content)).toContain("edited while paused");
    expect(await accountOutbox()).toHaveLength(0);
  });
  it("drains more than one batch after re-enabling sync", async () => {
    await disableSync();
    const repo = getLocalRepository()!;
    const book = await repo.notebooks.create({ id: randomUUID(), name: "Book" });
    for (let index = 0; index < 102; index++) await repo.notes.create({ id: randomUUID(), notebookId: book.id, title: `Note ${index}` });
    await connectSyncServer({ serverUrl });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch.mock.calls.filter(([url]) => String(url).includes("/push?"))).toHaveLength(2);
    expect(await (await openNativeDatabase(accountId)).query("SELECT * FROM sync_outbox")).toHaveLength(0);
  });
  it("continues sending all attachments after re-enabling sync", async () => {
    await disableSync();
    const repo = getLocalRepository()!;
    const book = await repo.notebooks.create({ id: randomUUID(), name: "Book" });
    const note = await repo.notes.create({ id: randomUUID(), notebookId: book.id });
    for (let index = 0; index < 5; index++) await repo.attachments.save({ id: randomUUID(), noteId: note.id, filename: `${index}.png`, mimeType: "image/png", blob: new Blob(["image"]) });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch).not.toHaveBeenCalled();
    await connectSyncServer({ serverUrl });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch.mock.calls.filter(([,init]) => init?.method === "PUT")).toHaveLength(5);
    expect(await (await openNativeDatabase(accountId)).query("SELECT * FROM attachments WHERE transferStatus <> 'uploaded'")).toHaveLength(0);
  });
  it("cancels an in-flight request when sync is disabled", async () => {
    mocks.fetch.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
    }));
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    await disableSync();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.fetch.mock.calls[0][1].signal.aborted).toBe(true);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(isMobileSyncEnabled()).toBe(false);
  });
  it("keeps task changes queued while disabled and sends them after enabling", async () => {
    await disableSync();
    const db = await openNativeDatabase(accountId);
    const restore = installMobileLocalModuleBridge(getLocalRepository()! as never, db, userId);
    try {
      const task = await api.createTask({ title: "Local task" });
      await api.updateTask(task.id, { title: "Edited task" });
      await vi.advanceTimersByTimeAsync(1000);
      expect(mocks.fetch).not.toHaveBeenCalled();
      expect(await db.query("SELECT * FROM sync_outbox WHERE entityType='task'")).toHaveLength(2);
      await connectSyncServer({ serverUrl });
      await vi.advanceTimersByTimeAsync(1000);
      const push = mocks.fetch.mock.calls.find(([url]) => String(url).includes("/push?"));
      expect(JSON.parse(push![1].body).mutations.map((item: any) => item.payload.title)).toContain("Edited task");
      expect(await db.query("SELECT * FROM sync_outbox")).toHaveLength(0);
    } finally { restore(); }
  });

  describe("同步状态与失败附件", () => {
    const failUpload = async (db: Awaited<ReturnType<typeof openNativeDatabase>>, id: string, noteId: string, code: string, owner = userId) => {
      await db.run(`INSERT INTO attachments(id,scopeKey,noteId,userId,filename,mimeType,size,localPath,available,transferStatus,transferError,createdAt,updatedAt)
        VALUES(?,'personal',?,?,?,'text/plain',5,?,?,'failed',?,'now','now')`, [id,noteId,owner,`${id}.txt`,id,code === "LOCAL_FILE_MISSING" ? 0 : 1,code]);
    };
    const prepare = async () => {
      const db = await openNativeDatabase(accountId), repo = getLocalRepository()!;
      const book = await repo.notebooks.create({ id: randomUUID(), name: "Book" });
      const open = await repo.notes.create({ id: randomUUID(), notebookId: book.id, title: "公开笔记", content: "a" });
      const locked = await repo.notes.create({ id: randomUUID(), notebookId: book.id, title: "秘密标题", content: "b" });
      await vi.advanceTimersByTimeAsync(2000);
      setReadableNotes(async (notes) => notes.filter((note) => note.id !== locked.id));
      return { db, open, locked };
    };
    const blobs = () => mocks.fetch.mock.calls.map(([url, init]) => `${init?.method} ${/blob\/([^?]+)/.exec(String(url))?.[1]}`).filter((call) => call.startsWith("PUT"));
    afterEach(() => setReadableNotes(null));

    it("DCC-011: 失败附件只列当前账号的，锁着的笔记不给文件名、标题和笔记编号", async () => {
      const { db, open, locked } = await prepare();
      await failUpload(db, "visible", open.id, "PAYLOAD_TOO_LARGE");
      await failUpload(db, "hidden", locked.id, "NOT_FOUND");
      await failUpload(db, "other-account", open.id, "NOT_FOUND", "someone-else");
      const { failed } = await fetchAttachmentUploads();
      expect(failed.total).toBe(2);
      expect(failed.items).toEqual(expect.arrayContaining([
        { id: "visible", code: "PAYLOAD_TOO_LARGE", filename: "visible.txt", noteId: open.id, noteTitle: "公开笔记" },
        { id: "hidden", code: "NOT_FOUND", filename: null, noteId: null, noteTitle: null },
      ]));
      expect(failed.items).toHaveLength(2);
      expect(JSON.stringify(failed)).not.toMatch(/秘密标题|hidden\.txt/);
      // 目录密码确认不了时全部按锁着处理。
      setReadableNotes(async () => { throw new Error("offline"); });
      expect((await fetchAttachmentUploads()).failed.items.every((item) => item.filename === null)).toBe(true);
    });

    it("DCC-011: 重试把附件改回待传并叫醒队列，手机里没有原文件的保持失败", async () => {
      const { db, open } = await prepare();
      for (const id of ["one", "two"]) await failUpload(db, id, open.id, "PAYLOAD_TOO_LARGE");
      await failUpload(db, "gone", open.id, "LOCAL_FILE_MISSING");
      // 服务器再次拒绝后，这次启动内不再自动重试。
      const accept = mocks.fetch.getMockImplementation()!;
      mocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => url.includes("/blob/")
        ? init?.method === "HEAD" ? new Response(null, { status: 404 }) : Response.json({ code: "PAYLOAD_TOO_LARGE" }, { status: 413 })
        : accept(url, init));
      await triggerSyncNow(); await vi.advanceTimersByTimeAsync(2000);
      expect(blobs()).toHaveLength(2);
      mocks.fetch.mockClear(); mocks.fetch.mockImplementation(accept);
      expect((await fetchSyncDiagnostics()).attachmentUploads).toMatchObject({ pending: 0, failed: 3 });
      expect(await retryAttachmentUploads(["one", "gone"])).toEqual({ retried: 1 });
      await vi.advanceTimersByTimeAsync(2000);
      expect(blobs()).toEqual(["PUT one"]);
      expect(await db.query("SELECT id,transferStatus FROM attachments ORDER BY id")).toEqual([
        { id: "gone", transferStatus: "failed" }, { id: "one", transferStatus: "uploaded" }, { id: "two", transferStatus: "failed" },
      ]);
      expect(await retryAttachmentUploads()).toEqual({ retried: 1 });
      await vi.advanceTimersByTimeAsync(2000);
      expect(blobs()).toEqual(["PUT one", "PUT two"]);
      expect((await fetchSyncDiagnostics()).attachmentUploads).toMatchObject({ pending: 0, failed: 1 });
    });

    it("DCC-001: 诊断把待上传、待下载和失败分开计数，不读附件文件", async () => {
      const { db, open } = await prepare();
      const add = (id: string, status: string, available: number) => db.run(`INSERT INTO attachments(id,scopeKey,noteId,userId,filename,mimeType,size,localPath,available,transferStatus,createdAt,updatedAt)
        VALUES(?,'personal',?,?,'f','text/plain',5,'x',?,?,'now','now')`, [id,open.id,userId,available,status]);
      await add("up", "pending_upload", 1); await add("down-1", "pending_download", 0); await add("down-2", "remote", 0); await add("bad-down", "failed", 0); await add("bad-up", "failed", 1);
      await db.run("UPDATE attachments SET transferError='STORAGE_WRITE_FAILED' WHERE id='bad-down'");
      const result = await fetchSyncDiagnostics();
      expect(result.attachmentUploads).toMatchObject({ pending: 1, failed: 1 });
      expect(result.attachmentDownloads).toEqual({ pending: 2, failed: 1, noSpace: 1 });
      expect(result.offline).toBeUndefined();
    });

    it("DCC-011: 工作区改成只读后，没同步的修改要说明，不能一直显示正在同步", async () => {
      const { db } = await prepare();
      const [{ id, deviceId }] = await db.query<{ id: string; deviceId: string }>("SELECT p.id,d.deviceId FROM sync_profiles p,sync_devices d");
      await db.run("UPDATE sync_state SET lastError=NULL");
      expect((await fetchSyncDiagnostics()).lastError).toBeNull();
      await db.run(`INSERT INTO sync_workspace_scopes(profileId,scopeKey,workspaceId,workspaceName,role,canWrite,accessStatus,accessFingerprint,updatedAt)
        VALUES(?,'workspace:w','w','W','viewer',0,'active','f','now')`, [id]);
      await db.run(`INSERT INTO sync_outbox(id,mutationId,profileId,deviceId,scopeKey,entityType,entityId,operation,status,createdAt)
        VALUES('o','m',?,?,'workspace:w','note','n','upsert','pending','now')`, [id,deviceId]);
      expect((await fetchSyncDiagnostics()).lastError).toBe("WORKSPACE_READ_ONLY");
    });

    const firstSync = async (plan: () => unknown) => {
      const { db } = await prepare();
      const base = mocks.fetch.getMockImplementation()!;
      const note = (id: string) => ({ entityType: "note", entityId: id, payload: { id, userId, notebookId: "cloud", workspaceId: null, title: id, content: "", contentText: "", contentFormat: "markdown", version: 1, createdAt: "now", updatedAt: "now" } });
      const book = { entityType: "notebook", entityId: "cloud", payload: { id: "cloud", userId, workspaceId: null, parentId: null, name: "Cloud", createdAt: "now", updatedAt: "now" } };
      let releasePage!: (result: "ok" | "broken") => void;
      const gate = new Promise<"ok" | "broken">((resolve) => { releasePage = resolve; });
      mocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/snapshot?") && !url.includes("cursor=")) return { ok: true, json: async () => ({ snapshotSequence: 1, nextCursor: "p2", items: [book, note("c-1"), note("c-2")] }) };
        if (url.includes("/snapshot?")) {
          if (await gate === "broken") throw new TypeError("offline");
          return { ok: true, json: async () => ({ snapshotSequence: 1, nextCursor: null, items: [note("c-3")] }) };
        }
        if (url.includes("/plan?")) return plan();
        return base(url, init);
      });
      await db.run("DELETE FROM sync_state");
      await triggerSyncNow();
      await vi.advanceTimersByTimeAsync(0);
      return { db, releasePage };
    };

    it("DCC-011: 首次同步按写入的笔记数显示进度，完成后收起，通知不超过每 500 毫秒一次", async () => {
      const { releasePage } = await firstSync(() => ({ ok: true, json: async () => ({ entityTypes: ["notebook","note","tag","note_tag","favorite","attachment","task","task_reminder","diary","mindmap"], noteCount: 3 }) }));
      const notified = vi.fn();
      window.addEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, notified);
      try {
        await vi.advanceTimersByTimeAsync(499);
        expect(notified).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(notified).toHaveBeenCalledOnce();
      } finally { window.removeEventListener(MOBILE_SYNC_STATUS_CHANGED_EVENT, notified); }
      expect(await fetchSyncDiagnostics()).toMatchObject({ lastSyncAt: null, bootstrap: { phase: "downloading", notes: 2, total: 3 } });
      releasePage("ok");
      await vi.advanceTimersByTimeAsync(1000);
      expect(await fetchSyncDiagnostics()).toMatchObject({ bootstrap: null, lastSyncAt: expect.any(String) });
    });

    it("取不到总数不影响首次同步，只显示已下载多少篇", async () => {
      const plan = vi.fn(() => ({ ok: false, status: 500, json: async () => ({ code: "SERVER_ERROR" }) }));
      const { db, releasePage } = await firstSync(plan);
      expect(plan).toHaveBeenCalledOnce();
      expect((await fetchSyncDiagnostics()).bootstrap).toEqual({ phase: "downloading", notes: 2, total: null });
      releasePage("ok");
      await vi.advanceTimersByTimeAsync(1000);
      expect(await db.query("SELECT id FROM notes WHERE id LIKE 'c-%' ORDER BY id")).toHaveLength(3);
      expect(await fetchSyncDiagnostics()).toMatchObject({ bootstrap: null, lastError: null, lastSyncAt: expect.any(String) });
    });

    it("DCC-011: 首次下载中断后不留旧数字，也不算同步过", async () => {
      const { releasePage } = await firstSync(() => ({ ok: true, json: async () => ({ entityTypes: ["notebook","note","tag","note_tag","favorite","attachment","task","task_reminder","diary","mindmap"], noteCount: 3 }) }));
      releasePage("broken");
      await vi.advanceTimersByTimeAsync(1000);
      expect(await fetchSyncDiagnostics()).toMatchObject({ bootstrap: { phase: "interrupted" }, lastError: "NETWORK_UNAVAILABLE", lastSyncAt: null });
    });
  });
});
