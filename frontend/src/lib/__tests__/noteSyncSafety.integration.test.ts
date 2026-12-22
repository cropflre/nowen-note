// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { markOfflineNoteSnapshot, clearOfflineNoteSnapshot } from "@/lib/offlineRead";
import {
  installNoteSyncSafety,
  NOTE_SYNC_PENDING_EVENT,
} from "@/lib/noteSyncSafety";
import { enqueue, getQueue } from "@/lib/offlineQueue";

const INSTALL_KEY = "__NOWEN_NOTE_SYNC_SAFETY_V1__";
const realGetNote = api.getNote;
const realUpdateNote = api.updateNote;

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
});

afterEach(() => {
  const uninstall = (window as any)[INSTALL_KEY] as (() => void) | undefined;
  uninstall?.();
  (api as any).getNote = realGetNote;
  (api as any).updateNote = realUpdateNote;
  clearOfflineNoteSnapshot("note-1");
});

describe("installed note sync safety", () => {
  const transport = api as unknown as Record<"getNote" | "updateNote", unknown>;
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

  it("DCC-004: a confirmed save keeps a queued pin change", async () => {
    transport.getNote = vi.fn();
    transport.updateNote = vi.fn().mockResolvedValue(note(5, "AB"));
    installNoteSyncSafety();
    queued({ version: 4, title: "Title", content: "A", isPinned: 1 });
    await save();
    expect(getQueue()).toHaveLength(1);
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
      version: 9,
      content: "old cached body",
      __syncPending: true,
    });

    expect(transportGet).toHaveBeenCalledTimes(1);
    expect(transportUpdate).not.toHaveBeenCalled();
    expect(localStorage.getItem("nowen-note-sync-conflicts:v1")).toContain("new server body");
    expect(getQueue()).toHaveLength(1);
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
      version: 9,
      title: "Title",
      content: "latest local body",
      contentText: "latest local body",
      contentFormat: "markdown",
    } as any)).resolves.toMatchObject({
      id: "note-1",
      version: 9,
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
