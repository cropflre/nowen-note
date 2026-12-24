import i18n from "i18next";

import { api, getServerUrl } from "./api";
import { getAccessToken } from "./authSession";
import { uploadFailureMessage } from "./failedUploads";
import { getLocalRepository } from "./localRepository";
import { isMobileLocalMode } from "./mobileLocalMode";
import {
  PLUGIN_CONTRIBUTIONS_CHANGED_EVENT,
  PLUGIN_IMAGE_UPLOAD_HANDLER_CHANGED_EVENT,
  pluginApi,
  type ActiveImageUploadHandler,
} from "./pluginApi";
import { toast } from "./toast";
import {
  emitMediaUploadLifecycle,
  isPendingUpload,
  resolveMediaUploadLifecycleFile,
} from "./mediaUploadLifecycle";
import {
  isElectronFullLocalRuntime,
  shouldRejectRemoteOffline,
  uploadErrorMetadata,
  UploadRequestError,
  type UploadErrorCode,
} from "./uploadRequest";

export interface ImageUploadOptions {
  /** 图片文件 */
  file: File | Blob;
  /** 文件名 */
  filename: string;
  /** 关联笔记 ID */
  noteId?: string;
  /** 上传来源 */
  source?: "editor" | "markdown" | "paste" | "drag-drop";
  signal?: AbortSignal;
}

export interface ImageUploadResult {
  success: boolean;
  /** 最终可访问的图片 URL（内置附件或外部图床插件返回） */
  url?: string;
  /** 文件名 */
  filename?: string;
  /** 上传目标：内置附件存储或已激活的图床插件 */
  target?: "local" | "plugin";
  /** 附件 ID（仅内置附件返回） */
  attachmentId?: string;
  /** 已存到手机，还没传到服务器。 */
  pendingUpload?: boolean;
  error?: string;
  errorCode?: UploadErrorCode;
  retryable?: boolean;
  /** 失败时的原始错误，用来判断能不能自动重传。 */
  failure?: unknown;
}

const ACTIVE_HANDLER_CACHE_TTL_MS = 30_000;
let cachedActiveHandler: { value: ActiveImageUploadHandler | null; expiresAt: number } | null = null;
let inFlightActiveHandler: Promise<ActiveImageUploadHandler | null> | null = null;

export function invalidateActiveImageUploadHandlerCache(): void {
  cachedActiveHandler = null;
  inFlightActiveHandler = null;
}

if (typeof window !== "undefined") {
  window.addEventListener(PLUGIN_IMAGE_UPLOAD_HANDLER_CHANGED_EVENT, invalidateActiveImageUploadHandlerCache);
  window.addEventListener(PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, invalidateActiveImageUploadHandlerCache);
  window.addEventListener("nowen:token-changed", invalidateActiveImageUploadHandlerCache);
}

async function resolveActiveImageUploadHandler(): Promise<ActiveImageUploadHandler | null> {
  if (isMobileLocalMode() || !getAccessToken()) return null;
  const now = Date.now();
  if (cachedActiveHandler && cachedActiveHandler.expiresAt > now) {
    return cachedActiveHandler.value;
  }
  if (!inFlightActiveHandler) {
    inFlightActiveHandler = pluginApi.imageUploadHandlers()
      .then((response) => {
        const active = response?.active?.pluginId && response?.active?.handlerId ? response.active : null;
        cachedActiveHandler = { value: active, expiresAt: Date.now() + ACTIVE_HANDLER_CACHE_TTL_MS };
        return active;
      })
      .catch(() => null)
      .finally(() => {
        inFlightActiveHandler = null;
      });
  }
  return inFlightActiveHandler;
}

function browserOnlineState(): boolean | undefined {
  return typeof navigator === "undefined" ? undefined : navigator.onLine;
}

function isDesktopFullLocalRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return isElectronFullLocalRuntime(
    getServerUrl(),
    Boolean((window as any).nowenDesktop?.isDesktop),
  );
}

function asFile(file: File | Blob, filename: string): File {
  if (file instanceof File) return file;
  return new File([file], filename, {
    type: file.type || "application/octet-stream",
    lastModified: Date.now(),
  });
}

function failedResult(prefix: string, error: unknown): ImageUploadResult {
  const metadata = uploadErrorMetadata(error);
  return {
    success: false,
    error: `${prefix}: ${metadata.message}`,
    errorCode: metadata.code,
    retryable: metadata.retryable,
    failure: error,
  };
}

function offlineResult(message: string): ImageUploadResult {
  return {
    success: false,
    error: message,
    errorCode: "OFFLINE",
    retryable: true,
    failure: new UploadRequestError(message, { code: "OFFLINE" }),
  };
}

/**
 * 统一图片上传。
 *
 * 默认写入 Nowen 内置附件存储（本地磁盘、S3、R2 或 MinIO）；
 * 若用户显式启用了图片上传插件处理器（外部图床扩展），则交由该插件上传并返回外部图片 URL，
 * 插件失败时不会静默回落到本地附件，避免图片去向不符合用户预期。
 */
export async function uploadImage(options: ImageUploadOptions): Promise<ImageUploadResult> {
  const { file, filename, noteId, source, signal } = options;
  const online = browserOnlineState();
  const fullLocalRuntime = isDesktopFullLocalRuntime();

  const activeHandler = online === false
    ? (cachedActiveHandler?.value ?? null)
    : await resolveActiveImageUploadHandler();

  if (activeHandler) {
    if (online === false) {
      return offlineResult("当前处于离线状态，无法调用外部图床插件；请恢复网络后重试，或在插件设置中切回内置附件存储");
    }
    try {
      const uploaded = await pluginApi.runImageUploadHandler(activeHandler.pluginId, activeHandler.handlerId, {
        file: asFile(file, filename),
        filename,
        noteId,
        source,
      });
      return {
        success: true,
        url: uploaded.url,
        filename: uploaded.filename || filename,
        target: "plugin",
      };
    } catch (error) {
      const result = failedResult("图床插件上传失败", error);
      // 图床有没有收到无从查起，自动重传可能多出一份，只让用户自己重试。
      return { ...result, failure: new UploadRequestError(result.error!, { code: "HTTP_ERROR", retryable: false, cause: error }) };
    }
  }

  // 手机的本机库就绪时，图片先存本机，联网后由附件队列上传。
  if (shouldRejectRemoteOffline(online, fullLocalRuntime || getLocalRepository() !== null)) {
    return offlineResult("当前处于离线状态，图片尚未上传；请恢复网络后重试");
  }

  if (!noteId) {
    return {
      success: false,
      error: "附件上传需要 noteId",
      errorCode: "HTTP_ERROR",
      retryable: false,
    };
  }

  try {
    const result = await api.attachments.upload(noteId, asFile(file, filename), ...(signal ? [{ signal }] : []));
    return {
      success: true,
      url: source === "markdown" ? result.imageUrl || result.url : result.url,
      filename: result.filename || filename,
      target: "local",
      attachmentId: result.id,
      ...(isPendingUpload(result) ? { pendingUpload: true } : {}),
    };
  } catch (error) {
    return failedResult("附件上传失败", error);
  }
}

/** 照片选择器可以同时接收 Live Photo 原视频；视频先保存，正文只插入照片。 */
export async function uploadPhotoSelection(
  noteId: string,
  files: File[],
  source: "editor" | "markdown" = "editor",
  signal?: AbortSignal,
): Promise<Array<{ url: string; filename: string }>> {
  const upload = (file: File) => api.attachments.upload(noteId, file, ...(signal ? [{ signal }] : []));
  const photos = files.filter((file) => file.type.startsWith("image/") || /\.(?:jpe?g|png|webp|gif|bmp|hei[cf])$/i.test(file.name));
  const companions = files.filter((file) => /\.mov$/i.test(file.name));
  if (!photos.length || photos.length + companions.length !== files.length) throw new Error("请选择照片，可同时选择 Live Photo 的 MOV 原件");
  for (const file of companions) await upload(file);
  const activeHandler = await resolveActiveImageUploadHandler();
  const result: Array<{ url: string; filename: string }> = [];
  for (const file of photos) {
    if (activeHandler) {
      const uploaded = await uploadImage({ file, filename: file.name, noteId, source, signal });
      if (!uploaded.success || !uploaded.url) throw uploaded.failure ?? new Error(uploaded.error || "图床插件上传失败");
      result.push({ url: uploaded.url, filename: uploaded.filename || file.name });
      continue;
    }
    const uploaded = await upload(file);
    if (uploaded.category !== "image") throw new Error("该文件无法识别为照片，原件已保留在附件中");
    result.push({ url: source === "markdown" ? uploaded.imageUrl || uploaded.url : uploaded.url, filename: uploaded.filename || file.name });
  }
  return result;
}

/**
 * 上传图片并插入到编辑器。
 *
 * 用于 TiptapEditor / MarkdownEditor 的工具栏、粘贴和拖拽场景。失败时已经提示过，
 * 调用方按返回结果决定要不要留下文件重传。`insertFn` 返回 false 表示笔记已换掉、没有放进正文。
 */
export async function uploadAndInsertImage(
  file: File | Blob,
  filename: string,
  noteId: string | undefined,
  insertFn: (url: string, filename: string) => void | boolean,
  source: "editor" | "markdown" | "paste" | "drag-drop" = "editor",
): Promise<ImageUploadResult & { inserted?: boolean }> {
  const lifecycleFile = resolveMediaUploadLifecycleFile(file);

  emitMediaUploadLifecycle({
    phase: "start",
    file: lifecycleFile,
    filename,
    mediaType: "image",
  });

  try {
    const result = await uploadImage({ file, filename, noteId, source });

    if (result.success && result.url) {
      const inserted = insertFn(result.url, result.filename || filename) !== false;
      emitMediaUploadLifecycle(inserted ? {
        phase: "success",
        file: lifecycleFile,
        filename,
        mediaType: "image",
        result,
        ...(result.pendingUpload ? { queued: true } : {}),
      } : {
        phase: "error",
        file: lifecycleFile,
        filename,
        mediaType: "image",
        error: i18n.t("failedUploads.reasons.notInserted"),
      });
      return { ...result, inserted };
    }

    const message = result.failure ? uploadFailureMessage(result.failure, noteId ?? "") : result.error || "图片上传失败";
    emitMediaUploadLifecycle({
      phase: "error",
      file: lifecycleFile,
      filename,
      mediaType: "image",
      error: message,
      result,
    });
    toast.error(message);
    return result;
  } catch (error: any) {
    const message = error?.message || "图片上传失败";
    emitMediaUploadLifecycle({
      phase: "error",
      file: lifecycleFile,
      filename,
      mediaType: "image",
      error: message,
    });
    toast.error(message);
    return { success: false, error: message, failure: error };
  }
}
