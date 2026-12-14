export type MindMapNodeStyle = "card" | "minimal";

/** 当前打开的脑图换了节点样式；detail 为 { activeId, nodeStyle }。 */
export const MINDMAP_APPEARANCE_EVENT = "nowen:mindmap-appearance-state";

export interface MindMapAppearance {
  nodeStyle?: MindMapNodeStyle;
  [key: string]: unknown;
}

export interface MindMapDocument extends Record<string, unknown> {
  root?: {
    id?: string;
    text?: string;
    [key: string]: unknown;
  };
  appearance?: MindMapAppearance;
}

export function parseMindMapDocument(value: unknown): MindMapDocument | null {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as MindMapDocument
        : null;
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as MindMapDocument
    : null;
}

export function getMindMapNodeStyle(
  document: { appearance?: MindMapAppearance } | null | undefined,
): MindMapNodeStyle {
  return document?.appearance?.nodeStyle === "minimal" ? "minimal" : "card";
}

export function withMindMapNodeStyle(
  document: MindMapDocument,
  nodeStyle: MindMapNodeStyle,
): MindMapDocument {
  return {
    ...document,
    appearance: {
      ...(document.appearance || {}),
      nodeStyle,
    },
  };
}

/**
 * The current editor does not know about the optional appearance field yet. Merge the active
 * style into every autosave payload so an ordinary node edit cannot accidentally remove it.
 */
export function preserveMindMapNodeStyleInSerializedData(
  serializedData: string,
  fallbackStyle: MindMapNodeStyle,
): string {
  const document = parseMindMapDocument(serializedData);
  if (!document) return serializedData;
  if (document.appearance?.nodeStyle === "card" || document.appearance?.nodeStyle === "minimal") {
    return serializedData;
  }
  return JSON.stringify(withMindMapNodeStyle(document, fallbackStyle));
}
