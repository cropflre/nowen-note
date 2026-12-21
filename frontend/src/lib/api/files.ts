import { createHttpRequestError } from "../httpError";
import { fetchWithAuthRefresh } from "@/lib/authSession";
import { fileUploadProgressFetch } from "@/lib/fileUploadProgress";
import { isNativeCapacitorUploadRuntime, resolveUploadFetch } from "@/lib/uploadRequest";
import type {
  SimilarImageResult,
  FileRenameItem,
  AssetOrganization,
  AssetTag,
  AssetFilters,
  AssetSmartFolder,
  FileStats,
  FileCategory,
  FileFilter,
  FileMyUploadsRef,
  FileSortKey,
  FileListResponse,
  FileDetail,
  FileItem,
} from "@/types";
import { registerAttachmentAccessResponse } from "./attachmentAccess";
import { request, getToken } from "./client";
import { getCurrentWorkspace, isNativeCapacitor, getBaseUrl } from "./connection";

function fileOrganizationPath(path: string, params: Record<string, string | number | undefined> = {}): string {
  const query = new URLSearchParams();
  const workspace = getCurrentWorkspace();
  if (workspace && workspace !== "personal") query.set("workspaceId", workspace);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, String(value));
  return `/files/organization${path}${query.size ? `?${query}` : ""}`;
}

function fileAIPath(path: string): string {
  if (isNativeCapacitor()) throw Object.assign(new Error("File AI is unavailable in Native local mode"), {code:"ASSET_AI_NATIVE_UNSUPPORTED"});
  return fileOrganizationPath("").replace("/organization", `/ai${path}`);
}

export const filesApi = {
  // ========== Files（文件管理模块：统一查看/上传/删除附件资源）==========
  //
  // attachments 表承载编辑器里每一份二进制字节。文件管理模块是它的
  // "聚合视图"——给用户一个图片/文件混排的浏览入口，并支持反向引用跳回
  // 对应的笔记。为避免新增表/新增文件夹，后端直接从 attachments 聚合 +
  // 扫描 notes.content 做反查；前端只要走下面这几个接口即可。
  //
  // 上传支持"无笔记归属"：后端会自动创建/复用一个 isArchived=1 的 holder
  // note 兜底外键约束，用户看到的只是"未归档文件"。
  //
  files: {
    tools: {
      similar: (id: string, after?: string, signal?: AbortSignal) => {
        const qs = new URLSearchParams();
        const workspace = getCurrentWorkspace();
        if (workspace && workspace !== "personal") qs.set("workspaceId", workspace);
        if (after) qs.set("after", after);
        return request<SimilarImageResult>(`/files/tools/similar/${encodeURIComponent(id)}?${qs}`, { signal }).then((payload) => {
          registerAttachmentAccessResponse(payload); return payload;
        });
      },
      batchRename: (items: FileRenameItem[]) => {
        const workspace = getCurrentWorkspace();
        return request<{ success: boolean; renamed: number }>(`/files/tools/batch-rename${workspace && workspace !== "personal" ? `?workspaceId=${encodeURIComponent(workspace)}` : ""}`, { method: "POST", body: JSON.stringify({ items }) });
      },
    },
    organization: {
      aiPreview: (ids: string[], lang: "zh-CN" | "en", signal?: AbortSignal) => request<import("../assetAI").AssetAIPreview>(fileAIPath("/preview"), {method:"POST",body:JSON.stringify({ids,lang,consent:true}),signal}),
      aiConfirm: (requestId: string, items: import("../assetAI").AssetAISuggestion[]) => request<{updated:number;ids:string[];replayed:boolean}>(fileAIPath("/confirm"), {method:"POST",body:JSON.stringify({confirmed:true,requestId,items:items.map(item => ({...item,filename:undefined}))})}),
      aiSearch: (query: string, after?: string, signal?: AbortSignal) => request<import("../assetAI").AssetAISearch>(fileAIPath("/search"), {method:"POST",body:JSON.stringify({query,after,consent:true}),signal}),
      description: (id: string) => request<{description:string}>(fileAIPath(`/metadata/${encodeURIComponent(id)}`)),
      list: (params: { q?: string; tagPage?: number; smartPage?: number } = {}) => request<AssetOrganization>(fileOrganizationPath("", params)),
      get: (id: string) => request<{ tags: AssetTag[]; duplicates: Array<{id: string; filename: string}>; canManage: boolean }>(fileOrganizationPath(`/assets/${encodeURIComponent(id)}`)),
      createTag: (name: string, color?: string) => request<{tag: AssetTag}>(fileOrganizationPath("/tags"), {method: "POST", body: JSON.stringify({name, color})}),
      renameTag: (id: string, name: string, color?: string) => request<{success: boolean}>(fileOrganizationPath(`/tags/${encodeURIComponent(id)}`), {method: "PATCH", body: JSON.stringify({name, color})}),
      deleteTag: (id: string) => request<{success: boolean}>(fileOrganizationPath(`/tags/${encodeURIComponent(id)}`), {method: "DELETE"}),
      tagFiles: (ids: string[], tagIds: string[], operation: "add" | "remove") => request<{success: boolean; updated: number}>(fileOrganizationPath("/tag-files"), {method: "POST", body: JSON.stringify({ids, tagIds, operation})}),
      saveSmartFolder: (name: string, filters: AssetFilters, id?: string) => request<{smartFolder: AssetSmartFolder}>(fileOrganizationPath(`/smart-folders${id ? `/${encodeURIComponent(id)}` : ""}`), {method: id ? "PATCH" : "POST", body: JSON.stringify({name, filters})}),
      deleteSmartFolder: (id: string) => request<{success: boolean}>(fileOrganizationPath(`/smart-folders/${encodeURIComponent(id)}`), {method: "DELETE"}),
    },
    move: (ids: string[], folderId: string | null, expectedFolderIds?: Record<string, string | null>) =>
      request<{ success: boolean; moved: number; folderId: string | null; folderName: string | null }>(
        "/files/batch-move", { method: "POST", body: JSON.stringify({ ids, folderId, expectedFolderIds }) },
      ),
    setExternalAccess: (id: string, enabled: boolean) =>
      request<{ success: boolean; externalAccessEnabled: boolean }>(
        `/files/${id}/external-access`, { method: "PATCH", body: JSON.stringify({ enabled }) },
      ),
    /** 分类聚合统计。侧栏/顶栏展示"X 张图片 / Y 个文件"用。
     *  Y4: 自动注入当前工作区 scope；personal 不带、workspace 带 ?workspaceId=。
     */
    stats: () => {
      const ws = getCurrentWorkspace();
      const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
      return request<FileStats>(`/files/stats${qs}`);
    },

    /** 分页列出文件。所有筛选字段可选；默认按 createdAt desc。
     *  Y4: 自动注入 workspaceId（调用方未显式指定时）。
     *  filter=unreferenced：仅返回 scope 内"没有被任何笔记引用"的附件（含 24h 宽限期）。
     *    与 category 正交——可同时传 category=image 得到"孤儿图片"。
     *  filter=myUploads：仅返回"用户从文件管理页直接上传"的附件（noteId 指向 holder note）；
     *    可叠加 myUploadsRef=referenced/unreferenced 进一步拆分"已被笔记引用 / 还没引用"。
     */
    list: (params: {
      workspaceId?: string | null;
      category?: FileCategory;
      fileKind?: "document" | "video" | "audio" | "archive";
      createdAfter?: string;
      createdBefore?: string; recentDays?: number; minSize?: number; maxSize?: number; tagIds?: string[];
      referenceState?: AssetFilters["referenceState"]; duplicateOnly?: boolean;
      filter?: FileFilter;
      myUploadsRef?: FileMyUploadsRef;
      mime?: string;
      notebookId?: string;
      /** 仅返回"被该笔记引用过"的附件（走 attachment_references 倒排表）。 */
      noteId?: string;
      /** 按附件文件夹筛选。传 "__unarchived" 表示未归档文件。 */
      folderId?: string;
      q?: string;
      sort?: FileSortKey;
      order?: "asc" | "desc";
      page?: number;
      pageSize?: number;
    } = {}): Promise<FileListResponse> => {
      const qs = new URLSearchParams();
      // 注意：FileCategory 已收窄为 "image" | "file"，不再含 "all"。
      // 调用方（FileManager）自己维护 "all" | FileCategory 的 UI 过滤，
      // 在传进来之前就会把 "all" 映射成 undefined，这里只需非空判断。
      if (params.category) qs.set("category", params.category);
      if (params.fileKind) qs.set("fileKind", params.fileKind);
      if (params.createdAfter) qs.set("createdAfter", params.createdAfter);
      for (const key of ["createdBefore", "recentDays", "minSize", "maxSize", "referenceState", "duplicateOnly"] as const) {
        if (params[key] !== undefined && params[key] !== "") qs.set(key, String(params[key]));
      }
      if (params.tagIds?.length) qs.set("tagIds", params.tagIds.join(","));
      if (params.filter) qs.set("filter", params.filter);
      // myUploadsRef 仅在 filter=myUploads 时才有意义；后端会忽略其他场景，
      // 但为了让 URL 干净，前端只在 filter 匹配时传。
      if (params.filter === "myUploads" && params.myUploadsRef) {
        qs.set("myUploadsRef", params.myUploadsRef);
      }
      if (params.mime) qs.set("mime", params.mime);
      if (params.notebookId) qs.set("notebookId", params.notebookId);
      if (params.noteId) qs.set("noteId", params.noteId);
      if (params.folderId) qs.set("folderId", params.folderId);
      if (params.q) qs.set("q", params.q);
      if (params.sort) qs.set("sort", params.sort);
      if (params.order) qs.set("order", params.order);
      if (typeof params.page === "number") qs.set("page", String(params.page));
      if (typeof params.pageSize === "number") qs.set("pageSize", String(params.pageSize));
      // Y4: workspace scope
      const ws = params.workspaceId === undefined ? getCurrentWorkspace() : params.workspaceId;
      if (ws && ws !== "personal") qs.set("workspaceId", ws);
      const s = qs.toString();
      return request<FileListResponse>(`/files${s ? `?${s}` : ""}`).then((payload) => {
        registerAttachmentAccessResponse(payload);
        return payload;
      });
    },

    /** 取单个文件详情，含反向引用的笔记列表。按 id 查，无需 workspaceId。 */
    get: (id: string) => request<FileDetail>(`/files/${id}`).then((payload) => {
      registerAttachmentAccessResponse(payload);
      return payload;
    }),

    trash: {
      list: (page = 1, pageSize = 50) => {
        const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
        const ws = getCurrentWorkspace();
        if (ws && ws !== "personal") qs.set("workspaceId", ws);
        return request<{ supported: boolean; entries: Array<{ id: string; filename: string; mimeType: string; size: number; trashedAt: string; originalFolderId: string | null }>; total: number }>(`/files/trash?${qs}`);
      },
      restore: (ids: string[]) => request<{ count: number; restored: Array<{ id: string; folderId: string | null; fallback: boolean }> }>("/files/trash/restore", { method: "POST", body: JSON.stringify({ ids }) }),
      purge: (ids: string[]) => request<{ count: number; cleanupPending: string[] }>("/files/trash/purge", { method: "POST", body: JSON.stringify({ ids, confirmation: "PERMANENTLY_DELETE" }) }),
      empty: () => {
        const ws = getCurrentWorkspace();
        const qs = ws && ws !== "personal" ? `?${new URLSearchParams({ workspaceId: ws })}` : "";
        return request<{ success: boolean; count: number; skipped: number; skippedIds?: string[]; cleanupPending: string[] }>(`/files/trash/empty${qs}`, {
          method: "POST",
          body: JSON.stringify({ confirmation: "PERMANENTLY_DELETE", ...(ws && ws !== "personal" ? { workspaceId: ws } : {}) }),
        });
      },
    },

    prepareInsert: (id: string, noteId: string) => request<FileItem>(`/files/${id}/prepare-insert`, {
      method: "POST", body: JSON.stringify({ noteId }),
    }).then((payload) => { registerAttachmentAccessResponse(payload); return payload; }),

    /** Move an unused attachment to the recoverable recycle bin after ACL and reference checks. */
    remove: (id: string) =>
      request<{ success: boolean }>(`/files/${id}`, { method: "DELETE" }),

    /**
     * 批量删除附件（含磁盘文件）。
     * 单次最多 200 个；后端逐项做 ACL，部分失败不影响其它项继续删。
     * 返回值里的 failed[] 会列出被跳过的 id 与原因，前端按需提示。
     */
    batchRemove: (ids: string[]) =>
      request<{
        success: boolean;
        deleted: number;
        failed: Array<{ id: string; reason: string }>;
      }>(`/files/batch-delete`, {
        method: "POST",
        body: JSON.stringify({ ids }),
      }),

    /**
     * 重命名附件（仅改 attachments.filename 字段；磁盘上的 <uuid>.<ext> 不动）。
     *
     * - 后端会自动补扩展名：若新名不含点，会把原扩展接上；
     * - 返回 { success, filename }，filename 是后端最终采用的名字（可能补过扩展）。
     */
    rename: (id: string, filename: string) =>
      request<{ success: boolean; filename: string; unchanged?: boolean }>(
        `/files/${id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ filename }),
        },
      ),

    /**
     * 上传一份文件到文件管理（无笔记归属时后端落到 holder note）。
     * 用 FormData；不要手动设 Content-Type，交给浏览器注入 multipart boundary。
     * Y4: 自动把 workspaceId 作为 query 传给后端；后端会把 holder note 与
     *     attachments.workspaceId 一起落到对应 scope。
     */
    upload: async (file: File, opts: { noteId?: string; notebookId?: string; folderId?: string; workspaceId?: string | null; signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void } = {}): Promise<FileItem> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      form.append("originalFilename", file.name);
      if (opts.noteId) form.append("noteId", opts.noteId);
      if (opts.notebookId) form.append("notebookId", opts.notebookId);
      if (opts.folderId) form.append("folderId", opts.folderId);
      const ws = opts.workspaceId === undefined ? getCurrentWorkspace() : opts.workspaceId;
      const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
      const transport = opts.onProgress && !isNativeCapacitorUploadRuntime()
        ? fileUploadProgressFetch(opts.onProgress, file.size) : resolveUploadFetch(form);
      const res = await fetchWithAuthRefresh(`${getBaseUrl()}/files/upload${qs}`, {
        method: "POST",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
        signal: opts.signal,
      }, getBaseUrl(), transport);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw createHttpRequestError(res, err, `文件上传失败: ${res.status}`);
      }
      const payload = await res.json();
      registerAttachmentAccessResponse(payload);
      return payload;
    },
  },
};
