/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  KNOWLEDGE_TREE_SORT_CHANGED_EVENT,
  applyKnowledgeTreeSort,
  compareKnowledgeTreePinnedPriority,
  loadKnowledgeTreeSortMode,
  planKnowledgeTreeSiblingReorder,
  resolveKnowledgeTreeActiveDropPlacement,
  resolveKnowledgeTreeDropPlacement,
  saveKnowledgeTreeSortMode,
  sortKnowledgeTreeMoveTargets,
} from "@/lib/knowledgeTreeSort";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";

function node(
  id: string,
  title: string,
  sortOrder: number,
  options: Partial<KnowledgeTreeNode> = {},
): KnowledgeTreeNode {
  return {
    id,
    userId: "u1",
    workspaceId: null,
    scopeKey: "personal:u1",
    parentId: null,
    nodeType: "folder",
    resourceType: "notebook",
    resourceId: id,
    title,
    sortOrder,
    isExpanded: 0,
    isDeleted: 0,
    childCount: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    access: {
      nodeId: id,
      rolePreset: "admin",
      source: "owner",
      sourceNodeId: id,
      capabilities: {
        canView: true,
        canComment: true,
        canCreate: true,
        canEdit: true,
        canDelete: true,
        canMove: true,
        canDownload: true,
        canReshare: true,
        canManageMembers: true,
      },
    },
    ...options,
  };
}

function orderedTitles(nodes: KnowledgeTreeNode[], parentId: string | null): string[] {
  return nodes
    .filter((item) => item.parentId === parentId)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((item) => item.title);
}

describe("knowledgeTreeSort", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps persisted manual order as the default", () => {
    const nodes = [node("b", "Beta", 0), node("a", "Alpha", 1)];
    expect(applyKnowledgeTreeSort(nodes)).toBe(nodes);
    expect(orderedTitles(nodes, null)).toEqual(["Beta", "Alpha"]);
  });

  it("reorders manual-sort siblings without changing their parent", () => {
    const nodes = [node("a", "A", 0), node("b", "B", 1), node("c", "C", 2)];
    const plan = planKnowledgeTreeSiblingReorder(nodes, "c", "a", "before");

    expect(plan).not.toBeNull();
    expect(orderedTitles(plan!.nodes, null)).toEqual(["C", "A", "B"]);
    expect(plan!.nodes.every((item) => item.parentId === null)).toBe(true);
  });

  it("reorders mind maps and notes together as one manual sibling list", () => {
    const nodes = [
      node("rich", "Rich text", 0, { nodeType: "note", resourceType: "note", contentFormat: "tiptap-json" }),
      node("markdown", "Markdown", 1, { nodeType: "markdown", resourceType: "note", contentFormat: "markdown" }),
      node("mindmap", "Mind map", 2, { nodeType: "mindmap", resourceType: "mindmap", resourceId: "map-1" }),
    ];

    const plan = planKnowledgeTreeSiblingReorder(nodes, "mindmap", "rich", "before");

    expect(plan).not.toBeNull();
    expect(plan!.nodes
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => item.id))
      .toEqual(["mindmap", "rich", "markdown"]);
    expect(plan!.nodes.find((item) => item.id === "mindmap")?.resourceType).toBe("mindmap");
    expect(plan!.nodes.every((item) => item.parentId === null)).toBe(true);
  });

  it("rejects drag reorder across hierarchy levels", () => {
    const nodes = [
      node("root", "Root", 0),
      node("child", "Child", 0, { parentId: "root" }),
    ];

    expect(planKnowledgeTreeSiblingReorder(nodes, "child", "root", "before")).toBeNull();
  });

  it("matches rendered manual order when initial sortOrders are all zero", () => {
    // 输入数组顺序与渲染顺序（文件夹 → 置顶 → 普通，同组按标题）不同
    const nodes = [
      node("n-c", "C 笔记", 0, { nodeType: "note", resourceType: "note", isPinned: 0 }),
      node("n-p", "Z 置顶", 0, { nodeType: "note", resourceType: "note", isPinned: 1 }),
      node("n-a", "A 笔记", 0, { nodeType: "note", resourceType: "note", isPinned: 0 }),
      node("n-b", "B 笔记", 0, { nodeType: "note", resourceType: "note", isPinned: 0 }),
    ];

    // 界面上看到的是 [Z 置顶, A 笔记, B 笔记, C 笔记]，把 C 拖到 A 之前
    const plan = planKnowledgeTreeSiblingReorder(nodes, "n-c", "n-a", "before");
    expect(plan).not.toBeNull();
    expect(orderedTitles(plan!.nodes, null)).toEqual(["Z 置顶", "C 笔记", "A 笔记", "B 笔记"]);
  });

  it("splits a tree row into before, inside, and after drop zones", () => {
    expect(resolveKnowledgeTreeDropPlacement(104, 100, 40)).toBe("before");
    expect(resolveKnowledgeTreeDropPlacement(120, 100, 40)).toBe("inside");
    expect(resolveKnowledgeTreeDropPlacement(136, 100, 40)).toBe("after");
  });

  it("forces inside placement while filtered or in non-manual sort modes", () => {
    expect(resolveKnowledgeTreeActiveDropPlacement(104, 100, 40, { isFiltered: true, sortMode: "manual" })).toBe("inside");
    expect(resolveKnowledgeTreeActiveDropPlacement(136, 100, 40, { isFiltered: true, sortMode: "manual" })).toBe("inside");
    expect(resolveKnowledgeTreeActiveDropPlacement(104, 100, 40, { isFiltered: false, sortMode: "title-asc" })).toBe("inside");
    expect(resolveKnowledgeTreeActiveDropPlacement(104, 100, 40, { isFiltered: false, sortMode: "manual" })).toBe("before");
    expect(resolveKnowledgeTreeActiveDropPlacement(136, 100, 40, { isFiltered: false, sortMode: "manual" })).toBe("after");
  });

  it("sorts move targets with root folders first, newly created subfolders next, and documents last in manual mode", () => {
    const rootA = node("a01", "A01-包工包料", 0, { createdAt: "2025-01-01T00:00:00.000Z" });
    const rootB = node("a02", "A02-来料加工", 1, { createdAt: "2025-01-02T00:00:00.000Z" });
    const oldNote = node("old-note", "旧文档", 0, {
      parentId: "a02",
      nodeType: "note",
      resourceType: "note",
      createdAt: "2025-02-01T00:00:00.000Z",
    });
    const olderSubFolder = node("sub-old", "驰铭-旧型号", 0, {
      parentId: "a02",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const newestSubFolder = node("sub-new", "驰铭-13012510-新建", 1, {
      parentId: "a02",
      createdAt: "2026-11-24T00:00:00.000Z",
    });

    const all = [oldNote, rootB, olderSubFolder, rootA, newestSubFolder];
    expect(sortKnowledgeTreeMoveTargets(all, "manual", all).map((item) => item.id)).toEqual([
      "a01",
      "a02",
      "sub-new",
      "sub-old",
      "old-note",
    ]);
  });

  it("updates move target order when tree sort mode changes while keeping folders ahead of documents", () => {
    const folderA = node("fa", "A-Folder", 1, {
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });
    const folderZ = node("fz", "Z-Folder", 0, {
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
    const docA = node("da", "000-Doc", 0, {
      nodeType: "note",
      resourceType: "note",
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    });
    const all = [docA, folderZ, folderA];

    expect(sortKnowledgeTreeMoveTargets(all, "title-asc", all).map((item) => item.id)).toEqual(["fa", "fz", "da"]);
    expect(sortKnowledgeTreeMoveTargets(all, "title-desc", all).map((item) => item.id)).toEqual(["fz", "fa", "da"]);
    expect(sortKnowledgeTreeMoveTargets(all, "created-desc", all).map((item) => item.id)).toEqual(["fz", "fa", "da"]);
    expect(sortKnowledgeTreeMoveTargets(all, "updated-desc", all).map((item) => item.id)).toEqual(["fa", "fz", "da"]);
  });

  it("sorts every sibling group by title without flattening hierarchy", () => {
    const nodes = [
      node("root-b", "Beta", 0),
      node("root-a", "Alpha", 1),
      node("child-z", "Zulu", 0, { parentId: "root-a" }),
      node("child-a", "Able", 1, { parentId: "root-a" }),
    ];
    const sorted = applyKnowledgeTreeSort(nodes, "title-asc");

    expect(orderedTitles(sorted, null)).toEqual(["Alpha", "Beta"]);
    expect(orderedTitles(sorted, "root-a")).toEqual(["Able", "Zulu"]);
    expect(sorted.find((item) => item.id === "child-a")?.parentId).toBe("root-a");
  });

  it("supports recent update and recent creation ordering", () => {
    const older = node("older", "Older", 0, {
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });
    const newer = node("newer", "Newer", 1, {
      createdAt: "2026-04-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
    });

    expect(orderedTitles(applyKnowledgeTreeSort([older, newer], "updated-desc"), null))
      .toEqual(["Older", "Newer"]);
    expect(orderedTitles(applyKnowledgeTreeSort([older, newer], "created-desc"), null))
      .toEqual(["Newer", "Older"]);
  });

  it("keeps folders first and pinned documents ahead of regular documents", () => {
    const folder = node("folder", "Folder", 2);
    const pinned = node("pinned", "Pinned", 3, { nodeType: "note", resourceType: "note", isPinned: 1 });
    const regular = node("regular", "Regular", 0, { nodeType: "note", resourceType: "note" });

    expect([regular, pinned, folder].sort(compareKnowledgeTreePinnedPriority).map((item) => item.id))
      .toEqual(["folder", "pinned", "regular"]);
  });

  it("persists the selected mode and broadcasts both UI and tree refresh events", () => {
    const sortListener = vi.fn();
    const treeListener = vi.fn();
    window.addEventListener(KNOWLEDGE_TREE_SORT_CHANGED_EVENT, sortListener);
    window.addEventListener("nowen:knowledge-tree-changed", treeListener);

    saveKnowledgeTreeSortMode("title-desc");

    expect(loadKnowledgeTreeSortMode()).toBe("title-desc");
    expect(sortListener).toHaveBeenCalledTimes(1);
    expect(treeListener).toHaveBeenCalledTimes(1);

    window.removeEventListener(KNOWLEDGE_TREE_SORT_CHANGED_EVENT, sortListener);
    window.removeEventListener("nowen:knowledge-tree-changed", treeListener);
  });
});
