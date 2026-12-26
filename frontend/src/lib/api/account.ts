import { getServerTransportUrl, rememberServerInstanceId } from "../serverEndpointState";
import { getResolvedApiBaseUrl as _getResolvedApiBaseUrl } from "@/lib/serverUrl";
import type { User, UserPublicInfo } from "@/types";
import { request } from "./client";
import { fetch, getBaseUrl, getServerUrl } from "./connection";

export const accountApi = {
  // Public (no auth required)
  getSiteSettingsPublic: async (): Promise<{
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
    // 功能开关（字符串 "true"/"false"，未写过时 DEFAULTS 保证为 "true"）
    feature_personal_export_enabled?: string;
    feature_personal_import_enabled?: string;
    // AI 对话归档的实例级开关；服务端未返回（旧版本）时视为关闭。
    feature_ai_memory_enabled?: string;
  }> => {
    const res = await fetch(`${getBaseUrl()}/settings`, { cache: "no-store" });
    if (!res.ok)
      return {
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
      };
    return res.json();
  },

  // ========== 版本信息（Public，无需 token） ==========
  //
  // 用途：
  //   - UpdateNotifier 周期性轮询 /api/version，与前端构建期注入的 __APP_VERSION__
  //     比对，不一致时弹"有新版本，点击刷新"横幅；
  //   - AboutPanel 展示"当前版本 / 服务器版本 / 最新 release"；
  //
  // 注意：与大多数公开端点（settings / register/config）一致，这里**不**走通用
  // request()——否则 401 时会误触发登出逻辑。失败统一 throw，让调用方自己决定
  // 是否降级到"显示 unknown"。
  getVersion: async (): Promise<{
    appVersion: string;
    schemaVersion: number | null;
    codeSchemaVersion: number | null;
    buildTime?: string;
    /**
     * 当前实例托管的前端 bundle 标识（入口 chunk 的 hashed 文件名）。
     * 存在即表示后端已经部署了"按 buildId 比对"的新方案；前端应优先用它
     * 与本地 bundle 的 buildId 比对，避免"只升后端没升前端"导致的刷新 loop。
     * 旧后端不返回此字段 → 前端降级到 appVersion 比对（向后兼容）。
     */
    frontendBuildId?: string;
    /**
     * 最低兼容客户端版本号（语义化版本字符串，例 "1.0.30"）。
     * 用于 Android 原生壳硬性升级引导：当 __APP_VERSION__ < minClientVersion
     * 时，前端展示不可关闭的"请下载新 APK"卡片，因为 WebView 内只刷 JS 解决
     * 不了原生 plugin 不兼容。Web / Electron 无视此字段（它们走各自的升级通道）。
     */
    minClientVersion?: string;
    serverInstanceId?: string;
  }> => {
    const serverUrl = getServerUrl();
    const configuredEndpoint = getServerTransportUrl(serverUrl) === serverUrl;
    const res = await fetch(`${getBaseUrl()}/version`);
    if (!res.ok) throw new Error(`版本信息获取失败: ${res.status}`);
    const version = await res.json();
    if (configuredEndpoint && typeof version?.serverInstanceId === "string") {
      rememberServerInstanceId(serverUrl, version.serverInstanceId);
    }
    return version;
  },

  // 取 GitHub 仓库最新 release（由后端做代理 + 60s 缓存，失败降级）。
  // 后端永远返回 200：成功 { available: true, ... }；失败 { available: false, reason }。
  getLatestRelease: async (): Promise<
    | {
      available: true;
      tag: string;
      version: string;
      name: string;
      htmlUrl: string;
      publishedAt: string;
      prerelease: boolean;
      draft: boolean;
      body?: string;
      // 资产列表：每条对应一个 GitHub release asset（exe/dmg/apk/fpk/upk 等）。
      // 后端从 GitHub API 整理后下发，前端在「下载客户端」面板里按文件名分类。
      assets: Array<{
        name: string;
        size: number;
        contentType: string;
        browserDownloadUrl: string;
      }>;
    }
    | { available: false; reason: string }
  > => {
    try {
      const res = await fetch(`${getBaseUrl()}/releases/latest`);
      if (!res.ok) return { available: false, reason: `HTTP ${res.status}` };
      return res.json();
    } catch (e) {
      return { available: false, reason: e instanceof Error ? e.message : String(e) };
    }
  },


  // Only returns R2 URLs if the server verified all ten manifest entries against
  // the current official GitHub release, including exact filename and size.
  getLatestReleaseMirror: async (): Promise<
    | { available: true; tag: string; assets: Array<{ name: string; size: number; downloadUrl: string }> }
    | { available: false; tag: string }
  > => {
    try {
      const res = await fetch(`${getBaseUrl()}/releases/latest/mirror`);
      if (!res.ok) return { available: false, tag: "" };
      return res.json();
    } catch {
      return { available: false, tag: "" };
    }
  },

  // 取 GitHub 仓库贡献者列表（由后端代理 + 1h 缓存，失败静默降级至前端内置基线）。
  getContributors: async (): Promise<
    | {
      available: true;
      contributors: Array<{
        login: string;
        avatarUrl: string;
        htmlUrl: string;
        contributions: number;
      }>;
    }
    | { available: false; reason: string }
  > => {
    try {
      const res = await fetch(`${getBaseUrl()}/releases/contributors`);
      if (!res.ok) return { available: false, reason: `HTTP ${res.status}` };
      return res.json();
    } catch (e) {
      return { available: false, reason: e instanceof Error ? e.message : String(e) };
    }
  },

  // User
  getMe: () => request<User>("/me"),
  claimOnboardingWelcome: () => request<{ noteId: string | null }>("/onboarding/welcome", {
    method: "POST",
    _skipOfflineQueue: true,
  }),
  getUserPreferences: () => request<{
    noteTitleAsAppTitle: boolean;
    outlineDefaultOpen: boolean;
    lockOnOpen: boolean;
    readingDensity: "cozy" | "compact";
    editorFontSize: 0 | 14 | 16 | 18 | 20 | 22 | 24;
    noteTypography?: import("../noteTypography").NoteTypography;
    showNoteListUpdatedTime: boolean;
    enableNoteTabs: boolean;
    markdownDefaultViewMode: "source" | "preview" | "split";
    remoteImagePasteMode?: "localize" | "ask" | "keep-remote";
    hiddenNavigationModules?: string[];
    hiddenTaskCenterModules?: string[];
    journalLockOnEntry?: boolean;
    showNoteListDividers?: boolean;
    showTemplateManagement?: boolean;
    codeBlockWordWrap?: boolean;
    hasPreferences?: boolean;
  }>("/user-preferences"),
  updateUserPreferences: (data: {
    noteTitleAsAppTitle: boolean;
    outlineDefaultOpen: boolean;
    lockOnOpen: boolean;
    readingDensity: "cozy" | "compact";
    editorFontSize: 0 | 14 | 16 | 18 | 20 | 22 | 24;
    noteTypography?: import("../noteTypography").NoteTypography;
    showNoteListUpdatedTime: boolean;
    enableNoteTabs: boolean;
    markdownDefaultViewMode: "source" | "preview" | "split";
    remoteImagePasteMode?: "localize" | "ask" | "keep-remote";
    hiddenNavigationModules?: string[];
    hiddenTaskCenterModules?: string[];
    journalLockOnEntry?: boolean;
    showNoteListDividers?: boolean;
    showTemplateManagement?: boolean;
    codeBlockWordWrap?: boolean;
  }) => request<{
    noteTitleAsAppTitle: boolean;
    outlineDefaultOpen: boolean;
    lockOnOpen: boolean;
    readingDensity: "cozy" | "compact";
    editorFontSize: 0 | 14 | 16 | 18 | 20 | 22 | 24;
    noteTypography?: import("../noteTypography").NoteTypography;
    showNoteListUpdatedTime: boolean;
    enableNoteTabs: boolean;
    markdownDefaultViewMode: "source" | "preview" | "split";
    remoteImagePasteMode?: "localize" | "ask" | "keep-remote";
    hiddenNavigationModules?: string[];
    hiddenTaskCenterModules?: string[];
    journalLockOnEntry?: boolean;
    showNoteListDividers?: boolean;
    showTemplateManagement?: boolean;
    codeBlockWordWrap?: boolean;
    hasPreferences?: boolean;
  }>("/user-preferences", { method: "PUT", body: JSON.stringify(data) }),

  // 用户搜索（所有已登录用户可用）
  searchUsers: (q?: string) => {
    const qs = q ? `?q=${encodeURIComponent(q)}` : "";
    return request<UserPublicInfo[]>(`/users/search${qs}`);
  },

  // 管理员 — 用户管理
  adminListUsers: (params?: { q?: string; role?: "admin" | "user"; status?: "active" | "disabled" }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.role) qs.set("role", params.role);
    if (params?.status) qs.set("status", params.status);
    const s = qs.toString();
    return request<User[]>(`/users${s ? `?${s}` : ""}`);
  },
  // H2: 敏感管理动作需 sudoToken；非敏感字段（仅 username/email/displayName）可留空。
  adminCreateUser: (
    data: { username: string; password: string; email?: string; displayName?: string; role?: "admin" | "user" },
    sudoToken?: string,
  ) => request<User>("/users", { method: "POST", body: JSON.stringify(data), sudoToken }),
  adminUpdateUser: (
    id: string,
    data: Partial<{
      username: string;
      email: string | null;
      displayName: string | null;
      role: "admin" | "user";
      isDisabled: boolean;
      /**
       * v6 per-user 开关：个人空间导出 / 导入。
       * 非高危字段——后端 PATCH /users/:id 对这两列不要求 sudo，也不 bump tokenVersion。
       */
      personalExportEnabled: boolean;
      personalImportEnabled: boolean;
    }>,
    sudoToken?: string,
  ) => request<User>(`/users/${id}`, { method: "PATCH", body: JSON.stringify(data), sudoToken }),
  adminResetUserPassword: (id: string, newPassword: string, sudoToken?: string) =>
    request<{ success: boolean }>(`/users/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify({ newPassword }),
      sudoToken,
    }),
  /**
   * 删除用户。
   *   - 不传 transferTo：原有语义，用户所有数据随 CASCADE 一起删掉
   *   - 传 transferTo：L3 数据转移，先把被删用户的笔记/工作区/标签/任务等 ownership
   *     迁到 transferTo 用户名下，再删除原账号（整个过程在一个事务里）
   */
  adminDeleteUser: (id: string, sudoToken?: string, transferTo?: string) => {
    const qs = transferTo ? `?transferTo=${encodeURIComponent(transferTo)}` : "";
    return request<{ success: boolean; transferred: boolean; moved?: Record<string, number> }>(
      `/users/${id}${qs}`,
      { method: "DELETE", sudoToken },
    );
  },
  /** L3: 删除预览——统计将被清理或转移的数据量，展示给管理员决策 */
  adminGetUserDataSummary: (id: string) =>
    request<{
      userId: string;
      username: string;
      notebooks: number;
      notes: number;
      tags: number;
      tasks: number;
      diaries: number;
      shares: number;
      ownedWorkspaces: number;
      workspaceMemberships: number;
      noteVersions: number;
      shareComments: number;
      attachments: number;
    }>(`/users/${id}/data-summary`),

  // 注册配置（公开读，管理员写）
  getRegisterConfig: async (baseUrlOverride?: string): Promise<{ allowRegistration: boolean }> => {
    const base = baseUrlOverride ? _getResolvedApiBaseUrl(baseUrlOverride) : getBaseUrl();
    const res = await fetch(`${base}/auth/register/config`);
    if (!res.ok) return { allowRegistration: true };
    return res.json();
  },
  updateRegisterConfig: (allowRegistration: boolean) =>
    request<{ allowRegistration: boolean }>("/auth/register/config", {
      method: "PUT",
      body: JSON.stringify({ allowRegistration }),
    }),
};
