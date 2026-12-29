import type {
  Workspace,
  WorkspaceAdminItem,
  WorkspaceDeletionPreview,
  WorkspaceMember,
  WorkspaceRole,
  WorkspaceInvite,
  WorkspaceFeatures,
  WorkspaceGroup,
  WorkspaceActivityCategory,
  WorkspaceActivityFilters,
  WorkspaceActivityResponse,
} from "@/types";
import type {
  IssueListResponse,
  IssueWorkflowFields,
  IssueWorkflowOptions,
  WorkspaceIssueDetail,
  WorkspaceIssue,
  IssueActivity,
  NotificationListResponse,
  WorkspaceNotificationPreference,
} from "@/types/workspaceIssues";
import { request } from "./client";

export interface WorkspaceBackupPreview {
  workspaceId:string;name:string;sha256:string;alreadyRestored:boolean;canRestore:boolean;conflict:boolean;
  resources:Array<{resource:string;count:number;restored:boolean}>;
  omitted:Array<{resource:string;count:number}>;attachmentBytes:number;
}
export const workspacesApi = {
  getWorkspaceBackup: (id:string) => request<unknown>(`/workspaces/${encodeURIComponent(id)}/backup`, {cache:"no-store",_skipOfflineQueue:true}),
  previewWorkspaceBackup: (backup:unknown) => request<WorkspaceBackupPreview>("/workspaces/backup/preview",{method:"POST",body:JSON.stringify(backup),_skipOfflineQueue:true}),
  recoverWorkspaceBackup: (backup:unknown,confirmation:string) => request<{workspaceId:string;name:string}>("/workspaces/backup/restore",{method:"POST",body:JSON.stringify({backup,confirmation}),_skipOfflineQueue:true}),

  issues: {
    list: (workspaceId: string, status = "all", offset = 0, filters?: { query?: string; related?: "me"; priority?: string; assignment?: string }) => {
      const params = new URLSearchParams({ workspaceId, status, offset: String(offset) });
      if (filters?.query) params.set("q", filters.query);
      if (filters?.related) params.set("related", filters.related);
      if (filters?.priority) params.set("priority", filters.priority);
      if (filters?.assignment) params.set("assignment", filters.assignment);
      return request<IssueListResponse>(`/workspace-issues?${params}`);
    },
    workflowOptions: (workspaceId: string) => request<IssueWorkflowOptions>(`/workspace-issues/workflow-options?workspaceId=${encodeURIComponent(workspaceId)}`),
    get: (id: string) => request<WorkspaceIssueDetail>(`/workspace-issues/${encodeURIComponent(id)}`),
    create: (data: { workspaceId: string; title: string; content: string; relatedNoteId?: string | null } & IssueWorkflowFields) => request<WorkspaceIssue>("/workspace-issues", { method: "POST", body: JSON.stringify(data), _skipOfflineQueue: true }),
    update: (id: string, data: { title?: string; content?: string; status?: "open" | "closed"; relatedNoteId?: string | null } & IssueWorkflowFields) => request<WorkspaceIssue>(`/workspace-issues/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data), _skipOfflineQueue: true }),
    activity: (id: string, offset = 0) => request<{ items: IssueActivity[]; total: number }>(`/workspace-issues/${encodeURIComponent(id)}/activity?offset=${offset}`),
    comment: (id: string, content: string, parentId?: string) => request<{ id: string }>(`/workspace-issues/${encodeURIComponent(id)}/comments`, { method: "POST", body: JSON.stringify({ content, parentId }), _skipOfflineQueue: true }),
    editComment: (id: string, commentId: string, content: string) => request<{ success: boolean }>(`/workspace-issues/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, { method: "PATCH", body: JSON.stringify({ content }), _skipOfflineQueue: true }),
    deleteComment: (id: string, commentId: string) => request<{ success: boolean }>(`/workspace-issues/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, { method: "DELETE", _skipOfflineQueue: true }),
  },
  notifications: {
    updatePreference: (workspaceId: string, changes: { subscription?: "all" | "direct"; muteForMinutes?: 0 | 60 | 1440 }) => request<WorkspaceNotificationPreference>(`/notifications/preferences/${encodeURIComponent(workspaceId)}`, { method: "PATCH", body: JSON.stringify(changes), _skipOfflineQueue: true }),
    list: (unread = false, offset = 0, limit = 30, filters?: { workspace?: string; direct?: boolean }) => {
      const params = new URLSearchParams({ unread: String(unread), offset: String(offset), limit: String(limit) });
      if (filters?.workspace) params.set("workspace", filters.workspace);
      if (filters?.direct) params.set("direct", "true");
      return request<NotificationListResponse>(`/notifications?${params}`);
    },
    read: (id: string) => request<{ success: boolean }>(`/notifications/${encodeURIComponent(id)}/read`, { method: "POST", _skipOfflineQueue: true }),
    readAll: (filters?: { workspace?: string; direct?: boolean }) => {
      const params = new URLSearchParams();
      if (filters?.workspace) params.set("workspace", filters.workspace);
      if (filters?.direct) params.set("direct", "true");
      return request<{ success: boolean }>(params.size ? `/notifications/read-filtered?${params}` : "/notifications/read-all", { method: "POST", _skipOfflineQueue: true });
    },
  },

  // ========== Workspaces (Phase 1 多用户协作) ==========
  getWorkspaces: () => request<Workspace[]>("/workspaces"),
  /**
   * 系统管理员：列出所有工作区（含 ownerName / ownerUsername），用于
   * 「设置 → 工作区管理」面板。后端用 requireAdmin 闸门，普通用户调用会 403。
   */
  listAllWorkspaces: () => request<WorkspaceAdminItem[]>("/workspaces/all"),
  getWorkspace: (id: string) => request<Workspace>(`/workspaces/${id}`),
  createWorkspace: (data: { name: string; description?: string; icon?: string }) =>
    request<Workspace>("/workspaces", { method: "POST", body: JSON.stringify(data) }),
  updateWorkspace: (id: string, data: { name?: string; description?: string; icon?: string }) =>
    request<Workspace>(`/workspaces/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  getWorkspaceDeletionPreview: (id: string) =>
    request<WorkspaceDeletionPreview>(`/workspaces/${encodeURIComponent(id)}/deletion-preview`, { cache: "no-store", _skipOfflineQueue: true }),
  archiveWorkspace: (id: string) =>
    request<Workspace>(`/workspaces/${encodeURIComponent(id)}/archive`, { method: "POST", _skipOfflineQueue: true }),
  restoreWorkspace: (id: string) =>
    request<Workspace>(`/workspaces/${encodeURIComponent(id)}/restore`, { method: "POST", _skipOfflineQueue: true }),
  deleteWorkspace: (id: string, confirmation: { token: string; confirmName: string }) =>
    request(`/workspaces/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify(confirmation), _skipOfflineQueue: true }),
  leaveWorkspace: (id: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/leave`, { method: "POST" }),

  // 成员
  getWorkspaceMembers: (id: string) => request<WorkspaceMember[]>(`/workspaces/${id}/members`),
  addWorkspaceMember: (id: string, data: { userId: string; role?: WorkspaceRole }) =>
    request<{ success: boolean; userId: string; role: WorkspaceRole }>(`/workspaces/${id}/members`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  transferWorkspaceOwner: (id: string, targetUserId: string) =>
    request<{ success: boolean; ownerId: string }>(`/workspaces/${id}/transfer-owner`, {
      method: "POST",
      body: JSON.stringify({ targetUserId }),
    }),
  updateWorkspaceMember: (id: string, userId: string, role: WorkspaceRole) =>
    request<{ success: boolean }>(`/workspaces/${id}/members/${userId}`, {
      method: "PUT",
      body: JSON.stringify({ role }),
    }),
  removeWorkspaceMember: (id: string, userId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/members/${userId}`, { method: "DELETE" }),

  // 邀请
  getWorkspaceInvites: (id: string) => request<WorkspaceInvite[]>(`/workspaces/${id}/invites`),
  createWorkspaceInvite: (id: string, data: { role?: WorkspaceRole; maxUses?: number; expiresAt?: string }) =>
    request<WorkspaceInvite>(`/workspaces/${id}/invites`, { method: "POST", body: JSON.stringify(data) }),
  deleteWorkspaceInvite: (id: string, inviteId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/invites/${inviteId}`, { method: "DELETE" }),
  joinWorkspace: (code: string) =>
    request<{ success: boolean; workspace?: Workspace; role?: WorkspaceRole; alreadyMember?: boolean; workspaceId?: string }>(
      "/workspaces/join",
      { method: "POST", body: JSON.stringify({ code }) },
    ),

  // ========== 工作区功能开关（Phase 1 数据隔离）==========
  // 约定：
  //   - 后端返回 normalized 结构（所有 key 都有 boolean 值，undefined 语义已被后端回填为 true）。
  //   - 前端可直接 setState，无需再做 undefined=true 的容错。
  //   - PUT 是 PATCH 语义：只传要改的 key，后端会与现有配置合并。
  getWorkspaceFeatures: (id: string) =>
    request<WorkspaceFeatures>(`/workspaces/${id}/features`),
  updateWorkspaceFeatures: (id: string, patch: Partial<WorkspaceFeatures>) =>
    request<WorkspaceFeatures>(`/workspaces/${id}/features`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  // 工作区用户组（P2）
  getWorkspaceGroups: (id: string) =>
    request<WorkspaceGroup[]>(`/workspaces/${id}/groups`),
  createWorkspaceGroup: (id: string, data: { name: string; description?: string }) =>
    request<WorkspaceGroup>(`/workspaces/${id}/groups`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateWorkspaceGroup: (id: string, groupId: string, data: { name?: string; description?: string }) =>
    request<WorkspaceGroup>(`/workspaces/${id}/groups/${groupId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteWorkspaceGroup: (id: string, groupId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/groups/${groupId}`, {
      method: "DELETE",
    }),
  addWorkspaceGroupMember: (id: string, groupId: string, userId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/groups/${groupId}/members`, {
      method: "POST",
      body: JSON.stringify({ userId }),
    }),
  removeWorkspaceGroupMember: (id: string, groupId: string, userId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/groups/${groupId}/members/${userId}`, {
      method: "DELETE",
    }),

  exportWorkspaceActivity: (id: string, category: WorkspaceActivityCategory, filters?: WorkspaceActivityFilters) => {
    const qs = new URLSearchParams({ category, export: "csv" });
    if (filters?.actorId) qs.set("actorId", filters.actorId);
    if (filters?.since) qs.set("since", filters.since);
    if (filters?.until) qs.set("until", filters.until);
    return request<{ csv: string; count: number }>(`/workspaces/${encodeURIComponent(id)}/activity?${qs.toString()}`);
  },
  // 工作区动态流与空间级审计（P2）
  getWorkspaceActivity: (id: string, category: WorkspaceActivityCategory = "all", limit = 30, filters?: WorkspaceActivityFilters) => {
    const qs = new URLSearchParams({ category, limit: String(limit) });
    if (filters?.offset !== undefined) qs.set("offset", String(filters.offset));
    if (filters?.actorId) qs.set("actorId", filters.actorId);
    if (filters?.since) qs.set("since", filters.since);
    if (filters?.until) qs.set("until", filters.until);
    return request<WorkspaceActivityResponse>(`/workspaces/${encodeURIComponent(id)}/activity?${qs.toString()}`);
  },
};
