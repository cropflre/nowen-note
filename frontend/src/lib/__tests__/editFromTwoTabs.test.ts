// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";

const ID = "3b6f1c1e-7f5c-4d3b-9a55-000000000001";

/** 与真实服务端相同的版本规则：带的版本号不对就拒绝。 */
const server = {
  notes: new Map<string, Note>(),
  offline: false,
  /** 暂时建不了新笔记，冲突副本也就存不下来。 */
  refuseCreate: false,
  answer(input: RequestInfo | URL, init?: RequestInit): Response {
    if (this.offline) throw new TypeError("Failed to fetch");
    const request = input instanceof Request ? input : null;
    const path = new URL(request?.url ?? String(input), "https://sync.test").pathname.replace(/^\/api/, "");
    const method = init?.method ?? request?.method ?? "GET";
    const id = path.match(/^\/notes\/([^/]+)$/)?.[1];
    if (method === "PUT" && id) {
      const note = this.notes.get(id);
      const { version, ...body } = JSON.parse(String(init?.body));
      if (!note) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
      if (version !== undefined && version !== note.version) {
        return Response.json({ code: "VERSION_CONFLICT", currentVersion: note.version }, { status: 409 });
      }
      this.notes.set(id, { ...note, ...body, version: note.version + 1 });
      return Response.json(this.notes.get(id));
    }
    if (method === "POST" && path === "/notes") {
      if (this.refuseCreate) return Response.json({ error: "暂时不行" }, { status: 503 });
      const body = JSON.parse(String(init?.body));
      if (this.notes.has(body.id)) return Response.json({ code: "NOTE_ID_CONFLICT" }, { status: 409 });
      this.notes.set(body.id, { ...serverNote(body.content, 1), ...body, version: 1 });
      return Response.json(this.notes.get(body.id), { status: 201 });
    }
    if (id) {
      const note = this.notes.get(id);
      return note ? Response.json(note) : Response.json({ code: "NOT_FOUND" }, { status: 404 });
    }
    return Response.json(path === "/notebooks" ? [{ id: "book", workspaceId: null }] : []);
  },
  /** 另一台设备直接改了这篇。 */
  changeElsewhere(content: string) {
    const note = this.notes.get(ID) as Note;
    this.notes.set(ID, { ...note, content, contentText: content, version: note.version + 1 });
  },
  contents: () => [...server.notes.values()].map((note) => note.content),
};

const serverNote = (content: string, version: number) => ({
  id: ID, userId: "alice", notebookId: "book", workspaceId: null, title: "标题", content, contentText: content, contentFormat: "markdown", version,
  isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0, sortOrder: 0,
  createdAt: "2026-12-24 00:00:00", updatedAt: "2026-12-24 00:00:00",
}) as unknown as Note;

/** 每个标签页各有一份模块，共用 localStorage；编辑器只保留保存时用到的部分。 */
async function openTab() {
  vi.resetModules();
  for (const key of Object.keys(window)) if (/^__NOWEN_.*_V1__$/.test(key)) delete (window as unknown as Record<string, unknown>)[key];
  const [{ api }, { installNoteSyncSafety }, queue, { syncNow }, { rememberPageBody }, drafts] = await Promise.all([
    import("@/lib/api"), import("@/lib/noteSyncSafety"), import("@/lib/offlineQueue"), import("@/lib/syncEngine"),
    import("@/lib/noteBody"), import("@/lib/draftStorage"),
  ]);
  installNoteSyncSafety();
  let shown: Note;
  const show = (note: Note) => {
    shown = note;
    rememberPageBody(note.id, note);
  };
  const open = async () => show(await api.getNote(ID));
  const write = async (content: string) => {
    const payload = { title: shown.title, content, contentText: content, contentFormat: shown.contentFormat, version: shown.version };
    const local = { ...shown, content, contentText: content };
    show(local);
    const saved = await api.updateNote(ID, payload).catch((error: { queued?: boolean }) => {
      if (!error.queued) throw error;
      return null;
    });
    if (saved) show({ ...local, version: saved.version });
  };
  return { api, queue, drafts, sync: () => syncNow({ retryNow: true }), show, open, write, shown: () => shown };
}

const texts = (queue: { getQueue(): Array<{ body: Record<string, unknown> | null }> }) => queue.getQueue().map((item) => item.body?.content);

describe("同一浏览器的两个标签页编辑同一篇笔记", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    localStorage.clear();
    localStorage.setItem("nowen-server-url", "https://sync.test");
    localStorage.setItem("nowen-token", `x.${btoa(JSON.stringify({ userId: "alice" }))}.x`);
    Object.assign(server, { notes: new Map([[ID, serverNote("原来的", 1)]]), offline: false, refuseCreate: false });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => server.answer(input, init)));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function twoTabs() {
    const one = await openTab();
    const two = await openTab();
    await one.open();
    await two.open();
    return [one, two] as const;
  }

  it("DCC-004: 断网时各写了一份，恢复后两份都在，不会只剩后写的那份", async () => {
    const [one, two] = await twoTabs();
    server.offline = true;
    await one.write("甲写的");
    await two.write("乙写的");
    await one.write("甲写的，又接着写");
    expect(texts(one.queue)).toEqual(["甲写的，又接着写", "乙写的"]);

    server.offline = false;
    await one.sync();
    await two.sync();
    expect(server.notes.get(ID)?.content).toBe("甲写的，又接着写");
    expect(server.contents().sort()).toEqual(["乙写的", "甲写的，又接着写"].sort());
    expect(one.queue.getQueue()).toEqual([]);
  });

  it("DCC-004: 冲突还没处理完，另一个标签页接着写，也不会盖掉别的设备刚存的内容", async () => {
    const [one, two] = await twoTabs();
    server.offline = true;
    await one.write("甲写的");
    server.changeElsewhere("别的设备写的");
    Object.assign(server, { offline: false, refuseCreate: true });
    await one.sync();
    await two.write("乙写的");
    await two.write("乙写的，又接着写");
    expect(texts(one.queue)).toEqual(["甲写的", "乙写的，又接着写"]);

    server.refuseCreate = false;
    await two.sync();
    await one.sync();
    expect(server.notes.get(ID)?.content).toBe("别的设备写的");
    expect(server.contents().sort()).toEqual(["乙写的，又接着写", "别的设备写的", "甲写的"].sort());

    // 冲突是另一个标签页处理掉的，本页还不知道：接着写也只能另外保留。
    await one.write("甲写的，后来又写");
    await one.sync();
    expect(server.notes.get(ID)?.content).toBe("别的设备写的");
    expect(server.contents()).toContain("甲写的，后来又写");
  });

  it("DCC-002: 重新打开页面后接着写，还是同一份修改，不会多出一篇副本", async () => {
    const before = await openTab();
    await before.open();
    server.offline = true;
    await before.write("离线写的");
    const reopened = await openTab();
    reopened.show(before.queue.withUnsentEdit(serverNote("原来的", 1)));
    expect(reopened.shown().content).toBe("离线写的");
    await reopened.write("离线写的，又接着写");
    expect(texts(reopened.queue)).toEqual(["离线写的，又接着写"]);

    server.offline = false;
    await reopened.sync();
    expect(server.contents()).toEqual(["离线写的，又接着写"]);
  });

  it("DCC-003: 一个标签页在线存好了，另一个标签页还没送到的内容不能丢", async () => {
    const [one, two] = await twoTabs();
    server.offline = true;
    await one.write("甲离线写的");
    server.offline = false;
    await two.write("乙在线写的");
    expect(server.notes.get(ID)?.content).toBe("乙在线写的");
    expect(texts(one.queue)).toEqual(["甲离线写的"]);
    await two.sync();
    expect(server.contents().sort()).toEqual(["乙在线写的", "甲离线写的"].sort());
  });

  it("DCC-004: 本页写的由另一个标签页送到了，接着写直接往下存，不算冲突", async () => {
    const [one, two] = await twoTabs();
    server.offline = true;
    await one.write("甲写的");
    server.offline = false;
    await two.sync();
    expect(server.notes.get(ID)).toMatchObject({ content: "甲写的", version: 2 });
    expect(one.shown().version).toBe(1);
    await one.write("甲写的，又接着写");
    expect(server.contents()).toEqual(["甲写的，又接着写"]);
    expect(one.queue.getQueue()).toEqual([]);
  });

  it("DCC-004: 离线新建的笔记在两个标签页里各写了一份，两份都送到", async () => {
    const [one, two] = await twoTabs();
    server.notes.clear();
    server.offline = true;
    const created = await one.api.createNote({ id: ID, notebookId: "book", title: "标题", content: "", contentText: "", contentFormat: "markdown" });
    one.show(created);
    two.show(two.queue.withUnsentEdit(created));
    await one.write("甲写的");
    await two.write("乙写的");
    server.offline = false;
    await one.sync();
    await two.sync();
    expect(server.contents().sort()).toEqual(["乙写的", "甲写的"].sort());
    expect(server.notes.get(ID)?.content).toBe("甲写的");
    expect(one.queue.getQueue()).toEqual([]);
  });
});
