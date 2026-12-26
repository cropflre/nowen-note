import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NoteTabsBar from "../NoteTabsBar";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  reveal: vi.fn(),
  createWithoutNotebook: vi.fn(),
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
    },
    noteLoading: false,
    notebooks: [],
    selectedNotebookId: null,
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

vi.mock("@/lib/api", () => ({ api: mocks.api }));
vi.mock("@/lib/rootDocumentCreate", () => ({ createNoteWithoutNotebook: mocks.createWithoutNotebook }));
vi.mock("@/lib/knowledgeTreeCreateVisibility", () => ({ revealKnowledgeTreeNote: mocks.reveal }));

vi.mock("@/lib/noteDeepLink", () => ({
  buildNoteDeepLinkUrl: (id: string) => `https://notes.example.com/notes/${id}`,
}));

vi.mock("@/lib/toast", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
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

  beforeEach(async () => {
    vi.clearAllMocks();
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

  it("还没有笔记本时，标签栏的新建按钮照样能新建", async () => {
    mocks.createWithoutNotebook.mockResolvedValue({ id: "at-root", title: "common.untitledNote", notebookId: "root", contentFormat: "markdown" });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="editorTabs.newDocument"]')!.click(); });
    const markdown = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find((item) => item.textContent?.includes("editorTabs.newMarkdownNote"))!;
    await act(async () => { markdown.click(); });
    expect(mocks.createWithoutNotebook).toHaveBeenCalledWith({ title: "common.untitledNote", contentFormat: "markdown", content: "", contentText: "" });
    expect(mocks.actions.setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "at-root" }));
    expect(mocks.api.createNote).not.toHaveBeenCalled();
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
});
