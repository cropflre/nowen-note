import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { hideLockedFolderDescendants, isFolderUnlocked } from "@/lib/knowledgeTreePassword";
import { buildMobileKnowledgeTreePath, type MobileKnowledgeTreeRecentEntry } from "@/lib/mobileKnowledgeTree";
import type { MindMapListItem } from "@/types";

export type MindMapOverviewFilter = "all" | "recent" | "starred";

export function buildMindMapOverviewItems(
  maps: MindMapListItem[],
  nodes: KnowledgeTreeNode[],
  recentEntries: MobileKnowledgeTreeRecentEntry[],
  query: string,
  filter: MindMapOverviewFilter,
  unlockedFolderIds?: Set<string>,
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
    const path = node ? buildMobileKnowledgeTreePath(node, visibleNodes) : "当前空间";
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
): Array<{ id: string; path: string }> {
  const visibleNodes = hideLockedFolderDescendants(nodes, unlockedFolderIds);
  return visibleNodes
    .filter((node) => node.nodeType === "folder" && node.access.capabilities.canCreate && isFolderUnlocked(node, unlockedFolderIds))
    .map((node) => {
      const parentPath = buildMobileKnowledgeTreePath(node, visibleNodes);
      return { id: node.id, path: `当前空间 / ${parentPath === "当前空间" ? "" : `${parentPath} / `}${node.title}` };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}
