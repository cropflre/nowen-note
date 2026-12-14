import { describe, expect, it } from "vitest";
import type { MindMapRelation } from "@/types";
import { buildConnectorGeometry, getConnectorLabelPlacement } from "@/lib/diagram/connector";
import { estimateTextWidth } from "@/lib/diagram/text";
import { buildRelationGeometry, resolveRelationStyle, usesLegacyRelationStyle } from "@/lib/mindMapRelationGeometry";

const left = { x: 0, y: 0, width: 100, height: 40 };
const right = { x: 300, y: 0, width: 100, height: 40 };
const numbers = (path: string) => path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);

describe("connector geometry", () => {
  it("puts arrow tips on the node border and stops the line before the tip", () => {
    const geometry = buildConnectorGeometry({ from: left, to: right, fromSide: "right", toSide: "left", route: "orthogonal", arrow: "end" });
    expect(geometry.arrows).toEqual(["M300,20 L289,15.5 L289,24.5 Z"]);
    expect(geometry.path).toBe("M100,20 L291,20");
    expect(geometry.handle).toBeNull();
  });

  it("supports arrows on both ends and no arrow at all", () => {
    const both = buildConnectorGeometry({ from: left, to: right, fromSide: "right", toSide: "left", route: "orthogonal", arrow: "both" });
    expect(both.arrows).toHaveLength(2);
    expect(both.path).toBe("M109,20 L291,20");
    const none = buildConnectorGeometry({ from: left, to: right, fromSide: "right", toSide: "left", route: "orthogonal", arrow: "none" });
    expect(none.arrows).toEqual([]);
    expect(none.path).toBe("M100,20 L300,20");
  });

  it("draws the top-to-top detour with its text above the line", () => {
    const geometry = buildConnectorGeometry({ from: left, to: right, fromSide: "top", toSide: "top", route: "orthogonal", arrow: "end", bend: -40 });
    expect(geometry.bounds.minY).toBeLessThanOrEqual(-60);
    expect(geometry.handle?.axis).toBe("y");
    const placement = getConnectorLabelPlacement(geometry.label);
    expect(placement).toEqual({ x: 200, y: geometry.bounds.minY - 6, textAnchor: "middle" });
  });

  it("keeps curves attached to the chosen sides", () => {
    const geometry = buildConnectorGeometry({ from: left, to: right, fromSide: "bottom", toSide: "bottom", route: "curve", arrow: "none" });
    const values = numbers(geometry.path);
    expect(values.slice(0, 2)).toEqual([50, 40]);
    expect(values.slice(-2)).toEqual([350, 40]);
    expect(geometry.bounds.maxY).toBeGreaterThan(40);
    expect(geometry.label.side).toBe("bottom");
    expect(geometry.handle).toBeNull();
  });

  it("produces finite numbers even for identical boxes", () => {
    for (const route of ["curve", "orthogonal"] as const) {
      const geometry = buildConnectorGeometry({ from: left, to: { ...left }, fromSide: "right", toSide: "left", route, arrow: "both" });
      expect(geometry.path).not.toMatch(/NaN|Infinity/);
      expect(geometry.arrows.join(" ")).not.toMatch(/NaN|Infinity/);
    }
  });
});

describe("mind map relation style", () => {
  const base: MindMapRelation = { id: "r", fromId: "a", toId: "b" };

  it("treats relations without new fields as legacy", () => {
    expect(usesLegacyRelationStyle(base)).toBe(true);
    expect(usesLegacyRelationStyle({ ...base, label: "说明" })).toBe(true);
    for (const extra of [{ line: "solid" }, { arrow: "none" }, { color: "#ef4444" }, { route: "curve" }, { bend: 0 }, { fromSide: "top" }, { toSide: "top" }] as Array<Partial<MindMapRelation>>) {
      expect(usesLegacyRelationStyle({ ...base, ...extra }), JSON.stringify(extra)).toBe(false);
    }
  });

  it("fills in the original look for missing or invalid values", () => {
    expect(resolveRelationStyle(base)).toEqual({ line: "dashed", arrow: "end", color: "#f59e0b", route: "curve" });
    expect(resolveRelationStyle({ ...base, line: "x", arrow: "y", color: "url(#a)", route: "z" } as unknown as MindMapRelation))
      .toEqual({ line: "dashed", arrow: "end", color: "#f59e0b", route: "curve" });
  });

  it("picks facing sides unless they are set", () => {
    const auto = buildRelationGeometry({ ...base, route: "orthogonal" }, left, right);
    expect(auto.path.startsWith("M100,20")).toBe(true);
    const fixed = buildRelationGeometry({ ...base, route: "orthogonal", fromSide: "top", toSide: "top" }, left, right);
    expect(fixed.path.startsWith("M50,0")).toBe(true);
  });
});

describe("text width estimate", () => {
  it("counts wide characters and emoji as one em", () => {
    expect(estimateTextWidth("一二三", 10)).toBe(30);
    expect(estimateTextWidth("😀", 10)).toBe(10);
    expect(estimateTextWidth("👨‍👩‍👧", 10)).toBe(30);
    expect(estimateTextWidth("abc", 10)).toBeLessThan(30);
    expect(estimateTextWidth("", 10)).toBe(0);
  });
});
