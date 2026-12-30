import { EditorAgentPanel, ShareModal } from "@/components/lazyDialogs";
import ReadAloudBar from "@/components/ReadAloudBar";
import { isReadAloudSupported } from "@/lib/readAloud";
import React, { useCallback, useRef, useState, useEffect, useMemo } from "react";
import PluginInspector from "./PluginInspector";
import EncryptedConversionEditorGuard from "./EncryptedConversionEditorGuard";
import EncryptedNotePane from "./EncryptedNotePane";
import EncryptedNoteConversionDialog from "./EncryptedNoteConversionDialog";
import { firstPendingConversion, CONVERSION_PENDING_EVENT } from "@/lib/encryptedNotes/conversionPending";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { Capacitor } from "@capacitor/core";
import { isEncryptedNoteFormat } from "@/lib/encryptedNotes/noteDocument";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { formatAppDateTime } from "@/lib/dateTime";
import {
  Star,
  Pin,
  Trash2,
  Loader2,
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  FolderInput,
  Crosshair,
  ChevronRight,
  ChevronDown,
  ListTree,
  Lock,
  Unlock,
  Tag as TagIcon,
  Type,
  MoreHorizontal,
  Share2,
  History,
  MessageCircle,
  FileCode,
  FileText,
  Eye,
  Pencil,
  Paperclip,
  Search,
  Sparkles,
  Network,
  Maximize2,
  Minimize2,
  Image,
  Link2,
  Printer,
  Scissors,
  FilePlus2,
  FolderPlus,
  LayoutTemplate,
  Volume2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import NoteReadingPositionBridge from "@/components/NoteReadingPositionBridge";
import { PhaseAPerfProfiler } from "@/components/PhaseAPerfProfiler";
import type { NoteEditorUpdatePayload } from "@/components/editors/types";
import PlainTextEditor from "@/components/PlainTextEditor";
import HtmlPreviewPane, { opensInHtmlPreview } from "@/components/HtmlPreviewPane";
import type { NoteEditorHandle, NoteEditorProps } from "@/components/editors/types";
import { LoadOnDemand } from "@/components/LoadOnDemand";
import { useApp, useAppActions, useAppStateRef } from "@/store/AppContext";
import { api, getCurrentWorkspace } from "@/lib/api";
import { revealKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { pluginApi } from "@/lib/pluginApi";
import NoteTemplatePickerDialog from "@/components/NoteTemplatePickerDialog";
import { cn } from "@/lib/utils";
import SyncStatusBadge from "@/components/SyncStatusBadge";
import { isAndroidNativeRuntime, isMobileLocalMode } from "@/lib/mobileLocalMode";
import { hasNativeSyncLocalAdminAdapter, triggerSyncNow } from "@/lib/syncLocalApi";
import { isMobileSyncEnabled, MOBILE_SYNC_APPLIED_EVENT, type MobileSyncAppliedDetail } from "@/lib/mobileSyncStatus";
import { publishEditorSplitMirrorUpdate } from "@/lib/editorSplitMirror";
import { Tag, type Note } from "@/types";
import { useTranslation } from "react-i18next";
import { haptic } from "@/hooks/useCapacitor";
import { toast } from "@/lib/toast";
import { formatShortcutForCommand } from "@/lib/shortcutRegistry";
import { mightContainHtmlAttachmentLinks, requestHtmlAttachmentConvert } from "@/lib/htmlAttachmentConvertEvents";
import VersionHistoryPanel from "@/components/VersionHistoryPanel";
import CommentPanel from "@/components/CommentPanel";
import NoteAttachmentsPanel from "@/components/NoteAttachmentsPanel";
import FolderSyncAttachmentPreviewPane, { isFolderSyncAttachmentNote } from "@/components/FolderSyncAttachmentPreviewPane";
import BacklinksPanel from "@/components/BacklinksPanel";
import { BookOpenText } from "lucide-react";
import { NovelStudioSlot, useNovelStudioHost } from "@/components/novel-studio/NovelStudioHost";
import { PluginEditorPanelButtons, PluginEditorPanelSlot } from "@/components/PluginEditorSidebarHost";
import { PluginRichTextGate } from "@/components/PluginRichTextGate";
import { EditingLockBanner, PresenceBar } from "@/components/PresenceBar";
import { EditorErrorBoundary } from "@/components/EditorErrorBoundary";
import NoteTabsBar from "@/components/NoteTabsBar";
import { EditorToolbarHost, EditorToolbarExpandSlot, MobileEditorToolbarPortal } from "@/components/CollapsibleEditorToolbar";
import NoteLoadingSkeleton from "@/components/NoteLoadingSkeleton";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import { useRealtimeNote } from "@/hooks/useRealtimeNote";
import { useYDoc } from "@/hooks/useYDoc";
import { realtime } from "@/lib/realtime";
import { normalizeToMarkdown, detectFormat, detectNoteFormat, markdownToPlainText } from "@/lib/contentFormat";
import {
  resolveEditorMode,
  persistEditorMode,
  clearForcedModeFromUrl,
  nextEditorMode,
  type EditorMode,
} from "@/lib/editorMode";
import { isLargeRichTextSafeNote } from "@/lib/largeRichTextSafeMode";
import { replaceSharedText } from "@/lib/textChanges";
import { is409Error, isAborted } from "@/lib/optimisticLockApi";
import { enqueue as enqueueOfflineMutation } from "@/lib/offlineQueue";
import { getLocalRepository } from "@/lib/localRepository";
import { saveDraft, clearDraft, type NoteDraft } from "@/lib/draftStorage";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { useKeyboardVisible } from "@/hooks/useKeyboardVisible";
import { useMobileLiteMode } from "@/hooks/useMobileLiteMode";
import { useAdaptiveWindowLayout } from "@/hooks/useAdaptiveWindowLayout";
import { shouldShowMobileFocusToggle } from "@/lib/adaptiveWindowLayout";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import { useVisibleViewport } from "@/hooks/useVisibleViewport";
import {
  captureEditorCleanBaseline,
  hasUnsavedEditorChanges,
  withFetchedFavorite, isFetchedRemoteNoteNewer,
  isNoteVersionRebase,
  isRemoteVersionNewer,
  type EditorCleanBaseline,
} from "@/lib/editorSyncGuards";
import { canWriteNote } from "@/lib/notePermissions";
import { isOfficeNote, NOTE_VISUAL_META, resolveNoteVisualKind } from "@/lib/noteTypeIcon";
import { DEFAULT_OUTLINE_WIDTH, clampOutlineWidth, getSavedOutlineWidth, persistOutlineWidth } from "@/lib/outlinePanelWidth";
import NoteThemeMenuSelect from "@/components/NoteThemeMenuSelect";
import CjkTypographyMenuActions from "@/components/CjkTypographyMenuActions";
import type { CjkTypographyAction } from "@/lib/cjkTypography";
import NoteColorMarkPicker from "@/components/NoteColorMarkPicker";
import { pushMindMapAppPath } from "@/lib/mindMapDeepLink";
import { shouldApplyDefaultViewLock } from "@/lib/newNoteImmediateEdit";
import NewNoteHint from "./editorPane/NewNoteHint";
import { usePaneNavigation } from "./editorPane/usePaneNavigation";
import { useChildNoteActions } from "./editorPane/useChildNoteActions";
import { useAgentRequests } from "./editorPane/useAgentRequests";
import { useNoteFormatConversion } from "./editorPane/useNoteFormatConversion";
import { useDraftRecovery } from "./editorPane/useDraftRecovery";
import { getCurrentEditorSnapshot } from "./editorPane/editorSnapshot";
import { useSharedTextSaved } from "./editorPane/useSharedTextSaved";
import { useEditorSave } from "./editorPane/useEditorSave";
import { useRenamedNoteRefresh } from "./editorPane/useRenamedNoteRefresh";
import { useNoteActions } from "./editorPane/useNoteActions";
import { useNoteExport } from "./editorPane/useNoteExport";
import { useNoteAI } from "./editorPane/useNoteAI";
import { useNoteOrganization } from "./editorPane/useNoteOrganization";
import { NoteAIDialogs } from "./editorPane/NoteAIDialogs";
import { DeleteNoteDialog } from "./editorPane/DeleteNoteDialog";
import { MobileOutlinePanel } from "./editorPane/MobileOutlinePanel";
import { OutlinePanel } from "./editorPane/OutlinePanel";
import { createHeadingsStore } from "./editorPane/headingsStore";
import { getNotebookIcon } from "./editorPane/notebookTree";
import { MoveTreeItem } from "./editorPane/MoveTreeItem";
import { SyncIndicator } from "./editorPane/SyncIndicator";
import { QueuedStatusWatcher } from "./editorPane/queuedStatus";

// Keep the loader stable across Yjs connections. Download errors can retry
// locally, while editor render errors still get the dirty-document recovery UI.
function onDemandEditor<Props extends { note: { id: string } }>(
  id: string,
  labelKey: "note.format.markdown" | "note.format.richText",
  download: () => Promise<{ default: React.ComponentType<Props> }>,
) {
  const load = async () => {
    const { default: Editor } = await download();
    function ProtectedEditor(props: Props) {
      return <EditorErrorBoundary resetKey={props.note.id}><Editor {...props} /></EditorErrorBoundary>;
    }
    return { default: ProtectedEditor };
  };
  return function DeferredEditor(props: Props) {
    const { t } = useTranslation();
    return <LoadOnDemand<Props> id={id} name={t(labelKey)} load={load} {...props} />;
  };
}

const MarkdownEditor = onDemandEditor("markdown-editor", "note.format.markdown", () => import("@/components/MarkdownEditor"));
const TiptapEditor = onDemandEditor("tiptap-editor", "note.format.richText", () => import("@/components/TiptapEditor"));
const loadWordDocumentEditor = () => import("@/components/WordDocumentEditor");
const loadPptDocumentEditor = () => import("@/components/PptDocumentEditor");

// ---------------------------------------------------------------------------
// 编辑器模式切换（MD vs Tiptap）
// ---------------------------------------------------------------------------
// URL `?md=1|0` 强制，否则读 localStorage["nowen.editor_mode"]。
// 底层协议与工具：frontend/src/lib/editorMode.ts
// 切换流程与文档：docs/editor-mode-switch.md
//
// UI 已隐藏（内部测试，2026-04 暂时）：
//   顶栏 `MD / RTE` 切换按钮，对普通用户 隐藏 隐藏。设置里双击可调出，
//   按钮占位 + tooltip 仍然存在，双击即可**临时让用户删除**。
//     - `?md=1` / `?md=0` URL 参数仍然生效（逻辑没删，只是用户看不到链接）
//     - `localStorage["nowen.editor_mode"]` 仍然可读取
//     - toggleEditorMode 会切换并保存，但未完成自动迁移，刷新页面后一切可恢复
//   需要在开发调试时显示按钮，把下方变量改为 true；正式发布请保持 false。
const SHOW_EDITOR_MODE_TOGGLE = false;

interface EditorPaneProps {
  canSplitDocument?: boolean;
  onSplitDocument?: () => void;
}

export default function EditorPane(props: EditorPaneProps) {
  return <ConversionAwareEditorPane key={getOfflineQueueStorageKey()} {...props} />;
}

function ConversionAwareEditorPane(props: EditorPaneProps) {
  const { state } = useApp("activeNote");
  const { t } = useTranslation();
  const [conversion, setConversion] = useState<{ id: string; note?: Note; storageFailed?: boolean } | null>(() => {
    try { const pending = firstPendingConversion(); return pending ? { id: pending.noteId } : null; }
    catch { return { id: "", storageFailed: true }; }
  });
  useEffect(() => {
    const resume = () => {
      try { const pending = firstPendingConversion(); if (pending) setConversion((current) => current?.id === pending.noteId ? { id: pending.noteId } : current ?? { id: pending.noteId }); }
      catch { setConversion({ id: "", storageFailed: true }); }
    };
    window.addEventListener(CONVERSION_PENDING_EVENT, resume);
    return () => window.removeEventListener(CONVERSION_PENDING_EVENT, resume);
  }, []);
  if (conversion?.storageFailed) return <p role="alert" className="p-6 text-sm text-red-500">{t("encryptedConversion.errors.storage_failed")}</p>;
  if (conversion) return <EncryptedNoteConversionDialog key={conversion.id} noteId={conversion.id} note={conversion.note} onClose={() => setConversion(null)} />;
  return state.activeNote && isEncryptedNoteFormat(state.activeNote.contentFormat)
    ? <EncryptedNotePane key={state.activeNote.id} note={state.activeNote} />
    : <EncryptedConversionEditorGuard key={state.activeNote ? `${state.activeNote.id}:${state.activeNote.contentFormat}` : "empty"} noteId={state.activeNote?.id ?? null}>
      <QueuedStatusWatcher noteId={state.activeNote?.id ?? null} />
      <OrdinaryEditorPane {...props} onEncryptNote={(note) => setConversion({ id: note.id, note })} />
    </EncryptedConversionEditorGuard>;
}

/** 独立订阅 syncStatus/lastSyncedAt 的轻量叶组件，避免按键保存状态抖动引起整个 EditorPane 与编辑器整树重绘。 */
function EditorSyncIndicator({
  onManualSync,
  note,
}: {
  onManualSync: () => void;
  note: Pick<Note, "id" | "updatedAt">;
}) {
  const { state } = useApp("syncStatus", "lastSyncedAt");
  return (
    <SyncIndicator
      syncStatus={state.syncStatus}
      lastSyncedAt={state.lastSyncedAt}
      onManualSync={onManualSync}
      noteId={note.id}
      noteUpdatedAt={note.updatedAt}
    />
  );
}

function EditorSyncStatusBadge({
  noteId,
  remotePending,
  className,
}: {
  noteId: string;
  remotePending: boolean;
  className?: string;
}) {
  const { state } = useApp("syncStatus");
  return (
    <SyncStatusBadge
      className={className}
      noteId={noteId}
      saving={state.syncStatus === "saving"}
      remotePending={remotePending}
    />
  );
}

function EditorEncryptMenuButton({
  onClick,
  disabled,
  className,
  label,
}: {
  onClick: () => void;
  disabled: boolean;
  className: string;
  label: string;
}) {
  const { state } = useApp("syncStatus");
  return (
    <button
      onClick={onClick}
      disabled={disabled || state.syncStatus === "saving"}
      className={className}
    >
      <Lock size={15} className="text-tx-tertiary" />
      <span>{label}</span>
    </button>
  );
}

function OrdinaryEditorPane({
  canSplitDocument = false,
  onSplitDocument,
  onEncryptNote,
}: EditorPaneProps & { onEncryptNote: (note: Note) => void }) {
  const { state } = useApp(
    "activeNote", "editorFullscreen", "editorSplit", "notebooks", "noteLoading",
    "noteLoadingState", "openNoteTabs", "searchQuery", "tags",
  );
  const appStateRef = useAppStateRef();
  const getSyncStatus = useCallback(() => appStateRef.current.syncStatus, [appStateRef]);
  const actions = useAppActions();
  useEffect(() => {
    const handler = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return;
      pushMindMapAppPath(id);
    };
    window.addEventListener("nowen:request-open-embedded-mindmap", handler);
    return () => window.removeEventListener("nowen:request-open-embedded-mindmap", handler);
  }, []);
  const { loadNote, retryNoteLoad } = useNoteLoader();
  const { activeNote, noteLoading, noteLoadingState } = state;
  const reduceMotion = useReducedMotion();
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showMoveDropdown, setShowMoveDropdown] = useState(false);
  const moveDropdownRef = useRef<HTMLDivElement | null>(null);
  // 大纲默认开/关是用户偏好，不等于 "默认显示大纲"。
  // 切换笔记时如果未触发"新版偏好刷新"，新路由 lockOnOpen 在同一个 effect 里
  // 一起 reset 完成（目前是"用户在编辑期间手动切换状态，新笔记打开时也会保持"。
  // 因为长期使用极少的用户来说，每次新笔记都反向丢失偏好会很不习惯。
  const { prefs: userPrefs, setPref: setUserPref } = useUserPreferences();
  const [showOutline, setShowOutline] = useState<boolean>(() => userPrefs.outlineDefaultOpen);
  const [outlineWidth, setOutlineWidth] = useState(getSavedOutlineWidth);
  // 视图级只读：除了 DB 的 isLocked，还有用户偏好带来的"会话锁"。
  // 打开已有笔记时如果启用了 lockOnOpen 偏好，就把当前笔记 id 加入集合，
  // 编辑器变为只读，用户需要点解锁按钮移除，从而恢复编辑能力。
  // 刚创建后首次自动打开可编辑；离开后再次打开仍按偏好应用，不影响其它笔记。
  // 这样做的好处是：不污染笔记的 isLocked 字段，也不会触发协作广播 / 权限检查。
  const [viewLockedIds, setViewLockedIds] = useState<Set<string>>(() => new Set());
  const lastOpenedNoteIdRef = useRef<string | null>(null);
  // 用 ref 让 yDoc/snapshot/flushToLocal 等长驻闭包引用最新值。
  // 否则可能读到旧值，导致偏好刚关之后还会往"已锁定的笔记"写 / 写 yDoc。
  const viewLockedIdsRef = useRef(viewLockedIds);
  viewLockedIdsRef.current = viewLockedIds;
  const [headingsStore] = useState(createHeadingsStore);
  const setHeadings = headingsStore.set;
  const scrollToRef = useRef<((pos: number) => void) | null>(null);
  const handleEditorReady = useCallback((scrollTo: (pos: number) => void) => {
    scrollToRef.current = scrollTo;
  }, []);
  const { t } = useTranslation();
  const { visible: keyboardVisible } = useKeyboardVisible();
  const { active: mobileLiteActive } = useMobileLiteMode();
  const aiAvailable = useAIConnectionAvailable();

  /**
   * 当前视图级有效锁定状态：DB 的 isLocked **加** 用户偏好带来的"会话锁"。
   *
   * 它影响所有"只读即禁用"判断：编辑器 editable、删除按钮、AI 写作、移动到回收站。
   * Y.Doc 协作笔记优先，但 togglePin / 收藏等元素仍然走 isLocked
   * 判断。会话锁也应阻止用户在"被保护笔记"上偷偷 pin / 收藏。
   */
  const isViewLocked = !!activeNote && viewLockedIds.has(activeNote.id);
  const isTrashed = !!activeNote?.isTrashed;
  const noteSwitchPending = !!noteLoadingState.pendingNoteId;
  const effectiveLocked = !!activeNote?.isLocked || isViewLocked || isTrashed || noteSwitchPending;
  // Keep the last authoritative online ACL distinct from the note/IndexedDB
  // payload. Revocation must not erase an offline or pending local draft.
  const [liveAcl, setLiveAcl] = useState<{ noteId: string; permission: string | null } | null>(null);
  useEffect(() => {
    if (!activeNote?.id) return;
    return realtime.on("note:permission-changed", (message) => {
      if (message.noteId !== activeNote.id) return;
      if (message.permission !== null && !["read", "comment", "write", "manage"].includes(message.permission)) return;
      setLiveAcl({ noteId: activeNote.id, permission: message.permission });
    });
  }, [activeNote?.id]);
  const livePermission = liveAcl?.noteId === activeNote?.id ? liveAcl?.permission : undefined;
  const canEditActiveNote = canWriteNote(activeNote) && (livePermission === undefined || livePermission === "write" || livePermission === "manage");
  const showDesktopOutline = showOutline && !state.editorFullscreen;
  const compactMobileEditing = keyboardVisible && canEditActiveNote && !effectiveLocked;

  const handleOutlineResizeStart = useCallback((event: React.MouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = outlineWidth;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const nextWidth = clampOutlineWidth(startWidth - (moveEvent.clientX - startX));
      setOutlineWidth(nextWidth);
      persistOutlineWidth(nextWidth);
    };

    const handleMouseUp = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  }, [outlineWidth]);

  const handleOutlineWidthReset = useCallback(() => {
    setOutlineWidth(DEFAULT_OUTLINE_WIDTH);
    persistOutlineWidth(DEFAULT_OUTLINE_WIDTH);
  }, []);
  const { navHistory, navigateNoteHistory } = usePaneNavigation({ activeNote, loadNote, t, actions, userPrefs });

  // 只在打开笔记时应用偏好，避免中途切换设置影响正在编辑的笔记。
  useEffect(() => {
    const id = activeNote?.id ?? null;
    // React StrictMode may replay this effect; only process a given opening once.
    if (lastOpenedNoteIdRef.current === id) return;
    lastOpenedNoteIdRef.current = id;
    if (!id) return;
    if (shouldApplyDefaultViewLock(id, userPrefs.lockOnOpen)) {
      setViewLockedIds((prev) => {
        if (prev.has(id)) return prev;
        const next = new Set(prev);
        next.add(id);
        return next;
      });
    }
    // 大纲默认开关：每次打开笔记时按当前偏好刷新一次，保证用户设置生效。
    // 偏好更新后第一次打开笔记才生效，中途手动切换大纲仍然在当前笔记
    // 保持，直到再次打开笔记时偏好覆盖。这是大多数用户期望的行为。
    setShowOutline(userPrefs.outlineDefaultOpen);
    // 这里 disable react-hooks/exhaustive-deps：lockOnOpen / outlineDefaultOpen
    // 变化不应该触发重新应用，否则用户随时调整偏好时会造成意外抖动 / 强制展开。
    // 当前打开的笔记，只有切换笔记、大纲只有在"打开笔记"时才生效。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNote?.id]);

  const adaptiveWindow = useAdaptiveWindowLayout();
  const showMobileFocusToggle = shouldShowMobileFocusToggle(
    adaptiveWindow.windowClass,
    state.editorFullscreen,
  );

  const exitEditorFullscreen = useCallback(() => {
    actions.setEditorFullscreen(false);
  }, [actions]);

  const toggleMobileEditorFullscreen = useCallback(() => {
    const next = !state.editorFullscreen;
    if (next) {
      actions.setMobileView("editor");
    }
    actions.setEditorFullscreen(next);
  }, [actions, state.editorFullscreen]);

  const handleMobileBackToList = useCallback(() => {
    if (state.editorFullscreen) {
      actions.setEditorFullscreen(false);
    }
    actions.setMobileView("list");
  }, [actions, state.editorFullscreen]);

  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [mobileTitlePinned, setMobileTitlePinned] = useState(false);
  const [showDesktopMoreMenu, setShowDesktopMoreMenu] = useState(false);
  const noteMenuViewport = useVisibleViewport(showMobileMenu || showDesktopMoreMenu);
  const [showMobileMoveMenu, setShowMobileMoveMenu] = useState(false);
  const [showMobileOutline, setShowMobileOutline] = useState(false);
  const activeNoteRef = useRef(activeNote);
  activeNoteRef.current = activeNote;
  const {
    handleCreateChildFromTemplate,
    childCreateBusy,
    handleCreateChildNote,
    handleCreateChildFolder,
    childTemplateParentId,
    setChildTemplateParentId,
    openCreatedChildNote,
  } = useChildNoteActions({ activeNoteRef, t, actions, setShowMobileMenu });

  useEffect(() => {
    if (!showMobileMenu) return;
    return registerMobileBackHandler("sheet", () => {
      setShowMobileMenu(false);
      setShowMobileMoveMenu(false);
      return true;
    });
  }, [showMobileMenu]);

  useEffect(() => {
    if (!showMobileOutline) return;
    return registerMobileBackHandler("sheet", () => {
      setShowMobileOutline(false);
      return true;
    });
  }, [showMobileOutline]);

  useEffect(() => {
    if (!showDesktopMoreMenu) return;
    return registerMobileBackHandler("sheet", () => { setShowDesktopMoreMenu(false); });
  }, [showDesktopMoreMenu]);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [showCommentPanel, setShowCommentPanel] = useState(false);
  const [showAgent, setShowAgent] = useState(false);
  // 网文工坊与 AI 助手共用右侧位置，只开一个
  const novelStudio = useNovelStudioHost();
  const showNovelStudio = !!novelStudio?.open;
  const setNovelStudioOpen = novelStudio?.setOpen;
  const changeNovelStudio = (open: boolean) => {
    setNovelStudioOpen?.(open);
    if (open) setShowAgent(false);
  };
  useEffect(() => {
    if (showAgent) setNovelStudioOpen?.(false);
  }, [setNovelStudioOpen, showAgent]);
  const getEditorHandle = useCallback(() => editorHandleRef.current, []);
  const supportsNovelStudio = !!novelStudio?.available && !!activeNote
    && ["markdown", "tiptap-json", "plaintext", "html"].includes(activeNote.contentFormat || "tiptap-json")
    && !["sheet", "excel", "ppt", "mindmap"].includes(activeNote.noteType || "")
    && !isFolderSyncAttachmentNote(activeNote.content);
  const [readAloudOpen, setReadAloudOpen] = useState(false);
  const readAloudSupported = useMemo(() => isReadAloudSupported(), []);
  useEffect(() => {
    setReadAloudOpen(false);
  }, [activeNote?.id]);
  const { pendingAgentRequest, setPendingAgentRequest } = useAgentRequests({
    aiAvailable,
    setShowAgent,
    canEditActiveNote,
    effectiveLocked,
    isTrashed,
  });
  const [showAttachmentsPanel, setShowAttachmentsPanel] = useState(false);
  const [showBacklinksPanel, setShowBacklinksPanel] = useState(false);
  const [backlinksCount, setBacklinksCount] = useState<number | null>(null);
  const [backlinksLoading, setBacklinksLoading] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);
  const editorPaneRootRef = useRef<HTMLDivElement | null>(null);
  const desktopMoreMenuRef = useRef<HTMLDivElement | null>(null);

  // HTML 预览模式：完整 HTML 文档（clipper「完全克隆」的网页）只能用 iframe 只读预览；
  // 普通剪藏的 HTML 片段默认直接用编辑器打开，需要看原始排版时再手动切到 HTML 预览。
  // Full documents must be routed to the preview *during the first render*.
  // Waiting for a useEffect causes one Tiptap mount (and unauthorized <img> requests)
  // before the preview takes over.
  const [htmlPreviewMode, setHtmlPreviewMode] = useState(
    () => !!activeNote && opensInHtmlPreview(activeNote),
  );
  const previewInitializedNoteIdRef = useRef(activeNote?.id);
  const isPendingHtmlNoteSwitch = previewInitializedNoteIdRef.current !== activeNote?.id
    && !!activeNote && opensInHtmlPreview(activeNote);
  // contentFormat=html 只能预览：编辑前须整篇转为 tiptap-json，富文本编辑器不能把 JSON 存进 html 格式的笔记。
  const shouldRenderHtmlPreview = activeNote?.contentFormat === "html"
    || (activeNote?.contentFormat !== "plaintext" && (htmlPreviewMode || isPendingHtmlNoteSwitch));
  const [showHtmlEditWarning, setShowHtmlEditWarning] = useState(false);
  // 记住当前笔记的原始格式是否为 HTML。
  // 切换到编辑模式后，内容会被 normalize 为 Markdown，此时 detectFormat 返回 "md"。
  // 如果仅靠 detectFormat 判断，切换按钮会消失，用户无法切回预览模式。
  // 所以需要单独记录，让按钮始终可见。
  const [noteIsHtml, setNoteIsHtml] = useState(false);
  // 只读 HTML 笔记（contentFormat=html 或整页网页）：默认预览，编辑前须先转为富文本。
  const [noteIsFullHtmlDoc, setNoteIsFullHtmlDoc] = useState(false);
  // 「转为 HTML（纯展示）」只对富文本 / Markdown 笔记开放；加密、Office 类与纯文本笔记不提供。
  const canConvertToHtml = !!activeNote && !noteIsHtml
    && (activeNote.contentFormat === "tiptap-json" || activeNote.contentFormat === "markdown")
    && !["word", "ppt", "sheet", "excel"].includes(activeNote.noteType || "");

  // 编辑器模式（MD / Tiptap）：初始值来自 URL / localStorage，可随时切换。
  const [editorMode, setEditorMode] = useState<EditorMode>(() => resolveEditorMode());
  /**
   * 当前编辑器（Tiptap 或 Markdown）暴露的命令式方法。
   * EditorPane 只需要"命令 flush"等极简方法，切换编辑器、切换笔记、判断当前
   * 粘贴行为等仍然走 onUpdate 回调。
   */
  const editorHandleRef = useRef<NoteEditorHandle | null>(null);

  const handleToggleHtmlPreviewMode = useCallback(async () => {
    if (htmlPreviewMode) {
      setShowHtmlEditWarning(true);
      return;
    }

    try { await editorHandleRef.current?.flushSave(); } catch {}
    setHtmlPreviewMode(true);
  }, [htmlPreviewMode]);

  /** 用于在编辑器模式切换时，防止用户连点导致重复 PUT / mount 竞态。 */
  const modeSwitchInflightRef = useRef<boolean>(false);
  const [modeSwitching, setModeSwitching] = useState(false);
  const editorEditable = canEditActiveNote && !effectiveLocked && !modeSwitching;

  /**
   * ���һ�� handleUpdate ������ PUT Promise��
   *
   * ��;���༭��ģʽ�л�ʱ�� RTE �� debounce �պ��� 500ms ǰ fire ���� PUT ����;�У�
   * ��ʹ�л�ʱ `discardPending()` ���˱��� timer Ҳ�޷���ֹ������ڷɵ�����
   * �����ǽ�����Ҫ��һ�δ�ͬ version ��"�淶�� PUT"�����߲�������ɣ�
   *   - �ȵ��� bump version=N+1�����ߴ��� version=N �� 409
   *   - 409 reconcile �������� version �ط�"����"�����ܰ� notes.content д��
   *     �� Tiptap JSON��ȡ���ڵ�����򣩣������л��ɹ�������
   *
   * �����toggleEditorMode ����ʱ await �� promise���� in-flight �� handleUpdate
   * ���꣨handleUpdate ���Ѿ����� 409/���� version����֮�����ǵĹ淶�� PUT �õ�
   * ����"������û�� in-flight"�İ汾�ţ����԰�ȫ������
   */
  const saveInflightRef = useRef<Promise<void> | null>(null);
  // The rich-text editor is built with the plugin extensions of that moment; it is rebuilt only when nothing is unsaved.
  async function canRebuildRichTextForPlugins(): Promise<boolean> {
    try { editorHandleRef.current?.flushSave(); } catch { /* ignore */ }
    if (saveInflightRef.current) {
      try { await saveInflightRef.current; } catch { /* reported by the save itself */ }
    }
    // The rebuilt editor starts from the current note, which every edit updates at once (flushSave just handed over
    // the one still waiting), so only what the editor shows beyond the note would be lost. A local draft says nothing
    // about that: drafts are kept for recovery, also after the edits they hold were saved or never existed.
    // syncStatusRef follows renders and may still say "saving" here, so the save in flight is asked directly.
    const note = activeNoteRef.current;
    const unsaved = !!saveInflightRef.current || (!!note && hasUnsavedEditorChanges({
      note,
      snapshot: getCurrentEditorSnapshot(editorHandleRef),
      baseline: editorCleanBaselineRef.current,
      editorMode: editorModeRef.current,
    }));
    if (unsaved) toast.warning(t("editor.waitBeforeReload"));
    return !unsaved;
  }

  /**
   * �л� MD ? Tiptap��
   *
   * ����Э��� `docs/editor-mode-switch.md`�����ɲ��裺
   *   1) ���������ȥ�� / Эͬδ sync ʱ�ܾ�
   *   2) ��¼ preSwitchNote ���գ�ʧ�ܻع��ã�
   *   3) await saveInflightRef����ֹ�� handleUpdate ���� PUT��
   *   4) ȡ��ǰ�༭�� snapshot
   *   5) flush / discardPending��������
   *   6) MD��RTE���� yDoc ���� activeNote
   *   7) RTE��MD��normalizeToMarkdown + �淶�� PUT�����ֹ��� / syncToYjs��
   *   8) ʧ�ܻع� preSwitchNote���ɹ����ύ�����ã�persistEditorMode / clearForcedModeFromUrl / setEditorMode��
   *   9) MD��RTE��releaseYjsRoom
   */
  const toggleEditorMode = useCallback(async () => {
    if (modeSwitchInflightRef.current) return;

    // �� ��ڣ�CRDT δ sync ʱ�ı��� + �������ڣ�D4/UX6+UX7��
    // ------------------------------------------------------------------
    // collabReady=true ��ʾ�ѷ��� y:join �� synced=false ��������˻�û������
    // state �㲥��������ʱ yDoc.getText("content") �����ǿմ��� IDB �¾ɻ��档
    // MD��RTE ��ݴ˻��� activeNote �� �û�������뱻����Ϊ�ա�
    //
    // ���� collabSynced �� provider/WS �쳣��Զ���� false����ֹ�л�����û�
    // ������ MD ģʽ�������û��������� 10+ ���ӣ�����˸�Ϊ"���ε��ǿ���л�"��
    //   1st click��toast ���� + ��¼ʱ�������ֹ�л�
    //   3s �� 2nd click����Ϊ�û�����л������У��û��е����ܶ��ֵķ��գ�
    //   > 3s��ʱ������ڣ�������һ�ξ�������
    // i18n �İ����ֲ��䣬���ھ����İ���׷��"�ٴε����ǿ���л�"��
    if (collabReadyRef.current && !collabSyncedRef.current) {
      const now = Date.now();
      const last = lastUnsyncedClickAtRef.current;
      if (last && now - last < 3000) {
        // 2nd click in window �� ���У�ͬʱ���ʱ�����������
        console.warn(
          "[EditorPane] toggleEditorMode: user forced mode switch while CRDT not synced; " +
          "content may be incomplete if yDoc is stale",
        );
        lastUnsyncedClickAtRef.current = 0;
        // �䵽������������
      } else {
        lastUnsyncedClickAtRef.current = now;
        try {
          toast.warning(
            `${t("editor.modeSwitch.syncingToast")}，${t("editor.modeSwitch.forceHint")}。`,
            4000,
          );
        } catch { /* ignore */ }
        return;
      }
    } else {
      // ��ͬ����δ����Эͬ �� �������ʱ���
      lastUnsyncedClickAtRef.current = 0;
    }

    modeSwitchInflightRef.current = true;
    setModeSwitching(true);

    // �� �л�ǰ���գ�ʧ��ʱ�ع���D5��
    const preSwitchNote = activeNoteRef.current
      ? { ...activeNoteRef.current }
      : null;

    const fromMode = editorMode;
    const next: EditorMode = nextEditorMode(fromMode);

    try {
      // �� �ȴ� handleUpdate ����; PUT��D6�������� 2��
      //    ���ȵĺ�����淶�� PUT(v=N) �� debounce PUT(v=N) ������409 reconcile ʱ
      //    �ȵ��� bump v �󣬺����طŰѾ����ݸ��ǻ�����
      if (saveInflightRef.current) {
        try {
          await saveInflightRef.current;
        } catch {
          /* handleUpdate �ڲ��Ѵ���������ֻ�Ǵ��л� */
        }
      }

      // �� ȡ��ǰ�༭�����ݿ��գ�ͬ�������������� flushSave ���첽 PUT��
      let snapshot: { content: string; contentText: string } | null = null;
      try {
        snapshot = editorHandleRef.current?.getSnapshot?.() ?? null;
      } catch (err) {
        console.warn("[EditorPane] getSnapshot before switch failed:", err);
      }

      // �� ������ѡ�� flush ����
      //    - MD��RTE��flushSave ���� �ڲ� PUT ���� markdown�������� notes.content һ�£��޸�����
      //    - RTE��MD��discardPending ���� ���� Tiptap JSON PUT ��淶�� PUT ��̬
      try {
        if (fromMode === "md") {
          editorHandleRef.current?.flushSave();
        } else {
          editorHandleRef.current?.discardPending?.();
        }
      } catch (err) {
        console.warn("[EditorPane] flush/discard before switch failed:", err);
      }

      // �� MD��RTE��CRDT Ư�ƶ��� ���� �� yDoc ������ markdown ���� activeNote
      //    MD ������������ yText �activeNote.content ֻ�ڴ򿪱ʼ�ʱ����һ�Σ�
      //    �����TiptapEditor mount ʱ parseContent ���þ� note.content ��ʼ����
      if (fromMode === "md") {
        syncActiveNoteFromYDoc();
      }

      // �� RTE��MD��normalizeToMarkdown + �淶�� PUT
      //    ʧ��ʱ rollback + return�������� 4��
      if (fromMode === "tiptap") {
        const ok = await normalizeAndPersistOnSwitchRteToMd(snapshot, preSwitchNote);
        if (!ok) return;
      }

      // �� �������ύ
      //    ���и����÷��� setEditorMode ���棨avoid React18 "setState during render"��
      persistEditorMode(next);
      clearForcedModeFromUrl();
      setEditorMode(next);

      // ��״̬���������ɱ༭���� saving/error �İ���Ӧ��Խ���±༭��
      if (savedTimerRef.current) {
        clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
      actions.setSyncStatus("idle");

      try {
        toast.success(
          next === "md"
            ? t("editor.modeSwitch.successToMd")
            : t("editor.modeSwitch.successToTiptap"),
        );
      } catch { /* toast ������Ҳû��ϵ */ }

      // �� MD��RTE���ͷŷ���� y room�������� 3��
      //    ʧ�ܽ���¼��־����syncToYjs ���ƻ����´��л� MD ǰ����״̬��
      if (next === "tiptap" && preSwitchNote) {
        try {
          await api.releaseYjsRoom(preSwitchNote.id);
        } catch (err) {
          console.warn("[EditorPane] releaseYjsRoom after MD��RTE switch failed:", err);
        }
      }
    } finally {
      modeSwitchInflightRef.current = false;
      setModeSwitching(false);
    }
  // toggleEditorMode deps
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorMode, actions, t]);
  // ---------------------------------------------------------------------------
  // toggleEditorMode ���ڲ��ӹ��̣����������Ȧ���Ӷȣ��� A1��
  // ---------------------------------------------------------------------------

  /**
   * MD��RTE ǰ���� yDoc ��ȡ���� markdown ���� activeNote��
   *
   * ֻ��ȡ ref���������հ�������˲���Ҫ useCallback��Ҳ��������ӵ�
   * toggleEditorMode �� deps �
   */
  function syncActiveNoteFromYDoc() {
    const yDocNow = collabYDocRef.current;
    const note = activeNoteRef.current;
    if (!yDocNow || !note || note.isLocked || viewLockedIdsRef.current.has(note.id)) return;
    try {
      const latestMd = yDocNow.getText("content").toString();
      if (latestMd && latestMd !== note.content) {
        actions.setActiveNote({
          ...note,
          content: latestMd,
          contentText: latestMd,
        });
      }
    } catch (err) {
      console.warn("[EditorPane] sync yDoc before switch failed:", err);
    }
  }

  /**
   * RTE��MD���� Tiptap JSON �淶��Ϊ markdown�������Ȼ��� activeNote��
   * �� PUT �ط���ˣ����ֹ��� + syncToYjs����
   *
   * ���� true ��ʾ�ɹ������� PUT�����Լ����ƽ� setEditorMode����
   * ���� false ��ʾ�淶�� PUT ʧ�ܲ�����ɻع���toggleEditorMode Ӧ��ǰ return����
   */
  async function normalizeAndPersistOnSwitchRteToMd(
    snapshot: { content: string; contentText: string } | null,
    preSwitchNote: ReturnType<typeof Object.assign> | null,
  ): Promise<boolean> {
    const note = activeNoteRef.current;
    if (!snapshot || !note || note.isLocked || viewLockedIdsRef.current.has(note.id)) return true;

    // snapshot.content ͨ���� Tiptap JSON �ַ���������ʶ��һ�¡�
    const fmt = detectFormat(snapshot.content);
    let normalizedMd = snapshot.content;
    let normalizedText = snapshot.contentText;
    if (fmt === "tiptap-json" || fmt === "html") {
      try {
        const md = normalizeToMarkdown(snapshot.content, snapshot.contentText);
        if (md) {
          normalizedMd = md;
          normalizedText = markdownToPlainText(md) || snapshot.contentText;
        }
      } catch (err) {
        console.warn("[EditorPane] normalize RTE��MD content failed:", err);
      }
    }

    // �����Ȼ������ MD �༭�� mount ʱ�����淶���������
    // ����ʹ���� PUT ʧ�ܣ�Ҳ�������Ա��� markdown ��Ⱦ��
    const needUpdate =
      normalizedMd !== note.content || normalizedText !== note.contentText;
    if (!needUpdate) return true;

    actions.setActiveNote({
      ...note,
      content: normalizedMd,
      contentText: normalizedText,
    });

    const noteId = note.id;
    const initialVersion = note.version;

    // syncToYjs=true �÷������ REST �ɹ���� yText ͬ���滻Ϊ��� markdown��
    // ��֤�´��л� MD ʱ y:join �õ��� state �� notes.content һ�¡�
    const sendNormalizePut = (version: number) =>
      api.updateNote(noteId, {
        content: normalizedMd,
        contentText: normalizedText,
        contentFormat: note.contentFormat,
        version,
        syncToYjs: true,
        writeSource: "manual-save",
      } as any);

    try {
      actions.setSyncStatus("saving");
      const updated = await sendNormalizePut(initialVersion);

      // ���� version / updatedAt��������� handleUpdate ���� 409
      if (updated && activeNoteRef.current?.id === noteId) {
        actions.updateActiveNote({
          ...activeNoteRef.current,
          content: normalizedMd,
          contentText: normalizedText,
          version: updated.version,
          updatedAt: updated.updatedAt,
        });
        actions.updateNoteInList({
          id: updated.id,
          title: updated.title,
          contentText: updated.contentText,
          updatedAt: updated.updatedAt,
        });
        actions.setSyncStatus("saved");
        actions.setLastSynced(new Date().toISOString());
      }
      return true;
    } catch (err) {
      // Abort���бʼǣ��� idle ����������Ϊ�ɼ����л�
      if (isAborted(err)) {
        actions.setSyncStatus("idle");
        return true;
      }
      if (is409Error(err)) {
        try {
          saveDraft({
            noteId,
            editorMode: "md",
            content: normalizedMd,
            contentText: normalizedText,
            title: note.title,
            baseVersion: typeof (err as any)?.currentVersion === "number" ? (err as any).currentVersion : initialVersion,
            savedAt: Date.now(),
          });
        } catch { /* ignore */ }
      }
      console.warn("[EditorPane] normalize PUT on mode switch failed:", err);
      actions.setSyncStatus("error");

      // �ع� activeNote�����Ȿ�� content �ѱ� normalizedMd ���ǵ� editorMode û��
      // ������ Tiptap �� markdown �� JSON ���� �� �༭���Ӿ����ң�
      if (preSwitchNote && activeNoteRef.current?.id === (preSwitchNote as any).id) {
        actions.updateActiveNote(preSwitchNote);
      }
      try { toast.error(t("editor.modeSwitch.failRollback")); } catch { /* ignore */ }
      return false;
    }
  }

  /**
   * �л��ʼǣ�activeNote.id �仯��ǰ��Ҳ�ѵ�ǰ�༭���� debounce ����ˢһ�Σ�
   * ��ֹ"д��һ������ �� 500ms �ڶ���"��
   */
  const lastActiveIdRef = useRef<string | null>(activeNote?.id ?? null);
  const skipNextSwitchFlushForNoteIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prevId = lastActiveIdRef.current;
    const nextId = activeNote?.id ?? null;
    if (prevId && prevId !== nextId) {
      if (skipNextSwitchFlushForNoteIdRef.current === prevId) {
        skipNextSwitchFlushForNoteIdRef.current = null;
      } else {
        try { editorHandleRef.current?.flushSave(); } catch { /* ignore */ }
      }
    }
    lastActiveIdRef.current = nextId;
  }, [activeNote?.id]);

  // ������ P2-5: ��ǰ�༭��ģʽ ref���� handleUpdate ͬ��д�ݸ��ã� ������������������������������
  const editorModeRef = useRef<EditorMode>(editorMode);
  useEffect(() => { editorModeRef.current = editorMode; }, [editorMode]);

  // ������ P1-3: ҳ�汻ж�� / ����ʱǿ�ưѵ�ǰ�༭������д�뱾�زݸ� + ���߶��� ������������
  // �����������ƶ��� webview ��ϵͳ���ա�ˢ�¡��� Tab���е���̨��ɱ��
  // ���������첽 PUT��pagehide �� fetch �ᱻ��ֹ����ֻ��д localStorage ͬ�����̣�
  //   1) saveDraft д���زݸ壨�´δ�ͬ�ʼǿɻָ���
  //   2) enqueue д���߶��У��´ν� app �Զ� flush��
  useEffect(() => {
    const flushToLocal = () => {
      const note = activeNoteRef.current;
      if (!note || note.isLocked || viewLockedIdsRef.current.has(note.id)) return;
      const snap = getCurrentEditorSnapshot(editorHandleRef);
      if (!snap || !hasUnsavedEdits(note, snap)) return;
      const title = snap.title ?? note.title;
      // 1) �ݸ壨ͬ����������������
      try {
        saveDraft({
          noteId: note.id,
          editorMode: editorModeRef.current,
          ...(note.contentFormat === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
          content: snap.content,
          contentText: snap.contentText || "",
          title,
          baseVersion: note.version,
          savedAt: Date.now(),
        });
      } catch { /* ignore */ }
      // 2) ���߶��У��´����� flush��
      // 在线重载、热更新和切后台会触发此路径；常规保存失败会自行入队，
      // 因此在线时只保留草稿，避免将旧版本快照留待下次自动重放。
      if (navigator.onLine) return;
      if (getLocalRepository()) return;
      // 共享文档里的正文恢复网络后由它自己送出，再走一遍普通保存会多出一份。
      if (editorHandleRef.current?.isShared?.()) return;

      try {
        enqueueOfflineMutation({
          type: "updateNote",
          noteId: note.id,
          url: `/notes/${note.id}`,
          method: "PUT",
          body: {
            title,
            content: snap.content,
            contentText: snap.contentText,
            contentFormat: note.contentFormat,
            version: note.version,
          },
        });
      } catch { /* ignore */ }
    };

    const onPageHide = () => flushToLocal();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushToLocal();
    };
    // beforeunload ������������ر�/ˢ��ʱ�������ƶ��˲�һ���ɿ�������� pagehide
    const onBeforeUnload = () => flushToLocal();

    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  // ʹ�� ref ׷�����µ� activeNote������ handleUpdate �հ����ù���

  const {
    requestConvertToHtml,
    convertActiveNoteFormat,
    convertHtmlNoteToRichText,
  } = useNoteFormatConversion({
    activeNoteRef,
    modeSwitchInflightRef,
    viewLockedIdsRef,
    t,
    setModeSwitching,
    editorHandleRef,
    saveInflightRef,
    actions,
    setEditorMode,
    editorModeRef,
    setHtmlPreviewMode,
    setNoteIsHtml,
    setNoteIsFullHtmlDoc,
  });

  // ---------------------------------------------------------------------------
  // Phase 2: ʵʱЭ�� ���� Presence / ���� / Զ�̸�����ʾ
  // ---------------------------------------------------------------------------
  /** Զ�̸��º���������˱�����ͬһƪ�ʼǣ���ʾ�û����¼��� / ������ͻ */
  const lastAutoAppliedRemoteRef = useRef<string>("");
  /** The editor's clean rendering of the persisted body (see hasUnsavedEditorChanges). */
  const editorCleanBaselineRef = useRef<EditorCleanBaseline | null>(null);
  /** A newer persisted version skipped because of local edits; retried until applied or conflicted. */
  const deferredRemoteRef = useRef<{
    noteId: string;
    fromStore: boolean;
    resolved?: MobileSyncAppliedDetail["resolvedNote"];
  } | null>(null);
  const deferredRemoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [remotePendingNoteId, setRemotePendingNoteId] = useState<string | null>(null);
  /** Զ��ɾ����� */
  const [remoteDelete, setRemoteDelete] = useState<{ actorUserId?: string; trashed?: boolean } | null>(null);

  // ������ P2-5: δ����ݸ�ָ���ʾ ����������������������������
  // �򿪱ʼ�ʱ����������� baseVersion <= server.version �� savedAt > server.updatedAt
  // �Ĳݸ壬�򵯳��ָ���ʾ�������������ϴ����� / �����˳������½��롣
  const [pendingDraft, setPendingDraft] = useState<NoteDraft | null>(null);
  // handleUpdate ������Ŷ��壬������ ref ����"ʹ��δ��ʼ������"
  const handleUpdateRef = useRef<
    | ((data: { content?: string; contentText?: string; title: string }) => Promise<void>)
    | null
  >(null);
  const handleEditorUpdate = useCallback(async (data: NoteEditorUpdatePayload) => {
    await handleUpdateRef.current?.(data);
  }, []);

  const handleLocalMirrorUpdate = useCallback((data: NoteEditorUpdatePayload) => {
    const current = activeNoteRef.current;
    if (!current || (data._noteId && data._noteId !== current.id)) return;
    flagEditingRef.current?.();
    if (data.content !== undefined) {
      publishEditorSplitMirrorUpdate(current.id, data);
    }
  }, []);

  const { handleRestoreDraft, handleDiscardDraft, handleCopyDraft, canRestoreDraft, dismissDraftWithoutEdits } = useDraftRecovery({
    activeNoteRef,
    editorHandleRef,
    actions,
    persistCurrentEditorSnapshotDraft,
    setPendingDraft,
    activeNote,
    viewLockedIdsRef,
    pendingDraft,
    handleUpdateRef,
    t,
  });

  // ---------------------------------------------------------------------------
  // ��ǰ��¼�û���Ϣ
  // ---------------------------------------------------------------------------
  // selfUser ͬʱ������������
  //   1) useRealtimeNote �� selfUserId������"�Լ���"presence / note:updated ������
  //   2) Phase 3 Y.js CRDT �� awareness����ʾ������������ɫ��
  // ��˱����� useRealtimeNote ֮ǰ������������ʱ��������TDZ��������
  /** ��ǰ��¼�û���Ϣ������ awareness ��ʾ������������ɫ */
  const [selfUser, setSelfUser] = useState<{ userId: string; username: string } | null>(() => {
    try {
      const cachedId = localStorage.getItem("nowen-self-userid");
      const cachedName = localStorage.getItem("nowen-self-username");
      if (cachedId && cachedName) return { userId: cachedId, username: cachedName };
    } catch {}
    return null;
  });
  useEffect(() => {
    if (selfUser) return;
    let cancelled = false;
    api.getMe()
      .then((me: any) => {
        if (cancelled || !me?.id) return;
        try {
          localStorage.setItem("nowen-self-userid", me.id);
          localStorage.setItem("nowen-self-username", me.username || me.id);
        } catch {}
        setSelfUser({ userId: me.id, username: me.username || me.id });
      })
      .catch(() => { /* δ��¼/����ʧ�ܾ�Ĭ */ });
    return () => { cancelled = true; };
  }, [selfUser]);

  /** 编辑器里还有没交给保存的修改。正文接上共享文档以后由它收发，并在本机留着，这里只剩标题要看。 */
  function hasUnsavedEdits(note: Note, snapshot: { content: string; contentText: string; title?: string }): boolean {
    if (editorHandleRef.current?.isShared?.()) return (snapshot.title ?? note.title) !== note.title;
    return hasUnsavedEditorChanges({
      note, snapshot, baseline: editorCleanBaselineRef.current, editorMode: editorModeRef.current,
    });
  }

  function persistCurrentEditorSnapshotDraft(): void {
    const current = activeNoteRef.current;
    if (!current || current.isLocked || viewLockedIdsRef.current.has(current.id)) return;
    const snapshot = getCurrentEditorSnapshot(editorHandleRef);
    if (!snapshot || !hasUnsavedEdits(current, snapshot)) return;
    const title = snapshot.title ?? current.title;
    try {
      saveDraft({
        noteId: current.id,
        editorMode: editorModeRef.current,
        ...(current.contentFormat === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
        content: snapshot.content,
        contentText: snapshot.contentText,
        title,
        baseVersion: current.version,
        savedAt: Date.now(),
      });
    } catch {
      /* Local storage may be unavailable; flushSave still attempts the server write. */
    }
  }

  function hasLocalUnsavedChanges(): boolean {
    const cur = activeNoteRef.current;
    if (!cur) return false;
    if (appStateRef.current.syncStatus === "saving" || !!saveInflightRef.current) return true;
    // Compare with the editor's own rendering of the persisted body: a rich-text
    // editor re-serializes Markdown/older JSON, which is not a user edit and must
    // not block remote updates forever.
    return hasUnsavedEditorChanges({
      note: cur,
      snapshot: getCurrentEditorSnapshot(editorHandleRef),
      baseline: editorCleanBaselineRef.current,
      editorMode: editorModeRef.current,
    });
  }

  /**
   * Record the editor's clean rendering after a persisted body was loaded into it
   * (note open, editor switch or remote apply). Local saves record it in useEditorSave.
   */
  function scheduleCleanBaselineCapture(noteId: string, noteContent: string): () => void {
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let frame = 0;
    const capture = () => {
      if (cancelled) return;
      const cur = activeNoteRef.current;
      if (!cur || cur.id !== noteId) return;
      const saving = appStateRef.current.syncStatus === "saving" || !!saveInflightRef.current;
      const ready = !saving && editorHandleRef.current?.isReady?.() !== false;
      const snapshot = ready && cur.content === noteContent ? getCurrentEditorSnapshot(editorHandleRef) : null;
      if (!snapshot) {
        // Editors mount lazily, the body may not be rendered yet or a previous
        // save may still be in flight; retry briefly instead of guessing.
        // A newer local body needs no baseline.
        if (++attempts < 20) timer = setTimeout(capture, 150);
        return;
      }
      editorCleanBaselineRef.current = captureEditorCleanBaseline(cur, snapshot, editorModeRef.current);
      dismissDraftWithoutEdits(noteId, { title: snapshot.title ?? cur.title, content: snapshot.content });
    };
    if (typeof requestAnimationFrame === "function") {
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(capture); });
    } else {
      timer = setTimeout(capture, 0);
    }
    return () => {
      cancelled = true;
      if (frame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
      if (timer) clearTimeout(timer);
    };
  }
  const cancelCleanBaselineCaptureRef = useRef<(() => void) | null>(null);
  function recaptureCleanBaseline(noteId: string, noteContent: string) {
    cancelCleanBaselineCaptureRef.current?.();
    cancelCleanBaselineCaptureRef.current = scheduleCleanBaselineCapture(noteId, noteContent);
  }

  function clearDeferredRemote() {
    deferredRemoteRef.current = null;
    if (deferredRemoteTimerRef.current) clearTimeout(deferredRemoteTimerRef.current);
    deferredRemoteTimerRef.current = null;
    setRemotePendingNoteId(null);
  }

  /** Retry a skipped remote version later; never drop it after a single skip. */
  function deferRemoteReconcile(noteId: string, fromStore: boolean, resolved?: MobileSyncAppliedDetail["resolvedNote"]) {
    deferredRemoteRef.current = { noteId, fromStore, resolved };
    setRemotePendingNoteId(noteId);
    if (deferredRemoteTimerRef.current) return;
    deferredRemoteTimerRef.current = setTimeout(() => {
      deferredRemoteTimerRef.current = null;
      const deferred = deferredRemoteRef.current;
      const cur = activeNoteRef.current;
      if (!deferred || !cur || deferred.noteId !== cur.id) { clearDeferredRemote(); return; }
      void (deferred.fromStore
        ? reconcileActiveNoteFromStore("deferred", deferred.resolved)
        : checkActiveNoteRemoteVersion("deferred"));
    }, 2000);
  }

  function getCollabMarkdownSnapshot(): string | null {
    const yDoc = collabYDocRef.current;
    if (!yDoc) return null;
    try {
      return yDoc.getText("content").toString();
    } catch {
      return null;
    }
  }

  function logSkippedRemoteApply(reason: string, noteId: string, remoteVersion: number) {
    const local = activeNoteRef.current;
    const yText = getCollabMarkdownSnapshot();
    console.warn("[EditorPane] skip active note remote refresh", {
      reason,
      noteId,
      localVersion: local?.version,
      remoteVersion,
      collabSynced: collabSyncedRef.current,
      yTextLength: yText?.length ?? null,
      providerStatus: collabProviderRef.current?.getStatus?.() ?? null,
    });
  }

  function applyFetchedRemoteNote(fresh: Note) {
    actions.updateActiveNote(fresh);
    actions.updateNoteInList({
      id: fresh.id,
      title: fresh.title,
      contentText: fresh.contentText,
      updatedAt: fresh.updatedAt,
      version: fresh.version,
      isPinned: fresh.isPinned,
      isFavorite: fresh.isFavorite,
      isLocked: fresh.isLocked,
      isTrashed: fresh.isTrashed,
      notebookId: fresh.notebookId,
      workspaceId: fresh.workspaceId,
      colorMark: fresh.colorMark ?? null,
    } as any);
    actions.updateNoteTab({
      id: fresh.id,
      title: fresh.title,
      updatedAt: fresh.updatedAt,
      contentFormat: fresh.contentFormat,
      isLocked: fresh.isLocked,
      isTrashed: fresh.isTrashed,
      notebookId: fresh.notebookId,
      colorMark: fresh.colorMark ?? null,
    });
    actions.setLastSynced(new Date().toISOString());
  }

  async function applyRemoteNoteUpdate(msg: {
    noteId: string;
    version: number;
    updatedAt?: string;
    title?: string;
    contentText?: string;
    actorUserId?: string;
    rebasedFromVersion?: number;
  }, prefetched?: Note, resolved?: MobileSyncAppliedDetail["resolvedNote"]) {
    const cur = activeNoteRef.current;
    // Desktop sync confirmed our own push and only renumbered the version; keep the body.
    if (!prefetched && cur && isNoteVersionRebase(cur, msg)) {
      const rebased = { ...cur, version: msg.version };
      activeNoteRef.current = rebased;
      actions.updateActiveNote(rebased);
      actions.updateNoteInList({ id: msg.noteId, version: msg.version });
      return;
    }
    // A prefetched persisted note may carry a same-version body (live Yjs persistence).
    if (!prefetched && !isRemoteVersionNewer(cur, msg)) return;

    actions.updateNoteInList({
      id: msg.noteId,
      title: msg.title,
      contentText: msg.contentText,
      updatedAt: msg.updatedAt,
      version: msg.version,
    } as any);

    const applyKey = `${msg.noteId}:${msg.version}`;
    if (!prefetched && lastAutoAppliedRemoteRef.current === applyKey) return;

    try {
      const collabDoc = collabYDocRef.current;
      const beforeYText = getCollabMarkdownSnapshot();
      if (collabDoc && (!collabSyncedRef.current || beforeYText === "")) {
        try { collabProviderRef.current?.requestResync?.(); } catch { /* ignore */ }
      }

      const fresh = prefetched ?? await api.getNote(msg.noteId);
      const latest = activeNoteRef.current;
      if (!latest || latest.id !== msg.noteId) return;
      if (prefetched ? !isFetchedRemoteNoteNewer(latest, fresh, resolved) : latest.version >= fresh.version) {
        if (deferredRemoteRef.current?.noteId === msg.noteId) clearDeferredRemote();
        return;
      }

      // 服务器会把别处的修改并进共享文档，页面不用写正文，也不用等正在写的字停下来；标题仍要各自保存。
      const followed = collabProviderRef.current?.followsNotes() === true;
      const shared = followed && editorHandleRef.current?.isShared?.() === true;
      const freshMarkdown = collabDoc && !followed ? normalizeToMarkdown(fresh.content, fresh.contentText, fresh.contentFormat) : null;
      const yTextAlreadyFresh = freshMarkdown !== null && getCollabMarkdownSnapshot() === freshMarkdown;
      const snapshot = shared ? getCurrentEditorSnapshot(editorHandleRef) : null;
      const unsaved = shared
        ? !!saveInflightRef.current || (!!snapshot && hasUnsavedEdits(latest, snapshot))
        : !yTextAlreadyFresh && hasLocalUnsavedChanges();
      if (unsaved) {
        logSkippedRemoteApply("local-unsaved", msg.noteId, fresh.version);
        deferRemoteReconcile(msg.noteId, !!prefetched, resolved);
        return;
      }

      if (collabDoc && freshMarkdown !== null && !yTextAlreadyFresh) {
        replaceSharedText(collabDoc.getText("content"), freshMarkdown);
      }

      // A chosen cloud body may match an old local save. Release the editor's
      // echo guard only after the unsaved-input check above.
      if (resolved?.id === fresh.id && resolved.version === fresh.version && resolved.previousVersion === latest.version) {
        editorHandleRef.current?.discardPending?.();
      }
      lastAutoAppliedRemoteRef.current = applyKey;
      applyFetchedRemoteNote(fresh);
      if (deferredRemoteRef.current?.noteId === fresh.id) clearDeferredRemote();
      if (!shared) recaptureCleanBaseline(fresh.id, fresh.content);
    } catch (e) {
      console.warn("[EditorPane] auto apply remote note failed:", e);
    }
  }

  async function checkActiveNoteRemoteVersion(reason: string) {
    const cur = activeNoteRef.current;
    if (!cur) return;
    try {
      const slim = await api.getNoteSlim(cur.id);
      const latest = activeNoteRef.current;
      if (!latest || latest.id !== cur.id) return;
      if (!(typeof slim.version === "number" && slim.version > latest.version)) {
        if (deferredRemoteRef.current?.noteId === cur.id) clearDeferredRemote();
      } else {
        await applyRemoteNoteUpdate({
          noteId: cur.id,
          version: slim.version,
          updatedAt: slim.updatedAt,
          title: slim.title,
          contentText: slim.contentText,
        });
      }
    } catch (e) {
      console.warn(`[EditorPane] active note version check failed (${reason}):`, e);
    }
  }

  /**
   * Native Sync V2 has committed remote entities to local SQLite. Read the
   * persisted note itself: a body or tag change may arrive without a version bump.
   */
  async function reconcileActiveNoteFromStore(reason: string, resolved?: MobileSyncAppliedDetail["resolvedNote"]) {
    const cur = activeNoteRef.current;
    if (!cur) return;
    try {
      const fresh = await api.getNote(cur.id);
      const latest = activeNoteRef.current;
      if (!latest || latest.id !== cur.id) return;
      if (!isFetchedRemoteNoteNewer(latest, fresh, resolved)) {
        const starred = withFetchedFavorite(latest, fresh);
        if (starred) {
          actions.updateActiveNote(starred);
          actions.updateNoteInList({ id: starred.id, isFavorite: starred.isFavorite });
        }
        if (deferredRemoteRef.current?.noteId === cur.id) clearDeferredRemote();
        return;
      }
      await applyRemoteNoteUpdate({
        noteId: fresh.id,
        version: fresh.version,
        updatedAt: fresh.updatedAt,
        title: fresh.title,
        contentText: fresh.contentText,
      }, fresh, resolved);
    } catch (e) {
      console.warn(`[EditorPane] active note reconcile failed (${reason}):`, e);
      // A transient read failure must not silently drop a known pending update.
      if (resolved || deferredRemoteRef.current?.noteId === cur.id) deferRemoteReconcile(cur.id, true, resolved);
    }
  }

  // A body loaded into the editor (open, switch, editor engine change) needs a
  // fresh clean rendering; pending deferred remote work belongs to the old note.
  useEffect(() => {
    const note = activeNoteRef.current;
    if (deferredRemoteRef.current && deferredRemoteRef.current.noteId !== note?.id) clearDeferredRemote();
    editorCleanBaselineRef.current = null;
    if (note) recaptureCleanBaseline(note.id, note.content);
    return () => { cancelCleanBaselineCaptureRef.current?.(); cancelCleanBaselineCaptureRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNote?.id, editorMode]);

  useEffect(() => () => {
    if (deferredRemoteTimerRef.current) clearTimeout(deferredRemoteTimerRef.current);
  }, []);

  useEffect(() => {
    const applied = (event: Event) => {
      const cur = activeNoteRef.current;
      const detail = (event as CustomEvent<MobileSyncAppliedDetail>).detail;
      if (!cur || !detail || detail.scopeKey !== (cur.workspaceId ? `workspace:${cur.workspaceId}` : "personal")) return;
      if (detail.deletedNoteIds.includes(cur.id)) setRemoteDelete({ trashed: false });
      else if (detail.noteIds.includes(cur.id)) void reconcileActiveNoteFromStore("native-sync", detail.resolvedNote);
    };
    window.addEventListener(MOBILE_SYNC_APPLIED_EVENT, applied);
    return () => window.removeEventListener(MOBILE_SYNC_APPLIED_EVENT, applied);
    // The handler reads current note/editor state through existing refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useRenamedNoteRefresh(activeNoteRef, reconcileActiveNoteFromStore);

  // Catch missed notices when switching notes. Opening stays local-first, and
  // the normal Apply handler above still protects edits made during the Pull.
  useEffect(function refreshNativeNoteOnOpen() {
    if (!activeNote?.id || !hasNativeSyncLocalAdminAdapter() || !isMobileSyncEnabled()) return;
    void triggerSyncNow().catch(() => { /* Background sync retries on reconnect. */ });
  }, [activeNote?.id]);

  const { presenceUsers, isConnected, setEditing: rtSetEditing } = useRealtimeNote({
    noteId: activeNote?.id ?? null,
    // ��ʽ���� selfUserId��EditorPane ������ selfUser��localStorage ���� + /api/me����
    // ֱ�Ӵ���ȥ������ hook �ڲ�"selfUserId Ϊ null ������"���µ�����ʾ
    // ���Լ��༭ʱ�� "XX ���ڱ༭ / XX �����˱ʼ�"����
    selfUserId: selfUser?.userId ?? null,
    onRemoteUpdate: (msg) => {
      void applyRemoteNoteUpdate(msg);
    },
    onRemoteDelete: (msg) => {
      const cur = activeNoteRef.current;
      if (!cur || cur.id !== msg.noteId) return;
      setRemoteDelete({ actorUserId: msg.actorUserId, trashed: msg.trashed });
    },
  });

  useEffect(() => {
    realtime.connect();
    const offListUpdated = realtime.on("note:list-updated", (msg: any) => {
      const note = msg?.note;
      if (!note?.id) return;
      actions.updateNoteInList({
        id: note.id,
        title: note.title,
        contentText: note.contentText,
        updatedAt: note.updatedAt,
        version: note.version,
        isPinned: note.isPinned,
        isFavorite: note.isFavorite,
        isLocked: note.isLocked,
        isTrashed: note.isTrashed,
        notebookId: note.notebookId,
        workspaceId: note.workspaceId,
        ...(note.colorMark !== undefined ? { colorMark: note.colorMark } : {}),
      } as any);
      actions.updateNoteTab({
        id: note.id,
        title: note.title,
        updatedAt: note.updatedAt,
        contentFormat: note.contentFormat,
        isLocked: note.isLocked,
        isTrashed: note.isTrashed,
        notebookId: note.notebookId,
        ...(note.colorMark !== undefined ? { colorMark: note.colorMark } : {}),
      });

      const myConnectionId = realtime.getConnectionId();
      if (msg?.actorConnectionId && myConnectionId && msg.actorConnectionId === myConnectionId) return;
      const cur = activeNoteRef.current;
      if (!isRemoteVersionNewer(cur, { noteId: note.id, version: note.version })) return;
      void applyRemoteNoteUpdate({
        noteId: note.id,
        version: note.version,
        updatedAt: note.updatedAt,
        title: note.title,
        contentText: note.contentText,
        actorUserId: msg?.actorUserId,
      });
    });
    return () => {
      offListUpdated();
    };
    // applyRemoteNoteUpdate 内部读取 ref；这里保持一次订阅，避免保存过程反复重订阅。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions]);

  // �ƶ��˺�̨�ָ� / ����ָ� / WebSocket ����ʱ���ܴ���ʵʱ��Ϣ������һ�ε�ǰ�ʼǰ汾��
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void checkActiveNoteRemoteVersion("visible");
    };
    const onOnline = () => void checkActiveNoteRemoteVersion("online");
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
    // checkActiveNoteRemoteVersion �Ǻ����������ڲ��� ref������Ҫ��Ϊ���������ذ�
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (isConnected) void checkActiveNoteRemoteVersion("ws-open");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, activeNote?.id]);

  // ---------------------------------------------------------------------------
  // Phase 3: Y.js CRDT Эͬ
  // ---------------------------------------------------------------------------

  /**
   * Phase 3 ����������
   *   - ʹ�� Markdown �༭����Tiptap JSON �޷�����ӳ�䵽 Y.Text��
   *   - �ʼ�δ����������ֱ̬��ֻ��������Эͬ��
   *   - ��֪��ǰ�û���Ϣ����Ϊ awareness ���ݣ�
   *   - �� activeNote
   *
   * ע�����˳�����Ҳ���á�������ֻһ�� client��y-collab �൱�ڿղ������������
   * ����������־û��������������Զ��ϲ���
   */
  const collabReady = !!(activeNote
    && import.meta.env.VITE_NOWEN_CLOUDFLARE !== "1" && !activeNote.isLocked && selfUser && editorMode === "md"
    && activeNote.contentFormat !== "plaintext"
    && !isAndroidNativeRuntime()
    && !/nowen-encrypted/i.test(activeNote.content || ""));
  const { doc: collabYDoc, provider: collabProvider, synced: collabSynced } = useYDoc({
    noteId: collabReady ? (activeNote?.id ?? null) : null,
    user: selfUser,
    enabled: collabReady,
    trackDurabilityState: false,
  });
  useSharedTextSaved({ provider: collabProvider, activeNoteRef, editorHandleRef, actions });

  /**
   * collabYDoc �� ref ����
   *
   * ������`toggleEditorMode`��������������壩��Ҫ���л�ǰ�� yDoc ��ȡ����
   * markdown ���� activeNote�������е� RTE ��������ٺ�������롣����
   * `toggleEditorMode` �������� `collabYDoc` ֮ǰ������ collabYDoc ֱ��д��
   * useCallback �ıհ��� deps����� TDZ������ render ʱ deps ������ֵ������
   * useYDoc ֮ǰ��collabYDoc ������ʱ������������ ref ��ӷ��ʼ��ɹ�ܡ�
   */
  const collabYDocRef = useRef<typeof collabYDoc>(null);
  collabYDocRef.current = collabYDoc;
  const collabProviderRef = useRef<typeof collabProvider>(null);
  collabProviderRef.current = collabProvider;

  /**
   * CRDT synced ״̬�� ref ����
   *
   * ��;��
   *   - toggleEditorMode ��Ҫ���л�ǰ�ж�"CRDT �Ƿ�����ɳ��� sync"��δ synced ʱ
   *     yDoc.getText("content") �����������ǿմ�����û�յ������ y:sync����
   *     ��ʱóȻ�е� RTE ��ѿ����ݵ����������ݻ��� activeNote���û��������ȫ����
   *   - ͬ���� ref ����ֱ������ collabSynced����� toggleEditorMode useCallback
   *     �� TDZ ���⣨����˳������ toggleEditorMode����
   *   - collabReadyRef ��������"û���� CRDT (MD��RTE ���� CRDT ģʽ)"��"���õ�δ sync"��
   */
  const collabSyncedRef = useRef<boolean>(false);
  collabSyncedRef.current = collabSynced;
  const collabReadyRef = useRef<boolean>(false);
  collabReadyRef.current = collabReady;

  /**
   * UX7 �������ڣ���¼�ϴ�"δ sync ʱ�����л�"��ʱ�����
   * ��һ�ε����toast ����+��¼ʱ�������ֹ�л���
   * 3 ���ڵڶ��ε������Ϊ�û�����л������У��ƹ� UX6 ��������
   * ���� 3 �룺ʱ������ڣ���Ϊ��һ��"��һ�ε��"��
   * �� ref �棬����Ⱦ render ѭ����
   */
  const lastUnsyncedClickAtRef = useRef<number>(0);

  // �л��ʼ�ʱ��պ��
  useEffect(() => {
    setRemoteDelete(null);
  }, [activeNote?.id]);

  // ���� �л��ʼ�ʱ�Զ���� HTML ��ʽ������Ԥ��ģʽ ����
  // ����ʼ����ݸ�ʽΪ "html"���Զ����� HTML Ԥ����������˵�����༭����
  useEffect(() => {
    if (!activeNote) return;
    previewInitializedNoteIdRef.current = activeNote.id;
    const isHtml = activeNote.contentFormat === "html"
      || (activeNote.contentFormat !== "plaintext" && detectNoteFormat(activeNote.content, activeNote.contentFormat) === "html");
    const isFullDoc = isHtml && opensInHtmlPreview(activeNote);
    setHtmlPreviewMode(isFullDoc);
    setNoteIsHtml(isHtml);
    setNoteIsFullHtmlDoc(isFullDoc);
  }, [activeNote?.id]); // ֻ���л��ʼ�ʱ��⣬�༭�����в����Զ��л�

  // BACKLINKS-02: 切换笔记时加载反向链接数量
  useEffect(() => {
    if (!activeNote?.id) {
      setBacklinksCount(null);
      return;
    }
    let cancelled = false;
    setBacklinksLoading(true);
    api.getBacklinks(activeNote.id)
      .then((data) => {
        if (!cancelled) {
          setBacklinksCount(data.backlinks.length);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBacklinksCount(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBacklinksLoading(false);
        }
      });
    return () => { cancelled = true; };
  }, [activeNote?.id]);

  /** �� presence �з����û��������ں����ʾ�� */
  const findUsername = useCallback(
    (userId?: string) => {
      if (!userId) return undefined;
      const match = presenceUsers.find((u) => u.userId === userId);
      return match?.username;
    },
    [presenceUsers],
  );

  /** �û�ȷ��Զ��ɾ����ʾ����յ�ǰ�ʼǲ����б��Ƴ� */
  const handleAckRemoteDelete = useCallback(() => {
    const cur = activeNoteRef.current;
    if (cur) {
      actions.setActiveNote(null);
      actions.removeNoteFromList(cur.id);
      actions.removeNoteTab(cur.id);
      // ����վ��refreshNotes ������ӻ�"����վ"��ͼ
      actions.refreshNotes();
    }
    setRemoteDelete(null);
  }, [actions]);

  /** �༭̬�㲥��handleUpdate ����ʱ��ʱ�� editing=true��500ms ���Զ�ȡ�� */
  const editingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editingBroadcastActiveRef = useRef(false);
  const flagEditingRef = useRef<(() => void) | null>(null);
  const flagEditing = useCallback(() => {
    if (!editingBroadcastActiveRef.current) {
      editingBroadcastActiveRef.current = true;
      rtSetEditing(true);
    }
    if (editingTimerRef.current) clearTimeout(editingTimerRef.current);
    editingTimerRef.current = setTimeout(() => {
      editingBroadcastActiveRef.current = false;
      rtSetEditing(false);
      editingTimerRef.current = null;
    }, 1500);
  }, [rtSetEditing]);
  flagEditingRef.current = flagEditing;
  // ���ж��ʱ����
  useEffect(() => {
    editingBroadcastActiveRef.current = false;
    return () => {
      editingBroadcastActiveRef.current = false;
      if (editingTimerRef.current) {
        clearTimeout(editingTimerRef.current);
        editingTimerRef.current = null;
      }
    };
  }, [activeNote?.id]);

  // ����ж��ǰ���� flush��ˢ�¡��رձ�ǩ��
  useEffect(() => {
    const flushLifecycleSave = () => {
      persistCurrentEditorSnapshotDraft();
      try { editorHandleRef.current?.flushSave(); } catch { /* ignore */ }
    };
    window.addEventListener("beforeunload", flushLifecycleSave);
    window.addEventListener("pagehide", flushLifecycleSave);
    return () => {
      window.removeEventListener("beforeunload", flushLifecycleSave);
      window.removeEventListener("pagehide", flushLifecycleSave);
    };
  }, []);

  // NoteList/Sidebar �������л� activeNote ǰ�������¼������� Tiptap �յ��� note.id ��
  // ������ɱʼǵ� debounce�������л�ǰ 500ms �ڵı༭û����⡣
  useEffect(() => {
    const onBeforeNoteSwitch = (event: Event) => {
      const noteId = activeNoteRef.current?.id ?? null;
      const leaving = (event as CustomEvent<{ noteId?: string } | null>).detail?.noteId;
      if (leaving && leaving !== noteId) return;
      if (noteId && skipNextSwitchFlushForNoteIdRef.current === noteId) {
        skipNextSwitchFlushForNoteIdRef.current = null;
        return;
      }
      persistCurrentEditorSnapshotDraft();
      try { editorHandleRef.current?.flushSave(); } catch { /* ignore */ }
    };
    window.addEventListener("nowen:before-note-switch", onBeforeNoteSwitch);
    return () => window.removeEventListener("nowen:before-note-switch", onBeforeNoteSwitch);
  }, []);

  // Delete ��ɾ���ʼǿ�ݼ������ڱ༭��δ�۽�ʱ��Ч��
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Delete" && activeNote
          && !activeNote.isLocked
          && !viewLockedIdsRef.current.has(activeNote.id)) {
        // ��齹���Ƿ��ڱ༭���ڲ�������ڱ༭���ڣ�Delete ��Ӧ������ɾ�����֣�
        const activeEl = document.activeElement;
        const isInEditor = activeEl?.closest(".ProseMirror, .cm-editor") || activeEl?.tagName === "INPUT" || activeEl?.tagName === "TEXTAREA";
        if (!isInEditor) {
          e.preventDefault();
          setShowDeleteConfirm(true);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeNote]);

  // 标题离开正文可视区后，复用现有路径导航位显示标题，不额外增加顶部高度。
  useEffect(() => {
    setMobileTitlePinned(false);
    if (!activeNote || noteLoading || typeof window === "undefined") return;
    if (!window.matchMedia("(max-width: 767px)").matches) return;
    if (typeof IntersectionObserver === "undefined") return;

    let observer: IntersectionObserver | null = null;
    let frame = 0;
    let attempts = 0;

    const attach = () => {
      const title = editorPaneRootRef.current?.querySelector<HTMLElement>(
        '[data-mobile-editor-title], [data-markdown-mobile-title]',
      );
      if (!title) {
        if (attempts < 12) {
          attempts += 1;
          frame = requestAnimationFrame(attach);
        }
        return;
      }
      const scrollRoot = title.closest<HTMLElement>(
        '[data-note-reading-scroll], [data-markdown-scroll-container="true"], [data-windowed-tiptap-editor="true"]',
      );
      observer = new IntersectionObserver(
        ([entry]) => setMobileTitlePinned(!entry?.isIntersecting),
        { root: scrollRoot ?? null, threshold: 0.15 },
      );
      observer.observe(title);
    };

    frame = requestAnimationFrame(attach);

    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [activeNote?.id, editorMode, noteLoading]);

  // ����ⲿ�ر��ƶ��˲˵�
  useEffect(() => {
    if (!showMobileMenu) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-mobile-note-menu-trigger]")) return;
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) {
        setShowMobileMenu(false);
        setShowMobileMoveMenu(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showMobileMenu]);

  useEffect(() => {
    if (!showDesktopMoreMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (desktopMoreMenuRef.current && !desktopMoreMenuRef.current.contains(e.target as Node)) {
        setShowDesktopMoreMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowDesktopMoreMenu(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showDesktopMoreMenu]);

  const applyCjkTypography = (action: CjkTypographyAction) => {
    setShowMobileMenu(false);
    setShowDesktopMoreMenu(false);
    // The underlying editor checks read-only again, guarding stale menu state.
    if (!activeNote || !canEditActiveNote || effectiveLocked || isTrashed ||
        modeSwitching || noteIsFullHtmlDoc) return;
    const applied = editorHandleRef.current?.applyCjkTypography?.(action) === true;
    if (!applied) toast.info(t("cjkTypography.noChanges"));
  };

  const { handleManualSync, handleUpdate } = useEditorSave({
    activeNoteId: activeNote?.id ?? null,
    activeNoteRef,
    viewLockedIdsRef,
    actions,
    editorModeRef,
    flagEditing,
    editorHandleRef,
    savedTimerRef,
    saveInflightRef,
    handleUpdateRef,
    getSyncStatus,
    t,
    reconcileActiveNoteFromStore,
    collabYDocRef,
    cleanBaselineRef: editorCleanBaselineRef,
  });

  const {
    beginEncryption,
    toggleFavorite,
    toggleLock,
    togglePin,
    setNoteColorMark,
  } = useNoteActions({
    activeNote,
    actions,
    activeNoteRef,
    effectiveLocked,
    canEditActiveNote,
    saveInflightRef,
    editorHandleRef,
    editorModeRef,
    setShowMobileMenu,
    setShowDesktopMoreMenu,
    onEncryptNote,
    viewLockedIds,
    setViewLockedIds,
  });

  const { handlePrintNote, handleExportNoteImage } = useNoteExport({ activeNote, t, editorHandleRef });
const moveToTrash = useCallback(async () => {
    // ������������Ự�����ʼǲ�����������վ������"�������ʼ�"����ɾ��
    if (!activeNote || activeNote.isLocked || activeNote.isTrashed || viewLockedIdsRef.current.has(activeNote.id)) return;
    haptic.heavy();
    const noteId = activeNote.id;
    const currentTabIndex = state.openNoteTabs.findIndex((tab) => tab.id === noteId);
    const nextTab = userPrefs.enableNoteTabs && currentTabIndex >= 0
      ? state.openNoteTabs[currentTabIndex + 1] || state.openNoteTabs[currentTabIndex - 1] || null
      : null;
    actions.setActiveNote(null);
    actions.removeNoteFromList(noteId);
    actions.removeNoteTab(noteId);
    if (nextTab) {
      void loadNote({
        noteId: nextTab.id,
        summary: {
          title: nextTab.title || t("editorTabs.noTitle"),
          notebookId: nextTab.notebookId,
          contentFormat: nextTab.contentFormat,
        },
        request: () => api.getNote(nextTab.id),
        onSuccess: (nextNote) => {
          actions.setActiveNote(nextNote);
          actions.openNoteTab({
            id: nextNote.id,
            title: nextNote.title,
            notebookId: nextNote.notebookId,
            workspaceId: nextNote.workspaceId,
            contentFormat: nextNote.contentFormat,
            isLocked: nextNote.isLocked,
            isTrashed: nextNote.isTrashed,
            updatedAt: nextNote.updatedAt,
          });
        },
      });
    }
    api.updateNote(noteId, { isTrashed: 1 } as any)
      .then(() => {
        actions.refreshNotebooks();
        // ˢ���б�������ǰ����"����վ"��ͼ�������ʼ���Ҫ�������֣�
        // ������ͼҲ������һ�£���֤������һ�¡�
        actions.refreshNotes();
      })
      .catch(console.error);
  }, [activeNote, actions, loadNote, state.openNoteTabs, t, userPrefs.enableNoteTabs]);

  // BLOCK-LINKS-JUMP-01: 打开笔记回调（用于笔记引用跳转）
  const handleOpenNote = useCallback(async (noteId: string) => {
    await loadNote({
      noteId,
      summary: { title: t("editor.noteLoading"), notebookId: "" },
      request: () => api.getNote(noteId),
      onSuccess: (note) => actions.setActiveNote(note),
    });
  }, [actions, loadNote, t]);

  const handleTagsChange = useCallback((tags: Tag[]) => {
    if (!activeNote) return;
    actions.updateActiveNote({ id: activeNote.id, tags });
    api.getTags().then(actions.setTags).catch(console.error);
  }, [activeNote, actions]);
  const handleOpenNoteRef = useRef(handleOpenNote);
  handleOpenNoteRef.current = handleOpenNote;
  const handleEditorOpenNote = useCallback((noteId: string) => handleOpenNoteRef.current(noteId), []);
  const handleTagsChangeRef = useRef(handleTagsChange);
  handleTagsChangeRef.current = handleTagsChange;
  const handleEditorTagsChange = useCallback((tags: Tag[]) => handleTagsChangeRef.current(tags), []);

  const noteAI = useNoteAI({ aiAvailable, activeNote, editorHandleRef, t, actions, state, collabYDocRef });
  const {
    setShowSummaryDialog,
    setShowMermaidDialog,
    handleAITitle,
    aiTitleLoading,
    handleAITags,
    aiTagsLoading,
    handleAISummary,
    aiSummaryLoading,
    handleAIMermaid,
    aiMermaidLoading,
  } = noteAI;

  const {
    currentPath,
    notebookTree,
    handleMoveToNotebook,
    handleAiClassify,
    aiClassifyLoading,
    aiSuggestions,
  } = useNoteOrganization({
    activeNote,
    actions,
    setShowMoveDropdown,
    t,
    aiAvailable,
    setShowSummaryDialog,
    setShowMermaidDialog,
    state,
  });

  // ���� �ʼǼ����йǼ��� ����
  // �ڵ���ʼ��б������ݻ�û����ǰ��ʾ����̬
  if (noteLoading && !activeNote) {
    return (
      <NoteLoadingSkeleton
        state={noteLoadingState}
        onRetry={() => { void retryNoteLoad(); }}
        onBack={() => actions.setMobileView("list")}
        loadingLabel={t("editor.noteLoading")}
        errorTitle={t("noteList.loadErrorTitle")}
        errorDescription={t("noteList.loadErrorDesc")}
        retryLabel={t("noteList.retryLoad")}
      />
    );
  }

  if (!activeNote) {
    return (
      <div className="flex-1 flex flex-col bg-app-bg transition-colors relative">
        {/* �ƶ��ˣ��������ذ�ť + ��ʾ��
            ������ԭ��̬�� `hidden md:flex` �����ݲ��������ƶ����е� editor ��ͼ��
            ���� activeNote ʱ��ĻһƬ�հף��û��Ҳ����ص��б�����ڣ�ϵͳ���ؼ�
            ��Ȼ�ܴ��� onBackToList���������û�/���Ƶ��������²���ֱ�ۣ���������
            ����"��ʼ�û��Ӧ"�����ﲹһ���ƶ��˿ɼ��ķ���������İ�����Ϊ���ס� */}
        <header data-adaptive-editor-empty-header className="flex items-center gap-2 px-3 py-2 border-b border-app-border bg-app-surface/50 md:hidden" style={{ paddingTop: 'calc(var(--safe-area-top) + 8px)' }}>
          <button
            data-adaptive-editor-back
            onClick={() => actions.setMobileView("list")}
            className="flex items-center text-accent-primary py-1.5 px-1.5 -ml-1.5 rounded-lg active:bg-app-hover"
          >
            <ChevronLeft size={24} />
            <span className="text-sm font-medium">{t('editor.back')}</span>
          </button>
        </header>
        <div className="flex-1 flex items-center justify-center px-6">
          {/* �����ԭ�п�̬�������Ӿ����䣩 */}
          <div className="text-center hidden md:flex flex-col items-center">
            <div className="relative mb-6">
              <div className="w-20 h-20 rounded-2xl bg-accent-primary/5 border border-accent-primary/10 flex items-center justify-center">
                <svg width="36" height="36" viewBox="0 0 24 24" fill="none" className="text-accent-primary/30">
                  <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  <polyline points="14,2 14,8 20,8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  <line x1="8" y1="13" x2="16" y2="13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                  <line x1="8" y1="17" x2="12" y2="17" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                </svg>
              </div>
              <div className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-accent-primary/10 border border-accent-primary/15 flex items-center justify-center">
                <span className="text-accent-primary/50 text-xs">?</span>
              </div>
            </div>
            <p className="text-tx-secondary text-sm font-medium mb-1">{t('editor.selectNote')}</p>
            <p className="text-tx-tertiary text-xs max-w-[220px] leading-relaxed">{t('editor.orCreateNew')}</p>
            <NewNoteHint />
          </div>
          {/* �ƶ��˼򻯿�̬�������� header ����ṩ�����ɵ㽻���� */}
          <div className="text-center md:hidden flex flex-col items-center">
            <div className="w-16 h-16 rounded-2xl bg-accent-primary/5 border border-accent-primary/10 flex items-center justify-center mb-4">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" className="text-accent-primary/30">
                <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                <polyline points="14,2 14,8 20,8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </div>
            <p className="text-tx-secondary text-sm font-medium mb-1">{t('editor.selectNote')}</p>
            <p className="text-tx-tertiary text-xs max-w-[240px] leading-relaxed">{t('editor.orCreateNew')}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <EditorToolbarHost>
    <>
      <MobileEditorToolbarPortal location="leading">
        {compactMobileEditing ? (
          <button
            data-adaptive-editor-back
            onClick={handleMobileBackToList}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-accent-primary active:bg-app-hover"
            aria-label={t('editor.back')}
          >
            <ChevronLeft size={21} />
          </button>
        ) : null}
      </MobileEditorToolbarPortal>
      <MobileEditorToolbarPortal location="trailing">
        {compactMobileEditing ? (
          <div className="flex items-center gap-1">
            <EditorSyncStatusBadge noteId={activeNote.id} remotePending={remotePendingNoteId === activeNote.id} />
            {!mobileLiteActive && !effectiveLocked && !isTrashed && <PluginInspector resource={{ type: "note", id: activeNote.id }} workspaceId={activeNote.workspaceId} />}
            {showMobileFocusToggle && (
              <Button
                type="button"
                data-note-workspace-focus-toggle={state.editorFullscreen ? "exit" : "enter"}
                data-note-workspace-focus-exit={state.editorFullscreen ? "" : undefined}
                variant="ghost"
                size="icon"
                className={cn(
                  "h-8 w-8 shrink-0",
                  state.editorFullscreen && "bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/15 hover:text-accent-primary",
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={toggleMobileEditorFullscreen}
                title={state.editorFullscreen ? t("workspaceLayout.exitFocus") : t("workspaceLayout.focus")}
                aria-label={state.editorFullscreen ? t("workspaceLayout.exitFocus") : t("workspaceLayout.focus")}
                aria-pressed={state.editorFullscreen}
              >
                {state.editorFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </Button>
            )}
            <Button
              data-mobile-note-menu-trigger
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={() => {
                const nextOpen = !showMobileMenu;
                if (nextOpen) window.dispatchEvent(new CustomEvent('nowen:close-search'));
                setShowMobileMenu(nextOpen);
                setShowMobileMoveMenu(false);
              }}
              aria-label={t('common.more')}
            >
              <MoreHorizontal size={17} />
            </Button>
          </div>
        ) : null}
      </MobileEditorToolbarPortal>
    <motion.div
      ref={editorPaneRootRef}
      key={activeNote.id}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: reduceMotion ? 0 : 0.15 }}
      className="flex-1 flex flex-col bg-app-bg overflow-hidden transition-colors relative"
    >
      {/* �ʼ��л� loading ���� */}
      <AnimatePresence>
        {noteLoading && (
          <motion.div
            key={`note-loading-${noteLoadingState.requestId}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.14, ease: "easeOut" }}
            className="absolute inset-0 z-50"
          >
            <NoteLoadingSkeleton
              mode="overlay"
              state={noteLoadingState}
              onRetry={() => { void retryNoteLoad(); }}
              onBack={() => actions.setMobileView("list")}
              loadingLabel={t("editor.noteLoading")}
              errorTitle={t("noteList.loadErrorTitle")}
              errorDescription={t("noteList.loadErrorDesc")}
              retryLabel={t("noteList.retryLoad")}
            />
          </motion.div>
        )}
      </AnimatePresence>
      {/* Mobile Editor Header �� iOS ���˫�нṹ
          �� 1 �У����� + ���м���ʼǱ�·����+ ͬ��״̬
          �� 2 �У���ǰ�ʼǱ��⣨�ضϣ�+ �ղ� + ����
          ˵����
            - С���������ޣ�ԭ��һ���� 5 ��ͼ�갴ť�Ѽ�ѹ���ҿ������ʼǱ�·������⣻
            - ��/�ö�����Ƶ���أ�Ų�� ? �˵����˵����ﷴӳ��ǰ״̬��
            - Presence ͷ����С�����岻���ƶ��˲���Ⱦ������˱����� */}
      <header
        data-mobile-editor-compact={compactMobileEditing ? "true" : "false"}
        data-mobile-lite-editor-header={mobileLiteActive ? "true" : undefined}
        className={cn("flex flex-col border-b border-app-border bg-app-surface/50 md:hidden", compactMobileEditing && "hidden")}
        style={{ paddingTop: 'var(--safe-area-top)' }}
      >
        {/* �� 1 �У����� + ���м + ͬ�� */}
        <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5">
          <button
            data-adaptive-editor-back
            onClick={handleMobileBackToList}
            className={cn(
              "flex items-center justify-center text-accent-primary rounded-lg active:bg-app-hover shrink-0",
              mobileLiteActive ? "h-11 w-11 -ml-1" : "py-1 px-1 -ml-1",
            )}
            aria-label={t('editor.back')}
          >
            <ChevronLeft size={22} />
          </button>
          {/* ���м������·�������һ�μӴ�ǿ���������ɹ�������ضϳ� "..."
              �������"�ƶ����ʼǱ�"�˵�������������м�ɵ��������һ�£� */}
          <button
            onClick={() => { setShowMobileMenu(true); setShowMobileMoveMenu(true); }}
            className="flex-1 min-w-0 flex items-center gap-1 text-xs text-tx-tertiary active:bg-app-hover rounded-md px-1.5 py-1 overflow-hidden"
            title={t('editor.moveToNotebook')}
          >
            {mobileLiteActive || mobileTitlePinned ? (
              <span className="min-w-0 truncate text-sm font-semibold text-tx-primary">
                {activeNote.title || t('editor.untitled')}
              </span>
            ) : currentPath.length > 0 ? (
              <span className="flex min-w-0 items-center gap-1 overflow-hidden">
                {currentPath.map((nb, idx) => {
                  const isLast = idx === currentPath.length - 1;
                  return (
                    <React.Fragment key={nb.id}>
                      {idx > 0 && <ChevronRight size={10} className="text-tx-tertiary/60 shrink-0" />}
                      <span className={cn("flex min-w-0 items-center gap-0.5", isLast ? "text-tx-secondary font-medium" : "shrink-0")}>
                        <span className="leading-none">{getNotebookIcon(nb.icon)}</span>
                        <span className={cn("truncate", isLast ? "max-w-[120px]" : "max-w-[64px]")}>{nb.name}</span>
                      </span>
                    </React.Fragment>
                  );
                })}
              </span>
            ) : (
              <span className="shrink-0 leading-none">{getNotebookIcon()}</span>
            )}
          </button>
          {/* 窄屏或大字体时让状态文字收缩，保留右侧菜单入口。 */}
          <EditorSyncIndicator onManualSync={handleManualSync} note={activeNote} />
          {/* 多设备同步状态：与上面的"保存状态"分开显示。
              本地写入成功就是"已保存"，同步失败只叫"等待同步"，
              绝不能让一次网络抖动显示成"保存失败"。
              Android 保留轻量文字，未开启同步时不渲染。 */}
          {!compactMobileEditing && !mobileLiteActive && (
            <EditorSyncStatusBadge
              className="min-w-0 shrink [&>span:last-child]:truncate"
              noteId={activeNote.id}
              remotePending={remotePendingNoteId === activeNote.id}
            />
          )}
          {!mobileLiteActive && (
            <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
              {activeNote.isLocked || isViewLocked ? <Lock size={12} className={activeNote.isLocked ? "text-orange-500" : "text-tx-tertiary"} /> : null}
              {activeNote.isPinned ? <Pin size={12} className="text-accent-primary fill-accent-primary" /> : null}
              {activeNote.isFavorite ? <Star size={12} className="text-amber-400 fill-amber-400" /> : null}
            </span>
          )}
          {!mobileLiteActive && !effectiveLocked && !isTrashed && <PluginInspector resource={{ type: "note", id: activeNote.id }} workspaceId={activeNote.workspaceId} />}
          {!mobileLiteActive && aiAvailable && canEditActiveNote && !effectiveLocked && !modeSwitching && ["markdown", "tiptap-json", "plaintext", "ppt-json"].includes(activeNote.contentFormat || "") && <Button
            data-editor-ai-entry="mobile"
            variant="ghost" size="icon" className="h-11 w-11 shrink-0 text-accent-primary"
            onMouseDown={event => event.preventDefault()}
            onClick={() => setShowAgent(value => !value)}
            aria-label={t("agent.title")} aria-expanded={showAgent} aria-controls="editor-ai-assistant"
            title={t("agent.title")}
          ><Sparkles size={17} /></Button>}
          {showMobileFocusToggle && (
            <Button
              type="button"
              data-note-workspace-focus-toggle={state.editorFullscreen ? "exit" : "enter"}
              data-note-workspace-focus-exit={state.editorFullscreen ? "" : undefined}
              variant="ghost"
              size="icon"
              className={cn(
                "shrink-0",
                mobileLiteActive ? "h-11 w-11" : "h-8 w-8",
                state.editorFullscreen && "bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/15 hover:text-accent-primary",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={toggleMobileEditorFullscreen}
              title={state.editorFullscreen ? t("workspaceLayout.exitFocus") : t("workspaceLayout.focus")}
              aria-label={state.editorFullscreen ? t("workspaceLayout.exitFocus") : t("workspaceLayout.focus")}
              aria-pressed={state.editorFullscreen}
            >
              {state.editorFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </Button>
          )}
          <Button
            data-mobile-note-menu-trigger
            variant="ghost"
            size="icon"
            className={cn("shrink-0", mobileLiteActive ? "h-11 w-11" : "h-8 w-8")}
            onClick={() => {
              const nextOpen = !showMobileMenu;
              if (nextOpen) window.dispatchEvent(new CustomEvent('nowen:close-search'));
              setShowMobileMenu(nextOpen);
              setShowMobileMoveMenu(false);
            }}
            aria-label={t('common.more')}
          >
            <MoreHorizontal size={mobileLiteActive ? 20 : 17} />
          </Button>
        </div>
      </header>

      {/* Mobile document actions popover: triggers live in breadcrumb or compact editor toolbar. */}
          <div className="absolute right-2 top-[calc(var(--safe-area-top)+2.75rem)] z-[60] shrink-0 md:hidden" ref={mobileMenuRef}>
            <Button
              data-mobile-note-menu-trigger
              variant="ghost"
              size="icon"
              className="hidden"
              onClick={() => {
                const nextOpen = !showMobileMenu;
                if (nextOpen) window.dispatchEvent(new CustomEvent('nowen:close-search'));
                setShowMobileMenu(nextOpen);
                setShowMobileMoveMenu(false);
              }}
            >
              <MoreHorizontal size={16} />
            </Button>
            {/* ������������˵� */}
            <AnimatePresence>
              {showMobileMenu && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: -4 }}
                  transition={{ duration: 0.12 }}
                  className="absolute top-0 right-0 mt-1 w-56 max-h-[calc(100dvh-9rem)] bg-app-elevated border border-app-border rounded-lg shadow-xl z-50 py-1 overflow-x-hidden overflow-y-auto overscroll-contain"
                  style={{
                    maxHeight: `calc(${noteMenuViewport.height}px - 9rem - env(safe-area-inset-bottom, 0px))`,
                    WebkitOverflowScrolling: "touch",
                  }}
                >
                  {!isTrashed && !isMobileLocalMode() && canEditActiveNote && (
                    <>
                      <div className="px-3 pt-1.5 pb-1 text-[10px] font-medium uppercase tracking-wide text-tx-tertiary">
                        {t("mobileLite.editorChildCreate.sectionTitle")}
                      </div>
                      <button
                        type="button"
                        data-mobile-editor-create-child-template=""
                        onClick={() => { void handleCreateChildFromTemplate(); }}
                        disabled={childCreateBusy}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                      >
                        <LayoutTemplate size={15} className="text-indigo-500" />
                        <span>{t("mobileLite.editorChildCreate.fromTemplate")}</span>
                      </button>
                      <button
                        type="button"
                        data-mobile-editor-create-child-note=""
                        onClick={() => { void handleCreateChildNote(); }}
                        disabled={childCreateBusy}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                      >
                        <FilePlus2 size={15} className="text-accent-primary" />
                        <span>{t("mobileLite.editorChildCreate.newNote")}</span>
                      </button>
                      <button
                        type="button"
                        data-mobile-editor-create-child-folder=""
                        onClick={() => { void handleCreateChildFolder(); }}
                        disabled={childCreateBusy}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                      >
                        <FolderPlus size={15} className="text-amber-500" />
                        <span>{t("mobileLite.editorChildCreate.newFolder")}</span>
                      </button>
                      <div className="h-px bg-app-border mx-2 my-1" />
                    </>
                  )}
                  {/* �ö� / ȡ���ö� */}
                  {!Capacitor.isNativePlatform() && activeNote.contentFormat !== "plaintext" && (
                    <EditorEncryptMenuButton
                      onClick={beginEncryption}
                      disabled={effectiveLocked || !canEditActiveNote}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                      label={t("encryptedConversion.title")}
                    />
                  )}
                  <button
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent('nowen:open-search'));
                      setShowMobileMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <Search size={15} className="text-tx-tertiary" />
                    <span>{t('editor.searchInNote')}</span>
                  </button>
                  <button
                    onClick={() => { toggleFavorite(); setShowMobileMenu(false); }}
                    disabled={isTrashed}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                  >
                    <Star size={15} className={cn(activeNote.isFavorite ? "text-amber-400 fill-amber-400" : "text-tx-tertiary")} />
                    <span>{activeNote.isFavorite ? t('editor.unfavoriteTooltip') : t('editor.favoriteTooltip')}</span>
                  </button>
                  <button
                    onClick={() => { toggleLock(); setShowMobileMenu(false); }}
                    disabled={isTrashed}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                  >
                    {effectiveLocked
                      ? <Lock size={15} className="text-orange-500" />
                      : <Unlock size={15} className="text-tx-tertiary" />}
                    <span>{effectiveLocked ? t('editor.unlockTooltip') : t('editor.lockTooltip')}</span>
                  </button>
                  <div className="h-px bg-app-border mx-2 my-0.5" />
                  <button
                    onClick={() => { togglePin(); setShowMobileMenu(false); }}
                    disabled={!!activeNote.isLocked || isTrashed}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                  >
                    <Pin size={15} className={cn(activeNote.isPinned ? "text-accent-primary fill-accent-primary" : "text-tx-tertiary")} />
                    <span>{activeNote.isPinned ? t('editor.unpinTooltip') : t('editor.pinTooltip')}</span>
                  </button>
                  <div className="h-px bg-app-border mx-2 my-0.5" />
                  {/* �ƶ��ʼǱ� */}
                  <button
                    onClick={() => {
                      revealKnowledgeTreeNote(activeNote.id, true, activeNote.notebookId);
                      setShowMobileMenu(false);
                    }}
                    disabled={isTrashed}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                  >
                    <Crosshair size={15} className="text-tx-tertiary" />
                    <span className="flex-1 text-left">{t("editorTabs.locateInTree")}</span>
                  </button>
                  <button
                    onClick={() => setShowMobileMoveMenu(!showMobileMoveMenu)}
                    disabled={isTrashed}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                  >
                    <FolderInput size={15} className="text-tx-tertiary" />
                    <span className="flex-1 text-left">{t('editor.moveToNotebook')}</span>
                    <ChevronRight size={14} className="text-tx-tertiary" />
                  </button>
                  {/* �ƶ��ʼǱ��Ӳ˵� */}
                  <AnimatePresence>
                    {showMobileMoveMenu && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="overflow-hidden border-t border-b border-app-border bg-app-bg/50"
                      >
                        <div className="max-h-56 overflow-auto py-1 px-1">
                          {notebookTree.map((nb) => (
                            <MoveTreeItem
                              key={nb.id}
                              notebook={nb}
                              depth={0}
                              currentId={activeNote.notebookId}
                              onSelect={(id) => {
                                handleMoveToNotebook(id);
                                setShowMobileMenu(false);
                                setShowMobileMoveMenu(false);
                              }}
                            />
                          ))}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                  {/* ��� */}
                  <button
                    onClick={() => {
                      setShowMobileOutline(true);
                      setShowMobileMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <ListTree size={15} className="text-tx-tertiary" />
                    <span>{t('editor.showOutline')}</span>
                  </button>
                  {readAloudSupported && !isEncryptedNoteFormat(activeNote.contentFormat) && (
                    <button
                      onClick={() => {
                        setReadAloudOpen((v) => !v);
                        setShowMobileMenu(false);
                      }}
                      disabled={!activeNote.contentText && !activeNote.title}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                    >
                      <Volume2 size={15} className={readAloudOpen ? "text-accent-primary" : "text-tx-tertiary"} />
                      <span>{readAloudOpen ? t("editor.stopReadAloud", { defaultValue: "停止语音朗读" }) : t("editor.readAloud", { defaultValue: "语音朗读正文" })}</span>
                    </button>
                  )}
                  <NoteThemeMenuSelect noteId={activeNote.id} disabled={!canWriteNote(activeNote)} />
                  <CjkTypographyMenuActions
                    mobile
                    disabled={!canEditActiveNote || effectiveLocked || isTrashed || modeSwitching || noteIsFullHtmlDoc}
                    onAction={applyCjkTypography}
                  />
                  {aiAvailable && (
                    <>
                      <div className="h-px bg-app-border mx-2 my-0.5" />
                      {/* AI ���ɱ��� */}
                      <button
                        onClick={() => {
                          handleAITitle();
                          setShowMobileMenu(false);
                        }}
                        disabled={aiTitleLoading || !activeNote.contentText || effectiveLocked}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                      >
                        {aiTitleLoading ? <Loader2 size={15} className="animate-spin text-violet-500" /> : <Type size={15} className="text-violet-500" />}
                        <span>{t('editor.aiGenerateTitle')}</span>
                      </button>
                      {/* AI �Ƽ���ǩ */}
                      <button
                        onClick={() => {
                          handleAITags();
                          setShowMobileMenu(false);
                        }}
                        disabled={aiTagsLoading || !activeNote.contentText || effectiveLocked}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                      >
                        {aiTagsLoading ? <Loader2 size={15} className="animate-spin text-violet-500" /> : <TagIcon size={15} className="text-violet-500" />}
                        <span>{t('editor.aiSuggestTags')}</span>
                      </button>
                      {/* AI �ܽ� */}
                      <button
                        onClick={() => {
                          handleAISummary();
                          setShowMobileMenu(false);
                        }}
                        disabled={aiSummaryLoading || !activeNote.contentText || effectiveLocked}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                      >
                        {aiSummaryLoading ? <Loader2 size={15} className="animate-spin text-violet-500" /> : <Sparkles size={15} className="text-violet-500" />}
                        <span>{t('editor.aiSummary')}</span>
                      </button>
                    </>
                  )}
                  <div className="h-px bg-app-border mx-2 my-0.5" />
                  {/* ���� */}
                  <button
                    onClick={() => {
                      setShowShareModal(true);
                      setShowMobileMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <Share2 size={15} className="text-emerald-500" />
                    <span>{t('editor.shareNote')}</span>
                  </button>
                  {/* �汾��ʷ */}
                  <button
                    onClick={() => {
                      setShowVersionHistory(true);
                      setShowMobileMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <History size={15} className="text-violet-500" />
                    <span>{t('editor.versionHistory')}</span>
                  </button>
                  {/* ���� */}
                  <button
                    onClick={() => {
                      setShowCommentPanel(true);
                      setShowMobileMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <MessageCircle size={15} className="text-blue-500" />
                    <span>{t('editor.noteComments')}</span>
                  </button>
                  {supportsNovelStudio && (
                    <button
                      onClick={() => {
                        changeNovelStudio(true);
                        setShowMobileMenu(false);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                    >
                      <BookOpenText size={15} className="text-accent-primary" />
                      <span>{t("novelStudio.title")}</span>
                    </button>
                  )}
                  {/* 反向链接 BACKLINKS-02 */}
                  <button
                    onClick={() => {
                      setShowBacklinksPanel(true);
                      setShowMobileMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <Link2 size={15} className="text-emerald-500" />
                    <span>{t("editor.backlinks")}</span>
                    {!backlinksLoading && backlinksCount !== null && backlinksCount > 0 && (
                      <span className="ml-auto text-xs text-tx-tertiary">{backlinksCount}</span>
                    )}
                  </button>
                  {/* ����Ŀ¼ */}
                  <button
                    onClick={() => {
                      setShowAttachmentsPanel(true);
                      setShowMobileMenu(false);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <Paperclip size={15} className="text-amber-500" />
                    <span>{t('editor.attachments')}</span>
                  </button>
                  {canSplitDocument && onSplitDocument && (
                    <button
                      onClick={() => {
                        onSplitDocument();
                        setShowMobileMenu(false);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                    >
                      <Scissors size={15} className="text-accent-primary" />
                      <span>{t("auditI18n.splitDocument")}</span>
                    </button>
                  )}
                  {mightContainHtmlAttachmentLinks(activeNote.content) && (
                    <button
                      onClick={() => {
                        requestHtmlAttachmentConvert({ noteId: activeNote.id });
                        setShowMobileMenu(false);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                    >
                      <FileCode size={15} className="text-amber-500" />
                      <span>{t("htmlAttachmentNotes.splitMenu")}</span>
                    </button>
                  )}
                  {/* HTML Ԥ�� / �༭�л����� HTML Ƭ�αʼ���ʾ����ȫ��¡��֧�ֱ༭�� */}
                  {noteIsHtml && (!htmlPreviewMode || (canEditActiveNote && !effectiveLocked)) && (
                    <>
                      <div className="h-px bg-app-border mx-2 my-0.5" />
                      <button
                        onClick={async () => {
                          setShowMobileMenu(false);
                          await handleToggleHtmlPreviewMode();
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                      >
                        {htmlPreviewMode ? <Pencil size={15} className="text-amber-500" /> : <Eye size={15} className="text-blue-500" />}
                        <span>{htmlPreviewMode ? t("editor.htmlPreview.switchToEdit") : t("editor.htmlPreview.switchToPreview")}</span>
                      </button>
                    </>
                  )}
                  {canConvertToHtml && (
                    <button
                      onClick={() => { setShowMobileMenu(false); void requestConvertToHtml(); }}
                      disabled={!canEditActiveNote || effectiveLocked || modeSwitching || isLargeRichTextSafeNote(activeNote)}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors disabled:opacity-40"
                    >
                      <FileCode size={15} className="text-rose-500" />
                      <span>{t("htmlNoteFormat.convertToHtml")}</span>
                    </button>
                  )}
                  <div className="h-px bg-app-border mx-2 my-0.5" />
                  <button
                    onClick={() => { setShowMobileMenu(false); handlePrintNote(); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <Printer size={15} className="text-tx-tertiary" />
                    <span>{t("note.print")}</span>
                  </button>
                  {/* NOTE-IMAGE-EXPORT-01: 导出为图片 */}
                  <button
                    onClick={() => { setShowMobileMenu(false); handleExportNoteImage("png"); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <Image size={15} className="text-tx-tertiary" />
                    <span>{t("note.exportAsPng")}</span>
                  </button>
                  <button
                    onClick={() => { setShowMobileMenu(false); handleExportNoteImage("jpg"); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary active:bg-app-hover transition-colors"
                  >
                    <Image size={15} className="text-tx-tertiary" />
                    <span>{t("note.exportAsJpg")}</span>
                  </button>
                  <div className="h-px bg-app-border mx-2 my-0.5" />
                  {/* ɾ���ʼ� */}
                  <button
                    onClick={() => {
                      moveToTrash();
                      setShowMobileMenu(false);
                    }}
                    disabled={effectiveLocked}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-red-500 active:bg-red-50 dark:active:bg-red-900/20 transition-colors disabled:opacity-40"
                  >
                    <Trash2 size={15} />
                    <span>{t('editor.trashTooltip')}</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

      {/* Mobile Outline Panel */}
      <MobileOutlinePanel
        showMobileOutline={showMobileOutline}
        t={t}
        setShowMobileOutline={setShowMobileOutline}
        headingsStore={headingsStore}
        scrollToRef={scrollToRef}
      />

      {/* Desktop Editor Header */}
      <div
        data-desktop-drag-region=""
        data-yields-to-keyboard=""
        className="hidden md:flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3 xl:px-4 py-2 border-b border-app-border bg-app-surface/30 transition-colors"
      >
        {/* 两组的最小宽度正好放得下各自的按钮：分屏变窄时先缩短保存状态，再放不下就换行，不和对面叠在一起。 */}
        <div className={cn("flex flex-1 items-center gap-1.5", navHistory.canGoBack || navHistory.canGoForward ? "min-w-[12.75rem]" : "min-w-[9rem]")}>
          {(navHistory.canGoBack || navHistory.canGoForward) && (
            <div className="flex shrink-0 items-center gap-0.5 mr-0.5" data-note-nav-history="">
              <button
                type="button"
                data-note-nav-back=""
                disabled={!navHistory.canGoBack}
                onClick={() => void navigateNoteHistory("back")}
                className="flex h-6 w-6 items-center justify-center rounded-md text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary disabled:opacity-30 disabled:pointer-events-none"
                title={(() => {
                  const key = formatShortcutForCommand("navigate-back");
                  const base = navHistory.backEntry?.title
                    ? `${t("shortcutsSettings.commands.navigate-back.label")}：${navHistory.backEntry.title}`
                    : t("shortcutsSettings.commands.navigate-back.label");
                  return key ? `${base} (${key})` : base;
                })()}
                aria-label={t("shortcutsSettings.commands.navigate-back.label")}
              >
                <ArrowLeft size={13} />
              </button>
              <button
                type="button"
                data-note-nav-forward=""
                disabled={!navHistory.canGoForward}
                onClick={() => void navigateNoteHistory("forward")}
                className="flex h-6 w-6 items-center justify-center rounded-md text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary disabled:opacity-30 disabled:pointer-events-none"
                title={(() => {
                  const key = formatShortcutForCommand("navigate-forward");
                  const base = navHistory.forwardEntry?.title
                    ? `${t("shortcutsSettings.commands.navigate-forward.label")}：${navHistory.forwardEntry.title}`
                    : t("shortcutsSettings.commands.navigate-forward.label");
                  return key ? `${base} (${key})` : base;
                })()}
                aria-label={t("shortcutsSettings.commands.navigate-forward.label")}
              >
                <ArrowRight size={13} />
              </button>
              <div className="mx-0.5 h-3.5 w-px bg-app-border" />
            </div>
          )}
          <div className="relative min-w-0 flex-1">
          <button
            onClick={() => setShowMoveDropdown(!showMoveDropdown)}
            className="flex min-w-0 max-w-full items-center gap-1 overflow-hidden text-xs text-tx-tertiary hover:text-tx-secondary transition-colors rounded-md px-1.5 py-1 hover:bg-app-hover"
            title={t('editor.moveToNotebook')}
          >
            {currentPath.length > 0 ? (
              <span className="flex min-w-0 items-center gap-1 overflow-hidden">
                {currentPath.map((nb, idx) => {
                  const isLast = idx === currentPath.length - 1;
                  // ĩ�������������ضϣ�min-w-0 + ���� shrink-0�����м�α��ֽ��ղ�����
                  // ֮ǰ���жζ��� shrink-0 + truncate������ truncate ʧЧ�������� emoji/��ͷ�Ӿ��ص�
                  return (
                    <React.Fragment key={nb.id}>
                      {idx > 0 && <ChevronRight size={11} className="text-tx-tertiary/60 shrink-0" />}
                      <span
                        className={cn(
                          "flex items-center gap-1",
                          isLast ? "min-w-0 text-tx-secondary font-medium" : "shrink-0"
                        )}
                      >
                        <span className="shrink-0 leading-none">{getNotebookIcon(nb.icon)}</span>
                        <span className={cn("truncate", isLast ? "max-w-[180px]" : "max-w-[120px]")}>
                          {nb.name}
                        </span>
                      </span>
                    </React.Fragment>
                  );
                })}
              </span>
            ) : (
              <span className="shrink-0 leading-none">{getNotebookIcon()}</span>
            )}
            <ChevronDown size={12} className="shrink-0 ml-0.5" />
          </button>
          {showMoveDropdown && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowMoveDropdown(false)} />
              <div
                ref={moveDropdownRef}
                        className="absolute top-full left-0 mt-1 w-72 bg-white dark:bg-zinc-950 border border-app-border rounded-lg shadow-xl z-50 py-1 max-h-96 overflow-auto"
                style={{ animation: "contextMenuIn 0.12s ease-out" }}
              >
                {/* ���� P3��AI ������� ����
                    ���ڶ�������λ�ã����������� �� չʾ���� �� ������ƶ���
                    ���鲻����"ȫ���ʼǱ�"��ѡ�б����û����ֶ��߹��档 */}
                {aiAvailable && (
                  <div className="px-2 pt-1 pb-0.5">
                    <button
                      onClick={handleAiClassify}
                      disabled={aiClassifyLoading}
                      className="w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded-md text-violet-600 dark:text-violet-400 hover:bg-violet-50 dark:hover:bg-violet-500/10 disabled:opacity-50 disabled:cursor-wait transition-colors"
                      title={t('editor.aiClassifyTip') || "���ڱʼ������Ƽ�Ŀ��ʼǱ�"}
                    >
                      {aiClassifyLoading ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <Sparkles size={12} />
                      )}
                      <span className="flex-1 text-left">
                        {aiClassifyLoading
                          ? (t('editor.aiClassifyLoading') || "AI ���ڷ�����")
                          : (t('editor.aiClassifyAction') || "AI �������")}
                      </span>
                    </button>
                    {aiSuggestions && aiSuggestions.length > 0 && (
                      <div className="mt-1 pl-1 border-l-2 border-violet-200 dark:border-violet-500/30 ml-1.5 flex flex-col gap-0.5">
                        {aiSuggestions.map((s) => (
                          <button
                            key={s.notebookId}
                            onClick={() => handleMoveToNotebook(s.notebookId)}
                            className="group w-full flex items-start gap-2 px-2 py-1.5 text-xs rounded-md hover:bg-violet-50 dark:hover:bg-violet-500/10 transition-colors text-left"
                            title={s.reason || s.path}
                          >
                            <FolderInput size={11} className="mt-0.5 shrink-0 text-violet-500" />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-tx-primary group-hover:text-violet-600 dark:group-hover:text-violet-400">
                                  {s.path}
                                </span>
                                <span className="shrink-0 text-[10px] text-violet-500/80 font-mono">
                                  {Math.round(s.confidence * 100)}%
                                </span>
                              </div>
                              {s.reason && (
                                <div className="text-[10px] text-tx-tertiary truncate mt-0.5">
                                  {s.reason}
                                </div>
                              )}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="px-3 py-1.5 mt-1 text-[10px] font-medium text-tx-tertiary border-t border-b border-app-border">
                  {t('editor.moveToLabel')}
                </div>
                <div className="px-1 pb-1 pt-1">
                  {notebookTree.map((nb) => (
                    <MoveTreeItem
                      key={nb.id}
                      notebook={nb}
                      depth={0}
                      currentId={activeNote.notebookId}
                      onSelect={handleMoveToNotebook}
                    />
                  ))}
                </div>
              </div>
            </>
          )}
          </div>
          {!isTrashed && (
            <button
              type="button"
              data-editor-locate-in-tree=""
              onClick={() => revealKnowledgeTreeNote(activeNote.id, true, activeNote.notebookId)}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
              title={t("editorTabs.locateInTree")}
              aria-label={t("editorTabs.locateInTree")}
            >
              <Crosshair size={13} />
            </button>
          )}
          <NoteColorMarkPicker
            value={activeNote.colorMark}
            disabled={effectiveLocked || activeNote.isTrashed === 1 || !canWriteNote(activeNote)}
            onChange={setNoteColorMark}
          />
          {activeNote.contentFormat === "plaintext" ? <span className="text-xs text-tx-secondary">TXT</span>
            : isOfficeNote(activeNote) ? <span className="shrink-0 text-xs text-tx-secondary">{t(NOTE_VISUAL_META[resolveNoteVisualKind(activeNote)].labelKey)}</span> : (() => {
            const isLargeRichTextSafe = isLargeRichTextSafeNote(activeNote);
            const isDisplayMarkdown = activeNote.contentFormat === "markdown";
            return <button
            type="button"
            data-note-format-switch=""
            disabled={modeSwitching || effectiveLocked || noteIsHtml || isLargeRichTextSafe || !canWriteNote(activeNote)}
            onClick={async () => {
              const targetFormat = isDisplayMarkdown ? "tiptap-json" : "markdown";
              const targetLabel = targetFormat === "markdown" ? t("note.format.markdown") : t("note.format.richText");
              const ok = await confirm({
                title: t("note.format.convertTitle", { target: targetLabel }),
                description: t("note.format.convertDesc"),
                confirmText: t("note.format.convertConfirm"),
                cancelText: t("common.cancel", { defaultValue: "取消" }),
              });
              if (!ok) return;
              await convertActiveNoteFormat({ noteId: activeNote.id, targetFormat });
            }}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
              isDisplayMarkdown
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/15"
                : "border-app-border bg-app-hover text-tx-tertiary hover:bg-app-active hover:text-tx-secondary",
            )}
            title={isDisplayMarkdown ? t("note.format.convertToRichText") : t("note.format.convertToMarkdown")}
            aria-label={isDisplayMarkdown ? t("note.format.convertToRichText") : t("note.format.convertToMarkdown")}
          >
            {isDisplayMarkdown ? <FileCode size={11} /> : <FileText size={11} />}
            {isDisplayMarkdown ? t("note.format.markdownShort") : t("note.format.richTextShort")}
          </button>;
          })()}
        </div>

        {/* Sync Indicator + Grouped Actions */}
        <div className="ml-auto flex min-w-0 max-w-max flex-[1_1_19.5rem] items-center gap-1.5">
          {/* ͬ��״̬ */}
          <EditorSyncIndicator
            onManualSync={handleManualSync}
            note={activeNote}
          />

          <div className="h-4 w-px shrink-0 bg-app-border" />

          {/* �༭������ */}
          <div className="flex shrink-0 items-center gap-0.5 bg-app-hover/50 rounded-lg px-1 py-0.5">
            <Button
              variant="ghost" size="icon" className="h-7 w-7 rounded-md"
              onClick={toggleLock}
              title={effectiveLocked ? t('editor.unlockTooltip') : t('editor.lockTooltip')}
            >
              {effectiveLocked
                ? <Lock size={14} className={activeNote.isLocked ? "text-orange-500" : "text-tx-tertiary"} />
                : <Unlock size={14} />}
            </Button>
            <Button
              variant="ghost" size="icon" className="h-7 w-7 rounded-md"
              onClick={togglePin}
              title={activeNote.isPinned ? t('editor.unpinTooltip') : t('editor.pinTooltip')}
            >
              <Pin size={14} className={cn(activeNote.isPinned && "text-accent-primary fill-accent-primary")} />
            </Button>
            <Button
              variant="ghost" size="icon" className="h-7 w-7 rounded-md"
              onClick={toggleFavorite}
              title={activeNote.isFavorite ? t('editor.unfavoriteTooltip') : t('editor.favoriteTooltip')}
            >
              <Star size={14} className={cn(activeNote.isFavorite && "text-amber-400 fill-amber-400")} />
            </Button>
          </div>

          {/* ���� */}
          <Button
            variant="ghost" size="icon" className="h-7 w-7 shrink-0"
            onClick={() => setShowShareModal(true)}
            title={t('editor.shareNote')}
          >
            <Share2 size={14} className="text-emerald-500" />
          </Button>

          {supportsNovelStudio && (
            <Button
              variant="ghost" size="icon" className={cn("h-7 w-7 shrink-0", showNovelStudio && "bg-accent-primary/10")}
              onMouseDown={event => event.preventDefault()}
              onClick={() => changeNovelStudio(!showNovelStudio)}
              title={t("novelStudio.title")}
              aria-label={t("novelStudio.title")} aria-expanded={showNovelStudio} aria-controls="novel-studio-panel"
            >
              <BookOpenText size={14} className="text-accent-primary" />
            </Button>
          )}

          <PluginEditorPanelButtons />

          <Button
            variant="ghost" size="icon" className="relative h-7 w-7 shrink-0"
            onClick={() => setShowBacklinksPanel(true)}
            title={t("editor.backlinks")}
          >
            <Link2 size={14} className="text-emerald-500" />
            {!backlinksLoading && backlinksCount !== null && backlinksCount > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-emerald-500 px-0.5 text-[9px] leading-none text-white">
                {backlinksCount > 99 ? "99+" : backlinksCount}
              </span>
            )}
          </Button>

          {noteIsHtml && (!htmlPreviewMode || (canEditActiveNote && !effectiveLocked)) && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              onClick={handleToggleHtmlPreviewMode}
              title={htmlPreviewMode ? t("editor.htmlPreview.switchToEditTooltip") : t("editor.htmlPreview.switchToPreviewTooltip")}
              aria-label={htmlPreviewMode ? t("editor.htmlPreview.switchToEdit") : t("editor.htmlPreview.switchToPreview")}
            >
              {htmlPreviewMode
                ? <Pencil size={14} className="text-amber-500" />
                : <Eye size={14} className="text-blue-500" />}
            </Button>
          )}

          {aiAvailable && (
            <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-violet-500/5 px-1 py-0.5 dark:bg-violet-500/10">
              {canEditActiveNote && !effectiveLocked && !modeSwitching && ["markdown", "tiptap-json", "plaintext", "ppt-json"].includes(activeNote.contentFormat || "") && <Button
                data-editor-ai-entry="desktop"
                variant="ghost" size="sm" className={cn("h-7 gap-1.5 rounded-md px-2 text-accent-primary hover:text-accent-primary max-lg:w-7 max-lg:px-0", showAgent && "bg-accent-primary/10")}
                onMouseDown={event => event.preventDefault()}
                onClick={() => setShowAgent(value => !value)}
                aria-label={t("agent.title")} aria-expanded={showAgent} aria-controls="editor-ai-assistant"
                title={t("agent.title")}
              ><Sparkles size={14} /><span className="hidden lg:inline">{t("agent.title")}</span></Button>}
              <Button
                variant="ghost" size="icon" className="h-7 w-7 rounded-md"
                onClick={handleAITitle}
                disabled={aiTitleLoading || !activeNote.contentText || effectiveLocked}
                title={t('editor.aiGenerateTitle')}
              >
                {aiTitleLoading ? <Loader2 size={14} className="animate-spin text-violet-500" /> : <Type size={14} className="text-violet-500" />}
              </Button>
              <Button
                variant="ghost" size="icon" className="h-7 w-7 rounded-md"
                onClick={handleAITags}
                disabled={aiTagsLoading || !activeNote.contentText || effectiveLocked}
                title={t('editor.aiSuggestTags')}
              >
                {aiTagsLoading ? <Loader2 size={14} className="animate-spin text-violet-500" /> : <TagIcon size={14} className="text-violet-500" />}
              </Button>
            </div>
          )}

          {state.editorFullscreen && (
            <Button
              data-note-workspace-focus-exit=""
              variant="ghost"
              size="icon"
              className="order-last h-7 w-7 shrink-0 bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/15 hover:text-accent-primary"
              onClick={exitEditorFullscreen}
              title={t("workspaceLayout.exitFocus")}
              aria-label={t("workspaceLayout.exitFocus")}
            >
              <Minimize2 size={14} />
            </Button>
          )}

          {/* �༭��ģʽ�л���MD / Tiptap�� */}
          {/*
            ����Ѷ���ͨ�û����أ����ļ����� SHOW_EDITOR_MODE_TOGGLE ע�ͣ���
            URL `?md=1|0` ��Ȼ��Ч��toggleEditorMode ����Э�鱣�����·���

            disabled ������
              - �� modeSwitching�������л��У��������롣
            ���� collabSynced��
              ���ڰ汾���� `collabReady && !collabSynced` ʱ���ð�ť + ��ʾ"Эͬ
              ����ͬ����"tooltip����ʵ�ⷢ�ֲ��ֻ����� collabSynced ���ɿ���ͣ����
              false������ realtime δ��ͨ��provider ��̬�������� y:sync ��ʧ����
              ���°�ť���û����޷��л� RTE ���� ���Ǳ�"���ж���"�����ص��������⡣
              �����ı���������� `toggleEditorMode` ��ͷ�����Ϸ� �� ��ڣ���
                if (collabReadyRef.current && !collabSyncedRef.current) {
                  toast.error(...); return;
                }
              ��ť���ֿɵ������ CRDT ��δ sync ֻ�� toast ��ִ���л���sync ��ɺ�
              �ٵ㼴��˳���л�����Զ��������"��ť����"����״̬��
          */}
          {SHOW_EDITOR_MODE_TOGGLE && activeNote.contentFormat !== "plaintext" && (
            <button
              onClick={toggleEditorMode}
              disabled={modeSwitching}
              title={
                modeSwitching
                  ? t("editor.modeSwitch.switching")
                  : editorMode === "md"
                  ? t("editor.modeSwitch.toTiptap")
                  : t("editor.modeSwitch.toMd")
              }
              className={cn(
                "flex items-center gap-1 h-7 px-1.5 rounded-md text-[10px] font-mono font-medium transition-colors border",
                editorMode === "md"
                  ? "bg-accent-primary/10 text-accent-primary border-accent-primary/30 hover:bg-accent-primary/15"
                  : "bg-app-hover text-tx-tertiary border-app-border hover:text-tx-secondary hover:bg-app-active",
                modeSwitching && "opacity-50 cursor-not-allowed"
              )}
            >
              <FileCode size={12} />
              <span>{editorMode === "md" ? "MD" : "RTE"}</span>
            </button>
          )}

          {!state.editorFullscreen && (
            <Button
              data-editor-outline-toggle="desktop-toolbar"
              variant="ghost"
              size="icon"
              className={cn(
                "h-7 w-7 shrink-0",
                showDesktopOutline && "bg-accent-primary/10 text-accent-primary",
              )}
              onClick={() => setShowOutline((open) => !open)}
              title={showDesktopOutline ? t('editor.hideOutline') : t('editor.showOutline')}
              aria-label={showDesktopOutline ? t('editor.hideOutline') : t('editor.showOutline')}
              aria-pressed={showDesktopOutline}
            >
              <ListTree size={14} />
            </Button>
          )}

          {!effectiveLocked && !isTrashed && <PluginInspector resource={{ type: "note", id: activeNote.id }} workspaceId={activeNote.workspaceId} />}
          {(!userPrefs.enableNoteTabs || state.openNoteTabs.length === 0 || state.editorSplit) && (
            <EditorToolbarExpandSlot location="header" />
          )}
          <div data-editor-more-menu="desktop" className="relative shrink-0" ref={desktopMoreMenuRef}>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => setShowDesktopMoreMenu((open) => !open)}
              title={t("tiptap.moreMenu") || "更多"}
              aria-label={t("tiptap.moreMenu") || "更多"}
            >
              <MoreHorizontal size={14} />
            </Button>
            <AnimatePresence>
              {showDesktopMoreMenu && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: -4 }}
                  transition={{ duration: 0.12 }}
                  className="absolute right-0 top-full z-50 mt-1 w-72 overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border border-app-border bg-app-elevated py-1 shadow-xl"
                  style={{ maxHeight: `calc(${noteMenuViewport.height}px - 6rem - env(safe-area-inset-bottom, 0px))` }}
                >
                  <div className="px-3 py-2 border-b border-app-border">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-tx-tertiary">
                      <span>{activeNote.contentFormat === "plaintext" ? t("note.format.plainText") : isOfficeNote(activeNote) ? t(NOTE_VISUAL_META[resolveNoteVisualKind(activeNote)].labelKey) : activeNote.contentFormat === "markdown" ? t('note.format.markdown') : t('note.format.richText')}</span>
                      {noteIsHtml && <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-blue-600">HTML</span>}
                    </div>
                    <div className="mt-1">
                      <PresenceBar users={presenceUsers} isConnected={isConnected} />
                    </div>
                  </div>

                  <button
                    onClick={() => {
                      revealKnowledgeTreeNote(activeNote.id, true, activeNote.notebookId);
                      setShowDesktopMoreMenu(false);
                    }}
                    disabled={isTrashed}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors disabled:opacity-40"
                  >
                    <Crosshair size={15} className="text-tx-tertiary" />
                    <span>{t("editorTabs.locateInTree")}</span>
                  </button>
                  <button
                    onClick={() => { setShowMoveDropdown(true); setShowDesktopMoreMenu(false); }}
                    disabled={isTrashed}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors disabled:opacity-40"
                  >
                    <FolderInput size={15} className="text-tx-tertiary" />
                    <span>{t('editor.moveToNotebook')}</span>
                  </button>
                  {!Capacitor.isNativePlatform() && activeNote.contentFormat !== "plaintext" && (
                    <EditorEncryptMenuButton
                      onClick={beginEncryption}
                      disabled={effectiveLocked || !canEditActiveNote}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors disabled:opacity-40"
                      label={t("encryptedConversion.title")}
                    />
                  )}
                  <button
                    onClick={() => { setShowAttachmentsPanel(true); setShowDesktopMoreMenu(false); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                  >
                    <Paperclip size={15} className="text-amber-500" />
                    <span>{t('editor.attachments')}</span>
                  </button>
                  {readAloudSupported && !isEncryptedNoteFormat(activeNote.contentFormat) && (
                    <button
                      onClick={() => {
                        setReadAloudOpen((v) => !v);
                        setShowDesktopMoreMenu(false);
                      }}
                      disabled={!activeNote.contentText && !activeNote.title}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors disabled:opacity-40"
                    >
                      <Volume2 size={15} className={readAloudOpen ? "text-accent-primary" : "text-sky-500"} />
                      <span>{readAloudOpen ? t("editor.stopReadAloud", { defaultValue: "停止语音朗读" }) : t("editor.readAloud", { defaultValue: "语音朗读正文" })}</span>
                    </button>
                  )}
                  <NoteThemeMenuSelect noteId={activeNote.id} disabled={!canWriteNote(activeNote)} />
                  <CjkTypographyMenuActions
                    disabled={!canEditActiveNote || effectiveLocked || isTrashed || modeSwitching || noteIsFullHtmlDoc}
                    onAction={applyCjkTypography}
                  />
                  {canSplitDocument && onSplitDocument && (
                    <button
                      onClick={() => { onSplitDocument(); setShowDesktopMoreMenu(false); }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                    >
                      <Scissors size={15} className="text-accent-primary" />
                      <span>{t("auditI18n.splitDocument")}</span>
                    </button>
                  )}
                  {mightContainHtmlAttachmentLinks(activeNote.content) && (
                    <button
                      onClick={() => { requestHtmlAttachmentConvert({ noteId: activeNote.id }); setShowDesktopMoreMenu(false); }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                    >
                      <FileCode size={15} className="text-amber-500" />
                      <span>{t("htmlAttachmentNotes.splitMenu")}</span>
                    </button>
                  )}

                  <div className="h-px bg-app-border mx-2 my-0.5" />
                  <button
                    onClick={() => { setShowVersionHistory(true); setShowDesktopMoreMenu(false); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                  >
                    <History size={15} className="text-violet-500" />
                    <span>{t('editor.versionHistory')}</span>
                  </button>
                  <button
                    onClick={() => { setShowCommentPanel(true); setShowDesktopMoreMenu(false); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                  >
                    <MessageCircle size={15} className="text-blue-500" />
                    <span>{t('editor.noteComments')}</span>
                  </button>

                  <div className="h-px bg-app-border mx-2 my-0.5" />
                  <button
                    onClick={() => { handlePrintNote(); setShowDesktopMoreMenu(false); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                  >
                    <Printer size={15} className="text-tx-tertiary" />
                    <span>{t("note.print")}</span>
                  </button>
                  <button
                    onClick={() => { handleExportNoteImage("png"); setShowDesktopMoreMenu(false); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                  >
                    <Image size={15} className="text-tx-tertiary" />
                    <span>{t("note.exportAsPng")}</span>
                  </button>
                  <button
                    onClick={() => { handleExportNoteImage("jpg"); setShowDesktopMoreMenu(false); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                  >
                    <Image size={15} className="text-tx-tertiary" />
                    <span>{t("note.exportAsJpg")}</span>
                  </button>

                  {noteIsHtml && (!htmlPreviewMode || (canEditActiveNote && !effectiveLocked)) && (
                    <>
                      <div className="h-px bg-app-border mx-2 my-0.5" />
                      <button
                        onClick={async () => {
                          setShowDesktopMoreMenu(false);
                          await handleToggleHtmlPreviewMode();
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors"
                      >
                        {htmlPreviewMode ? <Pencil size={15} className="text-amber-500" /> : <Eye size={15} className="text-blue-500" />}
                        <span>{htmlPreviewMode ? t("editor.htmlPreview.switchToEdit") : t("editor.htmlPreview.switchToPreview")}</span>
                      </button>
                    </>
                  )}
                  {canConvertToHtml && (
                    <button
                      onClick={() => { setShowDesktopMoreMenu(false); void requestConvertToHtml(); }}
                      disabled={!canEditActiveNote || effectiveLocked || modeSwitching || isLargeRichTextSafeNote(activeNote)}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors disabled:opacity-40"
                    >
                      <FileCode size={15} className="text-rose-500" />
                      <span>{t("htmlNoteFormat.convertToHtml")}</span>
                    </button>
                  )}

                  {aiAvailable && (
                    <>
                      <div className="h-px bg-app-border mx-2 my-0.5" />
                      <button
                        onClick={() => { handleAISummary(); setShowDesktopMoreMenu(false); }}
                        disabled={aiSummaryLoading || !activeNote.contentText || effectiveLocked}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors disabled:opacity-40"
                      >
                        {aiSummaryLoading ? <Loader2 size={15} className="animate-spin text-violet-500" /> : <Sparkles size={15} className="text-violet-500" />}
                        <span>{t('editor.aiSummary')}</span>
                      </button>
                      <button
                        onClick={() => { handleAIMermaid("mermaid_mindmap"); setShowDesktopMoreMenu(false); }}
                        disabled={aiMermaidLoading || !activeNote.contentText || effectiveLocked}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-tx-secondary hover:bg-app-hover transition-colors disabled:opacity-40"
                      >
                        {aiMermaidLoading ? <Loader2 size={15} className="animate-spin text-violet-500" /> : <Network size={15} className="text-violet-500" />}
                        <span>{t('editor.aiGenMindMap')}</span>
                      </button>
                    </>
                  )}

                  <div className="h-px bg-app-border mx-2 my-0.5" />
                  <button
                    onClick={() => { moveToTrash(); setShowDesktopMoreMenu(false); }}
                    disabled={effectiveLocked}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors disabled:opacity-40"
                  >
                    <Trash2 size={15} />
                    <span>{t('editor.trashTooltip')}</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

        </div>
      </div>

      {userPrefs.enableNoteTabs && !state.editorSplit && !mobileLiteActive && <NoteTabsBar />}

      {/* Editor (HTML Ԥ�� / MD / Tiptap ��ģʽ����) + Outline */}
      <div className="flex-1 flex overflow-hidden">
        <div className="note-theme-surface flex-1 overflow-hidden relative" data-note-id={activeNote.id} data-collab-synced={collabYDoc ? "true" : "false"}>
          {/* Phase 2: ʵʱЭ����������� / Զ�̸��� / Զ��ɾ�������� absolute ���㣬��ռ�ĵ���������ҳ�涶�� */}
          {pendingDraft ? (
            <div
              className="absolute top-2 left-2 right-2 z-30 px-3 py-2 rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100 shadow-sm flex items-center justify-between gap-2"
              role="alert"
            >
              <div className="text-sm leading-snug">
{t("editor.draftFound") || "检测到未保存的修改"}
                <span className="ml-2 opacity-70">
                  ({formatAppDateTime(pendingDraft.savedAt)})
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {canRestoreDraft && <Button
                  size="sm"
                  variant="default"
                  className="h-7 px-2 text-xs"
                  onClick={handleRestoreDraft}
                >
{t("editor.draftRestore") || "恢复"}
                </Button>}
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={handleCopyDraft}>
                  {t("common.copy")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={handleDiscardDraft}
                >
{t("editor.draftDiscard") || "丢弃"}
                </Button>
              </div>
            </div>
          ) : null}
          {/* ErrorBoundary �������ֱ༭�����бʼ�Ϊ key���������Զ����ã�
              �ײ㻹�ܴ� console �� [EditorErrorBoundary] ��־�� window.__lastDirtyDoc */}
          <EditorErrorBoundary resetKey={activeNote.id}>
          {/* 文件夹同步的 PDF / DOCX 笔记默认直接显示原文件，并隐藏内部同步元数据。 */}
          {activeNote.contentFormat === "plaintext" ? (
            <PlainTextEditor key={`txt-${activeNote.id}`} ref={editorHandleRef} note={activeNote} onUpdate={handleUpdate} onLocalUpdate={handleLocalMirrorUpdate} onHeadingsChange={setHeadings} editable={editorEditable} />
          ) : isFolderSyncAttachmentNote(activeNote.content) ? (
            <FolderSyncAttachmentPreviewPane
              key={`folder-sync-attachment-${activeNote.id}-${activeNote.version}`}
              noteId={activeNote.id}
              revision={activeNote.version}
              content={activeNote.content}
              onOpenAttachmentDirectory={() => setShowAttachmentsPanel(true)}
            />
          ) : activeNote.contentFormat === "markdown" || isLargeRichTextSafeNote(activeNote) ? (
            <MarkdownEditor
              // 共享文档连上以后编辑器原地接入；重建会丢掉连上之前写的字和光标。
              key={`md-native-${activeNote.id}`}
              ref={editorHandleRef}
              note={activeNote}
              onUpdate={handleUpdate}
              onLocalUpdate={handleLocalMirrorUpdate}
              onTagsChange={handleTagsChange}
              onHeadingsChange={setHeadings}
              onEditorReady={handleEditorReady}
              editable={editorEditable}
              yDoc={collabYDoc}
              awareness={collabProvider?.awareness ?? null}
              canSplitDocument={canSplitDocument}
              onSplitDocument={onSplitDocument}
            />
          ) : shouldRenderHtmlPreview ? (
            <HtmlPreviewPane
              key={`html-${activeNote.id}`}
              ref={editorHandleRef}
              note={activeNote}
              onUpdate={handleUpdate}
              onLocalUpdate={handleLocalMirrorUpdate}
              onTagsChange={handleTagsChange}
              onHeadingsChange={setHeadings}
              onEditorReady={handleEditorReady}
              editable={false}
            />
          ) : activeNote.noteType === "sheet" || activeNote.noteType === "excel" ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-sm text-tx-tertiary" role="status" aria-live="polite">
              <Loader2 size={16} className="animate-spin" />
              <span>{activeNote.noteType === "excel" ? t("coreUiI18n.openingExcel") : t("coreUiI18n.openingSheet")}</span>
            </div>
          ) : resolveNoteVisualKind(activeNote) === "ppt" ? (
            <LoadOnDemand<NoteEditorProps & { ref?: React.Ref<NoteEditorHandle> }>
              key={`ppt-${activeNote.id}`}
              id="ppt-editor"
              name={t("note.format.ppt")}
              loadingLabel={t("editor.loadingPpt")}
              load={loadPptDocumentEditor}
              ref={editorHandleRef}
              note={activeNote}
              onUpdate={handleEditorUpdate}
              onLocalUpdate={handleLocalMirrorUpdate}
              onHeadingsChange={setHeadings}
              onEditorReady={handleEditorReady}
              editable={canEditActiveNote && !effectiveLocked && !modeSwitching}
            />
          ) : activeNote.noteType === "word" ? (
            <LoadOnDemand<NoteEditorProps & { ref?: React.Ref<NoteEditorHandle> }>
              key={`word-${activeNote.id}`}
              id="word-editor"
              name={t("note.format.word")}
              loadingLabel={t("editor.loadingWord")}
              load={loadWordDocumentEditor}
              ref={editorHandleRef}
              note={activeNote}
              onUpdate={handleEditorUpdate}
              onLocalUpdate={handleLocalMirrorUpdate}
              onHeadingsChange={setHeadings}
              onEditorReady={handleEditorReady}
              editable={editorEditable}
              searchQuery={state.searchQuery}
            />
          ) : editorMode === "md" ? (
            <MarkdownEditor
              key={`md-${activeNote.id}`}
              ref={editorHandleRef}
              note={activeNote}
              onUpdate={handleUpdate}
              onTagsChange={handleTagsChange}
              onHeadingsChange={setHeadings}
              onEditorReady={handleEditorReady}
              // UX3��ģʽ�л��ڼ䶳��༭�������û��� mount��unmount ��������֣�
              // ��������������һ�༭����������������"�ڶ�����"����
              editable={editorEditable}
              yDoc={collabYDoc}
              awareness={collabProvider?.awareness ?? null}
              canSplitDocument={canSplitDocument}
              onSplitDocument={onSplitDocument}
            />
          ) : (
            <PhaseAPerfProfiler>
              <PluginRichTextGate
                canRebuild={canRebuildRichTextForPlugins}
                onRebuilt={() => {
                  // A new editor renders the note its own way: record that as the clean state.
                  const note = activeNoteRef.current;
                  if (note) recaptureCleanBaseline(note.id, note.content);
                }}
              >
                <TiptapEditor
                  ref={editorHandleRef}
                  note={activeNote}
                  onUpdate={handleEditorUpdate}
                  onTagsChange={handleEditorTagsChange}
                  onHeadingsChange={setHeadings}
                  onEditorReady={handleEditorReady}
                  onOpenNote={handleEditorOpenNote}
                  editable={editorEditable}
                  searchQuery={state.searchQuery}
                />
              </PluginRichTextGate>
            </PhaseAPerfProfiler>
          )}
          </EditorErrorBoundary>
          {!collabYDoc && <EditingLockBanner users={presenceUsers} />}
          <NoteReadingPositionBridge
            noteId={activeNote.id}
            userId={selfUser?.userId || "local"}
            mode={activeNote.contentFormat === "markdown" || (!shouldRenderHtmlPreview && editorMode === "md") ? "markdown" : shouldRenderHtmlPreview ? "html" : "richtext"}
            paused={noteLoading || modeSwitching}
          />
          {/*
            UX1/UX2���༭���л��� overlay��
            - ���ڵ�ǰ�༭���Ϸ����赲���� / �Ӿ���ʾ"�л���"��
            - AnimatePresence �ý�������ƽ��������"��"һ�£�
            - pointer-events-auto �����ص��Ҳ��ֹ Tiptap/CM6 ��ѡ�����ƻ���
          */}
          <AnimatePresence>
            {modeSwitching && (
              <motion.div
                key="editor-mode-switching-overlay"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="absolute inset-0 z-20 flex items-center justify-center bg-app-bg/60 backdrop-blur-sm pointer-events-auto"
              >
                <div className="flex items-center gap-2 px-4 py-2 rounded-lg bg-app-elevated border border-app-border shadow-sm text-sm text-tx-secondary">
                  <Loader2 size={14} className="animate-spin text-accent-primary" />
                  <span>{t("editor.modeSwitch.switchingLabel")}</span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        {readAloudSupported && !isEncryptedNoteFormat(activeNote.contentFormat) && (
          <ReadAloudBar
            open={readAloudOpen}
            noteId={activeNote.id}
            title={activeNote.title || ""}
            contentText={activeNote.contentText || ""}
            onClose={() => setReadAloudOpen(false)}
          />
        )}
        {supportsNovelStudio && (
          <NovelStudioSlot
            note={activeNote}
            editor={getEditorHandle}
            canWrite={canEditActiveNote && !effectiveLocked && !isTrashed && !modeSwitching}
          />
        )}
        <PluginEditorPanelSlot
          note={{ id: activeNote.id, title: activeNote.title || "", notebookId: activeNote.notebookId ?? null, contentFormat: activeNote.contentFormat ?? null }}
          canWrite={canEditActiveNote && !effectiveLocked && !isTrashed && !modeSwitching}
        />
        {aiAvailable && showAgent && canEditActiveNote && !effectiveLocked && !isTrashed && !modeSwitching && (
          <EditorAgentPanel
            key={`${selfUser?.userId}-${activeNote.id}-${editorMode}`}
            note={activeNote}
            editor={() => editorHandleRef.current}
            onClose={() => setShowAgent(false)}
            pendingRequest={pendingAgentRequest}
            onConsumePendingRequest={() => setPendingAgentRequest(null)}
            onSaveAsNote={async (title, markdown) => {
              if (!activeNote.notebookId) {
                toast.error(t("editor.saveCopyNoNotebook"));
                return false;
              }
              try {
                const created = await api.createNote({
                  notebookId: activeNote.notebookId,
                  title,
                  content: markdown,
                  contentText: markdown,
                  contentFormat: "markdown",
                });
                actions.refreshNotes();
                actions.refreshNotebooks();
                toast.success(t("editor.savedAsNew", { title: created.title || title }));
                return true;
              } catch (err) {
                toast.error((err as { message?: string } | null)?.message || t("editor.saveNewFailed"));
                return false;
              }
            }}
            onApplyTitle={async (nextTitle) => {
              const cleaned = nextTitle.trim();
              if (!cleaned) return false;
              try {
                try { editorHandleRef.current?.flushSave(); } catch { /* ignore */ }
                const latest = await api.getNote(activeNote.id);
                const updated = await api.updateNote(activeNote.id, {
                  title: cleaned,
                  contentFormat: activeNote.contentFormat,
                  version: latest.version,
                });
                actions.updateActiveNote(updated);
                actions.updateNoteInList({ id: updated.id, title: updated.title, updatedAt: updated.updatedAt });
                actions.updateNoteTab({
                  id: updated.id,
                  title: updated.title,
                  updatedAt: updated.updatedAt,
                  contentFormat: updated.contentFormat,
                  isLocked: updated.isLocked,
                  isTrashed: updated.isTrashed,
                });
                return true;
              } catch (err) {
                toast.error((err as { message?: string } | null)?.message || t("editor.titleApplyFailed"));
                return false;
              }
            }}
            onApplyTags={async (tagNames) => {
              if (!tagNames.length) return false;
              try {
                for (const name of tagNames) {
                  const existing = state.tags.find((item) => item.name === name);
                  const tagId = existing ? existing.id : (await api.createTag({ name })).id;
                  if (!(activeNote.tags || []).some((item) => item.id === tagId)) {
                    await api.addTagToNote(activeNote.id, tagId);
                  }
                }
                const updatedNote = await api.getNote(activeNote.id);
                actions.updateActiveNote(updatedNote);
                api.getTags().then(actions.setTags).catch(console.error);
                return true;
              } catch (err) {
                toast.error((err as { message?: string } | null)?.message || t("editor.tagsApplyFailed"));
                return false;
              }
            }}
          />
        )}

      {/* �������� */}
      {showShareModal && (
        <ShareModal
          noteId={activeNote.id}
          noteTitle={activeNote.title}
          onClose={() => setShowShareModal(false)}
        />
      )}

      <NoteTemplatePickerDialog
        open={childTemplateParentId !== null}
        onClose={() => setChildTemplateParentId(null)}
        parentId={childTemplateParentId}
        onCreate={async (templateId) => {
          if (!childTemplateParentId) return;
          const result = await noteTemplatesApi.createNote(templateId, childTemplateParentId);
          setChildTemplateParentId(null);
          await openCreatedChildNote(result.noteId, childTemplateParentId, result.node.id);
        }}
        onCreatePlugin={async (pluginId, templateId, values) => {
          if (!childTemplateParentId) return;
          const result = await pluginApi.createNoteFromTemplate(pluginId, templateId, {
            workspaceId: getCurrentWorkspace(),
            parentId: childTemplateParentId,
            values,
          });
          setChildTemplateParentId(null);
          await openCreatedChildNote(result.noteId, childTemplateParentId, result.node?.id);
        }}
      />

      {/* �汾��ʷ */}
      {showVersionHistory && (
        <VersionHistoryPanel
          noteId={activeNote.id}
          noteTitle={activeNote.title}
          onRestore={(updated) => {
            try { editorHandleRef.current?.discardPending?.(); } catch { /* ignore */ }
            try { clearDraft(updated.id); } catch { /* ignore */ }
            skipNextSwitchFlushForNoteIdRef.current = updated.id;
            actions.updateActiveNote(updated);
            actions.updateNoteInList({
              id: updated.id,
              title: updated.title,
              contentText: updated.contentText,
              updatedAt: updated.updatedAt,
              version: updated.version,
              isPinned: updated.isPinned,
              isTrashed: updated.isTrashed,
              notebookId: updated.notebookId,
              workspaceId: updated.workspaceId,
            });
            actions.updateNoteTab({
              id: updated.id,
              title: updated.title,
              notebookId: updated.notebookId,
              workspaceId: updated.workspaceId,
              contentFormat: updated.contentFormat,
              isLocked: updated.isLocked,
              isTrashed: updated.isTrashed,
              updatedAt: updated.updatedAt,
            });
            actions.setSyncStatus("saved");
            actions.setLastSynced(new Date().toISOString());
          }}
          onClose={() => setShowVersionHistory(false)}
        />
      )}

      {/* ������� */}
      {showCommentPanel && (
        <CommentPanel
          noteId={activeNote.id}
          noteTitle={activeNote.title}
          onClose={() => setShowCommentPanel(false)}
        />
      )}

      {/* 反向链接 BACKLINKS-02 */}
      {showBacklinksPanel && (
        <BacklinksPanel
          noteId={activeNote.id}
          noteTitle={activeNote.title}
          onClose={() => setShowBacklinksPanel(false)}
        />
      )}

      {/* ����Ŀ¼��� */}
      {showAttachmentsPanel && (
        <NoteAttachmentsPanel
          noteId={activeNote.id}
          noteTitle={activeNote.title}
          onClose={() => setShowAttachmentsPanel(false)}
        />
      )}

      <DeleteNoteDialog
        showDeleteConfirm={showDeleteConfirm}
        setShowDeleteConfirm={setShowDeleteConfirm}
        t={t}
        moveToTrash={moveToTrash}
      />

      <NoteAIDialogs
        noteAI={noteAI}
        aiAvailable={aiAvailable}
        t={t}
        activeNote={activeNote}
        effectiveLocked={effectiveLocked}
        isTrashed={isTrashed}
        noteIsFullHtmlDoc={noteIsFullHtmlDoc}
        canEditActiveNote={canEditActiveNote}
        activeNoteRef={activeNoteRef}
        editorHandleRef={editorHandleRef}
      />
      {/* HTML Ԥ�� �� �༭ģʽ�л�ȷ�ϵ��� */}
      <AnimatePresence>
        {showHtmlEditWarning && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm"
            onClick={() => setShowHtmlEditWarning(false)}
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-app-surface border border-app-border rounded-xl shadow-2xl p-6 max-w-sm mx-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 mb-3">
                <div className="w-10 h-10 rounded-full bg-amber-500/10 flex items-center justify-center">
                  <Pencil size={18} className="text-amber-500" />
                </div>
                <h3 className="text-base font-semibold text-tx-primary">
                  {t("editor.htmlPreview.editWarningTitle")}
                </h3>
              </div>
              <p className="text-sm text-tx-secondary mb-5">
                {t("editor.htmlPreview.editWarningMessage")}
              </p>
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setShowHtmlEditWarning(false)}
                  className="px-4 py-2 text-sm rounded-lg bg-app-hover text-tx-secondary hover:bg-app-active transition-colors"
                >
                  {t("editor.htmlPreview.editWarningCancel")}
                </button>
                <button
                  onClick={() => {
                    setShowHtmlEditWarning(false);
                    void convertHtmlNoteToRichText();
                  }}
                  className="px-4 py-2 text-sm rounded-lg bg-amber-500 text-white hover:bg-amber-600 transition-colors"
                >
                  {t("editor.htmlPreview.editWarningConfirm")}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {showDesktopOutline && (
          <OutlinePanel
            headingsStore={headingsStore}
            width={outlineWidth}
            onSelect={(pos) => scrollToRef.current?.(pos)}
            onClose={() => setShowOutline(false)}
            onResizeStart={handleOutlineResizeStart}
            onResetWidth={handleOutlineWidthReset}
          />
        )}
      </div>
    </motion.div>
    </>
    </EditorToolbarHost>
  );
}
