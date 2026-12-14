import type { AiProvenance } from "@/lib/aiContentProvenance";
import { addAiImageMetadata } from "@/lib/aiExportMetadata";
import { assertExportCanvasHasContent, EXPORT_CANVAS_CONTENT_ERROR } from "@/lib/exportCanvasGuard";
import { downloadBlob } from "@/lib/mindmapExport";
import { isAndroidNative, isHarmonyNative, saveBlobToSystemFile } from "@/lib/nativeImageSave";

/** 安卓和鸿蒙的 WebView 不处理 blob 下载，改用系统的文件保存。 */
export async function saveExportFile(blob: Blob, fileName: string): Promise<void> {
  if (isAndroidNative() || isHarmonyNative()) {
    await saveBlobToSystemFile({ blob, fileName, mimeType: blob.type.split(";")[0] });
  } else {
    downloadBlob(blob, fileName);
  }
}

/** 把自包含的 SVG 画成 PNG。画不出内容时抛错，不给用户一张空白图。 */
export async function svgToPngBlob(
  svg: { svgContent: string; width: number; height: number },
  exportType: string,
  provenance: AiProvenance | null,
): Promise<Blob> {
  const { svgContent, width, height } = svg;
  // 浏览器单边画布上限约 16384 像素，超大的图降低倍率而不是导出空白。
  const scale = Math.min(2, 16000 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(EXPORT_CANVAS_CONTENT_ERROR);
  const url = URL.createObjectURL(new Blob([svgContent], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const img = new window.Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error(EXPORT_CANVAS_CONTENT_ERROR));
      img.src = url;
    });
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
  } finally {
    URL.revokeObjectURL(url);
  }
  assertExportCanvasHasContent(canvas, exportType);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob?.size) throw new Error(EXPORT_CANVAS_CONTENT_ERROR);
  return addAiImageMetadata(blob, provenance);
}
