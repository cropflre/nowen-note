// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note, Notebook } from "@/types";

const server = vi.hoisted(() => ({ createNote: vi.fn(), getNote: vi.fn(), getNotebooks: vi.fn(), createNode: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/api", async (original) => {
  const actual = await original<typeof import("@/lib/api")>();
  return { ...actual, api: { ...actual.api, createNote: server.createNote, getNote: server.getNote, getNotebooks: server.getNotebooks } };
});
vi.mock("@/lib/knowledgeTreeApi", async (original) => {
  const actual = await original<typeof import("@/lib/knowledgeTreeApi")>();
  return { ...actual, knowledgeTreeApi: { ...actual.knowledgeTreeApi, create: server.createNode } };
});
vi.mock("@/lib/toast", async (original) => {
  const actual = await original<typeof import("@/lib/toast")>();
  return { ...actual, toast: { ...actual.toast, warning: server.warning, error: server.error } };
});

import i18n from "@/i18n";
import NewNoteHint from "@/components/editorPane/NewNoteHint";
import { KNOWLEDGE_TREE_CHANGED_EVENT } from "@/hooks/useKnowledgeTreeReload";
import { useQuickCreateNote } from "@/hooks/useQuickCreateNote";
import { ROOT_DOCUMENT_NOTEBOOK_PREFIX } from "@/lib/rootDocumentCreatePolicy";
import { resetAllShortcutOverrides, setShortcutOverride } from "@/lib/shortcutOverrides";
import { AppProvider, useApp, useAppActions } from "@/store/AppContext";

const book = { id: "book", name: "工作", parentId: null } as unknown as Notebook;
const note = (id: string, notebookId: string) => ({ id, notebookId, title: "无标题笔记", content: "", contentText: "", version: 1 } as unknown as Note);

describe("新建笔记的快捷入口", () => {
  let root: Root;
  let actions!: ReturnType<typeof useAppActions>;
  let state!: ReturnType<typeof useApp>["state"];
  const refreshed: string[] = [];
  const onRefresh = (event: Event) => refreshed.push((event as CustomEvent<{ reason?: string }>).detail?.reason ?? "");
  const Page = () => {
    actions = useAppActions();
    state = useApp("activeNote", "selectedNotebookId", "viewMode").state as typeof state;
    useQuickCreateNote();
    return <NewNoteHint />;
  };
  const show = async (notebooks: Notebook[]) => {
    await act(async () => { root.render(<AppProvider><Page /></AppProvider>); });
    await act(async () => { actions.setNotebooks(notebooks); });
  };
  const button = () => document.querySelector("button")!;
  const settle = () => act(async () => { await vi.waitFor(() => expect(state.activeNote).toBeTruthy()); });
  const on = (platform: string, userAgent: string) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  };

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    await i18n.changeLanguage("zh-CN");
    localStorage.clear();
    refreshed.length = 0;
    server.createNote.mockReset().mockImplementation(async ({ notebookId }: { notebookId: string }) => note("new", notebookId));
    server.createNode.mockReset().mockResolvedValue({ id: "note:root-note", resourceId: "root-note", resourceType: "note" });
    server.getNote.mockReset().mockImplementation(async (id: string) => note(id, `${ROOT_DOCUMENT_NOTEBOOK_PREFIX}personal:u1`));
    server.getNotebooks.mockReset().mockResolvedValue([]);
    server.warning.mockReset();
    server.error.mockReset();
    window.addEventListener(KNOWLEDGE_TREE_CHANGED_EVENT, onRefresh);
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    window.removeEventListener(KNOWLEDGE_TREE_CHANGED_EVENT, onRefresh);
    resetAllShortcutOverrides("macos");
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("空白页写的快捷键就是当前平台能用的那个", async () => {
    on("Win32", "Mozilla/5.0 (Windows NT 10.0) Chrome/133.0");
    await show([book]);
    expect(button().textContent).toBe("Alt+N快速新建笔记");
    on("Win32", "Mozilla/5.0 (Windows NT 10.0) Chrome/133.0 Electron/35.0");
    await show([]);
    expect(button().textContent).toBe("Ctrl+N快速新建笔记");
    on("MacIntel", "Mozilla/5.0 (Macintosh) Chrome/133.0 Electron/35.0");
    await show([book]);
    expect(button().textContent).toBe("⌘N快速新建笔记");
    // 用户清除了这个快捷键，就只剩按钮。
    await act(async () => { setShortcutOverride("new-note", "macos", []); });
    expect(button().textContent).toBe("快速新建笔记");
  });

  it("点空白页的按钮，在当前笔记本里新建并打开", async () => {
    await show([book]);
    await act(async () => { button().click(); });
    await settle();
    expect(server.createNote).toHaveBeenCalledWith({ notebookId: "book", title: "无标题笔记" });
    expect([state.activeNote?.id, state.selectedNotebookId, state.viewMode]).toEqual(["new", "book", "notebook"]);
  });

  it("账号里还没有笔记本时，新建在根目录，不再只提示一句", async () => {
    await show([]);
    await act(async () => { button().click(); });
    await settle();
    expect(server.createNode).toHaveBeenCalledWith({ parentId: null, nodeType: "note", title: "无标题笔记" });
    expect(server.createNote).not.toHaveBeenCalled();
    // 根目录在后台有一个看不见的笔记本，不能当成当前笔记本。
    expect([state.activeNote?.id, state.selectedNotebookId]).toEqual(["root-note", null]);
    expect(refreshed).toHaveLength(1);
    expect(server.warning).not.toHaveBeenCalled();
  });

  it("笔记本列表还没读到时先问一次服务器，仍建在已有的笔记本里", async () => {
    server.getNotebooks.mockResolvedValue([book]);
    await show([]);
    await act(async () => { button().click(); });
    await settle();
    expect(server.createNote).toHaveBeenCalledWith({ notebookId: "book", title: "无标题笔记" });
    expect(server.createNode).not.toHaveBeenCalled();
    expect([state.activeNote?.id, state.selectedNotebookId, state.viewMode]).toEqual(["new", "book", "notebook"]);
  });

  it("按住快捷键不放、或上一篇还没建好时又点，都只建一篇", async () => {
    on("MacIntel", "Mozilla/5.0 (Macintosh) Chrome/133.0");
    let finish: (note: Note) => void = () => {};
    server.createNote.mockImplementation(() => new Promise<Note>((resolve) => { finish = resolve; }));
    await show([book]);
    const press = (repeat: boolean) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Dead", code: "KeyN", altKey: true, repeat, bubbles: true, cancelable: true })); });
    await press(false);
    await press(true);
    await act(async () => { button().click(); });
    await vi.waitFor(() => expect(server.createNote).toHaveBeenCalled());
    await act(async () => { finish(note("new", "book")); });
    await settle();
    await press(true);
    expect(server.createNote).toHaveBeenCalledTimes(1);
    await press(false);
    await vi.waitFor(() => expect(server.createNote).toHaveBeenCalledTimes(2));
  });
});
