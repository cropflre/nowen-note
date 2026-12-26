/**
 * 管理员诊断接口（设置 → 诊断）。
 *
 * 只读：不修改业务数据。返回值只包含数字、时间和固定枚举，
 * 不返回路径、存储地址、失败原文等可能带敏感信息的文本。
 */
import { Hono } from "hono";
import { getDb, getDbPath } from "../db/schema.js";
import { requireAdmin } from "../middleware/acl.js";
import { isDesktopRuntime } from "../runtime/desktop-runtime.js";
import { probeAttachmentStorage } from "../services/attachment-storage.js";
import { getBackupManager } from "../services/backup.js";
import { checkDatabase } from "../services/database-check.js";
import { getRuntimeObservabilitySnapshot } from "../services/runtime-observability.js";
import fs from "node:fs";
import path from "node:path";

const DATABASE_CHECK_COOLDOWN_MS = 60_000;
let databaseCheckRunning = false;
let databaseCheckAllowedAt = 0;

const app = new Hono();
app.use("*", requireAdmin);

function dataDirSpace(): { freeBytes: number | null; totalBytes: number | null } {
  try {
    const space = fs.statfsSync(path.dirname(getDbPath()));
    return { freeBytes: space.bavail * space.bsize, totalBytes: space.blocks * space.bsize };
  } catch {
    return { freeBytes: null, totalBytes: null };
  }
}

/**
 * 服务器上遗留的桌面同步数据：启动时已停用（见 suspendServerLocalSync），原样保留等管理员处理。
 *
 * workspaces 是它同步过的、本机真实存在的工作区数量。旧版会按对方返回的角色改写成员权限，
 * 数量不为 0 时管理员应核对这些工作区的成员。
 */
function legacyDesktopSync() {
  if (isDesktopRuntime()) return null;
  const count = (sql: string) => (getDb().prepare(sql).get() as { count: number }).count;
  const profiles = count("SELECT COUNT(*) AS count FROM sync_profiles");
  if (profiles === 0) return null;
  return {
    profiles,
    pendingMutations: count("SELECT COUNT(*) AS count FROM sync_outbox"),
    unresolvedConflicts: count("SELECT COUNT(*) AS count FROM sync_conflicts WHERE status = 'unresolved'"),
    workspaces: count(`SELECT COUNT(DISTINCT s.workspaceId) AS count FROM sync_workspace_scopes s
      JOIN workspaces w ON w.id = s.workspaceId WHERE w.ownerId NOT GLOB 'sync-remote-*'`),
  };
}

app.get("/server", async (c) => {
  const storage = await probeAttachmentStorage();
  const backup = getBackupManager().getHealth();
  const { lastSuccessAt, lastFailureAt } = backup;
  return c.json({
    dataDir: dataDirSpace(),
    attachmentStorage: { ok: storage.ok, driver: storage.driver, code: storage.code ?? null },
    backup: {
      lastSuccessAt,
      lastFailureAt,
      lastResult: !lastSuccessAt && !lastFailureAt
        ? "never"
        : !lastSuccessAt || (lastFailureAt && Date.parse(lastFailureAt) > Date.parse(lastSuccessAt)) ? "failed" : "ok",
      degraded: backup.degraded,
      autoBackupRunning: backup.autoBackupRunning,
    },
    legacyDesktopSync: legacyDesktopSync(),
  });
});

app.get("/runtime", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(await getRuntimeObservabilitySnapshot());
});

app.post("/database-check", async (c) => {
  const now = Date.now();
  if (databaseCheckRunning || now < databaseCheckAllowedAt) {
    const retryAfter = databaseCheckRunning ? 60 : Math.ceil((databaseCheckAllowedAt - now) / 1000);
    c.header("Retry-After", String(retryAfter));
    return c.json({ error: "数据库检查过于频繁，请稍后再试", code: "DATABASE_CHECK_RATE_LIMITED", retryAfter }, 429);
  }
  databaseCheckRunning = true;
  const startedAt = performance.now();
  try {
    const result = await checkDatabase(getDbPath());
    return c.json({ result, durationMs: Math.round(performance.now() - startedAt), checkedAt: new Date().toISOString() });
  } finally {
    databaseCheckRunning = false;
    databaseCheckAllowedAt = Date.now() + DATABASE_CHECK_COOLDOWN_MS;
  }
});

export default app;
