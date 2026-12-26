import { readAiProvenance } from "@/lib/aiContentProvenance";
import { applyAgentTiptapChanges, sameAgentSnapshot } from "@/lib/agentEdits";
import { applyTiptapCjkTypography } from "@/lib/tiptapCjkTypography";
import RichTextBlockControls from "./RichTextBlockControls";
import RichTextContextMenu, { type RichTextContextMenuState } from "./RichTextContextMenu";
import RichTextToolbarCustomizer from "./RichTextToolbarCustomizer";
import { useEditorExperiencePrefs, type SelectionMenuGroupId, type ToolbarGroupId } from "@/lib/editorExperiencePreferences";
import { useToolbarOverflow } from "./tiptap/useToolbarOverflow";
import { getSlashEditorId } from "./extensions/SlashCommandExtension";
import { HeadingFoldExtension, rememberHeadingFolds, revealFoldedContent, revealFoldedPosition } from "./extensions/HeadingFoldExtension";
import "./dragHandle.css";
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Capacitor } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import { sanitizeForPaste } from "@/lib/sanitizeHtml";
import { useEditor, Editor, EditorContent } from "@tiptap/react";
// 复用的附件详情抽屉（与 FileManager 同一份实现）
import { AttachmentDetailDrawer, ImageEditDialog } from "@/components/lazyDialogs";
import { LoadOnDemand } from "@/components/LoadOnDemand";
import FailedUploads from "@/components/common/FailedUploads";
import { requestHtmlAttachmentConvert } from "@/lib/htmlAttachmentConvertEvents";
import AttachmentLibraryPicker from "@/components/AttachmentLibraryPicker";
import { type Content } from "@tiptap/core";
import { AnimatePresence, motion } from "framer-motion";
import { AttachmentNoteContext } from "@/hooks/useAttachmentImageRenderSource";
import SelectionToolbar from "@/components/SelectionToolbar";
import CollapsibleEditorToolbar, { MobileEditorToolbarSlot } from "./CollapsibleEditorToolbar";
import { EditorImageTransformControls, updateImageAttributesAt } from "./EditorImageTransformBridge";
import FullscreenImageViewer from "@/components/FullscreenImageViewer";
import { TableGridPicker } from "./TableGridPicker";
import {
  installPhaseABrowserObservers,
  installPhaseAEditorTransactionInstrumentation,
  isPhaseAPerfEnabled,
  recordPhaseAPerfEvent,
} from "@/lib/phaseAPerfDiagnostics";
import { publishEditorEditable } from "@/lib/editorEditableStore";
import { EditorRevisionGuard } from "@/lib/editorRevisionGuard";
import { EditorOwnContent } from "@/lib/editorOwnContent";
import { isEquivalentTiptapDocument, isMatchingTiptapSaveAck, type TiptapSaveAckToken } from "@/lib/editorSyncGuards";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { markdownToSimpleHtml } from "@/lib/importService";
import { markdownToHtml as mdToFullHtml, tiptapJsonToMarkdown } from "@/lib/contentFormat";
import { findInternalMarkdownMarkerRanges } from "@/lib/markdownUserContent";
import { shouldEmitTitleUpdate, shouldSkipTitleChange, shouldSyncTitleValue } from "@/lib/titleIme";
import { resolveEditorLifecycleSave } from "@/lib/editorLifecycleSafety";
import { api } from "@/lib/api";
import { listenMediaUploadLifecycle } from "@/lib/mediaUploadLifecycle";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Strikethrough,
  List,
  ListOrdered,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Quote,
  ImagePlus,
  Film,
  Paperclip,
  CheckSquare,
  Minus,
  Undo,
  Redo,
  Code,
  FileCode,
  FileLock2,
  Sparkles,
  X,
  Indent,
  Outdent,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Trash2,
  FileType,
  Check,
  AlertCircle,
  Info,
  ArrowUp,
  Copy,
  Link as LinkIcon,
  ExternalLink,
  Unlink2,
  Workflow,
  Sigma,
  BookOpen,
  Download,
  Phone,
  Palette,
  Eraser,
  Paintbrush,
  ChevronDown,
  Search,
  Upload,
  FolderSearch,
  ClipboardPlus,
  MoreHorizontal,
  MessageSquareQuote,
  Mic,
  LayoutPanelTop,
  BrainCircuit,
  Puzzle,
} from "lucide-react";
import {
  emitEditorEvent,
  hasEditorEventListeners,
  setActiveEditorBridge,
  usePluginSlashCommands,
  type ActiveEditorBridge,
} from "@/lib/editorPluginRegistry";
import { runPluginCallback } from "@/lib/unrestrictedPluginHost";
import { downloadAttachment } from "@/lib/downloadFile";
import { AttachmentOpenWith } from "@/components/AttachmentOpenWith";
import {
  extractAttachmentId,
  requiresVerifiedAttachmentAccess,
  resolveAttachmentAccessUrl,
} from "@/lib/noteAttachmentAccessBridge";
import { cn } from "@/lib/utils";
import { resolveTiptapEditorScrollContainer, resolveTiptapEditorScrollLayout } from "@/lib/tiptapEditorScrollLayout";
import { toast } from "@/lib/toast";
import { formatServerTime } from "@/lib/dateTime";
import { decideAttachmentPrimaryAction, detectAttachmentPreviewKind } from "@/lib/attachmentOpenStrategy";
import { copyText } from "@/lib/clipboard";
import { openTaskQuickCapture } from "@/lib/taskInboxApi";
import { forwardSelectionToDiary } from "@/lib/forwardToDiary";
import { type TextAction } from "@/lib/textActions";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import { type FileDetail } from "@/types";
import TagInput from "@/components/TagInput";
import AIWritingAssistant from "@/components/AIWritingAssistant";
import type { NoteEditorHandle, NoteEditorProps } from "@/components/editors/types";
import { useFlushOnUnmount } from "@/components/editors/useFlushOnUnmount";
import { openDesktopAttachmentWithSystem } from "@/lib/desktopBridge";
import {
  SlashCommandsMenu,
  getDefaultSlashCommands,
  createSlashExtension,
  createSlashEventHandlers,
} from "@/components/SlashCommands";
import { useTiptapEditorActions } from "@/components/editor-actions/tiptapEditorActions";
import { useAIAssistantAnchor, type AIApplyOutcome } from "@/hooks/useAIAssistantAnchor";
import { createTiptapEditorActionAdapter } from "@/lib/editorActions/tiptapAdapter";
import {
  NoteLinkMenu,
  type NoteSearchResult,
  type NoteLinkBlockItem,
  type NoteLinkSelectionOptions,
} from "@/components/NoteLinkExtension";
import { NoteLinkHoverPreview } from "@/components/NoteLinkPreview";
import { detectActiveWikiNoteQuery } from "@/lib/noteLinkSyntax";
import { insertContentPreservingBlockEmbed } from "@/lib/insertContentPreservingBlockEmbed";
import { consumeBlockNavigation, subscribeBlockNavigation } from "@/lib/blockNavigation";
import { nextFootnoteIdentifier } from "@/components/FootnoteExtensions";
import EncryptedBlockDialog from "./EncryptedBlockDialog";
import { ENCRYPTED_BLOCK_LANGUAGE } from "@/lib/encryptedNotes/blockDocument";
import { prepareTiptapSelectionEncryption } from "@/lib/encryptedNotes/tiptapBlockAuthoring";
import { SearchReplacePanel, searchReplacePluginKey } from "@/components/SearchReplacePanel";
import { scrollSearchMatchIntoView } from "@/lib/searchMatchScroll";
import { applyTiptapLineEdits, readTiptapLines, revealTiptapLines, watchTiptapContent } from "@/lib/tiptapLineEdits";
import { consumeSearchLocate, markSearchLocateApplied, subscribeSearchLocate } from "@/lib/searchLocate";
import { serializeProseMirrorPlainText } from "@/lib/proseMirrorPlainText";
import { createTiptapAnalysisController, type TiptapAnalysisController } from "@/lib/tiptapAnalysisClient";
import type { TiptapAnalysisResult, TiptapJsonNode } from "@/lib/tiptapAnalysis";
import { normalizeAdjacentLists, toggleBulletListSmart, toggleOrderedListSmart } from "@/lib/tiptapEditorCommands";
import { mapAsyncInsertAnchors, type AsyncInsertAnchor } from "@/lib/asyncEditorInsert";
import { clearOutlineScrollReserve, scrollOutlineTargetIntoView } from "@/lib/outlineScroll";
import { useTranslation } from "react-i18next";
import { isImeKeyEvent } from "@/lib/ime";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import { useMobileLiteMode } from "@/hooks/useMobileLiteMode";
import { getActiveListType, type ActiveListType } from "@/lib/activeListType";
import { looksLikeMarkdown } from "./tiptap/pasteHtml";
import { closeTables } from "./tiptap/pasteTable";
import { toggleHeadingSmart } from "./tiptap/headingCommands";
import { createKeyboardExtension } from "./tiptap/keyboardExtension";
import { ToolbarButton, ToolbarDivider } from "./tiptap/ToolbarButton";
import { loadEditorCustomFonts } from "./tiptap/customFonts";
import { FontFamilyPopover } from "./tiptap/FontFamilyPopover";
import { FontSizePopover } from "./tiptap/FontSizePopover";
import { LineHeightPopover } from "./tiptap/LineHeightPopover";
import { ColorPopover } from "./tiptap/ColorPopover";
import {
  extractHeadings,
  getEditorPlainText,
  getEditorPlainTextForSave,
  parseContent,
  serializeEditorContentForPersistence,
} from "./tiptap/editorContent";
import { type WordStatsHandle, WordStatsDisplay } from "./tiptap/WordStatsDisplay";
import { createEditorExtensions } from "./tiptap/editorExtensions";
import type {
  BubblePosition,
  TableBubble,
  LinkBubble,
  TableSheet,
  TableSizeDialog,
} from "./tiptap/bubbleTypes";
import { useSelectionBubbles } from "./tiptap/useSelectionBubbles";
import { useMediaInsertion } from "./tiptap/useMediaInsertion";
import {
  type ImageViewerState,
  resolveEditorImageTargetPosition,
  type ImageEditDialogState,
  useImageActions,
} from "./tiptap/useImageActions";
import { useLinkActions } from "./tiptap/useLinkActions";
import { useDesktopFormatMenu } from "./tiptap/useDesktopFormatMenu";
import { useFormatPainter } from "./tiptap/useFormatPainter";
import { TableControls } from "./tiptap/TableControls";
import { TableContextMenu } from "./tiptap/TableContextMenu";
import { TableEdgeControls } from "./tiptap/TableEdgeControls";
import { VerticalSelectionMenu } from "./tiptap/VerticalSelectionMenu";
import { createDropHandler } from "./tiptap/dropHandler";
import { type NoteLinkMenuState, createPasteHandler } from "./tiptap/pasteHandler";

// 懒加载 docx 内联预览：office 解析器（fflate + 自研 OOXML parser）有几十 KB，
// 而绝大多数会话不会点 docx 附件，所以拆出去按需拉。
const loadDocxAttachmentPreview = () => import("@/office/word/DocxAttachmentPreview");



const IMAGE_SIZE_PRESETS = [
  { key: "25", labelKey: "tiptap.imageSize25", ratio: 0.25 },
  { key: "50", labelKey: "tiptap.imageSize50", ratio: 0.5 },
  { key: "75", labelKey: "tiptap.imageSize75", ratio: 0.75 },
  { key: "100", labelKey: "tiptap.imageSize100", ratio: 1 },
] as const;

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

const TiptapEditor = forwardRef<NoteEditorHandle, TiptapEditorProps>(function TiptapEditor(
  { note, onUpdate, onTagsChange, onHeadingsChange, onEditorReady, onOpenNote, editable = true, isGuest = false, presentationMode = false, windowedSection = false, useParentScrollContainer = false, searchQuery },
  ref,
) {
  const scrollLayout = resolveTiptapEditorScrollLayout(
    useParentScrollContainer,
    !presentationMode,
  );
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const pendingSave = useRef<{ timer: NodeJS.Timeout; run: () => void } | null>(null);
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
  const outlineToolbarRef = useRef<HTMLDivElement | null>(null);
  const toolbarOverflow = useToolbarOverflow(outlineToolbarRef, editorExperience.hiddenToolbarGroups);
  const showToolbarGroup = (group: ToolbarGroupId) => !editorExperience.hiddenToolbarGroups.includes(group) && !toolbarOverflow.isTucked(group);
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
  const [bubble, setBubble] = useState<BubblePosition>({
    open: false, top: 0, left: 0,
  });
  // 图片选中时的统一操作气泡
  const [imageBubble, setImageBubble] = useState<BubblePosition>({
    open: false, top: 0, left: 0,
  });
  const [imageSizeMenuOpen, setImageSizeMenuOpen] = useState(false);
  const [replacingImage, setReplacingImage] = useState(false);
  const [localizingSelectedImage, setLocalizingSelectedImage] = useState(false);
  const [imageEditDialog, setImageEditDialog] = useState<ImageEditDialogState | null>(null);
  // 表格操作栏：桌面端在框选单元格或点击“表格设置”时出现，移动端随光标出现
  // 与文本/图片气泡互斥：选中图片或选中非空文本时不显示表格操作栏
  const [tableBubble, setTableBubble] = useState<TableBubble>({
    open: false,
  });
  // MOBILE-TABLE-EDITING-UX-01: 移动端底部 Sheet 二级菜单
  const [tableSheet, setTableSheet] = useState<TableSheet>(null);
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
  const [resizeDialog, setResizeDialog] = useState<TableSizeDialog>({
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
  const [linkBubble, setLinkBubble] = useState<LinkBubble>({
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
      toast.error(error?.message || t("editorExtra.attachmentDetailFailed"));
    }
  }, [showAttachmentDetail]);

  const openAttachmentPrimaryAction = useCallback(async (attachmentId: string) => {
    setLinkBubble((current) => (current.open ? { ...current, open: false } : current));
    let detail: FileDetail;
    try {
      detail = await api.files.get(attachmentId);
    } catch (error: any) {
      toast.error(error?.message || t("editorExtra.attachmentInfoFailed"));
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
      toast.error(t("editorExtra.systemOpenFallback", { error: error?.message || t("editorExtra.bridgeFailed") }));
      return;
    }
    if (result.ok) {
      toast.success(t("editorExtra.openedDefault"));
      return;
    }

    showAttachmentDetail(detail);
    if (["NOT_DESKTOP", "NOT_FULL_MODE", "STORAGE_NOT_LOCAL"].includes(result.error || "")) return;
    const message = result.error === "ATTACHMENT_FILE_NOT_FOUND"
      ? t("editorExtra.fileMissing")
      : result.error === "PATH_OUTSIDE_ATTACHMENTS_ROOT" || result.error === "INVALID_ATTACHMENT_PATH"
        ? t("editorExtra.pathCheckFailed")
        : result.error === "OPEN_FAILED"
          ? t("editorExtra.systemOpenFailed", { error: result.message || t("editorExtra.checkAssociation") })
          : t("editorExtra.systemOpenUnknown", { error: result.message || result.error || t("editorExtra.unknownError") });
    toast.error(message);
  }, [showAttachmentDetail]);

  // 笔记引用搜索菜单状态（[[ / 【【 / ![[ 触发）
  const [noteLinkMenu, setNoteLinkMenu] = useState<NoteLinkMenuState>({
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
  const outlineScrollRequestRef = useRef(0);
  // 防止 setContent 触发 onUpdate 导致无限循环
  const isSettingContent = useRef(false);
  // 保持最新的 note ref，避免闭包引用过期
  const noteRef = useRef(note);
  noteRef.current = note;
  useEffect(() => listenMediaUploadLifecycle((detail) => {
    if (detail.mediaType !== "video" || detail.noteId !== noteRef.current.id || !detail.result) return;
    if (detail.phase === "success") {
      if (detail.queued) toast.info(t("editorExtra.videoQueued"));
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
    initialEditorContentRef.current = { noteId: note.id, content: parseContent(note.content, note.contentFormat) };
    if (startedAt) {
      recordPhaseAPerfEvent({
        type: "tiptap-parse-content",
        durationMs: performance.now() - startedAt,
        detail: { noteId: note.id, contentLength: note.content.length },
      });
    }
  }
  const initialEditorContent = initialEditorContentRef.current.content;

  // useEditor 只在挂载时创建一次实例，DOM 事件回调会固化首次渲染的 props；
  // 用 ref 跟踪访客态，保证公开页/访客编辑态始终走无登录态的附件访问分支。
  const isGuestRef = useRef(isGuest);
  isGuestRef.current = isGuest;
  // 没传上去的文件留在正文下方重传；访客和按章节加载的长文没有这个列表，只提示原因。
  const keepsFailedUploads = !isGuest && scrollLayout.ownsViewportOverlay;
  const keepsFailedUploadsRef = useRef(keepsFailedUploads);
  keepsFailedUploadsRef.current = keepsFailedUploads;

  const downloadGuestAttachment = useCallback((attachmentId: string, filename: string) => {
    // 公开分享/发布页没有登录态，不能调用需要 JWT 的 /api/files/:id。
    // 用附件访问桥把持久路径换成服务端按分享范围签发的地址后直接下载。
    const signedUrl = resolveAttachmentAccessUrl(`/api/attachments/${attachmentId}`);
    if (requiresVerifiedAttachmentAccess(signedUrl)) {
      toast.error(t("tiptap.attachmentLinkExpired"));
      return;
    }
    void downloadAttachment(signedUrl, filename.trim()).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      toast.error(message || t("tiptap.attachmentDownloadFailed"));
    });
  }, [t]);

  const editor: Editor | null = useEditor({
    // ReactNodeViewRenderer creates React roots for images, code blocks and other rich nodes.
    // Creating the ProseMirror view during React render can trigger Tiptap's flushSync
    // warning. Initialize it after mount; EditorContent and all editor effects tolerate
    // the initial null editor, while note text/loading stays independent of this work.
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    extensions: [
      ...createEditorExtensions(keyboardExtension.current, slashExtension.current, t),
      // 分窗时一章会拆到几个编辑器里，折叠只能收起其中一段，因此不提供。
      ...(useParentScrollContainer ? [] : [HeadingFoldExtension]),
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
            if (isGuestRef.current) {
              const label = anchor.textContent || "";
              const filenameMatch = label.match(/📎\s*(.+?)\s*\([^)]*\)\s*$/);
              const filename = anchor.getAttribute("download")
                || (filenameMatch ? filenameMatch[1] : label.replace(/^📎\s*/, ""));
              downloadGuestAttachment(attachmentId, filename);
              return true;
            }
            void openAttachmentPrimaryAction(attachmentId);
            return true;
          }
          if (/^(mailto:|tel:|sms:)/i.test(href)) {
            event.preventDefault();
            const plain = href.replace(/^(mailto:|tel:|sms:)/i, "").split("?")[0];
            const label = /^mailto:/i.test(href)
              ? t("editorExtra.email")
              : /^tel:/i.test(href)
              ? t("editorExtra.phone")
              : t("editorExtra.number");
            try {
              if (navigator.clipboard && window.isSecureContext) {
                navigator.clipboard.writeText(plain).then(
                  () => toast.success(t("editorExtra.copiedValue", { label, value: plain })),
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

      handlePaste: createPasteHandler({
        noteRef,
        asyncInsertAnchorsRef,
        enqueueMediaInsert,
        showPasteToast,
        t,
        remoteImagePasteModeRef,
        pasteNoteScopeRef,
        keepsFailedUploadsRef,
        setNoteLinkMenu,
        dismissPasteToast,
        getEditor: () => editor,
        showPasteConfirmToast,
      }),
      handleDrop: createDropHandler({
        noteRef,
        mediaPickerAnchorRef,
        asyncInsertAnchorsRef,
        pasteNoteScopeRef,
        keepsFailedUploadsRef,
        showPasteToast,
        dismissPasteToast,
        t,
        enqueueMediaInsert,
      }),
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
        // 组合时间可能超过 500ms，结束时不一定有新事务；安卓键盘停在单词末尾时连结束事件都没有
        // （ProseMirror 等 5 秒后自己结束组合）。所以隔一会儿再看，直到组合结束。
        if (editor.view.composing) {
          pendingSave.current.timer = setTimeout(run, 500);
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
      } catch { showPasteToast("error", t("editorExtra.encryptSelection")); }
      return;
    }
    if (selection.$from.depth !== 1 || selection.$from.parent.type.name !== "paragraph") {
      showPasteToast("error", t("editorExtra.encryptParagraph")); return;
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

  const { formatPainterArmed, formatPainterRef, toggleFormatPainter } = useFormatPainter({
    t,
    editor,
    editable,
    isGuest,
    note,
    setBubble,
    setImageBubble,
    setTableBubble,
    noteRef,
  });

  const flushPendingSave = useCallback(() => {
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
  }, [editor]);
  useFlushOnUnmount(flushPendingSave);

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
  useImperativeHandle(
    ref,
    () => ({
      flushSave: flushPendingSave,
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
        revealFoldedContent(targetEl);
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

      const parsed = parseContent(note.content, note.contentFormat);
      if (!isEquivalentTiptapDocument(editor, parsed)) {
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

  // 恢复这篇笔记在本机的标题折叠。须排在正文同步之后：切换笔记时先换正文，再恢复折叠。
  useEffect(() => (editor ? rememberHeadingFolds(editor, note.id) : undefined), [editor, note.id]);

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
    icon: <Puzzle size={16} />, category: t("editorExtra.plugin"), keywords: command.keywords || [],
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

  const {
    handlePreviewSelectedImage,
    handleReplaceSelectedImage,
    handleEditSelectedImage,
    handleDownloadSelectedImage,
    handleSetSelectedImageSize,
    selectedImageCanLocalize,
    handleLocalizeSelectedImage,
    handleCopySelectedImageSrc,
    handleDeleteSelectedImage,
    handleSaveEditedImage,
    openImageEditorTarget,
    handleViewerDownload,
  } = useImageActions({
    editor,
    setImageViewer,
    note,
    editable,
    t,
    localizingSelectedImage,
    noteRef,
    setLocalizingSelectedImage,
    setReplacingImage,
    setImageBubble,
    setImageEditDialog,
    imageEditDialog,
    setImageSizeMenuOpen,
  });
  useEffect(() => {
    if (editor) {
      // setEditable 默认会触发 onUpdate。打开笔记和切换权限都不应回写旧正文。
      editor.setEditable(editable, false);
      publishEditorEditable(editor);
    }
  }, [editor, editable]);

  const { openLinkEditor, removeLink, openLinkUrl } = useLinkActions({ editor, t });

  useSelectionBubbles({
    editor,
    isMobile,
    setBubble,
    setImageBubble,
    setLinkBubble,
    setTableBubble,
    formatPainterRef,
    setSelectedTextAction,
    linkHoverCloseTimer,
  });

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

  useDesktopFormatMenu(editor, editable);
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

  const {
    uploadSpotAtCursor,
    handleImageUpload,
    handleVideoUpload,
    handleImageUrlInsert,
    handleVideoUrlInsert,
    handleAttachmentUpload,
    openVoiceRecorder,
    openAttachmentLibrary,
    insertTextBox,
    closeAttachmentLibrary,
    insertExistingAttachment,
  } = useMediaInsertion({
    editor,
    asyncInsertAnchorsRef,
    pasteNoteScopeRef,
    setAttachmentLibraryOpen,
    attachmentLibraryAnchorRef,
    isGuest,
    keepsFailedUploads,
    noteRef,
    mediaPickerAnchorRef,
    note,
    t,
    enqueueMediaInsert,
  });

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
        const slice = closeTables(parser.parseSlice(tempDiv));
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
      const slice = closeTables(parser.parseSlice(tempDiv));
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
        revealFoldedPosition(view, m.from);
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
            className="hide-scrollbar flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto touch-pan-x pl-1 pr-8"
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
                <span className="text-[10px] font-semibold leading-none">{t("editorExtra.indentShort")}</span>
              </ToolbarButton>
            )}
            <ToolbarButton compact onClick={() => toggleBulletListSmart(editor)} isActive={activeListType === "bulletList"} title={t('tiptap.bulletList')}>
              <List size={16} />
            </ToolbarButton>
            <ToolbarButton compact editorMedia="image" onClick={handleImageUpload} title={t('tiptap.insertImage')}>
              <ImagePlus size={16} />
            </ToolbarButton>
            {!mobileLiteActive && (
              <ToolbarButton compact editorMedia="video" onClick={handleVideoUpload} title={t('tiptap.uploadLocalVideo')}>
                <Film size={16} />
              </ToolbarButton>
            )}
          </div>
          <MobileEditorToolbarSlot location="trailing" />
          <ToolbarButton compact onClick={() => setMobileToolbarExpanded((value) => !value)} isActive={mobileToolbarExpanded} expanded={mobileToolbarExpanded} title={t('common.more')}>
            <ChevronDown size={16} className={cn("transition-transform", mobileToolbarExpanded && "rotate-180")} />
          </ToolbarButton>
        </div>
        <CollapsibleEditorToolbar>
        <div
          ref={toolbarOverflow.toolbarRef}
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
            <ToolbarButton className="max-md:hidden" editorMedia="image" onClick={handleImageUpload} title={t('tiptap.insertImage')}>
              <ImagePlus size={iconSize} />
            </ToolbarButton>
            <ToolbarButton onClick={handleImageUrlInsert} title={t('tiptap.insertImageUrl')}>
              <ExternalLink size={iconSize} />
            </ToolbarButton>
            <ToolbarButton editorMedia="link" onClick={handleVideoUrlInsert} title={t('tiptap.insertVideoLink')}>
              <Film size={iconSize} />
            </ToolbarButton>
            <ToolbarButton className={mobileLiteActive ? undefined : "max-md:hidden"} editorMedia="video" onClick={handleVideoUpload} title={t('tiptap.uploadLocalVideo')}>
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
            <span className="text-[10px] font-semibold leading-none">{t("editorExtra.indentShort")}</span>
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
              <span className="text-[10px] font-semibold leading-none">{t("editorExtra.indentShort")}</span>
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
              <span className="text-[10px] font-bold leading-none">{t("editorExtra.addRow")}</span>
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().deleteRow().run()}
              title={t('tiptap.deleteRow')}
            >
              <span className="text-[10px] font-bold leading-none text-red-500">{t("editorExtra.deleteRow")}</span>
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              title={t('tiptap.addColumnAfter')}
            >
              <span className="text-[10px] font-bold leading-none">{t("editorExtra.addColumn")}</span>
            </ToolbarButton>
            <ToolbarButton
              onClick={() => editor.chain().focus().deleteColumn().run()}
              title={t('tiptap.deleteColumn')}
            >
              <span className="text-[10px] font-bold leading-none text-red-500">{t("editorExtra.deleteColumn")}</span>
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
        {toolbarOverflow.canExpand && (
          <ToolbarButton onClick={toolbarOverflow.toggle} expanded={toolbarOverflow.open} title={t("common.more")}>
            <span className="inline-flex items-center gap-0.5 text-xs font-medium">
              {t("common.more")}
              <ChevronDown size={12} className={cn("transition-transform", toolbarOverflow.open && "rotate-180")} />
            </span>
          </ToolbarButton>
        )}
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
          <VerticalSelectionMenu
            bubble={bubble}
            ariaLabel={t("editorExperience.selectionMenuStyleTitle")}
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
          </VerticalSelectionMenu>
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
            onClick={(e) => {
              if (isGuest && linkedAttachmentId) {
                e.preventDefault();
                downloadGuestAttachment(linkedAttachmentId, linkBubble.filename || "");
              }
            }}
            className="text-xs text-app-muted hover:text-accent-primary truncate max-w-[160px] underline-offset-2 hover:underline"
          >
            {linkBubble.href}
          </a>
          <div className="w-px h-4 bg-app-border mx-0.5" />
          {/* 附件链接提供明确的详情与下载次级操作；普通 http(s) 链接
             保留"打开链接"在新标签页打开。 */}
          {linkedAttachmentId ? (
            <>
              {!isGuest && (
                <>
                  <ToolbarButton
                    onClick={() => void loadAndShowAttachmentDetail(linkedAttachmentId)}
                    title={t("tiptap.viewAttachmentDetails", { defaultValue: "查看附件详情" })}
                  >
                    <Info size={14} />
                  </ToolbarButton>
                  <AttachmentOpenWith id={linkedAttachmentId} />
                </>
              )}
              <ToolbarButton
                onClick={() => {
                  if (isGuest) {
                    downloadGuestAttachment(linkedAttachmentId, linkBubble.filename || "");
                    return;
                  }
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

      <TableControls
        editor={editor}
        editable={editable}
        tableBubble={tableBubble}
        isMobile={isMobile}
        t={t}
        setTableSheet={setTableSheet}
        tableSheet={tableSheet}
        setResizeDialog={setResizeDialog}
        setTableBubble={setTableBubble}
        resizeDialog={resizeDialog}
      />
      {/* 窗口化章节共用父滚动区，键盘空间只在父容器预留一次。 */}
      <div
        ref={setScrollContainerRef}
        data-note-reading-scroll="richtext"
        className={cn(scrollLayout.content, "pb-12")}
        style={{
          paddingBottom: "calc(3rem + var(--outline-scroll-reserve, 0px))",
          marginBottom: useParentScrollContainer ? undefined : "var(--editor-keyboard-inset, 0px)",
        }}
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
              enterKeyHint={editable && isMobile ? "next" : undefined}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || isImeKeyEvent(event.nativeEvent, isTitleComposingRef.current)) return;
                event.preventDefault();
                if (editable && !event.repeat) editor.commands.focus();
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
          <TableEdgeControls
            editor={editor}
            editable={editable}
            isMobile={isMobile}
            t={t}
            onOpenSettings={() => setTableBubble((current) => ({ open: !current.open }))}
          />
          <AttachmentNoteContext.Provider value={isGuest ? null : note.id}>
            <EditorContent editor={editor} />
          </AttachmentNoteContext.Provider>
          <TableContextMenu
            editor={editor}
            enabled={editable && !isMobile && editorExperience.enableEditorContextMenu}
            t={t}
            onOpenTextMenu={(position) => setContextMenu({ open: true, ...position })}
          />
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

      {editable && keepsFailedUploads && <FailedUploads noteId={note.id} spotAtCursor={uploadSpotAtCursor} />}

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
                  <LoadOnDemand
                    id="docx-preview"
                    name={t("note.format.word")}
                    loadingLabel={t("editorExtra.previewLoading")}
                    load={loadDocxAttachmentPreview}
                    url={detail.url}
                    filename={detail.filename}
                    heightClass={expanded ? "min-h-[80vh]" : "min-h-[600px]"}
                    onReplace={async (file: File) => {
                      // 上传新 .docx 覆盖旧附件 + 更新笔记 content 指向新 url。
                      const oldId = detail.id;
                      const noteId = noteRef.current?.id || "";
                      if (!noteId) {
                        toast.error(t("editorExtra.noteUnknown"));
                        return;
                      }
                      try {
                        const { replaceWordAttachment } = await import("@/lib/wordNoteService");
                        const res = await replaceWordAttachment({ noteId, oldAttachmentId: oldId, file });
                        toast.success(t("editorExtra.versionUploaded"));
                        // 关掉预览：旧 id 已失效，再渲染会报错。
                        setAttachmentPreview(null);
                        // 触发笔记内容刷新：让外层 EditorPane 拉一次最新 note。
                        try {
                          window.dispatchEvent(new CustomEvent("nowen:note-updated", { detail: { noteId: res.note.id } }));
                        } catch { /* ignore */ }
                      } catch (err: any) {
                        console.error("Replace docx failed:", err);
                        toast.error(err?.message || t("editorExtra.versionUploadFailed"));
                      }
                    }}
                  />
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
            style={{ bottom: "calc(1rem + var(--editor-keyboard-inset, 0px))" }}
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
