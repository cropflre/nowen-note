import { useMemo } from "react";
import { ImageOff, Workflow } from "lucide-react";
import { isFlowchartData } from "@/lib/diagram/flowData";
import { buildMindMapSnapshot, renderMindMapSnapshotBody } from "@/lib/mindMapSnapshot";
import type { MindMapData } from "@/types";

/** 视野至少这么大：只有一两个节点的图按原比例画，不放大撑满。 */
const MIN_WIDTH = 420;
const MIN_HEIGHT = 240;

function renderThumbnail(data: MindMapData): { viewBox: string; body: string } | null {
  try {
    const snapshot = buildMindMapSnapshot(data, { padding: 16 });
    const { minX, minY, width, height } = snapshot.bounds;
    const viewWidth = Math.max(width, MIN_WIDTH);
    const viewHeight = Math.max(height, MIN_HEIGHT);
    return {
      viewBox: `${minX - (viewWidth - width) / 2} ${minY - (viewHeight - height) / 2} ${viewWidth} ${viewHeight}`,
      // 画布靠这个属性认节点，缩略图里的不能被当成正在编辑的图。
      body: renderMindMapSnapshotBody(snapshot, { nodeStyle: data.appearance?.nodeStyle }).replace(/ data-mindmap-node-id="[^"]*"/g, ""),
    };
  } catch {
    return null;
  }
}

/** 用静态快照渲染器现场画的缩略图，不存图片。 */
export default function DiagramThumbnail({ data }: { data: MindMapData }) {
  const thumbnail = useMemo(() => renderThumbnail(data), [data]);
  if (!thumbnail) return <ImageOff size={20} className="text-tx-tertiary" aria-hidden="true" />;
  if (!thumbnail.body && isFlowchartData(data)) return <Workflow size={24} className="text-tx-tertiary" aria-hidden="true" />;
  return (
    <svg
      viewBox={thumbnail.viewBox}
      // 快照的线宽不随缩放变细，缩到这么小会显得很粗。
      className="h-full w-full text-tx-primary [&_[vector-effect]]:[stroke-width:0.9]"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: thumbnail.body }}
    />
  );
}
