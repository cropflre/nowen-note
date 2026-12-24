import { isVideoFile } from "@/lib/mediaUploadService";
import { rememberMediaUploadDispatchFiles } from "@/lib/mediaUploadLifecycle";
import {
  formatAttachmentLimit,
  getCachedAttachmentUploadPolicy,
  MAX_ATTACHMENT_LIMIT_BYTES,
} from "@/lib/attachmentUploadPolicy";

export type MediaKind = "image" | "video";
export type MediaItemStatus = "ready" | "uploading" | "success" | "error";

export interface PreparedMediaFile {
  id: string;
  file: File;
  kind: MediaKind | null;
  status: MediaItemStatus;
  error?: string;
  warning?: string;
}

export const MAX_MOBILE_MEDIA_ITEMS = 30;
export const LARGE_MEDIA_WARNING_BYTES = 100 * 1024 * 1024;
// Compatibility export: the product limit is now server-driven; this is only a client safety cap
// matching the backend's maximum configurable value (10 GiB), not a business upload limit.
export const MAX_MOBILE_MEDIA_FILE_BYTES = MAX_ATTACHMENT_LIMIT_BYTES;

const IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif", "avif", "svg",
]);

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot + 1).toLowerCase() : "";
}

export function classifyMediaFile(file: Pick<File, "name" | "type">): MediaKind | null {
  const mime = String(file.type || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (isVideoFile(file)) return "video";
  return IMAGE_EXTENSIONS.has(extensionOf(file.name || "")) ? "image" : null;
}

export function prepareMediaFiles(files: Iterable<File>): PreparedMediaFile[] {
  const policy = getCachedAttachmentUploadPolicy();
  return Array.from(files).slice(0, MAX_MOBILE_MEDIA_ITEMS).map((file, index) => {
    const kind = classifyMediaFile(file);
    let error: string | undefined;
    let warning: string | undefined;

    if (!kind) error = "仅支持图片或视频";
    else if (file.size <= 0) error = "文件为空或来源应用未授予读取权限";
    else if (file.size > MAX_MOBILE_MEDIA_FILE_BYTES) {
      error = `单个媒体文件不能超过 ${formatAttachmentLimit(MAX_MOBILE_MEDIA_FILE_BYTES)}`;
    } else if (policy.authoritative && file.size > policy.maxAttachmentSizeBytes) {
      error = `文件大小超过服务器附件上限 ${formatAttachmentLimit(policy.maxAttachmentSizeBytes)}`;
    } else if (file.size > LARGE_MEDIA_WARNING_BYTES) {
      warning = policy.authoritative
        ? `大文件上传可能需要较长时间（服务器上限 ${formatAttachmentLimit(policy.maxAttachmentSizeBytes)}）`
        : "大文件上传可能需要较长时间，开始上传前会校验服务器实际上限";
    }

    return {
      id: `${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      kind,
      status: error ? "error" : "ready",
      error,
      warning,
    };
  });
}

/**
 * Android WebView 把 File 放进 DataTransfer 后，编辑器收到的可能是新的 File 包装对象。
 * 上传队列不能依赖对象引用相等，使用浏览器能稳定提供的文件元数据做本次会话指纹。
 */
export function mediaFileFingerprint(
  file: Pick<Blob, "size" | "type"> & { name?: string; lastModified?: number },
): string {
  return [
    file.name || "",
    Number.isFinite(file.size) ? file.size : 0,
    (file.type || "").toLowerCase(),
    Number.isFinite(file.lastModified) ? file.lastModified : 0,
  ].join("\u0000");
}

export function formatMediaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  // UI 使用 KB / MB / GB 文案，因此按十进制单位展示，与 Android / iOS / Windows
  // 文件管理器的常见显示口径一致。旧实现用 1024 除数但仍标成 MB，会造成大小观感偏差。
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000;
    index += 1;
  }
  const digits = index === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function formatMediaDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const rounded = Math.floor(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function findActiveEditorDropTarget(root: ParentNode = document): HTMLElement | null {
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (active instanceof HTMLElement) {
    const activeEditor = active.closest<HTMLElement>(
      '.ProseMirror[contenteditable="true"], .cm-content[contenteditable="true"]',
    );
    if (activeEditor) return activeEditor;
  }
  return root.querySelector<HTMLElement>(
    '.ProseMirror[contenteditable="true"], .cm-content[contenteditable="true"]',
  );
}

export function getEditorDropCoordinates(
  target: HTMLElement,
  fallbackElement?: HTMLElement | null,
): { clientX: number; clientY: number } {
  const selection = typeof window !== "undefined" ? window.getSelection() : null;
  if (selection?.rangeCount) {
    const range = selection.getRangeAt(0);
    if (target.contains(range.commonAncestorContainer)) {
      const rect = range.getBoundingClientRect();
      if (rect.width || rect.height) {
        return { clientX: rect.left + Math.max(1, rect.width / 2), clientY: rect.bottom || rect.top };
      }
    }
  }

  const rect = (fallbackElement || target).getBoundingClientRect();
  return {
    clientX: Math.max(rect.left + 8, Math.min(rect.right - 8, rect.left + rect.width / 2)),
    clientY: Math.max(rect.top + 8, Math.min(rect.bottom - 2, rect.top + rect.height / 2)),
  };
}

function makeDataTransfer(files: File[]): DataTransfer | null {
  try {
    const transfer = new DataTransfer();
    files.forEach((file) => transfer.items.add(file));
    return transfer;
  } catch {
    return null;
  }
}

export const MEDIA_PICKER_ANCHOR_EVENT = "nowen:media-picker-anchor";

export interface MediaPickerAnchorEventDetail {
  action: "capture" | "release";
}

const preserveSelectionMediaDropEvents = new WeakSet<Event>();

export function isPreserveSelectionMediaDrop(event: Event): boolean {
  return preserveSelectionMediaDropEvents.has(event);
}

export function notifyEditorMediaPickerAnchor(
  action: "capture" | "release",
  target?: HTMLElement | null,
): boolean {
  if (typeof document === "undefined") return false;
  const resolvedTarget = target || findActiveEditorDropTarget(document);
  if (!resolvedTarget) return false;
  resolvedTarget.dispatchEvent(new CustomEvent<MediaPickerAnchorEventDetail>(MEDIA_PICKER_ANCHOR_EVENT, {
    bubbles: false,
    detail: { action },
  }));
  return true;
}

/** Dispatch files through the editors' existing, battle-tested multi-file drop pipelines. */
export function dispatchMediaFilesToEditor(
  files: File[],
  options?: { target?: HTMLElement | null; near?: HTMLElement | null; preserveSelection?: boolean },
): boolean {
  if (!files.length || typeof document === "undefined") return false;
  const target = options?.target || findActiveEditorDropTarget(document);
  if (!target) return false;

  // 保存相册/文件选择器返回的原始 File。Android WebView 的 DataTransfer 可能重新包装
  // File，真正上传时由 mediaUploadLifecycle 映射回来，使移动端上传面板状态不会卡在“等待”。
  rememberMediaUploadDispatchFiles(files);

  const preserveSelection = Boolean(options?.preserveSelection && !options?.near);
  // 保留光标时编辑器不用坐标定位，但坐标仍须落在编辑器里：ProseMirror 查不到位置会直接忽略这次投放。
  const coords = getEditorDropCoordinates(target, options?.near || null);
  const transfer = makeDataTransfer(files);

  let event: Event;
  try {
    event = new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientX: coords.clientX,
      clientY: coords.clientY,
      dataTransfer: transfer || undefined,
    });
  } catch {
    event = new Event("drop", { bubbles: true, cancelable: true });
  }

  if (preserveSelection) {
    preserveSelectionMediaDropEvents.add(event);
  }

  if (!transfer) {
    const fallback = {
      files,
      items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
      types: ["Files"],
    };
    Object.defineProperty(event, "dataTransfer", { configurable: true, value: fallback });
  } else if (!(event as DragEvent).dataTransfer) {
    Object.defineProperty(event, "dataTransfer", { configurable: true, value: transfer });
  }

  try {
    Object.defineProperty(event, "clientX", { configurable: true, value: coords.clientX });
    Object.defineProperty(event, "clientY", { configurable: true, value: coords.clientY });
  } catch {
    // Native DragEvent already exposes coordinates as read-only own properties.
  }

  // Editors call preventDefault() when they accept a file drop, making dispatchEvent return false.
  // Reaching this point means the event was delivered; report success independently of that flag.
  target.dispatchEvent(event);
  return true;
}

export function appendDownloadFlag(url: string): string {
  if (!url) return "";
  try {
    const base = typeof window !== "undefined" ? window.location.href : "http://localhost/";
    const parsed = new URL(url, base);
    parsed.searchParams.delete("inline");
    parsed.searchParams.set("download", "1");
    return parsed.toString();
  } catch {
    const clean = url.replace(/([?&])inline=1(?:&|$)/, "$1").replace(/[?&]$/, "");
    return `${clean}${clean.includes("?") ? "&" : "?"}download=1`;
  }
}
