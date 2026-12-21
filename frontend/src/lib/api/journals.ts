import { getEffectiveTzOffsetForApi } from "../dateTime";
import { rememberDiaryAccessUrls, diaryAttachmentPath } from "../diaryMediaAccess";
import type {
  DiaryMediaItem,
  DiaryAttachmentItem,
  Diary,
  DiaryTimeline,
  DiaryStats,
} from "@/types";
import { request, getToken } from "./client";
import { getCurrentWorkspace, fetch, getBaseUrl } from "./connection";

export interface DiaryMediaLimits {
  maxImages: number;
  maxVideos: number;
  maxImageBytes: number;
  maxVideoBytes: number;
  allowMixedImageVideo: boolean;
}

/** 记下说说响应里的签名地址，原样返回。 */
function rememberDiaryAccess<T extends { accessUrls?: Record<string, string> }>(diary: T): T {
  rememberDiaryAccessUrls(diary?.accessUrls);
  return diary;
}

export const journalsApi = {
  // Diary (说说/动态)
  // Y2: 自动注入当前工作区。后端按 workspaceId 隔离数据：
  //   - 'personal' 或省略 → 个人空间（diaries.workspaceId IS NULL）
  //   - <uuid>            → 指定工作区（要求成员身份 + diaries 功能开关未关闭）
  // 在工作区中：发布权限按"是否成员 + 功能开关"，删除权限按 canManageResource
  //   （创建者本人 / admin / owner）。
  postDiary: (data: { contentText: string; mood?: string; images?: string[]; media?: DiaryMediaItem[]; attachments?: DiaryAttachmentItem[]; createdAt?: string }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<Diary>(`/diary${qs}`, { method: "POST", body: JSON.stringify(data) }).then(rememberDiaryAccess);
  },
  getDiaryTimeline: (
    cursor?: string,
    limit?: number,
    range?: { from?: string; to?: string; mediaType?: string; mood?: string; q?: string },
    workspaceOverride?: string,
  ) => {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    if (limit) params.set("limit", String(limit));
    if (range?.mediaType && range.mediaType !== "all") params.set("mediaType", range.mediaType);
    if (range?.mood) params.set("mood", range.mood);
    if (range?.q) params.set("q", range.q);
    // from/to 接收 "YYYY-MM-DD" 或完整 ISO 时间；后端会做 normalize
    if (range?.from) params.set("from", range.from);
    if (range?.to) params.set("to", range.to);
    const ws = workspaceOverride ?? getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    const qs = params.toString();
    return request<DiaryTimeline>(`/diary/timeline${qs ? `?${qs}` : ""}`).then((timeline) => {
      timeline?.items?.forEach(rememberDiaryAccess);
      return timeline;
    });
  },
  deleteDiary: (id: string) => request(`/diary/${id}`, { method: "DELETE" }),
  /**
   * 编辑一条说说。仅传入需要修改的字段；图片字段传入即覆盖（差集
   * attach / 反 attach 由后端处理，会自动清理被移除的图片）。
   * 鉴权：作者本人 + 工作区 admin/owner（与 deleteDiary 一致）。
   */
  updateDiary: (
    id: string,
    data: { contentText?: string; mood?: string; images?: string[]; media?: DiaryMediaItem[]; attachments?: DiaryAttachmentItem[]; createdAt?: string },
  ) =>
    request<Diary>(`/diary/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }).then(rememberDiaryAccess),
  getDiaryStats: (range?: { from?: string; to?: string; mediaType?: string; mood?: string; q?: string }) => {
    const params = new URLSearchParams();
    if (range?.from) params.set("from", range.from);
    if (range?.to) params.set("to", range.to);
    if (range?.mediaType && range.mediaType !== "all") params.set("mediaType", range.mediaType);
    if (range?.mood) params.set("mood", range.mood);
    if (range?.q) params.set("q", range.q);
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    const qs = params.toString();
    return request<DiaryStats>(`/diary/stats${qs ? `?${qs}` : ""}`);
  },

  // 今日日记
  journals: {
    /** 获取或创建今日日记（POST 语义，避免 GET 副作用） */
    getOrCreateToday: async (localDate?: string) => {
      const result = await request<{ id: string; title: string; existed: boolean;[key: string]: any }>("/journals/today", {
        method: "POST",
        body: JSON.stringify({ localDate }),
      });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
          detail: { reason: result.existed ? "journal-archive-repaired" : "journal-created" },
        }));
      }
      return result;
    },
    /** 检查今日日记是否存在（只读，不创建） */
    checkToday: (date?: string) => {
      const qs = date ? `?date=${encodeURIComponent(date)}` : "";
      return request<{ exists: boolean; noteId: string | null; title: string | null }>(`/journals/check${qs}`);
    },
    /** 获取或创建当前工作区的共享日期日记 */
    getOrCreateWorkspace: async (workspaceId: string, localDate: string) => {
      const result = await request<{
        id: string;
        title: string;
        existed: boolean;
        canWrite: boolean;
        role: string;
        workspaceId: string;
        scope: "workspace";
        [key: string]: any;
      }>(`/journals/workspace/${encodeURIComponent(workspaceId)}/resolve`, {
        method: "POST",
        body: JSON.stringify({ localDate }),
      });
      if (typeof window !== "undefined" && result.canWrite) {
        window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
          detail: {
            reason: result.existed ? "workspace-journal-repaired" : "workspace-journal-created",
            workspaceId,
          },
        }));
      }
      return result;
    },
    /** 检查工作区共享日记是否存在；只读成员也可调用 */
    checkWorkspace: (workspaceId: string, date?: string) => {
      const qs = date ? `?date=${encodeURIComponent(date)}` : "";
      return request<{
        exists: boolean;
        noteId: string | null;
        title: string | null;
        canWrite: boolean;
        role: string;
        scope: "workspace";
        workspaceId: string;
      }>(`/journals/workspace/${encodeURIComponent(workspaceId)}/check${qs}`);
    },
    /** 将已有日记迁移到真实的个人日记 / 年 / 月目录 */
    organizeArchive: () => request<{
      success: boolean;
      total: number;
      organized: number;
      moved: number;
      alreadyOrganized: number;
      skippedInvalidDate: number;
      skippedWorkspaceJournal: number;
      foldersCreated: number;
      foldersAdopted: number;
      foldersReused: number;
      rootNotebookId: string | null;
    }>("/journals/organize", { method: "POST" }),
    /** 预览迁移后可安全清理的旧空目录 */
    previewArchiveCleanup: () => request<{
      previewToken: string;
      candidateCount: number;
      blockedCount: number;
      candidates: Array<{
        id: string;
        name: string;
        parentId: string | null;
        updatedAt: string;
        evidenceCount: number;
      }>;
      blocked: Array<{
        id: string;
        name: string;
        reasons: string[];
      }>;
    }>("/journals/cleanup-preview"),
    /** 按预览令牌软删除已确认的空旧目录 */
    cleanupArchive: (data: { previewToken: string; candidateIds?: string[] }) => request<{
      success: boolean;
      cleanupId: string;
      cleaned: number;
      alreadyDeleted: number;
      cleanedNotebooks: Array<{ id: string; name: string }>;
    }>("/journals/cleanup", { method: "POST", body: JSON.stringify(data) }),
    /** 撤销一次旧目录清理 */
    restoreArchiveCleanup: (cleanupId: string) => request<{
      success: boolean;
      cleanupId: string;
      restored: number;
      alreadyActive: number;
      missing: number;
      restoredNotebooks: Array<{ id: string; name: string }>;
    }>("/journals/cleanup/restore", { method: "POST", body: JSON.stringify({ cleanupId }) }),
    /** 个人日记隐私状态；状态查询本身不要求已解锁。 */
    getPrivacyStatus: () => request<{
      exists: boolean;
      rootNotebookId: string | null;
      rootNodeId: string | null;
      title: string;
      isPasswordProtected: boolean;
      unlocked: boolean;
    }>("/journals/privacy"),
    /** 只确保稳定的个人日记根存在，不会创建当天日记。 */
    ensurePrivacyRoot: () => request<{
      exists: boolean;
      rootNotebookId: string | null;
      rootNodeId: string | null;
      title: string;
      isPasswordProtected: boolean;
      unlocked: boolean;
    }>("/journals/privacy/ensure", { method: "POST" }),
    /** 获取个人日记轻量档案列表。 */
    list: (options: {
      year?: string;
      month?: string;
      from?: string;
      to?: string;
      mood?: string;
      q?: string;
      sort?: "date_desc" | "date_asc" | "updated_desc" | "updated_asc";
      offset?: number;
      limit?: number;
      tzOffsetMinutes?: number;
    } = {}) => {
      const params = new URLSearchParams();
      if (options.year) params.set("year", options.year);
      if (options.month) params.set("month", options.month);
      if (options.from) params.set("from", options.from);
      if (options.to) params.set("to", options.to);
      if (options.mood) params.set("mood", options.mood);
      if (options.q) params.set("q", options.q);
      if (options.sort) params.set("sort", options.sort);
      if (typeof options.offset === "number") params.set("offset", String(options.offset));
      if (typeof options.limit === "number") params.set("limit", String(options.limit));
      params.set("tzOffsetMinutes", String(
        options.tzOffsetMinutes ?? getEffectiveTzOffsetForApi(),
      ));
      const qs = params.toString();
      return request<{
        items: Array<{
          id: string;
          title: string;
          subtitle: string;
          journalDate: string;
          preview: string;
          moods: string[];
          createdAt: string;
          updatedAt: string;
        }>;
        total: number;
        hasMore: boolean;
        nextOffset: number | null;
        nextCursor: string | null;
      }>(`/journals/list?${qs}`);
    },
    /** 获取日记年月归档结构 */
    getArchive: () =>
      request<{
        years: Array<{
          year: string;
          count: number;
          months: Array<{
            month: string;
            count: number;
            journals: Array<{
              id: string;
              title: string;
              subtitle?: string;
              journalDate: string;
              createdAt: string;
              updatedAt: string;
            }>;
          }>;
        }>;
      }>("/journals/archive"),
  },

  // 说说图片：上传 / 删除悬空 / 拼 URL。
  // 上传时机：用户选好图就立即上传（不是发布时再传），体验上能即时看到缩略图、
  // 失败也能立即提示。返回的 id 在用户点"发布"时一并提交给 postDiary({ images })。
  // kind: "file" 上传任意文件附件（Issue #928），发布时走 postDiary({ attachments })。
  diaryImages: {
    /** 查询服务端说说媒体上限配置（Issue #958），供多端动态对齐上限与互斥口径。 */
    limits: () => request<DiaryMediaLimits>("/diary/limits", { _skipOfflineQueue: true }),
    upload: async (
      file: File,
      options: { kind?: "file" } = {},
    ): Promise<{ id: string; url: string; mimeType: string; size: number; filename?: string; type: "image" | "video" | "file" }> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      if (options.kind === "file") form.append("kind", "file");
      // Y2: 上传时即记录目标工作区，发布时再 attach 一致。
      const ws = getCurrentWorkspace();
      const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
      const res = await fetch(`${getBaseUrl()}/diary/attachments${qs}`, {
        method: "POST",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw Object.assign(
          new Error(err.error || `${options.kind === "file" ? "附件" : "图片"}上传失败: ${res.status}`),
          { status: res.status },
        );
      }
      const uploaded = await res.json();
      rememberDiaryAccessUrls(uploaded?.accessUrls);
      return uploaded;
    },
    /** 删除一张悬空（未发布）的图片。已发布的图片只能通过删除整条说说级联清理。 */
    remove: (id: string) =>
      request<{ success: boolean }>(`/diary/attachments/${id}`, { method: "DELETE" }),
    /** 为草稿、手机端本地时间线里的附件换取签名地址。 */
    sign: async (ids: string[]): Promise<void> => {
      if (!ids.length) return;
      const result = await request<{ accessUrls?: Record<string, string> }>("/diary/attachments/access-urls", {
        method: "POST", body: JSON.stringify({ ids: ids.slice(0, 500) }), _skipOfflineQueue: true,
      });
      rememberDiaryAccessUrls(result?.accessUrls);
    },
    /** 拼出图片完整 URL，给 <img src> 用。 */
    urlFor: (id: string): string => `${getBaseUrl()}${diaryAttachmentPath(id).replace(/^\/api/, "")}`,
  },
};
