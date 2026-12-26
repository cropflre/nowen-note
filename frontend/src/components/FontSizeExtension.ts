/**
 * FontSize / TextStyle / Color 三件套扩展（基于官方 v3 扩展）
 * --------------------------------------------------------------
 * 目的：
 *   为 Tiptap 编辑器提供"任意字号 + 任意前景色"的能力，配合现有的多色
 *   Highlight（背景色）共同组成完整的"文字外观"工具集。
 *
 * 关键事实（v3 与 v2 的差异）：
 *   - @tiptap/extension-text-style v3 已经把 FontSize / Color / FontFamily /
 *     LineHeight / BackgroundColor 全部并入，**只有命名导出，没有 default export**。
 *     `import TextStyle from "@tiptap/extension-text-style"` 在 v3 下会得到
 *     `undefined`，进而把它塞进 useEditor extensions 数组就会触发
 *     "Cannot read properties of undefined (reading 'name')"。
 *   - @tiptap/extension-color v3 仅作为薄壳，re-export 自上面那个包的 Color。
 *     这里我们直接从 extension-text-style 里命名导入 TextStyle / Color / FontSize，
 *     不再装 extension-color。
 *
 * 设计要点：
 *   1. 通过 `.extend()` 给官方 FontSize 增加值合法性校验（避免恶意 CSS）；
 *      并加上 Mod-Shift-X 快捷键来一键清除全部 inline 文本格式。
 *   2. 颜色侧由 Color 自身处理；上层 UI 只通过 swatch + `<input type="color">`
 *      注入有限值，安全风险可控。
 *   3. TableFidelityExtension 只为现有 table 节点补充安全的保真属性，不替换
 *      原表格扩展，因此主编辑器、导入、导出和 schema repair 可以共享同一 schema。
 *
 * 序列化：
 *   - generateHTML  → `<span style="font-size:20px;color:#ef4444">…</span>`
 *   - generateJSON  → `{ type:'text', marks:[{ type:'textStyle',
 *                       attrs:{ fontSize:'20px', color:'#ef4444' } }] }`
 *   - Markdown 互转 → 由 contentFormat.ts 的 Turndown 规则将 `<span style>`
 *     原样保留为 inline HTML（CommonMark 允许 inline HTML）。
 *
 * 使用方式：
 *   import { TextStyleKit } from "@/components/FontSizeExtension";
 *   useEditor({ extensions: [..., ...TextStyleKit] })
 */
import { Extension, type CommandProps, type GlobalAttributes, type RawCommands } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import {
  TextStyle,
  Color as ColorBase,
  FontFamily as FontFamilyBase,
  FontSize as FontSizeBase,
} from "@tiptap/extension-text-style";
import { hasLowContrastOnDark } from "@/lib/pasteForegroundColor";
import { withoutThemeStyles } from "@/lib/themeTextStyle";
import { TableFidelityExtension } from "@/components/extensions/TableFidelityExtensions";
import { RichTextLayoutExtensions } from "@/components/extensions/RichTextLayoutExtensions";

declare module "@tiptap/core" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface Commands<ReturnType> {
    fontSize: {
      /** 设置选区字号，传入 CSS font-size 合法值（如 "20px" / "1.2em" / "150%"） */
      setFontSize: (size: string) => ReturnType;
      /** 清除选区字号 */
      unsetFontSize: () => ReturnType;
    };
  }
}

// 只标记编辑器视图，复制、导出和保存仍使用原来的颜色。
const EditorTextStyle = TextStyle.extend({
  addMarkView() {
    return ({ mark, view, inline }) => {
      const rendered = DOMSerializer.renderSpec(view.dom.ownerDocument, mark.type.spec.toDOM!(mark, inline));
      if (hasLowContrastOnDark(rendered.dom.style.color)) {
        rendered.dom.classList.add("low-contrast-on-dark");
      }
      return rendered;
    };
  },
});

/** Tiptap 运行时把父扩展的定义放在 this.parent 上，类型里没有声明。 */
function ownStylesOnly(this: { name: string; parent?: () => GlobalAttributes }) {
  return withoutThemeStyles(this.parent?.() ?? []);
}

const Color = ColorBase.extend({ addGlobalAttributes: ownStylesOnly });

/** 字体族值合法性校验：阻止 CSS 注入与超长属性，仅允许标准字体名与逗号分隔回退栈 */
const FORBIDDEN_FONT_FAMILY_RE = /[;{}<>\\]|url\s*\(|expression\s*\(|import\b|[\r\n\t]/i;
const SAFE_FONT_FAMILY_RE = /^[\p{L}\p{N}\s,'"\-_]+$/u;

export function isValidFontFamily(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > 160) return false;
  if (FORBIDDEN_FONT_FAMILY_RE.test(value)) return false;
  return SAFE_FONT_FAMILY_RE.test(value);
}

export function normalizeSafeFontFamily(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return isValidFontFamily(value) ? value : null;
}

const FontFamily = FontFamilyBase.extend({
  addGlobalAttributes: ownStylesOnly,

  addCommands() {
    const parentCommands = (this as any).parent?.() ?? {};
    return {
      ...parentCommands,
      setFontFamily:
        (fontFamily: string) =>
        ({ chain }: any) => {
          const safe = normalizeSafeFontFamily(fontFamily);
          if (!safe) return false;
          return chain().setMark("textStyle", { fontFamily: safe }).run();
        },
    } as any;
  },
});

/** 字号值合法性校验：允许 8–96 px、0.5–6 em/rem、50–600%，避免 XSS / 排版灾难 */
export function isValidFontSize(raw: string): boolean {
  if (!raw) return false;
  if (!/^[\d.]+(px|em|rem|%)$/.test(raw)) return false;
  if (raw.length > 12) return false;
  const m = raw.match(/^([\d.]+)(px|em|rem|%)$/);
  if (!m) return false;
  const num = parseFloat(m[1]);
  if (!Number.isFinite(num) || num <= 0) return false;
  switch (m[2]) {
    case "px":
      return num >= 8 && num <= 96;
    case "em":
    case "rem":
      return num >= 0.5 && num <= 6;
    case "%":
      return num >= 50 && num <= 600;
  }
  return false;
}

/**
 * 在官方 FontSize 上叠一层：
 *   - setFontSize 拦截非法值，避免 inline style 注入
 *   - 注册 Mod-Shift-X 清除全部 inline 文本格式快捷键
 */
const FontSize = FontSizeBase.extend({
  addGlobalAttributes: ownStylesOnly,

  addCommands() {
    // Tiptap 运行时注入父扩展命令，但此处的 this 类型未声明 parent。
    const parentCommands = (this as typeof this & { parent?: () => Partial<RawCommands> }).parent?.() ?? {};
    return {
      ...parentCommands,
      setFontSize:
        (size: string) =>
        ({ chain }: CommandProps) => {
          if (!isValidFontSize(size)) return false;
          return chain().setMark("textStyle", { fontSize: size }).run();
        },
    };
  },
});

/** Mod-Shift-X 全局清除 inline 文本格式（独立扩展，便于在没有 fontSize/color 时也生效） */
const ClearInlineFormatHotkey = Extension.create({
  name: "clearInlineFormatHotkey",
  addKeyboardShortcuts() {
    return {
      "Mod-Shift-x": ({ editor }) => {
        return editor
          .chain()
          .focus()
          .unsetMark("textStyle")
          .unsetMark("highlight")
          .unsetMark("bold")
          .unsetMark("italic")
          .unsetMark("underline")
          .unsetMark("strike")
          .unsetMark("code")
          .run();
      },
    };
  },
});

/**
 * 共享扩展集合：TextStyle（容器 mark）+ Color（前景色）+ FontSize（自定义字号）
 * + 安全的表格保真全局属性。
 *
 * 顺序很重要：TextStyle 必须在前，Color / FontSize 都依赖它。
 *
 * 与 Highlight（背景色）解耦：Highlight 是独立 mark（对应 <mark>），不归
 * 到 textStyle 里，因此本数组里不包含它。Tiptap 的多色 Highlight 已经在
 * 编辑器主入口配置过 `multicolor: true`，工具栏只要直接调
 * `setHighlight({ color })` / `unsetHighlight()` 即可。
 */
export const TextStyleKit = [
  EditorTextStyle,
  Color,
  FontFamily,
  FontSize,
  ClearInlineFormatHotkey,
  TableFidelityExtension,
  ...RichTextLayoutExtensions,
];

export interface FontFamilyPreset {
  key: string;
  label: string;
  labelEn: string;
  value: string;
}

/** 富文本选区字体预设（含常用中文、英文、衬线、等宽字体） */
export const FONT_FAMILY_PRESETS: FontFamilyPreset[] = [
  {
    key: "sans",
    label: "思源黑体 / 苹方",
    labelEn: "Sans-serif",
    value: "'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei', sans-serif",
  },
  {
    key: "yahei",
    label: "微软雅黑",
    labelEn: "Microsoft YaHei",
    value: "'Microsoft YaHei', 'PingFang SC', sans-serif",
  },
  {
    key: "heiti",
    label: "黑体",
    labelEn: "SimHei",
    value: "'SimHei', 'Heiti SC', 'PingFang SC', sans-serif",
  },
  {
    key: "songti",
    label: "宋体",
    labelEn: "SimSun",
    value: "'SimSun', 'Songti SC', 'Noto Serif SC', serif",
  },
  {
    key: "kaiti",
    label: "楷体",
    labelEn: "KaiTi",
    value: "'KaiTi', 'Kaiti SC', 'STKaiti', serif",
  },
  {
    key: "fangsong",
    label: "仿宋",
    labelEn: "FangSong",
    value: "'FangSong', 'STFangsong', serif",
  },
  {
    key: "serif",
    label: "衬线体",
    labelEn: "Serif",
    value: "Georgia, 'Noto Serif SC', 'Source Han Serif SC', serif",
  },
  {
    key: "arial",
    label: "Arial",
    labelEn: "Arial",
    value: "Arial, 'Helvetica Neue', Helvetica, sans-serif",
  },
  {
    key: "times",
    label: "Times New Roman",
    labelEn: "Times New Roman",
    value: "'Times New Roman', Times, serif",
  },
  {
    key: "mono",
    label: "等宽代码",
    labelEn: "Monospace",
    value: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Menlo, Consolas, monospace",
  },
];

export function buildCustomFontFamilyValue(fontId: string): string {
  return `'CustomFont-${fontId.slice(0, 8)}', system-ui, sans-serif`;
}

/** 将 CSS font-family 属性格式化为简洁的展示名称（兼容预设、自定义上传字体与外部导入字体） */
export function formatFontFamilyDisplayName(
  raw: string | null | undefined,
  options?: {
    isEnglish?: boolean;
    formatPresetLabel?: (preset: FontFamilyPreset) => string;
    customFonts?: Array<{ id: string; name: string }>;
  },
): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  const normalized = trimmed.toLowerCase();
  const isEn = Boolean(options?.isEnglish);

  const exactPreset = FONT_FAMILY_PRESETS.find((preset) => preset.value.toLowerCase() === normalized);
  if (exactPreset) return options?.formatPresetLabel?.(exactPreset) ?? (isEn ? exactPreset.labelEn : exactPreset.label);

  const customMatch = trimmed.match(/CustomFont-([a-zA-Z0-9_-]{4,16})/);
  if (customMatch && options?.customFonts?.length) {
    const prefix = customMatch[1];
    const matched = options.customFonts.find((font) => font.id.startsWith(prefix));
    if (matched) return matched.name;
  }

  const primary = trimmed.split(",")[0]?.trim().replace(/^['"]|['"]$/g, "") || "";
  if (!primary) return null;

  const aliasPreset = FONT_FAMILY_PRESETS.find((preset) => {
    const firstFamily = preset.value.split(",")[0]?.trim().replace(/^['"]|['"]$/g, "").toLowerCase();
    return firstFamily === primary.toLowerCase();
  });
  if (aliasPreset) return options?.formatPresetLabel?.(aliasPreset) ?? (isEn ? aliasPreset.labelEn : aliasPreset.label);

  return primary;
}

/** 预设字号档位（px） */
export const FONT_SIZE_PRESETS: { label: string; value: string; key: string }[] = [
  { label: "小", value: "12px", key: "small" },
  { label: "标准", value: "16px", key: "normal" },
  { label: "大", value: "20px", key: "large" },
  { label: "超大", value: "24px", key: "xLarge" },
];

/** 颜色 swatch 预设：暗色模式下也能保持可读 */
export const COLOR_PRESETS: string[] = [
  "#0f172a", // slate-900
  "#475569", // slate-500
  "#94a3b8", // slate-400
  "#ef4444", // red-500
  "#f97316", // orange-500
  "#eab308", // yellow-500
  "#22c55e", // green-500
  "#10b981", // emerald-500
  "#06b6d4", // cyan-500
  "#3b82f6", // blue-500
  "#8b5cf6", // violet-500
  "#ec4899", // pink-500
];

/** 高亮（背景色）swatch 预设：低饱和度，不喧宾夺主 */
export const HIGHLIGHT_PRESETS: string[] = [
  "#fef9c3", // yellow-100
  "#fed7aa", // orange-200
  "#fecaca", // red-200
  "#bbf7d0", // green-200
  "#a5f3fc", // cyan-200
  "#bfdbfe", // blue-200
  "#ddd6fe", // violet-200
  "#fbcfe8", // pink-200
  "#e5e7eb", // zinc-200
  "#fde68a", // amber-200
  "#bae6fd", // sky-200
  "#fecdd3", // rose-200
];
