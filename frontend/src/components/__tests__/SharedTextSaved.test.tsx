import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";
import type { NowenYjsProvider, PersistedNoteText } from "@/lib/yjsProvider";
import type { NoteEditorHandle } from "../editors/types";
import { scheduleMediaInsertionCommit } from "@/lib/mediaInsertionCommit";
import { useSharedTextSaved } from "../editorPane/useSharedTextSaved";

const safety = vi.hoisted(() => ({ rememberSharedSave: vi.fn() }));
const engine = vi.hoisted(() => ({ cacheNoteContent: vi.fn(async () => undefined) }));
vi.mock("@/lib/noteSyncSafety", () => safety);
vi.mock("@/lib/syncEngine", () => engine);

const opened = { id: "n1", title: "标题", content: "打开时的正文", contentText: "打开时的正文", version: 3, updatedAt: "2026-12-24 01:00:00" } as Note;
const picture = "![图](/api/attachments/11111111-1111-4111-8111-111111111111)";

describe("协同的正文写回笔记以后", () => {
  let unmount: (() => void) | undefined;

  function openNote({ text = "刚写的正文", shared = true, dirty = false } = {}) {
    const listeners = new Map<string, (value: unknown) => void>();
    const state = { dirty };
    const provider = {
      noteId: "n1",
      getDurabilityState: () => state,
      on: (event: string, listener: (value: unknown) => void) => {
        listeners.set(event, listener);
        return () => { listeners.delete(event); };
      },
    } as unknown as NowenYjsProvider;
    const actions = { updateActiveNote: vi.fn(), updateNoteInList: vi.fn(), updateNoteTab: vi.fn() };
    const activeNoteRef: { current: Note | null } = { current: opened };
    const editorHandleRef = { current: {
      isShared: () => shared, getSnapshot: () => ({ content: text, contentText: `摘要：${text}`, title: "没存好的标题" }),
    } as unknown as NoteEditorHandle };
    function Page() {
      useSharedTextSaved({ provider, activeNoteRef, editorHandleRef, actions: actions as never });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(<Page />));
    unmount = () => act(() => root.unmount());
    return {
      ...actions, activeNoteRef, state,
      persisted: (saved: PersistedNoteText) => listeners.get("persisted")?.(saved),
      durability: (status: string) => listeners.get("durability")?.({ status }),
    };
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    safety.rememberSharedSave.mockReset();
    engine.cacheNoteContent.mockClear();
  });
  afterEach(() => { unmount?.(); unmount = undefined; vi.useRealTimers(); });

  it("DCC-002: 页面、列表、标签页和离线副本都换成写回的那一版，还没存好的标题不算在内", async () => {
    const text = `刚写的正文 ${picture}`;
    const confirmed = { ...opened, content: text, version: 5 };
    safety.rememberSharedSave.mockReturnValue(confirmed);
    const page = openNote({ text: text.replace("/api/", "http://localhost:3000/api/").replace(")", "?sig=abc&exp=1)") });
    page.persisted({ version: 5, updatedAt: "2026-12-24 02:00:00" });
    const saved = { content: text, version: 5, updatedAt: "2026-12-24 02:00:00" };
    expect(page.updateActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "n1", ...saved }));
    expect(page.updateActiveNote.mock.calls[0][0]).not.toHaveProperty("title");
    expect(page.updateNoteInList).toHaveBeenCalledWith(expect.objectContaining({ id: "n1", version: 5, contentText: expect.stringContaining("刚写的正文") }));
    expect(page.updateNoteTab).toHaveBeenCalledWith({ id: "n1", updatedAt: "2026-12-24 02:00:00" });
    expect(safety.rememberSharedSave).toHaveBeenCalledWith("n1", expect.objectContaining(saved));
    await vi.waitFor(() => expect(engine.cacheNoteContent).toHaveBeenCalledWith(confirmed, expect.any(String)));
  });

  it("还有字没送到、来的是更早的一版、换了笔记或编辑器还没接上共享文档时都不动", () => {
    openNote({ dirty: true }).persisted({ version: 5 });
    openNote().persisted({ version: 2 });
    openNote({ shared: false }).persisted({ version: 5 });
    openNote({ text: "![图](blob:http://localhost/1)" }).persisted({ version: 5 });
    const left = openNote();
    left.activeNoteRef.current = { ...opened, id: "n2" };
    left.persisted({ version: 5 });
    expect(safety.rememberSharedSave).not.toHaveBeenCalled();
    expect(left.updateActiveNote).not.toHaveBeenCalled();
  });

  it("插进协同正文的视频送到以后就算成功，不再误报没有保存", () => {
    vi.useFakeTimers();
    const id = "22222222-2222-4222-8222-222222222222";
    const insert = (noteId: string) => {
      const outcome = { onSuccess: vi.fn(), onFailure: vi.fn() };
      scheduleMediaInsertionCommit({
        noteId, file: new Blob(["v"]), filename: "a.mp4", result: { attachmentId: id, url: `/api/attachments/${id}` }, ...outcome,
      });
      return outcome;
    };
    const page = openNote({ text: `@[video](/api/attachments/${id})` });
    const video = insert("n1");
    page.durability("saving");
    expect(video.onSuccess).not.toHaveBeenCalled();
    page.durability("saved");
    expect(video.onSuccess).toHaveBeenCalledTimes(1);

    // 断网时已经留在本机，恢复后会自己送出
    const offline = insert("n1");
    page.durability("local");
    expect(offline.onSuccess).toHaveBeenCalledTimes(1);

    const elsewhere = insert("n2");
    page.durability("saved");
    vi.advanceTimersByTime(31_000);
    expect([video, offline, elsewhere].map((outcome) => outcome.onFailure.mock.calls.length)).toEqual([0, 0, 1]);
  });
});
