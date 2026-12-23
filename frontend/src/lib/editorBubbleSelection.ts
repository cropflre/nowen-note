export type BubbleSelectionKind = "empty" | "text" | "cell" | "image" | "other";
export type EditorBubbleKind = "none" | "text" | "table" | "image" | "link";

export interface EditorBubbleDecisionInput {
  selectionKind: BubbleSelectionKind;
  tableActive: boolean;
  linkActive: boolean;
  hasVisibleText: boolean;
}

export interface EditorBubblePositionInput {
  anchorTop: number;
  anchorBottom: number;
  centerX: number;
  bubbleWidth: number;
  bubbleHeight: number;
  viewportTop: number;
  viewportLeft: number;
  viewportWidth: number;
  viewportHeight: number;
  touchLayout: boolean;
}

export interface VerticalSelectionMenuPositionInput {
  anchorTop: number;
  anchorBottom: number;
  anchorLeft: number;
  anchorRight: number;
  menuWidth: number;
  menuHeight: number;
  viewportTop: number;
  viewportLeft: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  margin?: number;
}

export interface VerticalSelectionMenuPosition {
  top: number;
  left: number;
  maxHeight: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** Keep touch selection actions below Android/iOS ActionMode instead of falling back above it. */
export function resolveEditorBubblePosition(input: EditorBubblePositionInput): { top: number; left: number } {
  const viewportRight = input.viewportLeft + input.viewportWidth;
  const viewportBottom = input.viewportTop + input.viewportHeight;
  const visibleBubbleWidth = Math.min(input.bubbleWidth, Math.max(0, input.viewportWidth - 16));
  const top = input.touchLayout
    ? clamp(
      input.anchorBottom + 8,
      input.viewportTop + 8,
      viewportBottom - input.bubbleHeight - 8,
    )
    : clamp(
      input.anchorTop - input.bubbleHeight - 4,
      input.viewportTop + 8,
      viewportBottom - input.bubbleHeight - 8,
    );
  const left = clamp(
    input.centerX - visibleBubbleWidth / 2,
    input.viewportLeft + 8,
    viewportRight - visibleBubbleWidth - 8,
  );
  return { top, left };
}

const VERTICAL_MENU_MIN_COMPACT_HEIGHT = 160;

/**
 * 竖排划词菜单定位：始终优先避开选区本身，避免遮挡选中文本。
 * 顺序：选区下方 → 选区上方 → 选区右侧 → 选区左侧 → 上下空间较大侧收紧高度 → 视口内兜底。
 */
export function resolveVerticalSelectionMenuPosition(
  input: VerticalSelectionMenuPositionInput,
): VerticalSelectionMenuPosition {
  const gap = input.gap ?? 8;
  const margin = input.margin ?? 8;
  const viewportTop = input.viewportTop;
  const viewportLeft = input.viewportLeft;
  const viewportRight = viewportLeft + input.viewportWidth;
  const viewportBottom = viewportTop + input.viewportHeight;
  const maxAllowedHeight = Math.max(0, input.viewportHeight - margin * 2);
  const desiredHeight = Math.min(input.menuHeight, maxAllowedHeight);
  const minLeft = viewportLeft + margin;
  const maxLeft = Math.max(minLeft, viewportRight - input.menuWidth - margin);
  const alignedLeft = clamp(input.anchorLeft, minLeft, maxLeft);

  const spaceBelow = viewportBottom - margin - (input.anchorBottom + gap);
  const spaceAbove = input.anchorTop - gap - (viewportTop + margin);

  if (spaceBelow >= desiredHeight) {
    return { top: input.anchorBottom + gap, left: alignedLeft, maxHeight: desiredHeight };
  }

  if (spaceAbove >= desiredHeight) {
    return { top: input.anchorTop - desiredHeight - gap, left: alignedLeft, maxHeight: desiredHeight };
  }

  const sideTop = clamp(
    input.anchorTop,
    viewportTop + margin,
    Math.max(viewportTop + margin, viewportBottom - desiredHeight - margin),
  );
  const spaceRight = viewportRight - margin - (input.anchorRight + gap);
  if (spaceRight >= input.menuWidth) {
    return { top: sideTop, left: input.anchorRight + gap, maxHeight: desiredHeight };
  }

  const spaceLeft = input.anchorLeft - gap - minLeft;
  if (spaceLeft >= input.menuWidth) {
    return { top: sideTop, left: input.anchorLeft - input.menuWidth - gap, maxHeight: desiredHeight };
  }

  if (spaceBelow >= spaceAbove && spaceBelow >= VERTICAL_MENU_MIN_COMPACT_HEIGHT) {
    return { top: input.anchorBottom + gap, left: alignedLeft, maxHeight: Math.floor(spaceBelow) };
  }
  if (spaceAbove >= VERTICAL_MENU_MIN_COMPACT_HEIGHT) {
    const compactHeight = Math.floor(spaceAbove);
    return { top: input.anchorTop - compactHeight - gap, left: alignedLeft, maxHeight: compactHeight };
  }

  return { top: sideTop, left: alignedLeft, maxHeight: desiredHeight };
}

/** Resolve exactly one editor bubble for the current ProseMirror selection. */
export function resolveEditorBubbleKind(input: EditorBubbleDecisionInput): EditorBubbleKind {
  switch (input.selectionKind) {
    case "cell":
      return "table";
    case "image":
      return "image";
    case "text":
      return input.hasVisibleText ? "text" : "none";
    case "empty":
      if (input.tableActive) return "table";
      if (input.linkActive) return "link";
      return "none";
    default:
      return "none";
  }
}
