import { describe, expect, it } from "vitest";
import {
  getMarkerInnerSvg,
  MAX_MARKERS_PER_NODE,
  MINDMAP_MARKER_GROUPS,
  resolveMindMapMarkers,
  toggleMindMapMarker,
} from "@/lib/mindMapMarkers";
import {
  getMindMapNodeIconWidth,
  measureMindMapNode,
  MINDMAP_CANVAS_METRICS,
  MINDMAP_SNAPSHOT_METRICS,
} from "@/lib/mindMapNodeMetrics";
import i18n from "@/i18n";

const all = MINDMAP_MARKER_GROUPS.flatMap((group) => group.markers);

describe("mind map marker registry", () => {
  it("has unique ids and keeps the original six markers", () => {
    expect(new Set(all.map((marker) => marker.id)).size).toBe(all.length);
    for (const id of ["done", "todo", "priority-high", "warning", "idea", "pin"]) {
      expect(resolveMindMapMarkers([id]).map((marker) => marker.id)).toEqual([id]);
    }
    expect(MINDMAP_MARKER_GROUPS.map((group) => group.id))
      .toEqual(["priority", "progress", "flag", "star", "arrow", "emoji", "symbol"]);
    expect(MINDMAP_MARKER_GROUPS.find((group) => group.id === "priority")!.markers).toHaveLength(9);
    expect(MINDMAP_MARKER_GROUPS.find((group) => group.id === "progress")!.markers.map((marker) => marker.id))
      .toEqual(["progress:0", "progress:25", "progress:50", "progress:75", "progress:100"]);
    expect(MINDMAP_MARKER_GROUPS.find((group) => group.id === "emoji")!.markers.length).toBeGreaterThanOrEqual(20);
  });

  it("draws every marker as well-formed SVG", () => {
    for (const marker of all) {
      const xml = new DOMParser().parseFromString(
        `<svg xmlns="http://www.w3.org/2000/svg">${getMarkerInnerSvg(marker)}</svg>`,
        "image/svg+xml",
      );
      expect(xml.querySelector("parsererror"), marker.id).toBeNull();
      expect(xml.documentElement.childElementCount, marker.id).toBeGreaterThan(0);
    }
  });

  it("has a label for every marker and group in both languages", () => {
    for (const lng of ["zh-CN", "en"]) {
      for (const key of [...MINDMAP_MARKER_GROUPS.map((group) => group.labelKey), ...all.map((marker) => marker.labelKey)]) {
        expect(i18n.exists(key, { lng, fallbackLng: [] }), `${lng}:${key}`).toBe(true);
      }
      for (const marker of all) {
        if (marker.labelColorKey) expect(i18n.exists(marker.labelColorKey, { lng, fallbackLng: [] }), marker.labelColorKey).toBe(true);
      }
    }
  });
});

describe("toggling markers on a node", () => {
  it("removes a marker on the second click", () => {
    expect(toggleMindMapMarker(undefined, "flag:red").markers).toEqual(["flag:red"]);
    expect(toggleMindMapMarker(["done", "flag:red"], "flag:red").markers).toEqual(["done"]);
    expect(toggleMindMapMarker(["priority:1"], "priority:1").markers).toEqual([]);
  });

  it("replaces priority and progress in place but allows several flags", () => {
    expect(toggleMindMapMarker(["flag:red", "priority:1", "done"], "priority:3").markers)
      .toEqual(["flag:red", "priority:3", "done"]);
    expect(toggleMindMapMarker(["progress:25", "priority:1"], "progress:75").markers)
      .toEqual(["progress:75", "priority:1"]);
    expect(toggleMindMapMarker(["flag:red"], "flag:blue").markers).toEqual(["flag:red", "flag:blue"]);
  });

  it("stops at the per-node limit without losing existing markers", () => {
    const full = ["priority:1", "flag:red", "flag:blue", "star:red", "star:blue", "done", "todo", "emoji:😀"];
    expect(full).toHaveLength(MAX_MARKERS_PER_NODE);
    expect(toggleMindMapMarker(full, "pin")).toEqual({ markers: full, limitReached: true });
    // 同组替换不算新增，取消也始终可用。
    expect(toggleMindMapMarker(full, "priority:2").limitReached).toBe(false);
    expect(toggleMindMapMarker(full, "priority:2").markers[0]).toBe("priority:2");
    expect(toggleMindMapMarker(full, "done").markers).not.toContain("done");
  });

  it("keeps markers written by a newer version and ignores unknown requests", () => {
    expect(toggleMindMapMarker(["future:1", "done"], "flag:red").markers).toEqual(["future:1", "done", "flag:red"]);
    expect(toggleMindMapMarker(["done"], "future:2")).toEqual({ markers: ["done"], limitReached: false });
    expect(resolveMindMapMarkers(["future:1", "done"]).map((marker) => marker.id)).toEqual(["done"]);
    expect(resolveMindMapMarkers("done")).toEqual([]);
    expect(resolveMindMapMarkers([null, 3, "done", "done"]).map((marker) => marker.id)).toEqual(["done"]);
  });
});

describe("node width with icons", () => {
  it("keeps the original size for nodes without icons", () => {
    expect(measureMindMapNode({ text: "分支" }, MINDMAP_CANVAS_METRICS)).toEqual({ width: 80, height: 36 });
    expect(measureMindMapNode({ text: "一二三四五六" }, MINDMAP_CANVAS_METRICS)).toEqual({ width: 116, height: 36 });
    expect(measureMindMapNode({ text: "x".repeat(60) }, MINDMAP_CANVAS_METRICS).width).toBe(260);
    expect(measureMindMapNode({ text: "x".repeat(60) }, MINDMAP_SNAPSHOT_METRICS)).toEqual({ width: 280, height: 38 });
    expect(measureMindMapNode({ text: "x", width: 9999 }, MINDMAP_CANVAS_METRICS).width).toBe(520);
  });

  it("adds room for markers, link and note icons", () => {
    const icons = { markers: ["done", "priority:1"], link: "https://example.com", note: "备注" };
    expect(getMindMapNodeIconWidth({ markers: ["done"] })).toBe(18);
    expect(getMindMapNodeIconWidth({ markers: ["future:1"] })).toBe(0);
    expect(getMindMapNodeIconWidth(icons)).toBe(34 + 14 + 12);
    expect(getMindMapNodeIconWidth(icons, { markersOnly: true })).toBe(34);
    const file = { id: "f", name: "合同.pdf", mimeType: "", size: 1 };
    expect(getMindMapNodeIconWidth({ ...icons, attachments: [file] })).toBe(34 + 14 + 12 + 14);
    expect(getMindMapNodeIconWidth({ ...icons, attachments: [file, { ...file, id: "g" }] })).toBe(34 + 14 + 12 + 28);
    expect(getMindMapNodeIconWidth({ ...icons, attachments: [file] }, { markersOnly: true })).toBe(34);
    const iconWidth = getMindMapNodeIconWidth(icons);
    expect(measureMindMapNode({ text: "一二三四五六" }, MINDMAP_CANVAS_METRICS, { iconWidth }).width).toBe(116 + iconWidth);
    // 手动拉过宽度的节点尊重用户设置。
    expect(measureMindMapNode({ text: "一二三四五六", width: 200 }, MINDMAP_CANVAS_METRICS, { iconWidth }).width).toBe(200);
  });

  it("widens the node instead of cutting text when exporting", () => {
    const text = "这是一段明显超过默认最大宽度的长文字，导出时必须完整显示出来";
    const width = measureMindMapNode({ text, width: 100 }, MINDMAP_SNAPSHOT_METRICS, { fitText: { fontSize: 13 } }).width;
    expect(width).toBeGreaterThan(text.length * 13);
    expect(measureMindMapNode({ text: "短" }, MINDMAP_SNAPSHOT_METRICS, { fitText: { fontSize: 13 } }).width).toBe(88);
  });
});
