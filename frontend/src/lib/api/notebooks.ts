import { readConfirmed, readNotebooks as _readNotebooks } from "@/lib/offlineRead";
import type { Notebook, NotebookMember, NotebookShareLink } from "@/types";
import { request } from "./client";
import { getCurrentWorkspace } from "./connection";

const notebooksUrl = (workspaceId?: string) => {
  const ws = workspaceId ?? getCurrentWorkspace();
  return `/notebooks${ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : ""}`;
};

export const notebooksApi = {
  // Notebooks
  // Phase C: 网络失败时回退到 localStore 缓存
  getNotebooks: (workspaceId?: string) => _readNotebooks(() => request<Notebook[]>(notebooksUrl(workspaceId))),
  /** 同步补拉用：连不上时抛错，不回退到本地缓存。 */
  pullNotebooks: (workspaceId: string) => readConfirmed(() => request<Notebook[]>(notebooksUrl(workspaceId))),
  createNotebook: (data: Partial<Notebook>) => {
    // 自动带上当前工作区（除非数据里显式带了 workspaceId 或为个人空间）
    const currentWs = getCurrentWorkspace();
    const payload: any = { ...data };
    if (payload.workspaceId === undefined && currentWs && currentWs !== "personal") {
      payload.workspaceId = currentWs;
    }
    return request<Notebook>("/notebooks", { method: "POST", body: JSON.stringify(payload) });
  },
  updateNotebook: (id: string, data: Partial<Notebook>) => request<Notebook>(`/notebooks/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteNotebook: (id: string) => request(`/notebooks/${id}`, { method: "DELETE" }),
  reorderNotebooks: (items: { id: string; sortOrder: number }[]) =>
    request<{ success: boolean }>("/notebooks/reorder/batch", { method: "PUT", body: JSON.stringify({ items }) }),
  moveNotebook: (id: string, data: { parentId?: string | null; sortOrder?: number }) =>
    request<Notebook>(`/notebooks/${id}/move`, { method: "PUT", body: JSON.stringify(data) }),
  getSharedNotebooks: () => request<Notebook[]>("/notebooks/shared-with-me"),
  getNotebookMembers: (id: string) => request<NotebookMember[]>(`/notebooks/${id}/members`),
  addNotebookMember: (id: string, data: { userId: string; role: "editor" | "viewer" }) =>
    request<NotebookMember>(`/notebooks/${id}/members`, { method: "POST", body: JSON.stringify(data) }),
  updateNotebookMember: (id: string, userId: string, data: { role: "editor" | "viewer" }) =>
    request<{ success: boolean }>(`/notebooks/${id}/members/${userId}`, { method: "PATCH", body: JSON.stringify(data) }),
  removeNotebookMember: (id: string, userId: string) =>
    request<{ success: boolean }>(`/notebooks/${id}/members/${userId}`, { method: "DELETE" }),
  getNotebookShareLink: (id: string) => request<NotebookShareLink | null>(`/notebooks/${id}/share-link`),
  createNotebookShareLink: (id: string, data?: { role?: "editor" | "viewer"; expiresAt?: string | null; maxUses?: number | null }) =>
    request<NotebookShareLink>(`/notebooks/${id}/share-link`, { method: "POST", body: JSON.stringify(data || {}) }),
  updateNotebookShareLink: (
    id: string,
    data: { role?: "editor" | "viewer"; expiresAt?: string | null; enabled?: boolean; maxUses?: number | null; resetUses?: boolean; rotateToken?: boolean },
  ) => request<NotebookShareLink>(`/notebooks/${id}/share-link`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteNotebookShareLink: (id: string) =>
    request<{ success: boolean }>(`/notebooks/${id}/share-link`, { method: "DELETE" }),
  getNotebookShareInfo: (token: string) =>
    request<{
      id: string;
      notebookId: string;
      role: "editor" | "viewer";
      enabled: number;
      expiresAt: string | null;
      createdAt: string;
      maxUses: number | null;
      useCount: number;
      name: string;
      icon: string;
      color: string | null;
      ownerUsername: string;
      ownerDisplayName: string | null;
    }>(`/notebooks/share/${token}`),
  joinNotebookShareLink: (token: string) =>
    request<{ success: boolean; notebookId: string; role: "owner" | "editor" | "viewer" }>(
      `/notebooks/share/${token}/join`,
      { method: "POST" },
    ),
};
