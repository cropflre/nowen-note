import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { KNOWLEDGE_TREE_CHANGED_EVENT, useKnowledgeTreeReload } from "@/hooks/useKnowledgeTreeReload";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const treeNode = (id: string, title: string) => ({ id, title, sortOrder: 0, parentId: null, nodeType: "note" });
let owned: { nodes?: unknown[]; stamp: string; unchanged?: boolean };
let root: Root;
let seen: KnowledgeTreeNode[][];
let setNodes: ReturnType<typeof useKnowledgeTreeReload>["setNodes"];

function Tree() {
  const tree = useKnowledgeTreeReload("list", true);
  if (seen.at(-1) !== tree.nodes) seen.push(tree.nodes);
  setNodes = tree.setNodes;
  return null;
}
const refresh = () => act(async () => { window.dispatchEvent(new Event(KNOWLEDGE_TREE_CHANGED_EVENT)); });

beforeEach(async () => {
  localStorage.clear();
  seen = [];
  owned = { nodes: [treeNode("note:1", "一")], stamp: "s1" };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => new Response(JSON.stringify(
    String(url).includes("/shared-with-me") ? { nodes: [], stamp: "shared" } : owned,
  ), { status: 200 }));
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Tree />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

it("同步完成但目录没变时，目录树沿用同一份节点", async () => {
  expect(seen.at(-1)?.map((node) => node.title)).toEqual(["一"]);
  const loaded = seen.length;
  vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(JSON.stringify({ unchanged: true, stamp: "s1" }), { status: 200 }));
  await refresh();
  await refresh();
  expect(globalThis.fetch).toHaveBeenCalledTimes(6);
  expect(seen).toHaveLength(loaded);
});

it("本地先改了显示、服务器却没有保存成功时，刷新会恢复成服务器的内容", async () => {
  await act(async () => setNodes((nodes) => nodes.map((node) => ({ ...node, title: "没保存成功的标题" }))));
  owned = { unchanged: true, stamp: "s1" };
  await refresh();
  expect(seen.at(-1)?.map((node) => node.title)).toEqual(["一"]);
  owned = { nodes: [treeNode("note:1", "新标题")], stamp: "s2" };
  await refresh();
  expect(seen.at(-1)?.map((node) => node.title)).toEqual(["新标题"]);
});
