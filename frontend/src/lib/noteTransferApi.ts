import type { KnowledgeTreeResponse } from "@/lib/knowledgeTreeApi";
import { folderUnlockRequestHeaders } from "@/lib/knowledgeTreePassword";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { getBaseUrl } from "@/lib/api.impl";

export type NoteTransferMode = "copy" | "move";

export type TransferSpace = {
  id: string;
  name: string;
  icon?: string | null;
  role?: string;
};

export type TransferNotebook = {
  id: string;
  name: string;
  path: string;
  ancestorIds: string[];
  noteCount: number;
  canTransfer: boolean;
  canCreate: boolean;
  workspaceId?: string | null;
  icon?: string | null;
};

export type TransferNote = {
  id: string;
  title: string;
  notebookId: string;
  workspaceId?: string | null;
  isLocked?: number;
  isTrashed?: number;
  version?: number;
  updatedAt?: string;
};

export type NoteTransferPayload = {
  sourceNoteIds: string[];
  sourceNotebookIds?: string[];
  expectedFolderRevision?: string;
  targetWorkspaceId: string | null;
  targetNotebookId: string;
  mode: NoteTransferMode;
  includeAttachments: boolean;
  includeTags: boolean;
  expectedVersions?: Record<string, number>;
};

export type NoteTransferPreview = {
  canExecute: boolean;
  mode: NoteTransferMode;
  sourceWorkspaceId: string | null;
  targetWorkspaceId: string | null;
  targetNotebookId: string;
  notebookCount: number;
  folderRevision?: string;
  noteCount: number;
  attachmentCount: number;
  attachmentBytes: number;
  missingAttachmentCount: number;
  tagCount: number;
  internalNoteLinkCount: number;
  externalNoteLinkCount: number;
  sourceVersions: Record<string, number>;
  blockers: Array<{ code: string; message: string; noteId?: string }>;
  warnings: string[];
  omitted: string[];
  notes: Array<{
    id: string;
    title: string;
    version: number;
    isLocked: boolean;
    attachmentCount: number;
  }>;
};

export type NoteTransferResult = {
  mode: NoteTransferMode;
  sourceWorkspaceId: string | null;
  targetWorkspaceId: string | null;
  targetNotebookId: string;
  copiedNotebookCount: number;
  copiedNoteCount: number;
  copiedAttachmentCount: number;
  copiedTagCount: number;
  skippedAttachmentCount: number;
  movedSourceNoteCount: number;
  internalNoteLinkCount: number;
  externalNoteLinkCount: number;
  warnings: string[];
  omitted: string[];
  items: Array<{ sourceNoteId: string; targetNoteId: string; title: string }>;
};

export class NoteTransferApiError extends Error {
  code?: string;
  status?: number;
  details?: unknown;
}

function workspaceQuery(workspaceId: string | null): string {
  return workspaceId ? workspaceId : "personal";
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (isMobileLocalMode()) throw new NoteTransferApiError("仅本机模式无法跨空间转移");
  const token = localStorage.getItem("nowen-token");
  const response = await fetch(`${getBaseUrl()}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...folderUnlockRequestHeaders(),
      ...(init?.headers || {}),
    },
  });
  const text = await response.text();
  let data: any = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!response.ok) {
    const error = new NoteTransferApiError(
      typeof data?.error === "string" ? data.error : `HTTP ${response.status}`,
    );
    error.code = data?.code;
    error.status = response.status;
    error.details = data?.details;
    throw error;
  }
  if (!data || typeof data !== "object") throw new NoteTransferApiError("服务端响应无效，请检查登录状态");
  return data as T;
}

export const noteTransferApi = {
  async listSpaces(): Promise<TransferSpace[]> {
    const workspaces = await request<TransferSpace[]>("/workspaces");
    return [
      { id: "personal", name: "个人空间", icon: "👤", role: "owner" },
      ...workspaces,
    ];
  },

  async listNotebooks(workspaceId: string | null): Promise<TransferNotebook[]> {
    const query = new URLSearchParams({ workspaceId: workspaceQuery(workspaceId) });
    const { nodes } = await request<KnowledgeTreeResponse>(`/knowledge-tree/?${query.toString()}`);
    const byId = new Map(nodes.map(node => [node.id, node]));
    const counts = new Map<string, number>();
    const folders: TransferNotebook[] = [];
    for (const node of nodes) {
      if (node.resourceType !== "notebook" && node.resourceType !== "note") continue;
      const names = [node.title];
      const ancestorIds: string[] = [];
      let protectedFolder = !!node.isPasswordProtected;
      const seen = new Set([node.id]);
      let parent = node.parentId && byId.get(node.parentId);
      while (parent && !seen.has(parent.id)) {
        seen.add(parent.id);
        names.unshift(parent.title);
        if (parent.resourceType === "notebook") {
          ancestorIds.push(parent.resourceId);
          protectedFolder ||= !!parent.isPasswordProtected;
          if (node.resourceType === "note") counts.set(parent.resourceId, (counts.get(parent.resourceId) || 0) + 1);
        }
        parent = parent.parentId && byId.get(parent.parentId);
      }
      if (node.resourceType !== "notebook") continue;
      const caps = node.access.capabilities;
      folders.push({
        id: node.resourceId, name: node.title, path: names.join(" / "), ancestorIds, noteCount: 0,
        canTransfer: caps.canManageMembers && caps.canDownload && !protectedFolder,
        canCreate: caps.canCreate && !protectedFolder,
      });
    }
    for (const folder of folders) folder.noteCount = counts.get(folder.id) || 0;
    return folders.sort((a, b) => a.path.localeCompare(b.path));
  },

  listNotes(workspaceId: string | null): Promise<TransferNote[]> {
    const query = new URLSearchParams({ workspaceId: workspaceQuery(workspaceId) });
    return request<TransferNote[]>(`/notes?${query.toString()}`);
  },

  preview(payload: NoteTransferPayload): Promise<NoteTransferPreview> {
    return request<NoteTransferPreview>("/note-transfers/preview", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async execute(payload: NoteTransferPayload): Promise<NoteTransferResult> {
    const result = await request<NoteTransferResult>("/note-transfers", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (!Array.isArray(result.items) || result.mode !== payload.mode || result.copiedNoteCount !== result.items.length) {
      throw new NoteTransferApiError("无法确认转移结果，请先核对目标空间");
    }
    return result;
  },
};
