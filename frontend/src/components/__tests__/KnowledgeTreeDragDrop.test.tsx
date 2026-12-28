import i18n from "@/i18n";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import KnowledgeTreePanel from "../KnowledgeTreePanel";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mock = vi.hoisted(() => ({
  list: vi.fn(), move: vi.fn(), batchMove: vi.fn(), reorder: vi.fn(), success: vi.fn(), error: vi.fn(),
  actions: { refreshNotebooks: vi.fn(), refreshNotes: vi.fn() },
  onMove: null as ((node: KnowledgeTreeNode) => void) | null,
}));
vi.mock("@/store/AppContext", () => {
  const state = { viewMode: "all", searchQuery: "", selectedNotebookId: null, activeNote: null, notebooks: [] };
  return { useApp: () => ({ state }), useAppActions: () => mock.actions, useAppStateRef: () => ({ current: state }) };
});
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: {
  list: mock.list, listShared: async () => ({ nodes: [] }), move: mock.move, batchMove: mock.batchMove, reorder: mock.reorder,
} }));
vi.mock("@/lib/toast", () => ({ toast: { success: mock.success, error: mock.error } }));
vi.mock("@/components/KnowledgeTreeNodeMenu", () => ({
  default: (props: { onMove?: (node: KnowledgeTreeNode) => void }) => {
    mock.onMove = props.onMove ?? null;
    return null;
  },
}));
vi.mock("@/components/KnowledgeTreePermissionsDialog", () => ({ default: () => null }));
vi.mock("@/components/NoteTemplatePickerDialog", () => ({ default: () => null }));
vi.mock("@/components/FolderPasswordDialog", () => ({ default: () => null }));
vi.mock("@/components/attachmentDetail/AttachmentDetailDrawer", () => ({ default: () => null }));

function node(id: string, parentId: string | null, sortOrder = 0, folder = false): KnowledgeTreeNode {
  return {
    id, parentId, title: id, sortOrder, userId: "owner", workspaceId: null, scopeKey: "personal:owner",
    nodeType: folder ? "folder" : "note", resourceType: folder ? "notebook" : "note", resourceId: id,
    isDeleted: 0, isExpanded: 1, childCount: 0, createdAt: "2026-01-01", updatedAt: "2026-01-01",
    access: { nodeId: id, rolePreset: "admin", source: "owner", sourceNodeId: id,
      capabilities: { canView: true, canCreate: true, canEdit: true, canComment: true, canMove: true,
        canDelete: true, canDownload: true, canReshare: true, canManageMembers: true } },
  };
}

describe("knowledge tree native drag and drop", () => {
  let root: Root;
  let host: HTMLDivElement;
  let nodes: KnowledgeTreeNode[];
  let scopeCounter = 0;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    localStorage.clear();
    localStorage.setItem("nowen-self-userid", `drag-test-user-${++scopeCounter}`);
    vi.clearAllMocks();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    nodes = [node("root", null, 0, true), node("sub", "root", 0, true), node("destination", null, 1, true),
      node("level2-a", "root", 1), node("level2-b", "root", 2),
      node("level3-a", "sub", 0), node("level3-b", "sub", 1)];
    mock.list.mockImplementation(async () => ({ nodes: nodes.map((item) => ({ ...item })) }));
    mock.move.mockImplementation(async (id, { parentId }) => {
      nodes = nodes.map((item) => item.id === id ? { ...item, parentId } : item);
    });
    mock.batchMove.mockImplementation(async (ids: string[], { parentId }) => {
      nodes = nodes.map((item) => ids.includes(item.id) ? { ...item, parentId } : item);
      return { nodeIds: ids };
    });
    mock.reorder.mockImplementation(async (items: Array<{ id: string; sortOrder: number }>) => {
      nodes = nodes.map((item) => ({ ...item, sortOrder: items.find((entry) => entry.id === item.id)?.sortOrder ?? item.sortOrder }));
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const row = (id: string) => host.querySelector<HTMLElement>(`[data-knowledge-tree-node-id="${id}"]`)!;

  async function drag(sourceId: string, targetId: string | null, clientY: number, expectedEffect = "move") {
    const data = new Map<string, string>();
    const dataTransfer = { types: ["application/x-nowen-tree-node"], effectAllowed: "", dropEffect: "",
      setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) || "" };
    const dispatch = async (element: HTMLElement, type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { dataTransfer, clientY });
      await act(async () => { element.dispatchEvent(event); });
    };
    const source = row(sourceId);
    expect(source.draggable).toBe(true);
    await dispatch(source, "dragstart");
    expect(row(sourceId)).toBe(source);
    const target = targetId ? row(targetId) : host.querySelector<HTMLElement>("[data-knowledge-tree-root-drop]")!;
    target.getBoundingClientRect = () => new DOMRect(0, 100, 250, 40);
    await dispatch(target, "dragover");
    expect(dataTransfer.dropEffect).toBe(expectedEffect);
    await dispatch(target, "drop");
  }

  it.each([2, 3])("reorders level %i notes and retains their parent after reload", async (level) => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    await drag(`level${level}-b`, `level${level}-a`, 104);
    expect(mock.reorder).toHaveBeenCalledOnce();
    expect(mock.move).not.toHaveBeenCalled();
    const notes = Array.from(host.querySelectorAll<HTMLElement>("[data-knowledge-tree-node-id]"))
      .map((element) => element.dataset.knowledgeTreeNodeId).filter((id) => id?.startsWith(`level${level}`));
    expect(notes).toEqual([`level${level}-b`, `level${level}-a`]);
    expect(nodes.find((item) => item.id === `level${level}-b`)?.parentId).toBe(level === 2 ? "root" : "sub");
  });

  it.each([2, 3])("moves a level %i note into another root folder", async (level) => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    await drag(`level${level}-a`, "destination", 120);
    expect(mock.move).toHaveBeenCalledWith(`level${level}-a`, { parentId: "destination" });
    expect(mock.reorder).not.toHaveBeenCalled();
    expect(nodes.find((item) => item.id === `level${level}-a`)?.parentId).toBe("destination");
  });

  it("moves a nested note to root through the floating target", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    await drag("level3-a", null, 120);
    expect(mock.move).toHaveBeenCalledWith("level3-a", { parentId: null });
    expect(mock.list).toHaveBeenCalledTimes(2);
    expect(host.querySelector("[data-knowledge-tree-root-drop]")).toBeNull();
  });

  it("rejects a target without move or create permission", async () => {
    const target = nodes.find((item) => item.id === "destination")!;
    target.access.capabilities.canMove = false;
    target.access.capabilities.canCreate = false;
    await act(async () => root.render(<KnowledgeTreePanel />));
    await drag("level3-a", "destination", 120, "none");
    expect(mock.move).not.toHaveBeenCalled();
    expect(mock.reorder).not.toHaveBeenCalled();
  });

  it("rejects moving a folder into its descendant", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    await drag("root", "sub", 120, "none");
    expect(mock.move).not.toHaveBeenCalled();
    expect(mock.reorder).not.toHaveBeenCalled();
  });

  it("restores the persisted sibling order when reorder fails", async () => {
    mock.reorder.mockRejectedValueOnce(new Error("保存失败"));
    await act(async () => root.render(<KnowledgeTreePanel />));
    await drag("level3-b", "level3-a", 104);
    expect(mock.error).toHaveBeenCalledWith("保存失败");
    expect(mock.success).not.toHaveBeenCalled();
    const ids = Array.from(host.querySelectorAll<HTMLElement>("[data-knowledge-tree-node-id]"))
      .map((element) => element.dataset.knowledgeTreeNodeId).filter((id) => id?.startsWith("level3"));
    expect(ids).toEqual(["level3-a", "level3-b"]);
  });

  it("moves multiple Ctrl-selected notes into a folder in one drag operation", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    const buttonOf = (id: string) => row(id).querySelectorAll("button")[1] as HTMLButtonElement;
    await act(async () => {
      buttonOf("level2-a").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    });
    await act(async () => {
      buttonOf("level2-b").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    });
    await drag("level2-a", "destination", 104);
    expect(mock.batchMove).toHaveBeenCalledWith(["level2-a", "level2-b"], { parentId: "destination" });
    expect(mock.move).not.toHaveBeenCalled();
  });

  it("allows dragging a filtered document directly into a folder while searching", async () => {
    nodes = [
      node("a02", null, 0, true),
      { ...node("folder-2083", "a02", 0, true), title: "驰铭-13012510_CM-2083W-MainDrv-V1.0" },
      { ...node("doc-2083", "a02", 1, false), title: "驰铭-13012083_CM-2055W-PL LED1" },
    ];
    await act(async () => root.render(<KnowledgeTreePanel />));
    const searchInput = host.querySelector<HTMLInputElement>("input[type='text'], input:not([type])")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(searchInput, "2083");
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Even dropping near the top edge (104) while searching moves into the target folder instead of rejecting/reordering.
    await drag("doc-2083", "folder-2083", 104);
    expect(mock.move).toHaveBeenCalledWith("doc-2083", { parentId: "folder-2083" });
    expect(mock.reorder).not.toHaveBeenCalled();
  });

  it("takes the focus into the move panel, closes on Escape and returns the focus", async () => {
    nodes = [node("folder", null, 0, true), node("doc", null, 1, false)];
    if (!host.isConnected) document.body.appendChild(host);
    await act(async () => root.render(<KnowledgeTreePanel />));
    const opener = host.querySelector<HTMLButtonElement>("[data-knowledge-tree-node-id] button")!;
    opener.focus();
    await act(async () => { mock.onMove?.(nodes[1]); });
    const panel = host.querySelector<HTMLElement>("[data-knowledge-tree-move-panel]")!;
    expect(document.activeElement).toBe(panel);
    // Inside the scrolling list the panel would sit above the visible area once the tree is scrolled.
    expect(panel.closest(".overflow-y-auto")).toBeNull();
    await act(async () => { panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(host.querySelector("[data-knowledge-tree-move-panel]")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("sorts MovePanel with folders first, reacts to sort mode changes, supports search and shrink-0 icons", async () => {
    nodes = [
      { ...node("root-a", null, 0, true), title: "A01-包工包料", createdAt: "2025-01-01T00:00:00.000Z" },
      { ...node("root-b", null, 1, true), title: "A02-来料加工", createdAt: "2025-01-02T00:00:00.000Z" },
      { ...node("old-doc", "root-b", 0, false), title: "我司-201A00333_YD-5005X-V3-2835-超长标题测试", createdAt: "2025-03-01T00:00:00.000Z" },
      { ...node("new-folder", "root-b", 1, true), title: "驰铭-13010219_CM5015C-新建文件夹", createdAt: "2026-11-24T00:00:00.000Z" },
      { ...node("moving-doc", "root-b", 2, false), title: "待移动文档", createdAt: "2026-11-20T00:00:00.000Z" },
    ];
    await act(async () => root.render(<KnowledgeTreePanel />));
    await act(async () => {
      mock.onMove?.(nodes.find((item) => item.id === "moving-doc")!);
    });

    const movePanel = () => host.querySelector<HTMLElement>("[data-knowledge-tree-move-panel]")!;
    const candidateButtons = () => Array.from(movePanel().querySelectorAll<HTMLButtonElement>("button[title]"))
      .filter((btn) => btn.querySelector("[data-knowledge-tree-icon]"));

    // Manual mode: root folders first, newly created subfolder next, documents last.
    expect(candidateButtons().map((btn) => btn.textContent)).toEqual([
      "A01-包工包料",
      "A02-来料加工",
      "驰铭-13010219_CM5015C-新建文件夹A02-来料加工",
      "我司-201A00333_YD-5005X-V3-2835-超长标题测试A02-来料加工",
    ]);

    // Every candidate icon has shrink-0 so long titles never crush the icon.
    for (const btn of candidateButtons()) {
      const icon = btn.querySelector("[data-knowledge-tree-icon]");
      expect(icon?.getAttribute("class")).toContain("shrink-0");
    }

    // Switching sort mode immediately reorders MovePanel candidates.
    const { saveKnowledgeTreeSortMode } = await import("@/lib/knowledgeTreeSort");
    await act(async () => {
      saveKnowledgeTreeSortMode("title-desc");
    });
    // 标题排序用运行环境的 locale：zh-CN 下拼音排序会把中文排在拉丁字母前，故按同一规则求期望值
    const folderTitlesDesc = ["A01-包工包料", "A02-来料加工", "驰铭-13010219_CM5015C-新建文件夹"]
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
    expect(candidateButtons().slice(0, 3).map((btn) => btn.textContent)).toEqual(
      folderTitlesDesc.map((title) => (title.startsWith("驰铭") ? `${title}A02-来料加工` : title)),
    );

    // Folders-only toggle filters out documents.
    const foldersOnlyBtn = Array.from(movePanel().querySelectorAll("button")).find((btn) => btn.textContent?.includes("仅文件夹"))!;
    await act(async () => {
      foldersOnlyBtn.click();
    });
    expect(candidateButtons().every((btn) => !btn.textContent?.includes("我司-201A00333"))).toBe(true);

    // Search box filters candidates by keyword.
    const moveSearch = movePanel().querySelector<HTMLInputElement>('input[aria-label="搜索移动目标"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(moveSearch, "5015C");
      moveSearch.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(candidateButtons().map((btn) => btn.textContent)).toEqual([
      "驰铭-13010219_CM5015C-新建文件夹A02-来料加工",
    ]);
  });

  it("moves a deeply nested note to an upper ancestor folder via the ancestor drop dock", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    const data = new Map<string, string>();
    const dataTransfer = {
      types: ["application/x-nowen-tree-node"],
      effectAllowed: "",
      dropEffect: "",
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) || "",
    };
    const dispatch = async (element: HTMLElement, type: string, clientY = 120) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { dataTransfer, clientY });
      await act(async () => { element.dispatchEvent(event); });
    };

    await dispatch(row("level3-a"), "dragstart");
    const upperPill = host.querySelector<HTMLElement>('[data-knowledge-tree-ancestor-drop="root"]');
    expect(upperPill).not.toBeNull();
    expect(host.querySelector("[data-knowledge-tree-root-drop]")).not.toBeNull();

    await dispatch(upperPill!, "dragover");
    expect(dataTransfer.dropEffect).toBe("move");
    await dispatch(upperPill!, "drop");

    expect(mock.move).toHaveBeenCalledWith("level3-a", { parentId: "root" });
    expect(nodes.find((item) => item.id === "level3-a")?.parentId).toBe("root");
    expect(host.querySelector("[data-knowledge-tree-drop-dock]")).toBeNull();
  });

  it("moves a nested note up into the upper folder when dropped on its own parent's top edge or an upper note's edge", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    await drag("level3-a", "sub", 104);
    expect(mock.move).toHaveBeenCalledWith("level3-a", { parentId: "root" });
    expect(nodes.find((item) => item.id === "level3-a")?.parentId).toBe("root");

    mock.move.mockClear();
    mock.reorder.mockClear();

    await drag("level3-b", "level2-a", 104);
    expect(mock.move).toHaveBeenCalledWith("level3-b", { parentId: "root" });
    expect(mock.reorder).toHaveBeenCalledOnce();
    expect(nodes.find((item) => item.id === "level3-b")?.parentId).toBe("root");
  });

  it("accepts dropping a note onto a sibling folder across its full row height", async () => {
    await act(async () => root.render(<KnowledgeTreePanel />));
    await drag("level2-a", "sub", 103);
    expect(mock.move).toHaveBeenCalledWith("level2-a", { parentId: "sub" });
    expect(mock.reorder).not.toHaveBeenCalled();
  });

  it("auto-scrolls the tree container when dragging near top or bottom edges and pauses on the drop dock", async () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    await act(async () => root.render(<KnowledgeTreePanel />));
    const scrollEl = host.querySelector<HTMLElement>('[data-swipe-blocker="knowledge-tree-scroll"]')!;
    scrollEl.getBoundingClientRect = () => new DOMRect(0, 100, 260, 400);
    Object.defineProperty(scrollEl, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(scrollEl, "scrollHeight", { value: 1400, configurable: true });
    scrollEl.scrollTop = 300;

    const data = new Map<string, string>();
    const dataTransfer = {
      types: ["application/x-nowen-tree-node"],
      effectAllowed: "",
      dropEffect: "",
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) || "",
    };
    const send = async (element: HTMLElement, type: string, clientX: number, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { dataTransfer, clientX, clientY });
      await act(async () => { element.dispatchEvent(event); });
    };

    await send(row("level3-a"), "dragstart", 100, 250);
    await send(scrollEl, "dragover", 100, 104);
    expect(host.querySelector('[data-knowledge-tree-scroll-indicator="up"]')).not.toBeNull();

    await act(async () => {
      const cb = callbacks.shift();
      cb?.(performance.now() + 32);
    });
    expect(scrollEl.scrollTop).toBeLessThan(300);

    // Moving onto the drop dock pauses auto-scroll.
    const dock = host.querySelector<HTMLElement>("[data-knowledge-tree-drop-dock]")!;
    await send(dock, "dragover", 100, 515);
    expect(host.querySelector("[data-knowledge-tree-scroll-indicator]")).toBeNull();

    await send(row("level3-a"), "dragend", 100, 515);
  });

  it("auto-expands an unlocked collapsed folder on drag hover and skips password-locked folders", async () => {
    vi.useFakeTimers();
    try {
      nodes = [
        node("root", null, 0, true),
        { ...node("collapsed-folder", null, 1, true), isExpanded: 0, childCount: 1 },
        node("inside-collapsed", "collapsed-folder", 0),
        { ...node("locked-folder", null, 2, true), isExpanded: 0, childCount: 1, isPasswordProtected: 1 },
        node("inside-locked", "locked-folder", 0),
        node("drag-source", "root", 0),
      ];
      await act(async () => root.render(<KnowledgeTreePanel />));
      expect(host.querySelector('[data-knowledge-tree-node-id="inside-collapsed"]')).toBeNull();

      const data = new Map<string, string>();
      const dataTransfer = {
        types: ["application/x-nowen-tree-node"],
        effectAllowed: "",
        dropEffect: "",
        setData: (type: string, value: string) => data.set(type, value),
        getData: (type: string) => data.get(type) || "",
      };
      const send = async (element: HTMLElement, type: string, clientY = 120) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { dataTransfer, clientX: 100, clientY });
        await act(async () => { element.dispatchEvent(event); });
      };

      await send(row("drag-source"), "dragstart");
      const target = row("collapsed-folder");
      target.getBoundingClientRect = () => new DOMRect(0, 100, 250, 40);
      await send(target, "dragenter", 120);
      await send(row("drag-source"), "dragleave", 120);
      await send(target, "dragover", 120);

      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      expect(host.querySelector('[data-knowledge-tree-node-id="inside-collapsed"]')).not.toBeNull();

      // Locked folder must never auto-expand on drag hover.
      const locked = row("locked-folder");
      locked.getBoundingClientRect = () => new DOMRect(0, 180, 250, 40);
      await send(locked, "dragover", 200);
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      expect(host.querySelector('[data-knowledge-tree-node-id="inside-locked"]')).toBeNull();
      await send(row("drag-source"), "dragend");
    } finally {
      vi.useRealTimers();
    }
  });

  it("accepts dropping a note dragged from NoteList into a folder", async () => {
    const { setActiveExternalNoteDrag } = await import("@/lib/knowledgeTreeDrag");
    nodes = [
      node("folder-a", null, 0, true),
      node("folder-b", null, 1, true),
      { ...node("note:n-1", "folder-a", 0, false), resourceId: "n-1" },
    ];
    await act(async () => root.render(<KnowledgeTreePanel />));

    await act(async () => {
      setActiveExternalNoteDrag("n-1");
    });

    const dataTransfer = {
      types: ["application/x-nowen-note"],
      effectAllowed: "move",
      dropEffect: "",
      setData: vi.fn(),
      getData: (type: string) => (type === "application/x-nowen-note" ? "n-1" : ""),
    };
    const target = row("folder-b");
    target.getBoundingClientRect = () => new DOMRect(0, 100, 250, 40);

    const dragOver = new Event("dragover", { bubbles: true, cancelable: true });
    Object.assign(dragOver, { dataTransfer, clientY: 120 });
    await act(async () => { target.dispatchEvent(dragOver); });
    expect(dataTransfer.dropEffect).toBe("move");

    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, { dataTransfer, clientY: 120 });
    await act(async () => { target.dispatchEvent(drop); });

    expect(mock.move).toHaveBeenCalledWith("note:n-1", { parentId: "folder-b" });
  });
});
