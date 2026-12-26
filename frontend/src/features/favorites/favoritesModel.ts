import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { hideLockedFolderDescendants } from "@/lib/knowledgeTreePassword";
import { getMobileKnowledgeTreeAncestors } from "@/lib/mobileKnowledgeTree";
import { noteListPreview } from "@/lib/noteListPresentation";
import { parseServerTime } from "@/lib/dateTime";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import type { MindMapListItem, Notebook, NoteListItem } from "@/types";
import type {
  FavoriteFilter,
  FavoriteItem,
  FavoriteResourceKind,
  FavoriteSort,
} from "./favoritesTypes";

export interface FavoritePathLabels {
  space: string;
  shared: string;
  untitledNote: string;
  untitledMindMap: string;
  mindmapPreview: string;
  diagramPreview: string;
}

const DEFAULT_LABELS: FavoritePathLabels = {
  space: "当前空间",
  shared: "共享给我",
  untitledNote: "无标题笔记",
  untitledMindMap: "无标题导图",
  mindmapPreview: "思维导图",
  diagramPreview: "流程图",
};

export function classifyNoteFavoriteKind(
  note: Pick<NoteListItem, "noteType" | "contentFormat">,
): Exclude<FavoriteResourceKind, "mindmap"> {
  if (note.noteType === "sheet" || note.noteType === "excel") {
    return "sheet";
  }
  if (note.contentFormat === "markdown") {
    return "markdown";
  }
  return "note";
}

function resolveNotebookFallbackPath(
  notebookId: string | undefined,
  notebookById: Map<string, Notebook>,
  spaceLabel: string,
): string {
  if (!notebookId || isRootDocumentNotebookId(notebookId)) {
    return spaceLabel;
  }
  const chain: string[] = [];
  const visited = new Set<string>();
  let currentId: string | null | undefined = notebookId;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const nb = notebookById.get(currentId);
    if (!nb) break;
    if (nb.name) chain.unshift(nb.name);
    currentId = nb.parentId;
  }
  return chain.length > 0 ? chain.join(" / ") : spaceLabel;
}

function resolveTreeNodePath(
  node: KnowledgeTreeNode,
  visibleNodes: KnowledgeTreeNode[],
  labels: Pick<FavoritePathLabels, "space" | "shared">,
): string {
  const ancestors = getMobileKnowledgeTreeAncestors(node, visibleNodes);
  if (ancestors.length > 0) {
    return ancestors.map((ancestor) => ancestor.title).join(" / ");
  }
  return node.sharedRootId ? labels.shared : labels.space;
}

function parseTimestamp(value: string): number {
  const parsed = parseServerTime(value);
  return parsed ? parsed.getTime() : 0;
}

export function buildFavoriteItems({
  notes,
  mindMaps,
  treeNodes,
  notebooks,
  unlockedFolderIds,
  labels = DEFAULT_LABELS,
}: {
  notes: NoteListItem[];
  mindMaps: MindMapListItem[];
  treeNodes: KnowledgeTreeNode[];
  notebooks: Notebook[];
  unlockedFolderIds?: Set<string>;
  labels?: FavoritePathLabels;
}): FavoriteItem[] {
  const visibleNodes = unlockedFolderIds
    ? hideLockedFolderDescendants(treeNodes, unlockedFolderIds)
    : treeNodes;
  const visibleNodeIdSet = unlockedFolderIds
    ? new Set(visibleNodes.map((node) => node.id))
    : null;

  const noteNodeByResourceId = new Map<string, KnowledgeTreeNode>();
  const mindMapNodeByResourceId = new Map<string, KnowledgeTreeNode>();
  for (const node of treeNodes) {
    if (node.resourceType === "mindmap") {
      mindMapNodeByResourceId.set(node.resourceId, node);
    } else if (node.resourceType === "note") {
      noteNodeByResourceId.set(node.resourceId, node);
    }
  }

  const notebookById = new Map(notebooks.map((nb) => [nb.id, nb]));
  const items: FavoriteItem[] = [];

  for (const note of notes) {
    if (note.isTrashed === 1) continue;
    const node = noteNodeByResourceId.get(note.id);
    // 位于未解锁密码保护目录下的文档一律隐藏，防止在收藏中心旁路泄漏标题或路径。
    if (node && visibleNodeIdSet && !visibleNodeIdSet.has(node.id)) continue;

    const kind = classifyNoteFavoriteKind(note);
    const isLocked = note.isLocked === 1;
    const preview = isLocked
      ? ""
      : noteListPreview(note.contentText || "", {
        mindmap: labels.mindmapPreview,
        diagram: labels.diagramPreview,
      });
    const path = node
      ? resolveTreeNodePath(node, visibleNodes, labels)
      : resolveNotebookFallbackPath(note.notebookId, notebookById, labels.space);

    items.push({
      key: `note:${note.id}`,
      id: note.id,
      source: "note",
      kind,
      noteType: note.noteType ?? null,
      contentFormat: note.contentFormat,
      title: note.title || labels.untitledNote,
      preview,
      path,
      notebookId: note.notebookId,
      colorMark: note.colorMark ?? null,
      isPinned: note.isPinned === 1,
      isLocked,
      isTemplate: false,
      creatorName: note.creatorName ?? null,
      createdAt: note.createdAt || note.updatedAt || "",
      updatedAt: note.updatedAt || note.createdAt || "",
    });
  }

  for (const map of mindMaps) {
    if (!map.starred) continue;
    const node = mindMapNodeByResourceId.get(map.id);
    if (node && visibleNodeIdSet && !visibleNodeIdSet.has(node.id)) continue;

    const path = node
      ? resolveTreeNodePath(node, visibleNodes, labels)
      : labels.space;

    items.push({
      key: `mindmap:${map.id}`,
      id: map.id,
      source: "mindmap",
      kind: "mindmap",
      diagramKind: map.kind ?? "mindmap",
      title: map.title || labels.untitledMindMap,
      preview: "",
      path,
      isPinned: false,
      isLocked: false,
      isTemplate: map.isTemplate === 1,
      creatorName: map.creatorName ?? null,
      createdAt: map.createdAt || map.updatedAt || "",
      updatedAt: map.updatedAt || map.createdAt || "",
    });
  }

  return items;
}

export function countFavoritesByKind(items: FavoriteItem[]): Record<FavoriteFilter, number> {
  const counts: Record<FavoriteFilter, number> = {
    all: items.length,
    note: 0,
    markdown: 0,
    sheet: 0,
    mindmap: 0,
  };
  for (const item of items) {
    counts[item.kind] += 1;
  }
  return counts;
}

export function filterAndSortFavorites(
  items: FavoriteItem[],
  options: {
    filter: FavoriteFilter;
    query: string;
    sort: FavoriteSort;
  },
): FavoriteItem[] {
  const terms = options.query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const filtered = items.filter((item) => {
    if (options.filter !== "all" && item.kind !== options.filter) return false;
    if (terms.length === 0) return true;
    const haystack = `${item.title}\n${item.preview}\n${item.path}\n${item.creatorName || ""}`.toLocaleLowerCase();
    return terms.every((term) => haystack.includes(term));
  });

  return [...filtered].sort((a, b) => {
    switch (options.sort) {
      case "updated_asc":
        return parseTimestamp(a.updatedAt) - parseTimestamp(b.updatedAt) || a.title.localeCompare(b.title);
      case "created_desc":
        return parseTimestamp(b.createdAt) - parseTimestamp(a.createdAt) || a.title.localeCompare(b.title);
      case "title_asc":
        return a.title.localeCompare(b.title) || parseTimestamp(b.updatedAt) - parseTimestamp(a.updatedAt);
      case "updated_desc":
      default:
        return parseTimestamp(b.updatedAt) - parseTimestamp(a.updatedAt) || a.title.localeCompare(b.title);
    }
  });
}
