import { request } from "./client";
import { getCurrentWorkspace } from "./connection";

export const cloudImportsApi = {
  // Mi Cloud
  miCloudVerify: (cookie: string) =>
    request<{ valid: boolean; error?: string }>("/micloud/verify", {
      method: "POST",
      body: JSON.stringify({ cookie }),
    }),
  miCloudNotes: (cookie: string) =>
    request<{ notes: any[]; folders: Record<string, string> }>("/micloud/notes", {
      method: "POST",
      body: JSON.stringify({ cookie }),
    }),
  miCloudImport: (cookie: string, noteIds: string[], notebookId?: string) =>
    request<{ success: boolean; count: number; errors: string[] }>("/micloud/import", {
      method: "POST",
      body: JSON.stringify({ cookie, noteIds, notebookId }),
    }),

  // OPPO Cloud
  oppoCloudImport: (notes: { id: string; title: string; content: string }[], notebookId?: string) =>
    request<{ success: boolean; count: number; notebookId: string; notes: any[]; errors: string[] }>("/oppocloud/import", {
      method: "POST",
      body: JSON.stringify({ notes, notebookId }),
    }),

  // iCloud (iPhone 备忘录)
  icloudImport: (notes: { id: string; title: string; content: string; folder?: string; date?: string; createDate?: string; modifyDate?: string }[], notebookId?: string) =>
    request<{ success: boolean; count: number; notebookId: string; notes: any[]; errors: string[] }>("/icloud/import", {
      method: "POST",
      body: JSON.stringify({ notes, notebookId }),
    }),

  // URL 导入：当前仅支持微信公众号文章
  //   - 带当前 workspaceId（个人空间不带），让导入的笔记落到正确的空间
  //   - 后端会顺手把文章里的图片下载到 attachments 目录，url 改写为 /api/attachments/<id>
  urlImport: (url: string, notebookId?: string, parentId?: string | null) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<{
      success: boolean;
      noteId: string;
      title: string;
      author?: string;
      publishDate?: string;
      notebookId: string;
      parentId?: string | null;
      images: { downloaded: number; failed: number };
    }>(`/url-import${qs}`, {
      method: "POST",
      body: JSON.stringify({ url, notebookId, parentId }),
    });
  },
};
