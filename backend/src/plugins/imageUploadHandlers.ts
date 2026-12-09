import crypto from "node:crypto";
import { getDb } from "../db/schema.js";
import { hasPermission, resolveNotePermission } from "../middleware/acl.js";
import { canViewNoteThroughFolderPasswords } from "../lib/knowledgeTreePasswordAccess.js";
import { isEncryptedNoteFormat } from "../lib/encryptedNotes.js";
import { validateActionInput } from "./manifest.js";
import { releaseStagedPluginUpload, stagePluginUpload } from "./uploadStaging.js";
import type {
  PluginImageUploadHandlerContribution,
  PluginManifest,
  PluginRegistryRecord,
} from "./types.js";

export interface ImageUploadHandlerOption {
  pluginId: string;
  pluginName: string;
  handlerId: string;
  label: string;
  description?: string;
  acceptMimeTypes: string[];
  maxFileBytes: number;
}

export interface ActiveImageUploadHandler {
  pluginId: string;
  handlerId: string;
}

export interface ImageUploadHandlerResult {
  url: string;
  filename: string;
  alt?: string;
  message?: string;
  executionId: string;
}

export interface ImageUploadHandlerHost {
  record(pluginId: string): PluginRegistryRecord | undefined;
  granted(pluginId: string): boolean;
  settings(pluginId: string, userId: string): Record<string, unknown>;
  execute(input: {
    pluginId: string;
    actionId: string;
    userId: string;
    workspaceId: string | null;
    actionInput: Record<string, unknown>;
    timeoutMs: number;
    persistLogs: false;
    executionContext: { source: "user"; sourceId: string };
  }): Promise<{ executionId: string; result: unknown }>;
}

const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;
const HARD_MAX_FILE_BYTES = 50 * 1024 * 1024;
const DEFAULT_ACCEPT_MIME_TYPES = ["image/*"];
const MAX_RUNNING_PER_USER = 4;
const MAX_URL_LENGTH = 2048;
const ENCRYPTED_FENCE = /(?:^|\n)[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t]+)?(?:`{3,}|~{3,})[ \t]*nowen-encrypted/i;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const UNSAFE_URL_CHARS = /[\u0000-\u001F\u007F\s"'<>]/;

const running = new Map<string, number>();

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

function activeSettingKey(userId: string): string {
  return `plugin:imageUploadHandler:${userId}`;
}

export function normalizeHandlerMimeTypes(acceptMimeTypes?: string[]): string[] {
  if (!acceptMimeTypes || acceptMimeTypes.length === 0) return [...DEFAULT_ACCEPT_MIME_TYPES];
  return acceptMimeTypes.map((item) => item.trim().toLowerCase()).filter(Boolean);
}

export function normalizeHandlerMaxBytes(maxFileBytes?: number): number {
  if (typeof maxFileBytes !== "number" || !Number.isFinite(maxFileBytes) || maxFileBytes <= 0) {
    return DEFAULT_MAX_FILE_BYTES;
  }
  return Math.min(Math.trunc(maxFileBytes), HARD_MAX_FILE_BYTES);
}

function mimeMatches(mimeType: string, patterns: string[]): boolean {
  const normalized = (mimeType || "").split(";")[0].trim().toLowerCase();
  if (!normalized || !normalized.includes("/")) return false;
  const [type] = normalized.split("/");
  return patterns.some((pattern) => {
    if (pattern === "*/*") return true;
    if (pattern.endsWith("/*")) return pattern.slice(0, -2) === type;
    return pattern === normalized;
  });
}

function assertWritableUnprotectedNote(noteId: string, userId: string): { workspaceId: string | null } {
  const db = getDb();
  const note = db.prepare("SELECT workspaceId, notebookId, isTrashed, isLocked, contentFormat FROM notes WHERE id = ?")
    .get(noteId) as {
      workspaceId: string | null;
      notebookId: string;
      isTrashed: number;
      isLocked: number;
      contentFormat: string;
    } | undefined;
  if (!note || note.isTrashed || !hasPermission(resolveNotePermission(noteId, userId).permission, "write")) {
    fail("PLUGIN_IMAGE_UPLOAD_NOTE_FORBIDDEN", "没有权限在这篇笔记中上传图片");
  }
  if (
    note.isLocked
    || isEncryptedNoteFormat(note.contentFormat)
    || !canViewNoteThroughFolderPasswords(db, noteId, new Set())
    || db.prepare("SELECT 1 FROM notebook_passwords WHERE notebookId = ?").get(note.notebookId)
  ) {
    fail("PLUGIN_IMAGE_UPLOAD_NOTE_PROTECTED", "锁定、加密或受密码保护的笔记不会通过外部图床插件上传图片");
  }
  return { workspaceId: note.workspaceId };
}

function payloadOf(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const value = raw as { success?: unknown; data?: unknown; error?: unknown };
  if (value.success === false) {
    const message = typeof value.error === "string" && value.error.trim()
      ? value.error.trim().slice(0, 300)
      : "图片上传插件执行失败";
    fail("PLUGIN_IMAGE_UPLOAD_FAILED", message);
  }
  if (value.data !== undefined) return value.data;
  return raw;
}

function validateReturnedUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string") {
    fail("PLUGIN_IMAGE_UPLOAD_INVALID_RESULT", "图片上传插件未返回有效的图片 URL");
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || UNSAFE_URL_CHARS.test(trimmed) || LONE_SURROGATE.test(trimmed)) {
    fail("PLUGIN_IMAGE_UPLOAD_INVALID_RESULT", "图片上传插件返回了不安全的 URL");
  }
  if (ENCRYPTED_FENCE.test(trimmed)) {
    fail("PLUGIN_IMAGE_UPLOAD_INVALID_RESULT", "图片上传插件返回了不允许的内容");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    fail("PLUGIN_IMAGE_UPLOAD_INVALID_RESULT", "图片上传插件返回的 URL 格式无效");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    fail("PLUGIN_IMAGE_UPLOAD_INVALID_RESULT", "图片上传插件仅允许返回 http:// 或 https:// 图片地址");
  }
  return parsed.href;
}

function normalizeOptionalString(value: unknown, maxLength: number, fieldName: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > maxLength || LONE_SURROGATE.test(value) || ENCRYPTED_FENCE.test(value)) {
    fail("PLUGIN_IMAGE_UPLOAD_INVALID_RESULT", `图片上传插件返回的 ${fieldName} 无效`);
  }
  return value.trim() || undefined;
}

function normalizeResult(raw: unknown, fallbackFilename: string): Omit<ImageUploadHandlerResult, "executionId"> {
  const payload = payloadOf(raw);
  const value = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : null;
  if (!value) {
    fail("PLUGIN_IMAGE_UPLOAD_INVALID_RESULT", "图片上传插件返回格式无效，需要返回包含 url 的对象");
  }
  const url = validateReturnedUrl(value.url);
  const filename = normalizeOptionalString(value.filename, 255, "filename") || fallbackFilename;
  const alt = normalizeOptionalString(value.alt, 500, "alt");
  const message = normalizeOptionalString(value.message, 500, "message");
  return {
    url,
    filename,
    ...(alt ? { alt } : {}),
    ...(message ? { message } : {}),
  };
}

export function getSavedActiveImageUploadHandler(userId: string): ActiveImageUploadHandler | null {
  if (!userId) return null;
  const row = getDb()
    .prepare("SELECT value FROM system_settings WHERE key = ?")
    .get(activeSettingKey(userId)) as { value: string } | undefined;
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value) as Partial<ActiveImageUploadHandler>;
    if (typeof parsed.pluginId === "string" && parsed.pluginId && typeof parsed.handlerId === "string" && parsed.handlerId) {
      return { pluginId: parsed.pluginId, handlerId: parsed.handlerId };
    }
  } catch {
    // 忽略损坏的配置值，回退为默认内置附件
  }
  return null;
}

export function saveActiveImageUploadHandler(userId: string, target: ActiveImageUploadHandler | null): void {
  if (!userId) fail("RESOURCE_FORBIDDEN", "缺少用户身份信息");
  const db = getDb();
  const key = activeSettingKey(userId);
  if (!target) {
    db.prepare("DELETE FROM system_settings WHERE key = ?").run(key);
    return;
  }
  db.prepare(`
    INSERT INTO system_settings(key, value, updatedAt)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt
  `).run(key, JSON.stringify({ pluginId: target.pluginId, handlerId: target.handlerId }), new Date().toISOString());
}

export async function runImageUploadHandler(
  host: ImageUploadHandlerHost,
  input: {
    pluginId: string;
    handlerId: string;
    userId: string;
    buffer: Buffer;
    filename: string;
    mimeType: string;
    noteId?: string;
    source?: string;
  },
): Promise<ImageUploadHandlerResult> {
  if (!input.userId) fail("RESOURCE_FORBIDDEN", "请先登录后再上传图片");

  const record = host.record(input.pluginId);
  const parsedManifest = record?.status === "enabled" ? JSON.parse(record.manifestJson) as PluginManifest : null;
  const manifest = parsedManifest?.apiVersion === 2 && parsedManifest.runtime !== "declarative" ? parsedManifest : null;
  const handler: PluginImageUploadHandlerContribution | undefined = manifest?.contributes?.imageUploadHandlers?.find(
    (item) => item.id === input.handlerId,
  );
  if (!manifest || !handler) {
    fail("PLUGIN_IMAGE_UPLOAD_HANDLER_NOT_FOUND", "图片上传处理器不存在或插件未启用");
  }
  if (!host.granted(input.pluginId)) {
    fail("PLUGIN_PERMISSION_DENIED", "插件声明的权限尚未全部授予");
  }

  const pluginAction = manifest.actions.find((item) => item.id === handler.action);
  if (!pluginAction || pluginAction.execution === "background") {
    fail("PLUGIN_IMAGE_UPLOAD_HANDLER_NOT_FOUND", "图片上传处理器引用的 Action 不可用");
  }

  const noteId = typeof input.noteId === "string" ? input.noteId.trim() : "";
  const workspaceId = noteId ? assertWritableUnprotectedNote(noteId, input.userId).workspaceId : null;

  if (!Buffer.isBuffer(input.buffer) || input.buffer.byteLength === 0) {
    fail("PLUGIN_IMAGE_UPLOAD_INVALID_FILE", "图片文件内容为空");
  }
  const maxFileBytes = normalizeHandlerMaxBytes(handler.maxFileBytes);
  if (input.buffer.byteLength > maxFileBytes) {
    fail("PLUGIN_IMAGE_UPLOAD_TOO_LARGE", `图片大小超过处理器限制 (${Math.round(maxFileBytes / 1024 / 1024)}MB)`);
  }

  const acceptMimeTypes = normalizeHandlerMimeTypes(handler.acceptMimeTypes);
  const mimeType = (input.mimeType || "application/octet-stream").trim().toLowerCase();
  if (!mimeMatches(mimeType, acceptMimeTypes)) {
    fail("PLUGIN_IMAGE_UPLOAD_UNSUPPORTED_MIME", `当前图床处理器不支持该文件类型: ${mimeType}`);
  }

  const count = running.get(input.userId) || 0;
  if (count >= MAX_RUNNING_PER_USER) {
    fail("PLUGIN_IMAGE_UPLOAD_BUSY", "同时进行的图片上传过多，请稍后再试");
  }
  running.set(input.userId, count + 1);

  const normalizedFilename = (input.filename || "image.png").replace(/[\r\n\0/\\]+/g, "_").slice(0, 200) || "image.png";
  const staged = stagePluginUpload({
    pluginId: input.pluginId,
    userId: input.userId,
    buffer: input.buffer,
    filename: normalizedFilename,
    mimeType,
  });

  try {
    const sha256 = crypto.createHash("sha256").update(input.buffer).digest("hex");
    const pluginSettings = host.settings(input.pluginId, input.userId);
    const standardPayload: Record<string, unknown> = {
      uploadHandle: staged.handle,
      filename: normalizedFilename,
      mimeType,
      size: input.buffer.byteLength,
      sha256,
      noteId,
      source: typeof input.source === "string" && input.source.trim() ? input.source.trim().slice(0, 64) : "upload",
      settings: pluginSettings,
    };

    const declaredInput = pluginAction.input || {};
    let actionInput: Record<string, unknown>;
    if (Object.keys(declaredInput).length > 0) {
      const filtered: Record<string, unknown> = {};
      for (const key of Object.keys(declaredInput)) {
        if (key in standardPayload) filtered[key] = standardPayload[key];
      }
      actionInput = validateActionInput(pluginAction, filtered);
    } else {
      actionInput = standardPayload;
    }

    const execution = await host.execute({
      pluginId: input.pluginId,
      actionId: pluginAction.id,
      userId: input.userId,
      workspaceId,
      actionInput,
      timeoutMs: 30_000,
      persistLogs: false,
      executionContext: { source: "user", sourceId: "image-upload-handler" },
    });

    const normalized = normalizeResult(execution.result, normalizedFilename);
    return { ...normalized, executionId: execution.executionId };
  } finally {
    releaseStagedPluginUpload(staged.handle);
    const left = (running.get(input.userId) || 1) - 1;
    if (left > 0) running.set(input.userId, left);
    else running.delete(input.userId);
  }
}
