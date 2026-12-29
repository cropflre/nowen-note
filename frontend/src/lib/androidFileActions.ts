import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import i18n from "i18next";
import { attachmentMediaPlugin } from "./attachmentMediaPlugin";
import { getAttachmentTransferPlugin } from "./attachmentTransferPlugin";
import { getAccessToken } from "./authSession";
import { filenameFromDisposition } from "./contentDisposition";
import { isDeviceStorageFull } from "./deviceStorage";
import { getLocalRepository, newLocalId } from "./localRepository";
import { isAndroidNative, isHarmonyNative, MediaStoreSave as plugin, type NativeSavedFileResult, saveBlobToSystemFile } from "./nativeImageSave";
import { extractAttachmentId, resolveAttachmentAccessUrl } from "./noteAttachmentAccessBridge";
import { toast } from "./toast";

export interface AndroidFileRequest {
  /** 附件编号、blob:/data: 或同一服务器的地址。 */
  url: string;
  filename?: string;
  mimeType?: string;
  /** 除登录信息外还要带给笔记服务器的请求头。 */
  headers?: Record<string, string>;
  /** 服务器最多停多久不传数据；边打包边回答的接口要放宽。 */
  waitMs?: number;
  /** 从服务器取回的进度，total 为 0 表示服务器没有说明大小。 */
  onProgress?: (loaded: number, total: number) => void;
}

interface PreparedFile {
  path: string;
  size: number;
  filename: string;
  mimeType: string;
  dispose: () => Promise<void>;
  /** 页面内生成的 Blob 直接保留，退回旧安装包或系统保存面板时无需经 WebView fetch 重读。 */
  blob?: Blob;
}

const CHUNK_BYTES = 1024 * 1024;
/** 旧安装包只能把整个文件转成 base64 交给系统，再大就可能内存不足。 */
const LEGACY_SAVE_LIMIT = 10 * 1024 * 1024;
const SERVER_WAIT_MS = 60_000;

const saving = new Map<string, Promise<void>>();

class FileActionError extends Error {
  constructor(readonly code: "NOT_DOWNLOADED" | "NETWORK" | "UPDATE_REQUIRED" | "NO_SPACE" | "NO_APP" | "FAILED") { super(code); }
}

/** 没能存到手机，message 可以直接显示给用户。 */
export class AndroidSaveError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

export const canUseAndroidFiles = (): boolean => isAndroidNative() && !isHarmonyNative();

const uriToPath = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, ""));

/** 系统按类型决定扩展名，不认识带 charset 等参数的写法。 */
const plainMimeType = (type: string | undefined): string => (type || "").split(";")[0].trim();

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
    return fetchFromServer(resolved, { ...request, filename, mimeType });
  }
}

/** 原生直接把响应写进缓存目录。旧安装包没有这个方法、或服务器要求跳转时返回 null。 */
async function streamFromServer(url: string, headers: Record<string, string>, request: AndroidFileRequest): Promise<PreparedFile | null> {
  const transfer = getAttachmentTransferPlugin();
  if (!transfer) return null;
  const transferId = newLocalId(), { onProgress } = request;
  const listener = onProgress && await transfer.addListener("progress", (event) => {
    if (event.transferId === transferId) onProgress(event.loaded, event.total);
  });
  try {
    const { status, body, path, size = 0, contentType, contentDisposition } =
      await transfer.downloadExport({ transferId, url, headers, timeoutMs: request.waitMs ?? SERVER_WAIT_MS });
    // 原生不跟随跳转，免得把登录信息带到别的主机。
    if (status >= 300 && status < 400) return null;
    if (status !== 200 || !path) throw refusal(status, body);
    return {
      path, size,
      filename: request.filename || filenameFromDisposition(contentDisposition) || "download",
      mimeType: request.mimeType || plainMimeType(contentType),
      dispose: () => Filesystem.deleteFile({ path: `downloads/${transferId}`, directory: Directory.Cache }).catch(() => undefined),
    };
  } catch (error) {
    if (notImplemented(error)) return null;
    if (error instanceof AndroidSaveError) throw error;
    throw new FileActionError((error as { code?: string } | null)?.code === "STORAGE_WRITE_FAILED" ? "NO_SPACE" : "NETWORK");
  } finally { await listener?.remove(); }
}

/** 服务器拒绝时保留它给的原因和错误码。 */
function refusal(status: number, body: string): Error {
  let payload: { error?: unknown; code?: unknown } | null = null;
  try { payload = JSON.parse(body); } catch { /* 反向代理返回的可能是网页 */ }
  if (typeof payload?.error !== "string" || !payload.error) return new FileActionError("FAILED");
  return new AndroidSaveError(payload.error, typeof payload.code === "string" ? payload.code : `HTTP_${status}`);
}

async function fetchFromServer(url: string, request: AndroidFileRequest): Promise<PreparedFile> {
  const { getBaseUrl } = await import("./api");
  const target = new URL(url, window.location.href), api = new URL(getBaseUrl(), window.location.href);
  // 相对地址在安装包里会指向 https://localhost，要换成真正的服务器。
  if (target.origin === window.location.origin && target.pathname.startsWith("/api/")) {
    target.href = `${api.href.replace(/\/+$/, "")}${target.pathname.slice(4)}${target.search}`;
  }
  const token = getAccessToken(), own = target.origin === api.origin;
  const headers: Record<string, string> = own ? { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...request.headers } : {};
  const streamed = await streamFromServer(target.href, headers, request);
  if (streamed) return streamed;
  let response: Response;
  try {
    response = await fetch(target.href, { headers });
  } catch { throw new FileActionError("NETWORK"); }
  if (!response.ok) throw refusal(response.status, await response.text().catch(() => ""));
  return prepareBlob(await response.blob(), request.filename || filenameFromDisposition(response.headers.get("Content-Disposition")) || "download", request.mimeType || "");
}

async function prepareBlob(blob: Blob, filename: string, mimeType: string): Promise<PreparedFile> {
  return { ...await writeTemporary(blob), size: blob.size, filename, mimeType: plainMimeType(mimeType || blob.type), blob };
}

async function prepare(request: AndroidFileRequest, content?: Promise<Blob>): Promise<PreparedFile> {
  const id = extractAttachmentId(request.url);
  if (id) return prepareAttachment(id, request);
  const local = localFilePath(request.url);
  if (local) return { path: local, size: 0, filename: request.filename || "attachment", mimeType: request.mimeType || "", dispose: keep };
  return content ? prepareBlob(await content, request.filename || "download", request.mimeType || "") : fetchFromServer(request.url, request);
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
  toast.error(error instanceof AndroidSaveError ? error.message : i18n.t(`androidFiles.${code}`), code === "NO_APP" ? 6000 : 4000,
    code === "NO_APP" && retrySave ? { label: i18n.t("androidFiles.save"), onClick: retrySave } : undefined);
}

async function saveWithOldInstaller(file: PreparedFile): Promise<NativeSavedFileResult> {
  let blob = file.blob;
  if (!blob) {
    const response = await fetch(Capacitor.convertFileSrc(`file://${file.path}`));
    if (!response.ok) throw new FileActionError("FAILED");
    blob = await response.blob();
  }
  if (blob.size > LEGACY_SAVE_LIMIT) throw new FileActionError("UPDATE_REQUIRED");
  return saveBlobToSystemFile({ blob, fileName: file.filename, mimeType: file.mimeType || "application/octet-stream" });
}

function notifySaved(saved: NativeSavedFileResult & { mimeType?: string }, fallbackMimeType: string): void {
  if (!saved.success || !saved.uri?.trim()) throw new FileActionError("FAILED");
  toast.success(i18n.t("androidFiles.saved"), 5000, {
    label: i18n.t("androidFiles.open"),
    onClick: () => {
      void plugin.openUri({ uri: saved.uri, mimeType: saved.mimeType || fallbackMimeType || "*/*" }).catch(() => report(new FileActionError("NO_APP")));
    },
  });
}

async function fallbackToSystemPicker(
  blob: Blob,
  fileName: string,
  mimeType: string,
  originalError: unknown,
): Promise<NativeSavedFileResult> {
  if (isDeviceStorageFull(originalError) || blob.size > LEGACY_SAVE_LIMIT) throw originalError;
  try {
    const fallback = await saveBlobToSystemFile({
      blob,
      fileName,
      mimeType: mimeType || "application/octet-stream",
    });
    if (fallback && (fallback.canceled || fallback.uri)) return fallback;
  } catch (fallbackError) {
    if (isDeviceStorageFull(fallbackError)) throw fallbackError;
  }
  throw originalError;
}

/** 用户取消时返回 false，失败时抛错。 */
async function store(request: AndroidFileRequest, content?: Promise<Blob>): Promise<boolean> {
  let file: PreparedFile | null = null;
  try {
    if (content) {
      const resolvedBlob = await content;
      const filename = request.filename || "download";
      const mimeType = plainMimeType(request.mimeType || resolvedBlob.type);
      try {
        file = await prepareBlob(resolvedBlob, filename, mimeType);
      } catch (error) {
        const fallback = await fallbackToSystemPicker(resolvedBlob, filename, mimeType, error);
        if (fallback.canceled) return false;
        notifySaved(fallback, mimeType);
        return true;
      }
    } else {
      file = await prepare(request);
    }
    const { path, filename: displayName, mimeType } = file;
    const result = await plugin.saveToDownloads({ path, displayName, mimeType }).catch(async (error) => {
      if (isDeviceStorageFull(error)) throw error;
      if (notImplemented(error)) {
        // 热更新的新页面可能跑在没有这个方法的旧安装包上。
        if (file!.size > LEGACY_SAVE_LIMIT) throw new FileActionError("UPDATE_REQUIRED");
        return saveWithOldInstaller(file!);
      }
      // 定制 ROM 的 MediaStore.Downloads 拒绝写入（或旧安装包尚无原生 SAF 回退）时，
      // 10 MB 以内直接退回系统保存面板（ACTION_CREATE_DOCUMENT），避免直接报错。
      const canFallback = file!.blob ? file!.blob.size <= LEGACY_SAVE_LIMIT : file!.size > 0 && file!.size <= LEGACY_SAVE_LIMIT;
      if (canFallback) {
        try {
          const fallback = await saveWithOldInstaller(file!);
          if (fallback && (fallback.canceled || fallback.uri)) return fallback;
        } catch (fallbackError) {
          if (isDeviceStorageFull(fallbackError)) throw fallbackError;
        }
      }
      throw error;
    });
    if (result.canceled) return false;
    notifySaved(result, mimeType);
    return true;
  } finally { await file?.dispose(); }
}

async function storeOrExplain(request: AndroidFileRequest, content?: Promise<Blob>): Promise<boolean> {
  try {
    return await store(request, content);
  } catch (error) {
    if (error instanceof AndroidSaveError) throw error;
    const code = errorCode(error);
    throw new AndroidSaveError(i18n.t(`androidFiles.${code}`), code);
  }
}

/** 保存页面里生成的文档。用户取消时返回 false，失败时抛出 AndroidSaveError。 */
export const saveGeneratedAndroidFile = (blob: Blob, filename: string, mimeType: string): Promise<boolean> =>
  storeOrExplain({ url: "blob:generated", filename, mimeType }, Promise.resolve(blob));

/** 把服务器上现成的文件存到手机，几百 MB 也不经过页面内存。用户取消时返回 false，失败时抛出 AndroidSaveError。 */
export const saveServerAndroidFile = (request: AndroidFileRequest): Promise<boolean> => storeOrExplain(request);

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
