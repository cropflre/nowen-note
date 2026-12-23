import React, { useEffect, useCallback, useState, useRef, useMemo } from "react";
import { api, broadcastLogout, getBaseUrl, getCurrentWorkspace, getServerUrl, isNativeCapacitor } from "@/lib/api";
import { noteLocalDayKey } from "@/lib/noteListTime";
import type { NoteListItem } from "@/types";
import { stripSearchMarks } from "@/lib/searchHighlight";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { hideLockedFolderDescendants, loadUnlockedFolderIds } from "@/lib/knowledgeTreePassword";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { isMobileWebStartupBridgeInstalled } from "@/lib/mobileWebStartupBridge";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { getLocalRepository } from "@/lib/localRepository";
import { findNotesMatchingParentPath } from "@/lib/noteParentContext";
import type { TFunction } from "i18next";
import { recallNoteListPosition } from "./listPosition";
import { countSearchFilters, narrowSearchResults, searchFilterParams, type MobileSearchFilters } from "./mobileSearchFilters";
import type { ListState, ListActions, ShareTarget } from "./types";
import type { SortPreference } from "./preferences";
import { reloadApp } from "@/lib/nativeRuntimeReload";

interface NoteListQueryOptions {
  contextShareNote: ShareTarget | null;
  state: ListState;
  dateFilter: string | null;
  effectiveSortPref: SortPreference;
  pinnedFirst: boolean;
  selectedKnowledgeTreeParentId: string | null | undefined;
  currentFolderOnly: boolean;
  unlockedFolderIds: Set<string>;
  folderPasswordSessionRevision: number;
  actions: ListActions;
  notesRef: React.RefObject<NoteListItem[]>;
  visibleFolderTreeNodesRef: React.RefObject<KnowledgeTreeNode[]>;
  searchFilters: MobileSearchFilters;
  t: TFunction;
}

export function useNoteListQuery({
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
}: NoteListQueryOptions) {
  const [notesLoadError, setNotesLoadError] = useState<string | null>(null);

  const notesFetchSeqRef = useRef(0);

  const [sharedNoteIds, setSharedNoteIds] = useState<Set<string>>(new Set());

  const workspaceId = getCurrentWorkspace();
  const accountScope = getOfflineQueueStorageKey();
  // 分享状态接口返回整个账号的集合，翻页、自动保存和逐行更新不需要重新请求。
  useEffect(() => {
    setSharedNoteIds(new Set());
  }, [accountScope, workspaceId]);

  useEffect(() => {
    if (contextShareNote) return;
    let active = true;
    api.getSharedNoteIds().then((ids) => {
      if (active) setSharedNoteIds(new Set(ids));
    }).catch(() => {});
    return () => { active = false; };
  }, [accountScope, workspaceId, state.notesRefreshToken, contextShareNote]);

  // 原生端走本机仓库，移动 Web 已有包含列表摘要的合并启动请求。
  const compactBootstrap = isMobileWebStartupBridgeInstalled();
  const paged = !isNativeCapacitor() && !compactBootstrap && state.viewMode === "all" && !dateFilter
    && (effectiveSortPref.by === "updatedAt" || effectiveSortPref.by === "createdAt");
  const [pageCursor, setPageCursor] = useState<string | null>(null);
  const [pageStatus, setPageStatus] = useState<"idle" | "loading" | "failed">("idle");
  const loadingPage = useRef(false);
  const notesQueryKey = useMemo(() => JSON.stringify({
    accountScope, workspaceId, paged, pinnedFirst: paged && pinnedFirst,
    viewMode: state.viewMode,
    selectedNotebookId: state.selectedNotebookId,
    selectedKnowledgeTreeParentId,
    // RV1: 排序确保 A+B 和 B+A 产生相同 queryKey
    selectedTagIds: [...state.selectedTagIds].sort(),
    searchQuery: state.searchQuery,
    ...(countSearchFilters(searchFilters) ? { searchFilters } : {}),
    dateFilter,
    sortBy: effectiveSortPref.by,
    sortDir: effectiveSortPref.dir,
    folderScope: currentFolderOnly ? "current" : "recursive",
    unlockedFolderIds: [...unlockedFolderIds].sort(),
    folderPasswordSessionRevision,
  }), [
    accountScope, workspaceId, paged, pinnedFirst,
    state.viewMode,
    state.selectedNotebookId,
    selectedKnowledgeTreeParentId,
    state.selectedTagIds,
    state.searchQuery,
    searchFilters,
    dateFilter,
    effectiveSortPref.by,
    effectiveSortPref.dir,
    currentFolderOnly,
    unlockedFolderIds,
    folderPasswordSessionRevision,
  ]);
  // 回到刚离开的列表：沿用已有内容并恢复滚动位置，只在后台刷新，不清空重来。
  const [restoredScrollTop, setRestoredScrollTop] = useState(() => (
    state.notes.length > 0 ? recallNoteListPosition(notesQueryKey, state.activeNote?.id) : null
  ));
  const [loadedNotesQueryKey, setLoadedNotesQueryKey] = useState(restoredScrollTop === null ? null : notesQueryKey);
  const notesQueryKeyRef = useRef(restoredScrollTop === null ? "" : notesQueryKey);

  const fetchNotes = useCallback(async () => {
    const requestSeq = ++notesFetchSeqRef.current;
    const queryChanged = notesQueryKeyRef.current !== notesQueryKey;
    notesQueryKeyRef.current = notesQueryKey;
    actions.setLoading(true);
    setNotesLoadError(null);
    setRestoredScrollTop(null); // 只用于首次挂载，之后切换范围仍从顶部开始
    if (queryChanged) {
      actions.setNotes([]);
      setPageCursor(null);
    }
    setPageStatus("idle");
    loadingPage.current = false;
    let nextPage: string | null = null;
    let notes: NoteListItem[] = [];
    const searchFolder = { treeParentId: selectedKnowledgeTreeParentId, notebookId: state.selectedNotebookId };
    const filtering = state.viewMode === "search" && countSearchFilters(searchFilters) > 0;
    // 条件要在条数上限之前生效，否则较旧的匹配会被截掉。
    const searchFilter = filtering ? searchFilterParams(searchFilters, searchFolder) : undefined;
    try {
      // 通用排序参数：除"搜索"外的视图都附加。
      // - 搜索：后端走 FTS rowid IN(...)，排序由命中相关性决定，强行覆盖会破坏体验。
      const sortParams: Record<string, string> = {
        sortBy: effectiveSortPref.by,
        sortOrder: effectiveSortPref.dir,
      };
      if (paged) {
        const params = { sortBy: effectiveSortPref.by, sortOrder: effectiveSortPref.dir, pinnedFirst };
        // 同一视图刷新时，保留用户已经滚动到的深度，一次性替换，避免滚动位置跳回首页。
        const target = queryChanged ? 0 : notesRef.current.length;
        const rows = new Map<string, NoteListItem>();
        let cursor: string | undefined;
        do {
          const result = await api.getNotesPage(params, cursor);
          if (requestSeq !== notesFetchSeqRef.current || workspaceId !== getCurrentWorkspace()
            || accountScope !== getOfflineQueueStorageKey()) return;
          for (const note of result.items) rows.set(note.id, note);
          cursor = result.nextCursor || undefined;
        } while (cursor && rows.size < target);
        notes = [...rows.values()];
        nextPage = cursor ?? null;
      } else if (state.viewMode === "notebook" && state.selectedNotebookId) {
        const params: Record<string, string> = {
          ...(selectedKnowledgeTreeParentId !== undefined
            ? { treeParentId: selectedKnowledgeTreeParentId || "root" }
            : { notebookId: state.selectedNotebookId }),
          ...(currentFolderOnly ? { includeDescendants: "0" } : {}),
          ...sortParams,
        };
        notes = await api.getNotes(params);
      } else if (state.viewMode === "favorites") {
        const params: Record<string, string> = { isFavorite: "1", ...sortParams };
        notes = await api.getNotes(params);
      } else if (state.viewMode === "search" && state.searchQuery) {
        // 这里是笔记列表，脑图结果只在搜索中心展示。
        const results = (await api.search(state.searchQuery, filtering ? { localLimit: 1000, filter: searchFilter } : undefined)).filter((r) => r.resourceType !== "mindmap");
        notes = results.map((r) => ({
          id: r.id,
          userId: r.userId || "",
          notebookId: r.notebookId,
          workspaceId: r.workspaceId ?? null,
          title: r.title,
          contentText: stripSearchMarks(r.snippetHtml || r.snippet),
          titleHtml: r.titleHtml,
          snippetHtml: r.snippetHtml || r.snippet,
          isPinned: r.isPinned,
          isFavorite: r.isFavorite,
          isArchived: 0,
          isTrashed: 0,
          isLocked: 0,
          version: 0,
          createdAt: r.updatedAt,
          updatedAt: r.updatedAt,
          matchedField: r.matchedField,
        }));
        if (!isMobileLocalMode()) {
          let treeNodesForSearch = visibleFolderTreeNodesRef.current;
          if (treeNodesForSearch.length === 0) {
            try {
              const [ownedResult, sharedResult] = await Promise.allSettled([
                knowledgeTreeApi.list(),
                knowledgeTreeApi.listShared(),
              ]);
              if (ownedResult.status === "fulfilled") {
                const sharedNodes = sharedResult.status === "fulfilled" ? sharedResult.value.nodes : [];
                const merged = Array.from(new Map(
                  [...ownedResult.value.nodes, ...sharedNodes].map((node) => [node.id, node]),
                ).values());
                treeNodesForSearch = hideLockedFolderDescendants(merged, loadUnlockedFolderIds());
              }
            } catch {
              // 知识树不可用时不影响原有全文搜索结果
            }
          }
          if (treeNodesForSearch.length > 0) {
            const parentMatchedNotes = findNotesMatchingParentPath({
              visibleTreeNodes: treeNodesForSearch,
              query: state.searchQuery,
              existingNoteIds: new Set(notes.map((item) => item.id)),
            });
            if (parentMatchedNotes.length > 0) {
              notes = [...notes, ...parentMatchedNotes];
            }
          }
        }
      } else if (state.viewMode === "tag" && state.selectedTagIds.length > 0) {
        // TAG-FILTER-MULTI-01: 多标签联合筛选
        const params: Record<string, string> = { ...sortParams, projection: "preview" };
        if (state.selectedTagIds.length === 1) {
          notes = await api.getNotesWithTag(state.selectedTagIds[0], params);
        } else {
          notes = await api.getNotesWithTags(state.selectedTagIds, params);
        }
      } else {
        // 服务器的列表一次只认一个条件，但没有条数上限，留到下面再求交集。
        const params = searchFilter && getLocalRepository() ? { ...sortParams, ...searchFilter } : sortParams;
        notes = await api.getNotes(compactBootstrap ? params : { ...params, projection: "preview" });
      }
      if (filtering) notes = await narrowSearchResults(notes, searchFilters, searchFolder);
      // Use the badge's local-day rule; older servers filter dateFrom/dateTo as UTC days.
      if (dateFilter && state.viewMode !== "search") {
        notes = notes.filter(note => noteLocalDayKey(note.updatedAt) === dateFilter);
      }
      if (requestSeq !== notesFetchSeqRef.current || workspaceId !== getCurrentWorkspace()) return;
      setPageCursor(nextPage);
      actions.setNotes(notes);
      setLoadedNotesQueryKey(notesQueryKey);
    } catch (err: any) {
      if (requestSeq !== notesFetchSeqRef.current || workspaceId !== getCurrentWorkspace()) return;
      console.warn("[NoteList] fetch notes failed", err);
      if (isNativeCapacitor()) {
        console.warn("[NoteList] Android notes load failed", {
          baseUrl: getBaseUrl(),
          serverUrl: getServerUrl(),
          online: navigator.onLine,
          viewMode: state.viewMode,
          selectedNotebookId: state.selectedNotebookId,
        });
      }
      setNotesLoadError(err?.message || t("noteList.loadFailed", { defaultValue: "Failed to load notes" }));
    } finally {
      if (requestSeq === notesFetchSeqRef.current) {
        actions.setLoading(false);
      }
    }
  }, [actions, accountScope, compactBootstrap, paged, pinnedFirst, workspaceId, notesQueryKey, state.viewMode, state.selectedNotebookId, selectedKnowledgeTreeParentId, state.searchQuery, state.selectedTagIds, searchFilters, dateFilter, effectiveSortPref.by, effectiveSortPref.dir, currentFolderOnly, t, notesRef, visibleFolderTreeNodesRef]);

  useEffect(() => {
    void fetchNotes();
    return () => { notesFetchSeqRef.current++; };
    // 追加依赖：notesRefreshToken 递增时强制刷新当前视图
  }, [fetchNotes, state.notesRefreshToken]);

  const loadMore = useCallback(async () => {
    if (!pageCursor || !paged || loadingPage.current || state.isLoading || notesQueryKey !== loadedNotesQueryKey) return;
    const seq = notesFetchSeqRef.current;
    const current = () => seq === notesFetchSeqRef.current && workspaceId === getCurrentWorkspace()
      && accountScope === getOfflineQueueStorageKey();
    if (!current()) return;
    loadingPage.current = true;
    setPageStatus("loading");
    try {
      const result = await api.getNotesPage({
        sortBy: effectiveSortPref.by, sortOrder: effectiveSortPref.dir, pinnedFirst,
      }, pageCursor);
      if (!current()) return;
      // 保留请求期间本地编辑的版本；一篇笔记跨过排序边界后也只显示一次。
      const existing = new Set(notesRef.current.map(note => note.id));
      const added = result.items.filter(note => !existing.has(note.id));
      actions.setNotes([...notesRef.current, ...added]);
      setPageCursor(result.nextCursor);
      setPageStatus("idle");
    } catch {
      if (current()) setPageStatus("failed");
    } finally {
      if (current()) loadingPage.current = false;
    }
  }, [accountScope, actions, effectiveSortPref, loadedNotesQueryKey, notesQueryKey, pageCursor, paged, pinnedFirst, state.isLoading, workspaceId, notesRef]);

  const handlePullRefresh = useCallback(async () => {
    try {
      await fetchNotes();
      actions.refreshNotebooks();
      api.getTags().then(tags => { if (getCurrentWorkspace() === workspaceId) actions.setTags(tags); }).catch(() => {});
    } catch (err) {
      console.warn("[NoteList] pull refresh failed", err);
    }
  }, [actions, fetchNotes, workspaceId]);

  const handleReloginOrChangeServer = useCallback(async () => {
    await import("@/lib/rememberLogin")
      .then((m) => m.clearRememberedCredentials())
      .catch(() => {});
    await broadcastLogout("android_server_unreachable");
    void reloadApp();
  }, []);

  return {
    workspaceId,
    notesQueryKey,
    loadedNotesQueryKey,
    restoredScrollTop: restoredScrollTop ?? 0,
    fetchNotes,
    pageCursor,
    sharedNoteIds,
    handlePullRefresh,
    pageStatus,
    loadMore,
    notesLoadError,
    handleReloginOrChangeServer,
  };
}
