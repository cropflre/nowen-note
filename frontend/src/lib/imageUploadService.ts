import { api, getServerUrl } from "./api";
import { getAccessToken } from "./authSession";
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
  const { file, filename, noteId, source } = options;
  const online = browserOnlineState();
  const fullLocalRuntime = isDesktopFullLocalRuntime();

  const activeHandler = online === false
    ? (cachedActiveHandler?.value ?? null)
    : await resolveActiveImageUploadHandler();

  if (activeHandler) {
    if (online === false) {
      return {
        success: false,
        error: "当前处于离线状态，无法调用外部图床插件；请恢复网络后重试，或在插件设置中切回内置附件存储",
        errorCode: "OFFLINE",
        retryable: true,
      };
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
      return failedResult("图床插件上传失败", error);
    }
  }

  // 手机的本机库就绪时，图片先存本机，联网后由附件队列上传。
  if (shouldRejectRemoteOffline(online, fullLocalRuntime || getLocalRepository() !== null)) {
    return {
      success: false,
      error: "当前处于离线状态，图片尚未上传；请恢复网络后重试",
      errorCode: "OFFLINE",
      retryable: true,
    };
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
    const result = await api.attachments.upload(noteId, asFile(file, filename));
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
export async function uploadPhotoSelection(noteId: string, files: File[], source: "editor" | "markdown" = "editor"): Promise<Array<{ url: string; filename: string }>> {
  const photos = files.filter((file) => file.type.startsWith("image/") || /\.(?:jpe?g|png|webp|gif|bmp|hei[cf])$/i.test(file.name));
  const companions = files.filter((file) => /\.mov$/i.test(file.name));
  if (!photos.length || photos.length + companions.length !== files.length) throw new Error("请选择照片，可同时选择 Live Photo 的 MOV 原件");
  for (const file of companions) await api.attachments.upload(noteId, file);
  const activeHandler = await resolveActiveImageUploadHandler();
  const result: Array<{ url: string; filename: string }> = [];
  for (const file of photos) {
    if (activeHandler) {
      const uploaded = await uploadImage({ file, filename: file.name, noteId, source });
      if (!uploaded.success || !uploaded.url) throw new Error(uploaded.error || "图床插件上传失败");
      result.push({ url: uploaded.url, filename: uploaded.filename || file.name });
      continue;
    }
    const uploaded = await api.attachments.upload(noteId, file);
    if (uploaded.category !== "image") throw new Error("该文件无法识别为照片，原件已保留在附件中");
    result.push({ url: source === "markdown" ? uploaded.imageUrl || uploaded.url : uploaded.url, filename: uploaded.filename || file.name });
  }
  return result;
}

/**
 * 上传图片并插入到编辑器。
 *
 * 用于 TiptapEditor / MarkdownEditor 的工具栏、粘贴和拖拽场景。
 */
export async function uploadAndInsertImage(
  file: File | Blob,
  filename: string,
  noteId: string | undefined,
  insertFn: (url: string, filename: string) => void,
  source: "editor" | "markdown" | "paste" | "drag-drop" = "editor",
): Promise<void> {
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
      insertFn(result.url, result.filename || filename);
      emitMediaUploadLifecycle({
        phase: "success",
        file: lifecycleFile,
        filename,
        mediaType: "image",
        result,
        ...(result.pendingUpload ? { queued: true } : {}),
      });
      return;
    }

    const message = result.error || "图片上传失败";
    emitMediaUploadLifecycle({
      phase: "error",
      file: lifecycleFile,
      filename,
      mediaType: "image",
      error: message,
      result,
    });
    toast.error(message);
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
  }
}
