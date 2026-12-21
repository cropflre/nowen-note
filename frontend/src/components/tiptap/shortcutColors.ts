const LAST_TEXT_COLOR_STORAGE_KEY = "nowen_last_text_color_v1";
const LAST_HIGHLIGHT_COLOR_STORAGE_KEY = "nowen_last_highlight_color_v1";
const DEFAULT_SHORTCUT_TEXT_COLOR = "#ef4444";
const DEFAULT_SHORTCUT_HIGHLIGHT_COLOR = "#fef9c3";

export function getLastShortcutColor(kind: "text" | "highlight"): string {
  const key = kind === "text" ? LAST_TEXT_COLOR_STORAGE_KEY : LAST_HIGHLIGHT_COLOR_STORAGE_KEY;
  const fallback = kind === "text" ? DEFAULT_SHORTCUT_TEXT_COLOR : DEFAULT_SHORTCUT_HIGHLIGHT_COLOR;
  try {
    const saved = localStorage.getItem(key)?.trim();
    return saved || fallback;
  } catch {
    return fallback;
  }
}

export function rememberShortcutColor(kind: "text" | "highlight", color: string): void {
  const key = kind === "text" ? LAST_TEXT_COLOR_STORAGE_KEY : LAST_HIGHLIGHT_COLOR_STORAGE_KEY;
  try {
    localStorage.setItem(key, color);
  } catch {
    // localStorage 不可用时静默降级
  }
}
