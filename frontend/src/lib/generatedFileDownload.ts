import { saveAs } from "file-saver";
import { canUseAndroidFiles, saveGeneratedAndroidFile, saveServerAndroidFile } from "./androidFileActions";
import { api, getBaseUrl } from "./api";
import { isHarmonyNative, saveBlobToSystemFile } from "./nativeImageSave";

/** 手机上可以在系统的保存面板里取消，取消不算失败，也不能提示导出成功。 */
export type ExportResult = boolean | "canceled";

/** 手机上直接存到本机，页面里没有浏览器下载。 */
export const savesGeneratedFilesOnDevice = (): boolean => isHarmonyNative() || canUseAndroidFiles();

/**
 * 把页面里生成的 PDF、Word 交给用户，用户取消保存时返回 false，失败时抛出原因。
 * 手机直接存到本机；其余平台先暂存到服务端再用真实下载地址，避免浏览器扩展拦截 Blob。
 */
export async function downloadGeneratedFile(blob: Blob, fileName: string, mimeType: string): Promise<boolean> {
  if (isHarmonyNative()) return !(await saveBlobToSystemFile({ blob, fileName, mimeType })).canceled;
  if (canUseAndroidFiles()) return saveGeneratedAndroidFile(blob, fileName, mimeType);
  const staged = await api.stageGeneratedExport(blob, fileName);
  api.downloadMarkdownExport(staged.downloadToken, staged.filename);
  return true;
}

/** 保存页面里生成的文本类文件：手机存好才返回，其余平台交给浏览器下载。 */
export async function saveGeneratedFile(blob: Blob, fileName: string): Promise<ExportResult> {
  // 系统按类型决定扩展名，不认识带 charset 的写法。
  if (savesGeneratedFilesOnDevice()) return (await downloadGeneratedFile(blob, fileName, blob.type.split(";")[0])) || "canceled";
  saveAs(blob, fileName);
  return true;
}

/** 下载服务端已经打好的导出文件：手机直接写到本机，存好才返回，其余平台交给浏览器下载。 */
export async function downloadServerExport(
  token: string, fileName?: string, onProgress?: (loaded: number, total: number) => void,
): Promise<ExportResult> {
  if (canUseAndroidFiles()) {
    const url = `${getBaseUrl()}/export/download/${encodeURIComponent(token)}`;
    return (await saveServerAndroidFile({ url, filename: fileName, onProgress })) || "canceled";
  }
  api.downloadMarkdownExport(token, fileName);
  return true;
}
