import { useEffect, useState, useRef, useMemo } from "react";
import {
  loadNoteWorkspaceLayoutMode,
  NOTE_WORKSPACE_LAYOUT_CHANGED_EVENT,
  NOTE_WORKSPACE_LAYOUT_STORAGE_KEY,
  usesThreeColumnFolderNavigation,
  type NoteWorkspaceLayoutMode,
} from "@/lib/noteWorkspaceLayout";
import { useKnowledgeTreeReload } from "@/hooks/useKnowledgeTreeReload";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import {
  hideLockedFolderDescendants,
  KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT,
  loadUnlockedFolderIds,
} from "@/lib/knowledgeTreePassword";
import {
  buildThreeColumnFolderContents,
  loadThreeColumnFolderScopeMode,
  type ThreeColumnFolderScopeMode,
} from "@/lib/threeColumnFolderContents";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import type { ListState } from "./types";

export function useListFolderScope(state: ListState) {
  const [layoutMode, setLayoutMode] = useState<NoteWorkspaceLayoutMode>(() =>
    loadNoteWorkspaceLayoutMode(state.noteListCollapsed),
  );
  const [desktopFolderNavigationSurface, setDesktopFolderNavigationSurface] = useState(() =>
    typeof window === "undefined" ? true : window.matchMedia("(min-width: 840px)").matches,
  );
  const [folderScopeMode, setFolderScopeMode] = useState<ThreeColumnFolderScopeMode>(
    loadThreeColumnFolderScopeMode,
  );
  const { nodes: folderTreeNodes } = useKnowledgeTreeReload(
    "list", !isMobileLocalMode(), undefined, state.folderTreeRefreshToken,
  );
  const [unlockedFolderIds, setUnlockedFolderIds] = useState<Set<string>>(
    loadUnlockedFolderIds,
  );
  const [folderPasswordSessionRevision, setFolderPasswordSessionRevision] = useState(0);

  useEffect(() => {
    const onLayoutChanged = (event: Event) => {
      const mode = (event as CustomEvent<NoteWorkspaceLayoutMode>).detail;
      if (mode === "standard" || mode === "three-column") setLayoutMode(mode);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === NOTE_WORKSPACE_LAYOUT_STORAGE_KEY) {
        setLayoutMode(loadNoteWorkspaceLayoutMode(state.noteListCollapsed));
      }
    };
    window.addEventListener(NOTE_WORKSPACE_LAYOUT_CHANGED_EVENT, onLayoutChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(NOTE_WORKSPACE_LAYOUT_CHANGED_EVENT, onLayoutChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, [state.noteListCollapsed]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 840px)");
    const update = () => setDesktopFolderNavigationSurface(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const directNotebookScope = usesThreeColumnFolderNavigation({
    mode: layoutMode,
    noteListCollapsed: state.noteListCollapsed,
    desktopSurface: desktopFolderNavigationSurface,
  });
  const showThreeColumnFolderContents = directNotebookScope
    && state.viewMode === "notebook"
    && !!state.selectedNotebookId;
  const currentFolderOnly = showThreeColumnFolderContents && folderScopeMode === "current";

  useEffect(() => {
    const syncUnlockedFolders = () => {
      setUnlockedFolderIds(loadUnlockedFolderIds());
      setFolderPasswordSessionRevision((current) => current + 1);
    };
    window.addEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, syncUnlockedFolders);
    return () => window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, syncUnlockedFolders);
  }, []);

  const visibleFolderTreeNodes = useMemo(
    () => hideLockedFolderDescendants(folderTreeNodes, unlockedFolderIds),
    [folderTreeNodes, unlockedFolderIds],
  );
  const visibleFolderTreeNodesRef = useRef<KnowledgeTreeNode[]>(visibleFolderTreeNodes);
  visibleFolderTreeNodesRef.current = visibleFolderTreeNodes;
  const selectedKnowledgeTreeParentId = useMemo((): string | null | undefined => {
    if (state.selectedKnowledgeTreeParentId !== undefined) {
      return state.selectedKnowledgeTreeParentId;
    }

    const selectedFolder = visibleFolderTreeNodes.find((node) => (
      node.nodeType === "folder"
      && node.resourceType === "notebook"
      && node.resourceId === state.selectedNotebookId
    ));
    if (selectedFolder) return selectedFolder.id;

    if (isRootDocumentNotebookId(state.selectedNotebookId)) return null;
    return undefined;
  }, [state.selectedKnowledgeTreeParentId, state.selectedNotebookId, visibleFolderTreeNodes]);
  const threeColumnFolderContents = useMemo(
    () => buildThreeColumnFolderContents(
      visibleFolderTreeNodes,
      state.selectedNotebookId,
      selectedKnowledgeTreeParentId,
    ),
    [selectedKnowledgeTreeParentId, state.selectedNotebookId, visibleFolderTreeNodes],
  );
  const visibleChildFolders = showThreeColumnFolderContents
    ? threeColumnFolderContents.childFolders
    : [];
  const hasVisibleChildFolders = visibleChildFolders.length > 0;

  return {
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
  };
}
