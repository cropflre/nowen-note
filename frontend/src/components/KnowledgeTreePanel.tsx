import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  BrainCircuit,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ChevronsDown,
  ChevronsUp,
  CircleAlert,
  CornerLeftUp,
  FileCode,
  FileText,
  FileType2,
  Presentation,
  Folder,
  ListFilter,
  Loader2,
  LockKeyhole,
  MoreHorizontal,
  Paperclip,
  Pin,
  Plus,
  RefreshCw,
  Search,
  SplitSquareHorizontal,
  SplitSquareVertical,
  Star,
  Trash2,
  TreePine,
  Table2,
  FileSpreadsheet,
  X,
} from "lucide-react";

import { AttachmentDetailDrawer, KnowledgeTreePermissionsDialog } from "@/components/lazyDialogs";
import FolderPasswordDialog from "@/components/FolderPasswordDialog";
import {
  KnowledgeTreeBatchMovePanel,
  KnowledgeTreeBatchToolbar,
} from "@/components/KnowledgeTreeBatchActions";
import KnowledgeTreeDropdownMenu from "@/components/KnowledgeTreeDropdownMenu";
import KnowledgeSearchScopeMenuButton from "@/components/KnowledgeSearchScopeMenuButton";
import KnowledgeSearchScopeSwitch from "@/components/KnowledgeSearchScopeSwitch";
import MobileSidebarSearchPortal from "@/components/MobileSidebarSearchPortal";
import KnowledgeTreeNodeMenu from "@/components/KnowledgeTreeNodeMenu";
import KnowledgeTreeInlineRename from "@/components/KnowledgeTreeInlineRename";
import {
  importHtmlIntoKnowledgeTree,
  importMarkdownIntoKnowledgeTree,
  importMarkdownZipIntoKnowledgeTree,
  importSheetIntoKnowledgeTree,
  importWeChatArticleIntoKnowledgeTree,
  importWordIntoKnowledgeTree,
  importPptIntoKnowledgeTree,
  type KnowledgeTreeImportKind,
} from "@/components/knowledgeTreeImport";
import { choose, confirm, prompt } from "@/components/ui/confirm";
import { useContextMenu } from "@/hooks/useContextMenu";
import { useFolderUnlock } from "@/hooks/useFolderUnlock";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import { useMobileSidebarControlsCollapsed } from "@/hooks/useMobileSidebarControlsCollapsed";
import { useSidebarTextStyle } from "@/hooks/useSidebarTextStyle";
import { useKnowledgeTreeDisplaySize } from "@/hooks/useKnowledgeTreeDisplaySize";
import { api } from "@/lib/api";
import { NOTE_VISUAL_META, resolveNoteVisualKind } from "@/lib/noteTypeIcon";
import { getCurrentMindMapAppId, pushMindMapAppPath, subscribeMindMapAppPath } from "@/lib/mindMapDeepLink";
import { pushSheetAppPath } from "@/lib/sheetDeepLink";
import { pushExcelAppPath } from "@/lib/excelDeepLink";
import { markNewNoteForImmediateEdit } from "@/lib/newNoteImmediateEdit";
import { affectedKnowledgeNoteIds } from "@/lib/knowledgeTreeDeleteReconcile";
import {
  knowledgeTreeRangeSelection,
  topLevelSelectedKnowledgeNodes,
} from "@/lib/knowledgeTreeMultiSelect";
import {
  defaultInlineCreateTitle,
  normalizeInlineCreateTitle,
  type KnowledgeTreeInlineCreateKind,
  type KnowledgeTreeInlineDraft,
} from "@/lib/knowledgeTreeInlineCreate";
import {
  alignKnowledgeTreeAnchorToTop,
  scheduleKnowledgeTreeTopAlignment,
} from "@/lib/knowledgeTreeInlineScroll";
import {
  buildMobileKnowledgeTreePath,
  loadMobileKnowledgeTreeRecentEntries,
  saveMobileKnowledgeTreeRecentEntries,
  upsertMobileKnowledgeTreeRecentEntry,
} from "@/lib/mobileKnowledgeTree";
import {
  knowledgeTreeApi,
  type KnowledgeTreeNode,
} from "@/lib/knowledgeTreeApi";
import { KNOWLEDGE_TREE_CHANGED_EVENT, useActiveSidebarSurface, useKnowledgeTreeReload } from "@/hooks/useKnowledgeTreeReload";
import { ROW_MENU_BUTTON, useTreeRowFocus } from "@/hooks/useTreeRowFocus";
import { isActiveKnowledgeTreeDocument } from "@/lib/knowledgeTreeModel";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import {
  buildKnowledgeTreeExpandedIdsForDepth,
  getKnowledgeTreeExpansionScope,
  getKnowledgeTreeExpansionSnapshot,
  initializeKnowledgeTreeExpansion,
  saveKnowledgeTreeExpansion,
  subscribeKnowledgeTreeExpansion,
  type KnowledgeTreeVisibleDepth,
} from "@/lib/knowledgeTreeExpansion";
import {
  forgetUnlockedFolder,
  hideLockedFolderDescendants,
  isFolderUnlocked,
  KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT,
  loadUnlockedFolderIds,
  rememberUnlockedFolder,
} from "@/lib/knowledgeTreePassword";
import {
  buildFirstLevelNoteCounts,
} from "@/lib/knowledgeTreeStats";
import { toast } from "@/lib/toast";
import {
  compareKnowledgeTreeManualOrder,
  compareKnowledgeTreePinnedPriority,
  KNOWLEDGE_TREE_SORT_CHANGED_EVENT,
  KNOWLEDGE_TREE_SORT_OPTIONS,
  loadKnowledgeTreeSortMode,
  planKnowledgeTreeSiblingReorder,
  saveKnowledgeTreeSortMode,
  sortKnowledgeTreeMoveTargets,
  type KnowledgeTreeSiblingDropPlacement,
  type KnowledgeTreeSortMode,
} from "@/lib/knowledgeTreeSort";
import {
  buildKnowledgeTreeAncestorDropTargets,
  createKnowledgeTreeDragAutoScroller,
  getActiveExternalNoteDrag,
  KNOWLEDGE_TREE_HOVER_EXPAND_DELAY_MS,
  planKnowledgeTreeCrossParentSiblingReorder,
  resolveKnowledgeTreeDropTarget,
  setActiveExternalNoteDrag,
  subscribeActiveExternalNoteDrag,
  type KnowledgeTreeDragAutoScroller,
  type KnowledgeTreeDragScrollDirection,
  type KnowledgeTreeResolvedDrop,
} from "@/lib/knowledgeTreeDrag";
import {
  detectNoteWorkspaceSurface,
  usesThreeColumnFolderNavigation,
  type NoteWorkspaceLayoutMode,
} from "@/lib/noteWorkspaceLayout";
import {
  KNOWLEDGE_TREE_OPEN_FOLDER_EVENT,
  type KnowledgeTreeOpenFolderDetail,
} from "@/lib/threeColumnFolderContents";
import { cn } from "@/lib/utils";
import NoteColorMarkDot from "@/components/NoteColorMarkDot";
import {
  filterKnowledgeTreeNodes,
  isSharedRoot,
} from "@/lib/sharedKnowledgeTree";
import {
  consumePendingKnowledgeTreeReveal,
  KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT,
  KNOWLEDGE_TREE_REVEAL_NOTE_EVENT,
  peekPendingKnowledgeTreeReveal,
  revealCreatedKnowledgeTreeNote,
  revealKnowledgeTreeNote,
  type KnowledgeTreeClearSearchDetail,
  type KnowledgeTreeRevealNoteDetail,
} from "@/lib/knowledgeTreeCreateVisibility";
import { useApp, useAppActions } from "@/store/AppContext";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

export const FOCUS_KNOWLEDGE_TREE_EVENT = "nowen:focus-knowledge-tree";
export { KNOWLEDGE_TREE_CHANGED_EVENT };
const DESKTOP_COMPACT_TOOLBAR_WIDTH = 280;

function buildChildren(nodes: KnowledgeTreeNode[]) {
  const result = new Map<string | null, KnowledgeTreeNode[]>();
  for (const node of nodes) {
    const siblings = result.get(node.parentId) || [];
    siblings.push(node);
    result.set(node.parentId, siblings);
  }
  for (const siblings of result.values()) {
    siblings.sort(compareKnowledgeTreeManualOrder);
  }
  return result;
}

function nodeIcon(node: KnowledgeTreeNode) {
  if (node.nodeType === "folder") {
    return node.icon
      ? <span data-knowledge-tree-icon="" className="w-[15px] shrink-0 text-center text-sm leading-none">{node.icon}</span>
      : <Folder data-knowledge-tree-icon="" size={15} className="shrink-0 text-amber-500" />;
  }
  if (node.nodeType === "mindmap") return <BrainCircuit data-knowledge-tree-icon="" size={15} className="shrink-0 text-accent-primary" />;
  if (node.resourceType === "file") return <Paperclip data-knowledge-tree-icon="" size={15} className="shrink-0 text-amber-500" />;
  const { Icon, className } = NOTE_VISUAL_META[resolveNoteVisualKind(node)];
  return <Icon data-knowledge-tree-icon="" size={15} className={cn("shrink-0", className)} />;
}

function draftIcon(kind: KnowledgeTreeInlineCreateKind) {
  if (kind === "folder") return <Folder size={15} className="shrink-0 text-amber-500" />;
  if (kind === "markdown") return <FileCode size={15} className="shrink-0 text-emerald-500" />;
  if (kind === "word") return <FileType2 size={15} className="shrink-0 text-blue-500" />;
  if (kind === "ppt") return <Presentation size={15} className="shrink-0 text-orange-500" />;
  if (kind === "mindmap") return <BrainCircuit size={15} className="shrink-0 text-accent-primary" />;
  if (kind === "sheet") return <Table2 size={15} className="shrink-0 text-sky-500" />;
  if (kind === "excel") return <FileSpreadsheet size={15} className="shrink-0 text-emerald-600" />;
  return <FileText size={15} className="shrink-0 text-accent-primary" />;
}

function descendantsOf(nodeId: string, children: Map<string | null, KnowledgeTreeNode[]>) {
  const result = new Set<string>();
  const visit = (parentId: string) => {
    for (const child of children.get(parentId) || []) {
      if (result.has(child.id)) continue;
      result.add(child.id);
      visit(child.id);
    }
  };
  visit(nodeId);
  return result;
}

function emitTreeChanged(reason: string, resourceId?: string) {
  window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_CHANGED_EVENT, { detail: { reason, resourceId } }));
}

function MovePanel({
  node,
  nodes,
  children,
  sortMode,
  onMoved,
  onClose,
}: {
  node: KnowledgeTreeNode;
  nodes: KnowledgeTreeNode[];
  children: Map<string | null, KnowledgeTreeNode[]>;
  sortMode: KnowledgeTreeSortMode;
  onMoved: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [filterQuery, setFilterQuery] = useState("");
  const [foldersOnly, setFoldersOnly] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  // 面板盖住目录树：焦点要跟进来，关闭后回到原来的节点。聚焦面板本身，手机上不会弹出键盘。
  useEffect(() => {
    const opener = document.activeElement;
    panelRef.current?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement === document.body && opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  const blocked = useMemo(() => {
    const result = descendantsOf(node.id, children);
    result.add(node.id);
    return result;
  }, [children, node.id]);
  const sortedCandidates = useMemo(() => {
    const base = nodes.filter((candidate) =>
      !blocked.has(candidate.id)
      && candidate.access.capabilities.canCreate
      && (node.sharedRootId
        ? candidate.sharedRootId === node.sharedRootId
        : !candidate.sharedRootId),
    );
    return sortKnowledgeTreeMoveTargets(base, sortMode, nodes);
  }, [blocked, node.sharedRootId, nodes, sortMode]);
  const candidates = useMemo(() => {
    const keyword = filterQuery.trim().toLocaleLowerCase();
    return sortedCandidates.filter((candidate) => {
      if (foldersOnly && candidate.nodeType !== "folder") return false;
      if (!keyword) return true;
      if (candidate.title.toLocaleLowerCase().includes(keyword)) return true;
      const parentPath = candidate.parentId ? buildMobileKnowledgeTreePath(candidate, nodes) : "";
      return parentPath.toLocaleLowerCase().includes(keyword);
    });
  }, [filterQuery, foldersOnly, nodes, sortedCandidates]);
  const sortLabel = t(KNOWLEDGE_TREE_SORT_OPTIONS.find((option) => option.value === sortMode)?.labelKey ?? "knowledgeTreeUi.manualSort");
  const allowRoot = !node.sharedRootId && !filterQuery.trim();

  const move = async (parentId: string | null) => {
    if ((node.parentId ?? null) === parentId) {
      onClose();
      return;
    }
    try {
      await knowledgeTreeApi.move(node.id, { parentId });
      emitTreeChanged("node-moved");
      toast.success(t("knowledgeTreeUi.moved"));
      onMoved();
      onClose();
    } catch (error: any) {
      toast.error(error?.message || t("knowledgeTreeUi.moveFailed"));
    }
  };

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="dialog"
      aria-label={t("knowledgeTreeUi.moveTitle", { title: node.title })}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
      data-knowledge-tree-move-panel="" className="absolute inset-0 z-30 flex flex-col bg-app-sidebar outline-none"
    >
      <MobileBackClose onBack={onClose} />
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-app-border px-3">
        <Folder size={16} className="shrink-0 text-amber-500" />
        <div className="min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{t("knowledgeTreeUi.moveTitle", { title: node.title })}</div>
        <button type="button" onClick={onClose} className="shrink-0 rounded-md p-1.5 text-tx-tertiary hover:bg-app-hover" aria-label={t("knowledgeTreeUi.closeMove")}><X size={16} /></button>
      </header>
      <div className="shrink-0 space-y-1.5 border-b border-app-border/70 px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-tx-tertiary" />
            <input
              type="text"
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              placeholder={t("knowledgeTreeUi.searchTarget")}
              aria-label={t("knowledgeTreeUi.searchMoveTarget")}
              className="h-8 w-full rounded-md border border-app-border bg-app-bg pl-7 pr-7 text-xs text-tx-primary placeholder:text-tx-tertiary outline-none focus:border-accent-primary"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                aria-label={t("knowledgeTreeUi.clearSearch")}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setFoldersOnly((current) => !current)}
            aria-pressed={foldersOnly}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors",
              foldersOnly
                ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary"
                : "border-app-border bg-app-bg text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
            )}
          >
            <Folder size={12} className="shrink-0" />
            <span>{t("knowledgeTreeUi.foldersOnly")}</span>
          </button>
        </div>
        <div className="flex items-center justify-between px-0.5 text-[11px] text-tx-tertiary">
          <span>{t("knowledgeTreeUi.foldersFirst", { mode: sortLabel })}</span>
          <span className="tabular-nums">{t("knowledgeTreeUi.items", { count: candidates.length })}</span>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {allowRoot && (
          <button
            type="button"
            disabled={node.parentId === null}
            onClick={() => void move(null)}
            className="mb-1 flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            <TreePine size={14} className="shrink-0 text-accent-primary" /><span className="min-w-0 flex-1 truncate">{t("knowledgeTreeUi.root")}</span>
          </button>
        )}
        {candidates.map((candidate) => {
          const parentPath = candidate.parentId ? buildMobileKnowledgeTreePath(candidate, nodes) : "";
          return (
            <button
              key={candidate.id}
              type="button"
              disabled={(node.parentId ?? null) === candidate.id}
              onClick={() => void move(candidate.id)}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:cursor-not-allowed disabled:opacity-40"
              title={parentPath ? `${parentPath} / ${candidate.title}` : candidate.title}
            >
              {nodeIcon(candidate)}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{candidate.title}</span>
                {parentPath && (
                  <span className="block truncate text-[11px] text-tx-tertiary">{parentPath}</span>
                )}
              </span>
            </button>
          );
        })}
        {candidates.length === 0 && (filterQuery.trim() || foldersOnly || node.parentId === null) && (
          <p className="py-10 text-center text-xs text-tx-tertiary">{t("knowledgeTreeUi.noTarget")}</p>
        )}
      </div>
    </div>
  );
}

export interface KnowledgeTreePanelProps {
  variant?: "desktop" | "mobile";
  className?: string;
  createRequest?: KnowledgeTreeInlineCreateRequest;
  importRequest?: KnowledgeTreeImportRequest;
  templateCreateRequest?: KnowledgeTreeTemplateCreateRequest;
  layoutMode?: NoteWorkspaceLayoutMode;
}

export interface KnowledgeTreeInlineCreateRequest {
  requestId: number;
  parentId: string | null;
  kind: KnowledgeTreeInlineCreateKind;
}

export interface KnowledgeTreeImportRequest {
  requestId: number;
  parentId: string | null;
  kind: KnowledgeTreeImportKind;
}

export interface KnowledgeTreeTemplateCreateRequest {
  requestId: number;
  parentId: string | null;
  templateId: string;
  onCompleted: () => void;
  onFailed: (error: Error) => void;
}

export function KnowledgeTreePanel({
  variant = "desktop",
  className,
  createRequest,
  importRequest,
  templateCreateRequest,
  layoutMode = "standard",
}: KnowledgeTreePanelProps) {
  const { t } = useTranslation();
  const { state } = useApp("noteListCollapsed", "viewMode", "searchQuery", "selectedNotebookId", "activeNote", "notebooks");
  const actions = useAppActions();
  const { loadNote, cancelNoteLoad } = useNoteLoader();
  const activeMindMapId = useSyncExternalStore(subscribeMindMapAppPath, getCurrentMindMapAppId, () => null);
  const [mobileControlsCollapsed] = useMobileSidebarControlsCollapsed();
  const [sidebarTextStyle] = useSidebarTextStyle();
  const [treeDisplaySize] = useKnowledgeTreeDisplaySize();
  const classicText = sidebarTextStyle === "classic";
  const controlsCollapsed = variant === "mobile" && mobileControlsCollapsed;
  const threeColumnFolderNavigation = usesThreeColumnFolderNavigation({
    mode: layoutMode,
    noteListCollapsed: state.noteListCollapsed,
    desktopSurface: variant === "desktop",
  });
  const [workspaceSurface] = useState(() => detectNoteWorkspaceSurface());
  const surfaceActive = useActiveSidebarSurface(variant);
  const rootRef = useRef<HTMLElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const draftInputRef = useRef<HTMLInputElement>(null);
  const handledCreateRequestRef = useRef<number | null>(null);
  const handledImportRequestRef = useRef<number | null>(null);
  const handledTemplateCreateRequestRef = useRef<number | null>(null);
  const mobileActionsButtonRef = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState(() => state.viewMode === "search" ? state.searchQuery : "");
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const [searchDisclosure, setSearchDisclosure] = useState(() => ({
    query: normalizedQuery,
    collapsedIds: new Set<string>(),
  }));
  const [draft, setDraft] = useState<KnowledgeTreeInlineDraft | null>(null);
  const draftParentIdRef = useRef<string | null>(null);
  draftParentIdRef.current = draft?.parentId ?? null;
  const [permissionsNode, setPermissionsNode] = useState<KnowledgeTreeNode | null>(null);
  const [previewFileId, setPreviewFileId] = useState<string | null>(null);
  const [movingNode, setMovingNode] = useState<KnowledgeTreeNode | null>(null);
  const [batchMoving, setBatchMoving] = useState(false);
  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(() => new Set());
  const [pendingCreatedNodeId, setPendingCreatedNodeId] = useState<string | null>(null);
  const [inlineRenameNodeId, setInlineRenameNodeId] = useState<string | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [unlockedFolderIds, setUnlockedFolderIds] = useState<Set<string>>(() => loadUnlockedFolderIds());
  const [passwordDialog, setPasswordDialog] = useState<{ node: KnowledgeTreeNode; mode: "unlock" | "manage" } | null>(null);
  const { withFolderUnlock, folderUnlockDialog } = useFolderUnlock(t("knowledgeTreeUi.unlockBeforePromote"));
  const [pendingFolderAction, setPendingFolderAction] = useState<{
    nodeId: string;
    action: "select" | "toggle";
  } | null>(null);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [compactDesktopToolbar, setCompactDesktopToolbar] = useState(false);
  const [currentSortMode, setCurrentSortMode] = useState<KnowledgeTreeSortMode>(() => loadKnowledgeTreeSortMode());
  const [treeDropTarget, setTreeDropTarget] = useState<KnowledgeTreeResolvedDrop | null>(null);
  const [draggedTreeNodeId, setDraggedTreeNodeId] = useState<string | null>(null);
  const [draggedTreeNodeIds, setDraggedTreeNodeIds] = useState<string[]>([]);
  const [activeDockTarget, setActiveDockTarget] = useState<{ isRoot: boolean; parentId: string | null } | null>(null);
  const [dragScrollDirection, setDragScrollDirection] = useState<KnowledgeTreeDragScrollDirection>(0);
  const [hoverExpandNodeId, setHoverExpandNodeId] = useState<string | null>(null);
  const externalDraggedNoteId = useSyncExternalStore(
    subscribeActiveExternalNoteDrag,
    getActiveExternalNoteDrag,
    () => null,
  );
  const draggedTreeNodeIdRef = useRef<string | null>(null);
  const draggedTreeNodeIdsRef = useRef<string[]>([]);
  const treeDragDepthRef = useRef(0);
  const autoScrollerRef = useRef<KnowledgeTreeDragAutoScroller | null>(null);
  const hoverExpandTimerRef = useRef<{ nodeId: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const selectionAnchorRef = useRef<string | null>(null);
  const { menu, menuRef, openMenu, openMenuAt, closeMenu } = useContextMenu();
  const longPressRef = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const onTreeLoaded = useCallback((merged: KnowledgeTreeNode[], scope: string, sharedComplete: boolean) => {
    const activeDraftParentId = draftParentIdRef.current;
    const expandableNodeIds = new Set(
      merged
        .filter((node) => node.nodeType === "folder" || node.childCount > 0 || node.id === activeDraftParentId)
        .map((node) => node.id),
    );
    initializeKnowledgeTreeExpansion(
      scope,
      merged.filter((node) => expandableNodeIds.has(node.id) && Boolean(node.isExpanded)).map((node) => node.id),
      expandableNodeIds,
      sharedComplete,
    );
  }, []);
  const { nodes, setNodes, loading, error, sharedLoadError, reload } = useKnowledgeTreeReload(variant, surfaceActive, onTreeLoaded);
  const moveFocusOffRows = useTreeRowFocus(rootRef, nodes);
  const menuNode = menu.targetId ? nodes.find((candidate) => candidate.id === menu.targetId) || null : null;
  const expansionScope = getKnowledgeTreeExpansionScope();
  const subscribeExpansion = useCallback(
    (listener: () => void) => subscribeKnowledgeTreeExpansion(expansionScope, listener),
    [expansionScope],
  );
  const readExpansion = useCallback(
    () => getKnowledgeTreeExpansionSnapshot(expansionScope),
    [expansionScope],
  );
  const expansionSnapshot = useSyncExternalStore(subscribeExpansion, readExpansion, readExpansion);
  const expanded = useMemo(() => new Set(expansionSnapshot.expandedNodeIds), [expansionSnapshot]);

  useEffect(() => {
    setSearchDisclosure({ query: normalizedQuery, collapsedIds: new Set() });
  }, [normalizedQuery]);

  const setSearchNodeExpanded = useCallback((nodeId: string, opening: boolean) => {
    setSearchDisclosure((current) => {
      const collapsedIds = new Set(current.query === normalizedQuery ? current.collapsedIds : []);
      if (opening) collapsedIds.delete(nodeId); else collapsedIds.add(nodeId);
      return { query: normalizedQuery, collapsedIds };
    });
  }, [normalizedQuery]);

  const setNodeExpanded = useCallback((nodeId: string, opening: boolean) => {
    const next = new Set(getKnowledgeTreeExpansionSnapshot(expansionScope).expandedNodeIds);
    if (opening) next.add(nodeId); else next.delete(nodeId);
    saveKnowledgeTreeExpansion(expansionScope, next);
  }, [expansionScope]);

  useEffect(() => {
    if (variant !== "desktop" || workspaceSurface === "web") {
      setCompactDesktopToolbar(false);
      return;
    }
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const update = (width: number) => {
      if (width > 0) setCompactDesktopToolbar(width < DESKTOP_COMPACT_TOOLBAR_WIDTH);
    };
    update(root.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [variant, workspaceSurface]);

  useEffect(() => {
    const syncSortMode = () => setCurrentSortMode(loadKnowledgeTreeSortMode());
    window.addEventListener(KNOWLEDGE_TREE_SORT_CHANGED_EVENT, syncSortMode);
    return () => window.removeEventListener(KNOWLEDGE_TREE_SORT_CHANGED_EVENT, syncSortMode);
  }, []);

  useEffect(() => {
    const syncUnlockedFolders = () => setUnlockedFolderIds(loadUnlockedFolderIds());
    window.addEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, syncUnlockedFolders);
    return () => window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, syncUnlockedFolders);
  }, []);

  useEffect(() => {
    if (!surfaceActive) return;
    const focus = (event: Event) => {
      const nextQuery = (event as CustomEvent<{ query?: string }>).detail?.query;
      if (typeof nextQuery === "string") setQuery(nextQuery);
      requestAnimationFrame(() => searchRef.current?.focus());
    };
    window.addEventListener(FOCUS_KNOWLEDGE_TREE_EVENT, focus);
    return () => window.removeEventListener(FOCUS_KNOWLEDGE_TREE_EVENT, focus);
  }, [surfaceActive]);

  useEffect(() => {
    if (!surfaceActive) return;
    const revealCreatedNote = (event: Event) => {
      const { parentId, nodeId, clearOnly } = (event as CustomEvent<KnowledgeTreeClearSearchDetail>).detail || {};
      if (clearOnly) { setQuery(""); return; }
      // 全文搜索由全局 searchQuery 管理，不能把它当作目录树临时筛选清空。
      if (state.viewMode !== "search") setQuery("");
      if (typeof parentId === "string") setNodeExpanded(parentId, true);
      if (nodeId) {
        setQuery("");
        if (state.viewMode === "search") {
          actions.setSearchQuery("");
          actions.setViewMode(state.selectedNotebookId ? "notebook" : "all");
        }
        setPendingCreatedNodeId(nodeId);
      }
    };
    window.addEventListener(KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT, revealCreatedNote);
    return () => window.removeEventListener(KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT, revealCreatedNote);
  }, [actions, setNodeExpanded, state.selectedNotebookId, state.viewMode, surfaceActive]);

  useEffect(() => {
    if (!draft) return;
    if (variant !== "mobile") {
      const frame = requestAnimationFrame(() => {
        draftInputRef.current?.focus({ preventScroll: true });
        draftInputRef.current?.scrollIntoView({ block: "nearest" });
        draftInputRef.current?.select();
      });
      return () => cancelAnimationFrame(frame);
    }

    const focusFrame = requestAnimationFrame(() => {
      draftInputRef.current?.focus({ preventScroll: true });
      draftInputRef.current?.select();
    });

    const alignToTop = () => {
      const container = scrollContainerRef.current;
      const parentElement = draft.parentId
        ? Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-knowledge-tree-select-id]") || [])
          .find((el) => el.dataset.knowledgeTreeSelectId === draft.parentId) || null
        : null;
      const draftElement = draftInputRef.current?.closest<HTMLElement>("[data-knowledge-tree-inline-draft]")
        || draftInputRef.current;
      alignKnowledgeTreeAnchorToTop(container, parentElement || draftElement);
    };

    const stopAlign = scheduleKnowledgeTreeTopAlignment(alignToTop);
    return () => {
      cancelAnimationFrame(focusFrame);
      stopAlign();
    };
  }, [draft?.kind, draft?.parentId, variant]);

  useEffect(() => {
    if (!inlineRenameNodeId || variant !== "mobile") return;
    const alignRenameRow = () => {
      const container = scrollContainerRef.current;
      const targetRow = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-knowledge-tree-select-id]") || [])
        .find((el) => el.dataset.knowledgeTreeSelectId === inlineRenameNodeId) || null;
      alignKnowledgeTreeAnchorToTop(container, targetRow);
    };
    return scheduleKnowledgeTreeTopAlignment(alignRenameRow);
  }, [inlineRenameNodeId, variant]);

  const visibleNodes = useMemo(
    () => hideLockedFolderDescendants(nodes, unlockedFolderIds),
    [nodes, unlockedFolderIds],
  );
  const applyRevealNote = useCallback((detail: KnowledgeTreeRevealNoteDetail | null | undefined) => {
    if (!detail?.noteId || detail.revealTree === false) return;
    const target = visibleNodes.find((node) => node.resourceType === "note" && node.resourceId === detail.noteId);
    if (!target) {
      if (nodes.some((node) => node.resourceType === "note" && node.resourceId === detail.noteId)) {
        consumePendingKnowledgeTreeReveal(detail.noteId);
      }
      return;
    }
    consumePendingKnowledgeTreeReveal(detail.noteId);
    setQuery("");
    actions.setSearchQuery("");
    actions.clearSelectedTags();
    const notebookId = detail.notebookId || (state.activeNote?.id === detail.noteId ? state.activeNote.notebookId : null);
    if (notebookId) actions.setSelectedNotebook(notebookId);
    actions.setSelectedKnowledgeTreeParent(target.parentId);
    actions.setViewMode("notebook");
    setPendingCreatedNodeId(target.id);
  }, [actions, nodes, state.activeNote?.id, state.activeNote?.notebookId, visibleNodes]);

  useEffect(() => {
    if (!surfaceActive) return;
    const revealNote = (event: Event) => {
      applyRevealNote((event as CustomEvent<KnowledgeTreeRevealNoteDetail>).detail);
    };
    window.addEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, revealNote);
    return () => window.removeEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, revealNote);
  }, [applyRevealNote, surfaceActive]);

  useEffect(() => {
    if (!surfaceActive || visibleNodes.length === 0) return;
    const pending = peekPendingKnowledgeTreeReveal();
    if (pending) applyRevealNote(pending);
  }, [applyRevealNote, surfaceActive, visibleNodes]);
  useEffect(() => {
    if (!pendingCreatedNodeId || !visibleNodes.some((node) => node.id === pendingCreatedNodeId)) return;
    let parentId = visibleNodes.find((node) => node.id === pendingCreatedNodeId)?.parentId;
    const visited = new Set<string>();
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      setNodeExpanded(parentId, true);
      parentId = visibleNodes.find((node) => node.id === parentId)?.parentId;
    }
    setSelectedNodeIds(new Set([pendingCreatedNodeId]));
    selectionAnchorRef.current = pendingCreatedNodeId;
    const frame = requestAnimationFrame(() => {
      Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-knowledge-tree-select-id]") || [])
        .find((element) => element.dataset.knowledgeTreeSelectId === pendingCreatedNodeId)
        ?.scrollIntoView({ block: "center" });
      setPendingCreatedNodeId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingCreatedNodeId, setNodeExpanded, visibleNodes]);
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const allChildren = useMemo(() => buildChildren(nodes), [nodes]);
  const selectedNodes = useMemo(
    () => visibleNodes.filter((node) => selectedNodeIds.has(node.id)),
    [selectedNodeIds, visibleNodes],
  );
  const topLevelSelectedNodes = useMemo(
    () => topLevelSelectedKnowledgeNodes(nodes, selectedNodeIds),
    [nodes, selectedNodeIds],
  );
  const canBatchMove = selectedNodes.length > 0 && selectedNodes.every((node) => (
    node.access.capabilities.canMove
    && !isSharedRoot(node)
    && node.scopeKey === selectedNodes[0].scopeKey
    && (node.sharedRootId || null) === (selectedNodes[0].sharedRootId || null)
  ));
  const firstLevelNoteCounts = useMemo(() => buildFirstLevelNoteCounts(nodes), [nodes]);
  const filteredNodes = useMemo(() => filterKnowledgeTreeNodes(visibleNodes, query), [visibleNodes, query]);
  const children = useMemo(() => buildChildren(filteredNodes), [filteredNodes]);
  const effectiveExpanded = useMemo(() => normalizedQuery
    ? new Set(filteredNodes.filter((node) => (
      searchDisclosure.query !== normalizedQuery || !searchDisclosure.collapsedIds.has(node.id)
    )).map((node) => node.id))
    : expanded, [expanded, filteredNodes, normalizedQuery, searchDisclosure]);
  const expandableFolderIds = visibleNodes.filter((node) => (
    node.nodeType === "folder"
    && (children.get(node.id)?.length || 0) > 0
  )).map((node) => node.id);
  const hasExpandedFolders = !query.trim() && expandableFolderIds.some((id) => expanded.has(id));
  const toggleAllLabel = hasExpandedFolders ? t("knowledgeTreeUi.collapseAll") : t("knowledgeTreeUi.expandAll");

  const clearSelection = useCallback(() => {
    selectionAnchorRef.current = null;
    setBatchMoving(false);
    setSelectedNodeIds(new Set());
    setMultiSelectMode(false);
  }, []);

  useEffect(() => {
    const availableIds = new Set(visibleNodes.map((node) => node.id));
    setSelectedNodeIds((current) => {
      const next = new Set([...current].filter((nodeId) => availableIds.has(nodeId)));
      return next.size === current.size ? current : next;
    });
  }, [visibleNodes]);

  useEffect(() => {
    // 批量移动的面板开着时，Esc 先关面板。
    if (!surfaceActive || batchMoving || (selectedNodeIds.size === 0 && !multiSelectMode)) return;
    const exitSelection = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearSelection();
    };
    window.addEventListener("keydown", exitSelection);
    return () => window.removeEventListener("keydown", exitSelection);
  }, [batchMoving, clearSelection, multiSelectMode, selectedNodeIds.size, surfaceActive]);

  // Selecting or restoring an active note must not override the user's folder disclosure choices.
  const activateNote = useCallback((
    note: Awaited<ReturnType<typeof api.getNote>>,
    treeParentId?: string | null,
    newlyCreated = false,
  ) => {
    if (newlyCreated) markNewNoteForImmediateEdit(note.id);
    actions.setActiveNote(note);
    actions.setSelectedNotebook(note.notebookId);
    actions.setSelectedKnowledgeTreeParent(treeParentId);
    actions.clearSelectedTags();
    actions.setSearchQuery("");
    actions.setViewMode("notebook");
    actions.openNoteTab({
      id: note.id,
      title: note.title,
      notebookId: note.notebookId,
      workspaceId: note.workspaceId,
      contentFormat: note.contentFormat,
      isLocked: note.isLocked,
      isTrashed: note.isTrashed,
      updatedAt: note.updatedAt,
    });
    actions.setMobileView("editor");
    if (variant === "mobile") actions.setMobileSidebar(false);
    revealKnowledgeTreeNote(note.id, false);
  }, [actions, variant]);

  const rememberOpened = useCallback((nodeId: string) => {
    const next = upsertMobileKnowledgeTreeRecentEntry(loadMobileKnowledgeTreeRecentEntries(), nodeId);
    saveMobileKnowledgeTreeRecentEntries(next);
  }, []);

  const toggle = async (node: KnowledgeTreeNode) => {
    if (normalizedQuery) {
      setSearchNodeExpanded(node.id, !effectiveExpanded.has(node.id));
      return;
    }
    const opening = !getKnowledgeTreeExpansionSnapshot(expansionScope).expandedNodeIds.includes(node.id);
    setNodeExpanded(node.id, opening);
    if (!node.sharedRootId) {
      try { await knowledgeTreeApi.update(node.id, { isExpanded: opening }); } catch { /* local navigation remains usable */ }
    }
  };

  const applyVisibleDepth = useCallback((depth: KnowledgeTreeVisibleDepth) => {
    const targetIds = new Set(buildKnowledgeTreeExpandedIdsForDepth(visibleNodes, depth));
    saveKnowledgeTreeExpansion(expansionScope, targetIds);
    const changedOwnedFolders = nodes.filter((node) => (
      node.nodeType === "folder" && !node.sharedRootId
    ));
    void Promise.allSettled(
      changedOwnedFolders.map((node) => knowledgeTreeApi.update(node.id, {
        isExpanded: targetIds.has(node.id),
      })),
    );
  }, [expansionScope, nodes, visibleNodes]);

  const toggleAll = useCallback(() => {
    applyVisibleDepth(hasExpandedFolders ? 1 : "all");
  }, [applyVisibleDepth, hasExpandedFolders]);

  const chooseVisibleDepth = useCallback(async () => {
    if (query.trim()) return;
    const choice = await choose({
      title: t("knowledgeTreeUi.depthTitle"),
      description: t("knowledgeTreeUi.depthDescription"),
      choices: [
        { value: "1", label: t("knowledgeTreeUi.onlyOne") },
        { value: "2", label: t("knowledgeTreeUi.depthTwo") },
        { value: "3", label: t("knowledgeTreeUi.depthThree") },
        { value: "all", label: t("knowledgeTreeUi.allDepth") },
      ],
    });
    if (!choice) return;
    const depth: KnowledgeTreeVisibleDepth = choice === "all"
      ? "all"
      : choice === "2"
        ? 2
        : choice === "3"
          ? 3
          : 1;
    applyVisibleDepth(depth);
  }, [applyVisibleDepth, query, t]);

  const runMobileTreeAction = useCallback((value: string) => {
    setMobileActionsOpen(false);
    if (value.startsWith("sort:")) {
      const mode = value.slice("sort:".length);
      const option = KNOWLEDGE_TREE_SORT_OPTIONS.find((candidate) => candidate.value === mode);
      if (option) saveKnowledgeTreeSortMode(option.value);
    } else if (value === "toggle") {
      toggleAll();
    } else if (value.startsWith("depth:")) {
      const rawDepth = value.slice("depth:".length);
      const depth: KnowledgeTreeVisibleDepth = rawDepth === "all"
        ? "all"
        : rawDepth === "2"
          ? 2
          : rawDepth === "3"
            ? 3
            : 1;
      applyVisibleDepth(depth);
    } else if (value === "refresh") {
      void reload();
    } else if (value === "multi-select") {
      setMultiSelectMode(true);
      setSelectedNodeIds(new Set());
      selectionAnchorRef.current = null;
    }
  }, [applyVisibleDepth, reload, toggleAll]);

  const selectFolder = useCallback((node: KnowledgeTreeNode) => {
    if (node.resourceType !== "notebook") return;
    actions.setSelectedNotebook(node.resourceId);
    actions.setSelectedKnowledgeTreeParent(node.id);
    actions.clearSelectedTags();
    actions.setSearchQuery("");
    actions.setViewMode("notebook");
    actions.setMobileView("list");
    if (variant === "mobile") actions.setMobileSidebar(false);
  }, [actions, variant]);

  const openDocument = async (node: KnowledgeTreeNode) => {
    closeMenu();
    if (node.nodeType === "folder") {
      if (!isFolderUnlocked(node, unlockedFolderIds)) {
        if (threeColumnFolderNavigation) {
          setPendingFolderAction({ nodeId: node.id, action: "select" });
        } else {
          setPendingFolderAction({ nodeId: node.id, action: "toggle" });
        }
        setPasswordDialog({ node, mode: "unlock" });
        return;
      }
      if (threeColumnFolderNavigation) selectFolder(node);
      else await toggle(node);
      return;
    }
    if (node.resourceType === "mindmap") {
      rememberOpened(node.id);
      pushMindMapAppPath(node.resourceId);
      if (variant === "mobile") actions.setMobileSidebar(false);
      return;
    }
    if (node.resourceType === "file") {
      rememberOpened(node.id);
      setPreviewFileId(node.resourceId);
      if (variant === "mobile") actions.setMobileSidebar(false);
      return;
    }
    if (node.resourceType !== "note") return;
    if (normalizedQuery) setSearchNodeExpanded(node.id, true);
    rememberOpened(node.id);
    if (node.noteType === "sheet") {
      pushSheetAppPath(node.resourceId);
      if (variant === "mobile") actions.setMobileSidebar(false);
      return;
    }
    if (node.noteType === "excel") {
      pushExcelAppPath(node.resourceId);
      if (variant === "mobile") actions.setMobileSidebar(false);
      return;
    }
    if (state.activeNote?.id === node.resourceId) {
      cancelNoteLoad();
      activateNote(state.activeNote, node.parentId);
      return;
    }
    try { window.dispatchEvent(new CustomEvent("nowen:before-note-switch")); } catch { /* ignore */ }
    await loadNote({
      noteId: node.resourceId,
      summary: { title: node.title, notebookId: "" },
      request: () => api.getNote(node.resourceId),
      onSuccess: (note) => activateNote(note, node.parentId),
      onError: (requestError) => toast.error((requestError instanceof Error && requestError.message) || t("knowledgeTreeUi.openFailed")),
    });
  };

  const handleNodeSelection = (event: React.MouseEvent, node: KnowledgeTreeNode) => {
    if (multiSelectMode || event.ctrlKey || event.metaKey) {
      event.preventDefault();
      setSelectedNodeIds((current) => {
        const next = new Set(current);
        if (next.has(node.id)) next.delete(node.id); else next.add(node.id);
        return next;
      });
      selectionAnchorRef.current = node.id;
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      const renderedIds = Array.from(
        rootRef.current?.querySelectorAll<HTMLElement>("[data-knowledge-tree-select-id]") || [],
      ).map((element) => element.dataset.knowledgeTreeSelectId || "").filter(Boolean);
      setSelectedNodeIds(knowledgeTreeRangeSelection(renderedIds, selectionAnchorRef.current, node.id));
      if (!selectionAnchorRef.current) selectionAnchorRef.current = node.id;
      return;
    }
    setSelectedNodeIds(new Set([node.id]));
    selectionAnchorRef.current = node.id;
    void openDocument(node);
  };

  const removeSelected = async () => {
    if (topLevelSelectedNodes.length === 0) return;
    const selectedCount = selectedNodeIds.size;
    const includesFolder = topLevelSelectedNodes.some((node) => node.nodeType === "folder");
    const accepted = await confirm({
      title: t("knowledgeTreeUi.trashSelection", { count: selectedNodeIds.size }),
      description: includesFolder ? t("knowledgeTreeUi.trashContents") : t("knowledgeTreeUi.restoreLater"),
      danger: true,
      confirmText: t("common.delete"),
    });
    if (!accepted) return;
    moveFocusOffRows(topLevelSelectedNodes.map((node) => node.id));
    try {
      const result = await knowledgeTreeApi.batchRemove(topLevelSelectedNodes.map((node) => node.id));
      const deletedNoteIds = affectedKnowledgeNoteIds(nodes, result.affectedNodeIds);
      for (const noteId of deletedNoteIds) {
        actions.removeNoteFromList(noteId);
        actions.removeNoteTab(noteId);
      }
      if (state.activeNote && deletedNoteIds.includes(state.activeNote.id)) actions.setActiveNote(null);
      clearSelection();
      emitTreeChanged("nodes-batch-deleted");
      actions.refreshNotebooks();
      actions.refreshNotes({ treeNotified: true });
      toast.success(t("knowledgeTreeUi.trashedItems", { count: selectedCount }));
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.trashItemsFailed"));
    }
  };

  useEffect(() => {
    if (!surfaceActive || !threeColumnFolderNavigation) return;
    const openRequestedFolder = (event: Event) => {
      const detail = (event as CustomEvent<KnowledgeTreeOpenFolderDetail>).detail;
      const requestedNode = detail?.node
        || nodes.find((node) => node.id === (detail as any)?.nodeId);
      if (!requestedNode || requestedNode.nodeType !== "folder") return;
      void openDocument(requestedNode);
    };
    window.addEventListener(KNOWLEDGE_TREE_OPEN_FOLDER_EVENT, openRequestedFolder);
    return () => window.removeEventListener(KNOWLEDGE_TREE_OPEN_FOLDER_EVENT, openRequestedFolder);
  }, [nodes, surfaceActive, threeColumnFolderNavigation, openDocument]);

  const toggleDisclosure = async (node: KnowledgeTreeNode) => {
    closeMenu();
    if (node.nodeType === "folder" && !isFolderUnlocked(node, unlockedFolderIds)) {
      setPendingFolderAction({ nodeId: node.id, action: "toggle" });
      setPasswordDialog({ node, mode: "unlock" });
      return;
    }
    await toggle(node);
  };

  const openSplit = (node: KnowledgeTreeNode, direction: "right" | "down") => {
    if (node.resourceType !== "note") return;
    rememberOpened(node.id);
    actions.splitEditor({ noteId: node.resourceId, direction });
    closeMenu();
  };

  const patchNoteStatus = useCallback((
    nodeId: string,
    patch: Partial<Pick<KnowledgeTreeNode, "isPinned" | "isFavorite" | "isLocked">>,
  ) => {
    setNodes((current) => current.map((node) => (
      node.id === nodeId ? { ...node, ...patch } : node
    )));
  }, []);

  const startInlineCreate = useCallback((parent: KnowledgeTreeNode | null, kind: KnowledgeTreeInlineCreateKind) => {
    if (parent && !parent.access.capabilities.canCreate) return;
    if (parent && !isFolderUnlocked(parent, unlockedFolderIds)) {
      setPendingFolderAction(null);
      setPasswordDialog({ node: parent, mode: "unlock" });
      return;
    }
    closeMenu();
    setQuery("");
    if (parent) {
      setNodeExpanded(parent.id, true);
      if (!parent.sharedRootId) void knowledgeTreeApi.update(parent.id, { isExpanded: true }).catch(() => {});
    }
    setDraft({
      parentId: parent?.id || null,
      kind,
      title: defaultInlineCreateTitle(kind),
      saving: false,
      error: null,
    });
  }, [closeMenu, setNodeExpanded, unlockedFolderIds]);

  useEffect(() => {
    if (!createRequest || handledCreateRequestRef.current === createRequest.requestId) return;
    const parent = createRequest.parentId
      ? nodes.find((node) => node.id === createRequest.parentId) || null
      : null;
    if (createRequest.parentId && !parent) return;
    handledCreateRequestRef.current = createRequest.requestId;
    startInlineCreate(parent, createRequest.kind);
  }, [createRequest, nodes, startInlineCreate]);

  useEffect(() => {
    if (!importRequest || handledImportRequestRef.current === importRequest.requestId) return;
    const parent = importRequest.parentId
      ? nodes.find((node) => node.id === importRequest.parentId) || null
      : null;
    if (importRequest.parentId && !parent) return;
    handledImportRequestRef.current = importRequest.requestId;
    if (parent && !isFolderUnlocked(parent, unlockedFolderIds)) {
      setPendingFolderAction(null);
      setPasswordDialog({ node: parent, mode: "unlock" });
      return;
    }

    const runImport = async () => {
      try {
        const options = {
          parent,
          nodes,
          fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId || state.notebooks[0]?.id || null,
        };
        if (importRequest.kind === "sheet") {
          const importedSheet = await importSheetIntoKnowledgeTree(options);
          if (!importedSheet) return;
          revealCreatedKnowledgeTreeNote(parent?.id || null, importedSheet.id);
          if (importedSheet.noteType === "excel") pushExcelAppPath(importedSheet.resourceId);
          else pushSheetAppPath(importedSheet.resourceId);
          emitTreeChanged("node-imported-plus-menu");
          actions.refreshNotes({ treeNotified: true });
          actions.refreshNotebooks();
          return;
        }
        const imported = importRequest.kind === "markdown"
          ? await importMarkdownIntoKnowledgeTree(options)
          : importRequest.kind === "markdown-zip"
            ? await importMarkdownZipIntoKnowledgeTree(options)
            : importRequest.kind === "word"
              ? await importWordIntoKnowledgeTree(options)
              : importRequest.kind === "ppt"
                ? await importPptIntoKnowledgeTree(options)
                : importRequest.kind === "html"
                  ? await importHtmlIntoKnowledgeTree(options)
                  : await importWeChatArticleIntoKnowledgeTree(options);
        if (!imported) return;
        revealCreatedKnowledgeTreeNote(parent?.id || null);
        activateNote(imported, parent?.id || null);
        emitTreeChanged("node-imported-plus-menu");
        actions.refreshNotes({ treeNotified: true });
        actions.refreshNotebooks();
      } catch (requestError: any) {
        toast.error(requestError?.message || t("knowledgeTreeUi.importFailed"));
      }
    };
    void runImport();
  }, [actions, activateNote, importRequest, nodes, state.activeNote?.notebookId, state.notebooks, state.selectedNotebookId, t, unlockedFolderIds]);

  useEffect(() => {
    if (!templateCreateRequest
      || handledTemplateCreateRequestRef.current === templateCreateRequest.requestId) return;
    const parent = templateCreateRequest.parentId
      ? nodes.find((node) => node.id === templateCreateRequest.parentId) || null
      : null;
    handledTemplateCreateRequestRef.current = templateCreateRequest.requestId;
    if (templateCreateRequest.parentId && !parent) {
      templateCreateRequest.onFailed(new Error(t("knowledgeTreeUi.targetMissing")));
      return;
    }
    if (parent && !parent.access.capabilities.canCreate) {
      templateCreateRequest.onFailed(new Error(t("knowledgeTreeUi.cannotCreate")));
      return;
    }
    if (parent && !isFolderUnlocked(parent, unlockedFolderIds)) {
      setPendingFolderAction(null);
      setPasswordDialog({ node: parent, mode: "unlock" });
      templateCreateRequest.onFailed(new Error(t("knowledgeTreeUi.unlockFirst")));
      return;
    }

    const runCreate = async () => {
      try {
        const result = await noteTemplatesApi.createNote(
          templateCreateRequest.templateId,
          templateCreateRequest.parentId,
        );
        revealCreatedKnowledgeTreeNote(templateCreateRequest.parentId, result.node.id);
        setInlineRenameNodeId(result.node.id);
        if (templateCreateRequest.parentId) {
          setNodeExpanded(templateCreateRequest.parentId, true);
          if (!parent?.sharedRootId) {
            void knowledgeTreeApi.update(templateCreateRequest.parentId, { isExpanded: true }).catch(() => {});
          }
        }
        emitTreeChanged("node-created-from-template");
        await reload();
        actions.refreshNotebooks();
        actions.refreshNotes({ treeNotified: true });
        try {
          activateNote(await api.getNote(result.noteId), templateCreateRequest.parentId, true);
          if (variant === "mobile") actions.setMobileSidebar(true);
        } catch (openError: any) {
          toast.error(openError?.message || t("knowledgeTreeUi.createdOpenFailed"));
        }
        toast.success(t("knowledgeTreeUi.templateCreated"));
        templateCreateRequest.onCompleted();
      } catch (requestError: any) {
        templateCreateRequest.onFailed(
          requestError instanceof Error ? requestError : new Error(t("knowledgeTreeUi.templateFailed")),
        );
      }
    };
    void runCreate();
  }, [
    actions,
    activateNote,
    nodes,
    reload,
    setNodeExpanded,
    t,
    templateCreateRequest,
    unlockedFolderIds,
    variant,
  ]);

  const commitDraft = async () => {
    if (!draft || draft.saving) return;
    const title = normalizeInlineCreateTitle(draft.title);
    if (!title) {
      setDraft((current) => current ? { ...current, error: t("knowledgeTreeUi.nameRequired") } : null);
      requestAnimationFrame(() => draftInputRef.current?.focus());
      return;
    }

    const snapshot = { ...draft, title };
    setDraft((current) => current ? { ...current, title, saving: true, error: null } : null);

    let created: KnowledgeTreeNode;
    try {
      created = await knowledgeTreeApi.create({
        parentId: snapshot.parentId,
        nodeType: snapshot.kind === "plaintext" ? "note" : snapshot.kind,
        ...(snapshot.kind === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
        title,
      });
    } catch (requestError: any) {
      const message = requestError?.message || t("knowledgeTreeUi.createFailed");
      setDraft((current) => current ? {
        ...current,
        saving: false,
        error: message,
      } : null);
      toast.error(message);
      requestAnimationFrame(() => draftInputRef.current?.focus());
      return;
    }

    setDraft(null);
    if (snapshot.parentId) setNodeExpanded(snapshot.parentId, true);
    if (snapshot.kind === "note" || snapshot.kind === "markdown" || snapshot.kind === "plaintext") revealCreatedKnowledgeTreeNote(snapshot.parentId, created.id);
    emitTreeChanged("node-created-inline");
    await reload();
    actions.refreshNotebooks();
    actions.refreshNotes({ treeNotified: true });

    if (snapshot.kind === "folder") {
      toast.success(t("mobileLite.directory.folderCreated"));
      return;
    }

    if (snapshot.kind === "mindmap") {
      pushMindMapAppPath(created.resourceId);
      if (variant === "mobile") actions.setMobileSidebar(false);
      return;
    }
    if (snapshot.kind === "sheet") {
      pushSheetAppPath(created.resourceId);
      if (variant === "mobile") actions.setMobileSidebar(false);
      return;
    }
    if (snapshot.kind === "excel") {
      pushExcelAppPath(created.resourceId);
      if (variant === "mobile") actions.setMobileSidebar(false);
      return;
    }

    try {
      activateNote(await api.getNote(created.resourceId), snapshot.parentId, true);
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.createdOpenFailed"));
    }
  };

  const rename = async (node: KnowledgeTreeNode) => {
    closeMenu();
    const title = await prompt({ title: t("common.rename"), defaultValue: node.title, confirmText: t("common.save") });
    if (title == null || !title.trim() || title.trim() === node.title) return;
    try {
      await knowledgeTreeApi.update(node.id, { title: title.trim() });
      emitTreeChanged("node-renamed", node.resourceId);
      await reload();
      actions.refreshNotebooks();
      toast.success(t("knowledgeTreeUi.renamed"));
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.renameFailed"));
    }
  };

  const remove = async (node: KnowledgeTreeNode) => {
    closeMenu();
    const hasChildren = node.childCount > 0 || (allChildren.get(node.id)?.length || 0) > 0;
    let mode: "subtree" | "promote" = "subtree";
    if (hasChildren) {
      const choice = await choose({
        title: t("knowledgeTreeUi.deleteNode"),
        description: t("knowledgeTreeUi.deleteNodeHint", { title: node.title }),
        hint: t("knowledgeTreeUi.restoreLater"),
        icon: <Trash2 size={19} />,
        danger: true,
        choices: [
          {
            value: "subtree",
            label: t("knowledgeTreeUi.deleteSubtree"),
            description: t("knowledgeTreeUi.trashContents"),
            icon: <Trash2 size={17} />,
            variant: "destructive",
          },
          {
            value: "promote",
            label: t("knowledgeTreeUi.deletePromote"),
            icon: <CornerLeftUp size={17} />,
            variant: "outline",
          },
        ],
      });
      if (choice !== "subtree" && choice !== "promote") return;
      mode = choice;
    } else {
      const ok = await confirm({
        title: t("knowledgeTreeUi.trashConfirm"),
        description: node.title,
        hint: t("knowledgeTreeUi.restoreLater"),
        icon: <Trash2 size={19} />,
        danger: true,
        confirmText: t("common.delete"),
      });
      if (!ok) return;
    }
    moveFocusOffRows([node.id]);
    try {
      const deleted = await withFolderUnlock(() => knowledgeTreeApi.remove(node.id, mode));
      const deletedNoteIds = affectedKnowledgeNoteIds(nodes, deleted.affectedNodeIds);
      for (const noteId of deletedNoteIds) {
        actions.removeNoteFromList(noteId);
        actions.removeNoteTab(noteId);
      }
      if (state.activeNote && deletedNoteIds.includes(state.activeNote.id)) {
        actions.setActiveNote(null);
      }
      emitTreeChanged("node-deleted");
      await reload();
      actions.refreshNotebooks();
      actions.refreshNotes({ treeNotified: true });
      toast.success(t("knowledgeTreeUi.trashed"));
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.trashFailed"));
    }
  };

  const canReorderWithTarget = (sourceId: string, target: KnowledgeTreeNode) => {
    const source = nodesById.get(sourceId);
    return Boolean(
      source
      && source.id !== target.id
      && source.access.capabilities.canMove
      && target.access.capabilities.canMove
      && (source.parentId ?? null) === (target.parentId ?? null)
      && Boolean(source.sharedRootId) === Boolean(target.sharedRootId)
      && (!source.sharedRootId || source.sharedRootId === target.sharedRootId)
      && compareKnowledgeTreePinnedPriority(source, target) === 0,
    );
  };

  const canMoveIntoTarget = (sourceId: string, target: KnowledgeTreeNode) => {
    const source = nodesById.get(sourceId);
    if (
      !source
      || source.id === target.id
      || (source.parentId ?? null) === target.id
      || !source.access.capabilities.canMove
      || isSharedRoot(source)
      || (!target.access.capabilities.canCreate && !target.access.capabilities.canMove)
      || source.scopeKey !== target.scopeKey
      || (source.workspaceId ?? null) !== (target.workspaceId ?? null)
      || (source.sharedRootId ?? null) !== (target.sharedRootId ?? null)
      || !isFolderUnlocked(target, unlockedFolderIds)
    ) return false;
    return !descendantsOf(source.id, allChildren).has(target.id);
  };

  const hasSupportedTreeDragType = (dataTransfer: DataTransfer | null | undefined) => Boolean(
    dataTransfer
    && (
      dataTransfer.types.includes("application/x-nowen-tree-node")
      || dataTransfer.types.includes("application/x-nowen-note")
    ),
  );

  const resolveNoteTreeNodeId = useCallback((noteId: string | null | undefined): string | null => {
    if (!noteId) return null;
    const direct = nodesById.get(`note:${noteId}`);
    if (direct) return direct.id;
    return nodes.find((candidate) => candidate.resourceType === "note" && candidate.resourceId === noteId)?.id ?? null;
  }, [nodes, nodesById]);

  const resolveDragSourceIds = (event: React.DragEvent): string[] => {
    const rawBatch = event.dataTransfer.getData("application/x-nowen-tree-nodes");
    if (rawBatch) {
      try {
        const parsed = JSON.parse(rawBatch);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
          if (valid.length > 0) return valid;
        }
      } catch {
        // Fall through to single-node drag payload.
      }
    }
    if (draggedTreeNodeIdsRef.current.length > 0) {
      return draggedTreeNodeIdsRef.current;
    }
    const sourceId = event.dataTransfer.getData("application/x-nowen-tree-node") || draggedTreeNodeIdRef.current || "";
    if (sourceId) return [sourceId];
    const externalNoteId = event.dataTransfer.getData("application/x-nowen-note") || getActiveExternalNoteDrag() || "";
    const resolvedNoteNodeId = resolveNoteTreeNodeId(externalNoteId);
    return resolvedNoteNodeId ? [resolvedNoteNodeId] : [];
  };

  const canMoveBatchIntoTarget = (sourceIds: string[], target: KnowledgeTreeNode) => (
    sourceIds.length > 0 && sourceIds.every((sourceId) => canMoveIntoTarget(sourceId, target))
  );

  const canDropToRoot = (sourceId: string) => {
    const source = nodesById.get(sourceId);
    return !!source
      && !source.sharedRootId
      && source.access.capabilities.canMove
      && source.parentId !== null;
  };

  const canDropIdsToRoot = (sourceIds: string[]) => (
    sourceIds.length > 0 && sourceIds.every((sourceId) => canDropToRoot(sourceId))
  );

  const canMoveIdsToParent = (
    sourceIds: string[],
    parentId: string | null,
    targetForScope?: KnowledgeTreeNode,
  ) => {
    if (sourceIds.length === 0) return false;
    if (parentId === null) {
      if (targetForScope?.sharedRootId) return false;
      return canDropIdsToRoot(sourceIds);
    }
    const parentNode = nodesById.get(parentId);
    return Boolean(parentNode && canMoveBatchIntoTarget(sourceIds, parentNode));
  };

  const clearHoverExpandTimer = useCallback(() => {
    if (hoverExpandTimerRef.current) {
      clearTimeout(hoverExpandTimerRef.current.timer);
      hoverExpandTimerRef.current = null;
    }
    setHoverExpandNodeId((current) => (current === null ? current : null));
  }, []);

  const scheduleHoverExpand = useCallback((node: KnowledgeTreeNode | null) => {
    if (!node) {
      clearHoverExpandTimer();
      return;
    }
    if (hoverExpandTimerRef.current?.nodeId === node.id) return;
    clearHoverExpandTimer();
    setHoverExpandNodeId(node.id);
    const timer = setTimeout(() => {
      hoverExpandTimerRef.current = null;
      setHoverExpandNodeId(null);
      if (normalizedQuery) {
        setSearchNodeExpanded(node.id, true);
      } else {
        setNodeExpanded(node.id, true);
      }
    }, KNOWLEDGE_TREE_HOVER_EXPAND_DELAY_MS);
    hoverExpandTimerRef.current = { nodeId: node.id, timer };
  }, [clearHoverExpandTimer, normalizedQuery, setNodeExpanded, setSearchNodeExpanded]);

  const resetTreeDragState = useCallback(() => {
    draggedTreeNodeIdRef.current = null;
    draggedTreeNodeIdsRef.current = [];
    treeDragDepthRef.current = 0;
    setDraggedTreeNodeId(null);
    setDraggedTreeNodeIds([]);
    setActiveDockTarget(null);
    setTreeDropTarget(null);
    setActiveExternalNoteDrag(null);
    clearHoverExpandTimer();
    autoScrollerRef.current?.stop();
  }, [clearHoverExpandTimer]);

  useEffect(() => {
    const scroller = createKnowledgeTreeDragAutoScroller({
      getContainer: () => scrollContainerRef.current,
      onDirectionChange: (direction) => {
        setDragScrollDirection(direction);
        if (direction !== 0) clearHoverExpandTimer();
      },
    });
    autoScrollerRef.current = scroller;
    return () => {
      scroller.stop();
      clearHoverExpandTimer();
      autoScrollerRef.current = null;
    };
  }, [clearHoverExpandTimer]);

  const activeDraggedIds = useMemo(() => {
    if (draggedTreeNodeIds.length > 0) return draggedTreeNodeIds;
    if (draggedTreeNodeId) return [draggedTreeNodeId];
    const externalTreeNodeId = resolveNoteTreeNodeId(externalDraggedNoteId);
    return externalTreeNodeId ? [externalTreeNodeId] : [];
  }, [draggedTreeNodeId, draggedTreeNodeIds, externalDraggedNoteId, resolveNoteTreeNodeId]);

  const activeDraggedIdSet = useMemo(() => new Set(activeDraggedIds), [activeDraggedIds]);
  const isDraggingTree = activeDraggedIds.length > 0;

  useEffect(() => {
    if (!isDraggingTree) return;
    const onWindowDragOver = (event: DragEvent) => {
      const targetEl = event.target instanceof HTMLElement ? event.target : null;
      if (targetEl?.closest("[data-knowledge-tree-drop-dock]")) {
        autoScrollerRef.current?.pause();
        return;
      }
      autoScrollerRef.current?.updatePointer(event.clientX, event.clientY);
    };
    const onWindowFinish = () => {
      resetTreeDragState();
    };
    window.addEventListener("dragover", onWindowDragOver, true);
    window.addEventListener("dragend", onWindowFinish, true);
    window.addEventListener("blur", onWindowFinish);
    return () => {
      window.removeEventListener("dragover", onWindowDragOver, true);
      window.removeEventListener("dragend", onWindowFinish, true);
      window.removeEventListener("blur", onWindowFinish);
    };
  }, [isDraggingTree, resetTreeDragState]);

  const dropReorder = async (
    sourceId: string,
    target: KnowledgeTreeNode,
    placement: KnowledgeTreeSiblingDropPlacement,
  ) => {
    if (!sourceId || sourceId === target.id) return;
    const source = nodesById.get(sourceId);
    if (!source) return;
    if ((source.parentId ?? null) !== (target.parentId ?? null)) {
      toast.error(t("knowledgeTreeUi.sortSiblings"));
      return;
    }
    if (!canReorderWithTarget(sourceId, target)) {
      toast.error(t("knowledgeTreeUi.sortGroups"));
      return;
    }
    const plan = planKnowledgeTreeSiblingReorder(nodes, sourceId, target.id, placement);
    if (!plan) return;
    setNodes(plan.nodes);
    try {
      await knowledgeTreeApi.reorder(plan.items);
      emitTreeChanged("node-reordered");
      actions.refreshNotebooks();
      actions.refreshNotes({ treeNotified: true });
      toast.success(t("knowledgeTreeUi.reordered"));
    } catch (requestError: any) {
      void reload();
      toast.error(requestError?.message || t("knowledgeTreeUi.sortFailed"));
    }
  };

  const dropMoveAsSibling = async (
    sourceId: string,
    target: KnowledgeTreeNode,
    placement: KnowledgeTreeSiblingDropPlacement,
  ) => {
    const targetParentId = target.parentId ?? null;
    if (!canMoveIdsToParent([sourceId], targetParentId, target)) {
      toast.error(t("knowledgeTreeUi.invalidMove"));
      return;
    }
    const reorderPlan = !query.trim() && currentSortMode === "manual"
      ? planKnowledgeTreeCrossParentSiblingReorder(nodes, sourceId, target.id, placement)
      : null;
    try {
      await knowledgeTreeApi.move(sourceId, { parentId: targetParentId });
      if (targetParentId) setNodeExpanded(targetParentId, true);
      if (reorderPlan) {
        try {
          await knowledgeTreeApi.reorder(reorderPlan.items);
        } catch {
          // Move succeeded; reload reconciles sibling ordering if reorder failed.
        }
      }
      emitTreeChanged(targetParentId === null ? "node-moved-root" : "node-moved");
      await reload();
      actions.refreshNotebooks();
      actions.refreshNotes({ treeNotified: true });
      toast.success(targetParentId === null ? t("knowledgeTreeUi.movedRoot") : t("knowledgeTreeUi.moved"));
    } catch (caughtError: unknown) {
      const requestError = caughtError as Error & { code?: string };
      toast.error(
        requestError?.message
          || (targetParentId === null ? t("knowledgeTreeUi.moveRootFailed") : t("knowledgeTreeUi.moveFailed")),
      );
    }
  };

  const dropIntoNode = async (sourceId: string, target: KnowledgeTreeNode) => {
    if (!canMoveIntoTarget(sourceId, target)) {
      toast.error(t("knowledgeTreeUi.invalidMove"));
      return;
    }
    try {
      await knowledgeTreeApi.move(sourceId, { parentId: target.id });
      setNodeExpanded(target.id, true);
      emitTreeChanged("node-moved");
      await reload();
      actions.refreshNotebooks();
      actions.refreshNotes({ treeNotified: true });
      toast.success(t("knowledgeTreeUi.moved"));
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.moveFailed"));
    }
  };

  const dropBatchIntoNode = async (sourceIds: string[], target: KnowledgeTreeNode) => {
    if (!canMoveBatchIntoTarget(sourceIds, target)) {
      toast.error(t("knowledgeTreeUi.invalidMove"));
      return;
    }
    try {
      await knowledgeTreeApi.batchMove(sourceIds, { parentId: target.id });
      setNodeExpanded(target.id, true);
      clearSelection();
      emitTreeChanged("nodes-batch-moved");
      await reload();
      actions.refreshNotebooks();
      actions.refreshNotes({ treeNotified: true });
      toast.success(t("knowledgeTreeUi.movedItems", { count: sourceIds.length }));
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.moveItemsFailed"));
    }
  };

  const dropToRoot = async (sourceId: string) => {
    if (!canDropToRoot(sourceId)) return;
    try {
      await knowledgeTreeApi.move(sourceId, { parentId: null });
      emitTreeChanged("node-moved-root");
      await reload();
      actions.refreshNotebooks();
      actions.refreshNotes({ treeNotified: true });
      toast.success(t("knowledgeTreeUi.movedRoot"));
    } catch (caughtError: unknown) {
      const requestError = caughtError as Error & { code?: string };
      toast.error(requestError?.message || t("knowledgeTreeUi.moveRootFailed"));
    }
  };

  const dropBatchToRoot = async (sourceIds: string[]) => {
    if (!canDropIdsToRoot(sourceIds)) return;
    try {
      await knowledgeTreeApi.batchMove(sourceIds, { parentId: null });
      clearSelection();
      emitTreeChanged("nodes-batch-moved");
      await reload();
      actions.refreshNotebooks();
      actions.refreshNotes({ treeNotified: true });
      toast.success(t("knowledgeTreeUi.movedItemsRoot", { count: sourceIds.length }));
    } catch (caughtError: unknown) {
      const requestError = caughtError as Error & { code?: string };
      toast.error(requestError?.message || t("knowledgeTreeUi.moveRootFailed"));
    }
  };

  const dropIdsIntoParent = async (sourceIds: string[], parentId: string | null) => {
    if (sourceIds.length === 0) return;
    if (parentId === null) {
      if (sourceIds.length > 1) {
        await dropBatchToRoot(sourceIds);
      } else {
        await dropToRoot(sourceIds[0]);
      }
      return;
    }
    const targetNode = nodesById.get(parentId);
    if (!targetNode) return;
    if (sourceIds.length > 1) {
      await dropBatchIntoNode(sourceIds, targetNode);
    } else {
      await dropIntoNode(sourceIds[0], targetNode);
    }
  };

  const cancelLongPress = () => {
    if (!longPressRef.current) return;
    clearTimeout(longPressRef.current.timer);
    longPressRef.current = null;
  };

  const beginLongPress = (event: React.TouchEvent, node: KnowledgeTreeNode) => {
    const touch = event.touches[0];
    if (!touch) return;
    cancelLongPress();
    const x = touch.clientX;
    const y = touch.clientY;
    const timer = setTimeout(() => {
      openMenuAt(x, y, node.id, "knowledge-node");
      longPressRef.current = null;
    }, 600);
    longPressRef.current = { timer, x, y };
  };

  const moveLongPress = (event: React.TouchEvent) => {
    const current = longPressRef.current;
    const touch = event.touches[0];
    if (!current || !touch) return;
    const dx = touch.clientX - current.x;
    const dy = touch.clientY - current.y;
    if (dx * dx + dy * dy > 100) cancelLongPress();
  };

  const treeIndent = variant === "mobile" ? 12 : 16;
  const treeInset = variant === "mobile" ? 0 : 2;

  const renderDraft = (depth: number) => {
    if (!draft) return null;
    return (
      <div
        key={`inline-create:${draft.parentId ?? "root"}`}
        data-knowledge-tree-inline-draft=""
        className={cn(
          "rounded-md bg-accent-primary/5",
          draft.error && "bg-red-500/5",
        )}
        style={{ paddingLeft: `${depth * treeIndent + treeInset}px` }}
        data-knowledge-tree-inline-create=""
      >
        <div className="flex min-w-0 items-center py-0.5">
          <span className="flex h-7 w-5 shrink-0 items-center justify-center" />
          <span className="mr-1.5 shrink-0">{draftIcon(draft.kind)}</span>
          <input
            ref={draftInputRef}
            value={draft.title}
            disabled={draft.saving}
            onChange={(event) => setDraft((current) => current ? { ...current, title: event.target.value, error: null } : null)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !draft.saving) {
                event.preventDefault();
                setDraft(null);
                return;
              }
              if (event.key === "Enter" && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                void commitDraft();
              }
            }}
            className={cn(
              "min-w-0 flex-1 rounded border bg-app-bg px-1.5 py-1 text-xs text-tx-primary outline-none",
              draft.error ? "border-red-500" : "border-accent-primary/60 focus:border-accent-primary",
            )}
            aria-label={t("auditI18n.newContentName")}
          />
          <button
            type="button"
            disabled={draft.saving}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void commitDraft()}
            className="ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded text-accent-primary hover:bg-accent-primary/10 disabled:opacity-50"
            title={t("auditI18n.confirmCreate")}
            aria-label={t("auditI18n.confirmCreate")}
          >
            {draft.saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
          </button>
          <button
            type="button"
            disabled={draft.saving}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setDraft(null)}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:opacity-50"
            title={t("auditI18n.cancelCreate")}
            aria-label={t("auditI18n.cancelCreate")}
          >
            <X size={13} />
          </button>
        </div>
        {draft.error && <p className="pb-1 pl-7 pr-2 text-[10px] text-red-500">{draft.error}</p>}
      </div>
    );
  };

  const renderNode = (node: KnowledgeTreeNode, depth: number): React.ReactNode => {
    const childNodes = children.get(node.id) || [];
    const hasChildren = childNodes.length > 0 || node.childCount > 0 || draft?.parentId === node.id;
    const isExpanded = effectiveExpanded.has(node.id);
    const active = (
      isActiveKnowledgeTreeDocument(node, state.viewMode, state.activeNote?.id, activeMindMapId)
      || (
        threeColumnFolderNavigation
        && node.resourceType === "notebook"
        && state.viewMode === "notebook"
        && state.selectedNotebookId === node.resourceId
      )
    );
    const selected = selectedNodeIds.has(node.id);
    const isDraggedSource = activeDraggedIdSet.has(node.id);
    const actionVisibility = variant === "mobile" ? "flex" : "hidden group-hover:flex";
    const effectiveActionVisibility = (multiSelectMode || isDraggingTree) ? "hidden" : actionVisibility;
    const firstLevelNoteCount = depth === 0 && node.nodeType === "folder" && !node.sharedRootId && isFolderUnlocked(node, unlockedFolderIds)
      ? firstLevelNoteCounts.get(node.id) ?? 0
      : null;
    const rowIndentPx = depth * treeIndent + treeInset;
    const isRowDropTarget = treeDropTarget?.nodeId === node.id;
    const isRowDropInside = isRowDropTarget && treeDropTarget.placement === "inside";
    const isRowDropLine = isRowDropTarget && (treeDropTarget.placement === "before" || treeDropTarget.placement === "after");
    const isHoverExpanding = hoverExpandNodeId === node.id;
    const handleRowDragTarget = (event: React.DragEvent) => {
      if (!hasSupportedTreeDragType(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const sourceIds = resolveDragSourceIds(event);
      const rect = event.currentTarget.getBoundingClientRect();
      const resolved = resolveKnowledgeTreeDropTarget({
        sourceIds,
        target: node,
        nodesById,
        pointerY: event.clientY,
        rowTop: rect.top,
        rowHeight: rect.height,
        isFiltered: Boolean(query.trim()),
        sortMode: currentSortMode,
        isTargetExpanded: isExpanded && hasChildren,
        canMoveIntoTarget: canMoveBatchIntoTarget,
        canMoveToParent: canMoveIdsToParent,
        canReorderWithTarget,
      });
      setActiveDockTarget(null);
      if (!resolved) {
        event.dataTransfer.dropEffect = "none";
        setTreeDropTarget(null);
        clearHoverExpandTimer();
        return;
      }
      event.dataTransfer.dropEffect = "move";
      setTreeDropTarget((current) => (
        current?.nodeId === resolved.nodeId
        && current.placement === resolved.placement
        && current.intent === resolved.intent
        && current.destinationParentId === resolved.destinationParentId
          ? current
          : resolved
      ));
      const canAutoExpand = resolved.placement === "inside"
        && node.nodeType === "folder"
        && !isExpanded
        && (childNodes.length > 0 || node.childCount > 0)
        && isFolderUnlocked(node, unlockedFolderIds);
      if (canAutoExpand) {
        scheduleHoverExpand(node);
      } else {
        clearHoverExpandTimer();
      }
    };
    return (
      // 子节点随父节点展开挂载时轻量浮现（只动 opacity / transform，不做高度动画，大树也不重排）；
      // 折叠立即收起，保持树的操作手感。刷新 / 拖拽排序复用同一 key，不会重播。
      <div key={node.id} className={depth > 0 ? "animate-nowen-tree-reveal" : undefined}>
        <div
          className={cn(
            "group relative flex min-w-0 items-center hover:bg-app-hover hover:text-tx-primary",
            variant === "mobile" || classicText ? "text-tx-secondary" : "text-tx-primary",
            variant === "mobile" ? "gap-0.5 rounded-sm" : "rounded-md",
            active && "bg-app-active text-tx-primary",
            selected && "bg-accent-primary/10 text-tx-primary ring-1 ring-inset ring-accent-primary/25",
            isDraggedSource && "opacity-45",
            isRowDropInside && "bg-accent-primary/12 text-tx-primary ring-1 ring-inset ring-accent-primary/60",
          )}
          style={{ paddingLeft: `${rowIndentPx}px` }}
          draggable={node.access.capabilities.canMove && !isSharedRoot(node)}
          onDragStart={(event) => {
            const batchIds = selectedNodeIds.has(node.id) && topLevelSelectedNodes.length > 1
              ? topLevelSelectedNodes
                .filter((item) => item.access.capabilities.canMove && !isSharedRoot(item))
                .map((item) => item.id)
              : [node.id];
            const dragIds = batchIds.length > 0 ? batchIds : [node.id];
            draggedTreeNodeIdRef.current = node.id;
            draggedTreeNodeIdsRef.current = dragIds;
            treeDragDepthRef.current = 1;
            setDraggedTreeNodeId(node.id);
            setDraggedTreeNodeIds(dragIds);
            setActiveDockTarget(null);
            setTreeDropTarget(null);
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("application/x-nowen-tree-node", node.id);
            event.dataTransfer.setData("application/x-nowen-tree-nodes", JSON.stringify(dragIds));
          }}
          onDragEnter={handleRowDragTarget}
          onDragOver={handleRowDragTarget}
          onDrop={(event) => {
            if (!hasSupportedTreeDragType(event.dataTransfer)) return;
            event.preventDefault();
            event.stopPropagation();
            const sourceIds = resolveDragSourceIds(event);
            const rect = event.currentTarget.getBoundingClientRect();
            const resolved = resolveKnowledgeTreeDropTarget({
              sourceIds,
              target: node,
              nodesById,
              pointerY: event.clientY,
              rowTop: rect.top,
              rowHeight: rect.height,
              isFiltered: Boolean(query.trim()),
              sortMode: currentSortMode,
              isTargetExpanded: isExpanded && hasChildren,
              canMoveIntoTarget: canMoveBatchIntoTarget,
              canMoveToParent: canMoveIdsToParent,
              canReorderWithTarget,
            });
            resetTreeDragState();
            if (!resolved || sourceIds.length === 0) return;
            if (resolved.intent === "move-into") {
              if (sourceIds.length > 1) {
                void dropBatchIntoNode(sourceIds, node);
              } else {
                void dropIntoNode(sourceIds[0], node);
              }
              return;
            }
            if (resolved.intent === "reorder" && resolved.placement !== "inside") {
              void dropReorder(sourceIds[0], node, resolved.placement);
              return;
            }
            if (resolved.intent === "move-sibling" && resolved.placement !== "inside") {
              void dropMoveAsSibling(sourceIds[0], node, resolved.placement);
            }
          }}
          onDragEnd={() => {
            resetTreeDragState();
          }}
          onContextMenu={(event) => openMenu(event, node.id, "knowledge-node")}
          onTouchStart={(event) => beginLongPress(event, node)}
          onTouchMove={moveLongPress}
          onTouchEnd={cancelLongPress}
          onTouchCancel={cancelLongPress}
          data-knowledge-tree-node-id={node.id}
          data-knowledge-tree-select-id={node.id}
          data-knowledge-tree-drop-placement={isRowDropTarget ? treeDropTarget.placement : undefined}
          data-knowledge-tree-drop-intent={isRowDropTarget ? treeDropTarget.intent : undefined}
          aria-selected={selected}
        >
          {isRowDropLine && (
            <span
              data-knowledge-tree-drop-line={treeDropTarget.placement}
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute right-1.5 z-20 h-0.5 rounded-full bg-accent-primary",
                treeDropTarget.placement === "before" ? "top-0" : "bottom-0",
              )}
              style={{ left: `${rowIndentPx + 8}px` }}
            >
              <span className="absolute -left-1.5 top-1/2 h-2 w-2 -translate-y-1/2 rounded-full border-2 border-app-sidebar bg-accent-primary" />
            </span>
          )}
          <button
            type="button"
            onClick={() => hasChildren && void toggleDisclosure(node)}
            className={cn(
              "flex shrink-0 items-center justify-center text-tx-tertiary",
              variant === "mobile" ? "h-8 w-5" : "h-7 w-5",
              isHoverExpanding && "text-accent-primary",
            )}
            aria-label={isExpanded ? t("codeToolbar.collapse") : t("codeToolbar.expand")}
            aria-expanded={hasChildren ? isExpanded : undefined}
            // 没有子节点时只占位对齐，不让键盘和读屏停在按了没反应的按钮上。
            aria-hidden={hasChildren ? undefined : true}
            tabIndex={hasChildren ? undefined : -1}
          >
            {/* 单个箭头旋转 90°，展开 / 折叠两个方向都有连续反馈。 */}
            {hasChildren ? (
              <ChevronRight
                size={13}
                className={cn(
                  "transition-transform duration-fast ease-standard",
                  isExpanded && "rotate-90",
                  isHoverExpanding && "translate-x-0.5 text-accent-primary motion-reduce:translate-x-0",
                )}
              />
            ) : null}
          </button>
          {inlineRenameNodeId === node.id && node.access.capabilities.canEdit ? (
            <KnowledgeTreeInlineRename
              key={node.id}
              node={node}
              onSaved={(title) => {
                setNodes((current) => current.map((item) => item.id === node.id ? { ...item, title } : item));
                setInlineRenameNodeId(null);
                void reload().then(() => revealCreatedKnowledgeTreeNote(node.parentId, node.id));
              }}
              onCancel={() => setInlineRenameNodeId(null)}
            />
          ) : <button
            type="button"
            onClick={(event) => handleNodeSelection(event, node)}
            className={cn(
              "flex min-w-0 flex-1 items-center text-left",
              variant === "mobile" ? "gap-1.5 py-1 text-[13px] leading-5" : classicText ? "gap-1.5 py-1.5 text-xs" : "gap-1.5 py-1.5 text-sm leading-5",
            )}
            title={node.title}
          >
            {multiSelectMode && (
              <span className={cn(
                "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                selected ? "border-accent-primary bg-accent-primary text-white" : "border-app-border bg-app-bg",
              )}>
                {selected && <Check size={11} />}
              </span>
            )}
            {nodeIcon(node)}
            {node.resourceType === "note" && <NoteColorMarkDot value={node.colorMark} />}
            <span className="flex min-w-0 flex-1 items-center gap-1">
              <span data-knowledge-tree-title="" className="min-w-0 truncate">{node.title}</span>
              {variant === "mobile" && firstLevelNoteCount !== null && (
                <span
                  className="shrink-0 text-[10px] tabular-nums text-tx-tertiary"
                  aria-label={t("knowledgeTreeUi.noteCount", { title: node.title, count: firstLevelNoteCount })}
                  data-knowledge-tree-first-level-note-count=""
                >
                  {firstLevelNoteCount}
                </span>
              )}
            </span>
            {node.nodeType === "folder" && node.isPasswordProtected === 1 && (
              <LockKeyhole size={11} className="shrink-0 text-tx-tertiary" aria-label={t("auditI18n.passwordProtected")} />
            )}
            {variant !== "mobile" && firstLevelNoteCount !== null && (
              <span
                className="min-w-4 shrink-0 rounded-full bg-app-hover px-1.5 text-center text-[10px] leading-4 tabular-nums text-tx-tertiary transition-opacity [@media(hover:hover)]:group-hover:opacity-0"
                aria-label={t("knowledgeTreeUi.noteCount", { title: node.title, count: firstLevelNoteCount })}
                data-knowledge-tree-first-level-note-count=""
              >
                {firstLevelNoteCount}
              </span>
            )}
            {node.resourceType === "note" && node.isPinned === 1 && (
              <span
                className="flex shrink-0 items-center text-accent-primary"
                title={t("auditI18n.pinned")}
                aria-label={t("auditI18n.pinned")}
              >
                <Pin size={11} className="fill-current" aria-hidden="true" />
              </span>
            )}
            {node.resourceType === "note" && node.isFavorite === 1 && (
              <span
                className="flex shrink-0 items-center text-amber-400"
                title={t("auditI18n.favorited")}
                aria-label={t("auditI18n.favorited")}
              >
                <Star size={11} className="fill-current" aria-hidden="true" />
              </span>
            )}
            {isSharedRoot(node) && <span className="rounded bg-accent-primary/10 px-1 text-[9px] text-accent-primary">{t("auditI18n.shared")}</span>}
            {node.access.source === "inherited" && <span className="rounded bg-app-active px-1 text-[9px] text-tx-tertiary">{t("auditI18n.inherited")}</span>}
          </button>}
          {isRowDropInside && (
            <span
              data-knowledge-tree-drop-badge=""
              aria-hidden="true"
              className="pointer-events-none mr-1.5 shrink-0 rounded-full bg-accent-primary px-1.5 py-0.5 text-[10px] font-medium leading-none text-white"
            >
              {t("knowledgeTreeUi.dropBadgeInside")}
            </span>
          )}
          {node.access.capabilities.canCreate && isFolderUnlocked(node, unlockedFolderIds) && (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                startInlineCreate(node, "note");
              }}
              className={cn(
                "items-center justify-center rounded text-tx-tertiary hover:bg-app-active",
                variant === "mobile" ? "h-8 w-8" : "h-6 w-6",
                effectiveActionVisibility,
              )}
              title={t("auditI18n.newDocument")}
              aria-label={t("knowledgeTreeUi.createUnder", { title: node.title })}
              data-knowledge-tree-create-trigger="node"
            >
              <Plus size={13} />
            </button>
          )}
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              openMenuAt(rect.right, rect.bottom + 4, node.id, "knowledge-node");
            }}
            className={cn(
              "items-center justify-center rounded text-tx-tertiary hover:bg-app-active",
              variant === "mobile" ? "h-8 w-8" : "h-6 w-6",
              // Mac 键盘没有菜单键：键盘停在这一行时也显示，才能打开行菜单。
              (multiSelectMode || isDraggingTree) ? "hidden" : variant === "mobile" ? "flex" : ROW_MENU_BUTTON,
            )}
            title={t("auditI18n.more")}
            aria-label={t("knowledgeTreeUi.more", { title: node.title })}
          ><MoreHorizontal size={14} /></button>
        </div>
        {(isExpanded || draft?.parentId === node.id) && (
          <>
            {draft?.parentId === node.id && renderDraft(depth + 1)}
            {isExpanded && childNodes.map((child) => renderNode(child, depth + 1))}
          </>
        )}
      </div>
    );
  };

  const rootNodes = children.get(null) || [];
  const ownedRoots = rootNodes.filter((node) => !node.sharedRootId);
  const sharedRoots = rootNodes.filter((node) => Boolean(node.sharedRootId));
  const ownedNotebookCount = nodes.filter((node) => node.nodeType === "folder" && !node.sharedRootId).length;
  const hasRootDraft = draft?.parentId === null;
  const compactToolbar = variant === "mobile"
    || workspaceSurface === "web"
    || compactDesktopToolbar;

  useEffect(() => {
    if (!compactToolbar) setMobileActionsOpen(false);
  }, [compactToolbar]);

  const openFullTextSearch = useCallback(() => {
    actions.setSearchQuery(query.trim());
    actions.setViewMode("search");
    actions.setMobileSidebar(false);
    actions.setMobileView("list");
  }, [actions, query]);

  const changeSearchScope = useCallback((scope: "tree" | "content") => {
    if (scope === "content") {
      openFullTextSearch();
      return;
    }
    actions.setSearchQuery("");
    actions.setViewMode(state.selectedNotebookId ? "notebook" : "all");
  }, [actions, openFullTextSearch, state.selectedNotebookId]);

  const searchScope = state.viewMode === "search" ? "content" : "tree";

  useEffect(() => {
    if (!surfaceActive || searchScope !== "content") return;
    if (searchRef.current && document.activeElement === searchRef.current) return;
    setQuery((current) => current === state.searchQuery ? current : state.searchQuery);
  }, [searchScope, state.searchQuery, surfaceActive]);

  useEffect(() => {
    if (!surfaceActive || searchScope !== "content") return;
    const keyword = query.trim();
    if (keyword === state.searchQuery) return;
    const timer = window.setTimeout(() => actions.setSearchQuery(keyword), 180);
    return () => window.clearTimeout(timer);
  }, [actions, query, searchScope, state.searchQuery, surfaceActive]);

  const compactActionButtons = (
    <>
      <button
        type="button"
        onClick={() => startInlineCreate(null, "folder")}
        className={cn(
          "flex h-8 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-bg hover:text-tx-primary",
          variant === "mobile" ? "w-8" : "w-6",
        )}
        title={t("auditI18n.newRootFolder")}
        data-knowledge-tree-create-trigger="root"
      >
        <Plus size={variant === "mobile" ? 15 : 14} />
      </button>
      <button
        ref={mobileActionsButtonRef}
        type="button"
        onClick={() => setMobileActionsOpen((current) => !current)}
        className={cn(
          "flex h-8 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-bg hover:text-tx-primary",
          variant === "mobile" ? "w-8" : "w-6",
        )}
        title={t("auditI18n.moreTreeActions")}
        aria-label={t("auditI18n.moreTreeActions")}
        aria-haspopup="menu"
        aria-expanded={mobileActionsOpen}
      >
        <MoreHorizontal size={15} />
      </button>
    </>
  );

  const ancestorDropTargets = useMemo(
    () => buildKnowledgeTreeAncestorDropTargets(
      activeDraggedIds,
      nodes,
      (sourceIds, parentId) => canMoveIdsToParent(sourceIds, parentId),
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeDraggedIds, nodes, unlockedFolderIds],
  );

  const visibleAncestorDropTargets = useMemo(() => {
    if (ancestorDropTargets.length <= 4) {
      return { items: ancestorDropTargets, collapsedMiddle: false };
    }
    return {
      items: [ancestorDropTargets[0], ...ancestorDropTargets.slice(-2)],
      collapsedMiddle: true,
    };
  }, [ancestorDropTargets]);

  const activeDropStatusLabel = useMemo(() => {
    if (activeDockTarget) {
      if (activeDockTarget.isRoot || activeDockTarget.parentId === null) {
        return t("knowledgeTreeUi.dropHintIntoRoot");
      }
      const targetNode = nodesById.get(activeDockTarget.parentId);
      if (targetNode) {
        return t("knowledgeTreeUi.dropHintInto", { title: targetNode.title });
      }
    }
    if (treeDropTarget) {
      if (treeDropTarget.intent === "reorder") {
        return t("knowledgeTreeUi.dropHintReorder");
      }
      if (treeDropTarget.destinationParentId === null) {
        return t("knowledgeTreeUi.dropHintIntoRoot");
      }
      const destNode = nodesById.get(treeDropTarget.destinationParentId);
      if (destNode) {
        return t("knowledgeTreeUi.dropHintInto", { title: destNode.title });
      }
    }
    return t("knowledgeTreeUi.dropToUpperFolder");
  }, [activeDockTarget, nodesById, t, treeDropTarget]);

  return (
    <section
      ref={rootRef}
      className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", className)}
      data-knowledge-tree-size={treeDisplaySize}
      data-nowen-knowledge-tree="embedded"
      data-knowledge-tree-variant={variant}
      data-knowledge-tree-compact-toolbar={compactToolbar ? "true" : "false"}
      data-sidebar-surface-active={surfaceActive ? "true" : "false"}
      onDragEnterCapture={(event) => {
        if (!hasSupportedTreeDragType(event.dataTransfer) && !event.dataTransfer.types.includes("Files")) return;
        treeDragDepthRef.current += 1;
        const targetEl = event.target instanceof HTMLElement ? event.target : null;
        if (targetEl?.closest("[data-knowledge-tree-drop-dock]")) {
          autoScrollerRef.current?.pause();
          return;
        }
        autoScrollerRef.current?.updatePointer(event.clientX, event.clientY);
      }}
      onDragOverCapture={(event) => {
        if (!hasSupportedTreeDragType(event.dataTransfer) && !event.dataTransfer.types.includes("Files")) return;
        const targetEl = event.target instanceof HTMLElement ? event.target : null;
        if (targetEl?.closest("[data-knowledge-tree-drop-dock]")) {
          autoScrollerRef.current?.pause();
          return;
        }
        autoScrollerRef.current?.updatePointer(event.clientX, event.clientY);
      }}
      onDragLeaveCapture={(event) => {
        if (!hasSupportedTreeDragType(event.dataTransfer) && !event.dataTransfer.types.includes("Files")) return;
        treeDragDepthRef.current = Math.max(0, treeDragDepthRef.current - 1);
        const nextTarget = event.relatedTarget as Node | null;
        const leftByRelatedTarget = nextTarget !== null && !rootRef.current?.contains(nextTarget);
        const rect = rootRef.current?.getBoundingClientRect();
        const hasCoords = event.clientX !== 0 || event.clientY !== 0;
        const stillInsideRoot = Boolean(
          rect && hasCoords
          && event.clientX >= rect.left && event.clientX <= rect.right
          && event.clientY >= rect.top && event.clientY <= rect.bottom,
        );
        if ((treeDragDepthRef.current === 0 && !stillInsideRoot) || leftByRelatedTarget) {
          treeDragDepthRef.current = 0;
          setTreeDropTarget(null);
          setActiveDockTarget(null);
          clearHoverExpandTimer();
          autoScrollerRef.current?.stop();
        }
      }}
    >
      <div className={cn(
        "flex",
        controlsCollapsed && "hidden",
        variant === "mobile"
          ? "flex-col items-stretch gap-0.5 px-3 pb-1.5 pt-2"
          : compactToolbar
            ? "flex-col items-stretch gap-0.5 px-2 pb-1.5"
          : "items-center gap-0.5 px-2 pb-1.5",
      )}>
        <div className={compactToolbar
          ? "flex w-full flex-wrap items-center justify-end gap-1"
          : "contents"}
        >
          <MobileSidebarSearchPortal collapsed={controlsCollapsed} mode="tree">
          <div
            data-knowledge-search-field={variant}
            className={cn(
              "flex flex-1 items-center gap-1.5 rounded-lg border border-app-border bg-app-bg px-2",
              // A 320px phone with the shortcut rail: the buttons move below instead of squeezing the typed text to nothing.
              variant === "mobile" ? "min-w-48" : "min-w-0",
            )}
          >
            {!compactToolbar && (
              <KnowledgeSearchScopeSwitch
                scope={searchScope}
                compact
                onChange={changeSearchScope}
              />
            )}
            {searchScope === "content"
              ? <Search size={14} className="shrink-0 text-tx-tertiary" aria-hidden="true" />
              : <ListFilter size={14} className="shrink-0 text-tx-tertiary" aria-hidden="true" />}
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={searchScope === "content"
                ? t("auditI18n.searchContentPlaceholder")
                : variant === "mobile" ? t("auditI18n.searchPlaceholder") : compactToolbar ? t("auditI18n.filterPlaceholder") : t("auditI18n.filterTreePlaceholder")}
              aria-label={searchScope === "content" ? t("auditI18n.searchContentLabel") : t("auditI18n.filterTreeLabel")}
              aria-description={searchScope === "content" ? t("auditI18n.searchContentLabel") : t("auditI18n.filterTreeDescription")}
              className="no-focus-ring min-w-0 flex-1 border-0 bg-transparent p-0 text-xs leading-5 text-tx-primary outline-none placeholder:text-tx-tertiary"
              data-knowledge-tree-search=""
              data-search-scope={searchScope}
            />
            {query && <button type="button" onClick={() => { setQuery(""); searchRef.current?.focus(); }} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary" aria-label={t("auditI18n.clearFilter")}><X size={14} /></button>}
            {compactToolbar && (
              <KnowledgeSearchScopeMenuButton
                scope={searchScope}
                onChange={changeSearchScope}
              />
            )}
          </div>
          </MobileSidebarSearchPortal>
          {compactToolbar && compactActionButtons}
        </div>
        {!compactToolbar && (
          <div className="contents">
            <button
              type="button"
              onClick={() => { void chooseVisibleDepth(); }}
              disabled={Boolean(query.trim()) || expandableFolderIds.length === 0}
              className="flex h-7 shrink-0 items-center justify-center rounded-md px-1.5 text-[10px] font-medium text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:cursor-default disabled:opacity-35"
              title={query.trim() ? t("knowledgeTreeUi.clearForDepth") : t("knowledgeTreeUi.setDepth")}
              aria-label={t("auditI18n.setTreeDepth")}
              data-knowledge-tree-depth-control=""
            >
              {t("auditI18n.depth")}
            </button>
            <button
              type="button"
              onClick={toggleAll}
              disabled={Boolean(query.trim()) || expandableFolderIds.length === 0}
              className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-tx-tertiary"
              title={query.trim() ? t("knowledgeTreeUi.clearForToggle") : toggleAllLabel}
              aria-label={toggleAllLabel}
            >
              {hasExpandedFolders ? <ChevronsUp size={14} /> : <ChevronsDown size={14} />}
            </button>
            <button
              type="button"
              onClick={() => startInlineCreate(null, "folder")}
              className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
              title={t("auditI18n.newRootFolder")}
              data-knowledge-tree-create-trigger="root"
            >
              <Plus size={14} />
            </button>
          </div>
        )}
      </div>

      {!controlsCollapsed && compactToolbar && (
        <KnowledgeTreeDropdownMenu
          open={mobileActionsOpen}
          anchor={mobileActionsButtonRef.current}
          ariaLabel={t("auditI18n.treeActions")}
          items={[
            ...KNOWLEDGE_TREE_SORT_OPTIONS.map((option, index) => ({
              value: `sort:${option.value}`,
              label: t(option.labelKey),
              checked: currentSortMode === option.value,
              sectionLabel: index === 0 ? t("noteList.sortBy") : undefined,
            })),
            {
              value: "depth:1",
              label: t("knowledgeTreeUi.onlyOne"),
              disabled: Boolean(query.trim()),
              separatorBefore: true,
              sectionLabel: t("knowledgeTreeUi.depth"),
            },
            { value: "depth:2", label: t("knowledgeTreeUi.depthTwo"), disabled: Boolean(query.trim()) },
            { value: "depth:3", label: t("knowledgeTreeUi.depthThree"), disabled: Boolean(query.trim()) },
            { value: "depth:all", label: t("knowledgeTreeUi.allDepth"), disabled: Boolean(query.trim()) },
            {
              value: "toggle",
              label: toggleAllLabel,
              disabled: Boolean(query.trim()) || expandableFolderIds.length === 0,
              separatorBefore: true,
            },
            ...(variant === "mobile"
              ? [
                { value: "refresh", label: t("auditI18n.refreshDirectory") },
                { value: "multi-select", label: t("knowledgeTreeUi.multiSelect"), separatorBefore: true },
              ]
              : []),
          ]}
          onSelect={runMobileTreeAction}
          onClose={() => setMobileActionsOpen(false)}
        />
      )}

      {(selectedNodeIds.size > 1 || multiSelectMode) && (
        <KnowledgeTreeBatchToolbar
          count={selectedNodeIds.size}
          canMove={canBatchMove}
          canDelete={selectedNodes.length > 0 && selectedNodes.every((node) => node.access.capabilities.canDelete)}
          onMove={() => setBatchMoving(true)}
          onDelete={() => void removeSelected()}
          onClear={clearSelection}
        />
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
      {dragScrollDirection === -1 && (
        <div
          data-knowledge-tree-scroll-indicator="up"
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 flex h-8 items-start justify-center bg-gradient-to-b from-accent-primary/20 via-accent-primary/8 to-transparent pt-0.5 text-accent-primary"
        >
          <ChevronUp size={14} className="animate-bounce motion-reduce:animate-none" />
          <span className="sr-only">{t("knowledgeTreeUi.dragScrollUp")}</span>
        </div>
      )}
      <div
        ref={scrollContainerRef}
        className={cn(
          "relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-1",
          variant === "mobile" && (draft || inlineRenameNodeId) ? "pb-[55vh]" : "pb-3",
          controlsCollapsed && "pt-1.5",
        )}
        data-swipe-blocker="knowledge-tree-scroll"
        onDragOver={(event) => {
          if (!hasSupportedTreeDragType(event.dataTransfer)) return;
          event.preventDefault();
          const scrolling = autoScrollerRef.current?.getDirection() !== 0;
          event.dataTransfer.dropEffect = scrolling ? "move" : "none";
          setTreeDropTarget(null);
          setActiveDockTarget(null);
          clearHoverExpandTimer();
        }}
        onClick={(event) => {
          const target = event.target as HTMLElement;
          if (!target.closest("[data-knowledge-tree-select-id]")) clearSelection();
        }}
      >
        {loading && nodes.length === 0 ? (
          <div className="flex justify-center py-14"><Loader2 size={20} className="animate-spin text-tx-tertiary" /></div>
        ) : error ? (
          <div role="status" className="flex flex-col items-center px-4 py-12 text-center">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-app-hover text-tx-tertiary">
              <CircleAlert size={16} aria-hidden="true" />
            </span>
            <p className="mt-2.5 text-xs font-medium text-tx-secondary">{t("auditI18n.contentUnavailable")}</p>
            <p className="mx-auto mt-1 max-w-[250px] text-[11px] leading-relaxed text-tx-tertiary">
              {t("auditI18n.connectionNotReady")}
            </p>
            <button
              type="button"
              onClick={() => void reload()}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-accent-primary hover:bg-app-hover"
            >
              <RefreshCw size={12} aria-hidden="true" />
              {t("auditI18n.reload")}
            </button>
            <details className="mx-auto mt-2 max-w-[250px] text-left text-[10px] text-tx-tertiary">
              <summary className="cursor-pointer select-none text-center hover:text-tx-secondary">{t("auditI18n.showErrorDetails")}</summary>
              <p className="mt-1.5 break-words rounded-md bg-app-bg px-2 py-1.5 leading-relaxed">{error}</p>
            </details>
          </div>
        ) : filteredNodes.length === 0 && !sharedLoadError && !draft ? (
          <div className="flex flex-col items-center py-14 text-center">
            <TreePine size={28} className="mb-2 text-tx-tertiary/40" />
            <p className="text-xs text-tx-secondary">{query ? t("knowledgeTreeUi.noMatches") : t("knowledgeTreeUi.empty")}</p>
            {!query && <p className="mt-1 max-w-[230px] text-[10px] leading-relaxed text-tx-tertiary">{t("auditI18n.createRootHint")}</p>}
          </div>
        ) : (
          <>
            {(ownedRoots.length > 0 || hasRootDraft) && (
              <div data-knowledge-tree-section="owned">
                <div
                  className={cn(
                    "flex items-center justify-between px-2 pb-1 pt-1 font-semibold uppercase tracking-wider",
                    classicText ? "text-[10px] text-tx-tertiary" : variant === "mobile" ? "text-[10px] text-tx-secondary" : "text-xs text-tx-secondary",
                    controlsCollapsed && "hidden",
                  )}
                  data-knowledge-tree-section-heading=""
                >
                  <span>{t("auditI18n.currentWorkspace")}</span>
                  {variant !== "mobile" && (
                    <span
                      className="min-w-4 rounded-full bg-app-hover px-1.5 text-center leading-4"
                      aria-label={t("auditI18n.notebookCount", { count: ownedNotebookCount })}
                      data-knowledge-tree-notebook-count=""
                    >
                      {ownedNotebookCount}
                    </span>
                  )}
                </div>
                {hasRootDraft && renderDraft(0)}
                {ownedRoots.map((node) => renderNode(node, 0))}
              </div>
            )}
            {sharedRoots.length > 0 && (
              <div className={cn("mt-2 border-t border-app-border pt-2", ownedRoots.length === 0 && !hasRootDraft && "mt-0 border-t-0 pt-0")} data-knowledge-tree-section="shared">
                <div className={cn("px-2 pb-1 font-semibold uppercase tracking-wider", classicText ? "text-[10px] text-tx-tertiary" : variant === "mobile" ? "text-[10px] text-tx-secondary" : "text-xs text-tx-secondary")}>{t("auditI18n.sharedWithMe")}</div>
                {sharedRoots.map((node) => renderNode(node, 0))}
              </div>
            )}
            {sharedLoadError && (
              <div className="mx-2 mt-2 flex items-center justify-between gap-2 rounded-md border border-amber-500/20 bg-amber-500/5 px-2.5 py-2 text-[10px] text-amber-600 dark:text-amber-400">
                <span className="min-w-0 flex-1 truncate" title={sharedLoadError}>{t("auditI18n.sharedLoadFailed")}</span>
                <button type="button" onClick={() => void reload()} className="shrink-0 underline underline-offset-2">{t("auditI18n.retry")}</button>
              </div>
            )}
          </>
        )}
        {previewFileId && (
          <AttachmentDetailDrawer
            attachmentId={previewFileId}
            onClose={() => setPreviewFileId(null)}
          />
        )}
        {permissionsNode && (
          <KnowledgeTreePermissionsDialog
            node={permissionsNode}
            onChanged={emitTreeChanged}
            onClose={() => setPermissionsNode(null)}
          />
        )}
        {folderUnlockDialog}
        {passwordDialog && (
          <FolderPasswordDialog
            node={passwordDialog.node}
            mode={passwordDialog.mode}
            onClose={() => {
              setPasswordDialog(null);
              setPendingFolderAction(null);
            }}
            onUnlocked={(nodeId, unlockToken) => {
              setUnlockedFolderIds(rememberUnlockedFolder(nodeId, unlockToken));
              const pendingAction = pendingFolderAction?.nodeId === nodeId
                ? pendingFolderAction.action
                : null;
              setPendingFolderAction(null);
              const target = nodes.find((node) => node.id === nodeId);
              if (pendingAction === "select" && target) {
                selectFolder(target);
              } else if (pendingAction === "toggle") {
                setNodeExpanded(nodeId, true);
                if (target && !target.sharedRootId) {
                  void knowledgeTreeApi.update(nodeId, { isExpanded: true }).catch(() => undefined);
                }
              }
            }}
            onChanged={(nodeId, isPasswordProtected) => {
              setUnlockedFolderIds(forgetUnlockedFolder(nodeId));
              if (isPasswordProtected) {
                setNodeExpanded(nodeId, false);
              }
              setNodes((current) => current.map((node) => (
                node.id === nodeId
                  ? { ...node, isPasswordProtected: isPasswordProtected ? 1 : 0, ...(isPasswordProtected ? { isExpanded: 0 } : {}) }
                  : node
              )));
              emitTreeChanged("folder-password-changed");
            }}
          />
        )}
      </div>
      {dragScrollDirection === 1 && (
        <div
          data-knowledge-tree-scroll-indicator="down"
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex h-8 items-end justify-center bg-gradient-to-t from-accent-primary/20 via-accent-primary/8 to-transparent pb-0.5 text-accent-primary"
        >
          <ChevronDown size={14} className="animate-bounce motion-reduce:animate-none" />
          <span className="sr-only">{t("knowledgeTreeUi.dragScrollDown")}</span>
        </div>
      )}
      </div>
      {/* 放在滚动区外面：放在里面时，目录滚动后面板会停在可视区上方，看起来像没有反应。 */}
      {movingNode && (
        <MovePanel
          node={movingNode}
          nodes={visibleNodes.filter((node) => isFolderUnlocked(node, unlockedFolderIds))}
          children={allChildren}
          sortMode={currentSortMode}
          onMoved={() => {
            moveFocusOffRows([movingNode.id]);
            void reload();
          }}
          onClose={() => setMovingNode(null)}
        />
      )}
      {batchMoving && (
        <KnowledgeTreeBatchMovePanel
          selectedNodes={selectedNodes}
          nodes={visibleNodes}
          targetNodes={visibleNodes.filter((node) => isFolderUnlocked(node, unlockedFolderIds))}
          sortMode={currentSortMode}
          onMoved={(movedIds) => {
            moveFocusOffRows(movedIds);
            clearSelection();
            emitTreeChanged("nodes-batch-moved");
          }}
          onClose={() => setBatchMoving(false)}
        />
      )}
      {/* Dock upper-level & root targets below the scroll viewport so starting a child drag
          never shifts any tree row vertically (#869) and never covers the last visible item. */}
      {isDraggingTree && ancestorDropTargets.length > 0 && (
        <div
          data-knowledge-tree-drop-dock=""
          className="shrink-0 border-t border-app-border/80 bg-app-sidebar/95 px-2 py-2 shadow-[0_-4px_12px_-6px_rgba(0,0,0,0.18)]"
          onDragOver={(event) => {
            if (!hasSupportedTreeDragType(event.dataTransfer)) return;
            autoScrollerRef.current?.pause();
          }}
        >
          {ancestorDropTargets.length === 1 && ancestorDropTargets[0].isRoot ? (
            <div
              data-knowledge-tree-root-drop=""
              className={cn(
                "flex items-center justify-center gap-2 rounded-lg border border-dashed bg-app-surface px-3 py-2 text-xs font-medium shadow-sm transition-colors",
                activeDockTarget?.isRoot
                  ? "border-accent-primary bg-accent-primary/12 text-accent-primary"
                  : "border-app-border text-tx-tertiary",
              )}
              onDragEnter={(event) => {
                if (!hasSupportedTreeDragType(event.dataTransfer)) return;
                const sourceIds = resolveDragSourceIds(event);
                if (!canDropIdsToRoot(sourceIds)) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "move";
                autoScrollerRef.current?.pause();
                clearHoverExpandTimer();
                setActiveDockTarget({ isRoot: true, parentId: null });
                setTreeDropTarget(null);
              }}
              onDragOver={(event) => {
                if (!hasSupportedTreeDragType(event.dataTransfer)) return;
                const sourceIds = resolveDragSourceIds(event);
                if (!canDropIdsToRoot(sourceIds)) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "move";
                autoScrollerRef.current?.pause();
                clearHoverExpandTimer();
                setActiveDockTarget({ isRoot: true, parentId: null });
                setTreeDropTarget(null);
              }}
              onDragLeave={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const stillInside = event.clientX >= rect.left && event.clientX <= rect.right
                  && event.clientY >= rect.top && event.clientY <= rect.bottom;
                if (!stillInside) setActiveDockTarget((current) => (current?.isRoot ? null : current));
              }}
              onDrop={(event) => {
                if (!hasSupportedTreeDragType(event.dataTransfer)) return;
                event.preventDefault();
                event.stopPropagation();
                const sourceIds = resolveDragSourceIds(event);
                resetTreeDragState();
                if (!canDropIdsToRoot(sourceIds)) return;
                void dropIdsIntoParent(sourceIds, null);
              }}
            >
              <TreePine size={14} className="shrink-0" />
              <span className="truncate">
                {treeDropTarget
                  ? activeDropStatusLabel
                  : activeDraggedIds.length > 1
                    ? t("knowledgeTreeUi.moveItemsRoot", { count: activeDraggedIds.length })
                    : t("auditI18n.moveToRoot")}
              </span>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div
                data-knowledge-tree-drop-status=""
                className="flex items-center justify-between gap-2 px-0.5 text-[11px] font-medium text-tx-secondary"
              >
                <span className="min-w-0 truncate">{activeDropStatusLabel}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {visibleAncestorDropTargets.items.map((target, index) => {
                  const targetKey = target.isRoot ? "dock:root" : `dock:node:${target.parentId!}`;
                  const isActiveTarget = Boolean(
                    activeDockTarget
                    && activeDockTarget.isRoot === target.isRoot
                    && activeDockTarget.parentId === target.parentId,
                  );
                  const showEllipsisBefore = visibleAncestorDropTargets.collapsedMiddle && index === 1;
                  return (
                    <React.Fragment key={targetKey}>
                      {index > 0 && (
                        <ChevronRight size={11} className="shrink-0 text-tx-tertiary/70" aria-hidden="true" />
                      )}
                      {showEllipsisBefore && (
                        <>
                          <span className="px-0.5 text-[11px] text-tx-tertiary" aria-hidden="true">…</span>
                          <ChevronRight size={11} className="shrink-0 text-tx-tertiary/70" aria-hidden="true" />
                        </>
                      )}
                      <div
                        data-knowledge-tree-root-drop={target.isRoot ? "" : undefined}
                        data-knowledge-tree-ancestor-drop={target.isRoot ? undefined : target.parentId!}
                        title={target.isRoot ? t("knowledgeTreeUi.root") : target.node?.title}
                        className={cn(
                          "flex min-h-[28px] max-w-[136px] items-center gap-1.5 rounded-md border border-dashed bg-app-surface px-2 py-1 text-xs transition-colors",
                          target.isImmediateUpper && !isActiveTarget && "border-accent-primary/35 font-medium text-tx-primary",
                          !target.isImmediateUpper && !isActiveTarget && "border-app-border text-tx-secondary",
                          isActiveTarget && "border-accent-primary bg-accent-primary/15 font-medium text-accent-primary ring-1 ring-accent-primary/30",
                        )}
                        onDragEnter={(event) => {
                          if (!hasSupportedTreeDragType(event.dataTransfer)) return;
                          const sourceIds = resolveDragSourceIds(event);
                          if (!canMoveIdsToParent(sourceIds, target.parentId)) return;
                          event.preventDefault();
                          event.stopPropagation();
                          event.dataTransfer.dropEffect = "move";
                          autoScrollerRef.current?.pause();
                          clearHoverExpandTimer();
                          setActiveDockTarget({ isRoot: target.isRoot, parentId: target.parentId });
                          setTreeDropTarget(null);
                        }}
                        onDragOver={(event) => {
                          if (!hasSupportedTreeDragType(event.dataTransfer)) return;
                          const sourceIds = resolveDragSourceIds(event);
                          if (!canMoveIdsToParent(sourceIds, target.parentId)) return;
                          event.preventDefault();
                          event.stopPropagation();
                          event.dataTransfer.dropEffect = "move";
                          autoScrollerRef.current?.pause();
                          clearHoverExpandTimer();
                          setActiveDockTarget({ isRoot: target.isRoot, parentId: target.parentId });
                          setTreeDropTarget(null);
                        }}
                        onDragLeave={(event) => {
                          const rect = event.currentTarget.getBoundingClientRect();
                          const stillInside = event.clientX >= rect.left && event.clientX <= rect.right
                            && event.clientY >= rect.top && event.clientY <= rect.bottom;
                          if (!stillInside) {
                            setActiveDockTarget((current) => (
                              current && current.isRoot === target.isRoot && current.parentId === target.parentId
                                ? null
                                : current
                            ));
                          }
                        }}
                        onDrop={(event) => {
                          if (!hasSupportedTreeDragType(event.dataTransfer)) return;
                          event.preventDefault();
                          event.stopPropagation();
                          const sourceIds = resolveDragSourceIds(event);
                          resetTreeDragState();
                          if (!canMoveIdsToParent(sourceIds, target.parentId)) return;
                          void dropIdsIntoParent(sourceIds, target.parentId);
                        }}
                      >
                        {target.isRoot
                          ? <TreePine size={12} className="shrink-0 text-accent-primary" />
                          : <Folder size={12} className="shrink-0 text-amber-500" />}
                        <span className="truncate">
                          {target.isRoot ? t("knowledgeTreeUi.root") : target.node?.title}
                        </span>
                      </div>
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
      <KnowledgeTreeNodeMenu
        menu={menu}
        menuRef={menuRef}
        node={menuNode}
        nodes={visibleNodes.filter((node) => isFolderUnlocked(node, unlockedFolderIds))}
        onClose={closeMenu}
        onOpen={openDocument}
        onSplit={openSplit}
        onCreate={startInlineCreate}
        onRename={rename}
        onMove={setMovingNode}
        onPassword={(node) => {
          setPendingFolderAction(null);
          setPasswordDialog({ node, mode: "manage" });
        }}
        isNodeUnlocked={(node) => isFolderUnlocked(node, unlockedFolderIds)}
        onUnlockNode={(node) => {
          setPendingFolderAction(null);
          setPasswordDialog({ node, mode: "unlock" });
        }}
        onPermissions={setPermissionsNode}
        onDelete={remove}
        onReload={reload}
        onNotePatched={patchNoteStatus}
      />
    </section>
  );
}

export default KnowledgeTreePanel;
