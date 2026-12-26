// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NoteLinkMenu } from "@/components/NoteLinkExtension";

const mocks = vi.hoisted(() => ({
  searchNotes: vi.fn(async (query: string) => [{ id: query, title: `${query}的笔记`, notebookId: "n", updatedAt: "" }]),
  getNoteBlocks: vi.fn<[string], Promise<{ blocks: never[] }>>(async () => ({ blocks: [] })),
  createNote: vi.fn(),
}));
vi.mock("@/lib/api", async (original) => {
  const actual = await original<typeof import("@/lib/api")>();
  return { ...actual, api: { ...actual.api, ...mocks } };
});

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("双链继续打字后立刻回车，不会选中上一次搜到的笔记，也不会新建同名笔记", async () => {
  const show = (query: string) => act(async () => root.render(
    <NoteLinkMenu position={{ top: 0, left: 0 }} query={query} notebookId="n" onSelect={vi.fn()} onClose={vi.fn()} />,
  ));
  const wait = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 230)); });
  const enter = () => act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await show("周报");
  await wait();
  await show("会议");
  await enter();
  expect(mocks.getNoteBlocks).not.toHaveBeenCalled();
  await wait();
  await enter();
  expect(mocks.getNoteBlocks.mock.calls.map(([id]) => id)).toEqual(["会议"]);

  mocks.searchNotes.mockImplementation(async (query) => (query === "会议记录" ? [{ id: "已有", title: "会议记录", notebookId: "n", updatedAt: "" }] : []));
  await act(async () => root.render(null));
  await show("会议记z");
  await wait();
  await show("会议记录");
  await enter();
  expect(mocks.createNote).not.toHaveBeenCalled();
});
