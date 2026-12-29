"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { MAX_BYTES } = require("./externalDocument");

const RECOVERY_VERSION = 1;
const MAX_OFFICE_PATCH_BYTES = 2 * 1024 * 1024;
const DEFAULT_RETENTION_DAYS = 14;
const KEY_RE = /^[0-9a-f]{64}$/;

function sanitizeRetentionDays(days) {
  const n = Number(days);
  if (!Number.isFinite(n)) return DEFAULT_RETENTION_DAYS;
  return Math.max(1, Math.min(90, Math.round(n)));
}

/**
 * 本地独立文档崩溃恢复存储。
 * - 独立于 SQLite 笔记库与同步队列，绝不写入数据库或上传云端。
 * - 仅保存最小必要元数据与草稿；权限限制当前用户（目录 0700 / 文件 0600）。
 * - 诊断输出绝不记录正文或绝对路径。
 */
function createRecoveryStore({ rootDir, getRetentionDays = () => DEFAULT_RETENTION_DAYS } = {}) {
  const dir = path.resolve(rootDir);

  async function ensureDir() {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      try { await fs.promises.chmod(dir, 0o700); } catch { /* ignore */ }
    }
  }

  function filePathFor(documentKey) {
    if (typeof documentKey !== "string" || !KEY_RE.test(documentKey)) return null;
    return path.join(dir, `${documentKey}.recovery.json`);
  }

  function validateRecord(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.version !== RECOVERY_VERSION) return null;
    if (typeof raw.documentKey !== "string" || !KEY_RE.test(raw.documentKey)) return null;
    if (typeof raw.fileName !== "string" || !raw.fileName || raw.fileName.length > 512) return null;
    if (typeof raw.kind !== "string" || !/^(md|markdown|txt|docx|xlsx|pptx)$/.test(raw.kind)) return null;
    if (!Number.isInteger(raw.revision) || raw.revision < 1) return null;
    if (!Number.isFinite(raw.updatedAt) || raw.updatedAt <= 0) return null;
    if (!raw.sourceIdentity || typeof raw.sourceIdentity.baselineHash !== "string") return null;

    const isBinary = raw.kind === "docx" || raw.kind === "xlsx" || raw.kind === "pptx";
    if (isBinary) {
      if (!Array.isArray(raw.officePatches) || raw.officePatches.length === 0) return null;
      const serialized = JSON.stringify(raw.officePatches);
      if (Buffer.byteLength(serialized, "utf8") > MAX_OFFICE_PATCH_BYTES) return null;
      return {
        version: RECOVERY_VERSION,
        documentKey: raw.documentKey,
        fileName: path.basename(raw.fileName),
        kind: raw.kind,
        revision: raw.revision,
        updatedAt: raw.updatedAt,
        sourceIdentity: {
          dev: Number(raw.sourceIdentity.dev) || 0,
          ino: Number(raw.sourceIdentity.ino) || 0,
          size: Number(raw.sourceIdentity.size) || 0,
          mtimeMs: Number(raw.sourceIdentity.mtimeMs) || 0,
          baselineHash: String(raw.sourceIdentity.baselineHash),
        },
        officePatches: raw.officePatches,
      };
    }

    if (typeof raw.content !== "string") return null;
    if (Buffer.byteLength(raw.content, "utf8") > MAX_BYTES) return null;
    return {
      version: RECOVERY_VERSION,
      documentKey: raw.documentKey,
      fileName: path.basename(raw.fileName),
      kind: raw.kind,
      revision: raw.revision,
      updatedAt: raw.updatedAt,
      encoding: typeof raw.encoding === "string" ? raw.encoding : "utf-8",
      hadBom: raw.hadBom === true,
      lineEnding: typeof raw.lineEnding === "string" ? raw.lineEnding : "LF",
      sourceIdentity: {
        dev: Number(raw.sourceIdentity.dev) || 0,
        ino: Number(raw.sourceIdentity.ino) || 0,
        size: Number(raw.sourceIdentity.size) || 0,
        mtimeMs: Number(raw.sourceIdentity.mtimeMs) || 0,
        baselineHash: String(raw.sourceIdentity.baselineHash),
      },
      content: raw.content,
    };
  }

  async function saveDraft(input) {
    const record = validateRecord({
      ...input,
      version: RECOVERY_VERSION,
      updatedAt: input?.updatedAt || Date.now(),
    });
    if (!record) return { ok: false, reason: "INVALID_RECOVERY_PAYLOAD" };
    const target = filePathFor(record.documentKey);
    if (!target) return { ok: false, reason: "INVALID_KEY" };

    await ensureDir();
    const payload = Buffer.from(JSON.stringify(record), "utf8");
    const temp = path.join(dir, `.recovery-${randomUUID()}.tmp`);
    let tempCreated = false;
    try {
      const handle = await fs.promises.open(temp, "wx", 0o600);
      tempCreated = true;
      try {
        await handle.writeFile(payload);
        if (process.platform !== "win32") {
          await handle.chmod(0o600);
        }
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.promises.rename(temp, target);
      tempCreated = false;
      // 落盘后实存校验，确保恢复文件真实存在且尺寸匹配。
      const stat = await fs.promises.stat(target);
      if (!stat.isFile() || stat.size !== payload.length) {
        return { ok: false, reason: "VERIFY_FAILED" };
      }
      return { ok: true, documentKey: record.documentKey, revision: record.revision, updatedAt: record.updatedAt };
    } catch {
      return { ok: false, reason: "WRITE_FAILED" };
    } finally {
      if (tempCreated) {
        try { await fs.promises.unlink(temp); } catch { /* ignore */ }
      }
    }
  }

  function getDraftSync(documentKey, { now = Date.now() } = {}) {
    const target = filePathFor(documentKey);
    if (!target) return null;
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile()) return null;
      const raw = JSON.parse(fs.readFileSync(target, "utf8"));
      const valid = validateRecord(raw);
      if (!valid) return null;
      const retentionMs = sanitizeRetentionDays(getRetentionDays()) * 24 * 60 * 60 * 1000;
      if (now - valid.updatedAt > retentionMs) {
        try { fs.unlinkSync(target); } catch { /* ignore */ }
        return null;
      }
      return valid;
    } catch {
      return null;
    }
  }

  async function getDraft(documentKey, { now = Date.now() } = {}) {
    const target = filePathFor(documentKey);
    if (!target) return null;
    try {
      const stat = await fs.promises.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) return null;
      const raw = JSON.parse(await fs.promises.readFile(target, "utf8"));
      const valid = validateRecord(raw);
      if (!valid) return null;
      const retentionMs = sanitizeRetentionDays(getRetentionDays()) * 24 * 60 * 60 * 1000;
      if (now - valid.updatedAt > retentionMs) {
        await fs.promises.unlink(target).catch(() => {});
        return null;
      }
      return valid;
    } catch {
      return null;
    }
  }

  async function removeDraft(documentKey, { maxRevision } = {}) {
    const target = filePathFor(documentKey);
    if (!target) return false;
    if (Number.isInteger(maxRevision)) {
      const existing = await getDraft(documentKey);
      if (!existing) return false;
      if (existing.revision > maxRevision) return false;
    }
    try {
      await fs.promises.unlink(target);
      return true;
    } catch {
      return false;
    }
  }

  async function listDraftSummaries({ now = Date.now() } = {}) {
    try {
      const entries = await fs.promises.readdir(dir);
      const out = [];
      for (const name of entries) {
        if (!name.endsWith(".recovery.json")) continue;
        const key = name.slice(0, -".recovery.json".length);
        const draft = await getDraft(key, { now });
        if (!draft) continue;
        const stat = await fs.promises.stat(path.join(dir, name)).catch(() => null);
        out.push({
          documentKey: draft.documentKey.slice(0, 12),
          fileName: draft.fileName,
          kind: draft.kind,
          revision: draft.revision,
          updatedAt: draft.updatedAt,
          sizeBytes: stat?.size || 0,
        });
      }
      out.sort((a, b) => b.updatedAt - a.updatedAt);
      return out;
    } catch {
      return [];
    }
  }

  async function pruneExpired({ retentionDays, now = Date.now() } = {}) {
    const days = sanitizeRetentionDays(retentionDays ?? getRetentionDays());
    const cutoff = now - days * 24 * 60 * 60 * 1000;
    let removedCount = 0;
    try {
      const entries = await fs.promises.readdir(dir);
      for (const name of entries) {
        if (!name.endsWith(".recovery.json")) continue;
        const full = path.join(dir, name);
        try {
          const stat = await fs.promises.lstat(full);
          if (stat.isSymbolicLink() || !stat.isFile()) continue;
          const raw = JSON.parse(await fs.promises.readFile(full, "utf8"));
          const updatedAt = Number(raw?.updatedAt || stat.mtimeMs);
          if (!Number.isFinite(updatedAt) || updatedAt < cutoff) {
            await fs.promises.unlink(full);
            removedCount += 1;
          }
        } catch {
          // 损坏的恢复记录清理掉，但不影响任何用户原件。
          await fs.promises.unlink(full).catch(() => {});
          removedCount += 1;
        }
      }
    } catch {
      // 目录不存在时忽略。
    }
    return { removedCount };
  }

  async function clearAll() {
    let removedCount = 0;
    try {
      const entries = await fs.promises.readdir(dir);
      for (const name of entries) {
        if (!name.endsWith(".recovery.json")) continue;
        await fs.promises.unlink(path.join(dir, name)).catch(() => {});
        removedCount += 1;
      }
    } catch {
      // ignore
    }
    return { removedCount };
  }

  return {
    dir,
    saveDraft,
    getDraft,
    getDraftSync,
    removeDraft,
    listDraftSummaries,
    pruneExpired,
    clearAll,
  };
}

module.exports = {
  createRecoveryStore,
  MAX_OFFICE_PATCH_BYTES,
  DEFAULT_RETENTION_DAYS,
  RECOVERY_VERSION,
};
