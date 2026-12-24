import { useCallback, useMemo } from "react";
import type { NoteListItem } from "@/types";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { buildThreeColumnFolderContents } from "@/lib/threeColumnFolderContents";
import { compactNotebookLabels } from "@/lib/noteListPresentation";
import { buildNoteParentMetaMap, buildNotebookPathMap } from "@/lib/noteParentContext";
import type { TFunction } from "i18next";
import { countSearchFilters, type MobileSearchFilters } from "./mobileSearchFilters";
import type { ListState } from "./types";

interface NoteListLabelsOptions {
  dateFilter: string | null;
  state: ListState;
  currentFolderOnly: boolean;
  threeColumnFolderContents: ReturnType<typeof buildThreeColumnFolderContents>;
  visibleFolderTreeNodes: KnowledgeTreeNode[];
  sortedNotes: NoteListItem[];
  directorySearchActive: boolean;
  t: TFunction;
  selectedKnowledgeTreeParentId: string | null | undefined;
  searchFilters: MobileSearchFilters;
}

export function useNoteListLabels({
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
}: NoteListLabelsOptions) {
  const visibleMindmaps = useMemo(() => {
    if (dateFilter || state.selectedTagIds.length > 0) return [];
    // 脑图没有标签，收藏也不在这个列表里。
    if (searchFilters.resource === "note" || searchFilters.favorite || searchFilters.tagIds.length) return [];
    let list: KnowledgeTreeNode[] = [];
    if (state.viewMode === "notebook" || (state.viewMode === "search" && searchFilters.currentFolder)) {
      list = currentFolderOnly && state.viewMode === "notebook"
        ? threeColumnFolderContents.directMindmaps
        : threeColumnFolderContents.recursiveMindmaps;
    } else if (state.viewMode === "all" || state.viewMode === "search") {
      list = visibleFolderTreeNodes
        .filter((node) => !node.isDeleted && node.resourceType === "mindmap")
        .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    }
    const query = (state.searchQuery || "").trim().toLocaleLowerCase();
    if (query) {
      list = list.filter((node) => node.title.toLocaleLowerCase().includes(query));
    }
    return list;
  }, [
    currentFolderOnly,
    dateFilter,
    searchFilters,
    state.searchQuery,
    state.selectedTagIds.length,
    state.viewMode,
    threeColumnFolderContents.directMindmaps,
    threeColumnFolderContents.recursiveMindmaps,
    visibleFolderTreeNodes,
  ]);

  const displayedDirectNoteCount = currentFolderOnly
    ? sortedNotes.length + visibleMindmaps.length
    : threeColumnFolderContents.directNoteCount + threeColumnFolderContents.directMindmaps.length;
  const displayedTotalNoteCount = currentFolderOnly
    ? Math.max(
        sortedNotes.length + visibleMindmaps.length,
        threeColumnFolderContents.totalNoteCount
          - threeColumnFolderContents.directNoteCount
          + sortedNotes.length
          + threeColumnFolderContents.recursiveMindmaps.length,
      )
    : sortedNotes.length + visibleMindmaps.length;

  const hasActiveFilters = directorySearchActive || !!dateFilter || countSearchFilters(searchFilters) > 0 || state.selectedTagIds.length > 0;
  const showNotebookLabel = state.viewMode === "all"
    || state.viewMode === "search"
    || state.viewMode === "favorites"
    || state.viewMode === "tag";
  const notebookPaths = useMemo(() => buildNotebookPathMap(state.notebooks), [state.notebooks]);
  const notebookLabels = useMemo(() => {
    const paths = new Map<string, string>();
    if (!showNotebookLabel) return compactNotebookLabels(paths);
    for (const [id, entry] of notebookPaths) paths.set(id, entry.path);
    return compactNotebookLabels(paths);
  }, [showNotebookLabel, notebookPaths]);

  const noteParentMetaMap = useMemo(() => buildNoteParentMetaMap({
    notes: sortedNotes,
    visibleTreeNodes: visibleFolderTreeNodes,
    notebookPaths,
    unknownNotebookLabel: t("noteList.unknownNotebook"),
    rootLabel: t("knowledgeTreeUi.root"),
  }), [sortedNotes, notebookPaths, t, visibleFolderTreeNodes]);

  const resolveNoteParentLabel = useCallback((note: NoteListItem): {
    label?: string;
    path?: string;
    parentIsDocument?: boolean;
  } => {
    const meta = noteParentMetaMap.get(note.id);
    if (showNotebookLabel) {
      if (meta) {
        return {
          label: meta.label,
          path: meta.path,
          parentIsDocument: meta.parentIsDocument,
        };
      }
      const fallback = notebookLabels.get(note.notebookId);
      return { label: fallback?.text, path: fallback?.path, parentIsDocument: false };
    }
    // 目录视图下：如果笔记挂在某个父文档或子目录下，同样带出其直接上级名称（如产品规格名）
    if (
      state.viewMode === "notebook"
      && meta
      && (meta.parentIsDocument || (meta.parentNodeId && meta.parentNodeId !== selectedKnowledgeTreeParentId))
    ) {
      return {
        label: meta.label,
        path: meta.path,
        parentIsDocument: meta.parentIsDocument,
      };
    }
    return {};
  }, [noteParentMetaMap, notebookLabels, selectedKnowledgeTreeParentId, showNotebookLabel, state.viewMode]);

  return {
    notebookPaths,
    hasActiveFilters,
    displayedDirectNoteCount,
    displayedTotalNoteCount,
    visibleMindmaps,
    resolveNoteParentLabel,
    showNotebookLabel,
    notebookLabels,
    noteParentMetaMap,
  };
}
