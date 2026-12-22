/** 表外轨道与悬浮栏的纯坐标计算。 */

export interface Span { start: number; end: number }
export interface TrackSegment extends Span { index: number }
export interface Box { top: number; left: number; right: number; bottom: number }

/** 轨道占用的表外宽度，也是悬浮栏需要让开的高度。 */
export const RAIL_SIZE = 18;
export const BAR_MARGIN = 8;

/**
 * 由单元格的网格跨度与像素范围推出每条边界。
 * 合并单元格可能让某条内部边界没有任何单元格贴着，此时按相邻已知边界等分。
 */
export function resolveTrackEdges(cells: readonly { from: number; to: number; start: number; end: number }[], count: number): number[] {
  const edges: (number | undefined)[] = new Array(count + 1).fill(undefined);
  for (const cell of cells) {
    if (cell.from >= 0 && cell.from <= count) edges[cell.from] ??= cell.start;
    if (cell.to >= 0 && cell.to <= count) edges[cell.to] ??= cell.end;
  }
  edges[0] ??= 0;
  let known = 0;
  for (let index = 1; index <= count; index += 1) {
    if (edges[index] === undefined) continue;
    const from = edges[known] as number;
    const step = ((edges[index] as number) - from) / (index - known);
    for (let gap = known + 1; gap < index; gap += 1) edges[gap] = from + step * (gap - known);
    known = index;
  }
  for (let index = known + 1; index <= count; index += 1) edges[index] = edges[known];
  return edges as number[];
}

/** 把行 / 列区间裁剪到可视范围，完全不可见的丢弃。 */
export function visibleSegments(edges: readonly number[], view: Span): TrackSegment[] {
  const segments: TrackSegment[] = [];
  for (let index = 0; index < edges.length - 1; index += 1) {
    const start = Math.max(edges[index], view.start);
    const end = Math.min(edges[index + 1], view.end);
    if (end - start > 1) segments.push({ index, start, end });
  }
  return segments;
}

/** 相邻两行 / 两列之间可见的内部边界；index 即插入位置。 */
export function visibleBoundaries(edges: readonly number[], view: Span): { index: number; at: number }[] {
  return edges
    .map((at, index) => ({ index, at }))
    .slice(1, -1)
    .filter(({ at }) => at >= view.start && at <= view.end);
}

export interface FloatingBarInput {
  table: Box;
  /** 可视滚动区域；顶部已扣除吸顶工具栏 */
  container: Box;
  width: number;
  height: number;
}

/**
 * 悬浮栏位置（视口坐标）：默认在整张表与列轨道之上；表顶滚出后吸附到滚动容器顶边内侧 8px。
 * 表格整体不在可视区时返回 null，避免悬空。
 */
export function resolveFloatingBarPosition({ table, container, width, height }: FloatingBarInput): { top: number; left: number; docked: boolean } | null {
  if (table.bottom <= container.top || table.top >= container.bottom) return null;
  const above = table.top - RAIL_SIZE - 4 - height;
  const docked = above < container.top + BAR_MARGIN;
  const minLeft = container.left + BAR_MARGIN;
  const maxLeft = Math.max(minLeft, container.right - width - BAR_MARGIN);
  return {
    top: docked ? container.top + BAR_MARGIN : above,
    left: Math.min(Math.max(table.left, minLeft), maxLeft),
    docked,
  };
}

/** 弹出菜单避让视口边缘；anchor 是期望的左上角。 */
export function fitMenuInViewport(
  anchor: { top: number; left: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { top: number; left: number } {
  return {
    top: Math.max(BAR_MARGIN, Math.min(anchor.top, viewport.height - size.height - BAR_MARGIN)),
    left: Math.max(BAR_MARGIN, Math.min(anchor.left, viewport.width - size.width - BAR_MARGIN)),
  };
}

/** 真正产生纵向滚动的祖先；窗口化章节的滚动容器在编辑器外层。 */
export function findScrollContainer(element: Element): HTMLElement | null {
  for (let current = element.parentElement; current; current = current.parentElement) {
    // tableWrapper 只负责横向滚动，但 overflow-x:auto 会让 overflow-y 的计算值也变成 auto。
    if (current.classList.contains("tableWrapper")) continue;
    const { overflowY } = getComputedStyle(current);
    if (overflowY === "auto" || overflowY === "scroll") return current;
  }
  return null;
}
