import { readAiProvenance } from "@/lib/aiContentProvenance";
import { AiProvenanceMark } from "@/components/extensions/AiProvenanceMark";
import { applyAgentTiptapChanges, sameAgentSnapshot } from "@/lib/agentEdits";
import { emojis } from "@tiptap/extension-emoji";
import { getRichTextExtensions } from "@/lib/richTextExtensions";
import { applyTiptapCjkTypography } from "@/lib/tiptapCjkTypography";
import { EmojiSuggestionList } from "./EmojiSuggestionList";
import RichTextBlockControls from "./RichTextBlockControls";
import RichTextContextMenu, { type RichTextContextMenuState } from "./RichTextContextMenu";
import RichTextToolbarCustomizer from "./RichTextToolbarCustomizer";
import { addBlockBelow } from "./blockMenuActions";
import { useEditorExperiencePrefs, type SelectionMenuGroupId, type ToolbarGroupId } from "@/lib/editorExperiencePreferences";
import { getSlashEditorId } from "./extensions/SlashCommandExtension";
import "./dragHandle.css";
import React, { forwardRef, lazy, Suspense, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import { sanitizeForPaste } from "@/lib/sanitizeHtml";
import { preparePastedImages, rescuePastedImages, type RescueStats } from "@/lib/pastedImages";
import { createPortal } from "react-dom";
import { useEditor, Editor, EditorContent, Extension, ReactNodeViewRenderer, ReactRenderer } from "@tiptap/react";
import { Plugin, PluginKey } from "prosemirror-state";

// 懒加载 docx 内联预览：office 解析器（fflate + 自研 OOXML parser）有几十 KB，
// 而绝大多数会话不会点 docx 附件，所以拆出去按需拉。
const DocxAttachmentPreview = lazy(() => import("@/office/word/DocxAttachmentPreview"));
// 复用的附件详情抽屉（与 FileManager 同一份实现）
import AttachmentDetailDrawer from "@/components/attachmentDetail/AttachmentDetailDrawer";
import { requestHtmlAttachmentConvert } from "@/lib/htmlAttachmentConvertEvents";
import AttachmentLibraryPicker from "@/components/AttachmentLibraryPicker";
import VoiceMemoBlock from "@/components/VoiceMemoBlock";
import { VoiceMemo } from "@/components/VoiceMemoExtension";
import { requestVoiceMemo } from "@/lib/voiceMemo";
import { posToDOMRect, type Content } from "@tiptap/core";
import { AnimatePresence, motion } from "framer-motion";import StarterKit from "@tiptap/starter-kit";
import { EmptyEditorPlaceholder } from "./extensions/EmptyEditorPlaceholder";
import Image from "@tiptap/extension-image";
import { createResizableImageNodeView } from "./ResizableImageView";
import { AttachmentNoteContext } from "@/hooks/useAttachmentImageRenderSource";
import SelectionToolbar from "@/components/SelectionToolbar";
import CollapsibleEditorToolbar, { MobileEditorToolbarSlot } from "./CollapsibleEditorToolbar";
import { EditorImageTransformControls, updateImageAttributesAt } from "./EditorImageTransformBridge";
import ImageEditDialog from "@/components/image-editor/ImageEditDialog";
import FullscreenImageViewer, { type FullscreenImageItem } from "@/components/FullscreenImageViewer";
import { editedImageBlobToFile, isSvgImageSource } from "@/components/image-editor/imageEditService";
import { TableGridPicker, TableResizeDialog } from "./TableGridPicker";
import { CodeBlock, type CodeBlockOptions } from "@tiptap/extension-code-block";
import Underline from "@tiptap/extension-underline";
import Highlight from "@tiptap/extension-highlight";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableHeader, TableCell } from "@tiptap/extension-table";
// 自定义 TableRow：在原扩展基础上加 height 持久化 attribute + 行高拖拽手柄。
// 之所以从 @tiptap/extension-table 解构里去掉 TableRow，是因为下面要用扩展过的版本，
// 同名导出会冲突。行高语义为"min-height"——内容超出仍会撑开。
import { TableRowResizable } from "./extensions/TableRowResizable";
import { AlignmentShortcuts } from "./extensions/AlignmentShortcuts";
import TextAlign from "@tiptap/extension-text-align";
import { common, createLowlight } from "lowlight";
import {
  installPhaseABrowserObservers,
  installPhaseAEditorTransactionInstrumentation,
  instrumentPhaseALowlight,
  isPhaseAPerfEnabled,
  recordPhaseAPerfEvent,
} from "@/lib/phaseAPerfDiagnostics";
import { publishEditorEditable } from "@/lib/editorEditableStore";
import { EditorRevisionGuard } from "@/lib/editorRevisionGuard";
import { EditorOwnContent } from "@/lib/editorOwnContent";
import {
  isEquivalentTiptapDocument,
  isMatchingTiptapSaveAck,
  type TiptapSaveAckToken,
} from "@/lib/editorSyncGuards";
import {
  createCodeBlockHighlightPlugin,
  type LowlightLike,
} from "@/lib/codeBlockHighlightPlugin";
import { DOMParser as ProseMirrorDOMParser, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { TextSelection, NodeSelection } from "@tiptap/pm/state";
import { canSplit } from "@tiptap/pm/transform";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { markdownToSimpleHtml } from "@/lib/importService";
import { repairTiptapJson } from "@/lib/tiptapSchemaRepair";
import { markdownToHtml as mdToFullHtml, detectFormat as detectContentFormat, tiptapJsonToMarkdown } from "@/lib/contentFormat";
import { findInternalMarkdownMarkerRanges } from "@/lib/markdownUserContent";
import { shouldEmitTitleUpdate, shouldSkipTitleChange, shouldSyncTitleValue } from "@/lib/titleIme";
import { resolveEditorLifecycleSave } from "@/lib/editorLifecycleSafety";
import { api, getServerUrl, resolveAttachmentUrl } from "@/lib/api";
import { isNativeClientRuntime } from "@/lib/serverUrl";
import { uploadAndInsertImage, uploadPhotoSelection } from "@/lib/imageUploadService";
import { resolvePhotoUploadMime } from "@/lib/photoUploadMime";
import {
  isInlineImageAttachment,
  isInlineVideoAttachment,
  isInlineAudioAttachment,
} from "@/lib/existingAttachmentInsert";
import {
  buildEditedImageAttrs,
  buildReplacedImageAttrs,
  getImageCopyOrigin,
  getImageCopySource,
  getImageDownloadFilename,
  getImageToolbarPosition,
  isImageReplaceTargetNode,
  shouldKeepImageActionsOpenOnBlur,
  type ImageNodeAttrs,
} from "@/lib/imageToolbar";
import { isVideoFile, toInlineAttachmentUrl, uploadMediaAttachment, type MediaUploadResult } from "@/lib/mediaUploadService";
import { listenMediaUploadLifecycle } from "@/lib/mediaUploadLifecycle";
import { extractRtfImagesAsync } from "@/lib/rtfImageWorkerClient";
import { mergeRtfImagesIntoHtml } from "@/lib/rtfPastedImages";
import { replaceDataUrlImagesWithAttachments } from "@/lib/rtfImageUploader";
import {
  extractRemoteImageUrls,
  extractRemoteImageUrlsFromMarkdown,
  localizeRemoteImages,
  replaceRemoteUrlsInHtml,
  replaceRemoteUrlsInMarkdown,
  shouldLocalizeUrl,
} from "@/lib/remoteImageLocalizer";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import {
  normalizeTiptapAttachmentSources,
  reportTransientNoteImageSource,
  stabilizeNoteContentForPersistence,
} from "@/lib/noteContentPersistence";
import {
  normalizeLegacyFontColors,
} from "@/lib/pasteForegroundColor";
import { shouldHandleAsMarkdownPaste } from "@/lib/pasteRouting";
import {
  Bold, Italic, Underline as UnderlineIcon, Strikethrough,
  List, ListOrdered, Heading1, Heading2, Heading3, Heading4, Heading5, Heading6,
  Quote, ImagePlus, Film, Paperclip, CheckSquare, Highlighter, Minus, Undo, Redo,
  Code, FileCode, FileLock2, Sparkles, X,
  Indent, Outdent, AlignLeft, AlignCenter, AlignRight, Trash2,
  FileType, Check, AlertCircle, Info, ArrowUp, Copy, Link as LinkIcon,
  ExternalLink, Unlink2, Workflow, Sigma, BookOpen, Download, Phone,
  Type, Palette, Eraser, Paintbrush, ChevronDown, Search, Upload, FolderSearch, ClipboardPlus,
  MoreHorizontal,
  MessageSquareQuote,
  Mic,
  LayoutPanelTop,
  // 表格气泡菜单图标
  Rows3, Columns3, Merge, Split, Heading, BrainCircuit,
  Puzzle,
} from "lucide-react";
import {
  emitEditorEvent, hasEditorEventListeners, pluginTiptapExtensions, setActiveEditorBridge, usePluginSlashCommands,
  type ActiveEditorBridge,
} from "@/lib/editorPluginRegistry";
import { runPluginCallback } from "@/lib/unrestrictedPluginHost";
import { downloadAttachment } from "@/lib/downloadFile";
import { AttachmentOpenWith } from "@/components/AttachmentOpenWith";
import { extractAttachmentId } from "@/lib/noteAttachmentAccessBridge";
import { saveImageToGallery, isAndroidNative } from "@/lib/nativeImageSave";
import { cn } from "@/lib/utils";
import {
  resolveTiptapEditorScrollContainer,
  resolveTiptapEditorScrollLayout,
} from "@/lib/tiptapEditorScrollLayout";
import {
  resolveEditorBubbleKind,
  resolveEditorBubblePosition,
  type BubbleSelectionKind,
} from "@/lib/editorBubbleSelection";
import { toast } from "@/lib/toast";
import { formatServerTime } from "@/lib/dateTime";
import { decideAttachmentPrimaryAction, detectAttachmentPreviewKind } from "@/lib/attachmentOpenStrategy";
import { copyText } from "@/lib/clipboard";
import { openTaskQuickCapture } from "@/lib/taskInboxApi";
import { forwardSelectionToDiary } from "@/lib/forwardToDiary";
import { formatShortcutForCommand } from "@/lib/shortcutRegistry";
import { saveAs } from "file-saver";
import { findTextAction, type TextAction } from "@/lib/textActions";
import { choose, prompt as promptDialog } from "@/components/ui/confirm";
import { normalizeImageFlipX, normalizeImageRotation, type ImageRotation } from "@/lib/imageNodeTransformBootstrap";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import { Note, Tag, type FileDetail, type FileItem } from "@/types";
import TagInput from "@/components/TagInput";
import AIWritingAssistant from "@/components/AIWritingAssistant";
import type { NoteEditorHandle, NoteEditorHeading, NoteEditorProps } from "@/components/editors/types";
import type { FormatMenuPayload } from "@/lib/desktopBridge";
import { shouldHandleFormatEvent } from "@/lib/formatEventTarget";
import { openDesktopAttachmentWithSystem, sendFormatState } from "@/lib/desktopBridge";
import { SlashCommandsMenu, getDefaultSlashCommands, createSlashExtension, createSlashEventHandlers } from "@/components/SlashCommands";
import { useTiptapEditorActions } from "@/components/editor-actions/tiptapEditorActions";
import { useAIAssistantAnchor, type AIApplyOutcome } from "@/hooks/useAIAssistantAnchor";
import { createTiptapEditorActionAdapter } from "@/lib/editorActions/tiptapAdapter";
import { NoteLinkMenu, type NoteSearchResult, type NoteLinkBlockItem, type NoteLinkSelectionOptions } from "@/components/NoteLinkExtension";
import { NoteLinkHoverPreview } from "@/components/NoteLinkPreview";
import { detectActiveWikiNoteQuery } from "@/lib/noteLinkSyntax";
import { BlockEmbedExtension } from "@/components/BlockEmbedExtension";
import { insertContentPreservingBlockEmbed } from "@/lib/insertContentPreservingBlockEmbed";
import { consumeBlockNavigation, subscribeBlockNavigation } from "@/lib/blockNavigation";
import { MarkdownEnhancements } from "@/components/MarkdownEnhancements";
import { MathExtensions } from "@/components/MathExtensions";
import { FootnoteExtensions, nextFootnoteIdentifier } from "@/components/FootnoteExtensions";
import {
  TextStyleKit,
  FONT_FAMILY_PRESETS,
  FONT_SIZE_PRESETS,
  COLOR_PRESETS,
  HIGHLIGHT_PRESETS,
  buildCustomFontFamilyValue,
  formatFontFamilyDisplayName,
} from "@/components/FontSizeExtension";
import { LineHeightExtension, LINE_HEIGHT_PRESETS } from "@/components/LineHeightExtension";
import { createCodeBlockNodeView } from "@/components/CodeBlockView";
import EncryptedBlockDialog from "./EncryptedBlockDialog";
import { ENCRYPTED_BLOCK_LANGUAGE } from "@/lib/encryptedNotes/blockDocument";
import { prepareTiptapSelectionEncryption } from "@/lib/encryptedNotes/tiptapBlockAuthoring";
import { IndentExtension } from "@/lib/codeBlockIndent";
import { backspaceTabSpaces, handleFirstLineTab, insertTabSpaces, removeTabSpaces } from "@/lib/richTextTabSpaces";
import { SearchReplacePanel, createSearchReplaceExtension, searchReplacePluginKey } from "@/components/SearchReplacePanel";
import { scrollSearchMatchIntoView } from "@/lib/searchMatchScroll";
import { applyTiptapLineEdits, readTiptapLines, revealTiptapLines, watchTiptapContent } from "@/lib/tiptapLineEdits";
import { consumeSearchLocate, markSearchLocateApplied, subscribeSearchLocate } from "@/lib/searchLocate";
import { Video as VideoExtension, createVideoFileAttrs } from "@/components/VideoExtension";
import { serializeProseMirrorPlainText } from "@/lib/proseMirrorPlainText";
import { createTiptapAnalysisController, type TiptapAnalysisController } from "@/lib/tiptapAnalysisClient";
import type { TiptapAnalysisResult, TiptapJsonNode } from "@/lib/tiptapAnalysis";
import {
  insertPlainTextPreservingParagraphs,
  insertCodeBlockNewline,
  isAllowedRemoteImageUrl,
  normalizeAdjacentLists,
  toggleBulletListSmart,
  toggleOrderedListSmart,
} from "@/lib/tiptapEditorCommands";
import {
  advanceAsyncInsertAnchor,
  captureAsyncInsertAnchor,
  mapAsyncInsertAnchors,
  releaseAsyncInsertAnchor,
  restoreAsyncInsertAnchor,
  type AsyncInsertAnchor,
} from "@/lib/asyncEditorInsert";
import {
  isPreserveSelectionMediaDrop,
  MEDIA_PICKER_ANCHOR_EVENT,
  type MediaPickerAnchorEventDetail,
} from "@/lib/mediaExperience";
import {
  clearOutlineScrollReserve,
  scrollOutlineTargetIntoView,
} from "@/lib/outlineScroll";

import { useTranslation } from "react-i18next";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import { useMobileLiteMode } from "@/hooks/useMobileLiteMode";
import { getActiveListType, type ActiveListType } from "@/lib/activeListType";
import {
  applyCapturedTextFormat,
  captureTextFormat,
  type CapturedTextFormat,
} from "@/lib/formatPainter";

const lowlight = instrumentPhaseALowlight(createLowlight(common));

const NOTE_WIKI_LINK_RE = /\[\[note:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:#blk:([a-zA-Z0-9_-]+))?(?:\|((?:\\\]|[^\]])*))?\]\]/g;

const IMAGE_SIZE_PRESETS = [
  { key: "25", labelKey: "tiptap.imageSize25", ratio: 0.25 },
  { key: "50", labelKey: "tiptap.imageSize50", ratio: 0.5 },
  { key: "75", labelKey: "tiptap.imageSize75", ratio: 0.75 },
  { key: "100", labelKey: "tiptap.imageSize100", ratio: 1 },
] as const;

function appendImageExtension(filename: string, mimeType: string): string {
  if (/\.[a-z0-9]{2,5}$/i.test(filename)) return filename;
  const ext = mimeType.includes("jpeg") || mimeType.includes("jpg")
    ? "jpg"
    : mimeType.includes("webp") ? "webp" : "png";
  return `${filename}.${ext}`;
}

async function saveImageBlobSource(src: string, filename: string): Promise<void> {
  const resp = await fetch(src);
  if (!resp.ok) throw new Error(`fetch failed: ${resp.status}`);
  const blob = await resp.blob();
  const mimeType = blob.type || "image/png";
  const fileName = appendImageExtension(filename, mimeType);
  if (isAndroidNative()) {
    await saveImageToGallery({ blob, fileName, mimeType });
    return;
  }
  saveAs(blob, fileName);
}

function parsePastedWikiNoteLinks(text: string, fallbackTitle: string): HTMLDivElement | null {
  NOTE_WIKI_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let lastIndex = 0;
  let found = false;
  const wrapper = document.createElement("div");

  while ((match = NOTE_WIKI_LINK_RE.exec(text)) !== null) {
    found = true;
    if (match.index > lastIndex) {
      wrapper.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }

    const [, noteId, blockId, rawTitle] = match;
    const title = (rawTitle || fallbackTitle).replace(/\\]/g, "]");
    const anchor = document.createElement("a");
    anchor.setAttribute("href", blockId ? `note:${noteId}#blk:${blockId}` : `note:${noteId}`);
    anchor.setAttribute("rel", `noopener noreferrer nofollow nowen-title-${rawTitle ? "alias" : "auto"}`);
    anchor.textContent = title || fallbackTitle;
    wrapper.appendChild(anchor);
    lastIndex = match.index + match[0].length;
  }

  if (!found) return null;
  if (lastIndex < text.length) {
    wrapper.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
  return wrapper;
}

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

// ---------------------------------------------------------------------------
// 粘贴 HTML 归一化：把"伪多行段落"拆成真正的多个 <p>
// ---------------------------------------------------------------------------
// 很多来源（微信/QQ/钉钉/飞书网页复制、Word、部分浏览器富文本）在 clipboard
// 的 text/html 里会把多行文本序列化成：
//     <p>行1<br>行2<br>行3</p>          ← 同一段落内多个 <br>
//     <div>行1</div><div>行2</div>       ← 多个 <div> 当段落
// 这种结构粘到 Tiptap 后 ProseMirror 会解析成**一个 paragraph 节点里多个
// hardBreak**，视觉上是多行，但块级操作（toggleHeading / setParagraph /
// blockquote）会把**整段**转换，就出现"只选一行却整段变标题"的 bug。
//
// 这里在粘贴进入 PM DOMParser 之前，把顶层的 <br> 拆成段落边界、把 <div>
// 统一升级为 <p>，让 PM 看到的是真正的多段落结构。
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// isWordLikeHtml：判断剪贴板 HTML 是否来自 Microsoft Word / WPS / Outlook
// ---------------------------------------------------------------------------
// Office 系产品在写剪贴板 HTML 时有非常稳定的"指纹"：
//   - <html xmlns:o="urn:schemas-microsoft-com:office:office"> 等 Office 命名空间
//   - CSS class 带 Mso 前缀（MsoNormal、MsoListParagraph 等）
//   - 专有标签：<o:p>、<v:shape>、<v:imagedata>
//   - 注释 "ProgId" 指示 MS Office HTML
//   - <img src="file:///..."> 指向 Word 临时目录的本地图片（复制到其他程序后不可访问）
//
// 识别这些来源是为了在图片丢失时给出**更有针对性**的提示，告诉用户
// "Word 粘贴带不过来图片，请改用导入 Word 文档"。
// ---------------------------------------------------------------------------
function isWordLikeHtml(html: string): boolean {
  if (!html) return false;
  const head = html.slice(0, 4096); // 指纹基本都在头部，避免扫全量大块
  return (
    /xmlns:o="urn:schemas-microsoft-com:office/i.test(head) ||
    /xmlns:w="urn:schemas-microsoft-com:office:word/i.test(head) ||
    /<meta[^>]+content=["']?[^"']*Microsoft[^"']*Word/i.test(head) ||
    /ProgId["']?\s*=?\s*["']?Word\.Document/i.test(head) ||
    /class=["'][^"']*Mso[A-Z]/i.test(html) ||
    /<o:p[\s>/]/i.test(html) ||
    /<v:imagedata\b/i.test(html) ||
    /<v:shape\b/i.test(html)
  );
}

// ---------------------------------------------------------------------------
// extractImagesFromRtf：从 Word/WPS 粘贴的 RTF 里提取内联图片。
//
// 背景：Word 全选复制时，text/html 里的 <img> src 通常是 "file:///C:/Users/
// .../clip_image001.png" 等本地路径（浏览器出于安全限制无法加载），而真正
// 的图像二进制放在同时携带的 text/rtf 中，以 \pngblip 或 \jpegblip 开头、
// 后跟一大段十六进制字符、以 `}` 结束。腾讯文档 / Google Docs 粘贴能保留
// 图片就是因为它们解析了 RTF 通道。
//
// 返回顺序的 data URL 数组，与 HTML 里 <img> 出现顺序一一对应。
// ---------------------------------------------------------------------------
function hexToBase64(hex: string): string {
  // hex 字符串转 Uint8Array 再转 base64。采用分块 String.fromCharCode
  // 避免一次性 apply 超大数组栈溢出。
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  const len = Math.floor(clean.length / 2);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + CHUNK))
    );
  }
  return btoa(binary);
}

function extractImagesFromRtf(rtf: string): string[] {
  const result: string[] = [];
  if (!rtf || rtf.length === 0) return result;
  // 以 \pict 块为单位扫描（Word 每张图都包在 {\pict ... } 里）。
  // 正则说明：
  //   \{\\\*?\\?pict      匹配 "{\pict" 或 "{\*\pict"（兼容部分写法）
  //   [\s\S]*?            非贪婪匹配块内内容
  //   (\\pngblip|\\jpegblip)   图片格式标识
  //   ([\s\S]*?)          捕获十六进制（含空白和换行）
  //   \}                  块结束
  // 用简化版：直接定位 \pngblip / \jpegblip，然后往后读十六进制直到遇到
  // 非 hex（通常是 `}` 或控制字）。这样对嵌套 {} 容忍度更高。
  const re = /\\(pngblip|jpegblip)[^}]*?([0-9a-fA-F\s]{32,})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rtf)) !== null) {
    const format = m[1] === "pngblip" ? "png" : "jpeg";
    const hex = m[2];
    try {
      const b64 = hexToBase64(hex);
      if (b64.length > 0) {
        result.push(`data:image/${format};base64,${b64}`);
      }
    } catch {
      /* 单张图损坏不影响其他 */
    }
  }
  return result;
}

function normalizePastedHtmlForBlocks(html: string): { html: string; imageStats: RescueStats; isWordSource: boolean } {
  const empty: RescueStats = { total: 0, rescued: 0, failed: 0 };
  if (!html) return { html, imageStats: empty, isWordSource: false };
  const isWordSource = isWordLikeHtml(html);
  try {
    const doc = new DOMParser().parseFromString(`<div id="__root">${html}</div>`, "text/html");
    const root = doc.getElementById("__root");
    if (!root) return { html, imageStats: empty, isWordSource };

    // 0) 先抢救图片：把 Discuz / 懒加载站点中藏在 file/zoomfile/data-src
    //    等属性里的"真正图片地址"提升到 src，并补全相对路径，
    //    避免后续 PM DOMParser 把"src 是占位 / 空 / 相对路径"的 <img> 节点丢掉。
    const imageStats = rescuePastedImages(root);

    // 1) 顶层 <div> 直接替换为 <p>（保留内部内联内容）
    //    注意只处理"直接子节点层"，不递归改动引用/表格内的 <div>。
    Array.from(root.children).forEach((child) => {
      if (child.tagName === "DIV") {
        const p = doc.createElement("p");
        while (child.firstChild) p.appendChild(child.firstChild);
        child.replaceWith(p);
      }
    });

    // 2) 递归遍历 block 元素内部：<p>/<h1..h6>/<li>/<blockquote> 里若出现顶层 <br>，
    //    就按 <br> 切成多个同类型的兄弟节点（对 <p> 最常见，对标题也适用）。
    const splitByTopLevelBr = (el: Element) => {
      const brs = Array.from(el.children).filter((c) => c.tagName === "BR");
      if (brs.length === 0) return;
      const parent = el.parentNode;
      if (!parent) return;
      // 收集每一段内容（按 <br> 切分的内联片段）
      const groups: Node[][] = [[]];
      Array.from(el.childNodes).forEach((n) => {
        if (n.nodeType === 1 && (n as Element).tagName === "BR") {
          groups.push([]);
        } else {
          groups[groups.length - 1].push(n);
        }
      });
      // 丢掉完全空白的首/尾段，中间空段保留为空段落（符合用户视觉预期）
      while (groups.length && isWhitespaceGroup(groups[0])) groups.shift();
      while (groups.length && isWhitespaceGroup(groups[groups.length - 1])) groups.pop();
      if (groups.length <= 1) return; // 没有实际切分效果
      const frag = doc.createDocumentFragment();
      groups.forEach((nodes) => {
        const clone = doc.createElement(el.tagName.toLowerCase());
        // 拷贝属性（保留 class/style 等）
        Array.from(el.attributes).forEach((a) => clone.setAttribute(a.name, a.value));
        nodes.forEach((n) => clone.appendChild(n));
        frag.appendChild(clone);
      });
      parent.replaceChild(frag, el);
    };

    const isWhitespaceGroup = (nodes: Node[]) =>
      nodes.every((n) => n.nodeType === 3 && !(n.nodeValue || "").trim());

    // 只拆顶层 block：<p> <h1..h6>，避免破坏列表/表格/代码块内部结构
    const topBlocks = Array.from(root.querySelectorAll(":scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6"));
    topBlocks.forEach(splitByTopLevelBr);

    return { html: root.innerHTML, imageStats, isWordSource };
  } catch (e) {
    // 异常时不阻塞粘贴流程，返回原 HTML
    if (typeof console !== "undefined") console.warn("[normalizePastedHtmlForBlocks] failed:", e);
    return { html, imageStats: empty, isWordSource };
  }
}

// ---------------------------------------------------------------------------
// 智能 toggleHeading：先把当前段落里的 hardBreak 拆成独立段落，再 toggle
// ---------------------------------------------------------------------------
// 对应用户场景：老数据里已经存在"一个 <p> + 多个 <br>"的伪多行段落。
// 若用户只选中其中几个字点 H1，期望只把这一行转成标题，而不是整段。
//
// 策略：
//   1) 找到选区所覆盖的 paragraph 节点范围；
//   2) 对这些 paragraph 里的 hardBreak，从后往前遍历（避免位置偏移问题），
//      在 hardBreak 处执行 split（把前后切成两个 paragraph），并删除 hardBreak
//      自身；
//   3) split 完成后，用户光标会自然落到他原本选中的那一行对应的新段落里；
//   4) 最后调用标准 toggleHeading，只影响该段。
//
// 如果原段落里没有 hardBreak，直接走标准 toggleHeading（无性能损失）。
// ---------------------------------------------------------------------------
function toggleHeadingSmart(editor: any, level: 1 | 2 | 3 | 4 | 5 | 6) {
  if (!editor || editor.isDestroyed) return;
  try {
    const { state } = editor;
    const hardBreakType = state.schema.nodes.hardBreak;
    if (!hardBreakType) {
      editor.chain().focus().toggleHeading({ level }).run();
      return;
    }
    const { from, to } = state.selection;

    // 找出选区覆盖的"块级文本节点"（paragraph / heading）的位置区间
    const blocks: Array<{ from: number; to: number }> = [];
    state.doc.nodesBetween(from, to, (node: any, pos: number) => {
      if (node.type.name === "paragraph" || node.type.name === "heading") {
        blocks.push({ from: pos, to: pos + node.nodeSize });
        return false; // 不再深入（hardBreak 在叶子内部）
      }
      return true;
    });
    if (blocks.length === 0) {
      editor.chain().focus().toggleHeading({ level }).run();
      return;
    }

    // 收集所有需要拆的 hardBreak 绝对位置（倒序处理）
    const breakPositions: number[] = [];
    blocks.forEach((b) => {
      state.doc.nodesBetween(b.from, b.to, (node: any, pos: number) => {
        if (node.type === hardBreakType) breakPositions.push(pos);
      });
    });

    if (breakPositions.length === 0) {
      editor.chain().focus().toggleHeading({ level }).run();
      return;
    }

    // 倒序拆分：在每个 hardBreak 处 split paragraph 并删除 hardBreak。
    // tr.delete(pos, pos+1) + tr.split(pos) 会把 hardBreak 所在位置切成两个段落。
    const tr = state.tr;
    // 在未应用中间事务时，同一份 doc 上所有位置仍相对稳定；倒序保证前面位置不被影响。
    breakPositions.sort((a, b) => b - a);
    breakPositions.forEach((pos) => {
      // 删除 hardBreak（1 个位置），然后在原位置 split 到 paragraph 层
      tr.delete(pos, pos + 1);
      tr.split(pos);
    });
    editor.view.dispatch(tr);

    // split 后再触发 toggleHeading：此时光标所在段落就是单行
    editor.chain().focus().toggleHeading({ level }).run();
  } catch (e) {
    if (typeof console !== "undefined") console.warn("[toggleHeadingSmart] fallback:", e);
    editor.chain().focus().toggleHeading({ level }).run();
  }
}

/**
 * BLOCK-ID-01: 块 ID 扩展
 *
 * 给 heading 节点增加稳定 blockId，用于后续标题块引用。
 *
 * 特性：
 *   - 新建 heading 自动生成 blockId（blk_ 前缀 + UUID）
 *   - 旧笔记加载后自动补齐缺失的 blockId
 *   - 编辑 heading 文本时 blockId 不变化
 *   - DOM 渲染 data-block-id 属性，支持 querySelector 定位
 *   - TipTap JSON 中保存 attrs.blockId
 *
 * 限制：
 *   - 处理 heading / paragraph / listItem / taskItem / blockquote / codeBlock / table
 *   - 顶层 video / blockEmbed / mathBlock 使用独立块身份；inline image 归属父段落
 */
const BLOCK_ID_FLUSH_META = "blockIdFlush";

function isEditorComposing(editor: Editor | null | undefined): boolean {
  if (!editor || editor.isDestroyed) return false;
  try {
    return Boolean(editor.view?.composing);
  } catch {
    return false;
  }
}

const BlockIdExtension = Extension.create({
  name: "blockId",

  addGlobalAttributes() {
    return [
      {
        types: ["heading", "paragraph", "listItem", "taskItem", "blockquote", "codeBlock", "table", "video", "blockEmbed", "mathBlock"],
        attributes: {
          blockId: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => element.getAttribute("data-block-id") || null,
            renderHTML: (attributes) => {
              if (!attributes.blockId) return {};
              return { "data-block-id": attributes.blockId };
            },
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    let pendingAfterComposition = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const clearFlushTimer = () => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };

    return [
      new Plugin({
        key: new PluginKey("blockId"),
        props: {
          handleDOMEvents: {
            compositionend: (view) => {
              clearFlushTimer();
              flushTimer = setTimeout(() => {
                flushTimer = null;
                if (view.isDestroyed || view.composing || !pendingAfterComposition) return;
                pendingAfterComposition = false;
                view.dispatch(
                  view.state.tr
                    .setMeta("addToHistory", false)
                    .setMeta(BLOCK_ID_FLUSH_META, true),
                );
              }, 0);
              return false;
            },
          },
        },
        view() {
          return {
            destroy() {
              clearFlushTimer();
            },
          };
        },
        appendTransaction: (transactions, _oldState, newState) => {
          const flushRequested = transactions.some((tr) => tr.getMeta(BLOCK_ID_FLUSH_META) === true);
          // 只在有文档变更或 compositionend 补齐请求时处理
          const docChanged = transactions.some((tr) => tr.docChanged);
          if (!docChanged && !flushRequested) return null;

          // 绝不在 IME composition 中途调用 setNodeMarkup：
          // blockId 变化会让 NodeViewDesc.sameMarkup() 返回 false，导致 ProseMirror
          // 在组字中途销毁并重建正在输入的 <p> DOM 节点，打断中文输入法导致首字符重复或丢失。
          const isComposing = isEditorComposing(editor)
            || transactions.some((tr) => tr.getMeta("composition") != null);
          if (isComposing) {
            pendingAfterComposition = true;
            return null;
          }
          pendingAfterComposition = false;
          clearFlushTimer();

          const tr = newState.tr;
          // BLOCK-ID-01-RV1: 不加入 undo 栈，避免用户撤销时撤销 blockId 赋值
          tr.setMeta("addToHistory", false);
          let modified = false;
          const seenIds = new Set<string>();

          // blockId 生成函数（兼容非 Secure Context 环境）
          const genBlockId = () => {
            try {
              return `blk_${crypto.randomUUID()}`;
            } catch {
              // fallback: Date.now + Math.random（Electron file:// 或旧 WebView）
              return `blk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
            }
          };

          // 扫描所有受支持块节点
          const supportedBlockTypes = new Set(["heading", "paragraph", "listItem", "taskItem", "blockquote", "codeBlock", "table", "video", "blockEmbed", "mathBlock"]);
          newState.doc.descendants((node, pos) => {
            if (!supportedBlockTypes.has(node.type.name)) return;

            const currentId = node.attrs.blockId;

            // 检查重复 blockId
            if (currentId && seenIds.has(currentId)) {
              const newId = genBlockId();
              tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: newId });
              seenIds.add(newId); // 防御性：确保新 ID 不再重复
              modified = true;
              return;
            }

            if (currentId) {
              seenIds.add(currentId);
              return;
            }

            // 缺少 blockId，生成新的
            const newId = genBlockId();
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: newId });
            seenIds.add(newId);
            modified = true;
          });

          return modified ? tr : null;
        },
      }),
    ];
  },
});

function handleEnterOnSelectedImage(editor: Editor, shift: boolean): boolean {
  const { state, view } = editor;
  const { selection, schema } = state;
  if (!(selection instanceof NodeSelection)) return false;
  if (selection.node.type.name !== "image") return false;

  const inListItem = editor.isActive("bulletList")
    || editor.isActive("orderedList")
    || editor.isActive("listItem")
    || editor.isActive("taskList")
    || editor.isActive("taskItem");

  // 普通段落内选中图片按 Enter：在图片后拆出独立新段落，避免多张内联图片与 <br>
  // 挤在同一 <p> 内导致光标紧贴下一个 contenteditable="false" 图片并在 Windows Chromium
  // 下触发 selectionBeforeUneditable 干扰中文 IME 组合输入。
  if (!shift && !inListItem && selection.$to.parent.type.name === "paragraph" && canSplit(state.doc, selection.to)) {
    const tr = state.tr.split(selection.to);
    const nextPos = Math.min(tr.doc.content.size, selection.to + 2);
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextPos)));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // Shift-Enter 或列表项内图片：插入 hardBreak（不拆断有序列表序号）
  const hardBreak = schema.nodes.hardBreak;
  if (!hardBreak) return false;

  const tr = state.tr.insert(selection.to, hardBreak.create());
  tr.setSelection(TextSelection.create(tr.doc, selection.to + 1));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * 键盘扩展：
 *   - Tab / Shift-Tab：智能缩进 —— 代码块内插空格；列表内 sink/lift；表格内由 tiptap-table 处理；
 *     正文无选区时插入/删除 4 个空格；其余调块级 indent。
 *   - Mod-s：立即保存（由外部通过 ref 注入 flush 函数）。
 */
function createKeyboardExtension(flushSaveRef: React.MutableRefObject<() => void>) {
  return Extension.create({
    name: "nowenKeyboard",
    addKeyboardShortcuts() {
      const editor = this.editor as any;

      const isInCodeBlock = () => editor.isActive("codeBlock");
      const isInTable = () => editor.isActive("table");
      const isInTaskList = () => editor.isActive("taskList") || editor.isActive("taskItem");
      const isInBulletOrOrdered = () =>
        editor.isActive("bulletList") || editor.isActive("orderedList") || editor.isActive("listItem");

      const handleEnterInCodeBlock = () => {
        if (!isInCodeBlock()) return false;
        return insertCodeBlockNewline(editor.view);
      };

      const handleTab = (delta: 1 | -1) => {
        // 表格：交给 tiptap-table 默认的 goToNextCell/goToPreviousCell
        if (isInTable()) return false;

        // 代码块：插入 / 删除 2 个空格
        if (isInCodeBlock()) {
          if (delta === 1) {
            editor.chain().focus().insertContent("  ").run();
            return true;
          } else {
            // Shift+Tab：若光标前有至多 2 个空格则删掉
            const { state } = editor;
            const { from, empty } = state.selection;
            if (!empty) return false;
            const before = state.doc.textBetween(Math.max(0, from - 2), from, "\n", "\n");
            const strip = before.endsWith("  ") ? 2 : before.endsWith(" ") ? 1 : 0;
            if (strip === 0) return true; // 阻止默认行为但不删
            editor.chain().focus().deleteRange({ from: from - strip, to: from }).run();
            return true;
          }
        }

        // 列表内的 Tab 只调整列表层级，不退化为块级视觉缩进。
        if (isInTaskList()) {
          if (delta === 1) {
            editor.chain().focus().sinkListItem("taskItem").run();
          } else {
            editor.chain().focus().liftListItem("taskItem").run();
          }
          return true;
        }
        if (isInBulletOrOrdered()) {
          const changed = delta === 1
            ? editor.chain().focus().sinkListItem("listItem").run()
            : editor.chain().focus().liftListItem("listItem").run();
          if (changed) normalizeAdjacentLists(editor);
          return true;
        }

        if (handleFirstLineTab(editor, delta)) return true;

        // 正文无选区时：Tab 插入 4 个空格，Shift+Tab 删除（Issue #915）。
        // 有选区、或 Shift+Tab 没有可删的空格时，仍按块级视觉缩进处理。
        if (editor.isEditable) {
          const tabSpaces = delta === 1 ? insertTabSpaces : removeTabSpaces;
          if (tabSpaces(editor.state, editor.view.dispatch)) return true;
        }

        // 仅普通块级内容使用视觉缩进。
        return editor.chain().focus().changeIndent(delta).run();
      };

      // 列表项内 Enter：空项 lift 跳出，非空项 split 出新项。
      // 显式接管全部分支（不依赖 listItem 内置 keymap fallthrough），
      // 避免 tiptap 多 keymap plugin 顺序 / IndentExtension 全局属性
      // 干扰下出现「输入内容也被一次回车跳出列表」的诡异行为。
      const handleEnterInListItem = () => {
        const { state } = editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const $from = selection.$from;
        // 自下往上找最近的 listItem / taskItem
        for (let depth = $from.depth; depth > 0; depth--) {
          const node = $from.node(depth);
          const typeName = node.type.name;
          if (typeName !== "listItem" && typeName !== "taskItem") continue;
          // 判定「空 li」：单段落 + 无文本 + 段落内容尺寸为 0
          const isEmpty =
            node.childCount === 1 &&
            node.textContent === "" &&
            !!node.firstChild &&
            node.firstChild.content.size === 0;
          if (isEmpty) {
            return editor.chain().focus().liftListItem(typeName).run();
          }
          // 非空 li：显式 split，并强制 return true 阻止后续 keymap 再触发一次。
          return editor.chain().focus().splitListItem(typeName).run();
        }
        return false;
      };

      return {
        Backspace: () => {
          const { state } = editor;
          const { selection } = state;
          if (!selection.empty) return false;
          if (editor.isEditable && backspaceTabSpaces(state, editor.view.dispatch)) {
            return true;
          }
          const { $from } = selection;
          if ($from.parentOffset !== 0) return false;
          const parent = $from.parent;
          const parentType = parent.type.name;
          // 行首 Backspace：若有 indent > 0 则先减缩进
          const currentIndent = (parent.attrs as any).indent || 0;
          if (currentIndent > 0) {
            return (editor as any).chain().focus().changeIndent(-1).run();
          }
          // heading → paragraph
          if (parentType === "heading") {
            const paragraphType = state.schema.nodes.paragraph;
            if (!paragraphType) return false;
            const depth = $from.depth;
            const tr = state.tr.setBlockType($from.before(depth), $from.after(depth), paragraphType);
            editor.view.dispatch(tr.scrollIntoView());
            return true;
          }
          return false;
        },
        Tab: () => handleTab(1),
        "Shift-Tab": () => handleTab(-1),
        "Shift-Enter": () => handleEnterInCodeBlock(),
        Enter: () => handleEnterInCodeBlock() || handleEnterInListItem(),
        "Mod-s": () => {
          flushSaveRef.current?.();
          return true; // 返回 true 阻止浏览器默认的"保存网页"对话框
        },
      };
    },
  });
}


interface ToolbarButtonProps {
  onClick: () => void;
  isActive?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
  title?: string;
  compact?: boolean;
  className?: string;
}

function ToolbarButton({ onClick, isActive, disabled, children, title, compact, className }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      disabled={disabled}
      title={title}
      className={cn(
        // nowen-press：按下轻微缩放；onMouseDown 已 preventDefault，不影响编辑器选区。
        compact ? "shrink-0 p-1 rounded-md nowen-press" : "shrink-0 p-1.5 rounded-md nowen-press",
        isActive
          ? "bg-accent-primary/20 text-accent-primary"
          : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        disabled && "opacity-30 cursor-not-allowed",
        className,
      )}
    >
      {children}
    </button>
  );
}

function ToolbarDivider({ className }: { className?: string }) {
  return <div className={cn("h-5 w-px shrink-0 bg-app-border mx-1", className)} />;
}

interface EditorCustomFontItem {
  id: string;
  name: string;
}

let cachedEditorCustomFonts: EditorCustomFontItem[] = [];
let cachedEditorCustomFontsFetchedAt = 0;
let inflightEditorCustomFontsPromise: Promise<EditorCustomFontItem[]> | null = null;
const CUSTOM_FONTS_CACHE_TTL_MS = 60_000;

function ensureCustomFontFaceInjected(fontId: string): void {
  if (typeof document === "undefined" || !fontId) return;
  const styleId = `font-face-${fontId}`;
  if (document.getElementById(styleId)) return;
  const fontFaceName = `CustomFont-${fontId.slice(0, 8)}`;
  const style = document.createElement("style");
  style.id = styleId;
  style.textContent = `@font-face { font-family: '${fontFaceName}'; src: url('${api.getFontFileUrl(fontId)}'); font-display: swap; }`;
  document.head.appendChild(style);
}

async function loadEditorCustomFonts(force = false): Promise<EditorCustomFontItem[]> {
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
interface FontFamilyPopoverProps {
  editor: any;
  /** 仅用于气泡菜单，UI 更紧凑 */
  compact?: boolean;
}
function FontFamilyPopover({ editor, compact = false }: FontFamilyPopoverProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [customFonts, setCustomFonts] = useState<EditorCustomFontItem[]>(() => cachedEditorCustomFonts);
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const isEnglish = !(i18n.resolvedLanguage || i18n.language || "zh").toLowerCase().startsWith("zh");
  const currentFamily: string | null = editor.getAttributes("textStyle")?.fontFamily || null;
  const displayName = formatFontFamilyDisplayName(currentFamily, { isEnglish, customFonts });

  useEffect(() => {
    if (!open) return;
    let active = true;
    void loadEditorCustomFonts().then((fonts) => {
      if (active) setCustomFonts(fonts);
    });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    if (!open || !btnRef.current) return;
    const update = () => {
      const r = btnRef.current!.getBoundingClientRect();
      const POP_W = 224;
      const POP_EST_H = 300;
      let left = r.left;
      if (left + POP_W > window.innerWidth - 8) left = window.innerWidth - POP_W - 8;
      if (left < 8) left = 8;
      let top = r.bottom + 4;
      if (top + POP_EST_H > window.innerHeight - 8 && r.top > POP_EST_H + 12) {
        top = Math.max(8, r.top - POP_EST_H - 4);
      }
      setPos({ top, left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onInteract = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      if ((target as Element)?.closest?.("[data-popover]")) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onInteract, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onInteract, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const apply = (fontFamily: string) => {
    if (!fontFamily) return;
    editor.chain().focus().setFontFamily(fontFamily).run();
    setOpen(false);
  };

  const clear = () => {
    editor.chain().focus().unsetFontFamily().run();
    setOpen(false);
  };

  const defaultLabel = t("editorToolbar.defaultFont", { defaultValue: isEnglish ? "Default font" : "默认字体" });
  const fontLabel = t("editorToolbar.fontFamily", { defaultValue: isEnglish ? "Font" : "字体" });
  const normalizedCurrent = (currentFamily || "").trim().toLowerCase();

  return (
    <div ref={ref} className="relative" onMouseDown={(e) => e.preventDefault()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid={compact ? "bubble-font-family-btn" : "toolbar-font-family-btn"}
        title={displayName
          ? t("editorToolbar.fontFamilyValue", { value: displayName, defaultValue: `${fontLabel}: ${displayName}` })
          : fontLabel}
        className={cn(
          "rounded-md transition-colors flex items-center gap-0.5 text-xs font-medium",
          compact ? "px-1.5 py-1" : "px-2 py-1",
          currentFamily
            ? "bg-accent-primary/20 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        )}
      >
        <span
          className={cn("truncate", compact ? "max-w-[58px]" : "max-w-[78px]")}
          style={currentFamily ? { fontFamily: currentFamily } : undefined}
        >
          {displayName || fontLabel}
        </span>
        <ChevronDown size={10} className="opacity-60 shrink-0" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[100] w-56 max-h-72 overflow-y-auto p-1.5 rounded-lg shadow-lg bg-app-elevated border border-app-border"
          data-popover=""
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            onClick={clear}
            className={cn(
              "w-full px-2 py-1.5 rounded text-xs text-left flex items-center justify-between hover:bg-app-hover transition-colors",
              !currentFamily ? "bg-accent-primary/15 text-accent-primary font-medium" : "text-tx-secondary",
            )}
          >
            <span>{defaultLabel}</span>
            {!currentFamily && <Check size={13} className="shrink-0" />}
          </button>

          <div className="my-1 border-t border-app-border" />
          <div className="text-[11px] text-tx-tertiary px-2 pb-1">
            {t("editorToolbar.presets", { defaultValue: isEnglish ? "Presets" : "预设" })}
          </div>
          <div className="flex flex-col gap-0.5">
            {FONT_FAMILY_PRESETS.map((preset) => {
              const label = isEnglish ? preset.labelEn : preset.label;
              const isSelected = normalizedCurrent === preset.value.toLowerCase();
              return (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => apply(preset.value)}
                  className={cn(
                    "w-full px-2 py-1.5 rounded text-left text-[13px] flex items-center justify-between gap-2 hover:bg-app-hover transition-colors",
                    isSelected ? "bg-accent-primary/15 text-accent-primary font-medium" : "text-tx-primary",
                  )}
                >
                  <span className="truncate" style={{ fontFamily: preset.value }}>{label}</span>
                  {isSelected && <Check size={13} className="shrink-0" />}
                </button>
              );
            })}
          </div>

          {customFonts.length > 0 && (
            <>
              <div className="my-1 border-t border-app-border" />
              <div className="text-[11px] text-tx-tertiary px-2 pb-1">
                {t("editorToolbar.customFonts", { defaultValue: isEnglish ? "Uploaded fonts" : "已上传字体" })}
              </div>
              <div className="flex flex-col gap-0.5">
                {customFonts.map((font) => {
                  const familyValue = buildCustomFontFamilyValue(font.id);
                  const isSelected = normalizedCurrent === familyValue.toLowerCase();
                  return (
                    <button
                      key={font.id}
                      type="button"
                      onClick={() => {
                        ensureCustomFontFaceInjected(font.id);
                        apply(familyValue);
                      }}
                      className={cn(
                        "w-full px-2 py-1.5 rounded text-left text-[13px] flex items-center justify-between gap-2 hover:bg-app-hover transition-colors",
                        isSelected ? "bg-accent-primary/15 text-accent-primary font-medium" : "text-tx-primary",
                      )}
                    >
                      <span className="truncate" style={{ fontFamily: familyValue }}>{font.name}</span>
                      {isSelected && <Check size={13} className="shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * 字号选择器（轻量 Popover）
 * - 4 个预设档位 + 自定义 px 输入（8-96）
 * - "清除"：移除当前选区的 fontSize 属性
 * - 通过 onMouseDown preventDefault 防止编辑器 blur，保证 setMark 后选区还在
 */
interface FontSizePopoverProps {
  editor: any;
  iconSize?: number;
  /** 仅用于气泡菜单，UI 紧凑一些 */
  compact?: boolean;
}
function FontSizePopover({ editor, iconSize = 15, compact = false }: FontSizePopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const currentSize: string | null = editor.getAttributes("textStyle")?.fontSize || null;

  // 打开时基于按钮位置计算弹层坐标（fixed 定位，避免被工具栏 overflow-x-auto 裁切）
  useEffect(() => {
    if (!open || !btnRef.current) return;
    const update = () => {
      const r = btnRef.current!.getBoundingClientRect();
      const POP_W = 176; // w-44
      let left = r.left;
      if (left + POP_W > window.innerWidth - 8) left = window.innerWidth - POP_W - 8;
      if (left < 8) left = 8;
      setPos({ top: r.bottom + 4, left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  // 点击外部关闭（同时考虑按钮和弹层两个区域）
  useEffect(() => {
    if (!open) return;
    const onInteract = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (popRef.current?.contains(t)) return;
      if ((t as Element)?.closest?.('[data-popover]')) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onInteract, true);
    return () => document.removeEventListener("mousedown", onInteract, true);
  }, [open]);

  const apply = (size: string) => {
    if (!size) return;
    editor.chain().focus().setFontSize(size).run();
    setOpen(false);
  };
  const clear = () => {
    editor.chain().focus().unsetFontSize().run();
    setOpen(false);
  };
  const applyCustom = () => {
    const raw = custom.trim();
    if (!raw) return;
    // 用户只输了数字 → 默认 px
    const size = /^\d+(\.\d+)?$/.test(raw) ? `${raw}px` : raw;
    apply(size);
    setCustom("");
  };

  const btnSize = compact ? 14 : iconSize;
  return (
    <div ref={ref} className="relative" onMouseDown={(e) => e.preventDefault()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={currentSize ? t("editorToolbar.fontSizeValue", { value: currentSize }) : t("editorToolbar.fontSize")}
        className={cn(
          "p-1.5 rounded-md transition-colors flex items-center gap-0.5",
          currentSize
            ? "bg-accent-primary/20 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        )}
      >
        <Type size={btnSize} />
        <ChevronDown size={10} className="opacity-60" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[100] w-52 p-2 rounded-lg shadow-lg bg-app-elevated border border-app-border"
          data-popover=""
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="text-[11px] text-tx-tertiary px-1 pb-1">{t("editorToolbar.presets")}</div>
          <div className="grid grid-cols-2 gap-1">
            {FONT_SIZE_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => apply(p.value)}
                className={cn(
                  "px-2 py-1 rounded text-left hover:bg-app-hover flex items-baseline gap-1.5",
                  currentSize === p.value && "bg-accent-primary/15 text-accent-primary",
                )}
              >
                {/* 弹层内统一字号，避免 24px"超大"撑破布局；预览效果在编辑区呈现 */}
                <span className="text-[13px] font-medium leading-tight">{p.label}</span>
                <span className="text-[10px] text-tx-tertiary">{p.value}</span>
              </button>
            ))}
          </div>
          <div className="text-[11px] text-tx-tertiary px-1 pt-2 pb-1">{t("editorToolbar.custom")}</div>
          <div className="flex gap-1">
            <input
              type="text"
              inputMode="numeric"
              placeholder={t("editorToolbar.sizePlaceholder")}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyCustom();
                }
              }}
              // 阻止冒泡到弹层根 div 的 onMouseDown preventDefault，
              // 否则浏览器认为 mousedown 默认行为被取消，input 不会获得 focus，
              // 表现为"输入框打不进字"。
              onMouseDown={(e) => e.stopPropagation()}
              className="flex-1 px-2 py-1 text-xs rounded border border-app-border bg-app-surface focus:outline-none focus:ring-1 focus:ring-accent-primary"
            />
            <button
              type="button"
              onClick={applyCustom}
              className="px-2 py-1 text-xs rounded bg-accent-primary text-white hover:opacity-90"
            >
              <Check size={12} />
            </button>
          </div>
          <div className="border-t border-app-border my-2" />
          <button
            type="button"
            onClick={clear}
            className="w-full px-2 py-1 text-xs rounded text-tx-secondary hover:bg-app-hover flex items-center gap-1"
          >
            <Eraser size={12} />
            {t("editorToolbar.clearSize")}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}

const LINE_HEIGHT_ATTR_TYPES = ["paragraph", "heading", "listItem", "taskItem", "blockquote", "tableCell", "tableHeader"];

function getCurrentLineHeight(editor: any): string | null {
  for (const type of LINE_HEIGHT_ATTR_TYPES) {
    const value = editor.getAttributes(type)?.lineHeight;
    if (value) return value;
  }
  return null;
}

interface LineHeightPopoverProps {
  editor: any;
  iconSize?: number;
  compact?: boolean;
}
function LineHeightPopover({ editor, iconSize = 15, compact = false }: LineHeightPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const currentLineHeight = getCurrentLineHeight(editor);

  useEffect(() => {
    if (!open || !btnRef.current) return;
    const update = () => {
      const r = btnRef.current!.getBoundingClientRect();
      const POP_W = 180;
      let left = r.left;
      if (left + POP_W > window.innerWidth - 8) left = window.innerWidth - POP_W - 8;
      if (left < 8) left = 8;
      setPos({ top: r.bottom + 4, left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onInteract = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      if ((target as Element)?.closest?.('[data-popover]')) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onInteract, true);
    return () => document.removeEventListener("mousedown", onInteract, true);
  }, [open]);

  const apply = (value: string) => {
    editor.chain().focus().setLineHeight(value).run();
    setOpen(false);
  };
  const clear = () => {
    editor.chain().focus().unsetLineHeight().run();
    setOpen(false);
  };

  const btnSize = compact ? 14 : iconSize;
  const currentLabel = LINE_HEIGHT_PRESETS.find((preset) => preset.value === currentLineHeight)?.label;

  return (
    <div ref={ref} className="relative" onMouseDown={(e) => e.preventDefault()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        title={currentLineHeight ? t("editorToolbar.lineHeightValue", { value: currentLabel || currentLineHeight }) : t("editorToolbar.lineHeight")}
        className={cn(
          "p-1.5 rounded-md transition-colors flex items-center gap-0.5",
          currentLineHeight
            ? "bg-accent-primary/20 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        )}
      >
        <Rows3 size={btnSize} />
        <ChevronDown size={10} className="opacity-60" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[100] w-[180px] p-2 rounded-lg shadow-lg bg-app-elevated border border-app-border"
          data-popover=""
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="text-[11px] text-tx-tertiary px-1 pb-1">{t("editorToolbar.lineHeight")}</div>
          <div className="space-y-1">
            {LINE_HEIGHT_PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => apply(preset.value)}
                className={cn(
                  "w-full px-2 py-1.5 rounded text-left hover:bg-app-hover flex items-center justify-between gap-2",
                  currentLineHeight === preset.value && "bg-accent-primary/15 text-accent-primary",
                )}
              >
                <span className="text-[13px] font-medium leading-tight">{preset.label}</span>
                <span className="text-[10px] text-tx-tertiary">{Number(preset.value).toFixed(1)}</span>
              </button>
            ))}
          </div>
          <div className="border-t border-app-border my-2" />
          <button
            type="button"
            onClick={clear}
            className="w-full px-2 py-1 text-xs rounded text-tx-secondary hover:bg-app-hover flex items-center gap-1"
          >
            <Eraser size={12} />
            {t("editorToolbar.clearLineHeight")}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * 颜色 / 高亮选择器（双 Tab）
 * - 前景色：基于 TextStyle + Color 扩展（setColor / unsetColor）
 * - 背景色：基于 Highlight multicolor 扩展（setHighlight {color} / unsetHighlight）
 * - 12 色 swatch + <input type="color"> 自定义
 */
const LAST_TEXT_COLOR_STORAGE_KEY = "nowen_last_text_color_v1";
const LAST_HIGHLIGHT_COLOR_STORAGE_KEY = "nowen_last_highlight_color_v1";
const DEFAULT_SHORTCUT_TEXT_COLOR = "#ef4444";
const DEFAULT_SHORTCUT_HIGHLIGHT_COLOR = "#fef9c3";

function getLastShortcutColor(kind: "text" | "highlight"): string {
  const key = kind === "text" ? LAST_TEXT_COLOR_STORAGE_KEY : LAST_HIGHLIGHT_COLOR_STORAGE_KEY;
  const fallback = kind === "text" ? DEFAULT_SHORTCUT_TEXT_COLOR : DEFAULT_SHORTCUT_HIGHLIGHT_COLOR;
  try {
    const saved = localStorage.getItem(key)?.trim();
    return saved || fallback;
  } catch {
    return fallback;
  }
}

function rememberShortcutColor(kind: "text" | "highlight", color: string): void {
  const key = kind === "text" ? LAST_TEXT_COLOR_STORAGE_KEY : LAST_HIGHLIGHT_COLOR_STORAGE_KEY;
  try {
    localStorage.setItem(key, color);
  } catch {
    // localStorage 不可用时静默降级
  }
}

interface ColorPopoverProps {
  editor: Editor;
  iconSize?: number;
  compact?: boolean;
}
function ColorPopover({ editor, iconSize = 15, compact = false }: ColorPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"fg" | "bg">("fg");
  const ref = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const fgColor: string | null = editor.getAttributes("textStyle")?.color || null;
  const bgColor: string | null = editor.getAttributes("highlight")?.color || null;
  const isActive = !!fgColor || !!bgColor;

  // 打开时基于按钮位置计算弹层坐标（fixed 定位，绕过工具栏 overflow-x-auto 裁切）
  useEffect(() => {
    if (!open || !btnRef.current) return;
    const update = () => {
      const r = btnRef.current!.getBoundingClientRect();
      const POP_W = 224; // w-56
      let left = r.left;
      if (left + POP_W > window.innerWidth - 8) left = window.innerWidth - POP_W - 8;
      if (left < 8) left = 8;
      setPos({ top: r.bottom + 4, left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onInteract = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (popRef.current?.contains(t)) return;
      if ((t as Element)?.closest?.('[data-popover]')) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onInteract, true);
    return () => document.removeEventListener("mousedown", onInteract, true);
  }, [open]);

  const applyColor = (c: string) => {
    if (tab === "fg") {
      rememberShortcutColor("text", c);
      editor.chain().focus().setColor(c).run();
    } else {
      rememberShortcutColor("highlight", c);
      editor.chain().focus().setHighlight({ color: c }).run();
    }
  };
  const clearColor = () => {
    if (tab === "fg") editor.chain().focus().unsetColor().run();
    else editor.chain().focus().unsetHighlight().run();
  };

  const swatches = tab === "fg" ? COLOR_PRESETS : HIGHLIGHT_PRESETS;
  const current = tab === "fg" ? fgColor : bgColor;
  const btnSize = compact ? 14 : iconSize;

  return (
    <div ref={ref} className="relative" onMouseDown={(e) => e.preventDefault()}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={isActive ? t("editorToolbar.colorValue", { value: `${fgColor || ""} ${bgColor ? t("editorToolbar.bgColorValue", { value: bgColor }) : ""}`.trim() }) : t("editorToolbar.color")}
        className={cn(
          "p-1.5 rounded-md transition-colors flex items-center gap-0.5",
          isActive
            ? "bg-accent-primary/20 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        )}
      >
        <span className="relative inline-flex items-center">
          <Palette size={btnSize} />
          {/* 当前色提示横条 */}
          <span
            className="absolute -bottom-0.5 left-0 right-0 h-0.5 rounded-full"
            style={{ background: fgColor || "transparent" }}
          />
        </span>
        <ChevronDown size={10} className="opacity-60" />
      </button>
      {open && createPortal(
        <div
          ref={popRef}
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          className="z-[100] w-56 p-2 rounded-lg shadow-lg bg-app-elevated border border-app-border"
          data-popover=""
          onMouseDown={(e) => e.preventDefault()}
        >
          {/* Tab */}
          <div className="flex gap-1 mb-2 p-0.5 rounded bg-app-surface">
            <button
              type="button"
              onClick={() => setTab("fg")}
              title={formatShortcutForCommand("text-color") ? `${t("editorToolbar.textColor")} (${formatShortcutForCommand("text-color")})` : t("editorToolbar.textColor")}
              className={cn(
                "flex-1 px-2 py-1 text-xs rounded transition-colors",
                tab === "fg" ? "bg-app-elevated shadow-sm" : "text-tx-tertiary hover:text-tx-primary",
              )}
            >
              {t("editorToolbar.textColor")}
            </button>
            <button
              type="button"
              onClick={() => setTab("bg")}
              title={formatShortcutForCommand("highlight") ? `${t("editorToolbar.background")} (${formatShortcutForCommand("highlight")})` : t("editorToolbar.background")}
              className={cn(
                "flex-1 px-2 py-1 text-xs rounded transition-colors",
                tab === "bg" ? "bg-app-elevated shadow-sm" : "text-tx-tertiary hover:text-tx-primary",
              )}
            >
              {t("editorToolbar.background")}
            </button>
          </div>
          {/* Swatches */}
          <div className="grid grid-cols-6 gap-1.5">
            {swatches.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => applyColor(c)}
                title={c}
                className={cn(
                  "w-7 h-7 rounded border transition-transform hover:scale-110",
                  current?.toLowerCase() === c.toLowerCase()
                    ? "border-accent-primary ring-2 ring-accent-primary/40"
                    : "border-app-border",
                )}
                style={{ background: c }}
              />
            ))}
          </div>
          {/* 自定义颜色 */}
          <div className="flex items-center gap-2 mt-2">
            <button
              type="button"
              onClick={() => { const el = document.querySelector<HTMLInputElement>('input[type="color"]'); el?.click(); }}
              className="flex items-center gap-1.5 px-2 py-1 text-xs rounded border border-app-border hover:bg-app-hover"
            >
              <input
                type="color"
                value={current || (tab === "fg" ? "#ef4444" : "#fef9c3")}
                onChange={(e) => applyColor(e.target.value)}
                className="sr-only"
              />
              <Palette size={12} className="text-tx-secondary" />
            </button>
            <button
              type="button"
              onClick={clearColor}
              className="ml-auto px-2 py-1 text-xs rounded text-tx-secondary hover:bg-app-hover flex items-center gap-1"
            >
              <Eraser size={12} />
              {t("editorToolbar.clear")}
            </button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * TiptapEditor props 契约：完全继承 NoteEditorProps，保证和 MarkdownEditor 100% 对齐。
 * 若需要 Tiptap 独有的 prop，请在此处 extends 扩展，而非另起炉灶。
 */
type TiptapEditorProps = NoteEditorProps & {
  /** Published/read-only embedding: render document content without editor chrome. */
  presentationMode?: boolean;
  /** M7 章节编辑器：隐藏只应出现一次的标签栏。 */
  windowedSection?: boolean;
  /** M7 窗口化布局：正文不创建独立滚动区，统一由章节父容器滚动。 */
  useParentScrollContainer?: boolean;
};

type EditorImageTarget = {
  imagePos: number;
  originalSrc: string;
  filename: string;
  rotation: ImageRotation;
  flipX: boolean;
};

type ImageViewerState = {
  noteId: string;
  document: ProseMirrorNode;
  images: FullscreenImageItem[];
  targets: Array<EditorImageTarget | null>;
  initialIndex: number;
};

function resolveEditorImageTargetPosition(
  editor: Editor,
  target: Pick<EditorImageTarget, "imagePos" | "originalSrc">,
): number | null {
  const preferred = editor.state.doc.nodeAt(target.imagePos);
  if (
    isImageReplaceTargetNode(preferred)
    && String(preferred.attrs.src || "") === target.originalSrc
  ) return target.imagePos;

  const matches: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "image" && String(node.attrs.src || "") === target.originalSrc) {
      matches.push(pos);
    }
  });
  return matches.length === 1 ? matches[0] : null;
}

function extractHeadings(editor: any): NoteEditorHeading[] {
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

function getEditorPlainText(editor: any): string {
  try {
    return serializeProseMirrorPlainText(editor.state.doc.content);
  } catch {
    return editor.getText();
  }
}

function getEditorPlainTextForSave(
  editor: any,
  cache: { doc: object; result: TiptapAnalysisResult } | null,
): string {
  if (cache && cache.doc === editor.state.doc) return cache.result.plainText;
  return getEditorPlainText(editor);
}

type WordStats = { chars: number; charsNoSpace: number; words: number };
type WordStatsHandle = { update: (stats: WordStats) => void };

const WordStatsDisplay = React.memo(forwardRef<WordStatsHandle, {
  wordsLabel: string;
  charsLabel: string;
}>(function WordStatsDisplay({ wordsLabel, charsLabel }, ref) {
  const [stats, setStats] = useState<WordStats>({ chars: 0, charsNoSpace: 0, words: 0 });
  useImperativeHandle(ref, () => ({ update: setStats }), []);
  return (
    <>
      <span>{stats.words}{wordsLabel}</span>
      <span className="max-md:hidden">·</span>
      <span>{stats.charsNoSpace}{charsLabel}</span>
    </>
  );
}));

const TiptapEditor = forwardRef<NoteEditorHandle, TiptapEditorProps>(function TiptapEditor(
  { note, onUpdate, onTagsChange, onHeadingsChange, onEditorReady, onOpenNote, editable = true, isGuest = false, presentationMode = false, windowedSection = false, useParentScrollContainer = false, searchQuery },
  ref,
) {
  const scrollLayout = resolveTiptapEditorScrollLayout(
    useParentScrollContainer,
    !presentationMode,
  );
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const pendingSave = useRef<{ timer?: NodeJS.Timeout; run: () => void } | null>(null);
  const derivedTimer = useRef<NodeJS.Timeout | null>(null);
  const analysisControllerRef = useRef<TiptapAnalysisController | null>(null);
  const analysisRequestRef = useRef<{ requestId: number; noteId: string; doc: object } | null>(null);
  const analysisCacheRef = useRef<{ doc: object; result: TiptapAnalysisResult } | null>(null);
  const editorRevisionGuardRef = useRef(new EditorRevisionGuard());
  const ownContentRef = useRef(new EditorOwnContent());
  const pendingSaveAckRef = useRef<TiptapSaveAckToken | null>(null);
  const isTitleComposingRef = useRef(false);
  const lastEmittedTitleRef = useRef(note.title);
  const wordStatsDisplayRef = useRef<WordStatsHandle>(null);
  const [activeListType, setActiveListType] = useState<ActiveListType>(null);
  const activeListTypeRef = useRef<ActiveListType>(null);
  const [formatPainterArmed, setFormatPainterArmed] = useState(false);
  const formatPainterRef = useRef<CapturedTextFormat | null>(null);
  const formatPainterSourceRef = useRef<{ from: number; to: number; noteId: string } | null>(null);
  const formatPainterApplyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const formatPainterPointerSelectingRef = useRef(false);
  const applyingFormatPainterRef = useRef(false);
  const syncActiveListType = useCallback((currentEditor: Editor | null) => {
    const next = getActiveListType(currentEditor);
    if (activeListTypeRef.current === next) return;
    activeListTypeRef.current = next;
    // Tiptap fires create/transaction callbacks synchronously, including while
    // React is committing editor NodeViews. Defer React state updates until the
    // current commit finishes; only publish the newest selection and never update
    // a destroyed editor's toolbar.
    queueMicrotask(() => {
      if (currentEditor?.isDestroyed || activeListTypeRef.current !== next) return;
      setActiveListType(next);
    });
  }, []);
  const [showAI, setShowAI] = useState(false);
  const [aiSelectedText, setAiSelectedText] = useState("");
  const [aiPosition, setAiPosition] = useState<{ top: number; left: number } | undefined>();
  const aiAvailable = useAIConnectionAvailable();
  useEffect(() => {
    if (!aiAvailable) setShowAI(false);
  }, [aiAvailable]);
  // 助手打开时记下选区：结果回来后只往这段原文写入，笔记或原文变了就拒绝（见 useAIAssistantAnchor）。
  const { capture: captureAIAnchor, apply: applyAIAnchor } = useAIAssistantAnchor(showAI, note.id);
  // 附件详情：内联可预览附件进入右侧抽屉；桌面本地办公附件优先交给系统程序打开。
  // 采用 attachmentId 走 api.files.get 拿完整详情（包含外链分享 / 重命名 / 引用列表），
  // 与文件管理抽屉体验一致。
  const [attachmentPreview, setAttachmentPreview] = useState<
    { id: string; isDocx: boolean } | null
  >(null);
  const [attachmentLibraryOpen, setAttachmentLibraryOpen] = useState(false);
  const attachmentLibraryAnchorRef = useRef<AsyncInsertAnchor | null>(null);
  const [imageViewer, setImageViewer] = useState<ImageViewerState | null>(null);
  // 编辑器是否聚焦 —— 用来控制移动端浮动工具栏是否显示
  // （未聚焦时键盘其实已经收起，这里是双重保险：避免聚焦到标题栏时误显示）

  // 移动端软键盘是否弹起；用于在原生 + 键盘弹起时隐藏顶部工具栏（走底部浮动工具栏）

  const { t, i18n } = useTranslation();
  const { prefs: userPrefs } = useUserPreferences();
  const { prefs: editorExperience } = useEditorExperiencePrefs();
  const showToolbarGroup = (group: ToolbarGroupId) => !editorExperience.hiddenToolbarGroups.includes(group);
  const isMenuGroupHidden = (group: SelectionMenuGroupId) => editorExperience.hiddenSelectionMenuGroups.includes(group);
  const [contextMenu, setContextMenu] = useState<RichTextContextMenuState>({
    open: false,
    top: 0,
    left: 0,
    blockPos: 0,
  });
  const remoteImagePasteModeRef = useRef(userPrefs.remoteImagePasteMode);
  remoteImagePasteModeRef.current = userPrefs.remoteImagePasteMode;

  // ---------- 选区气泡菜单（划词弹出） ----------
  // 手动实现，不依赖 Tiptap 内置 BubbleMenu（v3 下有 overflow-auto 裁剪问题）
  const [selectedTextAction, setSelectedTextAction] = useState<TextAction | null>(null);
  const [bubble, setBubble] = useState<{ open: boolean; top: number; left: number }>({
    open: false, top: 0, left: 0,
  });
  // 图片选中时的统一操作气泡
  const [imageBubble, setImageBubble] = useState<{ open: boolean; top: number; left: number }>({
    open: false, top: 0, left: 0,
  });
  const [imageSizeMenuOpen, setImageSizeMenuOpen] = useState(false);
  const [replacingImage, setReplacingImage] = useState(false);
  const [localizingSelectedImage, setLocalizingSelectedImage] = useState(false);
  const [imageEditDialog, setImageEditDialog] = useState<{
    open: boolean;
    src: string;
    originalSrc: string;
    filename: string;
    imagePos: number;
    initialRotation: ImageRotation;
    initialFlipX: boolean;
  } | null>(null);
  // 光标在表格内时的表格操作气泡（合并/拆分/增删行列等）
  // 与文本/图片气泡互斥：选中图片或选中非空文本时不显示表格气泡
  const [tableBubble, setTableBubble] = useState<{ open: boolean; top: number; left: number; cellText: string }>({
    open: false, top: 0, left: 0, cellText: "",
  });
  // MOBILE-TABLE-EDITING-UX-01: 移动端底部 Sheet 二级菜单
  const [tableSheet, setTableSheet] = useState<"row" | "col" | "more" | null>(null);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false
  );
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener("change", handler);
    setIsMobile(mq.matches);
    return () => mq.removeEventListener("change", handler);
  }, []);
  const { visible: keyboardVisible } = useKeyboardVisible();
  const { active: mobileLiteActive } = useMobileLiteMode();
  const compactMobileEditing = isMobile && editable && keyboardVisible;
  const [mobileToolbarExpanded, setMobileToolbarExpanded] = useState(false);
  useEffect(() => {
    setMobileToolbarExpanded(false);
  }, [keyboardVisible, isMobile, note.id, editable]);
  useEffect(() => {
    if (!imageBubble.open) setImageSizeMenuOpen(false);
  }, [imageBubble.open]);
  // 调整表格尺寸对话框：按行列差值调用 addRow/deleteRow + addColumn/deleteColumn
  // initialRows/Cols 是打开对话框时的当前表格尺寸
  const [resizeDialog, setResizeDialog] = useState<{ open: boolean; rows: number; cols: number }>({
    open: false, rows: 3, cols: 3,
  });
  // 光标停在链接内（且无选区）时浮出的链接气泡：打开 / 编辑 / 取消链接
  // 与 bubble（文本选区格式化）互斥——选区有内容时优先显示文本气泡。
  // 链接气泡：附件链接（href 形如 /api/attachments/<id>）需要单独的下载交互，
  // 因此把 filename 一并存进来——下载时给浏览器一个友好的文件名，否则会用
  // URL 末尾的 uuid 当文件名。filename 取自 <a download="..."> DOM 属性。
  // source 区分气泡触发来源：
  //   - "caret"：光标停在链接里（selectionUpdate 触发），跟随光标，blur 时关
  //   - "hover"：鼠标悬停在链接上（mouseover 触发），不依赖 focus，鼠标离开 + 延迟才关
  // 区分的目的是让两条触发链路互不干扰：hover 离开不能关掉光标停留的气泡，
  // 反之 blur 不能关掉鼠标正在 hover 的气泡。
  // from/to ：该 link mark 在文档里的起止位置。动作按钮（取消链接/编辑链接）
  // 点击时先 setTextSelection({from,to}) 才能让 extendMarkRange("link") 生效——
  // 否则 hover 触发时光标可能不在链接里，unsetLink 会静默失败。
  const [linkBubble, setLinkBubble] = useState<{
    open: boolean; top: number; left: number; href: string; filename: string;
    source: "caret" | "hover"; from: number; to: number;
  }>({
    open: false, top: 0, left: 0, href: "", filename: "", source: "caret", from: 0, to: 0,
  });
  // hover 关闭延迟定时器：用户从链接移到气泡上时给一个缓冲，避免穿过空隙时闪烁
  const linkHoverCloseTimer = useRef<NodeJS.Timeout | null>(null);

  const showAttachmentDetail = useCallback((detail: FileDetail) => {
    setLinkBubble((current) => (current.open ? { ...current, open: false } : current));
    setAttachmentPreview({
      id: detail.id,
      isDocx: detectAttachmentPreviewKind(detail.mimeType, detail.filename) === "docx",
    });
  }, []);

  const loadAndShowAttachmentDetail = useCallback(async (attachmentId: string) => {
    try {
      showAttachmentDetail(await api.files.get(attachmentId));
    } catch (error: any) {
      toast.error(error?.message || "附件详情加载失败");
    }
  }, [showAttachmentDetail]);

  const openAttachmentPrimaryAction = useCallback(async (attachmentId: string) => {
    setLinkBubble((current) => (current.open ? { ...current, open: false } : current));
    let detail: FileDetail;
    try {
      detail = await api.files.get(attachmentId);
    } catch (error: any) {
      toast.error(error?.message || "附件信息加载失败");
      return;
    }

    if (decideAttachmentPrimaryAction(detail.mimeType, detail.filename) !== "desktop-default") {
      showAttachmentDetail(detail);
      return;
    }

    let result;
    try {
      result = await openDesktopAttachmentWithSystem(attachmentId);
    } catch (error: any) {
      showAttachmentDetail(detail);
      toast.error(`无法调用系统默认程序，已打开附件详情：${error?.message || "桌面桥接调用失败"}`);
      return;
    }
    if (result.ok) {
      toast.success("已使用系统默认程序打开附件");
      return;
    }

    showAttachmentDetail(detail);
    if (["NOT_DESKTOP", "NOT_FULL_MODE", "STORAGE_NOT_LOCAL"].includes(result.error || "")) return;
    const message = result.error === "ATTACHMENT_FILE_NOT_FOUND"
      ? "本地附件文件不存在，已打开详情，可尝试下载或检查存储配置"
      : result.error === "PATH_OUTSIDE_ATTACHMENTS_ROOT" || result.error === "INVALID_ATTACHMENT_PATH"
        ? "附件路径安全校验失败，已阻止打开并显示附件详情"
        : result.error === "OPEN_FAILED"
          ? `系统默认程序打开失败：${result.message || "请检查文件关联"}`
          : `无法使用系统默认程序打开附件：${result.message || result.error || "未知错误"}`;
    toast.error(message);
  }, [showAttachmentDetail]);

  // 笔记引用搜索菜单状态（[[ / 【【 / ![[ 触发）
  const [noteLinkMenu, setNoteLinkMenu] = useState<{
    open: boolean;
    position: { top: number; left: number };
    query: string;
    triggerFrom: number; // [[ 或 ![[ 的起始位置，用于替换
    embed: boolean;
  }>({
    open: false,
    position: { top: 0, left: 0 },
    query: "",
    triggerFrom: 0,
    embed: false,
  });

  // BLOCK-LINKS-JUMP-01: 块级引用跳转状态
  const [pendingBlockJump, setPendingBlockJump] = useState<{
    targetNoteId: string;
    blockId: string;
    timestamp: number;
  } | null>(null);
  useEffect(() => {
    const apply = () => {
      const request = consumeBlockNavigation(note.id);
      if (request) setPendingBlockJump({ targetNoteId: request.noteId, blockId: request.blockId, timestamp: request.createdAt });
    };
    apply();
    return subscribeBlockNavigation((request) => {
      if (request.noteId === note.id) setPendingBlockJump({ targetNoteId: request.noteId, blockId: request.blockId, timestamp: request.createdAt });
    });
  }, [note.id]);

  // 斜杠命令事件处理器（稳定引用）
  const slashHandlers = useRef(createSlashEventHandlers());
  const slashExtension = useRef(
    createSlashExtension(
      slashHandlers.current.onActivate,
      slashHandlers.current.onDeactivate,
      slashHandlers.current.onQueryChange,
    )
  );

  // Markdown 粘贴提示 toast
  // "confirm" 变体：检测到 MD 语法后询问用户是否转换，携带 action 按钮回调
  type PasteToastState =
    | { type: "converting" | "success" | "error"; message: string }
    | { type: "confirm"; message: string; actionLabel: string; onAction: () => void };
  const [pasteToast, setPasteToast] = useState<PasteToastState | null>(null);
  const pasteToastTimer = useRef<NodeJS.Timeout | null>(null);

  const showPasteToast = useCallback((type: "converting" | "success" | "error", message: string, duration = 2500) => {
    if (pasteToastTimer.current) clearTimeout(pasteToastTimer.current);
    setPasteToast({ type, message });
    if (type !== "converting") {
      pasteToastTimer.current = setTimeout(() => setPasteToast(null), duration);
    }
  }, []);

  // confirm 变体专用：8 秒自动消失，点按钮或 × 立即关闭
  const showPasteConfirmToast = useCallback(
    (message: string, actionLabel: string, onAction: () => void, duration = 8000) => {
      if (pasteToastTimer.current) clearTimeout(pasteToastTimer.current);
      setPasteToast({ type: "confirm", message, actionLabel, onAction });
      pasteToastTimer.current = setTimeout(() => setPasteToast(null), duration);
    },
    []
  );

  const dismissPasteToast = useCallback(() => {
    if (pasteToastTimer.current) clearTimeout(pasteToastTimer.current);
    setPasteToast(null);
  }, []);
  useEffect(() => dismissPasteToast(), [note.id, dismissPasteToast]);

  const editorScrollRef = useRef<HTMLDivElement | null>(null);
  const outlineToolbarRef = useRef<HTMLDivElement | null>(null);
  const outlineScrollRequestRef = useRef(0);
  // 防止 setContent 触发 onUpdate 导致无限循环
  const isSettingContent = useRef(false);
  // 保持最新的 note ref，避免闭包引用过期
  const noteRef = useRef(note);
  noteRef.current = note;
  useEffect(() => listenMediaUploadLifecycle((detail) => {
    if (detail.mediaType !== "video" || detail.noteId !== noteRef.current.id || !detail.result) return;
    if (detail.phase === "success") {
      if (detail.queued) toast.info("视频已插入，等待离线同步");
      else toast.success(t("tiptap.videoUploaded") || "Video uploaded");
    } else if (detail.phase === "error") {
      toast.error(detail.error || t("tiptap.videoUploadFailed") || "Video upload failed");
    }
  }), [t]);
  const pasteNoteScopeRef = useRef({ id: note.id, revision: 0 });
  if (pasteNoteScopeRef.current.id !== note.id) {
    pasteNoteScopeRef.current = { id: note.id, revision: pasteNoteScopeRef.current.revision + 1 };
  }
  // 保持最新的 onUpdate ref
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  const onHeadingsChangeRef = useRef(onHeadingsChange);
  onHeadingsChangeRef.current = onHeadingsChange;

  // 立即保存（Ctrl/Cmd+S 使用）：清掉 debounce 并立刻调用 onUpdate
  const flushSaveRef = useRef<() => void>(() => {});

  // 稳定的键盘扩展引用（Tab/Shift-Tab/Mod-s）
  const keyboardExtension = useRef(createKeyboardExtension(flushSaveRef));
  // Native file/image pickers blur the editor. Keep insertion anchors outside the DOM
  // selection and map them through every document transaction until upload completes.
  const asyncInsertAnchorsRef = useRef(new Set<AsyncInsertAnchor>());
  const mediaPickerAnchorRef = useRef<AsyncInsertAnchor | null>(null);
  const mediaInsertQueueRef = useRef<Promise<void>>(Promise.resolve());
  const enqueueMediaInsert = useCallback((task: () => Promise<void>) => {
    const next = mediaInsertQueueRef.current.then(task, task);
    mediaInsertQueueRef.current = next.catch(() => {});
    return next;
  }, []);

  const computeStats = useCallback((text: string) => {
    const chars = text.length;
    const charsNoSpace = text.replace(/\s/g, "").length;
    // 中文按字计数 + 英文按空格分词
    const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) || []).length;
    const nonCjk = text.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, " ").trim();
    const enWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
    return { chars, charsNoSpace, words: cjk + enWords };
  }, []);

  const queueTiptapAnalysis = useCallback((currentEditor: Editor): boolean => {
    const controller = analysisControllerRef.current;
    if (!controller || currentEditor.isDestroyed) return false;
    const doc = currentEditor.state.doc;
    const requestId = controller.analyze(currentEditor.getJSON() as TiptapJsonNode);
    analysisRequestRef.current = { requestId, noteId: noteRef.current.id, doc };
    return true;
  }, []);

  // `content` is only consumed when useEditor creates a new editor. Live content
  // changes are handled by the guarded note-sync effect below, so an ACK for the
  // same note must not repeat JSON parsing and schema repair during React render.
  const initialEditorContentRef = useRef<{ noteId: string; content: Content } | null>(null);
  if (initialEditorContentRef.current?.noteId !== note.id) {
    const startedAt = isPhaseAPerfEnabled() ? performance.now() : 0;
    initialEditorContentRef.current = { noteId: note.id, content: parseContent(note.content) };
    if (startedAt) {
      recordPhaseAPerfEvent({
        type: "tiptap-parse-content",
        durationMs: performance.now() - startedAt,
        detail: { noteId: note.id, contentLength: note.content.length },
      });
    }
  }
  const initialEditorContent = initialEditorContentRef.current.content;

  const editor: Editor | null = useEditor({
    // ReactNodeViewRenderer creates React roots for images, code blocks and other rich nodes.
    // Creating the ProseMirror view during React render can trigger Tiptap's flushSync
    // warning. Initialize it after mount; EditorContent and all editor effects tolerate
    // the initial null editor, while note text/loading stays independent of this work.
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: [
      AiProvenanceMark,
      keyboardExtension.current,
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

      slashExtension.current,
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
    ],
    content: initialEditorContent,
    editable,
    editorProps: {
      attributes: {
        class: "prose prose-sm max-w-none focus:outline-none min-h-[300px] px-1",
        spellcheck: "false",
      },
      clipboardTextSerializer: (slice) => serializeProseMirrorPlainText(slice.content),
      // 拦截 mailto: / tel: / sms: 链接的默认点击行为：
      //   - 编辑态：虽然 Link 扩展已配置 openOnClick:false，但浏览器对
      //     <a href="mailto:..."> 的原生点击仍可能被某些系统/浏览器拦截处理；
      //     这里额外以 DOM 事件兜底，防止误触唤起邮件客户端。
      //   - 只读态：extension-link 的 clickHandler 在 view.editable=false 时
      //     直接 return false 放行浏览器默认行为，因此更需要在这里拦住。
      // 其他协议（http/https、相对路径等）不处理，保持默认。
      handleDOMEvents: {
        compositionend: () => {
          // ProseMirror 在 DOM 事件处理后才结束组合。若还有最终输入事务，
          // 它会取消本次补存并按最新正文重新计时。
          const pending = pendingSave.current;
          if (pending && pending.timer === undefined) {
            pending.timer = setTimeout(pending.run, 0);
          }
          return false;
        },
        click: (_view, event) => {
          const target = event.target as HTMLElement | null;
          const anchor = target?.closest?.("a") as HTMLAnchorElement | null;
          if (!anchor) return false;
          const href = anchor.getAttribute("href") || "";
          // 编辑器里所有 📎 附件链接 href 形如：/api/attachments/<uuid>
          // 这里用 href 前缀做识别（而不是 data-attachment 自定义属性）——原因：
          //   StarterKit 默认 Link mark 只保留 href / target / rel / class，
          //   data-attachment / data-size / download 等自定义属性会在 parse/serialize
          //   阶段被丢弃，因此只能依赖 href 模式。
          // 命中后阻止浏览器默认下载，交给统一附件策略决定预览、系统程序打开或详情 fallback。
          const attachmentMatch = /^\/api\/attachments\/[0-9a-fA-F-]{36}/.test(href);
          if (attachmentMatch) {
            // 从 /api/attachments/<uuid> 中抠 id；regex 已在 attachmentMatch 处验过。
            const idMatch = href.match(/\/api\/attachments\/([0-9a-fA-F-]{36})/);
            const attachmentId = idMatch ? idMatch[1] : "";
            if (!attachmentId) {
              return false;
            }
            event.preventDefault();
            void openAttachmentPrimaryAction(attachmentId);
            return true;
          }
          if (/^(mailto:|tel:|sms:)/i.test(href)) {
            event.preventDefault();
            const plain = href.replace(/^(mailto:|tel:|sms:)/i, "").split("?")[0];
            const label = /^mailto:/i.test(href)
              ? "邮箱"
              : /^tel:/i.test(href)
              ? "电话"
              : "号码";
            try {
              if (navigator.clipboard && window.isSecureContext) {
                navigator.clipboard.writeText(plain).then(
                  () => toast.success(`已复制${label}：${plain}`),
                  () => toast.info(`${label}：${plain}`),
                );
              } else {
                toast.info(`${label}：${plain}`);
              }
            } catch {
              toast.info(`${label}：${plain}`);
            }
            return true;
          }
          // 笔记引用链接：note:NOTE_ID 或 note:NOTE_ID#blk:BLOCK_ID 格式
          if (href.startsWith("note:")) {
            event.preventDefault();
            const noteRef = href.slice(5);
            const [noteId, blockIdPart] = noteRef.split("#");
            const blockId = blockIdPart?.startsWith("blk:") ? blockIdPart.slice(4) : null;

            if (noteId && onOpenNote) {
              onOpenNote(noteId);

              // 如果有 blockId，保存 pendingBlockJump 状态
              if (blockId) {
                setPendingBlockJump({
                  targetNoteId: noteId,
                  blockId,
                  timestamp: Date.now(),
                });
              }
            }
            return true;
          }
          return false;
        },
      },

      handlePaste: (view, event) => {
        // 始终阻止浏览器默认粘贴行为，防止页面跳转到空白页
        event.preventDefault();
        // --- [DIAG] 入口全局探针：确认路径和各通道数据 ---
        try {
          const cd = event.clipboardData;
          const probeHtml = cd?.getData("text/html") || "";
          const probeText = cd?.getData("text/plain") || "";
          const probeRtf = cd?.getData("text/rtf") || "";
          const itemList = cd ? Array.from(cd.items).map((it) => it.kind + "/" + it.type) : [];
          const fileList = cd ? Array.from(cd.files).map((f) => f.name + "/" + f.type + "/" + f.size) : [];
          console.log("[paste-diag] ENTRY",
            " text.len=", probeText.length,
            " html.len=", probeHtml.length,
            " rtf.len=", probeRtf.length,
            " pngblip=", (probeRtf.match(/\\pngblip/g) || []).length,
            " items=", itemList,
            " files=", fileList);
        } catch {}
        try {
          // 1) 处理剪贴板中的图片文件（如截图粘贴）
          //    走 /api/attachments 上传接口：写磁盘 + 落 attachments 行，
          //    编辑器插入的 <img> 引用服务端 URL，避免内联 base64 把文档体积撑大。
          //
          //    ⚠️ 关键：Word / 腾讯文档 等富文本源全选复制时，clipboardData 里
          //    同时存在 text/html（内联 base64 的多张 <img>）和 image/png（通常
          //    只是首张图或缩略合成图）。若直接遍历 items 看到 image/* 就 return，
          //    会"只上传一张图 + 丢掉 HTML 里其余所有图 + 丢掉正文文字"。
          //    因此：当剪贴板同时带有含 <img> 的 HTML 时，让 HTML 分支接管；
          //    只有纯截图场景（HTML 为空 / HTML 不含图）才走上传。
          const items = event.clipboardData?.items;
          const htmlForProbe = event.clipboardData?.getData("text/html") || "";
          const htmlHasImg = htmlForProbe.length > 0 && /<img\b/i.test(htmlForProbe);
          if (items && !htmlHasImg) {
            for (let i = 0; i < items.length; i++) {
              if (items[i].type.startsWith("image/")) {
                console.log("[paste-diag] PATH=items image/* (will upload as screenshot)");
                const file = items[i].getAsFile();
                if (file) {
                  const currentNote = noteRef.current;
                  const targetNoteId = currentNote?.id;
                  const pasteImageAnchor = captureAsyncInsertAnchor(view);
                  asyncInsertAnchorsRef.current.add(pasteImageAnchor);
                  const insertAtSrc = (src: string) => {
                    if (view.isDestroyed || (targetNoteId && noteRef.current?.id !== targetNoteId)) return;
                    if (!restoreAsyncInsertAnchor(view, pasteImageAnchor)) return;
                    const { state: editorState, dispatch } = view;
                    const node = editorState.schema.nodes.image?.create({ src });
                    if (node) {
                      const tr = editorState.tr.replaceSelectionWith(node);
                      dispatch(tr);
                      advanceAsyncInsertAnchor(view, pasteImageAnchor);
                    }
                  };
                  const insertFallbackBase64 = () => new Promise<void>((resolve) => {
                    const reader = new FileReader();
                    reader.onload = (e) => {
                      const src = e.target?.result as string;
                      if (src) insertAtSrc(src);
                      resolve();
                    };
                    reader.onerror = () => resolve();
                    reader.readAsDataURL(file);
                  });
                  void enqueueMediaInsert(async () => {
                    try {
                      if (targetNoteId) {
                        showPasteToast("converting", t("tiptap.imageUploading"));
                        try {
                          await uploadAndInsertImage(
                            file,
                            file.name || "image.png",
                            targetNoteId,
                            (url) => {
                              insertAtSrc(url);
                              showPasteToast("success", t("tiptap.imageUploadSuccess"));
                            },
                            "paste",
                          );
                        } catch (err) {
                          console.error("Image upload failed, falling back to base64:", err);
                          showPasteToast("error", t("tiptap.imageUploadFailed"));
                          await insertFallbackBase64();
                        }
                      } else {
                        await insertFallbackBase64();
                      }
                    } finally {
                      releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, pasteImageAnchor);
                    }
                  });
                }
                return true;
              }
            }
          }

          // 1b) 非图片文件粘贴（剪贴板里来自资源管理器的复制）：当作附件上传
          //     用 clipboardData.files 比 items 更直观；它已剔除 string 类型项。
          const pastedFiles = Array.from(event.clipboardData?.files || []);
          if (pastedFiles.length > 0) {
            console.log("[paste-diag] PATH=files (attachments upload)");
            const currentNote = noteRef.current;
            if (currentNote?.id) {
              const targetNoteId = currentNote.id;
              const pasteFilesAnchor = captureAsyncInsertAnchor(view);
              asyncInsertAnchorsRef.current.add(pasteFilesAnchor);
              showPasteToast("converting", t("tiptap.attachmentUploading"));
              const insertAttachmentToView = (filename: string, url: string, size: number) => {
                if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
                if (!restoreAsyncInsertAnchor(view, pasteFilesAnchor)) return;
                const html = buildAttachmentLinkHtml(filename, url, size);
                const dom = document.createElement("div");
                dom.innerHTML = html;
                const slice = ProseMirrorDOMParser
                  .fromSchema(view.state.schema)
                  .parseSlice(dom);
                view.dispatch(view.state.tr.replaceSelection(slice));
                advanceAsyncInsertAnchor(view, pasteFilesAnchor);
              };
              const insertImageToView = (src: string) => {
                if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
                if (!restoreAsyncInsertAnchor(view, pasteFilesAnchor)) return;
                const node = view.state.schema.nodes.image?.create({ src });
                if (node) {
                  view.dispatch(view.state.tr.replaceSelectionWith(node));
                  advanceAsyncInsertAnchor(view, pasteFilesAnchor);
                }
              };
              const insertVideoToView = (result: MediaUploadResult) => {
                if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
                if (!restoreAsyncInsertAnchor(view, pasteFilesAnchor)) return;
                const node = view.state.schema.nodes.video?.create(
                  createVideoFileAttrs({
                    previewUrl: result.previewUrl,
                    url: result.url,
                    attachmentId: result.attachmentId,
                    filename: result.filename,
                    mimeType: result.mimeType,
                    size: result.size,
                  }),
                );
                if (node) {
                  view.dispatch(view.state.tr.replaceSelectionWith(node));
                  advanceAsyncInsertAnchor(view, pasteFilesAnchor);
                }
              };
              void enqueueMediaInsert(async () => {
                try {
                  let failed = false;
                  for (const file of pastedFiles) {
                    if (view.isDestroyed || noteRef.current?.id !== targetNoteId) break;
                    try {
                      if (isVideoFile(file)) {
                        const res = await uploadMediaAttachment({ noteId: targetNoteId, file, source: "paste" });
                        insertVideoToView(res);
                      } else {
                        const res = await api.attachments.upload(targetNoteId, file);
                        if (res.category === "image") {
                          insertImageToView(res.url);
                        } else {
                          insertAttachmentToView(res.filename, res.url, res.size);
                        }
                      }
                    } catch (err) {
                      failed = true;
                      console.error("Paste attachment upload failed:", err);
                    }
                  }
                  if (failed) showPasteToast("error", t("tiptap.attachmentUploadFailed"));
                  else if (pastedFiles.every((file) => !isVideoFile(file))) showPasteToast("success", t("tiptap.attachmentUploaded"));
                } finally {
                  releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, pasteFilesAnchor);
                }
              });
              return true;
            }
          }

          const text = event.clipboardData?.getData("text/plain") || "";
          // 先把旧式 <font color> 转为 span style，再进入统一 XSS 清洗，
          // 保留原始视觉颜色并由 TextStyleKit 承载。
          const rawHtml = event.clipboardData?.getData("text/html") || "";
          const rawRtf = event.clipboardData?.getData("text/rtf") || "";
          const pastedHtmlIsWordSource = isWordLikeHtml(rawHtml);
          const pastedImages = preparePastedImages(normalizeLegacyFontColors(rawHtml));
          const html = pastedImages.html;
          const prepareRemoteImages = async (content: string, format: "html" | "markdown", scope: { id: string; revision: number }): Promise<string | null> => {
            const images = format === "html" ? extractRemoteImageUrls(content) : extractRemoteImageUrlsFromMarkdown(content);
            const mode = remoteImagePasteModeRef.current;
            if (images.length === 0 || mode === "keep-remote") return content;
            if (mode === "ask") {
              const choice = await choose({
                title: t("settings.remoteImagePasteAskTitle", { count: images.length }),
                description: t("settings.remoteImagePasteAskDesc"),
                choices: [
                  { value: "localize", label: t("settings.remoteImagePasteSave") },
                  { value: "keep-remote", label: t("settings.remoteImagePasteKeep"), variant: "outline" },
                ],
              });
              if (choice === null) return null;
              if (choice === "keep-remote") return content;
            }
            if (pasteNoteScopeRef.current !== scope) return null;
            showPasteToast("converting", t("settings.remoteImagePasteProgress", { done: 0, total: images.length }));
            const results = await localizeRemoteImages(
              images.map((image) => image.originalUrl),
              scope.id,
              "paste",
              (done, total) => {
                if (pasteNoteScopeRef.current === scope) {
                  showPasteToast("converting", t("settings.remoteImagePasteProgress", { done, total }));
                }
              },
            );
            if (pasteNoteScopeRef.current !== scope) return null;
            const saved = results.filter((result) => result.success).length;
            showPasteToast(
              saved === results.length ? "success" : "error",
              t("settings.remoteImagePasteResult", { saved, failed: results.length - saved }),
            );
            const replacements = new Map(results.filter((result) => result.success).map((result) => [result.originalUrl, result.localUrl]));
            return format === "html"
              ? replaceRemoteUrlsInHtml(content, replacements)
              : replaceRemoteUrlsInMarkdown(content, replacements);
          };

          // 2) 若当前光标在代码块内：不管来源是 html 还是 text，始终保留原始文本 + 换行
          const { state: stCode } = view;
          const $pasteFrom = stCode.selection.$from;
          let inCodeBlock = false;
          for (let d = $pasteFrom.depth; d >= 0; d--) {
            if ($pasteFrom.node(d).type.name === "codeBlock") {
              inCodeBlock = true;
              break;
            }
          }
          if (inCodeBlock) {
            console.log("[paste-diag] PATH=inCodeBlock (insertText)");
            if (!text) return true;
            const tr = stCode.tr.insertText(text);
            view.dispatch(tr);
            return true;
          }

          const wikiNoteLinks = text
            ? parsePastedWikiNoteLinks(text, t("editorTabs.noTitle", { defaultValue: "无标题笔记" }))
            : null;
          if (wikiNoteLinks) {
            console.log("[paste-diag] PATH=wiki-note-links");
            const { state, dispatch } = view;
            const parser = ProseMirrorDOMParser.fromSchema(state.schema);
            const slice = parser.parseSlice(wikiNoteLinks);
            dispatch(state.tr.replaceSelection(slice).scrollIntoView());
            setNoteLinkMenu(prev => (prev.open ? { ...prev, open: false } : prev));
            return true;
          }

          // 2.5) RTF 图片恢复分支（Word / WPS 全选粘贴核心路径）——必须早于
          //      looksLikeCode / looksLikeMarkdown 判断，否则 Word 的纯文本
          //      会被它们误判为代码/Markdown 从而 return true 抢走事件，
          //      RTF 通道里的 42 张 \pngblip 图就再也恢复不出来。
          //
          // Word/WPS 复制时的典型剪贴板形态：
          //   - text/plain ：可见文字（数 KB）
          //   - text/html  ：富文本标记；<img src> 多为 "file:///C:/..." 本地路径，
          //                  浏览器无法加载。Chromium 在超大剪贴板（RTF 百 MB 级）
          //                  下首次 getData("text/html") 偶尔返回空字符串，需第二
          //                  次才能读到，用户体感就是"第一次粘贴没反应"。
          //   - text/rtf   ：含所有图片字节，格式为 \pngblip / \jpegblip + 十六进制。
          //
          // 因此只要 RTF 里检测到 \pngblip/\jpegblip，就一律在这里兜底：
          //   a) 若 html 非空：把 RTF 里的图按顺序回填到 <img src=file://> 占位
          //   b) 若 html 为空：用 text/plain 按行拼成简化 HTML，再把 RTF 图片全部
          //                    追加到正文末尾；至少保证"文字 + 图片都不丢"。
          {
            const rtfForImg = rawRtf;
            // 先做廉价探测：只数 \pngblip / \jpegblip 的出现次数，不做解码。
            // 这样能在阻塞主线程做重活之前，立刻决定是否需要弹 loading。
            const blipMatches = rtfForImg.length > 0
              ? rtfForImg.match(/\\(pngblip|jpegblip)/g)
              : null;
            const blipCount = blipMatches ? blipMatches.length : 0;
            if (blipCount > 0) {
              console.log("[paste-diag] PATH=rtf-image-rescue (html.len=", html.length,
                " blipCount=", blipCount, ")");

              // 1) 立刻弹 loading toast。真正的重活（hex→base64）已经挪到
              //    Web Worker 里，主线程完全不会阻塞，toast 和 UI 动画都能
              //    正常刷新。
              showPasteToast(
                "converting",
                t("tiptap.rtfRescueProcessing", { count: blipCount })
              );

              // 2) 保存入口时可见的值到闭包局部，异步流程继续使用。
              const htmlSnapshot = html;
              const textSnapshot = text;
              const noteAtPaste = noteRef.current;
              const scope = pasteNoteScopeRef.current;
              const isCurrentPaste = () => !view.isDestroyed && pasteNoteScopeRef.current === scope;
              const anchor = captureAsyncInsertAnchor(view);
              asyncInsertAnchorsRef.current.add(anchor);

              // 3) 丢给 worker。Worker 通信失败/不可用时 client 内部会自动
              //    降级为主线程同步实现（只会卡，不会错）。
              extractRtfImagesAsync(rtfForImg)
                .then((rtfImages) => {
                  if (!isCurrentPaste()) return;
                  console.log("[paste-diag] RTF images extracted (worker)=", rtfImages.length);
                  if (rtfImages.length === 0) {
                    dismissPasteToast();
                    return;
                  }

                  let htmlForParse: string;
                  if (htmlSnapshot && htmlSnapshot.trim().length > 0) {
                    // 情况 a：HTML 已就绪，按位置回填
                    htmlForParse = mergeRtfImagesIntoHtml(htmlSnapshot, rtfImages);
                  } else {
                    // 情况 b：HTML 为空（Chromium 大剪贴板首次读），用 text 构造最简 HTML
                    const lines = (textSnapshot || "").split(/\r?\n/);
                    const textHtml = lines
                      .map((l) => {
                        const trimmed = l.trim();
                        if (!trimmed) return "";
                        const safe = trimmed
                          .replace(/&/g, "&amp;")
                          .replace(/</g, "&lt;")
                          .replace(/>/g, "&gt;");
                        return `<p>${safe}</p>`;
                      })
                      .filter(Boolean)
                      .join("");
                    const imgHtml = rtfImages
                      .map((src) => `<p><img src="${src}"/></p>`)
                      .join("");
                    htmlForParse = textHtml + imgHtml;
                  }

                  if (!restoreAsyncInsertAnchor(view, anchor)) {
                    dismissPasteToast();
                    return;
                  }
                  const { state, dispatch } = view;
                  const parser = ProseMirrorDOMParser.fromSchema(state.schema);
                  const tempDiv = document.createElement("div");
                  const normalized = normalizePastedHtmlForBlocks(htmlForParse);
                  tempDiv.innerHTML = normalized.html;
                  try {
                    const finalImgs = tempDiv.querySelectorAll("img").length;
                    console.log("[paste-diag] rtf-rescue normalized <img>=", finalImgs,
                      " stats=", normalized.imageStats);
                  } catch {}
                  const slice = parser.parseSlice(tempDiv);
                  try {
                    let cnt = 0;
                    slice.content.descendants((n) => {
                      if (n.type.name === "image") cnt += 1;
                    });
                    console.log("[paste-diag] rtf-rescue PM slice image nodes=", cnt);
                  } catch {}
                  dispatch(state.tr.replaceSelection(slice));

                  // 4) 插入已完成 —— 此刻先告诉用户"图片已粘贴"，随后
                  //    进入后台上传阶段。分两条 toast 比挤在一条里流畅。
                  showPasteToast(
                    "success",
                    t("tiptap.rtfRescueDone", { count: rtfImages.length }),
                    1500
                  );

                  // 5) 后台异步：把文档里所有 data:image/* 替换成
                  //    /api/attachments/<id>。避免笔记 JSON 膨胀到几十 MB、
                  //    滚动/搜索/同步全部被拖慢，服务端也更好做去重/清理。
                  //
                  //    没有 noteId 时不做（比如未登录或临时编辑器实例）；
                  //    用户失焦保存时本来也走不了 /api/attachments，只能
                  //    保持 base64——功能不会坏，只是体积大。
                  if (editor && noteAtPaste?.id) {
                    const noteId = noteAtPaste.id;
                    // 稍作延迟让渲染先落地，避免上传 HTTP 请求和大图解码抢资源
                    setTimeout(() => {
                      if (editor.isDestroyed || !isCurrentPaste()) return;
                      replaceDataUrlImagesWithAttachments(editor, noteId, {
                        isCurrent: isCurrentPaste,
                        onProgress: (done, total) => {
                          showPasteToast(
                            "converting",
                            t("tiptap.rtfRescueUploading", { done, total })
                          );
                        },
                      })
                        .then(({ total, uploaded, failed }) => {
                          if (editor.isDestroyed || !isCurrentPaste()) return;
                          if (total === 0) {
                            dismissPasteToast();
                            return;
                          }
                          if (failed === 0) {
                            showPasteToast(
                              "success",
                              t("tiptap.rtfRescueUploadDone", {
                                uploaded,
                                total,
                              })
                            );
                          } else {
                            showPasteToast(
                              "error",
                              t("tiptap.rtfRescueUploadPartial", {
                                uploaded,
                                total,
                                failed,
                              }),
                              4000
                            );
                          }
                        })
                        .catch((err) => {
                          console.error(
                            "[paste-diag] background upload failed:",
                            err
                          );
                          if (isCurrentPaste()) showPasteToast("error", t("tiptap.imageUploadFailed"));
                        });
                    }, 200);
                  }
                })
                .catch((err) => {
                  console.error("[paste-diag] rtf-rescue failed:", err);
                  if (isCurrentPaste()) showPasteToast("error", t("tiptap.imageUploadFailed"));
                })
                .finally(() => releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor));

              // 6) 同步返回 true：event.preventDefault 已调，PM 不会再插入
              //    原始剪贴板内容；真正的插入由上面的异步任务完成。
              return true;
            }
          }

          // 3) 多行纯文本（非 Markdown）且看起来像代码：整段包进单一 codeBlock。
          //    注意：必须优先于 HTML 分支，因为 VS Code / 浏览器复制代码时
          //    通常同时带 text/html（每行一个 <div> 或 <pre><br>），
          //    若走 HTML 解析会被拆成多块，导致"每行一个代码块"。
          //    增加 looksLikeCode 判断：含大量中文自然语言的多行文本不应被包成 codeBlock。
          if (text && text.includes("\n") && !looksLikeMarkdown(text) && looksLikeCode(text)) {
            console.log("[paste-diag] PATH=codeBlock (looksLikeCode)");
            // 把纯文本包在 <pre><code> 中，通过 PM 的 DOMParser.parseSlice → replaceSelection
            // 让 PM 自己处理块级节点（codeBlock）的嵌套与光标定位。
            // 之前的做法是手动 codeBlockType.create() + replaceSelectionWith()，
            // 但在光标位于段落内等场景下 PM 无法正确 fit 块级节点到行内位置，
            // 导致文档结构损坏 → 后续 DOM mutation 时 resolveSelection 报
            // "Position -12 out of range"。
            const { state, dispatch } = view;
            const parser = ProseMirrorDOMParser.fromSchema(state.schema);
            const wrapper = document.createElement("div");
            const pre = document.createElement("pre");
            const code = document.createElement("code");
            code.textContent = text;
            pre.appendChild(code);
            wrapper.appendChild(pre);
            const slice = parser.parseSlice(wrapper);
            const tr = state.tr.replaceSelection(slice).scrollIntoView();
            dispatch(tr);
            return true;
          }

          // 4) Markdown 纯文本：不自动转换，先原样插入纯文本并弹 confirm toast，
          //    用户点击"立即转换样式"时再用原始文本替换刚插入的那段范围。
          const remoteMarkdownImages = extractRemoteImageUrlsFromMarkdown(text);
          if (text && (
            shouldHandleAsMarkdownPaste(html, looksLikeMarkdown(text)) ||
            (remoteMarkdownImages.length > 0 && shouldHandleAsMarkdownPaste({
              text, html, rtf: event.clipboardData?.getData("text/rtf") || "", markdownLike: true,
            }))
          )) {
            console.log("[paste-diag] PATH=markdown (insertText + confirm toast)");
            const insertMarkdownText = (preparedText: string) => {
              const insertScope = pasteNoteScopeRef.current;
              const insertFrom = view.state.selection.from;
              insertPlainTextPreservingParagraphs(view, preparedText);
              const insertTo = view.state.selection.to;
              showPasteConfirmToast(t("tiptap.markdownDetected"), t("tiptap.markdownConvertNow"), () => {
                try {
                  if (view.isDestroyed || pasteNoteScopeRef.current !== insertScope) return;
                  const convertedHtml = sanitizeForPaste(markdownToSimpleHtml(preparedText));
                  const parser = ProseMirrorDOMParser.fromSchema(view.state.schema);
                  const tempDiv = document.createElement("div");
                  tempDiv.innerHTML = convertedHtml;
                  const slice = parser.parseSlice(tempDiv);
                  const docSize = view.state.doc.content.size;
                  view.dispatch(view.state.tr.replaceRange(Math.min(insertFrom, docSize), Math.min(insertTo, docSize), slice).scrollIntoView());
                  showPasteToast("success", t("tiptap.markdownConvertSuccess"));
                } catch (err) {
                  console.error("Markdown paste conversion failed:", err);
                  showPasteToast("error", t("tiptap.markdownConvertError"));
                }
              });
            };
            if (remoteMarkdownImages.length > 0 && remoteImagePasteModeRef.current !== "keep-remote") {
              const scope = pasteNoteScopeRef.current;
              const anchor = captureAsyncInsertAnchor(view);
              asyncInsertAnchorsRef.current.add(anchor);
              void prepareRemoteImages(text, "markdown", scope).then((preparedText) => {
                if (preparedText === null || view.isDestroyed || pasteNoteScopeRef.current !== scope) return;
                if (restoreAsyncInsertAnchor(view, anchor)) insertMarkdownText(preparedText);
              }).catch(() => {
                if (!view.isDestroyed && pasteNoteScopeRef.current === scope && restoreAsyncInsertAnchor(view, anchor)) insertMarkdownText(text);
              }).finally(() => releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor));
            } else {
              insertMarkdownText(text);
            }
            return true;
          }

          // 5) 存在可用 HTML（如从网页或办公文档复制的富文本片段）：解析插入
          //    先归一化：把 <div>/<br> 伪多行段落拆成真正的多个 <p>，
          //    避免后续块级操作（toggleHeading 等）误把整段转换。
          if (html && html.trim().length > 0) {
            console.log("[paste-diag] PATH=html (normalize + parseSlice)");
            let htmlForParse = html;
            try {
              const rtf = rawRtf;
              if (rtf.length > 0 && /\\(pngblip|jpegblip)/.test(rtf)) {
                const rtfImages = extractImagesFromRtf(rtf);
                if (rtfImages.length > 0) {
                  htmlForParse = mergeRtfImagesIntoHtml(html, rtfImages);
                  console.log("[paste-diag] RTF images extracted=", rtfImages.length);
                }
              }
            } catch (err) {
              console.warn("[paste-diag] RTF image extraction failed:", err);
            }

            const insertPreparedHtml = (preparedHtml: string) => {
              if (view.isDestroyed) return;
              const parser = ProseMirrorDOMParser.fromSchema(view.state.schema);
              const tempDiv = document.createElement("div");
              const normalized = normalizePastedHtmlForBlocks(preparedHtml);
              tempDiv.innerHTML = normalized.html;
              try {
                const rawImgs = (preparedHtml.match(/<img[^>]*>/gi) || []).length;
                const normalizedImgs = tempDiv.querySelectorAll("img").length;
                const firstSrc = tempDiv.querySelector("img")?.getAttribute("src") || "";
                console.log("[paste-diag] raw html <img>=", rawImgs,
                  " normalized <img>=", normalizedImgs,
                  " isWord=", normalized.isWordSource,
                  " stats=", normalized.imageStats,
                  " firstSrcHead=", firstSrc.slice(0, 80));
              } catch {}
              const slice = parser.parseSlice(tempDiv);
              try {
                let imgCountInSlice = 0;
                slice.content.descendants((node) => {
                  if (node.type.name === "image") imgCountInSlice += 1;
                });
                console.log("[paste-diag] PM slice image nodes=", imgCountInSlice);
              } catch {}
              view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView());
              const failedImages = normalized.imageStats.failed;
              if (failedImages > 0) {
                const msgKey = pastedHtmlIsWordSource || normalized.isWordSource
                  ? "tiptap.wordImagesNotPastable"
                  : "tiptap.imagesNotLoaded";
                showPasteToast("error", t(msgKey, { count: failedImages }), 6000);
              }
            };

            if (extractRemoteImageUrls(htmlForParse).length > 0 && remoteImagePasteModeRef.current !== "keep-remote") {
              const scope = pasteNoteScopeRef.current;
              const anchor = captureAsyncInsertAnchor(view);
              asyncInsertAnchorsRef.current.add(anchor);
              void prepareRemoteImages(htmlForParse, "html", scope).then((preparedHtml) => {
                if (preparedHtml === null || view.isDestroyed || pasteNoteScopeRef.current !== scope) return;
                if (restoreAsyncInsertAnchor(view, anchor)) insertPreparedHtml(preparedHtml);
              }).catch(() => {
                if (!view.isDestroyed && pasteNoteScopeRef.current === scope && restoreAsyncInsertAnchor(view, anchor)) insertPreparedHtml(htmlForParse);
              }).finally(() => releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor));
            } else {
              insertPreparedHtml(htmlForParse);
            }
            return true;
          }

          // 6) 单行纯文本或其他：直接插入
          if (text) {
            insertPlainTextPreservingParagraphs(view, text);
          }
          return true;
        } catch (err) {
          console.error("Paste handling error:", err);
          // 出错时尝试插入纯文本，避免页面崩溃
          try {
            const fallbackText = event.clipboardData?.getData("text/plain") || "";
            if (fallbackText) {
              insertPlainTextPreservingParagraphs(view, fallbackText);
            }
          } catch {}
          return true;
        }
      },
      /**
       * 拖拽文件到编辑器：任意类型都走 /api/attachments 上传。
       *   - 图片 → setImage；
       *   - 非图片 → 插入附件链接。
       * 只在有 dataTransfer.files 时接管；其它情况（从编辑器内拖动节点）让 Tiptap/PM 默认处理。
       *
       * 注意：ProseMirror 会在拖拽过程中把当前光标放到鼠标释放位置，所以这里直接
       * replaceSelection 就会落在期望位置。
       */
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false; // 编辑器内部移动节点，不拦截
        const dt = (event as DragEvent).dataTransfer;
        const files = dt ? Array.from(dt.files || []) : [];
        if (files.length === 0) return false;
        event.preventDefault();

        const currentNote = noteRef.current;
        if (!currentNote?.id) return true;
        const targetNoteId = currentNote.id;

        const preserveSelection = isPreserveSelectionMediaDrop(event);
        if (!preserveSelection) {
          // 真实拖放文件：把落点换算到 PM 坐标，用 TextSelection.near 兼容块边界位置。
          try {
            const coords = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY });
            if (coords) {
              const clamped = Math.max(0, Math.min(view.state.doc.content.size, coords.pos));
              const selection = TextSelection.near(view.state.doc.resolve(clamped));
              const tr = view.state.tr.setSelection(selection);
              view.dispatch(tr);
            }
          } catch {
            /* ignore */
          }
        }

        let dropInsertAnchor: AsyncInsertAnchor;
        if (preserveSelection && mediaPickerAnchorRef.current?.active) {
          dropInsertAnchor = mediaPickerAnchorRef.current;
          mediaPickerAnchorRef.current = null;
        } else {
          dropInsertAnchor = captureAsyncInsertAnchor(view);
          asyncInsertAnchorsRef.current.add(dropInsertAnchor);
        }

        const insertAttachmentToView = (filename: string, url: string, size: number) => {
          if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
          if (!restoreAsyncInsertAnchor(view, dropInsertAnchor)) return;
          const html = buildAttachmentLinkHtml(filename, url, size);
          const dom = document.createElement("div");
          dom.innerHTML = html;
          const slice = ProseMirrorDOMParser
            .fromSchema(view.state.schema)
            .parseSlice(dom);
          view.dispatch(view.state.tr.replaceSelection(slice));
          advanceAsyncInsertAnchor(view, dropInsertAnchor);
        };
        const insertImageToView = (src: string) => {
          if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
          if (!restoreAsyncInsertAnchor(view, dropInsertAnchor)) return;
          const node = view.state.schema.nodes.image?.create({ src });
          if (node) {
            view.dispatch(view.state.tr.replaceSelectionWith(node));
            advanceAsyncInsertAnchor(view, dropInsertAnchor);
          }
        };
        const insertVideoToView = (result: MediaUploadResult) => {
          if (view.isDestroyed || noteRef.current?.id !== targetNoteId) return;
          if (!restoreAsyncInsertAnchor(view, dropInsertAnchor)) return;
          const node = view.state.schema.nodes.video?.create(
            createVideoFileAttrs({
              previewUrl: result.previewUrl,
              url: result.url,
              attachmentId: result.attachmentId,
              filename: result.filename,
              mimeType: result.mimeType,
              size: result.size,
            }),
          );
          if (node) {
            view.dispatch(view.state.tr.replaceSelectionWith(node));
            advanceAsyncInsertAnchor(view, dropInsertAnchor);
          }
        };

        showPasteToast("converting", t("tiptap.attachmentUploading"));
        void enqueueMediaInsert(async () => {
          try {
            let failed = false;
            for (const file of files) {
              if (view.isDestroyed || noteRef.current?.id !== targetNoteId) break;
              try {
                const isImage = (await resolvePhotoUploadMime(file)).startsWith("image/");
                if (isImage) {
                  // 图片文件：优先走图床
                  await uploadAndInsertImage(
                    file,
                    file.name,
                    targetNoteId,
                    (url) => insertImageToView(url),
                    "drag-drop",
                  );
                } else if (isVideoFile(file)) {
                  const res = await uploadMediaAttachment({ noteId: targetNoteId, file, source: "drag-drop" });
                  insertVideoToView(res);
                } else {
                  // 非图片文件：走本地附件
                  const res = await api.attachments.upload(targetNoteId, file);
                  insertAttachmentToView(res.filename, res.url, res.size);
                }
              } catch (err) {
                failed = true;
                console.error("Drop attachment upload failed:", err);
              }
            }
            if (failed) showPasteToast("error", t("tiptap.attachmentUploadFailed"));
            else if (files.every((file) => !isVideoFile(file))) showPasteToast("success", t("tiptap.attachmentUploaded"));
          } finally {
            releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, dropInsertAnchor);
          }
        });
        return true;
      },
    },
    onCreate: ({ editor }) => {
      syncActiveListType(editor);
    },
    onTransaction: ({ editor, transaction }) => {
      mapAsyncInsertAnchors(asyncInsertAnchorsRef.current, transaction);
      syncActiveListType(editor);
    },
    onUpdate: ({ editor }) => {
      // setContent 触发的 onUpdate 不应该保存（防止死循环）
      if (isSettingContent.current) return;

      const onUpdateStartedAt = performance.now();
      const scheduledNoteId = noteRef.current.id;
      const revisionToken = editorRevisionGuardRef.current.next(scheduledNoteId, editor);
      if (derivedTimer.current) clearTimeout(derivedTimer.current);
      derivedTimer.current = setTimeout(() => {
        derivedTimer.current = null;
        if (editor.isDestroyed || !editorRevisionGuardRef.current.isCurrent(
          revisionToken,
          noteRef.current.id,
          editor,
        )) return;
        if (!queueTiptapAnalysis(editor)) {
          const plainTextStartedAt = performance.now();
          const derivedText = getEditorPlainText(editor);
          recordPhaseAPerfEvent({ type: "tiptap-plain-text", durationMs: performance.now() - plainTextStartedAt });
          const wordStatsStartedAt = performance.now();
          wordStatsDisplayRef.current?.update(computeStats(derivedText));
          recordPhaseAPerfEvent({ type: "tiptap-word-stats", durationMs: performance.now() - wordStatsStartedAt });
          const headingsStartedAt = performance.now();
          onHeadingsChangeRef.current?.(extractHeadings(editor));
          recordPhaseAPerfEvent({ type: "tiptap-headings", durationMs: performance.now() - headingsStartedAt });
        }
      }, 150);

      // 检测 [[ / 【【 触发笔记搜索菜单
      const { state } = editor;
      const { selection } = state;
      const { $from } = selection;
      const textBefore = $from.parent.textContent.slice(0, $from.parentOffset);

      const activeWiki = detectActiveWikiNoteQuery(
        textBefore,
        $from.pos,
        $from.pos - $from.parentOffset,
      );
      if (activeWiki) {
        // 计算菜单位置
        const coords = editor.view.coordsAtPos($from.pos);
        setNoteLinkMenu({
          open: true,
          position: { top: coords.bottom + 8, left: coords.left },
          query: activeWiki.query,
          triggerFrom: activeWiki.from,
          embed: !!activeWiki.embed,
        });
      } else {
        // 没有活动的双链触发，关闭菜单
        if (noteLinkMenu.open) {
          setNoteLinkMenu(prev => ({ ...prev, open: false }));
        }
      }

      // P0: 调度时快照 noteId，防止 debounce 期间切换笔记导致写错目标
      clearTimeout(pendingSave.current?.timer);
      const run = () => {
        if (pendingSave.current?.run !== run) return;
        if (editor.isDestroyed || !editorRevisionGuardRef.current.isCurrent(
          revisionToken,
          noteRef.current.id,
          editor,
        )) {
          pendingSave.current = null;
          return;
        }
        // 组合时间可能超过 500ms。结束时若没有新事务，仍须提交这次输入。
        if (editor.view.composing) {
          pendingSave.current.timer = undefined;
          return;
        }
        pendingSave.current = null;
        const json = serializeEditorContentForPersistence(editor, scheduledNoteId);
        if (!json) return;
        const plainTextStartedAt = performance.now();
        const text = getEditorPlainTextForSave(editor, analysisCacheRef.current);
        recordPhaseAPerfEvent({ type: "tiptap-plain-text", durationMs: performance.now() - plainTextStartedAt });
        const title = isTitleComposingRef.current
          ? noteRef.current.title
          : titleRef.current?.value || noteRef.current.title;
        lastEmittedTitleRef.current = title;
        onUpdateRef.current({
          content: json,
          contentText: text,
          title,
          _noteId: scheduledNoteId,
          _saveGeneration: ownContentRef.current.emit(scheduledNoteId, editor, json),
        });
      };
      pendingSave.current = { run, timer: setTimeout(run, 500) };
      recordPhaseAPerfEvent({ type: "tiptap-on-update", durationMs: performance.now() - onUpdateStartedAt });
    },
  });

  const [encryptedRegion, setEncryptedRegion] = useState<{ initialContent?: { plaintext: string; format: "tiptap-json" }; commit: (source: string) => void } | null>(null);
  useEffect(() => { setEncryptedRegion(null); }, [note.id]);
  const insertEncryptedRegion = () => {
    if (!editor || !editable || isGuest || note.isTrashed) return;
    const { selection, doc } = editor.state; const noteId = note.id;
    if (!selection.empty) {
      try {
        const selected = prepareTiptapSelectionEncryption(editor);
        setEncryptedRegion({ initialContent: selected, commit: (source) => {
          if (noteRef.current.id !== noteId || noteRef.current.isTrashed) throw new Error("Encrypted selection changed");
          selected.commit(source);
        } });
      } catch { showPasteToast("error", "请选择普通文本，暂不支持图片、附件、链接或代码块内的选区。"); }
      return;
    }
    if (selection.$from.depth !== 1 || selection.$from.parent.type.name !== "paragraph") {
      showPasteToast("error", "请在普通段落点击“插入加密内容”输入新内容。"); return;
    }
    setEncryptedRegion({ commit: (source) => {
      if (noteRef.current.id !== noteId || !editor.isEditable || editor.state.doc !== doc) throw new Error("Encrypted region changed");
      if (!editor.commands.insertContentAt(selection.from, { type: "codeBlock", attrs: { language: ENCRYPTED_BLOCK_LANGUAGE }, content: [{ type: "text", text: source }] })) throw new Error("Encrypted region write failed");
    } });
  };

  useEffect(() => {
    if (!isMobile || !imageBubble.open) return;
    const editorDom = editor?.view.dom;
    const previousInputMode = editorDom?.getAttribute("inputmode") ?? null;
    editorDom?.setAttribute("inputmode", "none");
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    editorDom?.blur();
    const hideKeyboard = () => {
      if (Capacitor.isNativePlatform()) void Keyboard.hide().catch(() => {});
    };
    hideKeyboard();
    const timers = [80, 260].map((delay) => window.setTimeout(hideKeyboard, delay));
    const close = () => setImageBubble((current) => ({ ...current, open: false }));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKeyDown, true);
    const unregisterBack = registerMobileBackHandler("sheet", () => {
      close();
      return true;
    });
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      window.removeEventListener("keydown", onKeyDown, true);
      unregisterBack();
      if (editorDom) {
        if (previousInputMode === null) editorDom.removeAttribute("inputmode");
        else editorDom.setAttribute("inputmode", previousInputMode);
      }
    };
  }, [editor, imageBubble.open, isMobile]);

  useEffect(() => {
    analysisControllerRef.current?.destroy();
    analysisRequestRef.current = null;
    analysisCacheRef.current = null;
    if (!editor) return;

    const controller = createTiptapAnalysisController({
      onResult: ({ requestId, result }) => {
        const request = analysisRequestRef.current;
        if (
          !request
          || request.requestId !== requestId
          || request.noteId !== noteRef.current.id
          || editor.isDestroyed
          || request.doc !== editor.state.doc
        ) return;
        analysisCacheRef.current = { doc: request.doc, result };
        wordStatsDisplayRef.current?.update(result.stats);
        onHeadingsChangeRef.current?.(result.headings);
      },
      onError: (error) => console.warn("[tiptap-analysis] worker fallback", error),
    });
    analysisControllerRef.current = controller;
    queueTiptapAnalysis(editor);
    return () => {
      controller.destroy();
      if (analysisControllerRef.current === controller) analysisControllerRef.current = null;
      analysisRequestRef.current = null;
      analysisCacheRef.current = null;
    };
  }, [editor, note.id, queueTiptapAnalysis]);

  useEffect(() => {
    const removeBrowserObservers = installPhaseABrowserObservers();
    const removeTransactionInstrumentation = editor
      ? installPhaseAEditorTransactionInstrumentation(editor)
      : () => undefined;
    return () => {
      removeTransactionInstrumentation();
      removeBrowserObservers();
    };
  }, [editor]);

  // BLOCK-LINKS-UI-02: 笔记/任意块引用，区分自动标题与固定别名。
  const handleNoteLinkSelect = useCallback((
    targetNote: NoteSearchResult,
    block?: NoteLinkBlockItem,
    options?: NoteLinkSelectionOptions,
  ) => {
    if (!editor) return;
    const replaceFrom = noteLinkMenu.triggerFrom;
    if (replaceFrom < 0) return;
    const replaceTo = editor.state.selection.$from.pos;
    const href = block ? `note:${targetNote.id}#blk:${block.blockId}` : `note:${targetNote.id}`;
    if (options?.embed) {
      editor
        .chain()
        .focus()
        .deleteRange({ from: replaceFrom, to: replaceTo })
        .insertContent({ type: "blockEmbed", attrs: { href } })
        .run();
      setNoteLinkMenu((previous) => ({ ...previous, open: false }));
      return;
    }
    const alias = options?.alias?.trim() || "";
    const titleMode = alias ? "alias" : "auto";
    const linkText = alias || (block ? `${targetNote.title} > ${block.plainText.slice(0, 80) || block.blockType}` : targetNote.title);
    editor.chain().focus().deleteRange({ from: replaceFrom, to: replaceTo }).insertContent({
      type: "text",
      text: linkText,
      marks: [{ type: "link", attrs: {
        href,
        target: "_blank",
        rel: `noopener noreferrer nofollow nowen-title-${titleMode}`,
      } }],
    }).run();
    setNoteLinkMenu((previous) => ({ ...previous, open: false }));
  }, [editor, noteLinkMenu.triggerFrom]);

  const copySelectionText = useCallback(async () => {
    if (!editor) return;
    const { from, to, empty } = editor.state.selection;
    if (empty) return;
    const text = editor.state.doc.textBetween(from, to, "\n\n", "\n");
    const ok = await copyText(text);
    if (ok) toast.success(t('tiptap.copySelectionText'));
    else toast.info(t('tiptap.copySelectionFail'));
  }, [editor]);

  const selectAllText = useCallback(() => {
    if (!editor) return;
    editor.chain().focus().selectAll().run();
  }, [editor]);

    // 实现 flushSave：Ctrl/Cmd+S 触发，绕过 500ms debounce 立即保存
  flushSaveRef.current = () => {
    if (!editor) return;
    if (pendingSave.current) {
      clearTimeout(pendingSave.current.timer);
      pendingSave.current = null;
    }
    const json = serializeEditorContentForPersistence(editor, noteRef.current.id);
    if (!json) return;
    const text = getEditorPlainTextForSave(editor, analysisCacheRef.current);
    const title = isTitleComposingRef.current
      ? noteRef.current.title
      : titleRef.current?.value || noteRef.current.title;
    lastEmittedTitleRef.current = title;
    onUpdateRef.current({
      content: json,
      contentText: text,
      title,
      _noteId: noteRef.current.id,
      _saveGeneration: ownContentRef.current.emit(noteRef.current.id, editor, json),
    });
    try {
      toast.success(t('tiptap.saved') || 'Saved');
    } catch {}
  };

  /**
   * 对父组件暴露命令式 API：
   *   - flushSave(): 切换编辑器 / 切换笔记时立即把 pending 的 debounce 更新写出去，
   *                 防止丢字。这里**不弹 toast**（避免切换瞬间刷屏），
   *                 与 Ctrl/Cmd+S 的交互保持分离。
   *   - getSnapshot(): 同步读取编辑器当前内容。flushSave 只能触发**异步** PUT，
   *                 切换 RTE→MD 时若只靠 flushSave，MD 一 mount 读到的还是
   *                 切换前的旧 note.content（PUT 没回包），在几百毫秒内会闪烁
   *                 旧内容甚至丢失用户最近的输入。父组件可以调 getSnapshot()
   *                 拿到最新 JSON+纯文本，立即回填 activeNote 后再 setEditorMode，
   *                 MD 侧的 normalizeToMarkdown 就能直接基于最新内容初始化。
   */
  const cancelFormatPainter = useCallback((announce = false) => {
    if (formatPainterApplyTimerRef.current) {
      clearTimeout(formatPainterApplyTimerRef.current);
      formatPainterApplyTimerRef.current = null;
    }
    formatPainterRef.current = null;
    formatPainterSourceRef.current = null;
    formatPainterPointerSelectingRef.current = false;
    applyingFormatPainterRef.current = false;
    setFormatPainterArmed(false);
    if (announce) {
      toast.info(t("tiptap.formatPainterCancelled", { defaultValue: "已取消格式刷" }));
    }
  }, [t]);

  const toggleFormatPainter = useCallback(() => {
    if (!editor || !editable || isGuest) {
      toast.info(t("tiptap.formatPainterReadonly", { defaultValue: "当前文档不可使用格式刷" }));
      return;
    }
    if (formatPainterRef.current) {
      cancelFormatPainter(true);
      return;
    }

    const captured = captureTextFormat(editor);
    if (!captured.ok) {
      const message = captured.reason === "empty-selection"
        ? t("tiptap.formatPainterSelectSource", { defaultValue: "请先选择一段源文本" })
        : captured.reason === "unsupported-selection"
          ? t("tiptap.formatPainterUnsupportedSource", { defaultValue: "请选择普通文本作为格式来源" })
          : t("tiptap.formatPainterNoText", { defaultValue: "所选内容没有可复制的文本格式" });
      toast.info(message);
      return;
    }
    if (!captured.format) {
      toast.info(t("tiptap.formatPainterNoText", { defaultValue: "所选内容没有可复制的文本格式" }));
      return;
    }

    formatPainterRef.current = captured.format;
    formatPainterSourceRef.current = {
      from: editor.state.selection.from,
      to: editor.state.selection.to,
      noteId: note.id,
    };
    setFormatPainterArmed(true);
    setBubble((current) => ({ ...current, open: false }));
    setImageBubble((current) => ({ ...current, open: false }));
    setTableBubble((current) => ({ ...current, open: false }));
    toast.info(t("tiptap.formatPainterChooseTarget", { defaultValue: "格式已复制，请选择目标文本" }));
  }, [cancelFormatPainter, editable, editor, isGuest, note.id, t]);

  useEffect(() => {
    if (!formatPainterArmed || !editor || !editable || isGuest || editor.isDestroyed) return;

    let editorDom: HTMLElement;
    try {
      editorDom = editor.view.dom;
    } catch {
      return;
    }

    const attemptApply = () => {
      const format = formatPainterRef.current;
      const sourceSelection = formatPainterSourceRef.current;
      if (!format || !sourceSelection || applyingFormatPainterRef.current) return;
      if (sourceSelection.noteId !== noteRef.current.id) {
        cancelFormatPainter();
        return;
      }

      const { selection } = editor.state;
      if (selection.empty) return;
      if (selection.from === sourceSelection.from && selection.to === sourceSelection.to) return;

      applyingFormatPainterRef.current = true;
      const result = applyCapturedTextFormat(editor, format);
      applyingFormatPainterRef.current = false;

      if (!result.ok) {
        if (result.reason === "empty-selection") return;
        cancelFormatPainter();
        toast.info(t("tiptap.formatPainterUnsupportedTarget", {
          defaultValue: "该目标包含不支持的复杂节点，格式刷已取消",
        }));
        return;
      }

      cancelFormatPainter();
      setBubble((current) => ({ ...current, open: false }));
      toast.success(result.degraded
        ? t("tiptap.formatPainterAppliedInlineOnly", { defaultValue: "格式已应用；跨段内容保留原有段落类型" })
        : t("tiptap.formatPainterApplied", { defaultValue: "格式已应用" }));
    };

    const scheduleApply = (delay = 140) => {
      if (!formatPainterRef.current) return;
      if (formatPainterApplyTimerRef.current) clearTimeout(formatPainterApplyTimerRef.current);
      formatPainterApplyTimerRef.current = setTimeout(() => {
        formatPainterApplyTimerRef.current = null;
        attemptApply();
      }, delay);
    };

    const handleSelectionUpdate = () => {
      if (!formatPainterRef.current || formatPainterPointerSelectingRef.current) return;
      scheduleApply();
    };
    const handleTransaction = ({ transaction }: any) => {
      if (!formatPainterRef.current || applyingFormatPainterRef.current) return;
      if (transaction.docChanged && !transaction.getMeta("formatPainter")) {
        cancelFormatPainter();
      }
    };
    const handleBlur = () => {
      window.setTimeout(() => {
        if (formatPainterRef.current && !editor.isDestroyed && !editor.isFocused) {
          cancelFormatPainter();
        }
      }, 0);
    };
    const handlePointerDown = () => {
      if (!formatPainterRef.current) return;
      formatPainterPointerSelectingRef.current = true;
      if (formatPainterApplyTimerRef.current) {
        clearTimeout(formatPainterApplyTimerRef.current);
        formatPainterApplyTimerRef.current = null;
      }
    };
    const handlePointerUp = () => {
      if (!formatPainterPointerSelectingRef.current) return;
      formatPainterPointerSelectingRef.current = false;
      // 留出短暂窗口等待 ProseMirror 将鼠标松手后的 DOM 选区同步进 editor.state.selection
      scheduleApply(40);
    };

    editor.on("selectionUpdate", handleSelectionUpdate);
    editor.on("transaction", handleTransaction);
    editor.on("blur", handleBlur);
    editorDom.addEventListener("pointerdown", handlePointerDown, { passive: true });
    window.addEventListener("pointerup", handlePointerUp, { passive: true });
    window.addEventListener("pointercancel", handlePointerUp, { passive: true });

    return () => {
      editor.off("selectionUpdate", handleSelectionUpdate);
      editor.off("transaction", handleTransaction);
      editor.off("blur", handleBlur);
      editorDom.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      if (formatPainterApplyTimerRef.current) clearTimeout(formatPainterApplyTimerRef.current);
    };
  }, [cancelFormatPainter, editable, editor, formatPainterArmed, isGuest, t]);

  useEffect(() => {
    cancelFormatPainter();
  }, [cancelFormatPainter, editable, isGuest, note.id]);

  useEffect(() => {
    if (!formatPainterArmed) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelFormatPainter(true);
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [cancelFormatPainter, formatPainterArmed]);


  useImperativeHandle(
    ref,
    () => ({
      flushSave: () => {
        if (!editor) return;
        const title = isTitleComposingRef.current
          ? noteRef.current.title
          : titleRef.current?.value || noteRef.current.title;
        const mode = resolveEditorLifecycleSave({
          hasPendingContent: !!pendingSave.current,
          title,
          noteTitle: noteRef.current.title,
          lastEmittedTitle: lastEmittedTitleRef.current,
          isTitleComposing: isTitleComposingRef.current,
        });
        if (mode === "none") return;
        if (pendingSave.current) {
          clearTimeout(pendingSave.current.timer);
          pendingSave.current = null;
        }
        if (mode === "title") {
          lastEmittedTitleRef.current = title;
          onUpdateRef.current({ title, _noteId: noteRef.current.id });
          return;
        }
        const json = serializeEditorContentForPersistence(editor, noteRef.current.id);
        if (!json) return;
        const text = getEditorPlainTextForSave(editor, analysisCacheRef.current);
        lastEmittedTitleRef.current = title;
        onUpdateRef.current({
          content: json,
          contentText: text,
          title,
          _noteId: noteRef.current.id,
          _saveGeneration: ownContentRef.current.emit(noteRef.current.id, editor, json),
        });
      },
      discardPending: () => {
        // 切换编辑器时调用方已经自己 PUT 规范化内容，清掉 debounce 避免竞态
        if (pendingSave.current) {
          clearTimeout(pendingSave.current.timer);
          pendingSave.current = null;
        }
        if (derivedTimer.current) {
          clearTimeout(derivedTimer.current);
          derivedTimer.current = null;
        }
        editorRevisionGuardRef.current.invalidate();
        pendingSaveAckRef.current = null;
        // 调用方已取走当前内容：之后外部写回的早先正文要能载入，输入框里的标题视为已交出。
        ownContentRef.current.handOver(editor ? serializeEditorContentForPersistence(editor, noteRef.current.id) : null);
        lastEmittedTitleRef.current = titleRef.current?.value ?? lastEmittedTitleRef.current;
      },
      getSnapshot: () => {
        if (!editor) return null;
        const content = serializeEditorContentForPersistence(editor, noteRef.current.id);
        if (!content) return null;
        return {
          content,
          contentText: getEditorPlainTextForSave(editor, analysisCacheRef.current),
          title: titleRef.current?.value || noteRef.current.title,
        };
      },
      acknowledgeSave: (ack) => {
        pendingSaveAckRef.current = ack;
        ownContentRef.current.acknowledge(ack);
      },
      isReady: () => !!editor && !editor.isDestroyed,
      getAgentSelection: () => editor ? editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, "\n") : "",
      applyAgentEdits: (original, edits, provenance) => {
        if (!editor || editor.isDestroyed || !editor.isEditable) return false;
        const current = serializeEditorContentForPersistence(editor, noteRef.current.id);
        if (!current || !sameAgentSnapshot(current, original, "tiptap-json")) return false;
        try {
          applyAgentTiptapChanges(editor, edits, provenance);
          return true;
        } catch { return false; }
      },
      applyCjkTypography: (action) => {
        if (!editor || editor.isDestroyed || !editor.isEditable) return false;
        return applyTiptapCjkTypography(editor, action);
      },
      insertMarkdownAtCursor: (md: string) => {
        if (!editor || editor.isDestroyed) return false;
        try {
          const html = mdToFullHtml(md);
          return insertContentPreservingBlockEmbed(editor, html);
        } catch { return false; }
      },
      replaceSelectionWithMarkdown: (md: string) => {
        if (!editor || editor.isDestroyed || !editor.isEditable) return false;
        try {
          const html = mdToFullHtml(md);
          return editor.chain().focus().insertContent(html).run();
        } catch { return false; }
      },
      insertMarkdownAfterSelection: (md: string) => {
        if (!editor || editor.isDestroyed || !editor.isEditable) return false;
        try {
          const html = mdToFullHtml(md);
          const { to } = editor.state.selection;
          const resolved = editor.state.doc.resolve(to);
          const insertPos = resolved.depth >= 1 ? resolved.after(1) : to;
          return editor.chain().focus().insertContentAt(insertPos, html).run();
        } catch { return false; }
      },
      prependMarkdown: (md: string) => {
        if (!editor || editor.isDestroyed || !editor.isEditable) return false;
        try {
          const html = mdToFullHtml(md);
          return editor.chain().focus().insertContentAt(0, html).run();
        } catch { return false; }
      },
      appendMarkdown: (md: string) => {
        if (!editor || editor.isDestroyed) return false;
        try {
          const html = mdToFullHtml(md);
          const docEnd = editor.state.doc.content.size;
          editor.chain().insertContentAt(docEnd, html).run();
          return true;
        } catch { return false; }
      },
      undoLastEdit: () => {
        if (!editor || editor.isDestroyed || !editor.isEditable) return false;
        try {
          return editor.chain().focus().undo().run();
        } catch { return false; }
      },
      getCurrentSection: () => {
        if (!editor || editor.isDestroyed) return null;
        try {
          const doc = editor.state.doc;
          const cursorPos = editor.state.selection.from;
          const blocks: Array<{ pos: number; end: number; isHeading: boolean; level: number; text: string }> = [];
          let offset = 0;
          doc.forEach((node) => {
            const start = offset;
            const end = offset + node.nodeSize;
            blocks.push({
              pos: start,
              end,
              isHeading: node.type.name === "heading",
              level: Number(node.attrs?.level || 1),
              text: node.textContent || "",
            });
            offset = end;
          });
          if (blocks.length === 0) return null;
          let activeIdx = blocks.findIndex((b) => cursorPos >= b.pos && cursorPos <= b.end);
          if (activeIdx < 0) activeIdx = 0;
          let startIdx = activeIdx;
          let heading = "";
          let headingLevel = 7;
          for (let i = activeIdx; i >= 0; i -= 1) {
            if (blocks[i].isHeading) {
              startIdx = i;
              heading = blocks[i].text.trim();
              headingLevel = blocks[i].level;
              break;
            }
          }
          let endIdx = blocks.length;
          if (heading) {
            for (let i = startIdx + 1; i < blocks.length; i += 1) {
              if (blocks[i].isHeading && blocks[i].level <= headingLevel) {
                endIdx = i;
                break;
              }
            }
          } else {
            startIdx = Math.max(0, activeIdx - 4);
            endIdx = Math.min(blocks.length, activeIdx + 8);
          }
          const text = blocks.slice(startIdx, endIdx).map((b) => b.text).filter(Boolean).join("\n\n").slice(0, 10_000);
          return text ? { heading: heading || "当前段落", text } : null;
        } catch { return null; }
      },
      scrollToText: (snippet: string) => {
        if (!editor || editor.isDestroyed || !snippet.trim()) return false;
        const needle = snippet.trim().slice(0, 120);
        let found: { from: number; to: number } | null = null;
        editor.state.doc.descendants((node, pos) => {
          if (found || !node.isText || !node.text) return false;
          const idx = node.text.indexOf(needle);
          if (idx >= 0) {
            found = { from: pos + idx, to: pos + idx + needle.length };
            return false;
          }
          return true;
        });
        if (!found) return false;
        const target = found as { from: number; to: number };
        editor.chain().focus().setTextSelection(target).scrollIntoView().run();
        return true;
      },
      getDocumentLines: () => editor && !editor.isDestroyed ? readTiptapLines(editor) : null,
      revealLineRange: (range) => Boolean(editor) && revealTiptapLines(editor!, range, scrollContainerRef.current),
      applyLineEdits: (edits) => Boolean(editor) && applyTiptapLineEdits(editor!, edits),
    }),
    [editor],
  );

  useEffect(() => (editor ? watchTiptapContent(editor, () => noteRef.current.id) : undefined), [editor]);

  // 切换笔记时同步编辑器内容
  const lastSyncedNoteIdRef = useRef<string | null>(null);

  // BLOCK-LINKS-JUMP-01: 处理块级引用跳转
  useEffect(() => {
    if (!pendingBlockJump || !editor || !note) return;

    // 检查当前笔记是否是目标笔记
    if (note.id !== pendingBlockJump.targetNoteId) return;

    const { blockId, timestamp } = pendingBlockJump;
    let retryCount = 0;
    const maxRetries = 20;
    const retryInterval = 100; // 100ms

    const tryJump = () => {
      retryCount++;

      // 在编辑器容器内查找目标元素
      const container = editorScrollRef.current || scrollContainerRef.current;
      if (!container) return;

      const targetEl = container.querySelector(`[data-block-id="${blockId}"]`);

      if (targetEl) {
        // 找到目标元素，滚动到视图中
        targetEl.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });

        // 添加高亮效果
        targetEl.classList.add("block-link-highlight");

        // 2 秒后移除高亮
        setTimeout(() => {
          targetEl.classList.remove("block-link-highlight");
        }, 2000);

        // 清理 pendingBlockJump
        setPendingBlockJump(null);
      } else if (retryCount < maxRetries) {
        // 没找到，继续重试
        requestAnimationFrame(tryJump);
      } else {
        // 超时，显示提示
        toast.info(t("noteLink.blockNotFound", { defaultValue: "引用的标题块已不存在或尚未加载" }));
        setPendingBlockJump(null);
      }
    };

    // 开始尝试跳转
    requestAnimationFrame(tryJump);
  }, [pendingBlockJump, editor, note, t]);

  // 版本号单独变化时跟上新版本号；须排在下面的正文同步之前。
  useEffect(() => {
    ownContentRef.current.observe(note.id, note.content, note.version);
  }, [note.id, note.content, note.version]);

  useEffect(() => {
    const noteChanged = lastSyncedNoteIdRef.current !== note.id;
    const matchingAck = isMatchingTiptapSaveAck({
      noteChanged,
      noteId: note.id,
      noteVersion: note.version,
      noteContent: note.content,
      ack: pendingSaveAckRef.current,
    });
    if (matchingAck) pendingSaveAckRef.current = null;
    // 写回的是本编辑器早先发出的旧正文（回声晚于新输入、别的请求带回旧版本）时保留现状，
    // 尤其不能取消等待中的自动保存。
    const staleEcho = !noteChanged && !!editor && ownContentRef.current.isStaleEcho(
      note,
      editor,
      pendingSave.current !== null || editor.view.composing,
    );
    if (editor && (matchingAck || staleEcho)) {
      if (titleRef.current && shouldSyncTitleValue({
        inputValue: titleRef.current.value,
        noteTitle: note.title,
        isComposing: isTitleComposingRef.current,
        lastEmittedTitle: lastEmittedTitleRef.current,
      })) {
        titleRef.current.value = note.title;
      }
      return;
    }

    // 自动保存开始时，父组件会先把编辑器刚发出的内容同步回 activeNote。
    // 同笔记且原始 JSON 已与当前编辑器一致时无需再次修复或 setContent，
    // 否则会重置斜杠菜单、选区等正在进行的编辑器交互。
    if (
      editor
      && !noteChanged
      && note.content === JSON.stringify(editor.getJSON())
    ) {
      return;
    }

    // 切换笔记时立即清理旧的 debounce timer，防止旧笔记的保存请求泄漏
    if (pendingSave.current) {
      clearTimeout(pendingSave.current.timer);
      pendingSave.current = null;
    }
    if (derivedTimer.current) {
      clearTimeout(derivedTimer.current);
      derivedTimer.current = null;
    }
    if (editor) editorRevisionGuardRef.current.reset(note.id, editor);

    if (editor && note) {
      // 笔记切换时重置 lastEmitted 守卫（新笔记的 content 肯定要真正 setContent）
      if (noteChanged) {
        pendingSaveAckRef.current = null;
        lastSyncedNoteIdRef.current = note.id;
      }

      const parsed = parseContent(note.content);
      if (!isEquivalentTiptapDocument(editor, parsed)) {
        if (!noteChanged && editor.view.composing) {
          return;
        }
        const previousSelection = editor.state.selection;
        // 标记正在设置内容，阻止 onUpdate 触发保存
        isSettingContent.current = true;
        editor.commands.setContent(parsed, { emitUpdate: false });
        try {
          const docSize = editor.state.doc.content.size;
          const from = Math.max(0, Math.min(previousSelection.from, docSize));
          const to = Math.max(0, Math.min(previousSelection.to, docSize));
          const selection = TextSelection.between(
            editor.state.doc.resolve(from),
            editor.state.doc.resolve(to),
          );
          editor.view.dispatch(editor.state.tr.setSelection(selection));
        } catch {
          /* Keep Tiptap's fallback selection if the old text position no longer maps cleanly. */
        }
        // 等浏览器提交当前帧后再解锁，避免 setContent 的事务被当成用户编辑保存。
        const unlockSettingContent = () => {
          isSettingContent.current = false;
        };
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(unlockSettingContent);
        } else {
          setTimeout(unlockSettingContent, 0);
        }
      }
      if (!queueTiptapAnalysis(editor)) {
        wordStatsDisplayRef.current?.update(computeStats(getEditorPlainText(editor)));
        onHeadingsChange?.(extractHeadings(editor));
      }
      ownContentRef.current.adopt(note, editor);
    }
    // 标题等于自己发出的值时是回声，输入框里可能已经有更新的文字。
    if (titleRef.current && !isTitleComposingRef.current && (noteChanged || note.title !== lastEmittedTitleRef.current)) {
      titleRef.current.value = note.title;
    }
  }, [editor, note.id, note.content]);
  // editor 首次就绪时也要登记笔记身份，避免首个本地 ACK 被误判为切换笔记。
  //   ^^^^^^^^^^^^^^^^^^^^^^
  //   依赖含 content 的完整语义（更新版）：
  //
  //   父组件 EditorPane.handleUpdate 现在会把保存成功的 content 回填到 activeNote，
  //   这样切换编辑器 (MD ↔ RTE) 时双方都能看到最新内容。为避免本机保存 ACK
  //   把较新的未保存输入重放成旧内容，EditorPane 会在 REST ACK 到达时登记一次性
  //   noteId/version/generation/content 令牌，令牌精确匹配时跳过 setContent。
  //   自动保存发出的正文在 ACK 之前就会写回，回声还可能晚到，因此另由
  //   EditorOwnContent 记住本编辑器写出过的正文：写回的是旧内容时同样跳过。
  //
  //   触发时机：
  //   1) 本编辑器打字保存：回声或 ACK 是旧内容 → 不重放。
  //   2) 对侧编辑器保存后切回来：没有本地 ACK 令牌 → 正常 setContent。
  //   3) 版本恢复 / 切换笔记 / 外部修改：同上，走正常 setContent。

  // ---------- 标题单独同步 ----------
  //
  // 标题 input 是非受控的（`defaultValue={note.title}`），
  // 上面的主 effect 只在 [note.id, note.content] 变化时才会跑。
  // 当外部只改动 title（典型：点"AI 生成标题"按钮，后端返回新标题 → setActiveNote），
  // content 没变，主 effect 不触发，DOM 里的标题永远保持旧值——用户会以为
  //「AI 生成标题没生效」。这里加一个专用 effect 监听 note.title 即可。
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    if (shouldSyncTitleValue({
      inputValue: el.value,
      noteTitle: note.title,
      isComposing: isTitleComposingRef.current,
      lastEmittedTitle: lastEmittedTitleRef.current,
    })) {
      el.value = note.title;
    }
    if (!isTitleComposingRef.current) {
      lastEmittedTitleRef.current = note.title;
    }
  }, [note.title]);

  // 标题改为多行 textarea 后，根据实际内容高度自动撑开；同时覆盖标题相同但切换笔记的场景。
  useEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [note.id, note.title]);

  // API V4 plugins: this editor is the active one while it has focus, and selection changes reach their listeners.
  const pluginSlashCommands = usePluginSlashCommands();
  const pluginBridgeRef = useRef<ActiveEditorBridge | null>(null);
  useEffect(() => {
    if (!editor) return;
    const bridge: ActiveEditorBridge = {
      kind: "tiptap",
      noteId: note.id,
      getText: () => editor.getText(),
      getSelectionText: () => editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, "\n"),
      insertText: (text) => { editor.chain().focus().insertContent(text).run(); },
      tiptap: editor,
    };
    pluginBridgeRef.current = bridge;
    setActiveEditorBridge(bridge);
    const activate = () => setActiveEditorBridge(bridge);
    const selectionChanged = () => {
      if (!hasEditorEventListeners()) return;
      const { from, to } = editor.state.selection;
      emitEditorEvent("selection.change", { noteId: note.id, editor: "tiptap", from, to, text: editor.state.doc.textBetween(from, to, "\n") });
    };
    editor.on("focus", activate);
    editor.on("selectionUpdate", selectionChanged);
    return () => {
      editor.off("focus", activate);
      editor.off("selectionUpdate", selectionChanged);
      setActiveEditorBridge(null, bridge);
    };
  }, [editor, note.id]);
  const pluginSlashItems = pluginSlashCommands.map((command) => ({
    id: `plugin:${command.key}`, label: command.label, description: command.description || command.pluginId,
    icon: <Puzzle size={16} />, category: "插件", keywords: command.keywords || [],
    action: () => {
      const bridge = pluginBridgeRef.current;
      if (bridge) runPluginCallback(command.pluginId, "斜杠命令", () => command.run({ noteId: note.id, editor: bridge }));
    },
  }));

  // 组件卸载时清理 debounce timer
  useEffect(() => {
    const revisionGuard = editorRevisionGuardRef.current;
    return () => {
      if (pendingSave.current) {
        clearTimeout(pendingSave.current.timer);
        pendingSave.current = null;
      }
      if (derivedTimer.current) {
        clearTimeout(derivedTimer.current);
        derivedTimer.current = null;
      }
      revisionGuard.invalidate();
      pendingSaveAckRef.current = null;
      analysisControllerRef.current?.destroy();
      analysisControllerRef.current = null;
      analysisRequestRef.current = null;
      analysisCacheRef.current = null;
    };
  }, []);

  const openImageViewer = useCallback((targetSrc: string, targetAlt = "", targetPos?: number) => {
    if (!editor || !targetSrc) return;
    const images: FullscreenImageItem[] = [];
    const targets: EditorImageTarget[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== "image") return;
      const imageSrc = typeof node.attrs.src === "string" ? node.attrs.src : "";
      if (!imageSrc) return;
      const attrs = node.attrs as ImageNodeAttrs;
      const filename = getImageDownloadFilename(attrs);
      images.push({
        src: resolveAttachmentUrl(imageSrc),
        alt: typeof node.attrs.alt === "string" ? node.attrs.alt : "",
        filename,
        rotation: normalizeImageRotation(attrs.rotation),
        flipX: normalizeImageFlipX(attrs.flipX),
      });
      targets.push({
        imagePos: pos,
        originalSrc: imageSrc,
        filename,
        rotation: normalizeImageRotation(attrs.rotation),
        flipX: normalizeImageFlipX(attrs.flipX),
      });
    });
    const resolvedTarget = resolveAttachmentUrl(targetSrc);
    const positionIndex = typeof targetPos === "number"
      ? targets.findIndex((target) => target.imagePos === targetPos)
      : -1;
    const sourceIndex = images.findIndex((item) => item.src === targetSrc || item.src === resolvedTarget);
    const initialIndex = Math.max(0, positionIndex >= 0 ? positionIndex : sourceIndex);
    setImageViewer({
      noteId: note.id,
      document: editor.state.doc,
      images: images.length ? images : [{ src: resolvedTarget, alt: targetAlt }],
      targets: images.length ? targets : [null],
      initialIndex,
    });
  }, [editor, note.id]);

  useEffect(() => { setImageViewer(null); }, [note.id]);

  // 编辑态单击只选中图片，双击直达 Viewer；只读态单击直接查看。
  // 四角 resize handle 会拦截事件，不会误触发预览。
  useEffect(() => {
    if (!editor) return;

    const isEditorImage = (el: EventTarget | null): el is HTMLImageElement => {
      const node = el as HTMLElement | null;
      return !!node && node.tagName === "IMG" && !!node.closest(".ProseMirror");
    };

    const openPreview = (img: HTMLImageElement) => {
      const src = img.currentSrc || img.src || img.getAttribute("src") || "";
      if (!src) return;
      let pos: number | undefined;
      try { pos = editor.view.posAtDOM(img, 0); } catch { /* 使用 URL 匹配兜底 */ }
      openImageViewer(src, img.alt || "", pos);
    };

    const handleClick = (e: MouseEvent) => {
      if (!isEditorImage(e.target)) return;
      if (editable) return;
      openPreview(e.target as HTMLImageElement);
    };

    const handleDoubleClick = (e: MouseEvent) => {
      if (!isEditorImage(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      openPreview(e.target as HTMLImageElement);
    };

    const editorDom = editor.view.dom;
    editorDom.addEventListener("click", handleClick);
    editorDom.addEventListener("dblclick", handleDoubleClick);
    return () => {
      editorDom.removeEventListener("click", handleClick);
      editorDom.removeEventListener("dblclick", handleDoubleClick);
    };
  }, [editor, editable, openImageViewer]);

  const getSelectedImageAttrs = useCallback((): ImageNodeAttrs | null => {
    if (!editor || !editor.isActive("image")) return null;
    return editor.getAttributes("image") as ImageNodeAttrs;
  }, [editor]);

  const handlePreviewSelectedImage = useCallback(() => {
    const attrs = getSelectedImageAttrs();
    const src = typeof attrs?.src === "string" ? attrs.src : "";
    if (!src) return;
    openImageViewer(
      src,
      typeof attrs?.alt === "string" ? attrs.alt : "",
      editor?.state.selection.from,
    );
  }, [editor, getSelectedImageAttrs, openImageViewer]);

  const handleDownloadSelectedImage = useCallback(async () => {
    const attrs = getSelectedImageAttrs();
    const src = typeof attrs?.src === "string" ? attrs.src : "";
    if (!src) return;
    const resolvedSrc = resolveAttachmentUrl(src);
    const filename = getImageDownloadFilename(attrs ?? {});
    try {
      if (isAndroidNative() || src.startsWith("data:") || src.startsWith("blob:")) {
        await saveImageBlobSource(resolvedSrc, filename);
        toast.success(t("tiptap.imageDownloadSuccess", { defaultValue: "图片已保存" }));
      } else {
        await downloadAttachment(resolvedSrc, filename);
      }
    } catch (err) {
      console.error("Download image failed:", err);
      toast.error(t("tiptap.imageDownloadFailed", { defaultValue: "图片下载失败" }));
    }
  }, [getSelectedImageAttrs, t]);

  const handleViewerDownload = useCallback(async (item: FullscreenImageItem) => {
    const filename = item.filename || "nowen-image.png";
    if (isAndroidNative() || item.src.startsWith("data:") || item.src.startsWith("blob:")) {
      await saveImageBlobSource(item.src, filename);
      toast.success(t("tiptap.imageDownloadSuccess", { defaultValue: "图片已保存" }));
      return;
    }
    await downloadAttachment(item.src, filename);
  }, [t]);

  const handleLocalizeSelectedImage = useCallback(async () => {
    if (!editor || localizingSelectedImage) return;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.imageLocalizeFailed", { defaultValue: "网络图片转存失败" }));
      return;
    }
    const selection = editor.state.selection;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== "image") return;
    const originalSrc = String(selection.node.attrs.src || "").trim();
    if (!shouldLocalizeUrl(originalSrc)) return;
    const preferredPos = selection.from;

    setLocalizingSelectedImage(true);
    toast.info(t("tiptap.imageLocalizing", { defaultValue: "正在转存网络图片..." }));
    try {
      const result = await api.attachments.importRemoteImage(currentNote.id, originalSrc, "image-action");
      if (editor.isDestroyed) return;
      let targetPos: number | null = null;
      const preferredNode = editor.state.doc.nodeAt(preferredPos);
      if (isImageReplaceTargetNode(preferredNode) && String(preferredNode.attrs.src || "") === originalSrc) {
        targetPos = preferredPos;
      } else {
        const matches: number[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "image" && String(node.attrs.src || "") === originalSrc) matches.push(pos);
        });
        if (matches.length === 1) targetPos = matches[0];
      }
      if (targetPos == null) {
        toast.error(t("tiptap.imageLocalizeTargetChanged", { defaultValue: "原图片位置已变化，请重新选择后转存" }));
        return;
      }
      const targetNode = editor.state.doc.nodeAt(targetPos);
      if (!isImageReplaceTargetNode(targetNode)) return;
      let transaction = editor.state.tr.setNodeMarkup(targetPos, undefined, { ...targetNode.attrs, src: result.url });
      try { transaction = transaction.setSelection(NodeSelection.create(transaction.doc, targetPos)); } catch {}
      editor.view.dispatch(transaction.scrollIntoView());
      toast.success(t("tiptap.imageLocalizeSuccess", { defaultValue: "网络图片已转存为本地附件" }));
    } catch (error) {
      console.error("Localize selected image failed:", error);
      const detail = (error as Error)?.message || "";
      toast.error(detail || t("tiptap.imageLocalizeFailed", { defaultValue: "网络图片转存失败" }));
    } finally {
      setLocalizingSelectedImage(false);
    }
  }, [editor, localizingSelectedImage, t]);

  const selectedImageCanLocalize = (() => {
    if (!editor) return false;
    const selection = editor.state.selection;
    return selection instanceof NodeSelection
      && selection.node.type.name === "image"
      && shouldLocalizeUrl(String(selection.node.attrs.src || ""));
  })();

  const handleCopySelectedImageSrc = useCallback(async () => {
    const attrs = getSelectedImageAttrs();
    const origin = getImageCopyOrigin(
      getServerUrl(),
      typeof window !== "undefined" ? window.location.origin : "",
      isNativeClientRuntime(),
    );
    const src = getImageCopySource(attrs ?? {}, origin);
    if (!src) return;
    const ok = await copyText(src);
    if (ok) {
      toast.success(t("tiptap.imageAddressCopied", { defaultValue: "已复制图片地址" }));
    } else {
      toast.error(t("tiptap.copySelectionFail"));
    }
  }, [getSelectedImageAttrs, t]);

  const handleReplaceSelectedImage = useCallback(() => {
    if (!editor) return;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.imageReplaceFailed", { defaultValue: "替换图片失败" }));
      return;
    }
    const attrs = getSelectedImageAttrs();
    if (!attrs?.src) return;
    const imagePos = editor.state.selection.from;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*,.heic,.heif";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (!(await resolvePhotoUploadMime(file)).startsWith("image/")) {
        toast.error(t("tiptap.imageFileInvalid", { defaultValue: "请选择图片文件" }));
        return;
      }
      setReplacingImage(true);
      toast.info(t("tiptap.imageReplacing", { defaultValue: "正在替换图片..." }));
      api.attachments.upload(currentNote.id, file)
        .then((res) => {
          if (res.category !== "image") {
            throw new Error("uploaded file is not an image");
          }
          const targetNode = editor.state.doc.nodeAt(imagePos);
          if (!isImageReplaceTargetNode(targetNode)) {
            toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后替换" }));
            return;
          }
          editor
            .chain()
            .focus()
            .setNodeSelection(imagePos)
            .updateAttributes("image", buildReplacedImageAttrs(targetNode.attrs as ImageNodeAttrs, res.url))
            .run();
          toast.success(t("tiptap.imageReplaceSuccess", { defaultValue: "图片已替换" }));
        })
        .catch((err) => {
          console.error("Replace image failed:", err);
          toast.error(t("tiptap.imageReplaceFailed", { defaultValue: "替换图片失败" }));
        })
        .finally(() => setReplacingImage(false));
    };
    input.click();
  }, [editor, getSelectedImageAttrs, t]);

  const handleDeleteSelectedImage = useCallback(() => {
    if (!editor) return;
    editor.chain().focus().deleteSelection().run();
    setImageBubble((b) => (b.open ? { ...b, open: false } : b));
  }, [editor]);

  const openImageEditorTarget = useCallback((target: EditorImageTarget) => {
    if (!editor || !editable) return;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.imageEditOpenFailed", { defaultValue: "无法编辑图片" }));
      return;
    }
    const imagePos = resolveEditorImageTargetPosition(editor, target);
    if (imagePos == null) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后编辑" }));
      return;
    }
    const node = editor.state.doc.nodeAt(imagePos);
    if (!isImageReplaceTargetNode(node)) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后编辑" }));
      return;
    }
    const attrs = node.attrs as ImageNodeAttrs;
    const originalSrc = String(attrs.src || "");
    if (!originalSrc) return;
    if (isSvgImageSource(originalSrc)) {
      toast.info(t("tiptap.imageEditSvgUnsupported", { defaultValue: "SVG 暂不支持编辑" }));
      return;
    }
    setImageEditDialog({
      open: true,
      src: resolveAttachmentUrl(originalSrc),
      originalSrc,
      filename: getImageDownloadFilename(attrs),
      imagePos,
      initialRotation: normalizeImageRotation(attrs.rotation),
      initialFlipX: normalizeImageFlipX(attrs.flipX),
    });
    setImageBubble((b) => (b.open ? { ...b, open: false } : b));
  }, [editable, editor, t]);

  const handleEditSelectedImage = useCallback(() => {
    if (!editor) return;
    const selection = editor.state.selection;
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== "image") return;
    const attrs = selection.node.attrs as ImageNodeAttrs;
    const originalSrc = String(attrs.src || "");
    if (!originalSrc) return;
    openImageEditorTarget({
      imagePos: selection.from,
      originalSrc,
      filename: getImageDownloadFilename(attrs),
      rotation: normalizeImageRotation(attrs.rotation),
      flipX: normalizeImageFlipX(attrs.flipX),
    });
  }, [editor, openImageEditorTarget]);

  const handleSaveEditedImage = useCallback(async (blob: Blob) => {
    if (!editor || !imageEditDialog) return false;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.imageEditSaveFailed", { defaultValue: "图片保存失败" }));
      throw new Error("missing note id");
    }
    const targetIdentity = {
      imagePos: imageEditDialog.imagePos,
      originalSrc: imageEditDialog.originalSrc,
    };
    if (resolveEditorImageTargetPosition(editor, targetIdentity) == null) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后编辑" }));
      return false;
    }
    toast.info(t("tiptap.imageEditUploading", { defaultValue: "正在保存编辑后的图片..." }));
    const file = editedImageBlobToFile(blob, imageEditDialog.filename);
    const res = await api.attachments.upload(currentNote.id, file);
    if (res.category !== "image") {
      throw new Error("uploaded file is not an image");
    }
    if (editor.isDestroyed) return false;
    const targetPos = resolveEditorImageTargetPosition(editor, targetIdentity);
    if (targetPos == null) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后替换" }));
      return false;
    }
    const targetNode = editor.state.doc.nodeAt(targetPos);
    if (!isImageReplaceTargetNode(targetNode)) {
      toast.error(t("tiptap.imageReplaceTargetChanged", { defaultValue: "原图片位置已变化，请重新选择图片后替换" }));
      return false;
    }
    let transaction = editor.state.tr.setNodeMarkup(
      targetPos,
      undefined,
      buildEditedImageAttrs(targetNode.attrs as ImageNodeAttrs, res.url),
    );
    try { transaction = transaction.setSelection(NodeSelection.create(transaction.doc, targetPos)); } catch {}
    editor.view.dispatch(transaction.scrollIntoView());
    toast.success(t("tiptap.imageEditSaveSuccess", { defaultValue: "图片已保存" }));
    return true;
  }, [editor, imageEditDialog, t]);

  const handleSetSelectedImageSize = useCallback((ratio: number | null) => {
    if (!editor) return;
    if (ratio == null) {
      editor.chain().focus().updateAttributes("image", { width: null, height: null }).run();
      setImageSizeMenuOpen(false);
      return;
    }
    const root = editor.view.dom as HTMLElement;
    const contentWidth = root.clientWidth || 640;
    const target = Math.round(contentWidth * ratio);
    editor.chain().focus().updateAttributes("image", { width: target }).run();
    setImageSizeMenuOpen(false);
  }, [editor]);

  // 动态切换编辑器的可编辑状态
  useEffect(() => {
    if (editor) {
      // setEditable 默认会触发 onUpdate。打开笔记和切换权限都不应回写旧正文。
      editor.setEditable(editable, false);
      publishEditorEditable(editor);
    }
  }, [editor, editable]);

  // ---------- 链接编辑：弹项目统一 prompt 弹窗，工具栏 & 链接气泡共用 ----------
  // 抽成共享回调避免两处重复 ~40 行 prompt + 解析 + apply 逻辑。
  // 输入框支持 markdown.com.cn 标准 `https://x.com "标题"` 写法，
  // 解析时把空格后的 "..." 部分作为 link mark 的 title 属性。
  // range 参数：hover 触发时传入该 link 在文档里的位置，先切换选区再读取/修改；
  //   caret 触发时不传，使用当前选区原语义不变。
  const openLinkEditor = useCallback(async (range?: { from: number; to: number }) => {
    if (!editor) return;
    if (range && range.from < range.to) {
      editor.chain().focus().setTextSelection(range).run();
    }
    const { from, to, empty } = editor.state.selection;
    const previousAttrs = editor.getAttributes("link") as { href?: string; title?: string | null };
    const previous = previousAttrs?.href ?? "";
    const previousTitle = previousAttrs?.title ?? "";
    const defaultValue = previous
      ? previousTitle
        ? `${previous} "${previousTitle}"`
        : previous
      : "https://";

    const url = await promptDialog({
      title: t("tiptap.link"),
      placeholder: 'https://example.com  或  https://example.com "标题"',
      defaultValue,
      confirmText: t("common.confirm"),
      cancelText: t("common.cancel"),
      allowEmpty: true, // 空字符串 = 移除链接，必须开
    });
    if (url == null) return;

    const trimmed = url.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }

    const match = trimmed.match(/^(\S+)(?:\s+"([^"]*)")?$/);
    const rawHref = (match?.[1] ?? trimmed).trim();
    const linkTitle = match?.[2] ?? null;

    const safe = /^(https?:|mailto:|tel:|\/|#)/i.test(rawHref)
      ? rawHref
      : `https://${rawHref}`;

    const attrs: { href: string; title?: string | null } = { href: safe };
    if (linkTitle) attrs.title = linkTitle;

    if (empty) {
      // 光标在已有链接里：先扩到整段链接再 setLink，覆盖现有 mark
      // 完全空选区且不在链接上：直接插入 URL 文本并打 mark
      if (editor.isActive("link")) {
        editor.chain().focus().extendMarkRange("link").setLink(attrs).run();
      } else {
        editor
          .chain()
          .focus()
          .insertContent({
            type: "text",
            text: rawHref,
            marks: [{ type: "link", attrs }],
          })
          .run();
      }
    } else {
      editor.chain().focus().setTextSelection({ from, to }).extendMarkRange("link").setLink(attrs).run();
    }
  }, [editor, t]);

  // 取消链接：扩到 link mark 范围后 unsetLink。
  // range 参数：hover 触发时传入该 link 位置，避免“鼠标在链接上但光标不在”时静默失败。
  const removeLink = useCallback((range?: { from: number; to: number }) => {
    if (!editor) return;
    if (range && range.from < range.to) {
      editor.chain().focus().setTextSelection(range).extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
  }, [editor]);

  // 打开链接：在新窗口/新标签页里打开 href
  const openLinkUrl = useCallback((href: string) => {
    if (!href) return;
    window.open(href, "_blank", "noopener,noreferrer");
  }, []);

  // ---------- 手动选区气泡菜单定位 ----------
  // 监听 selectionUpdate / blur，计算浮动菜单坐标（fixed 定位，视口坐标）
  //
  // 触屏避让策略（2026-05-18，按用户反馈"系统复制菜单遮挡选区工具栏"修复）：
  //   Android / iOS 长按文本时系统会自动弹原生 ActionMode（剪切/复制/全选/朗读），
  //   默认显示在**选区上方**。我们的自定义气泡也默认放上方，两者会精确重叠。
  //   - 检测最近一次 pointer 事件 type 是否为 "touch"（350ms 内）；
  //   - 若是，则气泡放在**选区下方**（top = bottom + 8），错开系统菜单；
  //   - 若选区已经接近视口底部，则贴住可视区域底部，不再回到系统菜单所在的上方；
  //   - 鼠标 / 桌面端依然按"上方居中"逻辑，不变。
  const lastTouchAtRef = useRef<number>(0);
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === "touch") lastTouchAtRef.current = Date.now();
    };
    window.addEventListener("pointerdown", onPointer, { passive: true });
    window.addEventListener("pointerup", onPointer, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("pointerup", onPointer);
    };
  }, []);

  useEffect(() => {
    if (!editor) return;

    /**
     * 根据选区矩形计算气泡位置：
     *   - desktop / 鼠标：上方居中（top = rect.top - 44）
     *   - 触屏：下方居中（top = rect.bottom + 8），错开系统 ActionMode
     *   - 触屏 & 选区贴近视口底部：贴住可视区域底部
     */
    const placeBubble = (rect: { top: number; bottom: number; left: number; right: number; width: number }, bubbleHeight = 40, bubbleWidth = 220) => {
      const visualViewport = window.visualViewport;
      const isNativeAndroidSurface = document.documentElement.getAttribute("data-native") === "android";
      return resolveEditorBubblePosition({
        anchorTop: rect.top,
        anchorBottom: rect.bottom,
        centerX: rect.left + rect.width / 2,
        bubbleHeight,
        bubbleWidth,
        viewportTop: visualViewport?.offsetTop ?? 0,
        viewportLeft: visualViewport?.offsetLeft ?? 0,
        viewportWidth: visualViewport?.width ?? window.innerWidth,
        viewportHeight: visualViewport?.height ?? window.innerHeight,
        // Android long-press selection can arrive after the old 800ms pointer window.
        touchLayout: isNativeAndroidSurface || Date.now() - lastTouchAtRef.current < 800,
      });
    };

    const getImageSelectionRect = (pos: number) => {
      const node = editor.view.nodeDOM(pos);
      const el = node instanceof Element ? node : node?.parentElement ?? null;
      const wrapper = el?.classList.contains("resizable-image-wrapper")
        ? el
        : el?.closest?.(".resizable-image-wrapper");
      const target = wrapper ?? el?.querySelector?.("img") ?? el;
      return target instanceof Element ? target.getBoundingClientRect() : null;
    };

    const updateBubble = () => {
      const { state, view } = editor;
      const { selection } = state;
      const { from, to, empty } = selection;

      // 编辑器失焦时关闭文本气泡；图片选区保留操作入口。
      if (!view.hasFocus()) {
        setBubble(b => b.open ? { ...b, open: false } : b);
        // The mobile image sheet deliberately blurs the editor to hide the keyboard.
        // Attribute updates retain its image selection and must keep the sheet open.
        if (!shouldKeepImageActionsOpenOnBlur(selection)) {
          setImageBubble(b => b.open ? { ...b, open: false } : b);
        }
        setLinkBubble(b => b.open ? { ...b, open: false } : b);
        setTableBubble(b => b.open ? { ...b, open: false } : b);
        return;
      }

      const selectionKind: BubbleSelectionKind = empty
        ? "empty"
        : selection instanceof CellSelection
          ? "cell"
          : selection instanceof NodeSelection && selection.node.type.name === "image"
            ? "image"
            : selection instanceof TextSelection
              ? "text"
              : "other";
      const selectedText = selectionKind === "text"
        ? state.doc.textBetween(from, to, " ")
        : "";
      const bubbleKind = resolveEditorBubbleKind({
        selectionKind,
        tableActive: editor.isActive("table"),
        linkActive: editor.isActive("link"),
        hasVisibleText: selectedText.trim().length > 0,
      });

      // 空选区 → 文本/图片格式化气泡都关，但若光标停在链接里，显示链接气泡
      if (empty) {
        setBubble(b => b.open ? { ...b, open: false } : b);
        setImageBubble(b => b.open ? { ...b, open: false } : b);

        // 光标在表格里 → 显示表格操作气泡（独立于 link 气泡，因为表格里基本不会有 link）
        if (bubbleKind === "table") {
          // 用当前光标位置所在 <td>/<th> 的 DOM 作为锚定矩形
          let cellEl: HTMLElement | null = null;
          try {
            const dom = view.domAtPos(from).node as Node | null;
            const el = dom instanceof Element ? dom : dom?.parentElement ?? null;
            cellEl = el?.closest?.("td, th") as HTMLElement | null;
          } catch { /* ignore */ }
          if (cellEl) {
            const cellRect = cellEl.getBoundingClientRect();
            const { top } = placeBubble(cellRect, 40, 360);
            const cx = cellRect.left + cellRect.width / 2;
            const left = Math.max(8, Math.min(cx - 180, window.innerWidth - 370));
            const cellText = cellEl.textContent?.trim() || "";
            setTableBubble({ open: true, top, left, cellText });
          } else {
            setTableBubble(b => b.open ? { ...b, open: false } : b);
          }
        } else {
          setTableBubble(b => b.open ? { ...b, open: false } : b);
        }

        if (bubbleKind === "table") {
          setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
          return;
        }

        if (bubbleKind === "link") {
          // 取整段 link mark 的范围用于定位（光标位置矩形是零宽，定位会偏）
          const $pos = state.doc.resolve(from);
          const linkType = state.schema.marks.link;
          // resolvedPos.marks() 给当前位置的所有 mark；找 link 后用 mark.attrs.href
          const linkMark = $pos.marks().find((m: any) => m.type === linkType);
          if (!linkMark) {
            // isActive("link") 也会被待用标记（storedMarks）触发，例如表情扩展替换 📎 后把链接留在待用标记里。
            // 此时光标处并没有链接：既不弹气泡，也不能拿 undefined 去比较 mark。
            setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
            return;
          }
          const href = (linkMark?.attrs as { href?: string } | undefined)?.href ?? "";
          // ProseMirror 没有 getMarkRange 在 Node 上，但 Tiptap 在选区方法里有；
          // 这里用 textBetween 反查 + 从当前位置向左右扩展找 mark 边界，避免引入新依赖
          let start = from;
          let end = from;
          // 向左扩
          while (start > 0) {
            const prevPos = state.doc.resolve(start - 1);
            if (prevPos.marks().some((m: any) => m.type === linkType && m.eq(linkMark!))) {
              start -= 1;
            } else break;
          }
          // 向右扩
          while (end < state.doc.content.size) {
            const nextPos = state.doc.resolve(end);
            if (nextPos.marks().some((m: any) => m.type === linkType && m.eq(linkMark!))) {
              end += 1;
            } else break;
          }

          // 链接气泡用整段 link rect + 光标 x（避免长链接换行时居中偏到行中点）
          const linkRect = posToDOMRect(view, start, end);
          const caretRect = posToDOMRect(view, from, from);
          const { top } = placeBubble(linkRect, 40, 280);
          const cx = caretRect.left; // 光标 x（零宽矩形，left===right）
          // 气泡宽度约 280px，居中减半，并夹到视口内
          const left = Math.max(8, Math.min(cx - 140, window.innerWidth - 290));
          // 附件链接需要 filename：从 DOM 上的 <a download="..."> 属性取——
          // ProseMirror 在 link mark attrs 里不存 download，但渲染出的 DOM
          // 节点上保留了。用 view.domAtPos 拿到包裹文本的 anchor 元素。
          let filename = "";
          try {
            const dom = view.domAtPos(from).node as Node | null;
            const el = dom instanceof Element ? dom : dom?.parentElement ?? null;
            const anchor = el?.closest?.("a") as HTMLAnchorElement | null;
            filename = anchor?.getAttribute("download") ?? "";
          } catch { /* 取不到就空，下载时降级用 URL 末尾段 */ }
          setLinkBubble({ open: true, top, left, href, filename, source: "caret", from: start, to: end });
        } else {
          // 仅关闭 caret 触发的气泡，hover 触发的留给 mouse 事件去关
          setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
        }
        return;
      }

      // 有选区 → 关闭 caret 链接气泡（hover 的不动），走原有文本/图片气泡逻辑
      setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
      // CellSelection owns the table bubble. A TextSelection inside a cell stays textual.
      if (bubbleKind === "table") {
        setBubble(b => b.open ? { ...b, open: false } : b);
        setImageBubble(b => b.open ? { ...b, open: false } : b);
        const rect = posToDOMRect(view, from, to);
        const { top } = placeBubble(rect, 40, 360);
        const cx = rect.left + rect.width / 2;
        const left = Math.max(8, Math.min(cx - 180, window.innerWidth - 370));
        // TABLE-CELL-SMART-ACTIONS-01: 提取选区所在单元格文本
        let cellText = "";
        try {
          const dom = view.domAtPos(from).node as Node | null;
          const el = dom instanceof Element ? dom : dom?.parentElement ?? null;
          const cell = el?.closest?.("td, th") as HTMLElement | null;
          cellText = cell?.textContent?.trim() || "";
        } catch { /* ignore */ }
        setTableBubble({ open: true, top, left, cellText });
        return;
      } else {
        setTableBubble(b => b.open ? { ...b, open: false } : b);
      }

      if (bubbleKind === "image") {
        // 图片选区 → 显示图片尺寸气泡
        setBubble(b => b.open ? { ...b, open: false } : b);
        const rect = getImageSelectionRect(from) ?? posToDOMRect(view, from, to);
        const { top, left } = getImageToolbarPosition(rect, {
          width: window.innerWidth,
          height: window.innerHeight,
        });
        setImageBubble({ open: true, top, left });
      } else {
        // 文本选区 → 格式刷待应用期间不弹格式化气泡，避免遮挡目标选区
        if (formatPainterRef.current) {
          setBubble(b => b.open ? { ...b, open: false } : b);
          return;
        }
        setImageBubble(b => b.open ? { ...b, open: false } : b);
        // 若文本长度为 0（全是不可见字符）也跳过
        const text = selectedText;
        if (!text.trim().length) {
          setBubble(b => b.open ? { ...b, open: false } : b);
          setSelectedTextAction(null);
          return;
        }
        setSelectedTextAction(findTextAction(text));
        const rect = posToDOMRect(view, from, to);
        const { top, left } = placeBubble(rect, 40, 600);
        setBubble({ open: true, top, left });
      }
    };

    const onBlur = () => {
      // 延迟一帧关闭，避免点击气泡菜单按钮时因 blur 而菜单消失
      requestAnimationFrame(() => {
        if (!editor.view.hasFocus()) {
        // 如果焦点移到了弹窗内（如字号/颜色选择器），不关闭气泡菜单
          const ae = document.activeElement;
          if (ae && ae !== document.body && (ae as Element).closest?.('[data-popover]')) return;
          setBubble(b => b.open ? { ...b, open: false } : b);
          if (!shouldKeepImageActionsOpenOnBlur(editor.state.selection)) {
            setImageBubble(b => b.open ? { ...b, open: false } : b);
          }
          // 只关 caret 触发的链接气泡；hover 气泡不依赖编辑器 focus
          setLinkBubble(b => (b.open && b.source === "caret") ? { ...b, open: false } : b);
          setTableBubble(b => b.open ? { ...b, open: false } : b);
        }
      });
    };

    editor.on("selectionUpdate", updateBubble);
    editor.on("blur", onBlur);

    // ---- hover 触发链接气泡 ----
    // ProseMirror 的编辑器 DOM 不适合用 React 合成事件（需要给 contentEditable
    // 外部跳过事件体系），直接原生 addEventListener。用事件委派，在父 dom 上听
    // mouseover/mouseout，用 closest('a[href]') 过滤。
    const editorDom = editor.view.dom as HTMLElement;
    const ATTACHMENT_RE = /^\/api\/attachments\/[0-9a-fA-F-]{36}/;

    const showBubbleForAnchor = (anchor: HTMLAnchorElement) => {
      const href = anchor.getAttribute("href") || "";
      if (!href) return;
      // 附件链接优先用 download 属性；拿不到就从链接文本“📎 名字 (大小)”里抠
      let filename = anchor.getAttribute("download") || "";
      if (!filename && ATTACHMENT_RE.test(href)) {
        const txt = anchor.textContent || "";
        const m = txt.match(/📎\s*(.+?)\s*\([^)]*\)\s*$/);
        filename = m ? m[1] : txt.replace(/^📎\s*/, "");
      }
      const rect = anchor.getBoundingClientRect();
      const { top } = placeBubble(rect, 40, 280);
      // 与 caret 路径一致：气泡约 280宽，以链接横中为准，夹到视口内
      const cx = rect.left + rect.width / 2;
      const left = Math.max(8, Math.min(cx - 140, window.innerWidth - 290));
      // 从 anchor DOM 反查 ProseMirror 位置，再沿 link mark 向两侧扩到边界。
      // 拿不到位置就记 0/0，点击动作时会降级走原选区逻辑。
      let from = 0, to = 0;
      try {
        const view = editor.view;
        const pos = view.posAtDOM(anchor, 0);
        if (pos >= 0) {
          const linkType = view.state.schema.marks.link;
          let s = pos, e = pos;
          while (s > 0) {
            const $p = view.state.doc.resolve(s - 1);
            if ($p.marks().some((m: any) => m.type === linkType && m.attrs.href === href)) s -= 1;
            else break;
          }
          while (e < view.state.doc.content.size) {
            const $p = view.state.doc.resolve(e);
            if ($p.marks().some((m: any) => m.type === linkType && m.attrs.href === href)) e += 1;
            else break;
          }
          from = s; to = e;
        }
      } catch { /* 位置定不住就保持 0/0 */ }
      setLinkBubble({ open: true, top, left, href, filename, source: "hover", from, to });
    };

    const onMouseOver = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || !editorDom.contains(anchor)) return;
      // hover 中取消待关闭
      if (linkHoverCloseTimer.current) {
        clearTimeout(linkHoverCloseTimer.current);
        linkHoverCloseTimer.current = null;
      }
      showBubbleForAnchor(anchor);
    };

    const onMouseOut = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      // relatedTarget 仍在同一个 anchor 里（跨子节点移动）不算离开
      const next = e.relatedTarget as Node | null;
      if (next && anchor.contains(next)) return;
      // 延迟关闭，给鼠标从链接过渡到气泡留缓冲期
      if (linkHoverCloseTimer.current) clearTimeout(linkHoverCloseTimer.current);
      linkHoverCloseTimer.current = setTimeout(() => {
        setLinkBubble(b => (b.open && b.source === "hover") ? { ...b, open: false } : b);
      }, 150);
    };

    editorDom.addEventListener("mouseover", onMouseOver);
    editorDom.addEventListener("mouseout", onMouseOut);

    return () => {
      editor.off("selectionUpdate", updateBubble);
      editor.off("blur", onBlur);
      editorDom.removeEventListener("mouseover", onMouseOver);
      editorDom.removeEventListener("mouseout", onMouseOut);
      if (linkHoverCloseTimer.current) {
        clearTimeout(linkHoverCloseTimer.current);
        linkHoverCloseTimer.current = null;
      }
    };
  }, [editor]);

  // Provide a deterministic outline scroll callback to the parent.
  // Selection updates and scrolling have one owner each: ProseMirror receives a
  // non-scrolling transaction, then the actual editor container is moved exactly once.
  useEffect(() => {
    if (!editor) return;
    const scrollTo = (pos: number) => {
      if (editor.isDestroyed) return;
      const docSize = editor.state.doc.content.size;
      const clamped = Math.max(0, Math.min(docSize, pos));
      const requestId = ++outlineScrollRequestRef.current;

      try {
        const selection = TextSelection.near(editor.state.doc.resolve(clamped), 1);
        editor.view.dispatch(editor.state.tr.setSelection(selection));
      } catch {
        // A stale outline position can briefly exist while the heading list updates.
        return;
      }

      // Focusing through Tiptap commands may invoke ProseMirror's nearest-edge scrolling.
      // Focus the DOM directly and explicitly prevent that implicit first scroll.
      try {
        editor.view.dom.focus({ preventScroll: true });
      } catch {
        editor.view.focus();
      }

      requestAnimationFrame(() => {
        if (editor.isDestroyed || requestId !== outlineScrollRequestRef.current) return;
        const container = scrollContainerRef.current || editorScrollRef.current;
        if (!container) return;

        const nodeDom = editor.view.nodeDOM(clamped);
        const nodeElement = nodeDom instanceof HTMLElement
          ? nodeDom
          : nodeDom?.parentElement ?? null;
        let target = nodeElement?.matches("h1, h2, h3, h4, h5, h6")
          ? nodeElement
          : nodeElement?.closest<HTMLElement>("h1, h2, h3, h4, h5, h6") ?? null;

        if (!target) {
          const fallbackPos = Math.min(docSize, clamped + 1);
          const dom = editor.view.domAtPos(fallbackPos);
          const fallbackElement = dom.node instanceof HTMLElement
            ? dom.node
            : dom.node.parentElement;
          target = fallbackElement?.matches("h1, h2, h3, h4, h5, h6")
            ? fallbackElement
            : fallbackElement?.closest<HTMLElement>("h1, h2, h3, h4, h5, h6") ?? null;
        }
        if (!target) return;

        scrollOutlineTargetIntoView({
          container,
          target,
          topOverlay: outlineToolbarRef.current,
          gap: 24,
          behavior: "smooth",
        });
      });
    };
    onEditorReady?.(scrollTo);
    return () => {
      outlineScrollRequestRef.current += 1;
    };
  }, [editor, onEditorReady]);

  // 外部搜索关键词高亮与定位逻辑见 searchOpen 声明之后（与 SearchReplacePanel 联动，避免挂载时清空高亮）。

  /**
   * 桌面端格式菜单桥（macOS 原生菜单 / 快捷键 → Tiptap）
   * ----------------------------------------------------------------
   * 监听 window "nowen:format" 自定义事件，由 `useDesktopMenuBridge`（App.tsx）
   * 在收到 Electron 主进程 "menu:format" IPC 时派发。payload 形如：
   *   { mark: "bold" | "italic" | "underline" | "strike" | "code" }
   *   { node: "heading", level: 1..6 }
   *   { node: "paragraph" }
   *   { align: "left" | "center" }（ShortcutRuntimeBridge 的 Ctrl/Cmd+L、Ctrl/Cmd+E）
   *
   * 为什么直接监听 window 事件（而不是通过 ref 暴露 runFormat）：
   *   - editor 是 TiptapEditor 闭包内变量，穿 ref 会污染 NoteEditorHandle 合约；
   *   - EditorPane 同一时刻只会渲染一个 TiptapEditor（MD/HTML 模式时不挂载），
   *     不存在多实例竞态；即使在 RTE 模式下也只有一个 subscription；
   *   - 当编辑器未挂载（切到 MD 模式），格式菜单本就应该无响应——
   *     没有 subscriber 自然 no-op，语义正确。
   *
   * 只在 editable 且 editor 已就绪时生效；editor 未就绪 / 只读模式下忽略，避免
   * `chain()` 在被销毁的 view 上报错。
   */
  useEffect(() => {
    if (!editor || !editable) return;
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<FormatMenuPayload>).detail;
      if (!detail || editor.isDestroyed) return;
      // 分屏时另一个编辑器有焦点就不处理，见 shouldHandleFormatEvent。
      if (!shouldHandleFormatEvent(editor.view.dom)) return;

      const chain = editor.chain().focus();
      if (detail.align === "left" || detail.align === "center") {
        chain.setTextAlign(detail.align).run();
        return;
      }
      if (detail.color === "text") {
        const currentColor = editor.getAttributes("textStyle")?.color;
        if (currentColor) {
          chain.unsetColor().run();
        } else {
          chain.setColor(getLastShortcutColor("text")).run();
        }
        return;
      }
      if (detail.color === "highlight") {
        const hasHighlight = editor.isActive("highlight") || Boolean(editor.getAttributes("highlight")?.color);
        if (hasHighlight) {
          chain.unsetHighlight().run();
        } else {
          chain.setHighlight({ color: getLastShortcutColor("highlight") }).run();
        }
        return;
      }
      if (detail.mark) {
        switch (detail.mark) {
          case "bold":      chain.toggleBold().run();      break;
          case "italic":    chain.toggleItalic().run();    break;
          case "underline": chain.toggleUnderline().run(); break;
          case "strike":    chain.toggleStrike().run();    break;
          case "code":      chain.toggleCode().run();      break;
        }
        return;
      }
      if (detail.node === "heading" && detail.level) {
        const lvl = detail.level as 1 | 2 | 3 | 4 | 5 | 6;
        // 用 smart 版本：若当前段落含 <br>（hardBreak），先拆成独立段落再 toggle
        toggleHeadingSmart(editor, lvl);
        return;
      }
      if (detail.node === "paragraph") {
        chain.setParagraph().run();
      }
    };
    window.addEventListener("nowen:format", handler as EventListener);
    return () => window.removeEventListener("nowen:format", handler as EventListener);
  }, [editor, editable]);

  /**
   * 原生菜单 checked 同步（Electron / macOS）
   * ----------------------------------------------------------------
   * HIG：菜单项应反映当前上下文状态——当前选区已加粗，则"格式 → 加粗"旁显示 ✓。
   *
   * 实现思路：
   *   - 订阅 Tiptap 的 `selectionUpdate`/`transaction` 事件，采集布尔快照；
   *   - 节流 100ms：人眼 10fps 足够感知菜单勾选切换，更高频只是白白烧 IPC；
   *   - 浅比较去重：大多数键盘输入不改变格式状态，去重后 IPC 调用量降至 ~0。
   *   - 编辑器卸载 / 失焦时发 null，让主进程清空所有 checked（避免"残影"）。
   *
   * 仅在 Electron 环境下有效；Web / 移动端 window.nowenDesktop 不存在，直接短路。
   *
   * Markdown 模式下 TiptapEditor 根本没挂载，自然不会上报——符合语义：
   * 菜单 checked 反映的始终是"当前正在编辑的那个上下文"。MD 未来若需要可以
   * 复用同一通道，这里不展开。
   */
  useEffect(() => {
    if (!editor) return;

    let lastKey = "";
    let timer: ReturnType<typeof setTimeout> | null = null;

    const flush = () => {
      timer = null;
      if (editor.isDestroyed) return;
      const state = {
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        strike: editor.isActive("strike"),
        code: editor.isActive("code"),
        heading1: editor.isActive("heading", { level: 1 }),
        heading2: editor.isActive("heading", { level: 2 }),
        heading3: editor.isActive("heading", { level: 3 }),
        heading4: editor.isActive("heading", { level: 4 }),
        heading5: editor.isActive("heading", { level: 5 }),
        heading6: editor.isActive("heading", { level: 6 }),
        paragraph: editor.isActive("paragraph"),
      };
      // 浅去重：把布尔值串成 bit 字符串，相等则不发 IPC
      const key = Object.values(state).map((v) => (v ? "1" : "0")).join("");
      if (key === lastKey) return;
      lastKey = key;
      sendFormatState(state);
    };

    const schedule = () => {
      if (timer) return; // 100ms 窗口内合并多个事件
      timer = setTimeout(flush, 100);
    };

    const onBlur = () => {
      // blur 立即清空：用户切到别处时菜单不应保留旧勾选
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      lastKey = "";
      sendFormatState(null);
    };

    editor.on("selectionUpdate", schedule);
    editor.on("transaction", schedule);
    editor.on("focus", schedule);
    editor.on("blur", onBlur);

    // 挂载时推一次初始状态
    schedule();

    return () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      editor.off("selectionUpdate", schedule);
      editor.off("transaction", schedule);
      editor.off("focus", schedule);
      editor.off("blur", onBlur);
      // 卸载清空，避免切到 MD 模式后菜单仍显示 Tiptap 的旧状态
      sendFormatState(null);
    };
  }, [editor]);

  const emitTitleUpdate = useCallback(() => {
    const title = titleRef.current?.value || "";
    const noteTitle = noteRef.current.title;
    if (!shouldEmitTitleUpdate({
      title,
      noteTitle,
      lastEmittedTitle: lastEmittedTitleRef.current,
    })) {
      return;
    }
    lastEmittedTitleRef.current = title;
    onUpdateRef.current({ title, _noteId: noteRef.current.id });
  }, []);

  const handleTitleBlur = useCallback(() => {
    if (shouldSkipTitleChange({
      isComposing: isTitleComposingRef.current,
    })) {
      return;
    }
    emitTitleUpdate();
  }, [emitTitleUpdate]);

  const handleTitleCompositionStart = useCallback(() => {
    isTitleComposingRef.current = true;
  }, []);

  const handleTitleCompositionEnd = useCallback(() => {
    isTitleComposingRef.current = false;
  }, []);

  const captureEditorInsertAnchor = useCallback(() => {
    if (!editor || editor.isDestroyed) return null;
    const anchor = captureAsyncInsertAnchor(editor.view);
    asyncInsertAnchorsRef.current.add(anchor);
    return anchor;
  }, [editor]);

  const restoreEditorInsertAnchor = useCallback((anchor: AsyncInsertAnchor | null) => {
    if (!editor || editor.isDestroyed || !anchor) return false;
    return restoreAsyncInsertAnchor(editor.view, anchor);
  }, [editor]);

  const releaseEditorInsertAnchor = useCallback((anchor: AsyncInsertAnchor | null) => {
    if (!anchor) return;
    releaseAsyncInsertAnchor(asyncInsertAnchorsRef.current, anchor);
  }, []);

  const closeAttachmentLibrary = useCallback(() => {
    setAttachmentLibraryOpen(false);
    releaseEditorInsertAnchor(attachmentLibraryAnchorRef.current);
    attachmentLibraryAnchorRef.current = null;
  }, [releaseEditorInsertAnchor]);

  const openAttachmentLibrary = useCallback(() => {
    if (!editor || editor.isDestroyed) return;
    releaseEditorInsertAnchor(attachmentLibraryAnchorRef.current);
    attachmentLibraryAnchorRef.current = captureEditorInsertAnchor();
    setAttachmentLibraryOpen(true);
  }, [captureEditorInsertAnchor, editor, releaseEditorInsertAnchor]);

  const openVoiceRecorder = useCallback(() => {
    if (!editor || !editor.isEditable || isGuest || noteRef.current.isTrashed) return;
    const noteId = noteRef.current.id;
    const anchor = captureEditorInsertAnchor();
    requestVoiceMemo({
      noteId,
      release: () => releaseEditorInsertAnchor(anchor),
      insert: (attachment) => {
        if (noteRef.current.id !== noteId || noteRef.current.isTrashed || !editor.isEditable || editor.isDestroyed || !restoreEditorInsertAnchor(anchor)) return false;
        return editor.chain().focus().insertContent({ type: "voiceMemo", attrs: attachment }).run();
      },
    });
  }, [editor, isGuest, captureEditorInsertAnchor, restoreEditorInsertAnchor, releaseEditorInsertAnchor]);

  useEffect(() => {
    closeAttachmentLibrary();
    releaseEditorInsertAnchor(mediaPickerAnchorRef.current);
    mediaPickerAnchorRef.current = null;
  }, [note.id, closeAttachmentLibrary, releaseEditorInsertAnchor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const handlePickerAnchor = (event: Event) => {
      const detail = (event as CustomEvent<MediaPickerAnchorEventDetail>).detail;
      if (!detail) return;
      if (detail.action === "capture") {
        releaseEditorInsertAnchor(mediaPickerAnchorRef.current);
        mediaPickerAnchorRef.current = captureEditorInsertAnchor();
      } else if (detail.action === "release") {
        releaseEditorInsertAnchor(mediaPickerAnchorRef.current);
        mediaPickerAnchorRef.current = null;
      }
    };
    dom.addEventListener(MEDIA_PICKER_ANCHOR_EVENT, handlePickerAnchor);
    return () => {
      dom.removeEventListener(MEDIA_PICKER_ANCHOR_EVENT, handlePickerAnchor);
      releaseEditorInsertAnchor(mediaPickerAnchorRef.current);
      mediaPickerAnchorRef.current = null;
    };
  }, [captureEditorInsertAnchor, editor, releaseEditorInsertAnchor]);

  const insertExistingAttachment = useCallback((item: FileItem) => {
    if (!editor?.isEditable || noteRef.current.isTrashed) return;
    const anchor = attachmentLibraryAnchorRef.current;
    if (!editor || !restoreEditorInsertAnchor(anchor)) {
      closeAttachmentLibrary();
      toast.error(t("tiptap.attachmentInsertPositionLost", { defaultValue: "插入位置已失效，请重试" }));
      return;
    }

    const inlineImage = isInlineImageAttachment(item);
    const inlineVideo = !inlineImage && isInlineVideoAttachment(item);
    const chain = editor.chain().focus();
    if (inlineImage) {
      chain.setImage({
        src: item.url,
        alt: item.filename,
        title: item.filename,
      }).run();
    } else if (isInlineAudioAttachment(item)) {
      chain.insertContent({ type: "voiceMemo", attrs: { attachmentId: item.id, src: `/api/attachments/${item.id}`, filename: item.filename, mimeType: item.mimeType, size: item.size, durationMs: 0 } }).run();
    } else if (inlineVideo) {
      chain.setVideoFile({
        previewUrl: toInlineAttachmentUrl(item.url),
        url: item.url,
        attachmentId: item.id,
        filename: item.filename,
        mimeType: item.mimeType,
        size: item.size,
      }).run();
    } else {
      chain
        .insertContent(buildAttachmentLinkHtml(item.filename, item.url, item.size))
        .run();
    }

    closeAttachmentLibrary();
    toast.success(inlineImage
      ? t("tiptap.imageInsertedFromFileManager", { defaultValue: "图片已插入" })
      : inlineVideo
        ? t("tiptap.videoInsertedFromFileManager", { defaultValue: "视频已插入" })
        : t("tiptap.attachmentLinkInserted", { defaultValue: "附件链接已插入" }));
  }, [closeAttachmentLibrary, editor, restoreEditorInsertAnchor, t]);

  const handleImageUpload = useCallback(() => {
    if (!editor) return;
    const targetNoteId = noteRef.current?.id;
    const insertAnchor = captureEditorInsertAnchor();
    const releaseAnchor = () => releaseEditorInsertAnchor(insertAnchor);
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*,.heic,.heif,.mov";
    input.multiple = true;
    input.addEventListener("cancel", releaseAnchor, { once: true });
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (files.length > 1 || files.some((item) => /\.mov$/i.test(item.name))) {
        const noteId = targetNoteId;
        if (!noteId) { toast.error("请先创建笔记，再上传动态照片"); releaseAnchor(); return; }
        toast.info(t("tiptap.imageUploading"));
        void enqueueMediaInsert(async () => {
          try {
            const photos = await uploadPhotoSelection(noteId, files);
            if (editor.isDestroyed || noteRef.current?.id !== noteId) return;
            if (restoreEditorInsertAnchor(insertAnchor)) {
              editor.chain().insertContent(photos.map((photo) => ({ type: "image", attrs: { src: photo.url, alt: photo.filename } }))).run();
              if (insertAnchor) advanceAsyncInsertAnchor(editor.view, insertAnchor);
              editor.commands.focus();
            }
            toast.success(t("tiptap.imageUploadSuccess"));
          } catch (error: unknown) {
            toast.error(error instanceof Error ? error.message : "照片上传失败");
          } finally {
            releaseAnchor();
          }
        });
        return;
      }
      const file = input.files?.[0];
      if (!file) {
        releaseAnchor();
        return;
      }
      const insertAtSrc = (src: string) => {
        if (editor.isDestroyed || (targetNoteId && noteRef.current?.id !== targetNoteId)) return;
        if (restoreEditorInsertAnchor(insertAnchor)) {
          editor.chain().setImage({ src }).run();
          if (insertAnchor) advanceAsyncInsertAnchor(editor.view, insertAnchor);
          editor.commands.focus();
        }
      };
      const insertBase64Fallback = () => new Promise<void>((resolve) => {
        const reader = new FileReader();
        reader.onload = (event) => {
          const src = event.target?.result as string;
          if (src) insertAtSrc(src);
          resolve();
        };
        reader.onerror = () => resolve();
        reader.readAsDataURL(file);
      });
      void enqueueMediaInsert(async () => {
        try {
          if (targetNoteId) {
            toast.info(t("tiptap.imageUploading") || "Uploading image...");
            try {
              const { url } = await api.attachments.upload(targetNoteId, file);
              insertAtSrc(url);
              toast.success(t("tiptap.imageUploadSuccess") || "Image uploaded");
            } catch (err) {
              console.error("Attachment upload failed, falling back to base64:", err);
              toast.error(t("tiptap.imageUploadFailed") || "Image upload failed");
              await insertBase64Fallback();
            }
          } else {
            await insertBase64Fallback();
          }
        } finally {
          releaseAnchor();
        }
      });
    };
    input.click();
  }, [captureEditorInsertAnchor, editor, enqueueMediaInsert, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  const insertTextBox = useCallback(() => {
    if (!editor || !editor.isEditable) return;
    addBlockBelow(editor, "textBox", editor.state.selection.from);
    editor.commands.focus();
  }, [editor]);

  // 响应文本框内部“插入图片”按钮（Issue #953）
  useEffect(() => {
    if (!editor) return;
    const onTextBoxInsertImage = (event: Event) => {
      if ((event as CustomEvent).detail?.editorId !== getSlashEditorId(editor)) return;
      if (!editor.isEditable) return;
      handleImageUpload();
    };
    window.addEventListener("nowen:textbox-insert-image", onTextBoxInsertImage);
    return () => window.removeEventListener("nowen:textbox-insert-image", onTextBoxInsertImage);
  }, [editor, handleImageUpload]);

  const handleImageUrlInsert = useCallback(async () => {
    if (!editor) return;
    const insertAnchor = captureEditorInsertAnchor();
    try {
      const url = await promptDialog({
        title: t("tiptap.insertImageUrl") || "Insert image URL",
        placeholder: t("tiptap.imageUrlPlaceholder") || "https://example.com/image.png",
        defaultValue: "",
        confirmText: t("common.confirm"),
        cancelText: t("common.cancel"),
        allowEmpty: false,
      });
      if (!url) return;

      const src = url.trim();
      if (!isAllowedRemoteImageUrl(src)) {
        toast.error(t("tiptap.invalidImageUrl") || "Only http and https image URLs are allowed");
        return;
      }

      if (restoreEditorInsertAnchor(insertAnchor)) {
        editor.chain().focus().setImage({ src }).run();
      }
    } finally {
      releaseEditorInsertAnchor(insertAnchor);
    }
  }, [captureEditorInsertAnchor, editor, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  const handleVideoUrlInsert = useCallback(async () => {
    if (!editor) return;
    const insertAnchor = captureEditorInsertAnchor();
    try {
      const url = await promptDialog({
        title: t("tiptap.insertVideoLink") || t("tiptap.insertVideo") || "Insert video link",
        placeholder: "https://www.bilibili.com/video/BV... or .mp4",
        defaultValue: "",
        confirmText: t("common.confirm"),
        cancelText: t("common.cancel"),
        allowEmpty: false,
      });
      if (!url) return;
      if (!restoreEditorInsertAnchor(insertAnchor)) return;
      const ok = (editor.commands as any).setVideo(url.trim());
      if (!ok) {
        toast.error(t("tiptap.videoUrlInvalid") || "Cannot recognize this video URL");
      }
    } finally {
      releaseEditorInsertAnchor(insertAnchor);
    }
  }, [captureEditorInsertAnchor, editor, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  const handleVideoUpload = useCallback(() => {
    if (!editor) return;
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(t("tiptap.videoUploadFailed") || "Video upload failed");
      return;
    }
    const insertAnchor = captureEditorInsertAnchor();
    const releaseAnchor = () => releaseEditorInsertAnchor(insertAnchor);
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "video/*";
    input.addEventListener("cancel", releaseAnchor, { once: true });
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        releaseAnchor();
        return;
      }
      if (!isVideoFile(file)) {
        releaseAnchor();
        toast.error(t("tiptap.videoFileInvalid") || "请选择视频文件");
        return;
      }
      toast.info(t("tiptap.videoUploading") || "Uploading video...");
      uploadMediaAttachment({ noteId: currentNote.id, file, source: "editor" })
        .then((res) => {
          if (!restoreEditorInsertAnchor(insertAnchor)) return;
          const ok = (editor.commands as any).setVideoFile({
            previewUrl: res.previewUrl,
            url: res.url,
            attachmentId: res.attachmentId,
            filename: res.filename,
            mimeType: res.mimeType,
            size: res.size,
          });
          if (!ok) {
            toast.error(t("tiptap.videoUploadFailed") || "Video upload failed");
          }
        })
        .catch((err: any) => {
          console.error("Video upload failed:", err);
          const msg = String(err?.message || "");
          if (/最大|max\s+\d+\s*MB/i.test(msg)) {
            toast.error(t("tiptap.attachmentTooLarge") || "File too large");
          } else {
            toast.error(t("tiptap.videoUploadFailed") || "Video upload failed");
          }
        })
        .finally(releaseAnchor);
    };
    input.click();
  }, [captureEditorInsertAnchor, editor, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  /**
   * 任意格式附件上传 → 在编辑器当前位置插入。
   * Native picker 打开前先保存插入锚点，上传完成后显式恢复，避免 selection
   * 在 horizontalRule 等原子块节点附近 blur 后回退到前面的段落。
   */
  const handleAttachmentUpload = useCallback(() => {
    if (!editor) return;
    const insertAnchor = captureEditorInsertAnchor();
    const releaseAnchor = () => releaseEditorInsertAnchor(insertAnchor);
    const input = document.createElement("input");
    input.type = "file";
    input.addEventListener("cancel", releaseAnchor, { once: true });
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        releaseAnchor();
        return;
      }
      uploadAndInsertAttachment(file);
    };
    input.click();

    function uploadAndInsertAttachment(file: File) {
      const currentNote = noteRef.current;
      if (!currentNote?.id) {
        releaseAnchor();
        toast.error(t("tiptap.attachmentUploadFailed") || "Attachment upload failed");
        return;
      }
      toast.info(t("tiptap.attachmentUploading") || "Uploading attachment...");
      api.attachments
        .upload(currentNote.id, file)
        .then((res) => {
          if (!restoreEditorInsertAnchor(insertAnchor)) return;
          if (res.category === "image") {
            editor!.chain().focus().setImage({ src: res.url }).run();
          } else if (isVideoFile(file)) {
            const ok = (editor!.commands as any).setVideoFile({
              previewUrl: toInlineAttachmentUrl(res.url),
              url: res.url,
              attachmentId: res.id,
              filename: res.filename,
              mimeType: res.mimeType,
              size: res.size,
            });
            if (!ok) {
              const html = buildAttachmentLinkHtml(res.filename, res.url, res.size);
              editor!.chain().focus().insertContent(html).run();
            }
          } else {
            const html = buildAttachmentLinkHtml(res.filename, res.url, res.size);
            editor!.chain().focus().insertContent(html).run();
          }
          toast.success(t("tiptap.attachmentUploaded") || "Attachment uploaded");
        })
        .catch((err: any) => {
          console.error("Attachment upload failed:", err);
          const msg = String(err?.message || "");
          if (/最大|max\s+\d+\s*MB/i.test(msg)) {
            toast.error(t("tiptap.attachmentTooLarge") || "File too large");
          } else {
            toast.error(t("tiptap.attachmentUploadFailed") || "Attachment upload failed");
          }
        })
        .finally(releaseAnchor);
    }
  }, [captureEditorInsertAnchor, editor, releaseEditorInsertAnchor, restoreEditorInsertAnchor, t]);

  /**
   * 严格作用于当前选区的代码块切换：
   *   - 光标在代码块内：取消代码块（转为段落），与默认 toggleCodeBlock 一致
   *   - 无选区：将光标所在的整个块切换为代码块（与默认行为一致）
   *   - 有选区：把选区覆盖的所有顶层块合并为一个 codeBlock
   *            （以顶层块为粒度，不做"半块切出"处理，避免跨多块替换产生多个代码块）
   */
  const toggleCodeBlockStrict = useCallback(() => {
    if (!editor) return;
    const { state } = editor;
    const { selection, schema, doc } = state;
    const codeBlockType = schema.nodes.codeBlock;
    if (!codeBlockType) return;

    // 光标已在代码块内：取消代码块
    if (editor.isActive("codeBlock")) {
      editor.chain().focus().toggleCodeBlock().run();
      return;
    }

    // 无选区：退回默认行为（转当前块为代码块）
    if (selection.empty) {
      editor.chain().focus().toggleCodeBlock().run();
      return;
    }

    const { from, to } = selection;
    const $from = doc.resolve(from);

    // 仅支持顶层（doc 直接子块）范围的整体包裹；
    // 嵌套结构（列表 / 表格 / 引用块等）内部的选区交给默认命令，避免破坏结构
    if ($from.depth !== 1) {
      editor.chain().focus().toggleCodeBlock().run();
      return;
    }
    // 为避免 $to.before(1) 在 to 正好位于两块边界时指到"下一个块"，
    // 用 (to - 1) 解析末块位置；当 from === to 已被上面 selection.empty 排除，所以 to-1 >= from。
    const $toInside = doc.resolve(Math.max(from, to - 1));
    if ($toInside.depth !== 1) {
      editor.chain().focus().toggleCodeBlock().run();
      return;
    }

    // 选区覆盖的顶层块范围（左闭右开）：从首块起点到末块终点
    const blockStart = $from.before(1);
    const blockEnd = $toInside.after(1);

    // 收集范围内所有顶层块的文本，按换行拼接
    const lines: string[] = [];
    doc.nodesBetween(blockStart, blockEnd, (node: any, _pos: number, _parent: any, _index: number) => {
      // 只处理 doc 的直接子节点
      if (_parent === doc) {
        if (node.type.name === "codeBlock" || node.isTextblock) {
          lines.push(node.textContent);
        } else {
          // 非文本块（如 horizontalRule、image 等）：用空行占位，避免完全丢失
          lines.push("");
        }
        return false; // 不再深入该块内部
      }
      return true;
    });

    const codeText = lines.join("\n");
    const codeNode = codeText
      ? codeBlockType.create({}, schema.text(codeText))
      : codeBlockType.create();

    editor
      .chain()
      .focus()
      .command(( { tr, dispatch }: { tr: any; dispatch: any }) => {
        if (!dispatch) return true;
        // 先删除覆盖范围，再在原位置插入单一 codeBlock
        tr.delete(blockStart, blockEnd);
        tr.insert(blockStart, codeNode);
        // 光标定位到新代码块末尾
        const caretPos = blockStart + codeNode.nodeSize - 1;
        const safePos = Math.min(caretPos, tr.doc.content.size);
        tr.setSelection(TextSelection.near(tr.doc.resolve(safePos), -1));
        return true;
      })
      .run();
  }, [editor]);

  const openAIAssistant = useCallback(() => {
    if (!aiAvailable || !editor) return;
    const { from, to } = editor.state.selection;

    // ⚠️ 关键修复：不要用 doc.textBetween(from, to) ——它只提取 text 节点的
    // 纯文本，会把 link mark、image 节点、bold/italic 等格式全部丢弃。
    // 用户选中带链接 / 图片的内容让 AI "Markdown 格式化"时，AI 收到的是
    // 已经丢失链接 URL 和图片 URL 的纯文本，再怎么排版也补不回来 → 替换
    // 写回后链接/图片消失（issue：AI 写作助手 markdown 格式化丢链接图片）。
    //
    // 正确做法：用 doc.cut(from, to) 把选区切成一个合法的子文档 Node
    // （PM 会自动补齐开放的 block 节点），再走 tiptap JSON → HTML →
    // Markdown 链路。这条链路在 MarkdownEditor 那边天然没问题（因为它
    // 本身就是 Markdown 源码字符串），现在 Tiptap 侧也对齐到 Markdown。
    // 这样 AI 拿到的就是 `[text](url)` / `![alt](url)` 形式，能完整保留。
    let selectedMd = "";
    if (from < to) {
      try {
        const sliceDoc = editor.state.doc.cut(from, to);
        selectedMd = tiptapJsonToMarkdown(sliceDoc.toJSON()).trim();
      } catch (err) {
        console.warn("[TiptapEditor] selection → markdown failed, fallback to textBetween:", err);
      }
    }
    // 兜底：若 Markdown 序列化失败或选区为空，退回纯文本（至少不崩）
    if (!selectedMd) {
      selectedMd = editor.state.doc.textBetween(from, to, " ");
    }
    setAiSelectedText(selectedMd || editor.getText().slice(0, 500));

    // 获取选区在屏幕上的位置
    const coords = editor.view.coordsAtPos(from);
    // The shared assistant clamps the anchor to the visual viewport.
    setAiPosition({ top: coords.top + 28, left: coords.left });
    captureAIAnchor((getNoteId) => createTiptapEditorActionAdapter(editor, getNoteId));
    setShowAI(true);
  }, [aiAvailable, captureAIAnchor, editor]);

  const openTaskCapture = useCallback(() => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    const text = from < to
      ? editor.state.doc.textBetween(from, to, " ").trim().slice(0, 8_000)
      : "";
    openTaskQuickCapture({
      text,
      sourceType: text ? "selection" : "note",
      sourceId: note.id,
      sourceTitle: note.title,
      noteId: note.id,
    });
    setBubble((current) => ({ ...current, open: false }));
  }, [editor, note.id, note.title]);

  const handleForwardToDiary = useCallback(() => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    if (from >= to) return;
    const text = editor.state.doc.textBetween(from, to, "\n").trim();
    setBubble((current) => ({ ...current, open: false }));
    void forwardSelectionToDiary(text, note.title);
  }, [editor, note.title]);

  /**
   * 把一段可能是 Markdown 的文本注入到编辑器的 [from, to] 范围。
   * - 若检测到 Markdown 语法：直接转换为富文本 HTML 后插入，并弹 success toast 告知用户。
   * - 否则：作为纯文本插入。
   *
   * 注意：不走"先插纯文本再替换"的路径，因为 ProseMirror insertText 后
   * 文档位置偏移（\n → 段落节点，每个节点边界占 2 个位置）与 text.length 不一致，
   * 会导致 replaceRange 范围计算错误、内容大量丢失。
   */
  const insertWithMarkdownDetect = useCallback((text: string, from: number, to: number) => {
    if (!editor) return;
    const view = editor.view;
    const hasInternalBlockMarkers = findInternalMarkdownMarkerRanges(text).length > 0;
    const hasAiProvenance = !!readAiProvenance(text);

    if (hasAiProvenance || hasInternalBlockMarkers || looksLikeMarkdown(text)) {
      // 直接转换为富文本 HTML 后插入，一步到位
      try {
        const convertedHtml = hasAiProvenance ? sanitizeForPaste(mdToFullHtml(text)) : hasInternalBlockMarkers
          ? mdToFullHtml(text) || markdownToSimpleHtml(text)
          : markdownToSimpleHtml(text);
        const parser = ProseMirrorDOMParser.fromSchema(view.state.schema);
        const tempDiv = document.createElement("div");
        tempDiv.innerHTML = convertedHtml;
        const slice = parser.parseSlice(tempDiv);
        const docSize = view.state.doc.content.size;
        const safeFrom = Math.min(from, docSize);
        const safeTo = Math.min(to, docSize);
        const tr = view.state.tr.replaceRange(safeFrom, safeTo, slice).scrollIntoView();
        view.dispatch(tr);
        editor.chain().focus().run();
        showPasteToast("success", t("tiptap.markdownConvertSuccess"));
      } catch (err) {
        console.error("AI Markdown conversion failed:", err);
        // 降级：纯文本插入
        const tr = view.state.tr.insertText(text, from, to);
        view.dispatch(tr);
        editor.chain().focus().run();
      }
    } else {
      // 非 Markdown：纯文本插入
      const tr = view.state.tr.insertText(text, from, to);
      view.dispatch(tr);
      editor.chain().focus().run();
    }
  }, [editor, showPasteToast, t]);

  const handleForceMarkdownConversion = useCallback(() => {
    if (!editor || !editable || isGuest) return;
    const { from, to } = editor.state.selection;
    if (from === to) {
      showPasteToast("error", t("tiptap.markdownForceSelect"), 3000);
      return;
    }

    const text = editor.state.doc.textBetween(from, to, "\n");
    if (!text.trim()) {
      showPasteToast("error", t("tiptap.markdownForceSelect"), 3000);
      return;
    }

    try {
      const convertedHtml = sanitizeForPaste(mdToFullHtml(text) || markdownToSimpleHtml(text));
      const parser = ProseMirrorDOMParser.fromSchema(editor.state.schema);
      const tempDiv = document.createElement("div");
      tempDiv.innerHTML = convertedHtml;
      const slice = parser.parseSlice(tempDiv);
      const tr = editor.state.tr.replaceRange(from, to, slice).scrollIntoView();
      editor.view.dispatch(tr);
      editor.chain().focus().run();
      setBubble((current) => ({ ...current, open: false }));
      showPasteToast("success", t("tiptap.markdownConvertSuccess"));
    } catch (err) {
      console.error("Manual Markdown conversion failed:", err);
      showPasteToast("error", t("tiptap.markdownForceConvertError"));
    }
  }, [editable, editor, isGuest, showPasteToast, t]);

  // 写入位置来自打开助手时记下的锚点，而不是此刻的选区；锚点失效时什么都不写。
  const handleAIInsert = useCallback((text: string): AIApplyOutcome => (
    applyAIAnchor("insert", ({ to }) => insertWithMarkdownDetect(text, to, to))
  ), [applyAIAnchor, insertWithMarkdownDetect]);

  const handleAIReplace = useCallback((text: string): AIApplyOutcome => (
    applyAIAnchor("replace", ({ from, to }) => insertWithMarkdownDetect(text, from, to))
  ), [applyAIAnchor, insertWithMarkdownDetect]);

  // Plugin editor actions (contract v5): slash items, toolbar/selection menus and the preview host.
  const editorActions = useTiptapEditorActions(editor, { noteId: note.id, editable, guest: isGuest, trashed: Boolean(note.isTrashed), aiAvailable });

  // 回到顶部 + sticky 工具栏阴影：合用一个滚动监听器避免重复订阅
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const setScrollContainerRef = useCallback((content: HTMLDivElement | null) => {
    scrollContainerRef.current = resolveTiptapEditorScrollContainer(
      content,
      useParentScrollContainer,
    );
  }, [useParentScrollContainer]);
  const [showBackToTop, setShowBackToTop] = useState(false);
  // 内容不在顶端（>4px）时给 sticky 工具栏加底部阴影，
  // 让其视觉上「浮」于内容之上——跟 Notion / Bear / Craft 等主流移动端编辑器一致。
  const [toolbarShadow, setToolbarShadow] = useState(false);
  // 查找替换面板开关；Ctrl/Cmd+F 切换。
  const [searchOpen, setSearchOpen] = useState(false);
  const [externalSearchLocate, setExternalSearchLocate] = useState<{ query: string; requestId: number }>({
    query: "",
    requestId: 0,
  });
  const searchOpenRef = useRef(false);
  searchOpenRef.current = searchOpen;

  // SEARCH-NOTE-BODY-HIGHLIGHT-01: 全局搜索跳转（SearchCenter / CommandPalette / NoteList）→ 高亮 + 精确定位
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const pendingLocate = consumeSearchLocate(note.id);
    if (pendingLocate) {
      setExternalSearchLocate({ query: pendingLocate.query, requestId: pendingLocate.requestId });
      setSearchOpen(true);
      return;
    }

    const query = (searchQuery ?? "").trim();
    if (!query) {
      if (!searchOpenRef.current) {
        try {
          const view = editor.view;
          const current = searchReplacePluginKey.getState(view.state);
          if (current?.query) {
            view.dispatch(view.state.tr.setMeta(searchReplacePluginKey, {
              query: "",
              caseSensitive: false,
              wholeWord: false,
              useRegex: false,
              activeIndex: 0,
            }));
          }
        } catch { /* 编辑器 doc 未就绪时静默 */ }
      }
      return;
    }

    try {
      const view = editor.view;
      view.dispatch(view.state.tr.setMeta(searchReplacePluginKey, {
        query,
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
        activeIndex: 0,
      }));
      markSearchLocateApplied(note.id);
      requestAnimationFrame(() => {
        if (editor.isDestroyed) return;
        const st = searchReplacePluginKey.getState(view.state);
        const m = st?.matches?.[0];
        if (!m) return;
        const top = scrollSearchMatchIntoView({
          view,
          match: m,
          container: scrollContainerRef.current ?? undefined,
          behavior: "auto",
        });
        if (top === null) {
          view.dom
            .querySelector<HTMLElement>(".search-match-active")
            ?.scrollIntoView({ block: "center", inline: "nearest" });
        }
      });
    } catch { /* 编辑器 doc 未就绪时静默 */ }
  }, [editor, note.id, note.content, searchQuery]);

  // 笔记正文包含已上传自定义字体标记时，自动确保对应 @font-face 已注入
  useEffect(() => {
    if (typeof note.content === "string" && note.content.includes("CustomFont-")) {
      void loadEditorCustomFonts();
    }
  }, [note.id, note.content]);

  // 当前笔记已打开时再次通过全局搜索/命令面板触发定位
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    return subscribeSearchLocate((request) => {
      if (request.targetId !== note.id) return;
      consumeSearchLocate(note.id);
      setExternalSearchLocate({ query: request.query, requestId: request.requestId });
      setSearchOpen(true);
    });
  }, [editor, note.id]);
  const perfRenderSnapshot = isPhaseAPerfEnabled() ? {
    note,
    onUpdate,
    onTagsChange,
    onHeadingsChange,
    onEditorReady,
    onOpenNote,
    editable,
    searchQuery,
    stateKey: [
      activeListType,
      showAI,
      aiSelectedText,
      aiPosition?.top || 0,
      attachmentPreview?.id || "",
      imageViewer?.images[imageViewer.initialIndex]?.src || "",
      selectedTextAction,
      bubble.open,
      imageBubble.open,
      imageSizeMenuOpen,
      replacingImage,
      localizingSelectedImage,
      imageEditDialog?.open || false,
      tableBubble.open,
      tableSheet,
      isMobile,
      resizeDialog.open,
      linkBubble.open,
      noteLinkMenu.open,
      pendingBlockJump?.timestamp || 0,
      pasteToast?.type || "",
      searchOpen,
    ].join("|"),
  } : null;
  const previousPerfRenderRef = useRef<typeof perfRenderSnapshot | null>(null);
  const previousPerfRender = previousPerfRenderRef.current;
  if (perfRenderSnapshot) recordPhaseAPerfEvent({
    type: "tiptap-editor-render",
    detail: {
      noteChanged: previousPerfRender !== null && previousPerfRender?.note !== note,
      callbacksChanged: previousPerfRender !== null && (
        previousPerfRender?.onUpdate !== onUpdate ||
        previousPerfRender?.onTagsChange !== onTagsChange ||
        previousPerfRender?.onHeadingsChange !== onHeadingsChange ||
        previousPerfRender?.onEditorReady !== onEditorReady ||
        previousPerfRender?.onOpenNote !== onOpenNote
      ),
      editableChanged: previousPerfRender !== null && previousPerfRender?.editable !== editable,
      searchChanged: previousPerfRender !== null && previousPerfRender?.searchQuery !== searchQuery,
      stateChanged: previousPerfRender !== null && previousPerfRender?.stateKey !== perfRenderSnapshot.stateKey,
      stateKey: perfRenderSnapshot.stateKey,
      noteVersion: note.version,
    },
  });
  if (perfRenderSnapshot) previousPerfRenderRef.current = perfRenderSnapshot;
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    clearOutlineScrollReserve(el);
    return () => clearOutlineScrollReserve(el);
  }, [note.id]);
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onScroll = () => {
      const top = el.scrollTop;
      setShowBackToTop(top > 240);
      setToolbarShadow(top > 4);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => el.removeEventListener("scroll", onScroll);
  }, [editor]);
  const scrollToTop = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  // 全局 Ctrl/Cmd+F 快捷键打开查找面板，避免与浏览器原生查找冲突
  // 仅当焦点在编辑器容器内时才拦截，最大限度尊重用户在标题输入框等其他地方的习惯。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "f" || e.key === "F")) {
        const root = scrollContainerRef.current?.parentElement;
        const active = document.activeElement;
        const inEditor = root && active instanceof Node && root.contains(active);
        const inOtherEditable =
          active instanceof HTMLElement
          && !inEditor
          && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);
        const hasOpenDialog = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
        // 编辑器内、已打开搜索面板、或未聚焦其他输入框/弹窗时接管，避免误唤起浏览器原生查找
        if (inEditor || searchOpen || (!inOtherEditable && !hasOpenDialog)) {
          e.preventDefault();
          setSearchOpen(true);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searchOpen]);

  // 移动端 header 顶部的搜索按钮通过派发自定义事件触发查找面板。
  // 用 CustomEvent 而不是把 setSearchOpen 提到外部，是为了避免改 TiptapEditor 的对外接口。
  useEffect(() => {
    const onOpen = () => {
      setMobileToolbarExpanded(false);
      setSearchOpen(true);
    };
    const onClose = () => setSearchOpen(false);
    window.addEventListener("nowen:open-search", onOpen);
    window.addEventListener("nowen:close-search", onClose);
    return () => {
      window.removeEventListener("nowen:open-search", onOpen);
      window.removeEventListener("nowen:close-search", onClose);
    };
  }, []);

  if (!editor) return null;

  const iconSize = 15;
  const insertTable = (rows: number, cols: number) => {
    editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
  };

  const setCurrentTableColumnWidth = (width: number | null) => {
    const { state } = editor;
    const { $from } = state.selection;
    let tableDepth = -1;
    let cellDepth = -1;
    for (let depth = $from.depth; depth > 0; depth -= 1) {
      const type = $from.node(depth).type.name;
      if (cellDepth < 0 && (type === "tableCell" || type === "tableHeader")) cellDepth = depth;
      if (type === "table") {
        tableDepth = depth;
        break;
      }
    }
    if (tableDepth < 0 || cellDepth < 0) return;

    try {
      const tableNode = $from.node(tableDepth);
      const tableStart = $from.start(tableDepth);
      const currentCellPos = $from.before(cellDepth) - tableStart;
      const map = TableMap.get(tableNode);
      const rect = map.findCell(currentCellPos);
      const anchorCell = tableStart + map.positionAt(0, rect.left, tableNode);
      const headCell = tableStart + map.positionAt(map.height - 1, rect.left, tableNode);
      const originalFrom = state.selection.from;

      editor
        .chain()
        .focus()
        .setCellSelection({ anchorCell, headCell })
        .setCellAttribute("colwidth", width == null ? null : [width])
        .setTextSelection(originalFrom)
        .run();
    } catch (error) {
      console.warn("Failed to set table column width:", error);
      toast.error(t("tiptap.tableColumnWidthFailed", { defaultValue: "列宽调整失败" }));
    }
  };
  const insertMermaid = () => {
    insertContentPreservingBlockEmbed(editor, {
      type: "codeBlock",
      attrs: { language: "mermaid" },
      content: [{ type: "text", text: "graph TD\n  A[开始] --> B[结束]" }],
    });
  };
  const insertMath = () => {
    editor.chain().focus().insertContent({ type: "mathBlock", attrs: { latex: "" } }).run();
  };
  const insertFootnote = () => {
    const id = nextFootnoteIdentifier(editor);
    editor.chain().focus().insertContent({ type: "footnoteReference", attrs: { identifier: id } }).run();
    const docEnd = editor.state.doc.content.size;
    editor
      .chain()
      .focus()
      .insertContentAt(docEnd, {
        type: "footnoteDefinition",
        attrs: { identifier: id, content: "" },
      })
      .run();
  };
  const linkedAttachmentId = linkBubble.open && linkBubble.href.startsWith("/api/attachments/")
    ? extractAttachmentId(linkBubble.href) : null;
  return (
    <div
      data-inline-comment-rich-text-root={note.id}
      data-selection-toolbar-host=""
      data-mobile-editing-compact={compactMobileEditing ? "true" : "false"}
      data-format-painter-active={formatPainterArmed ? "true" : "false"}
      className={cn(
        "flex flex-col relative",
        scrollLayout.root,
        presentationMode && "tiptap-presentation-mode",
        formatPainterArmed && "[&_.ProseMirror]:cursor-crosshair",
      )}
    >
      {encryptedRegion && <EncryptedBlockDialog initialContent={encryptedRegion.initialContent} onCommit={encryptedRegion.commit} onClose={() => setEncryptedRegion(null)} />}
      {/* Toolbar
          v2026-05-18：取消「键盘弹起时隐藏 + 浮动工具栏顶替」方案，改为始终保留
          单一顶部工具栏并 sticky 在容器顶端：
            - 键盘弹起时不再隐藏，避免移动端找不到格式按钮；
            - sticky top-0 让长内容滚动时也能随时点到工具栏；
            - z 索引压在选区/链接气泡之下（z-50），保留气泡的覆盖能力。 */}
      {!presentationMode && (editable || !isMobile) && (
      <>
        <div
          data-mobile-editor-toolbar="compact"
          className={cn(
            "md:hidden sticky top-0 z-20 flex min-w-0 items-center gap-0.5 border-b border-app-border bg-app-surface/95 px-1 py-1 backdrop-blur transition-shadow duration-200 supports-[backdrop-filter]:bg-app-surface/70",
            toolbarShadow && "shadow-[0_2px_8px_-2px_rgba(0,0,0,0.08)] dark:shadow-[0_2px_8px_-2px_rgba(0,0,0,0.4)]",
          )}
          style={compactMobileEditing ? { paddingTop: "calc(var(--safe-area-top) + 4px)" } : undefined}
        >
          <MobileEditorToolbarSlot location="leading" />
          <div
            data-mobile-editor-format-strip=""
            className="hide-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto touch-pan-x px-1"
          >
            <ToolbarButton compact onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} title={t('tiptap.undo')}>
              <Undo size={16} />
            </ToolbarButton>
            <ToolbarButton compact onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} title={t('tiptap.redo')}>
              <Redo size={16} />
            </ToolbarButton>
            <ToolbarDivider />
            <ToolbarButton compact onClick={() => toggleHeadingSmart(editor, 1)} isActive={editor.isActive("heading", { level: 1 })} title={t('tiptap.heading1')}>
              <Heading1 size={16} />
            </ToolbarButton>
            {!mobileLiteActive && (
              <ToolbarButton compact onClick={() => toggleHeadingSmart(editor, 2)} isActive={editor.isActive("heading", { level: 2 })} title={t('tiptap.heading2')}>
                <Heading2 size={16} />
              </ToolbarButton>
            )}
            <ToolbarButton compact onClick={() => editor.chain().focus().toggleBold().run()} isActive={editor.isActive("bold")} title={t('tiptap.bold')}>
              <Bold size={16} />
            </ToolbarButton>
            {!mobileLiteActive && (
              <ToolbarButton
                compact
                onClick={() => editor.chain().focus().toggleFirstLineIndent().run()}
                isActive={editor.isActive("paragraph", { firstLineIndent: 2 })}
                disabled={!editor.isActive("paragraph")}
                title={t("tiptap.firstLineIndent2", { defaultValue: "首行缩进 2 字符" })}
              >
                <span className="text-[10px] font-semibold leading-none">首2</span>
              </ToolbarButton>
            )}
            <ToolbarButton compact onClick={() => toggleBulletListSmart(editor)} isActive={activeListType === "bulletList"} title={t('tiptap.bulletList')}>
              <List size={16} />
            </ToolbarButton>
            <ToolbarButton compact onClick={handleImageUpload} title={t('tiptap.insertImage')}>
              <ImagePlus size={16} />
            </ToolbarButton>
            {!mobileLiteActive && (
              <ToolbarButton compact onClick={handleVideoUpload} title={t('tiptap.uploadLocalVideo')}>
                <Film size={16} />
              </ToolbarButton>
            )}
          </div>
          <MobileEditorToolbarSlot location="trailing" />
          <ToolbarButton compact onClick={() => setMobileToolbarExpanded((value) => !value)} isActive={mobileToolbarExpanded} title={t('common.more')}>
            <ChevronDown size={16} className={cn("transition-transform", mobileToolbarExpanded && "rotate-180")} />
          </ToolbarButton>
        </div>
        <CollapsibleEditorToolbar>
        <div
          ref={outlineToolbarRef}
          data-mobile-editor-toolbar="expanded"
          className={cn(
            "editor-toolbar-scroll-fade hide-scrollbar z-30 flex-nowrap items-center gap-0.5 overflow-x-auto touch-pan-x border-b border-app-border bg-app-elevated px-3 py-2 transition-shadow duration-200 md:flex md:flex-wrap md:overflow-visible md:touch-auto md:bg-app-surface/95 md:px-4 md:pr-12 md:backdrop-blur md:supports-[backdrop-filter]:bg-app-surface/70",
            mobileToolbarExpanded
              ? "flex max-md:max-h-[38vh] max-md:flex-wrap max-md:overflow-y-auto max-md:shadow-xl"
              : "hidden md:flex",
            toolbarShadow && "shadow-[0_2px_8px_-2px_rgba(0,0,0,0.08)] dark:shadow-[0_2px_8px_-2px_rgba(0,0,0,0.4)]",
          )}
        >
        {showToolbarGroup("blockMenu") && (
          <ToolbarButton onClick={() => window.dispatchEvent(new CustomEvent("nowen:open-block-menu", { detail: { editorId: getSlashEditorId(editor) } }))} title={t("slash.blockMenu")}><MoreHorizontal size={iconSize} /></ToolbarButton>
        )}
        {showToolbarGroup("history") && (
          <>
            <ToolbarButton className="max-md:hidden" onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} title={t('tiptap.undo')}>
              <Undo size={iconSize} />
            </ToolbarButton>
            <ToolbarButton className="max-md:hidden" onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} title={t('tiptap.redo')}>
              <Redo size={iconSize} />
            </ToolbarButton>
            <ToolbarDivider className="max-md:hidden" />
          </>
        )}

        {showToolbarGroup("headings") && (
          <>
            <ToolbarButton
              className="max-md:hidden"
              onClick={() => toggleHeadingSmart(editor, 1)}
              isActive={editor.isActive("heading", { level: 1 })}
              title={t('tiptap.heading1')}
            >
              <Heading1 size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              className={mobileLiteActive ? undefined : "max-md:hidden"}
              onClick={() => toggleHeadingSmart(editor, 2)}
              isActive={editor.isActive("heading", { level: 2 })}
              title={t('tiptap.heading2')}
            >
              <Heading2 size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => toggleHeadingSmart(editor, 3)}
              isActive={editor.isActive("heading", { level: 3 })}
              title={t('tiptap.heading3')}
            >
              <Heading3 size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => toggleHeadingSmart(editor, 4)}
              isActive={editor.isActive("heading", { level: 4 })}
              title={t('tiptap.heading4')}
            >
              <Heading4 size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => toggleHeadingSmart(editor, 5)}
              isActive={editor.isActive("heading", { level: 5 })}
              title={t('tiptap.heading5')}
            >
              <Heading5 size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => toggleHeadingSmart(editor, 6)}
              isActive={editor.isActive("heading", { level: 6 })}
              title={t('tiptap.heading6')}
            >
              <Heading6 size={iconSize} />
            </ToolbarButton>
            <ToolbarDivider />
          </>
        )}

        {showToolbarGroup("textStyle") && (
          <>
            <ToolbarButton
              className="max-md:hidden"
              onClick={() => editor.chain().focus().toggleBold().run()}
              isActive={editor.isActive("bold")}
              title={t('tiptap.bold')}
            >
              <Bold size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleItalic().run()}
              isActive={editor.isActive("italic")}
              title={t('tiptap.italic')}
            >
              <Italic size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleUnderline().run()}
              isActive={editor.isActive("underline")}
              title={t('tiptap.underline')}
            >
              <UnderlineIcon size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleStrike().run()}
              isActive={editor.isActive("strike")}
              title={t('tiptap.strikethrough')}
            >
              <Strikethrough size={iconSize} />
            </ToolbarButton>
          </>
        )}
        {showToolbarGroup("typography") && (
          <>
            {/* 字号 / 行距 / 颜色 / 格式刷 */}
            <FontFamilyPopover editor={editor} />
            <FontSizePopover editor={editor} iconSize={iconSize} />
            <LineHeightPopover editor={editor} iconSize={iconSize} />
            <ColorPopover editor={editor} iconSize={iconSize} />
            <ToolbarButton
              onClick={toggleFormatPainter}
              isActive={formatPainterArmed}
              disabled={!editable || isGuest}
              title={formatPainterArmed
                ? t("tiptap.formatPainterCancel", { defaultValue: "取消格式刷 (Esc)" })
                : t("tiptap.formatPainter", { defaultValue: "格式刷" })}
            >
              <Paintbrush size={iconSize} />
            </ToolbarButton>
          </>
        )}
        {showToolbarGroup("linkCode") && (
          <>
            <ToolbarButton
              onClick={openLinkEditor}
              isActive={editor.isActive("link")}
              title={t('tiptap.link')}
            >
              <LinkIcon size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleCode().run()}
              isActive={editor.isActive("code")}
              title={t('tiptap.inlineCode')}
            >
              <Code size={iconSize} />
            </ToolbarButton>
            <ToolbarDivider />
          </>
        )}

        {showToolbarGroup("lists") && (
          <>
            <ToolbarButton
              className="max-md:hidden"
              onClick={() => toggleBulletListSmart(editor)}
              isActive={activeListType === "bulletList"}
              title={t('tiptap.bulletList')}
            >
              <List size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => toggleOrderedListSmart(editor)}
              isActive={activeListType === "orderedList"}
              title={t('tiptap.orderedList')}
            >
              <ListOrdered size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleTaskList().run()}
              isActive={activeListType === "taskList"}
              title={t('tiptap.taskList')}
            >
              <CheckSquare size={iconSize} />
            </ToolbarButton>
            <ToolbarDivider />
          </>
        )}

        {showToolbarGroup("quoteCodeBlock") && (
          <>
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleBlockquote().run()}
              isActive={editor.isActive("blockquote")}
              title={t('tiptap.blockquote')}
            >
              <Quote size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={toggleCodeBlockStrict}
              isActive={editor.isActive("codeBlock")}
              title={t('tiptap.codeBlock')}
            >
              <FileCode size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={handleForceMarkdownConversion}
              disabled={!editable || isGuest}
              title={t("tiptap.markdownForceConvert")}
            >
              <FileType size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().setHorizontalRule().run()}
              title={t('tiptap.horizontalRule')}
            >
              <Minus size={iconSize} />
            </ToolbarButton>
            <ToolbarDivider />
          </>
        )}

        {showToolbarGroup("media") && (
          <>
            <ToolbarButton className="max-md:hidden" onClick={handleImageUpload} title={t('tiptap.insertImage')}>
              <ImagePlus size={iconSize} />
            </ToolbarButton>
            <ToolbarButton onClick={handleImageUrlInsert} title={t('tiptap.insertImageUrl')}>
              <ExternalLink size={iconSize} />
            </ToolbarButton>
            <ToolbarButton onClick={handleVideoUrlInsert} title={t('tiptap.insertVideoLink')}>
              <Film size={iconSize} />
            </ToolbarButton>
            <ToolbarButton className={mobileLiteActive ? undefined : "max-md:hidden"} onClick={handleVideoUpload} title={t('tiptap.uploadLocalVideo')}>
              <Upload size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={handleAttachmentUpload}
              title={t("tiptap.uploadAndInsertAttachment", { defaultValue: "上传新附件" })}
            >
              <Paperclip size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={openVoiceRecorder}
              disabled={!editable || isGuest || !!note.isTrashed}
              title={t("voice.record")}
            >
              <Mic size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={openAttachmentLibrary}
              title={t("tiptap.insertExistingAttachment", { defaultValue: "从文件管理插入" })}
            >
              <FolderSearch size={iconSize} />
            </ToolbarButton>
          </>
        )}

        {mobileLiteActive && (
          <ToolbarButton
            className="md:hidden"
            onClick={() => editor.chain().focus().toggleFirstLineIndent().run()}
            isActive={editor.isActive("paragraph", { firstLineIndent: 2 })}
            disabled={!editor.isActive("paragraph")}
            title={t("tiptap.firstLineIndent2", { defaultValue: "首行缩进 2 字符" })}
          >
            <span className="text-[10px] font-semibold leading-none">首2</span>
          </ToolbarButton>
        )}

        {showToolbarGroup("advancedBlocks") && (
          <>
            <ToolbarButton
              onClick={insertTextBox}
              disabled={!editable}
              title={t("richText.insertTextBox")}
            >
              <LayoutPanelTop size={iconSize} />
            </ToolbarButton>
            {!isGuest && !note.isTrashed && (
              <ToolbarButton onClick={insertEncryptedRegion} disabled={!editable} title={t("encryptedBlock.insertTooltip")}>
                <FileLock2 size={iconSize} />
              </ToolbarButton>
            )}
            <TableGridPicker iconSize={iconSize} onPick={insertTable} />
            <ToolbarButton onClick={insertMermaid} title={t('tiptap.insertMermaid')}>
              <Workflow size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => window.dispatchEvent(new CustomEvent("nowen:open-mindmap-insert"))}
              disabled={!editable || isGuest}
              title={t('tiptap.insertMindMap')}
            >
              <BrainCircuit size={iconSize} />
            </ToolbarButton>
            <ToolbarButton onClick={insertMath} title={t('tiptap.insertMath')}>
              <Sigma size={iconSize} />
            </ToolbarButton>
            <ToolbarButton onClick={insertFootnote} title={t('tiptap.insertFootnote')}>
              <BookOpen size={iconSize} />
            </ToolbarButton>
            <ToolbarDivider />
          </>
        )}

        {showToolbarGroup("indentAlign") && (
          <>
            <ToolbarButton
              onClick={() => {
                // Code blocks own their indentation even when nested in a list item.
                // Route them through changeIndent before list commands can move the surrounding item.
                if (editor.isActive("codeBlock")) {
                  (editor.chain().focus() as any).changeIndent(1).run();
                  return;
                }
                if (editor.isActive("taskList")) {
                  if (editor.chain().focus().sinkListItem("taskItem").run()) return;
                } else if (editor.isActive("bulletList") || editor.isActive("orderedList")) {
                  if (editor.chain().focus().sinkListItem("listItem").run()) {
                    normalizeAdjacentLists(editor);
                    return;
                  }
                }
                (editor.chain().focus() as any).changeIndent(1).run();
              }}
              title={t('tiptap.indent')}
            >
              <Indent size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => {
                // Code blocks own their indentation even when nested in a list item.
                // Route them through changeIndent before list commands can move the surrounding item.
                if (editor.isActive("codeBlock")) {
                  (editor.chain().focus() as any).changeIndent(-1).run();
                  return;
                }
                if (editor.isActive("taskList")) {
                  if (editor.chain().focus().liftListItem("taskItem").run()) return;
                } else if (editor.isActive("bulletList") || editor.isActive("orderedList")) {
                  if (editor.chain().focus().liftListItem("listItem").run()) {
                    normalizeAdjacentLists(editor);
                    return;
                  }
                }
                (editor.chain().focus() as any).changeIndent(-1).run();
              }}
              title={t('tiptap.outdent')}
            >
              <Outdent size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              className="max-md:hidden"
              onClick={() => editor.chain().focus().toggleFirstLineIndent().run()}
              isActive={editor.isActive("paragraph", { firstLineIndent: 2 })}
              disabled={!editor.isActive("paragraph")}
              title={t("tiptap.firstLineIndent2", { defaultValue: "首行缩进 2 字符" })}
            >
              <span className="text-[10px] font-semibold leading-none">首2</span>
            </ToolbarButton>

            <ToolbarDivider />

            <ToolbarButton
              onClick={() => editor.chain().focus().setTextAlign('left').run()}
              isActive={editor.isActive({ textAlign: 'left' })}
              title={t('tiptap.alignLeft')}
            >
              <AlignLeft size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().setTextAlign('center').run()}
              isActive={editor.isActive({ textAlign: 'center' })}
              title={t('tiptap.alignCenter')}
            >
              <AlignCenter size={iconSize} />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().setTextAlign('right').run()}
              isActive={editor.isActive({ textAlign: 'right' })}
              title={t('tiptap.alignRight')}
            >
              <AlignRight size={iconSize} />
            </ToolbarButton>
          </>
        )}

        {showToolbarGroup("searchCapture") && (
          <span className="hidden md:inline-flex">
            <ToolbarButton
              onClick={() => setSearchOpen((v) => !v)}
              isActive={searchOpen}
              title={t('searchReplace.toolbarTitle') || '查找替换 (Ctrl+F)'}
            >
              <Search size={iconSize} />
            </ToolbarButton>
          </span>
        )}

        {/* 表格操作按钮（仅在光标在表格内时显示） */}
        {editor.isActive('table') && (
          <>
            <ToolbarDivider />
            <ToolbarButton
              onClick={() => editor.chain().focus().addRowAfter().run()}
              title={t('tiptap.addRowAfter')}
            >
              <span className="text-[10px] font-bold leading-none">+行</span>
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().deleteRow().run()}
              title={t('tiptap.deleteRow')}
            >
              <span className="text-[10px] font-bold leading-none text-red-500">-行</span>
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              title={t('tiptap.addColumnAfter')}
            >
              <span className="text-[10px] font-bold leading-none">+列</span>
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().deleteColumn().run()}
              title={t('tiptap.deleteColumn')}
            >
              <span className="text-[10px] font-bold leading-none text-red-500">-列</span>
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().deleteTable().run()}
              title={t('tiptap.deleteTable')}
            >
              <Trash2 size={iconSize - 2} className="text-red-500" />
            </ToolbarButton>
          </>
        )}

        {!isGuest && showToolbarGroup("searchCapture") && (
          <>
            <ToolbarDivider />
            <ToolbarButton
              onClick={openTaskCapture}
              title={t("tasks.quickCaptureToInbox", { defaultValue: "快速捕获到收集箱" })}
            >
              <ClipboardPlus size={iconSize} className="text-blue-500" />
            </ToolbarButton>
            {editorActions.menu("editor.toolbar.actions", { iconSize })}
          </>
        )}

        <ToolbarDivider className="max-md:hidden" />
        <span className="hidden md:inline-flex">
          <RichTextToolbarCustomizer iconSize={iconSize} aiAvailable={aiAvailable} />
        </span>
      </div>
      </CollapsibleEditorToolbar>
      </>
      )}

      {/* 查找替换浮窗：依附最外层 relative，右上角应于序列。
          - editable=false 的只读场景仍可查找，只是隐藏替换输入框 */}
      {editor && !presentationMode && (
        <SearchReplacePanel
          editor={editor}
          open={searchOpen}
          onClose={() => setSearchOpen(false)}
          editable={editable}
          initialQuery={externalSearchLocate.query}
          locateRequestId={externalSearchLocate.requestId}
        />
      )}

      {editor && editable && !presentationMode && (
        editorExperience.selectionMenuStyle === "vertical" && !isMobile ? bubble.open && (
          <div
            role="menu"
            aria-label={t("editorExperience.selectionMenuStyleTitle")}
            className="fixed z-50 w-52 max-h-[380px] overflow-y-auto rounded-xl border border-app-border bg-app-elevated/98 p-1.5 shadow-2xl backdrop-blur-md space-y-0.5"
            style={{
              top: Math.max(8, Math.min(bubble.top, window.innerHeight - 340)),
              left: Math.max(8, Math.min(bubble.left, window.innerWidth - 216)),
            }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {aiAvailable && !isGuest && !note.isTrashed && !isMenuGroupHidden("ai") && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent("nowen:open-editor-agent", { detail: { focusInput: true } }));
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-indigo-600 hover:bg-indigo-500/10 dark:text-indigo-300"
                >
                  <Sparkles size={13} />
                  <span>{t("tiptap.askAi")}</span>
                </button>
                <div className="my-1 h-px bg-app-border/70" />
              </>
            )}
            <div data-inline-comment-selection-slot="" className="empty:hidden" />
            {!isMenuGroupHidden("clipboard") && (
              <>
                <button type="button" onClick={() => void copySelectionText()} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-tx-primary hover:bg-app-hover">
                  <Copy size={13} className="text-tx-secondary" />
                  <span>{t("common.copy", { defaultValue: "复制" })}</span>
                </button>
                <button type="button" onClick={() => void selectAllText()} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-tx-primary hover:bg-app-hover">
                  <ArrowUp size={13} className="text-tx-secondary" />
                  <span>{t("tiptap.selectAllText")}</span>
                </button>
                <div className="my-1 h-px bg-app-border/70" />
              </>
            )}
            {!isMenuGroupHidden("format") && (
              <>
                <button type="button" onClick={() => editor.chain().focus().toggleBold().run()} className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-app-hover", editor.isActive("bold") ? "text-accent-primary font-medium" : "text-tx-primary")}>
                  <Bold size={13} />
                  <span>{t("tiptap.bold")}</span>
                </button>
                <button type="button" onClick={() => editor.chain().focus().toggleItalic().run()} className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-app-hover", editor.isActive("italic") ? "text-accent-primary font-medium" : "text-tx-primary")}>
                  <Italic size={13} />
                  <span>{t("tiptap.italic")}</span>
                </button>
                <button type="button" onClick={() => editor.chain().focus().toggleUnderline().run()} className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-app-hover", editor.isActive("underline") ? "text-accent-primary font-medium" : "text-tx-primary")}>
                  <UnderlineIcon size={13} />
                  <span>{t("tiptap.underline")}</span>
                </button>
                <button type="button" onClick={() => editor.chain().focus().toggleStrike().run()} className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-app-hover", editor.isActive("strike") ? "text-accent-primary font-medium" : "text-tx-primary")}>
                  <Strikethrough size={13} />
                  <span>{t("tiptap.strikethrough")}</span>
                </button>
                <button type="button" onClick={toggleFormatPainter} disabled={!editable || isGuest} className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-app-hover disabled:opacity-40", formatPainterArmed ? "text-accent-primary font-medium" : "text-tx-primary")}>
                  <Paintbrush size={13} />
                  <span>{t("tiptap.formatPainter", { defaultValue: "格式刷" })}</span>
                </button>
                <button
                  type="button"
                  onClick={() => editor.chain().focus().unsetMark("textStyle").unsetMark("highlight").unsetMark("bold").unsetMark("italic").unsetMark("underline").unsetMark("strike").unsetMark("code").run()}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-tx-primary hover:bg-app-hover"
                >
                  <Eraser size={13} className="text-tx-secondary" />
                  <span>{t("tiptap.clearFormat")}</span>
                </button>
                <div className="my-1 h-px bg-app-border/70" />
              </>
            )}
            {!isMenuGroupHidden("typography") && (
              <>
                <div className="flex items-center gap-1 px-1.5 py-1">
                  <FontFamilyPopover editor={editor} compact />
                  <FontSizePopover editor={editor} iconSize={14} compact />
                  <LineHeightPopover editor={editor} iconSize={14} compact />
                  <ColorPopover editor={editor} iconSize={14} compact />
                </div>
                <div className="my-1 h-px bg-app-border/70" />
              </>
            )}
            {!isMenuGroupHidden("codeLink") && (
              <>
                <button type="button" onClick={() => editor.chain().focus().toggleCode().run()} className={cn("flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-app-hover", editor.isActive("code") ? "text-accent-primary font-medium" : "text-tx-primary")}>
                  <Code size={13} />
                  <span>{t("tiptap.inlineCode")}</span>
                </button>
                <button type="button" onClick={() => void openLinkEditor()} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-tx-primary hover:bg-app-hover">
                  <LinkIcon size={13} className="text-tx-secondary" />
                  <span>{t("tiptap.link")}</span>
                </button>
                <button type="button" onClick={toggleCodeBlockStrict} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-tx-primary hover:bg-app-hover">
                  <FileCode size={13} className="text-tx-secondary" />
                  <span>{t("tiptap.codeBlock")}</span>
                </button>
              </>
            )}
            {!isGuest && !isMenuGroupHidden("capture") && (
              <>
                <div className="my-1 h-px bg-app-border/70" />
                <button type="button" onClick={openTaskCapture} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-tx-primary hover:bg-app-hover">
                  <ClipboardPlus size={13} className="text-blue-500" />
                  <span>{t("tasks.quickCaptureToInbox", { defaultValue: "快速捕获到收集箱" })}</span>
                </button>
              </>
            )}
          </div>
        ) : (
        <SelectionToolbar
          selection={bubble}
          position={editorExperience.selectionToolbarPosition}
          canPin={!isMobile && scrollLayout.ownsViewportOverlay}
        >
          {aiAvailable && !isGuest && !note.isTrashed && !isMenuGroupHidden("ai") && (
            <div className="flex shrink-0 items-center gap-0.5 pr-1 mr-0.5 border-r border-app-border">
              <button
                type="button"
                onClick={() => {
                  window.dispatchEvent(new CustomEvent("nowen:open-editor-agent", { detail: { focusInput: true } }));
                }}
                title={t("tiptap.askAiTitle")}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-gradient-to-r from-indigo-500/12 to-violet-500/12 px-2 text-xs font-medium text-indigo-600 transition-colors hover:from-indigo-500/20 hover:to-violet-500/20 dark:text-indigo-300"
              >
                <Sparkles size={13} />
                <span>{t("tiptap.askAi")}</span>
              </button>
              {[
                { action: "polish", labelKey: "tiptap.aiPolish" },
                { action: "shorten", labelKey: "tiptap.aiShorten" },
                { action: "translate_en", labelKey: "tiptap.aiTranslateEn" },
              ].map((item) => (
                <button
                  key={item.action}
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(
                      new CustomEvent("nowen:open-editor-agent", {
                        detail: { quickAction: item.action, focusInput: true },
                      }),
                    );
                  }}
                  title={t(item.labelKey)}
                  className="inline-flex h-7 shrink-0 items-center rounded-md px-1.5 text-[11px] font-medium text-tx-secondary transition-colors hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-300"
                >
                  {t(item.labelKey)}
                </button>
              ))}
            </div>
          )}
          {!isMenuGroupHidden("clipboard") && (
            <>
              <ToolbarButton
                onClick={() => void copySelectionText()}
                title={t('tiptap.copySelectionText')}
              >
                <Copy size={14} />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => void selectAllText()}
                title={t('tiptap.selectAllText')}
              >
                <ArrowUp size={14} />
              </ToolbarButton>
            </>
          )}
          {!isGuest && !note.isTrashed && !isMenuGroupHidden("block") && <ToolbarButton onClick={insertEncryptedRegion} title={t("encryptedBlock.selectedText")}>{t("encryptedBlock.encrypt")}</ToolbarButton>}
          {!isMenuGroupHidden("format") && (
            <ToolbarButton
              onClick={toggleFormatPainter}
              isActive={formatPainterArmed}
              disabled={!editable || isGuest}
              title={formatPainterArmed
                ? t("tiptap.formatPainterCancel", { defaultValue: "取消格式刷 (Esc)" })
                : t("tiptap.formatPainter", { defaultValue: "格式刷" })}
            >
              <Paintbrush size={14} />
            </ToolbarButton>
          )}
          {selectedTextAction?.type === "phone" && (
            <ToolbarButton
              onClick={() => {
                if (confirm(t('tiptap.dialConfirm', { phone: selectedTextAction.value }) || '\u62e8\u6253\u7535\u8bdd\uff1f ' + selectedTextAction.value)) {
                  window.location.href = selectedTextAction.href;
                }
              }}
              title={selectedTextAction.value}
            >
              <Phone size={14} />
            </ToolbarButton>
          )}
          {selectedTextAction?.type === "url" && (
            <ToolbarButton
              onClick={() => window.open(selectedTextAction.href, '_blank', 'noopener')}
              title={selectedTextAction.value}
            >
              <ExternalLink size={14} />
            </ToolbarButton>
          )}
          {!isMenuGroupHidden("format") && (
            <>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleBold().run()}
                isActive={editor.isActive("bold")}
                title={t('tiptap.bold')}
              >
                <Bold size={14} />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleItalic().run()}
                isActive={editor.isActive("italic")}
                title={t('tiptap.italic')}
              >
                <Italic size={14} />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleUnderline().run()}
                isActive={editor.isActive("underline")}
                title={t('tiptap.underline')}
              >
                <UnderlineIcon size={14} />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleStrike().run()}
                isActive={editor.isActive("strike")}
                title={t('tiptap.strikethrough')}
              >
                <Strikethrough size={14} />
              </ToolbarButton>
            </>
          )}
          {!isMenuGroupHidden("typography") && (
            <>
              {/* 字体 + 字号 + 行距 + 颜色 / 背景色：选区气泡同步暴露，移动端常用 */}
              <FontFamilyPopover editor={editor} compact />
              <FontSizePopover editor={editor} iconSize={14} compact />
              <LineHeightPopover editor={editor} iconSize={14} compact />
              <ColorPopover editor={editor} iconSize={14} compact />
            </>
          )}
          {!isMenuGroupHidden("codeLink") && (
            <>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleCode().run()}
                isActive={editor.isActive("code")}
                title={t('tiptap.inlineCode')}
              >
                <Code size={14} />
              </ToolbarButton>
              {/* 链接：选区有内容时一键转链接（或编辑已有链接），省得跑顶部工具栏 */}
              <ToolbarButton
                onClick={openLinkEditor}
                isActive={editor.isActive("link")}
                title={t('tiptap.link')}
              >
                <LinkIcon size={14} />
              </ToolbarButton>
              <ToolbarButton
                onClick={toggleCodeBlockStrict}
                isActive={editor.isActive("codeBlock")}
                title={t('tiptap.codeBlock')}
              >
                <FileCode size={14} />
              </ToolbarButton>
              <ToolbarButton
                onClick={handleForceMarkdownConversion}
                disabled={!editable || isGuest}
                title={t("tiptap.markdownForceConvert")}
              >
                <FileType size={14} />
              </ToolbarButton>
            </>
          )}
          {!isMenuGroupHidden("format") && (
            /* 清除全部 inline 文本格式（Mod-Shift-X 同等效果） */
            <ToolbarButton
              onClick={() =>
                editor
                  .chain()
                  .focus()
                  .unsetMark("textStyle")
                  .unsetMark("highlight")
                  .unsetMark("bold")
                  .unsetMark("italic")
                  .unsetMark("underline")
                  .unsetMark("strike")
                  .unsetMark("code")
                  .run()
              }
              title={t('tiptap.clearFormat') || "清除格式 (Ctrl+Shift+X)"}
            >
              <Eraser size={14} />
            </ToolbarButton>
          )}
          {!isGuest && !isMenuGroupHidden("capture") && (
            <>
              <div className="w-px h-4 bg-app-border mx-0.5" />
              <ToolbarButton
                onClick={openTaskCapture}
                title={t("tasks.quickCaptureToInbox", { defaultValue: "快速捕获到收集箱" })}
              >
                <ClipboardPlus size={14} className="text-blue-500" />
              </ToolbarButton>
              {!note.isTrashed && (
                <ToolbarButton
                  onClick={handleForwardToDiary}
                  title={t("tiptap.forwardToDiary", { defaultValue: "转发到说说" })}
                >
                  <MessageSquareQuote size={14} className="text-emerald-500" />
                </ToolbarButton>
              )}
              {aiAvailable && !isMenuGroupHidden("ai") && (
                <ToolbarButton onClick={openAIAssistant} title={t('agent.quickRewrite')}>
                  <Sparkles size={14} className="text-violet-500" />
                </ToolbarButton>
              )}
              {editorActions.menu("editor.selection", { iconSize: 14, compact: true })}
            </>
          )}
        </SelectionToolbar>
        )
      )}

      {/* 链接气泡菜单：光标停在链接内（无选区）或鼠标 hover 链接时浮出 — 打开 / 编辑 / 取消链接 */}
      {/* 抽屉打开期间不渲染链接气泡：双保险，防 hover/caret 在抽屉打开后又把它弹回来。 */}
      {editor && editable && linkBubble.open && !attachmentPreview && (
        <div
          className="fixed z-50 flex items-center gap-1 bg-app-elevated border border-app-border rounded-lg shadow-lg px-2 py-1 max-w-[320px]"
          style={{ top: linkBubble.top, left: linkBubble.left }}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => {
            // 鼠标进入气泡本体时，取消 hover 关闭定时器，保证点击按钮可达
            if (linkHoverCloseTimer.current) {
              clearTimeout(linkHoverCloseTimer.current);
              linkHoverCloseTimer.current = null;
            }
          }}
          onMouseLeave={() => {
            // 仅对 hover 触发的气泡生效；caret 触发的气泡跟随光标/blur 关闭
            if (linkBubble.source !== "hover") return;
            if (linkHoverCloseTimer.current) clearTimeout(linkHoverCloseTimer.current);
            linkHoverCloseTimer.current = setTimeout(() => {
              setLinkBubble(b => (b.open && b.source === "hover") ? { ...b, open: false } : b);
            }, 150);
          }}
        >
          {/* href 预览：超长时截断，给足上下文 + tooltip 完整 */}
          <a
            href={linkBubble.href}
            target="_blank"
            rel="noopener noreferrer"
            title={linkBubble.href}
            className="text-xs text-app-muted hover:text-app-accent truncate max-w-[160px] underline-offset-2 hover:underline"
          >
            {linkBubble.href}
          </a>
          <div className="w-px h-4 bg-app-border mx-0.5" />
          {/* 附件链接提供明确的详情与下载次级操作；普通 http(s) 链接
             保留"打开链接"在新标签页打开。 */}
          {linkedAttachmentId ? (
            <>
              <ToolbarButton
                onClick={() => void loadAndShowAttachmentDetail(linkedAttachmentId)}
                title={t("tiptap.viewAttachmentDetails", { defaultValue: "查看附件详情" })}
              >
                <Info size={14} />
              </ToolbarButton>
              <AttachmentOpenWith id={linkedAttachmentId} />
              <ToolbarButton
                onClick={() => {
                  void downloadAttachment(linkBubble.href, linkBubble.filename || "");
                }}
                title={t('tiptap.linkDownload')}
              >
                <Download size={14} />
              </ToolbarButton>
            </>
          ) : (
            <ToolbarButton
              onClick={() => openLinkUrl(linkBubble.href)}
              title={t('tiptap.linkOpen')}
            >
              <ExternalLink size={14} />
            </ToolbarButton>
          )}
          <ToolbarButton
            onClick={() => {
              // hover 触发时光标可能不在链接上，必须传入 from/to 让两个 callback
              // 内部先 setTextSelection 再 extendMarkRange，否则 unsetLink 会静默失败。
              // caret 触发时 from===to===0 不传，沿用当前选区语义。
              const range = linkBubble.source === "hover" && linkBubble.from < linkBubble.to
                ? { from: linkBubble.from, to: linkBubble.to } : undefined;
              void openLinkEditor(range);
            }}
            title={t('tiptap.linkEdit')}
          >
            <LinkIcon size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => {
              const range = linkBubble.source === "hover" && linkBubble.from < linkBubble.to
                ? { from: linkBubble.from, to: linkBubble.to } : undefined;
              removeLink(range);
            }}
            title={t('tiptap.linkRemove')}
          >
            <Unlink2 size={14} />
          </ToolbarButton>
        </div>
      )}

      {/* 选中图片后的统一操作入口：桌面悬浮工具条，移动端底部 Sheet */}
      {editor && editable && !isGuest && imageBubble.open && !isMobile && (
        <div
          className="fixed z-50 flex items-center gap-0.5 bg-app-elevated border border-app-border rounded-lg shadow-lg p-1"
          style={{ top: imageBubble.top, left: imageBubble.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <ToolbarButton title={t("tiptap.imageViewLarge")} onClick={handlePreviewSelectedImage}>
            <ExternalLink size={14} />
          </ToolbarButton>
          <ToolbarButton
            title={t("tiptap.imageReplace")}
            disabled={replacingImage}
            onClick={handleReplaceSelectedImage}
          >
            <Upload size={14} />
          </ToolbarButton>
          <ToolbarButton title={t("tiptap.imageEditComingSoon")} onClick={handleEditSelectedImage}>
            <Palette size={14} />
          </ToolbarButton>
          <ToolbarButton title={t("tiptap.imageDownload")} onClick={() => { void handleDownloadSelectedImage(); }}>
            <Download size={14} />
          </ToolbarButton>
          <EditorImageTransformControls editor={editor} />
          <div className="relative">
            <ToolbarButton
              title={t("common.more", { defaultValue: "更多" })}
              isActive={imageSizeMenuOpen}
              onClick={() => setImageSizeMenuOpen((v) => !v)}
            >
              <MoreHorizontal size={14} />
            </ToolbarButton>
            {imageSizeMenuOpen && (
              <div
                className="absolute right-0 top-full mt-1 z-50 w-56 rounded-xl border border-app-border bg-app-elevated p-1.5 shadow-xl"
                data-popover
              >
                {IMAGE_SIZE_PRESETS.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-xs text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
                    onClick={() => handleSetSelectedImageSize(s.ratio)}
                  >
                    {t(s.labelKey)}
                  </button>
                ))}
                <div className="my-1 h-px bg-app-border" />
                <button
                  type="button"
                  className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-xs text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
                  onClick={() => handleSetSelectedImageSize(null)}
                >
                  {t("tiptap.imageSizeOriginal")}
                </button>
                <div className="my-1 h-px bg-app-border" />
                {selectedImageCanLocalize && (
                  <button
                    type="button"
                    disabled={localizingSelectedImage}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:opacity-40"
                    onClick={() => { void handleLocalizeSelectedImage(); }}
                  >
                    <Paperclip size={14} />
                    {t("tiptap.imageLocalize", { defaultValue: "转存为附件" })}
                  </button>
                )}
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
                  onClick={() => { void handleCopySelectedImageSrc(); }}
                >
                  <Copy size={14} />
                  {t("tiptap.imageCopyAddress")}
                </button>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-red-500 hover:bg-red-500/10"
                  onClick={handleDeleteSelectedImage}
                >
                  <Trash2 size={14} />
                  {t("tiptap.imageDelete")}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {editor && editable && !isGuest && imageBubble.open && isMobile && (
        <div
          className="fixed bottom-0 left-0 right-0 z-50 bg-app-elevated border-t border-app-border px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-8px_24px_rgba(15,23,42,0.12)]"
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-medium text-tx-primary">{t("tiptap.imageActions")}</span>
            <button
              type="button"
              className="rounded-md p-1.5 text-tx-secondary hover:bg-app-hover"
              onClick={() => setImageBubble((b) => ({ ...b, open: false }))}
              aria-label={t("common.close")}
            >
              <X size={16} />
            </button>
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {[
              { key: "view", label: t("tiptap.imageViewLarge"), icon: ExternalLink, action: handlePreviewSelectedImage },
              { key: "replace", label: t("tiptap.imageReplace"), icon: Upload, action: handleReplaceSelectedImage, disabled: replacingImage },
              { key: "edit", label: t("tiptap.imageEdit"), icon: Palette, action: handleEditSelectedImage },
              { key: "download", label: t("tiptap.imageDownload"), icon: Download, action: () => { void handleDownloadSelectedImage(); } },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  disabled={item.disabled}
                  onClick={item.action}
                  className="flex h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg border border-app-border bg-app-surface px-0.5 text-[10px] text-tx-secondary active:bg-app-hover disabled:opacity-40"
                >
                  <Icon size={16} />
                  <span className="max-w-full truncate leading-tight">{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setImageSizeMenuOpen((value) => !value)}
              aria-expanded={imageSizeMenuOpen}
              className={`flex h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg border px-0.5 text-[10px] active:bg-app-hover ${imageSizeMenuOpen ? "border-accent-primary bg-accent-primary/10 text-accent-primary" : "border-app-border bg-app-surface text-tx-secondary"}`}
            >
              <MoreHorizontal size={16} />
              {t("common.more", { defaultValue: "更多" })}
            </button>
          </div>
          <EditorImageTransformControls editor={editor} mobile />
          {imageSizeMenuOpen && (
            <div className="mt-2 rounded-xl border border-app-border bg-app-hover/40 p-2">
              <div className="mb-1.5 text-[10px] font-medium text-tx-tertiary">{t("tiptap.imageMoreSizes")}</div>
              <div className="flex gap-1.5 overflow-x-auto hide-scrollbar">
                {IMAGE_SIZE_PRESETS.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    className="h-8 shrink-0 rounded-lg border border-app-border bg-app-surface px-2.5 text-[11px] text-tx-secondary active:bg-app-hover"
                    onClick={() => handleSetSelectedImageSize(s.ratio)}
                  >
                    {t(s.labelKey)}
                  </button>
                ))}
                <button
                  type="button"
                  className="h-8 shrink-0 rounded-lg border border-app-border bg-app-surface px-2.5 text-[11px] text-tx-secondary active:bg-app-hover"
                  onClick={() => handleSetSelectedImageSize(null)}
                >
                  {t("tiptap.imageSizeOriginal")}
                </button>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                {selectedImageCanLocalize && (
                  <button
                    type="button"
                    disabled={localizingSelectedImage}
                    onClick={() => { void handleLocalizeSelectedImage(); }}
                    className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-app-border bg-app-surface text-[11px] text-tx-secondary active:bg-app-hover disabled:opacity-40"
                  >
                    <Paperclip size={14} />
                    {t("tiptap.imageLocalize", { defaultValue: "转存为附件" })}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => { void handleCopySelectedImageSrc(); }}
                  className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-app-border bg-app-surface text-[11px] text-tx-secondary active:bg-app-hover"
                >
                  <Copy size={14} />
                  {t("tiptap.imageCopyAddress")}
                </button>
                <button
                  type="button"
                  onClick={handleDeleteSelectedImage}
                  className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-red-500/20 bg-red-500/10 text-[11px] text-red-500 active:bg-red-500/20"
                >
                  <Trash2 size={14} />
                  {t("tiptap.imageDelete")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 选区气泡菜单：表格操作（行/列/合并/拆分/表头/删除）
          光标停在表格内（空选区）时浮出，按钮直接调 Tiptap 内置命令。
          合并/拆分依赖 CellSelection——用户必须先按住鼠标拖选多个单元格再点合并。 */}
      {editor && editable && tableBubble.open && (() => {
        const phoneMatch = tableBubble.cellText.match(/(?:\+86[\s-]?)?1[3-9]\d{9}/);
        const phone = phoneMatch ? phoneMatch[0].replace(/[\s-]/g, "").replace(/^\+86/, "") : null;

        // ── 移动端：底部 Sheet 工具栏 ──
        if (isMobile) {
          return (
            <>
              {/* 一级操作条：固定底部 */}
              <div
                className="fixed bottom-0 left-0 right-0 z-50 bg-app-elevated border-t border-app-border px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
                onMouseDown={(e) => e.preventDefault()}
              >
                {/* 内容操作行 */}
                <div className="flex items-center gap-1.5 mb-2">
                  {phone ? (
                    <>
                      <button onClick={() => { navigator.clipboard.writeText(phone); toast.success(t("tiptap.cellCopied", { defaultValue: "已复制" })); }}
                        className="flex-1 h-10 rounded-lg bg-accent-primary/10 text-accent-primary text-xs font-medium active:bg-accent-primary/20 transition-colors">
                        📋 {t("tiptap.cellCopyPhone", { defaultValue: "复制号码" })}
                      </button>
                      <button onClick={() => window.open(`tel:${phone}`, "_self")}
                        className="flex-1 h-10 rounded-lg bg-green-500/10 text-green-600 dark:text-green-400 text-xs font-medium active:bg-green-500/20 transition-colors">
                        📞 {t("tiptap.cellCallPhone", { defaultValue: "拨打" })}
                      </button>
                      <button onClick={() => window.open(`sms:${phone}`, "_self")}
                        className="flex-1 h-10 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 text-xs font-medium active:bg-blue-500/20 transition-colors">
                        💬 {t("tiptap.cellSmsPhone", { defaultValue: "短信" })}
                      </button>
                    </>
                  ) : (
                    <button onClick={() => {
                      const text = tableBubble.cellText || "";
                      navigator.clipboard.writeText(text);
                      toast.success(t("tiptap.cellCopied", { defaultValue: "已复制" }));
                    }}
                      className="flex-1 h-10 rounded-lg bg-accent-primary/10 text-accent-primary text-xs font-medium active:bg-accent-primary/20 transition-colors">
                      📋 {t("tiptap.cellCopyText", { defaultValue: "复制文本" })}
                    </button>
                  )}
                </div>
                {/* 结构操作行：行 / 列 / 更多 */}
                <div className="flex items-center gap-1.5">
                  <button onClick={() => setTableSheet(tableSheet === "row" ? null : "row")}
                    className={cn("flex-1 h-10 rounded-lg text-xs font-medium transition-colors",
                      tableSheet === "row" ? "bg-accent-primary text-white" : "bg-app-hover text-tx-secondary active:bg-app-hover/80")}>
                    <Rows3 size={14} className="inline mr-1 -mt-0.5" />
                    {t("tiptap.sheetRow", { defaultValue: "行" })}
                  </button>
                  <button onClick={() => setTableSheet(tableSheet === "col" ? null : "col")}
                    className={cn("flex-1 h-10 rounded-lg text-xs font-medium transition-colors",
                      tableSheet === "col" ? "bg-accent-primary text-white" : "bg-app-hover text-tx-secondary active:bg-app-hover/80")}>
                    <Columns3 size={14} className="inline mr-1 -mt-0.5" />
                    {t("tiptap.sheetCol", { defaultValue: "列" })}
                  </button>
                  <button onClick={() => setTableSheet(tableSheet === "more" ? null : "more")}
                    className={cn("flex-1 h-10 rounded-lg text-xs font-medium transition-colors",
                      tableSheet === "more" ? "bg-accent-primary text-white" : "bg-app-hover text-tx-secondary active:bg-app-hover/80")}>
                    ⋯ {t("tiptap.sheetMore", { defaultValue: "更多" })}
                  </button>
                </div>
              </div>

              {/* 二级 Sheet */}
              {tableSheet && (
                <div className="fixed bottom-[max(5.5rem,calc(5.5rem+env(safe-area-inset-bottom)))] left-0 right-0 z-50 px-2"
                  onMouseDown={(e) => e.preventDefault()}>
                  <div className="bg-app-elevated border border-app-border rounded-xl shadow-xl p-1.5 max-w-md mx-auto">
                    {tableSheet === "row" && (<>
                      <button onClick={() => { editor.chain().focus().addRowBefore().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover active:bg-app-hover/80 transition-colors">
                        ↑ {t("tiptap.addRowBefore", { defaultValue: "上方插入行" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().addRowAfter().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover active:bg-app-hover/80 transition-colors">
                        ↓ {t("tiptap.addRowAfter", { defaultValue: "下方插入行" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().deleteRow().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-red-500 hover:bg-red-500/10 active:bg-red-500/20 transition-colors">
                        🗑 {t("tiptap.deleteRow", { defaultValue: "删除当前行" })}
                      </button>
                    </>)}
                    {tableSheet === "col" && (<>
                      <button onClick={() => { editor.chain().focus().addColumnBefore().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover active:bg-app-hover/80 transition-colors">
                        ← {t("tiptap.addColumnBefore", { defaultValue: "左侧插入列" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().addColumnAfter().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover active:bg-app-hover/80 transition-colors">
                        → {t("tiptap.addColumnAfter", { defaultValue: "右侧插入列" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().deleteColumn().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-red-500 hover:bg-red-500/10 active:bg-red-500/20 transition-colors">
                        🗑 {t("tiptap.deleteColumn", { defaultValue: "删除当前列" })}
                      </button>
                      <div className="h-px bg-app-border my-1" />
                      <div className="px-3 pb-1 pt-1 text-[11px] font-medium text-tx-tertiary">
                        {t("tiptap.tableColumnWidth", { defaultValue: "当前列宽" })}
                      </div>
                      <div className="grid grid-cols-4 gap-1 px-1 pb-1">
                        {([
                          ["auto", t("tiptap.tableWidthAuto", { defaultValue: "自动" }), null],
                          ["narrow", t("tiptap.tableWidthNarrow", { defaultValue: "窄" }), 96],
                          ["medium", t("tiptap.tableWidthMedium", { defaultValue: "中" }), 160],
                          ["wide", t("tiptap.tableWidthWide", { defaultValue: "宽" }), 240],
                        ] as const).map(([key, label, width]) => (
                          <button
                            key={key}
                            onClick={() => { setCurrentTableColumnWidth(width); setTableSheet(null); }}
                            className="h-10 rounded-lg bg-app-hover px-2 text-xs text-tx-secondary active:bg-accent-primary/15 active:text-accent-primary"
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </>)}
                    {tableSheet === "more" && (<>
                      <button onClick={() => { editor.chain().focus().mergeCells().run(); setTableSheet(null); }}
                        disabled={!editor.can().mergeCells()}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover disabled:opacity-40 transition-colors">
                        <Merge size={14} className="inline mr-2 -mt-0.5" />
                        {t("tiptap.mergeCells", { defaultValue: "合并单元格" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().splitCell().run(); setTableSheet(null); }}
                        disabled={!editor.can().splitCell()}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover disabled:opacity-40 transition-colors">
                        <Split size={14} className="inline mr-2 -mt-0.5" />
                        {t("tiptap.splitCell", { defaultValue: "拆分单元格" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().toggleHeaderRow().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover transition-colors">
                        <Heading size={14} className="inline mr-2 -mt-0.5" />
                        {t("tiptap.toggleHeaderRow", { defaultValue: "切换表头行" })}
                      </button>
                      <button onClick={() => { editor.chain().focus().toggleHeaderColumn().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover transition-colors">
                        <Heading size={14} className="inline mr-2 -mt-0.5 rotate-90" />
                        {t("tiptap.toggleHeaderColumn", { defaultValue: "切换表头列" })}
                      </button>
                      <div className="h-px bg-app-border my-1" />
                      <div className="px-3 pb-1 pt-1 text-[11px] font-medium text-tx-tertiary">
                        {t("tiptap.tableAlign", { defaultValue: "表格对齐" })}
                      </div>
                      <div className="grid grid-cols-3 gap-1 px-1 pb-1">
                        {([
                          ["left", t("tiptap.alignLeft", { defaultValue: "左对齐" })],
                          ["center", t("tiptap.alignCenter", { defaultValue: "居中" })],
                          ["right", t("tiptap.alignRight", { defaultValue: "右对齐" })],
                        ] as const).map(([align, label]) => (
                          <button
                            key={align}
                            onClick={() => { editor.chain().focus().setTableLayoutAlign(align).run(); setTableSheet(null); }}
                            className={cn(
                              "h-10 rounded-lg px-2 text-xs transition-colors",
                              editor.getAttributes("table").tableLayoutAlign === align
                                ? "bg-accent-primary/15 text-accent-primary"
                                : "bg-app-hover text-tx-secondary",
                            )}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <div className="px-3 pb-1 pt-1 text-[11px] font-medium text-tx-tertiary">
                        {t("tiptap.tableWidth", { defaultValue: "表格宽度" })}
                      </div>
                      <div className="grid grid-cols-2 gap-1 px-1 pb-1">
                        <button
                          onClick={() => { editor.chain().focus().setTableWidthMode("auto").run(); setTableSheet(null); }}
                          className={cn(
                            "h-10 rounded-lg px-2 text-xs transition-colors",
                            editor.getAttributes("table").tableWidthMode !== "full"
                              ? "bg-accent-primary/15 text-accent-primary"
                              : "bg-app-hover text-tx-secondary",
                          )}
                        >
                          {t("tiptap.tableWidthAuto", { defaultValue: "自动" })}
                        </button>
                        <button
                          onClick={() => { editor.chain().focus().setTableWidthMode("full").run(); setTableSheet(null); }}
                          className={cn(
                            "h-10 rounded-lg px-2 text-xs transition-colors",
                            editor.getAttributes("table").tableWidthMode === "full"
                              ? "bg-accent-primary/15 text-accent-primary"
                              : "bg-app-hover text-tx-secondary",
                          )}
                        >
                          100%
                        </button>
                      </div>
                      <button onClick={() => {
                        const view = editor.view;
                        const { from } = view.state.selection;
                        let tableEl: HTMLTableElement | null = null;
                        try { tableEl = (view.domAtPos(from).node as Element)?.closest?.("table") as HTMLTableElement | null; } catch {}
                        const rows = tableEl?.querySelectorAll("tr").length ?? 3;
                        const cols = tableEl?.querySelector("tr")?.children.length ?? 3;
                        setResizeDialog({ open: true, rows, cols });
                        setTableSheet(null);
                        setTableBubble(b => ({ ...b, open: false }));
                      }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-tx-secondary hover:bg-app-hover transition-colors">
                        ⊞ {t("tiptap.resizeTable", { defaultValue: "调整尺寸" })}
                      </button>
                      <div className="h-px bg-app-border my-1" />
                      <button onClick={() => { editor.chain().focus().deleteTable().run(); setTableSheet(null); }}
                        className="w-full h-11 rounded-lg px-3 text-left text-sm text-red-500 hover:bg-red-500/10 active:bg-red-500/20 transition-colors">
                        <Trash2 size={14} className="inline mr-2 -mt-0.5" />
                        {t("tiptap.deleteTable", { defaultValue: "删除表格" })}
                      </button>
                    </>)}
                  </div>
                </div>
              )}
            </>
          );
        }

        // ── 桌面端：浮动工具条（保持原样）──
        return (
        <div
          className="fixed z-50 flex items-center gap-px bg-app-elevated border border-app-border rounded-lg shadow-lg p-0.5"
          style={{ top: tableBubble.top, left: tableBubble.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {phone && (<>
            <ToolbarButton compact title={t("tiptap.cellCopyPhone", { defaultValue: "复制号码" })} onClick={() => { navigator.clipboard.writeText(phone); }}>
              <span className="text-[11px] px-0.5">📋</span>
            </ToolbarButton>
            <ToolbarButton compact title={t("tiptap.cellCallPhone", { defaultValue: "拨打电话" })} onClick={() => window.open(`tel:${phone}`, "_self")}>
              <span className="text-[11px] px-0.5">📞</span>
            </ToolbarButton>
            <ToolbarButton compact title={t("tiptap.cellSmsPhone", { defaultValue: "发短信" })} onClick={() => window.open(`sms:${phone}`, "_self")}>
              <span className="text-[11px] px-0.5">💬</span>
            </ToolbarButton>
            <div className="w-px h-3 bg-app-border mx-0.5" />
          </>)}
          <ToolbarButton compact title={t("tiptap.addRowBefore")} onClick={() => editor.chain().focus().addRowBefore().run()}>
            <Rows3 size={14} className="rotate-180" />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.addRowAfter")} onClick={() => editor.chain().focus().addRowAfter().run()}>
            <Rows3 size={14} />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.deleteRow")} onClick={() => editor.chain().focus().deleteRow().run()}>
            <span className="flex items-center"><Rows3 size={14} /><Trash2 size={10} className="-ml-0.5" /></span>
          </ToolbarButton>
          <div className="w-px h-3 bg-app-border mx-0.5" />
          <ToolbarButton compact title={t("tiptap.addColumnBefore")} onClick={() => editor.chain().focus().addColumnBefore().run()}>
            <Columns3 size={14} className="-scale-x-100" />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.addColumnAfter")} onClick={() => editor.chain().focus().addColumnAfter().run()}>
            <Columns3 size={14} />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.deleteColumn")} onClick={() => editor.chain().focus().deleteColumn().run()}>
            <span className="flex items-center"><Columns3 size={14} /><Trash2 size={10} className="-ml-0.5" /></span>
          </ToolbarButton>
          <div className="w-px h-3 bg-app-border mx-0.5" />
          <ToolbarButton compact title={t("tiptap.mergeCells")} disabled={!editor.can().mergeCells()} onClick={() => editor.chain().focus().mergeCells().run()}>
            <Merge size={14} />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.splitCell")} disabled={!editor.can().splitCell()} onClick={() => editor.chain().focus().splitCell().run()}>
            <Split size={14} />
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.toggleHeaderRow")} onClick={() => editor.chain().focus().toggleHeaderRow().run()}>
            <Heading size={14} />
          </ToolbarButton>
          <div className="w-px h-3 bg-app-border mx-0.5" />
          <ToolbarButton
            compact
            title={t("tiptap.tableAlignLeft", { defaultValue: "表格左对齐" })}
            isActive={editor.getAttributes("table").tableLayoutAlign !== "center" && editor.getAttributes("table").tableLayoutAlign !== "right"}
            onClick={() => editor.chain().focus().setTableLayoutAlign("left").run()}
          >
            <AlignLeft size={14} />
          </ToolbarButton>
          <ToolbarButton
            compact
            title={t("tiptap.tableAlignCenter", { defaultValue: "表格居中" })}
            isActive={editor.getAttributes("table").tableLayoutAlign === "center"}
            onClick={() => editor.chain().focus().setTableLayoutAlign("center").run()}
          >
            <AlignCenter size={14} />
          </ToolbarButton>
          <ToolbarButton
            compact
            title={t("tiptap.tableAlignRight", { defaultValue: "表格右对齐" })}
            isActive={editor.getAttributes("table").tableLayoutAlign === "right"}
            onClick={() => editor.chain().focus().setTableLayoutAlign("right").run()}
          >
            <AlignRight size={14} />
          </ToolbarButton>
          <ToolbarButton
            compact
            title={t("tiptap.tableWidthAuto", { defaultValue: "表格自动宽度" })}
            isActive={editor.getAttributes("table").tableWidthMode !== "full"}
            onClick={() => editor.chain().focus().setTableWidthMode("auto").run()}
          >
            <span className="text-[9px] font-semibold">AUTO</span>
          </ToolbarButton>
          <ToolbarButton
            compact
            title={t("tiptap.tableWidthFull", { defaultValue: "表格宽度 100%" })}
            isActive={editor.getAttributes("table").tableWidthMode === "full"}
            onClick={() => editor.chain().focus().setTableWidthMode("full").run()}
          >
            <span className="text-[9px] font-semibold">100%</span>
          </ToolbarButton>
          <ToolbarButton compact title={t("tiptap.resizeTable")} onClick={() => {
            const view = editor.view;
            const { from } = view.state.selection;
            let tableEl: HTMLTableElement | null = null;
            try { tableEl = (view.domAtPos(from).node as Element)?.closest?.("table") as HTMLTableElement | null; } catch {}
            const rows = tableEl?.querySelectorAll("tr").length ?? 3;
            const cols = tableEl?.querySelector("tr")?.children.length ?? 3;
            setResizeDialog({ open: true, rows, cols });
            setTableBubble(b => ({ ...b, open: false }));
          }}>
            <span className="text-[10px] px-0.5 tabular-nums">⊞</span>
          </ToolbarButton>
          <div className="w-px h-3 bg-app-border mx-0.5" />
          <ToolbarButton compact title={t("tiptap.deleteTable")} onClick={() => editor.chain().focus().deleteTable().run()}>
            <Trash2 size={14} className="text-red-500" />
          </ToolbarButton>
        </div>
        );
      })()}

      {/* 调整表格尺寸对话框 */}
      <TableResizeDialog
        open={resizeDialog.open}
        initialRows={resizeDialog.rows}
        initialCols={resizeDialog.cols}
        onCancel={() => setResizeDialog(d => ({ ...d, open: false }))}
        onConfirm={(targetRows, targetCols) => {
          // 按当前表格的行列数差值，批量加/删行列
          // 注意：必须保证光标在表格内（关闭气泡时焦点已落在 cell 上，没问题）
          const chain = editor.chain().focus();
          const dRow = targetRows - resizeDialog.rows;
          const dCol = targetCols - resizeDialog.cols;
          for (let i = 0; i < Math.abs(dRow); i++) {
            if (dRow > 0) chain.addRowAfter();
            else chain.deleteRow();
          }
          for (let i = 0; i < Math.abs(dCol); i++) {
            if (dCol > 0) chain.addColumnAfter();
            else chain.deleteColumn();
          }
          chain.run();
          setResizeDialog(d => ({ ...d, open: false }));
        }}
      />

      {/* Editor content
          paddingBottom 仅吃键盘高度即可（避光标被键盘遮）。
          v2026-05-18 起移除底部移动浮动工具栏，由顶部 sticky 主工具栏统一承担
          所有格式化命令。 */}
      <div
        ref={setScrollContainerRef}
        data-note-reading-scroll="richtext"
        className={cn(scrollLayout.content, "pb-12")}
        style={{ paddingBottom: "calc(3rem + var(--keyboard-height, 0px) + var(--outline-scroll-reserve, 0px))" }}
        onContextMenu={(event) => {
          if (!editable || isMobile || !editorExperience.enableEditorContextMenu || event.shiftKey) return;
          const targetEl = event.target as HTMLElement | null;
          // 保留图片、链接、标题输入框与非编辑态元素自身的菜单，不抢占
          if (targetEl?.closest("img, a, [data-popover], [role='menu'], [data-mobile-editor-title], input, textarea")) return;
          event.preventDefault();
          const coords = editor.view.posAtCoords({ left: event.clientX, top: event.clientY });
          const blockPos = coords?.pos ?? editor.state.selection.from;
          setBubble((b) => (b.open ? { ...b, open: false } : b));
          setContextMenu({
            open: true,
            top: event.clientY,
            left: event.clientX,
            blockPos,
          });
        }}
      >
        {/* Title — 纳入正文滚动容器，浏览长笔记时标题自然随正文滚动不固定占位 */}
        {!presentationMode && (
          <div
            data-mobile-editor-title=""
            className={cn("px-4 md:px-8 pb-0", compactMobileEditing ? "pt-2" : "pt-3")}
          >
            <textarea
              ref={titleRef}
              rows={1}
              defaultValue={note.title}
              onBlur={handleTitleBlur}
              onCompositionStart={handleTitleCompositionStart}
              onCompositionEnd={handleTitleCompositionEnd}
              onInput={(event) => {
                const el = event.currentTarget;
                el.style.height = "auto";
                el.style.height = `${el.scrollHeight}px`;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isTitleComposingRef.current) event.preventDefault();
              }}
              placeholder={t('tiptap.titlePlaceholder')}
              spellCheck={false}
              readOnly={!editable}
              className={cn(
                "block w-full resize-none overflow-hidden break-words bg-transparent p-0 text-lg leading-7 md:text-xl font-semibold text-tx-primary placeholder:text-tx-tertiary focus:outline-none no-focus-ring",
                !editable && "cursor-default"
              )}
            />
            <div
              data-mobile-editor-metadata=""
              className={cn("flex items-center flex-wrap gap-x-3 gap-y-0.5 mt-1 text-[10px] text-tx-tertiary", compactMobileEditing && "hidden")}
            >
              <span>{t('tiptap.version')}{note.version}</span>
              <span className="max-md:hidden">·</span>
              <span>{t('tiptap.updatedAt')}{formatServerTime(note.updatedAt)}</span>
              <span className="max-md:hidden">·</span>
              <WordStatsDisplay
                ref={wordStatsDisplayRef}
                wordsLabel={t('tiptap.words')}
                charsLabel={t('tiptap.chars')}
              />
            </div>
          </div>
        )}

        {/* Tag Bar：访客模式下隐藏（TagInput 依赖 AppProvider + 登录态 API） */}
        {!isGuest && !windowedSection && (
          <div className={cn("px-4 md:px-8 pb-1", compactMobileEditing && "hidden focus-within:block")}>
            <TagInput
              noteId={note.id}
              noteTags={note.tags || []}
              onTagsChange={onTagsChange}
              mobileCompact
            />
          </div>
        )}

        {/* Reserve the desktop block controls (55px including the hover bridge) inside .ProseMirror itself
            so vertical drags along the left handle gutter still hit ProseMirror dragover/drop/dropcursor. */}
        <div
          className={cn(
            "px-4 md:pl-0 md:pr-8",
            editable && !isMobile && editorExperience.showBlockHandle
              ? "[&_.ProseMirror]:md:pl-[68px]"
              : "[&_.ProseMirror]:md:pl-[48px]",
          )}
        >
          <AttachmentNoteContext.Provider value={isGuest ? null : note.id}>
            <EditorContent editor={editor} />
          </AttachmentNoteContext.Provider>
          <RichTextBlockControls editor={editor} editable={editable} isMobile={isMobile} />
          <RichTextContextMenu
            editor={editor}
            state={contextMenu}
            editable={editable}
            isGuest={isGuest}
            isTrashed={Boolean(note.isTrashed)}
            aiAvailable={aiAvailable}
            onClose={() => setContextMenu((prev) => (prev.open ? { ...prev, open: false } : prev))}
            onCopySelection={copySelectionText}
            onSelectAll={selectAllText}
            onOpenLinkEditor={() => void openLinkEditor()}
            onInsertImage={handleImageUpload}
            onInsertTextBox={insertTextBox}
            onForwardToDiary={handleForwardToDiary}
          />
          <NoteLinkHoverPreview root={editor.view.dom} />
        </div>
      </div>

      {/* 附件内嵌预览：复用 AttachmentDetailDrawer
          - 触发：点正文里的 📎 附件链接（任意类型，data-attachment="1"）
          - 类型分流：
              .docx → 通过 renderPreview 走 DocxAttachmentPreview（保留"上传新版本"能力）
              其他  → 组件内置 AttachmentPreview（图片 / 视频 / 音频 / 文本 / 代码 / SVG）
          - 与文件管理中心同款抽屉：含外链分享 / 重命名 / 元信息 / 反向引用 / 下载。
          - 不开启 showDelete：编辑器场景里附件可能就是当前笔记自己引用的，删了会破图。 */}
      {attachmentPreview && (
        <AttachmentDetailDrawer
          attachmentId={attachmentPreview.id}
          onClose={() => setAttachmentPreview(null)}
          onConvertToNote={(detail) => {
            const sourceNoteId = noteRef.current?.id;
            if (!sourceNoteId) return;
            setAttachmentPreview(null);
            requestHtmlAttachmentConvert({ noteId: sourceNoteId, attachmentId: detail.id, filename: detail.filename });
          }}
          renderPreview={
            attachmentPreview.isDocx
              ? (detail, expanded) => (
                  <Suspense fallback={<div className="p-6 text-xs text-tx-tertiary">加载预览组件…</div>}>
                    <DocxAttachmentPreview
                      url={detail.url}
                      filename={detail.filename}
                      heightClass={expanded ? "min-h-[80vh]" : "min-h-[600px]"}
                      onReplace={async (file) => {
                        // 上传新 .docx 覆盖旧附件 + 更新笔记 content 指向新 url。
                        const oldId = detail.id;
                        const noteId = noteRef.current?.id || "";
                        if (!noteId) {
                          toast.error("无法识别当前笔记，刷新后重试");
                          return;
                        }
                        try {
                          const { replaceWordAttachment } = await import("@/lib/wordNoteService");
                          const res = await replaceWordAttachment({ noteId, oldAttachmentId: oldId, file });
                          toast.success("已上传新版本");
                          // 关掉预览：旧 id 已失效，再渲染会报错。
                          setAttachmentPreview(null);
                          // 触发笔记内容刷新：让外层 EditorPane 拉一次最新 note。
                          try {
                            window.dispatchEvent(new CustomEvent("nowen:note-updated", { detail: { noteId: res.note.id } }));
                          } catch { /* ignore */ }
                        } catch (err: any) {
                          console.error("Replace docx failed:", err);
                          toast.error(err?.message || "上传新版本失败");
                        }
                      }}
                    />
                  </Suspense>
                )
              : undefined
          }
        />
      )}

      {/* 回到顶部按钮：滚动超过阈值后显示在编辑区右下角 */}
      <AnimatePresence>
        {showBackToTop && !compactMobileEditing && scrollLayout.ownsViewportOverlay && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.9 }}
            transition={{ duration: 0.15 }}
            onClick={scrollToTop}
            title={t("tiptap.backToTop", "回到顶部")}
            aria-label={t("tiptap.backToTop", "回到顶部")}
            className="absolute right-4 md:right-6 z-30 w-9 h-9 flex items-center justify-center rounded-full bg-app-elevated border border-app-border text-tx-secondary hover:text-accent-primary hover:border-accent-primary/50 shadow-lg backdrop-blur-sm transition-colors"
            style={{ bottom: "calc(1rem + var(--keyboard-height, 0px))" }}
          >
            <ArrowUp size={16} />
          </motion.button>
        )}
      </AnimatePresence>

      {/* Markdown 粘贴转换提示 Toast */}
      <AnimatePresence>
        {pasteToast && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.95 }}
            transition={{ duration: 0.2 }}
            className={cn(
              "fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 px-4 py-2.5 rounded-xl shadow-lg border text-sm font-medium backdrop-blur-sm",
              pasteToast.type === "converting" && "bg-accent-primary/10 border-accent-primary/20 text-accent-primary",
              pasteToast.type === "success" && "bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400",
              pasteToast.type === "error" && "bg-red-500/10 border-red-500/20 text-red-600 dark:text-red-400",
              pasteToast.type === "confirm" && "bg-sky-500/10 border-sky-500/20 text-sky-600 dark:text-sky-400"
            )}
          >
            {pasteToast.type === "converting" && (
              <FileType size={16} className="animate-pulse" />
            )}
            {pasteToast.type === "success" && <Check size={16} />}
            {pasteToast.type === "error" && <AlertCircle size={16} />}
            {pasteToast.type === "confirm" && <Info size={16} />}
            <span>{pasteToast.message}</span>
            {pasteToast.type === "confirm" && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const action = pasteToast.onAction;
                    dismissPasteToast();
                    action();
                  }}
                  className="ml-1 font-semibold underline-offset-2 hover:underline focus:outline-none"
                >
                  {pasteToast.actionLabel}
                </button>
                <button
                  type="button"
                  onClick={dismissPasteToast}
                  aria-label="close"
                  className="ml-1 p-0.5 rounded hover:bg-sky-500/10 focus:outline-none"
                >
                  <X size={14} />
                </button>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* 斜杠命令菜单 */}
      <SlashCommandsMenu
        editor={editor}
        items={[...getDefaultSlashCommands(t, handleImageUpload, aiAvailable && !isGuest ? openAIAssistant : undefined, openAttachmentLibrary, editable && !isGuest && !note.isTrashed ? openVoiceRecorder : undefined), ...editorActions.slashItems, ...pluginSlashItems]}
      />

      <AttachmentLibraryPicker
        key={note.id}
        noteId={note.id}
        workspaceId={note.workspaceId}
        open={attachmentLibraryOpen}
        onClose={closeAttachmentLibrary}
        onSelect={insertExistingAttachment}
      />

      {/* 笔记引用搜索菜单 */}
      {noteLinkMenu.open && (
        <NoteLinkMenu
          editor={editor}
          position={noteLinkMenu.position}
          query={noteLinkMenu.query}
          notebookId={note.notebookId}
          initialEmbed={noteLinkMenu.embed}
          onSelect={handleNoteLinkSelect}
          onClose={() => setNoteLinkMenu(prev => ({ ...prev, open: false }))}
        />
      )}

      {imageEditDialog?.open && (
        <ImageEditDialog
          open={imageEditDialog.open}
          src={imageEditDialog.src}
          filename={imageEditDialog.filename}
          initialRotation={imageEditDialog.initialRotation}
          initialFlipX={imageEditDialog.initialFlipX}
          onClose={() => setImageEditDialog(null)}
          onSave={handleSaveEditedImage}
        />
      )}

      <FullscreenImageViewer
        open={!!imageViewer}
        images={imageViewer?.images}
        initialIndex={imageViewer?.initialIndex || 0}
        canEdit={editable && !isGuest && !note.isTrashed}
        onRotate={(_, index, rotation) => {
          const target = imageViewer?.targets[index];
          if (!editor || editor.isDestroyed || !editor.isEditable || !editable || isGuest || note.isTrashed
            || imageViewer?.noteId !== note.id || !target) return false;
          const pos = imageViewer.document === editor.state.doc
            ? resolveEditorImageTargetPosition(editor, target)
            : null;
          if (pos === null || !updateImageAttributesAt(editor, pos, { rotation })) {
            toast.error(t("tiptap.imageTargetMissing", { defaultValue: "图片已变更，请关闭预览后重试" }));
            return false;
          }
          const nextDocument = editor.state.doc;
          setImageViewer((current) => current && ({
            ...current,
            document: nextDocument,
            images: current.images.map((item, i) => i === index ? { ...item, rotation } : item),
            targets: current.targets.map((item, i) => item && i === index ? { ...item, imagePos: pos, rotation } : item),
          }));
          return true;
        }}
        onEdit={(_, index) => {
          const target = imageViewer?.targets[index];
          if (target) openImageEditorTarget(target);
        }}
        onDownload={handleViewerDownload}
        onClose={() => setImageViewer(null)}
      />

      {/* AI Writing Assistant */}
      <AnimatePresence>
        {aiAvailable && showAI && (
          <AIWritingAssistant
            selectedText={aiSelectedText}
            // fullText 作为上下文传给 AI（截前 2000 字），同样用 Markdown
            // 序列化而非 editor.getText()，保留链接 / 图片 URL，让 AI 在
            // 续写、改写等任务里也能感知到这些资源。失败时回退到纯文本。
            fullText={(() => {
              if (!editor) return "";
              try {
                const md = tiptapJsonToMarkdown(editor.getJSON());
                if (md) return md;
              } catch (err) {
                console.warn("[TiptapEditor] fullText → markdown failed:", err);
              }
              return editor.getText();
            })()}
            onInsert={handleAIInsert}
            onReplace={handleAIReplace}
            onClose={() => setShowAI(false)}
            position={aiPosition}
          />
        )}
      </AnimatePresence>
      {editorActions.host}

      {/* 移动端工具栏已迁移到主 Toolbar 之后，参考下方 mobileToolbarItems 渲染处 */}
    </div>
  );
});

export default React.memo(TiptapEditor);

/**
 * 把附件信息渲染成一段「可粘附进 Tiptap 内容」的 HTML 链接。
 *
 * 形态：
 *   <a href="/api/attachments/<id>" download="<filename>"
 *      data-attachment="1" data-size="<bytes>"
 *      target="_blank" rel="noopener noreferrer">📎 filename (大小)</a>
 *
 * 设计点：
 *   - 用相对 URL：与图片一致，避免把 lite 模式下的远端 host 写进 notes.content；
 *     渲染端 / 分享页可以由 resolveAttachmentUrl 自动补 origin。
 *   - download 属性 + 后端 Content-Disposition 双保险，浏览器点击触发下载。
 *   - data-attachment="1" 给将来"换成自定义节点视图"留个抓手（识别一段链接是否
 *     源自附件上传），不影响导出/分享/SSR。
 *   - filename 通过 escapeHtml 双重转义；data-size 是纯数字。
 */
function buildAttachmentLinkHtml(filename: string, url: string, size: number): string {
  const safeName = escapeHtml(filename || "attachment");
  const safeUrl = escapeHtml(url);
  const sizeLabel = formatBytes(size);
  // 加 \u00a0(NBSP) + 一个普通空格，避免后续 typing 紧贴链接末尾导致光标卡在 mark 边界
  return `<a href="${safeUrl}" download="${safeName}" data-attachment="1" data-size="${size}" target="_blank" rel="noopener noreferrer">📎 ${safeName} (${sizeLabel})</a>&nbsp;`;
}

function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(gb < 10 ? 2 : 1)} GB`;
}

/**
 * 检测粘贴的多行纯文本是否看起来像代码/命令，而非中文自然语言段落。
 *
 * 策略：计算"中文字符密度"——如果文本中中文字符占比较高，说明是自然语言文本，
 * 不应自动包成 codeBlock。同时检测一些代码特征（缩进、大括号、分号结尾等）。
 *
 * 用例对比：
 *   - 代码：`const x = 1;\nif (x) {\n  return;\n}`       → true（无中文，有代码特征）
 *   - 运维文档：`#查看raid信息\nyum install megacli -y\n通过命令...` → false（中文占比高）
 *   - shell 命令：`ls -la\ncd /tmp\nmkdir test`           → true（无中文，命令格式）
 */
function looksLikeCode(text: string): boolean {
  // 统计中文字符数量（CJK统一汉字 + 扩展）
  const cjkChars = text.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g);
  const cjkCount = cjkChars ? cjkChars.length : 0;
  // 统计非空白可见字符总数
  const visibleChars = text.replace(/\s/g, "").length;
  if (visibleChars === 0) return false;

  const cjkRatio = cjkCount / visibleChars;

  // 如果中文字符占比 > 20%，大概率是自然语言文本而非代码
  if (cjkRatio > 0.2) return false;

  // 如果中文字符占比 > 8% 且没有明显的代码特征，也不当做代码
  if (cjkRatio > 0.08) {
    const lines = text.split("\n");
    let codeSignals = 0;
    for (const line of lines) {
      const trimmed = line.trimEnd();
      // 缩进（至少2空格或tab开头）
      if (/^(\s{2,}|\t)/.test(line) && trimmed.length > 0) codeSignals++;
      // 行尾分号、大括号
      if (/[;{}]\s*$/.test(trimmed)) codeSignals++;
      // 赋值语句
      if (/[=!<>]=|=>|->/.test(trimmed)) codeSignals++;
      // 函数调用 xxx(...)
      if (/\w+\(.*\)\s*[;{]?\s*$/.test(trimmed)) codeSignals++;
    }
    // 如果代码特征不够多，不当做代码
    if (codeSignals < lines.length * 0.3) return false;
  }

  return true;
}

/**
 * 检测粘贴的文本是否包含 Markdown 格式标记
 * 通过匹配多种 Markdown 语法特征来判断
 */
function looksLikeMarkdown(text: string): boolean {
  // 短路：图片 / 链接 Markdown 语法在自然文本里几乎不会自然出现，一旦
  // 命中立刻判定为 Markdown。这是为了配合 AI 写作助手的"格式化"路径：
  // 若用户只选了一段含链接的短文本，AI 输出依然可能是单段，按下方累计
  // 评分仅 1~2 分（链接 +1、粗体 +1）拿不到 3 分阈值，就会被当纯文本
  // 插入 → 链接 URL 被吞掉。这条短路把这种情况兜住。
  if (/!\[[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\)/.test(text)) return true;  // 图片 ![](url)
  if (/(?<!!)\[[^\]]+\]\([^)\s]+(?:\s+"[^"]*")?\)/.test(text)) return true;  // 链接 [](url)

  const lines = text.split("\n");
  let score = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    // 标题：# ## ###
    if (/^#{1,6}\s+.+/.test(trimmed)) score += 2;
    // 代码块开始/结束：``` 或 ~~~
    else if (/^(`{3,}|~{3,})/.test(trimmed)) score += 2;
    // 表格行：| xxx | xxx |
    else if (/^\|.+\|$/.test(trimmed)) score += 2;
    // 表格分隔行：|---|---|
    else if (/^\|[\s:]*-{2,}[\s:]*\|/.test(trimmed)) score += 3;
    // 无序列表：- xxx 或 * xxx（排除分隔线）
    else if (/^[-*+]\s+(?!\[[ xX]\])/.test(trimmed) && !/^[-*_]{3,}$/.test(trimmed)) score += 1;
    // 有序列表：1. xxx
    else if (/^\d+\.\s+/.test(trimmed)) score += 1;
    // 引用块：> xxx
    else if (/^>\s+/.test(trimmed)) score += 1;
    // 粗体：**xxx**
    else if (/\*\*.+?\*\*/.test(trimmed)) score += 1;
    // 行内代码：`xxx`
    else if (/`.+?`/.test(trimmed)) score += 0.5;
    // 链接：[xxx](url)
    else if (/\[.+?\]\(.+?\)/.test(trimmed)) score += 1;
    // 任务列表：- [x] 或 - [ ]
    else if (/^[-*]\s+\[[ xX]\]\s+/.test(trimmed)) score += 2;
    // 水平线：--- *** ___
    else if (/^(---|\*\*\*|___)$/.test(trimmed)) score += 1;
  }

  // 得分阈值：至少需要 3 分才认为是 Markdown 内容
  // 单独的一行粗体或行内代码不应触发转换
  return score >= 3;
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

function parseContent(content: string): any {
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
  if (/^<\w/.test(trimmed)) {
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

function createEmojiSuggestionRenderer() {
  let component: ReactRenderer | null = null
  let popup: HTMLDivElement | null = null
  const close = () => {
    popup?.remove()
    component?.destroy()
    popup = null
    component = null
  }

  const updatePosition = (
    clientRect: (() => DOMRect | null) | null | undefined
  ) => {
    if (!popup || !clientRect) return
    const rect = clientRect()
    if (!rect) return
    popup.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 8))}px`
    popup.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - popup.offsetHeight - 8))}px`
  }

  return {
    onStart: (props: any) => {
      component = new ReactRenderer(EmojiSuggestionList, {
        props,
        editor: props.editor,
      })
      popup = document.createElement('div')
      popup.className = 'emoji-suggestion-popup'
      popup.style.position = 'fixed'
      popup.style.zIndex = '60'
      popup.appendChild(component.element)
      document.body.appendChild(popup)
      updatePosition(props.clientRect)
    },
    onUpdate: (props: any) => {
      component?.updateProps(props)
      updatePosition(props.clientRect)
    },
    onKeyDown: (props: any) => {
      if (props.event.key === 'Escape') {
        close()
        return true
      }
      return (component?.ref as any)?.onKeyDown(props) ?? false
    },
    onExit: () => {
      close()
    },
  }
}

function serializeEditorContentForPersistence(editor: Editor, noteId: string): string | null {
  try {
    return stabilizeNoteContentForPersistence(JSON.stringify(editor.getJSON()), "tiptap-json");
  } catch (error) {
    reportTransientNoteImageSource(error, { operation: "serializeTiptapContent", noteId });
    return null;
  }
}
