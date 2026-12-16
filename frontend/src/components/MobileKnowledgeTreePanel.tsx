import i18next from "i18next";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  BrainCircuit,
  ArrowLeft,
  ArrowUpDown,
  Check,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  CircleAlert,
  Clock3,
  FileCode,
  FileText,
  Folder,
  Loader2,
  ListFilter,
  LockKeyhole,
  MoreHorizontal,
  Paperclip,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Star,
  TreePine,
  X,
  Table2,
  FileSpreadsheet,
} from "lucide-react";

import AttachmentDetailDrawer from "@/components/attachmentDetail/AttachmentDetailDrawer";
import FolderPasswordDialog from "@/components/FolderPasswordDialog";
import NoteTemplatePickerDialog from "@/components/NoteTemplatePickerDialog";
import EncryptedNoteCreateDialog from "@/components/EncryptedNoteCreateDialog";
import KnowledgeTreeInlineRename from "@/components/KnowledgeTreeInlineRename";
import {
  KnowledgeTreeBatchMovePanel,
  KnowledgeTreeBatchToolbar,
} from "@/components/KnowledgeTreeBatchActions";
import KnowledgeTreeDropdownMenu from "@/components/KnowledgeTreeDropdownMenu";
import KnowledgeSearchScopeMenuButton from "@/components/KnowledgeSearchScopeMenuButton";
import KnowledgeSearchScopeSwitch from "@/components/KnowledgeSearchScopeSwitch";
import MobileSidebarSearchPortal from "@/components/MobileSidebarSearchPortal";
import KnowledgeTreeNodeMenu from "@/components/KnowledgeTreeNodeMenu";
import KnowledgeTreePermissionsDialog from "@/components/KnowledgeTreePermissionsDialog";
import {
  KnowledgeTreeCreateDropdown,
  type KnowledgeTreeCreateMenuState,
} from "@/components/KnowledgeTreeCreateMenuRuntime";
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
import { useNoteLoader } from "@/hooks/useNoteLoader";
import { useMobileSidebarControlsCollapsed } from "@/hooks/useMobileSidebarControlsCollapsed";
import { NOTE_VISUAL_META, resolveNoteVisualKind } from "@/lib/noteTypeIcon";
import { useSidebarTextStyle } from "@/hooks/useSidebarTextStyle";
import { useKnowledgeTreeDisplaySize } from "@/hooks/useKnowledgeTreeDisplaySize";
import { api, getCurrentWorkspace } from "@/lib/api";
import { formatKnowledgeTreeUpdatedAt } from "@/lib/noteListTime";
import { getCurrentMindMapAppId, pushMindMapAppPath, subscribeMindMapAppPath } from "@/lib/mindMapDeepLink";
import { pushSheetAppPath } from "@/lib/sheetDeepLink";
import { pushExcelAppPath } from "@/lib/excelDeepLink";
import { markNewNoteForImmediateEdit } from "@/lib/newNoteImmediateEdit";
import { pluginApi } from "@/lib/pluginApi";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { affectedKnowledgeNoteIds } from "@/lib/knowledgeTreeDeleteReconcile";
import {
  knowledgeTreeRangeSelection,
  topLevelSelectedKnowledgeNodes,
} from "@/lib/knowledgeTreeMultiSelect";
import {
  defaultInlineCreateTitle,
  normalizeInlineCreateTitle,
  type KnowledgeTreeInlineDraft,
  type KnowledgeTreeInlineCreateKind,
} from "@/lib/knowledgeTreeInlineCreate";
import {
  alignKnowledgeTreeAnchorToTop,
  scheduleKnowledgeTreeTopAlignment,
} from "@/lib/knowledgeTreeInlineScroll";
import {
  knowledgeTreeApi,
  type KnowledgeTreeNode,
} from "@/lib/knowledgeTreeApi";
import { loadKnowledgeTreeOnEntry } from "@/lib/knowledgeTreeInitialLoad";
import {
  consumePendingKnowledgeTreeReveal,
  KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT,
  KNOWLEDGE_TREE_REVEAL_NOTE_EVENT,
  peekPendingKnowledgeTreeReveal,
  revealCreatedKnowledgeTreeNote,
  type KnowledgeTreeClearSearchDetail,
  type KnowledgeTreeRevealNoteDetail,
} from "@/lib/knowledgeTreeCreateVisibility";
import { isActiveKnowledgeTreeDocument } from "@/lib/knowledgeTreeModel";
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
import { sortKnowledgeTreeMoveTargets } from "@/lib/knowledgeTreeSort";
import {
  buildMobileKnowledgeTreePath,
  buildMobileKnowledgeTreeRecentNodes,
  filterMobileKnowledgeTreeNodes,
  getMobileKnowledgeTreeAncestors,
  getMobileKnowledgeTreeChildren,
  loadMobileKnowledgeTreeRecentEntries,
  loadMobileKnowledgeTreeRecentMode,
  loadMobileKnowledgeTreeSortMode,
  saveMobileKnowledgeTreeRecentEntries,
  saveMobileKnowledgeTreeRecentMode,
  saveMobileKnowledgeTreeSortMode,
  sortMobileKnowledgeTreeNodes,
  upsertMobileKnowledgeTreeRecentEntry,
  type MobileKnowledgeTreeRecentEntry,
  type MobileKnowledgeTreeRecentMode,
  type MobileKnowledgeTreeSortMode,
} from "@/lib/mobileKnowledgeTree";
import { detectNoteWorkspaceSurface } from "@/lib/noteWorkspaceLayout";
import { isSharedRoot } from "@/lib/sharedKnowledgeTree";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import NoteColorMarkDot from "@/components/NoteColorMarkDot";
import { useApp, useAppActions } from "@/store/AppContext";

const FOCUS_KNOWLEDGE_TREE_EVENT = "nowen:focus-knowledge-tree";
const KNOWLEDGE_TREE_CHANGED_EVENT = "nowen:knowledge-tree-changed";
const KNOWLEDGE_TREE_LOADING_EVENT = "nowen:knowledge-tree-loading";

type MobileView = "recent" | "browse";
type QuickTreeVisibleDepth = 1 | 2 | 3 | "all";

const SORT_LABELS: Record<MobileKnowledgeTreeSortMode, string> = {
  "updated-desc": "recentlyUpdated",
  "title-asc": "titleAsc",
  "title-desc": "titleDesc",
  "created-desc": "recentlyCreated",
  manual: "manualSort",
};

function emitTreeChanged(reason: string) {
  window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_CHANGED_EVENT, { detail: { reason } }));
}

function nodeIcon(node: KnowledgeTreeNode) {
  if (node.nodeType === "folder") {
    return node.icon
      ? <span data-knowledge-tree-icon="" className="w-5 shrink-0 text-center text-base leading-none">{node.icon}</span>
      : <Folder data-knowledge-tree-icon="" size={18} className="shrink-0 text-amber-500" />;
  }
  if (node.nodeType === "mindmap") return <BrainCircuit data-knowledge-tree-icon="" size={18} className="shrink-0 text-accent-primary" />;
  if (node.resourceType === "file") return <Paperclip data-knowledge-tree-icon="" size={18} className="shrink-0 text-amber-500" />;
  const { Icon, className } = NOTE_VISUAL_META[resolveNoteVisualKind(node)];
  return <Icon data-knowledge-tree-icon="" size={18} className={cn("shrink-0", className)} />;
}

function descendantsOf(nodeId: string, nodes: KnowledgeTreeNode[]) {
  const children = new Map<string, KnowledgeTreeNode[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const siblings = children.get(node.parentId) || [];
    siblings.push(node);
    children.set(node.parentId, siblings);
  }
  const result = new Set<string>();
  const stack = [nodeId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const child of children.get(current) || []) {
      if (result.has(child.id)) continue;
      result.add(child.id);
      stack.push(child.id);
    }
  }
  return result;
}


function MovePanel({
  node,
  nodes,
  sortMode,
  onMoved,
  onClose,
}: {
  node: KnowledgeTreeNode;
  nodes: KnowledgeTreeNode[];
  sortMode: MobileKnowledgeTreeSortMode;
  onMoved: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [filterQuery, setFilterQuery] = useState("");
  const [foldersOnly, setFoldersOnly] = useState(false);
  const blocked = useMemo(() => {
    const result = descendantsOf(node.id, nodes);
    result.add(node.id);
    return result;
  }, [node.id, nodes]);
  const sortedCandidates = useMemo(() => sortKnowledgeTreeMoveTargets(
    nodes.filter((candidate) => (
      !blocked.has(candidate.id)
      && candidate.access.capabilities.canCreate
      && (node.sharedRootId
        ? candidate.sharedRootId === node.sharedRootId
        : !candidate.sharedRootId)
    )),
    sortMode,
    nodes,
  ), [blocked, node.sharedRootId, nodes, sortMode]);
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
    <div className="absolute inset-0 z-30 flex flex-col bg-app-sidebar">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-app-border px-3">
        <Folder size={17} className="shrink-0 text-amber-500" />
        <div className="min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{t("knowledgeTreeUi.moveTitle", { title: node.title })}</div>
        <button type="button" onClick={onClose} className="shrink-0 rounded-md p-2 text-tx-tertiary hover:bg-app-hover" aria-label={t("knowledgeTreeUi.closeMove")}><X size={17} /></button>
      </header>
      <div className="shrink-0 border-b border-app-border/70 px-2.5 py-2">
        <div className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-tx-tertiary" />
            <input
              type="text"
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              placeholder={t("knowledgeTreeUi.searchTarget")}
              aria-label={t("knowledgeTreeUi.searchMoveTarget")}
              className="h-9 w-full rounded-lg border border-app-border bg-app-bg pl-8 pr-7 text-xs text-tx-primary placeholder:text-tx-tertiary outline-none focus:border-accent-primary"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => setFilterQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                aria-label={t("knowledgeTreeUi.clearSearch")}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setFoldersOnly((current) => !current)}
            aria-pressed={foldersOnly}
            className={cn(
              "inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors",
              foldersOnly
                ? "border-accent-primary/40 bg-accent-primary/10 text-accent-primary"
                : "border-app-border bg-app-bg text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
            )}
          >
            <Folder size={13} className="shrink-0" />
            <span>{t("knowledgeTreeUi.foldersOnly")}</span>
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {allowRoot && (
          <button
            type="button"
            disabled={node.parentId === null}
            onClick={() => void move(null)}
            className="mb-1 flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:cursor-not-allowed disabled:opacity-40"
          >
            <TreePine size={17} className="shrink-0 text-accent-primary" /><span className="min-w-0 flex-1 truncate">{t("knowledgeTreeUi.mobileRoot")}</span>
          </button>
        )}
        {candidates.map((candidate) => (
          <button key={candidate.id} type="button" disabled={(node.parentId ?? null) === candidate.id} onClick={() => void move(candidate.id)} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-tx-secondary hover:bg-app-hover hover:text-tx-primary disabled:cursor-not-allowed disabled:opacity-40">
            {nodeIcon(candidate)}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{candidate.title}</span>
              <span className="block truncate text-[10px] text-tx-tertiary">{buildMobileKnowledgeTreePath(candidate, nodes)}</span>
            </span>
          </button>
        ))}
        {candidates.length === 0 && (filterQuery.trim() || foldersOnly || node.parentId === null) && <p className="py-10 text-center text-xs text-tx-tertiary">{t("knowledgeTreeUi.noTarget")}</p>}
      </div>
    </div>
  );
}

export default function MobileKnowledgeTreePanel({
  variant = "mobile",
  onRequestCloseContainer,
}: {
  variant?: "mobile" | "desktop";
  onRequestCloseContainer?: () => void;
} = {}) {
  const { t, i18n } = useTranslation();
  const sortLabel = (mode: MobileKnowledgeTreeSortMode) => t(`knowledgeTreeUi.${SORT_LABELS[mode]}`);
  const { state } = useApp();
  const actions = useAppActions();
  const { loadNote, cancelNoteLoad } = useNoteLoader();
  const activeMindMapId = useSyncExternalStore(subscribeMindMapAppPath, getCurrentMindMapAppId, () => null);
  const [mobileControlsCollapsed] = useMobileSidebarControlsCollapsed();
  const [sidebarTextStyle] = useSidebarTextStyle();
  const [treeDisplaySize] = useKnowledgeTreeDisplaySize();
  const classicText = sidebarTextStyle === "classic";
  const controlsCollapsed = variant === "mobile" && mobileControlsCollapsed;
  const [workspaceSurface] = useState(() => detectNoteWorkspaceSurface());
  const rootRef = useRef<HTMLElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const draftInputRef = useRef<HTMLInputElement>(null);
  const mobileActionsButtonRef = useRef<HTMLButtonElement>(null);
  const longPressRef = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const [nodes, setNodes] = useState<KnowledgeTreeNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sharedLoadError, setSharedLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState(() => state.viewMode === "search" ? state.searchQuery : "");
  const [view, setView] = useState<MobileView>("browse");
  const [parentId, setParentId] = useState<string | null>(null);
  const [visibleDepth, setVisibleDepth] = useState<QuickTreeVisibleDepth>(1);
  const allExpanded = visibleDepth === "all";
  const [sortMode, setSortMode] = useState<MobileKnowledgeTreeSortMode>(() => loadMobileKnowledgeTreeSortMode());
  const [recentEntries, setRecentEntries] = useState<MobileKnowledgeTreeRecentEntry[]>(() => loadMobileKnowledgeTreeRecentEntries());
  const [recentMode, setRecentMode] = useState<MobileKnowledgeTreeRecentMode>(() => loadMobileKnowledgeTreeRecentMode());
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
  const [pendingFolderOpenId, setPendingFolderOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<KnowledgeTreeInlineDraft | null>(null);
  const [createMenu, setCreateMenu] = useState<KnowledgeTreeCreateMenuState | null>(null);
  const [templatePicker, setTemplatePicker] = useState<{ parentId: string | null } | null>(null);
  const [encryptedParent, setEncryptedParent] = useState<{ parentId: string | null } | null>(null);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [compactDesktopToolbar, setCompactDesktopToolbar] = useState(false);
  const selectionAnchorRef = useRef<string | null>(null);
  const { menu, menuRef, openMenu, openMenuAt, closeMenu } = useContextMenu();
  const menuNode = menu.targetId ? nodes.find((candidate) => candidate.id === menu.targetId) || null : null;
  const compactToolbar = variant === "mobile"
    || workspaceSurface === "web"
    || compactDesktopToolbar;

  useEffect(() => {
    if (variant !== "desktop" || workspaceSurface === "web") {
      setCompactDesktopToolbar(false);
      return;
    }
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const update = (width: number) => {
      if (width > 0) setCompactDesktopToolbar(width < 280);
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
    if (!compactToolbar) setMobileActionsOpen(false);
  }, [compactToolbar]);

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

    const alignDraftToTop = () => {
      const container = scrollContainerRef.current;
      const draftElement = draftInputRef.current?.closest<HTMLElement>("[data-mobile-knowledge-tree-inline-create]")
        || draftInputRef.current;
      alignKnowledgeTreeAnchorToTop(container, draftElement);
    };

    const stopAlign = scheduleKnowledgeTreeTopAlignment(alignDraftToTop);
    return () => {
      cancelAnimationFrame(focusFrame);
      stopAlign();
    };
  }, [draft?.parentId, draft?.kind, variant]);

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

  const reload = useCallback(async (onEntry = false) => {
    setLoading(true);
    window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_LOADING_EVENT, { detail: { loading: true, variant } }));
    setError(null);
    try {
      const load = async () => {
        const results = await Promise.allSettled([
          knowledgeTreeApi.list(),
          knowledgeTreeApi.listShared(),
        ]);
        if (results[0].status === "rejected") throw results[0].reason;
        return [results[0].value, results[1]] as const;
      };
      const [owned, sharedResult] = onEntry
        ? await loadKnowledgeTreeOnEntry(load)
        : await load();
      const shared = sharedResult.status === "fulfilled" ? sharedResult.value.nodes : [];
      setSharedLoadError(
        sharedResult.status === "rejected"
          ? sharedResult.reason?.message || i18next.t("knowledgeTreeUi.loadSharedFailed")
          : null,
      );
      const merged = Array.from(
        new Map([...owned.nodes, ...shared].map((node) => [node.id, node])).values(),
      );
      setNodes(merged);
      setParentId((current) => {
        if (!current) return null;
        const visible = hideLockedFolderDescendants(merged, loadUnlockedFolderIds());
        const parent = visible.find((node) => node.id === current && node.isDeleted !== 1);
        return parent ? current : null;
      });
    } catch (requestError: any) {
      setError(requestError?.message || i18next.t("knowledgeTreeUi.loadFailed"));
    } finally {
      setLoading(false);
      window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_LOADING_EVENT, { detail: { loading: false, variant } }));
    }
  }, [variant]);

  useEffect(() => { void reload(true); }, [reload]);

  useEffect(() => {
    const syncUnlockedFolders = () => setUnlockedFolderIds(loadUnlockedFolderIds());
    window.addEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, syncUnlockedFolders);
    return () => window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, syncUnlockedFolders);
  }, []);

  useEffect(() => {
    const refresh = () => void reload();
    window.addEventListener("nowen:workspace-changed", refresh);
    window.addEventListener(KNOWLEDGE_TREE_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener("nowen:workspace-changed", refresh);
      window.removeEventListener(KNOWLEDGE_TREE_CHANGED_EVENT, refresh);
    };
  }, [reload]);

  useEffect(() => {
    const revealCreatedNote = (event: Event) => {
      const { parentId, nodeId, clearOnly } = (event as CustomEvent<KnowledgeTreeClearSearchDetail>).detail || {};
      if (clearOnly) { setQuery(""); return; }
      if (!nodeId) return;
      setQuery("");
      setView("browse");
      setParentId(parentId || null);
      if (state.viewMode === "search") {
        actions.setSearchQuery("");
        actions.setViewMode(state.selectedNotebookId ? "notebook" : "all");
      }
      setPendingCreatedNodeId(nodeId);
    };
    window.addEventListener(KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT, revealCreatedNote);
    return () => window.removeEventListener(KNOWLEDGE_TREE_CLEAR_SEARCH_EVENT, revealCreatedNote);
  }, [actions, state.selectedNotebookId, state.viewMode]);

  useEffect(() => {
    const focus = (event: Event) => {
      const nextQuery = (event as CustomEvent<{ query?: string }>).detail?.query;
      if (typeof nextQuery === "string") setQuery(nextQuery);
      requestAnimationFrame(() => searchRef.current?.focus());
    };
    window.addEventListener(FOCUS_KNOWLEDGE_TREE_EVENT, focus);
    return () => window.removeEventListener(FOCUS_KNOWLEDGE_TREE_EVENT, focus);
  }, []);

  const rememberOpened = useCallback((nodeId: string) => {
    setRecentEntries((current) => {
      const next = upsertMobileKnowledgeTreeRecentEntry(current, nodeId);
      saveMobileKnowledgeTreeRecentEntries(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const activeNoteId = state.activeNote?.id;
    if (!activeNoteId) return;
    const node = nodes.find((candidate) => candidate.resourceType === "note" && candidate.resourceId === activeNoteId);
    if (node) rememberOpened(node.id);
  }, [nodes, rememberOpened, state.activeNote?.id]);

  const openFullTextSearch = useCallback(() => {
    actions.setSearchQuery(query.trim());
    actions.setViewMode("search");
    actions.setMobileSidebar(false);
    actions.setMobileView("list");
    onRequestCloseContainer?.();
  }, [actions, onRequestCloseContainer, query]);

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
    if (searchScope !== "content") return;
    if (searchRef.current && document.activeElement === searchRef.current) return;
    setQuery((current) => current === state.searchQuery ? current : state.searchQuery);
  }, [searchScope, state.searchQuery]);

  useEffect(() => {
    if (searchScope !== "content") return;
    const keyword = query.trim();
    if (keyword === state.searchQuery) return;
    const timer = window.setTimeout(() => actions.setSearchQuery(keyword), 180);
    return () => window.clearTimeout(timer);
  }, [actions, query, searchScope, state.searchQuery]);

  const visibleNodes = useMemo(
    () => hideLockedFolderDescendants(nodes, unlockedFolderIds),
    [nodes, unlockedFolderIds],
  );
  const applyRevealNote = useCallback((detail: KnowledgeTreeRevealNoteDetail | null | undefined) => {
    if (!detail?.noteId || detail.revealTree === false) return;
    const mediaQuery = variant === "desktop" ? "(min-width: 768px)" : "(max-width: 767px)";
    if (!window.matchMedia(mediaQuery).matches) return;
    const node = visibleNodes.find((candidate) => candidate.resourceType === "note" && candidate.resourceId === detail.noteId);
    if (!node) {
      if (nodes.some((candidate) => candidate.resourceType === "note" && candidate.resourceId === detail.noteId)) {
        consumePendingKnowledgeTreeReveal(detail.noteId);
      }
      return;
    }
    consumePendingKnowledgeTreeReveal(detail.noteId);
    setQuery("");
    setView("browse");
    setParentId(node.parentId);
    setPendingCreatedNodeId(node.id);
    const notebookId = detail.notebookId
      ?? (state.activeNote?.id === detail.noteId ? state.activeNote.notebookId : undefined);
    if (notebookId) actions.setSelectedNotebook(notebookId);
    actions.setSelectedKnowledgeTreeParent(node.parentId);
    actions.clearSelectedTags();
    actions.setSearchQuery("");
    actions.setViewMode("notebook");
  }, [actions, nodes, state.activeNote, variant, visibleNodes]);

  useEffect(() => {
    const revealNote = (event: Event) => {
      applyRevealNote((event as CustomEvent<KnowledgeTreeRevealNoteDetail>).detail);
    };
    window.addEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, revealNote);
    return () => window.removeEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, revealNote);
  }, [applyRevealNote]);

  useEffect(() => {
    if (visibleNodes.length === 0) return;
    const pending = peekPendingKnowledgeTreeReveal();
    if (pending) applyRevealNote(pending);
  }, [applyRevealNote, visibleNodes]);
  useEffect(() => {
    if (!pendingCreatedNodeId || !visibleNodes.some((node) => node.id === pendingCreatedNodeId)) return;
    setSelectedNodeIds(new Set([pendingCreatedNodeId]));
    selectionAnchorRef.current = pendingCreatedNodeId;
    const frame = requestAnimationFrame(() => {
      Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-knowledge-tree-select-id]") || [])
        .find((element) => element.dataset.knowledgeTreeSelectId === pendingCreatedNodeId)
        ?.scrollIntoView({ block: "center" });
      setPendingCreatedNodeId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingCreatedNodeId, visibleNodes]);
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
  const byId = useMemo(() => new Map(visibleNodes.map((node) => [node.id, node])), [visibleNodes]);
  const firstLevelNoteCounts = useMemo(() => buildFirstLevelNoteCounts(nodes), [nodes]);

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
    if (selectedNodeIds.size === 0 && !multiSelectMode) return;
    const exitSelection = (event: KeyboardEvent) => {
      if (event.key === "Escape") clearSelection();
    };
    window.addEventListener("keydown", exitSelection);
    return () => window.removeEventListener("keydown", exitSelection);
  }, [clearSelection, multiSelectMode, selectedNodeIds.size]);
  const currentFolder = parentId ? byId.get(parentId) || null : null;
  const breadcrumbs = useMemo(() => {
    if (!currentFolder) return [];
    return [...getMobileKnowledgeTreeAncestors(currentFolder, visibleNodes), currentFolder];
  }, [currentFolder, visibleNodes]);
  const currentChildren = useMemo(
    () => getMobileKnowledgeTreeChildren(visibleNodes, parentId, sortMode),
    [visibleNodes, parentId, sortMode],
  );
  const childrenByParent = useMemo(() => {
    const result = new Map<string | null, KnowledgeTreeNode[]>();
    for (const node of sortMobileKnowledgeTreeNodes(
      visibleNodes.filter((candidate) => candidate.isDeleted !== 1),
      sortMode,
    )) {
      const key = node.parentId ?? null;
      const siblings = result.get(key) || [];
      siblings.push(node);
      result.set(key, siblings);
    }
    return result;
  }, [sortMode, visibleNodes]);
  const hasExpandableContent = currentChildren.some((node) => (childrenByParent.get(node.id)?.length || 0) > 0);
  const recentNodes = useMemo(
    () => buildMobileKnowledgeTreeRecentNodes(visibleNodes, recentEntries, undefined, recentMode),
    [visibleNodes, recentEntries, recentMode],
  );
  const searchResults = useMemo(
    () => filterMobileKnowledgeTreeNodes(visibleNodes, query, sortMode),
    [visibleNodes, query, sortMode],
  );
  const rootOwned = useMemo(() => currentChildren.filter((node) => !node.sharedRootId), [currentChildren]);
  const rootShared = useMemo(() => currentChildren.filter((node) => Boolean(node.sharedRootId)), [currentChildren]);
  const ownedNotebookCount = useMemo(() => nodes.filter((node) => node.nodeType === "folder" && !node.sharedRootId).length, [nodes]);

  const activateNote = useCallback((
    note: Awaited<ReturnType<typeof api.getNote>>,
    treeParentId?: string | null,
    newlyCreated = false,
  ) => {
    if (newlyCreated) markNewNoteForImmediateEdit(note.id);
    actions.setActiveNote(note);
    actions.setSelectedNotebook(note.notebookId);
    actions.setSelectedKnowledgeTreeParent(treeParentId);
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
    if (variant === "mobile") {
      actions.setMobileView("editor");
      actions.setMobileSidebar(false);
      onRequestCloseContainer?.();
    }
  }, [actions, onRequestCloseContainer, variant]);

  const openDocument = useCallback(async (node: KnowledgeTreeNode) => {
    closeMenu();
    if (node.nodeType === "folder") {
      if (!isFolderUnlocked(node, unlockedFolderIds)) {
        setPendingFolderOpenId(node.id);
        setPasswordDialog({ node, mode: "unlock" });
        return;
      }
      setView("browse");
      setParentId(node.id);
      setQuery("");
      return;
    }
    if (node.resourceType === "mindmap") {
      rememberOpened(node.id);
      pushMindMapAppPath(node.resourceId);
      if (variant === "mobile") {
        actions.setMobileSidebar(false);
        onRequestCloseContainer?.();
      }
      return;
    }
    if (node.resourceType === "file") {
      rememberOpened(node.id);
      setPreviewFileId(node.resourceId);
      if (variant === "mobile") {
        actions.setMobileSidebar(false);
        onRequestCloseContainer?.();
      }
      return;
    }
    if (node.resourceType !== "note") return;
    rememberOpened(node.id);
    if (node.noteType === "sheet") {
      pushSheetAppPath(node.resourceId);
      if (variant === "mobile") {
        actions.setMobileSidebar(false);
        onRequestCloseContainer?.();
      }
      return;
    }
    if (node.noteType === "excel") {
      pushExcelAppPath(node.resourceId);
      if (variant === "mobile") {
        actions.setMobileSidebar(false);
        onRequestCloseContainer?.();
      }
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
  }, [actions, activateNote, cancelNoteLoad, closeMenu, loadNote, onRequestCloseContainer, rememberOpened, state.activeNote, t, unlockedFolderIds, variant]);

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
    setNodes((current) => current.map((node) => node.id === nodeId ? { ...node, ...patch } : node));
  }, []);

  const startInlineCreate = useCallback((
    parent: KnowledgeTreeNode | null,
    kind: KnowledgeTreeInlineCreateKind,
  ) => {
    if (parent && !parent.access.capabilities.canCreate) return;
    if (parent && !isFolderUnlocked(parent, unlockedFolderIds)) {
      setCreateMenu(null);
      setPendingFolderOpenId(null);
      setPasswordDialog({ node: parent, mode: "unlock" });
      return;
    }
    closeMenu();
    setCreateMenu(null);
    setView("browse");
    setQuery("");
    setParentId(parent?.id || null);
    setDraft({
      parentId: parent?.id || null,
      kind,
      title: defaultInlineCreateTitle(kind),
      saving: false,
      error: null,
    });
  }, [closeMenu, unlockedFolderIds]);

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
    try {
      const created = await knowledgeTreeApi.create({
        parentId: snapshot.parentId,
        nodeType: snapshot.kind === "plaintext" ? "note" : snapshot.kind,
        ...(snapshot.kind === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
        title,
      });
      setDraft(null);
      emitTreeChanged("node-created-quick-browse");
      await reload();
      actions.refreshNotebooks();
      actions.refreshNotes();
      if (snapshot.kind === "folder") {
        toast.success(t("mobileLite.directory.folderCreated"));
        return;
      }
      if (snapshot.kind === "mindmap") {
        rememberOpened(created.id);
        pushMindMapAppPath(created.resourceId);
        if (variant === "mobile") {
          actions.setMobileSidebar(false);
          onRequestCloseContainer?.();
        }
        return;
      }
      if (snapshot.kind === "sheet") {
        rememberOpened(created.id);
        pushSheetAppPath(created.resourceId);
        if (variant === "mobile") {
          actions.setMobileSidebar(false);
          onRequestCloseContainer?.();
        }
        return;
      }
      if (snapshot.kind === "excel") {
        rememberOpened(created.id);
        pushExcelAppPath(created.resourceId);
        if (variant === "mobile") {
          actions.setMobileSidebar(false);
          onRequestCloseContainer?.();
        }
        return;
      }
      rememberOpened(created.id);
      activateNote(await api.getNote(created.resourceId), snapshot.parentId, true);
    } catch (requestError: any) {
      const message = requestError?.message || t("knowledgeTreeUi.createFailed");
      setDraft((current) => current ? {
        ...current,
        saving: false,
        error: message,
      } : null);
      toast.error(message);
      requestAnimationFrame(() => draftInputRef.current?.focus());
    }
  };

  const openCreateDropdown = useCallback((
    event: React.MouseEvent<HTMLButtonElement>,
    parent: KnowledgeTreeNode | null,
  ) => {
    event.stopPropagation();
    const anchor = event.currentTarget.getBoundingClientRect();
    const nextParentId = parent?.id || null;
    setCreateMenu((current) => current?.parentId === nextParentId ? null : { parentId: nextParentId, anchor });
  }, []);

  const closeCreateDropdown = useCallback(() => setCreateMenu(null), []);

  const importIntoTree = useCallback(async (
    targetParentId: string | null,
    kind: KnowledgeTreeImportKind,
  ) => {
    setCreateMenu(null);
    const parent = targetParentId ? nodes.find((node) => node.id === targetParentId) || null : null;
    if (targetParentId && !parent) return;
    if (parent && !isFolderUnlocked(parent, unlockedFolderIds)) {
      setPendingFolderOpenId(null);
      setPasswordDialog({ node: parent, mode: "unlock" });
      return;
    }
    try {
      const options = {
        parent,
        nodes,
        fallbackNotebookId: state.activeNote?.notebookId || state.selectedNotebookId || state.notebooks[0]?.id || null,
      };
      if (kind === "sheet") {
        const importedSheet = await importSheetIntoKnowledgeTree(options);
        if (!importedSheet) return;
        revealCreatedKnowledgeTreeNote(parent?.id || null, importedSheet.id);
        if (importedSheet.noteType === "excel") pushExcelAppPath(importedSheet.resourceId);
        else pushSheetAppPath(importedSheet.resourceId);
        if (variant === "mobile") actions.setMobileSidebar(false);
        emitTreeChanged("node-imported-quick-browse");
        actions.refreshNotes();
        actions.refreshNotebooks();
        return;
      }
      const imported = kind === "markdown"
        ? await importMarkdownIntoKnowledgeTree(options)
        : kind === "markdown-zip"
          ? await importMarkdownZipIntoKnowledgeTree(options)
          : kind === "word"
            ? await importWordIntoKnowledgeTree(options)
            : kind === "ppt"
              ? await importPptIntoKnowledgeTree(options)
              : kind === "html"
                ? await importHtmlIntoKnowledgeTree(options)
                : await importWeChatArticleIntoKnowledgeTree(options);
      if (!imported) return;
      activateNote(imported, parent?.id || null);
      emitTreeChanged("node-imported-quick-browse");
      actions.refreshNotes();
      actions.refreshNotebooks();
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.importFailed"));
    }
  }, [actions, activateNote, nodes, state.activeNote?.notebookId, state.notebooks, state.selectedNotebookId, unlockedFolderIds, variant]);

  const createFromTemplate = useCallback(async (templateId: string) => {
    const targetParentId = templatePicker?.parentId ?? null;
    const parent = targetParentId ? nodes.find((node) => node.id === targetParentId) || null : null;
    if (targetParentId && !parent) throw new Error(t("knowledgeTreeUi.targetMissing"));
    if (parent && !parent.access.capabilities.canCreate) throw new Error(t("knowledgeTreeUi.cannotCreate"));
    if (parent && !isFolderUnlocked(parent, unlockedFolderIds)) {
      setPendingFolderOpenId(null);
      setPasswordDialog({ node: parent, mode: "unlock" });
      throw new Error(t("knowledgeTreeUi.unlockFirst"));
    }
    const result = await noteTemplatesApi.createNote(templateId, targetParentId);
    revealCreatedKnowledgeTreeNote(targetParentId, result.node.id);
    setInlineRenameNodeId(result.node.id);
    emitTreeChanged("node-created-from-template-quick-browse");
    await reload();
    actions.refreshNotebooks();
    actions.refreshNotes();
    rememberOpened(result.node.id);
    try {
      activateNote(await api.getNote(result.noteId), targetParentId, true);
      if (variant === "mobile") actions.setMobileSidebar(true);
    } catch (openError: any) {
      toast.error(openError?.message || t("knowledgeTreeUi.createdOpenFailed"));
    }
    toast.success(t("knowledgeTreeUi.templateCreated"));
  }, [actions, activateNote, nodes, reload, rememberOpened, templatePicker?.parentId, unlockedFolderIds, variant]);

  const createFromPluginTemplate = useCallback(async (pluginId: string, templateId: string, values: Record<string, unknown>) => {
    const targetParentId = templatePicker?.parentId ?? null;
    const result = await pluginApi.createNoteFromTemplate(pluginId, templateId, { workspaceId: getCurrentWorkspace(), parentId: targetParentId, values });
    emitTreeChanged("plugin-template-created-quick-browse"); await reload(); actions.refreshNotebooks(); actions.refreshNotes();
    const node = result.node as KnowledgeTreeNode; rememberOpened(node.id);
    try { activateNote(await api.getNote(result.noteId), targetParentId, true); } catch (caughtError: unknown) {
      const openError = caughtError as Error & { code?: string }; toast.error(openError?.message || t("knowledgeTreeUi.createdOpenFailed")); }
    toast.success(t("knowledgeTreeUi.pluginCreated"));
  }, [actions, activateNote, reload, rememberOpened, templatePicker?.parentId]);

  const rename = async (node: KnowledgeTreeNode) => {
    closeMenu();
    const title = await prompt({ title: t("common.rename"), defaultValue: node.title, confirmText: t("common.save") });
    if (title == null || !title.trim() || title.trim() === node.title) return;
    try {
      await knowledgeTreeApi.update(node.id, { title: title.trim() });
      emitTreeChanged("node-renamed");
      await reload();
      actions.refreshNotebooks();
      toast.success(t("knowledgeTreeUi.renamed"));
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.renameFailed"));
    }
  };

  const remove = async (node: KnowledgeTreeNode) => {
    closeMenu();
    const hasChildren = node.childCount > 0 || nodes.some((candidate) => candidate.parentId === node.id);
    let mode: "subtree" | "promote" = "subtree";
    if (hasChildren) {
      const choice = await choose({
        title: t("knowledgeTreeUi.deleteNode"),
        description: t("knowledgeTreeUi.deleteNodeHint", { title: node.title }),
        danger: true,
        choices: [
          { value: "subtree", label: t("knowledgeTreeUi.deleteSubtree"), variant: "destructive" },
          { value: "promote", label: t("knowledgeTreeUi.deletePromote"), variant: "outline" },
        ],
      });
      if (choice !== "subtree" && choice !== "promote") return;
      mode = choice;
    } else {
      const ok = await confirm({ title: t("knowledgeTreeUi.trashConfirm"), description: node.title, danger: true, confirmText: t("common.delete") });
      if (!ok) return;
    }
    try {
      const deleted = await knowledgeTreeApi.remove(node.id, mode);
      const deletedNoteIds = affectedKnowledgeNoteIds(nodes, deleted.affectedNodeIds);
      for (const noteId of deletedNoteIds) {
        actions.removeNoteFromList(noteId);
        actions.removeNoteTab(noteId);
      }
      if (state.activeNote && deletedNoteIds.includes(state.activeNote.id)) {
        actions.setActiveNote(null);
      }
      if (parentId === node.id) setParentId(node.parentId || null);
      emitTreeChanged("node-deleted");
      await reload();
      actions.refreshNotebooks();
      actions.refreshNotes();
      toast.success(t("knowledgeTreeUi.trashed"));
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.trashFailed"));
    }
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
    try {
      const result = await knowledgeTreeApi.batchRemove(topLevelSelectedNodes.map((node) => node.id));
      const deletedNoteIds = affectedKnowledgeNoteIds(nodes, result.affectedNodeIds);
      for (const noteId of deletedNoteIds) {
        actions.removeNoteFromList(noteId);
        actions.removeNoteTab(noteId);
      }
      if (state.activeNote && deletedNoteIds.includes(state.activeNote.id)) actions.setActiveNote(null);
      if (parentId && result.affectedNodeIds.includes(parentId)) setParentId(null);
      clearSelection();
      emitTreeChanged("nodes-batch-deleted");
      actions.refreshNotebooks();
      actions.refreshNotes();
      toast.success(t("knowledgeTreeUi.trashedItems", { count: selectedCount }));
    } catch (requestError: any) {
      toast.error(requestError?.message || t("knowledgeTreeUi.trashItemsFailed"));
    }
  };

  const chooseSortMode = async () => {
    const choice = await choose({
      title: t("knowledgeTreeUi.sortMode"),
      description: t("knowledgeTreeUi.foldersAlwaysFirst"),
      choices: (Object.keys(SORT_LABELS) as MobileKnowledgeTreeSortMode[]).map((mode) => ({
        value: mode,
        label: `${mode === sortMode ? "✓ " : ""}${sortLabel(mode)}`,
      })),
    });
    if (!choice || !(choice in SORT_LABELS)) return;
    const next = choice as MobileKnowledgeTreeSortMode;
    setSortMode(next);
    saveMobileKnowledgeTreeSortMode(next);
  };

  const runMobileQuickAction = (value: string) => {
    setMobileActionsOpen(false);
    if (value.startsWith("sort:")) {
      const mode = value.slice("sort:".length) as MobileKnowledgeTreeSortMode;
      if (!(mode in SORT_LABELS)) return;
      setSortMode(mode);
      saveMobileKnowledgeTreeSortMode(mode);
    } else if (value === "toggle") {
      setVisibleDepth((current) => current === "all" ? 1 : "all");
    } else if (value.startsWith("depth:")) {
      const rawDepth = value.slice("depth:".length);
      setVisibleDepth(rawDepth === "all" ? "all" : rawDepth === "2" ? 2 : rawDepth === "3" ? 3 : 1);
    } else if (value === "refresh") {
      void reload();
    } else if (value === "multi-select") {
      setMultiSelectMode(true);
      setSelectedNodeIds(new Set());
      selectionAnchorRef.current = null;
    }
  };

  const goBack = () => {
    if (!currentFolder) {
      setParentId(null);
      return;
    }
    const parent = currentFolder.parentId ? byId.get(currentFolder.parentId) : null;
    setParentId(parent?.id || null);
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

  const renderDraft = () => {
    if (!draft) return null;
    const DraftIcon = draft.kind === "folder"
      ? Folder
      : draft.kind === "markdown"
        ? FileCode
        : draft.kind === "mindmap"
          ? BrainCircuit
          : draft.kind === "sheet"
            ? Table2
            : draft.kind === "excel"
              ? FileSpreadsheet
            : FileText;
    return (
      <div
        className={cn(
          "mx-1 mb-px flex min-w-0 items-center gap-2 rounded-md bg-accent-primary/5 px-2 py-1",
          variant === "mobile" && "min-h-12 rounded-xl px-3 py-2",
          draft.error && "bg-red-500/5",
        )}
        data-mobile-knowledge-tree-inline-create=""
      >
        <DraftIcon
          size={18}
          className={cn(
            "shrink-0",
            draft.kind === "folder" ? "text-amber-500" : draft.kind === "markdown" ? "text-emerald-500" : "text-accent-primary",
          )}
        />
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
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-accent-primary hover:bg-accent-primary/10 disabled:opacity-50"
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
    );
  };

  const renderNode = (node: KnowledgeTreeNode, showPath = false, depth = 0) => {
    const active = isActiveKnowledgeTreeDocument(node, state.viewMode, state.activeNote?.id, activeMindMapId);
    const selected = selectedNodeIds.has(node.id);
    const hasChildren = node.childCount > 0 || nodes.some((candidate) => candidate.parentId === node.id);
    const path = showPath ? buildMobileKnowledgeTreePath(node, nodes) : "";
    const updatedAt = formatKnowledgeTreeUpdatedAt(node.updatedAt, i18n.language);
    const actionVisibility = variant === "mobile" ? "flex" : "hidden group-hover:flex";
    const effectiveActionVisibility = multiSelectMode ? "hidden" : actionVisibility;
    const desktopHoverHidden = variant === "desktop" ? "[@media(hover:hover)]:group-hover:hidden" : "";
    const firstLevelNoteCount = parentId === null && depth === 0 && !showPath && node.nodeType === "folder" && !node.sharedRootId && isFolderUnlocked(node, unlockedFolderIds)
      ? firstLevelNoteCounts.get(node.id) ?? 0
      : null;
    return (
      <div
        key={node.id}
        className={cn(
          "group relative mx-1 flex min-w-0 items-center active:bg-app-active/80",
          variant === "mobile" || classicText ? "text-tx-secondary" : "text-tx-primary",
          variant === "mobile" ? "mb-0.5 min-h-12 rounded-xl" : "mb-px min-h-9 rounded-md",
          active ? "bg-app-active text-tx-primary" : "hover:bg-app-hover hover:text-tx-primary",
          selected && "bg-accent-primary/10 text-tx-primary ring-1 ring-inset ring-accent-primary/25",
        )}
        onContextMenu={(event) => openMenu(event, node.id, "knowledge-node")}
        onTouchStart={variant === "mobile" ? (event) => beginLongPress(event, node) : undefined}
        onTouchMove={variant === "mobile" ? moveLongPress : undefined}
        onTouchEnd={variant === "mobile" ? cancelLongPress : undefined}
        onTouchCancel={variant === "mobile" ? cancelLongPress : undefined}
        style={variant === "desktop" && depth > 0 ? { paddingLeft: `${Math.min(depth, 8) * 14}px` } : undefined}
        data-mobile-knowledge-tree-node-id={node.id}
        data-desktop-knowledge-tree-node-id={variant === "desktop" ? node.id : undefined}
        data-knowledge-tree-select-id={node.id}
        aria-selected={selected}
      >
        {inlineRenameNodeId === node.id && node.access.capabilities.canEdit ? (
          <KnowledgeTreeInlineRename
            key={node.id}
            node={node}
            onSaved={(title) => {
              setNodes((current) => current.map((candidate) => candidate.id === node.id ? { ...candidate, title } : candidate));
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
            variant === "mobile" ? "gap-2.5 px-3 py-2.5" : "gap-2 px-2 py-1.5",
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
          {node.resourceType === "note" && <NoteColorMarkDot value={node.colorMark} className="h-2.5 w-2.5" />}
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span data-knowledge-tree-title="" className={cn("min-w-0 truncate", variant === "mobile" ? "text-[15px]" : classicText ? "text-xs" : "text-sm font-medium")}>{node.title}</span>
              {variant === "mobile" && firstLevelNoteCount !== null && (
                <span
                  className="shrink-0 text-[10px] tabular-nums text-tx-tertiary"
                  aria-label={t("knowledgeTreeUi.noteCount", { title: node.title, count: firstLevelNoteCount })}
                  data-mobile-knowledge-tree-first-level-note-count=""
                >
                  {firstLevelNoteCount}
                </span>
              )}
              {node.nodeType === "folder" && node.isPasswordProtected === 1 && (
                <LockKeyhole size={12} className="shrink-0 text-tx-tertiary" aria-label={t("auditI18n.passwordProtected")} />
              )}
              {variant !== "mobile" && firstLevelNoteCount !== null && (
                <span
                  className="min-w-4 shrink-0 rounded-full bg-app-hover px-1.5 text-center text-[10px] leading-4 tabular-nums text-tx-tertiary transition-opacity [@media(hover:hover)]:group-hover:opacity-0"
                  aria-label={t("knowledgeTreeUi.noteCount", { title: node.title, count: firstLevelNoteCount })}
                  data-mobile-knowledge-tree-first-level-note-count=""
                >
                  {firstLevelNoteCount}
                </span>
              )}
              {node.resourceType === "note" && node.isPinned === 1 && (
                <Pin size={11} className={cn("shrink-0 fill-current text-accent-primary", desktopHoverHidden)} />
              )}
              {node.resourceType === "note" && node.isFavorite === 1 && (
                <Star size={11} className={cn("shrink-0 fill-current text-amber-400", desktopHoverHidden)} />
              )}
              {isSharedRoot(node) && (
                <span className={cn("shrink-0 rounded bg-accent-primary/10 px-1 text-[9px] text-accent-primary", desktopHoverHidden)}>{t("auditI18n.shared")}</span>
              )}
            </span>
            {(showPath || updatedAt) && (
              <span className={cn("mt-0.5 flex min-w-0 items-center gap-1", variant === "mobile" || classicText ? "text-[10px] text-tx-tertiary" : "text-xs text-tx-secondary")}>
                {showPath && <span className="min-w-0 truncate">{path}</span>}
                {showPath && updatedAt && <span className="shrink-0">·</span>}
                {updatedAt && <span className="shrink-0">{updatedAt}</span>}
              </span>
            )}
          </span>
          {node.nodeType === "folder" && <ChevronRight size={16} className={cn("shrink-0 text-tx-tertiary", desktopHoverHidden)} />}
        </button>}
        {node.nodeType !== "folder" && hasChildren && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setView("browse");
              setParentId(node.id);
              setQuery("");
            }}
            className={cn(
              "flex shrink-0 items-center justify-center text-tx-tertiary hover:bg-app-active hover:text-tx-primary",
              variant === "mobile" ? "h-9 w-9 rounded-lg" : "h-7 w-7 rounded-md",
              desktopHoverHidden,
            )}
            aria-label={t("knowledgeTreeUi.viewChildren", { title: node.title })}
          >
            <ChevronRight size={16} />
          </button>
        )}
        {node.access.capabilities.canCreate && (
          <button
            type="button"
            onClick={(event) => {
              openCreateDropdown(event, node);
            }}
            className={cn(
              "shrink-0 items-center justify-center text-tx-tertiary hover:bg-app-active hover:text-tx-primary",
              variant === "mobile" ? "h-9 w-9 rounded-lg" : "h-7 w-7 rounded-md",
              effectiveActionVisibility,
            )}
            aria-label={t("knowledgeTreeUi.createUnder", { title: node.title })}
            aria-haspopup="menu"
          >
            <Plus size={16} />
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
            "mr-1 shrink-0 items-center justify-center text-tx-tertiary hover:bg-app-active hover:text-tx-primary",
            variant === "mobile" ? "h-9 w-9 rounded-lg" : "h-7 w-7 rounded-md",
            effectiveActionVisibility,
          )}
          aria-label={t("knowledgeTreeUi.more", { title: node.title })}
        >
          <MoreHorizontal size={17} />
        </button>
      </div>
    );
  };

  const renderExpandedBranch = (node: KnowledgeTreeNode, depth = 0): React.ReactNode => {
    const canRenderChildren = visibleDepth === "all" || depth + 1 < visibleDepth;
    return (
      <React.Fragment key={`expanded-${node.id}`}>
        {renderNode(node, false, depth)}
        {canRenderChildren
          ? (childrenByParent.get(node.id) || []).map((child) => renderExpandedBranch(child, depth + 1))
          : null}
      </React.Fragment>
    );
  };

  const renderEmpty = (title: string, description?: string) => (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <TreePine size={30} className="mb-2 text-tx-tertiary/35" />
      <p className="text-sm text-tx-secondary">{title}</p>
      {description && <p className="mt-1 text-xs leading-relaxed text-tx-tertiary">{description}</p>}
    </div>
  );

  const renderBrowseContent = () => {
    if (parentId !== null) {
      if (currentChildren.length === 0 && !draft) return renderEmpty(t("knowledgeTreeUi.emptyFolder"), t("knowledgeTreeUi.addChildHint"));
      return <>{draft && renderDraft()}{currentChildren.map((node) => (
        variant === "desktop" && visibleDepth !== 1 ? renderExpandedBranch(node) : renderNode(node)
      ))}</>;
    }
    if (rootOwned.length === 0 && rootShared.length === 0 && !draft) return renderEmpty(t("knowledgeTreeUi.empty"), t("knowledgeTreeUi.addRootHint"));
    return (
      <>
        {(draft || rootOwned.length > 0) && (
          <section data-mobile-knowledge-tree-section="owned">
            <div
              className={cn(
                "flex items-center justify-between px-3 pb-1 pt-2 font-semibold uppercase tracking-wider",
                classicText ? "text-[10px] text-tx-tertiary" : variant === "mobile" ? "text-[10px] text-tx-secondary" : "text-xs text-tx-secondary",
                controlsCollapsed && "hidden",
              )}
              data-mobile-knowledge-tree-section-heading=""
            >
              <span>{t("auditI18n.currentWorkspace")}</span>
              {variant !== "mobile" && (
                <span
                  className="min-w-4 rounded-full bg-app-hover px-1.5 text-center leading-4"
                  aria-label={t("auditI18n.notebookCount", { count: ownedNotebookCount })}
                  data-mobile-knowledge-tree-notebook-count=""
                >
                  {ownedNotebookCount}
                </span>
              )}
            </div>
            {draft && renderDraft()}
            {rootOwned.map((node) => (
              variant === "desktop" && visibleDepth !== 1 ? renderExpandedBranch(node) : renderNode(node)
            ))}
          </section>
        )}
        {rootShared.length > 0 && (
          <section className={cn("mt-2 border-t border-app-border pt-2", rootOwned.length === 0 && "mt-0 border-t-0 pt-0")} data-mobile-knowledge-tree-section="shared">
            <div className={cn("px-3 pb-1 font-semibold uppercase tracking-wider", classicText ? "text-[10px] text-tx-tertiary" : variant === "mobile" ? "text-[10px] text-tx-secondary" : "text-xs text-tx-secondary")}>{t("auditI18n.sharedWithMe")}</div>
            {rootShared.map((node) => (
              variant === "desktop" && visibleDepth !== 1 ? renderExpandedBranch(node) : renderNode(node)
            ))}
          </section>
        )}
      </>
    );
  };

  return (
    <section
      ref={rootRef}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      data-knowledge-tree-size={treeDisplaySize}
      data-nowen-mobile-knowledge-tree={variant === "mobile" ? "flat-navigation" : undefined}
      data-nowen-desktop-knowledge-tree={variant === "desktop" ? "quick-navigation" : undefined}
      data-knowledge-tree-compact-toolbar={compactToolbar ? "true" : "false"}
    >
      <div className={cn("px-2 pb-2", variant === "mobile" && "pt-2", controlsCollapsed && "hidden")}>
        <div className={cn("grid grid-cols-2 bg-app-hover/70", variant === "mobile" ? "rounded-xl p-1" : "rounded-lg p-0.5")} role="tablist" aria-label={t("auditI18n.browseMode")}>
          <button
            type="button"
            role="tab"
            aria-selected={view === "recent"}
            onClick={() => { setView("recent"); setQuery(""); }}
            className={cn(
              "flex items-center justify-center gap-1.5 px-3 text-xs font-medium transition-colors",
              variant === "mobile" ? "rounded-lg py-2" : "rounded-md py-1.5",
              view === "recent" ? "bg-app-bg text-tx-primary shadow-sm" : "text-tx-tertiary",
            )}
          >
            <Clock3 size={14} />{t("auditI18n.recent")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "browse"}
            onClick={() => { setView("browse"); setQuery(""); }}
            className={cn(
              "flex items-center justify-center gap-1.5 px-3 text-xs font-medium transition-colors",
              variant === "mobile" ? "rounded-lg py-2" : "rounded-md py-1.5",
              view === "browse" ? "bg-app-bg text-tx-primary shadow-sm" : "text-tx-tertiary",
            )}
          >
            <TreePine size={14} />{t("auditI18n.all")}
          </button>
        </div>
      </div>

      <div className={cn(
        "flex",
        controlsCollapsed && "hidden",
        variant === "mobile"
          ? "items-center gap-1 px-3 pb-1.5"
          : compactToolbar
            ? "items-center gap-1 px-2 pb-1.5"
          : "items-center gap-0.5 px-2 pb-1.5",
      )}>
        <div className={compactToolbar ? "flex w-full items-center gap-1" : "contents"}>
          <MobileSidebarSearchPortal collapsed={controlsCollapsed} mode="navigator">
          <div
            data-knowledge-search-field={variant}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-app-border bg-app-bg px-2"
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
                : compactToolbar ? t("auditI18n.searchPlaceholder") : t("auditI18n.filterTreePlaceholder")}
              aria-label={searchScope === "content" ? t("auditI18n.searchContentLabel") : t("auditI18n.filterTreeLabel")}
              aria-description={searchScope === "content" ? t("auditI18n.searchContentLabel") : t("auditI18n.filterTreeDescription")}
              className="no-focus-ring min-w-0 flex-1 border-0 bg-transparent p-0 text-xs leading-5 text-tx-primary outline-none placeholder:text-tx-tertiary"
              data-mobile-knowledge-tree-search=""
              data-search-scope={searchScope}
            />
            {variant === "desktop" && (
              !compactToolbar && (
              !query ? (
                <kbd
                  aria-label={t("auditI18n.searchShortcut")}
                  className="inline-flex h-5 shrink-0 items-center rounded border border-app-border bg-app-hover px-1.5 font-sans text-[9px] font-medium text-tx-tertiary shadow-sm"
                >
                  Ctrl K
                </kbd>
              ) : null
              )
            )}
            {query && (
              <button
                type="button"
                onClick={() => { setQuery(""); searchRef.current?.focus(); }}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                aria-label={t("auditI18n.clearSearch")}
              >
                <X size={14} />
              </button>
            )}
            {compactToolbar && (
              <KnowledgeSearchScopeMenuButton
                scope={searchScope}
                onChange={changeSearchScope}
              />
            )}
          </div>
          </MobileSidebarSearchPortal>
          {compactToolbar && (
            <>
              <button
                type="button"
                onClick={(event) => openCreateDropdown(event, view === "browse" ? currentFolder : null)}
                disabled={view === "browse" && !!currentFolder && !currentFolder.access.capabilities.canCreate}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:opacity-40"
                title={currentFolder ? t("knowledgeTreeUi.createUnder", { title: currentFolder.title }) : t("note.contextMenu.create")}
                aria-label={currentFolder ? t("knowledgeTreeUi.createUnder", { title: currentFolder.title }) : t("note.contextMenu.create")}
                aria-haspopup="menu"
              >
                <Plus size={15} />
              </button>
              <button
                ref={mobileActionsButtonRef}
                type="button"
                onClick={() => setMobileActionsOpen((current) => !current)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                title={t("auditI18n.moreTreeActions")}
                aria-label={t("auditI18n.moreTreeActions")}
                aria-haspopup="menu"
                aria-expanded={mobileActionsOpen}
              >
                <MoreHorizontal size={15} />
              </button>
            </>
          )}
        </div>
        {variant === "desktop" && !compactToolbar && (
          <div className="contents">
          {view === "browse" && (
            <button
              type="button"
              onClick={() => void chooseSortMode()}
              className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-accent-primary hover:bg-app-hover"
              title={t("knowledgeTreeUi.sortTitle", { mode: sortLabel(sortMode) })}
              aria-label={t("knowledgeTreeUi.sortAria", { mode: sortLabel(sortMode) })}
            >
              <ArrowUpDown size={13} />
            </button>
          )}
          {view === "browse" && (
            <button
              type="button"
              onClick={() => setVisibleDepth((current) => current === "all" ? 1 : "all")}
              disabled={Boolean(query.trim()) || (!allExpanded && !hasExpandableContent)}
              className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-tx-tertiary"
              title={query.trim() ? t("knowledgeTreeUi.clearForToggle") : allExpanded ? t("knowledgeTreeUi.collapseAll") : t("knowledgeTreeUi.expandAll")}
              aria-label={allExpanded ? t("knowledgeTreeUi.collapseAll") : t("knowledgeTreeUi.expandAll")}
            >{allExpanded ? <ChevronsUp size={14} /> : <ChevronsDown size={14} />}</button>
          )}
          <button
            type="button"
            onClick={(event) => openCreateDropdown(event, view === "browse" ? currentFolder : null)}
            disabled={view === "browse" && !!currentFolder && !currentFolder.access.capabilities.canCreate}
            className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:opacity-40"
            title={currentFolder ? t("knowledgeTreeUi.createUnder", { title: currentFolder.title }) : t("note.contextMenu.create")}
            aria-label={currentFolder ? t("knowledgeTreeUi.createUnder", { title: currentFolder.title }) : t("note.contextMenu.create")}
            aria-haspopup="menu"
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
          ariaLabel={t("auditI18n.quickTreeActions")}
          items={[
            ...(view === "browse"
              ? (Object.keys(SORT_LABELS) as MobileKnowledgeTreeSortMode[]).map((mode, index) => ({
                value: `sort:${mode}`,
                label: sortLabel(mode),
                checked: sortMode === mode,
                sectionLabel: index === 0 ? t("noteList.sortBy") : undefined,
              }))
              : []),
            ...(variant === "desktop" && view === "browse"
              ? [
                {
                  value: "depth:1",
                  label: t("knowledgeTreeUi.onlyOne"),
                  checked: visibleDepth === 1,
                  disabled: Boolean(query.trim()),
                  separatorBefore: true,
                  sectionLabel: t("knowledgeTreeUi.depth"),
                },
                { value: "depth:2", label: t("knowledgeTreeUi.depthTwo"), checked: visibleDepth === 2, disabled: Boolean(query.trim()) },
                { value: "depth:3", label: t("knowledgeTreeUi.depthThree"), checked: visibleDepth === 3, disabled: Boolean(query.trim()) },
                { value: "depth:all", label: t("knowledgeTreeUi.allDepth"), checked: visibleDepth === "all", disabled: Boolean(query.trim()) },
                {
                  value: "toggle",
                  label: allExpanded ? t("knowledgeTreeUi.collapseAll") : t("knowledgeTreeUi.expandAll"),
                  disabled: Boolean(query.trim()) || (!allExpanded && !hasExpandableContent),
                  separatorBefore: true,
                },
              ]
              : []),
            ...(variant === "mobile"
              ? [
                {
                  value: "refresh",
                  label: t("auditI18n.refreshDirectory"),
                  separatorBefore: view === "browse",
                },
                { value: "multi-select", label: t("knowledgeTreeUi.multiSelect"), separatorBefore: true },
              ]
              : []),
          ]}
          onSelect={runMobileQuickAction}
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

      {view === "browse" && !query && (!controlsCollapsed || currentFolder) && (
        <div className="flex min-h-10 items-center gap-1 border-y border-app-border/60 px-2 py-1.5" data-mobile-knowledge-tree-breadcrumb="">
          {currentFolder ? (
            <button type="button" onClick={goBack} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tx-secondary hover:bg-app-hover" aria-label={t("auditI18n.goBack")}>
              <ArrowLeft size={17} />
            </button>
          ) : (
            <span className="h-8 w-2 shrink-0" />
          )}
          <div className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-xs text-tx-tertiary [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <button type="button" onClick={() => setParentId(null)} className={cn("rounded px-1.5 py-1", !currentFolder && "font-medium text-tx-primary")}>{t("knowledgeTreeUi.currentSpace")}</button>
            {breadcrumbs.map((breadcrumb) => (
              <React.Fragment key={breadcrumb.id}>
                <span className="px-0.5">/</span>
                <button
                  type="button"
                  onClick={() => setParentId(breadcrumb.id)}
                  className={cn("rounded px-1.5 py-1", breadcrumb.id === parentId && "font-medium text-tx-primary")}
                >
                  {breadcrumb.title}
                </button>
              </React.Fragment>
            ))}
          </div>
          {onRequestCloseContainer && currentFolder?.resourceType === "notebook" && (
            <button
              type="button"
              data-mobile-lite-filter-folder=""
              onClick={() => {
                actions.setSelectedNotebook(currentFolder.resourceId);
                actions.setSelectedKnowledgeTreeParent(currentFolder.id);
                actions.clearSelectedTags();
                actions.setSearchQuery("");
                actions.setViewMode("notebook");
                actions.setMobileView("list");
                onRequestCloseContainer();
              }}
              className="shrink-0 rounded-lg bg-accent-primary/10 px-2.5 py-1.5 text-xs font-medium text-accent-primary hover:bg-accent-primary/15"
            >
              {t("mobileLite.nav.notes")}
            </button>
          )}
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
        onClick={(event) => {
          const target = event.target as HTMLElement;
          if (!target.closest("[data-knowledge-tree-select-id]")) clearSelection();
        }}
      >
        {loading && nodes.length === 0 ? (
          <div className="flex justify-center py-16"><Loader2 size={22} className="animate-spin text-tx-tertiary" /></div>
        ) : error ? (
          <div role="status" className="flex flex-col items-center px-5 py-14 text-center">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-app-hover text-tx-tertiary">
              <CircleAlert size={18} aria-hidden="true" />
            </span>
            <p className="mt-2.5 text-sm font-medium text-tx-secondary">{t("auditI18n.contentUnavailable")}</p>
            <p className="mx-auto mt-1 max-w-[280px] text-xs leading-relaxed text-tx-tertiary">
              {t("auditI18n.connectionNotReady")}
            </p>
            <button
              type="button"
              onClick={() => void reload()}
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-accent-primary hover:bg-app-hover"
            >
              <RefreshCw size={13} aria-hidden="true" />
              {t("auditI18n.reload")}
            </button>
            <details className="mx-auto mt-2 max-w-[280px] text-left text-[10px] text-tx-tertiary">
              <summary className="cursor-pointer select-none text-center hover:text-tx-secondary">{t("auditI18n.showErrorDetails")}</summary>
              <p className="mt-1.5 break-words rounded-md bg-app-bg px-2 py-1.5 leading-relaxed">{error}</p>
            </details>
          </div>
        ) : query.trim() ? (
          searchResults.length > 0 ? (
            <section data-mobile-knowledge-tree-view="search">
              <div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-tx-tertiary">{t("knowledgeTreeUi.searchResults", { count: searchResults.length })}</div>
              {searchResults.map((node) => renderNode(node, true))}
            </section>
          ) : renderEmpty(t("knowledgeTreeUi.noMatches"), t("knowledgeTreeUi.searchHint"))
        ) : view === "recent" ? (
          recentNodes.length > 0 ? (
            <section data-mobile-knowledge-tree-view="recent">
              <div className="px-3 pb-1 pt-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-tx-tertiary">{t("auditI18n.recentlyUsed")}</div>
                  <div
                    className="grid grid-cols-2 rounded-md bg-app-hover/70 p-0.5"
                    role="radiogroup"
                    aria-label={t("auditI18n.recentSort")}
                    data-recent-mode-switch=""
                  >
                    {([
                      ["opened", t("knowledgeTreeUi.opened")],
                      ["edited", t("knowledgeTreeUi.edited")],
                    ] as const).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={recentMode === mode}
                        onClick={() => {
                          setRecentMode(mode);
                          saveMobileKnowledgeTreeRecentMode(mode);
                        }}
                        className={cn(
                          "rounded px-2 py-1 text-[10px] font-medium transition-colors",
                          recentMode === mode
                            ? "bg-app-bg text-tx-primary shadow-sm"
                            : "text-tx-tertiary hover:text-tx-secondary",
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="mt-1 text-[10px] text-tx-tertiary">
                  {recentMode === "opened"
                    ? t("knowledgeTreeUi.openedHint")
                    : t("knowledgeTreeUi.editedHint")}
                </div>
              </div>
              {recentNodes.map((node) => renderNode(node, true))}
            </section>
          ) : renderEmpty(t("knowledgeTreeUi.noRecent"), t("knowledgeTreeUi.recentHint"))
        ) : renderBrowseContent()}

        {sharedLoadError && (
          <div className="mx-2 mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-[10px] text-amber-600 dark:text-amber-400">
            <span className="min-w-0 flex-1 truncate" title={sharedLoadError}>{t("auditI18n.sharedLoadFailed")}</span>
            <button type="button" onClick={() => void reload()} className="shrink-0 underline underline-offset-2">{t("auditI18n.retry")}</button>
          </div>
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
        {passwordDialog && (
          <FolderPasswordDialog
            node={passwordDialog.node}
            mode={passwordDialog.mode}
            onClose={() => {
              setPasswordDialog(null);
              setPendingFolderOpenId(null);
            }}
            onUnlocked={(nodeId, unlockToken) => {
              setUnlockedFolderIds(rememberUnlockedFolder(nodeId, unlockToken));
              if (pendingFolderOpenId === nodeId) {
                setView("browse");
                setParentId(nodeId);
                setQuery("");
              }
            }}
            onChanged={(nodeId, isPasswordProtected) => {
              setUnlockedFolderIds(forgetUnlockedFolder(nodeId));
              if (isPasswordProtected && parentId === nodeId) {
                const changedNode = nodes.find((node) => node.id === nodeId);
                setParentId(changedNode?.parentId || null);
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
        {movingNode && (
          <MovePanel
            node={movingNode}
            nodes={visibleNodes.filter((node) => isFolderUnlocked(node, unlockedFolderIds))}
            sortMode={sortMode}
            onMoved={() => void reload()}
            onClose={() => setMovingNode(null)}
          />
        )}
        {batchMoving && (
          <KnowledgeTreeBatchMovePanel
            selectedNodes={selectedNodes}
            nodes={visibleNodes}
            targetNodes={visibleNodes.filter((node) => isFolderUnlocked(node, unlockedFolderIds))}
            sortMode={sortMode}
            onMoved={() => {
              clearSelection();
              emitTreeChanged("nodes-batch-moved");
            }}
            onClose={() => setBatchMoving(false)}
          />
        )}
      </div>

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
          setPendingFolderOpenId(null);
          setPasswordDialog({ node, mode: "manage" });
        }}
        isNodeUnlocked={(node) => isFolderUnlocked(node, unlockedFolderIds)}
        onUnlockNode={(node) => {
          setPendingFolderOpenId(null);
          setPasswordDialog({ node, mode: "unlock" });
        }}
        onPermissions={setPermissionsNode}
        onDelete={remove}
        onReload={reload}
        onNotePatched={patchNoteStatus}
      />
      <KnowledgeTreeCreateDropdown
        menu={createMenu}
        onClose={closeCreateDropdown}
        onCreate={(targetParentId, kind) => {
          const parent = targetParentId ? visibleNodes.find((node) => node.id === targetParentId) || null : null;
          if (targetParentId && !parent) return;
          startInlineCreate(parent, kind);
        }}
        onCreateFromTemplate={(targetParentId) => {
          setCreateMenu(null);
          setTemplatePicker({ parentId: targetParentId });
        }}
        onCreateEncrypted={(targetParentId) => {
          setCreateMenu(null);
          setEncryptedParent({ parentId: targetParentId });
        }}
        onImport={(targetParentId, kind) => { void importIntoTree(targetParentId, kind); }}
      />
      <NoteTemplatePickerDialog
        open={Boolean(templatePicker)}
        parentId={templatePicker?.parentId ?? null}
        onClose={() => setTemplatePicker(null)}
        onCreate={createFromTemplate}
        onCreatePlugin={createFromPluginTemplate}
      />
      {encryptedParent && (
        <EncryptedNoteCreateDialog
          parentId={encryptedParent.parentId}
          onClose={() => setEncryptedParent(null)}
        />
      )}
    </section>
  );
}
