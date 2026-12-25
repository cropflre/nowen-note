// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { markOfflineNoteSnapshot, clearOfflineNoteSnapshot } from "@/lib/offlineRead";
import {
  installNoteSyncSafety,
  NOTE_SYNC_PENDING_EVENT,
  rememberSharedSave,
} from "@/lib/noteSyncSafety";
import { enqueue, getQueue, isBuiltOn } from "@/lib/offlineQueue";
import type { BlockPatchResult } from "@/lib/blockPatchApi";
import { saveNoteBlocks } from "@/lib/noteBlockSave";
import type { Note } from "@/types";

const INSTALL_KEY = "__NOWEN_NOTE_SYNC_SAFETY_V1__";
const realGetNote = api.getNote;
const realUpdateNote = api.updateNote;
const realUpdateNoteConfirmed = api.updateNoteConfirmed;

function note(version: number, content = "server body") {
  return {
    id: "note-1",
    userId: "user-1",
    notebookId: "notebook-1",
    workspaceId: null,
    title: "Title",
    content,
    contentText: content,
    contentFormat: "markdown",
    version,
    isPinned: 0,
    isFavorite: 0,
    isLocked: 0,
    isArchived: 0,
    isTrashed: 0,
    sortOrder: 0,
    createdAt: "2026-07-10T00:00:00.000Z",
    updatedAt: "2026-07-10T00:00:00.000Z",
    tags: [],
  } as any;
}

beforeEach(() => {
  localStorage.clear();
  clearOfflineNoteSnapshot("note-1");
  const uninstall = (window as any)[INSTALL_KEY] as (() => void) | undefined;
  uninstall?.();
  (api as any).getNote = realGetNote;
  (api as any).updateNote = realUpdateNote;
  api.updateNoteConfirmed = realUpdateNoteConfirmed;
});

afterEach(() => {
  const uninstall = (window as any)[INSTALL_KEY] as (() => void) | undefined;
  uninstall?.();
  (api as any).getNote = realGetNote;
  (api as any).updateNote = realUpdateNote;
  api.updateNoteConfirmed = realUpdateNoteConfirmed;
  clearOfflineNoteSnapshot("note-1");
});

describe("installed note sync safety", () => {
  const transport = api as unknown as Record<"getNote" | "updateNote" | "updateNoteConfirmed", unknown>;
  const queued = (body: Record<string, unknown>) => enqueue({
    type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT", body,
  });
  const save = () => api.updateNote("note-1", {
    version: 4, title: "Title", content: "AB", contentText: "AB", contentFormat: "markdown",
  });

  it("DCC-004: a confirmed save drops the older failed upload it contains, so replay cannot invent a conflict copy", async () => {
    transport.getNote = vi.fn();
    transport.updateNote = vi.fn().mockResolvedValue(note(5, "AB"));
    installNoteSyncSafety();
    queued({ version: 4, title: "Title", content: "A", contentText: "A", writeSource: "live-autosave", encryptedBlocksVersion: 1 });
    await save();
    expect(getQueue()).toEqual([]);
  });

  it("DCC-004: a confirmed save keeps queued changes it does not contain", async () => {
    transport.getNote = vi.fn();
    transport.updateNote = vi.fn().mockImplementation(async () => {
      queued({ version: 4, title: "Title", content: "ABC", contentText: "ABC" });
      return note(5, "AB");
    });
    installNoteSyncSafety();
    queued({ version: 4, title: "Title", content: "A", contentText: "A", writeSource: "live-autosave", encryptedBlocksVersion: 1 });
    await save();
    expect(getQueue()).toHaveLength(1);
    expect(getQueue()[0].body).toMatchObject({ content: "ABC" });
  });

  const versionConflict = (currentVersion: number) => Object.assign(new Error("conflict"), {
    status: 409, code: "VERSION_CONFLICT", currentVersion,
  });

  it("DCC-004: another device's edit this page has merely read is never overwritten by a save based on the older version", async () => {
    const put = vi.fn().mockRejectedValue(versionConflict(5));
    transport.getNote = vi.fn().mockResolvedValueOnce(note(4, "A")).mockResolvedValue(note(5, "their edit"));
    transport.updateNote = put;
    installNoteSyncSafety();
    await api.getNote("note-1");
    await api.getNote("note-1");
    await expect(save()).resolves.toMatchObject({ content: "AB", __syncPending: true });
    expect(put).toHaveBeenCalledTimes(1);
    expect(getQueue()).toEqual([expect.objectContaining({ conflict: true, localPayload: expect.objectContaining({ content: "AB" }) })]);
  });

  it("DCC-004: typing on after a lost reply continues on the version that save produced", async () => {
    const put = vi.fn().mockRejectedValueOnce(versionConflict(5)).mockResolvedValueOnce(note(6, "AB"));
    transport.getNote = vi.fn().mockResolvedValueOnce(note(4, "")).mockResolvedValue({ ...note(5, "A"), contentText: "derived by the server" });
    transport.updateNote = put;
    installNoteSyncSafety();
    await api.getNote("note-1");
    enqueue({
      type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT",
      body: { version: 4, title: "Title", content: "A", contentText: "A", contentFormat: "markdown" },
    }, { sent: true });
    await expect(save()).resolves.toMatchObject({ version: 6, content: "AB" });
    expect(put).toHaveBeenLastCalledWith("note-1", expect.objectContaining({ version: 5, content: "AB" }));
    expect(getQueue()).toEqual([]);
  });

  it("DCC-004: 没收到回音的那次保存，服务器已经补上隐藏编号，接着写也不会多出冲突副本", async () => {
    const stored = "A ^blk_11111111-1111-4111-8111-111111111111";
    // 编辑器里还没有编号：先是同一份内容再送一遍，再是接着写了一个字
    for (const [content, saves] of [["A", 1], ["AB", 2]] as const) {
      const put = vi.fn().mockRejectedValueOnce(versionConflict(5)).mockResolvedValueOnce(note(6, `AB${stored.slice(1)}`));
      transport.getNote = vi.fn().mockResolvedValueOnce(note(4, "")).mockResolvedValue(note(5, stored));
      transport.updateNote = put;
      installNoteSyncSafety();
      await api.getNote("note-1");
      enqueue({
        type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT",
        body: { version: 4, title: "Title", content: "A", contentText: "A", contentFormat: "markdown" },
      }, { sent: true });
      const saved = await api.updateNote("note-1", { version: 4, title: "Title", content, contentText: content, contentFormat: "markdown" });
      expect(saved).not.toHaveProperty("__syncPending");
      expect(put).toHaveBeenCalledTimes(saves);
      expect(getQueue()).toEqual([]);
      (window as unknown as Record<string, () => void>)[INSTALL_KEY]();
    }
  });

  it("DCC-004: recognises its own save although the server derives the plain text differently", async () => {
    const put = vi.fn().mockRejectedValue(versionConflict(5));
    transport.getNote = vi.fn().mockResolvedValue({ ...note(5, "AB"), contentText: "derived by the server" });
    transport.updateNote = put;
    installNoteSyncSafety();
    queued({ version: 4, title: "Title", content: "A" });
    await expect(save()).resolves.toMatchObject({ version: 5, content: "AB" });
    expect(put).toHaveBeenCalledTimes(1);
    expect(getQueue()).toEqual([]);
  });

  it("DCC-004: pinning a note does not throw away an edit that still waits as a conflict", async () => {
    transport.getNote = vi.fn();
    transport.updateNote = vi.fn().mockResolvedValue({ ...note(6), isPinned: 1 });
    installNoteSyncSafety();
    enqueue({
      type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT", conflict: true, blocked: true,
      errorCode: "VERSION_CONFLICT", body: { version: 4, title: "Title", content: "mine" },
    });
    await api.updateNote("note-1", { isPinned: 1 });
    expect(getQueue()).toHaveLength(1);
    await api.updateNote("note-1", { isTrashed: 1 });
    expect(getQueue()).toEqual([]);
  });

  it("DCC-002: pinning while the text still waits answers with that text, so typing on cannot drop it", async () => {
    transport.getNote = vi.fn();
    transport.updateNote = vi.fn().mockResolvedValue({ ...note(5, "old"), isPinned: 1 });
    installNoteSyncSafety();
    queued({ version: 4, title: "Title", content: "not uploaded yet", contentText: "not uploaded yet" });
    await expect(api.updateNote("note-1", { isPinned: 1 })).resolves.toMatchObject({
      isPinned: 1, content: "not uploaded yet", version: 4,
    });
    expect(getQueue()).toHaveLength(1);
  });

  it("DCC-010: a pin made offline shows at once and says it still waits", async () => {
    transport.getNote = vi.fn().mockResolvedValue(note(4, "body"));
    transport.updateNote = vi.fn().mockImplementation(async (_id: string, data: Record<string, unknown>) => {
      queued(data);
      return { id: "note-1", version: 1, ...data, __offlineQueued: true };
    });
    installNoteSyncSafety();
    await expect(api.updateNote("note-1", { isPinned: 1 })).resolves.toMatchObject({
      isPinned: 1, content: "body", version: 4, userId: "user-1", __offlineQueued: true,
    });
  });

  it("DCC-002: 只送几块存好以后断网置顶，拿到的不是打开时的旧正文", async () => {
    transport.getNote = vi.fn().mockResolvedValue(note(4, "打开时"));
    transport.updateNote = vi.fn().mockImplementation(async (_id: string, data: Record<string, unknown>) => {
      queued(data);
      return { id: "note-1", version: 1, ...data, __offlineQueued: true };
    });
    installNoteSyncSafety();
    const opened = await api.getNote("note-1");
    await saveNoteBlocks(opened, { title: "Title", content: "打开时又写了" }, async (_id, { expectedNoteVersion }) => ({
      content: "打开时又写了", contentText: "打开时又写了", version: expectedNoteVersion + 1, updatedAt: "2026-07-11T00:00:00.000Z",
    } as BlockPatchResult));
    await expect(api.updateNote("note-1", { isPinned: 1 })).resolves.toMatchObject({ isPinned: 1, content: "打开时又写了", version: 5 });
  });

  it("DCC-002: 协同的正文写回笔记以后断网置顶，拿到的是写回的那一版，不是打开时的旧正文", async () => {
    transport.getNote = vi.fn().mockResolvedValue(note(4, "打开时的正文"));
    transport.updateNote = vi.fn().mockImplementation(async (_id: string, data: Record<string, unknown>) => {
      queued(data);
      return { id: "note-1", version: 1, ...data, __offlineQueued: true };
    });
    installNoteSyncSafety();
    // 没有读过这篇就不知道其余的字段，记不成完整的一版
    expect(rememberSharedSave("note-1", { content: "协同写的", contentText: "协同写的", version: 6, updatedAt: "2026-07-11 00:00:00" })).toBeNull();
    await api.getNote("note-1");
    expect(rememberSharedSave("note-1", { content: "协同写的", contentText: "协同写的", version: 6, updatedAt: "2026-07-11 00:00:00" }))
      .toMatchObject({ title: "Title", content: "协同写的", version: 6, notebookId: "notebook-1" });
    // 更早的写回晚到，不倒退
    expect(rememberSharedSave("note-1", { content: "协同", contentText: "协同", version: 5, updatedAt: "2026-07-11 00:00:00" })).toBeNull();
    await expect(api.updateNote("note-1", { isPinned: 1 })).resolves.toMatchObject({ isPinned: 1, content: "协同写的", version: 6 });
  });

  it("DCC-004: a property saved directly is not changed back by the older queued edit", async () => {
    transport.getNote = vi.fn();
    transport.updateNote = vi.fn().mockResolvedValue({ ...note(5), isPinned: 0 });
    installNoteSyncSafety();
    queued({ version: 4, content: "waiting", isPinned: 1 });
    queued({ notebookId: "other" });
    await expect(api.updateNote("note-1", { isPinned: 0 })).resolves.toMatchObject({ isPinned: 0, content: "waiting" });
    expect(getQueue().map((item) => item.body)).toEqual([{ version: 4, content: "waiting", notebookId: "other" }]);

    await api.updateNote("note-1", { notebookId: "third" });
    expect(getQueue().map((item) => item.body)).toEqual([{ version: 4, content: "waiting" }]);
  });

  it("DCC-004: a title saved directly does not turn the text that still waits into a conflict", async () => {
    transport.getNote = vi.fn().mockResolvedValue(note(4, "before"));
    transport.updateNote = vi.fn().mockResolvedValue({ ...note(5, "before"), title: "New title" });
    installNoteSyncSafety();
    await api.getNote("note-1");
    queued({ version: 4, title: "Title", content: "waiting", contentText: "waiting", contentFormat: "markdown" });
    await api.updateNote("note-1", { version: 4, title: "New title" });

    const [item] = getQueue();
    expect(item.body).toEqual({ version: 4, content: "waiting", contentText: "waiting", contentFormat: "markdown" });
    expect(isBuiltOn(item, { ...note(5, "before"), title: "New title" })).toBe(true);
    expect(isBuiltOn(item, { ...note(6, "their edit"), title: "New title" })).toBe(false);
  });

  it("DCC-004: converting a note takes over the text that still waited instead of leaving it to conflict later", async () => {
    transport.getNote = vi.fn();
    transport.updateNote = vi.fn();
    transport.updateNoteConfirmed = vi.fn(async (_id: string, data: Partial<Note>) => ({ ...note(6), ...data, version: 6 }));
    installNoteSyncSafety();
    queued({ version: 4, title: "Title", content: "waiting", contentText: "waiting", isPinned: 1 });
    await api.updateNoteConfirmed("note-1", { content: "{}", contentText: "waiting", contentFormat: "tiptap-json", version: 5 });
    expect(getQueue().map((item) => item.body)).toEqual([{ isPinned: 1 }]);

    queued({ version: 6, title: "Renamed offline", content: "waiting" });
    await api.updateNoteConfirmed("note-1", { content: "{}", version: 6 });
    expect(getQueue()[0].body).toMatchObject({ title: "Renamed offline" });
  });

  it("DCC-010: an unreachable server queues the edit instead of calling it a conflict", async () => {
    const put = vi.fn().mockResolvedValue({ id: "note-1", version: 4, __offlineQueued: true });
    transport.getNote = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    transport.updateNote = put;
    markOfflineNoteSnapshot(note(4, "A"));
    installNoteSyncSafety();
    await expect(save()).rejects.toMatchObject({ code: "OFFLINE_WRITE_QUEUED" });
    expect(put).toHaveBeenCalledTimes(1);
    expect(getQueue().some((item) => item.conflict)).toBe(false);
    expect(localStorage.getItem("nowen-note-sync-conflicts:v1")).toBeNull();
  });

  it("DCC-004: a confirmed save keeps a queued pin change", async () => {
    transport.getNote = vi.fn();
    transport.updateNote = vi.fn().mockResolvedValue(note(5, "AB"));
    installNoteSyncSafety();
    queued({ version: 4, title: "Title", content: "A", isPinned: 1 });
    await save();
    // 旧正文已经包含在刚存好的这一份里，留着只会变成一篇冲突副本。
    expect(getQueue().map((item) => item.body)).toEqual([{ isPinned: 1 }]);
  });

  it("returns a complete local-pending note instead of reporting an optimistic response as saved", async () => {
    const transportUpdate = vi.fn().mockResolvedValue(note(4, "local body"));
    (api as any).getNote = vi.fn().mockResolvedValue(note(4));
    (api as any).updateNote = transportUpdate;
    installNoteSyncSafety();

    const pending = vi.fn();
    window.addEventListener(NOTE_SYNC_PENDING_EVENT, pending);
    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "local body",
      contentText: "local body",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({
      id: "note-1",
      userId: "user-1",
      notebookId: "notebook-1",
      version: 4,
      content: "local body",
      __syncPending: true,
    });
    window.removeEventListener(NOTE_SYNC_PENDING_EVENT, pending);

    expect(transportUpdate).toHaveBeenCalledTimes(1);
    expect(pending).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("nowen-draft-note-1")).toContain("local body");
  });

  it("preserves a stale offline edit as one pending conflict without issuing PUT", async () => {
    const transportGet = vi.fn().mockResolvedValue(note(9, "new server body"));
    const transportUpdate = vi.fn();
    (api as any).getNote = transportGet;
    (api as any).updateNote = transportUpdate;
    markOfflineNoteSnapshot(note(4, "old cached body"));
    installNoteSyncSafety();

    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "old cached body",
      contentText: "old cached body",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({
      id: "note-1",
      // 给编辑器的仍是动手改的那一版；换成 9，接着写的那次保存就会盖掉 "new server body"。
      version: 4,
      content: "old cached body",
      __syncPending: true,
    });

    expect(transportGet).toHaveBeenCalledTimes(1);
    expect(transportUpdate).not.toHaveBeenCalled();
    expect(localStorage.getItem("nowen-note-sync-conflicts:v1")).toContain("new server body");
    expect(getQueue()).toHaveLength(1);
  });

  it("DCC-007: 加密笔记存好之后，排队的旧密文整条去掉，不会再把它原来的目录和置顶送一遍", async () => {
    const secret = { contentText: "", contentFormat: "encrypted-note-v1", version: 4 };
    transport.getNote = vi.fn();
    transport.updateNoteConfirmed = vi.fn().mockResolvedValue({ ...note(5), ...secret, content: "新密文", version: 5 });
    installNoteSyncSafety();
    enqueue({
      type: "updateNote", noteId: "note-1", url: "/notes/note-1", method: "PUT",
      body: { title: "Title", content: "旧密文", ...secret }, note: { notebookId: "notebook-1", isPinned: 0, isTrashed: 0 },
    });
    await api.updateNoteConfirmed("note-1", { title: "Title", content: "新密文", ...secret } as Partial<Note>);
    expect(getQueue()).toEqual([]);
  });

  it("DCC-003: 冲突之后接着写，前面排着的移动和置顶都还在，不会被顶掉", async () => {
    transport.getNote = vi.fn().mockResolvedValue(note(9, "new server body"));
    transport.updateNote = vi.fn().mockRejectedValue(Object.assign(new Error("Conflict"), { status: 409, code: "VERSION_CONFLICT" }));
    installNoteSyncSafety();
    queued({ version: 4, title: "Title", content: "A", notebookId: "another-book" });
    await save();
    queued({ isPinned: 1 });
    await save();
    expect(getQueue().map((item) => [!!item.conflict, item.body])).toEqual([
      [true, expect.objectContaining({ content: "AB", version: 4, notebookId: "another-book" })],
      [false, { isPinned: 1 }],
    ]);
  });

  it("pauses later writes after one conflict and refreshes the same queue generation", async () => {
    const transportGet = vi.fn().mockResolvedValue(note(9, "new server body"));
    const transportUpdate = vi.fn();
    (api as any).getNote = transportGet;
    (api as any).updateNote = transportUpdate;
    markOfflineNoteSnapshot(note(4, "old cached body"));
    installNoteSyncSafety();

    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "first local body",
      contentText: "first local body",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({ __syncPending: true });
    const firstQueueId = getQueue()[0]?.id;

    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "latest local body",
      contentText: "latest local body",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({
      id: "note-1",
      version: 4,
      content: "latest local body",
      __syncPending: true,
    });

    expect(transportGet).toHaveBeenCalledTimes(1);
    expect(transportUpdate).not.toHaveBeenCalled();
    expect(getQueue()).toEqual([
      expect.objectContaining({
        id: firstQueueId,
        noteId: "note-1",
        conflict: true,
        localPayload: expect.objectContaining({ content: "latest local body" }),
      }),
    ]);
  });

  it("preserves same-version body mismatches as a pending conflict", async () => {
    const transportGet = vi.fn().mockResolvedValue(note(4, "important server body"));
    const transportUpdate = vi.fn();
    (api as any).getNote = transportGet;
    (api as any).updateNote = transportUpdate;
    markOfflineNoteSnapshot(note(4, ""));
    installNoteSyncSafety();

    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "",
      contentText: "",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({
      version: 4,
      content: "",
      __syncPending: true,
    });

    expect(transportUpdate).not.toHaveBeenCalled();
    expect(getQueue()).toHaveLength(1);
  });

  it("allows a cached detail only after a fresh GET confirms revision and base body", async () => {
    const transportGet = vi.fn().mockResolvedValue(note(4, "cached body"));
    const transportUpdate = vi.fn().mockResolvedValue(note(5, "edited body"));
    (api as any).getNote = transportGet;
    (api as any).updateNote = transportUpdate;
    markOfflineNoteSnapshot(note(4, "cached body"));
    installNoteSyncSafety();

    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "edited body",
      contentText: "edited body",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({ version: 5, content: "edited body" });

    expect(transportGet).toHaveBeenCalledTimes(1);
    expect(transportUpdate).toHaveBeenCalledTimes(1);
  });

  it("still permits an intentional clear when the cached base matches the server", async () => {
    const transportGet = vi.fn().mockResolvedValue(note(4, "cached body"));
    const transportUpdate = vi.fn().mockResolvedValue(note(5, ""));
    (api as any).getNote = transportGet;
    (api as any).updateNote = transportUpdate;
    markOfflineNoteSnapshot(note(4, "cached body"));
    installNoteSyncSafety();

    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "",
      contentText: "",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({ version: 5, content: "" });

    expect(transportUpdate).toHaveBeenCalledTimes(1);
  });

  it("automatically rebases a version-only conflict and retries the latest snapshot once", async () => {
    const conflict = Object.assign(new Error("conflict"), {
      status: 409,
      code: "VERSION_CONFLICT",
      currentVersion: 5,
    });
    const transportGet = vi.fn()
      .mockResolvedValueOnce(note(4, "server body"))
      .mockResolvedValueOnce(note(5, "server body"));
    const transportUpdate = vi.fn()
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce(note(6, "local body"));
    (api as any).getNote = transportGet;
    (api as any).updateNote = transportUpdate;
    installNoteSyncSafety();

    await api.getNote("note-1");
    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "local body",
      contentText: "local body",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({ version: 6, content: "local body" });

    expect(transportUpdate).toHaveBeenNthCalledWith(2, "note-1", expect.objectContaining({ version: 5 }));
    expect(getQueue()).toHaveLength(0);
  });

  it("treats a fetched matching body as a lost acknowledgement instead of a conflict", async () => {
    const conflict = Object.assign(new Error("conflict"), {
      status: 409,
      code: "VERSION_CONFLICT",
      currentVersion: 5,
    });
    const transportGet = vi.fn()
      .mockResolvedValueOnce(note(4, "server body"))
      .mockResolvedValueOnce(note(5, "local body"));
    const transportUpdate = vi.fn().mockRejectedValueOnce(conflict);
    (api as any).getNote = transportGet;
    (api as any).updateNote = transportUpdate;
    installNoteSyncSafety();

    await api.getNote("note-1");
    await expect(api.updateNote("note-1", {
      version: 4,
      title: "Title",
      content: "local body",
      contentText: "local body",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({ version: 5, content: "local body" });

    expect(transportUpdate).toHaveBeenCalledTimes(1);
    expect(getQueue()).toHaveLength(0);
    expect(localStorage.getItem("nowen-note-sync-conflicts:v1")).toBeNull();
  });
});

describe("title edits while live collaboration saves the body", () => {
  const titleEdit = { version: 4, title: "Renamed", baseTitle: "Title", contentFormat: "markdown" };
  const versionConflict = () => Object.assign(new Error("conflict"), {
    status: 409,
    code: "VERSION_CONFLICT",
    currentVersion: 6,
  });

  it("DCC-004: sends a title edit from an offline-cached note when only the body moved on", async () => {
    const transportUpdate = vi.fn().mockResolvedValue({ ...note(7, "typed body"), title: "Renamed" });
    Object.assign(api, { getNote: vi.fn().mockResolvedValue(note(6, "typed body")), updateNote: transportUpdate });
    markOfflineNoteSnapshot(note(4, "cached body"));
    installNoteSyncSafety();

    await expect(api.updateNote("note-1", titleEdit)).resolves.toMatchObject({ version: 7, title: "Renamed" });

    // 原版本号和标题基线一起交给服务端判断。
    expect(transportUpdate.mock.calls).toEqual([["note-1", titleEdit]]);
    expect(getQueue()).toHaveLength(0);
    expect(localStorage.getItem("nowen-note-sync-conflicts:v1")).toBeNull();
  });

  it("DCC-004: replays a title edit on the current version when an older server rejects it", async () => {
    // 刚新建的笔记没有经过 getNote，安全层手里没有任何已确认的旧版本。
    const transportUpdate = vi.fn()
      .mockRejectedValueOnce(versionConflict())
      .mockResolvedValueOnce({ ...note(7, "typed body"), title: "Renamed" });
    Object.assign(api, { getNote: vi.fn().mockResolvedValue(note(6, "typed body")), updateNote: transportUpdate });
    installNoteSyncSafety();

    const saved = await api.updateNote("note-1", titleEdit);

    expect(saved).toMatchObject({ version: 7, title: "Renamed", content: "typed body" });
    expect(saved).not.toHaveProperty("__syncPending");
    expect(transportUpdate).toHaveBeenNthCalledWith(2, "note-1", expect.objectContaining({ title: "Renamed", version: 6 }));
    expect(transportUpdate.mock.calls[1][1]).not.toHaveProperty("content");
    expect(getQueue()).toHaveLength(0);
    expect(localStorage.getItem("nowen-note-sync-conflicts:v1")).toBeNull();
  });

  it("DCC-004: keeps both sides when a title edit is contested, carries a body or names no base", async () => {
    const cases: Array<{ label: string; remote?: Record<string, unknown>; local?: Record<string, unknown> }> = [
      { label: "title changed elsewhere", remote: { title: "Other device" } },
      { label: "format changed elsewhere", remote: { contentFormat: "tiptap-json" } },
      { label: "edit also carries an old body", local: { content: "old body", contentText: "old body" } },
      { label: "edit does not say which title it replaced", local: { baseTitle: undefined } },
    ];
    for (const { label, remote, local } of cases) {
      localStorage.clear();
      const transportUpdate = vi.fn().mockRejectedValue(versionConflict());
      Object.assign(api, { getNote: vi.fn().mockResolvedValue({ ...note(6, "typed body"), ...remote }), updateNote: transportUpdate });
      installNoteSyncSafety();

      await expect(api.updateNote("note-1", { ...titleEdit, ...local }), label)
        .resolves.toMatchObject({ title: "Renamed", __syncPending: true });

      expect(transportUpdate, label).toHaveBeenCalledTimes(1);
      expect(getQueue(), label).toEqual([expect.objectContaining({ noteId: "note-1", conflict: true })]);
      expect(localStorage.getItem("nowen-note-sync-conflicts:v1"), label).toContain("typed body");
      (window as unknown as Record<string, () => void>)[INSTALL_KEY]();
    }
  });
});
