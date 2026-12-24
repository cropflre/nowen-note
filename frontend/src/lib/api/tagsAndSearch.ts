import { readConfirmed, readTags as _readTags } from "@/lib/offlineRead";
import type { Tag, NoteListItem, SearchResult } from "@/types";
import { request } from "./client";
import { getCurrentWorkspace } from "./connection";

const tagsUrl = (workspaceId?: string) => {
  const ws = workspaceId ?? getCurrentWorkspace();
  return `/tags${ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : ""}`;
};

export const tagsAndSearchApi = {
  // Tags
  // -----------------------------------------------------------------
  // 与 notebooks / notes 一致的工作区隔离：
  //   - getTags 仅在工作区模式带 workspaceId；个人空间沿用服务端默认 scope
  //   - createTag 自动落到当前空间（除非调用方显式覆盖）
  //   - update / delete / attach 由后端按 tag.id 反查空间做 ACL，前端无需传
  // Phase C: 网络失败时回退到 localStore 缓存
  getTags: (workspaceId?: string) => _readTags(() => request<Tag[]>(tagsUrl(workspaceId))),
  /** 同步补拉用：连不上时抛错，不回退到本地缓存。 */
  pullTags: (workspaceId: string) => readConfirmed(() => request<Tag[]>(tagsUrl(workspaceId))),
  createTag: (data: Partial<Tag> & { workspaceId?: string | null }) => {
    const payload: any = { ...data };
    if (payload.workspaceId === undefined) {
      const currentWs = getCurrentWorkspace();
      // 'personal' 不显式传，让后端按缺省走 NULL（个人空间）
      if (currentWs && currentWs !== "personal") {
        payload.workspaceId = currentWs;
      }
    }
    return request<Tag>("/tags", { method: "POST", body: JSON.stringify(payload) });
  },
  updateTag: (id: string, data: Partial<Tag>) => request<Tag>(`/tags/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteTag: (id: string) => request(`/tags/${id}`, { method: "DELETE" }),
  addTagToNote: (noteId: string, tagId: string) => request(`/tags/note/${noteId}/tag/${tagId}`, { method: "POST" }),
  removeTagFromNote: (noteId: string, tagId: string) => request(`/tags/note/${noteId}/tag/${tagId}`, { method: "DELETE" }),
  getNotesWithTag: (tagId: string, params?: Record<string, string>) => {
    const finalParams: Record<string, string> = { tagId, ...(params || {}) };
    const currentWorkspace = getCurrentWorkspace();
    if (!("workspaceId" in finalParams) && currentWorkspace !== "personal") {
      finalParams.workspaceId = currentWorkspace;
    }
    const qs = "?" + new URLSearchParams(finalParams).toString();
    return request<NoteListItem[]>(`/notes${qs}`);
  },
  // TAG-FILTER-MULTI-01: 多标签联合筛选
  getNotesWithTags: (tagIds: string[], params?: Record<string, string>) => {
    // RV1: 排序确保相同组合产生相同请求
    const sorted = [...tagIds].sort();
    const finalParams: Record<string, string> = {
      tagIds: sorted.join(","),
      tagMode: "and",
      ...(params || {}),
    };
    const currentWorkspace = getCurrentWorkspace();
    if (!("workspaceId" in finalParams) && currentWorkspace !== "personal") {
      finalParams.workspaceId = currentWorkspace;
    }
    const qs = "?" + new URLSearchParams(finalParams).toString();
    return request<NoteListItem[]>(`/notes${qs}`);
  },

  // Search
  search: <T = SearchResult[]>(q: string, extra: Record<string, string> = {}) => {
    const params = new URLSearchParams({ q, ...extra });
    const workspaceId = getCurrentWorkspace();
    if (workspaceId !== "personal") params.set("workspaceId", workspaceId);
    return request<T>(`/search?${params.toString()}`);
  },
};
