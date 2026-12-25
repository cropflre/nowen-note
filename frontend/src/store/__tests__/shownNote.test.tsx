import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/api", () => ({ api: {}, getCurrentWorkspace: () => "personal", getServerUrl: () => "" }));

import { AppProvider, useApp, useAppActions } from "@/store/AppContext";
import { getPageBodies, isPageBody } from "@/lib/noteBody";
import type { Note } from "@/types";

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
});

it("打开的笔记和接着写的内容都记在本页名下，待发队列靠它分清是哪个标签页写的", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let actions!: ReturnType<typeof useAppActions>;
  const Probe = () => {
    actions = useAppActions();
    return null;
  };
  root = createRoot(document.createElement("div"));
  act(() => root!.render(<AppProvider><Probe /></AppProvider>));
  const note = { id: "shown", title: "标题", content: "打开时的", contentFormat: "markdown", version: 3 } as Note;
  expect(isPageBody("shown", "打开时的")).toBe(false);
  act(() => actions.setActiveNote(note));
  act(() => actions.setActiveNote({ ...note, content: "接着写的" }));
  expect(isPageBody("shown", "打开时的") && isPageBody("shown", "接着写的")).toBe(true);
  expect(getPageBodies("shown", 3)).toHaveLength(2);
  expect(isPageBody("shown", "别的标签页写的")).toBe(false);
});

it("请求回来得晚时只更新还开着的那一篇，不会把用户拉回已经离开的笔记", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let actions!: ReturnType<typeof useAppActions>;
  let state!: ReturnType<typeof useApp>["state"];
  const Probe = () => {
    actions = useAppActions();
    state = useApp("activeNote").state as typeof state;
    return null;
  };
  root = createRoot(document.createElement("div"));
  act(() => root!.render(<AppProvider><Probe /></AppProvider>));
  const left = { id: "left", title: "先看的", content: "旧", contentFormat: "markdown", version: 3 } as Note;
  const open = { ...left, id: "open", title: "正在看的" };
  act(() => actions.setActiveNote(left));
  act(() => actions.updateActiveNote({ id: "left", version: 4 }));
  expect(state.activeNote).toEqual({ ...left, version: 4 });

  act(() => actions.setActiveNote(open));
  act(() => actions.updateActiveNote({ ...left, content: "迟到的结果", version: 5 }));
  expect(state.activeNote).toBe(open);

  act(() => actions.setActiveNote(null));
  act(() => actions.updateActiveNote({ id: "open", version: 6 }));
  expect(state.activeNote).toBeNull();
});
