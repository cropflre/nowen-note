// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { rememberPageBody } from "@/lib/noteBody";
import { loadNoteCacheFirst } from "@/lib/noteLoadSource";
import { isNoteSaving } from "@/lib/noteSaves";
import { installNoteSyncSafety } from "@/lib/noteSyncSafety";
import { installNoteUpdateSerialQueue } from "@/lib/noteUpdateSerialQueue";
import { getQueue } from "@/lib/offlineQueue";
import type { Note } from "@/types";

const local = vi.hoisted(() => ({ cached: null as unknown, putNote: vi.fn(async () => {}) }));
vi.mock("@/lib/localStore", async (original) => ({
  ...(await original<object>()),
  getNote: async () => local.cached,
  isNoteDetailCached: () => true,
  putNote: local.putNote,
}));

const { getNote, updateNote } = api;
const note = (version: number, content: string, fields: Partial<Note> = {}) => ({
  id: "n1", userId: "u1", notebookId: "b1", title: "标题", content, contentText: content, contentFormat: "markdown", version, isPinned: 0,
  createdAt: "2026-12-25T00:00:00.000Z", updatedAt: "2026-12-25T00:00:00.000Z", ...fields,
}) as Note;

/** 收到保存就写下，回答要等 `answer()`；读到的是当时的内容。 */
function installServer() {
  let server = note(4, "甲");
  let slowRead: Promise<void> | undefined;
  const answers: Array<() => void> = [];
  Object.assign(api, {
    getNote: async () => {
      const read = server;
      await slowRead;
      return read;
    },
    updateNote: vi.fn((_id: string, { version, ...data }: Partial<Note>) => new Promise<Note>((resolve, reject) => answers.push(() => {
      if (data.content !== undefined && server.isTrashed) {
        reject(Object.assign(new Error("权限不足"), { status: 403, code: "FORBIDDEN" }));
        return;
      }
      if (version !== undefined && version !== server.version) {
        reject(Object.assign(new Error("conflict"), { status: 409, code: "VERSION_CONFLICT", currentVersion: server.version }));
        return;
      }
      server = { ...server, ...data, version: server.version + 1 };
      resolve(server);
    }))),
  });
  return {
    get note() { return server; },
    change: (fields: Partial<Note>) => { server = { ...server, ...fields, version: server.version + 1 }; },
    answer: () => vi.waitFor(() => answers.shift()!()),
    get waiting() { return answers.length; },
    /** 之后的读取先停住，返回的函数放行。 */
    holdReads() {
      let release!: () => void;
      slowRead = new Promise((resolve) => { release = () => { slowRead = undefined; resolve(); }; });
      return release;
    },
  };
}

function uninstall() {
  const installed = window as unknown as Record<string, (() => void) | undefined>;
  installed.__NOWEN_NOTE_UPDATE_SERIAL_QUEUE_V1__?.();
  installed.__NOWEN_NOTE_SYNC_SAFETY_V1__?.();
  Object.assign(api, { getNote, updateNote });
}

describe("保存还没得到回音就重新打开笔记", () => {
  let server: ReturnType<typeof installServer>;
  const open = async () => {
    const opened = await loadNoteCacheFirst({ noteId: "n1", fetchRemote: () => api.getNote("n1") });
    rememberPageBody("n1", opened);
    return opened;
  };
  const type = (from: Note, content: string) => {
    rememberPageBody("n1", { ...from, content });
    return api.updateNote("n1", { version: from.version, title: from.title, content, contentText: content, contentFormat: from.contentFormat });
  };

  beforeEach(() => {
    uninstall();
    localStorage.clear();
    local.cached = null;
    local.putNote.mockClear();
    server = installServer();
    installNoteSyncSafety();
    installNoteUpdateSerialQueue();
  });
  afterEach(uninstall);

  async function writeOnAfterReopening(cached: Note | null) {
    const first = type(await open(), "甲乙");
    local.cached = cached;
    local.putNote.mockClear();
    const again = await open();
    expect(again).toMatchObject({ content: "甲乙", contentText: "甲乙", version: 4 });

    const second = type(again, "甲乙丙");
    await server.answer();
    await server.answer();
    await Promise.all([first, second]);
    expect(server.note).toMatchObject({ content: "甲乙丙", version: 6 });
    expect(getQueue()).toEqual([]);
    // 还没得到确认的内容不能当成服务器的版本存进缓存
    expect(local.putNote).not.toHaveBeenCalled();
  }

  it("DCC-004: 服务器给的还是旧的，看到的是刚写的，接着写不会把它盖掉", () => writeOnAfterReopening(null));

  it("DCC-004: 本机缓存里还是旧的，看到的是刚写的，接着写不会把它盖掉", () => writeOnAfterReopening(note(3, "更早的")));

  it("DCC-004: 读的时候刚好存好了，不拿保存之前的那一版", async () => {
    const saving = type(await open(), "甲乙");
    const release = server.holdReads();
    const opening = open();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await server.answer();
    await saving;
    release();
    await expect(opening).resolves.toMatchObject({ content: "甲乙", version: 5 });
  });

  it("DCC-004: 核对缓存的权限时刚好存好了，也不拿缓存里的旧内容", async () => {
    const saving = type(await open(), "甲乙");
    local.cached = note(4, "甲");
    const opening = loadNoteCacheFirst({
      noteId: "n1",
      fetchRemote: () => api.getNote("n1"),
      verifyCachedAccess: async () => {
        await server.answer();
        await saving;
      },
    });
    await expect(opening).resolves.toMatchObject({ content: "甲乙", version: 5 });
  });

  it("DCC-004: 别处刚改过正文就原样给出，没送到的那一份留着由冲突处理", async () => {
    const saving = type(await open(), "甲乙");
    server.change({ content: "别处写的" });
    await expect(open()).resolves.toMatchObject({ content: "别处写的", version: 5 });
    await server.answer();
    await expect(saving).resolves.toMatchObject({ __syncPending: true });
    expect(getQueue()).toMatchObject([{ conflict: true, body: { content: "甲乙" } }]);
  });

  it("DCC-004: 别处只改了置顶，看到的是刚写的，置顶也在", async () => {
    const saving = type(await open(), "甲乙");
    server.change({ isPinned: 1 });
    await expect(open()).resolves.toMatchObject({ content: "甲乙", version: 5, isPinned: 1 });
    await server.answer();
    await server.answer();
    await expect(saving).resolves.toMatchObject({ content: "甲乙", version: 6 });
  });

  it("DCC-004: 服务器已经收到前一份，后一份还排着，看到的是后一份", async () => {
    const opened = await open();
    const saves = [type(opened, "甲乙"), type(opened, "甲乙丙")];
    server.change({ content: "甲乙 ^blk_11111111-1111-4111-8111-111111111111" });
    await expect(open()).resolves.toMatchObject({ content: "甲乙丙", version: 5 });
    await server.answer();
    await server.answer();
    await Promise.all(saves);
    expect(server.note.content).toBe("甲乙丙");
  });

  it("DCC-004: 路上的只是标题时，正文和版本号都用读到的那一份", async () => {
    await open();
    const saving = api.updateNote("n1", { version: 4, title: "新标题" });
    server.change({ content: "协同写回的" });
    await expect(open()).resolves.toMatchObject({ title: "新标题", content: "协同写回的", version: 5 });
    await server.answer();
    await saving.catch(() => undefined);
    expect(isNoteSaving("n1")).toBe(false);
  });

  it("DCC-002: 刚写完就移入回收站，编辑器先交出最后几个字，等它们送完再移，不会被拒收", async () => {
    const opened = await open();
    const asked: unknown[] = [];
    const editor = (event: Event) => {
      asked.push((event as CustomEvent).detail);
      if (asked.length === 1) void type(opened, "甲乙");
    };
    window.addEventListener("nowen:before-note-switch", editor);
    const trashing = api.updateNote("n1", { isTrashed: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(server.waiting).toBe(1);
    await server.answer();
    await server.answer();
    await trashing;
    window.removeEventListener("nowen:before-note-switch", editor);
    expect(asked).toEqual([{ noteId: "n1" }]);
    expect(server.note).toMatchObject({ content: "甲乙", isTrashed: 1 });
    expect(getQueue()).toEqual([]);
  });

  it("DCC-002: 刚写完就锁定，编辑器先交出最后几个字，等它们送完再锁，不会被拒收", async () => {
    const opened = await open();
    const editor = () => { if (server.waiting === 0) void type(opened, "甲乙"); };
    window.addEventListener("nowen:before-note-switch", editor);
    const locking = api.updateNote("n1", { isLocked: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(server.waiting).toBe(1);
    await server.answer();
    await server.answer();
    await locking;
    window.removeEventListener("nowen:before-note-switch", editor);
    expect(server.note).toMatchObject({ content: "甲乙", isLocked: 1 });
    expect(getQueue()).toEqual([]);
  });
});
