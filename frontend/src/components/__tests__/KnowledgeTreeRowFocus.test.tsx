import i18n from "@/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import KnowledgeTreePanel from "../KnowledgeTreePanel";
import { AppProvider } from "@/store/AppContext";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  list: vi.fn(), remove: vi.fn(), batchRemove: vi.fn(), move: vi.fn(), batchMove: vi.fn(), confirm: vi.fn(), choose: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/api", () => ({
  api: { getNote: vi.fn(), getNotebooks: async () => [] },
  getCurrentWorkspace: () => null,
  getServerUrl: () => "http://localhost",
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({
  knowledgeTreeApi: {
    list: mocks.list, listShared: async () => ({ nodes: [] }), update: async () => ({}),
    remove: mocks.remove, batchRemove: mocks.batchRemove, move: mocks.move, batchMove: mocks.batchMove,
  },
}));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/components/ui/confirm", () => ({ choose: mocks.choose, confirm: mocks.confirm, prompt: vi.fn() }));
vi.mock("@/components/KnowledgeTreeCreateMenuRuntime", () => ({ KnowledgeTreeCreateDropdown: () => null }));
vi.mock("@/components/KnowledgeTreeNodeMenu", () => ({
  default: ({ node, onDelete, onMove }: { node: KnowledgeTreeNode | null; onDelete: (node: KnowledgeTreeNode) => void; onMove: (node: KnowledgeTreeNode) => void }) => node && (
    <div role="menu"><button onClick={() => onDelete(node)}>删除</button><button onClick={() => onMove(node)}>移动</button></div>
  ),
}));
vi.mock("@/components/KnowledgeTreePermissionsDialog", () => ({ default: () => null }));
vi.mock("@/components/NoteTemplatePickerDialog", () => ({ default: () => null }));
vi.mock("@/components/attachmentDetail/AttachmentDetailDrawer", () => ({ default: () => null }));
vi.mock("@/components/knowledgeTreeImport", () => ({}));

const node = (id: string, parentId: string | null, sortOrder: number, nodeType: "folder" | "note" = "note") => ({
  id, parentId, title: id, resourceId: id, resourceType: nodeType === "folder" ? "notebook" : "note", nodeType,
  userId: "owner", workspaceId: null, scopeKey: "personal:owner", sortOrder, isDeleted: 0, isExpanded: 1, childCount: 0,
  createdAt: "2026-12-25", updatedAt: "2026-12-25",
  access: {
    nodeId: id, rolePreset: "admin", source: "owner", sourceNodeId: null,
    capabilities: { canView: true, canCreate: true, canEdit: true, canComment: true, canMove: true, canDelete: true, canDownload: true, canReshare: true, canManageMembers: true },
  },
}) as KnowledgeTreeNode;

/** 工作（一、二、三）、生活（四） */
const tree = () => [
  node("工作", null, 0, "folder"), node("一", "工作", 0), node("二", "工作", 1), node("三", "工作", 2),
  node("生活", null, 1, "folder"), node("四", "生活", 0),
];

describe("目录里删除、移动之后的焦点", () => {
  let root: Root;
  let host: HTMLDivElement;
  let nodes: KnowledgeTreeNode[];

  const row = (id: string) => host.querySelector<HTMLElement>(`[data-knowledge-tree-node-id="${id}"]`)!;
  const title = (id: string) => row(id).querySelector("[data-knowledge-tree-title]")!.closest("button")!;
  const button = (text: string, scope: ParentNode = document) => [...scope.querySelectorAll("button")].find((item) => item.textContent?.trim() === text)!;
  const click = (element: Element, init: MouseEventInit = {}) => act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init })); });
  const focused = () => document.activeElement?.querySelector("[data-knowledge-tree-title]")?.textContent;
  const openMenu = async (id: string) => {
    title(id).focus();
    await act(async () => { row(id).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  };
  const without = (...ids: string[]) => async () => {
    nodes = nodes.filter((item) => !ids.includes(item.id) && !ids.includes(item.parentId ?? ""));
    return { success: true, affectedNodeIds: ids, promotedNodeIds: [] };
  };
  const movedTo = (parentId: string, ...ids: string[]) => async () => {
    nodes = nodes.map((item) => (ids.includes(item.id) ? { ...item, parentId, sortOrder: item.sortOrder + 10 } : item));
    return { success: true, nodeIds: ids };
  };

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    localStorage.clear();
    localStorage.setItem("nowen-token", `h.${btoa(JSON.stringify({ userId: "owner" }))}.s`);
    vi.clearAllMocks();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width"), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    nodes = tree();
    mocks.list.mockImplementation(async () => ({ nodes }));
    mocks.confirm.mockResolvedValue(true);
    mocks.choose.mockResolvedValue("subtree");
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root.render(<AppProvider><KnowledgeTreePanel /></AppProvider>));
    for (const id of ["工作", "生活"]) if (!row(id).nextElementSibling) await click(row(id).querySelector("button")!);
    expect([...host.querySelectorAll("[data-knowledge-tree-title]")].map((item) => item.textContent)).toEqual(["工作", "一", "二", "三", "生活", "四"]);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it.each([
    ["二", "三", "同级的下一行"],
    ["三", "二", "最后一行没了就往上一行"],
    ["四", "生活", "目录里只剩它时回到目录"],
    ["工作", "生活", "删掉整个目录，里面的笔记不算"],
  ])("删除“%s”后停在“%s”：%s", async (removed, next) => {
    mocks.remove.mockImplementation(without(removed));
    await openMenu(removed);
    await click(button("删除"));
    expect(row(removed)).toBeNull();
    expect(focused()).toBe(next);
  });

  it("行尾的“更多”平时也在页面里，Tab 走得到；没有子节点的行不留按了没反应的展开按钮", () => {
    const more = row("一").querySelector<HTMLElement>('[title="更多"]')!;
    expect(more.className.split(" ")).not.toContain("hidden");
    expect(more.getAttribute("aria-label")).toBe("更多：一");
    const disclosure = (id: string) => row(id).querySelector("button")!;
    expect(disclosure("一").tabIndex).toBe(-1);
    expect(disclosure("一").getAttribute("aria-hidden")).toBe("true");
    expect(disclosure("工作").tabIndex).toBe(0);
    expect(disclosure("工作").hasAttribute("aria-hidden")).toBe(false);
  });

  it("删除时用户已经点进别处，不把焦点抢回来", async () => {
    const editor = document.body.appendChild(document.createElement("textarea"));
    let finish = () => {};
    mocks.remove.mockImplementation(async () => { await new Promise<void>((resolve) => { finish = resolve; }); return without("二")(); });
    await openMenu("二");
    await click(button("删除"));
    editor.focus();
    await act(async () => finish());
    expect(row("二")).toBeNull();
    expect(document.activeElement).toBe(editor);
  });

  it("移到别的目录后，焦点留在原来的位置，方便接着整理下一篇", async () => {
    mocks.move.mockImplementation(movedTo("生活", "二"));
    await openMenu("二");
    await click(button("移动"));
    await click(button("生活", document.querySelector("[data-knowledge-tree-move-panel]")!));
    expect(row("二").parentElement!.parentElement).toBe(row("生活").parentElement);
    expect(focused()).toBe("三");
  });

  it("批量删除后停在旁边留下来的一行", async () => {
    mocks.batchRemove.mockImplementation(without("一", "二"));
    await click(title("一"), { ctrlKey: true });
    await click(title("二"), { ctrlKey: true });
    button("删除").focus();
    await click(button("删除"));
    expect(focused()).toBe("三");
  });

  it("批量移动的面板接过焦点；Esc 和手机返回键只关面板，选中的还在", async () => {
    await click(title("一"), { ctrlKey: true });
    await click(title("二"), { ctrlKey: true });
    const panel = () => document.querySelector<HTMLElement>("[data-knowledge-tree-batch-move-panel]");
    const open = async () => { button("移动").focus(); await click(button("移动")); };
    const selected = () => [...host.querySelectorAll<HTMLElement>("[aria-selected='true']")].map((item) => item.dataset.knowledgeTreeNodeId);

    await open();
    expect(document.activeElement).toBe(panel());
    await act(async () => { panel()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(panel()).toBeNull();
    expect(selected()).toEqual(["一", "二"]);
    expect(document.activeElement).toBe(button("移动"));

    await open();
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(panel()).toBeNull();
    expect(selected()).toEqual(["一", "二"]);

    mocks.batchMove.mockImplementation(movedTo("生活", "一", "二"));
    await open();
    await click(button("生活", panel()!));
    expect(focused()).toBe("三");
  });
});
