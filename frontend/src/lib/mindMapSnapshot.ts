import { branchColor, findMapTheme, levelStyle, type MindMapTheme } from "./diagram/mindMapThemes";
import { nodePicture, pictureSize, textRuns } from "./diagram/nodeContent";
import type { FlowDiagram, MindMapBoundary, MindMapData, MindMapNode, MindMapRelation } from "@/types";
import { ATTACHMENT_ROW_HEIGHT, getAttachmentNames, layoutAttachmentCaption, renderAttachmentCaption } from "@/lib/diagram/attachments";
import { CONNECTOR_LABEL_FONT_SIZE, getConnectorExtent, getConnectorLabelPlacement } from "@/lib/diagram/connector";
import { isFlowchartData } from "@/lib/diagram/flowData";
import { buildFlowSnapshot, FLOW_EXPORT_TEXT_COLOR, renderFlowSnapshotBody } from "@/lib/diagram/flowSnapshot";
import { DIAGRAM_FONT_FAMILY, escapeXml, safeColor } from "@/lib/diagram/svg";
import type { MindMapNodeStyle } from "@/lib/mindMapAppearance";
import { getMarkerInnerSvg, resolveMindMapMarkers } from "@/lib/mindMapMarkers";
import {
  getMarkerRowWidth,
  getMindMapNodeIconWidth,
  MARKER_ICON_GAP,
  MARKER_ICON_SIZE,
  measureMindMapNode,
  MINDMAP_SNAPSHOT_METRICS,
} from "@/lib/mindMapNodeMetrics";
import {
  buildRelationGeometry,
  DEFAULT_RELATION_COLOR,
  resolveRelationStyle,
  usesLegacyRelationStyle,
} from "@/lib/mindMapRelationGeometry";
import { computeLayoutBounds } from "@/lib/mindmapViewport";

const NODE_H = MINDMAP_SNAPSHOT_METRICS.height;
const H_GAP = 52;
const V_GAP = 14;
const TEXT_INSET = 13;
/** 自动宽度的节点为附件名最多加宽到这里。 */
const MAX_CAPTION_WIDTH = 200;
const DEFAULT_MAX_NODES = 240;

const DEPTH_COLORS = [
  { bg: "#6366f1", text: "#ffffff", border: "#4f46e5" },
  { bg: "#eef2ff", text: "#374151", border: "#c7d2fe" },
  { bg: "#f8fafc", text: "#374151", border: "#e2e8f0" },
  { bg: "#fafafa", text: "#374151", border: "#e5e7eb" },
];

export interface MindMapSnapshotNode {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  parentId: string | null;
  style?: MindMapNode["style"];
  branchColor?: string;
  markers?: string[];
  textMarks?: MindMapNode["textMarks"];
  picture?: { width: number; height: number; url: string };
  /** 只有文件名，没有编号和地址。 */
  attachmentNames?: string[];
}

export interface MindMapSnapshotEdge {
  fromId: string;
  toId: string;
}

export interface MindMapSnapshot {
  nodes: MindMapSnapshotNode[];
  edges: MindMapSnapshotEdge[];
  relations: MindMapRelation[];
  boundaries: MindMapBoundary[];
  viewBox: string;
  bounds: { minX: number; minY: number; width: number; height: number };
  truncated: boolean;
  /** 节点已按完整文字加宽，渲染时不截断。 */
  fullText: boolean;
  /** 流程图内容；有值时上面的节点、分支、关系线和外框都是空的。 */
  flow?: FlowDiagram;
}

type MutableLayoutNode = MindMapSnapshotNode & {
  children: MutableLayoutNode[];
};

function nodeFontSize(depth: number): number {
  return depth === 0 ? 14 : 13;
}

function measureNode(node: MindMapNode, depth: number, fullText: boolean, attachmentNames: string[]) {
  const size = measureMindMapNode(
    { text: String(node.text || "未命名主题"), width: node.width },
    MINDMAP_SNAPSHOT_METRICS,
    {
      iconWidth: getMindMapNodeIconWidth(node, { markersOnly: true }),
      // 中心主题是粗体，多留一点宽度。
      fitText: fullText ? { fontSize: nodeFontSize(depth) * (depth === 0 ? 1.08 : 1) } : undefined,
    },
  );
  if (attachmentNames.length === 0) return size;
  const captionWidth = layoutAttachmentCaption(attachmentNames, MAX_CAPTION_WIDTH).width + TEXT_INSET * 2;
  return {
    width: node.width === undefined ? Math.max(size.width, captionWidth) : size.width,
    height: size.height + ATTACHMENT_ROW_HEIGHT,
  };
}

function subtreeHeight(node: MutableLayoutNode): number {
  if (node.children.length === 0) return node.height;
  const total = node.children.reduce(
    (sum, child, index) => sum + subtreeHeight(child) + (index > 0 ? V_GAP : 0),
    0,
  );
  return Math.max(node.height, total);
}

function layoutRight(node: MutableLayoutNode, x: number, centerY: number): void {
  node.x = x;
  node.y = centerY - node.height / 2;
  if (node.children.length === 0) return;
  const childX = x + node.width + H_GAP;
  const total = node.children.reduce(
    (sum, child, index) => sum + subtreeHeight(child) + (index > 0 ? V_GAP : 0),
    0,
  );
  let cursor = centerY - total / 2;
  for (const child of node.children) {
    const height = subtreeHeight(child);
    layoutRight(child, childX, cursor + height / 2);
    cursor += height + V_GAP;
  }
}

function layoutLeft(node: MutableLayoutNode, rightEdge: number, centerY: number): void {
  node.x = rightEdge - node.width;
  node.y = centerY - node.height / 2;
  if (node.children.length === 0) return;
  const childRightEdge = node.x - H_GAP;
  const total = node.children.reduce(
    (sum, child, index) => sum + subtreeHeight(child) + (index > 0 ? V_GAP : 0),
    0,
  );
  let cursor = centerY - total / 2;
  for (const child of node.children) {
    const height = subtreeHeight(child);
    layoutLeft(child, childRightEdge, cursor + height / 2);
    cursor += height + V_GAP;
  }
}

function flatten(root: MutableLayoutNode): MutableLayoutNode[] {
  const result = [root];
  for (const child of root.children) result.push(...flatten(child));
  return result;
}

// 静态快照在白底导出，预先混合画布的浅色底与描边，避免 SVG 阅读器依赖 CSS 变量。
function snapshotStyle(theme: MindMapTheme, depth: number, accent: string) {
  const level = levelStyle(theme, depth);
  if (level) return level;
  if (!depth) return { bg: theme.root, color: "#ffffff", border: theme.root };
  const tint = (amount: number) => "#" + [1, 3, 5].map(i => {
    const channel = parseInt(accent.slice(i, i + 2), 16);
    return Math.round(255 + (channel - 255) * amount).toString(16).padStart(2, "0");
  }).join("");
  return { bg: tint(depth === 1 ? .16 : .05), color: "#1f2937", border: tint(depth === 1 ? .46 : .26) };
}

function buildTree(
  node: MindMapNode,
  depth: number,
  parentId: string | null,
  budget: { remaining: number; truncated: boolean },
  fullText: boolean,
  images?: ReadonlyMap<string, string>,
  theme?: MindMapTheme,
  tone = 0,
): MutableLayoutNode | null {
  if (budget.remaining <= 0) {
    budget.truncated = true;
    return null;
  }
  budget.remaining -= 1;
  const attachmentNames = getAttachmentNames(node.attachments);
  const measured = measureNode(node, depth, fullText, attachmentNames);
  const file = images && nodePicture(node.attachments);
  const url = file && images?.get(file.id);
  const image = url && /^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(url) && pictureSize(node.attachments);
  const accent = theme && branchColor(theme, tone);
  const current: MutableLayoutNode = {
    ...(node.textMarks ? { textMarks: node.textMarks } : {}),
    ...(image && url ? { picture: { ...image, url } } : {}),
    id: String(node.id || `snapshot-${depth}-${budget.remaining}`),
    text: String(node.text || "未命名主题"),
    x: 0,
    y: 0,
    width: image ? Math.max(measured.width, image.width + 26) : measured.width,
    height: measured.height + (image ? image.height + 8 : 0),
    depth,
    parentId,
    style: theme && accent ? { ...snapshotStyle(theme, depth, accent), ...node.style } : node.style,
    branchColor: accent,
    markers: node.markers,
    ...(attachmentNames.length > 0 ? { attachmentNames } : {}),
    children: [],
  };
  if (!node.collapsed && Array.isArray(node.children)) {
    for (const [index, child] of node.children.entries()) {
      const built = buildTree(child, depth + 1, current.id, budget, fullText, images, theme, tone || index + 1);
      if (built) current.children.push(built);
      if (budget.remaining <= 0) {
        if (index < node.children.length - 1) budget.truncated = true;
        break;
      }
    }
  }
  return current;
}

function totalHeight(nodes: MutableLayoutNode[]): number {
  if (nodes.length === 0) return NODE_H;
  return nodes.reduce(
    (sum, node, index) => sum + subtreeHeight(node) + (index > 0 ? V_GAP : 0),
    0,
  );
}

function layoutSide(
  children: MutableLayoutNode[],
  direction: "left" | "right",
  root: MutableLayoutNode,
  centerY: number,
): void {
  if (children.length === 0) return;
  const total = totalHeight(children);
  let cursor = centerY - total / 2;
  for (const child of children) {
    const height = subtreeHeight(child);
    if (direction === "right") {
      layoutRight(child, root.x + root.width + H_GAP, cursor + height / 2);
    } else {
      layoutLeft(child, root.x - H_GAP, cursor + height / 2);
    }
    cursor += height + V_GAP;
  }
}

export function buildMindMapSnapshot(
  data: MindMapData,
  options: { maxNodes?: number; padding?: number; fullText?: boolean; images?: ReadonlyMap<string, string> } = {},
): MindMapSnapshot {
  if (isFlowchartData(data)) {
    const snapshot = buildFlowSnapshot(data.flow, { maxNodes: options.maxNodes ?? DEFAULT_MAX_NODES, padding: options.padding });
    return { nodes: [], edges: [], relations: [], boundaries: [], fullText: true, ...snapshot };
  }
  if (!data?.root) throw new Error("Invalid mind map data");
  const fullText = options.fullText === true;
  const budget = {
    // 导出传 Infinity 表示不限节点数；嵌入和分享仍有上限。
    remaining: options.maxNodes === Infinity
      ? Number.MAX_SAFE_INTEGER
      : Math.max(1, Math.min(options.maxNodes ?? DEFAULT_MAX_NODES, 1000)),
    truncated: false,
  };
  const root = buildTree(data.root, 0, null, budget, fullText, options.images, findMapTheme(data.theme));
  if (!root) throw new Error("Mind map root is missing");

  root.x = 0;
  const originalChildren = [...root.children];
  root.children = [];

  const left: MutableLayoutNode[] = [];
  const right: MutableLayoutNode[] = [];
  if (data.layout === "left-right" && originalChildren.length > 1) {
    originalChildren.forEach((child, index) => (index % 2 === 0 ? right : left).push(child));
  } else {
    right.push(...originalChildren);
  }

  const canvasHeight = Math.max(totalHeight(left), totalHeight(right), NODE_H);
  const centerY = canvasHeight / 2;
  root.y = centerY - root.height / 2;
  layoutSide(right, "right", root, centerY);
  layoutSide(left, "left", root, centerY);

  const nodes = [
    root,
    ...right.flatMap(flatten),
    ...left.flatMap(flatten),
  ];
  const visibleIds = new Set(nodes.map((node) => node.id));
  const edges: MindMapSnapshotEdge[] = [];
  for (const node of nodes) {
    if (node.parentId && visibleIds.has(node.parentId)) {
      edges.push({ fromId: node.parentId, toId: node.id });
    }
  }

  const relations = (data.relations || []).filter(
    (relation) => visibleIds.has(relation.fromId) && visibleIds.has(relation.toId),
  );

  const padding = Math.max(16, options.padding ?? 42);
  const rawBounds = computeLayoutBounds(nodes, padding);
  const styledRelations = relations.filter((relation) => !usesLegacyRelationStyle(relation));
  if (styledRelations.length > 0) {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const margin = 12;
    for (const relation of styledRelations) {
      const geometry = buildRelationGeometry(relation, byId.get(relation.fromId)!, byId.get(relation.toId)!);
      const extent = getConnectorExtent(geometry, relation.label);
      rawBounds.minX = Math.min(rawBounds.minX, extent.minX - margin);
      rawBounds.minY = Math.min(rawBounds.minY, extent.minY - margin);
      rawBounds.maxX = Math.max(rawBounds.maxX, extent.maxX + margin);
      rawBounds.maxY = Math.max(rawBounds.maxY, extent.maxY + margin);
    }
    rawBounds.width = rawBounds.maxX - rawBounds.minX;
    rawBounds.height = rawBounds.maxY - rawBounds.minY;
  }
  const viewBox = `${rawBounds.minX} ${rawBounds.minY} ${rawBounds.width} ${rawBounds.height}`;

  return {
    nodes: nodes.map(({ children, ...node }) => { void children; return node; }),
    edges,
    relations,
    boundaries: (data.boundaries || [])
      .map((boundary) => ({
        ...boundary,
        nodeIds: boundary.nodeIds.filter((id) => visibleIds.has(id)),
      }))
      .filter((boundary) => boundary.nodeIds.length >= 2),
    viewBox,
    bounds: {
      minX: rawBounds.minX,
      minY: rawBounds.minY,
      width: rawBounds.width,
      height: rawBounds.height,
    },
    truncated: budget.truncated,
    fullText,
  };
}

function colorForNode(node: MindMapSnapshotNode) {
  const fallback = DEPTH_COLORS[Math.min(node.depth, DEPTH_COLORS.length - 1)];
  return {
    bg: safeColor(node.style?.bg, fallback.bg),
    text: safeColor(node.style?.color, fallback.text),
    border: safeColor(node.style?.border, fallback.border),
  };
}

function edgePath(from: MindMapSnapshotNode, to: MindMapSnapshotNode): string {
  const toIsLeft = to.x + to.width < from.x;
  const x1 = toIsLeft ? from.x : from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = toIsLeft ? to.x + to.width : to.x;
  const y2 = to.y + to.height / 2;
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
}

function displayText(node: MindMapSnapshotNode, iconWidth: number): string {
  const approxChars = Math.max(4, Math.floor((node.width - 26 - iconWidth) / 7.2));
  return node.text.length > approxChars ? `${node.text.slice(0, Math.max(1, approxChars - 1))}…` : node.text;
}

function renderMarkers(node: MindMapSnapshotNode): string {
  const scale = MARKER_ICON_SIZE / 16;
  const y = node.y + (NODE_H - MARKER_ICON_SIZE) / 2;
  return resolveMindMapMarkers(node.markers).map((marker, index) => {
    const x = node.x + TEXT_INSET + index * (MARKER_ICON_SIZE + MARKER_ICON_GAP);
    return `<g data-mindmap-marker="${escapeXml(marker.id)}" transform="translate(${x} ${y}) scale(${scale})">${getMarkerInnerSvg(marker)}</g>`;
  }).join("");
}

function renderStyledRelation(
  relation: MindMapRelation,
  from: MindMapSnapshotNode,
  to: MindMapSnapshotNode,
  strokeScaling: string,
): string {
  const style = resolveRelationStyle(relation);
  const geometry = buildRelationGeometry(relation, from, to);
  const dash = style.line === "dashed" ? ' stroke-dasharray="6 3"' : "";
  const arrows = geometry.arrows.map((path) => `<path d="${path}" fill="${style.color}"/>`).join("");
  let label = "";
  if (relation.label) {
    const placement = getConnectorLabelPlacement(geometry.label);
    const color = style.color === DEFAULT_RELATION_COLOR ? "#b45309" : style.color;
    label = `<text x="${placement.x}" y="${placement.y}" text-anchor="${placement.textAnchor}" font-family="${DIAGRAM_FONT_FAMILY}" font-size="${CONNECTOR_LABEL_FONT_SIZE}" fill="${color}">${escapeXml(relation.label)}</text>`;
  }
  return `<g><path d="${geometry.path}" fill="none" stroke="${style.color}" stroke-width="1.8"${dash}${strokeScaling}/>${arrows}${label}</g>`;
}

/** 图形主体，不含外层 svg 标签；嵌入快照和文件导出共用。 */
export function renderMindMapSnapshotBody(
  snapshot: MindMapSnapshot,
  options: { nodeStyle?: MindMapNodeStyle; scaleStrokes?: boolean } = {},
): string {
  if (snapshot.flow) return renderFlowSnapshotBody(snapshot.flow, options);
  const byId = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const strokeScaling = options.scaleStrokes ? "" : ' vector-effect="non-scaling-stroke"';

  const boundaries = snapshot.boundaries.map((boundary) => {
    const nodes = boundary.nodeIds.map((id) => byId.get(id)).filter(Boolean) as MindMapSnapshotNode[];
    if (nodes.length < 2) return "";
    const pad = 14;
    const minX = Math.min(...nodes.map((node) => node.x)) - pad;
    const minY = Math.min(...nodes.map((node) => node.y)) - pad;
    const maxX = Math.max(...nodes.map((node) => node.x + node.width)) + pad;
    const maxY = Math.max(...nodes.map((node) => node.y + node.height)) + pad;
    const color = safeColor(boundary.color, "#6366f1");
    return `<g><rect x="${minX}" y="${minY}" width="${maxX - minX}" height="${maxY - minY}" rx="10" fill="none" stroke="${color}" stroke-width="1.5" stroke-dasharray="7 4"/>${boundary.label ? `<text x="${minX + 8}" y="${minY - 5}" font-size="11" fill="${color}">${escapeXml(boundary.label)}</text>` : ""}</g>`;
  }).join("");

  const edges = snapshot.edges.map((edge) => {
    const from = byId.get(edge.fromId);
    const to = byId.get(edge.toId);
    return from && to
      ? `<path d="${edgePath(from, to)}" fill="none" stroke="${safeColor(to.branchColor, "#94a3b8")}" stroke-opacity="0.58" stroke-width="1.6"${strokeScaling}/>`
      : "";
  }).join("");

  const relations = snapshot.relations.map((relation) => {
    const from = byId.get(relation.fromId);
    const to = byId.get(relation.toId);
    if (!from || !to) return "";
    if (!usesLegacyRelationStyle(relation)) return renderStyledRelation(relation, from, to, strokeScaling);
    const fx = from.x + from.width / 2;
    const fy = from.y + from.height / 2;
    const tx = to.x + to.width / 2;
    const ty = to.y + to.height / 2;
    const mx = (fx + tx) / 2;
    const my = (fy + ty) / 2 - 36;
    return `<g><path d="M${fx},${fy} Q${mx},${my} ${tx},${ty}" fill="none" stroke="#f59e0b" stroke-width="1.8" stroke-dasharray="6 3"${strokeScaling}/>${relation.label ? `<text x="${mx}" y="${my - 6}" text-anchor="middle" font-size="11" fill="#b45309">${escapeXml(relation.label)}</text>` : ""}</g>`;
  }).join("");

  const nodes = snapshot.nodes.map((node) => {
    // 简洁样式只保留中心主题的卡片，与画布一致。
    const color = options.nodeStyle === "minimal" && node.depth > 0
      ? { bg: "transparent", text: "#374151", border: "none" }
      : colorForNode(node);
    const fontSize = nodeFontSize(node.depth);
    const fontWeight = node.depth === 0 ? 700 : 500;
    const iconWidth = getMarkerRowWidth(node.markers);
    const textX = node.x + TEXT_INSET + iconWidth;
    const textY = node.y + NODE_H / 2 + 4.5;
    const text = snapshot.fullText ? node.text : displayText(node, iconWidth);
    const label = node.textMarks ? textRuns(text, node.textMarks).map(run => {
      // 高亮底色上使用深色默认文字，避免中心节点默认白字与浅黄底混在一起。
      const fill = run.color ?? (run.highlight ? "#18181b" : undefined);
      const attrs = [
        run.bold && 'font-weight="800"', run.italic && 'font-style="italic"',
        run.strike && 'text-decoration="line-through"', fill && `fill="${fill}"`,
        run.highlight && 'stroke="#fde68a" stroke-width="4" stroke-linejoin="round" paint-order="stroke"',
      ].filter(Boolean).join(" ");
      return attrs ? `<tspan ${attrs}>${escapeXml(run.text)}</tspan>` : escapeXml(run.text);
    }).join("") : escapeXml(text);
    const image = node.picture;
    const preview = image
      ? `<image x="${node.x + (node.width - image.width) / 2}" y="${node.y + node.height - image.height - 8}" width="${image.width}" height="${image.height}" href="${escapeXml(image.url)}" preserveAspectRatio="xMidYMid meet"/>`
      : "";
    const names = node.attachmentNames ?? [];
    const attachments = names.length > 0
      ? renderAttachmentCaption(
        layoutAttachmentCaption(names, node.width - TEXT_INSET * 2),
        { x: node.x + TEXT_INSET, y: node.y + NODE_H - 8 },
        color.text,
      )
      : "";
    return `<g data-mindmap-node-id="${escapeXml(node.id)}"><title>${escapeXml([node.text, ...names].join("\n"))}</title><rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="11" fill="${color.bg}" stroke="${color.border}" stroke-width="1"/>${renderMarkers(node)}<text x="${textX}" y="${textY}" font-family="${DIAGRAM_FONT_FAMILY}" font-size="${fontSize}" font-weight="${fontWeight}" fill="${color.text}">${label}</text>${attachments}${preview}</g>`;
  }).join("");

  return `${boundaries}${edges}${relations}${nodes}`;
}

export function mindMapSnapshotToSvg(
  snapshot: MindMapSnapshot,
  options: { title?: string; background?: string; className?: string } = {},
): string {
  const background = options.background ? safeColor(options.background, "#ffffff") : "";
  const className = escapeXml(options.className || "nowen-mindmap-snapshot");
  const title = escapeXml(options.title || "思维导图");
  // 没有底色的流程图文字默认跟随页面颜色；自带白底时要固定成深色。
  const color = snapshot.flow && background ? ` color="${FLOW_EXPORT_TEXT_COLOR}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${color} class="${className}" data-nowen-mindmap-snapshot="1" role="img" aria-label="${title}" viewBox="${snapshot.viewBox}" preserveAspectRatio="xMidYMid meet" width="100%" height="100%">${background ? `<rect x="${snapshot.bounds.minX}" y="${snapshot.bounds.minY}" width="${snapshot.bounds.width}" height="${snapshot.bounds.height}" fill="${background}"/>` : ""}<title>${title}</title>${renderMindMapSnapshotBody(snapshot)}</svg>`;
}

export function parseMindMapSnapshotData(raw: string): MindMapData | null {
  try {
    const parsed = JSON.parse(raw) as MindMapData;
    if (!parsed?.root || !Array.isArray(parsed.root.children)) return null;
    return parsed;
  } catch {
    return null;
  }
}
