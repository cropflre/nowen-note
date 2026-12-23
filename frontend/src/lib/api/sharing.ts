import { getOfflineQueueStorageKey } from "../offlineScope";
import { getAccessToken } from "@/lib/authSession";
import { withShareSessionHeader } from "@/lib/shareSession";
import type {
  Share,
  NoteVersion,
  Note,
  NoteCommentListResponse,
  ShareComment,
  ShareInfo,
  SharedNoteContent,
} from "@/types";
import { request } from "./client";
import { getBaseUrl, sharedFetch } from "./connection";

export const sharingApi = {
  // Shares (分享管理)
  createShare: (data: { noteId?: string; mindmapId?: string; permission?: string; password?: string; expiresAt?: string; maxViews?: number }) =>
    request<Share>("/shares", { method: "POST", body: JSON.stringify(data) }),
  getShares: () => request<Share[]>("/shares"),
  getShareManagement: (params: import("@/types").ShareManagementQuery = {}) => {
    const qs = new URLSearchParams({ management: "1" });
    if (params.q) qs.set("q", params.q);
    if (params.status) qs.set("status", params.status);
    if (params.permission) qs.set("permission", params.permission);
    if (params.hasPassword !== undefined) qs.set("hasPassword", params.hasPassword ? "1" : "0");
    if (params.sort) qs.set("sort", params.sort);
    if (params.order) qs.set("order", params.order);
    if (params.page) qs.set("page", String(params.page));
    if (params.pageSize) qs.set("pageSize", String(params.pageSize));
    return request<import("@/types").ShareManagementResponse>(`/shares?${qs.toString()}`);
  },
  getSharesByNote: (noteId: string) => request<Share[]>(`/shares/note/${noteId}`),
  getSharesByMindMap: (mindmapId: string) => request<Share[]>(`/shares/mindmap/${mindmapId}`),
  getShare: (id: string) => request<Share>(`/shares/${id}`),
  updateShare: (id: string, data: Partial<{ permission: string; password: string | null; expiresAt: string | null; maxViews: number | null; isActive: number; resetViews: boolean; rotateToken: boolean }>) =>
    request<Share>(`/shares/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteShare: (id: string) => request(`/shares/${id}`, { method: "DELETE" }),

  // 分享状态批量查询
  getSharedNoteIds: () => request<string[]>("/shares/status/batch"),

  // 版本历史
  getNoteVersions: (noteId: string, limit = 20, offset = 0) =>
    request<{ versions: NoteVersion[]; total: number }>(`/shares/note/${noteId}/versions?limit=${limit}&offset=${offset}`),
  getNoteVersion: (noteId: string, versionId: string) =>
    request<NoteVersion>(`/shares/note/${noteId}/versions/${versionId}`),
  restoreNoteVersion: (noteId: string, versionId: string) => {
    const cacheScope = getOfflineQueueStorageKey();
    const p = request<Note>(`/shares/note/${noteId}/versions/${versionId}/restore`, { method: "POST" });
    p.then((note) => {
      void import("@/lib/syncEngine").then((m) => m.cacheNoteContent(note, cacheScope)).catch(() => { });
    }).catch(() => { });
    return p;
  },
  clearNoteVersions: (noteId: string) =>
    request<{ success: boolean; count: number }>(`/shares/note/${noteId}/versions`, { method: "DELETE" }),

  // 评论中心复用现有评论资源，不进入笔记离线写队列。
  getManagedNoteComments: (status = "all", q = "", offset = 0, limit = 30) =>
    request<NoteCommentListResponse>(`/shares/comments?${new URLSearchParams({ status, q, offset: String(offset), limit: String(limit) })}`),

  // 评论批注
  getNoteComments: (noteId: string) => request<ShareComment[]>(`/shares/note/${noteId}/comments`),
  addNoteComment: (noteId: string, data: { content: string; parentId?: string; anchorData?: string }) =>
    request<ShareComment>(`/shares/note/${noteId}/comments`, { method: "POST", body: JSON.stringify(data), _skipOfflineQueue: true }),
  deleteNoteComment: (noteId: string, commentId: string) =>
    request(`/shares/note/${noteId}/comments/${commentId}`, { method: "DELETE", _skipOfflineQueue: true }),
  toggleCommentResolved: (noteId: string, commentId: string) =>
    request<ShareComment>(`/shares/note/${noteId}/comments/${commentId}/resolve`, { method: "PATCH", _skipOfflineQueue: true }),

  // Shared (公开访问，无需 JWT)
  getShareInfo: async (token: string): Promise<ShareInfo> => {
    const res = await sharedFetch(`${getBaseUrl()}/shared/${token}`, {
      headers: withShareSessionHeader(),
      cache: "no-store",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },
  verifySharePassword: async (token: string, password: string): Promise<{ success: boolean; accessToken: string }> => {
    const res = await sharedFetch(`${getBaseUrl()}/shared/${token}/verify`, {
      method: "POST",
      headers: withShareSessionHeader({ "Content-Type": "application/json" }),
      body: JSON.stringify({ password }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },
  getSharedContent: async (token: string, accessToken?: string): Promise<SharedNoteContent> => {
    const headers = withShareSessionHeader(accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined);
    const res = await sharedFetch(`${getBaseUrl()}/shared/${token}/content`, { headers, cache: "no-store" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },

  updateSharedContent: async (
    token: string,
    data: {
      title?: string;
      content?: string;
      contentText?: string;
      contentFormat?: string | null;
      version?: number;
      guestName: string;
      mindmapData?: string;
      expectedUpdatedAt?: string;
    },
    accessToken?: string,
    requiresLogin = false,
  ): Promise<{ success?: true; noteId?: string; mindmapId?: string; title: string; mindmapData?: string; contentFormat?: string | null; version: number; updatedAt: string; guestName?: string }> => {
    const loginToken = requiresLogin ? getAccessToken() : null;
    const headers = withShareSessionHeader({
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(loginToken ? { "X-Login-Token": loginToken } : {}),
    });
    const res = await sharedFetch(`${getBaseUrl()}/shared/${token}/content`, {
      method: "PUT", headers, body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const error = new Error(err.error || `请求失败: ${res.status}`) as Error & { code?: string; currentVersion?: number; status?: number };
      error.code = err.code;
      error.currentVersion = err.currentVersion;
      error.status = res.status;
      throw error;
    }
    return res.json();
  },

  pollSharedNote: async (token: string, accessToken?: string): Promise<{ version: number; updatedAt: string }> => {
    const headers = withShareSessionHeader(accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined);
    const res = await sharedFetch(`${getBaseUrl()}/shared/${token}/poll`, { headers, cache: "no-store" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },

  getSharedComments: async (token: string, accessToken?: string): Promise<ShareComment[]> => {
    const headers = withShareSessionHeader(accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined);
    const res = await sharedFetch(`${getBaseUrl()}/shared/${token}/comments`, { headers, cache: "no-store" });
    if (!res.ok) return [];
    return res.json();
  },
  addSharedComment: async (token: string, data: { content: string; parentId?: string; guestName?: string }, accessToken?: string): Promise<ShareComment> => {
    const headers = withShareSessionHeader({
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    });
    const res = await sharedFetch(`${getBaseUrl()}/shared/${token}/comments`, {
      method: "POST", headers, body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },
};
