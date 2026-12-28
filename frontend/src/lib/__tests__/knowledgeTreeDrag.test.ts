/** @vitest-environment jsdom */

import { describe, expect, it, vi } from "vitest";

import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import {
  buildKnowledgeTreeAncestorDropTargets,
  calculateKnowledgeTreeDragScrollVelocity,
  createKnowledgeTreeDragAutoScroller,
  planKnowledgeTreeCrossParentSiblingReorder,
  resolveKnowledgeTreeDropTarget,
} from "@/lib/knowledgeTreeDrag";

function makeNode(
  id: string,
  parentId: string | null,
  options: Partial<KnowledgeTreeNode> = {},
): KnowledgeTreeNode {
  const folder = options.nodeType === "folder" || (!options.nodeType && options.resourceType !== "note");
  return {
    id,
    userId: "owner",
    workspaceId: null,
    scopeKey: "personal:owner",
    parentId,
    nodeType: folder ? "folder" : "note",
    resourceType: folder ? "notebook" : "note",
    resourceId: id,
    title: id,
    sortOrder: 0,
    isExpanded: 1,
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

describe("knowledgeTreeDrag", () => {
  describe("calculateKnowledgeTreeDragScrollVelocity", () => {
    const rect = { top: 100, bottom: 500, left: 0, right: 260 };

    it("scrolls upward near the top edge and accelerates closer to the boundary", () => {
      const gentle = calculateKnowledgeTreeDragScrollVelocity({
        pointerX: 120,
        pointerY: 140,
        containerRect: rect,
        scrollTop: 300,
        scrollHeight: 1200,
        clientHeight: 400,
      });
      const fast = calculateKnowledgeTreeDragScrollVelocity({
        pointerX: 120,
        pointerY: 102,
        containerRect: rect,
        scrollTop: 300,
        scrollHeight: 1200,
        clientHeight: 400,
      });

      expect(gentle.direction).toBe(-1);
      expect(fast.direction).toBe(-1);
      expect(fast.speedPxPerSec).toBeGreaterThan(gentle.speedPxPerSec);
    });

    it("scrolls downward near the bottom edge and stays idle in the middle dead zone", () => {
      const middle = calculateKnowledgeTreeDragScrollVelocity({
        pointerX: 120,
        pointerY: 300,
        containerRect: rect,
        scrollTop: 100,
        scrollHeight: 1200,
        clientHeight: 400,
      });
      const bottom = calculateKnowledgeTreeDragScrollVelocity({
        pointerX: 120,
        pointerY: 492,
        containerRect: rect,
        scrollTop: 100,
        scrollHeight: 1200,
        clientHeight: 400,
      });

      expect(middle.direction).toBe(0);
      expect(bottom.direction).toBe(1);
      expect(bottom.speedPxPerSec).toBeGreaterThan(500);
    });

    it("stops at scroll boundaries, outside horizontal bounds, or when paused", () => {
      expect(calculateKnowledgeTreeDragScrollVelocity({
        pointerX: 120,
        pointerY: 105,
        containerRect: rect,
        scrollTop: 0,
        scrollHeight: 1200,
        clientHeight: 400,
      }).direction).toBe(0);

      expect(calculateKnowledgeTreeDragScrollVelocity({
        pointerX: 120,
        pointerY: 495,
        containerRect: rect,
        scrollTop: 800,
        scrollHeight: 1200,
        clientHeight: 400,
      }).direction).toBe(0);

      expect(calculateKnowledgeTreeDragScrollVelocity({
        pointerX: 400,
        pointerY: 105,
        containerRect: rect,
        scrollTop: 200,
        scrollHeight: 1200,
        clientHeight: 400,
      }).direction).toBe(0);

      expect(calculateKnowledgeTreeDragScrollVelocity({
        pointerX: 120,
        pointerY: 105,
        containerRect: rect,
        scrollTop: 200,
        scrollHeight: 1200,
        clientHeight: 400,
        paused: true,
      }).direction).toBe(0);
    });
  });

  describe("createKnowledgeTreeDragAutoScroller", () => {
    it("advances scrollTop across frames, emits direction transitions once, and stops at bounds", () => {
      const container = document.createElement("div");
      container.getBoundingClientRect = () => new DOMRect(0, 100, 260, 400);
      Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
      Object.defineProperty(container, "scrollHeight", { value: 1000, configurable: true });
      container.scrollTop = 30;

      let time = 1000;
      const frames = new Map<number, FrameRequestCallback>();
      let nextFrameId = 1;
      const directions: number[] = [];

      const scroller = createKnowledgeTreeDragAutoScroller({
        getContainer: () => container,
        onDirectionChange: (dir) => directions.push(dir),
        now: () => time,
        requestFrame: (cb) => {
          const id = nextFrameId++;
          frames.set(id, cb);
          return id;
        },
        cancelFrame: (id) => {
          frames.delete(id);
        },
      });

      expect(scroller.updatePointer(100, 102)).toBe(-1);
      expect(directions).toEqual([-1]);

      // Run frames until top boundary is reached.
      for (let step = 0; step < 10 && frames.size > 0; step++) {
        time += 32;
        const [[id, cb]] = Array.from(frames.entries());
        frames.delete(id);
        cb(time);
      }

      expect(container.scrollTop).toBe(0);
      expect(scroller.getDirection()).toBe(0);
      expect(directions).toEqual([-1, 0]);
      expect(frames.size).toBe(0);
    });

    it("cancels pending frames on pause and stop", () => {
      const container = document.createElement("div");
      container.getBoundingClientRect = () => new DOMRect(0, 100, 260, 400);
      Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
      Object.defineProperty(container, "scrollHeight", { value: 1200, configurable: true });
      container.scrollTop = 200;

      const cancelFrame = vi.fn();
      const scroller = createKnowledgeTreeDragAutoScroller({
        getContainer: () => container,
        requestFrame: () => 42,
        cancelFrame,
      });

      scroller.updatePointer(100, 495);
      expect(scroller.getDirection()).toBe(1);
      scroller.pause();
      expect(cancelFrame).toHaveBeenCalledWith(42);
      expect(scroller.getDirection()).toBe(0);
      scroller.stop();
      expect(scroller.getDirection()).toBe(0);
    });
  });

  describe("buildKnowledgeTreeAncestorDropTargets", () => {
    it("returns root-to-grandparent targets excluding current parent", () => {
      const nodes = [
        makeNode("root-a", null),
        makeNode("sub-b", "root-a"),
        makeNode("sub-c", "sub-b"),
        makeNode("note-1", "sub-c", { nodeType: "note", resourceType: "note" }),
      ];

      const targets = buildKnowledgeTreeAncestorDropTargets(["note-1"], nodes, () => true);
      expect(targets.map((item) => item.parentId)).toEqual([null, "root-a", "sub-b"]);
      expect(targets[0].isRoot).toBe(true);
      expect(targets[2].isImmediateUpper).toBe(true);
    });

    it("omits personal root for shared subtrees while keeping shared upper ancestors", () => {
      const nodes = [
        makeNode("shared-root", null, { sharedRootId: "shared-root" }),
        makeNode("shared-sub", "shared-root", { sharedRootId: "shared-root" }),
        makeNode("shared-note", "shared-sub", { nodeType: "note", resourceType: "note", sharedRootId: "shared-root" }),
      ];

      const targets = buildKnowledgeTreeAncestorDropTargets(
        ["shared-note"],
        nodes,
        (_ids, parentId) => parentId !== null,
      );
      expect(targets.map((item) => item.parentId)).toEqual(["shared-root"]);
      expect(targets[0].isImmediateUpper).toBe(true);
    });

    it("returns only common ancestors when batch-dragging nodes from different depths", () => {
      const nodes = [
        makeNode("root-a", null),
        makeNode("sub-b", "root-a"),
        makeNode("sub-c", "sub-b"),
        makeNode("note-deep", "sub-c", { nodeType: "note", resourceType: "note" }),
        makeNode("note-mid", "sub-b", { nodeType: "note", resourceType: "note" }),
      ];

      const targets = buildKnowledgeTreeAncestorDropTargets(["note-deep", "note-mid"], nodes, () => true);
      expect(targets.map((item) => item.parentId)).toEqual([null, "root-a"]);
    });
  });

  describe("resolveKnowledgeTreeDropTarget", () => {
    const rootA = makeNode("root-a", null, { sortOrder: 0 });
    const rootB = makeNode("root-b", null, { sortOrder: 1 });
    const sub = makeNode("sub", "root-a", { sortOrder: 0 });
    const upperNote = makeNode("upper-note", "root-a", { nodeType: "note", resourceType: "note", sortOrder: 1 });
    const deepNote = makeNode("deep-note", "sub", { nodeType: "note", resourceType: "note", sortOrder: 0 });
    const allNodes = [rootA, rootB, sub, upperNote, deepNote];
    const nodesById = new Map(allNodes.map((item) => [item.id, item]));

    const baseHandlers = {
      nodesById,
      rowTop: 100,
      rowHeight: 40,
      isFiltered: false,
      sortMode: "manual" as const,
      canMoveIntoTarget: (ids: string[], target: KnowledgeTreeNode) => (
        ids.every((id) => {
          const source = nodesById.get(id);
          return Boolean(source && source.id !== target.id && (source.parentId ?? null) !== target.id);
        })
      ),
      canMoveToParent: (ids: string[], parentId: string | null) => (
        ids.every((id) => {
          const source = nodesById.get(id);
          return Boolean(source && source.id !== parentId && (source.parentId ?? null) !== parentId);
        })
      ),
      canReorderWithTarget: (sourceId: string, target: KnowledgeTreeNode) => {
        const source = nodesById.get(sourceId);
        return Boolean(
          source
          && source.id !== target.id
          && (source.parentId ?? null) === (target.parentId ?? null)
          && source.nodeType === target.nodeType,
        );
      },
    };

    it("falls back to inside across full row height when dragging a note onto a sibling folder", () => {
      const resolved = resolveKnowledgeTreeDropTarget({
        ...baseHandlers,
        sourceIds: ["upper-note"],
        target: sub,
        pointerY: 103, // top 7.5%
        isTargetExpanded: true,
      });
      expect(resolved).toEqual({
        nodeId: "sub",
        placement: "inside",
        intent: "move-into",
        destinationParentId: "sub",
      });
    });

    it("allows pulling a child note above its own parent folder into the upper folder", () => {
      const top = resolveKnowledgeTreeDropTarget({
        ...baseHandlers,
        sourceIds: ["deep-note"],
        target: sub,
        pointerY: 105, // top 12.5%
        isTargetExpanded: true,
      });
      const middle = resolveKnowledgeTreeDropTarget({
        ...baseHandlers,
        sourceIds: ["deep-note"],
        target: sub,
        pointerY: 120,
        isTargetExpanded: true,
      });

      expect(top).toEqual({
        nodeId: "sub",
        placement: "before",
        intent: "move-sibling",
        destinationParentId: "root-a",
      });
      expect(middle).toBeNull();
    });

    it("treats the bottom area of an expanded upper folder as inside instead of rejecting", () => {
      const resolved = resolveKnowledgeTreeDropTarget({
        ...baseHandlers,
        sourceIds: ["deep-note"],
        target: rootA,
        pointerY: 136, // bottom 10%
        isTargetExpanded: true,
      });
      expect(resolved).toEqual({
        nodeId: "root-a",
        placement: "inside",
        intent: "move-into",
        destinationParentId: "root-a",
      });
    });

    it("allows dropping a nested note before/after an upper-level document to move into its folder", () => {
      const beforeUpper = resolveKnowledgeTreeDropTarget({
        ...baseHandlers,
        sourceIds: ["deep-note"],
        target: upperNote,
        pointerY: 106,
        isTargetExpanded: false,
      });
      const afterUpper = resolveKnowledgeTreeDropTarget({
        ...baseHandlers,
        sourceIds: ["deep-note"],
        target: upperNote,
        pointerY: 135,
        isTargetExpanded: false,
      });
      const insideUpper = resolveKnowledgeTreeDropTarget({
        ...baseHandlers,
        sourceIds: ["deep-note"],
        target: upperNote,
        pointerY: 120,
        isTargetExpanded: false,
      });

      expect(beforeUpper).toEqual({
        nodeId: "upper-note",
        placement: "before",
        intent: "move-sibling",
        destinationParentId: "root-a",
      });
      expect(afterUpper).toEqual({
        nodeId: "upper-note",
        placement: "after",
        intent: "move-sibling",
        destinationParentId: "root-a",
      });
      expect(insideUpper).toEqual({
        nodeId: "upper-note",
        placement: "inside",
        intent: "move-into",
        destinationParentId: "upper-note",
      });
    });
  });

  describe("planKnowledgeTreeCrossParentSiblingReorder", () => {
    it("plans exact sibling sortOrder when moving a note before a note in an upper folder", () => {
      const nodes = [
        makeNode("root-a", null, { sortOrder: 0 }),
        makeNode("sub", "root-a", { sortOrder: 0 }),
        makeNode("upper-a", "root-a", { nodeType: "note", resourceType: "note", sortOrder: 1 }),
        makeNode("upper-b", "root-a", { nodeType: "note", resourceType: "note", sortOrder: 2 }),
        makeNode("deep", "sub", { nodeType: "note", resourceType: "note", sortOrder: 0 }),
      ];

      const plan = planKnowledgeTreeCrossParentSiblingReorder(nodes, "deep", "upper-a", "before");
      expect(plan).not.toBeNull();
      const ordered = plan!.nodes
        .filter((item) => item.parentId === "root-a" && item.nodeType === "note")
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((item) => item.id);
      expect(ordered).toEqual(["deep", "upper-a", "upper-b"]);
    });

    it("returns null when moving a note relative to a folder (different priority groups)", () => {
      const nodes = [
        makeNode("root-a", null, { sortOrder: 0 }),
        makeNode("sub", "root-a", { sortOrder: 0 }),
        makeNode("deep", "sub", { nodeType: "note", resourceType: "note", sortOrder: 0 }),
      ];

      expect(planKnowledgeTreeCrossParentSiblingReorder(nodes, "deep", "sub", "before")).toBeNull();
    });
  });
});
