// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note, NoteListItem, SearchResult } from "@/types";

const server = vi.hoisted(() => ({ getNote: vi.fn(), getNotes: vi.fn(), search: vi.fn() }));
vi.mock("@/lib/api", async (original) => {
  const actual = await original<typeof import("@/lib/api")>();
  return { ...actual, api: { ...actual.api, ...server }, getServerUrl: () => "", getCurrentWorkspace: () => "personal" };
});
// 本机缓存里有这篇；服务器这时连不上。
vi.mock("@/lib/noteLoadSource", () => ({
  loadNoteCacheFirst: vi.fn(async ({ noteId, fetchRemote }: { noteId: string; fetchRemote: () => Promise<Note> }) =>
    fetchRemote().catch(() => makeNote(noteId, "本机缓存里的"))),
  canApplyRevalidatedNote: () => false,
}));
vi.mock("@/lib/pluginApi", () => ({ pluginApi: { contributions: async () => [], execute: vi.fn() } }));

import CommandPalette from "@/components/common/CommandPalette";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import { PREPARE_EDITOR_SPLIT_CLOSE_EVENT } from "@/lib/editorSplitMirror";
import { AppProvider, useApp, useAppActions } from "@/store/AppContext";

const makeNote = (id: string, content = "正文"): Note => ({
  id, userId: "owner", notebookId: "book", workspaceId: null, title: id, content, contentText: content, contentFormat: "markdown",
  version: 1, isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0, sortOrder: 0, createdAt: "", updatedAt: "2026-12-25 01:02:03",
} as unknown as Note);

describe("打开笔记之前先收好正在写的字", () => {
  let root: Root;
  let actions!: ReturnType<typeof useAppActions>;
  let state!: ReturnType<typeof useApp>["state"];
  let loadNote!: ReturnType<typeof useNoteLoader>["loadNote"];
  const seen: string[] = [];
  const handOver = (event: Event) => seen.push(`交出 ${(event as CustomEvent<{ noteId?: string }>).detail?.noteId}`);
  const prepare = () => seen.push(`主栏收好，分屏${state.editorSplit ? "已经打开" : "还没打开"}`);
  const Page = ({ palette = false }) => {
    actions = useAppActions();
    state = useApp("activeNote", "editorSplit", "viewMode", "searchQuery").state as typeof state;
    loadNote = useNoteLoader().loadNote;
    return palette ? <CommandPalette open onClose={() => {}} /> : null;
  };
  const show = (palette = false) => act(async () => { root.render(<AppProvider><Page palette={palette} /></AppProvider>); });

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    Element.prototype.scrollIntoView = () => {};
    seen.length = 0;
    server.getNote.mockReset().mockImplementation(async (id: string) => { seen.push(`读取 ${id}`); return makeNote(id); });
    server.getNotes.mockReset().mockResolvedValue([]);
    server.search.mockReset().mockResolvedValue([]);
    window.addEventListener("nowen:before-note-switch", handOver);
    window.addEventListener(PREPARE_EDITOR_SPLIT_CLOSE_EVENT, prepare);
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    window.removeEventListener("nowen:before-note-switch", handOver);
    window.removeEventListener(PREPARE_EDITOR_SPLIT_CLOSE_EVENT, prepare);
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("DCC-002: 打开一篇笔记之前，正在别处改这篇的编辑器先交出最后几个字", async () => {
    await show();
    await act(async () => { await loadNote({ noteId: "b", summary: { title: "b", notebookId: "" }, request: () => server.getNote("b"), onSuccess: (note) => actions.setActiveNote(note) }); });
    expect(seen).toEqual(["交出 b", "读取 b"]);
    expect(state.activeNote?.id).toBe("b");
  });

  it("DCC-002: 打开分屏会把主栏的编辑器重新装一遍，装之前先收好刚写的字", async () => {
    await show();
    await act(async () => { actions.setActiveNote(makeNote("a")); });
    await act(async () => { actions.splitEditor({ noteId: "b", direction: "right" }); });
    expect(seen).toEqual(["主栏收好，分屏还没打开"]);
    expect(state.editorSplit?.noteId).toBe("b");
  });

  it("DCC-010: 命令面板打开笔记和别处一样，连不上服务器时用本机缓存", async () => {
    server.getNotes.mockResolvedValue([makeNote("recent") as NoteListItem]);
    await show(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    server.getNote.mockRejectedValue(new TypeError("Failed to fetch"));
    await act(async () => { actions.setViewMode("tasks"); });
    const recent = [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("recent"))!;
    await act(async () => { recent.click(); });
    expect(state.activeNote).toMatchObject({ id: "recent", content: "本机缓存里的" });
    expect(state.viewMode).toBe("all"); // 停在待办页时也要切到笔记

    server.search.mockResolvedValue([{ id: "found", title: "found", notebookId: "book", updatedAt: "", isFavorite: 0, isPinned: 0, snippet: "" } as SearchResult]);
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "found");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    const found = [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("found"))!;
    await act(async () => { found.click(); });
    expect(state.activeNote).toMatchObject({ id: "found", content: "本机缓存里的" });
    // 全局搜索命中项打开后，中栏应保留搜索结果（1.7.0 交互）；离线读缓存仍与其他入口一致。
    expect(state.viewMode).toBe("search");
    expect(state.searchQuery).toBe("found");
    expect(server.getNote).toHaveBeenCalledWith("found");
  });
});
