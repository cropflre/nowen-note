import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import {
  compareKnowledgeTreePinnedPriority,
  planKnowledgeTreeSiblingReorder,
  resolveKnowledgeTreeDropPlacement,
  type KnowledgeTreeDropPlacement,
  type KnowledgeTreeSiblingDropPlacement,
  type KnowledgeTreeSiblingReorderPlan,
  type KnowledgeTreeSortMode,
} from "@/lib/knowledgeTreeSort";

export const KNOWLEDGE_TREE_DRAG_SCROLL_DEFAULTS = {
  edgeZonePx: 48,
  minSpeedPxPerSec: 180,
  maxSpeedPxPerSec: 920,
  horizontalSlackPx: 28,
  topSlackPx: 24,
  bottomSlackPx: 8,
} as const;

export const KNOWLEDGE_TREE_HOVER_EXPAND_DELAY_MS = 550;

export type KnowledgeTreeDragScrollDirection = -1 | 0 | 1;

export interface KnowledgeTreeDragScrollInput {
  pointerX: number;
  pointerY: number;
  containerRect: Pick<DOMRect, "top" | "bottom" | "left" | "right">;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  edgeZonePx?: number;
  minSpeedPxPerSec?: number;
  maxSpeedPxPerSec?: number;
  horizontalSlackPx?: number;
  topSlackPx?: number;
  bottomSlackPx?: number;
  paused?: boolean;
}

export interface KnowledgeTreeDragScrollVelocity {
  direction: KnowledgeTreeDragScrollDirection;
  speedPxPerSec: number;
  intensity: number;
}

const ZERO_SCROLL_VELOCITY: KnowledgeTreeDragScrollVelocity = {
  direction: 0,
  speedPxPerSec: 0,
  intensity: 0,
};

export function calculateKnowledgeTreeDragScrollVelocity({
  pointerX,
  pointerY,
  containerRect,
  scrollTop,
  scrollHeight,
  clientHeight,
  edgeZonePx = KNOWLEDGE_TREE_DRAG_SCROLL_DEFAULTS.edgeZonePx,
  minSpeedPxPerSec = KNOWLEDGE_TREE_DRAG_SCROLL_DEFAULTS.minSpeedPxPerSec,
  maxSpeedPxPerSec = KNOWLEDGE_TREE_DRAG_SCROLL_DEFAULTS.maxSpeedPxPerSec,
  horizontalSlackPx = KNOWLEDGE_TREE_DRAG_SCROLL_DEFAULTS.horizontalSlackPx,
  topSlackPx = KNOWLEDGE_TREE_DRAG_SCROLL_DEFAULTS.topSlackPx,
  bottomSlackPx = KNOWLEDGE_TREE_DRAG_SCROLL_DEFAULTS.bottomSlackPx,
  paused = false,
}: KnowledgeTreeDragScrollInput): KnowledgeTreeDragScrollVelocity {
  if (paused) return ZERO_SCROLL_VELOCITY;

  const containerHeight = containerRect.bottom - containerRect.top;
  if (!Number.isFinite(containerHeight) || containerHeight <= 0) return ZERO_SCROLL_VELOCITY;

  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  if (maxScrollTop <= 1) return ZERO_SCROLL_VELOCITY;

  if (
    pointerX < containerRect.left - horizontalSlackPx
    || pointerX > containerRect.right + horizontalSlackPx
  ) {
    return ZERO_SCROLL_VELOCITY;
  }

  const zone = Math.min(edgeZonePx, Math.floor(containerHeight * 0.28));
  if (zone <= 0) return ZERO_SCROLL_VELOCITY;

  if (
    scrollTop > 0.5
    && pointerY >= containerRect.top - topSlackPx
    && pointerY < containerRect.top + zone
  ) {
    const raw = (containerRect.top + zone - pointerY) / zone;
    const intensity = Math.min(1, Math.max(0.05, raw));
    const speedPxPerSec = minSpeedPxPerSec + (maxSpeedPxPerSec - minSpeedPxPerSec) * intensity * intensity;
    return { direction: -1, speedPxPerSec, intensity };
  }

  if (
    scrollTop < maxScrollTop - 0.5
    && pointerY > containerRect.bottom - zone
    && pointerY <= containerRect.bottom + bottomSlackPx
  ) {
    const raw = (pointerY - (containerRect.bottom - zone)) / zone;
    const intensity = Math.min(1, Math.max(0.05, raw));
    const speedPxPerSec = minSpeedPxPerSec + (maxSpeedPxPerSec - minSpeedPxPerSec) * intensity * intensity;
    return { direction: 1, speedPxPerSec, intensity };
  }

  return ZERO_SCROLL_VELOCITY;
}

export interface KnowledgeTreeDragAutoScrollerOptions {
  getContainer: () => HTMLElement | null;
  onDirectionChange?: (direction: KnowledgeTreeDragScrollDirection) => void;
  now?: () => number;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
}

export interface KnowledgeTreeDragAutoScroller {
  updatePointer: (clientX: number, clientY: number) => KnowledgeTreeDragScrollDirection;
  pause: () => void;
  stop: () => void;
  getDirection: () => KnowledgeTreeDragScrollDirection;
}

export function createKnowledgeTreeDragAutoScroller({
  getContainer,
  onDirectionChange,
  now = () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  requestFrame = (cb) => window.requestAnimationFrame(cb),
  cancelFrame = (id) => window.cancelAnimationFrame(id),
}: KnowledgeTreeDragAutoScrollerOptions): KnowledgeTreeDragAutoScroller {
  let frameId: number | null = null;
  let lastTimestamp: number | null = null;
  let pointer: { x: number; y: number } | null = null;
  let paused = false;
  let direction: KnowledgeTreeDragScrollDirection = 0;

  const setDirection = (next: KnowledgeTreeDragScrollDirection) => {
    if (direction === next) return;
    direction = next;
    onDirectionChange?.(next);
  };

  const cancelLoop = () => {
    if (frameId !== null) {
      cancelFrame(frameId);
      frameId = null;
    }
    lastTimestamp = null;
  };

  const evaluate = (): KnowledgeTreeDragScrollVelocity => {
    if (!pointer || paused) return ZERO_SCROLL_VELOCITY;
    const container = getContainer();
    if (!container) return ZERO_SCROLL_VELOCITY;
    return calculateKnowledgeTreeDragScrollVelocity({
      pointerX: pointer.x,
      pointerY: pointer.y,
      containerRect: container.getBoundingClientRect(),
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
      paused,
    });
  };

  const tick: FrameRequestCallback = (timestamp) => {
    frameId = null;
    const container = getContainer();
    const velocity = evaluate();
    if (!container || velocity.direction === 0) {
      lastTimestamp = null;
      setDirection(0);
      return;
    }

    const currentTime = Number.isFinite(timestamp) && timestamp > 0 ? timestamp : now();
    const dtMs = lastTimestamp === null ? 16 : Math.min(50, Math.max(0, currentTime - lastTimestamp));
    lastTimestamp = currentTime;

    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const delta = velocity.direction * (velocity.speedPxPerSec * dtMs) / 1000;
    const nextScrollTop = Math.min(maxScrollTop, Math.max(0, container.scrollTop + delta));

    if (Math.abs(nextScrollTop - container.scrollTop) < 0.01) {
      lastTimestamp = null;
      setDirection(0);
      return;
    }

    container.scrollTop = nextScrollTop;
    const after = evaluate();
    setDirection(after.direction);
    if (after.direction !== 0) {
      frameId = requestFrame(tick);
    } else {
      lastTimestamp = null;
    }
  };

  const ensureLoop = () => {
    const velocity = evaluate();
    setDirection(velocity.direction);
    if (velocity.direction === 0) {
      cancelLoop();
      return velocity.direction;
    }
    if (frameId === null) {
      lastTimestamp = now();
      frameId = requestFrame(tick);
    }
    return velocity.direction;
  };

  return {
    updatePointer(clientX, clientY) {
      paused = false;
      pointer = { x: clientX, y: clientY };
      return ensureLoop();
    },
    pause() {
      paused = true;
      cancelLoop();
      setDirection(0);
    },
    stop() {
      paused = false;
      pointer = null;
      cancelLoop();
      setDirection(0);
    },
    getDirection() {
      return direction;
    },
  };
}

export type KnowledgeTreeDropIntent = "move-into" | "move-sibling" | "reorder";

export interface KnowledgeTreeResolvedDrop {
  nodeId: string;
  placement: KnowledgeTreeDropPlacement;
  intent: KnowledgeTreeDropIntent;
  destinationParentId: string | null;
}

export interface ResolveKnowledgeTreeDropTargetInput {
  sourceIds: string[];
  target: KnowledgeTreeNode;
  nodesById: ReadonlyMap<string, KnowledgeTreeNode>;
  pointerY: number;
  rowTop: number;
  rowHeight: number;
  isFiltered: boolean;
  sortMode: KnowledgeTreeSortMode;
  isTargetExpanded: boolean;
  canMoveIntoTarget: (sourceIds: string[], target: KnowledgeTreeNode) => boolean;
  canMoveToParent: (sourceIds: string[], parentId: string | null, target: KnowledgeTreeNode) => boolean;
  canReorderWithTarget: (sourceId: string, target: KnowledgeTreeNode) => boolean;
}

export function resolveKnowledgeTreeDropTarget({
  sourceIds,
  target,
  nodesById,
  pointerY,
  rowTop,
  rowHeight,
  isFiltered,
  sortMode,
  isTargetExpanded,
  canMoveIntoTarget,
  canMoveToParent,
  canReorderWithTarget,
}: ResolveKnowledgeTreeDropTargetInput): KnowledgeTreeResolvedDrop | null {
  if (sourceIds.length === 0) return null;

  if (sourceIds.length > 1) {
    if (!canMoveIntoTarget(sourceIds, target)) return null;
    return {
      nodeId: target.id,
      placement: "inside",
      intent: "move-into",
      destinationParentId: target.id,
    };
  }

  const sourceId = sourceIds[0];
  const source = nodesById.get(sourceId);
  if (!source || source.id === target.id) return null;

  const canMoveInside = canMoveIntoTarget(sourceIds, target);
  if (isFiltered || sortMode !== "manual") {
    return canMoveInside
      ? {
        nodeId: target.id,
        placement: "inside",
        intent: "move-into",
        destinationParentId: target.id,
      }
      : null;
  }

  const sameParent = (source.parentId ?? null) === (target.parentId ?? null);
  const ratio = Number.isFinite(rowHeight) && rowHeight > 0
    ? (pointerY - rowTop) / rowHeight
    : 0.5;

  if (sameParent) {
    const basePlacement = resolveKnowledgeTreeDropPlacement(pointerY, rowTop, rowHeight);
    if (basePlacement === "before" || basePlacement === "after") {
      if (canReorderWithTarget(sourceId, target)) {
        return {
          nodeId: target.id,
          placement: basePlacement,
          intent: "reorder",
          destinationParentId: target.parentId ?? null,
        };
      }
      // Sibling of a different priority group (e.g. note dragged onto sibling folder):
      // accept dropping into the folder across its full row height instead of rejecting edges.
      if (canMoveInside) {
        return {
          nodeId: target.id,
          placement: "inside",
          intent: "move-into",
          destinationParentId: target.id,
        };
      }
      return null;
    }
    return canMoveInside
      ? {
        nodeId: target.id,
        placement: "inside",
        intent: "move-into",
        destinationParentId: target.id,
      }
      : null;
  }

  const targetParentId = target.parentId ?? null;
  const canMoveAsSibling = canMoveToParent(sourceIds, targetParentId, target);

  if (target.nodeType === "folder") {
    if (canMoveInside) {
      if (ratio < 0.22 && canMoveAsSibling) {
        return {
          nodeId: target.id,
          placement: "before",
          intent: "move-sibling",
          destinationParentId: targetParentId,
        };
      }
      if (ratio > 0.78 && !isTargetExpanded && canMoveAsSibling) {
        return {
          nodeId: target.id,
          placement: "after",
          intent: "move-sibling",
          destinationParentId: targetParentId,
        };
      }
      return {
        nodeId: target.id,
        placement: "inside",
        intent: "move-into",
        destinationParentId: target.id,
      };
    }

    // Target folder cannot be entered (for example, it is the source's own current parent):
    // allow pulling the item above/below it to move up into the folder's parent level.
    if (ratio < 0.28 && canMoveAsSibling) {
      return {
        nodeId: target.id,
        placement: "before",
        intent: "move-sibling",
        destinationParentId: targetParentId,
      };
    }
    if (ratio > 0.72 && !isTargetExpanded && canMoveAsSibling) {
      return {
        nodeId: target.id,
        placement: "after",
        intent: "move-sibling",
        destinationParentId: targetParentId,
      };
    }
    return null;
  }

  if (ratio < 0.3) {
    if (canMoveAsSibling) {
      return {
        nodeId: target.id,
        placement: "before",
        intent: "move-sibling",
        destinationParentId: targetParentId,
      };
    }
    if (canMoveInside) {
      return {
        nodeId: target.id,
        placement: "inside",
        intent: "move-into",
        destinationParentId: target.id,
      };
    }
    return null;
  }

  if (ratio > 0.7 && !isTargetExpanded) {
    if (canMoveAsSibling) {
      return {
        nodeId: target.id,
        placement: "after",
        intent: "move-sibling",
        destinationParentId: targetParentId,
      };
    }
    if (canMoveInside) {
      return {
        nodeId: target.id,
        placement: "inside",
        intent: "move-into",
        destinationParentId: target.id,
      };
    }
    return null;
  }

  return canMoveInside
    ? {
      nodeId: target.id,
      placement: "inside",
      intent: "move-into",
      destinationParentId: target.id,
    }
    : null;
}

export interface KnowledgeTreeAncestorDropTarget {
  parentId: string | null;
  node: KnowledgeTreeNode | null;
  isRoot: boolean;
  isImmediateUpper: boolean;
}

/**
 * Builds upper-level ancestor drop targets (root -> ... -> parent-of-parent)
 * for the active dragged node(s), excluding their current parent.
 */
export function buildKnowledgeTreeAncestorDropTargets(
  sourceIds: string[],
  nodes: KnowledgeTreeNode[],
  canMoveToParent: (sourceIds: string[], parentId: string | null) => boolean,
): KnowledgeTreeAncestorDropTarget[] {
  if (sourceIds.length === 0) return [];
  const byId = new Map(nodes.map((node) => [node.id, node]));

  const ancestorChains: Array<Array<string | null>> = [];
  for (const sourceId of sourceIds) {
    const source = byId.get(sourceId);
    if (!source || source.parentId === null) return [];

    const chainBottomUp: Array<string | null> = [];
    const visited = new Set<string>([source.id]);
    let currentParentId: string | null = source.parentId;
    while (currentParentId && !visited.has(currentParentId)) {
      visited.add(currentParentId);
      const currentParent = byId.get(currentParentId);
      const nextParentId: string | null = currentParent?.parentId ?? null;
      chainBottomUp.push(nextParentId);
      if (nextParentId === null) break;
      currentParentId = nextParentId;
    }
    ancestorChains.push(chainBottomUp.reverse());
  }

  const [firstChain, ...restChains] = ancestorChains;
  const restSets = restChains.map((chain) => new Set(chain));
  const commonTopDown = firstChain.filter((parentId) => (
    restSets.every((set) => set.has(parentId))
    && canMoveToParent(sourceIds, parentId)
  ));

  return commonTopDown.map((parentId, index) => ({
    parentId,
    node: parentId ? byId.get(parentId) ?? null : null,
    isRoot: parentId === null,
    isImmediateUpper: index === commonTopDown.length - 1,
  }));
}

/**
 * Plans the manual sibling sort order inside target.parentId right after
 * moving sourceId from another parent to before/after targetId.
 */
export function planKnowledgeTreeCrossParentSiblingReorder(
  nodes: KnowledgeTreeNode[],
  sourceId: string,
  targetId: string,
  placement: KnowledgeTreeSiblingDropPlacement,
): KnowledgeTreeSiblingReorderPlan | null {
  const source = nodes.find((node) => node.id === sourceId);
  const target = nodes.find((node) => node.id === targetId);
  if (!source || !target) return null;
  if (compareKnowledgeTreePinnedPriority(source, target) !== 0) return null;

  const targetParentId = target.parentId ?? null;
  const simulated = nodes.map((node) => (
    node.id === sourceId
      ? { ...node, parentId: targetParentId }
      : node
  ));
  return planKnowledgeTreeSiblingReorder(simulated, sourceId, targetId, placement);
}

// Lightweight cross-panel drag bridge so dragging a note from NoteList (3-column mode)
// lets KnowledgeTreePanel know which note is being dragged during dragover.
let activeExternalNoteDragId: string | null = null;
const externalNoteDragListeners = new Set<() => void>();

export function setActiveExternalNoteDrag(noteId: string | null): void {
  if (activeExternalNoteDragId === noteId) return;
  activeExternalNoteDragId = noteId;
  externalNoteDragListeners.forEach((listener) => listener());
}

export function getActiveExternalNoteDrag(): string | null {
  return activeExternalNoteDragId;
}

export function subscribeActiveExternalNoteDrag(listener: () => void): () => void {
  externalNoteDragListeners.add(listener);
  return () => {
    externalNoteDragListeners.delete(listener);
  };
}
