import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import encryptedFixture from "../encryptedNotes/__tests__/fixtures/envelope-v1.json";
import { enqueue } from "@/lib/offlineQueue";

const localStore = vi.hoisted(() => ({
  getNote: vi.fn(),
  isNoteDetailCached: vi.fn(),
  putNote: vi.fn(),
}));
const attachmentRuntime = vi.hoisted(() => ({
  hasPersistentNoteAttachmentReference: vi.fn((content: string | null | undefined) =>
    typeof content === "string" && content.includes("/api/attachments/")),
  primeNoteAttachmentAccess: vi.fn(async () => 1),
}));

vi.mock("@/lib/localStore", () => ({
  getNote: localStore.getNote,
  isNoteDetailCached: localStore.isNoteDetailCached,
  putNote: localStore.putNote,
}));
vi.mock("@/lib/api", () => ({
  getBaseUrl: () => "https://notes.example.com/api",
}));
vi.mock("@/lib/noteAttachmentAccessPriming", () => attachmentRuntime);

import { canApplyRevalidatedNote, loadNoteCacheFirst } from "@/lib/noteLoadSource";

function makeNote(overrides: Partial<Note> = {}): Note {
  return {
    id: "note-1",
    userId: "user-1",
    notebookId: "book-1",
    title: "Cached title",
    content: "cached body",
    contentText: "cached body",
    contentFormat: "tiptap-json",
    version: 3,
    isPinned: 0,
    isFavorite: 0,
    isLocked: 0,
    isArchived: 0,
    isTrashed: 0,
    sortOrder: 0,
    createdAt: "2026-07-20T00:00:00.000Z",
    updatedAt: "2026-07-20T00:00:00.000Z",
    ...overrides,
  } as Note;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("canApplyRevalidatedNote", () => {
  const cached = makeNote();
  const remote = makeNote({
    version: 4,
    title: "Server title",
    content: "server body",
    contentText: "server body",
    updatedAt: "2026-07-20T01:00:00.000Z",
  });

  it("allows a newer server version when the visible note is still the untouched cache", () => {
    expect(canApplyRevalidatedNote({
      current: makeNote(),
      cached,
      remote,
      hasDraft: false,
      pendingNoteId: null,
    })).toBe(true);
  });

  it("blocks revalidation when a local draft or another switch exists", () => {
    expect(canApplyRevalidatedNote({ current: cached, cached, remote, hasDraft: true, pendingNoteId: null })).toBe(false);
    expect(canApplyRevalidatedNote({ current: cached, cached, remote, hasDraft: false, pendingNoteId: "note-2" })).toBe(false);
  });

  it("blocks revalidation after the visible content changed locally", () => {
    expect(canApplyRevalidatedNote({
      current: makeNote({ content: "local edit", contentText: "local edit" }),
      cached,
      remote,
      hasDraft: false,
      pendingNoteId: null,
    })).toBe(false);
  });

  it("ignores unchanged or older server versions", () => {
    expect(canApplyRevalidatedNote({
      current: cached,
      cached,
      remote: makeNote({ version: 3 }),
      hasDraft: false,
      pendingNoteId: null,
    })).toBe(false);
  });
});

describe("loadNoteCacheFirst", () => {
  afterEach(() => { delete (window as Window & { Capacitor?: unknown }).Capacitor; });
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStore.isNoteDetailCached.mockReturnValue(true);
    localStore.putNote.mockResolvedValue(undefined);
    attachmentRuntime.hasPersistentNoteAttachmentReference.mockImplementation((content) =>
      typeof content === "string" && content.includes("/api/attachments/"));
    attachmentRuntime.primeNoteAttachmentAccess.mockResolvedValue(1);
  });

  it("reads pending ciphertext before touching a missing/unavailable detail cache or stale remote", async () => {
    const content = JSON.stringify(encryptedFixture.envelope);
    const pending = makeNote({ content, contentText: "", contentFormat: "encrypted-note-v1" });
    enqueue({ type: "updateNote", noteId: pending.id, method: "PUT", url: "/notes/note-1", body: { ...pending } });
    const remote = vi.fn();
    await expect(loadNoteCacheFirst({ noteId: pending.id, fetchRemote: remote })).resolves.toMatchObject(pending);
    expect(localStore.getNote).not.toHaveBeenCalled(); expect(remote).not.toHaveBeenCalled();
  });

  it("checks online folder permission before displaying a cached web note", async () => {
    localStore.getNote.mockResolvedValue(makeNote({ content: "secret cached body" }));
    const denied = Object.assign(new Error("folder locked"), { status: 404 });
    const verifyCachedAccess = vi.fn().mockRejectedValue(denied);
    const fetchRemote = vi.fn();
    await expect(loadNoteCacheFirst({
      noteId: "note-1", fetchRemote, verifyCachedAccess,
    })).rejects.toBe(denied);
    expect(fetchRemote).not.toHaveBeenCalled();
    expect(attachmentRuntime.primeNoteAttachmentAccess).not.toHaveBeenCalled();
  });

  it("allows a web cache hit after slim authorization succeeds", async () => {
    const cached = makeNote({ content: "authorized cache" });
    localStore.getNote.mockResolvedValue(cached);
    const verifyCachedAccess = vi.fn().mockResolvedValue(undefined);
    const pending = deferred<Note>();
    await expect(loadNoteCacheFirst({
      noteId: cached.id, fetchRemote: () => pending.promise, verifyCachedAccess,
    })).resolves.toEqual(cached);
    expect(verifyCachedAccess).toHaveBeenCalledOnce();
    pending.resolve(makeNote({ version: 4 }));
    await vi.waitFor(() => expect(localStore.putNote).toHaveBeenCalled());
  });

  it("DCC-009: reopens device-only Android notes from SQLite even when an older WebView cache exists offline", async () => {
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      localStore.getNote.mockResolvedValue(makeNote());
      const saved = makeNote({ version: 4, title: "Edited", content: "latest", contentText: "latest", isLocked: 1 });
      const fetchNative = vi.fn().mockResolvedValue(saved);
      const revalidate = vi.fn();
      const note = await loadNoteCacheFirst({
        noteId: saved.id,
        fetchRemote: fetchNative,
        verifyCachedAccess: vi.fn(),
        onRevalidated: revalidate,
      });
      expect(note).toEqual(saved);
      expect(fetchNative).toHaveBeenCalledOnce();
      expect(localStore.getNote).not.toHaveBeenCalled();
      expect(revalidate).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("does not show Android IDB content before the Native folder password check succeeds", async () => {
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
    localStorage.setItem("nowen-token", "signed-in");
    localStore.getNote.mockResolvedValue(makeNote());
    const denied = Object.assign(new Error("folder locked"), { code: "FOLDER_UNLOCK_REQUIRED", status: 403 });
    const fetchRemote = vi.fn().mockRejectedValue(denied);
    await expect(loadNoteCacheFirst({ noteId: "note-1", fetchRemote })).rejects.toBe(denied);
    expect(localStore.getNote).not.toHaveBeenCalled();
    expect(localStore.putNote).not.toHaveBeenCalled();
  });

  it("does not let a pending encrypted-note mutation bypass Android folder access", async () => {
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
    localStorage.setItem("nowen-token", "signed-in");
    const pending = makeNote({ content: JSON.stringify(encryptedFixture.envelope), contentFormat: "encrypted-note-v1" });
    enqueue({ type: "updateNote", noteId: pending.id, method: "PUT", url: "/notes/note-1", body: { ...pending } });
    const denied = new Error("folder locked");
    const fetchRemote = vi.fn().mockRejectedValue(denied);
    await expect(loadNoteCacheFirst({ noteId: pending.id, fetchRemote })).rejects.toBe(denied);
    expect(fetchRemote).toHaveBeenCalledOnce();
  });

  it("Case 1/2: preserves explicitly blocking preparation hooks for callers that require them", async () => {
    const cached = makeNote({
      content: '{"type":"doc","content":[{"type":"image","attrs":{"src":"/api/attachments/123e4567-e89b-42d3-a456-426614174216"}}]}',
    });
    localStore.getNote.mockResolvedValue(cached);
    const prepareGate = deferred<void>();
    const remoteGate = deferred<Note>();
    const beforeUseCached = vi.fn(() => prepareGate.promise);
    const fetchRemote = vi.fn(() => remoteGate.promise);
    let settled = false;

    const loadPromise = loadNoteCacheFirst({
      noteId: cached.id,
      fetchRemote,
      beforeUseCached,
    }).then((value) => {
      settled = true;
      return value;
    });

    await vi.waitFor(() => expect(beforeUseCached).toHaveBeenCalledWith(cached));
    expect(fetchRemote).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    prepareGate.resolve();
    await expect(loadPromise).resolves.toBe(cached);

    remoteGate.resolve(makeNote({ version: 4 }));
    await vi.waitFor(() => expect(localStore.putNote).toHaveBeenCalled());
  });

  it("covers split-editor/direct callers by priming attachments by default", async () => {
    const cached = makeNote({
      content: `![image](/api/attachments/123e4567-e89b-42d3-a456-426614174216)`,
      contentFormat: "markdown",
    });
    localStore.getNote.mockResolvedValue(cached);
    const remoteGate = deferred<Note>();

    await expect(loadNoteCacheFirst({
      noteId: cached.id,
      fetchRemote: () => remoteGate.promise,
    })).resolves.toBe(cached);

    expect(attachmentRuntime.hasPersistentNoteAttachmentReference).toHaveBeenCalledWith(cached.content);
    expect(attachmentRuntime.primeNoteAttachmentAccess).toHaveBeenCalledWith(
      cached.id,
      "https://notes.example.com/api",
    );

    remoteGate.resolve(makeNote({ version: 4 }));
    await vi.waitFor(() => expect(localStore.putNote).toHaveBeenCalled());
  });

  it("does not prime cached text-only notes", async () => {
    const cached = makeNote({ content: "plain text only" });
    localStore.getNote.mockResolvedValue(cached);
    const remoteGate = deferred<Note>();

    await expect(loadNoteCacheFirst({
      noteId: cached.id,
      fetchRemote: () => remoteGate.promise,
    })).resolves.toBe(cached);

    expect(attachmentRuntime.primeNoteAttachmentAccess).not.toHaveBeenCalled();
    remoteGate.resolve(makeNote({ version: 4 }));
    await vi.waitFor(() => expect(localStore.putNote).toHaveBeenCalled());
  });

  it("keeps cached notes available if an explicitly blocking runtime preparation fails", async () => {
    const cached = makeNote();
    localStore.getNote.mockResolvedValue(cached);
    const remoteGate = deferred<Note>();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(loadNoteCacheFirst({
      noteId: cached.id,
      fetchRemote: () => remoteGate.promise,
      beforeUseCached: async () => { throw new Error("offline"); },
    })).resolves.toBe(cached);

    expect(warn).toHaveBeenCalledWith(
      "[noteLoadSource] cached-note preparation failed:",
      expect.any(Error),
    );
    remoteGate.reject(new Error("offline"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    warn.mockRestore();
  });

  it("uses and persists the remote body and prepares its runtime when no detailed cache exists", async () => {
    localStore.getNote.mockResolvedValue(null);
    const remote = makeNote({ version: 5 });
    const beforeUseCached = vi.fn();

    await expect(loadNoteCacheFirst({
      noteId: remote.id,
      fetchRemote: async () => remote,
      beforeUseCached,
    })).resolves.toBe(remote);

    expect(beforeUseCached).toHaveBeenCalledTimes(1);
    expect(beforeUseCached).toHaveBeenCalledWith(remote);
    expect(localStore.putNote).toHaveBeenCalledWith({ ...remote, __detailCached: true });
  });

  it("does not wait for default attachment priming before the first editor render", async () => {
    localStore.getNote.mockResolvedValue(null);
    const remote = makeNote({
      version: 5,
      content: '{"type":"doc","content":[{"type":"video","attrs":{"src":"/api/attachments/123e4567-e89b-42d3-a456-426614174216"}}]}',
    });
    const primeGate = deferred<number>();
    attachmentRuntime.primeNoteAttachmentAccess.mockImplementationOnce(() => primeGate.promise);

    const loadPromise = loadNoteCacheFirst({
      noteId: remote.id,
      fetchRemote: async () => remote,
    });

    await vi.waitFor(() => expect(attachmentRuntime.primeNoteAttachmentAccess).toHaveBeenCalledWith(
      remote.id,
      "https://notes.example.com/api",
    ));
    await expect(loadPromise).resolves.toBe(remote);

    // Background priming may finish later without affecting text visibility.
    primeGate.resolve(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("bypasses stale cached note when slim access verification reports a newer version or colorMark", async () => {
    const cached = makeNote({ version: 1, colorMark: null });
    const remote = makeNote({ version: 2, colorMark: "red" });
    localStore.getNote.mockResolvedValue(cached);
    const verifyCachedAccess = vi.fn().mockResolvedValue({
      id: remote.id,
      version: remote.version,
      colorMark: remote.colorMark,
      updatedAt: remote.updatedAt,
    });
    const fetchRemote = vi.fn().mockResolvedValue(remote);

    const loaded = await loadNoteCacheFirst({
      noteId: cached.id,
      fetchRemote,
      verifyCachedAccess,
    });

    expect(loaded).toEqual(remote);
    expect(loaded.colorMark).toBe("red");
    expect(fetchRemote).toHaveBeenCalledTimes(1);
    expect(localStore.putNote).toHaveBeenCalledWith({ ...remote, __detailCached: true });
  });
});
