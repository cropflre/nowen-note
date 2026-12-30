import EncryptedConversionEditorGuard from "./EncryptedConversionEditorGuard";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight, Eye, Loader2, PanelLeftClose, Pencil, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LoadOnDemand } from "@/components/LoadOnDemand";
import FormatAwareEditorPane from "@/components/FormatAwareEditorPane";
import NoteTabsBar from "@/components/NoteTabsBar";
import { EditorToolbarHost, EditorToolbarExpandSlot } from "@/components/CollapsibleEditorToolbar";
import NoteLoadingSkeleton from "@/components/NoteLoadingSkeleton";
import TiptapEditor from "@/components/TiptapEditor";
import PlainTextEditor from "@/components/PlainTextEditor";
import MarkdownEditor from "@/components/MarkdownEditor";
import HtmlPreviewPane from "@/components/HtmlPreviewPane";
import FolderSyncAttachmentPreviewPane, { isFolderSyncAttachmentNote } from "@/components/FolderSyncAttachmentPreviewPane";
import type { NoteEditorHandle, NoteEditorProps, NoteEditorUpdatePayload } from "@/components/editors/types";
import { useApp, useAppActions, type NoteLoadingState, type SyncStatus } from "@/store/AppContext";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { canWriteNote } from "@/lib/notePermissions";
import { editorModeForNoteEditorKind, resolveNoteEditorKind } from "@/lib/noteEditorRouting";
import { resolveNoteViewer } from "@/lib/noteViewer";
import { isLargeRichTextSafeNote, prepareLargeRichTextNoteForDisplay } from "@/lib/largeRichTextSafeMode";
import { getQueue } from "@/lib/offlineQueue";
import { realtime } from "@/lib/realtime";
import type { Note } from "@/types";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import { NoteLoadCoordinator, type NoteLoadSink } from "@/lib/noteLoadCoordinator";
import { canApplyRevalidatedNote, loadNoteCacheFirst } from "@/lib/noteLoadSource";
import { loadDraft, reviewDraftsOnOpen } from "@/lib/draftStorage";
import { rememberPageBody } from "@/lib/noteBody";
import { useSettledNote } from "@/components/editorPane/useDraftRecovery";
import { useEditorSave } from "@/components/editorPane/useEditorSave";
import { useQueuedStatus } from "@/components/editorPane/queuedStatus";
import { SyncIndicator } from "@/components/editorPane/SyncIndicator";
import {
  clampEditorSplitRatio,
  loadEditorSplitRatio,
  saveEditorSplitRatio,
} from "@/lib/editorWorkspaceLayout";
import {
  applyEditorUpdateToNote,
  readEditorSplitMirrorUpdate,
  registerEditorSplitMirrorSubscriber,
  requestEditorSplitMirror,
  UPDATE_EDITOR_SPLIT_MIRROR_EVENT,
} from "@/lib/editorSplitMirror";

const loadPptDocumentEditor = () => import("@/components/PptDocumentEditor");
const loadWordDocumentEditor = () => import("@/components/WordDocumentEditor");
const loadSplitTablePreview = () => import("@/components/SplitTablePreview");

/** 设为主编辑文档时，等手里的保存有结果最多等这么久。 */
const PROMOTE_WAIT_MS = 3_000;
const NOTHING = () => {};

export default function EditorSplitView() {
  const { t } = useTranslation();
  const { state } = useApp("editorSplit", "activeNote", "noteListCollapsed");
  const actions = useAppActions();
  const { prefs } = useUserPreferences();
  const split = state.editorSplit;
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const pendingRatioRef = useRef(loadEditorSplitRatio(split?.direction || "right"));
  const [splitRatio, setSplitRatio] = useState(pendingRatioRef.current);
  const [secondaryReadOnly, setSecondaryReadOnly] = useState(false);

  useEffect(() => {
    if (!split) return;
    const savedRatio = loadEditorSplitRatio(split.direction);
    pendingRatioRef.current = savedRatio;
    setSplitRatio(savedRatio);
  }, [split?.direction]);

  useEffect(() => {
    setSecondaryReadOnly(false);
  }, [split?.noteId, split?.direction]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
      }
    };
  }, []);

  const applySplitRatio = useCallback((ratio: number) => {
    pendingRatioRef.current = clampEditorSplitRatio(ratio);
    if (dragRafRef.current !== null) return;
    dragRafRef.current = requestAnimationFrame(() => {
      dragRafRef.current = null;
      const primary = `${pendingRatioRef.current * 100}%`;
      const secondary = `${(1 - pendingRatioRef.current) * 100}%`;
      splitContainerRef.current?.style.setProperty("--split-primary", primary);
      splitContainerRef.current?.style.setProperty("--split-secondary", secondary);
    });
  }, []);

  const startResize = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!split || event.button !== 0) return;
    event.preventDefault();

    const applyRatio = (clientX: number, clientY: number) => {
      const rect = splitContainerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const raw = split.direction === "down"
        ? (clientY - rect.top) / rect.height
        : (clientX - rect.left) / rect.width;
      applySplitRatio(raw);
    };

    applyRatio(event.clientX, event.clientY);
    const cursor = split.direction === "down" ? "row-resize" : "col-resize";
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = cursor;
    document.body.style.userSelect = "none";

    const onMouseMove = (moveEvent: MouseEvent) => {
      applyRatio(moveEvent.clientX, moveEvent.clientY);
    };
    const cleanup = () => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      const finalRatio = saveEditorSplitRatio(split.direction, pendingRatioRef.current);
      splitContainerRef.current?.style.setProperty("--split-primary", `${finalRatio * 100}%`);
      splitContainerRef.current?.style.setProperty("--split-secondary", `${(1 - finalRatio) * 100}%`);
      setSplitRatio(finalRatio);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", cleanup);
      dragCleanupRef.current = null;
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", cleanup);
  }, [applySplitRatio, split]);

  const promoteSecondary = useCallback((secondaryNote: Note) => {
    if (!split || !state.activeNote) return;
    const previousPrimary = state.activeNote;

    actions.setActiveNote(secondaryNote);
    actions.openNoteTab({
      id: secondaryNote.id,
      title: secondaryNote.title,
      notebookId: secondaryNote.notebookId,
      workspaceId: secondaryNote.workspaceId,
      contentFormat: secondaryNote.contentFormat,
      isLocked: secondaryNote.isLocked,
      isTrashed: secondaryNote.isTrashed,
      updatedAt: secondaryNote.updatedAt,
    });

    if (previousPrimary.id === secondaryNote.id) {
      actions.closeEditorSplit();
      return;
    }

    actions.openNoteTab({
      id: previousPrimary.id,
      title: previousPrimary.title,
      notebookId: previousPrimary.notebookId,
      workspaceId: previousPrimary.workspaceId,
      contentFormat: previousPrimary.contentFormat,
      isLocked: previousPrimary.isLocked,
      isTrashed: previousPrimary.isTrashed,
      updatedAt: previousPrimary.updatedAt,
    });
    actions.splitEditor({ noteId: previousPrimary.id, direction: split.direction });
  }, [actions, split, state.activeNote]);

  const hideNoteList = useCallback(() => {
    if (!state.noteListCollapsed) actions.toggleNoteListCollapsed();
  }, [actions, state.noteListCollapsed]);

  if (!split || !state.activeNote) return <FormatAwareEditorPane />;

  const duplicateDocument = split.noteId === state.activeNote.id;
  const effectiveReadOnly = duplicateDocument || secondaryReadOnly;

  return (
    <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-app-bg">
      {prefs.enableNoteTabs && <NoteTabsBar />}
      <div
        ref={splitContainerRef}
        style={{
          "--split-primary": `${splitRatio * 100}%`,
          "--split-secondary": `${(1 - splitRatio) * 100}%`,
        } as React.CSSProperties}
        className={cn(
          "flex-1 min-h-0 min-w-0 overflow-hidden",
          split.direction === "down" ? "flex flex-col" : "flex"
        )}
      >
        <div
          className="flex min-h-0 min-w-0 flex-none flex-col overflow-hidden"
          style={{ flexBasis: "var(--split-primary)" }}
        >
          <FormatAwareEditorPane />
        </div>
        <div
          role="separator"
          aria-orientation={split.direction === "down" ? "horizontal" : "vertical"}
          title={split.direction === "down" ? t("coreUiI18n.splitVertical") : t("coreUiI18n.splitHorizontal")}
          onMouseDown={startResize}
          className={cn(
            "group relative shrink-0 bg-app-border hover:bg-accent-primary/30 active:bg-accent-primary/40",
            split.direction === "down" ? "h-2 w-full cursor-row-resize" : "h-full w-2 cursor-col-resize"
          )}
        >
          <div
            className={cn(
              "absolute rounded-full bg-transparent transition-colors group-hover:bg-accent-primary/70",
              split.direction === "down"
                ? "left-1/2 top-1/2 h-0.5 w-12 -translate-x-1/2 -translate-y-1/2"
                : "left-1/2 top-1/2 h-12 w-0.5 -translate-x-1/2 -translate-y-1/2"
            )}
          />
        </div>
        <div
          className="min-h-0 min-w-0 flex-none overflow-hidden"
          style={{ flexBasis: "var(--split-secondary)" }}
        >
          <SplitEditorPane
            key={split.noteId}
            noteId={split.noteId}
            readOnly={effectiveReadOnly}
            duplicateDocument={duplicateDocument}
            onToggleReadOnly={() => setSecondaryReadOnly((value) => !value)}
            onPromote={promoteSecondary}
            onClose={actions.closeEditorSplit}
            showHideNoteList={!state.noteListCollapsed}
            onHideNoteList={hideNoteList}
          />
        </div>
      </div>
    </div>
  );
}

function createSplitLoadingState(): NoteLoadingState {
  return {
    requestId: 0,
    pendingNoteId: null,
    pendingSummary: null,
    startedAt: null,
    visible: false,
    slow: false,
    error: null,
  };
}

interface SplitEditorPaneProps {
  noteId: string;
  readOnly: boolean;
  duplicateDocument: boolean;
  onToggleReadOnly: () => void;
  onPromote: (note: Note) => void;
  onClose: () => void;
  showHideNoteList: boolean;
  onHideNoteList: () => void;
}

function SplitEditorPane(props: SplitEditorPaneProps) {
  return <EncryptedConversionEditorGuard noteId={props.noteId}><SplitEditorPaneRuntime {...props} /></EncryptedConversionEditorGuard>;
}

function SplitEditorPaneRuntime({
  noteId,
  readOnly,
  duplicateDocument,
  onToggleReadOnly,
  onPromote,
  onClose,
  showHideNoteList,
  onHideNoteList,
}: SplitEditorPaneProps) {
  const { state } = useApp("activeNote", "openNoteTabs", "searchQuery");
  const actions = useAppActions();
  const { loadNote: loadPrimaryNote } = useNoteLoader();
  const { t } = useTranslation();
  const [note, setNote] = useState<Note | null>(() => state.activeNote?.id === noteId ? state.activeNote : null);
  const [loadingState, setLoadingState] = useState<NoteLoadingState>(createSplitLoadingState);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [lastSyncedAt, setLastSynced] = useState<string | null>(null);
  const [promoting, setPromoting] = useState(false);
  const coordinatorRef = useRef<NoteLoadCoordinator | null>(null);
  if (!coordinatorRef.current) coordinatorRef.current = new NoteLoadCoordinator();
  const editorHandleRef = useRef<NoteEditorHandle | null>(null);
  const noteRef = useRef<Note | null>(note);
  noteRef.current = note;
  // 保存走和主栏同一套流程，只是笔记和同步状态归这一栏自己。
  const paneActions = useMemo(() => ({
    ...actions,
    updateActiveNote: (patch: Partial<Note> & { id: string }) => {
      if (noteRef.current?.id !== patch.id) return;
      noteRef.current = { ...noteRef.current, ...patch };
      setNote(noteRef.current);
    },
    setSyncStatus,
    setLastSynced,
  }), [actions]);
  const editorModeRef = useRef<"md" | "tiptap">("tiptap");
  editorModeRef.current = editorModeForNoteEditorKind(resolveNoteEditorKind(note?.contentFormat));
  const saveInflightRef = useRef<Promise<void> | null>(null);
  const { handleUpdate, handleManualSync } = useEditorSave({
    activeNoteId: note?.id ?? null,
    activeNoteRef: noteRef,
    viewLockedIdsRef: useRef(new Set<string>()),
    actions: paneActions,
    editorModeRef,
    flagEditing: NOTHING,
    editorHandleRef,
    savedTimerRef: useRef(null),
    saveInflightRef,
    handleUpdateRef: useRef(null),
    syncStatus,
    t,
    reconcileActiveNoteFromStore: async () => {},
    collabYDocRef: useRef(null),
    cleanBaselineRef: useRef(null),
  });
  useQueuedStatus({ noteId: note?.id ?? null, syncStatus, actions: paneActions });
  useSettledNote({ noteRef, editorHandleRef, show: setNote, enabled: !duplicateDocument });
  useEffect(() => {
    if (note) rememberPageBody(note.id, note);
  }, [note]);

  const tabMeta = useMemo(
    () => state.openNoteTabs.find((tab) => tab.id === noteId) || null,
    [noteId, state.openNoteTabs]
  );

  const splitSink = useMemo<NoteLoadSink>(() => ({
    begin: (payload) => setLoadingState({
      requestId: payload.requestId,
      pendingNoteId: payload.noteId,
      pendingSummary: payload.summary,
      startedAt: payload.startedAt,
      visible: false,
      slow: false,
      error: null,
    }),
    show: (requestId) => setLoadingState((current) => current.requestId === requestId
      ? { ...current, visible: true }
      : current),
    markSlow: (requestId) => setLoadingState((current) => current.requestId === requestId
      ? { ...current, slow: true }
      : current),
    finish: (requestId) => setLoadingState((current) => current.requestId === requestId
      ? createSplitLoadingState()
      : current),
    fail: (requestId, error) => setLoadingState((current) => current.requestId === requestId
      ? { ...current, visible: true, slow: false, error }
      : current),
  }), []);

  useEffect(() => {
    const coordinator = coordinatorRef.current!;
    if (duplicateDocument && state.activeNote?.id === noteId) {
      setNote(state.activeNote);
      return () => coordinator.cancel();
    }
    void coordinator.run({
      noteId,
      summary: {
        title: tabMeta?.title || t("editorTabs.noTitle"),
        notebookId: tabMeta?.notebookId || "",
        contentFormat: tabMeta?.contentFormat,
      },
      sink: splitSink,
      request: () => loadNoteCacheFirst({
        noteId,
        fetchRemote: () => api.getNote(noteId),
        verifyCachedAccess: () => api.getNoteSlim(noteId),
        onRevalidated: (remote, cached) => {
          if (!canApplyRevalidatedNote({
            current: noteRef.current,
            cached,
            remote,
            hasDraft: !!loadDraft(noteId),
            pendingNoteId: null,
          })) return;
          setNote(prepareLargeRichTextNoteForDisplay(remote));
          actions.updateNoteInList({
            id: remote.id,
            title: remote.title,
            contentText: remote.contentText,
            version: remote.version,
            updatedAt: remote.updatedAt,
          });
          actions.updateNoteTab({
            id: remote.id,
            title: remote.title,
            contentFormat: remote.contentFormat,
            isLocked: remote.isLocked,
            isTrashed: remote.isTrashed,
            updatedAt: remote.updatedAt,
          });
        },
      }),
      onSuccess: (loaded) => {
        // 这一栏也写草稿。上次没存好的先放到一边，在主编辑区打开时再问要不要恢复。
        try { reviewDraftsOnOpen(loaded, getQueue().some((item) => item.noteId === loaded.id)); } catch { /* 本地存储不可用 */ }
        setNote(prepareLargeRichTextNoteForDisplay(loaded));
        actions.openNoteTab({
          id: loaded.id,
          title: loaded.title,
          notebookId: loaded.notebookId,
          workspaceId: loaded.workspaceId,
          contentFormat: loaded.contentFormat,
          isLocked: loaded.isLocked,
          isTrashed: loaded.isTrashed,
          updatedAt: loaded.updatedAt,
          pinned: tabMeta?.pinned,
        });
      },
    });
    return () => coordinator.cancel();
  }, [actions, duplicateDocument, noteId, splitSink, t]);

  useEffect(() => {
    if (!duplicateDocument || state.activeNote?.id !== noteId) return;
    setNote(state.activeNote);
  }, [duplicateDocument, noteId, state.activeNote]);

  useEffect(() => {
    if (!duplicateDocument) return;
    const updateMirror = (event: Event) => {
      const detail = readEditorSplitMirrorUpdate(event);
      if (!detail || detail.noteId !== noteId) return;
      setNote((current) => current ? applyEditorUpdateToNote(current, detail.update) : current);
    };
    const unregisterSubscriber = registerEditorSplitMirrorSubscriber();
    window.addEventListener(UPDATE_EDITOR_SPLIT_MIRROR_EVENT, updateMirror);
    requestEditorSplitMirror(noteId);
    return () => {
      unregisterSubscriber();
      window.removeEventListener(UPDATE_EDITOR_SPLIT_MIRROR_EVENT, updateMirror);
    };
  }, [duplicateDocument, noteId]);

  const flush = useCallback(() => {
    try { editorHandleRef.current?.flushSave(); } catch { /* 编辑器已经拆下 */ }
  }, []);

  // 镜像和只读参考不保存自己的内容；变成只读之前写的那几个字除外。
  const savesRef = useRef(!readOnly);
  useLayoutEffect(() => {
    if (readOnly) flush();
    savesRef.current = !readOnly;
  }, [flush, readOnly]);
  const save = useCallback(async (data: NoteEditorUpdatePayload) => {
    if (savesRef.current && noteRef.current && canWriteNote(noteRef.current)) await handleUpdate(data);
  }, [handleUpdate]);

  // 主栏要打开这篇、这篇要锁定或移入回收站、页面要关掉：先交出还没保存的字。
  useEffect(() => {
    const beforeSwitch = (event: Event) => {
      const target = (event as CustomEvent<{ noteId?: string } | null>).detail?.noteId;
      if (!target || target === noteId) flush();
    };
    const hidden = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("nowen:before-note-switch", beforeSwitch);
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("nowen:before-note-switch", beforeSwitch);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [flush, noteId]);

  // 这篇在别处改过就换上新的。手里还有没存的字时照常保存，由冲突处理把两份都留下。
  useEffect(() => {
    if (duplicateDocument) return;
    const follow = async () => {
      const shown = noteRef.current;
      flush();
      if (saveInflightRef.current) return;
      const fresh = await api.getNote(noteId).catch(() => null);
      flush();
      if (fresh && noteRef.current === shown && !saveInflightRef.current) setNote(prepareLargeRichTextNoteForDisplay(fresh));
    };
    return realtime.on("note:list-updated", (message: { note?: Partial<Note>; actorConnectionId?: string }) => {
      const changed = message.note;
      if (changed?.id !== noteId || changed.version === noteRef.current?.version) return;
      if (!message.actorConnectionId || message.actorConnectionId !== realtime.getConnectionId()) void follow();
    });
  }, [duplicateDocument, flush, noteId]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const promote = useCallback(async () => {
    flush();
    if (saveInflightRef.current) {
      setPromoting(true);
      await Promise.race([saveInflightRef.current, new Promise((resolve) => setTimeout(resolve, PROMOTE_WAIT_MS))]);
      if (!mountedRef.current) return;
      setPromoting(false);
      flush(); // 等的时候又写了字
    }
    if (noteRef.current) onPromote(noteRef.current);
  }, [flush, onPromote]);

  const handleOpenNote = useCallback(async (targetNoteId: string) => {
    await loadPrimaryNote({
      noteId: targetNoteId,
      summary: { title: t("editor.noteLoading"), notebookId: "" },
      request: () => api.getNote(targetNoteId),
      onSuccess: (target) => {
        actions.setActiveNote(target);
        actions.openNoteTab({
          id: target.id,
          title: target.title,
          notebookId: target.notebookId,
          workspaceId: target.workspaceId,
          contentFormat: target.contentFormat,
          isLocked: target.isLocked,
          isTrashed: target.isTrashed,
          updatedAt: target.updatedAt,
        });
      },
    });
  }, [actions, loadPrimaryNote, t]);

  const title = note?.id === noteId ? note.title : tabMeta?.title || t("editorTabs.noTitle");
  // 在目录或列表里锁定、移入回收站的，标签页上的记录先更新。
  const closed = tabMeta ? tabMeta.isLocked || tabMeta.isTrashed : note?.isLocked || note?.isTrashed;
  const viewer = note && (isFolderSyncAttachmentNote(note.content) && note.contentFormat !== "plaintext" ? "attachment" : resolveNoteViewer(note));
  // 这些内容要么没有编辑器，要么编辑器得占满整个编辑区。
  const viewOnly = viewer === "attachment" || viewer === "encrypted" || viewer === "html" || viewer === "table";
  const editable = !!note && canWriteNote(note) && note.id === noteId && !readOnly && !viewOnly && state.activeNote?.id !== noteId && !closed && !loadingState.pendingNoteId;

  return (
    <EditorToolbarHost>
    <section className="flex h-full min-h-0 min-w-0 flex-col bg-app-bg">
      <header className="flex h-10 shrink-0 items-center gap-1.5 border-b border-app-border bg-app-surface/60 px-2.5">
        <div className="min-w-0 flex-1 truncate text-sm font-medium text-tx-primary">{title}</div>
        {(readOnly || viewOnly) && (
          <span
            className="hidden shrink-0 rounded border border-app-border bg-app-hover px-1.5 py-0.5 text-[10px] text-tx-tertiary sm:inline-flex"
            title={duplicateDocument
              ? t("editorTabs.sameDocumentMirror", { defaultValue: "同文档只读镜像，避免两个编辑器重复保存" })
              : viewOnly ? t("editorTabs.splitViewOnly") : t("editorTabs.readOnlyReference", { defaultValue: "只读参考" })}
          >
            {duplicateDocument
              ? t("editorTabs.mirror", { defaultValue: "镜像" })
              : t("editorTabs.readOnly", { defaultValue: "只读" })}
          </span>
        )}
        {note && (editable || syncStatus !== "idle") && (
          <SyncIndicator
            syncStatus={syncStatus}
            lastSyncedAt={lastSyncedAt}
            onManualSync={handleManualSync}
            noteId={note.id}
            noteUpdatedAt={note.updatedAt}
          />
        )}
        {showHideNoteList && (
          <button
            type="button"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
            onClick={onHideNoteList}
            title={t("editorTabs.hideNoteListForSplit", { defaultValue: "隐藏中间笔记列表，扩大分屏空间" })}
            aria-label={t("editorTabs.hideNoteListForSplit", { defaultValue: "隐藏中间笔记列表，扩大分屏空间" })}
          >
            <PanelLeftClose size={14} />
          </button>
        )}
        <button
          type="button"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:cursor-not-allowed disabled:opacity-40"
          onClick={onToggleReadOnly}
          disabled={duplicateDocument || viewOnly}
          aria-pressed={readOnly || viewOnly}
          title={duplicateDocument
            ? t("editorTabs.sameDocumentMirror", { defaultValue: "同文档分屏固定为只读镜像" })
            : viewOnly
              ? t("editorTabs.splitViewOnly")
              : readOnly
                ? t("editorTabs.enableSplitEditing", { defaultValue: "允许副屏编辑" })
                : t("editorTabs.useAsReference", { defaultValue: "切换为只读参考" })}
        >
          {readOnly || viewOnly ? <Eye size={14} /> : <Pencil size={14} />}
        </button>
        <button
          type="button"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:cursor-not-allowed disabled:opacity-40"
          onClick={() => void promote()}
          disabled={!note || duplicateDocument || promoting}
          title={t("editorTabs.promoteSplit", { defaultValue: "设为主编辑文档并交换主副屏" })}
          aria-label={t("editorTabs.promoteSplit", { defaultValue: "设为主编辑文档并交换主副屏" })}
        >
          {promoting ? <Loader2 size={14} className="animate-spin" /> : <ArrowLeftRight size={14} />}
        </button>
        <button
          type="button"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
          onClick={onClose}
          title={t("editorTabs.closeSplit")}
          aria-label={t("editorTabs.closeSplit")}
        >
          <X size={15} />
        </button>
        <EditorToolbarExpandSlot location="header" />
      </header>

      <div
        className="note-theme-surface relative min-h-0 flex-1 overflow-hidden"
        data-note-id={note?.id ?? noteId}
      >
        {loadingState.visible && (
          <NoteLoadingSkeleton
            mode="overlay"
            showHeader={false}
            state={loadingState}
            onRetry={() => { void coordinatorRef.current?.retry(); }}
            loadingLabel={t("editor.noteLoading")}
            errorTitle={t("noteList.loadErrorTitle")}
            errorDescription={t("noteList.loadErrorDesc")}
            retryLabel={t("noteList.retryLoad")}
          />
        )}
        {note ? (
          viewer === "encrypted" ? (
            <div data-split-notice className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-tx-secondary">
              {t("editorTabs.splitEncrypted")}
              <button type="button" onClick={() => void promote()} disabled={duplicateDocument} className="rounded-md border border-app-border bg-app-surface px-3 py-1.5 text-xs text-tx-primary hover:bg-app-hover disabled:opacity-40">
                {t("editorTabs.openInMainEditor")}
              </button>
            </div>
          ) : viewer === "attachment" ? (
            <FolderSyncAttachmentPreviewPane
              key={`split-attachment-${note.id}-${note.version}`}
              noteId={note.id}
              revision={note.version}
              content={note.content}
              onOpenAttachmentDirectory={() => void promote()}
            />
          ) : viewer === "table" ? (
            <LoadOnDemand<{ note: Note }>
              key={`split-table-${note.id}`}
              id="split-table"
              name={note.noteType === "excel" ? t("note.format.excel") : t("note.format.sheet")}
              loadingLabel={t("editor.noteLoading")}
              load={loadSplitTablePreview}
              note={note}
            />
          ) : viewer === "html" ? (
            <HtmlPreviewPane key={`split-html-${note.id}`} ref={editorHandleRef} note={note} onUpdate={save} editable={false} />
          ) : viewer === "ppt" ? (
            <div className="flex h-full min-h-0 flex-col">
              <LoadOnDemand<NoteEditorProps & { ref?: React.Ref<NoteEditorHandle> }>
                key={`split-ppt-${note.id}`}
                id="split-ppt"
                name={t("note.format.ppt")}
                loadingLabel={t("editor.noteLoading")}
                load={loadPptDocumentEditor}
                ref={editorHandleRef}
                note={note}
                onUpdate={save}
                editable={editable}
              />
            </div>
          ) : viewer === "word" ? (
            <LoadOnDemand<NoteEditorProps & { ref?: React.Ref<NoteEditorHandle> }>
              key={`split-word-${note.id}`}
              id="split-word"
              name={t("note.format.word")}
              loadingLabel={t("editor.noteLoading")}
              load={loadWordDocumentEditor}
              ref={editorHandleRef}
              note={note}
              onUpdate={save}
              editable={editable}
            />
          ) : viewer === "plaintext" ? (
            <PlainTextEditor key={`split-txt-${note.id}`} ref={editorHandleRef} note={note} onUpdate={save} editable={editable} />
          ) : viewer === "markdown" || isLargeRichTextSafeNote(note) ? (
            <MarkdownEditor
              key={`split-md-${note.id}`}
              ref={editorHandleRef}
              note={note}
              onUpdate={save}
              editable={editable}
              onOpenNote={handleOpenNote}
              ownsActiveNote={false}
            />
          ) : (
            <TiptapEditor
              key={`split-rte-${note.id}`}
              ref={editorHandleRef}
              note={note}
              onUpdate={save}
              editable={editable}
              onOpenNote={handleOpenNote}
              ownsActiveNote={false}
              searchQuery={state.searchQuery}
            />
          )
        ) : (
          <div className="h-full" aria-hidden="true" />
        )}
      </div>
    </section>
    </EditorToolbarHost>
  );
}
