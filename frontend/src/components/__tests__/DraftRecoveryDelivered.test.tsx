import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftRecovery } from "@/components/editorPane/useDraftRecovery";
import type { NoteEditorHandle } from "@/components/editors/types";
import { NOTE_CONFLICT_AUTO_RESOLVED_EVENT, type NoteConflictAutoResolvedDetail } from "@/lib/conflictResolution";
import { rememberPageBody } from "@/lib/noteBody";
import { getOfflineQueueStorageKey, getQueue } from "@/lib/offlineQueue";
import { setServerNoteReader } from "@/lib/serverNote";
import type { Note } from "@/types";

const body = (content: string, version: number) => ({
  id: "note-1", userId: "u", notebookId: "book", title: "标题", content, contentText: content, contentFormat: "markdown", version,
  createdAt: "2026-12-24 00:00:00", updatedAt: `2026-12-24 00:00:0${version}`,
}) as Note;
const actions = { updateActiveNote: vi.fn() };
const typed = { content: "" };
const discardPending = vi.fn();
let root: Root;
let current: { current: Note | null };

function Harness({ note }: { note: Note }) {
  const activeNoteRef = useRef<Note | null>(note);
  current = activeNoteRef;
  const editor = { getSnapshot: () => ({ title: "标题", content: typed.content, contentText: typed.content }), discardPending };
  useDraftRecovery({
    activeNoteRef, actions: actions as never, activeNote: note, pendingDraft: null, t: ((key: string) => key) as never,
    editorHandleRef: useRef(editor as unknown as NoteEditorHandle), viewLockedIdsRef: useRef(new Set<string>()),
    handleUpdateRef: useRef(null), persistCurrentEditorSnapshotDraft: () => undefined, setPendingDraft: () => undefined,
  });
  return null;
}
const settle = (note: Note, sent: string, copy?: NoteConflictAutoResolvedDetail["copy"]) => act(() => {
  window.dispatchEvent(new CustomEvent<NoteConflictAutoResolvedDetail>(NOTE_CONFLICT_AUTO_RESOLVED_EVENT, {
    detail: { note, resolvedLocal: { title: "标题", content: sent, contentText: sent }, copy },
  }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.clearAllMocks();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  setServerNoteReader(null);
  vi.unstubAllGlobals();
});

describe("冲突处理完时，编辑器里又写了字", () => {
  it("DCC-004: 服务器上就是自己送去的那份，接着写的字留在编辑器里往下存，不再算冲突", () => {
    typed.content = "送去的，又接着写";
    act(() => root.render(<Harness note={body("打开时的", 3)} />));
    settle(body("送去的", 4), "送去的");
    expect(current.current).toMatchObject({ version: 4, content: "打开时的", updatedAt: "2026-12-24 00:00:04" });
    expect(actions.updateActiveNote).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }));
    expect(discardPending).not.toHaveBeenCalled();
    expect(getQueue()).toEqual([]);
  });

  it("DCC-004: 服务器上是别人写的，接着写的字另外保留", () => {
    typed.content = "送去的，又接着写";
    act(() => root.render(<Harness note={body("打开时的", 3)} />));
    const copy = { id: "copy-1", content: "指纹" };
    settle(body("别处写的", 5), "送去的", copy);
    expect(getQueue()).toEqual([expect.objectContaining({ conflict: true, copy, localPayload: expect.objectContaining({ content: "送去的，又接着写" }) })]);
    expect(current.current).toMatchObject({ content: "送去的，又接着写" });
  });

  it("没有接着写时直接换成服务器的版本", () => {
    typed.content = "送去的";
    act(() => root.render(<Harness note={body("打开时的", 3)} />));
    settle(body("别处写的", 5), "送去的");
    expect(discardPending).toHaveBeenCalled();
    expect(actions.updateActiveNote).toHaveBeenLastCalledWith(expect.objectContaining({ version: 5, content: "别处写的" }));
    expect(getQueue()).toEqual([]);
  });
});

describe("另一个标签页处理了待发队列里的修改", () => {
  const open = () => {
    const note = body("这里写的", 3);
    rememberPageBody(note.id, note);
    act(() => root.render(<Harness note={note} />));
  };
  /** 队列里少了一条，说明那边送到了、另存了，或是放弃了；`server` 是服务器此刻的内容。 */
  const settledElsewhere = (content: string, server: Note) => act(async () => {
    setServerNoteReader(async () => server);
    const item = { id: "q1", type: "updateNote", noteId: "note-1", body: { title: "标题", content, contentText: content, version: 3 } };
    window.dispatchEvent(new StorageEvent("storage", { key: getOfflineQueueStorageKey(), oldValue: JSON.stringify([item]), newValue: null }));
  });

  it("DCC-004: 送到的就是这里写的，换上新版本号，接着写不会被当成冲突", async () => {
    typed.content = "这里写的，又接着写";
    open();
    await settledElsewhere("这里写的", body("这里写的", 4));
    expect(actions.updateActiveNote).toHaveBeenCalledWith(expect.objectContaining({ version: 4 }));
    expect(discardPending).not.toHaveBeenCalled();
    expect(getQueue()).toEqual([]);
  });

  it("DCC-004: 那边把这里写的另存成了副本，这里换成服务器的内容", async () => {
    typed.content = "这里写的";
    open();
    await settledElsewhere("这里写的", body("别的设备写的", 5));
    expect(current.current).toMatchObject({ version: 5, content: "别的设备写的" });
  });

  it("那边送到的是它自己写的内容时，不动这里正在写的", async () => {
    typed.content = "这里写的";
    open();
    await settledElsewhere("那边写的", body("那边写的", 4));
    expect(actions.updateActiveNote).not.toHaveBeenCalled();
  });
});
