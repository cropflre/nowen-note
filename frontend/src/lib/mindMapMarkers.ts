/** 节点标记的唯一注册表：画布、面板、静态快照和导出都从这里取图形。 */
export type MindMapMarkerGroupId = "priority" | "progress" | "flag" | "star" | "arrow" | "emoji" | "symbol";

export interface MindMapMarker {
  id: string;
  group: MindMapMarkerGroupId;
  labelKey: string;
  /** 文案插值，例如优先级数字、颜色名的翻译键。 */
  labelValue?: string;
  labelColorKey?: string;
  /** 16×16 画布里的 SVG 片段；表情标记没有，直接显示字符。 */
  svg?: string;
  emoji?: string;
}

export interface MindMapMarkerGroup {
  id: MindMapMarkerGroupId;
  labelKey: string;
  /** 同组只能选一个。 */
  exclusive: boolean;
  markers: MindMapMarker[];
}

export const MAX_MARKERS_PER_NODE = 8;

const WHITE_STROKE = 'stroke="white" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"';

const disc = (color: string, inner: string) => `<circle cx="8" cy="8" r="7" fill="${color}"/>${inner}`;
const glyph = (char: string) =>
  `<text x="8" y="11.5" text-anchor="middle" font-size="10" font-weight="bold" font-family="sans-serif" fill="white">${char}</text>`;

const PRIORITY_COLORS = ["#ef4444", "#f97316", "#f59e0b", "#3b82f6", "#6366f1", "#8b5cf6", "#14b8a6", "#64748b", "#94a3b8"];

const COLORS = [
  ["red", "#ef4444"],
  ["orange", "#f97316"],
  ["yellow", "#eab308"],
  ["green", "#22c55e"],
  ["blue", "#3b82f6"],
  ["purple", "#8b5cf6"],
  ["gray", "#64748b"],
] as const;

const PROGRESS_RING = '<circle cx="8" cy="8" r="6.5" fill="white" stroke="#3b82f6" stroke-width="1.5"/>';
const PROGRESS_SVGS: Record<string, string> = {
  "0": PROGRESS_RING,
  "25": `${PROGRESS_RING}<path d="M8 8V3.4A4.6 4.6 0 0 1 12.6 8Z" fill="#3b82f6"/>`,
  "50": `${PROGRESS_RING}<path d="M8 3.4A4.6 4.6 0 0 1 8 12.6Z" fill="#3b82f6"/>`,
  "75": `${PROGRESS_RING}<path d="M8 8V3.4A4.6 4.6 0 1 1 3.4 8Z" fill="#3b82f6"/>`,
  "100": disc("#3b82f6", `<path d="M4.8 8.2l2.2 2.2 4.2-4.6" ${WHITE_STROKE}/>`),
};

const ARROW_UP = `<path d="M8 11.8V4.6M5 7.4l3-3 3 3" ${WHITE_STROKE}/>`;
const arrow = (angle: number) => disc("#0ea5e9", angle === 0 ? ARROW_UP : `<g transform="rotate(${angle} 8 8)">${ARROW_UP}</g>`);

/** 原有六个标记的图形保持不变，老数据继续按原样显示。 */
const LEGACY_SYMBOLS: Array<[id: string, labelKey: string, svg: string]> = [
  ["done", "mindMap.markerDone", '<circle cx="8" cy="8" r="7" fill="#22c55e"/><path d="M5 8l2 2 4-4" stroke="white" stroke-width="1.5" fill="none"/>'],
  ["todo", "mindMap.markerTodo", '<circle cx="8" cy="8" r="7" fill="#e5e7eb" stroke="#9ca3af" stroke-width="1"/><path d="M5 8h6M8 5v6" stroke="#9ca3af" stroke-width="1.5" fill="none"/>'],
  ["priority-high", "mindMap.markerPriorityHigh", '<circle cx="8" cy="8" r="7" fill="#ef4444"/><text x="8" y="11" text-anchor="middle" font-size="10" font-weight="bold" fill="white">!</text>'],
  ["warning", "mindMap.markerWarning", '<path d="M8 1l7 14H1z" fill="#f59e0b"/><text x="8" y="12" text-anchor="middle" font-size="10" font-weight="bold" fill="white">!</text>'],
  ["idea", "mindMap.markerIdea", '<circle cx="8" cy="8" r="7" fill="#8b5cf6"/><text x="8" y="11" text-anchor="middle" font-size="10" fill="white">★</text>'],
  ["pin", "mindMap.markerPin", '<circle cx="8" cy="8" r="7" fill="#06b6d4"/><path d="M8 4v5M6 9l2 3 2-3" stroke="white" stroke-width="1.5" fill="none"/>'],
];

const SYMBOLS: Array<[name: string, svg: string]> = [
  ["question", disc("#3b82f6", glyph("?"))],
  ["info", disc("#0ea5e9", glyph("i"))],
  ["cross", disc("#ef4444", `<path d="M5.4 5.4l5.2 5.2M10.6 5.4l-5.2 5.2" ${WHITE_STROKE}/>`)],
  ["forbidden", disc("#dc2626", `<path d="M4.6 8h6.8" ${WHITE_STROKE}/>`)],
  ["heart", '<path d="M8 14S1.6 10.2 1.6 5.8A3.4 3.4 0 0 1 8 4.2a3.4 3.4 0 0 1 6.4 1.6C14.4 10.2 8 14 8 14z" fill="#f43f5e"/>'],
  ["bolt", '<path d="M9.2 1.2L3.4 9h3.8l-.6 5.8L12.6 7H8.6z" fill="#eab308"/>'],
  ["lock", disc("#475569", '<path d="M5.8 7.4V6.2a2.2 2.2 0 0 1 4.4 0v1.2" stroke="white" stroke-width="1.3" fill="none"/><path d="M4.9 7.2h6.2v4.2H4.9z" fill="white"/>')],
  ["clock", disc("#0d9488", `<path d="M8 4.6V8l2.3 1.6" ${WHITE_STROKE}/>`)],
  ["user", disc("#6366f1", '<circle cx="8" cy="6.2" r="2.1" fill="white"/><path d="M4.4 12a3.6 3.6 0 0 1 7.2 0z" fill="white"/>')],
  ["money", disc("#16a34a", glyph("¥"))],
];

const EMOJIS = [
  "😀", "😄", "😊", "😍", "😎", "🤔", "😮", "😢", "😡", "👍", "👎", "👏",
  "🙏", "💪", "👀", "🎉", "🔥", "💡", "❤️", "✅", "❌", "⚠️", "🚀", "🎯",
];

export const MINDMAP_MARKER_GROUPS: readonly MindMapMarkerGroup[] = [
  {
    id: "priority",
    labelKey: "diagram.markers.groups.priority",
    exclusive: true,
    markers: PRIORITY_COLORS.map((color, index) => ({
      id: `priority:${index + 1}`,
      group: "priority",
      labelKey: "diagram.markers.priority",
      labelValue: String(index + 1),
      svg: disc(color, glyph(String(index + 1))),
    })),
  },
  {
    id: "progress",
    labelKey: "diagram.markers.groups.progress",
    exclusive: true,
    markers: Object.keys(PROGRESS_SVGS).map((value) => ({
      id: `progress:${value}`,
      group: "progress",
      labelKey: "diagram.markers.progress",
      labelValue: value,
      svg: PROGRESS_SVGS[value],
    })),
  },
  {
    id: "flag",
    labelKey: "diagram.markers.groups.flag",
    exclusive: false,
    markers: COLORS.map(([name, color]) => ({
      id: `flag:${name}`,
      group: "flag",
      labelKey: "diagram.markers.flag",
      labelColorKey: `diagram.colors.${name}`,
      svg: `<path d="M4.6 2.2h8.2l-2.1 3 2.1 3H4.6z" fill="${color}"/><path d="M4 1.6v12.8" stroke="#64748b" stroke-width="1.4" stroke-linecap="round" fill="none"/>`,
    })),
  },
  {
    id: "star",
    labelKey: "diagram.markers.groups.star",
    exclusive: false,
    markers: COLORS.map(([name, color]) => ({
      id: `star:${name}`,
      group: "star",
      labelKey: "diagram.markers.star",
      labelColorKey: `diagram.colors.${name}`,
      svg: `<path d="M8 1.2l2.1 4.3 4.7.7-3.4 3.3.8 4.7L8 12l-4.2 2.2.8-4.7L1.2 6.2l4.7-.7z" fill="${color}"/>`,
    })),
  },
  {
    id: "arrow",
    labelKey: "diagram.markers.groups.arrow",
    exclusive: false,
    markers: ([
      ["up", arrow(0)],
      ["up-right", arrow(45)],
      ["right", arrow(90)],
      ["down-right", arrow(135)],
      ["down", arrow(180)],
      ["left", arrow(270)],
      ["both", disc("#0ea5e9", `<path d="M4.2 8h7.6M6.2 5.8L4 8l2.2 2.2M9.8 5.8L12 8l-2.2 2.2" ${WHITE_STROKE}/>`)],
      ["loop", disc("#0ea5e9", `<path d="M11.4 8A3.4 3.4 0 1 1 10 5.2M10.4 3.4v2.2H8.2" ${WHITE_STROKE}/>`)],
    ] as const).map(([name, svg]) => ({
      id: `arrow:${name}`,
      group: "arrow" as const,
      labelKey: `diagram.markers.arrows.${name}`,
      svg,
    })),
  },
  {
    id: "emoji",
    labelKey: "diagram.markers.groups.emoji",
    exclusive: false,
    markers: EMOJIS.map((emoji) => ({
      id: `emoji:${emoji}`,
      group: "emoji",
      labelKey: "diagram.markers.emoji",
      labelValue: emoji,
      emoji,
    })),
  },
  {
    id: "symbol",
    labelKey: "diagram.markers.groups.symbol",
    exclusive: false,
    markers: [
      ...LEGACY_SYMBOLS.map(([id, labelKey, svg]) => ({ id, group: "symbol" as const, labelKey, svg })),
      ...SYMBOLS.map(([name, svg]) => ({
        id: `symbol:${name}`,
        group: "symbol" as const,
        labelKey: `diagram.markers.symbols.${name}`,
        svg,
      })),
    ],
  },
];

const MARKER_BY_ID = new Map(MINDMAP_MARKER_GROUPS.flatMap((group) => group.markers).map((marker) => [marker.id, marker]));
const EXCLUSIVE_GROUPS = new Set(MINDMAP_MARKER_GROUPS.filter((group) => group.exclusive).map((group) => group.id));

/** 能显示的标记，按添加顺序；不认识的 id（可能来自更新的版本）只是不显示。 */
export function resolveMindMapMarkers(markers: unknown): MindMapMarker[] {
  if (!Array.isArray(markers)) return [];
  const resolved: MindMapMarker[] = [];
  for (const id of markers) {
    const marker = typeof id === "string" ? MARKER_BY_ID.get(id) : undefined;
    if (marker && !resolved.includes(marker)) resolved.push(marker);
    if (resolved.length >= MAX_MARKERS_PER_NODE) break;
  }
  return resolved;
}

export interface ToggleMarkerResult {
  markers: string[];
  limitReached: boolean;
}

/** 再点一次取消；优先级、进度同组互斥，直接替换原来的那个。 */
export function toggleMindMapMarker(current: unknown, id: string): ToggleMarkerResult {
  const markers = Array.isArray(current) ? current.filter((item): item is string => typeof item === "string") : [];
  const marker = MARKER_BY_ID.get(id);
  if (!marker) return { markers, limitReached: false };
  if (markers.includes(id)) return { markers: markers.filter((item) => item !== id), limitReached: false };

  if (EXCLUSIVE_GROUPS.has(marker.group)) {
    const sameGroup = (item: string) => MARKER_BY_ID.get(item)?.group === marker.group;
    const index = markers.findIndex(sameGroup);
    if (index >= 0) {
      return {
        markers: markers.flatMap((item, position) => {
          if (position === index) return [id];
          return sameGroup(item) ? [] : [item];
        }),
        limitReached: false,
      };
    }
  }
  if (resolveMindMapMarkers(markers).length >= MAX_MARKERS_PER_NODE) return { markers, limitReached: true };
  return { markers: [...markers, id], limitReached: false };
}

/** 16×16 画布里的完整内容，供 `<svg viewBox="0 0 16 16">` 或静态 SVG 使用。 */
export function getMarkerInnerSvg(marker: MindMapMarker): string {
  return marker.svg ?? `<text x="8" y="12.6" text-anchor="middle" font-size="13">${marker.emoji ?? ""}</text>`;
}
