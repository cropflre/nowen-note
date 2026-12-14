import type { MindMapData, MindMapNode } from "@/types";

function collectIds(node: MindMapNode, ids: Set<string>): Set<string> {
  ids.add(node.id);
  for (const child of node.children || []) collectIds(child, ids);
  return ids;
}

/** 节点被删除后，关系线和外框不再指向它；外框剩不足两个节点时一并去掉。没有变化时返回原对象。 */
export function pruneMindMapReferences(data: MindMapData): MindMapData {
  if (!data.relations?.length && !data.boundaries?.length) return data;
  const ids = collectIds(data.root, new Set<string>());
  const relations = data.relations?.filter((relation) => ids.has(relation.fromId) && ids.has(relation.toId));
  let boundaryChanged = false;
  const boundaries = data.boundaries?.flatMap((boundary) => {
    if (!Array.isArray(boundary.nodeIds)) return [boundary];
    const nodeIds = boundary.nodeIds.filter((id) => ids.has(id));
    if (nodeIds.length === boundary.nodeIds.length) return [boundary];
    boundaryChanged = true;
    return nodeIds.length >= 2 ? [{ ...boundary, nodeIds }] : [];
  });
  if (relations?.length === data.relations?.length && !boundaryChanged) return data;
  return {
    ...data,
    ...(relations ? { relations } : {}),
    ...(boundaries ? { boundaries } : {}),
  };
}
