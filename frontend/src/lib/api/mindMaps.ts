import type { MindMapListItem, MindMap } from "@/types";
import { request } from "./client";
import { getCurrentWorkspace } from "./connection";

export const mindMapsApi = {
  // Mind Maps
  // Y4: 与 tasks/diary 一致——"集合"接口自动带当前 workspaceId（personal 不带），
  //   "按 id"接口（get/update/delete）不带，后端按行自带的 workspaceId 做 ACL。
  getMindMaps: (workspaceId?: string | null) => {
    const ws = workspaceId === undefined ? getCurrentWorkspace() : workspaceId;
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<MindMapListItem[]>(`/mindmaps${qs}`);
  },
  getMindMap: (id: string) => request<MindMap>(`/mindmaps/${id}`),
  createMindMap: (data: { title?: string; data?: string }, workspaceId?: string | null) => {
    const ws = workspaceId === undefined ? getCurrentWorkspace() : workspaceId;
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<MindMap>(`/mindmaps${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateMindMap: async (
    id: string,
    data: { title?: string; data?: string; expectedUpdatedAt?: string },
  ) => {
    const saved = await request<MindMap>(`/mindmaps/${id}`, { method: "PUT", body: JSON.stringify(data) });
    return data.data !== undefined && saved.data === undefined
      ? { ...saved, data: data.data }
      : saved;
  },
  deleteMindMap: (id: string) => request(`/mindmaps/${id}`, { method: "DELETE" }),
  deleteMindMapPermanently: (id: string) => request(`/mindmaps/${id}/permanent`, { method: "DELETE" }),
  toggleStarMindMap: (id: string) => request<MindMap>(`/mindmaps/${id}/star`, { method: "PATCH" }),

  // MindMap Folders
  getMindMapFolders: () => {
    const ws = getCurrentWorkspace();
    const qs = ws ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<any[]>(`/mindmap-folders${qs}`);
  },
  createMindMapFolder: (data: { name?: string; parentId?: string }) => {
    const ws = getCurrentWorkspace();
    const qs = ws ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<any>(`/mindmap-folders${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateMindMapFolder: (id: string, data: { name?: string; parentId?: string; sortOrder?: number }) =>
    request<any>(`/mindmap-folders/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteMindMapFolder: (id: string) => request(`/mindmap-folders/${id}`, { method: "DELETE" }),
  moveMindMap: (id: string, folderId: string | null) =>
    request<any>(`/mindmaps/${id}/move`, { method: "PATCH", body: JSON.stringify({ folderId }) }),
};
