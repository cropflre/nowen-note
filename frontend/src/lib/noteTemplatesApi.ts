import { getBaseUrl, getCurrentWorkspace } from "@/lib/api";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { folderUnlockRequestHeaders } from "@/lib/knowledgeTreePassword";

export type NoteTemplateFormat = "tiptap-json" | "markdown";

export const NOTE_TEMPLATES_CHANGED_EVENT = "nowen:note-templates-changed";

function emitNoteTemplatesChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(NOTE_TEMPLATES_CHANGED_EVENT));
  }
}

export interface NoteTemplateSummary {
  id: string;
  workspaceId: string | null;
  createdBy: string;
  name: string;
  contentFormat: NoteTemplateFormat;
  sourceNoteId: string | null;
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
  canDelete: boolean;
}

export interface NoteTemplateContext {
  parentId?: string | null;
  workspaceId?: string | null;
}

function workspaceQuery(context: NoteTemplateContext = {}): string {
  const params = new URLSearchParams();
  // A shared folder can belong to a different workspace from the current view.
  // Without an explicit scope, the server resolves it from the authorized target.
  if (context.workspaceId !== undefined || !context.parentId) {
    params.set("workspaceId", context.workspaceId === undefined ? getCurrentWorkspace() : context.workspaceId || "personal");
  }
  if (context.parentId) params.set("parentId", context.parentId);
  return params.toString();
}

async function request<T>(path: string, init: Omit<RequestInit, "headers"> = {}): Promise<T> {
  const headers = new Headers(folderUnlockRequestHeaders());
  const baseUrl = getBaseUrl();
  const currentWorkspace = getCurrentWorkspace();
  const token = localStorage.getItem("nowen-token") || "";
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(`${baseUrl}/note-templates${path}`, { ...init, headers, cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (baseUrl !== getBaseUrl() || currentWorkspace !== getCurrentWorkspace() || token !== (localStorage.getItem("nowen-token") || "")) {
    throw new Error("账号、服务器或空间已切换，请重新打开模板");
  }
  if (!response.ok) {
    const error = new Error(payload?.error || `请求失败 (${response.status})`) as Error & {
      status?: number;
      code?: string;
    };
    error.status = response.status;
    error.code = payload?.code;
    throw error;
  }
  return payload as T;
}

export const noteTemplatesApi = {
  list(context: NoteTemplateContext = {}) {
    return request<{ templates: NoteTemplateSummary[] }>(`?${workspaceQuery(context)}`);
  },

  async createFromNote(noteId: string, name: string) {
    const result = await request<{ template: NoteTemplateSummary }>(
      `/from-note/${encodeURIComponent(noteId)}?${workspaceQuery()}`,
      { method: "POST", body: JSON.stringify({ name }) },
    );
    emitNoteTemplatesChanged();
    return result;
  },

  async remove(templateId: string, workspaceId?: string | null) {
    const result = await request<{ success: true }>(
      `/${encodeURIComponent(templateId)}?${workspaceQuery({ workspaceId })}`,
      { method: "DELETE" },
    );
    emitNoteTemplatesChanged();
    return result;
  },

  createNote(templateId: string, parentId: string | null, workspaceId?: string | null) {
    return request<{ noteId: string; node: KnowledgeTreeNode }>(
      `/${encodeURIComponent(templateId)}/create-note?${workspaceQuery({ parentId, workspaceId })}`,
      { method: "POST", body: JSON.stringify({ parentId }) },
    );
  },
};
