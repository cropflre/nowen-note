import { Editor, type Content } from "@tiptap/react";
import { markdownToSimpleHtml } from "@/lib/importService";
import { repairTiptapJson } from "@/lib/tiptapSchemaRepair";
import { markdownToHtml as mdToFullHtml, detectFormat as detectContentFormat } from "@/lib/contentFormat";
import {
  normalizeTiptapAttachmentSources,
  reportTransientNoteImageSource,
  stabilizeNoteContentForPersistence,
} from "@/lib/noteContentPersistence";
import type { NoteEditorHeading } from "@/components/editors/types";
import { serializeProseMirrorPlainText } from "@/lib/proseMirrorPlainText";
import type { TiptapAnalysisResult } from "@/lib/tiptapAnalysis";

export function extractHeadings(editor: any): NoteEditorHeading[] {
  const headings: NoteEditorHeading[] = [];
  const doc = editor.state.doc;
  let idx = 0;
  doc.descendants((node: any, pos: number) => {
    if (node.type.name === "heading") {
      headings.push({
        id: `h-${idx++}`,
        level: node.attrs.level,
        text: node.textContent || "",
        pos,
      });
    }
  });
  return headings;
}

export function getEditorPlainText(editor: any): string {
  try {
    return serializeProseMirrorPlainText(editor.state.doc.content);
  } catch {
    return editor.getText();
  }
}

export function getEditorPlainTextForSave(
  editor: any,
  cache: { doc: object; result: TiptapAnalysisResult } | null,
): string {
  if (cache && cache.doc === editor.state.doc) return cache.result.plainText;
  return getEditorPlainText(editor);
}


/**
 * 解析笔记内容为 Tiptap 可用的 doc 结构
 *
 * 输入可能是：
 *   1) Tiptap ProseMirror JSON 字符串（老笔记 / Tiptap 保存的）
 *   2) HTML 字符串（极少，历史导入路径）
 *   3) Markdown 字符串（MD 编辑器保存的 → 切回富文本时）
 *   4) 纯文本 / 空
 *
 * 关键点：
 *   - MD 分支必须先转 HTML 再交给 Tiptap，否则标题/列表/代码块等结构
 *     全部塌缩成一段纯文本 → 用户切回富文本后修改/保存时实际丢失了结构。
 *   - MD → HTML 优先用 `contentFormat.markdownToHtml`（基于 @lezer/markdown + GFM），
 *     覆盖表格、任务列表、删除线、setext 标题、嵌套列表、块级 HTML 等；
 *     失败时才降级到 `markdownToSimpleHtml`（逐行扫描，功能更弱但更宽松）。
 *     此前一律走 simpleHtml → GFM 表格 / 删除线等切到 RTE 后会丢失结构。
 *   - MD 识别与 contentFormat.detectFormat 保持一致：JSON 合法 + 含 Tiptap
 *     文档特征才认 tiptap-json，否则一律按 MD 处理（原先兜底只保留纯文本，
 *     是"切到富文本内容丢失"的直接原因）。
 */
function isEmptyParagraphNode(node: any): boolean {
  return node?.type === "paragraph" && (!Array.isArray(node.content) || node.content.length === 0);
}

function isImageParagraphNode(node: any): boolean {
  if (!node) return false;
  if (node.type === "image") return true;
  if (node.type !== "paragraph" || !Array.isArray(node.content)) return false;

  const firstMeaningfulChild = node.content.find((child: any) => {
    if (child?.type !== "text") return true;
    return String(child.text ?? "").trim() !== "";
  });

  return firstMeaningfulChild?.type === "image";
}

function removeEmptyParagraphsBeforeImages(doc: any): any {
  if (!doc || doc.type !== "doc" || !Array.isArray(doc.content)) return doc;

  let changed = false;
  const cleaned: any[] = [];
  for (const node of doc.content) {
    if (isImageParagraphNode(node)) {
      while (cleaned.length > 0 && isEmptyParagraphNode(cleaned[cleaned.length - 1])) {
        cleaned.pop();
        changed = true;
      }
    }
    cleaned.push(node);
  }

  return changed ? { ...doc, content: cleaned.length > 0 ? cleaned : [{ type: "paragraph" }] } : doc;
}

export function parseContent(content: string, contentFormat?: string | null): Content {
  if (!content || content === "{}") {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
  if (typeof content !== "string") return content;

  const trimmed = content.trim();

  // 1) Tiptap JSON：宽松尝试 parse，成功且长得像 doc 才接受
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        (parsed.type === "doc" ||
          (typeof parsed.type === "string" && Array.isArray(parsed.content)))
      ) {
        // 历史脏 JSON 修复：早期导入路径可能写入了 schema 不合法的 doc
        // （典型：表格 content 不满足 contentMatch）。直接喂给 setContent
        // 不会立刻报错，但任何后续 transaction 都会触发 contentMatchAt 崩溃。
        // 这里走一遍 headless Editor 的 schema fixup 兜底，~10-20ms 切笔记
        // 时一次开销，用户无感。详见 tiptapSchemaRepair.ts 顶部注释。
        let persistentDocument = parsed;
        try {
          persistentDocument = normalizeTiptapAttachmentSources(parsed);
        } catch (error) {
          // 无可靠 attachmentId 的历史 blob 仍允许打开以便诊断，但后续保存边界会拒绝覆盖。
          reportTransientNoteImageSource(error, { operation: "parseTiptapContent" });
        }
        return removeEmptyParagraphsBeforeImages(repairTiptapJson(persistentDocument));
      }
      // 是合法 JSON 但不是 Tiptap doc → 当 MD / 纯文本继续往下走
    } catch {
      /* 不是合法 JSON，继续下一分支 */
    }
  }

  // 2) HTML 字符串：Tiptap 直接能吃
  if (contentFormat !== "markdown" && /^<\w/.test(trimmed)) {
    return content;
  }

  // 3) Markdown / 纯文本 → 转 HTML 再交给 Tiptap
  //
  //   首选 contentFormat.markdownToHtml：与 MarkdownEditor 同源的 @lezer/markdown + GFM
  //   解析器，覆盖标题 / 列表 / 任务列表 / 表格 / 引用 / 代码块 / 水平线 / 链接 / 图片 /
  //   删除线 / 内嵌 HTML 等全部语法，且格式识别与 detectFormat 保持一致。
  //
  //   降级到 importService.markdownToSimpleHtml：只覆盖少数基本语法，且对复杂嵌套
  //   结构容易塌缩。当 mdToFullHtml 抛错（理论上不会）或返回空时才走它。
  try {
    // detectFormat 能把 "{ foo" 这种以 { 开头但不是 JSON 的内容识别为 md；
    // empty/html 也会在这里被分类。html 已经在上面处理过，empty 就直接返回空 doc。
    const fmt = detectContentFormat(content);
    if (fmt === "empty") {
      return { type: "doc", content: [{ type: "paragraph" }] };
    }
    // md / html 两种都尝试用完整 parser（html 走 markdownToHtml 时会被当作块级 HTML
    // 原样传递，兼容）。Tiptap 随后会 parseHTML。
    const html = mdToFullHtml(content);
    if (html && html.trim()) return html;
  } catch (err) {
    console.warn("[TiptapEditor] markdownToHtml(full) failed, falling back to simpleHtml:", err);
  }

  try {
    const html = markdownToSimpleHtml(content);
    if (html && html.trim()) return html;
  } catch (err) {
    console.warn("[TiptapEditor] markdownToSimpleHtml failed, fallback to text:", err);
  }

  // 兜底：纯文本段落
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: content }] }],
  };
}


export function serializeEditorContentForPersistence(editor: Editor, noteId: string): string | null {
  try {
    return stabilizeNoteContentForPersistence(JSON.stringify(editor.getJSON()), "tiptap-json");
  } catch (error) {
    reportTransientNoteImageSource(error, { operation: "serializeTiptapContent", noteId });
    return null;
  }
}
