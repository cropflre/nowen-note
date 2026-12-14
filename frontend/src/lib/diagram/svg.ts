export const DIAGRAM_FONT_FAMILY = "-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif";

/** 生成静态 SVG 字符串时共用的转义与取色规则；颜色来自用户数据，只放行明确的写法。 */
export function escapeXml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function safeColor(value: unknown, fallback: string): string {
  const color = String(value || "").trim();
  if (
    /^#[0-9a-f]{3,8}$/i.test(color) ||
    /^rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?(?:\s*,\s*[\d.]+%?)?\s*\)$/i.test(color) ||
    /^hsla?\(\s*[\d.]+(?:deg)?\s*,\s*[\d.]+%\s*,\s*[\d.]+%(?:\s*,\s*[\d.]+%?)?\s*\)$/i.test(color)
  ) {
    return color;
  }
  return fallback;
}
