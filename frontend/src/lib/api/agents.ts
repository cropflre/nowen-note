import { request } from "./client";

export interface EmbeddedMcpStatus {
  available: boolean;
  canManage: boolean;
  enabled: boolean;
  allowWrite: boolean;
  publicUrl: string;
  /** Whether the instance has an exact Gemini OAuth callback configured; never expose its value. */
  geminiConfigured?: boolean;
}

export const agentsApi = {
  mcp: {
    status: () => request<EmbeddedMcpStatus>("/mcp", { _skipOfflineQueue: true }),
    configure: (input: Pick<EmbeddedMcpStatus, "enabled" | "allowWrite" | "publicUrl">) =>
      request<EmbeddedMcpStatus>("/mcp", { method: "PUT", body: JSON.stringify(input), _skipOfflineQueue: true }),
  },
  agentLibrary: {
    request: <T>(workspaceId: string, path: string, method = "GET", body?: unknown) => request<T>(`/agent/library${path}?workspaceId=${encodeURIComponent(workspaceId)}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), _skipOfflineQueue: true }),
  },
  agentWorkflows: {
    reviseTasks: (workspaceId: string, id: string, input: { token: string; tasks: import("../agentWorkflow").AgentTaskDraft[] }) => request<import("../agentWorkflow").AgentWorkflow>(`/agent/workflows/${encodeURIComponent(id)}/tasks?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "POST", body: JSON.stringify(input), _skipOfflineQueue: true }),
    list: (workspaceId: string) => request<import("../agentWorkflow").AgentWorkflow[]>(`/agent/workflows?workspaceId=${encodeURIComponent(workspaceId)}`),
    create: (workspaceId: string, input: import("../agentWorkflow").AgentWorkflowInput) => request<{ id: string }>(`/agent/workflows?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "POST", body: JSON.stringify({ ...input, aiContentLabels: "v1" }), _skipOfflineQueue: true }),
    get: (workspaceId: string, id: string) => request<import("../agentWorkflow").AgentWorkflow>(`/agent/workflows/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`),
    action: (workspaceId: string, id: string, action: "approve" | "retry" | "cancel" | "reject", token?: string) => request<import("../agentWorkflow").AgentWorkflow>(`/agent/workflows/${encodeURIComponent(id)}/${action}?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "POST", body: JSON.stringify(token ? { token } : {}), _skipOfflineQueue: true }),
  },
  agent: {
    latest: (noteId: string) => request<import("../agentEdits").AgentRun | null>(`/agent/runs?noteId=${encodeURIComponent(noteId)}`),
    capabilities: () => request<{ enabled: boolean; toolCalling: string | boolean; aiContentLabels?: string }>("/agent/capabilities"),
    create: (input: { noteId: string; skillId?: string; instruction: string; selectedText?: string; content: string; format: string; version: number }) => request<{ id: string }>("/agent/runs", { method: "POST", body: JSON.stringify({ ...input, aiContentLabels: "v1" }) }),
    get: (id: string) => request<import("../agentEdits").AgentRun>(`/agent/runs/${encodeURIComponent(id)}`),
    approve: (id: string, token: string, snapshot: string) => request<import("../agentEdits").AgentProposal>(`/agent/runs/${encodeURIComponent(id)}/approve`, { method: "POST", body: JSON.stringify({ token, snapshot }) }),
    action: (id: string, action: "cancel" | "reject" | "receipt") => request<import("../agentEdits").AgentRun>(`/agent/runs/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" }),
  },
};
