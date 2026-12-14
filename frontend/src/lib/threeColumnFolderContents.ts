import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";

export type ThreeColumnFolderScopeMode = "current" | "recursive";

export const THREE_COLUMN_FOLDER_SCOPE_STORAGE_KEY = "nowen.noteList.threeColumnFolderScope";
export const KNOWLEDGE_TREE_OPEN_FOLDER_EVENT = "nowen:knowledge-tree-open-folder";

export interface KnowledgeTreeOpenFolderDetail {
  node: KnowledgeTreeNode;
}

export interface ThreeColumnChildFolder {
  node: KnowledgeTreeNode;
  directNoteCount: number;
  totalNoteCount: number;
}

export interface ThreeColumnFolderContents {
  selectedFolder: KnowledgeTreeNode | null;
  childFolders: ThreeColumnChildFolder[];
  directMindmaps: KnowledgeTreeNode[];
  recursiveMindmaps: KnowledgeTreeNode[];
  directNoteCount: number;
  totalNoteCount: number;
}

export function normalizeThreeColumnFolderScopeMode(value: unknown): ThreeColumnFolderScopeMode {
  return value === "recursive" ? "recursive" : "current";
}

export function loadThreeColumnFolderScopeMode(): ThreeColumnFolderScopeMode {
  try {
    return normalizeThreeColumnFolderScopeMode(
      window.localStorage.getItem(THREE_COLUMN_FOLDER_SCOPE_STORAGE_KEY),
    );
  } catch {
    return "current";
  }
}

export function saveThreeColumnFolderScopeMode(mode: ThreeColumnFolderScopeMode): void {
  try {
    window.localStorage.setItem(THREE_COLUMN_FOLDER_SCOPE_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable in hardened WebViews; keep the in-memory choice usable.
  }
}

export function requestKnowledgeTreeFolderOpen(node: KnowledgeTreeNode): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<KnowledgeTreeOpenFolderDetail>(
    KNOWLEDGE_TREE_OPEN_FOLDER_EVENT,
    { detail: { node } },
  ));
}

export function buildThreeColumnFolderContents(
  nodes: KnowledgeTreeNode[],
  selectedNotebookId: string | null | undefined,
  selectedKnowledgeTreeParentId?: string | null,
): ThreeColumnFolderContents {
  const empty: ThreeColumnFolderContents = {
    selectedFolder: null,
    childFolders: [],
    directMindmaps: [],
    recursiveMindmaps: [],
    directNoteCount: 0,
    totalNoteCount: 0,
  };
  const activeNodes = nodes.filter((node) => !node.isDeleted);
  const hasExplicitTreeParent = selectedKnowledgeTreeParentId !== undefined;
  const selectedFolder = hasExplicitTreeParent
      ? selectedKnowledgeTreeParentId === null
      ? null
      : activeNodes.find((node) => node.id === selectedKnowledgeTreeParentId) || null
    : activeNodes.find((node) => (
        node.nodeType === "folder"
        && node.resourceType === "notebook"
        && node.resourceId === selectedNotebookId
      )) || null;
  if (!hasExplicitTreeParent && !selectedFolder) return empty;
  if (selectedKnowledgeTreeParentId !== null && hasExplicitTreeParent && !selectedFolder) return empty;

  const childrenByParent = new Map<string | null, KnowledgeTreeNode[]>();
  for (const node of activeNodes) {
    const siblings = childrenByParent.get(node.parentId) || [];
    siblings.push(node);
    childrenByParent.set(node.parentId, siblings);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort((a, b) => (
      (a.sortOrder || 0) - (b.sortOrder || 0)
      || a.title.localeCompare(b.title)
      || a.id.localeCompare(b.id)
    ));
  }

  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const countDescendantNotes = (folderNodeId: string): number => {
    const cached = memo.get(folderNodeId);
    if (cached !== undefined) return cached;
    if (visiting.has(folderNodeId)) return 0;
    visiting.add(folderNodeId);
    let total = 0;
    for (const child of childrenByParent.get(folderNodeId) || []) {
      if (child.nodeType === "folder") {
        total += countDescendantNotes(child.id);
      } else if (child.resourceType === "note") {
        total += 1;
      }
    }
    visiting.delete(folderNodeId);
    memo.set(folderNodeId, total);
    return total;
  };

  const collectDescendantMindmaps = (parentId: string | null, seen = new Set<string>()): KnowledgeTreeNode[] => {
    const result: KnowledgeTreeNode[] = [];
    const siblings = childrenByParent.get(parentId) || [];
    for (const child of siblings) {
      if (child.resourceType === "mindmap" && !seen.has(child.id)) {
        seen.add(child.id);
        result.push(child);
      }
    }
    for (const child of siblings) {
      if (child.nodeType === "folder" && !seen.has(child.id)) {
        seen.add(child.id);
        result.push(...collectDescendantMindmaps(child.id, seen));
      }
    }
    return result;
  };

  const selectedParentId = selectedFolder?.id || null;
  const directChildren = childrenByParent.get(selectedParentId) || [];
  const directMindmaps = directChildren.filter((node) => node.resourceType === "mindmap");
  const recursiveMindmaps = collectDescendantMindmaps(selectedParentId);
  const directNoteCount = directChildren.filter((node) => (
    node.nodeType !== "folder" && node.resourceType === "note"
  )).length;
  const childFolders = directChildren
    .filter((node) => node.nodeType === "folder" && node.resourceType === "notebook")
    .map((node) => ({
      node,
      directNoteCount: (childrenByParent.get(node.id) || []).filter((child) => (
        child.nodeType !== "folder" && child.resourceType === "note"
      )).length,
      totalNoteCount: countDescendantNotes(node.id),
    }));

  return {
    selectedFolder,
    childFolders,
    directMindmaps,
    recursiveMindmaps,
    directNoteCount,
    totalNoteCount: selectedFolder
      ? countDescendantNotes(selectedFolder.id)
      : directNoteCount + childFolders.reduce((total, folder) => total + folder.totalNoteCount, 0),
  };
}
