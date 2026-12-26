import { AiProvenanceMark } from "@/components/extensions/AiProvenanceMark";
import { emojis } from "@tiptap/extension-emoji";
import { getRichTextExtensions } from "@/lib/richTextExtensions";
import { Extension, ReactNodeViewRenderer } from "@tiptap/react";
import VoiceMemoBlock from "@/components/VoiceMemoBlock";
import { VoiceMemo } from "@/components/VoiceMemoExtension";
import StarterKit from "@tiptap/starter-kit";
import { EmptyEditorPlaceholder } from "../extensions/EmptyEditorPlaceholder";
import { SoftKeyboardExtension } from "../extensions/SoftKeyboardExtension";
import Image from "@tiptap/extension-image";
import { createResizableImageNodeView } from "../ResizableImageView";
import { CodeBlock, type CodeBlockOptions } from "@tiptap/extension-code-block";
import Underline from "@tiptap/extension-underline";
import Highlight from "@tiptap/extension-highlight";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableHeader, TableCell } from "@tiptap/extension-table";
// 自定义 TableRow：在原扩展基础上加 height 持久化 attribute + 行高拖拽手柄。
// 之所以从 @tiptap/extension-table 解构里去掉 TableRow，是因为下面要用扩展过的版本，
// 同名导出会冲突。行高语义为"min-height"——内容超出仍会撑开。
import { TableRowResizable } from "../extensions/TableRowResizable";
import { TableLayoutView } from "../extensions/TableLayoutView";
import { AlignmentShortcuts } from "../extensions/AlignmentShortcuts";
import TextAlign from "@tiptap/extension-text-align";
import { common, createLowlight } from "lowlight";
import { instrumentPhaseALowlight, isPhaseAPerfEnabled, recordPhaseAPerfEvent } from "@/lib/phaseAPerfDiagnostics";
import { createCodeBlockHighlightPlugin, type LowlightLike } from "@/lib/codeBlockHighlightPlugin";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { pluginTiptapExtensions } from "@/lib/editorPluginRegistry";
import { BlockEmbedExtension } from "@/components/BlockEmbedExtension";
import { MarkdownEnhancements } from "@/components/MarkdownEnhancements";
import { MathExtensions } from "@/components/MathExtensions";
import { FootnoteExtensions } from "@/components/FootnoteExtensions";
import { TextStyleKit } from "@/components/FontSizeExtension";
import { LineHeightExtension } from "@/components/LineHeightExtension";
import { createCodeBlockNodeView } from "@/components/CodeBlockView";
import { IndentExtension } from "@/lib/codeBlockIndent";
import { createSearchReplaceExtension } from "@/components/SearchReplacePanel";
import { Video as VideoExtension } from "@/components/VideoExtension";
import type { TFunction } from "i18next";
import type { Extensions } from "@tiptap/core";
import { BlockIdExtension } from "./blockIdExtension";
import { handleEnterOnSelectedImage } from "./keyboardExtension";
import { createEmojiSuggestionRenderer } from "./emojiSuggestion";

const lowlight = instrumentPhaseALowlight(createLowlight(common));

// ---------------------------------------------------------------------------
// ProseMirror 防御性补丁：避免 "Position X out of range" RangeError 导致崩溃
// ---------------------------------------------------------------------------
// 背景：
//   ProseMirror 的 DOMObserver 在某些情况下（如中文 IME composition、React
//   NodeView 的 DOM 结构与 PM 文档树短暂不一致、inputRule 引起的节点类型转换
//   等）会调用 Node.resolve(pos) 解析一个越界（常为负数）的位置，直接抛出
//   未被捕获的 RangeError，导致整个编辑器崩溃、页面显示异常。
//
// 思路：
//   覆盖 Node.prototype.resolve，对越界位置钳制到 [0, content.size] 范围内
//   再调用原实现。对于绝大多数场景：
//     - 合法位置：行为完全不变（走原 resolve 路径）。
//     - 越界位置：返回一个合法端点的 ResolvedPos，而不是抛错崩溃。
//
//   这与 PM 的设计哲学兼容：它会在下一次事务中通过 DOMObserver 重新同步 DOM
//   与文档树，通常一瞬即恢复一致；而崩溃后编辑器无法继续操作，用户必须刷新。
//
// 这是全局一次性补丁，使用 Symbol 防重复应用。
// ---------------------------------------------------------------------------
const RESOLVE_PATCHED = Symbol.for("nowen.pm.resolve.patched");
if (!(ProseMirrorNode.prototype as any)[RESOLVE_PATCHED]) {
  const originalResolve = ProseMirrorNode.prototype.resolve;
  ProseMirrorNode.prototype.resolve = function patchedResolve(pos: number) {
    const size = this.content.size;
    if (pos < 0 || pos > size) {
      // 位置越界：钳制到合法范围，避免抛 RangeError 崩溃。
      // 记录一次警告方便排查，但不中断用户输入。
      if (typeof console !== "undefined" && console.warn) {
        console.warn(
          `[PM Patch] resolve() called with out-of-range position ${pos} (valid: 0..${size}); clamped.`
        );
      }
      const clamped = Math.max(0, Math.min(size, pos));
      return originalResolve.call(this, clamped);
    }
    return originalResolve.call(this, pos);
  };
  (ProseMirrorNode.prototype as any)[RESOLVE_PATCHED] = true;
}

export function createEditorExtensions(keyboard: Extension, slash: Extension, t: TFunction): Extensions {
  return [
    AiProvenanceMark,
    SoftKeyboardExtension,
    keyboard,
    StarterKit.configure({
      codeBlock: false,
      underline: false,
      dropcursor: {
        width: 2,
        color: "var(--color-accent-primary, #3b82f6)",
      },
      // 行内代码（inline code）使用 StarterKit 默认实现：
      //   - 反引号 `text` 触发 input rule 自动转 code mark
      //   - 快捷键 Mod-Shift-E 切换（StarterKit 默认的 Mod-E 由 AlignmentShortcuts 改为居中）
      //   - Markdown 序列化为 `text`
      // 之前显式置 false 是为了配合 codeBlock 一起关，但代码里 IPC "code" 分支、
      // editor.isActive("code")、工具栏按钮都依赖这个 mark，缺失会导致空跑。
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      // 链接：禁止点击自动打开（尤其是 mailto: / tel: 会唤起邮件/电话客户端
      // 造成误触）。保留自动识别 URL、粘贴自动链接等能力；新窗口目标仍通过
      // HTMLAttributes 指定，导出/分享页也沿用。
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        protocols: ["http", "https", "mailto", "note"],
        HTMLAttributes: {
          target: "_blank",
          rel: "noopener noreferrer nofollow",
        },
      },
    }),
    EmptyEditorPlaceholder.configure({
      placeholder: t('tiptap.placeholder'),
      emptyEditorClass: "is-editor-empty",
    }),
    // Image 扩展：在原扩展基础上 (1) 新增 width/height 可持久化属性；
    //             (2) 挂 ResizableImageView，提供选中后四角拖拽改宽度的能力。
    // 序列化 DOM 仍是一个普通 <img>，width/height 作为 HTML 属性，
    // 因此所有导出路径（zip/markdown/分享页/SSR）都无需改动。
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
      addKeyboardShortcuts() {
        return {
          Enter: () => handleEnterOnSelectedImage(this.editor, false),
          "Shift-Enter": () => handleEnterOnSelectedImage(this.editor, true),
        };
      },
      addNodeView() {
        return createResizableImageNodeView();
      },
    }).configure({
      // inline: true —— 允许图片作为 inline 节点出现在 paragraph / listItem
      // 内部，解决"在有序列表里插图后序号无法顺延"的问题：
      //   若 inline:false，setImage 会把图片作为 block 插入 doc 顶层，
      //   当前 listItem 被截断，后续新 li 在 OL 里等同新起一个 list，
      //   视觉上表现为序号从 1 重新开始（或断开）。
      // inline:true 后，图片直接以 <img> 形式留在当前 <li> 内，
      // 列表结构完整保留，序号自然顺延。
      // NodeView (ResizableImageView) 已用 display:inline-block，视觉兼容。
      inline: true,
      allowBase64: true,
      HTMLAttributes: { class: "rounded-lg max-w-full mx-auto my-4 shadow-md" },
    }),
    CodeBlock.extend<CodeBlockOptions & { lowlight: LowlightLike }>({
      addOptions() {
        return { ...this.parent?.(), lowlight } as CodeBlockOptions & { lowlight: LowlightLike };
      },
      addProseMirrorPlugins() {
        return [
          ...(this.parent?.() || []),
          createCodeBlockHighlightPlugin({
            name: this.name,
            lowlight: this.options.lowlight,
            defaultLanguage: this.options.defaultLanguage,
            onDiagnostic: isPhaseAPerfEnabled()
              ? (type, detail) => recordPhaseAPerfEvent({ type, detail })
              : undefined,
          }),
        ];
      },
      addNodeView() {
        return createCodeBlockNodeView();
      },
    }).configure({ lowlight, defaultLanguage: null }),
    Underline,
    Highlight.configure({
      multicolor: true,
      HTMLAttributes: { class: "highlight-mark" },
    }),
    TaskList.configure({
      HTMLAttributes: {
        class: 'task-list',
      },
    }),
    TaskItem.configure({
      nested: true,
      HTMLAttributes: {
        class: 'task-item',
      },
    }),
    Table.configure({
      resizable: true,
      handleWidth: 5,
      cellMinWidth: 60,
      lastColumnResizable: true,
      View: TableLayoutView,
      HTMLAttributes: { class: 'tiptap-table' },
    }),
    // TableRowResizable: 替换原 TableRow，新增行高拖拽能力（rowHeight 存在 <tr style="height">）
    TableRowResizable,
    TableHeader,
    TableCell,
    TextAlign.configure({
      types: ['heading', 'paragraph'],
    }),
    AlignmentShortcuts,
    IndentExtension,
    LineHeightExtension,
    BlockIdExtension, // BLOCK-ID-01: heading blockId 稳定生成

    slash,
    // Markdown 语法增强：~~删除线~~ / ==高亮== input rule + 智能粘贴 markdown
    ...MarkdownEnhancements,
    // 数学公式：行内 $...$ 与块级 $$...$$（KaTeX 渲染，懒加载）
    ...MathExtensions,
    // 脚注：行内 [^id] 引用 + 块级 [^id]: content 定义
    ...FootnoteExtensions,
    // TextStyle + Color + FontSize：任意字号 + 任意前景色，落地为 <span style>
    // 三件套必须放在所有 mark 扩展之后：避免影响 StarterKit 的 mark 优先级
    // 与 importService / exportService / contentFormat / youdaoNoteService 的
    // extensions 列表保持一致，否则 generateHTML/JSON 时 textStyle 会被
    // schema 过滤掉 → 字号/颜色丢失
    ...TextStyleKit,
    // 查找替换：纯装饰器插件，不污染 schema，不参与导入/导出。
    // 只负责在 doc 上画高亮和维护命中状态，UI 在 SearchReplacePanel。
    createSearchReplaceExtension(),
    // 视频节点：直链 mp4/webm + B 站 / YouTube / 腾讯视频 / Vimeo embed。
    // atom + block + draggable，NodeView 用透明遮罩防 iframe 抢焦点。
    // parseHTML 同时识别 <iframe> / <video>，让剪藏过来的视频内容也能落到此节点。
    VideoExtension,
    VoiceMemo.extend({ addNodeView() { return ReactNodeViewRenderer(VoiceMemoBlock); } }),
    BlockEmbedExtension,
    ...getRichTextExtensions({
      suggestion: {
        items: ({ query }: { query: string }) => {
          const q = (query || "").toLowerCase().trim();
          if (!q) {
            // 空查询：返回一组常用 emoji 子集（覆盖表情/手势/自然/物品/符号等
            // 多类别）。emojis 数据集共 1949 个，这里先给常用子集，继续输入
            // 即可在全部 1949 个里按 name/shortcodes/tags 搜索。
            const popular = new Set<string>([
              // 表情
              "grinning", "smile", "slightly_smiling_face", "laughing", "blush",
              "wink", "heart_eyes", "kissing_heart", "yum", "thinking_face",
              "sleepy", "tired_face", "cry", "sob", "angry", "rage", "scream",
              "innocent", "stuck_out_tongue", "sunglasses", "smirk", "relieved",
              "disappointed", "worried", "sweat_smile", "rofl", "joy",
              "rolling_on_the_floor_laughing", "mask", "cool", "star_struck",
              "partying_face", "exploding_head", "zany_face", "woozy_face",
              // 手势 / 人
              "wave", "raised_hand", "ok_hand", "thumbsup", "thumbsdown",
              "punch", "fist", "v", "crossed_fingers", "pray", "hands", "clap",
              "muscle", "point_up", "point_right", "open_hands", "raised_hands",
              "facepalm", "handshake",
              // 心 / 符号
              "heart", "broken_heart", "two_hearts", "heartpulse",
              "sparkling_heart", "gift", "balloon", "tada", "fire", "star",
              "sparkles", "zap", "warning", "white_check_mark", "x",
              "heavy_check_mark", "heavy_plus_sign", "arrow_right", "arrow_left",
              "recycle", "lock", "key", "bell", "bulb", "eyes", "speaker",
              "microphone", "music", "notes", "link", "paperclip", "envelope",
              // 自然 / 食物
              "sun", "moon", "cloud", "rain", "snowflake", "earth_africa",
              "earth_americas", "pizza", "burger", "fries", "apple", "banana",
              "grapes", "watermelon", "coffee", "tea", "beer", "wine", "cookie",
              "candy", "cake",
              // 物品 / 科技
              "book", "books", "pen", "pencil", "computer", "keyboard", "phone",
              "camera", "car", "airplane", "rocket", "wrench", "hammer", "gear",
              "calendar", "alarm_clock", "100", "email", "iphone", "tv",
            ]);
            return emojis.filter((e) => popular.has(e.name));
          }
          return emojis
            .filter((item) => {
              return (
                (item.name && item.name.toLowerCase().includes(q)) ||
                (item.shortcodes &&
                  item.shortcodes.some((s: string) => s.toLowerCase().includes(q))) ||
                (item.tags &&
                  item.tags.some((t: string) => t.toLowerCase().includes(q)))
              );
            })
            .slice(0, 200);
        },
        render: () => createEmojiSuggestionRenderer(),
      },
    }),
    // Editor extensions of API V4 plugins as they are when the editor is built; EditorPane rebuilds it when they change.
    ...pluginTiptapExtensions(),
  ];
}
