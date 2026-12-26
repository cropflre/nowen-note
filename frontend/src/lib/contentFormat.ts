/**
 * 笔记内容格式兼容层（MD 迁移 · 阶段 0）
 * ------------------------------------------------------------
 * 背景：
 *   历史笔记的 `content` 字段存的是 Tiptap ProseMirror JSON（字符串）。
 *   新编辑器（CodeMirror 6 MD）希望把 `content` 直接当成 Markdown 纯文本存取。
 *
 * 目标：
 *   - 让两种编辑器在并行上线阶段可以无缝读取任何一篇笔记
 *   - 后端 schema/接口零改动（`content TEXT` 继续原样透传）
 *   - 迁移可逆：只要不保存，旧数据格式不会被破坏
 *
 * 核心 API：
 *   - detectFormat(content)        判断字符串是 md / tiptap-json / html / empty
 *   - tiptapJsonToMarkdown(json)   Tiptap JSON → Markdown（复用 exportService 已有链路）
 *   - normalizeToMarkdown(content) 任意格式 → Markdown（MD 编辑器打开时用）
 *
 * 注意：
 *   本模块同步依赖 @tiptap/core + turndown，首次使用时会加载这些包。
 *   为了让新编辑器的主路径保持"纯 MD、不触达 Tiptap"，我们把转换函数做成
 *   **惰性初始化**（闭包里缓存 Turndown / Tiptap extensions）。只有遇到
 *   老格式笔记才会真正跑到那段代码。
 */

import { AiProvenanceMark, addAiProvenanceMarkdownRule } from "@/components/extensions/AiProvenanceMark";
import { aiMarkdownWithHtmlProvenance } from "@/lib/aiContentProvenance";
import { generateHTML, generateJSON, Extension, mergeAttributes, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import Underline from "@tiptap/extension-underline";
import Highlight from "@tiptap/extension-highlight";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableHeader, TableCell } from "@tiptap/extension-table";
// 与主编辑器对齐：TableRow 用扩展过 height 属性的版本（schema 兼容版，不带拖拽 plugin）
import { TableRowWithHeight } from "@/components/extensions/TableRowResizable";
import TextAlign from "@tiptap/extension-text-align";
import { IndentExtension } from "@/lib/codeBlockIndent";
import { common, createLowlight } from "lowlight";
import TurndownService from "turndown";
import { getRichTextExtensions, addRichTextMarkdownRules } from "./richTextExtensions";
import { pluginTiptapRevision, pluginTypesWithoutMarkdownRule, preservePluginContent, withPluginTiptapExtensions } from "./editorPluginRegistry";
import { parser as baseMdParser } from "@lezer/markdown";
import { GFM } from "@lezer/markdown";
import type { SyntaxNode, Tree } from "@lezer/common";
import { MathInline, MathBlock } from "@/components/MathExtensions";
import { FootnoteReference, FootnoteDefinition } from "@/components/FootnoteExtensions";
import { TextStyleKit } from "@/components/FontSizeExtension";
import { Video as VideoExtension, videoNodeToMarkdown } from "@/components/VideoExtension";
import { VoiceMemo } from "@/components/VoiceMemoExtension";
import { BlockEmbedExtension } from "@/components/BlockEmbedExtension";
import { preprocessInternalNoteLinks } from "@/lib/noteLinkSyntax";
import { projectMarkdownForUser } from "@/lib/markdownUserContent";

// BLOCK-ID-01: heading blockId 扩展（与 TiptapEditor 对齐）
// 只声明 attrs，不带 appendTransaction plugin（generateHTML/generateJSON 不需要）
const BlockIdAttrs = Extension.create({
  name: "blockId",
  addGlobalAttributes() {
    return [{
      types: ["heading", "paragraph", "listItem", "taskItem", "blockquote", "codeBlock", "table", "video", "blockEmbed", "mathBlock"],
      attributes: {
        blockId: {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute("data-block-id") || null,
          renderHTML: (attributes: any) => {
            if (!attributes.blockId) return {};
            return { "data-block-id": attributes.blockId };
          },
        },
      },
    }];
  },
});

// ---------- 格式识别 ----------

export { detectFormat, detectNoteFormat, type ContentFormat } from "./detectContentFormat";
import { detectNoteFormat } from "./detectContentFormat";

// ---------- Tiptap → MD 转换（惰性初始化） ----------

// Tiptap 把原子节点渲染成没有子内容的元素，Turndown 会把它们判为空白节点，走 blankRule（优先于自定义规则），
// getTurndown() 里的 mathInline / mathBlock 规则就永远触发不了，公式在 RTE→MD 时整段丢失；空白节点还会让
// collapseWhitespace 吃掉公式旁的一个空格（`f ‹公式› g` 变成 `f g`）。
// 与 FootnoteExtensions / BlockEmbedExtension 一样，给转换链路里的节点补上文字子节点（写法同 restoreMathPlaceholders），
// 源码仍从 data-latex 取。只改这份转换用的 renderHTML：编辑器、HTML 导出等用的仍是原节点。
const MathInlineWithText = MathInline.extend({
  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-math-inline": "true" }), `$${node.attrs.latex || ""}$`];
  },
});
const MathBlockWithText = MathBlock.extend({
  renderHTML({ node, HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-math-block": "true" }), `$$${node.attrs.latex || ""}$$`];
  },
});

let _extensions: any[] | null = null;
/** The rich-text schema, including the editor extensions of loaded API V4 plugins. */
export function getTiptapExtensions() {
  return withPluginTiptapExtensions(getBaseTiptapExtensions());
}
function getBaseTiptapExtensions() {
  if (_extensions) return _extensions;
  const lowlight = createLowlight(common);
  _extensions = [
    AiProvenanceMark,
    StarterKit.configure({
      codeBlock: false,
      underline: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      // 内部笔记链接 `note:<id>`：Link 默认只放行 http / mailto 等协议，缺了它 generateHTML 会把 href 清成空串、
      // generateJSON 也不把 note: 解析成链接，链接在 RTE↔MD 两个方向都退化成纯文字（nowenNoteLink 规则走不到）。
      // 与 TiptapEditor 的 link.protocols 对齐，只补 note；javascript: 等其他协议仍然不放行。
      link: { protocols: ["note"] },
    }),
    Image.extend({
      addAttributes() {
        return {
          ...this.parent?.(),
          width: {
            default: null,
            parseHTML: (element) => {
              const raw = element.getAttribute("width");
              if (!raw) return null;
              const n = parseInt(raw, 10);
              return Number.isFinite(n) && n > 0 ? n : null;
            },
            renderHTML: (attrs) => {
              if (attrs.width == null) return {};
              return { width: attrs.width };
            },
          },
          height: {
            default: null,
            parseHTML: (element) => {
              const raw = element.getAttribute("height");
              if (!raw) return null;
              const n = parseInt(raw, 10);
              return Number.isFinite(n) && n > 0 ? n : null;
            },
            renderHTML: (attrs) => {
              if (attrs.height == null) return {};
              return { height: attrs.height };
            },
          },
        };
      },
    }).configure({ inline: false, allowBase64: true }),
    CodeBlockLowlight.configure({ lowlight }),
    Underline,
    Highlight.configure({ multicolor: true }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: false }),
    TableRowWithHeight,
    TableHeader,
    TableCell,
    // TextAlign 必须与 TiptapEditor 的 extensions 对齐，否则 generateHTML 时
    // `textAlign` 属性会被 Tiptap schema 过滤掉 → Turndown 拿不到 style
    // → RTE→MD 时段落对齐被静默丢失。markdownToTiptapJSON 反向也靠它识别 align 属性。
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    // 与主编辑器和 schema repair 对齐，避免格式转换读取 Tiptap JSON 时
    // attrs.indent 被 schema 过滤。
    IndentExtension,
    // BLOCK-ID-01: heading blockId 属性，与 TiptapEditor 对齐
    // 避免 generateHTML/generateJSON 时 blockId 被 schema 过滤
    BlockIdAttrs,
    // 数学公式：与 TiptapEditor 保持一致，避免 generateHTML 时 math 节点被 schema
    // 过滤掉。MathInline / MathBlock 都是 atom 节点，仅用属性 `latex` 携带源码。
    MathInlineWithText,
    MathBlockWithText,
    // 脚注：与 TiptapEditor 对齐，generateHTML 时不能让 footnote 节点被过滤
    FootnoteReference,
    FootnoteDefinition,
    // TextStyle + Color + FontSize：行内 <span style="color/font-size">
    // 没有这三个扩展，generateHTML 时 textStyle mark 会被 schema 过滤掉
    // → Turndown 拿不到 inline style → 切到 MD 后再切回 RTE 时颜色/字号丢失。
    ...TextStyleKit,
    // 视频节点：必须与 TiptapEditor 保持一致，否则 generateHTML 时 video 节点
    // 会被 schema 过滤，导致切换到 MD 后视频丢失。
    VideoExtension,
    VoiceMemo,
    BlockEmbedExtension,
    ...getRichTextExtensions(),
  ];
  return _extensions;
}

// 相邻的同类列表若用同一个列表符号，在 Markdown 里会合并成一个列表（任务项退化成普通项，后一个有序列表丢掉起始编号）；
// 紧跟在另一个同类列表之后的列表交替换一个符号（无序「-」/「*」，有序「.」/「)」），转回富文本时仍是独立的列表。
function followsSameKindOfList(list: Element | null): boolean {
  let run = 0;
  for (let prev = list?.previousElementSibling; prev && prev.nodeName === list?.nodeName; prev = prev.previousElementSibling) run++;
  return run % 2 === 1;
}

function bulletMarkerOf(list: Element | null): "-" | "*" {
  return followsSameKindOfList(list) ? "*" : "-";
}

function orderedDelimiterOf(list: Element | null): "." | ")" {
  return followsSameKindOfList(list) ? ")" : ".";
}

// 以 HTML 保留的块写成一行：HTML 块遇到空行就结束，代码里的空行会让后半段被当成 Markdown 解析。
function oneLineHtml(el: Element): string {
  return el.outerHTML.replace(/\r?\n/g, "&#10;");
}

let _turndown: TurndownService | null = null;
let _turndownRevision = -1;
function getTurndown(): TurndownService {
  // Rebuilt when plugins add or remove Markdown rules.
  if (_turndown && _turndownRevision === pluginTiptapRevision()) return _turndown;
  _turndownRevision = pluginTiptapRevision();
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    // 换行用两个空格 + \n 的形式会破坏一些 MD 解析器，这里用硬换行
    br: "  ",
  });
  addRichTextMarkdownRules(td);
  // HTML 笔记（含导入的完整网页）转 Markdown 时，<title>、样式表与脚本的文字不是正文，整段丢弃。
  td.remove(["script", "style", "title"]);

  // 任务列表
  td.addRule("taskListItem", {
    filter: (node) =>
      node.nodeName === "LI" && node.getAttribute("data-type") === "taskItem",
    replacement: (content, node) => {
      const checked = (node as Element).getAttribute("data-checked") === "true";
      const cleanContent = content.replace(/^\n+/, "").replace(/\n+$/, "");
      // 续行（嵌套列表、后续段落）缩进到「- 」之后的内容列，否则会脱离该任务项被拍平
      const indented = cleanContent.replace(/\n(?=[^\n])/g, "\n  ");
      return `${bulletMarkerOf((node as Element).parentElement)} ${checked ? "[x]" : "[ ]"} ${indented}\n`;
    },
  });

  // 高亮 (mark) → ==text==
  // 多色高亮：Tiptap 的 Highlight 多色扩展会把颜色写在 data-color / style 上，
  // 为了 MD→RTE 回读时不丢颜色，有颜色的 mark 以 HTML 原样保留（MD 原生不支持染色语法）。
  td.addRule("highlight", {
    filter: "mark",
    replacement: (content, node) => {
      const el = node as Element;
      const color =
        el.getAttribute("data-color") ||
        (el.getAttribute("style") || "").match(/background-color:\s*([^;]+)/i)?.[1]?.trim() ||
        "";
      if (color) {
        // 保留完整的 <mark data-color="..."> 使得 generateJSON 时 Highlight 能识别
        return `<mark data-color="${color.replace(/"/g, "&quot;")}" style="background-color:${color.replace(/"/g, "&quot;")}">${content}</mark>`;
      }
      return `==${content}==`;
    },
  });

  // 图片宽度保留：Tiptap image node 有 width 属性时，generateHTML 输出的 <img> 含
  // width="xxx"；Turndown 默认会把 img 转成 ![alt](src) 丢失 width。这里当 img
  // 有 width 属性时，保留为 HTML <img> 标签，让 ReactMarkdown + rehype-raw 透传，
  // 分享页 DOM 后处理再补 inline style。
  td.addRule("imageWithWidth", {
    filter: (node) => {
      if (node.nodeName !== "IMG") return false;
      const el = node as Element;
      return !!(
        el.getAttribute("width") ||
        el.getAttribute("data-width") ||
        (el as HTMLElement).style?.width
      );
    },
    replacement: (_content, node) => {
      const el = node as Element;
      const src = el.getAttribute("src") || "";
      const alt = el.getAttribute("alt") || "";
      const raw =
        el.getAttribute("width") ||
        el.getAttribute("data-width") ||
        ((el as HTMLElement).style?.width || "").replace(/px$/i, "") ||
        "";
      const m = String(raw).trim().match(/^(\d+(?:\.\d+)?)$/);
      const w = m ? Math.round(Number(m[1])) : null;
      const wAttr = w && w > 0 ? ` width="${w}"` : "";
      return `<img src="${src.replace(/"/g, "&quot;")}" alt="${alt.replace(/"/g, "&quot;")}"${wAttr} />`;
    },
  });

  // 下划线保持 HTML（MD 原生不支持，且 Turndown 默认会丢 <u>）
  td.addRule("underline", {
    filter: ["u"] as any,
    replacement: (content) => `<u>${content}</u>`,
  });

  /**
   * 行内字号 / 前景色：Tiptap 的 TextStyle + Color + FontSize 会渲染成
   *   <span style="font-size:20px;color:#ef4444">…</span>
   * Markdown 原生没有字号/前景色语法。Turndown 默认会丢掉 <span> 标签，
   * 用户切到 MD 编辑器或导出 .md 后颜色/字号就消失了。
   *
   * 折中：CommonMark 允许 inline HTML，因此把这种 span **原样保留**为
   * inline HTML。下游 markdownToHtml(@lezer/markdown) 遇到 `<span>` 会作为
   * HTMLTag 透传，generateJSON 时 TextStyleKit 又能从 style 还原属性，
   * 实现 RTE → MD → RTE 的颜色/字号无损往返。
   *
   * 安全考量：只透传 font-size / color / background-color 三个属性，
   * 其它 style 一律丢弃，避免 onclick / expression() 等注入。
   */
  td.addRule("inlineTextStyle", {
    filter: (node) => {
      if (node.nodeName !== "SPAN") return false;
      const el = node as HTMLElement;
      const style = el.getAttribute("style") || "";
      return /font-size\s*:|(?<!background-)color\s*:/i.test(style);
    },
    replacement: (content, node) => {
      const el = node as HTMLElement;
      const style = el.getAttribute("style") || "";
      const safe: string[] = [];
      const fs = style.match(/(?:^|;)\s*font-size\s*:\s*([^;]+)/i)?.[1]?.trim();
      const fg = style.match(/(?:^|;)\s*color\s*:\s*([^;]+)/i)?.[1]?.trim();
      if (fs) safe.push(`font-size:${fs}`);
      if (fg) safe.push(`color:${fg}`);
      if (!safe.length) return content;
      const escaped = safe.join(";").replace(/"/g, "&quot;");
      return `<span style="${escaped}">${content}</span>`;
    },
  });

  /**
   * 段落 / 标题的 TextAlign：
   *   Tiptap 的 TextAlign 扩展会在 <p> / <h1-3> 上渲染 style="text-align:center|right|justify"。
   *   Markdown 没有原生对齐语法；如果完全按默认规则 turndown 会把 style 丢掉。
   *   为了让 RTE→MD→RTE 回路能无损保留对齐，这里把带对齐的段落/标题写成一行编辑器 HTML：
   *     - 标题：<h2 style="text-align: center;">foo</h2>  —— Tiptap 的 HTML parser 会直接识别
   *     - 段落：<p style="text-align: center;">foo <strong>bar</strong></p>
   *   行内格式也必须是 HTML：HTML 块里的内容不按 Markdown 解析，包进去的 `**bar**` 会变成字面符号。
   *   MD 渲染器（我们自己的 @lezer 解析 + markdownToHtml）遇到块级 HTML 会原样输出，
   *   Tiptap generateJSON 再解析时能恢复 textAlign 属性。
   *
   *   对齐值为 'left' 或为空时视作默认，不做任何包装（避免 MD 里全是 HTML 噪音）。
   */
  const alignOf = (node: Element): string => {
    const style = node.getAttribute("style") || "";
    const m = style.match(/text-align:\s*([a-z]+)/i);
    const v = (m?.[1] || "").toLowerCase();
    if (v === "center" || v === "right" || v === "justify") return v;
    return "";
  };

  td.addRule("alignedParagraph", {
    filter: (node) => {
      if (node.nodeName !== "P") return false;
      return !!alignOf(node as Element);
    },
    // 前后空行保证被 MD 解析器当作块级 HTML 而不是行内
    replacement: (_content, node) => `\n\n${oneLineHtml(node as Element)}\n\n`,
  });

  td.addRule("alignedHeading", {
    filter: (node) => {
      if (!/^H[1-6]$/.test(node.nodeName)) return false;
      return !!alignOf(node as Element);
    },
    replacement: (_content, node) => `\n\n${oneLineHtml(node as Element)}\n\n`,
  });

  /**
   * GFM 表格。Tiptap 输出 `<table><colgroup>…</colgroup><tbody><tr><th|td><p>…</p></th|td></tr></tbody></table>`，
   * 表头单元格也在 <tbody> 里；没有这条规则时 Turndown 会把单元格拍平成零散段落。
   * - 表头：GFM 必须有表头行，首行一律输出为表头行。没有表头行的表格不补空表头（不凭空多出一行），
   *   代价是转回富文本后首行变成表头单元格；其余行里的表头单元格（表头列）按普通单元格输出。
   * - 单元格：每个段落单独转成行内 Markdown，段落之间与硬换行都用 `<br>` 连接，保证单元格只占一行；
   *   转回富文本后多个段落合并为一个带硬换行的段落。
   * - `|`：正文、行内代码、链接地址里的 `|` 写成 `\|`。公式（data-latex）和内部链接 `[[…|别名]]` 里的 `|`
   *   会在 markdownToHtml 解析表格之前被预处理掉，转义反而改坏内容，所以不碰。
   * - 列对齐：单元格 align 属性（TableFidelityExtension）整列一致时输出 `:---` / `:---:` / `---:`。
   * - 列宽、行高、表格布局属性以及单元格内段落的对齐 / 缩进 GFM 无法表达，按管道表格输出时不保留。
   * - GFM 无法表达的表格保留为 HTML（同 Details / Callout 等容器），保证内容不丢：合并单元格、单元格里有
   *   段落以外的块（列表、代码块、图片、嵌套表格等）、行内代码含 `\|`（GFM 表格里的行内代码写不出 `\|`）。
   *   HTML 块遇到空行就结束，所以换行写成 `&#10;`，整张表保持一行。
   * - blockId：表格各行在后端 Markdown 块模型里是同一个块，一行又只能带一个标记，所以表格 ID 写在最后一行行尾，
   *   单元格段落的 ID 不写出（转回后由编辑器重新分配）；只有表头行时最后一行是分隔行，接上标记就不再是表格，不写。
   *   保留为 HTML 时，表格与单元格段落的 ID 都随属性保留，行尾同样写表格 ID 供后端识别。
   */
  const PIPE_PLACEHOLDER = "\u0000";
  const markPipes = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      node.nodeValue = (node.nodeValue || "").replace(/\|/g, PIPE_PLACEHOLDER);
      return;
    }
    if (!(node instanceof Element)) return;
    const href = node.getAttribute("href");
    if (href) node.setAttribute("href", href.replace(/\|/g, PIPE_PLACEHOLDER));
    node.childNodes.forEach(markPipes);
  };
  const cellParagraphToMarkdown = (paragraph: Element): string => {
    const clone = paragraph.cloneNode(true) as HTMLElement;
    markPipes(clone);
    return td.turndown(clone).split(PIPE_PLACEHOLDER).join("\\|").replace(/[ \t]*\n[ \t]*/g, "<br>");
  };
  // 富文本单元格的内容都包在 <p> 里；HTML 笔记的单元格常直接放文字，整格当作一段。
  const cellParagraphs = (cell: Element): Element[] => (cell.children.length ? Array.from(cell.children) : [cell]);
  const hasLooseText = (cell: Element): boolean =>
    Array.from(cell.childNodes).some((child) => child.nodeType === Node.TEXT_NODE && (child.nodeValue || "").trim() !== "");
  const fitsGfmCell = (cell: Element): boolean =>
    Number(cell.getAttribute("colspan") || 1) <= 1 &&
    Number(cell.getAttribute("rowspan") || 1) <= 1 &&
    Array.from(cell.children).every((child) => child.nodeName === "P") &&
    // 文字与段落混排时，段落外的文字放不进 GFM 单元格，整表保留为 HTML。
    !(cell.children.length > 0 && hasLooseText(cell)) &&
    !Array.from(cell.querySelectorAll("code")).some((code) => (code.textContent || "").includes("\\|"));
  const delimiterOf = (align: string | null): string =>
    align === "left" ? ":---" : align === "center" ? ":---:" : align === "right" ? "---:" : "---";

  td.addRule("gfmTable", {
    filter: "table",
    replacement: (_content, node) => {
      const table = node as HTMLElement;
      const rows = Array.from(table.children).flatMap((child) =>
        child.nodeName === "TR"
          ? [child]
          : /^T(HEAD|BODY|FOOT)$/.test(child.nodeName)
            ? Array.from(child.children).filter((row) => row.nodeName === "TR")
            : [],
      );
      const grid = rows.map((row) => Array.from(row.children).filter((cell) => cell.nodeName === "TH" || cell.nodeName === "TD"));
      const id = table.getAttribute("data-block-id");
      // 表格是带 ID 的引用块的最后一个块时，这一行行尾留给引用块的标记
      const quote = table.parentElement;
      const lineOwnedByQuote = quote?.nodeName === "BLOCKQUOTE" && quote.lastElementChild === table && !!quote.getAttribute("data-block-id");
      const marker = id && !lineOwnedByQuote ? ` ^${id}` : "";
      if (!grid[0]?.length || !grid.every((cells) => cells.every(fitsGfmCell))) {
        return `\n\n${table.outerHTML.replace(/\n/g, "&#10;")}${marker}\n\n`;
      }
      const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
      const delimiter = grid[0].map((_cell, column) => {
        const aligns = new Set(grid.map((cells) => cells[column]?.getAttribute("data-nowen-cell-align") ?? null));
        return delimiterOf(aligns.size === 1 ? [...aligns][0] : null);
      });
      const lines = grid.map((cells) => line(cells.map((cell) => cellParagraphs(cell).map(cellParagraphToMarkdown).join("<br>"))));
      lines.splice(1, 0, line(delimiter));
      return `\n\n${lines.join("\n")}${grid.length > 1 ? marker : ""}\n\n`;
    },
  });

  /**
   * 数学公式：把 Tiptap 输出的 `<span data-math-inline data-latex="x^2">` 和
   * `<div data-math-block data-latex="\int_0^1 x\\,dx">` 转回 Markdown 的
   * `$x^2$` / `$$\int_0^1 x\,dx$$`。
   *
   * 关键点：
   *   - Turndown 默认会把这两种节点当成 inline/block HTML 处理，丢内容；
   *     必须显式 filter 它们，从 data-latex 属性取源码并按 MD 语法吐出。
   *   - 块级公式前后包两个换行确保被 MD 解析器当独立块（避免被并到上一段）。
   *   - 行内公式两侧加单空格防止被前后字符黏住影响识别；如果前后已经是空白
   *     字符 Turndown 在拼接时不会重复加。
   */
  td.addRule("mathInline", {
    filter: (node) =>
      node.nodeName === "SPAN" &&
      (node as Element).getAttribute("data-math-inline") != null,
    replacement: (_content, node) => {
      const latex = (node as Element).getAttribute("data-latex") || "";
      if (!latex) return "";
      return `$${latex}$`;
    },
  });

  td.addRule("mathBlock", {
    filter: (node) =>
      node.nodeName === "DIV" &&
      (node as Element).getAttribute("data-math-block") != null,
    replacement: (_content, node) => {
      const latex = (node as Element).getAttribute("data-latex") || "";
      if (!latex) return "";
      // ID 与代码块相同，独占一行写在结束 `$$` 之后：写在结束行行尾，这一行就不再闭合公式
      const id = (node as Element).getAttribute("data-block-id");
      return `\n\n$$\n${latex}\n$$${id ? `\n^${id}` : ""}\n\n`;
    },
  });

  /**
   * 脚注引用：Tiptap 输出 `<sup data-footnote-ref="id" data-footnote-identifier="id">[^id]</sup>`
   * 反向为 `[^id]`。注意：renderHTML 已经把 `[^id]` 写进 textContent，所以
   * Turndown 默认会把这段文字原样输出（外面再加一层 sup 标签的话也会被默认
   * 规则处理）。这里显式 filter 接管，避免出双重 `[^id]` 或残留 `<sup>` 包装。
   */
  td.addRule("footnoteRef", {
    filter: (node) => {
      if (node.nodeName !== "SUP" && node.nodeName !== "SPAN") return false;
      return (node as Element).getAttribute("data-footnote-ref") != null;
    },
    replacement: (_content, node) => {
      const el = node as Element;
      const id =
        el.getAttribute("data-footnote-identifier") ||
        el.getAttribute("data-footnote-ref") ||
        "";
      if (!id) return "";
      return `[^${id}]`;
    },
  });

  /**
   * 脚注定义：Tiptap 输出 `<div data-footnote-def="id" data-footnote-identifier="id"
   * data-footnote-content="...">[^id]: content</div>`。反向为 `[^id]: content`。
   * 块级输出，前后空行保证被 MD 当作独立块。
   */
  td.addRule("footnoteDef", {
    filter: (node) =>
      node.nodeName === "DIV" &&
      (node as Element).getAttribute("data-footnote-def") != null,
    replacement: (_content, node) => {
      const el = node as Element;
      const id =
        el.getAttribute("data-footnote-identifier") ||
        el.getAttribute("data-footnote-def") ||
        "";
      const content = el.getAttribute("data-footnote-content") || "";
      if (!id) return "";
      // content 中的换行折成 markdown 的「续行缩进」（4 空格），符合 Pandoc 写法
      const escapedContent = content.replace(/\n/g, "\n    ");
      return `\n\n[^${id}]: ${escapedContent}\n\n`;
    },
  });

  /**
   * 视频节点：Tiptap renderHTML 输出
   *   <div data-video-platform="..." data-kind="..." data-src="..." data-original-url="...">
   *     <iframe|video src="..." .../>
   *   </div>
   * Turndown 默认会递归处理该 div 并丢掉所有子节点。
   * 这里接管：当检测到 data-video-platform 时，调 videoNodeToMarkdown 产出
   *   - HTML 块（支持原样播放）
   *   - + 一行 [🎬 视频链接](url) 兼容不能渲染 HTML 的 MD 场景
   * 返回的块前后带空行，MD 解析器会当作独立块级 HTML 处理。
   */
  td.addRule("videoEmbed", {
    filter: (node) =>
      node.nodeName === "DIV" &&
      (node as Element).getAttribute("data-video-platform") != null,
    replacement: (_content, node) => {
      const el = node as Element;
      return videoNodeToMarkdown({
        src: el.getAttribute("data-src") || "",
        kind: (el.getAttribute("data-kind") as any) || "iframe",
        platform: (el.getAttribute("data-video-platform") as any) || "unknown",
        originalUrl: el.getAttribute("data-original-url") || "",
      });
    },
  });

  // 标准 HTML 音频块在两种编辑器之间往返时保留媒体及元数据。
  td.keep(["audio"]);

  // 紧跟在另一个同类列表之后的列表换一个符号：无序改用「*」，有序改用「1)」（与 Turndown 默认的列表项规则一致，只换符号）
  td.addRule("alternateListItem", {
    filter: (node) => {
      const list = node.parentElement;
      if (node.nodeName !== "LI" || node.getAttribute("data-type") === "taskItem" || node.getAttribute("data-block-id")) return false;
      return list?.nodeName === "OL" ? orderedDelimiterOf(list) === ")" : list?.nodeName === "UL" && bulletMarkerOf(list) === "*";
    },
    replacement: (content, node) => {
      const list = node.parentElement as Element;
      const prefix = list.nodeName === "OL"
        ? `${Number(list.getAttribute("start") || 1) + Array.from(list.children).indexOf(node as Element)})  `
        : "*   ";
      const paragraph = /\n$/.test(content);
      const body = content.replace(/^\n+|\n+$/g, "") + (paragraph ? "\n" : "");
      return prefix + body.replace(/\n/gm, `\n${" ".repeat(prefix.length)}`) + (node.nextSibling ? "\n" : "");
    },
  });

  // 列表项的首段：listItem 渲染为 <li><p>…</p>…</li>，taskItem 渲染为 <li><label>…</label><div><p>…</p>…</div></li>
  const listItemOfLeadParagraph = (p: Element): Element | null => {
    const parent = p.parentElement;
    if (!parent || parent.firstElementChild !== p) return null;
    if (parent.nodeName === "LI") return parent;
    const item = parent.parentElement;
    return parent.nodeName === "DIV" && item?.nodeName === "LI" && item.getAttribute("data-type") === "taskItem" ? item : null;
  };
  // 首段已在行尾写出 ID 的列表项（Turndown 先转换子节点，再转换列表项本身）
  const listItemsWithLeadMarker = new WeakSet<Element>();

  // Persist universal block identity in Markdown using the compatible `^blk_xxx` suffix.
  td.addRule("nowenBlockId", {
    filter: (node) => {
      if (!(node instanceof Element)) return false;
      if (node.getAttribute("data-block-id")) return /^(H[1-6]|P|LI|BLOCKQUOTE|PRE)$/.test(node.nodeName);
      // 首段自己没有 ID（如 MD 转回的富文本）时，仍要替带 ID 的列表项写出标记
      return node.nodeName === "P" && Boolean(listItemOfLeadParagraph(node)?.getAttribute("data-block-id"));
    },
    replacement: (content, node) => {
      const el = node as Element;
      const id = el.getAttribute("data-block-id") || "";
      const clean = content.replace(/^\n+|\n+$/g, "").trim();
      const item = el.nodeName === "P" ? listItemOfLeadParagraph(el) : null;
      if (item) {
        // 首段与列表项共用一行，一行只能带一个标记：写列表项的 ID，首段自己的 ID 不写出，
        // 转回富文本后由编辑器重新分配（后端的 Markdown 块模型也把这一行的标记当作列表项 ID）
        const itemId = item.getAttribute("data-block-id");
        if (!itemId) return content;
        listItemsWithLeadMarker.add(item);
        // 起始编号不是 1 的有序列表不能打断段落（CommonMark）：紧跟在首段后面时要空一行，否则被当成这一段的续行而丢掉列表
        const next = el.nextElementSibling;
        const gap = next?.nodeName === "OL" && Number(next.getAttribute("start") || 1) !== 1 ? "\n\n" : "";
        return `${clean} ^${itemId}${gap}`;
      }
      if (!id) return content;
      // 对齐与代码块标题只能用 HTML 表达：保留编辑器 HTML（自带 data-block-id），不能被 ID 规则吞掉。
      // 引用块末段对齐时也用 HTML：自己的 ID 随属性保留，行尾仍留给引用块的标记
      if ((el.nodeName === "P" || /^H[1-6]$/.test(el.nodeName)) && alignOf(el)) return `\n\n${oneLineHtml(el)}\n\n`;
      if (el.nodeName === "PRE" && el.getAttribute("data-title")) return `\n\n${oneLineHtml(el)}\n\n`;
      // 引用块最后一段与引用块共用标记行，一行只能带一个标记：写引用块的 ID，这一段自己的 ID 不写出
      if (el.nodeName === "P" && el.parentElement?.nodeName === "BLOCKQUOTE" && el.parentElement.lastElementChild === el) return `\n\n${clean}\n\n`;
      if (/^H[1-6]$/.test(el.nodeName)) {
        const level = Number(el.nodeName.slice(1));
        return `\n\n${"#".repeat(level)} ${clean} ^${id}\n\n`;
      }
      if (el.nodeName === "LI") {
        const task = el.getAttribute("data-type") === "taskItem";
        const checked = el.getAttribute("data-checked") === "true";
        const list = el.parentElement;
        const ordered = list?.nodeName === "OL";
        // 有序列表按起始编号顺排（与 Turndown 默认规则一致）：写死「1.」会丢掉起始编号不是 1 的列表的编号
        const number = Number(list?.getAttribute("start") || 1) + Array.from(list?.children ?? []).indexOf(el);
        const marker = task ? `${bulletMarkerOf(list)} [${checked ? "x" : " "}]` : (ordered ? `${number}${orderedDelimiterOf(list)}` : bulletMarkerOf(list));
        const body = content.replace(/^\n+|\n+$/g, "");
        // 首段为空时 Turndown 把它当空白节点跳过，没有写出 ID：补在标记之后
        const withId = listItemsWithLeadMarker.has(el) ? body : ` ^${id}${body ? `\n\n${body}` : ""}`;
        // 续行缩进到内容列（「- 」后 2 格，「1. 」后 3 格，「10. 」后 4 格），否则嵌套列表和后续段落会脱离该项被拍平
        return `${marker} ${withId.replace(/\n(?=[^\n])/g, `\n${" ".repeat(ordered ? marker.length + 1 : 2)}`)}\n`;
      }
      if (el.nodeName === "BLOCKQUOTE") {
        // 引用块的标记写在最后一行行尾。末块是标题、列表项或代码块时，它们自己的标记已占着这一行
        // （末段的已在上面让出）：一行只能带一个标记，保留末块的，引用块的 ID 不写出，转回富文本后由编辑器重新分配
        const lastLineHasMarker = /(?:^|\s)\^blk_[A-Za-z0-9_-]{6,}$/.test(clean);
        return `\n\n> ${clean.replace(/\n/g, "\n> ")}${lastLineHasMarker ? "" : ` ^${id}`}\n\n`;
      }
      if (el.nodeName === "PRE") {
        const code = el.querySelector("code");
        const source = (code?.textContent || el.textContent || "").replace(/\n$/, "");
        const language = (code?.getAttribute("class") || "").match(/(?:^|\s)language-([^\s]+)/)?.[1] || "";
        const longestBacktickRun = Math.max(0, ...Array.from(source.matchAll(/`+/g), (match) => match[0].length));
        const fence = "`".repeat(Math.max(3, longestBacktickRun + 1));
        return `\n\n${fence}${language}\n${source}\n${fence}\n^${id}\n\n`;
      }
      return `\n\n${clean} ^${id}\n\n`;
    },
  });

  td.addRule("nowenNoteLink", {
    filter: (node) => node.nodeName === "A" && ((node as Element).getAttribute("href") || "").startsWith("note:"),
    replacement: (content, node) => {
      const el = node as Element;
      const href = el.getAttribute("href") || "";
      const rel = el.getAttribute("rel") || "";
      const alias = /\bnowen-title-alias\b/.test(rel) ? content.replace(/^\s+|\s+$/g, "") : "";
      return alias ? `[[${href}|${alias.replace(/\]/g, "\\]")}]]` : `[[${href}]]`;
    },
  });

  td.addRule("nowenBlockEmbed", {
    filter: (node) => node.nodeName === "DIV" && (node as Element).getAttribute("data-nowen-block-embed") != null,
    replacement: (_content, node) => {
      const href = (node as Element).getAttribute("data-nowen-block-embed") || "";
      return href ? `\n\n![[${href}]]\n\n` : "";
    },
  });

  addAiProvenanceMarkdownRule(td);
  _turndown = td;
  return td;
}

/**
 * Tiptap JSON 字符串 -> Markdown
 * 转换链路：JSON -> (generateHTML) -> HTML -> (turndown) -> MD
 * 失败时返回空串。
 */
export function tiptapJsonToMarkdown(jsonOrString: unknown): string {
  try {
    const json =
      typeof jsonOrString === "string" ? JSON.parse(jsonOrString) : jsonOrString;
    if (!json || typeof json !== "object") return "";
    const extensions = getTiptapExtensions();
    const html = generateHTML(preservePluginContent(json, extensions, pluginTypesWithoutMarkdownRule()) as JSONContent, extensions);
    if (!html) return "";
    // Turndown 与 trim 会吃掉文末空任务项「- [ ] 」的尾随空格；GFM 要求任务标记后有空白，
    // 否则转回富文本会变成内容为「[ ]」的普通列表项。
    // 开头只去掉普通空白：String.trim 也会删掉不间断空格，首段用 Tab 插入的缩进会丢失。
    return getTurndown().turndown(html).replace(/^[\r\n\t ]+/, "").trimEnd()
      .replace(/(^|\n)([ \t>]*- \[[ x]\])$/, "$1$2 ");
  } catch (err) {
    console.warn("[contentFormat] tiptapJsonToMarkdown failed:", err);
    return "";
  }
}

/**
 * 把任意格式的 note.content 规范化为 Markdown。
 * MD 编辑器在**打开**笔记时调用；打开后用户编辑保存的就是纯 MD。
 * 笔记自己声明了格式时要传 contentFormat，见 detectNoteFormat。
 *
 * - md        -> 原样返回
 * - tiptap-json -> 走 tiptapJsonToMarkdown
 * - html      -> 用 Turndown 直接转（极少见路径）
 * - empty     -> 空串
 */
export function normalizeToMarkdown(
  content: string | null | undefined,
  fallbackText?: string,
  contentFormat?: string | null,
): string {
  const fmt = detectNoteFormat(content, contentFormat);
  switch (fmt) {
    case "empty":
      return "";
    case "md":
      return content as string;
    case "tiptap-json": {
      const md = tiptapJsonToMarkdown(content as string);
      // 转换结果为空但原内容有文本时，优雅降级为 contentText
      if (!md && fallbackText) return fallbackText;
      return md;
    }
    case "html": {
      try {
        return getTurndown().turndown(content as string).trim();
      } catch {
        return fallbackText || "";
      }
    }
  }
}

/**
 * 从 Markdown 提取纯文本（用于写入 note.contentText，供全文搜索 / 摘要显示使用）。
 *
 * 规则（简化版，不依赖完整的 MD 解析器，保持性能）：
 *   - 去掉代码围栏 ``` 及其内部（搜索不索引代码块）
 *   - 去掉行内代码反引号
 *   - 去掉 #、>、*、_、~ 等标记
 *   - 去掉图片 ![alt](url) 只保留 alt
 *   - 去掉链接 [text](url) 只保留 text
 *   - 去掉 HTML 标签
 *   - 合并多余空白
 */
export function markdownToPlainText(md: string): string {
  if (!md) return "";
  let text = projectMarkdownForUser(md);

  // 围栏代码块
  text = text.replace(/```[\s\S]*?```/g, "");
  // 行内代码
  text = text.replace(/`([^`]+)`/g, "$1");
  // 图片
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  // Nowen 内部链接 / 块嵌入：别名保留，自动标题保留稳定 ID 的可读占位。
  text = text.replace(/!?\[\[note:[0-9a-f-]{36}(?:#blk:[A-Za-z0-9_-]+)?(?:\|([^\]]+))?\]\]/gi, (_match, alias) => alias || "关联笔记");
  // 原生思维导图引用是结构元数据，不把 UUID 暴露到全文摘要。
  text = text.replace(/!\[\[mindmap:[0-9a-f-]{36}\]\]/gi, "思维导图");
  // 链接
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // HTML 标签（含 <span style="color/font-size"> 这类 inline 样式包装：
  // 仅剥标签，保留内部文字，避免全文搜索因为外观格式而漏命中）
  text = text.replace(/<[^>]+>/g, "");
  // 标题井号、引用符号、列表标记
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s{0,3}>\s?/gm, "");
  text = text.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, "");
  text = text.replace(/^\s*\d+\.\s+/gm, "");
  // 行内格式标记
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/\*([^*]+)\*/g, "$1");
  text = text.replace(/__([^_]+)__/g, "$1");
  text = text.replace(/_([^_]+)_/g, "$1");
  text = text.replace(/~~([^~]+)~~/g, "$1");
  text = text.replace(/==([^=]+)==/g, "$1");
  // 水平线
  text = text.replace(/^\s*([-*_])\1{2,}\s*$/gm, "");
  // 表格分隔
  text = text.replace(/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/gm, "");
  // 脚注：定义行 `[^id]: 内容` → 保留内容文本；引用 `[^id]` → 去掉
  // 全文搜索语义化更合理（脚注内容应该可被搜到，引用标记本身不重要）
  text = text.replace(/^\[\^[A-Za-z0-9_-]+\]:\s?/gm, "");
  text = text.replace(/\[\^[A-Za-z0-9_-]+\]/g, "");
  // 派生块 ID 是结构元数据，不进入全文索引与摘要。
  text = text.replace(/(?:\s+|^)\^blk_[A-Za-z0-9_-]{6,}\s*$/gm, "");
  // 合并多余空白
  text = text.replace(/[ \t]+\n/g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");

  return text.trim();
}

// ---------- Markdown → HTML / Tiptap JSON（MD → 富文本 回路） ----------
//
// 作用：
//   当用户在 MD 编辑器保存了纯 Markdown，后又切到 Tiptap 时，需要把 MD
//   "还原"为富文本可解析的结构。之前 TiptapEditor 里的 `parseContent`
//   对非 JSON、非 HTML 字符串只会塞进一个段落，导致标题/列表/代码块等
//   结构全部塌缩，表现为"切到富文本后修改的内容丢失"（实际是渲染前就已失去结构）。
//
// 实现思路：
//   1. 用 @lezer/markdown + GFM 扩展把 MD 解析成语法树
//   2. 遍历语法树递归渲染成 HTML 字符串
//   3. 把 HTML 交给 Tiptap 的 generateJSON（已在上面配好的 extensions）
//      → 产出标准 ProseMirror JSON
//
// 范围：
//   覆盖 StarterKit + 我们自定义的所有节点（含 GFM 表格/任务列表/删除线）。
//   不支持的边缘语法直接以原文 escape 后落入段落，不会崩。

/**
 * 获取共享的 lezer-markdown GFM parser（惰性）
 */
let _mdParser: ReturnType<typeof baseMdParser.configure> | null = null;
function getMdParser() {
  if (_mdParser) return _mdParser;
  _mdParser = baseMdParser.configure([GFM]);
  return _mdParser;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(str: string): string {
  return str.replace(/"/g, "&quot;").replace(/\n/g, " ");
}

/**
 * 还原反斜杠转义（`\_` → `_`）。链接地址与 URL 节点的原文不会拆出 Escape 子节点，
 * 而 Turndown 会转义正文与链接文字里的 `_`、`*` 等字符、链接地址里的括号。
 */
function unescapeMarkdown(str: string): string {
  return str.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

/**
 * 取某节点在原文里覆盖的文本
 */
function sliceText(src: string, node: { from: number; to: number }): string {
  return src.slice(node.from, node.to);
}

/**
 * 取节点的"有效子节点"（跳过 mark 类）
 */
function childrenOf(node: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  let c = node.firstChild;
  while (c) {
    out.push(c);
    c = c.nextSibling;
  }
  return out;
}

/**
 * 判断是否为"标记"类节点（不参与文本渲染，如 `**` / `#` / `>` / `` ` `` 等）
 */
function isMarkNode(name: string): boolean {
  return (
    name === "HeaderMark" ||
    name === "EmphasisMark" ||
    name === "CodeMark" ||
    name === "LinkMark" ||
    name === "ListMark" ||
    name === "QuoteMark" ||
    name === "LinkLabel" ||
    name === "LinkTitle" ||
    name === "CodeInfo" ||
    name === "TaskMarker" ||
    name === "TableDelimiter" ||
    // GFM Strikethrough 的 `~~` 标记节点名（@lezer/markdown GFM 扩展）
    name === "StrikethroughMark"
  );
}

/**
 * 渲染 inline 节点序列为 HTML 片段
 *
 * 策略：
 *   - 把所有直接子节点（含 HeaderMark / EmphasisMark 等 mark 类）纳入
 *     "已覆盖区间"，mark 区间跳过不输出（`**` / `#` 只是语法标记，不是内容）；
 *   - 非 mark 的 child 走 renderInlineNode 产出 HTML；
 *   - 区间之外的"gap"（通常只是空格）作为普通文本转义输出。
 *
 * 关键修正：以前用"已过滤掉 mark 的 child 列表"来推游标，会把 mark 节点覆盖
 * 的 `**` / `# ` 原文当成 gap escapeHtml 出来，表现为：
 *   "# H1"  → "<h1># H1</h1>"      （# 漏出）
 *   "**bold**" → "<strong>**bold**</strong>" （** 漏出）
 */
function renderInlineChildren(src: string, parent: SyntaxNode, keepMarks = false): string {
  const allKids = childrenOf(parent);
  let out = "";
  let cursor = parent.from;
  for (const child of allKids) {
    if (child.from > cursor) {
      out += escapeHtml(src.slice(cursor, child.from));
    }
    if (isMarkNode(child.name)) {
      // 跳过标记符（`**`、`#`、`` ` `` 等）；keepMarks 时作为普通文字输出
      if (keepMarks) out += escapeHtml(sliceText(src, child));
    } else {
      out += renderInlineNode(src, child);
    }
    cursor = child.to;
  }
  if (cursor < parent.to) {
    out += escapeHtml(src.slice(cursor, parent.to));
  }
  return out;
}

function renderInlineNode(src: string, node: SyntaxNode): string {
  const name = node.name;
  switch (name) {
    case "Emphasis":
      return `<em>${renderInlineChildren(src, node)}</em>`;
    case "StrongEmphasis":
      return `<strong>${renderInlineChildren(src, node)}</strong>`;
    case "Strikethrough":
      return `<s>${renderInlineChildren(src, node)}</s>`;
    case "InlineCode": {
      // 去掉首尾的反引号；lezer 里 InlineCode 包含 CodeMark 子节点
      // 这里直接提取中间的代码文本
      const inner = extractInlineCodeText(src, node);
      return `<code>${escapeHtml(inner)}</code>`;
    }
    case "Link": {
      // 结构：Link [ LinkMark "[" , inline... , LinkMark "]" , LinkMark "(", URL, LinkMark ")" ]
      // 链接文字本身是 URL 时会出现两个 URL 子节点，最后一个才是目标地址。
      const url = findLastChildText(src, node, "URL");
      const inner = renderLinkLabel(src, node);
      if (url) return `<a href="${escapeAttr(unescapeMarkdown(url))}">${inner}</a>`;
      // `[a]()`：目标为空的行内链接，只保留文字
      if (childrenOf(node).some((kid) => kid.name === "LinkMark" && sliceText(src, kid) === "(")) return inner;
      // 引用式 `[t][ref]` / `[t][]` / `[t]`：有定义才是链接，否则按 CommonMark 是普通文字，保留方括号
      const href = resolveLinkReference(src, node);
      if (href) return `<a href="${escapeAttr(href)}">${inner}</a>`;
      return renderInlineChildren(src, node, true);
    }
    case "Image": {
      // 结构：Image [ "!", "[", alt..., "]", "(", URL, ")" ]
      const url = findLastChildText(src, node, "URL");
      const alt = extractImageAlt(src, node);
      if (!url) return escapeHtml(sliceText(src, node));
      return `<img src="${escapeAttr(url)}" alt="${escapeAttr(alt)}">`;
    }
    case "Autolink":
    case "URL": {
      // URL 节点：<…> 自动链接的地址，或 GFM 识别出的裸 URL / www. / 邮箱。
      // 裸 URL 里的 `\_` 等来自 Turndown 对正文的转义，需要还原；<…> 内按 CommonMark 不处理转义
      const raw = sliceText(src, node).replace(/^[<]|[>]$/g, "");
      const text = name === "URL" ? unescapeMarkdown(raw) : raw;
      let href = text;
      if (/^www\./i.test(text)) href = `http://${text}`;
      else if (!/^[a-z][a-z0-9+.-]*:/i.test(text) && text.includes("@")) href = `mailto:${text}`;
      return `<a href="${escapeAttr(href)}">${escapeHtml(text)}</a>`;
    }
    case "HardBreak":
      return "<br>";
    case "Escape":
      // `\[`、`\*` 等反斜杠转义只输出被转义的字符（Turndown 输出 Markdown 时会转义这些字符）
      return escapeHtml(sliceText(src, node).slice(1));
    case "HTMLTag":
    case "HTMLBlock":
      // 原样输出 HTML 片段（让 Tiptap 自己决定如何 parse）
      return sliceText(src, node);
    case "Entity":
      return sliceText(src, node);
    default:
      // 兜底：含子节点则递归，否则作为纯文本 escape
      if (node.firstChild) return renderInlineChildren(src, node);
      return escapeHtml(sliceText(src, node));
  }
}

/**
 * 当前文档的链接引用定义（规范化标签 → URL），只在 markdownToHtml 同步渲染期间有效。
 */
let linkReferenceUrls = new Map<string, string>();

function normalizeLinkLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function collectLinkReferenceUrls(src: string, tree: Tree): Map<string, string> {
  const urls = new Map<string, string>();
  tree.iterate({
    enter: (ref) => {
      if (ref.name !== "LinkReference") return;
      const label = normalizeLinkLabel(findChildText(src, ref.node, "LinkLabel")?.slice(1, -1) ?? "");
      const url = findChildText(src, ref.node, "URL")?.replace(/^<([\s\S]*)>$/, "$1");
      // 同一标签有多个定义时以第一个为准（CommonMark）
      if (label && url && !urls.has(label)) urls.set(label, url);
      return false;
    },
  });
  return urls;
}

function resolveLinkReference(src: string, node: SyntaxNode): string | undefined {
  // `[t][ref]` 用 ref；折叠式 `[t][]` 与简写式 `[t]` 用链接文字本身
  const label = findChildText(src, node, "LinkLabel")?.slice(1, -1);
  const kids = childrenOf(node);
  const open = kids.find((kid) => kid.name === "LinkMark" && sliceText(src, kid) === "[");
  const close = kids.find((kid) => kid.name === "LinkMark" && sliceText(src, kid) === "]");
  const text = open && close ? src.slice(open.to, close.from) : "";
  return linkReferenceUrls.get(normalizeLinkLabel(label || text));
}

function renderLinkLabel(src: string, node: SyntaxNode): string {
  const kids = childrenOf(node);
  const open = kids.findIndex((kid) => kid.name === "LinkMark" && sliceText(src, kid) === "[");
  const close = kids.findIndex((kid, index) => index > open && kid.name === "LinkMark" && sliceText(src, kid) === "]");
  if (open < 0 || close <= open) return "";

  let html = "";
  let cursor = kids[open].to;
  for (const child of kids.slice(open + 1, close)) {
    if (child.from > cursor) html += escapeHtml(src.slice(cursor, child.from));
    if (child.name === "URL") html += escapeHtml(unescapeMarkdown(sliceText(src, child)));
    else if (!isMarkNode(child.name)) html += renderInlineNode(src, child);
    cursor = child.to;
  }
  if (cursor < kids[close].from) html += escapeHtml(src.slice(cursor, kids[close].from));
  return html;
}

function extractInlineCodeText(src: string, node: SyntaxNode): string {
  // lezer InlineCode 通常含两个 CodeMark（前后反引号），中间是 text
  const marks: SyntaxNode[] = [];
  let c = node.firstChild;
  while (c) {
    if (c.name === "CodeMark") marks.push(c);
    c = c.nextSibling;
  }
  if (marks.length >= 2) {
    const start = marks[0].to;
    const end = marks[marks.length - 1].from;
    return src.slice(start, end);
  }
  // 没有 mark 子节点就裸取
  return sliceText(src, node).replace(/^`+|`+$/g, "");
}

function extractImageAlt(src: string, node: SyntaxNode): string {
  // Image 子节点模式：? LinkMark("!") LinkMark("[") <inline...> LinkMark("]") LinkMark("(") URL LinkMark(")")
  // alt 就是在第一个 "[" 与对应 "]" 之间的原文
  const kids = childrenOf(node);
  const openIdx = kids.findIndex(
    (k) => k.name === "LinkMark" && sliceText(src, k) === "["
  );
  const closeIdx = kids.findIndex(
    (k, i) => i > openIdx && k.name === "LinkMark" && sliceText(src, k) === "]"
  );
  if (openIdx >= 0 && closeIdx > openIdx) {
    return src.slice(kids[openIdx].to, kids[closeIdx].from);
  }
  return "";
}

function findChildText(
  src: string,
  node: SyntaxNode,
  childName: string
): string | null {
  let c = node.firstChild;
  while (c) {
    if (c.name === childName) return sliceText(src, c).trim();
    c = c.nextSibling;
  }
  return null;
}

function findLastChildText(
  src: string,
  node: SyntaxNode,
  childName: string,
): string | null {
  let value: string | null = null;
  let child = node.firstChild;
  while (child) {
    if (child.name === childName) value = sliceText(src, child).trim();
    child = child.nextSibling;
  }
  return value;
}

/**
 * 渲染块级节点为 HTML
 */
function renderBlock(src: string, node: SyntaxNode): string {
  const name = node.name;

  // 标题
  const atx = name.match(/^ATXHeading([1-6])$/);
  if (atx) {
    const level = parseInt(atx[1], 10);
    // heading 的 child 里除了 HeaderMark 都是 inline
    // 但 HeaderMark 可能在首尾（`### foo ###`）
    const inner = renderInlineChildren(src, node).trim();
    return `<h${level}>${inner}</h${level}>`;
  }
  const setext = name.match(/^SetextHeading([1-2])$/);
  if (setext) {
    const level = parseInt(setext[1], 10);
    const inner = renderInlineChildren(src, node).trim();
    return `<h${level}>${inner}</h${level}>`;
  }

  switch (name) {
    case "Paragraph":
      return `<p>${renderInlineChildren(src, node)}</p>`;

    case "Blockquote": {
      const inner = childrenOf(node)
        .filter((c) => !isMarkNode(c.name))
        .map((c) => renderBlock(src, c))
        .join("");
      return `<blockquote>${inner}</blockquote>`;
    }

    case "BulletList":
    case "OrderedList": {
      const items = childrenOf(node).filter((c) => c.name === "ListItem");
      // GFM 任务列表：ListItem 下的第一个 Paragraph 第一 child 可能是 Task
      const isTaskList = items.length > 0 && items.every((it) => hasTask(it));
      if (isTaskList) {
        const lis = items.map((it) => renderTaskItem(src, it)).join("");
        return `<ul data-type="taskList">${lis}</ul>`;
      }
      const tag = name === "BulletList" ? "ul" : "ol";
      const lis = items.map((it) => renderListItem(src, it)).join("");
      // 有序列表的起始编号
      if (tag === "ol") {
        const first = items[0];
        if (first) {
          const markerMatch = src.slice(first.from, first.to).match(/^\s*(\d+)/);
          if (markerMatch) {
            const start = parseInt(markerMatch[1], 10);
            if (start !== 1) return `<ol start="${start}">${lis}</ol>`;
          }
        }
      }
      return `<${tag}>${lis}</${tag}>`;
    }

    case "FencedCode":
    case "CodeBlock": {
      const info = findChildText(src, node, "CodeInfo") || "";
      const code = extractCodeText(src, node);
      const langAttr = info ? ` class="language-${escapeAttr(info)}"` : "";
      return `<pre><code${langAttr}>${escapeHtml(code)}</code></pre>`;
    }

    case "HorizontalRule":
      return "<hr>";

    case "HTMLBlock":
      return sliceText(src, node);

    case "Table":
      return renderTable(src, node);

    default:
      // 兜底：作为段落输出，escape 原文
      return `<p>${escapeHtml(sliceText(src, node))}</p>`;
  }
}

function hasTask(listItem: SyntaxNode): boolean {
  // ListItem → Paragraph → Task (GFM)
  let c = listItem.firstChild;
  while (c) {
    if (c.name === "Task") return true;
    if (c.name === "Paragraph") {
      let cc = c.firstChild;
      while (cc) {
        if (cc.name === "Task") return true;
        cc = cc.nextSibling;
      }
    }
    c = c.nextSibling;
  }
  return false;
}

function renderListItem(src: string, item: SyntaxNode): string {
  const inner = childrenOf(item)
    .filter((c) => !isMarkNode(c.name))
    .map((c) => {
      // 行内内容以 Paragraph 包着就直接渲染段落；若是嵌套 List 就递归 block
      if (
        c.name === "BulletList" ||
        c.name === "OrderedList" ||
        c.name === "Blockquote" ||
        c.name === "FencedCode" ||
        c.name === "CodeBlock"
      ) {
        return renderBlock(src, c);
      }
      if (c.name === "Paragraph") {
        return `<p>${renderInlineChildren(src, c)}</p>`;
      }
      if (c.name === "Task") {
        // 混合列表（只有部分项是任务）按普通列表渲染：任务标记作为文字保留，其余行内内容照常渲染
        const marker = findChildText(src, c, "TaskMarker") ?? "";
        return `<p>${escapeHtml(marker)}${renderInlineChildren(src, c)}</p>`;
      }
      return renderBlock(src, c);
    })
    .join("");
  return `<li>${inner}</li>`;
}

function renderTaskItem(src: string, item: SyntaxNode): string {
  // 找到 Task 节点，判断 [x] 还是 [ ]
  let checked = false;
  let taskNode: SyntaxNode | null = null;
  let c = item.firstChild;
  while (c && !taskNode) {
    if (c.name === "Task") taskNode = c;
    else if (c.name === "Paragraph") {
      let cc = c.firstChild;
      while (cc && !taskNode) {
        if (cc.name === "Task") taskNode = cc;
        cc = cc.nextSibling;
      }
    }
    c = c.nextSibling;
  }
  if (taskNode) {
    // 只看 TaskMarker：正文里的 `[x]` 是普通文字，不代表勾选
    checked = /^\[[xX]\]$/.test(findChildText(src, taskNode, "TaskMarker") ?? "");
  }

  // 渲染 item 内容（去掉 Task 节点本身）
  const inner = childrenOf(item)
    .filter((c) => !isMarkNode(c.name))
    .map((c) => {
      if (c.name === "Task") {
        // @lezer/markdown GFM 把 Task 直接挂在 ListItem 下（取代首个 Paragraph），
        // 子节点是 TaskMarker + 行内节点；TaskMarker 属于标记节点，渲染时跳过。
        return `<p>${renderInlineChildren(src, c).trim()}</p>`;
      }
      if (c.name === "Paragraph") {
        // 跳过 Task 子节点
        let html = "";
        let cursor = c.from;
        let cc = c.firstChild;
        while (cc) {
          if (cc.from > cursor) {
            html += escapeHtml(src.slice(cursor, cc.from));
          }
          if (cc.name === "Task") {
            // 跳过
          } else if (!isMarkNode(cc.name)) {
            html += renderInlineNode(src, cc);
          }
          cursor = cc.to;
          cc = cc.nextSibling;
        }
        if (cursor < c.to) {
          html += escapeHtml(src.slice(cursor, c.to));
        }
        return `<p>${html.trim()}</p>`;
      }
      return renderBlock(src, c);
    })
    .join("");

  return `<li data-type="taskItem" data-checked="${checked}">${inner}</li>`;
}

function extractCodeText(src: string, node: SyntaxNode): string {
  // 找 CodeText 子节点；若没有就去掉首尾的 ``` 围栏
  let c = node.firstChild;
  const parts: string[] = [];
  while (c) {
    if (c.name === "CodeText") parts.push(sliceText(src, c));
    c = c.nextSibling;
  }
  if (parts.length > 0) return parts.join("");
  // 兜底：剥围栏
  const raw = sliceText(src, node);
  return raw.replace(/^```[^\n]*\n?/, "").replace(/```\s*$/, "");
}

/** 分隔行每列的对齐：`:---` 左、`:---:` 居中、`---:` 右，没有冒号为空串 */
function parseTableAligns(delimiterRow: string): string[] {
  return delimiterRow.trim().replace(/^\||\|$/g, "").split("|").map((spec) => {
    const s = spec.trim();
    if (s.startsWith(":")) return s.endsWith(":") ? "center" : "left";
    return s.endsWith(":") ? "right" : "";
  });
}

/** GFM 规定单元格里的 `\|` 在行内代码中同样表示 `|`；lezer 只在普通文字里按转义处理，这里补上 */
function renderTableCellInline(src: string, cell: SyntaxNode): string {
  return renderInlineChildren(src, cell).replace(
    /<code>([^<]*)<\/code>/g,
    (_m, code: string) => `<code>${code.replace(/\\\|/g, "|")}</code>`,
  );
}

function renderTable(src: string, node: SyntaxNode): string {
  // GFM Table 结构：
  //   Table
  //     TableHeader
  //       TableRow → TableCell*
  //     TableDelimiter
  //     TableRow*
  //       TableCell*
  let header: SyntaxNode | null = null;
  const rows: SyntaxNode[] = [];
  // 分隔行决定各列对齐，写成单元格的 align 属性（TableFidelityExtension 会解析）
  let aligns: string[] = [];
  let c = node.firstChild;
  while (c) {
    if (c.name === "TableHeader") header = c;
    else if (c.name === "TableRow") rows.push(c);
    else if (c.name === "TableDelimiter") aligns = parseTableAligns(sliceText(src, c));
    c = c.nextSibling;
  }

  const renderRow = (row: SyntaxNode, tag: "th" | "td") => {
    // 按 `|` 分隔符切出单元格：lezer 不给空单元格生成 TableCell 节点，直接跳过会让后面的单元格错列
    const cells: Array<SyntaxNode | null> = [];
    let pending: SyntaxNode | null = null;
    let atRowStart = true;
    let cc = row.firstChild;
    while (cc) {
      if (cc.name === "TableCell") pending = cc;
      else if (cc.name === "TableDelimiter") {
        // 行首的 `|` 前面没有单元格
        if (pending || !atRowStart) cells.push(pending);
        pending = null;
        atRowStart = false;
      }
      cc = cc.nextSibling;
    }
    if (pending) cells.push(pending);
    const html = cells.map((cell, i) => {
      const align = aligns[i] ? ` align="${aligns[i]}"` : "";
      return `<${tag}${align}>${cell ? renderTableCellInline(src, cell) : ""}</${tag}>`;
    });
    return `<tr>${html.join("")}</tr>`;
  };

  let html = "<table>";
  if (header) {
    // TableHeader 下可能就是一堆 TableCell 直接挂着（lezer 实现差异），
    // 这里兼容两种：先试找 TableRow，没有就把 header 自己当 row
    const headerRow = (() => {
      let cc = header.firstChild;
      while (cc) {
        if (cc.name === "TableRow") return cc;
        cc = cc.nextSibling;
      }
      return header;
    })();
    html += `<thead>${renderRow(headerRow, "th")}</thead>`;
  }
  if (rows.length) {
    html += "<tbody>";
    for (const r of rows) html += renderRow(r, "td");
    html += "</tbody>";
  }
  html += "</table>";
  return html;
}

// 块级公式可能写在引用块或列表项里，每个续行都带着容器前缀（`> `、缩进）。整段被抽成占位符时，这些前缀要一起去掉，
// 否则会混进公式源码，渲染出错，并随往返逐轮累积。前缀以结束行 `$$` 前面的那一段为准（容器里每一行的前缀都相同）；
// 结束 `$$` 前面是公式文字、无从判断时保持原样，所以顶层公式自带的缩进、以 `>` 开头的行不受影响。
function stripMathContainerPrefix(body: string): string {
  const lines = body.split("\n");
  const prefix = lines[lines.length - 1];
  if (lines.length < 2 || !prefix || /[^ \t>]/.test(prefix)) return body;
  // `>` 后面的空格可以省略（引用块里的空行写成 `>`）
  const bare = prefix.trimEnd();
  return lines
    .map((line, index) => (index === 0 ? line : line.startsWith(prefix) ? line.slice(prefix.length) : line.startsWith(bare) ? line.slice(bare.length) : line))
    .join("\n");
}

// 围栏代码块（``` / ~~~）和行内代码在 Markdown 里的范围，按位置排序、互不重叠。公式抽取要绕开它们：shell 里的 `$$`（进程号）、
// 代码示例里的 `$x$` 都不是公式，不绕开的话代码块被掏空，两个 `$$` 之间的正文还会被吞成一个假公式。
function findMarkdownCodeRanges(md: string): Array<[number, number]> {
  if (!md.includes("`") && !md.includes("~~~")) return [];
  // 围栏行可以带引用块、列表前缀。结束围栏与开头同一种字符、不短于开头（四个反引号的围栏里可以有三个反引号的行）；
  // 没有结束围栏时一直到文末
  const fence = /^(?:[ \t]*>)*[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})([^\n]*)$/;
  const fenced: Array<[number, number]> = [];
  let open: { from: number; run: string } | null = null;
  for (let from = 0; from <= md.length; ) {
    const newline = md.indexOf("\n", from);
    const to = newline < 0 ? md.length : newline;
    const line = fence.exec(md.slice(from, to));
    if (!open) {
      // 反引号围栏的信息串里不能再有反引号，否则是行内代码
      if (line && !(line[1][0] === "`" && line[2].includes("`"))) open = { from, run: line[1] };
    } else if (line && line[1][0] === open.run[0] && line[1].length >= open.run.length && !line[2].trim()) {
      fenced.push([open.from, to]);
      open = null;
    }
    from = to + 1;
  }
  if (open) fenced.push([open.from, md.length]);

  // 行内代码：n 个反引号开头、同样 n 个反引号结尾，不能跨段落（空行）、不能跨围栏；开头被反斜杠转义的反引号是普通字符
  const inline: Array<[number, number]> = [];
  const blankLine = /\n[ \t>\r]*\n/g;
  let blankAt = -1;
  let regionStart = 0;
  for (const [fenceFrom, fenceTo] of [...fenced, [md.length, md.length] as [number, number]]) {
    const runs: Array<[number, number]> = [];
    const ticks = /`+/g;
    const region = md.slice(regionStart, fenceFrom);
    for (let tick = ticks.exec(region); tick; tick = ticks.exec(region)) {
      const start = regionStart + tick.index;
      let slashes = 0;
      while (md[start - 1 - slashes] === "\\") slashes += 1;
      if (start + (slashes % 2) < start + tick[0].length) runs.push([start + (slashes % 2), start + tick[0].length]);
    }
    for (let i = 0; i < runs.length; i += 1) {
      const [openFrom, openTo] = runs[i];
      if (openTo > blankAt) {
        blankLine.lastIndex = openTo;
        blankAt = blankLine.exec(md)?.index ?? md.length;
      }
      for (let j = i + 1; j < runs.length && runs[j][0] < blankAt; j += 1) {
        if (runs[j][1] - runs[j][0] === openTo - openFrom) {
          inline.push([openFrom, runs[j][1]]);
          i = j;
          break;
        }
      }
    }
    regionStart = fenceTo;
  }
  return [...fenced, ...inline].sort((a, b) => a[0] - b[0]);
}

/**
 * Markdown 字符串 → HTML 字符串
 *
 * 依赖 @lezer/markdown + GFM，覆盖所有 StarterKit 支持的语法。
 * 出现任意异常时兜底为 `<p>…</p>`，保证不会整段丢内容。
 *
 * 数学公式处理：lezer/markdown 不识别 `$...$` / `$$...$$`，会把它们当成
 * 普通文本，导致下游 generateJSON 时丢失公式语义。这里在解析前先把所有
 * 公式段提取出来用占位符替换，渲染完 HTML 再回填为 `<span data-math-inline>`
 * 或 `<div data-math-block>`，让 Tiptap 的 MathInline/MathBlock parseHTML
 * 能识别。占位符用 NUL 字符 + 自增 id，保证不会与正文冲突。
 * 围栏代码块和行内代码原样保留，不在其中抽公式。
 */
function extractMathPlaceholders(md: string): {
  text: string;
  blocks: string[];
  inlines: string[];
} {
  const blocks: string[] = [];
  const inlines: string[] = [];
  // 公式不会跨过代码段，所以代码段之间的每一片正文单独抽取
  let text = "";
  let cursor = 0;
  for (const [from, to] of findMarkdownCodeRanges(md)) {
    text += extractMathFromProse(md.slice(cursor, from), blocks, inlines) + md.slice(from, to);
    cursor = to;
  }
  text += extractMathFromProse(md.slice(cursor), blocks, inlines);
  return { text, blocks, inlines };
}

function extractMathFromProse(md: string, blocks: string[], inlines: string[]): string {
  // 先抽块级 `$$...$$`（支持跨行；非贪婪；要求两侧都是 `$$`）
  // 注意：必须先于 inline，否则 `$$x$$` 会被 inline 规则错切。
  let text = md.replace(/\$\$([\s\S]+?)\$\$/g, (_m, body) => {
    const idx = blocks.push(stripMathContainerPrefix(body).trim()) - 1;
    return `\u0000MATHBLOCK${idx}\u0000`;
  });

  // 再抽行内 `$...$`：
  //   - 内部不能含 `$` 或换行
  //   - 前一个字符不是 `\`（避免 `\$` 转义美元符）
  //   - 前后边界：左侧不是数字或字母（避免 `a$b$c` 这种货币写法误判过宽，但
  //     公式场景里通常会有空白；放宽则可能误伤金额，权衡下选择保守边界）
  //   - 这种正则不能 100% 完美（KaTeX 自己的判断同样基于启发式），覆盖绝大多
  //     数日常场景即可
  text = text.replace(
    /(^|[^\\$\w])\$([^\s$][^$\n]*?[^\s$]|[^\s$])\$(?=$|[^\w$])/g,
    (_m, pre, body) => {
      const idx = inlines.push(body) - 1;
      return `${pre}\u0000MATHINLINE${idx}\u0000`;
    }
  );

  return text;
}

// 块级公式可以有多行。escapeAttr 会把换行压成空格，多行公式 RTE→MD→RTE 后就被拍平成一行（`%` 注释还会吞掉后面的内容），
// 所以换行写成字符引用，由 parseHTML 里的 getAttribute 原样读回。
function escapeBlockLatexAttr(latex: string): string {
  return escapeAttr(latex.replace(/\n/g, "&#10;"));
}

function restoreMathPlaceholders(
  html: string,
  blocks: string[],
  inlines: string[]
): string {
  // 行内：放到 <span data-math-inline data-latex="...">，文本内容不重要，
  // Tiptap parseHTML 会优先读 data-latex
  let out = html.replace(/\u0000MATHINLINE(\d+)\u0000/g, (_m, idx) => {
    const latex = inlines[Number(idx)] || "";
    const enc = escapeAttr(latex);
    return `<span data-math-inline="true" data-latex="${enc}">$${escapeHtml(latex)}$</span>`;
  });
  // 块级：放到 <div data-math-block>，外面通常被 renderBlock 包了 <p>，
  // 这里需要把"包着公式占位的段落"剥掉 <p>，否则 Tiptap parseHTML 会把
  // mathBlock 嵌进段落（block-in-inline）而被丢弃。
  // 公式块的 ID 标记（结束 `$$` 后独占一行，或旧版接在结束行行尾）与公式落在同一段：
  // 拆成公式后面只含标记的段落，由块 ID 还原挂到公式块上，不留空段落
  out = out.replace(
    // eslint-disable-next-line no-control-regex -- Match the NUL-delimited internal math placeholder.
    /<p>\s*\u0000MATHBLOCK(\d+)\u0000\s*(NOWENBLOCKIDTOKEN\d+END)?\s*<\/p>/g,
    (_m, idx, token?: string) => {
      const latex = blocks[Number(idx)] || "";
      const enc = escapeBlockLatexAttr(latex);
      return `<div data-math-block="true" data-latex="${enc}">$$${escapeHtml(latex)}$$</div>${token ? `<p>${token}</p>` : ""}`;
    }
  );
  // 兜底：如果块级占位没被段落包住（例如出现在表格里）
  out = out.replace(/\u0000MATHBLOCK(\d+)\u0000/g, (_m, idx) => {
    const latex = blocks[Number(idx)] || "";
    const enc = escapeBlockLatexAttr(latex);
    return `<div data-math-block="true" data-latex="${enc}">$$${escapeHtml(latex)}$$</div>`;
  });
  return out;
}

/**
 * 脚注预处理：lezer/markdown 不识别 GFM/Pandoc 风格的 `[^id]` 引用与
 * `[^id]: ...` 定义，会把它们整段当普通文本。我们在 lezer 解析前先把：
 *   - 行首 `[^id]: 内容` 抽走（支持续行缩进），放到 defs 数组
 *   - 行内 `[^id]` 换成占位符，放到 refs 数组
 *
 * 占位策略：与 math 一致，用 NUL + 自增 id，避免与正文冲突。最后再把占位
 * 还原成 `<sup data-footnote-ref>` / `<div data-footnote-def>` HTML。
 *
 * 兼容性：在围栏代码块 / 行内代码内不识别脚注，避免代码示例里的 `[^x]`
 * 被误识别（lezer 解析 fenced code 时会把整段当 code，但我们这里在解析前
 * 做替换，无法依赖 lezer 的边界，需要手动跳过 fenced code）。
 */
function extractFootnotePlaceholders(md: string): {
  text: string;
  refs: string[];
  defs: Array<{ id: string; content: string }>;
} {
  const refs: string[] = [];
  const defs: Array<{ id: string; content: string }> = [];

  // Step 1: 把围栏代码块抠出来用占位保存，处理完脚注再还原。
  // 避免代码示例里的 `[^x]` 被误识别。
  const codeStash: string[] = [];
  let text = md.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (m) => {
    const idx = codeStash.push(m) - 1;
    return `\u0000FNCODE${idx}\u0000`;
  });

  // Step 2: 抽脚注 *定义*。
  // 格式：`[^id]: 内容`（行首），后续以 4 空格缩进的行属于同一脚注内容。
  // 我们按行扫描，发现一行匹配 `^\[\^id\]:` 就开始收集后续缩进续行。
  const lines = text.split("\n");
  const outLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^\[\^([A-Za-z0-9_-]+)\]:\s?(.*)$/);
    if (m) {
      const id = m[1];
      const parts: string[] = [m[2] || ""];
      // 收集续行：以 4 空格 / 1 tab 开头的非空行视为续行
      let j = i + 1;
      while (j < lines.length) {
        const nxt = lines[j];
        if (/^(\s{4}|\t)/.test(nxt)) {
          parts.push(nxt.replace(/^(\s{4}|\t)/, ""));
          j++;
        } else if (nxt.trim() === "") {
          // 空行不算结束，下一行如果还是缩进就继续；否则结束
          if (j + 1 < lines.length && /^(\s{4}|\t)/.test(lines[j + 1])) {
            parts.push("");
            j++;
          } else {
            break;
          }
        } else {
          break;
        }
      }
      const content = parts.join("\n").trim();
      const idx = defs.push({ id, content }) - 1;
      // 用块级占位符占一整行，避免被合到上下文段落里
      outLines.push(`\u0000FNDEF${idx}\u0000`);
      i = j - 1;
    } else {
      outLines.push(line);
    }
  }
  text = outLines.join("\n");

  // Step 3: 抽脚注 *引用* `[^id]`。
  // 行内代码块也要避开：先用占位把行内代码段保护起来
  const inlineCodeStash: string[] = [];
  text = text.replace(/`[^`\n]+`/g, (m) => {
    const idx = inlineCodeStash.push(m) - 1;
    return `\u0000FNICODE${idx}\u0000`;
  });

  text = text.replace(/\[\^([A-Za-z0-9_-]+)\]/g, (_m, id) => {
    const idx = refs.push(id) - 1;
    return `\u0000FNREF${idx}\u0000`;
  });

  // 还原行内代码
  text = text.replace(/\u0000FNICODE(\d+)\u0000/g, (_m, idx) => inlineCodeStash[Number(idx)] || "");

  // 还原围栏代码块
  text = text.replace(/\u0000FNCODE(\d+)\u0000/g, (_m, idx) => codeStash[Number(idx)] || "");

  return { text, refs, defs };
}

function restoreFootnotePlaceholders(
  html: string,
  refs: string[],
  defs: Array<{ id: string; content: string }>
): string {
  // 引用：换成 <sup data-footnote-ref="id" data-footnote-identifier="id">[^id]</sup>
  let out = html.replace(/\u0000FNREF(\d+)\u0000/g, (_m, idx) => {
    const id = refs[Number(idx)] || "";
    if (!id) return "";
    const enc = escapeAttr(id);
    return `<sup data-footnote-ref="${enc}" data-footnote-identifier="${enc}">[^${escapeHtml(id)}]</sup>`;
  });
  // 定义：占位通常被 renderBlock 包了 <p>，需要剥掉 <p>，否则 Tiptap
  // parseHTML 会把 footnoteDefinition 嵌进段落而被丢弃。
  out = out.replace(/<p>\s*\u0000FNDEF(\d+)\u0000\s*<\/p>/g, (_m, idx) => {
    const def = defs[Number(idx)];
    if (!def) return "";
    const encId = escapeAttr(def.id);
    const encContent = escapeAttr(def.content);
    return `<div data-footnote-def="${encId}" data-footnote-identifier="${encId}" data-footnote-content="${encContent}">[^${escapeHtml(def.id)}]: ${escapeHtml(def.content)}</div>`;
  });
  // 兜底：未被段落包住的情况
  out = out.replace(/\u0000FNDEF(\d+)\u0000/g, (_m, idx) => {
    const def = defs[Number(idx)];
    if (!def) return "";
    const encId = escapeAttr(def.id);
    const encContent = escapeAttr(def.content);
    return `<div data-footnote-def="${encId}" data-footnote-identifier="${encId}" data-footnote-content="${encContent}">[^${escapeHtml(def.id)}]: ${escapeHtml(def.content)}</div>`;
  });
  return out;
}


interface MarkdownBlockIdPlaceholderResult {
  text: string;
  ids: string[];
}

function extractMarkdownBlockIdPlaceholders(md: string): MarkdownBlockIdPlaceholderResult {
  const ids: string[] = [];
  // 只吃本行里的空白：用 \s 会跨行吞掉块之间的空行（相邻段落、列表后的段落被并成一段），
  // 或把代码块后独占一行的标记接到结束围栏上（围栏失效，后文全被吞进代码块）
  const text = md.replace(/^(.*?)([ \t]*)\^(blk_[A-Za-z0-9_-]{6,})[ \t]*$/gm, (match, before: string, gap: string, id: string) => {
    if (before && !gap) return match;
    const token = `NOWENBLOCKIDTOKEN${ids.push(id) - 1}END`;
    // 独占一行的标记保留缩进，列表项里代码块的标记才不会跑出列表
    return before ? `${before} ${token}` : `${gap}${token}`;
  });
  return { text, ids };
}

// 令牌落在这些行内标签里时，向外找它所在的块
const INLINE_HTML_TAGS = new Set([
  "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "del", "dfn", "em", "font", "i", "ins", "kbd",
  "label", "mark", "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time", "u", "var",
]);
const VOID_HTML_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
// 后端生成的块 ID（blk_ 加 UUID），与用户自己写的 ^blk_ 文字区分开
const GENERATED_BLOCK_ID_RE = /^blk_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{8,12}$/i;

interface ScannedHtmlElement {
  name: string;
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
  parent: ScannedHtmlElement | null;
  index: number;
  childCount: number;
  prev: ScannedHtmlElement | null;
  lastChild: ScannedHtmlElement | null;
}

/**
 * 把占位令牌换回所属块的 data-block-id。归属与 RTE→MD 写标记的约定、后端的 Markdown 块模型一致：
 *   - 列表项首段行尾 → 列表项（taskItem / listItem）；列表项里的后续段落 → 该段落
 *   - 代码块结束围栏、块级公式结束 `$$` 后独占一行（渲染成只含令牌的段落）→ 该块，并去掉这个段落；别处独占一行的孤立标记连段落一起去掉
 *   - 引用块最后一段行尾 → 引用块
 *   - 表格最后一行行尾（渲染成该行多出来的只含令牌的单元格）→ 表格（表格是引用块的最后一个块时归引用块），并去掉这个单元格
 *   - 标题、其他段落 → 自身
 *   - 顶层 HTML 块（对齐段落、带标题的代码块等）同一行末尾 → 该 HTML 块
 * 代码里形如标记的文字是代码内容，还原成 `^blk_…` 文字；找不到可挂的块时丢弃该 ID。
 */
function restoreMarkdownBlockIdPlaceholders(html: string, ids: string[]): string {
  if (ids.length === 0) return html;
  const open = (name: string, start: number, openEnd: number, parent: ScannedHtmlElement | null): ScannedHtmlElement => {
    const el: ScannedHtmlElement = { name, start, openEnd, closeStart: -1, end: -1, parent, index: 0, childCount: 0, prev: null, lastChild: null };
    if (parent) {
      el.index = parent.childCount++;
      el.prev = parent.lastChild;
      parent.lastChild = el;
    }
    return el;
  };
  const root = open("", 0, 0, null);
  const stack = [root];
  const tokens: Array<{ id: string; start: number; end: number; container: ScannedHtmlElement; prev: ScannedHtmlElement | null }> = [];
  for (const match of html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)(?:"[^"]*"|'[^']*'|[^"'>])*>|NOWENBLOCKIDTOKEN(\d+)END/g)) {
    const at = match.index ?? 0;
    const name = match[2]?.toLowerCase();
    if (match[3] !== undefined) {
      const id = ids[Number(match[3])];
      const container = stack[stack.length - 1];
      if (id) tokens.push({ id, start: at, end: at + match[0].length, container, prev: container.lastChild });
    } else if (name && match[1]) {
      const depth = stack.map((el) => el.name).lastIndexOf(name);
      if (depth > 0) {
        for (const el of stack.splice(depth)) {
          el.closeStart = at;
          el.end = at + match[0].length;
        }
      }
    } else if (name) {
      const el = open(name, at, at + match[0].length, stack[stack.length - 1]);
      if (!VOID_HTML_TAGS.has(name) && !match[0].endsWith("/>")) stack.push(el);
    }
  }

  const edits: Array<{ from: number; to: number; insert: string }> = [];
  const assigned = new Set<ScannedHtmlElement>();
  for (const token of tokens) {
    const ancestors: ScannedHtmlElement[] = [];
    for (let el: ScannedHtmlElement | null = token.container; el && el !== root; el = el.parent) ancestors.push(el);
    const pre = ancestors.find((el) => el.name === "pre");
    if (pre || ancestors.some((el) => el.name === "code")) {
      // 代码里形如标记的文字是代码内容，原样还原。只有编辑器生成的带标题代码块 HTML 例外：
      // 旧版保存时按空行切块，把系统标记写进了代码中间，这里不再显示成代码文字（后端下次保存时也会清掉）
      const editorCodeHtml = pre && /\sdata-(?:title|block-id)=/.test(html.slice(pre.start, pre.openEnd));
      if (editorCodeHtml && GENERATED_BLOCK_ID_RE.test(token.id)) {
        let from = token.start;
        while (from > 0 && (html[from - 1] === " " || html[from - 1] === "\t")) from--;
        edits.push({ from, to: token.end, insert: "" });
      } else {
        edits.push({ from: token.start, to: token.end, insert: `^${token.id}` });
      }
      continue;
    }
    let removeFrom = token.start;
    while (removeFrom > 0 && (html[removeFrom - 1] === " " || html[removeFrom - 1] === "\t")) removeFrom--;
    let removeTo = token.end;
    let target: ScannedHtmlElement | null = null;
    const block = ancestors.find((el) => !INLINE_HTML_TAGS.has(el.name));
    const prev = token.prev;
    if (token.container === root && prev && prev.end >= 0 && !INLINE_HTML_TAGS.has(prev.name) && /^[ \t]*$/.test(html.slice(prev.end, token.start))) {
      // 顶层 HTML 块（对齐段落、带标题的代码块等）同一行末尾的标记属于这个块：HTML 里没带 data-block-id 时（如后端补的标记）也不丢
      target = prev;
    } else if (block?.name === "p") {
      const parent = block.parent;
      const tokenOnly = block.end >= 0 && html.slice(block.openEnd, block.closeStart).trim() === html.slice(token.start, token.end);
      if (parent?.name === "li" && block.index === 0) {
        target = parent;
      } else if (tokenOnly) {
        // 独占一行的标记只在代码块、块级公式后有意义；别处的孤立标记（后端保存时也会删掉）不生成空段落
        const prevIsMath = block.prev?.name === "div" && /\sdata-math-block=/.test(html.slice(block.prev.start, block.prev.openEnd));
        if (block.prev?.name === "pre" || prevIsMath) target = block.prev;
        removeFrom = block.start;
        removeTo = block.end;
      } else if (parent?.name === "blockquote" && block.index === parent.childCount - 1) {
        target = parent;
      } else {
        target = block;
      }
    } else if (block && (block.name === "td" || block.name === "th")) {
      const table = ancestors.find((el) => el.name === "table") ?? null;
      const quote = table?.parent;
      // 表格是引用块的最后一个块时，行尾的标记属于引用块（同引用块最后一段）
      target = quote?.name === "blockquote" && table?.index === quote.childCount - 1 ? quote : table;
      if (block.end >= 0 && html.slice(block.openEnd, block.closeStart).trim() === html.slice(token.start, token.end)) {
        removeFrom = block.start;
        removeTo = block.end;
      }
    } else if (block && /^(h[1-6]|li|blockquote)$/.test(block.name)) {
      target = block;
    }
    if (target && !assigned.has(target) && !/\sdata-block-id\s*=/i.test(html.slice(target.start, target.openEnd))) {
      assigned.add(target);
      edits.push({ from: target.openEnd - 1, to: target.openEnd - 1, insert: ` data-block-id="${escapeAttr(token.id)}"` });
    }
    edits.push({ from: removeFrom, to: removeTo, insert: "" });
  }
  // 编辑互不重叠，按位置一次拼接（大笔记里有上万个标记，逐个切片会退化成平方复杂度）
  let out = "";
  let cursor = 0;
  for (const edit of edits.sort((a, b) => a.from - b.from)) {
    out += html.slice(cursor, edit.from) + edit.insert;
    cursor = edit.to;
  }
  out += html.slice(cursor);
  // 落在标签属性里、扫描不到的令牌（如脚注定义的内容）直接去掉
  return out.replace(/[ \t]*NOWENBLOCKIDTOKEN(\d+)END/g, (match, index: string) => (Number(index) < ids.length ? "" : match));
}

export function markdownToHtml(md: string): string {
  md = aiMarkdownWithHtmlProvenance(md);
  if (!md) return "";
  try {
    // 第 -1 步：把 Nowen 内部链接/块嵌入转换成可由 Tiptap schema 识别的 HTML。
    const afterNoteLinks = preprocessInternalNoteLinks(md);
    // 第 0 步：把 ^blk_xxx 换成不会被 Markdown parser 吞掉的占位文本。
    const { text: afterBlockIds, ids: blockIds } = extractMarkdownBlockIdPlaceholders(afterNoteLinks);
    // 第 1 步：抽离数学公式
    const { text: afterMath, blocks, inlines } = extractMathPlaceholders(afterBlockIds);
    // 第 2 步：抽离脚注（在 math 之后做，避免 `$..$` 内的 `[^x]` 被当成 ref）
    const { text: preprocessed, refs, defs } = extractFootnotePlaceholders(afterMath);

    const tree = getMdParser().parse(preprocessed);
    linkReferenceUrls = collectLinkReferenceUrls(preprocessed, tree);
    // Document 是根节点；它的直接子就是块级节点
    let out = "";
    const doc = tree.topNode;
    let c = doc.firstChild;
    while (c) {
      out += renderBlock(preprocessed, c);
      c = c.nextSibling;
    }
    const html = out || `<p>${escapeHtml(preprocessed)}</p>`;
    // 第 3 步：还原 math + footnote + blockId 占位
    return restoreMarkdownBlockIdPlaceholders(
      restoreFootnotePlaceholders(
        restoreMathPlaceholders(html, blocks, inlines),
        refs,
        defs
      ),
      blockIds,
    );
  } catch (err) {
    console.warn("[contentFormat] markdownToHtml failed:", err);
    return `<p>${escapeHtml(md)}</p>`;
  } finally {
    linkReferenceUrls = new Map();
  }
}

/**
 * Markdown 字符串 → Tiptap ProseMirror JSON
 *
 * 链路：MD → HTML → Tiptap generateJSON（用和 Tiptap 编辑器完全一致的 extensions）
 */
export function markdownToTiptapJSON(md: string): any {
  const html = markdownToHtml(md);
  try {
    return generateJSON(html || "<p></p>", getTiptapExtensions());
  } catch (err) {
    console.warn("[contentFormat] markdownToTiptapJSON failed:", err);
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
}
