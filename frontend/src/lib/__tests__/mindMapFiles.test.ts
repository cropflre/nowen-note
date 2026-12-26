// @vitest-environment jsdom

import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { resolveAttachmentUrl } from "@/lib/api.impl";
import { installMobileLocalFirstBridge } from "@/lib/mobileLocalFirstBridge";
import type { NativeAttachmentStore } from "@/lib/nativeAttachmentStore";
import { openNativeDatabase, type NativeDatabase } from "@/lib/nativeDatabase";
import { createNativeLocalRepository } from "@/lib/nativeLocalRepository";

const fixture = vi.hoisted(() => ({ raw: undefined as unknown as DatabaseSync }));
const { DatabaseSync: SQLiteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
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
      };
    }
  },
}));

type Call = { method: string; path: string; body: unknown };
const LIBRARY_COPY = "33333333-3333-4333-8333-333333333333";

/** 记录每个请求；上传返回去重后的另一个 id，attach 返回带签名地址的文件。 */
function stubServer(): Call[] {
  const calls: Call[] = [];
  const respond = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "https://notes.example");
    const path = url.pathname + url.search;
    calls.push({ method: init.method ?? "GET", path, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    const id = path.includes("/upload") ? "note-owned" : LIBRARY_COPY;
    const payload = path.startsWith("/api/files?")
      ? { items: [], total: 0, page: 1, pageSize: 20 }
      : { id, filename: "合同.pdf", mimeType: "application/pdf", size: 3, url: `/api/attachments/${id}`, accessUrls: { [id]: `/api/attachments/${id}?exp=9999999999&sig=signed` } };
    return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  vi.stubGlobal("fetch", vi.fn(respond));
  Object.assign(window, { CapacitorWebFetch: vi.fn(respond) });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  Reflect.deleteProperty(window, "Capacitor");
  Reflect.deleteProperty(window, "CapacitorWebFetch");
});

const contract = () => new File(["abc"], "合同.pdf", { type: "application/pdf" });
const team = { id: "map-1", workspaceId: "team" };
const personal = { id: "map-2", workspaceId: null };

async function exerciseRemote(calls: Call[]) {
  await api.mindMapFiles.list(team, { q: "合同", page: 1 });
  await api.mindMapFiles.list(personal, { page: 1 });
  expect(calls.splice(0).map((call) => call.path)).toEqual([
    `/api/files?q=${encodeURIComponent("合同")}&page=1&workspaceId=team`,
    "/api/files?page=1",
  ]);

  const saved = await api.mindMapFiles.upload(team, contract());
  expect(calls[0]).toMatchObject({ method: "POST", path: "/api/files/upload?workspaceId=team" });
  // 服务端去重后可能给出某篇笔记名下的文件，必须再换成文件库里的那份。
  expect(calls[1]).toEqual({ method: "POST", path: "/api/files/note-owned/prepare-insert", body: { mindmapId: "map-1" } });
  expect(saved.id).toBe(LIBRARY_COPY);
  calls.length = 0;

  await api.mindMapFiles.upload(personal, contract());
  expect(calls[0].path).toBe("/api/files/upload");
  calls.length = 0;

  await api.mindMapFiles.attach(personal, "a/b");
  await api.mindMapFiles.get(LIBRARY_COPY);
  expect(calls.map((call) => call.path)).toEqual(["/api/files/a%2Fb/prepare-insert", `/api/files/${LIBRARY_COPY}`]);
  expect(resolveAttachmentUrl(`/api/attachments/${LIBRARY_COPY}`)).toContain("sig=signed");
}

describe("files for diagram nodes", () => {
  it("use the diagram's space, not the workspace that happens to be open", async () => {
    localStorage.setItem("nowen-server-url", "https://notes.example");
    localStorage.setItem("nowen-token", "token");
    localStorage.setItem("nowen-current-workspace", "somewhere-else");
    await exerciseRemote(stubServer());
  });
});

describe("files for diagram nodes on Android", () => {
  let db: NativeDatabase;
  let restore: () => void;
  let blobs: Map<string, unknown>;

  beforeEach(async () => {
    Reflect.deleteProperty(globalThis, "__nowenNoteNativeDatabaseState");
    Object.assign(window, { Capacitor: { platform: "android", isNativePlatform: () => true } });
    localStorage.setItem("nowen-server-url", "https://notes.example");
    localStorage.setItem("nowen-mobile-force-local-mode", "1");
    fixture.raw = new SQLiteDatabase(":memory:");
    db = await openNativeDatabase("mind-map-files-test");
    blobs = new Map();
    const attachments = {
      save: async ({ attachmentId, data }: { attachmentId: string; data: Blob }) => {
        blobs.set(attachmentId, data);
        return { attachmentId, path: attachmentId, size: data.size, sha256: attachmentId, mtime: 0, uri: attachmentId };
      },
      resolveUrl: async (id: string) => blobs.has(id) ? `capacitor://localhost/${id}` : null,
      remove: async (id: string) => { blobs.delete(id); },
    } as unknown as NativeAttachmentStore;
    const userId = "android-local-user";
    const repository = createNativeLocalRepository({ db, attachments, accountId: "local", userId, getScopeKey: () => "personal" });
    restore = installMobileLocalFirstBridge(repository, db, userId);
  });

  afterEach(async () => {
    restore();
    await db.close();
    fixture.raw.close();
  });

  it("stay in the device's own library while offline", async () => {
    const calls = stubServer();
    const map = await api.createMindMap({ title: "图", data: "{}" });
    const saved = await api.mindMapFiles.upload(map, contract());
    expect(saved).toMatchObject({ filename: "合同.pdf", mimeType: "application/pdf", size: 3 });
    expect((await api.mindMapFiles.list(map, {})).items.map((item) => item.id)).toEqual([saved.id]);
    expect((await api.mindMapFiles.get(saved.id)).url).toBe(`capacitor://localhost/${saved.id}`);
    expect((await api.mindMapFiles.attach(map, saved.id)).id).toBe(saved.id);
    await expect(api.mindMapFiles.attach(map, "missing")).rejects.toMatchObject({ code: "FILE_NOT_FOUND" });
    await expect(api.mindMapFiles.attach({ id: map.id, workspaceId: "team" }, saved.id)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("DCC-009: a local map reopens with the original image, note and title marks offline", async () => {
    const calls = stubServer();
    const map = await api.createMindMap({ title: "例题", data: "{}" });
    const image = new File(["image bytes"], "题图.png", { type: "image/png" });
    const saved = await api.mindMapFiles.upload(map, image);
    const data = { root: {
      id: "root", text: "例题", children: [], note: "**解法**\n![题图](#demo)",
      textMarks: [{ start: 0, end: 1, highlight: true }],
      attachments: [{ id: saved.id, name: image.name, mimeType: image.type, size: image.size, noteKey: "demo", previewWidth: 220 }],
    } };
    await api.updateMindMap(map.id, { data: JSON.stringify(data) });
    expect(JSON.parse((await api.getMindMap(map.id)).data)).toEqual(data);
    expect((await api.mindMapFiles.get(saved.id)).url).toBe(`capacitor://localhost/${saved.id}`);
    expect(blobs.get(saved.id)).toBe(image);
    expect(calls).toEqual([]);
  });

  it("go to the server while online, because the diagram lives there", async () => {
    localStorage.removeItem("nowen-mobile-force-local-mode");
    localStorage.setItem("nowen-token", "token");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    await exerciseRemote(stubServer());
    expect(blobs.size).toBe(0);
  });

  it("DCC-007: survive emptying the trash while a diagram still uses them", async () => {
    const map = await api.createMindMap({ title: "图", data: "{}" });
    const saved = await api.mindMapFiles.upload(map, contract());
    await api.updateMindMap(map.id, { data: JSON.stringify({ root: { id: "root", text: "图", attachments: [{ id: saved.id, name: "合同.pdf", mimeType: "", size: 3 }], children: [] } }) });
    const { noteId } = (await db.query<{ noteId: string }>("SELECT noteId FROM attachments WHERE id=?", [saved.id]))[0];
    await api.updateNote(noteId, { isTrashed: 1 } as never);

    await expect(api.emptyTrash()).rejects.toMatchObject({ code: "FILE_IN_USE" });
    await expect(api.deleteNote(noteId)).rejects.toMatchObject({ code: "FILE_IN_USE" });
    expect(blobs.has(saved.id)).toBe(true);
    expect((await api.mindMapFiles.get(saved.id)).id).toBe(saved.id);

    // 图进了回收站仍可能恢复，文件还不能删；节点不再引用后才可以。
    await api.deleteMindMap(map.id);
    await expect(api.emptyTrash()).rejects.toMatchObject({ code: "FILE_IN_USE" });
    await api.deleteMindMapPermanently(map.id);
    expect(await api.emptyTrash()).toMatchObject({ count: 1 });
    await expect(api.mindMapFiles.get(saved.id)).rejects.toThrow();
  });
});
