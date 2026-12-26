import { beforeEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { rememberUnlockedFolder } from "@/lib/knowledgeTreePassword";
import { importPptIntoKnowledgeTree, importWordIntoKnowledgeTree } from "../knowledgeTreeImport";

const mocks = vi.hoisted(() => ({
  move: vi.fn(), getNotebooks: vi.fn(), importDocx: vi.fn(), importPptx: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: { getNotebooks: mocks.getNotebooks }, getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { move: mocks.move } }));
vi.mock("@/lib/toast", () => ({ toast: { info: vi.fn(), dismiss: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/wordNoteService", () => ({ pickDocxFile: async () => new File([""], "a.docx"), importDocxAsNote: mocks.importDocx }));
vi.mock("@/lib/pptNoteService", () => ({ pickPptxFile: async () => new File([""], "a.pptx"), importPptxAsNote: mocks.importPptx }));

const folder = (id: string, options: { parentId?: string; locked?: boolean } = {}) => ({
  id: `notebook:${id}`, resourceId: id, resourceType: "notebook",
  parentId: options.parentId ? `notebook:${options.parentId}` : null, isPasswordProtected: options.locked ? 1 : 0,
}) as KnowledgeTreeNode;
const encode = (payload: object) => `h.${btoa(JSON.stringify(payload))}.s`;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("nowen-token", encode({ userId: "user" }));
  mocks.importDocx.mockResolvedValue({ note: { id: "imported" } });
  mocks.importPptx.mockResolvedValue({ note: { id: "imported" } });
});

// 根目录导入先借一个目录落脚，再移到根目录。借到没解锁的密码目录就移不出来，笔记会留在看不见的地方。
it("在根目录导入 Word 时避开没解锁的密码目录", async () => {
  const nodes = [folder("locked", { locked: true }), folder("inside", { parentId: "locked" }), folder("open")];
  mocks.getNotebooks.mockResolvedValue([{ id: "locked" }, { id: "inside" }, { id: "open" }]);
  for (const fallbackNotebookId of ["locked", "inside", null]) {
    await importWordIntoKnowledgeTree({ parent: null, nodes, fallbackNotebookId });
    expect(mocks.importDocx).toHaveBeenLastCalledWith(expect.objectContaining({ notebookId: "open" }));
  }
  expect(mocks.move).toHaveBeenLastCalledWith("note:imported", { parentId: null });
});

it("演示文稿直接建在选定的位置，不借目录也不用移动", async () => {
  const nodes = [folder("locked", { locked: true }), folder("open")];
  await importPptIntoKnowledgeTree({ parent: null, nodes, fallbackNotebookId: "locked" });
  expect(mocks.importPptx).toHaveBeenLastCalledWith(expect.objectContaining({ parentId: null }));
  await importPptIntoKnowledgeTree({ parent: nodes[1], nodes, fallbackNotebookId: null });
  expect(mocks.importPptx).toHaveBeenLastCalledWith(expect.objectContaining({ parentId: "notebook:open" }));
  expect(mocks.getNotebooks).not.toHaveBeenCalled();
  expect(mocks.move).not.toHaveBeenCalled();
});

it("已经解锁或没有密码时，仍用当前所在的目录落脚", async () => {
  const nodes = [folder("open"), folder("current"), folder("locked", { locked: true })];
  await importWordIntoKnowledgeTree({ parent: null, nodes, fallbackNotebookId: "current" });
  expect(mocks.importDocx).toHaveBeenLastCalledWith(expect.objectContaining({ notebookId: "current" }));

  rememberUnlockedFolder("notebook:locked", encode({ userId: "user", exp: Date.now() / 1000 + 3600 }));
  await importWordIntoKnowledgeTree({ parent: null, nodes, fallbackNotebookId: "locked" });
  expect(mocks.importDocx).toHaveBeenLastCalledWith(expect.objectContaining({ notebookId: "locked" }));
});

it("没有能落脚的目录时不创建笔记", async () => {
  const nodes = [folder("locked", { locked: true })];
  mocks.getNotebooks.mockResolvedValue([{ id: "locked" }]);
  await expect(importWordIntoKnowledgeTree({ parent: null, nodes, fallbackNotebookId: "locked" })).rejects.toThrow(i18n.t("quickImport.noFolder"));
  expect(mocks.importDocx).not.toHaveBeenCalled();
});
