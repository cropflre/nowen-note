import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NoteTabsBar from "../NoteTabsBar";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  reveal: vi.fn(),
  revealCreated: vi.fn(),
  createWithoutNotebook: vi.fn(),
  createRootDocument: vi.fn(),
  excelEnabled: vi.fn(),
  prompt: vi.fn(),
  pushMindMapAppPath: vi.fn(),
  pushSheetAppPath: vi.fn(),
  pushExcelAppPath: vi.fn(),
  treeList: vi.fn(),
  treeListShared: vi.fn(),
  treeCreate: vi.fn(),
  templateCreate: vi.fn(),
  pluginTemplateCreate: vi.fn(),
  imports: {
    markdown: vi.fn(),
    "markdown-zip": vi.fn(),
    word: vi.fn(),
    ppt: vi.fn(),
    sheet: vi.fn(),
    html: vi.fn(),
    wechat: vi.fn(),
  },
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
  state: {
    openNoteTabs: [
      {
        id: "note-1",
        title: "笔记一",
        notebookId: "notebook-1",
        workspaceId: null,
        contentFormat: "tiptap-json",
        updatedAt: "2026-07-14T08:00:00.000Z",
        isTrashed: 0,
      },
      {
        id: "note-2",
        title: "笔记二",
        notebookId: "notebook-1",
        workspaceId: null,
        contentFormat: "markdown",
        updatedAt: "2026-07-14T09:00:00.000Z",
        isTrashed: 0,
      },
    ],
    activeNote: {
      id: "note-1",
      title: "笔记一",
      notebookId: "notebook-1",
    } as { id: string; title: string; notebookId: string } | null,
    noteLoading: false,
    notebooks: [] as Array<{ id: string; name: string; icon?: string; parentId?: string | null }>,
    selectedNotebookId: null as string | null,
    selectedKnowledgeTreeParentId: undefined as string | null | undefined,
    editorSplit: null as { noteId: string; direction: "right" | "down" } | null,
  },
  actions: {
    setNoteLoading: vi.fn(),
    beginNoteLoad: vi.fn(),
    showNoteLoad: vi.fn(),
    markNoteLoadSlow: vi.fn(),
    finishNoteLoad: vi.fn(),
    failNoteLoad: vi.fn(),
    setActiveNote: vi.fn(),
    setMobileView: vi.fn(),
    openNoteTab: vi.fn(),
    closeNoteTab: vi.fn(),
    setNoteTabs: vi.fn(),
    clearNoteTabs: vi.fn(),
    updateNoteTab: vi.fn(),
    splitEditor: vi.fn(),
    closeEditorSplit: vi.fn(),
    clearEditorSplits: vi.fn(),
    addNoteToList: vi.fn(),
    refreshNotebooks: vi.fn(),
    refreshNotes: vi.fn(),
  },
  api: {
    getNote: vi.fn(),
    createNote: vi.fn(),
  },
}));

vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: mocks.state }),
  useAppActions: () => mocks.actions,
  useAppStateRef: () => ({ get current() { return mocks.state; } }),
}));

vi.mock("@/lib/api", () => ({ api: mocks.api, getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/rootDocumentCreate", () => ({
  createNoteWithoutNotebook: mocks.createWithoutNotebook,
  createRootDocument: mocks.createRootDocument,
}));
vi.mock("@/lib/knowledgeTreeCreateVisibility", () => ({
  revealKnowledgeTreeNote: mocks.reveal,
  revealCreatedKnowledgeTreeNote: mocks.revealCreated,
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({
  knowledgeTreeApi: {
    list: mocks.treeList,
    listShared: mocks.treeListShared,
    create: mocks.treeCreate,
  },
}));
vi.mock("@/lib/knowledgeTreeDuplicateAsChild", () => ({
  resolveDuplicableKnowledgeTreeNote: async () => null,
  duplicateKnowledgeTreeNoteAsChild: vi.fn(),
}));
vi.mock("@/lib/excelApi", () => ({
  isExcelCreationEnabled: mocks.excelEnabled,
}));
vi.mock("@/components/ui/confirm", () => ({
  prompt: mocks.prompt,
}));
vi.mock("@/lib/mindMapDeepLink", () => ({ pushMindMapAppPath: mocks.pushMindMapAppPath }));
vi.mock("@/lib/sheetDeepLink", () => ({ pushSheetAppPath: mocks.pushSheetAppPath }));
vi.mock("@/lib/excelDeepLink", () => ({ pushExcelAppPath: mocks.pushExcelAppPath }));
vi.mock("@/lib/noteTemplatesApi", () => ({ noteTemplatesApi: { createNote: mocks.templateCreate } }));
vi.mock("@/lib/pluginApi", () => ({ pluginApi: { createNoteFromTemplate: mocks.pluginTemplateCreate } }));
vi.mock("@/components/knowledgeTreeImport", () => ({
  importMarkdownIntoKnowledgeTree: mocks.imports.markdown,
  importMarkdownZipIntoKnowledgeTree: mocks.imports["markdown-zip"],
  importWordIntoKnowledgeTree: mocks.imports.word,
  importPptIntoKnowledgeTree: mocks.imports.ppt,
  importSheetIntoKnowledgeTree: mocks.imports.sheet,
  importHtmlIntoKnowledgeTree: mocks.imports.html,
  importWeChatArticleIntoKnowledgeTree: mocks.imports.wechat,
}));
vi.mock("@/components/NoteTemplatePickerDialog", () => ({
  default: ({
    open,
    parentId,
    onCreate,
  }: {
    open: boolean;
    parentId: string | null;
    onCreate: (id: string) => Promise<void>;
  }) => (open ? (
    <button
      type="button"
      data-testid="tab-template-picker"
      data-template-parent-id={parentId ?? ""}
      onClick={() => { void onCreate("tpl-1"); }}
    >
      pick-template
    </button>
  ) : null),
}));
vi.mock("@/components/EncryptedNoteCreateDialog", () => ({
  default: ({ parentId }: { parentId: string | null }) => (
    <div role="dialog" data-testid="tab-encrypted-dialog" data-parent-id={parentId ?? ""}>
      encrypted-dialog
    </div>
  ),
}));

vi.mock("@/lib/noteDeepLink", () => ({
  buildNoteDeepLinkUrl: (id: string) => `https://notes.example.com/notes/${id}`,
}));

vi.mock("@/lib/toast", () => ({
  toast: mocks.toast,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: { count?: number }) =>
      params?.count === undefined ? key : `${key}:${params.count}`,
  }),
}));

describe("NoteTabsBar 全部标签列表", () => {
  let host: HTMLDivElement;
  let root: Root;

  const defaultFolderNode = {
    id: "notebook:notebook-1",
    resourceId: "notebook-1",
    resourceType: "notebook",
    nodeType: "folder",
    title: "默认目录",
    access: { capabilities: { canCreate: true } },
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    localStorage.clear();
    mocks.state.notebooks = [];
    mocks.state.selectedNotebookId = null;
    mocks.state.selectedKnowledgeTreeParentId = undefined;
    mocks.state.editorSplit = null;
    mocks.state.activeNote = {
      id: "note-1",
      title: "笔记一",
      notebookId: "notebook-1",
    };
    mocks.excelEnabled.mockResolvedValue(false);
    mocks.treeList.mockResolvedValue({ nodes: [defaultFolderNode] });
    mocks.treeListShared.mockResolvedValue({ nodes: [] });
    mocks.treeCreate.mockResolvedValue({ id: "note:created-1", resourceId: "created-1", resourceType: "note" });
    mocks.prompt.mockResolvedValue("新项目");
    mocks.templateCreate.mockResolvedValue({ noteId: "tpl-note-1", node: { id: "note:tpl-note-1" } });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    });
    vi.spyOn(window, "open").mockImplementation(() => null);
    mocks.api.getNote.mockResolvedValue({
      id: "note-2",
      title: "笔记二",
      notebookId: "notebook-1",
      workspaceId: null,
      contentFormat: "markdown",
      updatedAt: "2026-07-14T09:00:00.000Z",
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<NoteTabsBar />);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  async function openSwitcher() {
    const button = document.querySelector<HTMLButtonElement>(
      '[aria-label="editorTabs.allOpenedTabs"]',
    );
    expect(button).not.toBeNull();
    button!.focus();
    await act(async () => {
      button!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      button!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    return button!;
  }

  async function openCreateMenu() {
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="editorTabs.newDocument"]')!;
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger.click();
      await Promise.resolve();
    });
    return trigger;
  }

  async function pickCreateMenuItem(labelKey: string, section?: "more" | "import") {
    if (section) {
      const toggleKey = section === "more" ? "knowledgeTreeUi.moreTypes" : "knowledgeTreeUi.importContent";
      const toggle = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')]
        .find((item) => item.textContent?.includes(toggleKey));
      expect(toggle).toBeDefined();
      await act(async () => {
        toggle!.click();
        await Promise.resolve();
      });
    }
    const target = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')]
      .find((item) => item.textContent?.includes(labelKey));
    expect(target).toBeDefined();
    await act(async () => {
      target!.click();
      await Promise.resolve();
    });
  }

  it("还没有笔记本时，标签栏的新建按钮照样能新建", async () => {
    mocks.createWithoutNotebook.mockResolvedValue({ id: "at-root", title: "common.untitledNote", notebookId: "root", contentFormat: "markdown" });
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.markdownDocument");
    expect(mocks.createWithoutNotebook).toHaveBeenCalledWith({ title: "common.untitledNote", contentFormat: "markdown", content: "", contentText: "" });
    expect(mocks.actions.setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "at-root" }));
    expect(mocks.actions.openNoteTab).toHaveBeenCalledWith(expect.objectContaining({ id: "at-root" }));
    expect(mocks.api.createNote).not.toHaveBeenCalled();
  });

  it("标签栏新建菜单展示完整核心项与折叠分组，再次点击加号收起且菜单内部滚动不误关", async () => {
    mocks.excelEnabled.mockResolvedValue(true);
    const trigger = await openCreateMenu();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    const initialLabels = [...menu.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent);
    expect(initialLabels).toEqual([
      "knowledgeTreeUi.richTextDocument",
      "note.contextMenu.wordDocument",
      "note.contextMenu.markdownDocument",
      "note.contextMenu.folder",
      "note.contextMenu.fromTemplate",
    ]);

    const moreToggle = [...menu.querySelectorAll<HTMLButtonElement>("button")]
      .find((item) => item.textContent?.includes("knowledgeTreeUi.moreTypes"))!;
    await act(async () => { moreToggle.click(); });
    const moreLabels = [...document.querySelectorAll('#nowen-create-menu-more [role="menuitem"]')]
      .map((node) => node.textContent);
    expect(moreLabels).toEqual([
      "note.contextMenu.pptDocument",
      "note.format.plainTextDocument",
      "note.contextMenu.mindmap",
      "note.contextMenu.excelDocument",
      "note.contextMenu.encryptedNote",
    ]);

    // 菜单内部滚动时应保持打开。
    await act(async () => {
      menu.dispatchEvent(new Event("scroll", { bubbles: false }));
    });
    expect(document.querySelector('[role="menu"]')).not.toBeNull();

    // 点击展开“导入内容”。
    const importToggle = [...menu.querySelectorAll<HTMLButtonElement>("button")]
      .find((item) => item.textContent?.includes("knowledgeTreeUi.importContent"))!;
    await act(async () => { importToggle.click(); });
    const importLabels = [...document.querySelectorAll('#nowen-create-menu-import [role="menuitem"]')]
      .map((node) => node.textContent);
    expect(importLabels).toEqual([
      "knowledgeTreeUi.importMarkdown",
      "knowledgeTreeUi.importZip",
      "knowledgeTreeUi.importWord",
      "knowledgeTreeUi.importPpt",
      "knowledgeTreeUi.importSheet",
      "htmlNoteFormat.import.menu",
      "knowledgeTreeUi.importWechat",
    ]);

    // 再次点击触发按钮时，pointerdown + click 应干净收起，而不是关后又重开。
    await act(async () => {
      trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      trigger.click();
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("标签栏新建 Word 与 PPT 文档并在新标签页打开", async () => {
    mocks.state.notebooks = [{ id: "notebook-1", name: "中文指南" }];
    await act(async () => { root.render(<NoteTabsBar />); });

    mocks.treeCreate.mockResolvedValueOnce({ id: "note:word-1", resourceId: "word-1", resourceType: "note" });
    mocks.api.getNote.mockResolvedValueOnce({
      id: "word-1",
      title: "未命名 Word 文档",
      notebookId: "notebook-1",
      contentFormat: "tiptap-json",
      noteType: "word",
      updatedAt: "2026-07-14T10:00:00.000Z",
    });

    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.wordDocument");

    expect(mocks.treeCreate).toHaveBeenCalledWith({
      parentId: "notebook:notebook-1",
      nodeType: "word",
      title: "未命名 Word 文档",
    });
    expect(mocks.actions.setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "word-1" }));
    expect(mocks.actions.openNoteTab).toHaveBeenCalledWith(expect.objectContaining({ id: "word-1" }));
    expect(mocks.revealCreated).toHaveBeenCalledWith("notebook:notebook-1", "note:word-1");

    mocks.treeCreate.mockResolvedValueOnce({ id: "note:ppt-1", resourceId: "ppt-1", resourceType: "note" });
    mocks.api.getNote.mockResolvedValueOnce({
      id: "ppt-1",
      title: "未命名 PPT 演示文稿",
      notebookId: "notebook-1",
      contentFormat: "ppt-json",
      noteType: "ppt",
      updatedAt: "2026-07-14T10:01:00.000Z",
    });

    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.pptDocument", "more");

    expect(mocks.treeCreate).toHaveBeenCalledWith({
      parentId: "notebook:notebook-1",
      nodeType: "ppt",
      title: "未命名 PPT 演示文稿",
    });
    expect(mocks.actions.openNoteTab).toHaveBeenCalledWith(expect.objectContaining({ id: "ppt-1" }));
  });

  it("标签栏支持新建文件夹、思维导图与 Excel 表格，取消命名时不创建", async () => {
    mocks.state.notebooks = [{ id: "notebook-1", name: "中文指南" }];
    mocks.excelEnabled.mockResolvedValue(true);
    await act(async () => { root.render(<NoteTabsBar />); });

    mocks.prompt.mockResolvedValueOnce(null);
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.folder");
    expect(mocks.treeCreate).not.toHaveBeenCalled();

    mocks.prompt.mockResolvedValueOnce("子目录");
    mocks.treeCreate.mockResolvedValueOnce({ id: "notebook:sub-1", resourceId: "sub-1", resourceType: "notebook" });
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.folder");
    expect(mocks.treeCreate).toHaveBeenCalledWith({
      parentId: "notebook:notebook-1",
      nodeType: "folder",
      title: "子目录",
    });
    expect(mocks.toast.success).toHaveBeenCalledWith("mobileLite.directory.folderCreated");

    mocks.prompt.mockResolvedValueOnce("架构导图");
    mocks.treeCreate.mockResolvedValueOnce({ id: "mindmap:mm-1", resourceId: "mm-1", resourceType: "mindmap" });
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.mindmap", "more");
    expect(mocks.pushMindMapAppPath).toHaveBeenCalledWith("mm-1");

    mocks.prompt.mockResolvedValueOnce("预算表");
    mocks.treeCreate.mockResolvedValueOnce({ id: "note:ex-1", resourceId: "ex-1", resourceType: "note" });
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.excelDocument", "more");
    expect(mocks.pushExcelAppPath).toHaveBeenCalledWith("ex-1");
  });

  it("标签栏支持从模板新建、新建加密笔记以及导入文档与表格", async () => {
    mocks.state.notebooks = [{ id: "notebook-1", name: "中文指南" }];
    await act(async () => { root.render(<NoteTabsBar />); });

    // 模板
    mocks.api.getNote.mockResolvedValueOnce({
      id: "tpl-note-1",
      title: "模板笔记",
      notebookId: "notebook-1",
      contentFormat: "tiptap-json",
      updatedAt: "2026-07-14T10:02:00.000Z",
    });
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.fromTemplate");
    const picker = document.querySelector<HTMLButtonElement>('[data-testid="tab-template-picker"]');
    expect(picker?.getAttribute("data-template-parent-id")).toBe("notebook:notebook-1");
    await act(async () => {
      picker!.click();
      await Promise.resolve();
    });
    expect(mocks.templateCreate).toHaveBeenCalledWith("tpl-1", "notebook:notebook-1");
    expect(mocks.actions.openNoteTab).toHaveBeenCalledWith(expect.objectContaining({ id: "tpl-note-1" }));

    // 加密笔记
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.encryptedNote", "more");
    const encryptedDialog = document.querySelector('[data-testid="tab-encrypted-dialog"]');
    expect(encryptedDialog?.getAttribute("data-parent-id")).toBe("notebook:notebook-1");

    // 导入 Markdown 文档
    mocks.imports.markdown.mockResolvedValueOnce({
      id: "imp-md-1",
      title: "导入文档",
      notebookId: "notebook-1",
      contentFormat: "markdown",
      updatedAt: "2026-07-14T10:03:00.000Z",
    });
    await openCreateMenu();
    await pickCreateMenuItem("knowledgeTreeUi.importMarkdown", "import");
    expect(mocks.imports.markdown).toHaveBeenCalledWith(expect.objectContaining({ parent: defaultFolderNode }));
    expect(mocks.actions.openNoteTab).toHaveBeenCalledWith(expect.objectContaining({ id: "imp-md-1" }));

    // 导入表格（Excel 路径）
    mocks.imports.sheet.mockResolvedValueOnce({
      id: "note:imp-excel-1",
      resourceId: "imp-excel-1",
      resourceType: "note",
      noteType: "excel",
    });
    await openCreateMenu();
    await pickCreateMenuItem("knowledgeTreeUi.importSheet", "import");
    expect(mocks.pushExcelAppPath).toHaveBeenCalledWith("imp-excel-1");
  });

  it("目标目录只读或被密码锁定时拒绝创建并提示错误", async () => {
    mocks.state.notebooks = [{ id: "notebook-1", name: "只读目录" }];
    await act(async () => { root.render(<NoteTabsBar />); });

    mocks.treeList.mockResolvedValueOnce({
      nodes: [{ ...defaultFolderNode, access: { capabilities: { canCreate: false } } }],
    });
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.wordDocument");
    expect(mocks.treeCreate).not.toHaveBeenCalled();
    expect(mocks.toast.error).toHaveBeenCalledWith("knowledgeTreeUi.cannotCreate");

    mocks.treeList.mockResolvedValueOnce({
      nodes: [{ ...defaultFolderNode, isPasswordProtected: 1 }],
    });
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.wordDocument");
    expect(mocks.treeCreate).not.toHaveBeenCalled();
    expect(mocks.toast.error).toHaveBeenCalledWith("knowledgeTreeUi.unlockFirst");
  });

  it("无法确定目录且存在多个笔记本时，选择扩展类型先弹出笔记本选择器再执行创建", async () => {
    mocks.state.notebooks = [
      { id: "notebook-1", name: "工作" },
      { id: "notebook-2", name: "生活" },
    ];
    mocks.state.activeNote = null;
    mocks.state.selectedNotebookId = null;
    const lifeFolder = {
      id: "notebook:notebook-2",
      resourceId: "notebook-2",
      resourceType: "notebook",
      nodeType: "folder",
      title: "生活",
      access: { capabilities: { canCreate: true } },
    };
    mocks.treeList.mockResolvedValue({ nodes: [defaultFolderNode, lifeFolder] });
    mocks.treeCreate.mockResolvedValueOnce({ id: "note:word-life", resourceId: "word-life", resourceType: "note" });
    mocks.api.getNote.mockResolvedValueOnce({
      id: "word-life",
      title: "未命名 Word 文档",
      notebookId: "notebook-2",
      contentFormat: "tiptap-json",
      noteType: "word",
      updatedAt: "2026-07-14T10:04:00.000Z",
    });

    await act(async () => { root.render(<NoteTabsBar />); });
    await openCreateMenu();
    await pickCreateMenuItem("note.contextMenu.wordDocument");

    const lifeOption = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')]
      .find((item) => item.textContent?.includes("生活"));
    expect(lifeOption).toBeDefined();
    await act(async () => {
      lifeOption!.click();
      await Promise.resolve();
    });

    expect(mocks.treeCreate).toHaveBeenCalledWith({
      parentId: "notebook:notebook-2",
      nodeType: "word",
      title: "未命名 Word 文档",
    });
    expect(mocks.actions.openNoteTab).toHaveBeenCalledWith(expect.objectContaining({ id: "word-life" }));
  });

  it("双击页签定位文档，关闭按钮保持原有行为", async () => {
    const tab = Array.from(host.querySelectorAll<HTMLButtonElement>('button[draggable="true"]'))
      .find((button) => button.textContent?.includes("笔记一"))!;
    expect(tab).toBeTruthy();
    await act(async () => tab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(mocks.reveal).toHaveBeenCalledWith("note-1", true, "notebook-1");
    await act(async () => tab.querySelector('[role="button"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(mocks.reveal).toHaveBeenCalledTimes(1);
    expect(mocks.actions.closeNoteTab).not.toHaveBeenCalled();
    const inactiveTab = Array.from(host.querySelectorAll<HTMLButtonElement>('button[draggable="true"]'))
      .find((button) => button.textContent?.includes("笔记二"))!;
    await act(async () => inactiveTab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(mocks.reveal).toHaveBeenLastCalledWith("note-2", true, "notebook-1");
    expect(mocks.actions.setActiveNote).not.toHaveBeenCalled();
  });

  it("从固定入口展开全部标签并标记当前标签", async () => {
    const trigger = await openSwitcher();

    const menu = document.querySelector('[data-testid="note-tabs-switcher"]');
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain("笔记一");
    expect(menu?.textContent).toContain("笔记二");
    expect(menu?.querySelector('[data-note-tab-id="note-1"]')?.getAttribute("aria-current"))
      .toBe("page");
    expect(document.activeElement).toBe(menu?.querySelector('[data-note-tab-id="note-1"]'));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("再次点击固定入口会收起列表", async () => {
    const trigger = await openSwitcher();

    await act(async () => {
      trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      trigger.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(document.querySelector('[data-testid="note-tabs-switcher"]')).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("从列表切换笔记后收起列表", async () => {
    await openSwitcher();

    const target = document.querySelector<HTMLButtonElement>('[data-note-tab-id="note-2"]');
    expect(target).not.toBeNull();
    await act(async () => {
      target!.click();
      await Promise.resolve();
    });

    expect(mocks.api.getNote).toHaveBeenCalledWith("note-2");
    expect(mocks.actions.setActiveNote).toHaveBeenCalledWith(
      expect.objectContaining({ id: "note-2" }),
    );
    expect(document.querySelector('[data-testid="note-tabs-switcher"]')).toBeNull();
  });

  it("支持关闭列表中的标签并用 Escape 收起后返回入口焦点", async () => {
    const trigger = await openSwitcher();

    const closeButton = document.querySelector<HTMLButtonElement>(
      '[data-close-note-tab-id="note-2"]',
    );
    expect(closeButton).not.toBeNull();
    await act(async () => {
      closeButton!.click();
    });
    expect(mocks.actions.closeNoteTab).toHaveBeenCalledWith("note-2");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(document.querySelector('[data-testid="note-tabs-switcher"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("点击列表外部会收起列表", async () => {
    await openSwitcher();

    await act(async () => {
      host.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });

    expect(document.querySelector('[data-testid="note-tabs-switcher"]')).toBeNull();
  });

  it("关闭当前标签后切换到相邻标签", async () => {
    await openSwitcher();

    const closeButton = document.querySelector<HTMLButtonElement>(
      '[data-close-note-tab-id="note-1"]',
    );
    expect(closeButton).not.toBeNull();
    await act(async () => {
      closeButton!.click();
      await Promise.resolve();
    });

    expect(mocks.actions.closeNoteTab).toHaveBeenCalledWith("note-1");
    expect(mocks.api.getNote).toHaveBeenCalledWith("note-2");
    expect(mocks.actions.setActiveNote).toHaveBeenCalledWith(
      expect.objectContaining({ id: "note-2" }),
    );
  });

  it("右键标签可以复制内部深链", async () => {
    const tab = document.querySelector<HTMLButtonElement>('button[title^="笔记一"][draggable="true"]');
    expect(tab).not.toBeNull();

    await act(async () => {
      tab!.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        clientX: 120,
        clientY: 80,
      }));
    });

    const copyButton = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((button) => button.textContent?.includes("editorTabs.copyInternalLink"));
    expect(copyButton).toBeDefined();

    await act(async () => {
      copyButton!.click();
      await Promise.resolve();
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      "https://notes.example.com/notes/note-1",
    );
  });

  it("右键标签可以在浏览器新标签页打开内部深链", async () => {
    const tab = document.querySelector<HTMLButtonElement>('button[title^="笔记一"][draggable="true"]');
    expect(tab).not.toBeNull();

    await act(async () => {
      tab!.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        clientX: 120,
        clientY: 80,
      }));
    });

    const openButton = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((button) => button.textContent?.includes("editorTabs.openInNewTab"));
    expect(openButton).toBeDefined();

    await act(async () => {
      openButton!.click();
    });

    expect(window.open).toHaveBeenCalledWith(
      "https://notes.example.com/notes/note-1",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("右键标签可以通过菜单项在目录中定位，并支持定位非当前激活标签", async () => {
    const tab = document.querySelector<HTMLButtonElement>('button[title^="笔记二"][draggable="true"]');
    expect(tab).not.toBeNull();

    await act(async () => {
      tab!.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        clientX: 140,
        clientY: 80,
      }));
    });

    const locateButton = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((button) => button.textContent?.includes("editorTabs.locateInTree"));
    expect(locateButton).toBeDefined();
    expect(locateButton!.disabled).toBe(false);

    await act(async () => {
      locateButton!.click();
    });

    expect(mocks.reveal).toHaveBeenCalledWith("note-2", true, "notebook-1");
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("回收站笔记标签的右键“在目录中定位”菜单项处于禁用状态", async () => {
    const previousTabs = mocks.state.openNoteTabs;
    const previousActive = mocks.state.activeNote;
    mocks.state.openNoteTabs = [
      {
        id: "trashed-note",
        title: "已删除笔记",
        notebookId: "notebook-1",
        workspaceId: null,
        contentFormat: "tiptap-json",
        updatedAt: "2026-07-14T10:00:00.000Z",
        isTrashed: 1,
      },
    ];
    mocks.state.activeNote = { id: "trashed-note", title: "已删除笔记", notebookId: "notebook-1" };
    try {
      await act(async () => {
        root.render(<NoteTabsBar />);
      });

      const tab = document.querySelector<HTMLButtonElement>('button[title^="已删除笔记"][draggable="true"]');
      expect(tab).not.toBeNull();

      await act(async () => {
        tab!.dispatchEvent(new MouseEvent("contextmenu", {
          bubbles: true,
          clientX: 120,
          clientY: 80,
        }));
      });

      const locateButton = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        .find((button) => button.textContent?.includes("editorTabs.locateInTree"));
      expect(locateButton).toBeDefined();
      expect(locateButton!.disabled).toBe(true);
    } finally {
      mocks.state.openNoteTabs = previousTabs;
      mocks.state.activeNote = previousActive;
    }
  });

  it("右键菜单精简直出高频项并将低频复制与批量关闭收进折叠组，按分屏与标签位置动态显隐", async () => {
    const rightTab = document.querySelector<HTMLButtonElement>('button[title^="笔记二"][draggable="true"]');
    expect(rightTab).not.toBeNull();

    await act(async () => {
      rightTab!.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        clientX: 140,
        clientY: 80,
      }));
    });

    const menu = document.querySelector<HTMLElement>('[data-testid="note-tab-context-menu"]')!;
    expect(menu).not.toBeNull();

    // 默认只直出 7 个核心操作（固定 / 关闭 / 向右分屏 / 向下分屏 / 目录定位 / 复制内部链接 / 新标签页打开），
    // 未分屏时不展示“取消分屏”，低频项默认折叠。
    const visibleLabels = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .map((btn) => btn.textContent || "");
    expect(visibleLabels.some((text) => text.includes("editorTabs.pinTab"))).toBe(true);
    expect(visibleLabels.some((text) => text.includes("editorTabs.close"))).toBe(true);
    expect(visibleLabels.some((text) => text.includes("editorTabs.splitRight"))).toBe(true);
    expect(visibleLabels.some((text) => text.includes("editorTabs.splitDown"))).toBe(true);
    expect(visibleLabels.some((text) => text.includes("editorTabs.closeSplit"))).toBe(false);
    expect(document.querySelector("#nowen-tab-menu-copy")).toBeNull();
    expect(document.querySelector("#nowen-tab-menu-close")).toBeNull();

    // 展开“更多复制”并点击复制双链引用
    const moreCopyToggle = menu.querySelector<HTMLButtonElement>('button[aria-controls="nowen-tab-menu-copy"]')!;
    expect(moreCopyToggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { moreCopyToggle.click(); });
    expect(moreCopyToggle.getAttribute("aria-expanded")).toBe("true");
    const copyLabels = [...document.querySelectorAll("#nowen-tab-menu-copy [role='menuitem']")]
      .map((el) => el.textContent || "");
    expect(copyLabels.some((text) => text.includes("editorTabs.copyWikiLink"))).toBe(true);
    expect(copyLabels.some((text) => text.includes("editorTabs.copyNoteId"))).toBe(true);

    // 展开“批量关闭”时自动收起“更多复制”；最右侧标签没有右侧项，因此不展示“关闭右侧标签”
    const batchCloseToggle = menu.querySelector<HTMLButtonElement>('button[aria-controls="nowen-tab-menu-close"]')!;
    await act(async () => { batchCloseToggle.click(); });
    expect(moreCopyToggle.getAttribute("aria-expanded")).toBe("false");
    expect(batchCloseToggle.getAttribute("aria-expanded")).toBe("true");
    const closeLabels = [...document.querySelectorAll("#nowen-tab-menu-close [role='menuitem']")]
      .map((el) => el.textContent || "");
    expect(closeLabels.some((text) => text.includes("editorTabs.closeOtherTabs"))).toBe(true);
    expect(closeLabels.some((text) => text.includes("editorTabs.closeTabsToLeft"))).toBe(true);
    expect(closeLabels.some((text) => text.includes("editorTabs.closeTabsToRight"))).toBe(false);
    expect(closeLabels.some((text) => text.includes("editorTabs.closeAllTabs"))).toBe(true);

    // 点击“关闭左侧标签”仅保留当前标签
    const closeLeftButton = [...document.querySelectorAll<HTMLButtonElement>("#nowen-tab-menu-close [role='menuitem']")]
      .find((btn) => btn.textContent?.includes("editorTabs.closeTabsToLeft"))!;
    await act(async () => { closeLeftButton.click(); });
    expect(mocks.actions.setNoteTabs).toHaveBeenCalledWith([
      expect.objectContaining({ id: "note-2" }),
    ]);
    expect(document.querySelector('[data-testid="note-tab-context-menu"]')).toBeNull();
  });

  it("已开启分屏时右键菜单显示取消分屏，仅剩单标签时隐藏批量关闭且顶部快捷固定可用", async () => {
    const previousTabs = mocks.state.openNoteTabs;
    mocks.state.openNoteTabs = [previousTabs[0]];
    mocks.state.editorSplit = { noteId: "note-2", direction: "right" };
    try {
      await act(async () => {
        root.render(<NoteTabsBar />);
      });

      const tab = document.querySelector<HTMLButtonElement>('button[title^="笔记一"][draggable="true"]')!;
      await act(async () => {
        tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 120, clientY: 80 }));
      });

      const menu = document.querySelector<HTMLElement>('[data-testid="note-tab-context-menu"]')!;
      expect(menu.querySelector('button[aria-controls="nowen-tab-menu-close"]')).toBeNull();

      const closeSplitButton = menu.querySelector<HTMLButtonElement>('[data-tab-action="close-split"]');
      expect(closeSplitButton).not.toBeNull();
      await act(async () => { closeSplitButton!.click(); });
      expect(mocks.actions.closeEditorSplit).toHaveBeenCalledTimes(1);

      // 再次右键并通过顶部快捷胶囊固定标签
      await act(async () => {
        tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 120, clientY: 80 }));
      });
      const pinButton = document.querySelector<HTMLButtonElement>('[data-tab-action="pin"]')!;
      await act(async () => { pinButton.click(); });
      expect(mocks.actions.updateNoteTab).toHaveBeenCalledWith({ id: "note-1", pinned: true });
    } finally {
      mocks.state.openNoteTabs = previousTabs;
      mocks.state.editorSplit = null;
    }
  });
});
