import { isolateHistory } from "@codemirror/commands";
import { agentMarkdownChanges } from "@/lib/agentEdits";
import { commitMarkdownEncryptedRegion, prepareMarkdownEncryptedRegionEdit, prepareMarkdownSelectionEncryption } from "@/lib/encryptedNotes/blockAuthoring";
/**
 * MarkdownEditor —— 基于 CodeMirror 6 的 Markdown 笔记编辑器
 * ---
 * 设计目标：
 *   - 与 TiptapEditor 共享 EditorPane 上层能力（标题、标签、保存、只读、AI 等）
 *   - 原生 Markdown 笔记直接以 Markdown 纯文本保存到 notes.content
 *   - 保存时通过 markdownToPlainText 生成 contentText，保证搜索可用
 *   - 大纲 (onHeadingsChange) 通过 @lezer/markdown 的 syntax tree 提取
 *   - 500ms debounce + Ctrl/Cmd+S 手动 flushSave
 *   - 切换笔记 (note.id) 时重建 doc；同一笔记的 note.content 变化（版本恢复）也会重建
 *   - 暗色/亮色主题跟随 `<html class="dark">` 切换
 *
 * 当前能力：
 *   - Markdown 源码编辑 + 工具栏
 *   - CM6 编辑器 + MD 语法高亮 + 嵌入代码块高亮
 *   - 基础快捷键 / Tab 缩进 / 撤销 / 自动补全
 *   - 字数统计
 *   - extractHeadings + scrollTo
 *
 * 后续可扩展：
 *   - Markdown 预览 / 分屏预览
 *   - 图片粘贴上传
 *   - 更完整的表格编辑
 *   - Mermaid / KaTeX 预览增强
 */

import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import SelectionToolbar from "@/components/SelectionToolbar";
import { EditorOwnContent } from "@/lib/editorOwnContent";
import { stabilizeNoteContentForPersistence } from "@/lib/noteContentPersistence";
import CollapsibleEditorToolbar, { MobileEditorToolbarSlot } from "@/components/CollapsibleEditorToolbar";
import { EditorState, Compartment, Prec, StateEffect, type Extension } from "@codemirror/state";
import {
  EditorView,
  keymap,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  lineNumbers,
  placeholder,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  closeSearchPanel,
  findNext,
  search,
  searchKeymap,
  SearchQuery,
  setSearchQuery,
  openSearchPanel,
  highlightSelectionMatches,
} from "@codemirror/search";
import {
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
  HighlightStyle,
  syntaxTree,
  unfoldAll,
} from "@codemirror/language";
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  deleteMarkupBackward,
  markdown,
  markdownLanguage,
} from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { oneDark } from "@codemirror/theme-one-dark";
import { tags as t } from "@lezer/highlight";
import { yCollab } from "y-codemirror.next";
import * as Y from "yjs";

import { useTranslation } from "react-i18next";
import { isImeKeyEvent } from "@/lib/ime";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import { useMobileLiteMode } from "@/hooks/useMobileLiteMode";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import {
  Bold,
  CheckSquare,
  FileCode,
  FileLock2,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo,
  Search,
  Sparkles,
  Strikethrough,
  Table2,
  Image as ImagePlus,
  Undo,
  Code as CodeIcon,
  Copy, ArrowUp,
  Phone,
  ExternalLink,
  Eye,
  Columns2,
  ChevronDown,
  Film,
  FolderSearch,
  ClipboardPlus,
  MessageSquareQuote,
  BrainCircuit,
  Paperclip,
  Mic,
  Puzzle,
} from "lucide-react";
import {
  emitEditorEvent, hasEditorEventListeners, pluginCodeMirrorEntries, setActiveEditorBridge, subscribeEditorPlugins, usePluginSlashCommands,
  type ActiveEditorBridge,
} from "@/lib/editorPluginRegistry";
import { runPluginCallback } from "@/lib/unrestrictedPluginHost";
import { MarkdownPreview } from "./MarkdownPreview";
import { markdownLivePreviewNoteId } from "@/lib/markdownLivePreview";
import { markdownFolding } from "@/lib/markdownFolding";
import { insertMarkdownNewline } from "@/lib/markdownListEnter";
import EncryptedBlockDialog from "./EncryptedBlockDialog";
import { markdownEncryptedBlocks } from "@/lib/encryptedNotes/blockDocument";
import AttachmentLibraryPicker from "@/components/AttachmentLibraryPicker";
import { requestVoiceMemo, voiceMemoHtml } from "@/lib/voiceMemo";
import { useUserPreferences, type MarkdownViewMode } from "@/hooks/useUserPreferences";
import {
  extractRemoteImageUrls,
  extractRemoteImageUrlsFromMarkdown,
  localizeRemoteImages,
  replaceRemoteUrlsInHtml,
  replaceRemoteUrlsInMarkdown,
} from "@/lib/remoteImageLocalizer";
import { hasRichRtfContent } from "@/lib/pasteRouting";
import { mergeRtfImagesIntoHtml } from "@/lib/rtfPastedImages";
import { extractRtfImagesAsync } from "@/lib/rtfImageWorkerClient";
import {
  buildRtfFallbackHtml,
  clipboardHtmlToMarkdown,
  extractDataImageUrlsFromHtml,
  prepareClipboardHtmlForMarkdown,
  shouldConvertClipboardHtmlToMarkdown,
  shouldPreferRichHtmlOverClipboardImages,
  stripUnavailableImagesFromHtml,
  uploadDataImagesInHtml,
} from "@/lib/markdownClipboardPaste";
import { choose } from "@/components/ui/confirm";

import { Note, Tag, type FileItem } from "@/types";
import TagInput from "@/components/TagInput";
import AIWritingAssistant from "@/components/AIWritingAssistant";
import { toast } from "@/lib/toast";
import { copyText } from "@/lib/clipboard";
import { openTaskQuickCapture } from "@/lib/taskInboxApi";
import { forwardSelectionToDiary } from "@/lib/forwardToDiary";
import { findTextAction, type TextAction } from "@/lib/textActions";
import { resolveAttachmentAccessUrl } from "@/lib/noteAttachmentAccessBridge";
import { resolveEditorBubblePosition } from "@/lib/editorBubbleSelection";
import { cn } from "@/lib/utils";
import { normalizeToMarkdown, markdownToPlainText } from "@/lib/contentFormat";
import { internalMarkdownMarkerExtensions } from "@/lib/markdownInternalMarkers";
import {
  resolveInternalMarkerSyncSelection,
  sanitizeMarkdownClipboardText,
} from "@/lib/markdownUserContent";
import { shouldEmitTitleUpdate, shouldSkipTitleChange, shouldSyncTitleValue } from "@/lib/titleIme";
import { resolveEditorLifecycleSave } from "@/lib/editorLifecycleSafety";
import { scrollMarkdownPreviewToPosition } from "@/lib/markdownPreviewOutline";
import {
  applyMarkdownTaskCheckboxChange,
  getMarkdownTaskCheckboxChange,
  getMarkdownTaskCheckboxChangeAtOffset,
} from "@/lib/markdownTasks";
import { clampMarkdownSplitPercent } from "@/lib/markdownSplitPane";
import { api } from "@/lib/api";
import { uploadAndInsertImage, uploadPhotoSelection } from "@/lib/imageUploadService";
import { buildExistingAttachmentMarkdownSnippet } from "@/lib/existingAttachmentInsert";
import { isVideoFile, uploadMediaAttachment, type MediaUploadResult } from "@/lib/mediaUploadService";
import { listenMediaUploadLifecycle } from "@/lib/mediaUploadLifecycle";
import {
  isPreserveSelectionMediaDrop,
  MEDIA_PICKER_ANCHOR_EVENT,
  type MediaPickerAnchorEventDetail,
} from "@/lib/mediaExperience";
import type { NoteEditorHandle, NoteEditorHeading, NoteEditorProps } from "@/components/editors/types";
import type { FormatMenuPayload } from "@/lib/desktopBridge";
import { shouldHandleFormatEvent } from "@/lib/formatEventTarget";
import { NoteLinkMenu, type NoteSearchResult, type NoteLinkBlockItem, type NoteLinkSelectionOptions } from "@/components/NoteLinkExtension";
import { buildWikiNoteEmbed, buildWikiNoteLink, detectActiveWikiNoteQuery } from "@/lib/noteLinkSyntax";
import MarkdownLineInsertHandle from "@/components/MarkdownLineInsertHandle";
import { useEditorExperiencePrefs } from "@/lib/editorExperiencePreferences";
import { getMarkdownDailyRecordSlashCommands } from "@/components/daily-records/markdownDailyRecordSlashCommands";
import { consumeBlockNavigation, subscribeBlockNavigation } from "@/lib/blockNavigation";
import { consumeSearchLocate, subscribeSearchLocate } from "@/lib/searchLocate";
import { createMarkdownSearchPanel, markdownSearchPanelTheme } from "@/lib/markdownSearchPanel";
import {
  toggleWrap,
  toggleHeading,
  toggleBulletList,
  toggleOrderedList,
  toggleTaskList,
  toggleBlockquote,
  toggleCodeBlock,
  toggleInlineCode,
  toggleLinePrefix,
  insertHorizontalRule,
  insertTable,
  insertLink,
  insertImage,
  replaceSelection,
  replaceRange,
  applyMarkdownCjkTypography,
} from "@/lib/markdownCommands";
import {
  MarkdownSlashMenu,
  MdSlashItem,
  SlashState,
  createSlashPlugin,
  emptySlashState,
  getDefaultMdSlashItems,
} from "@/components/MarkdownSlashMenu";
import { useMarkdownEditorActions } from "@/components/editor-actions/markdownEditorActions";
import MarkdownPluginContextMenu, { type MarkdownPluginContextMenuHandle } from "@/components/MarkdownPluginContextMenu";
import { useAIAssistantAnchor, type AIApplyOutcome } from "@/hooks/useAIAssistantAnchor";
import { createMarkdownEditorActionAdapter } from "@/lib/editorActions/markdownAdapter";
import { applyCodeMirrorLineEdits, revealCodeMirrorLines, revealPreviewLines } from "@/lib/codeMirrorLineEdits";
import { notifyEditorContentChanged } from "@/lib/editorContentEvents";
import { parseMarkdownLines } from "@/lib/novelEngine";

export function normalizeFormatHeadingLevel(level: number): 1 | 2 | 3 | 4 | 5 | 6 {
  const normalized = Number.isFinite(level) ? Math.trunc(level) : 1;
  return Math.min(6, Math.max(1, normalized)) as 1 | 2 | 3 | 4 | 5 | 6;
}


import { redo, undo } from "@codemirror/commands";

// ---------------------------------------------------------------------------
// �������ͣ����� editors/types.ts �� NoteEditorProps����֤�� TiptapEditor ����
// ---------------------------------------------------------------------------

/** Ϊ���ݾɵ� `import { HeadingItem } from "@/components/MarkdownEditor"` ���ñ������� */
export type HeadingItem = NoteEditorHeading;

interface MarkdownEditorProps extends NoteEditorProps {
  /** AI ������ڣ��ⲿ�ɸ��ǣ���������ʹ�����õ� AIWritingAssistant ���ڸ��� */
  onAIAssistant?: () => void;
}

export function normalizeMarkdownViewModeForMobile(
  viewMode: MarkdownViewMode,
  isMobile: boolean,
): MarkdownViewMode {
  return isMobile && viewMode === "split" ? "source" : viewMode;
}

function isMobileMarkdownViewport(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 639px)").matches;
}

function markdownSearchPhrases(translate: (key: string) => string) {
  return EditorState.phrases.of({
    Find: translate("editorExtra.find"),
    Replace: translate("editorExtra.replace"),
    next: translate("editorExtra.next"),
    previous: translate("editorExtra.previous"),
    all: translate("editorExtra.all"),
    "match case": translate("editorExtra.matchCase"),
    regexp: translate("editorExtra.regexp"),
    "by word": translate("editorExtra.wholeWord"),
    replace: translate("editorExtra.replace"),
    "replace all": translate("editorExtra.replaceAll"),
    close: translate("editorExtra.close"),
  });
}

// ---------------------------------------------------------------------------
// ��������С��ť + �ָ���
// ---------------------------------------------------------------------------

interface ToolbarButtonProps {
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  title?: string;
  className?: string;
  editorMedia?: "image" | "video";
}

function ToolbarButton({ onClick, disabled, children, title, className, editorMedia }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      disabled={disabled}
      title={title}
      data-editor-media={editorMedia}
      className={cn(
        "p-1.5 rounded-md transition-colors",
        "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
        disabled && "opacity-30 cursor-not-allowed",
        className,
      )}
    >
      {children}
    </button>
  );
}

function ToolbarDivider({ className }: { className?: string }) {
  return <div className={cn("w-px h-5 bg-app-border mx-1", className)} />;
}

// ---------------------------------------------------------------------------
// ���ⶨ��
// ---------------------------------------------------------------------------

/**
 * �Զ��������ʽ��
 *   - ����Ŵ�Ӵ�
 *   - ǿ��
 *   - �����»���
 *   - �����ȿ�����
 *
 * ��ɫ���ⲻд�����̳е�ǰ���� CSS ������--tx-primary / accent-primary �ȣ���
 * ������� EditorView.theme �ӹ��Ӿ�ϸ�ڣ����ֺ���Ŀ������һ�¡�
 */
const nowenMdHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: "1.6em", fontWeight: "700", lineHeight: "1.4" },
  { tag: t.heading2, fontSize: "1.35em", fontWeight: "700", lineHeight: "1.4" },
  { tag: t.heading3, fontSize: "1.15em", fontWeight: "600", lineHeight: "1.4" },
  { tag: t.heading4, fontSize: "1.05em", fontWeight: "600" },
  { tag: t.heading5, fontWeight: "600" },
  { tag: t.heading6, fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, color: "var(--color-accent-primary, #3b82f6)", textDecoration: "underline" },
  { tag: t.url, color: "var(--color-accent-primary, #3b82f6)" },
  { tag: t.monospace, fontFamily: "ui-monospace, 'JetBrains Mono', Menlo, Monaco, Consolas, monospace" },
  // 引用、列表的配色留出 CSS 变量，实时预览按排版效果覆盖（见 markdownLiveInline）。
  { tag: t.quote, fontStyle: "var(--md-quote-font-style, italic)", color: "var(--md-quote-color, var(--color-text-secondary, #64748b))" },
  // 放在引用之后：引用改成不斜体时，里面的 *强调* 仍保持斜体。
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.processingInstruction, color: "var(--color-text-tertiary, #94a3b8)" },
  { tag: t.list, color: "var(--md-list-color, var(--color-accent-primary, #3b82f6))" },
]);

/** �༭�� DOM �������⣨���� / �ߴ� / ��ɫ�� */
const searchPanelTheme = markdownSearchPanelTheme;

const baseTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--editor-font-size, 15px)",
    backgroundColor: "transparent",
  },
  ".cm-scroller": {
    fontFamily:
      "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif",
    lineHeight: "1.7",
    padding: "8px 0",
  },
  ".cm-content": {
    padding: "12px 0",
    caretColor: "var(--color-accent-primary, #3b82f6)",
    color: "var(--color-text-primary, #0f172a)",
  },
  ".cm-line": {
    padding: "0 12px",
  },
  "&.cm-focused": {
    outline: "none",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
  {
    backgroundColor: "rgba(59, 130, 246, 0.2)",
  },
  ".cm-activeLine": {
    backgroundColor: "transparent",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    border: "none",
    color: "var(--color-text-tertiary, #94a3b8)",
  },
  ".cm-cursor": {
    borderLeftWidth: "2px",
  },
  ".cm-placeholder": {
    color: "var(--color-text-tertiary, #94a3b8)",
    fontStyle: "italic",
  },
});

// ---------------------------------------------------------------------------
// �����л������� <html class="dark"> �仯���� oneDark �Ϳ����⣨��ɫ��֮���л�
// ---------------------------------------------------------------------------

function isDarkMode(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.classList.contains("dark");
}

// ---------------------------------------------------------------------------
// �����ȡ������ lezer-markdown �� syntax tree��ȡ�� ATXHeading1..6
// ---------------------------------------------------------------------------

function extractHeadings(view: EditorView): NoteEditorHeading[] {
  const headings: NoteEditorHeading[] = [];
  const tree = syntaxTree(view.state);
  const doc = view.state.doc;

  tree.iterate({
    enter(node) {
      // ATXHeading1..ATXHeading6 / SetextHeading1 / SetextHeading2
      const m = node.name.match(/^ATXHeading(\d)$/);
      const setext = node.name.match(/^SetextHeading(\d)$/);
      if (!m && !setext) return;
      const level = parseInt((m ? m[1] : setext![1]) as string, 10);
      if (level < 1 || level > 3) return; // �� Tiptap ����һ�£�ֻȡ h1..h3
      const rawLine = doc.lineAt(node.from).text;
      // ȥ������ "### " ���� setext �»���
      const text = rawLine
        .replace(/^\s{0,3}#{1,6}\s+/, "")
        .replace(/\s+#{1,6}\s*$/, "")
        .trim();
      if (!text) return;
      headings.push({
        id: `h-${node.from}`,
        level,
        text,
        pos: node.from,
      });
    },
  });

  return headings;
}

// ---------------------------------------------------------------------------
// ����ͳ�ƣ��� TiptapEditor һ�£�chars / charsNoSpace / words��
// ---------------------------------------------------------------------------

function computeStats(text: string) {
  const plain = markdownToPlainText(text);
  const chars = plain.length;
  const charsNoSpace = plain.replace(/\s+/g, "").length;
  // Ӣ�İ��հ��дʣ����İ��ַ��У��� Tiptap ��Ϊ���룩
  const englishWords = (plain.match(/[A-Za-z0-9_']+/g) || []).length;
  const cjkChars = (plain.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const words = englishWords + cjkChars;
  return { chars, charsNoSpace, words };
}

function escapeMarkdownTitle(title: string): string {
  return title.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

function encodeMarkdownUrl(url: string): string {
  return url.replace(/\s/g, "%20").replace(/\)/g, "%29");
}

function buildMarkdownVideoSnippet(result: MediaUploadResult): string {
  return `\n\n@[video](${encodeMarkdownUrl(result.previewUrl)} "${escapeMarkdownTitle(result.filename)}")\n\n`;
}

// ---------------------------------------------------------------------------
// ���
// ---------------------------------------------------------------------------

/**
 * Plugin CodeMirror extensions that CodeMirror accepts. One that it rejects (e.g. built with another copy of
 * @codemirror/state) is left out instead of breaking the editor.
 */
function validPluginCodeMirrorExtensions(): Extension[] {
  return pluginCodeMirrorEntries().flatMap((entry) => {
    try {
      EditorState.create({ extensions: entry.extension as Extension });
      return [entry.extension as Extension];
    } catch (error) {
      console.error(`[plugin:${entry.pluginId}] CodeMirror 扩展 ${entry.id} 无效:`, error);
      return [];
    }
  });
}

export default forwardRef<NoteEditorHandle, MarkdownEditorProps>(function MarkdownEditor({
  note,
  onUpdate,
  onLocalUpdate,
  onTagsChange,
  onHeadingsChange,
  onEditorReady,
  editable = true,
  isGuest = false,
  onAIAssistant,
  yDoc,
  awareness,
}, ref) {
  const { t: tr, i18n } = useTranslation();
  const aiAvailable = useAIConnectionAvailable();
  const { prefs: userPrefs } = useUserPreferences();
  const remoteImagePasteModeRef = useRef(userPrefs.remoteImagePasteMode);
  remoteImagePasteModeRef.current = userPrefs.remoteImagePasteMode;
  const { visible: keyboardVisible } = useKeyboardVisible();
  const { active: mobileLiteActive } = useMobileLiteMode();
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 767px)").matches
      : typeof window !== "undefined"
        ? window.innerWidth < 768
        : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 767px)");
    const handler = () => setIsMobile(mq.matches);
    handler();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", handler);
      return () => mq.removeEventListener("change", handler);
    }
    mq.addListener(handler);
    return () => mq.removeListener(handler);
  }, []);
  const compactMobileEditing = editable && keyboardVisible && isMobile;
  const [mobileToolbarExpanded, setMobileToolbarExpanded] = useState(false);
  useEffect(() => {
    setMobileToolbarExpanded(false);
  }, [keyboardVisible, note.id, editable]);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sourcePaneRef = useRef<HTMLDivElement | null>(null);
  const { prefs: editorExperiencePrefs } = useEditorExperiencePrefs();
  const previewRootRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [encryptedRegion, setEncryptedRegion] = useState<{ source?: string; initialContent?: { plaintext: string; format: "markdown" }; commit: (source: string) => void; removeEncryption?: (plaintext: string) => void } | null>(null);
  useEffect(() => { setEncryptedRegion(null); }, [note.id]);
  const openEncryptedRegion = () => {
    const view = viewRef.current;
    if (!view || !editable || isGuest || note.isTrashed) return;
    const snapshot = view.state.doc; const noteId = note.id; const selection = view.state.selection.main;
    try {
      const block = markdownEncryptedBlocks(snapshot.toString()).find((item) => selection.from >= item.from && selection.to <= item.to);
      if (block) {
        const source = snapshot.toString();
        handlePreviewEncryptedBlockEdit(source, source, block.from);
        return;
      }
      if (!selection.empty) {
        const selected = prepareMarkdownSelectionEncryption(view, historyCompartmentRef.current);
        setEncryptedRegion({ initialContent: selected, commit: (source) => {
          if (noteRef.current.id !== noteId || viewRef.current !== view || noteRef.current.isTrashed) throw new Error("Encrypted selection changed");
          selected.commit(source);
          collabUndoManagerRef.current?.clear();
        } });
        return;
      }
      // New regions start on their own line, never inside another code fence.
      const syntax = syntaxTree(view.state).resolveInner(selection.from, -1);
      let insideFence = false;
      for (let parent: typeof syntax | null = syntax; parent; parent = parent.parent) if (parent.name === "FencedCode" || parent.name === "CodeBlock") insideFence = true;
      if (view.state.doc.lineAt(selection.from).text.trim() || insideFence) {
        toast.error(tr("editorExtra.encryptBlankLine")); return;
      }
      setEncryptedRegion({ commit: (source) => {
        if (noteRef.current.id !== noteId || viewRef.current !== view || !view.state.facet(EditorView.editable) || view.state.doc !== snapshot) throw new Error("Encrypted region changed");
        commitMarkdownEncryptedRegion(view, snapshot, selection, source);
      } });
    } catch { toast.error(selection.empty ? tr("editorExtra.encryptInvalid") : tr("editorExtra.encryptSelection")); }
  };
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const isTitleComposingRef = useRef(false);
  const lastEmittedTitleRef = useRef(note.title);

  /** Phase 3: �Ƿ����� CRDT Эͬģʽ��y-codemirror.next �й��ĵ��� */
  const collabEnabled = !!(yDoc && awareness);
  const collabEnabledRef = useRef(collabEnabled);
  collabEnabledRef.current = collabEnabled;
  const collabUndoManagerRef = useRef<Y.UndoManager | null>(null);

  // �� ref ׷���� note / callbacks�������� CM6 listener ���õ����ڱհ�
  const noteRef = useRef(note);
  noteRef.current = note;
  useEffect(() => listenMediaUploadLifecycle((detail) => {
    if (detail.mediaType !== "video" || detail.noteId !== noteRef.current.id || !detail.result) return;
    if (detail.phase === "success") {
      if (detail.queued) toast.info(tr("editorExtra.videoQueued"));
      else toast.success(tr("tiptap.attachmentUploaded") || "Attachment uploaded");
    } else if (detail.phase === "error") {
      toast.error(detail.error || tr("tiptap.attachmentUploadFailed") || "Attachment upload failed");
    }
  }), [tr]);
  const pasteNoteScopeRef = useRef({ id: note.id, revision: 0 });
  if (pasteNoteScopeRef.current.id !== note.id) {
    pasteNoteScopeRef.current = { id: note.id, revision: pasteNoteScopeRef.current.revision + 1 };
  }
  const asyncPasteAnchorsRef = useRef(new Set<{ from: number; to: number }>());
  const mediaPickerAnchorRef = useRef<{ from: number; to: number } | null>(null);
  const mediaInsertQueueRef = useRef<Promise<void>>(Promise.resolve());
  const enqueueMediaInsert = useCallback((task: () => Promise<void>) => {
    const next = mediaInsertQueueRef.current.then(task, task);
    mediaInsertQueueRef.current = next.catch(() => {});
    return next;
  }, []);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  const onLocalUpdateRef = useRef(onLocalUpdate);
  onLocalUpdateRef.current = onLocalUpdate;
  const onHeadingsChangeRef = useRef(onHeadingsChange);
  onHeadingsChangeRef.current = onHeadingsChange;

  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSettingContent = useRef(false);

  // MARKDOWN-PREVIEW-MODE-01: 源码/预览/分屏模式
  const defaultViewMode = userPrefs.markdownDefaultViewMode;
  const [viewMode, setViewMode] = useState<MarkdownViewMode>(() =>
    normalizeMarkdownViewModeForMobile(defaultViewMode, isMobileMarkdownViewport()),
  );
  // 移动端处于只读/阅读模式时自动呈现渲染后的预览视图；切回编辑态时无缝恢复用户视图模式。
  const effectiveViewMode: MarkdownViewMode = !editable && isMobile ? "preview" : viewMode;
  const [previewMarkdown, setPreviewMarkdown] = useState(() =>
    normalizeToMarkdown(note.content, note.contentText)
  );
  const [sourcePaneWidthPercent, setSourcePaneWidthPercent] = useState(50);
  const previewDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewModeRef = useRef<MarkdownViewMode>(effectiveViewMode);

  useEffect(() => {
    viewModeRef.current = effectiveViewMode;
    if (effectiveViewMode !== "source") {
      const view = viewRef.current;
      if (view) setPreviewMarkdown(view.state.doc.toString());
    }
  }, [effectiveViewMode]);

  const setMarkdownViewMode = useCallback((nextViewMode: MarkdownViewMode) => {
    if (previewDebounceRef.current) clearTimeout(previewDebounceRef.current);
    const nextMode = normalizeMarkdownViewModeForMobile(nextViewMode, isMobileMarkdownViewport());
    if (nextMode !== "source") {
      const view = viewRef.current;
      if (view) setPreviewMarkdown(view.state.doc.toString());
    }
    setViewMode(nextMode);
  }, []);

  /**
   * ���༭�����һ���ɷ��� onUpdate �� markdown �ַ�����
   *
   * ������ TiptapEditor ���ͬ�� ref һ�£�EditorPane ����ɹ����� content
   * ��� activeNote������ñ������ note.content �仯�������ؽ��ĵ��� effect��
   * ��������ֵ����"�Լ����ɳ�ȥ���Ƿ�"����ȥ dispatch changes ���ǣ�
   * ��û�����壬���������ڼ���������û���������ס�ѡ����ʧ����
   *
   * �������� �� no-op��������Դ��Tiptap �༭�����桢�汾�ָ����������У�������
   * ·������֤�л��༭�����ܿ����Բ���������ݡ�
   */
  const lastEmittedContentRef = useRef<string | null>(null);
  const ownContentRef = useRef(new EditorOwnContent());

  // �����л��õ� Compartment
  const themeCompartmentRef = useRef(new Compartment());
  const attachmentNoteCompartmentRef = useRef(new Compartment());
  const historyCompartmentRef = useRef(new Compartment());
  // CodeMirror extensions of API V4 plugins: reconfigured in place when plugins load or unload, no rebuild needed.
  const pluginCompartmentRef = useRef(new Compartment());
  const pluginBridgeRef = useRef<ActiveEditorBridge | null>(null);
  const editableCompartmentRef = useRef(new Compartment());
  const localizedExtensionsCompartmentRef = useRef(new Compartment());

  // ���һ�δ��� pointer ʱ���������"ѡ�����ݴ������� Android ϵͳ���Ʋ˵�"�߼�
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

  const [wordStats, setWordStats] = useState({ chars: 0, charsNoSpace: 0, words: 0 });
  const [slashState, setSlashState] = useState<SlashState>(emptySlashState);
  const [noteLinkMenu, setNoteLinkMenu] = useState({
    open: false,
    position: { top: 0, left: 0 },
    query: "",
    from: 0,
    to: 0,
    embed: false,
  });
  const [attachmentLibraryOpen, setAttachmentLibraryOpen] = useState(false);
  const attachmentLibrarySelectionRef = useRef<{ from: number; to: number } | null>(null);
  // �༭���Ƿ�۽� ���� ���������ƶ��˸����������Ƿ���ʾ

  // �ƶ����������Ƿ���������ԭ�� + ���̵���ʱ���ض������������ߵײ�������������


  // ---------- ѡ�����ݲ˵������ʵ�����----------
  /**
   * ���� Tiptap �� BubbleMenu���û�ѡ�зǿ��ı�ʱ����ѡ���Ϸ���������������
   * ���Ӵ� / б�� / ɾ���� / ���ڴ��� / AI ���֣���
   *
   * ʵ��Ҫ�㣺
   *   - �� CM6 updateListener ����� `selectionSet`������ `sel.empty` �л��ɼ�
   *   - ������ `view.coordsAtPos(from/to)` ȡ��β���˵�����ѡ���Ϸ�����
   *   - ���� `view.hasFocus` ʱ������������ⲿ������ʱ��������Բ���
   *   - �ÿ� (isGuest) ģʽ������ʾ��ʽ����ť�������� AI ���
   */
  const [selectedTextAction, setSelectedTextAction] = useState<TextAction | null>(null);
  const [bubble, setBubble] = useState<{ open: boolean; top: number; left: number }>({
    open: false,
    top: 0,
    left: 0,
  });

  // ---------- AI ���֣����ڸ��� ----------
  const [aiOpen, setAiOpen] = useState(false);
  const [aiSelectedText, setAiSelectedText] = useState("");
  const [aiFullText, setAiFullText] = useState("");
  const [aiPosition, setAiPosition] = useState<{ top: number; left: number }>({ top: 100, left: 100 });
  useEffect(() => {
    if (!aiAvailable) setAiOpen(false);
  }, [aiAvailable]);
  // 助手打开时记下选区：结果回来后只往这段原文写入，笔记或原文变了就拒绝（见 useAIAssistantAnchor）。
  const { capture: captureAIAnchor, apply: applyAIAnchor } = useAIAssistantAnchor(aiOpen, note.id);

  /** �� AI ���㣺���ⲿ�ṩ onAIAssistant ��ת���ⲿ */
  const openAIAssistant = useCallback(() => {
    if (!aiAvailable || isGuest) return;
    if (onAIAssistant) {
      onAIAssistant();
      return;
    }
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    const doc = view.state.doc;
    const selected = doc.sliceString(sel.from, sel.to);
    const full = doc.toString();
    setAiSelectedText(selected || full.slice(0, 500));
    setAiFullText(full);
    // ���꣺����ѡ����㣬�䵽��Ļ��
    const coords = view.coordsAtPos(sel.from);
    if (coords) {
      // Shared assistant owns viewport clamping (including mobile keyboards).
      setAiPosition({ top: coords.top + 24, left: coords.left });
    }
    captureAIAnchor((getNoteId) => createMarkdownEditorActionAdapter(() => viewRef.current, getNoteId));
    setAiOpen(true);
  }, [aiAvailable, captureAIAnchor, isGuest, onAIAssistant]);

  /** AI ���������ݲ��뵽��ǰѡ��β�� */
  const handleAIInsert = useCallback((text: string): AIApplyOutcome => (
    applyAIAnchor("insert", ({ to }) => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        changes: { from: to, to, insert: text },
      });
      queueMicrotask(() => view.focus());
    })
  ), [applyAIAnchor]);

  /** AI �����������滻��ǰѡ�� */
  const handleAIReplace = useCallback((text: string): AIApplyOutcome => (
    applyAIAnchor("replace", ({ from, to }) => {
      const view = viewRef.current;
      if (view) replaceRange(view, from, to, text);
    })
  ), [applyAIAnchor]);

  const openTaskCapture = useCallback(() => {
    const view = viewRef.current;
    const selection = view?.state.selection.main;
    const text = view && selection && !selection.empty
      ? view.state.doc.sliceString(selection.from, selection.to).trim().slice(0, 8_000)
      : "";
    openTaskQuickCapture({
      text,
      sourceType: text ? "selection" : "note",
      sourceId: note.id,
      sourceTitle: note.title,
      noteId: note.id,
    });
    setBubble((current) => ({ ...current, open: false }));
  }, [note.id, note.title]);

  const handleForwardToDiary = useCallback(() => {
    const view = viewRef.current;
    const selection = view?.state.selection.main;
    if (!view || !selection || selection.empty) return;
    const text = sanitizeMarkdownClipboardText(
      view.state.doc.sliceString(selection.from, selection.to),
    ).trim();
    setBubble((current) => ({ ...current, open: false }));
    void forwardSelectionToDiary(text, note.title);
  }, [note.title]);

  const copySelectionText = useCallback(async () => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    if (sel.empty) return;
    const ok = await copyText(sanitizeMarkdownClipboardText(
      view.state.doc.sliceString(sel.from, sel.to),
    ));
    if (ok) toast.success(tr('tiptap.copySelectionText'));
    else toast.info(tr('tiptap.copySelectionFail'));
    queueMicrotask(() => view.focus());
  }, [tr]);

  const selectAllText = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    queueMicrotask(() => view.focus());
  }, []);

  const closeAttachmentLibrary = useCallback(() => {
    setAttachmentLibraryOpen(false);
    if (attachmentLibrarySelectionRef.current) asyncPasteAnchorsRef.current.delete(attachmentLibrarySelectionRef.current);
    attachmentLibrarySelectionRef.current = null;
  }, []);

  const openAttachmentLibrary = useCallback(() => {
    const view = viewRef.current;
    if (!view || !editable) return;
    const selection = view.state.selection.main;
    attachmentLibrarySelectionRef.current = {
      from: selection.from,
      to: selection.to,
    };
    asyncPasteAnchorsRef.current.add(attachmentLibrarySelectionRef.current);
    setAttachmentLibraryOpen(true);
  }, [editable]);

  useEffect(() => { closeAttachmentLibrary(); }, [note.id, closeAttachmentLibrary]);

  const insertExistingAttachment = useCallback((item: FileItem) => {
    if (!editable || noteRef.current.isTrashed) return;
    const view = viewRef.current;
    const selection = attachmentLibrarySelectionRef.current;
    if (!view || !selection || selection.to > view.state.doc.length) {
      closeAttachmentLibrary();
      toast.error(tr("tiptap.attachmentInsertPositionLost", { defaultValue: "插入位置已失效，请重试" }));
      return;
    }
    const snippet = buildMarkdownAttachmentSnippet(item);
    view.dispatch({
      changes: {
        from: selection.from,
        to: selection.to,
        insert: snippet,
      },
      selection: { anchor: selection.from + snippet.length },
    });
    closeAttachmentLibrary();
    queueMicrotask(() => view.focus());
    toast.success(tr("tiptap.attachmentLinkInserted", { defaultValue: "附件链接已插入" }));
  }, [closeAttachmentLibrary, editable, tr]);

  // slash 菜单项：基础 Markdown、附件、AI 与日期日记命令共享同一个 CodeMirror 菜单。
  const openVoiceRecorder = useCallback(() => {
    const view = viewRef.current;
    if (!view || !editable || isGuest || noteRef.current.isTrashed) return;
    const noteId = noteRef.current.id;
    const scope = pasteNoteScopeRef.current;
    const anchor = { from: view.state.selection.main.from, to: view.state.selection.main.to };
    asyncPasteAnchorsRef.current.add(anchor);
    requestVoiceMemo({
      noteId,
      release: () => asyncPasteAnchorsRef.current.delete(anchor),
      insert: (attachment) => {
        if (noteRef.current.id !== noteId || noteRef.current.isTrashed || viewRef.current !== view || pasteNoteScopeRef.current !== scope || !view.state.facet(EditorView.editable)) return false;
        const snippet = `\n\n${voiceMemoHtml(attachment)}\n\n`;
        view.dispatch({ changes: { from: anchor.from, to: anchor.to, insert: snippet }, selection: { anchor: anchor.from + snippet.length } });
        return true;
      },
    });
  }, [editable, isGuest]);

  const insertVoiceTranscript = useCallback((text: string) => {
    const view = viewRef.current;
    if (!view || !editable || isGuest || noteRef.current.id !== note.id || noteRef.current.isTrashed) return;
    const selection = view.state.selection.main;
    view.dispatch({ changes: { from: selection.from, to: selection.to, insert: text }, selection: { anchor: selection.from + text.length } });
    view.focus();
  }, [editable, isGuest, note.id]);

  // Plugin editor actions (contract v5): the same registry and runner as the rich-text editor.
  const editorActions = useMarkdownEditorActions(viewRef, { noteId: note.id, editable, guest: isGuest, trashed: Boolean(note.isTrashed), aiAvailable });

  const pluginSlashCommands = usePluginSlashCommands();
  const pluginContextMenuRef = useRef<MarkdownPluginContextMenuHandle | null>(null);
  const slashItems: MdSlashItem[] = useMemo(
    () => [
      ...getDefaultMdSlashItems(tr as unknown as (key: string) => string, {
        onImageUpload: () => {
          triggerImagePicker();
        },
        onAttachmentLibrary: openAttachmentLibrary,
        onVoiceRecord: editable && !isGuest && !note.isTrashed ? openVoiceRecorder : undefined,
        onAIAssistant: aiAvailable && !isGuest ? openAIAssistant : undefined,
      }),
      ...getMarkdownDailyRecordSlashCommands(),
      ...editorActions.slashItems,
      ...pluginSlashCommands.map((command): MdSlashItem => ({
        id: `plugin:${command.key}`, label: command.label, description: command.description || command.pluginId,
        icon: <Puzzle size={16} />, category: tr("editorExtra.plugin"), keywords: command.keywords || [],
        run: () => {
          const bridge = pluginBridgeRef.current;
          if (bridge) runPluginCallback(command.pluginId, "斜杠命令", () => command.run({ noteId: note.id, editor: bridge }));
        },
      })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tr, aiAvailable, isGuest, editable, note.isTrashed, openAIAssistant, openAttachmentLibrary, openVoiceRecorder, editorActions.slashItems, pluginSlashCommands],
  );

  // ---------- ͼƬ�ϴ����㹤����/б��/��ק/ճ���� ----------

  /** 上传图片附件，插入带真实图片扩展名的完整 URL。 */
  const insertImageFromFile = useCallback((
    file: File,
    options?: {
      anchor?: { from: number; to: number };
      scope?: { id: string; revision: number };
    },
  ): Promise<void> => {
    const view = viewRef.current;
    if (!view) return Promise.resolve();
    const currentNote = noteRef.current;
    const alt = file.name.replace(/\.[^.]+$/, "");
    const applyInsert = (src: string) => {
      const v = viewRef.current;
      if (!v) return;
      if (options?.scope && pasteNoteScopeRef.current !== options.scope) return;
      if (options?.anchor) {
        const len = v.state.doc.length;
        const from = Math.max(0, Math.min(len, options.anchor.from));
        const to = Math.max(from, Math.min(len, options.anchor.to));
        v.dispatch({ selection: { anchor: from, head: to } });
      }
      insertImage(v, src, alt);
      if (options?.anchor) {
        const end = v.state.selection.main.to;
        options.anchor.from = end;
        options.anchor.to = end;
      }
    };
    const fallbackToBase64 = () => new Promise<void>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const src = reader.result;
        if (typeof src === "string") applyInsert(src);
        resolve();
      };
      reader.onerror = () => resolve();
      reader.readAsDataURL(file);
    });
    if (currentNote?.id) {
      return uploadAndInsertImage(
        file,
        file.name,
        currentNote.id,
        (url) => {
          applyInsert(url);
        },
        "markdown",
      ).catch((err) => {
        console.error("Image upload failed, falling back to base64:", err);
        return fallbackToBase64();
      });
    } else {
      // û�� note �����ģ������ϲ�Ӧ���������˻� base64
      return fallbackToBase64();
    }
  }, []);

  const triggerImagePicker = useCallback(() => {
    const view = viewRef.current;
    if (!view || !editable) return;
    const noteId = noteRef.current.id;
    const scope = pasteNoteScopeRef.current;
    const anchor = { from: view.state.selection.main.from, to: view.state.selection.main.to };
    asyncPasteAnchorsRef.current.add(anchor);
    const releaseAnchor = () => { asyncPasteAnchorsRef.current.delete(anchor); };
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*,.heic,.heif,.mov";
    input.multiple = true;
    input.addEventListener("cancel", releaseAnchor, { once: true });
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (!files.length || viewRef.current !== view || pasteNoteScopeRef.current !== scope) { releaseAnchor(); return; }
      if (!noteId) { toast.error(tr("editorExtra.createBeforePhoto")); releaseAnchor(); return; }
      toast.info(tr("tiptap.imageUploading"));
      void enqueueMediaInsert(async () => {
        try {
          const photos = await uploadPhotoSelection(noteId, files, "markdown");
          // 复用异步粘贴锚点映射，上传完成后恢复原选区；切换笔记则不插入。
          if (viewRef.current !== view || pasteNoteScopeRef.current !== scope) return;
          const len = view.state.doc.length;
          const from = Math.max(0, Math.min(len, anchor.from));
          const to = Math.max(from, Math.min(len, anchor.to));
          view.dispatch({ selection: { anchor: from, head: to } });
          for (const photo of photos) insertImage(view, photo.url, photo.filename.replace(/\.[^.]+$/, ""));
          const end = view.state.selection.main.to;
          anchor.from = end;
          anchor.to = end;
          toast.success(tr("tiptap.imageUploadSuccess"));
        } catch (error: unknown) {
          toast.error(error instanceof Error ? error.message : tr("editorExtra.photoUploadFailed"));
        } finally {
          releaseAnchor();
        }
      });
    };
    input.click();
  }, [editable, enqueueMediaInsert, tr]);

  const insertVideoFromFile = useCallback((
    file: File,
    source: "editor" | "paste" | "drag-drop" = "editor",
    options?: {
      anchor?: { from: number; to: number };
      scope?: { id: string; revision: number };
    },
  ): Promise<void> => {
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(tr("tiptap.attachmentUploadFailed") || "Attachment upload failed");
      return Promise.resolve();
    }

    toast.info(tr("tiptap.attachmentUploading") || "Uploading attachment...");
    return uploadMediaAttachment({
      noteId: currentNote.id,
      file,
      source,
    })
      .then((result) => {
        const v = viewRef.current;
        if (!v) return;
        if (options?.scope && pasteNoteScopeRef.current !== options.scope) return;
        if (options?.anchor) {
          const len = v.state.doc.length;
          const from = Math.max(0, Math.min(len, options.anchor.from));
          const to = Math.max(from, Math.min(len, options.anchor.to));
          v.dispatch({ selection: { anchor: from, head: to } });
        }
        replaceSelection(v, buildMarkdownVideoSnippet(result));
        if (options?.anchor) {
          const end = v.state.selection.main.to;
          options.anchor.from = end;
          options.anchor.to = end;
        }
      })
      .catch((err: any) => {
        console.error("Video upload failed:", err);
        if (err?.code === "ATTACHMENT_TOO_LARGE") {
          toast.error(tr("tiptap.attachmentTooLarge") || "File too large");
        } else {
          toast.error(tr("tiptap.attachmentUploadFailed") || "Attachment upload failed");
        }
      });
  }, [tr]);

  const triggerVideoPicker = useCallback(() => {
    const view = viewRef.current;
    if (!view || !editable) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "video/*";
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      if (!isVideoFile(file)) {
        toast.error(tr("tiptap.videoUrlInvalid") || "Cannot recognize this video");
        return;
      }
      insertVideoFromFile(file, "editor");
    };
    input.click();
  }, [editable, insertVideoFromFile, tr]);

  /**
   * �����ʽ�����ϴ� �� �� Markdown ��ǰ��괦���룺
   *   - ͼƬ���� insertImageFromFile һ�������� `![alt](url)`
   *   - ��ͼƬ������ `[?? �ļ��� (��С)](url)` ���� �� markdown ���ӣ��﷨��������
   *     ��Ⱦ������������������� Content-Disposition �������ء�
   *
   * �ϴ���·�� TiptapEditor ��ȫһ�£�api.attachments.upload���������ͬһ������
   */
  const insertAttachmentFromFile = useCallback((
    file: File,
    options?: {
      anchor?: { from: number; to: number };
      scope?: { id: string; revision: number };
    },
  ): Promise<void> => {
    const view = viewRef.current;
    if (!view) return Promise.resolve();
    const currentNote = noteRef.current;
    if (!currentNote?.id) {
      toast.error(tr("tiptap.attachmentUploadFailed") || "Attachment upload failed");
      return Promise.resolve();
    }
    toast.info(tr("tiptap.attachmentUploading") || "Uploading attachment...");
    return api.attachments
      .upload(currentNote.id, file)
      .then((res) => {
        const v = viewRef.current;
        if (!v) return;
        if (options?.scope && pasteNoteScopeRef.current !== options.scope) return;
        if (options?.anchor) {
          const len = v.state.doc.length;
          const from = Math.max(0, Math.min(len, options.anchor.from));
          const to = Math.max(from, Math.min(len, options.anchor.to));
          v.dispatch({ selection: { anchor: from, head: to } });
        }
        if (res.category === "image") {
          insertImage(v, res.url, file.name.replace(/\.[^.]+$/, ""));
        } else {
          // �����ļ������ ] �ƻ� markdown ���ӣ�����Сת��
          const label = (res.filename || "attachment")
            .replace(/\]/g, "\\]")
            .replace(/\|/g, "\\|");
          const sizeLabel = formatBytesMd(res.size);
          replaceSelection(v, `[📎 ${label}${sizeLabel ? ` (${sizeLabel})` : ""}](${res.url})`);
        }
        if (options?.anchor) {
          const end = v.state.selection.main.to;
          options.anchor.from = end;
          options.anchor.to = end;
        }
        toast.success(tr("tiptap.attachmentUploaded") || "Attachment uploaded");
      })
      .catch((err: any) => {
        console.error("Attachment upload failed:", err);
        if (err?.code === "ATTACHMENT_TOO_LARGE") {
          toast.error(tr("tiptap.attachmentTooLarge") || "File too large");
        } else {
          toast.error(tr("tiptap.attachmentUploadFailed") || "Attachment upload failed");
        }
      });
  }, [tr]);

  const triggerAttachmentPicker = useCallback(() => {
    const view = viewRef.current;
    if (!view || !editable) return;
    const input = document.createElement("input");
    input.type = "file";
    // ���� accept�������ʽ
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) insertAttachmentFromFile(file);
    };
    input.click();
  }, [editable, insertAttachmentFromFile]);


  // ---------- �����߼� ----------

  const emitSave = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const md = view.state.doc.toString();
    const plain = markdownToPlainText(md);
    const title = isTitleComposingRef.current
      ? noteRef.current.title
      : titleRef.current?.value || noteRef.current.title;
    lastEmittedContentRef.current = md;
    lastEmittedTitleRef.current = title;
    // P0-#2 �޸���CRDT ģʽ�� content ��ȫ�ɷ���� Y.Doc �йܳ־û���
    // �������ٷ� content ���� yjs �� debounce ��д����"���߸���ǰ��"�ľ�̬��
    // ������ meta��title��������˫д��ͻ��
    if (collabEnabledRef.current && !/nowen-encrypted/i.test(md)) {
      if (title !== noteRef.current.title) {
        onUpdateRef.current({ title, _noteId: noteRef.current.id });
      }
    } else {
      // 父组件写回的是规范化后的正文，两种形式都要认得出来。
      let echoed = md;
      try { echoed = stabilizeNoteContentForPersistence(md, "markdown"); } catch { /* 父组件会拒绝保存，不会有回声 */ }
      const _saveGeneration = ownContentRef.current.emit(noteRef.current.id, view, md, echoed);
      onUpdateRef.current({ content: md, contentText: plain, title, _noteId: noteRef.current.id, _saveGeneration });
    }
  }, []);

  const scheduleSave = useCallback(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      emitSave();
    }, 500);
  }, [emitSave]);

  const flushSave = useCallback(() => {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
    emitSave();
    try {
      toast.success(tr("tiptap.saved") || "Saved");
    } catch {
      /* toast ������Ҳû��ϵ */
    }
  }, [emitSave, tr]);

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

  /**
   * �Ը������¶����ʽ API��
   *   - flushSave(): �л��༭�� / �л��ʼ�ʱ������ pending �� debounce ����д��ȥ��
   *                 ��ֹ���֡�������� **���� toast**�������л�˲��ˢ����
   */
  useImperativeHandle(
    ref,
    () => ({
      flushSave: () => {
        const title = isTitleComposingRef.current
          ? noteRef.current.title
          : titleRef.current?.value || noteRef.current.title;
        const mode = resolveEditorLifecycleSave({
          hasPendingContent: !!debounceTimer.current,
          title,
          noteTitle: noteRef.current.title,
          lastEmittedTitle: lastEmittedTitleRef.current,
          isTitleComposing: isTitleComposingRef.current,
        });
        if (mode === "none") return;
        if (debounceTimer.current) {
          clearTimeout(debounceTimer.current);
          debounceTimer.current = null;
        }
        if (mode === "content") {
          emitSave();
          return;
        }
        lastEmittedTitleRef.current = title;
        onUpdateRef.current({ title, _noteId: noteRef.current.id });
      },
      discardPending: () => {
        // �л��༭��ʱ���÷������� PUT����� debounce �����������
        if (debounceTimer.current) {
          clearTimeout(debounceTimer.current);
          debounceTimer.current = null;
        }
        // 调用方已取走当前内容：之后外部写回的早先正文要能载入，输入框里的标题视为已交出。
        ownContentRef.current.handOver(viewRef.current?.state.doc.toString() ?? null);
        lastEmittedTitleRef.current = titleRef.current?.value ?? lastEmittedTitleRef.current;
      },
      acknowledgeSave: (ack) => {
        ownContentRef.current.acknowledge(ack);
      },
      /**
       * ͬ����ȡ CM6 ��ǰ�ĵ����ݣ�����"�л� MD��RTE"ʱ�����ֱ�ӻ���
       * activeNote.content������ RTE mount ʱ������ֵ��CRDT ģʽ�� yDoc ����
       * Ȩ����Դ��������� markdown �ַ���Ҳ�� yDoc ��������һ�£��Կ���Ϊ
       * RTE ��ʼ���Ŀɿ����ա�
       */
      getSnapshot: () => {
        const view = viewRef.current;
        if (!view) return null;
        const md = view.state.doc.toString();
        return {
          content: md,
          contentText: markdownToPlainText(md),
          title: titleRef.current?.value || noteRef.current.title,
        };
      },
      isReady: () => !!viewRef.current,
      getAgentSelection: () => { const view = viewRef.current; return view ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) : ""; },
      applyAgentEdits: (original, edits, provenance) => {
        const view = viewRef.current;
        if (!view || !editable || view.state.doc.toString() !== original) return false;
        try {
          const changes = agentMarkdownChanges(original, edits, provenance);
          collabUndoManagerRef.current?.stopCapturing();
          view.dispatch({ changes, userEvent: "input.agent", annotations: isolateHistory.of("full") });
          collabUndoManagerRef.current?.stopCapturing();
          return true;
        } catch { return false; }
      },
      applyCjkTypography: (action) => {
        const view = viewRef.current;
        if (!view || !editable || !view.state.facet(EditorView.editable)) return false;
        return applyMarkdownCjkTypography(view, action);
      },
      insertMarkdownAtCursor: (md: string) => {
        const view = viewRef.current;
        if (!view) return false;
        try {
          const selection = view.state.selection.main;
          const from = selection.from;
          const to = selection.to;
          view.dispatch({
            changes: { from, to, insert: md },
            selection: { anchor: from + md.length },
            scrollIntoView: true,
          });
          view.focus();
          return true;
        } catch { return false; }
      },
      replaceSelectionWithMarkdown: (md: string) => {
        const view = viewRef.current;
        if (!view || !editable) return false;
        try {
          const { from, to } = view.state.selection.main;
          view.dispatch({
            changes: { from, to, insert: md },
            selection: { anchor: from, head: from + md.length },
            scrollIntoView: true,
          });
          view.focus();
          return true;
        } catch { return false; }
      },
      insertMarkdownAfterSelection: (md: string) => {
        const view = viewRef.current;
        if (!view || !editable) return false;
        try {
          const { to } = view.state.selection.main;
          const line = view.state.doc.lineAt(to);
          const insertText = `\n\n${md}`;
          view.dispatch({
            changes: { from: line.to, to: line.to, insert: insertText },
            selection: { anchor: line.to + 2, head: line.to + insertText.length },
            scrollIntoView: true,
          });
          view.focus();
          return true;
        } catch { return false; }
      },
      prependMarkdown: (md: string) => {
        const view = viewRef.current;
        if (!view || !editable) return false;
        try {
          const insertText = view.state.doc.length > 0 ? `${md}\n\n` : md;
          view.dispatch({
            changes: { from: 0, to: 0, insert: insertText },
            selection: { anchor: 0, head: md.length },
            scrollIntoView: true,
          });
          view.focus();
          return true;
        } catch { return false; }
      },
      appendMarkdown: (md: string) => {
        const view = viewRef.current;
        if (!view) return false;
        try {
          const sep = view.state.doc.length > 0 ? "\n\n" : "";
          view.dispatch({ changes: { from: view.state.doc.length, insert: `${sep}${md}` } });
          return true;
        } catch { return false; }
      },
      undoLastEdit: () => {
        const view = viewRef.current;
        if (!view || !editable) return false;
        try {
          return undo(view);
        } catch { return false; }
      },
      getCurrentSection: () => {
        const view = viewRef.current;
        if (!view) return null;
        try {
          const doc = view.state.doc;
          const totalLines = doc.lines;
          if (totalLines === 0) return null;
          const activeLine = doc.lineAt(view.state.selection.main.from).number;
          let startLine = activeLine;
          let heading = "";
          let headingLevel = 7;
          for (let l = activeLine; l >= 1; l -= 1) {
            const m = /^(#{1,6})\s+(.+)$/.exec(doc.line(l).text.trim());
            if (m) {
              startLine = l;
              heading = m[2].trim();
              headingLevel = m[1].length;
              break;
            }
          }
          let endLine = totalLines;
          if (heading) {
            for (let l = startLine + 1; l <= totalLines; l += 1) {
              const m = /^(#{1,6})\s+/.exec(doc.line(l).text.trim());
              if (m && m[1].length <= headingLevel) {
                endLine = l - 1;
                break;
              }
            }
          } else {
            startLine = Math.max(1, activeLine - 15);
            endLine = Math.min(totalLines, activeLine + 25);
          }
          const from = doc.line(startLine).from;
          const to = doc.line(endLine).to;
          const text = view.state.sliceDoc(from, to).slice(0, 10_000);
          return text.trim() ? { heading: heading || "当前段落", text } : null;
        } catch { return null; }
      },
      scrollToText: (snippet: string) => {
        const view = viewRef.current;
        if (!view || !snippet.trim()) return false;
        const needle = snippet.trim().slice(0, 120);
        const full = view.state.doc.toString();
        const idx = full.indexOf(needle);
        if (idx < 0) return false;
        view.dispatch({
          selection: { anchor: idx, head: idx + needle.length },
          scrollIntoView: true,
        });
        view.focus();
        return true;
      },
      getDocumentLines: () => viewRef.current && parseMarkdownLines(viewRef.current.state.doc.toString()),
      revealLineRange: (range) => {
        const reveal = () => Boolean(viewRef.current) && revealCodeMirrorLines(viewRef.current!, range);
        if (viewModeRef.current !== "preview") return reveal();
        // 手机上只读的笔记始终显示预览，切不到源码
        if (!editable && isMobileMarkdownViewport()) {
          return Boolean(viewRef.current && previewRootRef.current)
            && revealPreviewLines(previewRootRef.current!, viewRef.current!, range);
        }
        setMarkdownViewMode("source");
        requestAnimationFrame(reveal);
        return true;
      },
      applyLineEdits: (edits) => Boolean(viewRef.current)
        && applyCodeMirrorLineEdits(viewRef.current!, edits, collabUndoManagerRef.current),
    }),
    [editable, emitSave],
  );

  // ---------- ���ι��أ����� EditorView ----------

  useEffect(() => {
    if (!hostRef.current) return;
    if (viewRef.current) return; // �����ظ�����

    // Phase 3��CRDT ģʽ�£���ʼ doc ���� yDoc.getText("content")������Ϊ���ַ���������� sync �����䣩
    // ע�⣺��ʱ yDoc ���ܻ�û synced��doc ���ǿյġ���yCollab ��չ���� applyUpdate ���Զ���ӳ�� CM��
    //
    // ��ȫ׼��CRDT ��֧��**��**�� normalizeToMarkdown(note.content) ���ף���������
    // "�ͻ��˱������� �� CM diff �� yText �� �ͻ��˷� update��ͬʱ�����Ҳ seed �� yText ��
    // sync ���� applyUpdate" ��˫�����Ӿ�̬������� yText �������ظ�/���ҡ�
    //
    // RTE��MD �л�������Ǩ���� EditorPane.toggleEditorMode ��ǰ����ɣ�
    // �л�ǰ�Ȱ� Tiptap JSON �淶��Ϊ markdown д�ط���� notes.content��
    // CRDT ������ʱ����� inferMarkdownSeed �� markdown ��֧��һ���԰ѽṹ�� MD
    // ע�� yText��y:sync �������ܿ�����ȷ���ݡ�
    let initialDoc: string;
    if (collabEnabled && yDoc) {
      initialDoc = yDoc.getText("content").toString();
      // yText ���վ����գ��� y:sync
      if (!initialDoc) initialDoc = "";
    } else {
      initialDoc = normalizeToMarkdown(note.content, note.contentText);
    }

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          flushSave();
          return true;
        },
      },
    ]);

    const updateListener = EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      notifyEditorContentChanged(noteRef.current.id);
      for (const anchor of asyncPasteAnchorsRef.current) {
        const collapsed = anchor.from === anchor.to;
        anchor.from = update.changes.mapPos(anchor.from, collapsed ? 1 : -1);
        anchor.to = update.changes.mapPos(anchor.to, 1);
      }
      if (isSettingContent.current) return;

      const text = update.state.doc.toString();
      onLocalUpdateRef.current?.({
        title: noteRef.current.title,
        content: text,
        _noteId: noteRef.current.id,
      });
      setWordStats(computeStats(text));
      onHeadingsChangeRef.current?.(extractHeadings(update.view));
      // Encrypted regions use the normal ciphertext save path; Yjs rejects them.
      if (!collabEnabledRef.current || /nowen-encrypted/i.test(text)) {
        scheduleSave();
      }

      const cursor = update.state.selection.main.head;
      const line = update.state.doc.lineAt(cursor);
      const activeWiki = detectActiveWikiNoteQuery(line.text.slice(0, cursor - line.from), cursor, line.from);
      if (activeWiki) {
        const coords = update.view.coordsAtPos(cursor);
        if (coords) {
          setNoteLinkMenu({
            open: true,
            position: { top: coords.bottom + 8, left: coords.left },
            query: activeWiki.query,
            from: activeWiki.from,
            to: activeWiki.to,
            embed: !!activeWiki.embed,
          });
        }
      } else {
        setNoteLinkMenu((previous) => previous.open ? { ...previous, open: false } : previous);
      }

      // MARKDOWN-PREVIEW-MODE-01: 分屏模式下实时更新预览（debounce 200ms）
      if (previewDebounceRef.current) clearTimeout(previewDebounceRef.current);
      previewDebounceRef.current = setTimeout(() => {
        setPreviewMarkdown(text);
      }, 200);
    });

    /**
     * ѡ�����ݲ˵� listener��
     *   - ֻҪѡ���߽�򽹵㷢���仯�����¼���λ��
     *   - ��ѡ�� / ʧ�� / �뿪�ӿ� �� �ر�
     *   - �ǿ�ѡ�� �� �ŵ�ѡ�������Ϸ� 8px��ˮƽ���У������ӿڱ߽�ʱ�� clamp
     */
    const bubbleListener = EditorView.updateListener.of((update) => {
      if (!update.selectionSet && !update.docChanged && !update.focusChanged && !update.geometryChanged) {
        return;
      }
      const view = update.view;
      const sel = update.state.selection.main;
      if (sel.empty || !view.hasFocus) {
        setBubble((b) => (b.open ? { ...b, open: false } : b));
        return;
      }
      const startCoords = view.coordsAtPos(sel.from);
      const endCoords = view.coordsAtPos(sel.to);
      if (!startCoords || !endCoords) {
        setBubble((b) => (b.open ? { ...b, open: false } : b));
        return;
      }
      // ˮƽλ�ã�ѡ���е�
      const cx = (startCoords.left + endCoords.right) / 2;
      // ��ֱ���ò��ԣ��� Tiptap һ�£���
      //   ���/����  �� ѡ���Ϸ�
      //   ���ڴ��� �� ѡ���·������� Android ϵͳԭ�����Ʋ˵���
      const isNativeAndroidSurface = document.documentElement.getAttribute("data-native") === "android";
      const isTouch = isNativeAndroidSurface || Date.now() - lastTouchAtRef.current < 800;
      const bubbleH = 40;
      const visualViewport = window.visualViewport;
      const { top, left } = resolveEditorBubblePosition({
        anchorTop: startCoords.top,
        anchorBottom: endCoords.bottom,
        centerX: cx,
        bubbleWidth: 220,
        bubbleHeight: bubbleH,
        viewportTop: visualViewport?.offsetTop ?? 0,
        viewportLeft: visualViewport?.offsetLeft ?? 0,
        viewportWidth: visualViewport?.width ?? window.innerWidth,
        viewportHeight: visualViewport?.height ?? window.innerHeight,
        touchLayout: isTouch,
      });
      setSelectedTextAction(findTextAction(view.state.doc.sliceString(sel.from, sel.to)));
      setBubble({ open: true, top, left });
    });

    /**
     * �۽�״̬ͬ�� listener��Ԥ���ⲿ�ӿڣ�
     * v2026-05-18��ԭΪ�ƶ��˸���������ʹ�á��ָ�Ϊ��һ����
     * sticky ��������������Ҫ���������� listener ���������Ҫ
     * ʱ�ظ����롣���� state ����Զ���ᴥ�� re-render��
     */
    const pluginSelectionListener = EditorView.updateListener.of((update) => {
      if (update.focusChanged && update.view.hasFocus && pluginBridgeRef.current) setActiveEditorBridge(pluginBridgeRef.current);
      if (!update.selectionSet || !hasEditorEventListeners()) return;
      const { from, to } = update.state.selection.main;
      emitEditorEvent("selection.change", { noteId: note.id, editor: "markdown", from, to, text: update.state.sliceDoc(from, to) });
    });

    const focusListener = EditorView.updateListener.of((_update) => {
      // ��ʵ�֣�Ԥ����չ�㡣
    });




    const state = EditorState.create({
      doc: initialDoc,
      extensions: [
        attachmentNoteCompartmentRef.current.of(markdownLivePreviewNoteId.of(isGuest ? null : note.id)),
        // Phase 3: CRDT Эͬ��չ�������ã�
        // yCollab ������ڿ�ǰ��λ�ã������ȴ��� doc ���
        // P3-#14����ʽ���� UndoManager �ó������Ȱ�����ϲ���350ms window��
        ...(collabEnabled && yDoc && awareness
          ? [yCollab(yDoc.getText("content"), awareness, {
            undoManager: (collabUndoManagerRef.current = new Y.UndoManager(yDoc.getText("content"), { captureTimeout: 350 })),
          })]
          : []),

        // �����༭����
        lineNumbers({
          // Ĭ�������кţ������� gutter������δ��װ��
          formatNumber: () => "",
        }),
        highlightActiveLineGutter(),
        historyCompartmentRef.current.of(history()),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        search({
          top: true,
          createPanel: createMarkdownSearchPanel,
          scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: "center" }),
        }),
        highlightSelectionMatches(),
        EditorView.lineWrapping,
        ...internalMarkdownMarkerExtensions,
        EditorView.contentAttributes.of({ spellcheck: "false" }),
        placeholder(tr("tiptap.placeholder") || "��ʼд��ʲô..."),

        // MD �﷨ + �����Ƕ�׸���
        markdown({
          base: markdownLanguage,
          codeLanguages: languages,
          addKeymap: false,
          pasteURLAsLink: false,
        }),
        // 等价于官方 markdownKeymap，但空列表项回车直接退出列表，
        // 不再把紧凑列表改成松散列表（插空行）导致实时预览排版错乱。
        Prec.high(keymap.of([
          { key: "Enter", run: insertMarkdownNewline },
          { key: "Backspace", run: deleteMarkupBackward },
        ])),
        syntaxHighlighting(nowenMdHighlight),

        // ���� + �ɱ༭���أ��� Compartment ��̬�л���
        baseTheme,
        themeCompartmentRef.current.of(isDarkMode() ? oneDark : []),
        editableCompartmentRef.current.of(EditorView.editable.of(editable)),
        localizedExtensionsCompartmentRef.current.of([
          markdownSearchPhrases(tr),
          markdownFolding(i18n.resolvedLanguage || i18n.language),
        ]),
        searchPanelTheme,

        // ��ݼ�������Ĭ�� keymap ע�ᣬ��֤ Mod-s ���� chrome �̣�
        saveKeymap,
        keymap.of([
          {
            key: "Backspace",
            run: (view) => {
              const sel = view.state.selection.main;
              if (!sel.empty) return false;
              const line = view.state.doc.lineAt(sel.from);
              const before = line.text.slice(0, sel.from - line.from);
              if (before.length >= 2 && /^ +$/.test(before)) {
                const rem = before.length % 4;
                const strip = rem === 0 ? 4 : rem;
                if (strip >= 2) {
                  view.dispatch({
                    changes: { from: sel.from - strip, to: sel.from, insert: "" },
                    selection: { anchor: sel.from - strip },
                    scrollIntoView: true,
                  });
                  return true;
                }
              }
              return false;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...completionKeymap,
          indentWithTab,
        ]),

        // �������
        updateListener,
        bubbleListener,
        focusListener,
        pluginSelectionListener,
        pluginCompartmentRef.current.of(validPluginCodeMirrorExtensions()),

        // б�ܲ˵� plugin
        createSlashPlugin((s) => setSlashState(s)),

        // ͼƬ / ���� ճ�� & ��ק���� TiptapEditor ��Ϊ����
        EditorView.domEventHandlers({
          contextmenu(event, view) {
            if (!view.state.facet(EditorView.editable) || window.matchMedia("(max-width: 767px)").matches) return false;
            return pluginContextMenuRef.current?.open(event, view) ?? false;
          },
          click(event, view) {
            if (!editable) return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (typeof pos !== "number") return false;

            const currentMarkdown = view.state.doc.toString();
            const change = getMarkdownTaskCheckboxChangeAtOffset(currentMarkdown, pos);
            if (!change) return false;

            event.preventDefault();
            event.stopPropagation();
            view.dispatch({
              changes: { from: change.from, to: change.to, insert: change.insert },
              selection: { anchor: change.to },
            });
            setPreviewMarkdown(applyMarkdownTaskCheckboxChange(currentMarkdown, change));
            return true;
          },
          paste(event, view) {
            if (!editable || !view.state.facet(EditorView.editable)) return false;
            const cd = event.clipboardData;
            if (!cd) return false;

            const pastedText = cd.getData("text/plain") || "";
            const rawHtml = cd.getData("text/html") || "";
            const rawRtf = cd.getData("text/rtf") || "";
            const preferRichHtml = shouldPreferRichHtmlOverClipboardImages({
              html: rawHtml,
              text: pastedText,
              rtf: rawRtf,
            });

            // 1) 视频文件优先走 Markdown 视频语法
            const items = cd.items;
            if (items) {
              for (const item of items) {
                if (item.type.startsWith("video/")) {
                  const file = item.getAsFile();
                  if (file) {
                    event.preventDefault();
                    insertVideoFromFile(file, "paste");
                    return true;
                  }
                }
              }
            }
            // 2) 纯图片粘贴（截图、右键“复制图片”等）；若剪贴板同时含图文 HTML/RTF 则交由富文本转 Markdown 分支
            if (items && !preferRichHtml) {
              for (const item of items) {
                if (item.type.startsWith("image/")) {
                  const file = item.getAsFile();
                  if (file) {
                    event.preventDefault();
                    insertImageFromFile(file);
                    return true;
                  }
                }
              }
            }
            // 3) 文件粘贴（资源管理器复制文件等）；伴随图文 HTML/RTF 的预览图文件不拦截正文
            const files = Array.from(cd.files || []);
            if (files.length > 0 && !(preferRichHtml && files.every((f) => f.type.startsWith("image/")))) {
              event.preventDefault();
              for (const f of files) {
                if (isVideoFile(f)) {
                  insertVideoFromFile(f, "paste");
                } else if (f.type.startsWith("image/")) {
                  insertImageFromFile(f);
                } else {
                  insertAttachmentFromFile(f);
                }
              }
              return true;
            }

            // 4) 网页 / 富文本 / Word(RTF) 剪贴板：转为 Markdown，保留图片并按用户设置本地化远程图片
            const isInsideCode = (() => {
              const sel = view.state.selection.main;
              const tree = syntaxTree(view.state);
              for (const side of [-1, 1] as const) {
                let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(sel.from, side);
                while (node) {
                  if (node.name === "InlineCode") {
                    if (sel.from > node.from && sel.to < node.to) return true;
                  } else if (node.name === "FencedCode" || node.name === "CodeBlock") {
                    if (sel.from > node.from && sel.to < node.to) return true;
                    if (node.name === "FencedCode" && sel.from > node.from && sel.to === node.to) {
                      const firstLine = view.state.doc.lineAt(node.from);
                      const curLine = view.state.doc.lineAt(sel.from);
                      if (curLine.number > firstLine.number && !/^\s*(?:`{3,}|~{3,})\s*$/.test(curLine.text)) {
                        return true;
                      }
                    }
                  }
                  node = node.parent;
                }
              }
              return false;
            })();

            if (
              shouldConvertClipboardHtmlToMarkdown({
                html: rawHtml,
                text: pastedText,
                rtf: rawRtf,
                types: cd.types ? Array.from(cd.types) : undefined,
                inCodeContext: isInsideCode,
              })
            ) {
              event.preventDefault();
              const prepared = prepareClipboardHtmlForMarkdown(rawHtml);
              const hasRtfImages = hasRichRtfContent(rawRtf);
              const immediateCleaned = hasRtfImages ? null : stripUnavailableImagesFromHtml(prepared.html);
              const immediateHtml = immediateCleaned ? immediateCleaned.html : prepared.html;
              const immediateDataImages = hasRtfImages ? [] : extractDataImageUrlsFromHtml(immediateHtml);
              const immediateRemoteImages = hasRtfImages ? [] : extractRemoteImageUrls(immediateHtml);
              const mode = remoteImagePasteModeRef.current;
              const needsAsyncWork =
                hasRtfImages ||
                (immediateDataImages.length > 0 && Boolean(pasteNoteScopeRef.current.id)) ||
                (immediateRemoteImages.length > 0 && mode !== "keep-remote");

              if (!needsAsyncWork) {
                const markdown = clipboardHtmlToMarkdown(immediateHtml) || pastedText;
                const sel = view.state.selection.main;
                view.dispatch({
                  changes: { from: sel.from, to: sel.to, insert: markdown },
                  selection: { anchor: sel.from + markdown.length },
                  scrollIntoView: true,
                });
                const failedCount = immediateCleaned?.removedCount || 0;
                if (failedCount > 0) {
                  toast.warning?.(tr(prepared.isWordSource ? "tiptap.wordImagesNotPastable" : "tiptap.imagesNotLoaded", { count: failedCount }));
                }
                return true;
              }

              const scope = pasteNoteScopeRef.current;
              const anchor = { from: view.state.selection.main.from, to: view.state.selection.main.to };
              asyncPasteAnchorsRef.current.add(anchor);
              const isStillActive = () =>
                viewRef.current === view &&
                pasteNoteScopeRef.current === scope &&
                view.state.facet(EditorView.editable);
              const dispatchAtAnchor = (textToInsert: string) => {
                asyncPasteAnchorsRef.current.delete(anchor);
                view.dispatch({
                  changes: { from: anchor.from, to: anchor.to, insert: textToInsert },
                  selection: { anchor: anchor.from + textToInsert.length },
                  scrollIntoView: true,
                });
              };

              void (async () => {
                let workingHtml = prepared.html;
                try {
                  if (hasRtfImages) {
                    const blipCount = (rawRtf.match(/\\(?:pngblip|jpegblip)/g) || []).length;
                    const rtfToastId = blipCount > 0 ? toast.info(tr("tiptap.rtfRescueProcessing", { count: blipCount }), 0) : null;
                    const rtfImages = await extractRtfImagesAsync(rawRtf).finally(() => {
                      if (rtfToastId !== null) toast.dismiss?.(rtfToastId);
                    });
                    if (!isStillActive()) return;
                    if (rtfImages.length > 0) {
                      workingHtml = workingHtml.trim().length > 0
                        ? mergeRtfImagesIntoHtml(workingHtml, rtfImages)
                        : buildRtfFallbackHtml(pastedText, rtfImages);
                    }
                  }

                  const cleaned = stripUnavailableImagesFromHtml(workingHtml);
                  workingHtml = cleaned.html;
                  const failedUnavailableCount = cleaned.removedCount;

                  if (scope.id && extractDataImageUrlsFromHtml(workingHtml).length > 0) {
                    const uploadResult = await uploadDataImagesInHtml(
                      workingHtml,
                      scope.id,
                      (noteId, file) => api.attachments.upload(noteId, file),
                      { isCurrent: isStillActive },
                    );
                    if (!isStillActive()) return;
                    workingHtml = uploadResult.html;
                  }

                  const remoteImages = extractRemoteImageUrls(workingHtml);
                  if (remoteImages.length > 0 && remoteImagePasteModeRef.current !== "keep-remote") {
                    let shouldLocalize = true;
                    if (remoteImagePasteModeRef.current === "ask") {
                      const choice = await choose({
                        title: tr("settings.remoteImagePasteAskTitle", { count: remoteImages.length }),
                        description: tr("settings.remoteImagePasteAskDesc"),
                        choices: [
                          { value: "localize", label: tr("settings.remoteImagePasteSave") },
                          { value: "keep-remote", label: tr("settings.remoteImagePasteKeep"), variant: "outline" },
                        ],
                      });
                      if (choice === null) return;
                      shouldLocalize = choice === "localize";
                    }
                    if (!isStillActive()) return;
                    if (shouldLocalize) {
                      const progressToastId = toast.info(tr("settings.remoteImagePasteProgress", { done: 0, total: remoteImages.length }), 0);
                      const results = await localizeRemoteImages(
                        remoteImages.map((image) => image.originalUrl),
                        scope.id,
                        "paste",
                      ).finally(() => toast.dismiss?.(progressToastId));
                      if (!isStillActive()) return;
                      const saved = results.filter((result) => result.success).length;
                      const replacements = new Map(
                        results.filter((result) => result.success).map((result) => [result.originalUrl, result.localUrl]),
                      );
                      workingHtml = replaceRemoteUrlsInHtml(workingHtml, replacements);
                      const message = tr("settings.remoteImagePasteResult", { saved, failed: results.length - saved });
                      if (saved === results.length) toast.success(message); else toast.warning?.(message);
                    }
                  }

                  if (!isStillActive()) return;
                  const markdown = clipboardHtmlToMarkdown(workingHtml) || pastedText;
                  dispatchAtAnchor(markdown);
                  if (failedUnavailableCount > 0) {
                    toast.warning?.(tr(prepared.isWordSource ? "tiptap.wordImagesNotPastable" : "tiptap.imagesNotLoaded", { count: failedUnavailableCount }));
                  }
                } catch {
                  if (isStillActive()) {
                    const fallbackCleaned = stripUnavailableImagesFromHtml(workingHtml).html;
                    const fallbackMarkdown = clipboardHtmlToMarkdown(fallbackCleaned) || pastedText;
                    dispatchAtAnchor(fallbackMarkdown);
                  }
                } finally {
                  asyncPasteAnchorsRef.current.delete(anchor);
                }
              })();
              return true;
            }

            // 5) 纯 Markdown 文本中包含远端图片链接时的本地化处理
            const remoteImages = extractRemoteImageUrlsFromMarkdown(pastedText);
            if (remoteImages.length === 0 || remoteImagePasteModeRef.current === "keep-remote") return false;
            event.preventDefault();
            const scope = pasteNoteScopeRef.current;
            const anchor = { from: view.state.selection.main.from, to: view.state.selection.main.to };
            asyncPasteAnchorsRef.current.add(anchor);
            void (async () => {
              try {
                if (remoteImagePasteModeRef.current === "ask") {
                  const choice = await choose({
                    title: tr("settings.remoteImagePasteAskTitle", { count: remoteImages.length }),
                    description: tr("settings.remoteImagePasteAskDesc"),
                    choices: [
                      { value: "localize", label: tr("settings.remoteImagePasteSave") },
                      { value: "keep-remote", label: tr("settings.remoteImagePasteKeep"), variant: "outline" },
                    ],
                  });
                  if (choice === null) return;
                  if (choice === "keep-remote") {
                    if (viewRef.current === view && pasteNoteScopeRef.current === scope) {
                      asyncPasteAnchorsRef.current.delete(anchor);
                      view.dispatch({ changes: { from: anchor.from, to: anchor.to, insert: pastedText }, selection: { anchor: anchor.from + pastedText.length } });
                    }
                    return;
                  }
                }
                if (viewRef.current !== view || pasteNoteScopeRef.current !== scope) return;
                const progressToastId = toast.info(tr("settings.remoteImagePasteProgress", { done: 0, total: remoteImages.length }), 0);
                const results = await localizeRemoteImages(
                  remoteImages.map((image) => image.originalUrl), scope.id, "paste",
                ).finally(() => toast.dismiss?.(progressToastId));
                if (viewRef.current !== view || pasteNoteScopeRef.current !== scope) return;
                const saved = results.filter((result) => result.success).length;
                const replacements = new Map(results.filter((result) => result.success).map((result) => [result.originalUrl, result.localUrl]));
                const preparedText = replaceRemoteUrlsInMarkdown(pastedText, replacements);
                asyncPasteAnchorsRef.current.delete(anchor);
                view.dispatch({ changes: { from: anchor.from, to: anchor.to, insert: preparedText }, selection: { anchor: anchor.from + preparedText.length } });
                const message = tr("settings.remoteImagePasteResult", { saved, failed: results.length - saved });
                if (saved === results.length) toast.success(message); else toast.warning?.(message);
              } catch {
                if (viewRef.current === view && pasteNoteScopeRef.current === scope) {
                  asyncPasteAnchorsRef.current.delete(anchor);
                  view.dispatch({ changes: { from: anchor.from, to: anchor.to, insert: pastedText }, selection: { anchor: anchor.from + pastedText.length } });
                  toast.warning?.(tr("settings.remoteImagePasteResult", { saved: 0, failed: remoteImages.length }));
                }
              } finally {
                asyncPasteAnchorsRef.current.delete(anchor);
              }
            })();
            return true;
          },
          drop(event) {
            if (!editable) return false;
            const files = event.dataTransfer?.files;
            if (!files || files.length === 0) return false;
            event.preventDefault();
            const v = viewRef.current;
            if (!v) return true;
            const preserveSelection = isPreserveSelectionMediaDrop(event);
            if (!preserveSelection) {
              const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
              if (typeof pos === "number") {
                v.dispatch({ selection: { anchor: pos } });
              }
            }
            const scope = pasteNoteScopeRef.current;
            let dropAnchor: { from: number; to: number };
            if (preserveSelection && mediaPickerAnchorRef.current && asyncPasteAnchorsRef.current.has(mediaPickerAnchorRef.current)) {
              dropAnchor = mediaPickerAnchorRef.current;
              mediaPickerAnchorRef.current = null;
            } else {
              dropAnchor = { from: v.state.selection.main.from, to: v.state.selection.main.to };
              asyncPasteAnchorsRef.current.add(dropAnchor);
            }
            const fileList = Array.from(files);
            void enqueueMediaInsert(async () => {
              try {
                for (const f of fileList) {
                  if (viewRef.current !== v || pasteNoteScopeRef.current !== scope) break;
                  if (isVideoFile(f)) {
                    await insertVideoFromFile(f, "drag-drop", { anchor: dropAnchor, scope });
                  } else if (f.type.startsWith("image/")) {
                    await insertImageFromFile(f, { anchor: dropAnchor, scope });
                  } else {
                    await insertAttachmentFromFile(f, { anchor: dropAnchor, scope });
                  }
                }
              } finally {
                asyncPasteAnchorsRef.current.delete(dropAnchor);
              }
            });
            return true;
          },
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: hostRef.current,
    });
    viewRef.current = view;

    const handlePickerAnchor = (event: Event) => {
      const detail = (event as CustomEvent<MediaPickerAnchorEventDetail>).detail;
      if (!detail) return;
      if (detail.action === "capture") {
        if (mediaPickerAnchorRef.current) {
          asyncPasteAnchorsRef.current.delete(mediaPickerAnchorRef.current);
        }
        const captured = { from: view.state.selection.main.from, to: view.state.selection.main.to };
        asyncPasteAnchorsRef.current.add(captured);
        mediaPickerAnchorRef.current = captured;
      } else if (detail.action === "release") {
        if (mediaPickerAnchorRef.current) {
          asyncPasteAnchorsRef.current.delete(mediaPickerAnchorRef.current);
          mediaPickerAnchorRef.current = null;
        }
      }
    };
    view.contentDOM.addEventListener(MEDIA_PICKER_ANCHOR_EVENT, handlePickerAnchor);

    // ��ʼͳ�� + ���
    setWordStats(computeStats(initialDoc));
    setPreviewMarkdown(initialDoc);
    onHeadingsChangeRef.current?.(extractHeadings(view));
    notifyEditorContentChanged(noteRef.current.id);

    return () => {
      view.contentDOM.removeEventListener(MEDIA_PICKER_ANCHOR_EVENT, handlePickerAnchor);
      if (mediaPickerAnchorRef.current) {
        asyncPasteAnchorsRef.current.delete(mediaPickerAnchorRef.current);
        mediaPickerAnchorRef.current = null;
      }
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
      if (previewDebounceRef.current !== null) {
        clearTimeout(previewDebounceRef.current);
        previewDebounceRef.current = null;
      }
      view.destroy();
      collabUndoManagerRef.current?.destroy(); collabUndoManagerRef.current = null;
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- �л��ʼ� / �ⲿ�ָ��汾��ͬ���ĵ����� ----------

  const lastSyncedNoteIdRef = useRef<string | null>(null);
  // 版本号单独变化时跟上新版本号；须排在下面的正文同步之前。
  useEffect(() => {
    ownContentRef.current.observe(note.id, note.content, note.version);
  }, [note.id, note.content, note.version]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: attachmentNoteCompartmentRef.current.reconfigure(
      markdownLivePreviewNoteId.of(isGuest ? null : note.id),
    ) });
  }, [note.id, isGuest]);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const isSwitchingNote = lastSyncedNoteIdRef.current !== note.id;
    // 写回的是本编辑器早先发出的旧正文（回声晚于新输入、别的请求带回旧版本）时什么都不动，
    // 尤其不能取消等待中的自动保存。
    if (!isSwitchingNote && !collabEnabledRef.current && ownContentRef.current.isStaleEcho(
      note,
      view,
      debounceTimer.current !== null || view.composing,
    )) {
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
    // A delayed pre-save preview must not replace the server-confirmed document.
    if (previewDebounceRef.current) clearTimeout(previewDebounceRef.current);

    // �л�ʱ�������� debounce������Ѿɱʼ�����д���±ʼ�
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }

    // Phase 3: CRDT ģʽ���ĵ��� yCollab �йܣ���Ҫ�ֶ� dispatch setContent��
    // ������������ update ����Զ��״̬��ֻ����ͳ��/���ˢ�¡�
    if (isSwitchingNote) unfoldAll(view);

    if (collabEnabledRef.current) {
      if (isSwitchingNote) {
        lastSyncedNoteIdRef.current = note.id;
        setViewMode(normalizeMarkdownViewModeForMobile(defaultViewMode, isMobileMarkdownViewport()));
      }
      const currentDoc = view.state.doc.toString();
      setPreviewMarkdown(currentDoc);
      setWordStats(computeStats(currentDoc));
      onHeadingsChangeRef.current?.(extractHeadings(view));
      if (titleRef.current && shouldSyncTitleValue({
        inputValue: titleRef.current.value,
        noteTitle: note.title,
        isComposing: isTitleComposingRef.current,
        lastEmittedTitle: isSwitchingNote ? undefined : lastEmittedTitleRef.current,
      })) {
        titleRef.current.value = note.title;
      }
      return;
    }

    // �л��ʼ�ʱ������д�������±ʼǵ� content �϶�Ҫ����Ӧ�ã�
    if (isSwitchingNote) {
      lastEmittedContentRef.current = null;
      lastSyncedNoteIdRef.current = note.id;
      setViewMode(normalizeMarkdownViewModeForMobile(defaultViewMode, isMobileMarkdownViewport()));
    }

    // ��д�Զ����������� EditorPane ����ɹ���� content ��� activeNote��
    // �������ľ���"�Լ���һ���ɳ�ȥ���Ƿ� markdown"������Ҫ dispatch �����ĵ�
    // �����ϼ������� / ���ѡ������
    //
    // ע�⣺�Ƚ϶����� note.content������ normalize ��� markdown������Ϊ���༭��
    // �ɷ�����ʱ�õľ������ markdown �ַ������Բ� Tiptap ������� JSON��
    // ���������������� markdown����Ȼ���������������й��������õ��������ݡ�
    if (
      lastEmittedContentRef.current !== null &&
      note.content === lastEmittedContentRef.current
    ) {
      const currentDoc = view.state.doc.toString();
      setPreviewMarkdown(currentDoc);
      setWordStats(computeStats(currentDoc));
      onHeadingsChangeRef.current?.(extractHeadings(view));
      if (titleRef.current && shouldSyncTitleValue({
        inputValue: titleRef.current.value,
        noteTitle: note.title,
        isComposing: isTitleComposingRef.current,
        lastEmittedTitle: isSwitchingNote ? undefined : lastEmittedTitleRef.current,
      })) {
        titleRef.current.value = note.title;
      }
      return;
    }

    const nextDoc = normalizeToMarkdown(note.content, note.contentText);
    const currentDoc = view.state.doc.toString();
    if (currentDoc !== nextDoc) {
      isSettingContent.current = true;
      if (isSwitchingNote) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: nextDoc },
          selection: { anchor: 0 },
        });
      } else {
        // 同一笔记的保存回填只替换实际变化的区间，让 CodeMirror 自动映射原选区。
        // 服务端在行尾补充隐藏块 ID 时，末尾回车后的光标会随插入量向后移动，
        // 不再因整篇替换并强制 anchor=0 而跳到文档开头。
        let from = 0;
        const sharedLength = Math.min(currentDoc.length, nextDoc.length);
        while (from < sharedLength && currentDoc[from] === nextDoc[from]) from += 1;

        let currentTo = currentDoc.length;
        let nextTo = nextDoc.length;
        while (
          currentTo > from
          && nextTo > from
          && currentDoc[currentTo - 1] === nextDoc[nextTo - 1]
        ) {
          currentTo -= 1;
          nextTo -= 1;
        }

        const currentSelection = view.state.selection.main;
        const protectedSelection = resolveInternalMarkerSyncSelection({
          currentMarkdown: currentDoc,
          nextMarkdown: nextDoc,
          from,
          currentTo,
          nextTo,
          anchor: currentSelection.anchor,
          head: currentSelection.head,
        });

        view.dispatch({
          changes: { from, to: currentTo, insert: nextDoc.slice(from, nextTo) },
          ...(protectedSelection ? { selection: protectedSelection } : {}),
        });
      }
      // ������һ΢������������� Tiptap ��ȼ��߼���
      queueMicrotask(() => {
        isSettingContent.current = false;
      });
      // �ⲿ�������ؽ� doc ֮�󣬵�ǰ���е� content �Ѳ��ٵ����Լ�֮ǰ�ɳ�ȥ��ֵ��
      // ��� lastEmitted ��������Ϊ"��д"��
      lastEmittedContentRef.current = null;
    }

    ownContentRef.current.adopt(note, view);
    setWordStats(computeStats(nextDoc));
    setPreviewMarkdown(nextDoc);
    onHeadingsChangeRef.current?.(extractHeadings(view));

    // 标题等于自己发出的值时是回声，输入框里可能已经有更新的文字。
    if (titleRef.current && !isTitleComposingRef.current && (isSwitchingNote || note.title !== lastEmittedTitleRef.current)) {
      titleRef.current.value = note.title;
    }
    // ���� content ������ version���� TiptapEditor ����һ�µ����塣
    // ���� EditorPane ����� content������ effect ���Ƶ��������
    // ����� lastEmittedContentRef �����������"�Լ�д���ֱ� setContent ����"��
  }, [note.id, note.content, note.contentText, defaultViewMode]);

  // ---------- ���ⵥ��ͬ�� ----------
  //
  // Ϊʲô������������� input �Ƿ��ܿصģ�`defaultValue={note.title}`����
  // ������� effect ֻ�� [note.id, note.content] �仯ʱ�Ż��ܡ�
  // ���ⲿֻ�Ķ� title�����ͣ���"AI ���ɱ���"��ť����˷����±��� �� setActiveNote����
  // content û�䣬�� effect ��������DOM ��ı�����Զ���־�ֵ�����û�����Ϊ
  //��AI ���ɱ���û��Ч���������һ��ר�� effect ���� note.title ���ɡ�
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

  // ---------- API V4 plugins: active editor and CodeMirror extensions ----------

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const bridge: ActiveEditorBridge = {
      kind: "markdown",
      noteId: note.id,
      getText: () => view.state.doc.toString(),
      getSelectionText: () => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
      insertText: (text) => { view.dispatch(view.state.replaceSelection(text)); view.focus(); },
      codemirror: view,
    };
    pluginBridgeRef.current = bridge;
    setActiveEditorBridge(bridge);
    const apply = () => {
      try { view.dispatch({ effects: pluginCompartmentRef.current.reconfigure(validPluginCodeMirrorExtensions()) }); }
      catch (error) { console.error("[plugins] CodeMirror 扩展应用失败:", error); }
    };
    const unsubscribe = subscribeEditorPlugins("codemirror", apply);
    return () => {
      unsubscribe();
      setActiveEditorBridge(null, bridge);
    };
  }, [note.id]);

  // ---------- editable ����ͬ�� ----------

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: editableCompartmentRef.current.reconfigure(
        EditorView.editable.of(editable)
      ),
    });
  }, [editable]);

  // ---------- ������� <html class="dark"> �л� ----------

  useEffect(() => {
    if (typeof document === "undefined") return;
    const html = document.documentElement;

    const applyTheme = () => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: themeCompartmentRef.current.reconfigure(
          isDarkMode() ? oneDark : []
        ),
      });
    };

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === "attributes" && m.attributeName === "class") {
          applyTheme();
          break;
        }
      }
    });
    observer.observe(html, { attributes: true, attributeFilter: ["class"] });

    return () => observer.disconnect();
  }, []);

  // ---------- ��¶ scrollTo ��������������ת�� ----------

  const scrollSourceTo = useCallback((pos: number, focus = true) => {
    const view = viewRef.current;
    if (!view) return;
    const size = view.state.doc.length;
    const clamped = Math.max(0, Math.min(size, pos));
    view.dispatch({
      selection: { anchor: clamped },
      effects: EditorView.scrollIntoView(clamped, { y: "start", yMargin: 40 }),
    });
    if (focus) view.focus();
  }, []);

  const scrollPreviewTo = useCallback((pos: number) => {
    const root = previewRootRef.current;
    if (!root) return false;
    return scrollMarkdownPreviewToPosition(root, pos);
  }, []);

  useEffect(() => {
    if (!onEditorReady) return;
    const scrollTo = (pos: number) => {
      const mode = viewModeRef.current;
      if (mode === "preview") {
        if (!scrollPreviewTo(pos)) scrollSourceTo(pos, false);
        return;
      }

      if (mode === "split") {
        scrollSourceTo(pos, false);
        scrollPreviewTo(pos);
        return;
      }

      scrollSourceTo(pos, true);
    };
    onEditorReady(scrollTo);
  }, [onEditorReady, scrollPreviewTo, scrollSourceTo]);

  /**
   * ����˸�ʽ�˵��ţ�macOS ԭ���˵� / ��ݼ� �� CodeMirror��
   * ----------------------------------------------------------------
   * �� TiptapEditor ����ͬһ�� "nowen:format" �¼���Լ���� useDesktopMenuBridge
   * ���յ� Electron ������ "menu:format" IPC ʱ�ɷ�����
   *
   * Markdown ? ����ӳ�䣺
   *   bold      �� toggleWrap("**")
   *   italic    �� toggleWrap("*")
   *   strike    �� toggleWrap("~~")
   *   code      �� toggleInlineCode
   *   underline �� toggleWrap("<u>", "</u>")   // MD û��ԭ���»��ߣ��� HTML ��ǩ��
   *                                             ��Ⱦ�ࣨԤ�� / contentFormat����֧��
   *   heading lv�� toggleHeading(v, lv)
   *   paragraph �� toggleHeading(v, 0)          // ������ toggleHeading ������룺0 = ȥ����
   *
   * ������view δ���� / !editable ʱ���ԣ������������� view �� dispatch��
   */
  useEffect(() => {
    if (!editable) return;
    const handler = (ev: Event) => {
      const view = viewRef.current;
      if (!view) return;
      // Split view may mount another editor; only the focused one handles shortcuts.
      if (!shouldHandleFormatEvent(view.dom)) return;
      const detail = (ev as CustomEvent<FormatMenuPayload>).detail;
      if (!detail) return;

      if (detail.mark) {
        switch (detail.mark) {
          case "bold": toggleWrap(view, "**"); break;
          case "italic": toggleWrap(view, "*"); break;
          case "strike": toggleWrap(view, "~~"); break;
          case "code": toggleInlineCode(view); break;
          // MD ��ԭ���»����﷨���� HTML ���ס�toggleWrap �ĵ� 3 �����ڷǶԳư�����
          case "underline": toggleWrap(view, "<u>", "</u>"); break;
        }
        view.focus();
        return;
      }
      if (detail.node === "heading" && detail.level) {
        const lv = normalizeFormatHeadingLevel(detail.level);
        toggleHeading(view, lv);
        view.focus();
        return;
      }
      if (detail.node === "paragraph") {
        // "ת����" = ��ȥ���� #{1,6} \s+���������κ���ǰ׺��
        // toggleLinePrefix("", [/^#{1,6}\s+/]) ǡ��ʵ��������壺
        //   - ƥ�䵽����ǰ׺ �� �滻Ϊ ""��ɾ������
        //   - ����������    �� ���� "" ǰ׺��no-op����
        toggleLinePrefix(view, "", [/^#{1,6}\s+/]);
        view.focus();
      }
    };
    window.addEventListener("nowen:format", handler as EventListener);
    return () => window.removeEventListener("nowen:format", handler as EventListener);
  }, [editable]);

  // ---------- ����仯�������� ----------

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

  const handleTitleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter") {
        if (isImeKeyEvent(e.nativeEvent, isTitleComposingRef.current)) return;
        e.preventDefault();
        if (editable && effectiveViewMode !== "preview" && !e.repeat) viewRef.current?.focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        flushSave();
      }
    },
    [editable, effectiveViewMode, flushSave]
  );

  const handleSplitResizerPointerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    if (viewModeRef.current !== "split") return;

    event.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;

    const updateWidth = (clientX: number) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      setSourcePaneWidthPercent(clampMarkdownSplitPercent(((clientX - rect.left) / rect.width) * 100));
    };

    updateWidth(event.clientX);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      updateWidth(moveEvent.clientX);
    };
    const handlePointerUp = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp, { once: true });
  }, []);

  const handlePreviewTaskCheckboxChange = useCallback((taskIndex: number, checked: boolean) => {
    const view = viewRef.current;
    if (!view || !editable) return;

    const currentMarkdown = view.state.doc.toString();
    const change = getMarkdownTaskCheckboxChange(currentMarkdown, taskIndex, checked);
    if (!change) return;
    const nextMarkdown = applyMarkdownTaskCheckboxChange(currentMarkdown, change);

    view.dispatch({
      changes: { from: change.from, to: change.to, insert: change.insert },
    });
    setPreviewMarkdown(nextMarkdown);
  }, [editable]);

  const handlePreviewCodeBlockFormat = useCallback(async (source: string, offset: number) => {
    const view = viewRef.current;
    if (!view || !editable) return;
    const { formatMarkdownCodeBlock } = await import("@/lib/markdownCodeBlockFormatting");
    await formatMarkdownCodeBlock(view, source, offset);
    setPreviewMarkdown(view.state.doc.toString());
  }, [editable]);

  const handlePreviewEncryptedBlockEdit = useCallback((source: string, rendered: string, offset: number) => {
    const view = viewRef.current; const noteId = note.id;
    if (!view || !editable || isGuest || note.isTrashed) throw new Error("Encrypted region is read-only");
    const region = prepareMarkdownEncryptedRegionEdit(view, source, rendered, offset);
    // Keep the private dialog outside the preview tree so a refreshed preview cannot discard edits.
    const guarded = (write: (value: string) => void) => (value: string) => {
      if (noteRef.current.id !== noteId || noteRef.current.isTrashed || viewRef.current !== view) throw new Error("Encrypted region changed");
      write(value);
      setPreviewMarkdown(view.state.doc.toString());
    };
    setEncryptedRegion({ source: region.source, commit: guarded(region.commit), removeEncryption: guarded(region.removeEncryption) });
  }, [editable, isGuest, note.id, note.isTrashed]);

  // ---------- ��ǩ�仯 ----------

  const noteTags = useMemo(() => note.tags || [], [note.tags]);

  // ---------- ���������ͳһ�� viewRef ȡ view ----------

  const withView = useCallback((fn: (v: EditorView) => void) => {
    const v = viewRef.current;
    if (!v) return;
    fn(v);
  }, []);

  const openMarkdownSearch = useCallback(() => {
    setMobileToolbarExpanded(false);
    const revealSearch = () => {
      const view = viewRef.current;
      if (!view) return;
      openSearchPanel(view);
    };

    if (viewModeRef.current === "preview") {
      setMarkdownViewMode("source");
      requestAnimationFrame(revealSearch);
      return;
    }
    revealSearch();
  }, [setMarkdownViewMode]);

  const closeMarkdownSearch = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    closeSearchPanel(view);
  }, []);

  const applyMarkdownSearchLocate = useCallback((rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query) return;
    setMobileToolbarExpanded(false);
    const locate = () => {
      const view = viewRef.current;
      if (!view) return;
      openSearchPanel(view);
      view.dispatch({
        selection: { anchor: 0 },
        effects: setSearchQuery.of(new SearchQuery({ search: query, caseSensitive: false })),
      });
      findNext(view);
      const sel = view.state.selection.main;
      if (sel.to > sel.from) {
        view.dispatch({
          effects: EditorView.scrollIntoView(sel.from, { y: "center" }),
        });
      }
    };
    if (viewModeRef.current === "preview") {
      setMarkdownViewMode("source");
      requestAnimationFrame(locate);
      return;
    }
    requestAnimationFrame(locate);
  }, [setMarkdownViewMode]);

  useEffect(() => {
    const pending = consumeSearchLocate(note.id);
    if (pending) {
      applyMarkdownSearchLocate(pending.query);
    }
  }, [note.id, note.content, applyMarkdownSearchLocate]);

  useEffect(() => {
    return subscribeSearchLocate((request) => {
      if (request.targetId !== note.id) return;
      consumeSearchLocate(note.id);
      applyMarkdownSearchLocate(request.query);
    });
  }, [note.id, applyMarkdownSearchLocate]);

  useEffect(() => {
    window.addEventListener("nowen:open-search", openMarkdownSearch);
    window.addEventListener("nowen:close-search", closeMarkdownSearch);
    return () => {
      window.removeEventListener("nowen:open-search", openMarkdownSearch);
      window.removeEventListener("nowen:close-search", closeMarkdownSearch);
    };
  }, [closeMarkdownSearch, openMarkdownSearch]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: localizedExtensionsCompartmentRef.current.reconfigure([
        markdownSearchPhrases(tr),
        markdownFolding(i18n.resolvedLanguage || i18n.language),
      ]),
    });
  }, [i18n.language, i18n.resolvedLanguage]);

  const iconSize = 15;

  const handleNoteLinkSelect = useCallback((
    targetNote: NoteSearchResult,
    block?: NoteLinkBlockItem,
    options?: NoteLinkSelectionOptions,
  ) => {
    const view = viewRef.current;
    if (!view) return;
    const alias = options?.alias?.trim() || "";
    const syntax = options?.embed
      ? buildWikiNoteEmbed(targetNote.id, block?.blockId)
      : buildWikiNoteLink(targetNote.id, block?.blockId, alias);
    view.dispatch({
      changes: { from: noteLinkMenu.from, to: noteLinkMenu.to, insert: syntax },
      selection: { anchor: noteLinkMenu.from + syntax.length },
    });
    setNoteLinkMenu((previous) => ({ ...previous, open: false }));
    queueMicrotask(() => view.focus());
  }, [noteLinkMenu.from, noteLinkMenu.to]);

  useEffect(() => {
    const jump = async (blockId: string) => {
      const view = viewRef.current;
      if (!view) return;
      try {
        const block = await api.getBlock(note.id, blockId);
        if (typeof block.startOffset !== "number") return;
        const pos = Math.max(0, Math.min(block.startOffset, view.state.doc.length));
        view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
        view.focus();
      } catch { toast.info(tr("editorExtra.referenceMissing")); }
    };
    const pending = consumeBlockNavigation(note.id);
    if (pending) void jump(pending.blockId);
    return subscribeBlockNavigation((request) => { if (request.noteId === note.id) void jump(request.blockId); });
  }, [note.id]);

  // ---------- ��Ⱦ ----------

  const titleBlock = (
    <div
      data-markdown-mobile-title=""
      className={cn("shrink-0 px-4 md:px-8 pb-1", compactMobileEditing ? "pt-2" : "pt-3")}
    >
      <textarea
        ref={titleRef}
        rows={1}
        defaultValue={note.title}
        placeholder={tr("tiptap.titlePlaceholder") || "无标题"}
        onBlur={handleTitleBlur}
        onCompositionStart={handleTitleCompositionStart}
        onCompositionEnd={handleTitleCompositionEnd}
        onInput={(event) => {
          const el = event.currentTarget;
          el.style.height = "auto";
          el.style.height = `${el.scrollHeight}px`;
        }}
        enterKeyHint={editable && isMobile && effectiveViewMode !== "preview" ? "next" : undefined}
        onKeyDown={handleTitleKeyDown}
        spellCheck={false}
        readOnly={!editable}
        className={cn(
          "block w-full resize-none overflow-hidden break-words bg-transparent p-0 outline-none text-lg leading-7 md:text-xl font-semibold text-tx-primary placeholder:text-tx-tertiary/60",
          !editable && "cursor-default",
        )}
      />
      {!isGuest && (
        <div className={cn("mt-1", compactMobileEditing && "hidden focus-within:block")}>
          <TagInput
            noteId={note.id}
            noteTags={noteTags}
            onTagsChange={onTagsChange}
            mobileCompact
          />
        </div>
      )}
    </div>
  );

  return (
    <div
      data-selection-toolbar-host=""
      data-markdown-mobile-editing-compact={compactMobileEditing ? "true" : "false"}
      data-markdown-effective-view={effectiveViewMode}
      className="relative flex flex-col h-full overflow-hidden"
    >
      {encryptedRegion && <EncryptedBlockDialog source={encryptedRegion.source} initialContent={encryptedRegion.initialContent} onCommit={encryptedRegion.commit} onRemoveEncryption={encryptedRegion.removeEncryption} onClose={() => setEncryptedRegion(null)} />}
      {noteLinkMenu.open && (
        <NoteLinkMenu
          position={noteLinkMenu.position}
          query={noteLinkMenu.query}
          notebookId={note.notebookId}
          initialEmbed={noteLinkMenu.embed}
          onSelect={handleNoteLinkSelect}
          onClose={() => setNoteLinkMenu((previous) => ({ ...previous, open: false }))}
        />
      )}
      {/* Status bar (char/word count, aligned with TiptapEditor) */}
      {editable && (
        <>
          <div
            data-markdown-mobile-toolbar="compact"
            className="sticky top-0 z-20 flex min-w-0 items-center gap-0.5 border-b border-app-border bg-app-surface/95 px-1 py-1 backdrop-blur md:hidden"
            style={compactMobileEditing ? { paddingTop: "calc(var(--safe-area-top) + 4px)" } : undefined}
          >
            <MobileEditorToolbarSlot location="leading" />
            <div
              data-mobile-editor-format-strip=""
              className="hide-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto touch-pan-x pl-1 pr-8 [&>button]:shrink-0 [&>button]:p-1"
            >
              <ToolbarButton onClick={() => withView((view) => undo(view))} title={tr("tiptap.undo") || "撤销"}>
                <Undo size={16} />
              </ToolbarButton>
              <ToolbarButton onClick={() => withView((view) => redo(view))} title={tr("tiptap.redo") || "重做"}>
                <Redo size={16} />
              </ToolbarButton>
              <ToolbarDivider />
              <ToolbarButton onClick={() => withView((view) => toggleHeading(view, 1))} title={tr("tiptap.heading1") || "一级标题"}>
                <Heading1 size={16} />
              </ToolbarButton>
              {!mobileLiteActive && (
                <ToolbarButton onClick={() => withView((view) => toggleHeading(view, 2))} title={tr("tiptap.heading2") || "二级标题"}>
                  <Heading2 size={16} />
                </ToolbarButton>
              )}
              <ToolbarButton onClick={() => withView((view) => toggleWrap(view, "**"))} title={tr("tiptap.bold") || "加粗"}>
                <Bold size={16} />
              </ToolbarButton>
              <ToolbarButton onClick={() => withView((view) => toggleBulletList(view))} title={tr("tiptap.bulletList") || "无序列表"}>
                <List size={16} />
              </ToolbarButton>
              <ToolbarButton editorMedia="image" onClick={triggerImagePicker} title={tr("tiptap.insertImage") || "插入图片"}>
                <ImagePlus size={16} />
              </ToolbarButton>
              {!mobileLiteActive && (
                <ToolbarButton editorMedia="video" onClick={triggerVideoPicker} title={tr("tiptap.uploadLocalVideo") || "插入本地视频"}>
                  <Film size={16} />
                </ToolbarButton>
              )}
            </div>
            <MobileEditorToolbarSlot location="trailing" />
            <ToolbarButton className="shrink-0" onClick={() => setMobileToolbarExpanded((value) => !value)} title={tr("common.more") || "更多"}>
              <ChevronDown size={16} className={cn("transition-transform", mobileToolbarExpanded && "rotate-180")} />
            </ToolbarButton>
          </div>
          <CollapsibleEditorToolbar>
          <div
            data-markdown-mobile-toolbar="expanded"
            className={cn(
              "z-30 items-center gap-0.5 overflow-x-auto border-b border-app-border bg-app-elevated px-3 py-2 hide-scrollbar touch-pan-x transition-colors md:flex md:flex-wrap md:bg-app-surface/95 md:px-4 md:pr-12 md:backdrop-blur md:supports-[backdrop-filter]:bg-app-surface/70",
              mobileToolbarExpanded
                ? "flex max-md:max-h-[38vh] max-md:flex-wrap max-md:overflow-y-auto max-md:shadow-xl"
                : "hidden md:flex",
            )}
          >
          <ToolbarButton
            className="max-md:hidden"
            onClick={() => withView((v) => undo(v))}
            title={tr("tiptap.undo") || "����"}
          >
            <Undo size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            className="max-md:hidden"
            onClick={() => withView((v) => redo(v))}
            title={tr("tiptap.redo") || "重做"}
          >
            <Redo size={iconSize} />
          </ToolbarButton>
          <span className="hidden md:inline-flex">
            <ToolbarButton
              onClick={openMarkdownSearch}
              title={tr("editorExtra.findReplace")}
            >
              <Search size={iconSize} />
            </ToolbarButton>
          </span>

          {/* MARKDOWN-MOBILE-PREVIEW-01: 预览入口前置，避免被横向工具栏遮挡。 */}
          <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-app-border sm:hidden">
            <button
              type="button"
              onClick={() => setMarkdownViewMode("source")}
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded-[5px] transition-colors",
                viewMode === "source"
                  ? "bg-accent-primary/10 text-accent-primary"
                  : "text-tx-tertiary active:bg-app-hover",
              )}
              title={tr("markdown.view.source") || "源码"}
              aria-label={tr("markdown.view.source") || "源码"}
              aria-pressed={viewMode === "source"}
            >
              <FileCode size={14} />
            </button>
            <button
              type="button"
              onClick={() => setMarkdownViewMode("preview")}
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded-[5px] transition-colors",
                viewMode === "preview"
                  ? "bg-accent-primary/10 text-accent-primary"
                  : "text-tx-tertiary active:bg-app-hover",
              )}
              title={tr("markdown.view.preview") || "预览"}
              aria-label={tr("markdown.view.preview") || "预览"}
              aria-pressed={viewMode === "preview"}
            >
              <Eye size={14} />
            </button>
          </div>

          <ToolbarDivider className="max-md:hidden" />

          <ToolbarButton
            className="max-md:hidden"
            onClick={() => withView((v) => toggleHeading(v, 1))}
            title={tr("tiptap.heading1") || "һ������"}
          >
            <Heading1 size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            className={mobileLiteActive ? undefined : "max-md:hidden"}
            onClick={() => withView((v) => toggleHeading(v, 2))}
            title={tr("tiptap.heading2") || "��������"}
          >
            <Heading2 size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleHeading(v, 3))}
            title={tr("tiptap.heading3") || "��������"}
          >
            <Heading3 size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleHeading(v, 4))}
            title={tr("tiptap.heading4") || "�ļ�����"}
          >
            <Heading4 size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleHeading(v, 5))}
            title={tr("tiptap.heading5") || "�������"}
          >
            <Heading5 size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleHeading(v, 6))}
            title={tr("tiptap.heading6") || "�������"}
          >
            <Heading6 size={iconSize} />
          </ToolbarButton>

          <ToolbarDivider />

          <ToolbarButton
            className="max-md:hidden"
            onClick={() => withView((v) => toggleWrap(v, "**"))}
            title={tr("tiptap.bold") || "�Ӵ�"}
          >
            <Bold size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleWrap(v, "*"))}
            title={tr("tiptap.italic") || "б��"}
          >
            <Italic size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleWrap(v, "~~"))}
            title={tr("tiptap.strikethrough") || "ɾ����"}
          >
            <Strikethrough size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleInlineCode(v))}
            title={tr("tiptap.inlineCode") || "���ڴ���"}
          >
            <CodeIcon size={iconSize} />
          </ToolbarButton>

          <ToolbarDivider />

          <ToolbarButton
            className="max-md:hidden"
            onClick={() => withView((v) => toggleBulletList(v))}
            title={tr("tiptap.bulletList") || "�����б�"}
          >
            <List size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleOrderedList(v))}
            title={tr("tiptap.orderedList") || "�����б�"}
          >
            <ListOrdered size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleTaskList(v))}
            title={tr("tiptap.taskList") || "�����б�"}
          >
            <CheckSquare size={iconSize} />
          </ToolbarButton>

          <ToolbarDivider />

          <ToolbarButton
            onClick={() => withView((v) => toggleBlockquote(v))}
            title={tr("tiptap.blockquote") || "����"}
          >
            <Quote size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleCodeBlock(v))}
            title={tr("tiptap.codeBlock") || "�����"}
          >
            <FileCode size={iconSize} />
          </ToolbarButton>
          {!isGuest && !note.isTrashed && (
            <ToolbarButton onClick={openEncryptedRegion} title={tr("encryptedBlock.insertTooltip")}>
              <FileLock2 size={iconSize} />
            </ToolbarButton>
          )}
          <ToolbarButton
            onClick={() => withView((v) => insertHorizontalRule(v))}
            title={tr("tiptap.horizontalRule") || "�ָ���"}
          >
            <Minus size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => insertLink(v))}
            title={tr("tiptap.insertLink") || "��������"}
          >
            <LinkIcon size={iconSize} />
          </ToolbarButton>
          <ToolbarButton editorMedia="image" onClick={triggerImagePicker} title={tr("tiptap.insertImage") || "����ͼƬ"}>
            <ImagePlus size={iconSize} />
          </ToolbarButton>
          <ToolbarButton editorMedia="video" onClick={triggerVideoPicker} title={tr("tiptap.uploadLocalVideo") || "插入本地视频"}>
            <Film size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={triggerAttachmentPicker}
            title={tr("tiptap.uploadAndInsertAttachment", { defaultValue: "上传新附件" })}
          >
            <Paperclip size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={openVoiceRecorder}
            disabled={!editable || isGuest || !!note.isTrashed}
            title={tr("voice.record")}
          >
            <Mic size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={openAttachmentLibrary}
            title={tr("tiptap.insertExistingAttachment", { defaultValue: "从文件管理插入" })}
          >
            <FolderSearch size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => insertTable(v))}
            title={tr("tiptap.insertTable") || "�������"}
          >
            <Table2 size={iconSize} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => window.dispatchEvent(new CustomEvent("nowen:open-mindmap-insert"))}
            title={tr("tiptap.insertMindMap")}
          >
            <BrainCircuit size={iconSize} />
          </ToolbarButton>

          {!isGuest && <ToolbarDivider />}
          {!isGuest && (
            <>
              <ToolbarButton
                onClick={openTaskCapture}
                title={tr("tasks.quickCaptureToInbox", { defaultValue: "快速捕获到收集箱" })}
              >
                <ClipboardPlus size={iconSize} className="text-blue-500" />
              </ToolbarButton>
              {editorActions.menu("editor.toolbar.actions", { iconSize })}
            </>
          )}

          {/* MARKDOWN-PREVIEW-MODE-01: 视图模式切换 */}
          <div className="ml-auto hidden items-center gap-0.5 overflow-hidden rounded-md border border-app-border sm:flex">
            <button
              type="button"
              onClick={() => setMarkdownViewMode("source")}
              className={cn(
                "max-md:hidden flex items-center gap-1 px-2 py-1 text-[11px] font-medium transition-colors",
                viewMode === "source"
                  ? "bg-accent-primary/10 text-accent-primary"
                  : "text-tx-tertiary hover:text-tx-secondary hover:bg-app-hover"
              )}
              title={tr("markdown.view.source") || "源码"}
            >
              <FileCode size={12} />
              <span className="hidden sm:inline">{tr("markdown.view.source") || "源码"}</span>
            </button>
            <button
              type="button"
              onClick={() => setMarkdownViewMode("preview")}
              className={cn(
                "max-md:hidden flex items-center gap-1 px-2 py-1 text-[11px] font-medium transition-colors",
                viewMode === "preview"
                  ? "bg-accent-primary/10 text-accent-primary"
                  : "text-tx-tertiary hover:text-tx-secondary hover:bg-app-hover"
              )}
              title={tr("markdown.view.preview") || "预览"}
            >
              <Eye size={12} />
              <span className="hidden sm:inline">{tr("markdown.view.preview") || "预览"}</span>
            </button>
            <button
              type="button"
              onClick={() => setMarkdownViewMode("split")}
              className={cn(
                "flex items-center gap-1 px-2 py-1 text-[11px] font-medium transition-colors",
                viewMode === "split"
                  ? "bg-accent-primary/10 text-accent-primary"
                  : "text-tx-tertiary hover:text-tx-secondary hover:bg-app-hover"
              )}
              title={tr("markdown.view.split") || "分屏"}
            >
              <Columns2 size={12} />
              <span className="hidden sm:inline">{tr("markdown.view.split") || "分屏"}</span>
            </button>
          </div>
          </div>
          </CollapsibleEditorToolbar>
        </>
      )}

      {/* 分屏模式下标题固定于双栏顶部；非分屏（含移动端阅读/编辑）标题纳入滚动区随正文自然滚动 */}
      {effectiveViewMode === "split" && titleBlock}

      {/* editor content area - source/preview/split */}
      <div
        data-markdown-scroll-container={effectiveViewMode !== "split" ? "true" : undefined}
        className={cn(
          "flex-1 min-h-0",
          effectiveViewMode === "split" ? "flex overflow-hidden" : "flex flex-col overflow-auto",
        )}
        ref={splitContainerRef}
        style={{ marginBottom: "var(--editor-keyboard-inset, 0px)" }}
      >
        {effectiveViewMode !== "split" && titleBlock}
        {/* CodeMirror host - always mounted in the same tree slot, hidden in preview mode */}
        <div
          ref={sourcePaneRef}
          className={cn(
            "relative",
            effectiveViewMode === "split"
              ? "min-h-0 overflow-auto px-4 md:px-8 shrink-0"
              : "flex-1 min-h-0 px-4 md:px-8",
            effectiveViewMode === "preview" && "hidden",
          )}
          style={effectiveViewMode === "split" ? { width: `${sourcePaneWidthPercent}%` } : undefined}
        >
          <div ref={hostRef} className="nowen-md-editor h-full" style={{ minHeight: "100%" }} />
          <MarkdownLineInsertHandle
            viewRef={viewRef}
            containerRef={sourcePaneRef}
            enabled={editable && !isMobile && effectiveViewMode !== "preview" && editorExperiencePrefs.showBlockHandle}
            suppressed={slashState.active || noteLinkMenu.open}
          />
        </div>
        {/* Split divider */}
        {effectiveViewMode === "split" && (
          <button
            type="button"
            role="separator"
            aria-orientation="vertical"
            aria-valuemin={25}
            aria-valuemax={75}
            aria-valuenow={Math.round(sourcePaneWidthPercent)}
            onPointerDown={handleSplitResizerPointerDown}
            className="group relative flex w-3 shrink-0 cursor-col-resize touch-none items-center justify-center bg-app-hover/70 transition-colors hover:bg-accent-primary/10 active:bg-accent-primary/15"
            title={tr("markdown.view.resizeSplit") || "拖拽调整分屏宽度"}
          >
            <span className="h-full w-px bg-app-border transition-colors group-hover:bg-accent-primary/80" />
            <span className="absolute left-1/2 top-1/2 h-10 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-app-border bg-app-surface shadow-sm transition-colors group-hover:border-accent-primary/70 group-hover:bg-accent-primary/10" />
          </button>
        )}
        {/* Preview area — 非分屏模式与标题共用外层滚动容器，避免移动端标题固定 */}
        {(effectiveViewMode === "preview" || effectiveViewMode === "split") && (
          <div
            className={cn(
              "animate-nowen-fade-in",
              effectiveViewMode === "split"
                ? "min-h-0 overflow-auto px-4 md:px-8 shrink-0"
                : "flex-1 px-4 md:px-8 pb-12",
            )}
            style={effectiveViewMode === "split" ? { width: `${100 - sourcePaneWidthPercent}%` } : undefined}
          >
            <MarkdownPreview
              markdown={previewMarkdown}
              noteId={isGuest ? undefined : note.id}
              className={effectiveViewMode === "split" ? "h-full" : "overflow-visible"}
              compact={effectiveViewMode === "split"}
              containerRef={previewRootRef}
              onTaskCheckboxChange={editable ? handlePreviewTaskCheckboxChange : undefined}
              onFormatCodeBlock={editable ? handlePreviewCodeBlockFormat : undefined}
              onEditEncryptedBlock={editable && !isGuest && !note.isTrashed ? handlePreviewEncryptedBlockEdit : undefined}
              onInsertVoiceTranscript={editable && !isGuest && !note.isTrashed ? insertVoiceTranscript : undefined}
            />
          </div>
        )}
      </div>

      <div
        data-markdown-mobile-status=""
        className={cn(
          "px-4 md:px-8 py-1.5 border-t border-app-border/60 text-[11px] text-tx-tertiary items-center gap-3 select-none",
          compactMobileEditing || (!editable && isMobile) ? "hidden" : "flex",
        )}
      >
        <span>{wordStats.chars}{tr('tiptap.chars')}</span>
        <span className="opacity-60">·</span>
        <span>{wordStats.words}{tr('tiptap.words')}</span>
        <span className="ml-auto opacity-60">Markdown</span>
      </div>

      {/* б�ܲ˵����� */}
      <MarkdownSlashMenu
        state={slashState}
        items={slashItems}
        view={viewRef.current}
        onClose={() => setSlashState(emptySlashState)}
      />
      {!isGuest && <MarkdownPluginContextMenu ref={pluginContextMenuRef} />}

      <AttachmentLibraryPicker
        key={note.id}
        noteId={note.id}
        workspaceId={note.workspaceId}
        open={attachmentLibraryOpen}
        onClose={closeAttachmentLibrary}
        onSelect={insertExistingAttachment}
      />

      {editable && effectiveViewMode !== "preview" && (
        <SelectionToolbar
          selection={bubble}
          position={editorExperiencePrefs.selectionToolbarPosition}
          canPin={!isMobile}
        >
          <ToolbarButton
            onClick={() => void copySelectionText()}
            title={tr('tiptap.copySelectionText')}
          >
            <Copy size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => void selectAllText()}
            title={tr('tiptap.selectAllText')}
          >
            <ArrowUp size={14} />
          </ToolbarButton>
          {!isGuest && !note.isTrashed && <ToolbarButton onClick={openEncryptedRegion} title={tr("encryptedBlock.selectedText")}>{tr("encryptedBlock.encrypt")}</ToolbarButton>}
          {selectedTextAction?.type === "phone" && (
            <ToolbarButton
              onClick={() => {
                if (confirm(tr('tiptap.dialConfirm', { phone: selectedTextAction.value }) || '\u62e8\u6253\u7535\u8bdd\uff1f ' + selectedTextAction.value)) {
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
              onClick={() => window.open(resolveAttachmentAccessUrl(selectedTextAction.href), '_blank', 'noopener')}
              title={selectedTextAction.value}
            >
              <ExternalLink size={14} />
            </ToolbarButton>
          )}
          <ToolbarButton
            onClick={() => withView((v) => toggleWrap(v, "**"))}
            title={tr("tiptap.bold") || "�Ӵ�"}
          >
            <Bold size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleWrap(v, "*"))}
            title={tr("tiptap.italic") || "б��"}
          >
            <Italic size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleWrap(v, "~~"))}
            title={tr("tiptap.strikethrough") || "ɾ����"}
          >
            <Strikethrough size={14} />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => withView((v) => toggleInlineCode(v))}
            title={tr("tiptap.inlineCode") || "���ڴ���"}
          >
            <CodeIcon size={14} />
          </ToolbarButton>
          {!isGuest && (
            <>
              <div className="w-px h-4 bg-app-border mx-0.5" />
              <ToolbarButton
                onClick={openTaskCapture}
                title={tr("tasks.quickCaptureToInbox", { defaultValue: "快速捕获到收集箱" })}
              >
                <ClipboardPlus size={14} className="text-blue-500" />
              </ToolbarButton>
              {!note.isTrashed && (
                <ToolbarButton
                  onClick={handleForwardToDiary}
                  title={tr("tiptap.forwardToDiary", { defaultValue: "转发到说说" })}
                >
                  <MessageSquareQuote size={14} className="text-emerald-500" />
                </ToolbarButton>
              )}
              {aiAvailable && (
                <ToolbarButton
                  onClick={openAIAssistant}
                  title={tr("agent.quickRewrite")}
                >
                  <Sparkles size={14} className="text-violet-500" />
                </ToolbarButton>
              )}
              {editorActions.menu("editor.selection", { iconSize: 14, compact: true })}
            </>
          )}
        </SelectionToolbar>
      )}


      {/* AI д���������ڸ��㣨���Ƿÿ� & δ���� onAIAssistant ����ʱ���ã� */}
      {aiAvailable && !isGuest && aiOpen && (
        <AIWritingAssistant
          selectedText={aiSelectedText}
          fullText={aiFullText}
          onInsert={handleAIInsert}
          onReplace={handleAIReplace}
          onClose={() => setAiOpen(false)}
          position={aiPosition}
        />
      )}
      {editorActions.host}

      {/*
        �ƶ��˸����������������������Ϸ���
      {/* �ƶ��˹�������Ǩ�Ƶ��� Toolbar ֮�󣬲ο��·������Ⱦ�� */}
    </div>
  );
});

// ---------------------------------------------------------------------------
// ������������ֹ Vite HMR ʱ���� view
// ---------------------------------------------------------------------------
// ��ռλ��δ������Ҫ���� import.meta.hot �ص������� viewRef��

// ---------------------------------------------------------------------------
// ���ߣ�����ɶ����ֽڴ�С���� TiptapEditor һ�£��������һ�ݱ������� import��
// ---------------------------------------------------------------------------
function formatBytesMd(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(gb < 10 ? 2 : 1)} GB`;
}

function buildMarkdownAttachmentSnippet(item: FileItem): string {
  return buildExistingAttachmentMarkdownSnippet(item);
}
void StateEffect;
