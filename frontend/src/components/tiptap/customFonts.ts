import { api } from "@/lib/api";

export interface EditorCustomFontItem {
  id: string;
  name: string;
}

export let cachedEditorCustomFonts: EditorCustomFontItem[] = [];
let cachedEditorCustomFontsFetchedAt = 0;
let inflightEditorCustomFontsPromise: Promise<EditorCustomFontItem[]> | null = null;
const CUSTOM_FONTS_CACHE_TTL_MS = 60_000;

export function ensureCustomFontFaceInjected(fontId: string): void {
  if (typeof document === "undefined" || !fontId) return;
  const styleId = `font-face-${fontId}`;
  if (document.getElementById(styleId)) return;
  const fontFaceName = `CustomFont-${fontId.slice(0, 8)}`;
  const style = document.createElement("style");
  style.id = styleId;
  style.textContent = `@font-face { font-family: '${fontFaceName}'; src: url('${api.getFontFileUrl(fontId)}'); font-display: swap; }`;
  document.head.appendChild(style);
}

export async function loadEditorCustomFonts(force = false): Promise<EditorCustomFontItem[]> {
  const now = Date.now();
  if (!force && cachedEditorCustomFontsFetchedAt > 0 && now - cachedEditorCustomFontsFetchedAt < CUSTOM_FONTS_CACHE_TTL_MS) {
    cachedEditorCustomFonts.forEach((font) => ensureCustomFontFaceInjected(font.id));
    return cachedEditorCustomFonts;
  }
  if (!inflightEditorCustomFontsPromise) {
    inflightEditorCustomFontsPromise = api.getFontsPublic()
      .then((fonts) => {
        const normalized = Array.isArray(fonts)
          ? fonts.map((font) => ({ id: font.id, name: font.name }))
          : [];
        cachedEditorCustomFonts = normalized;
        cachedEditorCustomFontsFetchedAt = Date.now();
        normalized.forEach((font) => ensureCustomFontFaceInjected(font.id));
        return normalized;
      })
      .catch(() => cachedEditorCustomFonts)
      .finally(() => {
        inflightEditorCustomFontsPromise = null;
      });
  }
  return inflightEditorCustomFontsPromise;
}

/**
 * 字体选择器（轻量 Popover）
 * - 支持常用中英文/衬线/等宽预设 + 站点已上传的自定义字体
 * - "默认字体"：清除当前选区的 fontFamily 属性
 * - 通过 onMouseDown preventDefault 防止编辑器 blur，保证设置字体后选区不丢失
 */
