import { Hono } from "hono";
import { normalizeShareBannerImage } from "../lib/share-banner";
import { isSystemAdmin } from "../middleware/acl";
import { logAudit } from "../services/audit";
import { invalidateFilesQueryDebugCache } from "./files";
import { systemSettingsRepository } from "../repositories";
import { AI_MEMORY_FEATURE_KEY } from "../lib/ai-memory-feature";
import {
  DEFAULT_MIGRATION_UPLOAD_MB,
  MAX_MIGRATION_UPLOAD_MB,
  MIGRATION_MAX_UPLOAD_MB_KEY,
  MIN_MIGRATION_UPLOAD_MB,
  parseMigrationMaxUploadMb,
} from "../lib/migration-limits";
import {
  resolvePublicWebOriginSettingUpdate,
  syncRuntimePublicWebOriginSetting,
} from "../lib/public-web-origin";
import {
  resolveFilePublicOriginSettingUpdate,
  syncRuntimeFilePublicOriginSetting,
} from "../lib/file-public-origin";
import systemUpdateRouter from "./system-update";
import importBatchesRouter from "./import-batches";
import roundTripPermissionsRouter from "./roundtrip-permissions";

const settings = new Hono();

export interface SiteSettings {
  site_title: string;
  site_favicon: string;
  /** 分享页底部标识文字；空串表示使用默认标识。 */
  site_share_footer_text: string;
  /** 所有分享页的默认宽度。 */
  site_share_page_width: "standard" | "wide" | "full";
  site_share_banner_enabled: string;
  site_share_banner_image: string;
  /** ICP 备案号由 Docker/运行时环境变量 NOWEN_ICP_BEIAN 驱动，设置页不可编辑。 */
  site_icp_beian: string;
  /** 访客最终打开的公开 Web 根地址；空串表示沿用当前浏览器 origin。 */
  site_public_web_origin: string;
  /** 地址来源，仅用于 UI 解释：settings / environment / current。 */
  site_public_web_origin_source: string;
  /** 文件/图床复制直链专用公开地址；空串表示继承公开 Web 地址。 */
  site_file_public_origin: string;
  /** settings / environment / inherit。 */
  site_file_public_origin_source: string;
  editor_font_family: string;
  /** @deprecated v6 起弃用，个人空间导出开关已下沉为 users.personalExportEnabled。 */
  feature_personal_export_enabled: string;
  /** @deprecated 同上。 */
  feature_personal_import_enabled: string;
  /** 调试开关：是否在 GET /api/files 列表请求中打印 query 解析详情。 */
  debug_files_query: string;
  /** 是否允许服务端直接提供 Web UI 页面。 */
  web_ui_enabled: string;
  /** AI 对话归档的实例级开关，默认开启；仅管理员可写。 */
  feature_ai_memory_enabled: string;
  /** 导入笔记单包（ZIP）最大体积（MB，100~3584）；仅管理员可写。 */
  migration_max_upload_mb: string;
}

const DEFAULTS: SiteSettings = {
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
  feature_personal_export_enabled: "true",
  feature_personal_import_enabled: "true",
  debug_files_query: "false",
  web_ui_enabled: "true",
  feature_ai_memory_enabled: "true",
  migration_max_upload_mb: String(DEFAULT_MIGRATION_UPLOAD_MB),
};

try {
  syncRuntimePublicWebOriginSetting();
} catch (error) {
  console.warn("[settings] failed to initialize PUBLIC_WEB_ORIGIN:", error);
}
try {
  syncRuntimeFilePublicOriginSetting();
} catch (error) {
  console.warn("[settings] failed to initialize FILE_PUBLIC_ORIGIN:", error);
}

function readSettings(): Record<string, string> {
  const rows = systemSettingsRepository.getByPrefixes([
    "site_",
    "editor_",
    "feature_",
    "debug_",
  ]);
  const webUiSetting = systemSettingsRepository.get("web_ui_enabled");
  const migrationUploadSetting = systemSettingsRepository.get(MIGRATION_MAX_UPLOAD_MB_KEY);

  const result: Record<string, string> = { ...DEFAULTS };
  for (const row of rows) result[row.key] = row.value;
  if (webUiSetting) result[webUiSetting.key] = webUiSetting.value;
  if (migrationUploadSetting) result[migrationUploadSetting.key] = migrationUploadSetting.value;
  return result;
}

settings.get("/", (c) => c.json(readSettings()));

settings.put("/", async (c) => {
  const body = await c.req.json() as Partial<SiteSettings>;
  const userId = c.req.header("X-User-Id") || "";

  const wantsSiteIdentity =
    body.site_title !== undefined ||
    body.site_favicon !== undefined ||
    body.site_share_footer_text !== undefined ||
    body.site_share_page_width !== undefined ||
    body.site_share_banner_enabled !== undefined ||
    body.site_share_banner_image !== undefined ||
    body.site_public_web_origin !== undefined ||
    body.site_file_public_origin !== undefined;
  if (wantsSiteIdentity && !isSystemAdmin(userId)) {
    return c.json({ error: "仅管理员可修改该设置", code: "FORBIDDEN" }, 403);
  }

  const wantsDebugFlag = body.debug_files_query !== undefined;
  const wantsWebUiFlag = body.web_ui_enabled !== undefined;
  const wantsAIMemoryFlag = body.feature_ai_memory_enabled !== undefined;
  const wantsMigrationLimit = body.migration_max_upload_mb !== undefined;
  if ((wantsDebugFlag || wantsWebUiFlag || wantsAIMemoryFlag || wantsMigrationLimit) && !isSystemAdmin(userId)) {
    return c.json({ error: "仅管理员可修改系统开关", code: "FORBIDDEN" }, 403);
  }

  const entries: Array<{ key: string; value: string }> = [];
  if (body.site_share_banner_image !== undefined || body.site_share_banner_enabled !== undefined) {
    let image = systemSettingsRepository.get("site_share_banner_image")?.value || "";
    let enabled = systemSettingsRepository.get("site_share_banner_enabled")?.value === "true";
    if (body.site_share_banner_image !== undefined) {
      try {
        if (body.site_share_banner_image !== image) image = await normalizeShareBannerImage(body.site_share_banner_image);
      } catch {
        return c.json({ error: "横幅图片无效，请上传不超过 1MB 的 PNG、JPEG 或 WebP 裁切图片", code: "INVALID_SHARE_BANNER_IMAGE" }, 400);
      }
      if (!image) enabled = false;
    }
    if (body.site_share_banner_enabled !== undefined) {
      const value = body.site_share_banner_enabled as unknown;
      if (![true, false, "true", "false"].includes(value as boolean | string)) {
        return c.json({ error: "横幅开关必须为布尔值", code: "INVALID_SHARE_BANNER_ENABLED" }, 400);
      }
      enabled = value === true || value === "true";
    }
    if (enabled && !image) {
      return c.json({ error: "请先上传横幅图片", code: "SHARE_BANNER_IMAGE_REQUIRED" }, 400);
    }
    entries.push({ key: "site_share_banner_image", value: image }, { key: "site_share_banner_enabled", value: String(enabled) });
  }
  if (body.site_share_page_width !== undefined) {
    if (!["standard", "wide", "full"].includes(body.site_share_page_width)) {
      return c.json({ error: "分享页宽度必须为标准、宽屏或全宽", code: "INVALID_SHARE_PAGE_WIDTH" }, 400);
    }
    entries.push({ key: "site_share_page_width", value: body.site_share_page_width });
  }
  if (body.site_share_footer_text !== undefined) {
    if (typeof body.site_share_footer_text !== "string" || body.site_share_footer_text.trim().length > 100) {
      return c.json({ error: "分享页标识必须是最多 100 个字符的文字", code: "INVALID_SHARE_FOOTER_TEXT" }, 400);
    }
    entries.push({ key: "site_share_footer_text", value: body.site_share_footer_text.trim() });
  }
  if (body.site_title !== undefined) {
    entries.push({ key: "site_title", value: body.site_title.trim().slice(0, 20) });
  }
  if (body.site_favicon !== undefined) {
    entries.push({ key: "site_favicon", value: body.site_favicon });
  }
  if (body.site_public_web_origin !== undefined) {
    const resolved = resolvePublicWebOriginSettingUpdate(body.site_public_web_origin);
    if ("error" in resolved) {
      return c.json({ error: resolved.error, code: "INVALID_PUBLIC_WEB_ORIGIN" }, 400);
    }
    entries.push(...resolved.entries);
  }
  if (body.site_file_public_origin !== undefined) {
    const resolved = resolveFilePublicOriginSettingUpdate(body.site_file_public_origin);
    if ("error" in resolved) {
      return c.json({ error: resolved.error, code: "INVALID_FILE_PUBLIC_ORIGIN" }, 400);
    }
    entries.push(...resolved.entries);
  }
  if (body.editor_font_family !== undefined) {
    entries.push({ key: "editor_font_family", value: body.editor_font_family });
  }
  if (body.debug_files_query !== undefined) {
    const raw = body.debug_files_query as unknown;
    entries.push({
      key: "debug_files_query",
      value: raw === true || raw === "true" || raw === 1 || raw === "1" ? "true" : "false",
    });
    invalidateFilesQueryDebugCache();
  }
  if (body.web_ui_enabled !== undefined) {
    const raw = body.web_ui_enabled as unknown;
    entries.push({
      key: "web_ui_enabled",
      value: raw === true || raw === "true" || raw === 1 || raw === "1" ? "true" : "false",
    });
  }
  if (body.feature_ai_memory_enabled !== undefined) {
    const raw = body.feature_ai_memory_enabled as unknown;
    if (![true, false, "true", "false"].includes(raw as boolean | string)) {
      return c.json({ error: "AI 对话归档开关必须为布尔值", code: "INVALID_AI_MEMORY_ENABLED" }, 400);
    }
    entries.push({ key: AI_MEMORY_FEATURE_KEY, value: String(raw === true || raw === "true") });
  }
  if (body.migration_max_upload_mb !== undefined) {
    const parsed = parseMigrationMaxUploadMb(body.migration_max_upload_mb);
    if (parsed === null) {
      return c.json({
        error: `导入包大小上限必须为 ${MIN_MIGRATION_UPLOAD_MB} 至 ${MAX_MIGRATION_UPLOAD_MB} MB 的整数`,
        code: "INVALID_MIGRATION_MAX_UPLOAD_MB",
      }, 400);
    }
    entries.push({ key: MIGRATION_MAX_UPLOAD_MB_KEY, value: String(parsed) });
  }

  if (entries.length > 0) {
    systemSettingsRepository.setMany(entries);
    logAudit(userId, "system", "settings_updated", {
      keys: entries.map((entry) => entry.key),
    });
  }
  return c.json(readSettings());
});

// 管理员专用 Docker 在线升级控制面。挂在 settings 路由下可复用现有 JWT 中间件，
// 子路由自身再叠加 requireAdmin、sudo、同源交互头和速率限制。
settings.route("/system-update", systemUpdateRouter);
// Round-trip 导入批次报告属于当前登录用户的数据，不要求管理员权限。
settings.route("/import-batches", importBatchesRouter);
// 可选工作区成员权限迁移：默认包不包含权限，只有 owner/系统管理员能显式导出和应用映射。
settings.route("/roundtrip-permissions", roundTripPermissionsRouter);

export default settings;
