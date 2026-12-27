import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Brackets,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  ExternalLink,
  FileCode,
  FileText,
  Folder,
  FolderTree,
  Hash,
  Link2,
  List,
  ListX,
  LocateFixed,
  Lock,
  Pin,
  PinOff,
  Plus,
  Rows2,
  SquareX,
  Type,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import "@/components/note-tabs-playful.css";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { useApp, useAppActions, useAppStateRef, type OpenNoteTab } from "@/store/AppContext";
import { api, getCurrentWorkspace } from "@/lib/api";
import { markNewNoteForImmediateEdit } from "@/lib/newNoteImmediateEdit";
import { requestNewNoteTitleFocus } from "@/lib/noteTitleFocus";
import { createNoteWithoutNotebook, createRootDocument } from "@/lib/rootDocumentCreate";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import { cn } from "@/lib/utils";
import { MOTION_SPRING } from "@/lib/motion";
import { toast } from "@/lib/toast";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import type { Notebook, NoteListItem } from "@/types";
import { EditorToolbarExpandSlot } from "@/components/CollapsibleEditorToolbar";
import {
  KnowledgeTreeCreateDropdown,
  type KnowledgeTreeCreateMenuState,
} from "@/components/KnowledgeTreeCreateDropdown";
import NoteTemplatePickerDialog from "@/components/NoteTemplatePickerDialog";
import EncryptedNoteCreateDialog from "@/components/EncryptedNoteCreateDialog";
import {
  importHtmlIntoKnowledgeTree,
  importMarkdownIntoKnowledgeTree,
  importMarkdownZipIntoKnowledgeTree,
  importPptIntoKnowledgeTree,
  importSheetIntoKnowledgeTree,
  importWeChatArticleIntoKnowledgeTree,
  importWordIntoKnowledgeTree,
  type KnowledgeTreeImportKind,
} from "@/components/knowledgeTreeImport";
import { prompt } from "@/components/ui/confirm";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { defaultInlineCreateTitle, type KnowledgeTreeInlineCreateKind } from "@/lib/knowledgeTreeInlineCreate";
import { isFolderUnlocked, loadUnlockedFolderIds } from "@/lib/knowledgeTreePassword";
import { pushMindMapAppPath } from "@/lib/mindMapDeepLink";
import { pushSheetAppPath } from "@/lib/sheetDeepLink";
import { pushExcelAppPath } from "@/lib/excelDeepLink";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { pluginApi } from "@/lib/pluginApi";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { buildNoteDeepLinkUrl } from "@/lib/noteDeepLink";
import NoteColorMarkDot from "@/components/NoteColorMarkDot";
import {
  revealCreatedKnowledgeTreeNote,
  revealKnowledgeTreeNote,
} from "@/lib/knowledgeTreeCreateVisibility";

type TabContextMenuState = {
  tabId: string;
  x: number;
  y: number;
} | null;

type TabContextExpandedSection = "copy" | "close" | null;

type ContextMenuLayout = {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: "bottom" | "top";
};

const TAB_CONTEXT_MENU_WIDTH = 252;
const CLOSE_TAB_SHORTCUT = typeof navigator !== "undefined"
  && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
  ? "⌘W"
  : "Ctrl+W";

function computeContextMenuLayout(
  x: number,
  y: number,
  measuredHeight: number,
): ContextMenuLayout {
  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight;
  const maxHeight = Math.max(160, viewportHeight - 16);
  const effectiveHeight = Math.min(measuredHeight > 0 ? measuredHeight : 320, maxHeight);
  const fitsBelow = y + effectiveHeight <= viewportHeight - 8;
  const placement: "bottom" | "top" = fitsBelow ? "bottom" : "top";
  const top = fitsBelow
    ? Math.max(8, y)
    : Math.max(8, Math.min(viewportHeight - effectiveHeight - 8, y - effectiveHeight));
  const left = Math.max(8, Math.min(x, viewportWidth - TAB_CONTEXT_MENU_WIDTH - 8));
  return { left, top, width: TAB_CONTEXT_MENU_WIDTH, maxHeight, placement };
}

type CreateNoteFormat = "tiptap-json" | "markdown" | "plaintext";

type TabBarPendingCreateAction =
  | { type: "create"; kind: KnowledgeTreeInlineCreateKind }
  | { type: "template" }
  | { type: "encrypted" }
  | { type: "import"; kind: KnowledgeTreeImportKind };

type CreateNotebookMenuState = {
  x: number;
  y: number;
  pendingAction: TabBarPendingCreateAction;
} | null;

type TabTreeTarget = {
  parent: KnowledgeTreeNode | null;
  nodes: KnowledgeTreeNode[];
  fallbackNotebookId: string | null;
};

type TabTreeTargetResolution =
  | { status: "resolved"; target: TabTreeTarget }
  | { status: "pick-notebook" };

type TabListMenuState = {
  x: number;
  y: number;
} | null;

type DragInsertTarget = {
  tabId: string;
  edge: "before" | "after";
} | null;

function getNextTabAfterClose(tabs: OpenNoteTab[], closingId: string): OpenNoteTab | null {
  const index = tabs.findIndex((tab) => tab.id === closingId);
  if (index === -1) return null;
  return tabs[index + 1] || tabs[index - 1] || null;
}

function escapeMarkdownLinkText(text: string): string {
  return text.replace(/\r?\n/g, " ").replace(/]/g, "\\]");
}

function escapeNoteLinkTitle(title: string): string {
  return title
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "｜")
    .replace(/\]/g, "\\]");
}

function buildWikiNoteLink(tab: OpenNoteTab, fallbackTitle: string): string {
  const title = escapeNoteLinkTitle(tab.title || fallbackTitle);
  return `[[note:${tab.id}|${title}]]`;
}

function getNotebookPath(notebooks: Notebook[], notebookId: string): string[] {
  const byId = new Map(notebooks.map((notebook) => [notebook.id, notebook]));
  const path: string[] = [];
  let cursor: string | null | undefined = notebookId;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const notebook = byId.get(cursor);
    if (!notebook) break;
    path.unshift(notebook.name);
    cursor = notebook.parentId ?? null;
  }
  return path;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy copy.
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName.toLowerCase();
  return tagName === "input" || tagName === "textarea" || target.isContentEditable;
}

function sameTabIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function NoteTabVisual({
  tab,
  title,
  active,
  loading,
  colorMark,
  closeLabel,
  onClose,
  indicatorLayoutId,
}: {
  tab: OpenNoteTab;
  title: string;
  active: boolean;
  loading: boolean;
  colorMark?: import("@/types").NoteColorMark | null;
  closeLabel: string;
  onClose?: (event: React.MouseEvent<HTMLSpanElement>) => void;
  /** 仅真实标签传入：活动指示条在标签间用共享布局弹簧滑动；隐藏的测量副本保持静态。 */
  indicatorLayoutId?: string;
}) {
  return (
    <>
      <NoteColorMarkDot value={colorMark} />
      {tab.pinned && <Pin size={11} className="nowen-tab-pin-pop shrink-0 text-accent-primary fill-accent-primary/20" />}
      {tab.isLocked ? (
        <Lock size={12} className="nowen-tab-doc-icon shrink-0 text-orange-500" />
      ) : tab.contentFormat === "markdown" ? (
        <FileCode size={12} className="nowen-tab-doc-icon shrink-0 text-emerald-500" />
      ) : (
        <FileText size={12} className="nowen-tab-doc-icon shrink-0 text-tx-tertiary" />
      )}
      <span className="min-w-0 flex-1 truncate text-left">{title}</span>
      {active && loading ? (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-primary animate-pulse" />
      ) : tab.contentFormat === "markdown" ? (
        <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 text-[9px] font-mono font-medium text-emerald-600">
          MD
        </span>
      ) : null}
      <span
        role={onClose ? "button" : undefined}
        tabIndex={onClose ? -1 : undefined}
        aria-label={onClose ? closeLabel : undefined}
        title={onClose ? closeLabel : undefined}
        onClick={onClose}
        className="nowen-tab-close-btn ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-tx-tertiary opacity-60 hover:bg-app-active hover:text-tx-primary group-hover:opacity-100"
      >
        <X size={11} />
      </span>
      {active && (indicatorLayoutId ? (
        <motion.span
          layoutId={indicatorLayoutId}
          transition={MOTION_SPRING.snappy}
          className="absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-accent-primary"
        />
      ) : (
        <span className="absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-accent-primary" />
      ))}
    </>
  );
}

export default function NoteTabsBar() {
  const { state } = useApp("openNoteTabs", "activeNote", "noteLoading", "noteLoadingState", "notebooks", "selectedNotebookId", "notes", "editorSplit");
  const stateRef = useAppStateRef();
  const actions = useAppActions();
  const { loadNote, cancelNoteLoad } = useNoteLoader();
  const { t } = useTranslation();
  const { openNoteTabs, activeNote, noteLoading } = state;
  // 每个标签栏实例独立的指示条 id，分屏等多实例场景不会互相“抢”指示条。
  const tabIndicatorLayoutId = `note-tab-indicator-${useId()}`;
  const noteLoadingState = state.noteLoadingState ?? { pendingNoteId: null };
  const [contextMenu, setContextMenu] = useState<TabContextMenuState>(null);
  const [expandedMenuSection, setExpandedMenuSection] = useState<TabContextExpandedSection>(null);
  const [contextMenuLayout, setContextMenuLayout] = useState<ContextMenuLayout | null>(null);
  const [createMenu, setCreateMenu] = useState<KnowledgeTreeCreateMenuState | null>(null);
  const [createNotebookMenu, setCreateNotebookMenu] = useState<CreateNotebookMenuState>(null);
  const [templateParent, setTemplateParent] = useState<{ parentId: string | null } | null>(null);
  const [encryptedParent, setEncryptedParent] = useState<{ parentId: string | null } | null>(null);
  const [tabListMenu, setTabListMenu] = useState<TabListMenuState>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [dragInsertTarget, setDragInsertTarget] = useState<DragInsertTarget>(null);
  const [creating, setCreating] = useState(false);
  const [visibleTabIds, setVisibleTabIds] = useState<string[]>(() => openNoteTabs.map((tab) => tab.id));
  const menuRef = useRef<HTMLDivElement | null>(null);
  const createNotebookMenuRef = useRef<HTMLDivElement | null>(null);
  const tabListMenuRef = useRef<HTMLDivElement | null>(null);
  const tabListTriggerRef = useRef<HTMLButtonElement | null>(null);
  const tabsViewportRef = useRef<HTMLDivElement | null>(null);
  const tabsMeasureRef = useRef<HTMLDivElement | null>(null);
  const newTabButtonRef = useRef<HTMLButtonElement | null>(null);
  const suppressClickRef = useRef(false);
  const creatingRef = useRef(false);

  const notebookOptions = useMemo(() => {
    return state.notebooks
      .map((notebook) => ({
        notebook,
        label: getNotebookPath(state.notebooks, notebook.id).join(" / ") || notebook.name,
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [state.notebooks]);

  const validNotebookIds = useMemo(
    () => new Set(state.notebooks.map((notebook) => notebook.id)),
    [state.notebooks]
  );

  const targetTab = useMemo(() => {
    if (!contextMenu) return null;
    return openNoteTabs.find((tab) => tab.id === contextMenu.tabId) || null;
  }, [contextMenu, openNoteTabs]);

  const openNote = useCallback(async (noteId: string) => {
    if (activeNote?.id === noteId) {
      if (noteLoadingState.pendingNoteId && noteLoadingState.pendingNoteId !== noteId) {
        cancelNoteLoad();
      }
      return;
    }
    try { window.dispatchEvent(new CustomEvent("nowen:before-note-switch")); } catch { /* ignore */ }
    const targetTab = openNoteTabs.find((tab) => tab.id === noteId);
    await loadNote({
      noteId,
      summary: {
        title: targetTab?.title || t("editorTabs.noTitle"),
        notebookId: targetTab?.notebookId || "",
        contentFormat: targetTab?.contentFormat,
      },
      request: () => api.getNote(noteId),
      onSuccess: (note) => {
        const existingTab = openNoteTabs.find((tab) => tab.id === note.id);
        actions.setActiveNote(note);
        actions.setMobileView("editor");
        actions.openNoteTab({
          id: note.id,
          title: note.title,
          notebookId: note.notebookId,
          workspaceId: note.workspaceId,
          contentFormat: note.contentFormat,
          isLocked: note.isLocked,
          isTrashed: note.isTrashed,
          updatedAt: note.updatedAt,
          pinned: existingTab?.pinned,
        });
      },
    });
  }, [actions, activeNote?.id, cancelNoteLoad, loadNote, noteLoadingState.pendingNoteId, openNoteTabs, t]);

  const closeTab = useCallback((noteId: string) => {
    const closingActive = activeNote?.id === noteId;
    const nextTab = closingActive ? getNextTabAfterClose(openNoteTabs, noteId) : null;
    actions.closeNoteTab(noteId);
    if (!closingActive) return;
    if (nextTab) {
      void openNote(nextTab.id);
    } else {
      actions.setActiveNote(null);
    }
  }, [actions, activeNote?.id, openNote, openNoteTabs]);

  const ensureTargetActive = useCallback((tab: OpenNoteTab) => {
    if (activeNote?.id !== tab.id) {
      void openNote(tab.id);
    }
  }, [activeNote?.id, openNote]);

  const closeOtherTabs = useCallback((tab: OpenNoteTab) => {
    actions.setNoteTabs([tab]);
    ensureTargetActive(tab);
  }, [actions, ensureTargetActive]);

  const closeTabsToSide = useCallback((tab: OpenNoteTab, side: "left" | "right") => {
    const targetIndex = openNoteTabs.findIndex((item) => item.id === tab.id);
    if (targetIndex === -1) return;
    const nextTabs = side === "left"
      ? openNoteTabs.slice(targetIndex)
      : openNoteTabs.slice(0, targetIndex + 1);
    const activeKept = !!activeNote && nextTabs.some((item) => item.id === activeNote.id);
    actions.setNoteTabs(nextTabs);
    if (!activeKept) ensureTargetActive(tab);
  }, [actions, activeNote, ensureTargetActive, openNoteTabs]);

  const closeAllTabs = useCallback(() => {
    actions.clearNoteTabs();
    actions.setActiveNote(null);
  }, [actions]);

  const reorderTabs = useCallback((sourceId: string, target: NonNullable<DragInsertTarget>) => {
    if (sourceId === target.tabId) return;
    const source = openNoteTabs.find((tab) => tab.id === sourceId);
    if (!source) return;
    const withoutSource = openNoteTabs.filter((tab) => tab.id !== sourceId);
    const targetIndex = withoutSource.findIndex((tab) => tab.id === target.tabId);
    if (targetIndex === -1) return;
    const insertIndex = target.edge === "before" ? targetIndex : targetIndex + 1;
    const nextTabs = [...withoutSource];
    nextTabs.splice(insertIndex, 0, source);
    actions.setNoteTabs(nextTabs);
  }, [actions, openNoteTabs]);

  const updateDragInsertTarget = useCallback((event: React.DragEvent<HTMLElement>, tabId: string) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const edge = event.clientX < rect.left + rect.width / 2 ? "before" : "after";
    setDragInsertTarget((target) =>
      target?.tabId === tabId && target.edge === edge ? target : { tabId, edge }
    );
  }, []);

  const splitTab = useCallback((tab: OpenNoteTab, direction: "right" | "down") => {
    actions.splitEditor({ noteId: tab.id, direction });
  }, [actions]);

  const openNoteInTabs = useCallback((
    note: Awaited<ReturnType<typeof api.getNote>>,
    newlyCreated: boolean,
  ) => {
    if (newlyCreated) {
      requestNewNoteTitleFocus();
      markNewNoteForImmediateEdit(note.id);
      actions.setActiveNote(note);
    } else {
      actions.setActiveNote(note);
    }
    actions.setMobileView("editor");
    actions.openNoteTab({
      id: note.id,
      title: note.title,
      notebookId: note.notebookId,
      workspaceId: note.workspaceId,
      contentFormat: note.contentFormat,
      colorMark: note.colorMark,
      isLocked: note.isLocked,
      isTrashed: note.isTrashed,
      updatedAt: note.updatedAt,
    });
    actions.addNoteToList({
      id: note.id,
      userId: note.userId,
      title: note.title,
      contentText: note.contentText || "",
      notebookId: note.notebookId,
      workspaceId: note.workspaceId ?? null,
      isPinned: note.isPinned || 0,
      isFavorite: note.isFavorite || 0,
      isLocked: note.isLocked || 0,
      isArchived: note.isArchived || 0,
      isTrashed: note.isTrashed || 0,
      version: note.version || 1,
      sortOrder: note.sortOrder || 0,
      updatedAt: note.updatedAt,
      createdAt: note.createdAt,
      contentFormat: note.contentFormat,
      noteType: note.noteType,
      colorMark: note.colorMark ?? null,
    } as NoteListItem);
  }, [actions]);

  const refreshAfterCreate = useCallback((parentId?: string | null, nodeId?: string) => {
    if (parentId !== undefined) revealCreatedKnowledgeTreeNote(parentId, nodeId);
    emitKnowledgeTreeRefresh("content-created-from-tabs");
    actions.refreshNotebooks();
    actions.refreshNotes({ treeNotified: true });
  }, [actions]);

  const openNotebookPicker = useCallback((pendingAction: TabBarPendingCreateAction) => {
    const anchorRect = newTabButtonRef.current?.getBoundingClientRect();
    setCreateMenu(null);
    setCreateNotebookMenu({
      pendingAction,
      x: anchorRect?.left ?? Math.max(8, window.innerWidth / 2 - 144),
      y: anchorRect ? anchorRect.bottom + 6 : 48,
    });
  }, []);

  const resolveDirectNotebookId = useCallback((): string | null => {
    const candidateIds = [activeNote?.notebookId, state.selectedNotebookId].filter(Boolean) as string[];
    return candidateIds.find((id) => validNotebookIds.has(id)) ?? null;
  }, [activeNote?.notebookId, state.selectedNotebookId, validNotebookIds]);

  const resolveTreeTarget = useCallback(async (
    explicitNotebookId?: string | null,
  ): Promise<TabTreeTargetResolution> => {
    const [owned, shared] = await Promise.allSettled([
      knowledgeTreeApi.list(),
      knowledgeTreeApi.listShared(),
    ]);
    if (owned.status === "rejected") throw owned.reason;
    const nodes = [
      ...owned.value.nodes,
      ...(shared.status === "fulfilled" ? shared.value.nodes : []),
    ];

    let parent: KnowledgeTreeNode | null = null;
    let expectsParent = false;
    const directNotebookId = resolveDirectNotebookId();

    if (explicitNotebookId !== undefined) {
      if (explicitNotebookId) {
        parent = nodes.find((node) => node.resourceType === "notebook" && node.resourceId === explicitNotebookId) || null;
        expectsParent = true;
      }
    } else if (directNotebookId) {
      parent = nodes.find((node) => node.resourceType === "notebook" && node.resourceId === directNotebookId) || null;
      expectsParent = true;
    } else if (isRootDocumentNotebookId(activeNote?.notebookId)) {
      parent = null;
      expectsParent = false;
    } else {
      const activeTreeNode = activeNote?.id
        ? nodes.find((node) => node.resourceType === "note" && node.resourceId === activeNote.id && node.isDeleted !== 1) || null
        : null;
      const selectedTreeParentId = stateRef.current.selectedKnowledgeTreeParentId;
      if (activeTreeNode) {
        parent = activeTreeNode.parentId
          ? nodes.find((node) => node.id === activeTreeNode.parentId) || null
          : null;
        expectsParent = Boolean(activeTreeNode.parentId);
      } else if (selectedTreeParentId !== undefined) {
        parent = selectedTreeParentId
          ? nodes.find((node) => node.id === selectedTreeParentId) || null
          : null;
        expectsParent = selectedTreeParentId !== null;
      } else if (isRootDocumentNotebookId(state.selectedNotebookId) || state.notebooks.length === 0) {
        parent = null;
        expectsParent = false;
      } else {
        return { status: "pick-notebook" };
      }
    }

    if (expectsParent && !parent) throw new Error(t("knowledgeTreeUi.targetMissing"));
    if (parent && !parent.access.capabilities.canCreate) throw new Error(t("knowledgeTreeUi.cannotCreate"));
    if (parent && !isFolderUnlocked(parent, loadUnlockedFolderIds())) throw new Error(t("knowledgeTreeUi.unlockFirst"));

    return {
      status: "resolved",
      target: {
        parent,
        nodes,
        fallbackNotebookId: explicitNotebookId ?? directNotebookId ?? state.selectedNotebookId ?? state.notebooks[0]?.id ?? null,
      },
    };
  }, [activeNote?.id, activeNote?.notebookId, resolveDirectNotebookId, state.notebooks, state.selectedNotebookId, stateRef, t]);

  const createDirectNote = useCallback(async (
    contentFormat: CreateNoteFormat,
    notebookId: string | null,
    options?: { rootOnly?: boolean },
  ) => {
    const input = {
      title: t("common.untitledNote"),
      contentFormat,
      ...(contentFormat === "markdown" || contentFormat === "plaintext" ? { content: "", contentText: "" } : {}),
    };
    const note = notebookId
      ? await api.createNote({ notebookId, ...input })
      : options?.rootOnly
        ? await createRootDocument(input)
        : await createNoteWithoutNotebook(input);
    openNoteInTabs(note, true);
    const parentId = notebookId
      ? `notebook:${notebookId}`
      : isRootDocumentNotebookId(note.notebookId)
        ? null
        : note.notebookId
          ? `notebook:${note.notebookId}`
          : null;
    refreshAfterCreate(parentId, `note:${note.id}`);
  }, [openNoteInTabs, refreshAfterCreate, t]);

  const createFromTabMenu = useCallback(async (
    kind: KnowledgeTreeInlineCreateKind,
    explicitNotebookId?: string | null,
  ) => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateMenu(null);
    setCreateNotebookMenu(null);
    try {
      // 富文本 / Markdown / 纯文本优先走直建路径，兼顾离线队列与零笔记本场景。
      if (kind === "note" || kind === "markdown" || kind === "plaintext") {
        const contentFormat: CreateNoteFormat = kind === "note" ? "tiptap-json" : kind;
        if (explicitNotebookId !== undefined) {
          await createDirectNote(contentFormat, explicitNotebookId);
          return;
        }
        const directNotebookId = resolveDirectNotebookId();
        if (directNotebookId) {
          await createDirectNote(contentFormat, directNotebookId);
          return;
        }
        if (isRootDocumentNotebookId(activeNote?.notebookId)) {
          await createDirectNote(contentFormat, null, { rootOnly: true });
          return;
        }
        if (state.notebooks.length === 0) {
          await createDirectNote(contentFormat, null);
          return;
        }
        const resolution = await resolveTreeTarget();
        if (resolution.status === "pick-notebook") {
          openNotebookPicker({ type: "create", kind });
          return;
        }
        const targetParentId = resolution.target.parent?.id ?? null;
        const node = await knowledgeTreeApi.create({
          parentId: targetParentId,
          nodeType: kind === "plaintext" ? "note" : kind,
          ...(kind === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
          title: t("common.untitledNote"),
        });
        refreshAfterCreate(targetParentId, node.id);
        openNoteInTabs(await api.getNote(node.resourceId), true);
        return;
      }

      const resolution = await resolveTreeTarget(explicitNotebookId);
      if (resolution.status === "pick-notebook") {
        openNotebookPicker({ type: "create", kind });
        return;
      }
      let title = defaultInlineCreateTitle(kind);
      if (kind === "folder" || kind === "mindmap" || kind === "sheet" || kind === "excel") {
        const entered = await prompt({
          title: t("note.contextMenu.create"),
          defaultValue: title,
          confirmText: t("encryptedCreate.create"),
        });
        if (!entered?.trim()) return;
        title = entered.trim();
      }
      const targetParentId = resolution.target.parent?.id ?? null;
      const node = await knowledgeTreeApi.create({
        parentId: targetParentId,
        nodeType: kind,
        title,
      });
      refreshAfterCreate(targetParentId, node.id);
      if (kind === "folder") toast.success(t("mobileLite.directory.folderCreated"));
      else if (kind === "mindmap") pushMindMapAppPath(node.resourceId);
      else if (kind === "sheet") pushSheetAppPath(node.resourceId);
      else if (kind === "excel") pushExcelAppPath(node.resourceId);
      else openNoteInTabs(await api.getNote(node.resourceId), true);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || t("noteList.createFailed"));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [
    activeNote?.notebookId,
    createDirectNote,
    openNoteInTabs,
    openNotebookPicker,
    refreshAfterCreate,
    resolveDirectNotebookId,
    resolveTreeTarget,
    state.notebooks.length,
    t,
  ]);

  const openCreateDialogFromTabMenu = useCallback(async (
    dialogKind: "template" | "encrypted",
    explicitNotebookId?: string | null,
  ) => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateMenu(null);
    setCreateNotebookMenu(null);
    try {
      const resolution = await resolveTreeTarget(explicitNotebookId);
      if (resolution.status === "pick-notebook") {
        openNotebookPicker({ type: dialogKind });
        return;
      }
      const selection = { parentId: resolution.target.parent?.id ?? null };
      if (dialogKind === "template") setTemplateParent(selection);
      else setEncryptedParent(selection);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || t("knowledgeTreeUi.invalidTarget"));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [openNotebookPicker, resolveTreeTarget, t]);

  const importFromTabMenu = useCallback(async (
    kind: KnowledgeTreeImportKind,
    explicitNotebookId?: string | null,
  ) => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateMenu(null);
    setCreateNotebookMenu(null);
    try {
      const resolution = await resolveTreeTarget(explicitNotebookId);
      if (resolution.status === "pick-notebook") {
        openNotebookPicker({ type: "import", kind });
        return;
      }
      const { target } = resolution;
      const targetParentId = target.parent?.id ?? null;
      if (kind === "sheet") {
        const sheetNode = await importSheetIntoKnowledgeTree(target);
        if (!sheetNode) return;
        refreshAfterCreate(targetParentId, sheetNode.id);
        if (sheetNode.noteType === "excel") pushExcelAppPath(sheetNode.resourceId);
        else pushSheetAppPath(sheetNode.resourceId);
        return;
      }
      const importer = kind === "markdown" ? importMarkdownIntoKnowledgeTree
        : kind === "markdown-zip" ? importMarkdownZipIntoKnowledgeTree
          : kind === "word" ? importWordIntoKnowledgeTree
            : kind === "ppt" ? importPptIntoKnowledgeTree
              : kind === "html" ? importHtmlIntoKnowledgeTree
                : importWeChatArticleIntoKnowledgeTree;
      const note = await importer(target);
      if (!note) return;
      refreshAfterCreate(targetParentId, `note:${note.id}`);
      openNoteInTabs(note, false);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      toast.error(error?.message || t("knowledgeTreeUi.importFailed"));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, [openNoteInTabs, openNotebookPicker, refreshAfterCreate, resolveTreeTarget, t]);

  const executePendingCreateInNotebook = useCallback((
    pendingAction: TabBarPendingCreateAction,
    notebookId: string,
  ) => {
    if (pendingAction.type === "create") {
      void createFromTabMenu(pendingAction.kind, notebookId);
    } else if (pendingAction.type === "import") {
      void importFromTabMenu(pendingAction.kind, notebookId);
    } else {
      void openCreateDialogFromTabMenu(pendingAction.type, notebookId);
    }
  }, [createFromTabMenu, importFromTabMenu, openCreateDialogFromTabMenu]);

  const openTemplateNote = useCallback(async (result: { noteId: string; node: KnowledgeTreeNode }) => {
    refreshAfterCreate(templateParent?.parentId ?? null, result.node.id);
    openNoteInTabs(await api.getNote(result.noteId), true);
  }, [openNoteInTabs, refreshAfterCreate, templateParent?.parentId]);

  const copyFromTab = useCallback(async (
    tab: OpenNoteTab,
    type: "internal" | "wiki" | "markdown" | "title" | "id" | "path",
  ) => {
    const title = tab.title || t("editorTabs.noTitle");
    const notebookPath = getNotebookPath(state.notebooks, tab.notebookId);
    const value = type === "internal"
      ? buildNoteDeepLinkUrl(tab.id)
      : type === "wiki"
        ? buildWikiNoteLink(tab, t("editorTabs.noTitle"))
        : type === "markdown"
        ? `[${escapeMarkdownLinkText(title)}](note:${tab.id})`
        : type === "title"
          ? title
          : type === "id"
            ? tab.id
            : [...notebookPath, title].join(" / ") || title;
    const ok = await copyText(value);
    ok ? toast.success(t("editorTabs.copySuccess")) : toast.error(t("editorTabs.copyFailed"));
  }, [state.notebooks, t]);

  const openInNewTab = useCallback((tab: OpenNoteTab) => {
    window.open(buildNoteDeepLinkUrl(tab.id), "_blank", "noopener,noreferrer");
  }, []);

  const togglePinned = useCallback((tab: OpenNoteTab) => {
    actions.updateNoteTab({ id: tab.id, pinned: !tab.pinned });
  }, [actions]);

  const runMenuAction = useCallback((action: () => void) => {
    action();
    setContextMenu(null);
  }, []);

  const runCopyAction = useCallback((action: () => Promise<void>) => {
    void action();
    setContextMenu(null);
  }, []);

  const closeMenus = useCallback(() => {
    setContextMenu(null);
    setCreateMenu(null);
    setCreateNotebookMenu(null);
    setTabListMenu(null);
  }, []);
  useMobileBackClose(!!(contextMenu || createNotebookMenu || tabListMenu), closeMenus);

  useEffect(() => {
    if (!contextMenu && !createNotebookMenu && !tabListMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      if (createNotebookMenuRef.current?.contains(event.target as Node)) return;
      if (tabListMenuRef.current?.contains(event.target as Node)) return;
      if (tabListTriggerRef.current?.contains(event.target as Node)) return;
      closeMenus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMenus();
        if (tabListMenu) {
          window.requestAnimationFrame(() => tabListTriggerRef.current?.focus());
        }
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [closeMenus, contextMenu, createNotebookMenu, tabListMenu]);

  useEffect(() => {
    if (contextMenu && !targetTab) setContextMenu(null);
  }, [contextMenu, targetTab]);

  useEffect(() => {
    setExpandedMenuSection(null);
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || !targetTab || !menuRef.current) {
      setContextMenuLayout(null);
      return;
    }
    const next = computeContextMenuLayout(contextMenu.x, contextMenu.y, menuRef.current.scrollHeight);
    setContextMenuLayout((current) => (
      current
      && current.left === next.left
      && current.top === next.top
      && current.width === next.width
      && current.maxHeight === next.maxHeight
      && current.placement === next.placement
        ? current
        : next
    ));
  }, [contextMenu, targetTab, expandedMenuSection, openNoteTabs.length, state.editorSplit]);

  const handleContextMenuKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") {
      return;
    }
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    );
    if (buttons.length === 0) return;
    event.preventDefault();
    const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Home") {
      buttons[0]?.focus();
      return;
    }
    if (event.key === "End") {
      buttons[buttons.length - 1]?.focus();
      return;
    }
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = currentIndex === -1
      ? (delta > 0 ? 0 : buttons.length - 1)
      : (currentIndex + delta + buttons.length) % buttons.length;
    buttons[nextIndex]?.focus();
  }, []);

  const recomputeVisibleTabs = useCallback(() => {
    const viewport = tabsViewportRef.current;
    const measure = tabsMeasureRef.current;
    if (!viewport || !measure || viewport.clientWidth <= 0) return;

    const viewportStyle = window.getComputedStyle(viewport);
    const newTabButton = newTabButtonRef.current;
    const newTabButtonStyle = newTabButton ? window.getComputedStyle(newTabButton) : null;
    const reservedNewTabWidth = newTabButton
      ? newTabButton.getBoundingClientRect().width
        + (Number.parseFloat(newTabButtonStyle?.marginLeft || "") || 0)
        + (Number.parseFloat(newTabButtonStyle?.marginRight || "") || 0)
      : 0;
    const availableWidth = viewport.clientWidth
      - (Number.parseFloat(viewportStyle.paddingLeft) || 0)
      - (Number.parseFloat(viewportStyle.paddingRight) || 0)
      - reservedNewTabWidth;
    if (availableWidth <= 0) return;

    const measuredWidths = new Map<string, number>();
    measure.querySelectorAll<HTMLElement>("[data-note-tab-measure-id]").forEach((element) => {
      const id = element.dataset.noteTabMeasureId;
      if (!id) return;
      const style = window.getComputedStyle(element);
      measuredWidths.set(
        id,
        element.getBoundingClientRect().width
          + (Number.parseFloat(style.marginLeft) || 0)
          + (Number.parseFloat(style.marginRight) || 0),
      );
    });
    if (measuredWidths.size !== openNoteTabs.length) return;

    const activeId = activeNote?.id && measuredWidths.has(activeNote.id) ? activeNote.id : null;
    const nextVisible = new Set<string>();
    let usedWidth = 0;

    if (activeId) {
      nextVisible.add(activeId);
      usedWidth += measuredWidths.get(activeId) || 0;
    }

    for (const tab of openNoteTabs) {
      if (tab.id === activeId) continue;
      const width = measuredWidths.get(tab.id) || 0;
      if (usedWidth + width > availableWidth + 0.5) continue;
      nextVisible.add(tab.id);
      usedWidth += width;
    }

    if (nextVisible.size === 0 && openNoteTabs[0]) {
      nextVisible.add(openNoteTabs[0].id);
    }

    const orderedIds = openNoteTabs
      .filter((tab) => nextVisible.has(tab.id))
      .map((tab) => tab.id);
    setVisibleTabIds((current) => sameTabIds(current, orderedIds) ? current : orderedIds);
  }, [activeNote?.id, openNoteTabs]);

  useLayoutEffect(() => {
    recomputeVisibleTabs();
    const viewport = tabsViewportRef.current;
    const measure = tabsMeasureRef.current;
    if (!viewport || !measure) return;

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(recomputeVisibleTabs);
      observer.observe(viewport);
      observer.observe(measure);
      return () => observer.disconnect();
    }

    window.addEventListener("resize", recomputeVisibleTabs);
    return () => window.removeEventListener("resize", recomputeVisibleTabs);
  }, [recomputeVisibleTabs]);

  useLayoutEffect(() => {
    if (!tabListMenu) return;
    const activeItem = tabListMenuRef.current?.querySelector<HTMLButtonElement>('[aria-current="page"]');
    const firstItem = tabListMenuRef.current?.querySelector<HTMLButtonElement>("[data-note-tab-id]");
    (activeItem || firstItem)?.focus();
  }, [tabListMenu]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "w") return;
      if (isEditableTarget(event.target)) return;
      if (!activeNote || openNoteTabs.length === 0) return;
      event.preventDefault();
      closeTab(activeNote.id);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activeNote, closeTab, openNoteTabs.length]);

  const visibleIdSet = new Set(visibleTabIds);
  if (activeNote?.id) visibleIdSet.add(activeNote.id);
  const visibleTabs = openNoteTabs.filter((tab) => visibleIdSet.has(tab.id));
  const overflowTabs = openNoteTabs.filter((tab) => !visibleIdSet.has(tab.id));
  const activeTab = activeNote
    ? openNoteTabs.find((tab) => tab.id === activeNote.id) || null
    : null;
  const tabListTabs = overflowTabs.length > 0
    ? [activeTab, ...overflowTabs].filter((tab): tab is OpenNoteTab => !!tab)
    : openNoteTabs;

  const dialogs = (
    <>
      {templateParent && (
        <NoteTemplatePickerDialog
          open
          onClose={() => setTemplateParent(null)}
          parentId={templateParent.parentId}
          onCreate={async (templateId) => {
            await openTemplateNote(await noteTemplatesApi.createNote(templateId, templateParent.parentId));
          }}
          onCreatePlugin={async (pluginId, templateId, values) => {
            const result = await pluginApi.createNoteFromTemplate(pluginId, templateId, {
              workspaceId: getCurrentWorkspace(),
              parentId: templateParent.parentId,
              values,
            });
            await openTemplateNote({ noteId: result.noteId, node: result.node as KnowledgeTreeNode });
          }}
        />
      )}
      {encryptedParent && (
        <EncryptedNoteCreateDialog
          parentId={encryptedParent.parentId}
          onClose={() => setEncryptedParent(null)}
        />
      )}
    </>
  );

  if (openNoteTabs.length === 0) {
    return templateParent || encryptedParent ? dialogs : null;
  }

  const resolvedContextLayout = contextMenuLayout
    ?? (contextMenu ? computeContextMenuLayout(contextMenu.x, contextMenu.y, 320) : null);
  const createNotebookMenuX = createNotebookMenu ? Math.max(8, Math.min(createNotebookMenu.x, window.innerWidth - 300)) : 0;
  const createNotebookMenuY = createNotebookMenu ? Math.max(8, Math.min(createNotebookMenu.y, window.innerHeight - 360)) : 0;
  const tabListMenuX = tabListMenu ? Math.max(8, Math.min(tabListMenu.x, window.innerWidth - 296)) : 0;
  const tabListMenuY = tabListMenu ? Math.max(8, Math.min(tabListMenu.y, window.innerHeight - 96)) : 0;

  const targetTabIndex = targetTab ? openNoteTabs.findIndex((tab) => tab.id === targetTab.id) : -1;
  const leftTabCount = targetTabIndex > 0 ? targetTabIndex : 0;
  const rightTabCount = targetTabIndex >= 0 ? Math.max(0, openNoteTabs.length - 1 - targetTabIndex) : 0;
  const otherTabCount = Math.max(0, openNoteTabs.length - 1);
  const hasBatchClose = otherTabCount > 0;
  const hasActiveSplit = Boolean(state.editorSplit);
  const targetTabTitle = targetTab ? (targetTab.title || t("editorTabs.noTitle")) : "";
  const targetTabColorMark = targetTab
    ? (activeNote?.id === targetTab.id
      ? activeNote?.colorMark
      : (state.notes?.find((note) => note.id === targetTab.id)?.colorMark ?? targetTab.colorMark))
    : null;

  return (
    <div
      data-desktop-drag-region=""
      data-yields-to-keyboard=""
      className="relative hidden md:flex h-9 shrink-0 items-stretch border-b border-app-border bg-app-surface/60 overflow-hidden"
      aria-label={t("editorTabs.openedTabs")}
    >
      <div ref={tabsViewportRef} className="flex min-w-0 flex-1 items-stretch overflow-hidden px-2">
        {visibleTabs.map((tab) => {
          const active = activeNote?.id === tab.id;
          const title = tab.title || t("editorTabs.noTitle");
          return (
            <button
              key={tab.id}
              type="button"
              draggable
              onClick={(e) => {
                if (suppressClickRef.current) {
                  e.preventDefault();
                  return;
                }
                void openNote(tab.id);
              }}
              onDoubleClick={(event) => {
                if (suppressClickRef.current || (event.target as Element).closest('[role="button"]') || tab.isTrashed) return;
                revealKnowledgeTreeNote(tab.id, true, tab.notebookId);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu({ tabId: tab.id, x: e.clientX, y: e.clientY });
              }}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeTab(tab.id);
                }
              }}
              onDragStart={(e) => {
                setContextMenu(null);
                setCreateMenu(null);
                setDraggingTabId(tab.id);
                setDragInsertTarget(null);
                suppressClickRef.current = true;
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", tab.id);
              }}
              onDragOver={(e) => {
                if (!draggingTabId || draggingTabId === tab.id) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                updateDragInsertTarget(e, tab.id);
              }}
              onDragEnter={(e) => {
                if (!draggingTabId || draggingTabId === tab.id) return;
                updateDragInsertTarget(e, tab.id);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const sourceId = draggingTabId || e.dataTransfer.getData("text/plain");
                if (sourceId && dragInsertTarget) reorderTabs(sourceId, dragInsertTarget);
                setDraggingTabId(null);
                setDragInsertTarget(null);
                window.setTimeout(() => {
                  suppressClickRef.current = false;
                }, 0);
              }}
              onDragEnd={() => {
                setDraggingTabId(null);
                setDragInsertTarget(null);
                window.setTimeout(() => {
                  suppressClickRef.current = false;
                }, 0);
              }}
              className={cn(
                // 拖拽中的标签半透明需要过渡，否则拖起 / 放下时会闪一下。
                "nowen-tab-item group relative my-1 mr-1 flex max-w-[180px] min-w-[108px] shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-[color,background-color,box-shadow,opacity,border-color] duration-fast ease-standard",
                active
                  ? "bg-app-bg text-tx-primary shadow-sm ring-1 ring-app-border/70"
                  : "text-tx-secondary hover:bg-app-hover/90 hover:text-tx-primary",
                draggingTabId === tab.id && "opacity-45"
              )}
              title={`${title}\n${t("knowledgeTreeUi.locateByDoubleClick", { defaultValue: "双击在目录中定位" })}`}
            >
              {dragInsertTarget?.tabId === tab.id && dragInsertTarget.edge === "before" && (
                <span className="pointer-events-none absolute -left-0.5 top-1 bottom-1 z-10 w-0.5 rounded-full bg-accent-primary" />
              )}
              {dragInsertTarget?.tabId === tab.id && dragInsertTarget.edge === "after" && (
                <span className="pointer-events-none absolute -right-0.5 top-1 bottom-1 z-10 w-0.5 rounded-full bg-accent-primary" />
              )}
              <NoteTabVisual
                tab={tab}
                title={title}
                active={active}
                loading={active && noteLoading}
                colorMark={active ? activeNote?.colorMark : (state.notes?.find((note) => note.id === tab.id)?.colorMark ?? tab.colorMark)}
                closeLabel={t("editorTabs.close")}
                indicatorLayoutId={tabIndicatorLayoutId}
                onClose={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
              />
            </button>
          );
        })}
        <button
          ref={newTabButtonRef}
          type="button"
          data-open={createMenu ? "true" : undefined}
          className={cn(
            "nowen-tab-add-btn my-1 mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-tx-tertiary transition-[color,background-color,transform] duration-fast ease-standard hover:bg-app-hover hover:text-tx-primary active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-accent-primary disabled:cursor-not-allowed disabled:opacity-50",
            createMenu && "bg-accent-primary/12 text-accent-primary",
          )}
          onClick={(e) => {
            const anchor = e.currentTarget.getBoundingClientRect();
            setContextMenu(null);
            setCreateNotebookMenu(null);
            setTabListMenu(null);
            setCreateMenu((menu) => menu ? null : { parentId: null, anchor });
          }}
          disabled={creating}
          title={t("editorTabs.newDocument")}
          aria-label={t("editorTabs.newDocument")}
          aria-haspopup="menu"
          aria-expanded={Boolean(createMenu)}
        >
          <Plus size={16} className={cn("nowen-tab-add-icon", creating && "animate-pulse")} />
        </button>
      </div>

      <div
        ref={tabsMeasureRef}
        className="pointer-events-none invisible absolute left-0 top-0 -z-10 flex w-max items-stretch"
        aria-hidden="true"
      >
        {openNoteTabs.map((tab) => {
          const active = activeNote?.id === tab.id;
          const title = tab.title || t("editorTabs.noTitle");
          return (
            <div
              key={tab.id}
              data-note-tab-measure-id={tab.id}
              className="group relative my-1 mr-1 flex max-w-[180px] min-w-[108px] shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs"
            >
              <NoteTabVisual
                tab={tab}
                title={title}
                active={active}
                loading={active && noteLoading}
                closeLabel={t("editorTabs.close")}
              />
            </div>
          );
        })}
      </div>

      <div className="pointer-events-none w-8 shrink-0 bg-gradient-to-r from-transparent to-app-surface/80" />
      <div className="flex shrink-0 items-center border-l border-app-border/70 px-1">
        <EditorToolbarExpandSlot location="tabs" />
        <button
          ref={tabListTriggerRef}
          type="button"
          className={cn(
            "nowen-tab-switcher-btn flex h-7 items-center gap-1.5 rounded-lg border border-transparent px-2 text-xs text-tx-tertiary hover:border-app-border/70 hover:bg-app-hover hover:text-tx-primary",
            tabListMenu && "border-accent-primary/30 bg-accent-primary/10 text-accent-primary",
          )}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setContextMenu(null);
            setCreateMenu(null);
            setCreateNotebookMenu(null);
            setTabListMenu((menu) => menu ? null : {
              x: rect.right - 288,
              y: rect.bottom + 6,
            });
          }}
          aria-label={overflowTabs.length > 0 ? t("editorTabs.moreTabs") : t("editorTabs.allOpenedTabs")}
          title={overflowTabs.length > 0
            ? t("editorTabs.overflowTabCount", { count: overflowTabs.length })
            : t("editorTabs.openedTabCount", { count: openNoteTabs.length })}
          aria-haspopup="dialog"
          aria-expanded={!!tabListMenu}
        >
          {overflowTabs.length > 0 ? (
            <>
              <span>{t("editorTabs.moreTabs")}</span>
              <ChevronDown size={12} className={cn("transition-transform duration-fast", tabListMenu && "rotate-180")} />
            </>
          ) : (
            <>
              <List size={13} />
              <span className="min-w-4 rounded-full bg-app-hover px-1.5 py-0.5 text-center text-[10px] font-mono font-medium tabular-nums text-tx-secondary">
                {openNoteTabs.length}
              </span>
            </>
          )}
        </button>
      </div>

      {createMenu && (
        <KnowledgeTreeCreateDropdown
          menu={createMenu}
          align="left"
          ignoreTriggerRef={newTabButtonRef}
          ariaLabel={t("editorTabs.newDocument")}
          onClose={() => setCreateMenu(null)}
          onCreate={(_parentId, kind) => { void createFromTabMenu(kind); }}
          onCreateFromTemplate={() => { void openCreateDialogFromTabMenu("template"); }}
          onCreateEncrypted={() => { void openCreateDialogFromTabMenu("encrypted"); }}
          onImport={(_parentId, kind) => { void importFromTabMenu(kind); }}
        />
      )}

      {dialogs}

      {createNotebookMenu && createPortal(
        <div
          ref={createNotebookMenuRef}
          className="nowen-tab-popover fixed z-[80] w-72 overflow-hidden rounded-2xl border border-app-border/85 p-1.5"
          style={{ left: createNotebookMenuX, top: createNotebookMenuY }}
          role="menu"
        >
          <div className="nowen-tab-menu-header mb-1 rounded-xl border border-app-border/60 bg-app-surface/70 px-2.5 py-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-tx-primary">
              <span className="nowen-tab-emblem flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-accent-primary/12 text-accent-primary">
                <Folder size={13} />
              </span>
              <span className="truncate">{t("common.selectNotebook")}</span>
            </div>
            <p className="mt-1 pl-8 text-[11px] leading-snug text-tx-tertiary">{t("common.selectNotebookHint")}</p>
          </div>
          <div className="max-h-72 space-y-0.5 overflow-y-auto overscroll-contain py-0.5">
            {notebookOptions.map(({ notebook, label }) => (
              <button
                key={notebook.id}
                type="button"
                className="nowen-tab-row flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs text-tx-secondary hover:bg-app-hover hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none"
                onClick={() => executePendingCreateInNotebook(createNotebookMenu.pendingAction, notebook.id)}
                role="menuitem"
                title={label}
              >
                <span className="shrink-0 text-sm">{notebook.icon || "📁"}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
              </button>
            ))}
          </div>
        </div>,
        document.body
      )}

      {tabListMenu && createPortal(
        <div
          ref={tabListMenuRef}
          data-align="right"
          className="nowen-tab-popover fixed z-[80] w-72 overflow-hidden rounded-2xl border border-app-border/85 p-1.5"
          style={{ left: tabListMenuX, top: tabListMenuY }}
          role="dialog"
          aria-modal="false"
          aria-label={overflowTabs.length > 0 ? t("editorTabs.moreTabs") : t("editorTabs.allOpenedTabs")}
          data-testid="note-tabs-switcher"
        >
          <div className="nowen-tab-menu-header mb-1 flex items-center justify-between gap-2 rounded-xl border border-app-border/60 bg-app-surface/70 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-tx-primary">
              <span className="nowen-tab-emblem flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-accent-primary/12 text-accent-primary">
                <List size={13} />
              </span>
              <span className="truncate">
                {overflowTabs.length > 0
                  ? t("editorTabs.overflowTabCount", { count: overflowTabs.length })
                  : t("editorTabs.openedTabCount", { count: openNoteTabs.length })}
              </span>
            </span>
            <span className="shrink-0 rounded-full bg-app-hover px-2 py-0.5 text-[10px] font-mono font-medium tabular-nums text-tx-secondary">
              {openNoteTabs.length}
            </span>
          </div>
          <div className="max-h-[min(28rem,calc(100vh-6rem))] space-y-0.5 overflow-y-auto overscroll-contain py-0.5">
            {tabListTabs.map((tab) => {
              const active = activeNote?.id === tab.id;
              const title = tab.title || t("editorTabs.noTitle");
              return (
                <div
                  key={tab.id}
                  className={cn(
                    "group flex items-center rounded-xl px-1 transition-colors duration-fast",
                    active ? "bg-accent-primary/10" : "hover:bg-app-hover/90",
                  )}
                >
                  <button
                    type="button"
                    className="nowen-tab-row flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left text-xs text-tx-secondary hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none"
                    onClick={() => {
                      setTabListMenu(null);
                      void openNote(tab.id);
                    }}
                    aria-current={active ? "page" : undefined}
                    data-note-tab-id={tab.id}
                    title={title}
                  >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                      {active ? <Check size={13} className="text-accent-primary" /> : null}
                    </span>
                    {tab.pinned ? (
                      <Pin size={12} className="nowen-tab-icon-tilt shrink-0 fill-accent-primary/20 text-accent-primary" />
                    ) : tab.isLocked ? (
                      <Lock size={13} className="nowen-tab-icon-tilt shrink-0 text-orange-500" />
                    ) : tab.contentFormat === "markdown" ? (
                      <FileCode size={13} className="nowen-tab-icon-tilt shrink-0 text-emerald-500" />
                    ) : (
                      <FileText size={13} className="nowen-tab-icon-tilt shrink-0 text-tx-tertiary" />
                    )}
                    <span className={cn("min-w-0 flex-1 truncate", active && "font-semibold text-tx-primary")}>{title}</span>
                  </button>
                  <button
                    type="button"
                    className="nowen-tab-close-btn flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-tx-tertiary opacity-60 hover:bg-app-active hover:text-tx-primary group-hover:opacity-100"
                    onClick={() => closeTab(tab.id)}
                    aria-label={`${t("editorTabs.close")}：${title}`}
                    title={t("editorTabs.close")}
                    data-close-note-tab-id={tab.id}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>,
        document.body
      )}

      {contextMenu && targetTab && resolvedContextLayout && createPortal(
        <div
          ref={menuRef}
          data-testid="note-tab-context-menu"
          data-placement={resolvedContextLayout.placement}
          className="nowen-tab-popover fixed z-[80] overflow-y-auto overscroll-contain rounded-2xl border border-app-border/85 p-2"
          style={{
            left: resolvedContextLayout.left,
            top: resolvedContextLayout.top,
            width: resolvedContextLayout.width,
            maxHeight: resolvedContextLayout.maxHeight,
          }}
          role="menu"
          aria-label={t("editorTabs.tabActions")}
          onKeyDown={handleContextMenuKeyDown}
        >
          {/* 1. 轻巧标签名片：一眼确认当前操作对象 */}
          <div className="nowen-tab-menu-header mb-2 flex items-center gap-2 rounded-xl border border-app-border/60 bg-app-surface/75 px-2 py-1.5">
            <span
              className={cn(
                "nowen-tab-emblem flex h-6 w-6 shrink-0 items-center justify-center rounded-lg",
                targetTab.isLocked
                  ? "bg-orange-500/15 text-orange-600"
                  : targetTab.contentFormat === "markdown"
                    ? "bg-emerald-500/15 text-emerald-600"
                    : "bg-accent-primary/14 text-accent-primary",
              )}
            >
              {targetTab.isLocked ? (
                <Lock size={13} />
              ) : targetTab.contentFormat === "markdown" ? (
                <FileCode size={13} />
              ) : (
                <FileText size={13} />
              )}
            </span>
            <NoteColorMarkDot value={targetTabColorMark} />
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-tx-primary" title={targetTabTitle}>
              {targetTabTitle}
            </span>
            {targetTab.pinned ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-accent-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-accent-primary">
                <Pin size={9} className="fill-accent-primary/25" />
                {t("editorTabs.pinnedBadge")}
              </span>
            ) : targetTab.contentFormat === "markdown" ? (
              <span className="shrink-0 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-mono font-medium text-emerald-600">
                MD
              </span>
            ) : null}
          </div>

          {/* 2. 顶部高频「傻瓜式」快捷胶囊：固定 / 关闭 + 左右上下分屏 */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              role="menuitem"
              data-tab-action="pin"
              onClick={() => runMenuAction(() => togglePinned(targetTab))}
              className={cn(
                "nowen-tab-quick-tile flex flex-col items-start gap-1 rounded-xl border px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none",
                targetTab.pinned
                  ? "border-accent-primary/35 bg-accent-primary/10 text-accent-primary"
                  : "border-app-border/70 bg-app-surface/75 text-tx-primary hover:border-accent-primary/35 hover:bg-app-hover/90",
              )}
            >
              <span className="flex w-full items-center justify-between">
                <span
                  className={cn(
                    "flex h-5 w-5 items-center justify-center rounded-md",
                    targetTab.pinned ? "bg-accent-primary/16 text-accent-primary" : "bg-amber-500/12 text-amber-600",
                  )}
                >
                  {targetTab.pinned
                    ? <PinOff size={12} className="nowen-tab-icon-pin" />
                    : <Pin size={12} className="nowen-tab-icon-pin" />}
                </span>
                {targetTab.pinned && (
                  <span className="h-1.5 w-1.5 rounded-full bg-accent-primary" aria-hidden="true" />
                )}
              </span>
              <span className="w-full truncate text-xs font-medium">
                {targetTab.pinned ? t("editorTabs.unpinTab") : t("editorTabs.pinTab")}
              </span>
            </button>

            <button
              type="button"
              role="menuitem"
              data-tab-action="close"
              onClick={() => runMenuAction(() => closeTab(targetTab.id))}
              className="nowen-tab-quick-tile nowen-tab-quick-tile--danger flex flex-col items-start gap-1 rounded-xl border border-app-border/70 bg-app-surface/75 px-2.5 py-2 text-left text-tx-primary hover:border-accent-danger/35 hover:bg-accent-danger/10 hover:text-accent-danger focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none"
            >
              <span className="flex w-full items-center justify-between gap-1">
                <span className="flex h-5 w-5 items-center justify-center rounded-md bg-accent-danger/10 text-accent-danger">
                  <X size={12} className="nowen-tab-icon-close" />
                </span>
                <span className="rounded border border-app-border/80 bg-app-bg/80 px-1 py-0.5 text-[9px] font-mono leading-none text-tx-tertiary">
                  {CLOSE_TAB_SHORTCUT}
                </span>
              </span>
              <span className="w-full truncate text-xs font-medium">{t("editorTabs.close")}</span>
            </button>
          </div>

          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              role="menuitem"
              data-tab-action="split-right"
              onClick={() => runMenuAction(() => splitTab(targetTab, "right"))}
              className="nowen-tab-quick-tile flex items-center gap-1.5 rounded-xl border border-app-border/70 bg-app-surface/65 px-2.5 py-1.5 text-left text-xs font-medium text-tx-secondary hover:border-accent-primary/35 hover:bg-app-hover/90 hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none"
            >
              <Columns2 size={13} className="nowen-tab-icon-right shrink-0 text-sky-600" />
              <span className="truncate">{t("editorTabs.splitRight")}</span>
            </button>

            <button
              type="button"
              role="menuitem"
              data-tab-action="split-down"
              onClick={() => runMenuAction(() => splitTab(targetTab, "down"))}
              className="nowen-tab-quick-tile flex items-center gap-1.5 rounded-xl border border-app-border/70 bg-app-surface/65 px-2.5 py-1.5 text-left text-xs font-medium text-tx-secondary hover:border-accent-primary/35 hover:bg-app-hover/90 hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none"
            >
              <Rows2 size={13} className="nowen-tab-icon-down shrink-0 text-indigo-600" />
              <span className="truncate">{t("editorTabs.splitDown")}</span>
            </button>
          </div>

          {hasActiveSplit && (
            <button
              type="button"
              role="menuitem"
              data-tab-action="close-split"
              onClick={() => runMenuAction(actions.closeEditorSplit)}
              className="nowen-tab-quick-tile mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-600 hover:bg-amber-500/16 focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none"
            >
              <SquareX size={13} className="shrink-0" />
              <span className="truncate">{t("editorTabs.closeSplit")}</span>
            </button>
          )}

          <MenuSeparator />

          {/* 3. 核心直达操作：定位 / 复制链接 / 新标签页打开 */}
          <div className="space-y-0.5">
            <TabMenuItem
              icon={<LocateFixed size={13} className="nowen-tab-icon-tilt" />}
              iconWrapClass="bg-violet-500/12 text-violet-600"
              label={t("editorTabs.locateInTree")}
              disabled={Boolean(targetTab.isTrashed)}
              onClick={() => runMenuAction(() => revealKnowledgeTreeNote(targetTab.id, true, targetTab.notebookId))}
            />
            <TabMenuItem
              icon={<Link2 size={13} className="nowen-tab-icon-tilt" />}
              iconWrapClass="bg-sky-500/12 text-sky-600"
              label={t("editorTabs.copyInternalLink")}
              onClick={() => runCopyAction(() => copyFromTab(targetTab, "internal"))}
            />
            <TabMenuItem
              icon={<ExternalLink size={13} className="nowen-tab-icon-ne" />}
              iconWrapClass="bg-emerald-500/12 text-emerald-600"
              label={t("editorTabs.openInNewTab")}
              onClick={() => runMenuAction(() => openInNewTab(targetTab))}
            />
          </div>

          <MenuSeparator />

          {/* 4. 低频收缩分组：更多复制 + 批量关闭（互斥展开，保持菜单轻巧） */}
          <div className="space-y-0.5">
            <button
              type="button"
              aria-expanded={expandedMenuSection === "copy"}
              aria-controls="nowen-tab-menu-copy"
              onClick={() => setExpandedMenuSection((current) => (current === "copy" ? null : "copy"))}
              className="nowen-tab-row flex h-8 w-full items-center justify-between gap-2 rounded-xl px-1.5 text-left text-xs font-medium text-tx-secondary hover:bg-app-hover/90 hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-app-surface text-tx-tertiary">
                  <Copy size={13} className="nowen-tab-icon-tilt" />
                </span>
                <span className="truncate">{t("editorTabs.moreCopy")}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <span className="rounded-full bg-app-surface px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-tx-tertiary">
                  5
                </span>
                <ChevronRight
                  size={13}
                  aria-hidden="true"
                  className={cn(
                    "text-tx-tertiary transition-transform duration-fast",
                    expandedMenuSection === "copy" && "rotate-90 text-accent-primary",
                  )}
                />
              </span>
            </button>

            {expandedMenuSection === "copy" && (
              <div
                id="nowen-tab-menu-copy"
                role="group"
                aria-label={t("editorTabs.moreCopy")}
                className="nowen-tab-accordion-body space-y-0.5 rounded-xl border border-app-border/60 bg-app-surface/75 p-1"
              >
                <TabMenuSubItem
                  icon={<Brackets size={13} className="text-violet-600" />}
                  label={t("editorTabs.copyWikiLink")}
                  badge="[[]]"
                  onClick={() => runCopyAction(() => copyFromTab(targetTab, "wiki"))}
                />
                <TabMenuSubItem
                  icon={<FileCode size={13} className="text-emerald-600" />}
                  label={t("editorTabs.copyMarkdownLink")}
                  badge="MD"
                  onClick={() => runCopyAction(() => copyFromTab(targetTab, "markdown"))}
                />
                <TabMenuSubItem
                  icon={<Type size={13} className="text-sky-600" />}
                  label={t("editorTabs.copyTitle")}
                  onClick={() => runCopyAction(() => copyFromTab(targetTab, "title"))}
                />
                <TabMenuSubItem
                  icon={<FolderTree size={13} className="text-amber-600" />}
                  label={t("editorTabs.copyReadablePath")}
                  onClick={() => runCopyAction(() => copyFromTab(targetTab, "path"))}
                />
                <TabMenuSubItem
                  icon={<Hash size={13} className="text-tx-tertiary" />}
                  label={t("editorTabs.copyNoteId")}
                  onClick={() => runCopyAction(() => copyFromTab(targetTab, "id"))}
                />
              </div>
            )}

            {hasBatchClose && (
              <>
                <button
                  type="button"
                  aria-expanded={expandedMenuSection === "close"}
                  aria-controls="nowen-tab-menu-close"
                  onClick={() => setExpandedMenuSection((current) => (current === "close" ? null : "close"))}
                  className="nowen-tab-row flex h-8 w-full items-center justify-between gap-2 rounded-xl px-1.5 text-left text-xs font-medium text-tx-secondary hover:bg-app-hover/90 hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-accent-danger/10 text-accent-danger">
                      <ListX size={13} className="nowen-tab-icon-tilt" />
                    </span>
                    <span className="truncate">{t("editorTabs.batchClose")}</span>
                  </span>
                  <ChevronRight
                    size={13}
                    aria-hidden="true"
                    className={cn(
                      "shrink-0 text-tx-tertiary transition-transform duration-fast",
                      expandedMenuSection === "close" && "rotate-90 text-accent-danger",
                    )}
                  />
                </button>

                {expandedMenuSection === "close" && (
                  <div
                    id="nowen-tab-menu-close"
                    role="group"
                    aria-label={t("editorTabs.batchClose")}
                    className="nowen-tab-accordion-body space-y-0.5 rounded-xl border border-app-border/60 bg-app-surface/75 p-1"
                  >
                    <TabMenuSubItem
                      icon={<ListX size={13} className="text-tx-secondary" />}
                      label={t("editorTabs.closeOtherTabs")}
                      badge={String(otherTabCount)}
                      onClick={() => runMenuAction(() => closeOtherTabs(targetTab))}
                    />
                    {rightTabCount > 0 && (
                      <TabMenuSubItem
                        icon={<ArrowRightToLine size={13} className="text-tx-secondary" />}
                        label={t("editorTabs.closeTabsToRight")}
                        badge={String(rightTabCount)}
                        onClick={() => runMenuAction(() => closeTabsToSide(targetTab, "right"))}
                      />
                    )}
                    {leftTabCount > 0 && (
                      <TabMenuSubItem
                        icon={<ArrowLeftToLine size={13} className="text-tx-secondary" />}
                        label={t("editorTabs.closeTabsToLeft")}
                        badge={String(leftTabCount)}
                        onClick={() => runMenuAction(() => closeTabsToSide(targetTab, "left"))}
                      />
                    )}
                    <TabMenuSubItem
                      icon={<X size={13} />}
                      label={t("editorTabs.closeAllTabs")}
                      badge={String(openNoteTabs.length)}
                      danger
                      onClick={() => runMenuAction(closeAllTabs)}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function MenuSeparator() {
  return <div className="mx-1 my-1.5 h-px bg-app-border/70" />;
}

function TabMenuItem({
  icon,
  iconWrapClass,
  label,
  disabled = false,
  onClick,
}: {
  icon: React.ReactNode;
  iconWrapClass?: string;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className="nowen-tab-row flex h-8 w-full items-center gap-2 rounded-xl px-1.5 text-left text-xs font-medium text-tx-secondary hover:bg-app-hover/90 hover:text-tx-primary focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-tx-secondary"
      onClick={onClick}
      role="menuitem"
    >
      <span
        className={cn(
          "flex h-6 w-6 shrink-0 items-center justify-center rounded-lg",
          iconWrapClass || "bg-app-surface text-tx-tertiary",
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

function TabMenuSubItem({
  icon,
  label,
  badge,
  danger = false,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  badge?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={cn(
        "nowen-tab-row flex h-7 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-accent-primary focus:outline-none",
        danger
          ? "text-accent-danger hover:bg-accent-danger/10"
          : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
      )}
      onClick={onClick}
      role="menuitem"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">{icon}</span>
        <span className="truncate">{label}</span>
      </span>
      {badge && (
        <span
          className={cn(
            "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-mono tabular-nums",
            danger ? "bg-accent-danger/12 text-accent-danger" : "bg-app-bg/90 text-tx-tertiary",
          )}
        >
          {badge}
        </span>
      )}
    </button>
  );
}
