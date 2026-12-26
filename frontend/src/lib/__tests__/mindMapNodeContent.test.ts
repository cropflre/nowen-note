import { describe, expect, it } from "vitest";
import type { MindMapData, MindMapNode } from "@/types";
import { applyMark, pinPicture, rebaseMarks, textRuns } from "../diagram/nodeContent";
import { measureMindMapNode, MINDMAP_CANVAS_METRICS } from "../mindMapNodeMetrics";
import { buildMindMapSnapshot, mindMapSnapshotToSvg } from "../mindMapSnapshot";

const file = { id: "private-file-id", name: "题图.png", size: 432, mimeType: "image/png" };
const root: MindMapNode = { id: "root", text: "求解方程", children: [] };

describe("mind map branch content", () => {
  it("keeps overlapping selections separate and rebases marks when renaming", () => {
    const node = { ...root, textMarks: applyMark(root, { start: 0, end: 3 }, "bold") };
    node.textMarks = applyMark(node, { start: 2, end: 4 }, "color", "#c72645");
    expect(textRuns(root.text, node.textMarks)).toEqual([
      { start: 0, end: 2, text: "求解", bold: true },
      { start: 2, end: 3, text: "方", bold: true, color: "#c72645" },
      { start: 3, end: 4, text: "程", color: "#c72645" },
    ]);
    node.textMarks = applyMark(node, { start: 0, end: 3 }, "bold");
    expect(rebaseMarks(node, "练习：求解方程")).toEqual([{ start: 5, end: 7, color: "#c72645" }]);
    expect(applyMark(node, { start: 2, end: 4 }, "clear")).toBeUndefined();
  });

  it("keeps the original note reference when changing the displayed picture", () => {
    const attachments = pinPicture([{ ...file, noteKey: "old", previewWidth: 320 }], { ...file, id: "replacement" })!;
    expect(attachments[0]).toMatchObject({ noteKey: "old", id: file.id });
    expect(attachments[0].previewWidth).toBeUndefined();
    const measure = () => measureMindMapNode({ ...root, attachments }, MINDMAP_CANVAS_METRICS);
    expect(measure()).toEqual({ width: 346, height: 268 });
    attachments[1].previewHidden = true;
    expect(measure().height).toBe(MINDMAP_CANVAS_METRICS.height);
  });

  it("exports only explicitly supplied image pixels, preserving safe styles and hiding private references", () => {
    const data: MindMapData = { root: {
      ...root, attachments: [{ ...file, previewWidth: 240 }],
      textMarks: [{ start: 0, end: 2, italic: true, strike: true, highlight: true, color: '#fff" onload="bad' }],
    } };
    const image = "data:image/png;base64,AA==";
    const svg = (url?: string) => mindMapSnapshotToSvg(buildMindMapSnapshot(data, {
      images: url ? new Map([[file.id, url]]) : undefined,
    }));
    expect(svg()).toContain("题图.png");
    expect(svg()).not.toContain("<image");
    expect(svg("https://files.example/private?sig=xxx")).not.toContain("<image");
    expect(svg(image)).toContain(`href="${image}"`);
    expect(svg(image)).toContain('font-style="italic" text-decoration="line-through"');
    expect(svg(image)).toContain('fill="#18181b"');
    expect(svg(image)).not.toMatch(/onload|private-file-id/);
    data.root.attachments = [{ ...file, previewWidth: 240, previewHidden: true }];
    expect(svg(image)).not.toContain("<image");
  });
});
