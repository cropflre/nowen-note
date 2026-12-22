import React, { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteListItem } from "@/types";

const getNoteSlim = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api: { getNotebooks: vi.fn(async () => []), getNoteSlim } }));
vi.mock("@/lib/syncEngine", () => ({ syncNow: vi.fn(async () => undefined) }));

import { useNoteListRealtime } from "@/components/noteList/useNoteListRealtime";
import { forgetUnlockedFolder, rememberUnlockedFolder } from "@/lib/knowledgeTreePassword";
import { installLockedNoteListRefresh } from "@/lib/lockedNoteListRefresh";
import { realtime } from "@/lib/realtime";
import { AppProvider, useApp, useAppActions } from "@/store/AppContext";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOTE = "locked-note";
const FOLDER = "locked-folder-node";
const token = (payload: object) => `h.${btoa(JSON.stringify(payload))}.s`;

let container: HTMLDivElement;
let root: Root;
let state: ReturnType<typeof useApp>["state"];
let actions: ReturnType<typeof useAppActions>;

function Page() {
  state = useApp().state;
  actions = useAppActions();
  const notesRef = useRef<NoteListItem[]>([]);
  notesRef.current = state.notes;
  useNoteListRealtime({ actions, notesRef });
  useEffect(() => installLockedNoteListRefresh(), []);
  return null;
}

const listed = () => state.notes.find((note) => note.id === NOTE)!;
const receive = (type: string, payload: object) => act(async () => { realtime.emit(type, { type, ...payload }); });

beforeEach(async () => {
  vi.spyOn(realtime, "connect").mockImplementation(() => undefined);
  localStorage.setItem("nowen-token", token({ userId: "u1" }));
  getNoteSlim.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<AppProvider><Page /></AppProvider>); });
  act(() => {
    actions.setNotes([{ id: NOTE, title: "旧标题", contentText: "旧摘要", version: 1, isFavorite: 1, isLocked: 1, isPinned: 0 } as NoteListItem]);
    actions.setNoteTabs([{ id: NOTE, title: "旧标题", notebookId: "book", isLocked: 1 }]);
  });
});

afterEach(() => {
  forgetUnlockedFolder(FOLDER);
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("加密码目录里的笔记更新", () => {
  it("DCC-006: an unlocked page re-reads a locked-folder note and shows its new title", async () => {
    rememberUnlockedFolder(FOLDER, token({ userId: "u1", exp: Math.floor(Date.now() / 1000) + 600 }));
    getNoteSlim.mockResolvedValue({ id: NOTE, title: "新标题", version: 2, isFavorite: 1, isLocked: 0, isPinned: 1 });
    await receive("note:list-stale", { noteId: NOTE, version: 2, actorUserId: "u1", actorConnectionId: null });
    expect(getNoteSlim).toHaveBeenCalledWith(NOTE);
    expect(listed()).toMatchObject({ title: "新标题", version: 2, isPinned: 1, contentText: "旧摘要" });

    // 手机端本机库还没同步到时读回来的是旧数据，不能把刚更新的盖回去。
    getNoteSlim.mockResolvedValue({ id: NOTE, title: "旧标题", version: 1 });
    await receive("note:list-stale", { noteId: NOTE, version: 3 });
    // 目录没解锁或断网：保持原样，也不能冒出未处理的错误。
    getNoteSlim.mockRejectedValue(new Error("404"));
    await receive("note:list-stale", { noteId: NOTE, version: 4 });
    expect(listed()).toMatchObject({ title: "新标题", version: 2 });
  });

  it("DCC-006: a page that has not unlocked any folder never asks for the locked note", async () => {
    await receive("note:list-stale", { noteId: NOTE, version: 2 });
    expect(getNoteSlim).not.toHaveBeenCalled();
    expect(listed()).toMatchObject({ title: "旧标题", version: 1 });
  });

  it("DCC-006: a live update without a title keeps the title and marks already shown", async () => {
    // 改图标、版本改号和加密码目录的更新都不带标题；普通保存不带星标和锁定标记。
    await receive("note:list-updated", { note: { id: NOTE, icon: "📌" } });
    expect(listed()).toMatchObject({ title: "旧标题", contentText: "旧摘要", isPinned: 0, version: 1 });

    act(() => {
      actions.updateNoteInList({ id: NOTE, title: undefined, isFavorite: undefined, isLocked: undefined, version: 2 });
      actions.updateNoteTab({ id: NOTE, title: undefined, isLocked: undefined, updatedAt: "2026-12-22" });
    });
    expect(listed()).toMatchObject({ title: "旧标题", isFavorite: 1, isLocked: 1, version: 2 });
    expect(state.openNoteTabs[0]).toMatchObject({ title: "旧标题", isLocked: 1, updatedAt: "2026-12-22" });

    // 明确要清空的字段照样生效。
    act(() => { actions.updateNoteInList({ id: NOTE, contentText: "", colorMark: null }); });
    expect(listed()).toMatchObject({ contentText: "", colorMark: null });
  });
});
