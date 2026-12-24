import { canUseAndroidFiles, saveGeneratedAndroidFile } from "./androidFileActions";
import { api } from "./api";
import { isHarmonyNative, saveBlobToSystemFile } from "./nativeImageSave";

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
