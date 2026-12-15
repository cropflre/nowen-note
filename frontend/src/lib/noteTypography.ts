export const HEADING_LEVELS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;
export type HeadingLevel = typeof HEADING_LEVELS[number];
export const HEADING_FONTS = {
  sans: "system-ui, sans-serif",
  serif: "Georgia, 'Noto Serif SC', 'Source Han Serif SC', serif",
  mono: "Menlo, Consolas, monospace",
  kai: "Kaiti SC, KaiTi, STKaiti, serif",
  song: "Songti SC, SimSun, STSong, serif",
  hei: "Heiti SC, SimHei, sans-serif",
  fangsong: "FangSong, STFangsong, serif",
};
export const HEADING_WEIGHTS = [400, 500, 600, 700, 800] as const;

interface TextColors {
  color?: string;
  darkColor?: string;
}
export interface HeadingStyle extends TextColors {
  font?: keyof typeof HEADING_FONTS;
  weight?: typeof HEADING_WEIGHTS[number];
  size?: number;
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}
export interface NoteTypography extends TextColors {
  paper?: string;
  darkPaper?: string;
  lineHeight?: number;
  before?: number;
  after?: number;
  indent?: boolean;
  tabIndent?: boolean;
  headings?: Partial<Record<HeadingLevel, HeadingStyle>>;
}

export const CHINESE_WRITING: NoteTypography = {
  lineHeight: 1.8, before: 0, after: 8, indent: true,
  color: "#38332c", paper: "#fbf6e9", darkColor: "#e8ddcb", darkPaper: "#24211e",
};

function color(value: unknown) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;
}

function bounded(value: unknown, min = 0, max = 120, integral = true) {
  return typeof value === "number" && value >= min && value <= max && (!integral || Number.isInteger(value))
    ? value : undefined;
}

// Only known fields and bounded values may reach the stylesheet, including from offline caches.
export function normalizeNoteTypography(input: unknown): NoteTypography {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const raw = input as NoteTypography;
  const result: NoteTypography = {
    color: color(raw.color), darkColor: color(raw.darkColor),
    paper: color(raw.paper), darkPaper: color(raw.darkPaper),
    lineHeight: bounded(raw.lineHeight, 1, 4, false),
    before: bounded(raw.before), after: bounded(raw.after),
    indent: raw.indent === true || undefined, tabIndent: raw.tabIndent === true || undefined,
  };
  for (const level of HEADING_LEVELS) {
    const h = raw.headings?.[level];
    if (!h) continue;
    const style: HeadingStyle = {
      font: typeof h.font === "string" && Object.hasOwn(HEADING_FONTS, h.font) ? h.font : undefined,
      weight: h.weight && HEADING_WEIGHTS.includes(h.weight) ? h.weight : undefined,
      size: bounded(h.size, 10, 96), color: color(h.color), darkColor: color(h.darkColor),
      top: bounded(h.top), right: bounded(h.right), bottom: bounded(h.bottom), left: bounded(h.left),
    };
    if (Object.values(style).some(v => v !== undefined)) (result.headings ??= {})[level] = style;
  }
  return result;
}

function rule(selector: string, properties: Record<string, string | number | undefined>) {
  const css = Object.entries(properties).filter(([, v]) => v !== undefined)
    .map(([key, v]) => key + ":" + v).join(";");
  return css ? selector + "{" + css + "}" : "";
}

const px = (n?: number) => n === undefined ? undefined : n + "px";

// Only direct paragraphs are prose. Nested lists, tables, callouts, code and source editors
// retain their own layout. Regular declarations leave inline formatting in charge.
export function noteTypographyCss(input: NoteTypography, preview?: "light" | "dark") {
  const prefs = normalizeNoteTypography(input);
  const surface = preview ? ".note-typography-preview" : ".note-theme-surface:not([data-note-theme])";
  const content = preview ? surface : surface + " :is(.ProseMirror, .nowen-md-preview, .nowen-md-preview > [data-markdown-segment])";
  const paragraph = content + " > p";
  let css = rule(paragraph, {
    "line-height": prefs.lineHeight, "margin-top": px(prefs.before), "margin-bottom": px(prefs.after),
  });
  if (prefs.indent) {
    css += rule(paragraph + ':not([style*="text-align: center"],[style*="text-align: right"])', { "text-indent": "2em" });
  }
  for (const level of HEADING_LEVELS) {
    const h = prefs.headings?.[level];
    if (!h) continue;
    css += rule(content + " > " + level, {
      "font-family": h.font ? HEADING_FONTS[h.font] : undefined,
      "font-size": px(h.size), "font-weight": h.weight,
      "margin-top": px(h.top), "margin-right": px(h.right),
      "margin-bottom": px(h.bottom), "margin-left": px(h.left),
    });
  }
  for (const mode of ["light", "dark"]) {
    if (preview && preview !== mode) continue;
    const dark = mode === "dark";
    const prefix = preview ? "" : dark ? 'html:is(.dark,[data-theme="dark"]) ' : 'html:not(.dark,[data-theme="dark"]) ';
    const text = dark ? prefs.darkColor : prefs.color;
    const sheet = preview ? surface : surface + ":has(.ProseMirror, .nowen-md-preview)";
    css += rule(prefix + sheet, { "background-color": dark ? prefs.darkPaper : prefs.paper });
    if (!preview && text) {
      css += rule(prefix + content, { "--pm-text": text, color: text });
      css += rule(prefix + surface + " .nowen-md-preview :is(ul, ol, li > p)", { color: text });
      css += rule(prefix + surface + " .nowen-md-preview strong", { color: "inherit" });
    }
    css += rule(prefix + paragraph, { color: text });
    for (const level of HEADING_LEVELS) {
      const h = prefs.headings?.[level];
      css += rule(prefix + content + " > " + level, { color: (dark ? h?.darkColor : h?.color) ?? text });
    }
  }
  return css;
}
