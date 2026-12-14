/**
 * 说说（diary）路由
 * ---------------------------------------------------------------------------
 * 模块组成：
 *   - diaryRouter（默认导出）：受 JWT 保护的业务接口（发布 / 时间线 / 删除 /
 *     统计 / 图片上传 / 删除孤儿图片）。挂在 /api/diary。
 *   - handleDownloadDiaryImage：挂在 JWT 之前的下载 handler，原因同
 *     attachments.handleDownloadAttachment：<img> 标签的原生请求不会自动带
 *     Authorization header。凭签名地址下载（接口返回的 accessUrls，逐请求复核权限）；
 *     带登录凭证的请求走 diaryRouter 上的同路径路由。
 *
 * 图片上传时序：
 *   1) 前端选好图后立刻 POST /api/diary/attachments 上传，拿到 { id, url }
 *      → 此时 diary_attachments 行的 diaryId 是 NULL（"悬空"状态）
 *   2) 用户点"发布" → POST /api/diary 把 images: string[]（uuid 数组）一起提交
 *      → 后端把这些 id 的 diaryId 字段更新为新建的 diary.id
 *   3) 上传后超过 24h 仍未绑定的孤儿，由模块加载时启动的轻量清理器扫除磁盘 + DB 行
 *
 * 与 notes 的 attachments 对比：
 *   - 这里 diaryId 允许 NULL（先上传后绑定），attachments 的 noteId 是 NOT NULL
 *   - 这里没有 ACL 中间件，因为说说本来就是个人空间产物（无协作 / 分享）
 *   - 文件落盘复用同一个 ATTACHMENTS_DIR（共用磁盘目录但各自管自己的 DB 表）
 *
 * 文件附件（Issue #928）：上传时带 kind=file，行上记 kind='file' 与原始文件名；
 * 发布/编辑时走 attachments 字段，与 images/media 分开存放，不占 9 图 / 1 视频额度。
 */
import { Hono } from "hono";
import type { Context, Next } from "hono";
import { getDb, isRuntimeDatabaseDeferred } from "../db/schema";
import crypto from "crypto";
import {
  directAttachmentDownload,
  encodeContentDispositionFilename,
  ensureAttachmentsDir,
} from "./attachments";
import {
  deleteAttachmentObject,
  readAttachmentObject,
  writeAttachmentObject,
  getAttachmentSize,
  readAttachmentRange,
} from "../services/attachment-storage";
import { createDiaryAccessUrls, isLegacyPublicUrlEnabled, verifyAttachmentSignature } from "../lib/attachment-signed-url";
import { findViewableDiaryAttachment } from "../services/diaryAttachmentAccess";
import {
  getUserWorkspaceRole,
  canManageResource,
  requireWorkspaceFeature,
} from "../middleware/acl";
import { diaryAttachmentsRepository } from "../repositories";
import { normalizeUtcDateBound, normalizeUtcInputToSql } from "../lib/utc-time";
import { normalizeDiaryFileAttachments, type DiaryFileAttachment } from "../lib/diary-file-attachments";
import { shouldInlineTaskAttachment } from "../lib/task-attachment-policy";
import {
  checkDiaryUpload,
  MAX_DIARY_IMAGE_SIZE,
  MAX_DIARY_VIDEO_SIZE,
  mediaTypeFromMime,
  type DiaryMediaType,
} from "../lib/diary-upload-policy";

const diary = new Hono();

// ---------------------------------------------------------------------------
// Phase 2/Y2: 工作区 scope 解析
// ---------------------------------------------------------------------------
// 说说路由兼容两种作用域：
//   - 个人空间：`?workspaceId=` 未传 / 传 'personal' → diaries.workspaceId IS NULL
//   - 工作区：   `?workspaceId=<uuid>`                → diaries.workspaceId = <uuid>
//                                                    （需要当前用户是该工作区成员，
//                                                     且 workspace.enabledFeatures.diaries !== false）
//
// 返回 { scope, workspaceId, error? }：
//   - error 非空时路由应立即返回 403
//   - scope === 'personal' 时 workspaceId 为 null（用于 SQL "IS NULL" 比较）
//   - scope === 'workspace' 时 workspaceId 为具体 uuid 字符串
function isRestrictedDiaryToken(c: Context): boolean {
  return c.req.header("X-Auth-Mode") === "api-token"
    && c.req.header("X-Api-Resource-Mode") === "restricted";
}

function resolveDiaryScope(
  c: Context,
  userId: string,
): { scope: "personal" | "workspace"; workspaceId: string | null; error?: string } {
  const raw = c.req.query("workspaceId");
  if (!raw || raw === "personal") {
    return { scope: "personal", workspaceId: null };
  }
  if (isRestrictedDiaryToken(c)) {
    return { scope: "workspace", workspaceId: raw, error: "API Token 仅可发布个人说说" };
  }
  const role = getUserWorkspaceRole(raw, userId);
  if (!role) {
    return { scope: "workspace", workspaceId: raw, error: "无权访问该工作区" };
  }
  return { scope: "workspace", workspaceId: raw };
}

// 单条说说媒体上限（Issue #958）：支持通过环境变量配置，默认对齐微博/小红书 18 图 + 1 视频（图/视频互斥）。
const DEFAULT_MAX_IMAGES_PER_DIARY = 18;
const MIN_IMAGES_PER_DIARY = 1;
const MAX_IMAGES_PER_DIARY_UPPER_BOUND = 30;

const DEFAULT_MAX_VIDEOS_PER_DIARY = 1;
const MIN_VIDEOS_PER_DIARY = 1;
const MAX_VIDEOS_PER_DIARY_UPPER_BOUND = 10;

function parseBoundedIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

export interface DiaryMediaLimits {
  maxImages: number;
  maxVideos: number;
  maxImageBytes: number;
  maxVideoBytes: number;
  allowMixedImageVideo: boolean;
}

export function getDiaryLimits(): DiaryMediaLimits {
  return {
    maxImages: parseBoundedIntEnv(
      process.env.NOWEN_DIARY_MAX_IMAGES,
      DEFAULT_MAX_IMAGES_PER_DIARY,
      MIN_IMAGES_PER_DIARY,
      MAX_IMAGES_PER_DIARY_UPPER_BOUND,
    ),
    maxVideos: parseBoundedIntEnv(
      process.env.NOWEN_DIARY_MAX_VIDEOS,
      DEFAULT_MAX_VIDEOS_PER_DIARY,
      MIN_VIDEOS_PER_DIARY,
      MAX_VIDEOS_PER_DIARY_UPPER_BOUND,
    ),
    maxImageBytes: MAX_DIARY_IMAGE_SIZE,
    maxVideoBytes: MAX_DIARY_VIDEO_SIZE,
    allowMixedImageVideo: false,
  };
}

interface DiaryMediaItem {
  id: string;
  type: DiaryMediaType;
}

// 上传超过这么久仍未绑定 diaryId 视为孤儿，会被清理器扫除
const ORPHAN_TTL_MS = 24 * 60 * 60 * 1000; // 24h

// ---------------------------------------------------------------------------
// 工具：把数据库行（含 images 文本字段）规整成前端期望的形状
// ---------------------------------------------------------------------------
interface DiaryRow {
  id: string;
  userId: string;
  workspaceId: string | null;
  contentText: string;
  mood: string;
  images: string;
  media?: string;
  /** 文件附件 JSON：[{ id, filename, mimeType, size }]。 */
  attachments?: string;
  createdAt: string;
  /**
   * creatorName：工作区下展示"谁发的说说"。LEFT JOIN 取自 users.username，
   * 用户被删除时为 null（前端按"未知用户"渲染）。
   * 仅在 list 接口（/timeline）填充，单条创建/单条返回也会顺手填上保持契约一致。
   */
  creatorName?: string | null;
}

function parseDiaryImages(raw: string | null | undefined): string[] {
  let images: string[] = [];
  try {
    const parsed = JSON.parse(raw || "[]");
    if (Array.isArray(parsed)) {
      images = parsed.filter((x): x is string => typeof x === "string");
    }
  } catch {
    /* 旧数据脏 → 当作没图，避免接口 500 */
  }
  return images;
}

function parseDiaryMedia(raw: string | null | undefined): DiaryMediaItem[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((x): DiaryMediaItem | null => {
        if (!x || typeof x !== "object") return null;
        const id = typeof (x as any).id === "string" ? (x as any).id : "";
        const type = (x as any).type === "video" ? "video" : (x as any).type === "image" ? "image" : null;
        return id && type ? { id, type } : null;
      })
      .filter((x): x is DiaryMediaItem => !!x);
  } catch {
    return [];
  }
}

function rowToDiary(row: DiaryRow, viewerId: string) {
  const images = parseDiaryImages(row.images);
  let media = parseDiaryMedia(row.media);
  if (media.length === 0 && images.length > 0) {
    media = images.map((id) => ({ id, type: "image" as const }));
  }
  const attachments = normalizeDiaryFileAttachments(row.attachments);
  return {
    id: row.id,
    userId: row.userId,
    workspaceId: row.workspaceId,
    contentText: row.contentText,
    mood: row.mood,
    images,
    media,
    attachments,
    accessUrls: createDiaryAccessUrls(viewerId, [...media.map((item) => item.id), ...images, ...attachments.map((item) => item.id)]),
    createdAt: row.createdAt,
    creatorName: row.creatorName ?? null,
  };
}

/** 请求里的附件：接受 id 字符串或带 id 的对象（客户端回传上传结果），去重保序。 */
function requestedAttachmentIds(raw: unknown[]): string[] {
  const ids: string[] = [];
  for (const entry of raw) {
    const id = typeof entry === "string"
      ? entry
      : entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
        ? (entry as { id: string }).id
        : "";
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function normalizeRequestedMedia(body: any): {
  media: DiaryMediaItem[];
  usedMedia: boolean;
  error?: string;
  code?: string;
  status?: 400;
} {
  if (Array.isArray(body?.media)) {
    const media = body.media
      .map((x: unknown): DiaryMediaItem | null => {
        if (!x || typeof x !== "object") return null;
        const id = typeof (x as any).id === "string" ? (x as any).id : "";
        const type = (x as any).type === "video" ? "video" : (x as any).type === "image" ? "image" : null;
        return id && type ? { id, type } : null;
      })
      .filter((x: DiaryMediaItem | null): x is DiaryMediaItem => !!x);
    return validateDiaryMedia(media, true);
  }

  const images = Array.isArray(body?.images)
    ? body.images.filter((x: unknown): x is string => typeof x === "string")
    : [];
  return validateDiaryMedia(images.map((id: string) => ({ id, type: "image" as const })), false);
}

function validateDiaryMedia(
  media: DiaryMediaItem[],
  usedMedia: boolean,
): { media: DiaryMediaItem[]; usedMedia: boolean; error?: string; code?: string; status?: 400 } {
  const limits = getDiaryLimits();
  const deduped: DiaryMediaItem[] = [];
  const seen = new Set<string>();
  for (const item of media) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    deduped.push(item);
  }
  const imageCount = deduped.filter((x) => x.type === "image").length;
  const videoCount = deduped.filter((x) => x.type === "video").length;
  if (!limits.allowMixedImageVideo && imageCount > 0 && videoCount > 0) {
    return {
      media: [],
      usedMedia,
      error: "暂不支持图片和视频混发",
      code: "DIARY_MEDIA_MIXED",
      status: 400,
    };
  }
  if (imageCount > limits.maxImages) {
    return {
      media: [],
      usedMedia,
      error: `最多上传 ${limits.maxImages} 张图片`,
      code: "DIARY_MAX_IMAGES_EXCEEDED",
      status: 400,
    };
  }
  if (videoCount > limits.maxVideos) {
    return {
      media: [],
      usedMedia,
      error: `最多上传 ${limits.maxVideos} 个视频`,
      code: "DIARY_MAX_VIDEOS_EXCEEDED",
      status: 400,
    };
  }
  return { media: deduped, usedMedia };
}

function mediaImages(media: DiaryMediaItem[]): string[] {
  return media.filter((x) => x.type === "image").map((x) => x.id);
}

/**
 * 读取可绑定到说说的上传：编辑时允许已属于该说说的项或本人的悬空上传；
 * 发布时只允许本人的悬空上传。kind 区分图片/视频与文件附件，两者不可互换
 * （否则以文件身份上传的大图能绕过图片 10MB 限制进入九宫格）。
 */
function selectBindableUploads<T>(
  columns: string,
  kind: "media" | "file",
  ids: string[],
  userId: string,
  diaryId: string | null,
  personalOnly: boolean,
): T[] {
  const db = getDb();
  const placeholders = ids.map(() => "?").join(",");
  return (diaryId
    ? db
        .prepare(
          `SELECT ${columns} FROM diary_attachments
            WHERE id IN (${placeholders})
              AND kind = ?
              AND (diaryId = ? OR (userId = ? AND diaryId IS NULL))`,
        )
        .all(...ids, kind, diaryId, userId)
    : db
        .prepare(
          `SELECT ${columns} FROM diary_attachments
            WHERE id IN (${placeholders})
              AND kind = ?
              AND userId = ?
              AND diaryId IS NULL
              AND (? = 0 OR workspaceId IS NULL)`,
        )
        .all(...ids, kind, userId, personalOnly ? 1 : 0)) as T[];
}

function getValidDiaryFiles(
  ids: string[],
  userId: string,
  diaryId: string | null,
  personalOnly = false,
): DiaryFileAttachment[] {
  if (!ids.length) return [];
  const rows = selectBindableUploads<{ id: string; filename: string | null; mimeType: string; size: number }>(
    "id, filename, mimeType, size", "file", ids, userId, diaryId, personalOnly,
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  return normalizeDiaryFileAttachments(ids.map((id) => byId.get(id)).filter(Boolean));
}

function getValidDiaryMedia(
  ids: string[],
  userId: string,
  diaryId: string | null,
  personalOnly = false,
): DiaryMediaItem[] {
  if (!ids.length) return [];
  const rows = selectBindableUploads<{ id: string; mimeType: string }>(
    "id, mimeType", "media", ids, userId, diaryId, personalOnly,
  );
  const byId = new Map(rows.map((r) => [r.id, mediaTypeFromMime(r.mimeType)]));
  return ids
    .map((id) => {
      const type = byId.get(id);
      return type ? { id, type } : null;
    })
    .filter((x): x is DiaryMediaItem => !!x);
}

// ---------------------------------------------------------------------------
// 工具：删除一组 diary_attachments 行对应的磁盘文件
//   外键 ON DELETE CASCADE 只清 DB 行，磁盘文件需要手动收拾，否则积累孤儿。
//   返回真正 unlink 成功的文件数（仅用于日志）。
// ---------------------------------------------------------------------------
function listDiaryAttachmentPaths(ids: string[]): string[] {
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  try {
    return (getDb()
      .prepare(`SELECT path FROM diary_attachments WHERE id IN (${placeholders})`)
      .all(...ids) as { path: string }[])
      .map((row) => row?.path)
      .filter((value): value is string => !!value);
  } catch {
    return [];
  }
}

/** 在记录删除之后调用。「复制到个人空间」的说说与原件共用文件，还有记录在用就保留。 */
async function deleteDiaryAttachmentFiles(paths: string[]): Promise<number> {
  const inUse = getDb().prepare("SELECT 1 FROM diary_attachments WHERE path = ? LIMIT 1");
  let removed = 0;
  for (const filePath of paths) {
    if (inUse.get(filePath)) continue;
    try {
      await deleteAttachmentObject(filePath);
      removed++;
    } catch {
      /* 单个失败不阻塞批量 */
    }
  }
  return removed;
}

// ===========================================================================
// 说说基础接口
// ===========================================================================

/**
 * 发布一条说说
 *   body: { contentText: string, mood?: string, images?: string[], media?: DiaryMediaItem[], attachments?: Array<string | { id }> }
 *   query: workspaceId?  (personal / <uuid>，省略即个人空间)
 *   - attachments 是以 kind=file 上传的文件附件 id，与 media 分开计数与存放；
 *   - images 是先通过 POST /api/diary/attachments 上传得到的 uuid 数组；
 *     这里把它们的 diaryId 字段 UPDATE 为新 diary.id，完成"绑定"；同时
 *     把 diary_attachments.workspaceId 对齐到目标工作区（Y2：便于按工作区
 *     维度做存储配额 / 清理统计）。
 *   - 只更新真正属于当前 userId 且当前 diaryId 仍为 NULL 的行（防止有人偷接别人的图）。
 *   - 工作区 scope：必须是该工作区成员 + diaries 功能开关未被关闭（由
 *     requireWorkspaceFeature 中间件校验）。
 */
// 查询说说媒体上限配置（供 Web / Electron / Android 及第三方 API 客户端动态对齐上限，Issue #958）
diary.get("/limits", (c) => {
  return c.json(getDiaryLimits());
});

diary.post("/", requireWorkspaceFeature("diaries"), async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id")!;

  const scope = resolveDiaryScope(c, userId);
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);

  let body: any;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const { contentText, mood } = body;
  const requested = normalizeRequestedMedia(body);
  if (requested.error) {
    return c.json(
      { error: requested.error, ...(requested.code ? { code: requested.code } : {}) },
      requested.status || 400,
    );
  }
  const requestedMedia = requested.media;
  const requestedFileIds = Array.isArray(body?.attachments) ? requestedAttachmentIds(body.attachments) : [];

  // 内容、媒体与文件附件至少一项非空（纯图片 / 纯视频 / 纯附件说说也允许）
  const hasText = typeof contentText === "string" && contentText.trim().length > 0;
  if (!hasText && requestedMedia.length === 0 && requestedFileIds.length === 0) {
    return c.json({ error: "Content or media required" }, 400);
  }

  // 支持自定义发布时间（用于补录历史说说）
  // 格式：ISO 8601 或 "YYYY-MM-DD HH:MM:SS" 或 "YYYY-MM-DD"
  // 未传或无效值则使用当前时间
  //
  // 语义注意：createdAt 当前作为用户可编辑的时间线展示时间使用（非真实创建时间）。
  // 短期可接受，长期建议新增 publishedAt/displayDate 字段。
  const customCreatedAt = normalizeUtcInputToSql(body.createdAt);

  const id = crypto.randomUUID();
  const personalOnly = isRestrictedDiaryToken(c);
  const orderedValidMedia = getValidDiaryMedia(
    requestedMedia.map((x) => x.id),
    userId,
    null,
    personalOnly,
  );
  if (orderedValidMedia.length !== requestedMedia.length) {
    return c.json({ error: "媒体附件不存在或已被使用" }, 400);
  }
  const checked = validateDiaryMedia(orderedValidMedia, requested.usedMedia);
  if (checked.error) {
    return c.json(
      { error: checked.error, ...(checked.code ? { code: checked.code } : {}) },
      checked.status || 400,
    );
  }
  const media = checked.media;
  const images = mediaImages(media);
  const attachments = getValidDiaryFiles(requestedFileIds, userId, null, personalOnly);
  if (attachments.length !== requestedFileIds.length) {
    return c.json({ error: "附件不存在或已被使用" }, 400);
  }

  // 把整批写入放进事务：要么 diary 行 + 媒体/附件 attach 一起成功，要么全部回滚
  const tx = db.transaction(() => {
    if (customCreatedAt) {
      db.prepare(
        "INSERT INTO diaries (id, userId, workspaceId, contentText, mood, images, media, attachments, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        id,
        userId,
        scope.workspaceId,
        hasText ? contentText.trim() : "",
        typeof mood === "string" ? mood : "",
        JSON.stringify(images),
        JSON.stringify(media),
        JSON.stringify(attachments),
        customCreatedAt,
      );
    } else {
      db.prepare(
        "INSERT INTO diaries (id, userId, workspaceId, contentText, mood, images, media, attachments) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        id,
        userId,
        scope.workspaceId,
        hasText ? contentText.trim() : "",
        typeof mood === "string" ? mood : "",
        JSON.stringify(images),
        JSON.stringify(media),
        JSON.stringify(attachments),
      );
    }

    const boundIds = [...media.map((x) => x.id), ...attachments.map((x) => x.id)];
    if (boundIds.length > 0) {
      // 只 attach 真正"属于本人 + 仍悬空"的媒体/附件，杜绝越权 / 重复绑定。
      // Y2: 同时把 diary_attachments.workspaceId 对齐到目标 scope，保持附件
      //     与说说的工作区归属一致（便于按工作区统计磁盘占用、清理）。
      const placeholders = boundIds.map(() => "?").join(",");
      const upd = db.prepare(
        `UPDATE diary_attachments
            SET diaryId = ?, workspaceId = ?
          WHERE id IN (${placeholders})
            AND userId = ?
            AND diaryId IS NULL
            AND (? = 0 OR workspaceId IS NULL)`,
      );
      const { changes } = upd.run(id, scope.workspaceId, ...boundIds, userId, personalOnly ? 1 : 0);
      if (personalOnly && changes !== boundIds.length) {
        throw new Error("媒体附件已被使用或已移出个人空间");
      }
    }
  });

  try {
    tx();
  } catch (err: any) {
    return c.json({ error: `发布失败：${err?.message || err}` }, 500);
  }

  const created = db.prepare("SELECT * FROM diaries WHERE id = ?").get(id) as DiaryRow;
  return c.json(rowToDiary(created, userId), 201);
});

// ---------------------------------------------------------------------------
// 时间筛选与自定义发布时间统一使用 UTC 数据契约。
// ---------------------------------------------------------------------------

// 公用：把 scope + 可选 from/to 拼成 WHERE 子句 + 参数数组（cursor 由调用方追加）
// Y2:
//   - scope.personal → `userId = ? AND workspaceId IS NULL`
//   - scope.workspace → `workspaceId = ?`（全员可见，不再按 userId 过滤）
//
// 字段前缀说明：
//   timeline 列表为了拉 creatorName 与 users 表 LEFT JOIN，
//   而 users 表也存在 `createdAt`、`id` 同名列；为防止 SQLite 解析成歧义，
//   涉及双表都有的列（这里只有 createdAt）一律带 `diaries.` 表前缀。
//   `userId` 仅 diaries 有（users 叫 `id`），不需要前缀；
//   `workspaceId` 仅 diaries 有，同上。
type DiaryMediaFilter = "all" | "text" | "image" | "video";

function normalizeMediaType(raw?: string): DiaryMediaFilter {
  return raw === "text" || raw === "image" || raw === "video" ? raw : "all";
}

function normalizeSearchQuery(raw?: string): string | null {
  const q = raw?.trim();
  if (!q) return null;
  return q.slice(0, 100);
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, "\\$&");
}

function buildDiaryFilterWhere(opts: {
  scope: { scope: "personal" | "workspace"; workspaceId: string | null };
  userId: string;
  from: string | null;
  to: string | null;
  mediaType?: string;
  mood?: string;
  q?: string;
}): { sql: string; args: unknown[] } {
  let sql: string;
  const args: unknown[] = [];
  if (opts.scope.scope === "workspace") {
    sql = "diaries.workspaceId = ?";
    args.push(opts.scope.workspaceId);
  } else {
    sql = "diaries.userId = ? AND diaries.workspaceId IS NULL";
    args.push(opts.userId);
  }
  if (opts.from) {
    sql += " AND diaries.createdAt >= ?";
    args.push(opts.from);
  }
  if (opts.to) {
    sql += " AND diaries.createdAt <= ?";
    args.push(opts.to);
  }
  const mt = normalizeMediaType(opts.mediaType);
  if (mt === "video") {
    sql += " AND diaries.media LIKE ?";
    args.push('%"type":"video"%');
  } else if (mt === "image") {
    sql += " AND (diaries.media LIKE ? OR (diaries.images IS NOT NULL AND diaries.images != '[]'))";
    args.push('%"type":"image"%');
  } else if (mt === "text") {
    sql += " AND (diaries.media IS NULL OR diaries.media = '[]') AND (diaries.images IS NULL OR diaries.images = '[]')"
      + " AND (diaries.attachments IS NULL OR diaries.attachments = '[]')";
  }
  if (opts.mood) {
    sql += " AND diaries.mood = ?";
    args.push(opts.mood);
  }
  const searchQ = normalizeSearchQuery(opts.q);
  if (searchQ) {
    sql += " AND diaries.contentText LIKE ? ESCAPE ?";
    args.push("%" + escapeLike(searchQ) + "%");
    args.push("\\");
  }
  return { sql, args };
}

function buildTimeRangeWhere(
  scope: { scope: "personal" | "workspace"; workspaceId: string | null },
  userId: string,
  from: string | null,
  to: string | null,
): { sql: string; args: unknown[] } {
  return buildDiaryFilterWhere({ scope, userId, from, to });
}

// 获取时间线（分页，按时间倒序，可按 from/to 过滤）
diary.get("/timeline", requireWorkspaceFeature("diaries"), (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id")!;
  const cursor = c.req.query("cursor"); // 上次最后一条的 createdAt
  const limit = Math.min(parseInt(c.req.query("limit") || "20"), 50);
  const from = normalizeUtcDateBound(c.req.query("from"), "from");
  const to = normalizeUtcDateBound(c.req.query("to"), "to");

  const scope = resolveDiaryScope(c, userId);
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);

  const mediaType = c.req.query("mediaType");
  const mood = c.req.query("mood");
  const q = c.req.query("q");

  const { sql: whereSql, args } = buildDiaryFilterWhere({ scope, userId, from, to, mediaType, mood, q });
  let finalWhere = whereSql;
  const finalArgs = [...args];
  if (cursor) {
    // 带 diaries. 前缀：因为本 SELECT 与 users 表 LEFT JOIN，避免 createdAt 歧义。
    finalWhere += " AND diaries.createdAt < ?";
    finalArgs.push(cursor);
  }

  const rows = db
    .prepare(
      // creatorName: LEFT JOIN users 取创建者用户名（工作区下展示"谁发的"）。
      // diaries.* 保留原契约；新增 creatorName 字段由 rowToDiary 透传给前端。
      // ORDER BY 显式带 diaries.createdAt 前缀，避免和 users 表潜在的同名列歧义。
      `SELECT diaries.*, users.username AS creatorName
       FROM diaries LEFT JOIN users ON users.id = diaries.userId
       WHERE ${finalWhere}
       ORDER BY diaries.createdAt DESC
       LIMIT ?`,
    )
    .all(...finalArgs, limit) as DiaryRow[];

  const hasMore = rows.length === limit;
  const nextCursor = rows.length > 0 ? rows[rows.length - 1].createdAt : null;

  return c.json({
    items: rows.map((row) => rowToDiary(row, userId)),
    hasMore,
    nextCursor,
  });
});

/**
 * 编辑一条说说
 *   PUT /api/diary/:id
 *   body: { contentText?: string, mood?: string, images?: string[], media?: DiaryMediaItem[], attachments?: Array<string | { id }> }
 *
 * 鉴权：复用 canManageResource —— 个人说说仅作者本人；工作区说说允许
 *        作者本人 + 该工作区 admin/owner（与 DELETE 同口径）。
 *
 * 处理要点：
 *   - 仅更新调用方显式传入的字段（undefined 跳过，不会被清空）；
 *   - 图片更新（images 字段）需要做"差集 attach / 反 attach"：
 *       新增：把"属于本人 + 仍悬空"的图片 attach 到该 diary；
 *       移除：把"属于本人 + 当前 attach 到该 diary 但不在新列表里"的图片
 *             连同磁盘文件一并删除（与 DELETE 整条说说同口径）。
 *     这样既保证存量图片不被反复改写，也避免漏删导致磁盘孤儿；
 *   - 文件附件（attachments 字段）同样按差集处理，但与媒体各管各的：只传 media
 *     不会删除附件，只传 attachments 也不会动图片/视频；
 *   - 与 POST 一样：text、媒体、附件至少一项非空，纯空说说不允许保存；
 *   - 整批写入放进事务，部分失败整体回滚；被移除项的磁盘文件在事务提交后才删除，
 *     避免出现"文件删了但 diary 没改"的中间态。
 */
diary.put("/:id", (c) => {
  return (async () => {
    const db = getDb();
    const userId = c.req.header("X-User-Id")!;
    const id = c.req.param("id");

    const row = db
      .prepare("SELECT * FROM diaries WHERE id = ?")
      .get(id) as DiaryRow | undefined;
    if (!row) return c.json({ error: "Not found" }, 404);

    if (!canManageResource(row.userId, row.workspaceId, userId)) {
      return c.json({ error: "无权编辑该说说", code: "FORBIDDEN" }, 403);
    }

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON" }, 400);
    }

    // 解析输入。注意"未传"和"传空字符串/空数组"含义不同：
    //   - 未传（undefined）：保持不变；
    //   - 显式传入：覆盖该字段。
    const newContentText: string | undefined =
      typeof body.contentText === "string" ? body.contentText.trim() : undefined;
    const newMood: string | undefined =
      typeof body.mood === "string" ? body.mood : undefined;
    const newCreatedAt: string | null | undefined =
      body.createdAt !== undefined ? normalizeUtcInputToSql(body.createdAt) : undefined;
    const mediaProvided = Array.isArray(body.media) || Array.isArray(body.images);
    const requested = mediaProvided ? normalizeRequestedMedia(body) : null;
    if (requested?.error) {
      return c.json(
        { error: requested.error, ...(requested.code ? { code: requested.code } : {}) },
        requested.status || 400,
      );
    }
    const requestedFileIds = Array.isArray(body.attachments) ? requestedAttachmentIds(body.attachments) : null;

    const currentMedia = (() => {
      const parsed = parseDiaryMedia(row.media);
      if (parsed.length > 0) return parsed;
      return parseDiaryImages(row.images).map((mediaId) => ({ id: mediaId, type: "image" as const }));
    })();
    const currentFiles = normalizeDiaryFileAttachments(row.attachments);

    // 计算合并后的最终值（仅用来做"text、media、附件至少一项非空"校验）
    const finalText = newContentText !== undefined ? newContentText : row.contentText;
    const finalMediaPreview = requested ? requested.media : currentMedia;
    const finalFileCount = requestedFileIds ? requestedFileIds.length : currentFiles.length;
    if (!finalText && finalMediaPreview.length === 0 && finalFileCount === 0) {
      return c.json({ error: "Content or media required" }, 400);
    }

    // 如果调用方没改任何字段，直接回当前值（幂等）
    if (
      newContentText === undefined &&
      newMood === undefined &&
      newCreatedAt === undefined &&
      !mediaProvided &&
      !requestedFileIds
    ) {
      return c.json(rowToDiary(row, userId));
    }

    // 准备媒体差集（仅当调用方显式传入 media/images 时才处理）
    let toUnlinkIds: string[] = [];
    let finalMediaOrder: DiaryMediaItem[] = [];
    if (requested) {
      const requestedIds = requested.media.map((x) => x.id);
      finalMediaOrder = getValidDiaryMedia(requestedIds, userId, id);
      if (finalMediaOrder.length !== requested.media.length) {
        return c.json({ error: "媒体附件不存在或已被使用" }, 400);
      }
      const checked = validateDiaryMedia(finalMediaOrder, requested.usedMedia);
      if (checked.error) {
        return c.json(
          { error: checked.error, ...(checked.code ? { code: checked.code } : {}) },
          checked.status || 400,
        );
      }
      finalMediaOrder = checked.media;

      const currentRows = db
        .prepare("SELECT id FROM diary_attachments WHERE diaryId = ? AND kind = 'media'")
        .all(id) as { id: string }[];
      const currentIds = new Set(currentRows.map((r) => r.id));
      const targetIds = new Set(finalMediaOrder.map((x) => x.id));
      toUnlinkIds = [...currentIds].filter((x) => !targetIds.has(x));
    }

    // 准备附件差集（仅当调用方显式传入 attachments 时才处理）
    let finalFiles: DiaryFileAttachment[] = [];
    if (requestedFileIds) {
      finalFiles = getValidDiaryFiles(requestedFileIds, userId, id);
      if (finalFiles.length !== requestedFileIds.length) {
        return c.json({ error: "附件不存在或已被使用" }, 400);
      }
      const targetFileIds = new Set(requestedFileIds);
      const currentFileRows = db
        .prepare("SELECT id FROM diary_attachments WHERE diaryId = ? AND kind = 'file'")
        .all(id) as { id: string }[];
      toUnlinkIds.push(...currentFileRows.map((r) => r.id).filter((x) => !targetFileIds.has(x)));
    }

    // 先记下被移除项的文件路径；DB 行在事务里删除，磁盘文件等事务提交后再删。
    const unlinkPaths = listDiaryAttachmentPaths(toUnlinkIds);

    const tx = db.transaction(() => {
      if (toUnlinkIds.length > 0) {
        const ph = toUnlinkIds.map(() => "?").join(",");
        db.prepare(
          `DELETE FROM diary_attachments WHERE id IN (${ph}) AND diaryId = ?`,
        ).run(...toUnlinkIds, id);
      }

      // 1) 处理媒体：attach 新媒体
      if (requested) {
        // attach 新增的悬空媒体到该 diary（顺序保留交给最后一步覆写 media 字段）
        const newOnes = finalMediaOrder
          .map((x) => x.id)
          .filter((x) => !currentMedia.some((m) => m.id === x));
        if (newOnes.length > 0) {
          const ph = newOnes.map(() => "?").join(",");
          db.prepare(
            `UPDATE diary_attachments
                SET diaryId = ?, workspaceId = ?
              WHERE id IN (${ph})
                AND userId = ?
                AND (diaryId IS NULL OR diaryId = ?)`,
          ).run(id, row.workspaceId, ...newOnes, userId, id);
        }
      }

      // 1b) 处理附件：attach 新增的悬空附件
      if (requestedFileIds) {
        const newFiles = finalFiles
          .map((x) => x.id)
          .filter((x) => !currentFiles.some((file) => file.id === x));
        if (newFiles.length > 0) {
          const ph = newFiles.map(() => "?").join(",");
          db.prepare(
            `UPDATE diary_attachments
                SET diaryId = ?, workspaceId = ?
              WHERE id IN (${ph})
                AND userId = ?
                AND (diaryId IS NULL OR diaryId = ?)`,
          ).run(id, row.workspaceId, ...newFiles, userId, id);
        }
      }

      // 2) 更新 diary 主行
      const updates: string[] = [];
      const args: unknown[] = [];
      if (newContentText !== undefined) {
        updates.push("contentText = ?");
        args.push(newContentText);
      }
      if (newMood !== undefined) {
        updates.push("mood = ?");
        args.push(newMood);
      }
      if (newCreatedAt !== undefined) {
        updates.push("createdAt = ?");
        args.push(newCreatedAt);
      }
      if (requested) {
        updates.push("images = ?");
        args.push(JSON.stringify(mediaImages(finalMediaOrder)));
        updates.push("media = ?");
        args.push(JSON.stringify(finalMediaOrder));
      }
      if (requestedFileIds) {
        updates.push("attachments = ?");
        args.push(JSON.stringify(finalFiles));
      }
      if (updates.length > 0) {
        args.push(id);
        db.prepare(
          `UPDATE diaries SET ${updates.join(", ")} WHERE id = ?`,
        ).run(...args);
      }
    });

    try {
      tx();
    } catch (err: any) {
      return c.json({ error: `保存失败：${err?.message || err}` }, 500);
    }
    await deleteDiaryAttachmentFiles(unlinkPaths);

    // 返回更新后的整条记录（顺手 LEFT JOIN 取 creatorName 保持契约一致）
    const updated = db
      .prepare(
        `SELECT diaries.*, users.username AS creatorName
           FROM diaries LEFT JOIN users ON users.id = diaries.userId
          WHERE diaries.id = ?`,
      )
      .get(id) as DiaryRow;
    return c.json(rowToDiary(updated, userId));
  })();
});

// 删除一条说说（同时清理它名下所有图片：磁盘 + DB 行）
// Y2: 工作区说说走 canManageResource —— 创建者本人 + admin/owner 可删；
//      个人说说仍只有创建者本人可删。
diary.delete("/:id", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id")!;
  const id = c.req.param("id");

  const row = db
    .prepare("SELECT id, userId, workspaceId FROM diaries WHERE id = ?")
    .get(id) as { id: string; userId: string; workspaceId: string | null } | undefined;
  if (!row) return c.json({ error: "Not found" }, 404);

  if (!canManageResource(row.userId, row.workspaceId, userId)) {
    return c.json({ error: "无权删除该说说", code: "FORBIDDEN" }, 403);
  }

  // 先记下文件路径（DELETE CASCADE 之后行就没了，查不到 path）
  const paths = listDiaryAttachmentPaths(diaryAttachmentsRepository.listIdsByDiaryId(id));

  // diary_attachments 通过 ON DELETE CASCADE 自动清理
  db.prepare("DELETE FROM diaries WHERE id = ?").run(id);
  await deleteDiaryAttachmentFiles(paths);
  return c.json({ success: true });
});

// 统计
//   - 不带 from/to：返回"全部 + 今日"两个数（保留旧行为，兼容已有调用）
//   - 带 from/to：返回当前筛选范围内的总数（todayCount 仍按"今日"统计，不受筛选影响）
// Y2: 按 scope（personal / workspace）统计；工作区模式下 todayCount 也按 workspace
//      统计（不再限定 userId），与 timeline 的可见范围保持一致。
diary.get("/stats", requireWorkspaceFeature("diaries"), (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id")!;
  const from = normalizeUtcDateBound(c.req.query("from"), "from");
  const to = normalizeUtcDateBound(c.req.query("to"), "to");

  const scope = resolveDiaryScope(c, userId);
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);

  const mediaType = c.req.query("mediaType");
  const mood = c.req.query("mood");
  const q = c.req.query("q");

  const { sql: whereSql, args } = buildDiaryFilterWhere({ scope, userId, from, to, mediaType, mood, q });
  const total = (
    db
      .prepare(`SELECT COUNT(*) as count FROM diaries WHERE ${whereSql}`)
      .get(...args) as any
  ).count;

  // 今日发布数：始终按"今天"统计，独立于筛选范围（前端用作活跃度参考）。
  const today = new Date().toISOString().split("T")[0];
  const todayCount = (() => {
    if (scope.scope === "workspace") {
      return (
        db
          .prepare(
            "SELECT COUNT(*) as count FROM diaries WHERE workspaceId = ? AND createdAt >= ?",
          )
          .get(scope.workspaceId, today) as any
      ).count;
    }
    return (
      db
        .prepare(
          "SELECT COUNT(*) as count FROM diaries WHERE userId = ? AND workspaceId IS NULL AND createdAt >= ?",
        )
        .get(userId, today) as any
    ).count;
  })();

  return c.json({ total, todayCount });
});

// ===========================================================================
// 说说媒体上传（受 JWT 保护）
//   挂在 /api/diary/attachments，返回的 url 走下面 handleDownloadDiaryImage。
// ===========================================================================

/**
 * 上传一个说说媒体或文件附件。
 *   POST /api/diary/attachments
 *   query: workspaceId?  (personal / <uuid>)
 *   multipart: file, kind?（'file' = 文件附件；缺省 = 图片/视频）
 *
 * 此时返回的附件 diaryId 是 NULL，等用户实际点"发布"时 POST /api/diary
 * 再带上 media / attachments 完成绑定（见上面 diary.post 注释）。
 *
 * kind=file 的策略与任务附件一致：大小上限 MAX_ATTACHMENT_SIZE_MB（默认 100MB），
 * 拦截可执行、脚本以及会在浏览器里执行的类型（HTML / SVG / JS 等）。
 *
 * Y2:
 *   - 上传时即记录目标 workspaceId（若指定工作区且为成员）；diary 发布时若
 *     scope 不一致会被 UPDATE 一次对齐（见 diary.post）；
 *   - orphan 上限"50 张"按 scope 分别计数（避免在工作区上传把个人空间额度也吃光）。
 */
diary.post("/attachments", requireWorkspaceFeature("diaries"), async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const db = getDb();

  const scope = resolveDiaryScope(c, userId);
  if (scope.error) return c.json({ error: scope.error, code: "FORBIDDEN" }, 403);

  let body: Record<string, any>;
  try {
    body = await c.req.parseBody();
  } catch {
    return c.json({ error: "invalid multipart body" }, 400);
  }

  const file = body.file;
  if (!(file instanceof File)) {
    return c.json({ error: "file 字段缺失或非文件" }, 400);
  }

  const kind: "media" | "file" = body.kind === "file" ? "file" : "media";
  const checked = checkDiaryUpload(kind, file.type, file.size, file.name || "");
  if ("error" in checked) return c.json({ error: checked.error }, checked.status);
  const { mime, mediaType, ext } = checked;

  // 单用户当前悬空附件数限制：防止恶意客户端只上传不发布把磁盘怼爆。
  // 这里用一个简单上限 50 张：正常用户撑死也就一次发 9 张；触发就回 429。
  // Y2: 按 scope 分别计数。
  const orphanCount = diaryAttachmentsRepository.countOrphans(userId, scope.workspaceId);
  if (orphanCount >= 50) {
    return c.json(
      { error: "上传过于频繁，请稍后再试", code: "TOO_MANY_PENDING" },
      429,
    );
  }

  ensureAttachmentsDir();
  const id = crypto.randomUUID();
  const filename = `${id}.${ext}`;
  const displayName = file.name || filename;

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    await writeAttachmentObject(filename, buffer, mime);
  } catch (err: any) {
    return c.json({ error: `写入文件失败: ${err?.message || err}` }, 500);
  }

  try {
    db.prepare(
      `INSERT INTO diary_attachments (id, diaryId, userId, workspaceId, mimeType, size, path, kind, filename)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, userId, scope.workspaceId, mime, file.size, filename, kind, kind === "file" ? displayName : null);
  } catch (err: any) {
    try {
      await deleteAttachmentObject(filename);
    } catch {
      /* ignore */
    }
    return c.json({ error: `写入数据库失败: ${err?.message || err}` }, 500);
  }

  return c.json(
    {
      id,
      url: `/api/diary/attachments/${id}`,
      accessUrls: createDiaryAccessUrls(userId, [id]),
      mimeType: mime,
      size: file.size,
      filename: displayName,
      type: kind === "file" ? "file" : mediaType,
    },
    201,
  );
});

/**
 * 批量换取展示地址：草稿里的上传、手机端本地时间线等拿不到接口随附的地址时使用。
 * 只返回当前用户能看的那些。
 */
diary.post("/attachments/access-urls", async (c) => {
  const userId = c.req.header("X-User-Id") || "";
  const body = await c.req.json().catch(() => null);
  if (!Array.isArray(body?.ids) || body.ids.length > 500 || body.ids.some((id: unknown) => typeof id !== "string")) {
    return c.json({ error: "请提供最多 500 个附件 ID", code: "INVALID_ATTACHMENT_IDS" }, 400);
  }
  return c.json({ accessUrls: createDiaryAccessUrls(userId, body.ids) });
});

// 带登录凭证直接下载（走完 JWT 中间件，X-User-Id 由服务端写入）。
diary.get("/attachments/:id", (c) => {
  const id = c.req.param("id");
  if (!findViewableDiaryAttachment(id, c.req.header("X-User-Id") || "")) {
    return c.json({ error: "无权访问该附件", code: "FORBIDDEN" }, 403);
  }
  return sendDiaryAttachment(c, id);
});

/**
 * 删除一张悬空（未绑定 diary）的图片。前端在用户预览时点 × 会调用此接口。
 * 已绑定 diary 的图片不允许通过这里删除（要走 DELETE /api/diary/:id 整条删）。
 */
diary.delete("/attachments/:id", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "";
  const id = c.req.param("id");

  const row = diaryAttachmentsRepository.getByIdForDelete(id);
  if (!row) return c.json({ error: "图片不存在" }, 404);
  if (row.userId !== userId) {
    return c.json({ error: "无权删除该图片" }, 403);
  }
  if (row.diaryId) {
    return c.json(
      { error: "图片已发布，请删除整条说说", code: "ALREADY_BOUND" },
      400,
    );
  }

  try {
    await deleteAttachmentObject(row.path);
  } catch {
    /* 磁盘删失败不阻塞 DB 删 */
  }
  diaryAttachmentsRepository.delete(id);
  return c.json({ success: true });
});

// ===========================================================================
// 下载（不走 JWT；index.ts 会显式挂在 JWT 之前）
// ===========================================================================

/**
 * JWT 中间件之前的下载入口：
 *   1. 带签名地址（?exp=&sig=&scope=）→ 复核当前权限后返回；
 *   2. 带 Authorization → 交给中间件之后的同路径路由验证身份；
 *   3. 裸链只在 ATTACHMENT_LEGACY_PUBLIC_URL=true 时放行。
 */
export async function handleDownloadDiaryImage(c: Context, next?: Next): Promise<Response | void> {
  const id = c.req.param("id");
  const exp = c.req.query("exp"), sig = c.req.query("sig"), scope = c.req.query("scope");
  if (exp && sig && scope) {
    const verified = verifyAttachmentSignature(id, exp, sig, scope, "diary");
    if (!verified.valid) {
      return c.json({ error: "签名无效或已过期", code: "INVALID_SIGNATURE", reason: verified.reason }, 403);
    }
    return sendDiaryAttachment(c, id);
  }
  if (next && c.req.header("Authorization")) return next();
  if (!isLegacyPublicUrlEnabled()) return c.json({ error: "需要签名 URL 或登录凭证", code: "SIGNATURE_REQUIRED" }, 401);
  return sendDiaryAttachment(c, id);
}

/**
 * 返回说说附件内容。调用前必须已经完成授权。
 *   - 图片/视频媒体按不可变内容长缓存（仅浏览器私有缓存）；文件附件按任务附件策略私有缓存。
 */
async function sendDiaryAttachment(c: Context, id: string): Promise<Response> {
  const db = getDb();
  const row = db
    .prepare("SELECT id, mimeType, path, kind, filename FROM diary_attachments WHERE id = ?")
    .get(id) as { id: string; mimeType: string; path: string; kind: string | null; filename: string | null } | undefined;
  if (!row) return c.json({ error: "媒体不存在" }, 404);

  // 文件附件沿用任务附件的响应策略：私有缓存 + nosniff；只有图片/PDF/音视频/安全文本
  // 内联展示，其余类型或 ?download=1 按附件下载并带上原始文件名。图片/视频媒体不变。
  const isFile = row.kind === "file";
  if (isFile && c.req.query("download") === "1") {
    const redirect = await directAttachmentDownload(c, row.path, row.filename || "attachment");
    if (redirect) return redirect;
  }
  const isVideo = row.mimeType.startsWith("video/");
  const supportsRange = isVideo || (isFile && row.mimeType.startsWith("audio/"));
  const cacheHeaders: Record<string, string> = isFile
    ? {
        "Content-Type": row.mimeType || "application/octet-stream",
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      }
    : {
        "Content-Type": row.mimeType || "application/octet-stream",
        "Cache-Control": "private, max-age=31536000, immutable",
      };
  if (isFile && (c.req.query("download") === "1" || !shouldInlineTaskAttachment(row.mimeType))) {
    cacheHeaders["Content-Disposition"] = encodeContentDispositionFilename(row.filename || "attachment");
  }

  // 非音视频文件（图片、文档等）：保持原逻辑，完整读取返回
  if (!supportsRange) {
    const buffer = await readAttachmentObject(row.path);
    if (!buffer) {
      return c.json({ error: "media file missing" }, 404);
    }
    return new Response(new Uint8Array(buffer), { headers: cacheHeaders });
  }

  // 视频（以及音频附件）：支持 Range 请求，Safari / iOS 播放依赖它
  const size = await getAttachmentSize(row.path);
  if (size === null || size <= 0) {
    return c.json({ error: "media file missing" }, 404);
  }

  const rangeHeader = c.req.header("Range");
  cacheHeaders["Accept-Ranges"] = "bytes";

  // 无 Range 请求：返回完整文件（带 Accept-Ranges 提示浏览器可以分段请求）
  if (!rangeHeader) {
    const buffer = await readAttachmentObject(row.path);
    if (!buffer) {
      return c.json({ error: "media file missing" }, 404);
    }
    cacheHeaders["Content-Length"] = String(size);
    return new Response(new Uint8Array(buffer), { headers: cacheHeaders });
  }

  // 解析 Range header
  const parsed = parseRangeHeader(rangeHeader, size);
  if (!parsed) {
    return new Response(null, {
      status: 416,
      headers: {
        ...cacheHeaders,
        "Content-Range": `bytes */${size}`,
      },
    });
  }

  const { start, end, contentLength } = parsed;
  const rangeBuffer = await readAttachmentRange(row.path, start, end);
  if (!rangeBuffer) {
    return c.json({ error: "failed to read media range" }, 500);
  }

  return new Response(new Uint8Array(rangeBuffer), {
    status: 206,
    headers: {
      ...cacheHeaders,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(contentLength),
    },
  });
}

/**
 * 解析 HTTP Range header，仅支持单段 Range。
 * 支持格式：bytes=0-99, bytes=100-, bytes=-500
 */
function parseRangeHeader(
  rangeHeader: string,
  size: number,
): { start: number; end: number; contentLength: number } | null {
  const match = rangeHeader.trim().match(/^bytes=(\d+)-(\d*)$/);
  if (match) {
    const start = parseInt(match[1], 10);
    const endPart = match[2];
    const end = endPart ? parseInt(endPart, 10) : size - 1;
    if (start > end || start >= size) return null;
    return { start, end: Math.min(end, size - 1), contentLength: Math.min(end, size - 1) - start + 1 };
  }
  // bytes=-N (suffix range: 最后 N 个字节)
  const suffixMatch = rangeHeader.trim().match(/^bytes=-(\d+)$/);
  if (suffixMatch) {
    const n = parseInt(suffixMatch[1], 10);
    if (n <= 0) return null;
    const start = Math.max(0, size - n);
    return { start, end: size - 1, contentLength: size - start };
  }
  return null;
}

// ===========================================================================
// 孤儿清理// 孤儿清理：进程启动时跑一次 + 每 6 小时跑一次
//   清理超过 ORPHAN_TTL_MS 仍未绑定 diaryId 的悬空附件（DB 行 + 磁盘文件）。
//   这里用 setInterval 而不是 cron，单进程部署够用；多进程部署只会有一个把活干掉，
//   重复执行也是幂等的（已删的找不到行就跳过），无副作用。
// ===========================================================================
async function sweepOrphanDiaryImages(): Promise<number> {
  try {
    const cutoffIso = new Date(Date.now() - ORPHAN_TTL_MS)
      .toISOString()
      .slice(0, 19)
      .replace("T", " ");
    const ids = diaryAttachmentsRepository.listExpiredOrphans(cutoffIso);
    if (!ids.length) return 0;
    const paths = listDiaryAttachmentPaths(ids);
    diaryAttachmentsRepository.deleteByIds(ids);
    const removed = await deleteDiaryAttachmentFiles(paths);
    if (removed > 0) {
      console.log(
        `[diary] swept ${ids.length} orphan diary images (unlinked ${removed} files)`,
      );
    }
    return ids.length;
  } catch (err) {
    console.warn("[diary] sweepOrphanDiaryImages failed:", err);
    return 0;
  }
}

// 启动后延后 30 秒跑第一次（避开服务刚起来时的拥塞），之后每 6 小时一次。
// 后台清理任务不是进程存活条件：不阻止测试/CLI 在业务结束后正常退出。
// 正常运行的服务仍由 HTTP/WebSocket 等活动句柄保持存活，定时清理照常执行。
// 这个进程级定时器只适用于常驻的 Node 后端。
if (!isRuntimeDatabaseDeferred()) {
  const initialOrphanSweepTimer = setTimeout(() => void sweepOrphanDiaryImages(), 30_000);
  initialOrphanSweepTimer.unref();
  const periodicOrphanSweepTimer = setInterval(() => void sweepOrphanDiaryImages(), 6 * 60 * 60 * 1000);
  periodicOrphanSweepTimer.unref();
}

export default diary;
