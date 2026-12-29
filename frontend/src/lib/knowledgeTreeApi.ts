import { getBaseUrl, getCurrentWorkspace } from "@/lib/api";
import { applyKnowledgeTreeSort, loadKnowledgeTreeSortMode, type KnowledgeTreeSortMode } from "@/lib/knowledgeTreeSort";
import type { SheetDataModel } from "@/lib/sheetModel";
import type { NoteColorMark } from "@/types";
import { folderUnlockRequestHeaders } from "./knowledgeTreePassword";

export type KnowledgeNodeType = "folder" | "note" | "markdown" | "word" | "mindmap" | "file";
export type KnowledgeRolePreset = "readonly" | "editor" | "maintainer" | "admin" | "deny";
export type KnowledgeAccessSource = "owner" | "direct" | "inherited" | "legacy" | "none";
export type KnowledgeAccessMode = "inherit" | "restricted";

export interface KnowledgeCapabilities {
  canView: boolean;
  canComment: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canMove: boolean;
  canDownload: boolean;
  canReshare: boolean;
  canManageMembers: boolean;
}

export interface EffectiveKnowledgeAccess {
  nodeId: string;
  rolePreset: KnowledgeRolePreset | "commenter" | "none";
  capabilities: KnowledgeCapabilities;
  source: KnowledgeAccessSource;
  sourceNodeId: string | null;
  sourceGroupId?: string;
}

export interface KnowledgeTreeNode {
  id: string;
  userId: string;
  workspaceId: string | null;
  scopeKey: string;
  parentId: string | null;
  nodeType: KnowledgeNodeType;
  resourceType: "notebook" | "note" | "mindmap" | "file";
  resourceId: string;
  title: string;
  icon?: string | null;
  isPinned?: number;
  isFavorite?: number;
  isLocked?: number;
  isPasswordProtected?: number;
  contentFormat?: string | null;
  colorMark?: NoteColorMark | null;
  noteType?: string | null;
  sortOrder: number;
  isExpanded: number;
  isDeleted: number;
  childCount: number;
  createdAt: string;
  updatedAt: string;
  access: EffectiveKnowledgeAccess;
  sharedRootId?: string;
  sharedDepth?: number;
}

export interface KnowledgePermissionRow {
  nodeId: string;
  userId: string;
  rolePreset: KnowledgeRolePreset;
  username: string;
  displayName: string | null;
  email: string | null;
  capabilities: KnowledgeCapabilities;
  updatedAt: string;
}

export interface KnowledgeTreeResponse {
  nodes: KnowledgeTreeNode[];
  /** 仅本次在线请求有效，不能随树快照持久化。旧服务端不返回此字段。 */
  passwordAuthorizedNotes?: Array<{ noteId: string; folderIds: string[] }>;
}

export interface KnowledgeGroupPermission {
  nodeId: string;
  groupId: string;
  groupName: string;
  rolePreset: Exclude<KnowledgeRolePreset, "deny">;
}

export interface KnowledgePermissionsResponse {
  direct: KnowledgePermissionRow[];
  groups?: KnowledgeGroupPermission[];
  inheritsFromParent: string | null;
  accessMode: KnowledgeAccessMode;
  isExplicit: boolean;
  currentUserAccess: EffectiveKnowledgeAccess;
}

export interface KnowledgeGroupGrantResponse {
  success: true;
  groupId: string;
  groupName: string;
  rolePreset: KnowledgeRolePreset;
  appliedCount: number;
}

export interface KnowledgeEffectivePermissionDiagnosis {
  user: { id: string; username: string; displayName: string | null };
  workspaceRole: string | null;
  effective: EffectiveKnowledgeAccess;
  sourceNodeTitle: string | null;
  explanation: string;
}

function apiBase(): string {
  return `${getBaseUrl()}/knowledge-tree`;
}

function token(): string {
  try {
    return localStorage.getItem("nowen-token") || "";
  } catch {
    return "";
  }
}

async function request<T>(path: string, init: Omit<RequestInit, "headers"> = {}): Promise<T> {
  const headers = new Headers(folderUnlockRequestHeaders());
  const bearer = token();
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(`${apiBase()}${path}`, { ...init, headers, cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error || `请求失败 (${response.status})`) as Error & {
      status?: number;
      code?: string;
      payload?: unknown;
    };
    error.status = response.status;
    error.code = payload?.code;
    error.payload = payload;
    throw error;
  }
  return payload as T;
}

function workspaceQuery(includeDeleted = false, workspaceIdOverride?: string): string {
  const workspaceId = workspaceIdOverride || getCurrentWorkspace();
  const params = new URLSearchParams({ workspaceId });
  if (includeDeleted) params.set("includeDeleted", "1");
  return params.toString();
}

const displaySorted = new WeakMap<KnowledgeTreeNode[], { mode: KnowledgeTreeSortMode; nodes: KnowledgeTreeNode[] }>();

/** 同一份目录、同一种排序总是返回同一个数组，读它的组件不用重算。 */
function withDisplaySort(result: KnowledgeTreeResponse): KnowledgeTreeResponse {
  const mode = loadKnowledgeTreeSortMode();
  let sorted = displaySorted.get(result.nodes);
  if (sorted?.mode !== mode) displaySorted.set(result.nodes, sorted = { mode, nodes: applyKnowledgeTreeSort(result.nodes, mode) });
  return { ...result, nodes: sorted.nodes };
}

/** 上次读到的目录树：自己的一份，含回收站的一份，共享给我的一份。 */
const treeSnapshots = new Map<string, { key: string; stamp: string; tree: KnowledgeTreeResponse }>();

interface TreeReply extends KnowledgeTreeResponse {
  stamp?: string;
  unchanged?: true;
  /** [from, to, added]：手里的第 from 到 to 个照旧，后面接上 nodes 里接下来的 added 个。 */
  keep?: Array<[from: number, to: number, added: number]>;
}

/**
 * 启动、同步完成、新建和改名都会重读整棵目录树，万篇笔记时一次有十几 MB。带上次的凭据去问，
 * 服务器只回有变化的部分，其余沿用手里的节点。换账号、空间、服务器或解锁状态时重新完整读取。
 */
async function readTree(path: "/" | "/shared-with-me", includeDeleted = false, workspaceId?: string): Promise<KnowledgeTreeResponse> {
  const query = workspaceQuery(includeDeleted, workspaceId);
  const key = JSON.stringify([apiBase(), query, token(), folderUnlockRequestHeaders()]);
  const slot = `${path}${includeDeleted}`;
  const snapshot = treeSnapshots.get(slot);
  const known = snapshot?.key === key ? snapshot : null;
  const { stamp, unchanged, keep, ...reply } = await request<TreeReply>(`${path}?${query}${known ? `&known=${known.stamp}` : ""}`);
  let tree: KnowledgeTreeResponse = reply;
  if (known && unchanged) tree = known.tree;
  else if (known && keep) {
    let next = 0;
    tree = { ...reply, nodes: keep.flatMap(([from, to, added]) => [...known.tree.nodes.slice(from, to), ...reply.nodes.slice(next, next += added)]) };
  }
  if (stamp) treeSnapshots.set(slot, { key, stamp, tree });
  else treeSnapshots.delete(slot);
  return tree;
}

export const knowledgeTreeApi = {
  list(includeDeleted = false) {
    return readTree("/", includeDeleted).then(withDisplaySort);
  },

  listForWorkspace(workspaceId: string, includeDeleted = false) {
    return readTree("/", includeDeleted, workspaceId).then(withDisplaySort);
  },

  listShared() {
    return readTree("/shared-with-me").then(withDisplaySort);
  },

  create(input: { parentId: string | null; nodeType: "folder" | "note" | "markdown" | "word" | "ppt" | "mindmap" | "sheet" | "excel"; title: string; contentFormat?: "plaintext"; sheetData?: SheetDataModel; excelData?: unknown }) {
    return request<KnowledgeTreeNode>(`/nodes?${workspaceQuery()}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  linkFile(input: { fileId: string; notebookPath: string[] }) {
    return request<KnowledgeTreeNode>(`/files/link?${workspaceQuery()}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  createForWorkspace(
    workspaceId: string,
    input: { parentId: string | null; nodeType: "folder" | "note" | "markdown" | "word" | "ppt" | "mindmap" | "sheet" | "excel"; title: string; contentFormat?: "plaintext" },
  ) {
    return request<KnowledgeTreeNode>(`/nodes?${workspaceQuery(false, workspaceId)}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  update(nodeId: string, input: { title?: string; isExpanded?: boolean }) {
    return request<KnowledgeTreeNode | { success: true }>(
      `/nodes/${encodeURIComponent(nodeId)}?${workspaceQuery()}`,
      { method: "PATCH", body: JSON.stringify(input) },
    );
  },

  move(nodeId: string, input: { parentId: string | null; sortOrder?: number }) {
    return request<KnowledgeTreeNode>(`/nodes/${encodeURIComponent(nodeId)}/move`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  batchMove(nodeIds: string[], input: { parentId: string | null }) {
    return request<{ success: true; nodeIds: string[]; nodes: KnowledgeTreeNode[] }>("/batch/move", {
      method: "PUT",
      body: JSON.stringify({ nodeIds, ...input }),
    });
  },

  reorder(items: Array<{ id: string; sortOrder: number }>) {
    return request<{ success: true; updated: number }>("/reorder", {
      method: "PUT",
      body: JSON.stringify({ items }),
    });
  },

  remove(nodeId: string, mode: "subtree" | "promote") {
    return request<{ success: true; affectedNodeIds: string[]; promotedNodeIds: string[] }>(
      `/nodes/${encodeURIComponent(nodeId)}?mode=${mode}`,
      { method: "DELETE" },
    );
  },

  batchRemove(nodeIds: string[]) {
    return request<{ success: true; nodeIds: string[]; affectedNodeIds: string[] }>("/batch/delete", {
      method: "POST",
      body: JSON.stringify({ nodeIds }),
    });
  },

  restore(nodeId: string, includeSubtree = true) {
    return request<{ success: true; restoredNodeIds: string[] }>(
      `/nodes/${encodeURIComponent(nodeId)}/restore`,
      { method: "POST", body: JSON.stringify({ includeSubtree }) },
    );
  },

  getPermissions(nodeId: string) {
    return request<KnowledgePermissionsResponse>(`/nodes/${encodeURIComponent(nodeId)}/permissions`);
  },

  setAccessMode(nodeId: string, accessMode: KnowledgeAccessMode) {
    return request<{ success: true; accessMode: KnowledgeAccessMode; isExplicit: boolean }>(
      `/nodes/${encodeURIComponent(nodeId)}/access-mode`,
      { method: "PUT", body: JSON.stringify({ accessMode }) },
    );
  },

  setPermission(nodeId: string, subject: string, rolePreset: KnowledgeRolePreset) {
    return request<KnowledgePermissionRow & { effective: EffectiveKnowledgeAccess }>(
      `/nodes/${encodeURIComponent(nodeId)}/permissions`,
      { method: "PUT", body: JSON.stringify({ subject, rolePreset }) },
    );
  },

  clearPermission(nodeId: string, userId: string) {
    return request<{ success: true; removed: boolean; effective: EffectiveKnowledgeAccess }>(
      `/nodes/${encodeURIComponent(nodeId)}/permissions/${encodeURIComponent(userId)}`,
      { method: "DELETE" },
    );
  },

  grantGroupPermission(nodeId: string, groupId: string, rolePreset: KnowledgeRolePreset) {
    return request<KnowledgeGroupGrantResponse>(
      `/nodes/${encodeURIComponent(nodeId)}/permissions/grant-group`,
      { method: "POST", body: JSON.stringify({ groupId, rolePreset }) },
    );
  },

  revokeGroupPermission(nodeId: string, groupId: string) {
    return request<{ success: true; removed: boolean }>(
      `/nodes/${encodeURIComponent(nodeId)}/permissions/group/${encodeURIComponent(groupId)}`,
      { method: "DELETE" },
    );
  },

  getEffectivePermission(nodeId: string, userId: string) {
    return request<KnowledgeEffectivePermissionDiagnosis>(
      `/nodes/${encodeURIComponent(nodeId)}/permissions/effective?userId=${encodeURIComponent(userId)}`,
    );
  },

  history(nodeId: string) {
    return request<{ history: Array<Record<string, unknown>> }>(`/nodes/${encodeURIComponent(nodeId)}/history`);
  },

  unlockFolder(nodeId: string, password: string) {
    return request<{ success: true; isPasswordProtected: boolean; unlockToken: string }>(
      `/nodes/${encodeURIComponent(nodeId)}/unlock`,
      { method: "POST", body: JSON.stringify({ password }) },
    );
  },

  setFolderPassword(nodeId: string, input: { currentPassword?: string; newPassword: string }) {
    return request<{ success: true; isPasswordProtected: true }>(
      `/nodes/${encodeURIComponent(nodeId)}/password`,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },

  removeFolderPassword(nodeId: string, currentPassword: string) {
    return request<{ success: true; isPasswordProtected: false }>(
      `/nodes/${encodeURIComponent(nodeId)}/password`,
      { method: "DELETE", body: JSON.stringify({ currentPassword }) },
    );
  },
};
