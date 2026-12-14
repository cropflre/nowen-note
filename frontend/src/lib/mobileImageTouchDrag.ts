import { Fragment, Slice } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { dropPoint } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";

export interface ImageDropResolution {
  pos: number;
  isNoOp: boolean;
}

const LONG_PRESS_DELAY_MS = 280;
const CANCEL_MOVE_TOLERANCE_PX = 10;
const AUTO_SCROLL_EDGE_PX = 64;
const AUTO_SCROLL_MAX_STEP_PX = 14;
const GHOST_MAX_SIDE_PX = 132;
const GHOST_OFFSET_Y_PX = 24;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let current = element?.parentElement ?? null;
  while (current && current !== document.body && current !== document.documentElement) {
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY;
    if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay")
      && current.scrollHeight > current.clientHeight + 2) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

/**
 * Resolve a legal ProseMirror insertion position for moving an inline image node
 * from `sourcePos` to screen coordinates `(clientX, clientY)`.
 */
export function resolveImageDropPosition(
  view: EditorView,
  sourcePos: number,
  clientX: number,
  clientY: number,
): ImageDropResolution | null {
  const { state } = view;
  const sourceNode = state.doc.nodeAt(sourcePos);
  if (!sourceNode || sourceNode.type.name !== "image") return null;

  let hit = view.posAtCoords({ left: clientX, top: clientY });
  if (!hit) {
    const rect = view.dom.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const clampedX = clamp(clientX, rect.left + 8, Math.max(rect.left + 8, rect.right - 8));
      const clampedY = clamp(clientY, rect.top + 8, Math.max(rect.top + 8, rect.bottom - 8));
      hit = view.posAtCoords({ left: clampedX, top: clampedY });
    }
  }
  if (!hit) return null;

  const rawPos = clamp(hit.pos, 0, state.doc.content.size);
  const slice = new Slice(Fragment.from(sourceNode), 0, 0);
  let targetPos = dropPoint(state.doc, rawPos, slice);
  if (targetPos == null) {
    try {
      targetPos = TextSelection.near(state.doc.resolve(rawPos)).from;
    } catch {
      return null;
    }
  }

  const sourceEnd = sourcePos + sourceNode.nodeSize;
  const isNoOp = targetPos >= sourcePos && targetPos <= sourceEnd;
  return { pos: targetPos, isNoOp };
}

/**
 * Atomically move an existing image node from `sourcePos` to `targetPos`,
 * preserving all node attributes (width/height/rotation/flipX/border) and
 * supporting single-step Undo.
 */
export function moveImageNode(
  view: EditorView,
  sourcePos: number,
  targetPos: number,
): boolean {
  const { state } = view;
  const node = state.doc.nodeAt(sourcePos);
  if (!node || node.type.name !== "image") return false;

  const sourceEnd = sourcePos + node.nodeSize;
  if (targetPos >= sourcePos && targetPos <= sourceEnd) return false;

  const clampedTarget = clamp(targetPos, 0, state.doc.content.size);
  const slice = new Slice(Fragment.from(node), 0, 0);
  let insertPos = dropPoint(state.doc, clampedTarget, slice);
  if (insertPos == null) {
    try {
      insertPos = TextSelection.near(state.doc.resolve(clampedTarget)).from;
    } catch {
      return false;
    }
  }

  if (insertPos >= sourcePos && insertPos <= sourceEnd) return false;

  const tr = state.tr;
  tr.delete(sourcePos, sourceEnd);
  const mappedPos = clamp(tr.mapping.map(insertPos), 0, tr.doc.content.size);
  const $mapped = tr.doc.resolve(mappedPos);
  if ($mapped.parent.canReplaceWith($mapped.index(), $mapped.index(), node.type)) {
    tr.insert(mappedPos, node);
  } else {
    tr.replaceRangeWith(mappedPos, mappedPos, node);
  }

  let selectedPos: number | null = null;
  if (tr.doc.nodeAt(mappedPos)?.type.name === "image") {
    selectedPos = mappedPos;
  } else {
    // When replaceRangeWith wrapped the inline image inside a newly created paragraph,
    // the inserted image sits one position deeper than `mappedPos`.
    for (const candidate of [mappedPos + 1, Math.max(0, mappedPos - 1)]) {
      if (tr.doc.nodeAt(candidate)?.type.name === "image") {
        selectedPos = candidate;
        break;
      }
    }
  }
  if (selectedPos != null) {
    try {
      tr.setSelection(NodeSelection.create(tr.doc, selectedPos));
    } catch {
      // Keep ProseMirror's default post-edit selection if NodeSelection is unavailable.
    }
  }

  view.dispatch(tr.setMeta("uiEvent", "drop").scrollIntoView());
  return true;
}

export interface MobileImageTouchDragOptions {
  view: EditorView;
  getPos: () => number | undefined;
  wrapperEl: HTMLElement;
  imgEl: HTMLImageElement | null;
  startX: number;
  startY: number;
  onActiveChange?: (active: boolean) => void;
}

export interface MobileImageTouchDragHandle {
  cancel: () => void;
}

function createDragGhost(imgEl: HTMLImageElement | null, wrapperEl: HTMLElement): HTMLElement {
  const ghost = document.createElement("div");
  ghost.dataset.mobileImageDragGhost = "true";
  const rect = (imgEl || wrapperEl).getBoundingClientRect();
  const aspect = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 1;
  let width = Math.min(GHOST_MAX_SIDE_PX, Math.max(56, rect.width || 96));
  let height = width / (aspect || 1);
  if (height > GHOST_MAX_SIDE_PX) {
    height = GHOST_MAX_SIDE_PX;
    width = height * (aspect || 1);
  }

  Object.assign(ghost.style, {
    position: "fixed",
    left: "0px",
    top: "0px",
    width: `${Math.round(width)}px`,
    height: `${Math.round(height)}px`,
    borderRadius: "10px",
    overflow: "hidden",
    pointerEvents: "none",
    zIndex: "9999",
    opacity: "0.88",
    boxShadow: "0 12px 30px rgba(0, 0, 0, 0.28), 0 0 0 2px rgba(59, 130, 246, 0.85)",
    background: "rgba(15, 23, 42, 0.12)",
    willChange: "transform",
  } satisfies Partial<CSSStyleDeclaration>);

  const src = imgEl?.currentSrc || imgEl?.getAttribute("src") || "";
  if (src) {
    const preview = document.createElement("img");
    preview.src = src;
    preview.alt = "";
    preview.draggable = false;
    Object.assign(preview.style, {
      width: "100%",
      height: "100%",
      objectFit: "cover",
      display: "block",
      pointerEvents: "none",
    } satisfies Partial<CSSStyleDeclaration>);
    ghost.appendChild(preview);
  }
  document.body.appendChild(ghost);
  return ghost;
}

function createDropIndicator(): HTMLElement {
  const indicator = document.createElement("div");
  indicator.dataset.mobileImageDropIndicator = "true";
  Object.assign(indicator.style, {
    position: "fixed",
    left: "-9999px",
    top: "-9999px",
    width: "3px",
    height: "24px",
    borderRadius: "999px",
    background: "#3b82f6",
    boxShadow: "0 0 0 2px rgba(59, 130, 246, 0.24)",
    pointerEvents: "none",
    zIndex: "9998",
    display: "none",
  } satisfies Partial<CSSStyleDeclaration>);
  document.body.appendChild(indicator);
  return indicator;
}

/**
 * Starts a long-press touch drag session for a Tiptap image node on mobile devices.
 * Normal taps and vertical scrolls are left completely untouched until the long-press
 * threshold completes without significant movement.
 */
export function startMobileImageTouchDrag(
  options: MobileImageTouchDragOptions,
): MobileImageTouchDragHandle {
  const { view, getPos, wrapperEl, imgEl, startX, startY, onActiveChange } = options;

  let active = false;
  let finished = false;
  let sourcePos: number | null = null;
  let lastX = startX;
  let lastY = startY;
  let currentDrop: ImageDropResolution | null = null;
  let ghostEl: HTMLElement | null = null;
  let indicatorEl: HTMLElement | null = null;
  let autoScrollRaf = 0;
  let pressTimer: number | null = null;
  const scrollContainer = findScrollContainer(view.dom);

  const positionGhost = (x: number, y: number) => {
    if (!ghostEl) return;
    const width = ghostEl.offsetWidth || 88;
    const height = ghostEl.offsetHeight || 88;
    const tx = Math.round(x - width / 2);
    const ty = Math.round(y - height / 2 - GHOST_OFFSET_Y_PX);
    ghostEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(0.96)`;
  };

  const updateDropTarget = (x: number, y: number) => {
    if (!active || sourcePos == null || view.isDestroyed) return;
    const resolved = resolveImageDropPosition(view, sourcePos, x, y);
    currentDrop = resolved;
    if (!indicatorEl) return;
    if (!resolved || resolved.isNoOp) {
      indicatorEl.style.display = "none";
      return;
    }
    try {
      const coords = view.coordsAtPos(resolved.pos);
      const height = Math.max(22, Math.min(180, coords.bottom - coords.top || 24));
      indicatorEl.style.left = `${Math.round(coords.left - 1.5)}px`;
      indicatorEl.style.top = `${Math.round(coords.top)}px`;
      indicatorEl.style.height = `${Math.round(height)}px`;
      indicatorEl.style.display = "block";
    } catch {
      indicatorEl.style.display = "none";
    }
  };

  const stopAutoScroll = () => {
    if (autoScrollRaf) {
      window.cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = 0;
    }
  };

  const tickAutoScroll = () => {
    autoScrollRaf = 0;
    if (!active || finished || !scrollContainer) return;
    const rect = scrollContainer.getBoundingClientRect();
    let delta = 0;
    if (lastY < rect.top + AUTO_SCROLL_EDGE_PX) {
      const ratio = clamp((rect.top + AUTO_SCROLL_EDGE_PX - lastY) / AUTO_SCROLL_EDGE_PX, 0, 1);
      delta = -Math.ceil(ratio * AUTO_SCROLL_MAX_STEP_PX);
    } else if (lastY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
      const ratio = clamp((lastY - (rect.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX, 0, 1);
      delta = Math.ceil(ratio * AUTO_SCROLL_MAX_STEP_PX);
    }
    if (delta !== 0) {
      const before = scrollContainer.scrollTop;
      scrollContainer.scrollTop += delta;
      if (scrollContainer.scrollTop !== before) {
        updateDropTarget(lastX, lastY);
      }
      autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
    }
  };

  const suppressEvent = (event: Event) => {
    if (!active) return;
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
  };

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (pressTimer != null) {
      window.clearTimeout(pressTimer);
      pressTimer = null;
    }
    stopAutoScroll();
    window.removeEventListener("touchmove", handleTouchMove, true);
    window.removeEventListener("touchend", handleTouchEnd, true);
    window.removeEventListener("touchcancel", handleTouchCancel, true);
    document.removeEventListener("contextmenu", suppressEvent, true);
    document.removeEventListener("selectstart", suppressEvent, true);
    document.removeEventListener("dragstart", suppressEvent, true);
    if (ghostEl) {
      ghostEl.remove();
      ghostEl = null;
    }
    if (indicatorEl) {
      indicatorEl.remove();
      indicatorEl = null;
    }
    if (active) {
      active = false;
      onActiveChange?.(false);
    }
  };

  const suppressSyntheticClickOnce = () => {
    const swallow = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("click", swallow, true);
    window.setTimeout(() => window.removeEventListener("click", swallow, true), 350);
  };

  const activate = () => {
    pressTimer = null;
    if (finished || view.isDestroyed) return;
    const pos = getPos();
    if (typeof pos !== "number") {
      cleanup();
      return;
    }
    const node = view.state.doc.nodeAt(pos);
    if (!node || node.type.name !== "image") {
      cleanup();
      return;
    }
    sourcePos = pos;
    active = true;
    onActiveChange?.(true);
    try {
      navigator.vibrate?.(12);
    } catch {
      // Vibration API is optional.
    }
    ghostEl = createDragGhost(imgEl, wrapperEl);
    indicatorEl = createDropIndicator();
    positionGhost(lastX, lastY);
    updateDropTarget(lastX, lastY);
    if (!autoScrollRaf) {
      autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
    }
  };

  const handleTouchMove = (event: TouchEvent) => {
    if (finished) return;
    if (event.touches.length !== 1) {
      cleanup();
      return;
    }
    const touch = event.touches[0];
    if (!touch) return;
    lastX = touch.clientX;
    lastY = touch.clientY;

    if (!active) {
      const distance = Math.hypot(lastX - startX, lastY - startY);
      if (distance > CANCEL_MOVE_TOLERANCE_PX) {
        cleanup();
      }
      return;
    }

    if (event.cancelable) event.preventDefault();
    positionGhost(lastX, lastY);
    updateDropTarget(lastX, lastY);
    if (!autoScrollRaf) {
      autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
    }
  };

  const handleTouchEnd = (event: TouchEvent) => {
    if (finished) return;
    if (!active) {
      cleanup();
      return;
    }
    const touch = event.changedTouches[0];
    if (touch) {
      lastX = touch.clientX;
      lastY = touch.clientY;
      updateDropTarget(lastX, lastY);
    }
    if (event.cancelable) event.preventDefault();
    const drop = currentDrop;
    const fromPos = sourcePos;
    cleanup();
    suppressSyntheticClickOnce();
    if (fromPos != null && drop && !drop.isNoOp && !view.isDestroyed) {
      moveImageNode(view, fromPos, drop.pos);
    }
  };

  const handleTouchCancel = () => {
    cleanup();
  };

  pressTimer = window.setTimeout(activate, LONG_PRESS_DELAY_MS);
  window.addEventListener("touchmove", handleTouchMove, { passive: false, capture: true });
  window.addEventListener("touchend", handleTouchEnd, { passive: false, capture: true });
  window.addEventListener("touchcancel", handleTouchCancel, true);
  document.addEventListener("contextmenu", suppressEvent, true);
  document.addEventListener("selectstart", suppressEvent, true);
  document.addEventListener("dragstart", suppressEvent, true);

  return { cancel: cleanup };
}
