import React, { act, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api", () => ({
  api: { getNotebooks: vi.fn(async () => []) },
}));

import { AppProvider, useApp, useAppActions, useAppStateRef } from "../AppContext";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/**
 * 状态只有 reducer 里的一份。组件用 useApp("字段") 只订阅自己读的字段；不带参数的
 * useApp() 仍订阅整份状态，任何变化都会重画。
 *
 * 在一万篇笔记、两千个标签的真实页面里量过：订阅整份状态时，协同笔记每按一个键，
 * 保存状态来回变化会让侧栏、目录树和笔记列表一起重画五千多个组件。
 *
 * 派生计算仍必须挂在正确的依赖上：订阅整份状态的组件一定会重画，靠 useMemo 命中缓存。
 */
describe("AppContext 消费者重渲染成本", () => {
  it("目录已通知时只刷新笔记，常规刷新仍更新目录上下文", () => {
    let actions!: ReturnType<typeof useAppActions>;
    function Probe() {
      actions = useAppActions();
      const { state } = useApp();
      return <span>{state.notesRefreshToken}/{state.folderTreeRefreshToken}</span>;
    }
    act(() => root.render(<AppProvider><Probe /></AppProvider>));
    expect(container.textContent).toBe("0/0");
    act(() => actions.refreshNotes({ treeNotified: true }));
    expect(container.textContent).toBe("1/0");
    act(() => {
      actions.refreshNotes();
      actions.refreshNotes({ treeNotified: true });
    });
    expect(container.textContent).toBe("3/1");
  });

  /** 每个探针记录自己画了几次。 */
  function renderProbes() {
    const renders: Record<string, number> = {};
    let actions!: ReturnType<typeof useAppActions>;
    const count = (name: string) => { renders[name] = (renders[name] ?? 0) + 1; };
    const Tags = () => { const { state } = useApp("tags", "selectedTagIds"); count("tags"); return <i>{state.tags.length}/{state.selectedTagIds.join()}</i>; };
    const Active = () => { const { state } = useApp("activeNote"); count("activeNote"); return <b>{state.activeNote?.title}</b>; };
    const Status = () => { const { state } = useApp("syncStatus"); count("syncStatus"); return <u>{state.syncStatus}</u>; };
    const Whole = () => { useApp(); count("whole"); return null; };
    const Actions = () => { actions = useAppActions(); count("actions"); return null; };
    act(() => root.render(<AppProvider><Tags /><Active /><Status /><Whole /><Actions /></AppProvider>));
    Object.keys(renders).forEach((name) => { renders[name] = 0; });
    return { renders, actions: () => actions };
  }

  it("只订阅部分字段的组件，在别的字段变化时不重画", () => {
    const { renders, actions } = renderProbes();
    act(() => actions().setSyncStatus("saving"));
    expect(renders).toEqual({ tags: 0, activeNote: 0, syncStatus: 1, whole: 1, actions: 0 });
    expect(container.querySelector("u")?.textContent).toBe("saving");

    act(() => actions().toggleSelectedTag("t1"));
    expect(renders).toEqual({ tags: 1, activeNote: 0, syncStatus: 1, whole: 2, actions: 0 });
    expect(container.querySelector("i")?.textContent).toBe("0/t1");
  });

  it("重复设置同样的值不会让任何组件重画", () => {
    const { renders, actions } = renderProbes();
    act(() => {
      actions().setSyncStatus("saving");
      actions().setSyncStatus("idle");
    });
    const afterSave = { ...renders };
    act(() => {
      actions().setSyncStatus("idle");
      actions().setViewMode("all");
      actions().setSelectedNotebook(null);
      actions().clearSelectedTags();
      actions().setActiveNote(null);
      actions().setNoteLoading(false);
      actions().setMobileView("list");
      actions().setMobileSidebar(false);
      actions().closeNoteTab("not-open");
    });
    expect(renders).toEqual(afterSave);
  });

  it("一次操作改了多个字段时，各组件看到的是同一时刻的状态", () => {
    const seen: string[] = [];
    let actions!: ReturnType<typeof useAppActions>;
    function Child() {
      const { state } = useApp("viewMode");
      const { state: whole } = useApp();
      seen.push(`${state.viewMode}/${whole.viewMode}/${whole.selectedNotebookId}`);
      return null;
    }
    function Parent() {
      actions = useAppActions();
      const { state } = useApp("selectedNotebookId");
      return <Child key={state.selectedNotebookId ?? "none"} />;
    }
    act(() => root.render(<AppProvider><Parent /></AppProvider>));
    act(() => {
      actions.setSelectedNotebook("nb");
      actions.setViewMode("notebook");
    });
    expect(seen).toEqual(["all/all/null", "notebook/notebook/nb"]);
  });

  it("不订阅状态的读取拿到的总是最新一次已显示的状态", () => {
    let actions!: ReturnType<typeof useAppActions>;
    let stateRef!: ReturnType<typeof useAppStateRef>;
    let renders = 0;
    function Reader() {
      actions = useAppActions();
      stateRef = useAppStateRef();
      renders += 1;
      return null;
    }
    act(() => root.render(<AppProvider><Reader /></AppProvider>));
    act(() => actions.setSearchQuery("关键词"));
    expect(stateRef.current.searchQuery).toBe("关键词");
    expect(renders).toBe(1);
  });

  it("无关 action 不得触发 notes 派生计算重算", () => {
    let derivationRuns = 0;
    let dispatchRef: ((action: any) => void) | null = null;

    function Grabber() {
      const { dispatch } = useApp();
      dispatchRef = dispatch;
      return null;
    }

    function NotesConsumer() {
      const { state } = useApp();
      const derived = useMemo(() => {
        derivationRuns += 1;
        const list = state.notes as Array<{ id: string; title: string }>;
        return list.map((note) => note.title.toUpperCase());
      }, [state.notes]);
      return React.createElement("div", null, String(derived.length));
    }

    act(() => {
      root.render(
        React.createElement(AppProvider, null,
          React.createElement(Grabber),
          React.createElement(NotesConsumer),
        ),
      );
    });

    act(() => {
      dispatchRef?.({
        type: "SET_NOTES",
        payload: Array.from({ length: 200 }, (_, i) => ({ id: `n${i}`, title: `笔记 ${i}` })),
      });
    });
    const afterSeed = derivationRuns;

    // 与 notes 无关的 action：组件会重渲染（单context 的固有行为），
    // 但派生计算必须命中缓存，不能重算。
    act(() => {
      dispatchRef?.({ type: "SET_SEARCH_QUERY", payload: "keyword" });
    });

    expect(derivationRuns).toBe(afterSeed);
  });

  it("notes 变化时派生计算才重算", () => {
    let derivationRuns = 0;
    let dispatchRef: ((action: any) => void) | null = null;

    function Grabber() {
      const { dispatch } = useApp();
      dispatchRef = dispatch;
      return null;
    }

    function NotesConsumer() {
      const { state } = useApp();
      const derived = useMemo(() => {
        derivationRuns += 1;
        return (state.notes as Array<{ id: string }>).map((note) => note.id);
      }, [state.notes]);
      return React.createElement("div", null, String(derived.length));
    }

    act(() => {
      root.render(
        React.createElement(AppProvider, null,
          React.createElement(Grabber),
          React.createElement(NotesConsumer),
        ),
      );
    });

    act(() => {
      dispatchRef?.({
        type: "SET_NOTES",
        payload: [{ id: "a", title: "A" }, { id: "b", title: "B" }],
      });
    });
    const afterSeed = derivationRuns;

    act(() => {
      dispatchRef?.({ type: "UPDATE_NOTE_IN_LIST", payload: { id: "b", title: "B2" } });
    });

    expect(derivationRuns).toBeGreaterThan(afterSeed);
  });
});
