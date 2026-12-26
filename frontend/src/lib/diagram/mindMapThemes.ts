import type { MindMapData, MindMapNode } from "@/types";

export interface MindMapTheme {
  name: string;
  root: string;
  branches: string[];
  /** 旧版的五款单色主题按深度取色。 */
  levels?: Required<NonNullable<MindMapNode["style"]>>[];
}

export const MIND_MAP_THEMES: MindMapTheme[] = [
  { name: "Spectrum", root: "#6954db", branches: ["#4684ef", "#0eae90", "#f37a54", "#a064ea", "#e85492", "#13a5ce"] },
  { name: "Ocean", root: "#116692", branches: ["#168bbd", "#0aa99a", "#457be0", "#2ca6d4", "#498dad", "#26b78b"] },
  { name: "Orchard", root: "#387348", branches: ["#73a335", "#e69723", "#399e73", "#d47741", "#479a91", "#95ab39"] },
  { name: "Sakura", root: "#b13e71", branches: ["#e9679e", "#bd77d9", "#ed8877", "#a381ce", "#df5f78", "#f39858"] },
  { name: "Aurora", root: "#5040a8", branches: ["#855ddb", "#14afad", "#567be8", "#c15ed0", "#389cc7", "#4ebc89"] },
  { name: "Harvest", root: "#a34b27", branches: ["#de6933", "#d29a18", "#c65651", "#a28c36", "#bc7146", "#ef8c3f"] },
  { name: "Ink", root: "#374454", branches: ["#60738d", "#518987", "#927d70", "#827695", "#587e99", "#828966"] },
  { name: "Indigo", root: "#6366f1", branches: ["#6366f1"], levels: [
    { bg: "#6366f1", color: "#fff", border: "#4f46e5" },
    { bg: "#eef2ff", color: "#374151", border: "#c7d2fe" },
    { bg: "#e0e7ff", color: "#374151", border: "#a5b4fc" },
  ] },
  { name: "Emerald", root: "#10b981", branches: ["#10b981"], levels: [
    { bg: "#10b981", color: "#fff", border: "#059669" },
    { bg: "#ecfdf5", color: "#374151", border: "#a7f3d0" },
    { bg: "#d1fae5", color: "#374151", border: "#6ee7b7" },
  ] },
  { name: "Sunset", root: "#f97316", branches: ["#f97316"], levels: [
    { bg: "#f97316", color: "#fff", border: "#ea580c" },
    { bg: "#fff7ed", color: "#374151", border: "#fed7aa" },
    { bg: "#ffedd5", color: "#374151", border: "#fdba74" },
  ] },
  { name: "Rose", root: "#f43f5e", branches: ["#f43f5e"], levels: [
    { bg: "#f43f5e", color: "#fff", border: "#e11d48" },
    { bg: "#fff1f2", color: "#374151", border: "#fecdd3" },
    { bg: "#ffe4e6", color: "#374151", border: "#fda4af" },
  ] },
  { name: "Dark", root: "#18181b", branches: ["#a1a1aa"], levels: [
    { bg: "#18181b", color: "#fafafa", border: "#3f3f46" },
    { bg: "#27272a", color: "#e4e4e7", border: "#3f3f46" },
    { bg: "#3f3f46", color: "#fafafa", border: "#52525b" },
  ] },
];

export const DEFAULT_MAP_THEME = MIND_MAP_THEMES[0];

export function findMapTheme(name?: string) {
  return MIND_MAP_THEMES.find(theme => theme.name === name);
}

export function branchColor(theme: MindMapTheme, tone: number) {
  return tone ? theme.branches[(tone - 1) % theme.branches.length] : theme.root;
}

export function levelStyle(theme: MindMapTheme, depth: number) {
  return theme.levels?.[Math.min(depth, theme.levels.length - 1)];
}

/** 旧版会把主题色直接写进每个节点。只识别该主题完整匹配的三色组合，保留手动选色。 */
export function manualStyle(node: MindMapNode | undefined, theme?: MindMapTheme) {
  const style = node?.style;
  if (style && theme?.levels?.some(level =>
    level.bg === style.bg && level.color === style.color && level.border === style.border
  )) return undefined;
  return style;
}

export function changeMapTheme(data: MindMapData, next: MindMapTheme): MindMapData {
  const previous = findMapTheme(data.theme);
  if (next === previous) return data;
  function stripLegacyColors(node: MindMapNode): MindMapNode {
    return { ...node, style: manualStyle(node, previous), children: (node.children ?? []).map(stripLegacyColors) };
  }
  return { ...data, theme: next.name, root: previous?.levels ? stripLegacyColors(data.root) : data.root };
}
