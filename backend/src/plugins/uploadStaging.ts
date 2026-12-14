import crypto from "node:crypto";

export interface StagedPluginUpload {
  handle: string;
  pluginId: string;
  userId: string;
  buffer: Buffer;
  filename: string;
  mimeType: string;
  size: number;
  sha256: string;
  expiresAt: number;
}

const MAX_STAGED_UPLOADS = 64;
const DEFAULT_TTL_MS = 60_000;
const stagedUploads = new Map<string, StagedPluginUpload>();

function pruneExpired(now = Date.now()): void {
  for (const [handle, entry] of stagedUploads.entries()) {
    if (entry.expiresAt <= now) stagedUploads.delete(handle);
  }
}

export function stagePluginUpload(input: {
  pluginId: string;
  userId: string;
  buffer: Buffer;
  filename: string;
  mimeType: string;
  ttlMs?: number;
}): Pick<StagedPluginUpload, "handle" | "filename" | "mimeType" | "size" | "sha256"> {
  const now = Date.now();
  pruneExpired(now);
  if (stagedUploads.size >= MAX_STAGED_UPLOADS) {
    throw Object.assign(new Error("当前并发图片上传过多，请稍后重试"), { code: "PLUGIN_UPLOAD_BUSY" });
  }
  const handle = `nowen-upload-${crypto.randomBytes(18).toString("hex")}`;
  const sha256 = crypto.createHash("sha256").update(input.buffer).digest("hex");
  const entry: StagedPluginUpload = {
    handle,
    pluginId: input.pluginId,
    userId: input.userId,
    buffer: input.buffer,
    filename: input.filename,
    mimeType: input.mimeType,
    size: input.buffer.byteLength,
    sha256,
    expiresAt: now + Math.max(5_000, Math.min(120_000, input.ttlMs ?? DEFAULT_TTL_MS)),
  };
  stagedUploads.set(handle, entry);
  return {
    handle: entry.handle,
    filename: entry.filename,
    mimeType: entry.mimeType,
    size: entry.size,
    sha256: entry.sha256,
  };
}

export function readStagedPluginUpload(
  handle: string,
  pluginId: string,
  userId: string,
): StagedPluginUpload {
  const now = Date.now();
  pruneExpired(now);
  const entry = stagedUploads.get(handle);
  if (!entry || entry.pluginId !== pluginId || entry.userId !== userId || entry.expiresAt <= now) {
    throw Object.assign(new Error("图片上传句柄无效或已过期"), { code: "INVALID_ARGUMENT" });
  }
  return entry;
}

export function releaseStagedPluginUpload(handle: string): void {
  stagedUploads.delete(handle);
}

function sanitizeDispositionValue(value: string): string {
  return value.replace(/[\r\n"\\]/g, "_").slice(0, 200) || "file";
}

function sanitizeHeaderToken(value: string): string {
  return value.replace(/[\r\n]/g, "").trim() || "application/octet-stream";
}

export function buildMultipartFormData(input: {
  fieldName: string;
  filename: string;
  contentType: string;
  buffer: Buffer;
  extraFields?: Record<string, string | number | boolean>;
}): { body: Buffer; contentType: string } {
  const boundary = `----NowenPluginBoundary${crypto.randomBytes(12).toString("hex")}`;
  const chunks: Buffer[] = [];
  const crlf = Buffer.from("\r\n", "utf8");

  if (input.extraFields) {
    for (const [rawKey, rawValue] of Object.entries(input.extraFields)) {
      if (rawValue === undefined || rawValue === null) continue;
      const key = sanitizeDispositionValue(rawKey);
      chunks.push(
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n`, "utf8"),
        Buffer.from(String(rawValue), "utf8"),
        crlf,
      );
    }
  }

  const fieldName = sanitizeDispositionValue(input.fieldName || "file");
  const filename = sanitizeDispositionValue(input.filename || "image.png");
  const mime = sanitizeHeaderToken(input.contentType || "application/octet-stream");
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
      "utf8",
    ),
    input.buffer,
    crlf,
    Buffer.from(`--${boundary}--\r\n`, "utf8"),
  );

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
