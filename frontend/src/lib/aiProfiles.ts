import { getBaseUrl } from "@/lib/api";
import { fetchWithAuthRefresh } from "@/lib/authSession";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { MobileLocalModeRemoteRequestError } from "@/lib/mobileLocalModeError";

export interface OllamaOptions {
  thinking: "default" | "on" | "off";
  timeoutSeconds: number;
}

export interface AIProfile {
  ollama?: OllamaOptions;
  id: string;
  name: string;
  provider: string;
  apiUrl: string;
  apiKey: string;
  customHeaders?: Record<string, string>;
  apiKeySet: boolean;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export interface AIProfileDraft {
  ollama?: OllamaOptions;
  name: string;
  provider: string;
  apiUrl: string;
  apiKey: string;
  customHeaders?: Record<string, string>;
  model: string;
}

export interface AIModelOption {
  id: string;
  name: string;
}

const BASE_PATH = "/user-preferences/ai-profiles";

export interface AIProfileSelection { scope: "personal" | "shared"; id: string }
export interface SharedAIProfile {
  id: string;
  name: string;
  provider: string;
  model: string;
  enabled: boolean;
  revision?: number;
  createdAt?: string;
  updatedAt?: string;
}
export interface ManagedSharedAIProfile extends AIProfile {
  enabled: boolean;
  revision: number;
  memberIds: string[];
}
export interface SharedAIProfileDraft extends AIProfileDraft {
  enabled: boolean;
  memberIds: string[];
  revision?: number;
}
export interface AIProfileMember { id: string; username: string; displayName?: string | null; isDisabled?: boolean | number }
export type CliTool = "codex" | "claude" | "workbuddy" | "qwen";
export interface CliModel { id: string; name: string }
export type CliAuthState = "signedIn" | "signedOut" | "unknown" | "unsupported" | "failed" | "timeout" | "busy";
export interface LocalCliConfig { enabled: boolean; tool: CliTool; model: string }
export interface DoubaoAccountStatus { available?:boolean;enabled?:boolean;state?:"signedIn"|"signedOut"|"pending"|"unavailable"|"failed";model?:string;qr?:string;code?:string }
export interface WorkBuddyAccountStatus { available?: boolean; enabled?: boolean; state?: "signedIn" | "signedOut" | "pending" | "unavailable" | "failed"; authUrl?: string; model?: string }
export interface AvailableAIProfiles {
  localCli?: LocalCliConfig;
  personalProfiles: AIProfile[];
  sharedProfiles: SharedAIProfile[];
  active: AIProfileSelection;
  unavailable: boolean;
  sharedSupported: boolean;
  isAdmin: boolean;
  aiEnabled: boolean;
  remoteError?: string;
}

export function getAIProfilesScope(): string {
  return `${getBaseUrl()}\n${getOfflineQueueStorageKey()}`;
}

async function request<T>(path: string, init?: RequestInit, basePath = BASE_PATH): Promise<T> {
  if (isMobileLocalMode()) throw new MobileLocalModeRemoteRequestError(path);
  const baseUrl = getBaseUrl();
  const scope = getAIProfilesScope();
  const token = localStorage.getItem("nowen-token") || "";
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetchWithAuthRefresh(`${baseUrl}${basePath}${path}`, {
    ...init,
    headers,
  }, baseUrl);
  const body = await response.json().catch(() => null);
  if (scope !== getAIProfilesScope()) throw new Error("AI profile session changed");
  if (!response.ok) {
    throw Object.assign(new Error(body?.error || `Request failed: ${response.status}`), { status: response.status, code: body?.code });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid AI profile response");
  return body as T;
}

export interface AIProxyStatus {
  enabled: boolean;
  valid: boolean;
  message: string;
}

export const aiProfiles = {
  doubaoAccount: (signal?:AbortSignal) => request<DoubaoAccountStatus>("/doubao-account",{cache:"no-store",signal},"/ai"),
  doubaoModels: (signal?:AbortSignal) => request<{models:CliModel[];model:string}>("/doubao-account/models",{cache:"no-store",signal},"/ai"),
  doubaoSetModel: (model:string,signal?:AbortSignal) => request<{model:string}>("/doubao-account/model",{method:"POST",body:JSON.stringify({model}),signal},"/ai"),
  doubaoAction: (action:"login"|"enable"|"logout",signal?:AbortSignal) => request<DoubaoAccountStatus>("/doubao-account/"+action,{method:"POST",body:"{}",signal},"/ai"),
  workBuddyAccount: (signal?: AbortSignal) => request<WorkBuddyAccountStatus>("/workbuddy-account", { cache: "no-store", signal }, "/ai"),
  workBuddyModels: (signal?:AbortSignal) => request<{models:CliModel[];model:string}>("/workbuddy-account/models",{cache:"no-store",signal},"/ai"),
  workBuddySetModel: (model:string,signal?:AbortSignal) => request<{model:string}>("/workbuddy-account/model",{method:"POST",body:JSON.stringify({model}),signal},"/ai"),
  workBuddyAction: (action: "login" | "enable" | "logout", signal?: AbortSignal) => request<WorkBuddyAccountStatus>("/workbuddy-account/" + action, { method: "POST", body: "{}", signal }, "/ai"),
  detectCli: () => request<{ config: LocalCliConfig; tools: CliTool[] }>("/local-cli", { cache: "no-store" }, "/ai"),
  cliModels: (tool: CliTool, signal: AbortSignal) =>
    request<{ models: CliModel[] }>("/local-cli/models", { method: "POST", body: JSON.stringify({ tool }), signal }, "/ai"),
  cliAuth: (tool: CliTool, action: "status" | "login", signal: AbortSignal) =>
    request<{ state: CliAuthState }>("/local-cli/auth", { method: "POST", body: JSON.stringify({ tool, action }), signal }, "/ai"),
  saveCli: (config: LocalCliConfig) => request<{ config: LocalCliConfig }>("/local-cli", { method: "PUT", body: JSON.stringify(config) }, "/ai"),
  testCli: (config: LocalCliConfig) => request<{ success: boolean }>("/local-cli/test", { method: "POST", body: JSON.stringify(config) }, "/ai"),
  proxyStatus: () => request<AIProxyStatus>("/proxy-status", undefined, "/ai"),
  testActive: (signal?: AbortSignal) => request<{ success: boolean }>("/test?chatOnly=1", { method: "POST", signal }, "/ai"),
  available: async ({ signal, activeOnly = false }: { signal?: AbortSignal; activeOnly?: boolean } = {}): Promise<AvailableAIProfiles> => {
    try {
      const path = "/profiles/available" + (activeOnly ? "?activeOnly=1" : "");
      const result = await request<AvailableAIProfiles>(path, { signal }, "/ai");
      if (!Array.isArray(result.personalProfiles) || !Array.isArray(result.sharedProfiles) || !result.active || !["personal", "shared"].includes(result.active.scope)) throw new Error("Invalid AI profile directory");
      return result;
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
      const personal = await aiProfiles.list(signal);
      return { personalProfiles: personal.profiles, sharedProfiles: [], active: { scope: "personal", id: personal.activeProfileId }, unavailable: false, sharedSupported: false, isAdmin: false, aiEnabled: true };
    }
  },
  activateSelection: (active: AIProfileSelection) =>
    request<{ active: AIProfileSelection }>("/profiles/active", { method: "PUT", body: JSON.stringify(active) }, "/ai"),
  shared: {
    list: () => request<{ profiles: ManagedSharedAIProfile[]; members: AIProfileMember[] }>("/shared-profiles", undefined, "/ai"),
    create: (draft: SharedAIProfileDraft | { sourceProfileId: string; enabled: boolean; memberIds: string[] }) =>
      request<{ profile: ManagedSharedAIProfile }>("/shared-profiles", { method: "POST", body: JSON.stringify(draft) }, "/ai"),
    update: (id: string, draft: SharedAIProfileDraft) =>
      request<{ profile: ManagedSharedAIProfile }>(`/shared-profiles/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(draft) }, "/ai"),
    remove: (id: string, revision: number) =>
      request<{ success: true }>(`/shared-profiles/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ revision }) }, "/ai"),
    test: (id: string) =>
      request<{ success: boolean; message?: string; error?: string }>(`/shared-profiles/${encodeURIComponent(id)}/test`, { method: "POST", body: "{}" }, "/ai"),
  },
  list: (signal?: AbortSignal) => request<{ profiles: AIProfile[]; activeProfileId: string }>("", { signal }),

  create: (draft: AIProfileDraft, activate = true) =>
    request<{ profile: AIProfile; activeProfileId: string }>("", {
      method: "POST",
      body: JSON.stringify({ ...draft, activate }),
    }),

  update: (profileId: string, draft: AIProfileDraft) =>
    request<{ profile: AIProfile; activeProfileId: string }>(`/${encodeURIComponent(profileId)}`, {
      method: "PUT",
      body: JSON.stringify(draft),
    }),

  remove: (profileId: string) =>
    request<{ success: true; activeProfileId: string }>(`/${encodeURIComponent(profileId)}`, {
      method: "DELETE",
    }),

  activate: (profileId: string) =>
    request<{ profile: AIProfile; activeProfileId: string }>(`/${encodeURIComponent(profileId)}/activate`, {
      method: "PUT",
    }),

  test: (profileId: string) =>
    request<{ success: boolean; message?: string; error?: string; code?: string; preview?: string }>(
      `/${encodeURIComponent(profileId)}/test`,
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    ),

  /** Test a draft without saving or activating a profile. */
  testDraft: (draft: AIProfileDraft, profileId?: string) =>
    request<{ success: boolean; message?: string; error?: string; code?: string; preview?: string }>(
      "/test-draft",
      {
        method: "POST",
        body: JSON.stringify({ ...draft, ...(profileId ? { profileId } : {}) }),
      },
    ),

  discoverModels: (draft: AIProfileDraft, profileId?: string) =>
    request<{ models: AIModelOption[]; source?: string; filteredNonChatCount?: number }>("/discover-models", {
      method: "POST",
      body: JSON.stringify({ ...draft, profileId }),
    }),
};

export function emitAIProfilesChanged(activeProfileId?: string): void {
  window.dispatchEvent(new CustomEvent("nowen:ai-profiles-changed", {
    detail: { activeProfileId: activeProfileId || null },
  }));
}
