/**
 * 附件签名 URL 工具（SEC-ATTACHMENT-01 / ISSUE-216）
 *
 * 签名 URL 格式：/api/attachments/:id?exp=<timestamp>&sig=<hmac>&scope=<scope>
 * 签名内容：HMAC-SHA256(secret, attachmentId + exp + scope)
 *
 * v2 scope 不再只是一个不可解释的字符串，而是携带可重新校验的授权上下文：
 *   - user：某个已登录用户读取某篇笔记；
 *   - file：某个已登录用户读取文件管理中主动保存的独立文件；
 *   - share：某个仍有效的单篇公开分享读取某篇笔记；
 *   - publication：某个仍有效的笔记本发布读取目录树中的笔记；
 *   - diary：某个已登录用户读取说说附件（另一张表，只在说说下载地址上有效）。
 *
 * 每次附件请求都会重新检查当前 ACL / 分享状态，因此成员移除、分享撤销或过期后，
 * 已经签发的 URL 也会立即失效，而不是只能等待 exp 到期。
 */
import crypto from "crypto";
import { getDb } from "../db/schema";
import { resolveEffectiveNoteCapabilities } from "../services/share-capabilities";
import { isAttachmentExternalAccessEnabled } from "../services/attachment-link-policy";
import { findViewableDiaryAttachment } from "../services/diaryAttachmentAccess";
import {
  isManualFileManagerUpload,
  resolveFileAttachmentAccess,
  type FileAttachmentAccessRow,
} from "../services/fileAttachmentAccess";

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // 12 小时：覆盖长时间编辑会话
const MAX_TTL_MS = 24 * 60 * 60 * 1000;     // 24 小时；访问权限仍会逐请求复核
const SCOPE_PREFIX = "v2.";
const MAX_SCOPE_LENGTH = 1024;

// PERF-ATTACHMENT-01：exp 若直接取Date.now()+ttl，每次签发都会得到不同的秒数，
// 完整URL（exp+sig 都编码在查询串里）也就跟着每次变化。前端在打开笔记时会
// 反复调用 /access/urls 重新换取附件地址（见 attachments.ts:186），如果这几次
// 调用之间 exp 不同，浏览器按完整 URL 区分缓存条目，同一张图片也无法复用之前
// 拿到的 ETag —— 这是"图片密集笔记反复切换仍要整张重下"的直接原因之一。
//
// 把过期时间向上取整到固定窗口边界，可以让"短时间内的多次签发"落到同一个
// exp（因而同一个 sig、同一个完整 URL）上，同时仍然保证：
//   - 实际有效期 >= 调用方请求的 ttl（只会因为取整而"多给一点"，绝不会提前过期）；
//   - 取整带来的最大额外时长 = 窗口大小，远小于 MAX_TTL_MS 与 DEFAULT_TTL_MS
//     之间 12 小时的余量，不会导致签名在验证时被 exp_too_long 拒绝。
const EXP_QUANTIZATION_WINDOW_MS = 15 * 60 * 1000; // 15 分钟

export type AttachmentAccessScope =
  | { version: 2; kind: "user"; subjectId: string; noteId: string; allowDownload: boolean }
  | { version: 2; kind: "file"; subjectId: string; attachmentId: string; allowDownload: boolean }
  | { version: 2; kind: "share"; subjectId: string; noteId: string; allowDownload: boolean }
  | { version: 2; kind: "publication"; subjectId: string; noteId: string; allowDownload: boolean }
  | { version: 2; kind: "diary"; subjectId: string; attachmentId: string; allowDownload: boolean };

export interface AttachmentSignatureVerification {
  valid: boolean;
  reason?: string;
  accessKind?: AttachmentAccessScope["kind"];
  allowDownload?: boolean;
}

function getSigningSecret(): string {
  const explicit = process.env.ATTACHMENT_SIGNING_SECRET;
  if (explicit && explicit.length >= 16) return explicit;
  const jwtSecret = process.env.JWT_SECRET || "nowen-note-secret-key-change-in-production";
  return crypto.createHmac("sha256", jwtSecret).update("attachment-signing-v1").digest("hex");
}

function encodeScope(scope: AttachmentAccessScope): string {
  const payload = Buffer.from(JSON.stringify(scope), "utf8").toString("base64url");
  return `${SCOPE_PREFIX}${payload}`;
}

export function createUserAttachmentScope(userId: string, noteId: string, allowDownload = true): string {
  return encodeScope({ version: 2, kind: "user", subjectId: userId, noteId, allowDownload });
}

export function createFileAttachmentScope(
  userId: string,
  attachmentId: string,
  allowDownload = true,
): string {
  return encodeScope({ version: 2, kind: "file", subjectId: userId, attachmentId, allowDownload });
}

export function createShareAttachmentScope(shareId: string, noteId: string, allowDownload = true): string {
  return encodeScope({ version: 2, kind: "share", subjectId: shareId, noteId, allowDownload });
}

export function createPublicationAttachmentScope(
  publicationId: string,
  noteId: string,
  allowDownload = true,
): string {
  return encodeScope({ version: 2, kind: "publication", subjectId: publicationId, noteId, allowDownload });
}

export function createDiaryAttachmentScope(userId: string, attachmentId: string): string {
  return encodeScope({ version: 2, kind: "diary", subjectId: userId, attachmentId, allowDownload: true });
}

export function parseAttachmentAccessScope(raw: string): AttachmentAccessScope | null {
  if (!raw || raw.length > MAX_SCOPE_LENGTH || !raw.startsWith(SCOPE_PREFIX)) return null;
  try {
    const decoded = Buffer.from(raw.slice(SCOPE_PREFIX.length), "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as Record<string, unknown>;
    if (parsed.version !== 2) return null;
    const kind = parsed.kind;
    if (kind !== "user" && kind !== "file" && kind !== "share" && kind !== "publication" && kind !== "diary") return null;
    if (typeof parsed.subjectId !== "string" || !parsed.subjectId.trim()) return null;
    if (parsed.subjectId.length > 256) return null;

    if (kind === "file" || kind === "diary") {
      if (typeof parsed.attachmentId !== "string" || !parsed.attachmentId.trim()) return null;
      if (parsed.attachmentId.length > 256) return null;
      return {
        version: 2,
        kind,
        subjectId: parsed.subjectId,
        attachmentId: parsed.attachmentId,
        allowDownload: parsed.allowDownload !== false,
      };
    }

    if (typeof parsed.noteId !== "string" || !parsed.noteId.trim()) return null;
    if (parsed.noteId.length > 256) return null;
    return {
      version: 2,
      kind,
      subjectId: parsed.subjectId,
      noteId: parsed.noteId,
      allowDownload: parsed.allowDownload !== false,
    };
  } catch {
    return null;
  }
}

function isExpiredDate(value: unknown): boolean {
  if (!value) return false;
  const time = new Date(String(value)).getTime();
  return Number.isFinite(time) && time <= Date.now();
}

/**
 * 复核签名 scope 当前是否仍有读取权限。
 *
 * 注意：这里按 attachmentId 再查一次 noteId，防止把 A 笔记签发的 scope 套到 B 笔记附件。
 */
export function verifyAttachmentAccessScope(
  attachmentId: string,
  rawScope: string,
  resource: "attachment" | "diary" = "attachment",
): AttachmentSignatureVerification {
  const scope = parseAttachmentAccessScope(rawScope);
  // 说说附件和笔记附件是两张表，签名不能串用：否则同 ID 的一条记录能换来另一张表的读取权。
  if (resource === "diary" || scope?.kind === "diary") {
    if (resource !== "diary" || scope?.kind !== "diary" || scope.attachmentId !== attachmentId
      || !findViewableDiaryAttachment(attachmentId, scope.subjectId)) {
      return { valid: false, reason: "diary_access_denied" };
    }
    return { valid: true, accessKind: "diary", allowDownload: true };
  }
  if (!scope) {
    // 仅为极少数历史集成保留显式兼容开关，默认拒绝不可复核的旧 scope。
    if (process.env.ATTACHMENT_ALLOW_LEGACY_SIGNED_SCOPE === "true"
      && isAttachmentExternalAccessEnabled(attachmentId)) return { valid: true };
    return { valid: false, reason: "unsupported_scope" };
  }

  const db = getDb();
  const attachment = db
    .prepare("SELECT id, noteId, userId, workspaceId, uploadSource FROM attachments WHERE id = ?")
    .get(attachmentId) as FileAttachmentAccessRow | undefined;
  if (!attachment) return { valid: false, reason: "attachment_not_found", accessKind: scope.kind };

  if (scope.kind === "file") {
    if (scope.attachmentId !== attachmentId || !isManualFileManagerUpload(attachment)) {
      return { valid: false, reason: "file_scope_mismatch", accessKind: "file" };
    }
    const access = resolveFileAttachmentAccess(attachment, scope.subjectId);
    if (!access.canView) {
      return { valid: false, reason: "file_access_revoked", accessKind: "file" };
    }
    return {
      valid: true,
      accessKind: "file",
      allowDownload: scope.allowDownload && access.canDownload,
    };
  }

  if (!attachment.noteId || attachment.noteId !== scope.noteId) {
    return { valid: false, reason: "note_mismatch", accessKind: scope.kind };
  }

  if (scope.kind === "user") {
    const capabilities = resolveEffectiveNoteCapabilities(scope.noteId, scope.subjectId);
    if (!capabilities.read) {
      return { valid: false, reason: "user_access_revoked", accessKind: "user" };
    }
    return {
      valid: true,
      accessKind: "user",
      allowDownload: scope.allowDownload && capabilities.download,
    };
  }

  if (scope.kind === "share") {
    if (!isAttachmentExternalAccessEnabled(attachmentId)) {
      return { valid: false, reason: "file_external_access_disabled", accessKind: scope.kind };
    }
    const share = db
      .prepare(`SELECT noteId, isActive, expiresAt FROM shares WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM notes WHERE notes.id = shares.noteId AND notes.isTrashed = 1)`)
      .get(scope.subjectId) as
      | { noteId: string; isActive: number; expiresAt: string | null }
      | undefined;
    if (!share || share.noteId !== scope.noteId || !share.isActive) {
      return { valid: false, reason: "share_access_revoked", accessKind: "share" };
    }
    if (isExpiredDate(share.expiresAt)) {
      return { valid: false, reason: "share_expired", accessKind: "share" };
    }
    return { valid: true, accessKind: "share", allowDownload: scope.allowDownload };
  }

  // 笔记本发布：必须仍处于启用、未过期状态，且目标笔记仍位于发布目录树中。
  if (!isAttachmentExternalAccessEnabled(attachmentId)) {
    return { valid: false, reason: "file_external_access_disabled", accessKind: scope.kind };
  }
  // 回收站笔记、已删除目录和带密码的子目录不允许通过旧签名继续访问；锁定笔记只是只读，图片仍随正文公开。
  try {
    const publication = db.prepare(`
      WITH RECURSIVE published_tree(id) AS (
        SELECT p.notebookId
        FROM notebook_publications p
        JOIN notebooks root ON root.id = p.notebookId
        WHERE p.id = ? AND root.isDeleted = 0
        UNION ALL
        SELECT child.id
        FROM notebooks child
        JOIN published_tree tree ON child.parentId = tree.id
        WHERE child.isDeleted = 0
          AND NOT EXISTS (SELECT 1 FROM notebook_passwords password WHERE password.notebookId = child.id)
      )
      SELECT p.isActive, p.expiresAt, p.allowDownload
      FROM notebook_publications p
      JOIN notes n ON n.id = ?
      WHERE p.id = ?
        AND n.notebookId IN (SELECT id FROM published_tree)
        AND n.isTrashed = 0
    `).get(scope.subjectId, scope.noteId, scope.subjectId) as
      | { isActive: number; expiresAt: string | null; allowDownload: number }
      | undefined;

    if (!publication || !publication.isActive) {
      return { valid: false, reason: "publication_access_revoked", accessKind: "publication" };
    }
    if (isExpiredDate(publication.expiresAt)) {
      return { valid: false, reason: "publication_expired", accessKind: "publication" };
    }
    return { valid: true, accessKind: "publication", allowDownload: scope.allowDownload && publication.allowDownload !== 0 };
  } catch {
    // 老数据库尚未创建发布表时，publication scope 一律拒绝。
    return { valid: false, reason: "publication_access_revoked", accessKind: "publication" };
  }
}

export function createAttachmentSignedParams(
  attachmentId: string,
  scope: string,
  ttlMs: number = DEFAULT_TTL_MS,
  windowMs: number = EXP_QUANTIZATION_WINDOW_MS,
): { exp: string; sig: string; scope: string } {
  const normalizedTtl = Number.isFinite(ttlMs) ? Math.max(1000, ttlMs) : DEFAULT_TTL_MS;
  const clampedTtl = Math.min(normalizedTtl, MAX_TTL_MS);
  const rawExpiryMs = Date.now() + clampedTtl;
  // 向上取整到窗口边界：保证实际有效期只会比请求的 ttl 更长，不会更短，
  // 同时让窗口内的重复签发落到同一个 exp 上（见上方常量注释）。
  const quantizedExpiryMs = Math.ceil(rawExpiryMs / windowMs) * windowMs;
  const exp = Math.floor(quantizedExpiryMs / 1000).toString();
  const secret = getSigningSecret();
  const payload = `${attachmentId}:${exp}:${scope}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return { exp, sig, scope };
}

export function createAttachmentSignedUrl(
  baseUrl: string,
  attachmentId: string,
  scope: string,
  ttlMs: number = DEFAULT_TTL_MS,
  windowMs: number = EXP_QUANTIZATION_WINDOW_MS,
): string {
  const params = createAttachmentSignedParams(attachmentId, scope, ttlMs, windowMs);
  const sep = baseUrl.includes("?") ? "&" : "?";
  return `${baseUrl}${sep}exp=${params.exp}&sig=${params.sig}&scope=${encodeURIComponent(params.scope)}`;
}

/**
 * 为已经通过接口可见性校验的附件生成当前用户可用的展示地址。
 *
 * 原始 `/api/attachments/:id` 仍用于持久化；该映射只随响应下发给前端，
 * 避免把会过期的签名写入笔记正文或文件元数据。
 */
export function createUserAttachmentAccessUrls(
  userId: string,
  attachments: Array<{ id: string; noteId: string }>,
): Record<string, string> {
  const urls: Record<string, string> = {};
  const ids = Array.from(new Set(attachments.map((attachment) => attachment.id).filter(Boolean)));
  const metadata = new Map<string, FileAttachmentAccessRow>();

  if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(",");
    const rows = getDb().prepare(
      `SELECT id, noteId, userId, workspaceId, uploadSource
         FROM attachments
        WHERE id IN (${placeholders})`,
    ).all(...ids) as FileAttachmentAccessRow[];
    for (const row of rows) {
      if (row.id) metadata.set(row.id, row);
    }
  }

  for (const attachment of attachments) {
    if (!attachment.id || !attachment.noteId) continue;
    const stored = metadata.get(attachment.id);

    if (stored && isManualFileManagerUpload(stored)) {
      const access = resolveFileAttachmentAccess(stored, userId);
      if (!access.canView) continue;
      const scope = createFileAttachmentScope(userId, attachment.id, access.canDownload);
      urls[attachment.id] = createAttachmentSignedUrl(
        `/api/attachments/${attachment.id}`,
        attachment.id,
        scope,
      );
      continue;
    }

    const targetNoteId = stored?.noteId || attachment.noteId;
    const capabilities = resolveEffectiveNoteCapabilities(targetNoteId, userId);
    if (!capabilities.read) continue;
    const scope = createUserAttachmentScope(userId, targetNoteId, capabilities.download);
    urls[attachment.id] = createAttachmentSignedUrl(
      `/api/attachments/${attachment.id}`,
      attachment.id,
      scope,
    );
  }
  return urls;
}

/**
 * 说说附件的展示地址，只签发当前用户能看的。说说图片按整张加载，有效期按半天取整，
 * 一张图在同一窗口里地址不变，浏览器缓存才能复用。
 */
export function createDiaryAccessUrls(userId: string, ids: string[]): Record<string, string> {
  const urls: Record<string, string> = {};
  for (const id of new Set(ids)) {
    if (!findViewableDiaryAttachment(id, userId)) continue;
    urls[id] = createAttachmentSignedUrl(`/api/diary/attachments/${id}`, id,
      createDiaryAttachmentScope(userId, id), DEFAULT_TTL_MS, DEFAULT_TTL_MS);
  }
  return urls;
}

export function verifyAttachmentSignature(
  attachmentId: string,
  exp: string,
  sig: string,
  scope: string,
  resource: "attachment" | "diary" = "attachment",
): AttachmentSignatureVerification {
  if (!attachmentId || !exp || !sig || !scope) return { valid: false, reason: "missing_params" };
  const expTimestamp = parseInt(exp, 10);
  if (isNaN(expTimestamp)) return { valid: false, reason: "invalid_exp" };
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (expTimestamp < nowSeconds) return { valid: false, reason: "expired" };
  // 签发时 exp 会向上取整到 EXP_QUANTIZATION_WINDOW_MS 窗口边界（见
  // createAttachmentSignedParams），因此即使调用方请求的 ttl恰好等于
  // MAX_TTL_MS，实际 exp 也可能比 "now + MAX_TTL_MS" 多出最多一个窗口。
  // 校验侧必须放宽同样的容差，否则会把刚签发、完全合法的 URL 误判为
  // exp_too_long。
  const maxAllowedSeconds = Math.ceil(MAX_TTL_MS / 1000) + Math.ceil(EXP_QUANTIZATION_WINDOW_MS / 1000);
  if (expTimestamp - nowSeconds > maxAllowedSeconds) {
    return { valid: false, reason: "exp_too_long" };
  }

  const secret = getSigningSecret();
  const payload = `${attachmentId}:${exp}:${scope}`;
  const expectedSig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  try {
    const actual = Buffer.from(sig, "hex");
    const expected = Buffer.from(expectedSig, "hex");
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      return { valid: false, reason: "invalid_sig" };
    }
  } catch {
    return { valid: false, reason: "invalid_sig_format" };
  }

  return verifyAttachmentAccessScope(attachmentId, scope, resource);
}

/**
 * 旧版 UUID 裸链默认关闭。确实需要兼容旧客户端时可显式设置：
 * ATTACHMENT_LEGACY_PUBLIC_URL=true
 */
export function isLegacyPublicUrlEnabled(): boolean {
  const val = process.env.ATTACHMENT_LEGACY_PUBLIC_URL;
  return val === "true" || val === "1";
}

export const SIGNATURE_DEFAULT_TTL_MS = DEFAULT_TTL_MS;
export const SIGNATURE_MAX_TTL_MS = MAX_TTL_MS;
