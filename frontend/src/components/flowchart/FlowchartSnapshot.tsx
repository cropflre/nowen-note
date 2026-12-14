import { useMemo } from "react";
import { buildMindMapSnapshot, mindMapSnapshotToSvg } from "@/lib/mindMapSnapshot";
import type { MindMapData } from "@/types";

/** 流程图的静态只读视图。 */
export default function FlowchartSnapshot({ data, title }: { data: MindMapData; title: string }) {
  const svg = useMemo(
    () => mindMapSnapshotToSvg(buildMindMapSnapshot(data, { maxNodes: Infinity }), { title }),
    [data, title],
  );
  return (
    <div
      className="min-w-0 flex-1 overflow-hidden p-3 text-tx-primary"
      data-flowchart-snapshot="true"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
