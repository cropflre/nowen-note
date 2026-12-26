import { pictureSize } from "./diagram/nodeContent";
import type { MindMapNode } from "@/types";
import { getAttachmentNames } from "@/lib/diagram/attachments";
import { estimateTextWidth } from "@/lib/diagram/text";
import { resolveMindMapMarkers } from "@/lib/mindMapMarkers";

/** 画布和静态快照沿用各自的尺寸参数，但共用同一套计算。 */
export interface MindMapNodeMetrics {
  height: number;
  minWidth: number;
  charWidth: number;
  textPadding: number;
  maxAutoWidth: number;
}

export const MINDMAP_CANVAS_METRICS: MindMapNodeMetrics = {
  height: 36,
  minWidth: 80,
  charWidth: 14,
  textPadding: 32,
  maxAutoWidth: 260,
};

export const MINDMAP_SNAPSHOT_METRICS: MindMapNodeMetrics = {
  height: 38,
  minWidth: 88,
  charWidth: 13,
  textPadding: 34,
  maxAutoWidth: 280,
};

export const MINDMAP_NODE_MAX_WIDTH = 520;

export const MARKER_ICON_SIZE = 14;
export const MARKER_ICON_GAP = 2;
const MARKER_ROW_MARGIN = 4;
/** 画布上链接、备注、附件图标各自占用的宽度（图标 + 右边距）。 */
const LINK_ICON_WIDTH = 14;
const NOTE_ICON_WIDTH = 12;
const ATTACHMENT_ICON_WIDTH = 14;
/** 多个附件时回形针后面的数量。 */
const ATTACHMENT_COUNT_WIDTH = 14;

export function clampMindMapNodeWidth(width: number, metrics: MindMapNodeMetrics): number {
  return Math.max(metrics.minWidth, Math.min(Math.round(width), MINDMAP_NODE_MAX_WIDTH));
}

export function getMarkerRowWidth(markers: unknown): number {
  const count = resolveMindMapMarkers(markers).length;
  return count === 0 ? 0 : count * MARKER_ICON_SIZE + (count - 1) * MARKER_ICON_GAP + MARKER_ROW_MARGIN;
}

/** 文字前面的图标总宽；静态快照只画标记，链接、备注不画，附件另起一行。 */
export function getMindMapNodeIconWidth(
  node: Pick<MindMapNode, "markers" | "link" | "note" | "attachments">,
  options: { markersOnly?: boolean } = {},
): number {
  const attachments = options.markersOnly ? 0 : getAttachmentNames(node.attachments).length;
  return getMarkerRowWidth(node.markers)
    + (!options.markersOnly && node.link ? LINK_ICON_WIDTH : 0)
    + (!options.markersOnly && node.note ? NOTE_ICON_WIDTH : 0)
    + (attachments > 0 ? ATTACHMENT_ICON_WIDTH : 0)
    + (attachments > 1 ? ATTACHMENT_COUNT_WIDTH : 0);
}

export function measureMindMapNode(
  node: Pick<MindMapNode, "width" | "attachments"> & { text: string },
  metrics: MindMapNodeMetrics,
  options: { iconWidth?: number; fitText?: { fontSize: number } } = {},
): { width: number; height: number } {
  const iconWidth = options.iconWidth ?? 0;
  const autoWidth = Math.max(
    metrics.minWidth,
    Math.min(node.text.length * metrics.charWidth + metrics.textPadding, metrics.maxAutoWidth) + iconWidth,
  );
  let width = typeof node.width === "number" && Number.isFinite(node.width)
    ? clampMindMapNodeWidth(node.width, metrics)
    : autoWidth;
  // 导出要显示完整文字：放不下时加宽节点，而不是截断或溢出。
  if (options.fitText) {
    width = Math.max(
      width,
      Math.ceil(estimateTextWidth(node.text, options.fitText.fontSize) + metrics.textPadding - 8 + iconWidth),
    );
  }
  const image = pictureSize(node.attachments);
  return image
    ? { width: Math.max(width, image.width + 26), height: metrics.height + image.height + 8 }
    : { width, height: metrics.height };
}
