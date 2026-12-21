import type { CustomFont } from "@/types";
import { request, getToken } from "./client";
import { fetch, getBaseUrl } from "./connection";

export const settingsApi = {
  // Site Settings
  getSiteSettings: () =>
    request<{
      site_title: string;
      site_favicon: string;
      site_share_footer_text?: string;
      site_share_page_width?: "standard" | "wide" | "full";
      site_share_banner_enabled?: boolean | string;
      site_share_banner_image?: string;
      site_icp_beian?: string;
      site_public_web_origin?: string;
      site_public_web_origin_source?: string;
      site_file_public_origin?: string;
      site_file_public_origin_source?: string;
      editor_font_family: string;
      feature_personal_export_enabled?: string;
      feature_personal_import_enabled?: string;
      // 调试开关："true" / "false"。仅管理员可写，未写过时为 "false"。
      debug_files_query?: string;
      web_ui_enabled?: string;
      feature_ai_memory_enabled?: string;
      migration_max_upload_mb?: string;
    }>("/settings"),
  updateSiteSettings: (data: {
    site_title?: string;
    site_favicon?: string;
    site_share_footer_text?: string;
    site_share_page_width?: "standard" | "wide" | "full";
    site_share_banner_enabled?: boolean | string;
    site_share_banner_image?: string;
    site_icp_beian?: string;
    site_public_web_origin?: string;
    site_file_public_origin?: string;
    editor_font_family?: string;
    // 布尔值或 "true"/"false" 字符串；后端做归一化
    feature_personal_export_enabled?: boolean | string;
    feature_personal_import_enabled?: boolean | string;
    // 同上：后端归一化为 "true"/"false"
    debug_files_query?: boolean | string;
    web_ui_enabled?: boolean | string;
    // 仅管理员可写；必须是布尔值或 "true"/"false"
    feature_ai_memory_enabled?: boolean | string;
    // 仅管理员可写；导入单包（ZIP）最大体积（MB，100~3584）
    migration_max_upload_mb?: number | string;
  }) =>
    request<{
      site_title: string;
      site_favicon: string;
      site_share_footer_text?: string;
      site_share_page_width?: "standard" | "wide" | "full";
      site_share_banner_enabled?: boolean | string;
      site_share_banner_image?: string;
      site_icp_beian?: string;
      site_public_web_origin?: string;
      site_public_web_origin_source?: string;
      site_file_public_origin?: string;
      site_file_public_origin_source?: string;
      editor_font_family: string;
      feature_personal_export_enabled?: string;
      feature_personal_import_enabled?: string;
      debug_files_query?: string;
      web_ui_enabled?: string;
      feature_ai_memory_enabled?: string;
      migration_max_upload_mb?: string;
    }>("/settings", {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  // Fonts
  getFonts: () => request<CustomFont[]>("/fonts"),
  getFontsPublic: async (): Promise<CustomFont[]> => {
    const res = await fetch(`${getBaseUrl()}/fonts`);
    if (!res.ok) return [];
    return res.json();
  },
  uploadFonts: async (files: FileList | File[]): Promise<{ uploaded: CustomFont[]; errors: string[] }> => {
    const token = getToken();
    const form = new FormData();
    for (const file of Array.from(files)) {
      form.append("files", file);
    }
    const res = await fetch(`${getBaseUrl()}/fonts/upload`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || "上传失败");
    }
    return res.json();
  },
  deleteFont: (id: string) => request(`/fonts/${id}`, { method: "DELETE" }),
  getFontFileUrl: (id: string) => `${getBaseUrl()}/fonts/file/${id}`,
};
