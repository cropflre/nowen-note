import type { FlowDiagram } from "@/types";

export type FlowMatch = { kind: "node" | "edge"; id: string };

/** 节点按文字、备注、链接匹配，连线按文字匹配；结果按节点、连线的先后排列。 */
export function searchFlowDiagram(diagram: FlowDiagram, query: string): FlowMatch[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return [];
  const hit = (...values: Array<string | undefined>) => values.some((value) => value?.toLowerCase().includes(keyword));
  return [
    ...diagram.nodes.filter((node) => hit(node.text, node.note, node.link)).map((node) => ({ kind: "node" as const, id: node.id })),
    ...diagram.edges.filter((edge) => hit(edge.label)).map((edge) => ({ kind: "edge" as const, id: edge.id })),
  ];
}
