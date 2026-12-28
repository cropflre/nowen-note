// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CommandPalette from "@/components/common/CommandPalette";

const mocks = vi.hoisted(() => ({
  search: vi.fn<[string], Promise<Array<{ id: string; title: string }>>>(async () => []),
  getNote: vi.fn<[string], Promise<{ id: string; title: string; notebookId: string } | null>>(async () => null),
  actions: new Proxy({} as Record<string, () => void>, { get: (target, name: string) => target[name] ??= vi.fn() }),
  state: { viewMode: "search", searchQuery: "同步", notebooks: [], activeNote: null, editorSplit: null, sidebarWidth: 260 },
}));
vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: mocks.state }), useAppActions: () => mocks.actions, useAppStateRef: () => ({ current: mocks.state }),
}));
vi.mock("@/lib/api", async (original) => {
  const actual = await original<typeof import("@/lib/api")>();
  return { ...actual, api: { ...actual.api, search: mocks.search, getNote: mocks.getNote, getNotes: vi.fn(async () => []) } };
});
vi.mock("@/lib/pluginApi", () => ({ pluginApi: { contributions: async () => [], execute: vi.fn() } }));

let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("正在看搜索结果时打开命令面板，打字进的是面板，背后的搜索不变也不重新请求", async () => {
  await act(async () => root.render(<CommandPalette open onClose={vi.fn()} />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  expect(document.activeElement).toBeInstanceOf(HTMLInputElement);
  expect(document.activeElement!.closest('[role="dialog"]')).not.toBeNull();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
  expect(mocks.search).not.toHaveBeenCalled();
  expect(mocks.actions.setSearchQuery).not.toHaveBeenCalled();
});

it("改了搜索词就按回车，不打开上一次搜到的笔记；新结果出来后回车打开新的", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  mocks.search.mockImplementation(async (query) => [{ id: query, title: `${query}的笔记` }]);
  await act(async () => root.render(<CommandPalette open onClose={vi.fn()} />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  const input = document.activeElement as HTMLInputElement;
  const type = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const enter = () => act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await type("周报");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });
  expect(document.body.textContent).toContain("周报的笔记");
  await type("会议");
  await act(async () => document.querySelector<HTMLButtonElement>("[data-idx]")!.click());
  await enter();
  expect(mocks.getNote).not.toHaveBeenCalled();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });
  await enter();
  expect(mocks.getNote.mock.calls).toEqual([["会议"]]);
});

it.each(["note", "sheet", "excel", "mindmap"])("选中 %s 后把关键词交给中栏全文搜索", async (resourceType) => {
  Element.prototype.scrollIntoView = vi.fn();
  const hit = { id: "12345678-1234-1234-1234-123456789abc", title: "周报", notebookId: "book", resourceType };
  mocks.search.mockResolvedValue([hit]);
  mocks.getNote.mockResolvedValue(hit);
  const close = vi.fn();
  await act(async () => root.render(<CommandPalette open onClose={close} />));
  const input = document.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, " 周报 ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });
  expect(mocks.actions.setSearchQuery).not.toHaveBeenCalled();
  await act(async () => document.querySelector<HTMLButtonElement>("[data-idx]")!.click());
  expect(close).toHaveBeenCalledOnce();
  expect(mocks.actions.setSearchQuery).toHaveBeenLastCalledWith("周报");
  expect(mocks.actions.setViewMode).toHaveBeenLastCalledWith("search");
  if (resourceType === "note") expect(mocks.actions.setActiveNote).toHaveBeenCalledWith(hit);
});
