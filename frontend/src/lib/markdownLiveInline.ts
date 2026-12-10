import { language, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { tagHighlighter, tags } from "@lezer/highlight";
import { parseSiyuanCalloutMarker } from "@/lib/markdownCallouts";

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;

/**
 * 实时预览的「行内渲染」层（Typora / Obsidian 式）。
 *
 * 只由下列简单语法组成的块，不再整块替换成 React 预览，而是保留为可编辑文本：
 * 光标不在时隐藏 #、**、>、- 等标记并按样式显示，光标所在行 / 所在元素才露出源码。
 * 含图片、表格、公式、HTML、IAL、内部链接等复杂语法的块仍走整块渲染（见 markdownLivePreview）。
 */
const INLINE_NODE_RE = /^(?:Paragraph|ATXHeading[1-6]|SetextHeading[12]|HeaderMark|Blockquote|QuoteMark|BulletList|OrderedList|ListItem|ListMark|Task|TaskMarker|HorizontalRule|Emphasis|StrongEmphasis|EmphasisMark|Strikethrough|StrikethroughMark|InlineCode|CodeMark|Link|LinkMark|URL|LinkTitle|Escape|HardBreak|Autolink)$/;
// 语法树里看不出来、但 MarkdownPreview 会特殊处理的写法：公式、块引用标记 / 脚注、内部链接、IAL。
const COMPLEX_TEXT_RE = /\$|\^|\[\[|\{:|\]\(\s*note:/;
const CALLOUT_LINE_RE = /^(\s*>[ \t]*)(\[!([A-Za-z0-9_-]+)\][+-]?)([ \t]*)(.*)$/;
const SAFE_LINK_RE = /^(?:https?:|mailto:)/i;
const MAX_LIVE_LENGTH = 350_000;

const inlineBlockCaches = new WeakMap<object, Map<string, boolean>>();
const NO_LANGUAGE = {};

export function isMarkdownLiveInlineBlock(state: EditorState, from: number, to: number): boolean {
  const text = state.doc.sliceString(from, to);
  if (COMPLEX_TEXT_RE.test(text)) return false;
  // 同一段文字在 CommonMark / GFM 下解析结果不同（如表格），缓存按语言隔离。
  const languageKey = state.facet(language) || NO_LANGUAGE;
  let inlineBlockCache = inlineBlockCaches.get(languageKey);
  if (!inlineBlockCache) {
    inlineBlockCache = new Map();
    inlineBlockCaches.set(languageKey, inlineBlockCache);
  }
  const cached = inlineBlockCache.get(text);
  if (cached !== undefined) return cached;

  let inline = true;
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (!inline) return false;
      if (node.name === "Document") return undefined;
      if (node.to <= from || node.from >= to) return false;
      if (!INLINE_NODE_RE.test(node.name)) {
        inline = false;
        return false;
      }
      return undefined;
    },
  });

  if (inlineBlockCache.size > 2000) inlineBlockCache.clear();
  inlineBlockCache.set(text, inline);
  return inline;
}

class BulletWidget extends WidgetType {
  constructor(readonly depth: number) { super(); }
  eq(other: BulletWidget): boolean { return other.depth === this.depth; }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-bullet";
    span.textContent = ["•", "◦", "▪"][this.depth % 3];
    return span;
  }
}

class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly markerOffset: number) { super(); }
  eq(other: TaskWidget): boolean {
    return other.checked === this.checked && other.markerOffset === this.markerOffset;
  }
  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-lp-task";
    input.checked = this.checked;
    input.addEventListener("mousedown", (event) => event.preventDefault());
    input.addEventListener("click", (event) => {
      event.preventDefault();
      if (!view.state.facet(EditorView.editable) || view.state.facet(EditorState.readOnly)) return;
      const marker = view.posAtDOM(input) + this.markerOffset;
      if (!/^\[[ xX]\]$/.test(view.state.doc.sliceString(marker, marker + 3))) return;
      view.dispatch({
        changes: { from: marker + 1, to: marker + 2, insert: this.checked ? " " : "x" },
        userEvent: "input",
      });
    });
    return input;
  }
}

class RuleWidget extends WidgetType {
  eq(): boolean { return true; }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-hr";
    return span;
  }
}

class CalloutLabelWidget extends WidgetType {
  constructor(readonly label: string) { super(); }
  eq(other: CalloutLabelWidget): boolean { return other.label === this.label; }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-callout-label";
    span.textContent = this.label;
    return span;
  }
}

const hidden = Decoration.replace({});
const inlineCodeMark = Decoration.mark({ class: "cm-lp-code" });
const orderedMark = Decoration.mark({ class: "cm-lp-ordered-mark" });

interface DecorationContext {
  state: EditorState;
  decorations: Range<Decoration>[];
  lineIsActive: (pos: number) => boolean;
  touchesSelection: (from: number, to: number) => boolean;
  quoteLines: Set<number>;
}

function trailingSpaces(state: EditorState, pos: number, limit: number): number {
  let end = pos;
  while (end < limit && /[ \t]/.test(state.doc.sliceString(end, end + 1))) end++;
  return end;
}

function leadingSpaces(state: EditorState, pos: number, limit: number): number {
  let start = pos;
  while (start > limit && /[ \t]/.test(state.doc.sliceString(start - 1, start))) start--;
  return start;
}

function listDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === "BulletList") depth++;
  }
  return Math.max(0, depth - 1);
}

function decorateHeading(ctx: DecorationContext, node: SyntaxNode, level: number): void {
  const { state, decorations } = ctx;
  const line = state.doc.lineAt(node.from);
  decorations.push(Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(line.from));
  if (ctx.lineIsActive(node.from)) return;
  for (let mark = node.firstChild; mark; mark = mark.nextSibling) {
    if (mark.name !== "HeaderMark") continue;
    if (mark.from === node.from) {
      decorations.push(hidden.range(mark.from, trailingSpaces(state, mark.to, line.to)));
    } else {
      decorations.push(hidden.range(leadingSpaces(state, mark.from, line.from), mark.to));
    }
  }
}

function decorateBlockquote(ctx: DecorationContext, node: SyntaxNode): void {
  const { state, decorations } = ctx;
  if (hasAncestor(node, "Blockquote")) return;

  const first = state.doc.lineAt(node.from);
  const match = CALLOUT_LINE_RE.exec(first.text);
  const callout = match ? parseSiyuanCalloutMarker(`${match[2]}${match[5] ? ` ${match[5]}` : ""}`) : null;
  const lastLine = state.doc.lineAt(Math.max(node.from, node.to - 1)).number;

  for (let number = first.number; number <= lastLine; number++) {
    const line = state.doc.line(number);
    if (ctx.quoteLines.has(line.from)) continue;
    ctx.quoteLines.add(line.from);
    const classes = ["cm-lp-quote"];
    if (callout) classes.push("cm-lp-callout", `cm-lp-callout-${callout.type}`);
    if (callout && number === first.number) classes.push("cm-lp-callout-title");
    decorations.push(Decoration.line({ class: classes.join(" ") }).range(line.from));
  }

  if (match && callout && !ctx.lineIsActive(first.from)) {
    const from = first.from + match[1].length;
    const to = from + match[2].length + match[4].length;
    decorations.push(Decoration.replace({
      widget: new CalloutLabelWidget(match[5].trim() ? "" : callout.title),
    }).range(from, to));
  }
}

function hasAncestor(node: SyntaxNode, name: string): boolean {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === name) return true;
  }
  return false;
}

function decorateListMark(ctx: DecorationContext, mark: SyntaxNode): void {
  const { state, decorations } = ctx;
  const item = mark.parent;
  const list = item?.parent;
  if (!item || !list) return;
  if (list.name === "OrderedList") decorations.push(orderedMark.range(mark.from, mark.to));
  if (ctx.lineIsActive(mark.from)) return;

  const taskMarker = item.getChild("Task")?.getChild("TaskMarker");
  const taskStartsItem = taskMarker
    && state.doc.lineAt(taskMarker.from).number === state.doc.lineAt(mark.from).number
    && !state.doc.sliceString(mark.to, taskMarker.from).trim();
  if (taskMarker && taskStartsItem) {
    const checked = /x/i.test(state.doc.sliceString(taskMarker.from, taskMarker.to));
    const from = list.name === "BulletList" ? mark.from : taskMarker.from;
    decorations.push(Decoration.replace({
      widget: new TaskWidget(checked, taskMarker.from - from),
    }).range(from, taskMarker.to));
    return;
  }
  if (list.name === "BulletList") {
    decorations.push(Decoration.replace({ widget: new BulletWidget(listDepth(list)) }).range(mark.from, mark.to));
  }
}

function decorateInlineMarks(ctx: DecorationContext, node: SyntaxNode, markName: string): void {
  if (node.name === "InlineCode") ctx.decorations.push(inlineCodeMark.range(node.from, node.to));
  if (ctx.touchesSelection(node.from, node.to)) return;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === markName && child.to > child.from) ctx.decorations.push(hidden.range(child.from, child.to));
  }
}

function decorateLink(ctx: DecorationContext, node: SyntaxNode): void {
  const marks = node.getChildren("LinkMark");
  const url = node.getChild("URL");
  if (node.name === "Autolink") {
    if (ctx.touchesSelection(node.from, node.to)) return;
    for (const mark of marks) ctx.decorations.push(hidden.range(mark.from, mark.to));
    return;
  }
  // 只处理内联链接 [文字](地址)；引用式链接等保留源码。
  if (marks.length < 3 || !url || ctx.touchesSelection(node.from, node.to)) return;
  const [open, close] = marks;
  if (close.from <= open.to) return;
  const href = ctx.state.doc.sliceString(url.from, url.to);
  ctx.decorations.push(hidden.range(open.from, open.to));
  ctx.decorations.push(Decoration.mark({ class: "cm-lp-link", attributes: { "data-href": href } }).range(open.to, close.from));
  ctx.decorations.push(hidden.range(close.from, node.to));
}

function decorateRange(ctx: DecorationContext, from: number, to: number): void {
  syntaxTree(ctx.state).iterate({
    from,
    to,
    enter(ref) {
      if (ref.name === "Document") return undefined;
      if (ref.to <= from || ref.from >= to) return false;
      const node = ref.node;
      const heading = /^ATXHeading([1-6])$/.exec(ref.name);
      if (heading) {
        decorateHeading(ctx, node, Number(heading[1]));
        return undefined;
      }
      switch (ref.name) {
        case "Blockquote":
          decorateBlockquote(ctx, node);
          break;
        case "QuoteMark":
          if (!ctx.lineIsActive(ref.from)) {
            const line = ctx.state.doc.lineAt(ref.from);
            const end = ref.to < line.to && ctx.state.doc.sliceString(ref.to, ref.to + 1) === " " ? ref.to + 1 : ref.to;
            ctx.decorations.push(hidden.range(ref.from, end));
          }
          break;
        case "ListMark":
          decorateListMark(ctx, node);
          break;
        case "HorizontalRule":
          if (!ctx.lineIsActive(ref.from)) {
            ctx.decorations.push(Decoration.replace({ widget: new RuleWidget() }).range(ref.from, ref.to));
          }
          break;
        case "Emphasis":
        case "StrongEmphasis":
          decorateInlineMarks(ctx, node, "EmphasisMark");
          break;
        case "Strikethrough":
          decorateInlineMarks(ctx, node, "StrikethroughMark");
          break;
        case "InlineCode":
          decorateInlineMarks(ctx, node, "CodeMark");
          break;
        case "Link":
        case "Autolink":
          decorateLink(ctx, node);
          break;
        case "Escape":
          if (!ctx.lineIsActive(ref.from)) ctx.decorations.push(hidden.range(ref.from, ref.from + 1));
          break;
        default:
          break;
      }
      return undefined;
    },
  });
}

export function buildMarkdownLiveInlineDecorations(
  state: EditorState,
  ranges: Array<{ from: number; to: number }>,
  visibleRanges: readonly { from: number; to: number }[] = [{ from: 0, to: state.doc.length }],
): DecorationSet {
  if (state.doc.length > MAX_LIVE_LENGTH) return Decoration.none;
  const selections = state.selection.ranges;
  const ctx: DecorationContext = {
    state,
    decorations: [],
    quoteLines: new Set(),
    lineIsActive: (pos) => selections.some((selection) => (
      state.doc.lineAt(selection.from).from <= pos && pos <= state.doc.lineAt(selection.to).to
    )),
    touchesSelection: (from, to) => selections.some((selection) => selection.from <= to && selection.to >= from),
  };
  for (const range of ranges) {
    if (!visibleRanges.some((visible) => visible.from <= range.to && visible.to >= range.from)) continue;
    decorateRange(ctx, range.from, range.to);
  }
  return Decoration.set(ctx.decorations, true);
}

export function markdownLiveInlineExtension(
  collectInlineRanges: (state: EditorState) => Array<{ from: number; to: number }>,
): Extension {
  const plugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildMarkdownLiveInlineDecorations(view.state, collectInlineRanges(view.state), view.visibleRanges);
    }

    update(update: ViewUpdate) {
      if (
        update.docChanged
        || update.selectionSet
        || update.viewportChanged
        || syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = buildMarkdownLiveInlineDecorations(update.state, collectInlineRanges(update.state), update.view.visibleRanges);
      }
    }
  }, {
    decorations: (value) => value.decorations,
    eventHandlers: {
      mousedown(event) {
        if (!(event.metaKey || event.ctrlKey)) return false;
        const link = (event.target as HTMLElement | null)?.closest<HTMLElement>(".cm-lp-link");
        const href = link?.dataset.href?.trim();
        if (!href || !SAFE_LINK_RE.test(href)) return false;
        event.preventDefault();
        window.open(href, "_blank", "noopener,noreferrer");
        return true;
      },
    },
  });

  return [plugin, liveTextClasses, liveInlineTheme];
}

// 编辑器高亮按「源码」配色，深色主题（oneDark）还会把标题染成红色、标记染成绿色。
// 实时预览里标题用正文色、露出的 #、**、- 等标记统一灰色：先打上类名，再由 liveInlineTheme 覆盖。
const liveTextClasses = syntaxHighlighting(tagHighlighter([
  { tag: tags.heading, class: "cm-lp-heading-text" },
  { tag: tags.processingInstruction, class: "cm-lp-mark-text" },
]));

const CALLOUT_COLORS: Record<string, string> = {
  note: "#3b82f6",
  tip: "#10b981",
  important: "#8b5cf6",
  warning: "#f59e0b",
  caution: "#ef4444",
};

const liveInlineTheme = EditorView.theme({
  // 列表文字用正文色（源码模式是强调色，看起来像链接）。
  ".cm-content": { "--md-list-color": "currentColor" },
  ".cm-lp-heading-text": { color: "inherit" },
  ".cm-lp-mark-text": { color: "var(--color-text-tertiary, #94a3b8)" },
  ".cm-line.cm-lp-h1": { paddingTop: "0.5em", paddingBottom: "0.2em" },
  ".cm-line.cm-lp-h2": { paddingTop: "0.4em", paddingBottom: "0.15em" },
  ".cm-line.cm-lp-h3, .cm-line.cm-lp-h4": { paddingTop: "0.3em" },
  // 距左 15px 画一条 3px 竖线；Callout 的底色从竖线开始铺。
  ".cm-line.cm-lp-quote": {
    paddingLeft: "24px",
    backgroundImage: "linear-gradient(to right, transparent 15px, var(--color-border, #e5e7eb) 15px 18px, transparent 18px)",
  },
  // Callout 正文与「预览」一致：正文色、不斜体（引用文字的颜色和斜体由编辑器高亮样式的变量控制）。
  ".cm-line.cm-lp-callout": {
    backgroundImage: "linear-gradient(to right, transparent 15px, var(--lp-callout-color) 15px 18px, color-mix(in srgb, var(--lp-callout-color) 8%, transparent) 18px)",
    fontStyle: "normal",
    "--md-quote-color": "currentColor",
    "--md-quote-font-style": "normal",
  },
  ".cm-line.cm-lp-callout-title": { fontWeight: "600", color: "var(--lp-callout-color)" },
  ...Object.fromEntries(Object.entries(CALLOUT_COLORS).map(([type, color]) => [
    `.cm-line.cm-lp-callout-${type}`, { "--lp-callout-color": color },
  ])),
  ".cm-lp-callout-label": { fontWeight: "600" },
  ".cm-lp-callout-label::before": {
    content: '""',
    display: "inline-block",
    width: "8px",
    height: "8px",
    marginRight: "6px",
    borderRadius: "999px",
    backgroundColor: "currentColor",
    verticalAlign: "middle",
  },
  ".cm-lp-bullet": {
    display: "inline-block",
    minWidth: "0.7em",
    textAlign: "center",
    color: "var(--color-text-secondary, #64748b)",
  },
  ".cm-lp-ordered-mark, .cm-lp-ordered-mark .cm-lp-mark-text": { color: "var(--color-text-secondary, #64748b)" },
  ".cm-lp-task": {
    margin: "0 0.35em 0 0",
    verticalAlign: "middle",
    cursor: "pointer",
    accentColor: "var(--color-accent-primary, #3b82f6)",
  },
  ".cm-lp-hr": {
    display: "inline-block",
    width: "100%",
    verticalAlign: "middle",
    borderTop: "1px solid var(--color-border, #e5e7eb)",
  },
  ".cm-lp-code": {
    backgroundColor: "color-mix(in srgb, var(--color-hover, #f3f4f6) 85%, transparent)",
    borderRadius: "4px",
    padding: "1px 3px",
    fontSize: "0.92em",
  },
  ".cm-lp-link": {
    color: "var(--color-accent-primary, #3b82f6)",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
});
