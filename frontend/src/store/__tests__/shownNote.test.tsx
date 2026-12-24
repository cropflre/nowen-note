import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/api", () => ({ api: {}, getCurrentWorkspace: () => "personal", getServerUrl: () => "" }));

import { AppProvider, useAppActions } from "@/store/AppContext";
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
