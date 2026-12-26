// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { consumeNewNoteTitleFocus } from "@/lib/noteTitleFocus";
import { useListNoteCreation } from "../noteList/useListNoteCreation";
import { useNoteContextActions } from "../noteList/useNoteContextActions";

const api = vi.hoisted(() => ({ createNotebook: vi.fn(), createNote: vi.fn(), updateNote: vi.fn(), getNote: vi.fn(), getNotebooks: vi.fn() }));
const createNode = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api, getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { create: createNode } }));
vi.mock("@/hooks/useCapacitor", () => ({ haptic: { light: vi.fn() } }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/exportService", () => ({}));
vi.mock("@/lib/workspaceRefreshBridge", () => ({ emitKnowledgeTreeRefresh: vi.fn() }));

const actions = {
  addNotebook: vi.fn(), setSelectedNotebook: vi.fn(), setActiveNote: vi.fn(), updateActiveNote: vi.fn(),
  addNoteToList: vi.fn(), setMobileView: vi.fn(), refreshNotebooks: vi.fn(),
};
const state = { notebooks: [], viewMode: "all", activeNote: { id: "a", notebookId: "original" } };
let creation: ReturnType<typeof useListNoteCreation>;
let context: ReturnType<typeof useNoteContextActions>;
let root: Root;
function Host() {
  const common = { actions, state, t: (key: string) => key };
  creation = useListNoteCreation(common as unknown as Parameters<typeof useListNoteCreation>[0]);
  context = useNoteContextActions({
    ...common, setSelectedIds: vi.fn(), setLastClickedId: vi.fn(), fetchNotes: vi.fn(),
  } as unknown as Parameters<typeof useNoteContextActions>[0]);
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Capacitor", { platform: "android" });
  vi.clearAllMocks();
  localStorage.clear();
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Host />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  consumeNewNoteTitleFocus();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("DCC-002: 本机首次新建时连点只创建一个目录和一篇笔记，成功后定位标题", async () => {
  api.createNotebook.mockResolvedValue({ id: "first" });
  api.createNote.mockResolvedValue({ id: "note", notebookId: "first" });
  await act(async () => { await Promise.all([creation.handleCreateNote(), creation.handleCreateNote()]); });
  expect(api.createNotebook).toHaveBeenCalledTimes(1);
  expect(api.createNote).toHaveBeenCalledTimes(1);
  expect(api.createNote).toHaveBeenCalledWith(expect.objectContaining({ notebookId: "first" }));
  expect(actions.setMobileView).toHaveBeenCalledWith("editor");
  expect(consumeNewNoteTitleFocus()).toBe(true);
});

it.each([["word", "未命名 Word 文档"], ["ppt", "未命名 PPT 演示文稿"]] as const)("本机空间还没有文件夹时，新建 %s 和普通笔记一样先建好默认目录", async (kind, title) => {
  api.createNotebook.mockResolvedValue({ id: "first" });
  createNode.mockResolvedValue({ resourceId: "doc" });
  api.getNote.mockResolvedValue({ id: "doc", notebookId: "first", title, noteType: kind });
  await act(async () => { await creation.handleCreateNote(kind); });
  expect(createNode).toHaveBeenCalledWith({ parentId: "notebook:first", nodeType: kind, title });
  expect(actions.setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "doc", noteType: kind }));
  expect(actions.addNoteToList).toHaveBeenCalledWith(expect.objectContaining({ id: "doc", noteType: kind }));
  expect(actions.setMobileView).toHaveBeenCalledWith("editor");
});

it("已登录、账号里还没有笔记本时，列表的新建按钮把笔记建在根目录", async () => {
  localStorage.setItem("nowen-token", "test-session");
  api.getNotebooks.mockResolvedValue([]);
  createNode.mockResolvedValue({ resourceId: "at-root" });
  api.getNote.mockResolvedValue({ id: "at-root", notebookId: "__nowen_root_documents__:personal:u1", title: "common.untitledNote", contentFormat: "tiptap-json", version: 1 });
  api.updateNote.mockImplementation(async (id: string, patch: object) => ({ id, notebookId: "__nowen_root_documents__:personal:u1", ...patch }));
  await act(async () => { await creation.handleCreateNote("plaintext"); });
  expect(createNode).toHaveBeenCalledWith({ parentId: null, nodeType: "note", title: "common.untitledNote" });
  expect(api.updateNote).toHaveBeenCalledWith("at-root", { contentFormat: "plaintext", content: "", contentText: "", version: 1 });
  expect(actions.setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "at-root", contentFormat: "plaintext" }));
  expect(api.createNotebook).not.toHaveBeenCalled();
});

it("已登录且未读到目录时不自动创建本机目录，也不抢占下次标题焦点", async () => {
  localStorage.setItem("nowen-token", "test-session");
  api.getNotebooks.mockRejectedValue(new Error("offline"));
  await act(async () => { await creation.handleCreateNote(); });
  expect(api.createNotebook).not.toHaveBeenCalled();
  expect(api.createNote).not.toHaveBeenCalled();
  expect(consumeNewNoteTitleFocus()).toBe(false);
});

it.each([true, false])("DCC-002: 批量移动按当前文档自身的写入结果更新归属，成功为 %s", async success => {
  api.updateNote.mockImplementation(async (id: string) => {
    if ((id === "a") !== success) throw new Error("move rejected");
    return { id, notebookId: "target" };
  });
  await act(async () => context.setMoveModal({
    noteIds: ["b", "a"], noteTitle: "", notebookId: "original", sourceWorkspaceId: null,
  }));
  await act(async () => { await context.handleMoveNote("target"); });
  if (success) expect(actions.updateActiveNote).toHaveBeenCalledWith({ id: "a", notebookId: "target" });
  else expect(actions.updateActiveNote).not.toHaveBeenCalled();
});
