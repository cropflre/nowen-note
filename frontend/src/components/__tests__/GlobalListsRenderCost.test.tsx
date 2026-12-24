import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import KnowledgeTreePanel from "../KnowledgeTreePanel";
import NavRail from "../NavRail";
import NoteList from "../NoteList";
import NoteTabsBar from "../NoteTabsBar";
import Sidebar from "../Sidebar";
import { AppProvider, useAppActions, useAppStateRef } from "@/store/AppContext";
import type { Note, NoteListItem } from "@/types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface Fiber { tag: number; type: unknown; flags: number; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null }

/**
 * 每次提交后记下真正重画过的组件。React 的 Profiler 看不到只由 context 变化引起的重画，
 * 所以经由开发工具的钩子直接读组件树。必须在 react-dom 加载之前装好。
 */
const painted = vi.hoisted(() => {
  const names: string[] = [];
  const nameOf = (type: unknown): string => {
    const known = type as { displayName?: string; name?: string; type?: unknown; render?: unknown } | null;
    return known?.displayName || known?.name || (known?.type || known?.render ? nameOf(known.type ?? known.render) : "?");
  };
  const visit = (next: Fiber, previous: Fiber) => {
    if ([0, 1, 11, 14, 15].includes(next.tag) && next.flags & 1) names.push(nameOf(next.type));
    if (next.child === previous.child) return;
    for (let node = next.child; node; node = node.sibling) if (node.alternate) visit(node, node.alternate);
  };
  Object.assign(globalThis, { __REACT_DEVTOOLS_GLOBAL_HOOK__: {
    supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) { if (root.current.alternate) visit(root.current, root.current.alternate); },
  } });
  return names;
});
const api = vi.hoisted(() => new Proxy({} as Record<string, (...args: unknown[]) => Promise<unknown>>, {
  get: (known, name: string) => known[name] ??= async () => name === "getNotesPage" ? { items: [], nextCursor: null } : [],
}));
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { initReactI18next: { type: "3rdParty", init: () => undefined }, useTranslation: () => ({ t, i18n: { resolvedLanguage: "zh-CN", language: "zh-CN" } }) };
});
vi.mock("@/lib/api", async (original) => ({ ...await original<object>(), api, getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/knowledgeTreeApi", async (original) => ({ ...await original<object>(), knowledgeTreeApi: {
  list: vi.fn(async () => ({ nodes: Array.from({ length: 30 }, (_, index) => ({
    id: `note:n${index}`, parentId: null, nodeType: "note", resourceType: "note", resourceId: `n${index}`, title: `文档 ${index}`,
    sortOrder: index, isExpanded: 0, isDeleted: 0, childCount: 0, createdAt: "", updatedAt: "", access: { capabilities: {} },
  })) })),
  listShared: vi.fn(async () => ({ nodes: [] })),
} }));
vi.mock("@/lib/realtime", () => ({ realtime: { connect: vi.fn(), on: () => () => undefined } }));
vi.mock("@/components/WorkspaceSwitcher", () => ({ default: () => null }));

const note = (index: number) => ({
  id: `n${index}`, userId: "owner", notebookId: "folder", workspaceId: null, title: `文档 ${index}`, contentText: "正文", content: "正文",
  sortOrder: index, isPinned: 0, isFavorite: 0, isLocked: 0, isArchived: 0, isTrashed: 0, version: 1,
  createdAt: "2026-01-01", updatedAt: "2026-01-01",
}) as unknown as NoteListItem & Note;

let root: Root;
let host: HTMLDivElement;
let actions: ReturnType<typeof useAppActions>;
let stateRef: ReturnType<typeof useAppStateRef>;

function Store() {
  actions = useAppActions();
  stateRef = useAppStateRef();
  return null;
}
const page = (account: string) => (
  <AppProvider key={account}>
    <Store />
    <Sidebar variant="desktop" />
    <KnowledgeTreePanel variant="desktop" />
    <NoteList />
    <NavRail />
    <NoteTabsBar />
  </AppProvider>
);
/** 状态变化时 AppProvider 自己一定会重画，但它把同一份 children 原样传下去。 */
const paintedConsumers = () => painted.filter((name) => name !== "AppProvider" && name !== "PhaseAPerfProfiler");
/** 等挂载后的首次读取和动画全部安静下来，再清零计数。 */
const settle = async () => {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  painted.length = 0;
};

describe("输入和保存时，全局列表不跟着重画", () => {
  beforeEach(async () => {
    localStorage.clear();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width"), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(page("alice")));
    await act(async () => {
      actions.setNotes(Array.from({ length: 30 }, (_, index) => note(index)));
      actions.setTags(Array.from({ length: 20 }, (_, index) => ({ id: `t${index}`, userId: "owner", name: `标签 ${index}`, color: "#fff", createdAt: "", noteCount: 1 })));
      actions.setActiveNote(note(3));
    });
    await settle();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("协同笔记每个按键带来的保存状态变化，不会重画侧栏、目录树、笔记列表和标签页", async () => {
    for (const status of ["queued", "saving", "saved", "queued", "saving", "saved"] as const) {
      await act(async () => actions.setSyncStatus(status));
    }
    await act(async () => actions.setLastSynced("2026-01-02T00:00:00.000Z"));
    expect(paintedConsumers()).toEqual([]);
  });

  it("保存后把相同的标题和摘要写回列表，也不会重画任何列表", async () => {
    await act(async () => actions.updateNoteInList({ id: "n3", title: "文档 3", contentText: "正文", version: 1 }));
    expect(paintedConsumers()).toEqual([]);
    // 标题真的变了时，列表必须跟着更新，侧栏和目录树不用。
    await act(async () => actions.updateNoteInList({ id: "n3", title: "改过的标题" }));
    expect(host.textContent).toContain("改过的标题");
    expect(paintedConsumers()).toContain("NoteList");
    expect(paintedConsumers()).not.toContain("Sidebar");
    expect(paintedConsumers()).not.toContain("KnowledgeTreePanel");
  });

  it("DCC-006: 换账号后页面从空状态开始，旧账号留下的回调改不到新账号", async () => {
    const previous = actions;
    expect(stateRef.current.activeNote?.id).toBe("n3");
    await act(async () => root.render(page("bob")));
    await settle();
    expect(stateRef.current).toMatchObject({ activeNote: null, tags: [], selectedTagIds: [], openNoteTabs: [] });
    await act(async () => {
      previous.setActiveNote(note(5));
      previous.setSyncStatus("error");
      previous.toggleSelectedTag("t1");
    });
    expect(stateRef.current).toMatchObject({ activeNote: null, selectedTagIds: [], syncStatus: "idle" });
    expect(painted).toEqual([]);
  });
});
