import type { Context } from "hono";
import { getDb } from "../db/schema";
import { DEFAULT_MIGRATION_UPLOAD_MB } from "../lib/migration-limits";

export function handlePublicSettings(c: Context) {
  const db = getDb();
  const rows = db.prepare("SELECT key, value FROM system_settings WHERE key LIKE 'site_%' OR key LIKE 'editor_%' OR key LIKE 'debug_%' OR key IN ('web_ui_enabled', 'feature_ai_memory_enabled', 'migration_max_upload_mb')").all() as { key: string; value: string }[];
  const result: Record<string, string> = {
    site_title: "nowen-note",
    site_favicon: "",
    site_share_footer_text: "",
    site_share_page_width: "standard",
    site_share_banner_enabled: "false",
    site_share_banner_image: "",
    site_icp_beian: "",
    site_public_web_origin: "",
    site_public_web_origin_source: "current",
    site_file_public_origin: "",
    site_file_public_origin_source: "inherit",
    editor_font_family: "",
    debug_files_query: "false",
    web_ui_enabled: "true",
    // 客户端据此决定是否显示 AI 对话归档入口；默认开启，管理员关闭后才隐藏。
    feature_ai_memory_enabled: "true",
    migration_max_upload_mb: String(DEFAULT_MIGRATION_UPLOAD_MB),
  };
  for (const row of rows) {
    result[row.key] = row.value;
  }
  c.header("Cache-Control", "no-store");
  return c.json(result);
}

export function handleCurrentUser(c: Context) {
  const db = getDb();
  const userId = c.req.header("X-User-Id");
  const user = db
    .prepare(
      `SELECT id, username, email, avatarUrl, displayName, role, isDemo,
              personalExportEnabled, personalImportEnabled,
              createdAt
       FROM users WHERE id = ?`,
    )
    .get(userId) as any;
  if (user) {
    if (!user.role) user.role = "user";
    user.isDemo = user.isDemo === 1;
    // v6：把 users.personalExport/ImportEnabled 以 boolean 形式下发，
    // 前端 Sidebar / DataManager 直接按布尔判定 UI 可见性。
    // 即使列缺失（例如旧库迁移失败），也兜底为 true，保持与 DEFAULT 1 一致。
    user.personalExportEnabled = user.personalExportEnabled === undefined
      ? true
      : user.personalExportEnabled !== 0;
    user.personalImportEnabled = user.personalImportEnabled === undefined
      ? true
      : user.personalImportEnabled !== 0;
  }
  return c.json(user);
}
