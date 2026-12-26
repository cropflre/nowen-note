import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CreateNoteMenu from "../CreateNoteMenu";
import { KnowledgeTreeCreateDropdown } from "../KnowledgeTreeCreateMenuRuntime";
import i18n from "@/i18n";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mock = vi.hoisted(() => ({
  list: vi.fn(), listShared: vi.fn(), create: vi.fn(), getNote: vi.fn(), prompt: vi.fn(),
  pushSheetAppPath: vi.fn(),
  imports: { markdown: vi.fn(), "markdown-zip": vi.fn(), word: vi.fn(), ppt: vi.fn(), sheet: vi.fn(), html: vi.fn(), wechat: vi.fn() },
  template: vi.fn(), pluginTemplate: vi.fn(), error: vi.fn(),
  state: { selectedNotebookId: "book", viewMode: "notebook", notebooks: [{ id: "book" }] },
  actions: { setActiveNote: vi.fn(), addNoteToList: vi.fn(), setMobileView: vi.fn(), refreshNotes: vi.fn(), refreshNotebooks: vi.fn() },
}));
vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: mock.state }), useAppActions: () => mock.actions }));
vi.mock("../KnowledgeTreePanel", () => ({ default: () => null, FOCUS_KNOWLEDGE_TREE_EVENT: "nowen:focus-knowledge-tree", KNOWLEDGE_TREE_CHANGED_EVENT: "nowen:knowledge-tree-changed" }));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { list: mock.list, listShared: mock.listShared, create: mock.create } }));
vi.mock("@/lib/api", () => ({ api: { getNote: mock.getNote }, getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/sheetDeepLink", () => ({ pushSheetAppPath: mock.pushSheetAppPath }));
vi.mock("@/lib/knowledgeTreeDuplicateAsChild", () => ({ resolveDuplicableKnowledgeTreeNote: async () => null, duplicateKnowledgeTreeNoteAsChild: vi.fn() }));
vi.mock("@/components/ui/confirm", () => ({ prompt: mock.prompt }));
vi.mock("@/components/knowledgeTreeImport", () => ({
  importMarkdownIntoKnowledgeTree: mock.imports.markdown,
  importMarkdownZipIntoKnowledgeTree: mock.imports["markdown-zip"],
  importWordIntoKnowledgeTree: mock.imports.word,
  importPptIntoKnowledgeTree: mock.imports.ppt,
  importSheetIntoKnowledgeTree: mock.imports.sheet,
  importHtmlIntoKnowledgeTree: mock.imports.html,
  importWeChatArticleIntoKnowledgeTree: mock.imports.wechat,
}));
vi.mock("@/lib/noteTemplatesApi", () => ({ noteTemplatesApi: { createNote: mock.template } }));
vi.mock("@/lib/pluginApi", () => ({ pluginApi: { createNoteFromTemplate: mock.pluginTemplate } }));
vi.mock("@/lib/toast", () => ({ toast: { error: mock.error, success: vi.fn() } }));
vi.mock("@/components/NoteTemplatePickerDialog", () => ({ default: ({ open, parentId, onCreate }: { open: boolean; parentId: string | null; onCreate: (id: string) => Promise<void> }) => open ? <button data-template-parent-id={parentId ?? ""} onClick={() => { void onCreate("template"); }}>选择模板</button> : null }));
vi.mock("@/components/EncryptedNoteCreateDialog", () => ({ default: ({ parentId }: { parentId?: string }) => <div role="dialog" data-parent-id={parentId}>新建加密笔记</div> }));

const folder = { id: "folder", resourceId: "book", resourceType: "notebook", nodeType: "folder", title: "目录", access: { capabilities: { canCreate: true } } };
const note = { id: "new-note", notebookId: "book", title: "新文档" };
describe("note list create menu", () => {
  let root: Root;
  let host: HTMLDivElement;
  let anchor: HTMLButtonElement;
  beforeEach(async () => {
    vi.clearAllMocks(); localStorage.clear(); await i18n.changeLanguage("zh-CN");
    mock.list.mockResolvedValue({ nodes: [folder] }); mock.listShared.mockResolvedValue({ nodes: [] });
    mock.create.mockResolvedValue({ id: "new-node", resourceId: note.id }); mock.getNote.mockResolvedValue(note);
    mock.prompt.mockResolvedValue("新文档"); mock.template.mockResolvedValue({ node: { id: "new-node" }, noteId: note.id });
    for (const importer of Object.values(mock.imports)) importer.mockResolvedValue(note);
    host = document.createElement("div"); anchor = document.createElement("button");
    document.body.append(host, anchor); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); anchor.remove(); vi.restoreAllMocks(); });
  let renderCount = 0;
  const onPick = vi.fn();
  async function renderMenu(parentId: string | null | undefined = "folder", notebookScope = false) {
    function MenuHost() {
      const [open, setOpen] = React.useState(true);
      const anchorRef = React.useRef(anchor);
      return <CreateNoteMenu open={open} parentId={notebookScope ? undefined : parentId} anchorRef={anchorRef} onPick={onPick} onClose={() => setOpen(false)} />;
    }
    await act(async () => root.render(<MenuHost key={++renderCount} />));
  }
  async function pick(label: string) {
    const findButton = () => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === label);
    let target = findButton();
    if (!target) {
      const expandLabel = label.startsWith("导入") ? "导入内容" : "更多类型";
      const toggle = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.includes(expandLabel));
      if (toggle) {
        await act(async () => toggle.click());
        target = findButton();
      }
    }
    await act(async () => target!.click());
  }
  it("keeps primary create menu compact by collapsing secondary types and imports by default", async () => {
    await renderMenu();
    const initialItems = Array.from(document.querySelectorAll('[role="menuitem"]')).map((node) => node.textContent);
    expect(initialItems).toEqual(["富文本文档", "Word 文档", "Markdown 文档", "文件夹", "从模板新建"]);
    expect(initialItems).not.toContain("导入 Markdown 文件");
    expect(initialItems).not.toContain("纯文本文档（TXT）");
  });
  it("creates a blank TXT note through the normal tree node and persisted plaintext format", async () => {
    await renderMenu();
    await pick("纯文本文档（TXT）");
    expect(mock.create).toHaveBeenCalledWith({ parentId: "folder", nodeType: "note", title: "未命名 TXT", contentFormat: "plaintext" });
    expect(mock.actions.setActiveNote).toHaveBeenCalledWith(note);
  });
  it("matches tree menu labels, icons, colors and grouping", async () => {
    await renderMenu();
    const listMenu = document.querySelector('[role="menu"]')!.innerHTML;
    await act(async () => root.render(<KnowledgeTreeCreateDropdown menu={{ parentId: "folder", anchor: anchor.getBoundingClientRect() }} onClose={vi.fn()} onCreate={vi.fn()} onCreateFromTemplate={vi.fn()} onCreateEncrypted={vi.fn()} onImport={vi.fn()} />));
    expect(listMenu).toBe(document.querySelector('[role="menu"]')!.innerHTML);
  });
  it.each([["富文本文档", "note"], ["Markdown 文档", "markdown"], ["PPT 演示文稿", "ppt"], ["思维导图", "mindmap"], ["文件夹", "folder"]])("creates %s under the selected directory", async (label, kind) => {
    await renderMenu(); await pick(label);
    expect(mock.create).toHaveBeenCalledWith(expect.objectContaining({ parentId: "folder", nodeType: kind }));
    expect(mock.actions.refreshNotebooks).toHaveBeenCalled();
  });
  it("hides the legacy lightweight sheet creation entry", async () => {
    await renderMenu();
    const labels = Array.from(document.querySelectorAll('[role="menuitem"]')).map((node) => node.textContent);
    expect(labels).not.toContain("轻量表格");
  });
  it("resolves a selected notebook when no explicit tree parent is available", async () => {
    await renderMenu(undefined, true); await pick("Markdown 文档");
    expect(mock.create).toHaveBeenCalledWith(expect.objectContaining({ parentId: "folder" }));
  });
  it.each([["Word 文档", "word"], ["PPT 演示文稿", "ppt"]])("在「仅此设备」空间新建 %s 时，由列表决定放进哪个文件夹", async (label, kind) => {
    vi.stubGlobal("Capacitor", { platform: "android" });
    try { await renderMenu(null); await pick(label); } finally { vi.unstubAllGlobals(); }
    expect(onPick).toHaveBeenCalledWith(kind);
    expect(mock.create).not.toHaveBeenCalled();
  });
  it("keeps an explicit root selection at the root", async () => {
    await renderMenu(null); await pick("富文本文档");
    expect(mock.create).toHaveBeenCalledWith(expect.objectContaining({ parentId: null }));
  });
  it.each([["导入 Markdown 文件", "markdown"], ["导入 Markdown + 附件（ZIP）", "markdown-zip"], ["导入 Word 文档", "word"], ["导入 PPTX 演示文稿", "ppt"], ["导入 HTML 文件", "html"], ["导入公众号文章", "wechat"]] as const)("imports %s into the same directory", async (label, kind) => {
    await renderMenu(); await pick(label);
    expect(mock.imports[kind]).toHaveBeenCalledWith(expect.objectContaining({ parent: folder }));
    expect(mock.actions.setActiveNote).toHaveBeenCalledWith(note);
  });
  it("imports a spreadsheet into the same directory and navigates to the created sheet", async () => {
    mock.imports.sheet.mockResolvedValue({ id: "sheet:s1", resourceId: "s1", resourceType: "sheet" });
    await renderMenu(); await pick("导入表格（XLSX / CSV）");
    expect(mock.imports.sheet).toHaveBeenCalledWith(expect.objectContaining({ parent: folder }));
    expect(mock.pushSheetAppPath).toHaveBeenCalledWith("s1");
    expect(mock.actions.refreshNotebooks).toHaveBeenCalled();
  });
  it("does not silently fall back to the root when the target is gone", async () => {
    mock.list.mockResolvedValue({ nodes: [] });
    await renderMenu(); await pick("富文本文档");
    expect(mock.create).not.toHaveBeenCalled(); expect(mock.error).toHaveBeenCalled();
  });
  it("respects a read-only directory", async () => {
    mock.list.mockResolvedValue({ nodes: [{ ...folder, access: { capabilities: { canCreate: false } } }] });
    await renderMenu(); await pick("富文本文档");
    expect(mock.create).not.toHaveBeenCalled(); expect(mock.error).toHaveBeenCalled();
  });
  it("respects a locked directory", async () => {
    mock.list.mockResolvedValue({ nodes: [{ ...folder, isPasswordProtected: 1 }] });
    await renderMenu(); await pick("Markdown 文档");
    expect(mock.create).not.toHaveBeenCalled(); expect(mock.error).toHaveBeenCalled();
  });
  it("does not redirect a missing notebook to the root", async () => {
    mock.list.mockResolvedValue({ nodes: [] });
    await renderMenu(undefined, true); await pick("富文本文档");
    expect(mock.create).not.toHaveBeenCalled(); expect(mock.error).toHaveBeenCalled();
  });
  it("creates inside a shared directory using its actual tree parent", async () => {
    mock.list.mockResolvedValue({ nodes: [] }); mock.listShared.mockResolvedValue({ nodes: [folder] });
    await renderMenu(); await pick("Markdown 文档");
    expect(mock.create).toHaveBeenCalledWith(expect.objectContaining({ parentId: "folder" }));
  });
  it("cancelling an import does not change the active document", async () => {
    mock.imports.word.mockResolvedValue(null);
    await renderMenu(); await pick("导入 Word 文档");
    expect(mock.actions.setActiveNote).not.toHaveBeenCalled();
  });
  it("reports create failures without opening another document", async () => {
    mock.create.mockRejectedValue(new Error("创建失败"));
    await renderMenu(); await pick("富文本文档");
    expect(mock.actions.setActiveNote).not.toHaveBeenCalled(); expect(mock.error).toHaveBeenCalledWith("创建失败");
  });
  it("cancelling folder naming creates nothing", async () => {
    mock.prompt.mockResolvedValue(null);
    await renderMenu(); await pick("文件夹"); expect(mock.create).not.toHaveBeenCalled();
  });
  it("keeps the selected directory for templates and encryption", async () => {
    await renderMenu(); await pick("从模板新建"); await pick("选择模板");
    expect(mock.template).toHaveBeenCalledWith("template", "folder");
    await renderMenu(); await pick("加密笔记");
    expect(document.querySelector('[role="dialog"]')?.getAttribute("data-parent-id")).toBe("folder");
  });
  it("loads and creates templates in a shared directory from another workspace", async () => {
    mock.list.mockResolvedValue({ nodes: [] });
    mock.listShared.mockResolvedValue({ nodes: [{ ...folder, workspaceId: "smt-space", sharedRootId: "folder" }] });
    await renderMenu(); await pick("从模板新建");
    expect(document.querySelector("[data-template-parent-id]")?.getAttribute("data-template-parent-id")).toBe("folder");
    await pick("选择模板");
    expect(mock.template).toHaveBeenCalledWith("template", "folder");
    expect(mock.actions.setActiveNote).toHaveBeenCalledWith(note);
  });
  it("keeps root template browsing without a directory context", async () => {
    await renderMenu(null); await pick("从模板新建");
    expect(document.querySelector("[data-template-parent-id]")?.getAttribute("data-template-parent-id")).toBe("");
    await pick("选择模板");
    expect(mock.template).toHaveBeenCalledWith("template", null);
  });
});
