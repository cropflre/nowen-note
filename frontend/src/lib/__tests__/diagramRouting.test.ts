import { describe, expect, it } from "vitest";
import {
  orthogonalPathD,
  resolveAutoSides,
  routeOrthogonal,
  type DiagramPoint,
  type DiagramRect,
} from "@/lib/diagram/routing";
import type { DiagramSide } from "@/types";

const SIDES: DiagramSide[] = ["top", "right", "bottom", "left"];
const W = 120;
const H = 40;
const rect = (x: number, y: number, width = W, height = H): DiagramRect => ({ x, y, width, height });

function anchor(r: DiagramRect, side: DiagramSide): DiagramPoint {
  if (side === "top") return { x: r.x + r.width / 2, y: r.y };
  if (side === "bottom") return { x: r.x + r.width / 2, y: r.y + r.height };
  if (side === "left") return { x: r.x, y: r.y + r.height / 2 };
  return { x: r.x + r.width, y: r.y + r.height / 2 };
}

const OUT: Record<DiagramSide, DiagramPoint> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

function direction(from: DiagramPoint, to: DiagramPoint): DiagramPoint {
  return { x: Math.sign(to.x - from.x), y: Math.sign(to.y - from.y) };
}

/** 线段是否穿过矩形内部（贴边不算）。 */
function crossesInterior(a: DiagramPoint, b: DiagramPoint, r: DiagramRect): boolean {
  const margin = 0.5;
  const minX = Math.min(a.x, b.x);
  const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxY = Math.max(a.y, b.y);
  return maxX > r.x + margin && minX < r.x + r.width - margin
    && maxY > r.y + margin && minY < r.y + r.height - margin;
}

function assertRoute(from: DiagramRect, to: DiagramRect, fromSide: DiagramSide, toSide: DiagramSide, bend?: number) {
  const route = routeOrthogonal({ from, to, fromSide, toSide, bend });
  const name = `${fromSide}->${toSide} from(${from.x},${from.y}) to(${to.x},${to.y}) bend=${bend ?? 0}`;
  const { points } = route;
  expect(points.length, name).toBeGreaterThanOrEqual(2);
  expect(points[0], name).toEqual(anchor(from, fromSide));
  expect(points[points.length - 1], name).toEqual(anchor(to, toSide));
  for (let i = 1; i < points.length; i += 1) {
    const dx = Math.abs(points[i].x - points[i - 1].x);
    const dy = Math.abs(points[i].y - points[i - 1].y);
    expect(Math.min(dx, dy), `${name} 第 ${i} 段必须水平或竖直`).toBe(0);
    expect(Math.max(dx, dy), `${name} 不应有零长度线段`).toBeGreaterThan(0);
  }
  // 从指定边离开，从指定边进入。
  expect(direction(points[0], points[1]), `${name} 起点方向`).toEqual({ x: OUT[fromSide].x, y: OUT[fromSide].y });
  expect(direction(points[points.length - 1], points[points.length - 2]), `${name} 终点方向`)
    .toEqual({ x: OUT[toSide].x, y: OUT[toSide].y });
  return { route, name };
}

describe("orthogonal diagram routing", () => {
  it("keeps every side combination orthogonal and outside both boxes", () => {
    const from = rect(0, 0);
    const positions: Array<[number, number]> = [
      [300, 0], [300, 120], [300, -120], [0, 160], [0, -160], [-300, 0], [-300, 120], [-300, -120],
      [60, 160], [-60, 160], [60, -160], [-60, -160], [300, 30], [-300, -30],
    ];
    for (const [x, y] of positions) {
      const to = rect(x, y);
      for (const fromSide of SIDES) {
        for (const toSide of SIDES) {
          const { route, name } = assertRoute(from, to, fromSide, toSide);
          for (let i = 1; i < route.points.length; i += 1) {
            expect(crossesInterior(route.points[i - 1], route.points[i], from), `${name} 穿过起点节点`).toBe(false);
            expect(crossesInterior(route.points[i - 1], route.points[i], to), `${name} 穿过终点节点`).toBe(false);
          }
          expect(Number.isFinite(route.label.x) && Number.isFinite(route.label.y), name).toBe(true);
        }
      }
    }
  });

  it("stays orthogonal when the boxes touch or overlap", () => {
    for (const [x, y] of [[0, 0], [60, 10], [W + 6, 0], [W + 10, 12], [10, H + 4]] as const) {
      for (const fromSide of SIDES) for (const toSide of SIDES) assertRoute(rect(0, 0), rect(x, y), fromSide, toSide);
    }
  });

  it("goes over the top of two boxes in one row and puts the label on the outer side", () => {
    const route = routeOrthogonal({ from: rect(0, 0), to: rect(300, 0), fromSide: "top", toSide: "top" });
    expect(route.points).toHaveLength(4);
    const [start, left, right, end] = route.points;
    expect(start).toEqual({ x: 60, y: 0 });
    expect(end).toEqual({ x: 360, y: 0 });
    expect(left.y).toBe(right.y);
    expect(left.y).toBeLessThan(0);
    expect(route.label).toEqual({ x: 210, y: left.y, side: "top" });
    expect(route.handle).toEqual({ x: 210, y: left.y, axis: "y" });
  });

  it("draws a straight line between aligned facing sides and offers nothing to drag", () => {
    const route = routeOrthogonal({ from: rect(0, 0), to: rect(300, 0), fromSide: "right", toSide: "left", bend: 40 });
    expect(route.points).toEqual([{ x: 120, y: 20 }, { x: 300, y: 20 }]);
    expect(route.handle).toBeNull();
    expect(route.bend).toBe(0);
    expect(route.label).toEqual({ x: 210, y: 20, side: "top" });
  });

  it("moves the middle segment by the bend amount and never folds back into a box", () => {
    const base = routeOrthogonal({ from: rect(0, 0), to: rect(300, 100), fromSide: "right", toSide: "left" });
    expect(base.handle).toEqual({ x: 210, y: 70, axis: "x" });
    const moved = routeOrthogonal({ from: rect(0, 0), to: rect(300, 100), fromSide: "right", toSide: "left", bend: 30 });
    expect(moved.handle).toEqual({ x: 240, y: 70, axis: "x" });
    expect(moved.bend).toBe(30);

    const clamped = routeOrthogonal({ from: rect(0, 0), to: rect(300, 100), fromSide: "right", toSide: "left", bend: 900 });
    expect(clamped.handle!.x).toBeLessThan(300);
    expect(clamped.bend).toBeLessThan(900);

    const lifted = routeOrthogonal({ from: rect(0, 0), to: rect(300, 0), fromSide: "top", toSide: "top", bend: -40 });
    const normal = routeOrthogonal({ from: rect(0, 0), to: rect(300, 0), fromSide: "top", toSide: "top" });
    expect(lifted.points[1].y).toBe(normal.points[1].y - 40);
    const pressed = routeOrthogonal({ from: rect(0, 0), to: rect(300, 0), fromSide: "top", toSide: "top", bend: 500 });
    expect(pressed.points[1].y).toBeLessThan(0);
  });

  it("keeps the bend direction in canvas coordinates for mirrored routes", () => {
    const bottom = routeOrthogonal({ from: rect(0, 0), to: rect(300, 0), fromSide: "bottom", toSide: "bottom", bend: 25 });
    const bottomBase = routeOrthogonal({ from: rect(0, 0), to: rect(300, 0), fromSide: "bottom", toSide: "bottom" });
    expect(bottom.points[1].y).toBe(bottomBase.points[1].y + 25);
    expect(bottom.label.side).toBe("bottom");

    const left = routeOrthogonal({ from: rect(0, 0), to: rect(0, 200), fromSide: "left", toSide: "left", bend: -25 });
    const leftBase = routeOrthogonal({ from: rect(0, 0), to: rect(0, 200), fromSide: "left", toSide: "left" });
    expect(left.points[1].x).toBe(leftBase.points[1].x - 25);
    expect(left.label.side).toBe("left");

    const reversed = routeOrthogonal({ from: rect(300, 100), to: rect(0, 0), fromSide: "left", toSide: "right", bend: 30 });
    expect(reversed.handle).toEqual({ x: 240, y: 70, axis: "x" });
  });

  it("uses a single corner between perpendicular sides when there is room", () => {
    const route = routeOrthogonal({ from: rect(0, 0), to: rect(300, 120), fromSide: "right", toSide: "top" });
    expect(route.points).toEqual([{ x: 120, y: 20 }, { x: 360, y: 20 }, { x: 360, y: 120 }]);
    expect(route.handle).toBeNull();
  });

  it("ignores an invalid bend", () => {
    const base = routeOrthogonal({ from: rect(0, 0), to: rect(300, 100), fromSide: "right", toSide: "left" });
    for (const bend of [Number.NaN, Number.POSITIVE_INFINITY, "12" as unknown as number]) {
      expect(routeOrthogonal({ from: rect(0, 0), to: rect(300, 100), fromSide: "right", toSide: "left", bend }).points)
        .toEqual(base.points);
    }
  });

  it("picks facing sides automatically", () => {
    expect(resolveAutoSides(rect(0, 0), rect(300, 60))).toEqual({ fromSide: "right", toSide: "left" });
    expect(resolveAutoSides(rect(300, 60), rect(0, 0))).toEqual({ fromSide: "left", toSide: "right" });
    expect(resolveAutoSides(rect(0, 0), rect(20, 200))).toEqual({ fromSide: "bottom", toSide: "top" });
    expect(resolveAutoSides(rect(0, 200), rect(20, 0))).toEqual({ fromSide: "top", toSide: "bottom" });
  });

  it("builds a path with rounded corners that still ends on the exact points", () => {
    expect(orthogonalPathD([{ x: 0, y: 0 }, { x: 100, y: 0 }], 8)).toBe("M0,0 L100,0");
    const path = orthogonalPathD([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }], 8);
    expect(path).toBe("M0,0 L92,0 Q100,0 100,8 L100,50");
    // 线段很短时圆角自动缩小，不会画出折返。
    expect(orthogonalPathD([{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 50 }], 8)).toBe("M0,0 L3,0 Q6,0 6,3 L6,50");
  });
});
