import type { DiagramSide } from "@/types";

export interface DiagramPoint {
  x: number;
  y: number;
}

export interface DiagramRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OrthogonalRouteInput {
  from: DiagramRect;
  to: DiagramRect;
  fromSide: DiagramSide;
  toSide: DiagramSide;
  /** 中段相对默认位置的偏移，画布坐标；超出可用范围时自动收回。 */
  bend?: number;
}

export interface OrthogonalRoute {
  /** 首尾落在两个矩形的边中点，相邻两点必然水平或竖直。 */
  points: DiagramPoint[];
  /** 文字锚点；side 表示文字放在线的哪一侧。 */
  label: DiagramPoint & { side: DiagramSide };
  /** 可拖动的中段中点及其移动方向；没有可调中段（直线、单拐角）时为 null。 */
  handle: (DiagramPoint & { axis: "x" | "y" }) | null;
  /** 实际生效的偏移。 */
  bend: number;
}

/** 从边上伸出的默认长度。 */
const STUB = 20;
/** 再挤也要保留的伸出长度，避免折线贴着或倒折进矩形。 */
const MIN_STUB = 8;
const EPSILON = 1e-6;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  cx: number;
  cy: number;
}

/**
 * 把起点边统一转成“向右”、终点边统一转成“左 / 右 / 上”再求解，
 * 16 种出入边组合只剩三种情况；求完再按原路变换回画布坐标。
 */
interface Frame {
  swap: boolean;
  flipX: boolean;
  flipY: boolean;
}

interface Solution {
  points: DiagramPoint[];
  /** 可调中段的起点下标。 */
  main: number | null;
  /** 中段在归一化坐标里沿哪个方向移动。 */
  axis: "x" | "y";
  shift: number;
}

const NORMALS: Record<DiagramSide, DiagramPoint> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

const FRAMES: Record<DiagramSide, Frame> = {
  right: { swap: false, flipX: false, flipY: false },
  left: { swap: false, flipX: true, flipY: false },
  bottom: { swap: true, flipX: false, flipY: false },
  top: { swap: true, flipX: true, flipY: false },
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function toFrame(point: DiagramPoint, frame: Frame): DiagramPoint {
  const x = frame.swap ? point.y : point.x;
  const y = frame.swap ? point.x : point.y;
  return { x: frame.flipX ? -x : x, y: frame.flipY ? -y : y };
}

function fromFrame(point: DiagramPoint, frame: Frame): DiagramPoint {
  const x = frame.flipX ? -point.x : point.x;
  const y = frame.flipY ? -point.y : point.y;
  return frame.swap ? { x: y + 0, y: x + 0 } : { x: x + 0, y: y + 0 };
}

function boxInFrame(rect: DiagramRect, frame: Frame): Box {
  const a = toFrame({ x: rect.x, y: rect.y }, frame);
  const b = toFrame({ x: rect.x + rect.width, y: rect.y + rect.height }, frame);
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  return { left, top, right, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}

/** 右 → 左：两条边面对面。 */
function solveFacing(from: Box, to: Box, bendX: number, bendY: number): Solution {
  const start = { x: from.right, y: from.cy };
  const end = { x: to.left, y: to.cy };
  const gap = end.x - start.x;
  const below = to.top - from.bottom;
  const above = from.top - to.bottom;
  const verticalGap = Math.max(below, above);

  if (gap >= MIN_STUB * 2 || (gap > 0 && verticalGap < MIN_STUB * 2)) {
    if (Math.abs(start.y - end.y) < EPSILON) return { points: [start, end], main: null, axis: "x", shift: 0 };
    const base = start.x + gap / 2;
    const stub = Math.min(MIN_STUB, gap / 2);
    const x = clamp(base + bendX, start.x + stub, end.x - stub);
    return {
      points: [start, { x, y: start.y }, { x, y: end.y }, end],
      main: 1,
      axis: "x",
      shift: x - base,
    };
  }

  // 目标在身后或贴得太近：两端各自伸出，再走上下方的通道。
  let base: number;
  if (verticalGap >= MIN_STUB * 2) {
    base = below > above ? (from.bottom + to.top) / 2 : (from.top + to.bottom) / 2;
  } else {
    base = nearestDetour(Math.min(from.top, to.top) - STUB, Math.max(from.bottom, to.bottom) + STUB, start.y, end.y);
  }
  const y = base + bendY;
  const x1 = start.x + STUB;
  const x2 = end.x - STUB;
  return {
    points: [start, { x: x1, y: start.y }, { x: x1, y }, { x: x2, y }, { x: x2, y: end.y }, end],
    main: 2,
    axis: "y",
    shift: bendY,
  };
}

function nearestDetour(before: number, after: number, startAt: number, endAt: number): number {
  const beforeLength = Math.abs(startAt - before) + Math.abs(endAt - before);
  const afterLength = Math.abs(startAt - after) + Math.abs(endAt - after);
  return beforeLength <= afterLength ? before : after;
}

/** 右 → 右：同侧出入，走“匚”形（顶到顶就是“∏”形）。 */
function solveSameSide(from: Box, to: Box, bendX: number): Solution {
  const start = { x: from.right, y: from.cy };
  const end = { x: to.right, y: to.cy };
  const edge = Math.max(start.x, end.x);
  const base = edge + STUB;
  const x = Math.max(base + bendX, edge + MIN_STUB);
  const shift = x - base;

  // 另一个矩形正好挡在出口前：先绕过它再走外侧。
  if (to.left >= start.x - EPSILON && start.y > to.top && start.y < to.bottom) {
    const x1 = start.x + clamp((to.left - start.x) / 2, 2, STUB);
    const y = nearestDetour(to.top - STUB, to.bottom + STUB, start.y, end.y);
    return {
      points: [start, { x: x1, y: start.y }, { x: x1, y }, { x, y }, { x, y: end.y }, end],
      main: 3,
      axis: "x",
      shift,
    };
  }
  if (from.left >= end.x - EPSILON && end.y > from.top && end.y < from.bottom) {
    const x2 = end.x + clamp((from.left - end.x) / 2, 2, STUB);
    const y = nearestDetour(from.top - STUB, from.bottom + STUB, start.y, end.y);
    return {
      points: [start, { x, y: start.y }, { x, y }, { x: x2, y }, { x: x2, y: end.y }, end],
      main: 1,
      axis: "x",
      shift,
    };
  }
  return { points: [start, { x, y: start.y }, { x, y: end.y }, end], main: 1, axis: "x", shift };
}

/** 右 → 上：垂直相接，空间够就只拐一次。 */
function solvePerpendicular(from: Box, to: Box, bendY: number): Solution {
  const start = { x: from.right, y: from.cy };
  const end = { x: to.cx, y: to.top };
  if (end.x >= start.x + MIN_STUB && end.y >= start.y + MIN_STUB) {
    return { points: [start, { x: end.x, y: start.y }, end], main: null, axis: "y", shift: 0 };
  }

  const below = to.top - from.bottom;
  let base: number;
  if (below >= MIN_STUB * 2) base = from.bottom + below / 2;
  else if (end.x >= start.x + MIN_STUB) base = to.top - STUB;
  else base = Math.min(from.top, to.top) - STUB;
  const y = Math.min(base + bendY, end.y - MIN_STUB);

  let x = start.x + STUB;
  const crossesTarget = x > to.left && x < to.right
    && Math.max(start.y, y) > to.top && Math.min(start.y, y) < to.bottom;
  if (crossesTarget) {
    x = to.left > start.x ? start.x + Math.max(2, (to.left - start.x) / 2) : to.right + STUB;
  }
  return {
    points: [start, { x, y: start.y }, { x, y }, { x: end.x, y }, end],
    main: 2,
    axis: "y",
    shift: y - base,
  };
}

/** 去掉重合点，合并同方向的相邻线段；掉头的线段保留。 */
function simplify(points: DiagramPoint[]): DiagramPoint[] {
  const result: DiagramPoint[] = [];
  for (const point of points) {
    const last = result[result.length - 1];
    if (last && Math.abs(last.x - point.x) < EPSILON && Math.abs(last.y - point.y) < EPSILON) continue;
    const beforeLast = result[result.length - 2];
    if (
      last && beforeLast
      && Math.sign(last.x - beforeLast.x) === Math.sign(point.x - last.x)
      && Math.sign(last.y - beforeLast.y) === Math.sign(point.y - last.y)
    ) {
      result[result.length - 1] = point;
      continue;
    }
    result.push(point);
  }
  return result;
}

function segmentLength(a: DiagramPoint, b: DiagramPoint): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function midpoint(a: DiagramPoint, b: DiagramPoint): DiagramPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** 直角走线。只看这两个矩形，不避让其他节点。 */
export function routeOrthogonal(input: OrthogonalRouteInput): OrthogonalRoute {
  const { fromSide, toSide } = input;
  const bend = typeof input.bend === "number" && Number.isFinite(input.bend) ? input.bend : 0;

  const frame: Frame = { ...FRAMES[fromSide] };
  let entry = toFrame(NORMALS[toSide], frame);
  if (entry.y > 0) {
    frame.flipY = true;
    entry = toFrame(NORMALS[toSide], frame);
  }
  const from = boxInFrame(input.from, frame);
  const to = boxInFrame(input.to, frame);
  const signX = frame.flipX ? -1 : 1;
  const signY = frame.flipY ? -1 : 1;

  let solution: Solution;
  if (entry.x < 0) solution = solveFacing(from, to, bend * signX, bend * signY);
  else if (entry.x > 0) solution = solveSameSide(from, to, bend * signX);
  else solution = solvePerpendicular(from, to, bend * signY);

  const raw = solution.points.map((point) => fromFrame(point, frame));
  const points = simplify(raw);

  const main = solution.main === null ? null : { a: raw[solution.main], b: raw[solution.main + 1] };
  const mainLength = main ? segmentLength(main.a, main.b) : 0;
  let labelSegment = main;
  if (!labelSegment || mainLength < 24) {
    for (let i = 1; i < points.length; i += 1) {
      if (!labelSegment || segmentLength(points[i - 1], points[i]) > segmentLength(labelSegment.a, labelSegment.b)) {
        labelSegment = { a: points[i - 1], b: points[i] };
      }
    }
  }
  const labelPoint = labelSegment ? midpoint(labelSegment.a, labelSegment.b) : points[0];
  const labelHorizontal = !labelSegment || Math.abs(labelSegment.a.y - labelSegment.b.y) < EPSILON;
  const outer = fromSide === toSide && labelSegment === main
    && labelHorizontal === (fromSide === "top" || fromSide === "bottom");

  const realAxis = (solution.axis === "x") !== frame.swap ? "x" : "y";
  const sign = solution.axis === "x" ? signX : signY;
  return {
    points,
    label: { ...labelPoint, side: outer ? fromSide : labelHorizontal ? "top" : "right" },
    handle: main && mainLength >= 12 ? { ...midpoint(main.a, main.b), axis: realAxis } : null,
    bend: solution.shift === 0 ? 0 : solution.shift * sign,
  };
}

/** 未指定出入边时，按两个矩形的相对位置选面对面的两条边。 */
export function resolveAutoSides(from: DiagramRect, to: DiagramRect): { fromSide: DiagramSide; toSide: DiagramSide } {
  const gapX = Math.max(to.x - (from.x + from.width), from.x - (to.x + to.width));
  const gapY = Math.max(to.y - (from.y + from.height), from.y - (to.y + to.height));
  if (gapX >= MIN_STUB * 2 || gapX >= gapY) {
    return to.x + to.width / 2 >= from.x + from.width / 2
      ? { fromSide: "right", toSide: "left" }
      : { fromSide: "left", toSide: "right" };
  }
  return to.y + to.height / 2 >= from.y + from.height / 2
    ? { fromSide: "bottom", toSide: "top" }
    : { fromSide: "top", toSide: "bottom" };
}

/** 保留两位小数，避免把浮点误差写进 SVG。 */
export function formatCoordinate(value: number): number {
  return Math.round(value * 100) / 100 + 0;
}

function formatPoint(point: DiagramPoint): string {
  return `${formatCoordinate(point.x)},${formatCoordinate(point.y)}`;
}

/** 折线转 SVG path，拐角用不超过相邻线段一半的圆角。 */
export function orthogonalPathD(points: DiagramPoint[], radius = 6): string {
  if (points.length === 0) return "";
  let path = `M${formatPoint(points[0])}`;
  for (let i = 1; i < points.length; i += 1) {
    const corner = points[i];
    const next = points[i + 1];
    if (!next) {
      path += ` L${formatPoint(corner)}`;
      break;
    }
    const previous = points[i - 1];
    const inX = Math.sign(corner.x - previous.x);
    const inY = Math.sign(corner.y - previous.y);
    const outX = Math.sign(next.x - corner.x);
    const outY = Math.sign(next.y - corner.y);
    const turns = inX * outX + inY * outY === 0;
    const size = turns
      ? Math.min(radius, segmentLength(previous, corner) / 2, segmentLength(corner, next) / 2)
      : 0;
    if (size <= 0) {
      path += ` L${formatPoint(corner)}`;
      continue;
    }
    const before = { x: corner.x - inX * size, y: corner.y - inY * size };
    const after = { x: corner.x + outX * size, y: corner.y + outY * size };
    path += ` L${formatPoint(before)} Q${formatPoint(corner)} ${formatPoint(after)}`;
  }
  return path;
}
