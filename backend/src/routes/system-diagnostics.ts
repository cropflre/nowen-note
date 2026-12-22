/**
 * 管理员诊断接口（设置 → 诊断）。
 *
 * 只读：不修改业务数据。返回值只包含数字、时间和固定枚举，
 * 不返回路径、存储地址、失败原文等可能带敏感信息的文本。
 */
import { Hono } from "hono";
import { getDbPath } from "../db/schema.js";
import { requireAdmin } from "../middleware/acl.js";
import { probeAttachmentStorage } from "../services/attachment-storage.js";
import { getBackupManager } from "../services/backup.js";
import { checkDatabase } from "../services/database-check.js";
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
  });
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
