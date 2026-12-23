/**
 * 表格单元格背景色：编辑器 schema、块补丁校验、分享页与 docx 导出共用的唯一规则。
 *
 * 存储值只有两种：
 *   - 语义色 token（"red" 等）：渲染为 CSS 变量，深浅主题各有一套色值；
 *   - 规范化 hex（#rrggbb / #rrggbbaa）：来自外部粘贴，渲染时补一个可读的文字颜色。
 */
export const TABLE_CELL_BACKGROUND_TOKENS = [
  "gray", "red", "orange", "yellow", "green", "teal", "blue", "purple",
] as const;

export type TableCellBackgroundToken = (typeof TABLE_CELL_BACKGROUND_TOKENS)[number];

/** 浅色主题色值；也是脱离应用样式（PDF / 图片 / 分享导出）时的回退色。需与 table-cell-colors.css 保持一致。 */
export const TABLE_CELL_BACKGROUND_LIGHT: Record<TableCellBackgroundToken, string> = {
  gray: "#eceef1",
  red: "#fde4e3",
  orange: "#feead2",
  yellow: "#fdf6c3",
  green: "#ddf3dc",
  teal: "#d5f3ef",
  blue: "#dfeaff",
  purple: "#ebe3fd",
};

const CANONICAL_HEX_RE = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/;
const RGB_RE = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*(\d*\.?\d+%?)\s*)?\)$/;

export function isTableCellBackgroundToken(value: unknown): value is TableCellBackgroundToken {
  return typeof value === "string" && (TABLE_CELL_BACKGROUND_TOKENS as readonly string[]).includes(value);
}

/** 存储值校验：只接受 token 或规范化 hex。 */
export function isStoredTableCellBackground(value: unknown): value is string {
  return isTableCellBackgroundToken(value) || (typeof value === "string" && CANONICAL_HEX_RE.test(value));
}

const toHexByte = (value: number) => Math.round(value).toString(16).padStart(2, "0");

/**
 * 解析任意输入为存储值；无法识别、不安全、全透明的颜色返回 null。
 * 不透明纯白视为“无背景”：Word / Excel / 网页默认会带白底，保留它会在深色主题下变成刺眼白块。
 */
export function normalizeTableCellBackground(value: unknown): string | null {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  if (isTableCellBackgroundToken(text)) return text;

  let hex = "";
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4})$/.test(text)) {
    hex = `#${text.slice(1).split("").map((char) => char + char).join("")}`;
  } else if (CANONICAL_HEX_RE.test(text)) {
    hex = text;
  } else {
    const match = text.match(RGB_RE);
    if (!match) return null;
    const channels = [match[1], match[2], match[3]].map(Number);
    if (channels.some((channel) => channel > 255)) return null;
    const rawAlpha = match[4];
    const alpha = rawAlpha == null ? 1 : rawAlpha.endsWith("%") ? parseFloat(rawAlpha) / 100 : parseFloat(rawAlpha);
    hex = `#${channels.map(toHexByte).join("")}${alpha >= 1 ? "" : toHexByte(alpha * 255)}`;
  }

  if (hex.length === 9 && hex.endsWith("ff")) hex = hex.slice(0, 7);
  if (hex === "#ffffff" || (hex.length === 9 && hex.endsWith("00"))) return null;
  // docx 等格式只能存色值；认出自己的语义色后还原成 token，重新获得深浅主题适配。
  return TABLE_CELL_BACKGROUND_TOKENS.find((token) => TABLE_CELL_BACKGROUND_LIGHT[token] === hex) ?? hex;
}

/** 从单元格 DOM 读取背景色，兼容本应用输出与外部 HTML（style / bgcolor）。 */
export function parseTableCellBackground(element: HTMLElement): string | null {
  const stored = normalizeTableCellBackground(element.getAttribute("data-nowen-cell-bg"));
  if (stored) return stored;

  const style = element.getAttribute("style") || "";
  const declared = style.match(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i)?.[1]?.replace(/!important/i, "").trim();
  if (declared) {
    const token = declared.match(/^var\(\s*--nowen-cell-bg-([a-z]+)/i)?.[1];
    return normalizeTableCellBackground(token ?? declared);
  }
  return normalizeTableCellBackground(element.getAttribute("bgcolor"));
}

/** 可直接用于 CSS 的颜色值；token 带浅色回退，脱离应用样式表也能正确显示。 */
export function tableCellBackgroundCss(value: unknown): string | null {
  if (isTableCellBackgroundToken(value)) {
    return `var(--nowen-cell-bg-${value}, ${TABLE_CELL_BACKGROUND_LIGHT[value]})`;
  }
  return isStoredTableCellBackground(value) ? value : null;
}

/** 自定义颜色不随主题变化，所以按亮度固定一个可读的文字颜色；语义色与半透明色沿用主题文字色。 */
export function tableCellTextColor(value: unknown): string | null {
  if (isTableCellBackgroundToken(value) || !isStoredTableCellBackground(value)) return null;
  const alpha = value.length === 9 ? parseInt(value.slice(7), 16) : 255;
  if (alpha < 128) return null;
  const [r, g, b] = [1, 3, 5].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 >= 140 ? "#1f2329" : "#f5f6f7";
}

/** 单元格内联样式。 */
export function tableCellBackgroundStyle(value: unknown): string | null {
  const css = tableCellBackgroundCss(value);
  if (!css) return null;
  const color = tableCellTextColor(value);
  return `background-color: ${css}${color ? `; color: ${color}` : ""}`;
}

/** 导出到不支持 CSS 变量与透明度的格式（docx）时使用的 6 位 hex，不带 #。 */
export function tableCellBackgroundToHex(value: unknown): string | null {
  if (isTableCellBackgroundToken(value)) return TABLE_CELL_BACKGROUND_LIGHT[value].slice(1).toUpperCase();
  return isStoredTableCellBackground(value) ? value.slice(1, 7).toUpperCase() : null;
}
