import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import i18n from "i18next";
import { attachmentMediaPlugin } from "./attachmentMediaPlugin";
import { getAccessToken } from "./authSession";
import { isDeviceStorageFull } from "./deviceStorage";
import { getLocalRepository, newLocalId } from "./localRepository";
import { isAndroidNative, isHarmonyNative, MediaStoreSave as plugin, saveBlobToSystemFile } from "./nativeImageSave";
import { extractAttachmentId, resolveAttachmentAccessUrl } from "./noteAttachmentAccessBridge";
import { toast } from "./toast";

export interface AndroidFileRequest {
  /** 附件编号、blob:/data: 或同一服务器的地址。 */
  url: string;
  filename?: string;
  mimeType?: string;
}

interface PreparedFile { path: string; size: number; filename: string; mimeType: string; dispose: () => Promise<void> }

const CHUNK_BYTES = 1024 * 1024;
/** 旧安装包只能把整个文件转成 base64 交给系统，再大就可能内存不足。 */
const LEGACY_SAVE_LIMIT = 10 * 1024 * 1024;

const saving = new Map<string, Promise<void>>();

class FileActionError extends Error {
  constructor(readonly code: "NOT_DOWNLOADED" | "NETWORK" | "UPDATE_REQUIRED" | "NO_SPACE" | "NO_APP" | "FAILED") { super(code); }
}

export const canUseAndroidFiles = (): boolean => isAndroidNative() && !isHarmonyNative();

const uriToPath = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, ""));

/** Capacitor 把 file:// 换成 https://localhost/_capacitor_file_/…，这里换回磁盘路径。 */
export function localFilePath(url: string): string | null {
  try {
    const { hostname, pathname } = new URL(url, window.location.href);
    const at = pathname.indexOf("/_capacitor_file_/");
    return hostname === "localhost" && at >= 0 ? decodeURIComponent(pathname.slice(at + "/_capacitor_file_".length)) : null;
  } catch { return null; }
}

const base64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

async function writeTemporary(blob: Blob): Promise<{ path: string; dispose: () => Promise<void> }> {
  const file = { path: `downloads/${newLocalId()}`, directory: Directory.Cache };
  const dispose = () => Filesystem.deleteFile(file).catch(() => undefined);
  try {
    await Filesystem.writeFile({ ...file, data: await base64(blob.slice(0, CHUNK_BYTES)), recursive: true });
    for (let offset = CHUNK_BYTES; offset < blob.size; offset += CHUNK_BYTES) {
      await Filesystem.appendFile({ ...file, data: await base64(blob.slice(offset, offset + CHUNK_BYTES)) });
    }
    return { path: uriToPath((await Filesystem.getUri(file)).uri), dispose };
  } catch (error) { await dispose(); throw error; }
}

const keep = async () => undefined;

async function attachmentRecord(id: string) {
  const { api } = await import("./api");
  return api.files.get(id).catch(() => null);
}

async function prepareAttachment(id: string, request: AndroidFileRequest): Promise<PreparedFile> {
  await getLocalRepository()?.attachments.resolveUrl(id).catch(() => null);
  let resolved = resolveAttachmentAccessUrl(`/api/attachments/${id}?download=1`);
  const record = request.filename ? null : await attachmentRecord(id);
  const filename = request.filename || record?.filename || id, mimeType = request.mimeType || record?.mimeType || "";
  const local = localFilePath(resolved);
  if (local) return { path: local, size: record?.size ?? 0, filename, mimeType, dispose: keep };
  if (navigator.onLine === false) throw new FileActionError("NOT_DOWNLOADED");
  if (!/[?&]sig=/.test(resolved)) {
    const signed = (record ?? await attachmentRecord(id))?.accessUrls?.[id];
    if (signed) { const { getBaseUrl } = await import("./api"); resolved = new URL(signed, new URL(getBaseUrl(), window.location.href)).href; }
  }
  try {
    const cached = await attachmentMediaPlugin.prepare({ attachmentId: id, url: resolved });
    return { path: uriToPath(cached.uri), size: cached.size, filename, mimeType, dispose: keep };
  } catch {
    // 带路径前缀的服务器或超过缓存上限时，退回带登录信息取回。
    return prepareBlob(await fetchFromServer(resolved), filename, mimeType);
  }
}

async function fetchFromServer(url: string): Promise<Blob> {
  const { getBaseUrl } = await import("./api");
  const target = new URL(url, window.location.href), api = new URL(getBaseUrl(), window.location.href);
  // 相对地址在安装包里会指向 https://localhost，要换成真正的服务器。
  if (target.origin === window.location.origin && target.pathname.startsWith("/api/")) {
    target.href = `${api.href.replace(/\/+$/, "")}${target.pathname.slice(4)}${target.search}`;
  }
  const token = getAccessToken();
  let response: Response;
  try {
    response = await fetch(target.href, target.origin === api.origin && token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
  } catch { throw new FileActionError("NETWORK"); }
  if (!response.ok) throw new FileActionError("FAILED");
  return response.blob();
}

async function prepareBlob(blob: Blob, filename: string, mimeType: string): Promise<PreparedFile> {
  return { ...await writeTemporary(blob), size: blob.size, filename, mimeType: mimeType || blob.type };
}

async function prepare(request: AndroidFileRequest, content?: Promise<Blob>): Promise<PreparedFile> {
  const id = extractAttachmentId(request.url);
  if (id) return prepareAttachment(id, request);
  const local = localFilePath(request.url);
  if (local) return { path: local, size: 0, filename: request.filename || "attachment", mimeType: request.mimeType || "", dispose: keep };
  return prepareBlob(await (content ?? fetchFromServer(request.url)), request.filename || "download", request.mimeType || "");
}

function errorCode(error: unknown): FileActionError["code"] {
  if (error instanceof FileActionError) return error.code;
  const code = (error as { code?: string } | null)?.code;
  if (code === "NO_APP") return code;
  return isDeviceStorageFull(error) ? "NO_SPACE" : "FAILED";
}

const notImplemented = (error: unknown) => {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === "UNIMPLEMENTED" || /not implemented/i.test(message || "");
};

function report(error: unknown, retrySave?: () => void): void {
  const code = errorCode(error);
  toast.error(i18n.t(`androidFiles.${code}`), code === "NO_APP" ? 6000 : 4000,
    code === "NO_APP" && retrySave ? { label: i18n.t("androidFiles.save"), onClick: retrySave } : undefined);
}

async function saveWithOldInstaller(file: PreparedFile): Promise<{ canceled?: boolean; uri: string; displayName?: string }> {
  const blob = await fetch(Capacitor.convertFileSrc(`file://${file.path}`)).then((response) => response.blob());
  if (blob.size > LEGACY_SAVE_LIMIT) throw new FileActionError("UPDATE_REQUIRED");
  return saveBlobToSystemFile({ blob, fileName: file.filename, mimeType: file.mimeType || "application/octet-stream" });
}

/** 用户取消时返回 false，失败时抛错。 */
async function store(request: AndroidFileRequest, content?: Promise<Blob>): Promise<boolean> {
  let file: PreparedFile | null = null;
  try {
    file = await prepare(request, content);
    const { path, filename: displayName, mimeType } = file;
    const result = await plugin.saveToDownloads({ path, displayName, mimeType }).catch((error) => {
      if (!notImplemented(error)) throw error;
      // 热更新的新页面可能跑在没有这个方法的旧安装包上。
      if (file!.size > LEGACY_SAVE_LIMIT) throw new FileActionError("UPDATE_REQUIRED");
      return saveWithOldInstaller(file!);
    });
    if (result.canceled) return false;
    const saved = result as { uri: string; mimeType?: string };
    toast.success(i18n.t("androidFiles.saved"), 5000, {
      label: i18n.t("androidFiles.open"),
      onClick: () => { void plugin.openUri({ uri: saved.uri, mimeType: saved.mimeType || mimeType || "*/*" }).catch(() => report(new FileActionError("NO_APP"))); },
    });
    return true;
  } finally { await file?.dispose(); }
}

/** 保存页面里生成的文档。用户取消时返回 false，失败时抛出可以直接显示的原因。 */
export async function saveGeneratedAndroidFile(blob: Blob, filename: string, mimeType: string): Promise<boolean> {
  try {
    return await store({ url: "blob:generated", filename, mimeType }, Promise.resolve(blob));
  } catch (error) { throw new Error(i18n.t(`androidFiles.${errorCode(error)}`)); }
}

/** 存到「下载/Nowen Note」。同一个文件正在保存时，重复点击不再发起第二次。 */
export function saveAndroidFile(request: AndroidFileRequest, content?: Promise<Blob>): Promise<void> {
  const key = extractAttachmentId(request.url) || request.url;
  const running = saving.get(key);
  if (running) return running;
  const task = store(request, content).then(() => undefined, (error) => report(error)).finally(() => saving.delete(key));
  saving.set(key, task);
  return task;
}

/** 用其他应用打开，或通过系统面板分享。 */
export async function handOverAndroidFile(action: "open" | "share", request: AndroidFileRequest): Promise<void> {
  let file: PreparedFile | null = null;
  try {
    file = await prepare(request);
    const options = { path: file.path, displayName: file.filename, mimeType: file.mimeType };
    await (action === "open" ? plugin.openPath(options) : plugin.sharePath(options)).catch((error) => {
      throw notImplemented(error) ? new FileActionError("UPDATE_REQUIRED") : error;
    });
  } catch (error) {
    report(error, () => { void saveAndroidFile(request); });
  } finally { await file?.dispose(); }
}
