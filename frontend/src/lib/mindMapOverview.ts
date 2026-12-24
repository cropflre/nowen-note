import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { hideLockedFolderDescendants, isFolderUnlocked } from "@/lib/knowledgeTreePassword";
import { getMobileKnowledgeTreeAncestors, type MobileKnowledgeTreeRecentEntry } from "@/lib/mobileKnowledgeTree";
import type { MindMapListItem } from "@/types";

export type MindMapOverviewFilter = "all" | "recent" | "starred";
type PathLabels = { space: string; shared: string };
const DEFAULT_PATH_LABELS: PathLabels = { space: "当前空间", shared: "共享给我" };

function overviewPath(node: KnowledgeTreeNode | undefined, nodes: KnowledgeTreeNode[], labels: PathLabels): string {
  const ancestors = getMobileKnowledgeTreeAncestors(node, nodes);
  return ancestors.length
    ? ancestors.map((ancestor) => ancestor.title).join(" / ")
    : node?.sharedRootId ? labels.shared : labels.space;
}

export function buildMindMapOverviewItems(
  maps: MindMapListItem[],
  nodes: KnowledgeTreeNode[],
  recentEntries: MobileKnowledgeTreeRecentEntry[],
  query: string,
  filter: MindMapOverviewFilter,
  unlockedFolderIds?: Set<string>,
  labels: PathLabels = DEFAULT_PATH_LABELS,
): Array<{ map: MindMapListItem; path: string; openedAt: number }> {
  const visibleNodes = unlockedFolderIds ? hideLockedFolderDescendants(nodes, unlockedFolderIds) : nodes;
  const visibleNodeIdSet = unlockedFolderIds ? new Set(visibleNodes.map((node) => node.id)) : null;
  const nodeByResourceId = new Map(nodes.filter((node) => node.resourceType === "mindmap")
    .map((node) => [node.resourceId, node]));
  const openedAtByNodeId = new Map(recentEntries.map((entry) => [entry.nodeId, entry.openedAt]));
  const keyword = query.trim().toLocaleLowerCase();

  return maps.flatMap((map) => {
    const node = nodeByResourceId.get(map.id);
    if (node && visibleNodeIdSet && !visibleNodeIdSet.has(node.id)) return [];
    const path = overviewPath(node, visibleNodes, labels);
    const openedAt = openedAtByNodeId.get(node?.id || `mindmap:${map.id}`) || 0;
    if (keyword && !`${map.title} ${path}`.toLocaleLowerCase().includes(keyword)) return [];
    if (filter === "recent" && !openedAt) return [];
    if (filter === "starred" && !map.starred) return [];
    return [{ map, path, openedAt }];
  }).sort((a, b) => (
    (filter === "recent" ? b.openedAt - a.openedAt : Date.parse(b.map.updatedAt) - Date.parse(a.map.updatedAt))
    || a.map.title.localeCompare(b.map.title)
  ));
}

export function getMindMapCreationLocations(
  nodes: KnowledgeTreeNode[],
  unlockedFolderIds: Set<string> = new Set(),
  labels: PathLabels = DEFAULT_PATH_LABELS,
): Array<{ id: string; path: string }> {
  const visibleNodes = hideLockedFolderDescendants(nodes, unlockedFolderIds);
  return visibleNodes
    .filter((node) => node.nodeType === "folder" && node.access.capabilities.canCreate && isFolderUnlocked(node, unlockedFolderIds))
    .map((node) => {
      const ancestors = getMobileKnowledgeTreeAncestors(node, visibleNodes);
      const path = [labels.space, ...(ancestors.length ? ancestors.map((ancestor) => ancestor.title) : node.sharedRootId ? [labels.shared] : []), node.title].join(" / ");
      return { id: node.id, path };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}
