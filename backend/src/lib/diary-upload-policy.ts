/**
 * 说说上传的类型与大小规则。网页/手机端直传（POST /api/diary/attachments）和
 * 同步通道（/api/sync/v2/diary-blobs）共用，避免同步通道成为绕过限制的入口。
 */
import { MIME_TO_EXT } from "../routes/attachments";
import {
  getTaskAttachmentExtension,
  getTaskAttachmentMaxSizeBytes,
  isBlockedTaskAttachment,
} from "./task-attachment-policy";

export type DiaryMediaType = "image" | "video";

// 单张图片大小上限（字节）。比 notes 的 50MB 更保守，因为说说量大、不应被截图怼爆磁盘
export const MAX_DIARY_IMAGE_SIZE = 10 * 1024 * 1024;
export const MAX_DIARY_VIDEO_SIZE = 100 * 1024 * 1024;

// 允许的图片 MIME（与 attachments 路由对齐，但不收 svg —— 防止 XSS 飘到时间线）
const ALLOWED_DIARY_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

const ALLOWED_DIARY_VIDEO_MIMES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/3gpp",
]);

const DIARY_VIDEO_MIME_TO_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/3gpp": "3gp",
};

export function mediaTypeFromMime(mime: string | null | undefined): DiaryMediaType | null {
  const m = (mime || "").toLowerCase();
  if (ALLOWED_DIARY_IMAGE_MIMES.has(m)) return "image";
  if (ALLOWED_DIARY_VIDEO_MIMES.has(m)) return "video";
  return null;
}

export type DiaryUploadCheck =
  | { mime: string; mediaType: DiaryMediaType | null; ext: string }
  | { error: string; status: 413 | 415 };

export function checkDiaryUpload(
  kind: "media" | "file",
  rawMime: string,
  size: number,
  name: string,
): DiaryUploadCheck {
  if (kind === "file") {
    const mime = (rawMime || "application/octet-stream").toLowerCase().split(";")[0].trim() || "application/octet-stream";
    const maxSize = getTaskAttachmentMaxSizeBytes();
    if (size > maxSize) return { error: `文件过大（最大 ${Math.floor(maxSize / 1024 / 1024)}MB）`, status: 413 };
    if (isBlockedTaskAttachment(name, mime)) return { error: "出于安全原因，不支持上传可执行或脚本类文件", status: 415 };
    return { mime, mediaType: null, ext: getTaskAttachmentExtension(name, mime) };
  }
  const mime = (rawMime || "application/octet-stream").toLowerCase();
  const mediaType = mediaTypeFromMime(mime);
  if (!mediaType) return { error: `不支持的 MIME 类型: ${mime}`, status: 415 };
  const sizeLimit = mediaType === "video" ? MAX_DIARY_VIDEO_SIZE : MAX_DIARY_IMAGE_SIZE;
  if (size > sizeLimit) {
    return {
      error: mediaType === "video"
        ? `视频过大（最大 ${MAX_DIARY_VIDEO_SIZE / 1024 / 1024}MB）`
        : `图片过大（最大 ${MAX_DIARY_IMAGE_SIZE / 1024 / 1024}MB）`,
      status: 413,
    };
  }
  return { mime, mediaType, ext: MIME_TO_EXT[mime] || DIARY_VIDEO_MIME_TO_EXT[mime] || "bin" };
}
