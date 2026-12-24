import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Sidebar from "../Sidebar";

const mocks = vi.hoisted(() => ({
  state: { tags: [] as Record<string, unknown>[], selectedTagIds: [] as string[], viewMode: "all" },
  actions: {
    setNotebooks: vi.fn(), setTags: vi.fn(), setMobileSidebar: vi.fn(),
    toggleSelectedTag: vi.fn(), setSelectedNotebook: vi.fn(), setViewMode: vi.fn(),
  },
  colorPopover: vi.fn<[{ x: number; y: number; title: string }], null>(() => null),
}));

vi.mock("react-i18next", () => {
  const t = (key: string, options?: { name?: string }) => options?.name ? `${key} ${options.name}` : key;
  return { initReactI18next: { type: "3rdParty", init: () => undefined }, useTranslation: () => ({ t }) };
});
vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: mocks.state }),
  useAppActions: () => mocks.actions,
}));
vi.mock("@/components/KnowledgeTreeCreateMenuRuntime", () => ({
  default: () => null, FOCUS_KNOWLEDGE_TREE_EVENT: "test:focus-tree", KNOWLEDGE_TREE_CHANGED_EVENT: "test:tree-changed",
}));
vi.mock("@/components/MobileKnowledgeTreePanel", () => ({ default: () => null }));
vi.mock("@/components/KnowledgeTreeDrawer", () => ({ OPEN_KNOWLEDGE_TREE_EVENT: "test:open-tree" }));
vi.mock("@/components/WorkspaceSwitcher", () => ({ default: () => null }));
vi.mock("@/components/TagColorPopover", () => ({ default: mocks.colorPopover }));
vi.mock("@/components/NoteTemplatePickerDialog", () => ({ default: () => null }));
vi.mock("@/hooks/useRailMode", () => ({ useRailMode: () => ["icon", vi.fn()] }));
vi.mock("@/hooks/useMobileRailHidden", () => ({ useMobileRailHidden: () => [false, vi.fn()] }));
vi.mock("@/hooks/useMobileSidebarControlsCollapsed", () => ({ useMobileSidebarControlsCollapsed: () => [true, vi.fn()] }));
vi.mock("@/hooks/useSidebarTextStyle", () => ({ useSidebarTextStyle: () => ["classic"] }));
vi.mock("@/hooks/useSiteSettings", () => ({ useSiteSettings: () => ({ siteConfig: {} }) }));
vi.mock("@/hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({ prefs: { hiddenNavigationModules: [], showTemplateManagement: false } }),
}));
vi.mock("@/lib/knowledgeTreeScrollbarBridge", () => ({ refreshKnowledgeTreeScrollbars: vi.fn() }));
vi.mock("@/lib/mobileLocalMode", () => ({ isMobileLocalMode: () => false }));
vi.mock("@/hooks/useMobileLiteMode", () => ({ useMobileLiteMode: () => ({ setEnabled: vi.fn() }) }));
vi.mock("@/lib/api", () => ({
  api: { getNotebooks: vi.fn(async () => []), getTags: vi.fn(async () => []) }, getCurrentWorkspace: () => "personal",
}));
vi.mock("@/lib/noteTemplatesApi", () => ({
  NOTE_TEMPLATES_CHANGED_EVENT: "nowen:note-templates-changed", noteTemplatesApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let root: Root;
let host: HTMLDivElement;
let nameReads = 0;

const label = (index: number) => `标签 ${String(index).padStart(4, "0")}`;
/** 读一次名字就是画了一次这一行。 */
const makeTags = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `tag-${index}`, userId: "u", color: "#fff", createdAt: "", noteCount: index,
  get name() { nameReads += 1; return label(index); },
}));
const names = () => Array.from(host.querySelectorAll('span[title^="标签"]'), (node) => node.textContent);
const row = (index: number) => host.querySelector(`span[title="${label(index)}"]`)!.parentElement!;
const list = () => row(Number(names()[0]!.slice(3))).closest<HTMLElement>(".overflow-y-auto")!;
const render = async () => { await act(async () => root.render(<Sidebar variant="desktop" />)); };
const scrollTo = async (top: number) => {
  await act(async () => { list().scrollTop = top; list().dispatchEvent(new Event("scroll")); });
};

describe("侧栏标签列表", () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    Object.values(mocks.actions).forEach((action) => action.mockClear());
    mocks.colorPopover.mockClear();
    mocks.state = { tags: [], selectedTagIds: [], viewMode: "all" };
    nameReads = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it("两千个标签只画看得见的几十行，滚动后换成对应位置的标签", async () => {
    mocks.state.tags = makeTags(2_000);
    await render();
    expect(names()[0]).toBe(label(0));
    expect(names().length).toBeLessThan(60);

    await scrollTo(30_000);
    expect(names().length).toBeLessThan(60);
    expect(names()).toContain(label(1_000));
    expect(names()).not.toContain(label(0));
    expect(row(1_000).getAttribute("aria-posinset")).toBe("1001");
    expect(row(1_000).getAttribute("aria-setsize")).toBe("2000");

    await scrollTo(60_000);
    expect(names().at(-1)).toBe(label(1_999));
  });

  it("标签不多时照旧全部画出来", async () => {
    mocks.state.tags = makeTags(60);
    await render();
    expect(names()).toEqual(Array.from({ length: 60 }, (_, index) => label(index)));
  });

  it("切换笔记等与标签无关的状态变化不重画任何标签", async () => {
    mocks.state.tags = makeTags(2_000);
    await render();
    nameReads = 0;
    mocks.state = { ...mocks.state, activeNote: { id: "n2" } } as typeof mocks.state;
    await render();
    expect(nameReads).toBe(0);
  });

  it("搜索在全部标签里找，结果不受当前滚动位置影响", async () => {
    mocks.state.tags = makeTags(2_000);
    await render();
    await scrollTo(30_000);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="sidebar.searchTags"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setValue.call(input, "0007"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(names()).toEqual([label(7)]);
    await act(async () => { setValue.call(input, "不存在"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("sidebar.noTagMatches");
  });

  it("滚动到后面的标签仍能筛选、改颜色和删除，已选中的标签保持高亮", async () => {
    mocks.state.tags = makeTags(2_000);
    mocks.state.selectedTagIds = ["tag-1000"];
    await render();
    await scrollTo(30_000);
    expect(row(1_000).className).toContain("bg-app-active");
    expect(row(1_001).className).not.toContain("bg-app-active");

    await act(async () => row(1_001).click());
    expect(mocks.actions.toggleSelectedTag).toHaveBeenCalledWith("tag-1001");
    expect(mocks.actions.setViewMode).toHaveBeenLastCalledWith("tag");
    await act(async () => row(1_000).click());
    expect(mocks.actions.setViewMode).toHaveBeenLastCalledWith("all");

    await act(async () => { row(1_002).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 12, clientY: 34 })); });
    expect(mocks.colorPopover.mock.lastCall![0]).toMatchObject({ x: 12, y: 34, title: label(1_002) });

    mocks.actions.toggleSelectedTag.mockClear();
    await act(async () => row(1_003).querySelector("button")!.click());
    expect(host.querySelector('[class*="z-[260]"]')?.textContent).toContain(label(1_003));
    expect(mocks.actions.toggleSelectedTag).not.toHaveBeenCalled();
  });

  it("长按打开颜色面板后松手不会误切换筛选，手指移动则取消长按", async () => {
    vi.useFakeTimers();
    mocks.state.tags = makeTags(3);
    await render();
    const touch = (type: string) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [{ clientX: 5, clientY: 6 }] });
      row(1).dispatchEvent(event);
    };
    await act(async () => { touch("touchstart"); vi.advanceTimersByTime(600); touch("touchend"); row(1).click(); });
    expect(mocks.colorPopover.mock.lastCall![0]).toMatchObject({ x: 5, y: 6, title: label(1) });
    expect(mocks.actions.toggleSelectedTag).not.toHaveBeenCalled();

    mocks.colorPopover.mockClear();
    await act(async () => { touch("touchstart"); touch("touchmove"); vi.advanceTimersByTime(600); touch("touchend"); row(1).click(); });
    expect(mocks.actions.toggleSelectedTag).toHaveBeenCalledWith("tag-1");
  });
});
