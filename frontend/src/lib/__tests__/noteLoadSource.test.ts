import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import encryptedFixture from "../encryptedNotes/__tests__/fixtures/envelope-v1.json";
import { forgetSeenBodies, getServerBodyAt, markNoteBody } from "@/lib/noteBody";
import { enqueue, getQueue } from "@/lib/offlineQueue";
import { KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT } from "@/lib/knowledgeTreePassword";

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

  describe("服务器连不上或不让看时的缓存", () => {
    const unreachable = () => Promise.reject(new TypeError("Failed to fetch"));
    const refusal = (status: number) => Object.assign(new Error("refused"), { status });
    const hidden = vi.fn();
    const onHidden = (event: Event) => hidden((event as CustomEvent<{ noteIds: string[] }>).detail.noteIds);
    beforeEach(() => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      hidden.mockClear();
      window.addEventListener(KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, onHidden);
    });
    afterEach(() => {
      window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, onHidden);
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("DCC-010: 网络通但服务器连不上时，和断网一样能打开缓存过的笔记", async () => {
      const cached = makeNote();
      localStore.getNote.mockResolvedValue(cached);
      await expect(loadNoteCacheFirst({
        noteId: cached.id, fetchRemote: unreachable, verifyCachedAccess: unreachable,
      })).resolves.toEqual(cached);
      expect(localStore.putNote).not.toHaveBeenCalled();
      expect(hidden).not.toHaveBeenCalled();
    });

    it("服务器迟迟不回答时先看缓存，下一篇不再等那么久", async () => {
      vi.useFakeTimers();
      const cached = makeNote();
      localStore.getNote.mockResolvedValue(cached);
      const silent = () => new Promise<never>(() => undefined);
      const shown = vi.fn();
      const open = () => void loadNoteCacheFirst({ noteId: cached.id, fetchRemote: silent, verifyCachedAccess: silent }).then(shown);

      // 先有一次正常回答，免得受别的用例影响。
      await loadNoteCacheFirst({ noteId: cached.id, fetchRemote: silent, verifyCachedAccess: async () => undefined });
      open();
      await vi.advanceTimersByTimeAsync(5_900);
      expect(shown).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(shown).toHaveBeenCalledWith(cached);
      open();
      await vi.advanceTimersByTimeAsync(1_600);
      expect(shown).toHaveBeenCalledTimes(2);
    });

    it("服务器明确拒绝后，断网也不能再打开这份缓存", async () => {
      for (const status of [403, 404]) {
        const cached = makeNote();
        localStore.getNote.mockResolvedValue(cached);
        await expect(loadNoteCacheFirst({
          noteId: cached.id, fetchRemote: vi.fn(), verifyCachedAccess: () => Promise.reject(refusal(status)),
        })).rejects.toMatchObject({ status });
        expect(localStore.putNote).toHaveBeenLastCalledWith({ ...cached, __detailCached: false });
      }
      // 登录失效不是没有权限：重新登录后缓存照样能用。
      localStore.putNote.mockClear();
      await expect(loadNoteCacheFirst({
        noteId: "note-1", fetchRemote: vi.fn(), verifyCachedAccess: () => Promise.reject(refusal(401)),
      })).rejects.toMatchObject({ status: 401 });
      expect(localStore.putNote).not.toHaveBeenCalled();
    });

    it("先显示了缓存才等到拒绝时，把这篇从界面上收起来", async () => {
      vi.useFakeTimers();
      const cached = makeNote();
      localStore.getNote.mockResolvedValue(cached);
      const late = deferred<Partial<Note>>();
      const loading = loadNoteCacheFirst({
        noteId: cached.id, fetchRemote: () => new Promise<never>(() => undefined), verifyCachedAccess: () => late.promise,
      });
      await vi.advanceTimersByTimeAsync(6_100);
      await expect(loading).resolves.toEqual(cached);
      expect(hidden).not.toHaveBeenCalled();
      late.reject(refusal(403));
      await vi.advanceTimersByTimeAsync(0);
      expect(hidden).toHaveBeenCalledWith([cached.id]);
      expect(localStore.putNote).toHaveBeenCalledWith({ ...cached, __detailCached: false });
    });

    it("断网打开过的笔记，联网后台核对被拒绝时同样收起来", async () => {
      const cached = makeNote();
      localStore.getNote.mockResolvedValue(cached);
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      await loadNoteCacheFirst({ noteId: cached.id, fetchRemote: () => Promise.reject(refusal(404)), verifyCachedAccess: vi.fn() });
      await vi.waitFor(() => expect(hidden).toHaveBeenCalledWith([cached.id]));
    });
  });

  describe("还有没送到服务器的修改时", () => {
    const edit = (body: Record<string, unknown>) =>
      enqueue({ type: "updateNote", noteId: "note-1", method: "PUT", url: "/notes/note-1", body });
    beforeEach(() => { forgetSeenBodies(); });

    it("DCC-002: 换一篇再回来，看到的是自己写的，不是缓存里的旧内容", async () => {
      localStore.getNote.mockResolvedValue(makeNote());
      edit({ version: 3, title: "Cached title", content: "offline edit", contentText: "offline edit" });
      const opened = await loadNoteCacheFirst({ noteId: "note-1", fetchRemote: () => new Promise<never>(() => undefined) });
      expect(opened).toMatchObject({ content: "offline edit", version: 3 });
      // 判断别处改没改过，要用服务器的那一份，不能用自己还没送到的。
      expect(getServerBodyAt("note-1", 3)).toEqual(markNoteBody(makeNote()));
    });

    it("DCC-001: 合上了没送到的修改的内容不写回缓存", async () => {
      localStore.getNote.mockResolvedValue(null);
      edit({ version: 5, content: "offline edit" });
      const merged = makeNote({ version: 5, content: "offline edit" });
      await expect(loadNoteCacheFirst({ noteId: "note-1", fetchRemote: async () => merged })).resolves.toEqual(merged);
      expect(localStore.putNote).not.toHaveBeenCalled();
    });

    it("新建还没送到的笔记直接打开，不去问服务器有没有权限", async () => {
      localStore.getNote.mockResolvedValue(makeNote({ version: 1, content: "" }));
      enqueue({ type: "createNote", noteId: "note-1", method: "POST", url: "/notes", body: { id: "note-1", content: "刚新建" } });
      const verifyCachedAccess = vi.fn().mockRejectedValue(Object.assign(new Error("missing"), { status: 404 }));
      await expect(loadNoteCacheFirst({
        noteId: "note-1", fetchRemote: () => new Promise<never>(() => undefined), verifyCachedAccess,
      })).resolves.toMatchObject({ content: "刚新建" });
      expect(verifyCachedAccess).not.toHaveBeenCalled();
      expect(getServerBodyAt("note-1", 1)).toBeUndefined();
      expect(getQueue()).toHaveLength(1);
    });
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
