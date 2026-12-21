import { request, getToken } from "./client";
import { getCurrentWorkspace, fetch, getBaseUrl } from "./connection";

function attachmentFolderScopeQuery(): string {
  const workspace = getCurrentWorkspace();
  return workspace === "personal" ? "" : `?workspaceId=${encodeURIComponent(workspace)}`;
}

export const foldersApi = {
  // Folder sync (desktop only)
  folderSync: {
    importFile: (data: {
      filename: string;
      relativePath: string;
      sha256: string;
      targetNotebookId: string;
      contentText?: string;
      sourcePathHash: string;
      existingNoteId?: string;
    }) => request<{
      success: boolean;
      created: boolean;
      updated: boolean;
      skipped: boolean;
      noteId: string;
      sha256: string;
      reason?: string;
    }>(`/folder-sync/import-file`, { method: "POST", body: JSON.stringify(data) }),

    /** 导入附件文件（pdf/docx） */
    importAttachment: async (payload: {
      sourcePathHash: string;
      relativePath: string;
      filename: string;
      sha256: string;
      targetNotebookId: string;
      existingNoteId?: string;
      file: File | Blob;
    }) => {
      const token = getToken();
      const form = new FormData();
      form.append("file", payload.file);
      form.append("sourcePathHash", payload.sourcePathHash);
      form.append("relativePath", payload.relativePath);
      form.append("filename", payload.filename);
      form.append("sha256", payload.sha256);
      form.append("targetNotebookId", payload.targetNotebookId);
      if (payload.existingNoteId) form.append("existingNoteId", payload.existingNoteId);
      const res = await fetch(`${getBaseUrl()}/folder-sync/import-attachment`, {
        method: "POST",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      const data = await res.json() as {
        success: boolean; created: boolean; updated: boolean; skipped: boolean;
        noteId: string; attachmentId?: string; sha256: string;
        extracted?: boolean; extractedChars?: number; extractionTruncated?: boolean;
        extractionError?: string; noText?: boolean;
      };
      if (!res.ok) throw new Error((data as any).error || `HTTP ${res.status}`);
      return data;
    },

    checkDedup: (sourcePathHashes: string[]) =>
      request<Record<string, string>>(`/folder-sync/check-dedup`, { method: "POST", body: JSON.stringify({ sourcePathHashes }) }),
  },

  // Attachment folders
  attachmentFolders: {
    list: () => request<{ supported?: boolean; code?: string; folders: Array<{ id: string; name: string; parentId: string | null; fileCount: number; createdAt: string }> }>(`/attachment-folders${attachmentFolderScopeQuery()}`),
    create: (name: string, parentId?: string) =>
      request<{ id: string; name: string; parentId: string | null; fileCount: number }>(`/attachment-folders${attachmentFolderScopeQuery()}`, {
        method: "POST",
        body: JSON.stringify({ name, parentId }),
      }),
    rename: (id: string, name: string) =>
      request<{ id: string; name: string; parentId: string | null }>(`/attachment-folders/${id}${attachmentFolderScopeQuery()}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }),
    move: (id: string, parentId: string | null) =>
      request<{ id: string; name: string; parentId: string | null }>(`/attachment-folders/${id}${attachmentFolderScopeQuery()}`, {
        method: "PATCH", body: JSON.stringify({ parentId }),
      }),
    remove: (id: string) =>
      request<{ success: boolean }>(`/attachment-folders/${id}${attachmentFolderScopeQuery()}`, { method: "DELETE" }),
  },
};
