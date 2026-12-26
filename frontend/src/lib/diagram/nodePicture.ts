import { api, resolveAttachmentUrl } from "@/lib/api";
import type { MindMapData, MindMapNode } from "@/types";
import { isFlowchartData } from "./flowData";
import { isNodeImage, nodePicture } from "./nodeContent";

export async function nodePictureUrl(id: string) {
  const detail = await api.mindMapFiles.get(id);
  if (detail.contentPending || !isNodeImage(detail)) throw new Error("Image unavailable");
  return resolveAttachmentUrl(detail.url);
}

/** 导出只嵌入重新绘制的像素，不把签名地址或用户提供的 SVG 写进文件。 */
export async function exportNodePictures(data: MindMapData, errorMessage: string) {
  const images = new Map<string, string>();
  if (isFlowchartData(data)) return images;
  const visit = async (node: MindMapNode) => {
    const file = nodePicture(node.attachments);
    if (file && !file.previewHidden && !images.has(file.id)) {
      try {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.src = await nodePictureUrl(file.id);
        await img.decode();
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error();
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        const url = canvas.toDataURL("image/png");
        if (!url.startsWith("data:image/png;base64,")) throw new Error();
        images.set(file.id, url);
      } catch {
        throw new Error(errorMessage + " · " + file.name);
      }
    }
    if (!node.collapsed) for (const child of node.children ?? []) await visit(child);
  };
  await visit(data.root);
  return images;
}
