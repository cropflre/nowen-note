import type { FlowDiagram, FlowEdge, FlowNode } from "@/types";
import { resolveFlowShape } from "./shapes";

/** Mermaid 的引号文字里，这些字符要写成实体，否则会截断或被当成 HTML。 */
function escapeMermaid(text: string): string {
  return text
    .replace(/#/g, "#35;")
    .replace(/&/g, "#amp;")
    .replace(/"/g, "#quot;")
    .replace(/</g, "#lt;")
    .replace(/>/g, "#gt;")
    .replace(/`/g, "#96;")
    .replace(/\r\n?|\n/g, "<br/>");
}

function renderNode(node: FlowNode, id: string): string {
  const text = `"${escapeMermaid(node.text) || " "}"`;
  switch (resolveFlowShape(node.shape)) {
    case "terminator": return `${id}([${text}])`;
    case "decision": return `${id}{${text}}`;
    case "data": return `${id}[/${text}/]`;
    default: return `${id}[${text}]`;
  }
}

function renderLink(edge: FlowEdge): string {
  const arrow = edge.arrow ?? "end";
  const line = edge.line === "dashed"
    ? arrow === "none" ? "-.-" : "-.->"
    : arrow === "none" ? "---" : "-->";
  return `${arrow === "both" ? "<" : ""}${line}${edge.label ? `|"${escapeMermaid(edge.label)}"|` : ""}`;
}

/** 转成 Mermaid flowchart。只保留形状、文字和连线，位置和颜色不带过去。 */
export function flowDiagramToMermaid(diagram: FlowDiagram): string {
  const ids = new Map(diagram.nodes.map((node, index) => [node.id, `n${index + 1}`]));
  const horizontal = diagram.edges.filter((edge) => edge.from.side === "left" || edge.from.side === "right").length;
  return [
    `flowchart ${horizontal * 2 > diagram.edges.length ? "LR" : "TD"}`,
    ...diagram.nodes.map((node) => `  ${renderNode(node, ids.get(node.id)!)}`),
    ...diagram.edges.map((edge) => `  ${ids.get(edge.from.nodeId)} ${renderLink(edge)} ${ids.get(edge.to.nodeId)}`),
  ].join("\n");
}
