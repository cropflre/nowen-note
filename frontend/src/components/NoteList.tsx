import { openAICollaboration } from "@/lib/aiCollaboration";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import React, { useEffect, useCallback, useLayoutEffect, useState, useRef, useMemo } from "react";
import { AnimatePresence } from "framer-motion";
import {
  Plus,
  Pin,
  Star,
  Clock,
  FileText,
  Trash2,
  Menu,
  SlidersHorizontal,
  FolderInput,
  ChevronRight,
  ChevronDown,
  Folder,
  X,
  Lock,
  CalendarDays,
  RefreshCw,
  Share2,
  GripVertical,
  ArrowUpDown,
  Sparkles,
  Tag as TagIcon,
  Loader2,
  FileUp,
  AlertTriangle,
  Pencil,
  Search,
  BrainCircuit,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import ContextMenu, { ContextMenuItem } from "@/components/ContextMenu";
import { KnowledgeTreePermissionsDialog, ShareModal } from "@/components/lazyDialogs";
import EncryptedNoteCreateDialog from "@/components/EncryptedNoteCreateDialog";
import NoteTemplatePickerDialog from "@/components/NoteTemplatePickerDialog";
import { useContextMenu } from "@/hooks/useContextMenu";
import MobileLiteWorkspaceSwitcher from "@/components/mobileLite/MobileLiteWorkspaceSwitcher";
import { useMobileLiteMode } from "@/hooks/useMobileLiteMode";
import { MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT } from "@/lib/mobileLiteMode";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import { useApp, useAppActions } from "@/store/AppContext";
import { useSidebarTextStyle } from "@/hooks/useSidebarTextStyle";
import { api, getCurrentWorkspace, getServerUrl, isAndroidInvalidServerUrl, isNativeCapacitor } from "@/lib/api";
import { useAppTimeZone } from "@/hooks/useAppTimeZone";
import { loadPinnedFirstPref, savePinnedFirstPref } from "@/lib/noteListGrouping";
import { NoteListItem } from "@/types";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { haptic } from "@/hooks/useCapacitor";
import CreateNoteMenu from "@/components/CreateNoteMenu";
import { toast } from "@/lib/toast";
import { confirm, prompt } from "@/components/ui/confirm";
import { requestSearchLocate } from "@/lib/searchLocate";
import { knowledgeTreeApi } from "@/lib/knowledgeTreeApi";
import { APP_PATH_CHANGED_EVENT } from "@/lib/appPathNavigation";
import { getCurrentExcelAppRoute, pushExcelAppPath } from "@/lib/excelDeepLink";
import { getCurrentSheetAppRoute, pushSheetAppPath } from "@/lib/sheetDeepLink";
import { pushNoteAppPath } from "@/lib/noteDeepLink";
import {
  requestKnowledgeTreeFolderOpen,
  saveThreeColumnFolderScopeMode,
  type ThreeColumnFolderScopeMode,
} from "@/lib/threeColumnFolderContents";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { isExcelCreationEnabled } from "@/lib/excelApi";
import { pluginApi } from "@/lib/pluginApi";
import { KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { getCurrentMindMapAppId, pushMindMapAppPath, subscribeMindMapAppPath } from "@/lib/mindMapDeepLink";
import type { ShareTarget } from "./noteList/types";
import { type SortBy, type SortDir, loadSortPref, saveSortPref } from "./noteList/preferences";
import { SortMenu } from "./noteList/SortMenu";
import { MoveNoteModal } from "./noteList/MoveNoteModal";
import { AiClassifyConfirmModal } from "./noteList/AiClassifyConfirmModal";
import { NotebookPickerModal } from "./noteList/NotebookPickerModal";
import { MiniCalendarFilter } from "./noteList/MiniCalendarFilter";
import { PullToRefresh } from "./noteList/PullToRefresh";
import { formatTime } from "./noteList/formatTime";
import { NoteCard } from "./noteList/NoteCard";
import { VirtualNoteList } from "./noteList/VirtualNoteList";
import { findNoteListViewport, rememberNoteListPosition } from "./noteList/listPosition";
import { useListFolderScope } from "./noteList/useListFolderScope";
import { useMobileListSearch } from "./noteList/useMobileListSearch";
import { MobileSearchFilterBar } from "./noteList/MobileSearchFilterBar";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { MobileSyncStatusRow } from "./noteList/MobileSyncStatusRow";
import { LegacyFavoritesNotice } from "./noteList/LegacyFavoritesNotice";
import { useNoteListQuery } from "./noteList/useNoteListQuery";
import { useNoteCalendarCounts } from "./noteList/useNoteCalendarCounts";
import { useNoteListOrder } from "./noteList/useNoteListOrder";
import { useNoteListLabels } from "./noteList/useNoteListLabels";
import { useNoteListRealtime } from "./noteList/useNoteListRealtime";
import { useListNoteCreation } from "./noteList/useListNoteCreation";
import { useBulkNoteAI } from "./noteList/useBulkNoteAI";
import { createNoteMenuItems } from "./noteList/createNoteMenuItems";
import { useNoteContextActions } from "./noteList/useNoteContextActions";
import { useNoteListDrag } from "./noteList/useNoteListDrag";

export { NoteCard, PullToRefresh, SortMenu, VirtualNoteList };


export default function NoteList({ directorySearchActive = false }: { directorySearchActive?: boolean } = {}) {
  useAppTimeZone();
  const { state } = useApp(
    "activeNote", "folderTreeRefreshToken", "isLoading", "noteListCollapsed", "noteLoadingState",
    "notebooks", "notes", "notesRefreshToken", "searchQuery", "selectedKnowledgeTreeParentId",
    "selectedNotebookId", "selectedTagIds", "tags", "viewMode",
  );
  const actions = useAppActions();
  const aiAvailable = useAIConnectionAvailable();
  const [sidebarTextStyle] = useSidebarTextStyle();
  const {
    selectedKnowledgeTreeParentId,
    currentFolderOnly,
    unlockedFolderIds,
    folderPasswordSessionRevision,
    visibleFolderTreeNodesRef,
    threeColumnFolderContents,
    visibleFolderTreeNodes,
    directNotebookScope,
    folderTreeNodes,
    layoutMode,
    showThreeColumnFolderContents,
    folderScopeMode,
    setFolderScopeMode,
    hasVisibleChildFolders,
    visibleChildFolders,
  } = useListFolderScope(state);
  const [activeMindMapId, setActiveMindMapId] = useState<string | null>(() => getCurrentMindMapAppId());
  useEffect(() => subscribeMindMapAppPath(() => setActiveMindMapId(getCurrentMindMapAppId())), []);

  const { loadNote, cancelNoteLoad } = useNoteLoader();
  const { menu, menuRef, openMenu, closeMenu } = useContextMenu();
  const [contextShareNote, setContextShareNote] = useState<ShareTarget | null>(null);

  const [contextExcelEnabled, setContextExcelEnabled] = useState(true);

  useEffect(() => {
    if (!menu.isOpen) return;
    let cancelled = false;
    void isExcelCreationEnabled().then((enabled) => { if (!cancelled) setContextExcelEnabled(enabled); });
    return () => { cancelled = true; };
  }, [menu.isOpen]);

  // 三个入口复用目录树的新建菜单，各自的锚点保证菜单位置正确。
  const [createMenuOpen, setCreateNoteMenuOpen] = useState(false);
  const [createMenuSource, setCreateNoteMenuSource] = useState<"desktop" | "mobile" | "fab" | null>(null);
  const createMenuAnchorDesktopRef = useRef<HTMLButtonElement>(null);
  const createMenuAnchorMobileRef = useRef<HTMLButtonElement>(null);
  const createMenuAnchorFabRef = useRef<HTMLButtonElement>(null);

  const [dateFilter, setDateFilter] = useState<string | null>(null); // YYYY-MM-DD

  const [pendingRevealNoteId, setPendingRevealNoteId] = useState<string | null>(null);
  const explicitRevealNoteIdRef = useRef<string | null>(null);
  const [showCalendar, setShowCalendar] = useState(false);

  // 排序偏好（持久化到 localStorage，不入 store；用户在不同设备/浏览器下可独立设置）
  const [sortPref, setSortPref] = useState<{ by: SortBy; dir: SortDir }>(() => loadSortPref());
  // 「所有笔记」全库视图默认按修改时间倒序，避免上千篇笔记走无意义的全局手动排序；具体目录内仍保留手动排序。
  const effectiveSortPref = useMemo<{ by: SortBy; dir: SortDir }>(
    () => (state.viewMode === "all" && sortPref.by === "manual" ? { by: "updatedAt", dir: "desc" } : sortPref),
    [sortPref, state.viewMode],
  );
  const [pinnedFirst, setPinnedFirst] = useState<boolean>(() => loadPinnedFirstPref());
  const [pinnedSectionExpanded, setPinnedSectionExpanded] = useState<boolean>(false);
  const [routedTableNoteId, setRoutedTableNoteId] = useState<string | null>(() => {
    const excel = getCurrentExcelAppRoute();
    if (excel.matched && excel.excelId) return excel.excelId;
    const sheet = getCurrentSheetAppRoute();
    if (sheet.matched && sheet.sheetId) return sheet.sheetId;
    return null;
  });
  useEffect(() => {
    const syncRoutedTable = () => {
      const excel = getCurrentExcelAppRoute();
      if (excel.matched && excel.excelId) {
        setRoutedTableNoteId(excel.excelId);
        return;
      }
      const sheet = getCurrentSheetAppRoute();
      if (sheet.matched && sheet.sheetId) {
        setRoutedTableNoteId(sheet.sheetId);
        return;
      }
      setRoutedTableNoteId(null);
    };
    window.addEventListener("popstate", syncRoutedTable);
    window.addEventListener(APP_PATH_CHANGED_EVENT, syncRoutedTable);
    return () => {
      window.removeEventListener("popstate", syncRoutedTable);
      window.removeEventListener(APP_PATH_CHANGED_EVENT, syncRoutedTable);
    };
  }, []);
  const activeListItemId = routedTableNoteId || state.noteLoadingState.pendingNoteId || state.activeNote?.id;
  const userPrefs = useUserPreferences();
  const showNoteTime = userPrefs.prefs.showNoteListUpdatedTime;
  const showDividers = userPrefs.prefs.showNoteListDividers;
  const titleOnly = userPrefs.prefs.noteListTitleOnly;
  const [showSortMenu, setShowSortMenu] = useState(false);
  const sortBtnRef = useRef<HTMLButtonElement | null>(null);
  const { active: mobileLiteActive } = useMobileLiteMode();
  // 包住普通列表（Radix ScrollArea）与虚拟列表的外层；真正的滚动容器用 findNoteListViewport 查找。
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const {
    isMobileInlineSearchActive,
    liteSearchInputRef,
    liteSearchText,
    setLiteSearchText,
    closeLiteSearch,
    openMobileInlineSearch,
    searchFilters,
    changeSearchFilters,
  } = useMobileListSearch({ mobileLiteActive, state, actions, scrollAreaRef });

  const [touchReorderMode, setTouchReorderMode] = useState(false);

  // 外部文件拖拽状态：用于渲染列表上的拖拽接收 overlay。
  // 与内部排序拖拽（dragNoteId / dragOverNoteId）互斥，允许同时存在但不同时激活。
  const [isFileDragging, setIsFileDragging] = useState(false);
  // dragenter / dragleave 在子元素边界会重复触发。计数器（1 入 / -1 出）才能准确
  // 给出“是否还在区域内”。不走 React state 是为了避免拖拽期间频繁重渲染。
  const fileDragDepthRef = useRef(0);
  // 多选：Ctrl/Cmd+Click 切换、Shift+Click 范围；为空即未进入多选
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);

  const noteCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // 给 WebSocket 列表更新监听使用，避免每次 state.notes 变化都重订阅事件。
  const notesRef = useRef<NoteListItem[]>([]);
  useEffect(() => { notesRef.current = state.notes; }, [state.notes]);
  const { t } = useTranslation();
  const currentServerUrl = getServerUrl();
  const showAndroidLocalhostHint =
    isNativeCapacitor() && !!currentServerUrl && isAndroidInvalidServerUrl(currentServerUrl);

  const {
    workspaceId,
    notesQueryKey,
    loadedNotesQueryKey,
    restoredScrollTop,
    fetchNotes,
    pageCursor,
    sharedNoteIds,
    handlePullRefresh,
    pageStatus,
    loadMore,
    notesLoadError,
    handleReloginOrChangeServer,
  } = useNoteListQuery({
    contextShareNote,
    state,
    dateFilter,
    effectiveSortPref,
    pinnedFirst,
    selectedKnowledgeTreeParentId,
    currentFolderOnly,
    unlockedFolderIds,
    folderPasswordSessionRevision,
    actions,
    notesRef,
    visibleFolderTreeNodesRef,
    searchFilters,
    t,
  });

  const dateCounts = useNoteCalendarCounts({
    showCalendar,
    state,
    effectiveSortPref,
    selectedKnowledgeTreeParentId,
    currentFolderOnly,
    unlockedFolderIds,
    folderPasswordSessionRevision,
  });

  const {
    sortedNotes,
    pinnedPartition,
    mainListNotes,
    showAllNotesTimeGroups,
    timeBucketLabels,
    groupedMainListNotes,
  } = useNoteListOrder({
    state,
    effectiveSortPref,
    pinnedFirst,
    touchReorderMode,
    dateFilter,
    t,
    setPinnedSectionExpanded,
  });
  // 非虚拟列表（≤100 条，与下方渲染分支阈值一致）的布局签名：只在插入 / 删除 / 重排时变化，
  // 驱动卡片布局动画；虚拟列表不计算，避免大列表每次渲染拼接长字符串。
  // 删除的卡片先原地淡出，退出完成时 tick +1：与 AnimatePresence 移除节点在同一次提交里，
  // 其余卡片先测量旧位置再弹簧合拢（先淡出、再合拢），而不是淡出后瞬跳。
  const [listExitSettleTick, setListExitSettleTick] = useState(0);
  const noteOrderSignature = useMemo(
    () => (sortedNotes.length > 100 ? "" : `${sortedNotes.map((note) => note.id).join("|")}#${listExitSettleTick}`),
    [sortedNotes, listExitSettleTick],
  );

  const {
    notebookPaths,
    hasActiveFilters,
    displayedDirectNoteCount,
    displayedTotalNoteCount,
    visibleMindmaps,
    resolveNoteParentLabel,
    showNotebookLabel,
    notebookLabels,
    noteParentMetaMap,
  } = useNoteListLabels({
    dateFilter,
    state,
    currentFolderOnly,
    threeColumnFolderContents,
    visibleFolderTreeNodes,
    sortedNotes,
    directorySearchActive,
    t,
    selectedKnowledgeTreeParentId,
    searchFilters,
  });

  useNoteListRealtime({ actions, notesRef });

  // viewMode 切换时自动收起日历并清除筛选
  useEffect(() => {
    setDateFilter(null);
    setShowCalendar(false);
  }, [state.viewMode, workspaceId]);

  // 切 viewMode / notebook / 搜索 / 日期 时清空多选
  useEffect(() => {
    setSelectedIds(new Set());
    setLastClickedId(null);
  }, [state.viewMode, state.selectedNotebookId, state.searchQuery, state.selectedTagIds, dateFilter]);

  // 普通列表与虚拟列表共用 notesQueryKey 作为滚动 scope；同 scope 数据刷新不改变滚动位置。
  // 首次挂载时停在上次离开的位置，之后切换 scope 一律回到顶部。
  const restoredScrollTopRef = useRef(restoredScrollTop);
  const scrollScopeRef = useRef(notesQueryKey);
  useLayoutEffect(() => {
    const top = scrollScopeRef.current === notesQueryKey ? restoredScrollTopRef.current : 0;
    scrollScopeRef.current = notesQueryKey;
    const viewport = findNoteListViewport(scrollAreaRef.current);
    if (viewport) viewport.scrollTop = top;
  }, [notesQueryKey]);

  // 手机上打开笔记会卸载整个列表，离开时记下位置。本目录搜索只剩子集、或列表还没加载完时不记。
  const openedFromListRef = useRef(false);
  const rememberPositionRef = useRef<() => void>(() => undefined);
  rememberPositionRef.current = () => {
    const viewport = findNoteListViewport(scrollAreaRef.current);
    const settled = loadedNotesQueryKey === notesQueryKey && !directorySearchActive;
    rememberNoteListPosition(viewport && settled ? {
      queryKey: notesQueryKey,
      scrollTop: viewport.scrollTop,
      activeNoteId: state.activeNote?.id,
      noteIds: openedFromListRef.current ? state.notes.map((note) => note.id) : [],
    } : null);
  };
  useLayoutEffect(() => () => rememberPositionRef.current(), []);

  useEffect(() => {
    if (!directNotebookScope) {
      if (!explicitRevealNoteIdRef.current) setPendingRevealNoteId(null);
      return;
    }
    setPendingRevealNoteId(explicitRevealNoteIdRef.current || state.activeNote?.id || null);
  }, [directNotebookScope, state.activeNote?.id]);

  useEffect(() => {
    const reveal = (event: Event) => {
      const noteId = (event as CustomEvent<{ noteId?: string }>).detail?.noteId;
      if (!noteId) return;
      explicitRevealNoteIdRef.current = noteId;
      setDateFilter(null);
      setPendingRevealNoteId(noteId);
    };
    window.addEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, reveal);
    return () => window.removeEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, reveal);
  }, []);

  const finishNoteReveal = useCallback((noteId: string) => {
    if (explicitRevealNoteIdRef.current === noteId) {
      explicitRevealNoteIdRef.current = null;
    }
    setPendingRevealNoteId((current) => current === noteId ? null : current);
  }, []);
  const readyRevealNoteId = directNotebookScope && loadedNotesQueryKey === notesQueryKey && !state.isLoading
    ? pendingRevealNoteId
    : null;
  useEffect(() => {
    if (!readyRevealNoteId || sortedNotes.length > 100) return;
    const card = noteCardRefs.current.get(readyRevealNoteId);
    if (!card || !sortedNotes.some((note) => note.id === readyRevealNoteId)) return;
    card.scrollIntoView({ block: "nearest", inline: "nearest" });
    finishNoteReveal(readyRevealNoteId);
  }, [finishNoteReveal, readyRevealNoteId, sortedNotes]);

  // 全局 ESC 清空多选（多选状态下）
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedIds(new Set());
        setLastClickedId(null);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedIds.size]);

  const handleSelectNote = async (noteId: string, e?: React.MouseEvent) => {
    if (touchReorderMode && e) return;
    const isCtrl = !!e && (e.ctrlKey || e.metaKey);
    const isShift = !!e && e.shiftKey;

    // Ctrl/Cmd 点击：切换此项在多选集合中的状态，不打开笔记
    if (isCtrl) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(noteId)) next.delete(noteId);
        else next.add(noteId);
        return next;
      });
      setLastClickedId(noteId);
      return;
    }

    // Shift 点击：以 lastClickedId → noteId 的可见范围全部选中
    if (isShift && lastClickedId && lastClickedId !== noteId) {
      const ids = sortedNotes.map((n) => n.id);
      const a = ids.indexOf(lastClickedId);
      const b = ids.indexOf(noteId);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) next.add(ids[i]);
          return next;
        });
        setLastClickedId(noteId);
        return;
      }
    }

    // 普通点击：如果当前在多选状态，仅清空多选而不打开笔记（避免误触打开被选的 50 条之一）
    if (selectedIds.size > 0) {
      setSelectedIds(new Set());
      setLastClickedId(noteId);
      // 若用户点击的是已选中的唯一一项以外的项目，继续打开
      // 这里选择"先退出多选、再正常打开"：更直观
    }

    openedFromListRef.current = true;
    const activeSearchQuery = state.viewMode === "search" ? state.searchQuery.trim() : "";
    if (activeSearchQuery) {
      requestSearchLocate(noteId, activeSearchQuery);
    }

    const pending = sortedNotes.find((note) => note.id === noteId);
    if (pending?.noteType === "sheet" || pending?.noteType === "excel") {
      haptic.selection();
      setLastClickedId(noteId);
      try { window.dispatchEvent(new CustomEvent("nowen:before-note-switch")); } catch { /* ignore */ }
      if (pending.noteType === "excel") pushExcelAppPath(noteId);
      else pushSheetAppPath(noteId);
      return;
    }

    // 如果点击的是当前已激活的笔记，跳过重复加载；但若当前路由停留在表格/Excel，需要切回该笔记路由
    if (state.activeNote?.id === noteId) {
      if (getCurrentExcelAppRoute().matched || getCurrentSheetAppRoute().matched) {
        pushNoteAppPath(noteId);
      }
      if (state.noteLoadingState.pendingNoteId && state.noteLoadingState.pendingNoteId !== noteId) {
        cancelNoteLoad();
      }
      if (userPrefs.prefs.enableNoteTabs) {
        actions.openNoteTab({
          id: state.activeNote.id,
          title: state.activeNote.title,
          notebookId: state.activeNote.notebookId,
          workspaceId: state.activeNote.workspaceId,
          contentFormat: state.activeNote.contentFormat,
          isLocked: state.activeNote.isLocked,
          isTrashed: state.activeNote.isTrashed,
          updatedAt: state.activeNote.updatedAt,
        });
      }
      actions.setMobileView("editor");
      return;
    }

    haptic.selection();
    setLastClickedId(noteId);
    try { window.dispatchEvent(new CustomEvent("nowen:before-note-switch")); } catch { /* ignore */ }

    // 移动端立即进入编辑器，但视觉 Loading 延迟 150ms；快请求不会闪烁。
    actions.setMobileView("editor");

    await loadNote({
      noteId,
      summary: {
        title: pending?.title || t("common.untitledNote"),
        notebookId: pending?.notebookId || "",
        contentFormat: pending?.contentFormat,
      },
      request: () => api.getNote(noteId),
      onSuccess: (note) => {
        if (activeSearchQuery) {
          requestSearchLocate(note.id, activeSearchQuery);
        }
        if (note.noteType === "sheet") {
          pushSheetAppPath(note.id);
          return;
        }
        if (note.noteType === "excel") {
          pushExcelAppPath(note.id);
          return;
        }
        actions.setActiveNote(note);
        if (userPrefs.prefs.enableNoteTabs) {
          actions.openNoteTab({
            id: note.id,
            title: note.title,
            notebookId: note.notebookId,
            workspaceId: note.workspaceId,
            contentFormat: note.contentFormat,
            isLocked: note.isLocked,
            isTrashed: note.isTrashed,
            colorMark: note.colorMark,
            updatedAt: note.updatedAt,
          });
        }
      },
    });
  };

  const {
    handleCreateNote,
    creating,
    pickerOpen,
    closePicker,
    pickNotebook,
  } = useListNoteCreation({ state, actions, t, selectedKnowledgeTreeParentId });

  const {
    bulkAiGenerateTags,
    bulkAiRunning,
    bulkAiClassify,
    classifyScanning,
    pendingClassify,
    setPendingClassify,
    confirmClassifyPlan,
  } = useBulkNoteAI({ aiAvailable, selectedIds, state, t, actions });

  const getMenuItems = createNoteMenuItems({ state, menu, selectedIds, t, contextExcelEnabled });

  const {
    setMoveModal,
    handleMenuAction,
    contextTemplateParent,
    setContextTemplateParent,
    contextEncryptedParent,
    setContextEncryptedParent,
    contextPermissionsNode,
    setContextPermissionsNode,
    moveModal,
    handleMoveNote,
  } = useNoteContextActions({
    folderTreeNodes,
    t,
    actions,
    handleSelectNote,
    state,
    menu,
    closeMenu,
    setContextShareNote,
    userPrefs,
    selectedIds,
    setSelectedIds,
    setLastClickedId,
    fetchNotes,
  });

  const {
    showTouchReorderAction,
    handleToggleTouchReorderMode,
    showTouchDragHandle,
    exitTouchReorderMode,
    hasExternalFiles,
    handleListDragOver,
    handleListDrop,
    useHtmlNoteDragging,
    handleDragStart,
    handleDragOver,
    handleDragEnd,
    handleDrop,
    dragOverNoteId,
    touchDropZone,
    dragNoteId,
    handleDragHandleTouchStart,
    handleDragHandleTouchMove,
    handleDragHandleTouchEnd,
    handleDragHandleTouchCancel,
    noteDragHint,
  } = useNoteListDrag({
    state,
    sortPref,
    touchReorderMode,
    setTouchReorderMode,
    setSortPref,
    setSelectedIds,
    t,
    selectedKnowledgeTreeParentId,
    actions,
    sortedNotes,
    fetchNotes,
    noteCardRefs,
  });

  const viewTitles: Record<string, string> = {
    all: t('noteList.allNotes'),
    notebook: (mobileLiteActive && state.selectedNotebookId && notebookPaths.get(state.selectedNotebookId)?.path)
      || state.notebooks.find((n) => n.id === state.selectedNotebookId)?.name || t('noteList.notebook'),
    favorites: t('noteList.favorite'),
    trash: t('sidebar.trash'),
    search: t('noteList.search', { query: state.searchQuery }),
    // TAG-FILTER-MULTI-01: 多标签标题
    tag: state.selectedTagIds.length === 0
      ? t('noteList.tag')
      : state.selectedTagIds.length === 1
        ? `# ${state.tags.find((tg) => tg.id === state.selectedTagIds[0])?.name || t('noteList.tag')}`
        : state.selectedTagIds.map((id) => `#${state.tags.find((tg) => tg.id === id)?.name || "?"}`).join(" + "),
  };

  return (
    <div className="w-full min-w-0 h-full bg-app-surface border-r border-app-border flex flex-col transition-colors relative">
      {/* Mobile Header */}
      {mobileLiteActive || isMobileInlineSearchActive ? (
        <header
          data-mobile-lite-list-header=""
          className="flex items-center justify-between gap-2 px-3 py-2 border-b border-app-border bg-app-surface md:hidden relative z-40 shrink-0"
          style={{ paddingTop: "calc(var(--safe-area-top) + 4px)" }}
        >
          {isMobileInlineSearchActive ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-app-border bg-app-bg px-3 min-h-[44px] focus-within:border-accent-primary">
                <Search size={16} className="shrink-0 text-tx-tertiary" aria-hidden="true" />
                <input
                  ref={liteSearchInputRef}
                  data-mobile-lite-search-input=""
                  type="search"
                  inputMode="search"
                  autoComplete="off"
                  value={liteSearchText}
                  onChange={(e) => setLiteSearchText(e.target.value)}
                  onFocus={() => {
                    window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: true } }));
                  }}
                  onBlur={() => {
                    window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: false } }));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      closeLiteSearch();
                    }
                  }}
                  placeholder={t("mobileLite.header.searchPlaceholder")}
                  aria-label={t("mobileLite.header.searchPlaceholder")}
                  className="min-w-0 flex-1 bg-transparent text-sm text-tx-primary outline-none placeholder:text-tx-tertiary"
                />
                {liteSearchText && (
                  <button
                    type="button"
                    onClick={() => {
                      setLiteSearchText("");
                      actions.setSearchQuery("");
                      liteSearchInputRef.current?.focus();
                    }}
                    aria-label={t("mobileLite.header.clearSearch")}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tx-tertiary active:bg-app-hover"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
              <button
                type="button"
                data-mobile-lite-search-cancel=""
                onClick={closeLiteSearch}
                className="min-h-[44px] shrink-0 rounded-xl px-2.5 text-sm font-medium text-accent-primary active:bg-app-hover"
              >
                {t("mobileLite.header.cancelSearch")}
              </button>
            </div>
          ) : (
            <>
              <MobileLiteWorkspaceSwitcher viewTitle={viewTitles[state.viewMode] || t("noteList.allNotes")} />
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  data-mobile-lite-favorites-toggle=""
                  onClick={() => {
                    actions.setSelectedNotebook(null);
                    actions.clearSelectedTags();
                    actions.setViewMode(state.viewMode === "favorites" ? "all" : "favorites");
                  }}
                  aria-label={t("mobileLite.header.favoritesToggle")}
                  aria-pressed={state.viewMode === "favorites"}
                  className={cn(
                    "flex h-11 w-11 items-center justify-center rounded-xl transition-colors",
                    state.viewMode === "favorites"
                      ? "bg-amber-500/12 text-amber-500"
                      : "text-tx-secondary active:bg-app-hover",
                  )}
                >
                  <Star size={19} className={state.viewMode === "favorites" ? "fill-current" : undefined} />
                </button>
                <button
                  type="button"
                  onClick={(e) => { sortBtnRef.current = e.currentTarget; setShowSortMenu((v) => !v); }}
                  aria-expanded={showSortMenu}
                  aria-haspopup="menu"
                  aria-label={t("noteList.sortBy")}
                  className={cn(
                    "flex h-11 w-11 items-center justify-center rounded-xl transition-colors",
                    sortPref.by !== "manual"
                      ? "bg-accent-primary/10 text-accent-primary"
                      : "text-tx-secondary active:bg-app-hover",
                  )}
                >
                  <ArrowUpDown size={19} />
                </button>
              </div>
            </>
          )}
        </header>
      ) : (
      <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-app-border md:hidden relative z-40" style={{ paddingTop: 'calc(var(--safe-area-top) + 4px)' }}>
        <button
          onClick={() => actions.setMobileSidebar(true)}
          aria-label={t("common.expand")}
          className="shrink-0 p-2 -ml-2 rounded-lg text-tx-secondary hover:bg-app-hover active:bg-app-active"
        >
          <Menu size={24} />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-center text-sm font-semibold text-tx-primary">{viewTitles[state.viewMode]}</h2>
        <div className="flex shrink-0 items-center gap-1 relative">
          <button
            type="button"
            data-mobile-list-search-trigger=""
            onClick={openMobileInlineSearch}
            aria-label={t("mobileLite.nav.search")}
            title={t("mobileLite.nav.search")}
            className={cn(
              "p-1.5 rounded-md transition-colors",
              state.viewMode === "search"
                ? "text-accent-primary bg-accent-primary/10"
                : "text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary",
            )}
          >
            <Search size={18} />
          </button>
          {aiAvailable && <button onClick={openAICollaboration} aria-label={t("aiCollaboration.entry")} title={t("aiCollaboration.entry")} className="shrink-0 rounded-lg p-2 text-accent-primary hover:bg-app-hover"><Sparkles size={18} /></button>}
          {/* 移动端排序按钮（搜索/回收站不显示） */}
          {state.viewMode !== "search" && (
            <button
              onClick={(e) => { sortBtnRef.current = e.currentTarget; setShowSortMenu((v) => !v); }}
              aria-expanded={showSortMenu}
              aria-haspopup="menu"
              className={cn(
                "p-1.5 rounded-md transition-colors relative",
                sortPref.by !== "manual"
                  ? "text-accent-primary bg-accent-primary/10"
                  : "text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary"
              )}
              title={t("noteList.sortBy")}
            >
              <ArrowUpDown size={18} />
            </button>
          )}
          {/* 移动端日历筛选按钮 */}
          {state.viewMode !== "search" && (
            <button
              onClick={() => setShowCalendar(!showCalendar)}
              title={t("noteList.calendarTitle")}
              aria-label={t("noteList.calendarTitle")}
              className={cn(
                "p-1.5 rounded-md transition-colors relative",
                showCalendar || dateFilter
                  ? "text-accent-primary bg-accent-primary/10"
                  : "text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary"
              )}
            >
              <CalendarDays size={18} />
              {dateFilter && (
                <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-accent-primary" />
              )}
            </button>
          )}
            <button
              ref={createMenuAnchorDesktopRef}
              type="button"
              className="h-8 px-2 flex items-center gap-1 rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary transition-colors"
              title={t("note.contextMenu.create")}
              aria-label={t("note.contextMenu.create")}
              aria-haspopup="menu"
              aria-expanded={createMenuOpen && createMenuSource === "desktop"}
              onClick={() => {
                setCreateNoteMenuSource("desktop");
                setCreateNoteMenuOpen((v) => !v);
              }}
            >
              <Plus size={18} />
            </button>

        </div>
      </header>
      )}
      <MobileSyncStatusRow />

      {/* Desktop Header */}
      <div
        className="hidden md:flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 py-2 border-b border-app-border relative z-40"
        data-note-list-desktop-header
        data-desktop-drag-region=""
        data-note-workspace-layout={layoutMode}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <FileText size={16} className="shrink-0 text-accent-primary" />
          <h2 className="min-w-0 truncate text-sm font-medium text-tx-primary" title={viewTitles[state.viewMode]}>{viewTitles[state.viewMode]}</h2>
        </div>
        <div className="flex shrink-0 items-center gap-1 relative">
          {/* 列表选项保持可辨认；排序本身不代表筛选已开启。 */}
          {state.viewMode !== "search" && (
            <button
              type="button"
              onClick={(e) => { sortBtnRef.current = e.currentTarget; setShowSortMenu((v) => !v); }}
              aria-expanded={showSortMenu}
              aria-haspopup="menu"
              className={cn(
                "h-7 px-2 inline-flex shrink-0 items-center gap-1 rounded-md text-xs transition-colors relative",
                showSortMenu || hasActiveFilters
                  ? "text-accent-primary bg-accent-primary/10"
                  : "text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary"
              )}
              title={t("noteList.listOptions")}
              aria-label={t("noteList.listOptions")}
            >
              <SlidersHorizontal size={14} className="shrink-0" />
              <span>{t("noteList.listOptions")}</span>
              <ChevronDown size={12} className="shrink-0" />
            </button>
          )}
            <button
              ref={createMenuAnchorMobileRef}
              type="button"
              className="h-7 px-1.5 flex items-center gap-0.5 rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary transition-colors"
              title={t("note.contextMenu.create")}
              aria-label={t("note.contextMenu.create")}
              aria-haspopup="menu"
              aria-expanded={createMenuOpen && createMenuSource === "mobile"}
              onClick={() => {
                setCreateNoteMenuSource("mobile");
                setCreateNoteMenuOpen((v) => !v);
              }}
            >
              <Plus size={15} />
            </button>

        </div>
      </div>

      {showSortMenu && (
        <SortMenu value={effectiveSortPref} anchorRef={sortBtnRef}
          onChange={(next) => { setSortPref(next); saveSortPref(next); }}
          onClose={() => setShowSortMenu(false)}
          showNoteTime={showNoteTime}
          onToggleShowTime={() => userPrefs.setPref("showNoteListUpdatedTime", !showNoteTime)}
          showDividers={showDividers}
          onToggleDividers={() => userPrefs.setPref("showNoteListDividers", !showDividers)}
          titleOnly={titleOnly}
          onToggleTitleOnly={() => userPrefs.setPref("noteListTitleOnly", !titleOnly)}
          pinnedFirst={pinnedFirst}
          onTogglePinnedFirst={() => {
            setPinnedFirst((prev) => {
              const next = !prev;
              savePinnedFirstPref(next);
              return next;
            });
          }}
          allowManualSort={state.viewMode !== "all"}
          onToggleCalendar={() => setShowCalendar((v) => !v)}
          touchReorderMode={touchReorderMode}
          onToggleTouchReorderMode={showTouchReorderAction ? handleToggleTouchReorderMode : undefined}
        />
      )}

      {dateFilter && state.viewMode !== "search" && (
        <div className="flex items-center gap-1.5 px-3 py-1 border-b border-app-border/50 text-xs text-accent-primary">
          <CalendarDays size={12} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{t("noteList.activeDateFilter", { date: dateFilter })}</span>
          <button type="button" onClick={() => setDateFilter(null)} title={t("noteList.clearFilter")} aria-label={t("noteList.clearFilter")} className="p-1 rounded hover:bg-app-hover"><X size={12} /></button>
        </div>
      )}

      {/* 日历筛选面板 */}
      {showCalendar && state.viewMode !== "search" && (
        <div className="border-b border-app-border bg-app-surface max-md:animate-in max-md:slide-in-from-top max-md:duration-200">
          <MiniCalendarFilter
            selectedDate={dateFilter}
            onSelect={(d) => setDateFilter(d)}
            onClear={() => setDateFilter(null)}
            dateCounts={dateCounts}
          />
        </div>
      )}

      {showTouchDragHandle && (
        <div
          data-note-list-reorder-banner=""
          className="flex shrink-0 items-center justify-between gap-2 border-b border-accent-primary/25 bg-accent-primary/10 px-3 py-1.5"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-accent-primary">
            <GripVertical size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{t("noteList.reorderModeHint")}</span>
          </span>
          <button
            type="button"
            data-note-list-reorder-done=""
            onClick={exitTouchReorderMode}
            className="shrink-0 rounded-md bg-accent-primary px-2.5 py-1 text-xs font-medium text-white transition-opacity active:opacity-80"
          >
            {t("noteList.reorderDone")}
          </button>
        </div>
      )}

      {isMobileInlineSearchActive && (
        <MobileSearchFilterBar
          filters={searchFilters}
          onChange={changeSearchFilters}
          tags={state.tags}
          folderAvailable={selectedKnowledgeTreeParentId !== undefined || !!state.selectedNotebookId}
        />
      )}

      {state.viewMode === "favorites" && (
        <LegacyFavoritesNotice
          scope={`${getOfflineQueueStorageKey()}|${workspaceId}`}
          refreshToken={state.notesRefreshToken}
          onAdded={actions.refreshNotes}
        />
      )}

      {/* TAG-FILTER-MULTI-01: 已选标签 chip 区域 */}
      {state.selectedTagIds.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 py-1.5 border-b border-app-border/50">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {state.selectedTagIds.map((tagId) => {
              const tag = state.tags.find((t) => t.id === tagId);
              if (!tag) return null;
              return (
                <span
                  key={tag.id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-accent-primary/10 text-accent-primary shrink-0 max-w-[120px]"
                  title={tag.name}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: tag.color }}
                  />
                  <span className="truncate">{tag.name}</span>
                  <button
                    type="button"
                    aria-label={t("noteList.removeTagFilter", { name: tag.name })}
                    onClick={() => {
                      actions.toggleSelectedTag(tag.id);
                      // 如果移除后没有标签了，回到之前的视图（笔记本 or 全部）
                      if (state.selectedTagIds.length <= 1) {
                        if (state.selectedNotebookId) {
                          actions.setViewMode("notebook");
                        } else {
                          actions.setViewMode("all");
                        }
                      }
                    }}
                    className="ml-0.5 hover:text-accent-primary/70 transition-colors shrink-0"
                  >
                    <X size={10} />
                  </button>
                </span>
              );
            })}
          </div>
          {state.selectedTagIds.length > 1 && (
            <button
              onClick={() => {
                actions.clearSelectedTags();
                // RV1 修复：清空标签不改变 viewMode 上下文
                // 回到笔记本视图或全部笔记，不误伤笔记本筛选
                if (state.selectedNotebookId) {
                  actions.setViewMode("notebook");
                } else {
                  actions.setViewMode("all");
                }
              }}
              className="text-[10px] text-tx-tertiary hover:text-accent-primary transition-colors shrink-0"
            >
              {t('noteList.clearFilter') || "清空"}
            </button>
          )}
        </div>
      )}

      {/* 三栏布局：明确区分当前层级和递归范围，避免左侧总数与中栏结果产生“文件丢失”错觉。 */}
      {showThreeColumnFolderContents ? (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-app-border/50 px-3 py-1.5">
          <span className="min-w-0 text-xs text-tx-secondary" role="status">
            {hasActiveFilters
              ? t("noteList.matchCount", { count: sortedNotes.length })
              : currentFolderOnly
              ? t("noteList.currentFolderCount", {
                  direct: displayedDirectNoteCount,
                  total: displayedTotalNoteCount,
                  defaultValue: "本层 {{direct}} 篇 · 共 {{total}} 篇",
                })
              : t("noteList.recursiveFolderCount", {
                  total: displayedTotalNoteCount,
                  defaultValue: "共 {{total}} 篇",
                })}
          </span>
          <div
            className="flex shrink-0 items-center rounded-md bg-app-hover p-0.5"
            role="group"
            aria-label={t("noteList.folderScope", { defaultValue: "文件夹展示范围" })}
          >
            {(["current", "recursive"] as const).map((mode) => {
              const active = folderScopeMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    const nextMode: ThreeColumnFolderScopeMode = mode;
                    setFolderScopeMode(nextMode);
                    saveThreeColumnFolderScopeMode(nextMode);
                  }}
                  className={cn(
                    "rounded px-2 py-1 text-xs font-medium transition-colors",
                    active
                      ? "bg-app-elevated text-tx-primary shadow-sm"
                      : "text-tx-tertiary hover:text-tx-secondary",
                  )}
                >
                  {mode === "current"
                    ? t("noteList.currentLevel", { defaultValue: "本层" })
                    : t("noteList.includeSubfolders", { defaultValue: "含子目录" })}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="shrink-0 border-b border-app-border/50 px-3 py-1.5">
          <span className="text-xs text-tx-secondary" role="status">{state.isLoading && state.notes.length === 0
            ? t("common.loading")
            : t(hasActiveFilters || state.viewMode === "search" ? "noteList.matchCount" : "common.noteCount", { count: sortedNotes.length + visibleMindmaps.length })}{pageCursor ? "+" : ""}</span>
        </div>
      )}

      {showThreeColumnFolderContents && hasVisibleChildFolders && (
        <section
          data-three-column-child-folders
          className="border-b border-app-border/50 px-2 py-2"
          aria-label={t("noteList.childFolders", { defaultValue: "子文件夹" })}
        >
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[10px] font-medium uppercase tracking-wide text-tx-tertiary">
              {t("noteList.childFolders", { defaultValue: "子文件夹" })}
            </span>
            <span className="text-[10px] text-tx-tertiary">{visibleChildFolders.length}</span>
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
            {visibleChildFolders.map((folder) => (
              <button
                key={folder.node.id}
                type="button"
                onClick={() => requestKnowledgeTreeFolderOpen(folder.node)}
                className="group flex w-full items-center gap-2 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors hover:border-app-border hover:bg-app-hover"
                title={folder.node.title}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-amber-500/10 text-amber-500">
                  {folder.node.icon
                    ? <span className="text-sm leading-none">{folder.node.icon}</span>
                    : <Folder size={15} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1">
                    <span className="truncate text-xs font-medium text-tx-primary">{folder.node.title}</span>
                    {!!folder.node.isPasswordProtected && <Lock size={11} className="shrink-0 text-tx-tertiary" />}
                  </span>
                  <span className="mt-0.5 block text-[10px] text-tx-tertiary">
                    {t("noteList.folderNoteCount", {
                      count: folder.totalNoteCount,
                      defaultValue: "{{count}} 篇笔记",
                    })}
                  </span>
                </span>
                <ChevronRight size={14} className="shrink-0 text-tx-tertiary transition-transform group-hover:translate-x-0.5" />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 多选操作栏 */}
      {selectedIds.size > 0 && (
        <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2 bg-accent-primary/10 border-y border-accent-primary/20">
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-accent-primary">
            {t('noteList.selectedCount', { count: selectedIds.size })}
          </span>
          <div className="flex min-w-0 shrink items-center gap-1 overflow-x-auto">

              <>
                <button
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-accent-primary text-white hover:bg-accent-primary/90 transition-colors"
                  onClick={() => {
                    const ids = Array.from(selectedIds).filter((id) => {
                      const n = state.notes.find((x) => x.id === id);
                      return n && !n.isLocked;
                    });
                    if (ids.length === 0) {
                      toast.warning(t('editor.lockedBanner'));
                      return;
                    }
                    const first = state.notes.find((n) => n.id === ids[0]);
                    // 与右键菜单同样做跨 workspace 防护
                    const wsSet = new Set<string | null>(
                      ids.map((id) => {
                        const n = state.notes.find((x) => x.id === id);
                        return (n?.workspaceId || null) as string | null;
                      }),
                    );
                    if (wsSet.size > 1) {
                      toast.warning(t("noteList.moveSeparately"));
                      return;
                    }
                    const [sourceWs] = Array.from(wsSet);
                    setMoveModal({
                      noteIds: ids,
                      noteTitle: first?.title || "",
                      notebookId: first?.notebookId || "",
                      sourceWorkspaceId: sourceWs ?? null,
                    });
                  }}
                  title={t('noteList.moveSelected')}
                >
                  <FolderInput size={12} />
                  <span>{t('noteList.moveSelected')}</span>
                </button>
                {/* ── P4：批量 AI 操作 ──
                    两颗按钮复用当前 selectedIds；运行中按钮 disabled 并替换为进度文本，
                    避免用户误触发二次请求把额度烧掉。 */}
                {aiAvailable && <button
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md text-violet-600 dark:text-violet-400 hover:bg-violet-500/10 disabled:opacity-50 disabled:cursor-wait transition-colors"
                  onClick={bulkAiGenerateTags}
                  disabled={!!bulkAiRunning}
                  title={t('noteList.bulkAiTagsTip') || "为所选笔记批量生成标签"}
                >
                  {bulkAiRunning?.kind === "tags" ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <TagIcon size={12} />
                  )}
                  <span>
                    {bulkAiRunning?.kind === "tags"
                      ? `${bulkAiRunning.done}/${bulkAiRunning.total}`
                      : (t('noteList.bulkAiTags') || "AI 标签")}
                  </span>
                </button>}
                {aiAvailable && <button
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md text-violet-600 dark:text-violet-400 hover:bg-violet-500/10 disabled:opacity-50 disabled:cursor-wait transition-colors"
                  onClick={bulkAiClassify}
                  disabled={!!bulkAiRunning || !!classifyScanning}
                  title={t('noteList.bulkAiClassifyTip') || "AI 自动归类（先扫描，再人工确认是否移动）"}
                >
                  {(bulkAiRunning?.kind === "classify" || classifyScanning) ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Sparkles size={12} />
                  )}
                  <span>
                    {classifyScanning
                      ? `${t('noteList.bulkAiClassifyScanning') || 'AI 扫描中'} ${classifyScanning.done}/${classifyScanning.total}`
                      : bulkAiRunning?.kind === "classify"
                      ? `${bulkAiRunning.done}/${bulkAiRunning.total}`
                      : (t('noteList.bulkAiClassify') || "AI 归类")}
                  </span>
                </button>}
                <button
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md text-red-500 hover:bg-red-500/10 transition-colors"
                  onClick={() => {
                    const ids = Array.from(selectedIds).filter((id) => {
                      const n = state.notes.find((x) => x.id === id);
                      return n && !n.isLocked;
                    });
                    if (ids.length === 0) {
                      toast.warning(t('editor.lockedBanner'));
                      return;
                    }
                    if (state.activeNote && ids.includes(state.activeNote.id)) actions.setActiveNote(null);
                    for (const id of ids) {
                      actions.removeNoteFromList(id);
                      actions.removeNoteTab(id);
                    }
                    setSelectedIds(new Set());
                    setLastClickedId(null);
                    haptic.heavy();
                    Promise.all(ids.map((id) => api.updateNote(id, { isTrashed: 1 } as any)))
                      .then(() => {
                        actions.refreshNotebooks();
                        actions.refreshNotes();
                        toast.success(t('noteList.bulkTrashSuccess', { count: ids.length }));
                      })
                      .catch((err) => {
                        console.error(err);
                        actions.refreshNotes();
                      });
                  }}
                  title={t('noteList.trashSelected')}
                >
                  <Trash2 size={12} />
                </button>
              </>

            <button
              className="inline-flex items-center p-1 rounded-md text-tx-secondary hover:bg-app-hover transition-colors"
              onClick={() => {
                setSelectedIds(new Set());
                setLastClickedId(null);
              }}
              title={t('noteList.clearSelection')}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* List - 包裹下拉刷新（仅移动端生效，桌面端不影响）。普通列表限定 Radix
          内容容器为 block，防止其默认 display:table 被长标题撑宽。 */}
      {/* 拖拽外部文件兜底层：让用户拖到列表的任意位置（含空白处、虚拟列表、骨架屏）
          都能触发文件导入（方案 B）。NoteCard 自身也在 handleDrop 里做了同源判断，
          这里只是兜底处理“没落到任何笔记上”的情况。dragover 必须 preventDefault
          才能让 drop 事件触发。

          视觉反馈：isFileDragging 为真时在列表上覆一层高亮边框 + 中央提示卡片，
          让用户明确“此区域可以接收文件”。overlay 用 pointer-events:none 以免吃事件。 */}
      <div
        ref={scrollAreaRef}
        className={cn(
          "flex-1 min-h-0 min-w-0 flex flex-col relative transition-colors duration-150",
          isFileDragging && "bg-accent-primary/5",
        )}
        onDragEnter={(e) => {
          if (!hasExternalFiles(e)) return;
          fileDragDepthRef.current += 1;
          if (!isFileDragging) setIsFileDragging(true);
        }}
        onDragOver={(e) => {
          handleListDragOver(e);
          // dragenter 有时丢失（拖拽从外部进入同时靶子元素）；在这里兑底一次。
          if (hasExternalFiles(e) && !isFileDragging) {
            fileDragDepthRef.current = Math.max(fileDragDepthRef.current, 1);
            setIsFileDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (!hasExternalFiles(e)) return;
          fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
          if (fileDragDepthRef.current === 0) setIsFileDragging(false);
        }}
        onDrop={(e) => {
          fileDragDepthRef.current = 0;
          setIsFileDragging(false);
          handleListDrop(e);
        }}
      >
        {/* 拖拽接收提示 Overlay：仅在 isFileDragging=true 时渲染。
            pointer-events: none 让鼠标/拖拽事件穿透到下层，避免拖拽中途 hover
            到 overlay 上触发 leave、导致提示闪烁。 */}
        {isFileDragging && (
          <div
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6"
            aria-hidden="true"
          >
            {/* 虚线边框：贴边画，明确“接收区域”边界 */}
            <div className="absolute inset-2 rounded-xl border-2 border-dashed border-accent-primary/60" />
            {/* 中央提示卡片 */}
            <div className="relative flex flex-col items-center gap-2 px-5 py-4 rounded-xl bg-app-elevated/95 backdrop-blur-sm shadow-lg border border-accent-primary/30 max-w-[260px] text-center">
              <div className="w-10 h-10 rounded-full bg-accent-primary/15 flex items-center justify-center">
                <FileUp size={20} className="text-accent-primary" />
              </div>
              <p className="text-sm font-medium text-tx-primary">
                {t('noteList.dropToImportTitle', { defaultValue: '释放以导入' })}
              </p>
              <p className="text-xs text-tx-tertiary leading-relaxed">
                {t('noteList.dropToImportHint', {
                  defaultValue: '导入到《{{name}}》・支持 .md / .docx / .pptx / .xlsx / .html / .txt',
                  name: state.notebooks.find((n) => n.id === state.selectedNotebookId)?.name
                    || t('noteList.notebook', { defaultValue: '当前笔记本' }),
                })}
              </p>
            </div>
          </div>
        )}
      {/* P1：置顶笔记超过 3 篇时收拢为可折叠分区，避免霸屏遮挡刚编辑的笔记 */}
      {pinnedPartition.shouldCollapseGroup && (
        <section
          data-note-list-pinned-section=""
          className="shrink-0 border-b border-app-border/70 bg-app-surface/70"
        >
          <button
            type="button"
            data-note-list-pinned-toggle=""
            aria-expanded={pinnedSectionExpanded}
            onClick={() => setPinnedSectionExpanded((prev) => !prev)}
            className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs font-medium text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary"
          >
            {pinnedSectionExpanded ? <ChevronDown size={13} className="shrink-0 text-tx-tertiary" /> : <ChevronRight size={13} className="shrink-0 text-tx-tertiary" />}
            <Pin size={12} className="shrink-0 text-accent-primary" />
            <span className="truncate">{t("noteList.pinnedGroupTitle", { defaultValue: "已置顶" })}</span>
            <span className="rounded-full bg-accent-primary/10 px-1.5 py-0.2 text-[10px] font-medium text-accent-primary">
              {pinnedPartition.pinned.length}
            </span>
          </button>
          {pinnedSectionExpanded && (
            <div className="max-h-72 space-y-1 overflow-y-auto px-2 pb-2 pt-0.5">
              {pinnedPartition.pinned.map((note, noteIndex) => {
                const resolvedParent = resolveNoteParentLabel(note);
                return (
                  <NoteCard
                    sidebarTextStyle={sidebarTextStyle}
                    key={note.id}
                    layoutDependency={noteOrderSignature}
                    cardRef={(el) => {
                      if (el) noteCardRefs.current.set(note.id, el);
                      else noteCardRefs.current.delete(note.id);
                    }}
                    note={note}
                    isActive={activeListItemId === note.id}
                    isContextTarget={menu.isOpen && menu.targetId === note.id}
                    isShared={sharedNoteIds.has(note.id)}
                    isSelected={selectedIds.has(note.id)}
                    onClick={(e) => handleSelectNote(note.id, e)}
                    onContextMenu={(e) => {
                      if (touchReorderMode) {
                        e.preventDefault();
                        return;
                      }
                      openMenu(e, note.id, "note");
                    }}
                    draggable={useHtmlNoteDragging}
                    onDragStart={(e) => handleDragStart(e, note.id)}
                    onDragOver={(e) => handleDragOver(e, note.id)}
                    onDragEnd={handleDragEnd}
                    onDrop={(e) => handleDrop(e, note.id)}
                    isDragOver={dragOverNoteId === note.id}
                    dropZone={dragOverNoteId === note.id ? touchDropZone : null}
                    showTouchDragHandle={showTouchDragHandle}
                    isTouchDragging={showTouchDragHandle && dragNoteId === note.id}
                    onDragHandleTouchStart={(e) => handleDragHandleTouchStart(note.id, e)}
                    onDragHandleTouchMove={handleDragHandleTouchMove}
                    onDragHandleTouchEnd={handleDragHandleTouchEnd}
                    onDragHandleTouchCancel={handleDragHandleTouchCancel}
                    searchQuery={state.searchQuery || undefined}
                    showNoteTime={showNoteTime}
                    showDivider={showDividers && noteIndex < pinnedPartition.pinned.length - 1}
                    titleOnly={titleOnly}
                    notebookLabel={resolvedParent.label}
                    notebookPath={resolvedParent.path}
                    parentIsDocument={resolvedParent.parentIsDocument}
                    dragHint={noteDragHint}
                  />
                );
              })}
            </div>
          )}
        </section>
      )}
      <PullToRefresh onRefresh={handlePullRefresh} disabled={touchReorderMode}>
        {/* 笔记数量较少时使用普通渲染，较多时使用虚拟滚动 */}
        {mainListNotes.length > 100 ? (
          <VirtualNoteList
            sidebarTextStyle={sidebarTextStyle}
            notes={mainListNotes}
            onNearEnd={pageCursor && pageStatus === "idle" ? loadMore : undefined}
            scrollScopeKey={notesQueryKey}
            initialScrollTop={restoredScrollTop}
            activeNoteId={activeListItemId}
            revealNoteId={readyRevealNoteId}
            onNoteRevealed={finishNoteReveal}
            menuState={{ isOpen: menu.isOpen, targetId: menu.targetId }}
            sharedNoteIds={sharedNoteIds}
            selectedIds={selectedIds}
            onSelectNote={handleSelectNote}
            onContextMenu={(e, noteId) => {
              if (touchReorderMode) {
                e.preventDefault();
                return;
              }
              openMenu(e, noteId, "note");
            }}
            useHtmlNoteDragging={useHtmlNoteDragging}
            showTouchDragHandle={showTouchDragHandle}
            dragNoteId={dragNoteId}
            dragOverNoteId={dragOverNoteId}
            dragDropZone={touchDropZone}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
            onDrop={handleDrop}
            onDragHandleTouchStart={handleDragHandleTouchStart}
            onDragHandleTouchMove={handleDragHandleTouchMove}
            onDragHandleTouchEnd={handleDragHandleTouchEnd}
            onDragHandleTouchCancel={handleDragHandleTouchCancel}
            noteCardRefs={noteCardRefs}
            searchQuery={state.searchQuery || undefined}
            showNoteTime={showNoteTime}
            showDividers={showDividers}
            titleOnly={titleOnly}
            showNotebookLabel={showNotebookLabel}
            notebookLabels={notebookLabels}
            noteParentMetaMap={noteParentMetaMap}
            resolveParentLabel={resolveNoteParentLabel}
            dragHint={noteDragHint}
            timeBucketLabels={showAllNotesTimeGroups ? timeBucketLabels : undefined}
          />
        ) : (
        <ScrollArea className="flex-1 min-h-0 min-w-0 [&_[data-radix-scroll-area-viewport]>div]:!block [&_[data-radix-scroll-area-viewport]>div]:w-full">
        <div className="min-w-0 w-full px-2 pb-2 space-y-1">
          {showAllNotesTimeGroups && groupedMainListNotes.length > 0 ? (
            groupedMainListNotes.map((group) => (
              <div key={group.bucket} data-recent-group={group.bucket} className="space-y-1">
                <div className="sticky top-0 z-10 flex items-center justify-between bg-app-surface/95 px-2 py-1 text-[11px] font-medium text-tx-tertiary backdrop-blur-sm">
                  <span>{timeBucketLabels[group.bucket]}</span>
                  <span className="text-[10px] opacity-75">{group.items.length}</span>
                </div>
                {group.items.map((note, noteIndex) => {
                  const resolvedParent = resolveNoteParentLabel(note);
                  return (
                    <NoteCard
                      sidebarTextStyle={sidebarTextStyle}
                      key={note.id}
                      layoutDependency={noteOrderSignature}
                      cardRef={(el) => {
                        if (el) noteCardRefs.current.set(note.id, el);
                        else noteCardRefs.current.delete(note.id);
                      }}
                      note={note}
                      isActive={activeListItemId === note.id}
                      isContextTarget={menu.isOpen && menu.targetId === note.id}
                      isShared={sharedNoteIds.has(note.id)}
                      isSelected={selectedIds.has(note.id)}
                      onClick={(e) => handleSelectNote(note.id, e)}
                      onContextMenu={(e) => {
                        if (touchReorderMode) {
                          e.preventDefault();
                          return;
                        }
                        openMenu(e, note.id, "note");
                      }}
                      draggable={useHtmlNoteDragging}
                      onDragStart={(e) => handleDragStart(e, note.id)}
                      onDragOver={(e) => handleDragOver(e, note.id)}
                      onDragEnd={handleDragEnd}
                      onDrop={(e) => handleDrop(e, note.id)}
                      isDragOver={dragOverNoteId === note.id}
                      dropZone={dragOverNoteId === note.id ? touchDropZone : null}
                      showTouchDragHandle={showTouchDragHandle}
                      isTouchDragging={showTouchDragHandle && dragNoteId === note.id}
                      onDragHandleTouchStart={(e) => handleDragHandleTouchStart(note.id, e)}
                      onDragHandleTouchMove={handleDragHandleTouchMove}
                      onDragHandleTouchEnd={handleDragHandleTouchEnd}
                      onDragHandleTouchCancel={handleDragHandleTouchCancel}
                      searchQuery={undefined}
                      showNoteTime={showNoteTime}
                      showDivider={showDividers && noteIndex < group.items.length - 1}
                      titleOnly={titleOnly}
                      notebookLabel={resolvedParent.label}
                      notebookPath={resolvedParent.path}
                      parentIsDocument={resolvedParent.parentIsDocument}
                      dragHint={noteDragHint}
                    />
                  );
                })}
              </div>
            ))
          ) : (
          /* 切换笔记本 / 视图 / 搜索 / 排序时 fetchNotes 会先清空列表：此时换一个 AnimatePresence
              实例，旧卡片立即卸载、新卡片到达后淡入，不会出现新旧两组卡片叠在一起再滑动的过渡。
              列表非空期间的插入 / 删除 / 重排仍在同一实例内走淡出与布局动画。 */
          <AnimatePresence
            key={mainListNotes.length === 0 ? "empty" : "list"}
            onExitComplete={() => setListExitSettleTick((tick) => tick + 1)}
          >
            {mainListNotes.map((note, noteIndex) => {
              const resolvedParent = resolveNoteParentLabel(note);
              return (
              <NoteCard
                sidebarTextStyle={sidebarTextStyle}
                key={note.id}
                layoutDependency={noteOrderSignature}
                cardRef={(el) => {
                  if (el) noteCardRefs.current.set(note.id, el);
                  else noteCardRefs.current.delete(note.id);
                }}
                note={note}
                isActive={activeListItemId === note.id}
                isContextTarget={menu.isOpen && menu.targetId === note.id}
                isShared={sharedNoteIds.has(note.id)}
                isSelected={selectedIds.has(note.id)}
                onClick={(e) => handleSelectNote(note.id, e)}
                onContextMenu={(e) => {
                  if (touchReorderMode) {
                    e.preventDefault();
                    return;
                  }
                  openMenu(e, note.id, "note");
                }}
                draggable={useHtmlNoteDragging}
                onDragStart={(e) => handleDragStart(e, note.id)}
                onDragOver={(e) => handleDragOver(e, note.id)}
                onDragEnd={handleDragEnd}
                onDrop={(e) => handleDrop(e, note.id)}
                isDragOver={dragOverNoteId === note.id}
                dropZone={dragOverNoteId === note.id ? touchDropZone : null}
                showTouchDragHandle={showTouchDragHandle}
                isTouchDragging={showTouchDragHandle && dragNoteId === note.id}
                onDragHandleTouchStart={(e) => handleDragHandleTouchStart(note.id, e)}
                onDragHandleTouchMove={handleDragHandleTouchMove}
                onDragHandleTouchEnd={handleDragHandleTouchEnd}
                onDragHandleTouchCancel={handleDragHandleTouchCancel}
                searchQuery={state.searchQuery || undefined}
                showNoteTime={showNoteTime}
                showDivider={showDividers && noteIndex < mainListNotes.length - 1}
                titleOnly={titleOnly}
                notebookLabel={resolvedParent.label}
                notebookPath={resolvedParent.path}
                parentIsDocument={resolvedParent.parentIsDocument}
                dragHint={noteDragHint}
              />
              );
            })}
          </AnimatePresence>
          )}
          {visibleMindmaps.length > 0 && (
            <div className="space-y-1 pt-1" data-note-list-mindmaps="true">
              {visibleMindmaps.map((mapNode) => {
                const isActiveMap = activeMindMapId === mapNode.resourceId;
                const isContextMap = menu.isOpen && menu.targetType === "mindmap" && menu.targetId === mapNode.id;
                return (
                  <button
                    key={mapNode.id}
                    type="button"
                    data-note-list-mindmap-id={mapNode.resourceId}
                    onClick={() => {
                      pushMindMapAppPath(mapNode.resourceId);
                      actions.setMobileView("editor");
                    }}
                    onContextMenu={(e) => {
                      openMenu(e, mapNode.id, "mindmap");
                    }}
                    className={cn(
                      "group relative flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-all",
                      isActiveMap
                        ? "border-accent-primary/40 bg-accent-primary/10 text-tx-primary shadow-xs"
                        : isContextMap
                          ? "border-accent-primary/30 bg-app-hover"
                          : "border-transparent hover:border-app-border/60 hover:bg-app-hover/80",
                    )}
                    title={mapNode.title}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-tx-primary">
                        {mapNode.title || t("mindMap.untitled", { defaultValue: "无标题导图" })}
                      </span>
                      <BrainCircuit size={14} className="shrink-0 text-accent-primary" />
                    </div>
                    {!titleOnly && (
                      <div className="flex items-center justify-between gap-2 text-[11px] text-tx-tertiary">
                        <span className="truncate">{t("noteList.mindmapPreview", { defaultValue: "思维导图" })}</span>
                        {showNoteTime && mapNode.updatedAt && (
                          <span className="inline-flex shrink-0 items-center gap-1">
                            <Clock size={10} />
                            {formatTime(mapNode.updatedAt, t)}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {state.notes.length === 0 && visibleMindmaps.length === 0 && !state.isLoading && notesLoadError && (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <div className="w-16 h-16 rounded-2xl bg-accent-danger/10 flex items-center justify-center mb-4">
                <AlertTriangle size={28} className="text-accent-danger/60" />
              </div>
              <p className="text-sm font-semibold text-tx-primary mb-2">
                {t("noteList.loadErrorTitle")}
              </p>
              <p className="text-xs text-tx-tertiary max-w-[260px] leading-relaxed">
                {t("noteList.loadErrorDesc")}
              </p>
              {showAndroidLocalhostHint && (
                <p className="mt-3 text-xs text-accent-danger max-w-[280px] leading-relaxed">
                  {t("noteList.androidLocalhostServerError")}
                </p>
              )}
              <div className="mt-5 flex flex-col sm:flex-row items-center justify-center gap-2">
                <button
                  onClick={() => void fetchNotes()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-accent-primary text-white text-xs font-medium hover:bg-accent-primary/90 active:scale-95 transition-all shadow-sm"
                >
                  <RefreshCw size={14} />
                  {t("noteList.retryLoad")}
                </button>
                <button
                  onClick={() => void handleReloginOrChangeServer()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-app-hover text-tx-secondary text-xs font-medium hover:bg-app-active active:scale-95 transition-all"
                >
                  {t("noteList.reloginOrChangeServer")}
                </button>
              </div>
            </div>
          )}
          {state.notes.length === 0 && visibleMindmaps.length === 0 && !state.isLoading && !notesLoadError && hasVisibleChildFolders && (
            <div className="flex flex-col items-center justify-center px-6 py-8 text-center">
              <Folder size={22} className="mb-2 text-amber-500/60" />
              <p className="text-xs font-medium text-tx-secondary">
                {currentFolderOnly
                  ? t("noteList.noDirectNotes", { defaultValue: "当前层级暂无文档，可进入上方子文件夹" })
                  : t("noteList.noRecursiveNotes", { defaultValue: "当前目录及子文件夹暂无文档" })}
              </p>
            </div>
          )}
          {state.notes.length === 0 && visibleMindmaps.length === 0 && !state.isLoading && !notesLoadError && !hasVisibleChildFolders && (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <div className={cn(
                "w-16 h-16 rounded-2xl flex items-center justify-center mb-4",
                "bg-accent-primary/10",
              )}>
                  <FileText size={28} className="text-accent-primary/40" />

              </div>
              <p className="text-sm font-medium text-tx-secondary mb-1">
                {state.viewMode === "tag" && state.selectedTagIds.length > 1
                  ? (t('noteList.noNotesForTagCombo') || "当前标签组合下没有笔记")
                  : t(state.viewMode === "search" ? "mobileSearch.noResults" : 'common.noNotes')}
              </p>
              <p className={cn(
                "text-xs text-tx-tertiary max-w-[200px] leading-relaxed",
                "mb-5",
              )}>
                {state.viewMode === "tag" && state.selectedTagIds.length > 1
                  ? (t('noteList.noNotesForTagComboHint') || "尝试减少标签筛选条件")
                  : t(state.viewMode === "search" ? "mobileSearch.noResultsHint" : 'common.noNotesHint')}
              </p>

                {state.viewMode !== "search" && <button
                  onClick={() => handleCreateNote("normal")}
                  disabled={creating}
                  aria-busy={creating}
                  className="inline-flex min-h-11 items-center gap-1.5 px-4 py-2 rounded-lg bg-accent-primary text-white text-sm font-medium hover:bg-accent-primary/90 motion-safe:active:scale-95 transition-interactive shadow-sm md:min-h-0 md:text-xs"
                >
                  {creating ? <Loader2 size={14} className="motion-safe:animate-spin" /> : <Plus size={14} />}
                  {t('common.newNote')}
                </button>}

            </div>
          )}
          {/* 骨架屏 Loading */}
          {state.isLoading && state.notes.length === 0 && (
            <div className="space-y-2 px-1">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="rounded-lg border border-transparent p-3 animate-pulse">
                  <div className="flex items-center gap-2">
                    <div className="h-4 bg-app-hover rounded w-3/5" />
                    <div className="h-3 bg-app-hover rounded w-4 ml-auto" />
                  </div>
                  <div className="h-3 bg-app-hover/70 rounded w-full mt-2.5" />
                  <div className="h-3 bg-app-hover/50 rounded w-4/5 mt-1.5" />
                  <div className="flex items-center gap-1.5 mt-2.5">
                    <div className="h-2.5 w-2.5 bg-app-hover/60 rounded-full" />
                    <div className="h-2.5 bg-app-hover/40 rounded w-16" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </ScrollArea>
        )}
      </PullToRefresh>
      {pageCursor && (mainListNotes.length <= 100 || pageStatus !== "idle") && (
        <button type="button" className="shrink-0 py-2 text-xs text-tx-secondary hover:text-tx-primary"
          disabled={pageStatus === "loading" || state.isLoading} onClick={loadMore}>
          {pageStatus === "loading" ? t("common.loading") : pageStatus === "failed" ? t("noteList.retryLoad") : t("diary.loadMore")}
        </button>
      )}
      </div>

      {/* Mobile FAB - 新建笔记（精简模式下由底部操作栏中央"+ 新建"承接，避免重复按钮） */}
      {!mobileLiteActive && (
        <button
          ref={createMenuAnchorFabRef}
          disabled={creating}
          aria-busy={creating}
          aria-label={t("note.contextMenu.create")}
          onClick={() => handleCreateNote("normal")}
          onContextMenu={(e) => {
            e.preventDefault();
            setCreateNoteMenuSource("fab");
            setCreateNoteMenuOpen(true);
          }}
          className="md:hidden absolute bottom-[max(1.5rem,var(--safe-area-bottom))] right-6 w-14 h-14 bg-accent-primary rounded-2xl shadow-lg shadow-accent-primary/30 flex items-center justify-center text-white motion-safe:active:scale-95 transition-transform z-10"
        >
          {creating ? <Loader2 size={24} className="motion-safe:animate-spin" /> : <Plus size={24} />}
        </button>
      )}

      {/* Note Context Menu */}
      <ContextMenu
        isOpen={menu.isOpen && menu.targetType === "note"}
        x={menu.x}
        y={menu.y}
        menuRef={menuRef}
        items={getMenuItems()}
        onAction={handleMenuAction}
        header={state.notes.find((n) => n.id === menu.targetId)?.title || t('noteList.note')}
      />

      {/* MindMap Context Menu */}
      {(() => {
        const targetMapNode = menu.targetType === "mindmap"
          ? visibleMindmaps.find((node) => node.id === menu.targetId) || visibleFolderTreeNodes.find((node) => node.id === menu.targetId) || null
          : null;
        const mindmapMenuItems: ContextMenuItem[] = targetMapNode
          ? [
              { id: "open", label: t("knowledgeTreeMenu.openMindmap"), icon: <BrainCircuit size={14} /> },
              ...((!targetMapNode.sharedRootId || targetMapNode.access?.capabilities?.canReshare)
                ? [{ id: "share_mindmap", label: t("common.share", "分享"), icon: <Share2 size={14} /> }]
                : []),
              ...(targetMapNode.access?.capabilities?.canEdit
                ? [{ id: "rename", label: t("common.rename", "重命名"), icon: <Pencil size={14} /> }]
                : []),
              ...(targetMapNode.access?.capabilities?.canDelete
                ? [{ id: "delete", label: t("noteList.moveToTrash", "移到回收站"), icon: <Trash2 size={14} />, danger: true }]
                : []),
            ]
          : [];
        return (
          <ContextMenu
            isOpen={menu.isOpen && menu.targetType === "mindmap" && !!targetMapNode}
            x={menu.x}
            y={menu.y}
            menuRef={menuRef}
            items={mindmapMenuItems}
            header={targetMapNode?.title || t("mindMap.untitled", { defaultValue: "无标题导图" })}
            onAction={async (actionId) => {
              closeMenu();
              if (!targetMapNode) return;
              try {
                if (actionId === "open") {
                  pushMindMapAppPath(targetMapNode.resourceId);
                  actions.setMobileView("editor");
                } else if (actionId === "share_mindmap") {
                  setContextShareNote({ id: targetMapNode.resourceId, title: targetMapNode.title, resourceType: "mindmap" });
                } else if (actionId === "rename") {
                  const nextTitle = await prompt({
                    title: t("common.rename", "重命名"),
                    defaultValue: targetMapNode.title,
                  });
                  if (!nextTitle?.trim() || nextTitle.trim() === targetMapNode.title) return;
                  await knowledgeTreeApi.update(targetMapNode.id, { title: nextTitle.trim() });
                  emitKnowledgeTreeRefresh("mindmap-renamed-from-note-list");
                  toast.success(t("common.saved", "已保存"));
                } else if (actionId === "delete") {
                  const ok = await confirm({
                    title: t("noteList.moveToTrash", "移到回收站"),
                    description: t("noteList.moveMindmapToTrashConfirm", { title: targetMapNode.title }),
                    danger: true,
                  });
                  if (!ok) return;
                  await knowledgeTreeApi.remove(targetMapNode.id, "subtree");
                  emitKnowledgeTreeRefresh("mindmap-deleted-from-note-list");
                  toast.success(t("noteList.movedToTrash", "已移到回收站"));
                }
              } catch (err) {
                toast.error((err as { message?: string } | null)?.message || t("common.operationFailed", "操作失败"));
              }
            }}
          />
        );
      })()}

      {contextShareNote && (
        <ShareModal
          resourceType={contextShareNote.resourceType || "note"}
          noteId={contextShareNote.id}
          noteTitle={contextShareNote.title}
          onClose={() => setContextShareNote(null)}
        />
      )}

      <NoteTemplatePickerDialog
        open={Boolean(contextTemplateParent)}
        onClose={() => setContextTemplateParent(null)}
        parentId={contextTemplateParent?.parentId ?? null}
        onCreate={async (templateId) => {
          const targetParentId = contextTemplateParent?.parentId ?? null;
          const result = await noteTemplatesApi.createNote(templateId, targetParentId);
          revealCreatedKnowledgeTreeNote(targetParentId, result.node.id);
          emitKnowledgeTreeRefresh("note-context-menu-template-created");
          actions.refreshNotes();
          actions.refreshNotebooks();
          await handleSelectNote(result.noteId);
        }}
        onCreatePlugin={async (pluginId, templateId, values) => {
          const targetParentId = contextTemplateParent?.parentId ?? null;
          const result = await pluginApi.createNoteFromTemplate(pluginId, templateId, {
            workspaceId: getCurrentWorkspace(),
            parentId: targetParentId,
            values,
          });
          revealCreatedKnowledgeTreeNote(targetParentId, result.node.id);
          emitKnowledgeTreeRefresh("note-context-menu-template-created");
          actions.refreshNotes();
          actions.refreshNotebooks();
          await handleSelectNote(result.noteId);
        }}
      />

      {contextEncryptedParent && (
        <EncryptedNoteCreateDialog
          parentId={contextEncryptedParent.parentId}
          onClose={() => setContextEncryptedParent(null)}
        />
      )}

      {contextPermissionsNode && (
        <KnowledgeTreePermissionsDialog
          node={contextPermissionsNode}
          onClose={() => setContextPermissionsNode(null)}
          onChanged={(reason) => {
            emitKnowledgeTreeRefresh(reason);
            actions.refreshNotes();
            actions.refreshNotebooks();
          }}
        />
      )}

      {/* Move Note Modal */}
      <MoveNoteModal
        isOpen={!!moveModal}
        noteTitle={moveModal?.noteTitle || ""}
        count={moveModal?.noteIds.length || 1}
        currentNotebookId={moveModal?.notebookId || ""}
        notebooks={state.notebooks}
        sourceWorkspaceId={moveModal?.sourceWorkspaceId ?? null}
        onMove={handleMoveNote}
        onClose={() => setMoveModal(null)}
      />

      {/* 新建笔记 - 笔记本选择器 */}
      <NotebookPickerModal
        isOpen={pickerOpen}
        notebooks={state.notebooks}
        onPick={pickNotebook}
        onClose={closePicker}
      />

      {/* 保持挂载，菜单关闭后模板和加密对话框仍可继续操作。 */}
        <CreateNoteMenu
          open={createMenuOpen}
          parentId={selectedKnowledgeTreeParentId}
          anchorRef={
            createMenuSource === "desktop"
              ? createMenuAnchorDesktopRef
              : createMenuSource === "mobile"
                ? createMenuAnchorMobileRef
                : createMenuAnchorFabRef
          }
          onPick={(type) => handleCreateNote(type)}
          onClose={() => {
            setCreateNoteMenuOpen(false);
            setCreateNoteMenuSource(null);
          }}
        />

      {/* AI 批量归类确认面板：扫描完成后弹出，用户逐条审核再执行移动 */}
      {aiAvailable && <AiClassifyConfirmModal
        plan={pendingClassify}
        onCancel={() => setPendingClassify(null)}
        onToggle={(noteId) => {
          setPendingClassify((prev) =>
            prev ? prev.map((p) => p.noteId === noteId ? { ...p, checked: !p.checked } : p) : prev,
          );
        }}
        onToggleAll={(checked) => {
          setPendingClassify((prev) => prev ? prev.map((p) => ({ ...p, checked })) : prev);
        }}
        onConfirm={confirmClassifyPlan}
      />}
    </div>
  );
}
