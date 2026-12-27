import type { StudioApp, StudioSpec, StudioVersion } from "./personalApps";
import { getBaseUrl, getCurrentWorkspace } from "./api.impl";
import { sameTurnRead } from "./sameTurnRead";
import { fetchWithAuthRefresh, getAccessToken } from "./authSession";

export interface ExtensionPlatformFeatureFlags {
  extensionsV21: boolean;
  pluginStudio: boolean;
  uiExtensions: boolean;
  uiLayoutEditor: boolean;
  sandboxedPluginUi: boolean;
  fileProcessingExtensions: boolean;
  experimentalDocumentTypes: boolean;
  currentNowenVersion: string;
  targetNowenVersion: string;
  applicationV3?: { core: boolean; appPages: boolean; dashboardWidgets: boolean; pluginData: boolean; inspectors?: boolean };
  /** Runtime platform the server enforces for Registry installs (absent on older servers). */
  runtimePlatform?: "server" | "desktop-full";
  /** Editor actions (contribution contract v5); absent on older servers. */
  editorActions?: boolean;
  /** Installed plugins get their permissions and start at once, without a review step; absent on older servers. */
  openMode?: boolean;
  /** Members can ask an administrator to install a plugin; absent on older servers. */
  installRequests?: boolean;
}

export interface PluginInstallRequest {
  id: string; pluginId: string; pluginName: string; requestedBy: string; requesterName: string | null;
  status: "pending" | "approved" | "rejected"; decidedAt: string | null; createdAt: string;
}

export interface PluginAppPage {
  id: string; title: string; entry: string; pluginId: string; runtimeId: string; route: string;
  platforms: Array<"web" | "desktop" | "android" | "ios">; requiredPermissions: string[];
}
export interface PluginAppSession {
  pluginId: string; instanceId: string; nonce: string; expiresAt: number; documentPath: string;
  /** Bridge limits the server enforces; larger in open mode, absent on older servers. */
  limits?: { messageBytes: number; inFlight: number; callsPerMinute: number };
}
export interface PluginInspectorResource { type: "note" | "task" | "attachment"; id: string }
export interface PluginInspector extends PluginAppPage { inspectorId: string; resourceTypes: PluginInspectorResource["type"][] }
export interface PluginInspectorContext { id: string; resource: PluginInspectorResource }
export function pluginAppDocumentUrl(session: PluginAppSession): string { return `${getBaseUrl()}${session.documentPath}`; }

export interface PluginPermissionRow {
  permission: string;
  configJson: string;
  granted: number;
}

export interface PluginAction {
  id: string;
  name: string;
  description?: string;
  execution?: "interactive" | "background";
  input?: Record<string, { type: string; required?: boolean; description?: string }>;
}

export interface PluginNoteThemeTokens {
  surface?: string; text?: string; heading?: string; muted?: string; border?: string; accent?: string;
  accentHover?: string; inlineCodeBackground?: string; inlineCodeText?: string; preBackground?: string; preText?: string;
  quoteBorder?: string; quoteText?: string; softBackground?: string; tableStripe?: string; markBackground?: string;
  selection?: string; contentMaxWidth?: string; lineHeight?: string;
}
export interface PluginNoteThemeContribution {
  id: string; name: string; description?: string; base?: "nowen.default";
  modes: { light: PluginNoteThemeTokens; dark?: PluginNoteThemeTokens };
}
export interface PluginStaticInputField { id: string; label?: string; type: "string" | "number" | "boolean"; required?: boolean; default?: string | number | boolean }
export interface PluginNoteTemplateContribution {
  id: string; name: string; description?: string; contentFormat: "markdown" | "tiptap-json"; body: string;
  variables?: PluginStaticInputField[]; suggestedTags?: string[]; documentTypes?: Array<"note" | "markdown">;
}
export interface PluginPromptPackContribution {
  id: string; name: string; description?: string; prompt: string; inputs?: PluginStaticInputField[];
  context?: Array<"title" | "note" | "selection" | "tags">;
  outputMode?: "text" | "markdown" | "replace-selection" | "append";
  uiPlatform?: Array<"web" | "desktop" | "android" | "ios">;
}
export type PluginUiSlot = "floating-layer";
export type PluginUiIcon = "home" | "star" | "files" | "diary" | "tasks" | "mindmap" | "ai" | "shares" | "settings";
export type PluginNavigationTarget = "all" | "favorites" | "files" | "diary" | "tasks" | "mindmaps" | "ai-chat" | "shares" | "settings";
export interface PluginUiActionContribution {
  id: string;
  kind: "action";
  label: string;
  description?: string;
  icon: PluginUiIcon;
  allowedSlots: PluginUiSlot[];
  defaultPlacement?: { slot: PluginUiSlot; order?: number };
  action: { type: "navigation.open"; target: PluginNavigationTarget };
  uiPlatform?: Array<"web" | "desktop" | "android" | "ios">;
}

export type PluginEditorKind = "tiptap" | "markdown";
export type PluginEditorActionPlacement = "editor.slash" | "editor.selection" | "editor.toolbar.actions";
export interface PluginEditorActionContribution {
  id: string;
  command?: string;
  prompt?: string;
  label: string;
  description?: string;
  icon?: string;
  keywords?: string[];
  placements: PluginEditorActionPlacement[];
  appliesTo: PluginEditorKind[];
  selectionMode: "none" | "text" | "optional-text";
  resultMode: "none" | "insert" | "replace-selection" | "open-preview";
  requiresConfirmation?: boolean;
  uiPlatform?: Array<"web" | "desktop" | "android" | "ios">;
}
export interface PluginEditorActionRunResult { success: true; text?: string; message?: string; aiGenerated?: true; executionId?: string }

export interface PluginImageUploadHandlerContribution {
  id: string;
  label: string;
  description?: string;
  action: string;
  acceptMimeTypes?: string[];
  maxFileBytes?: number;
}

export interface PluginImageUploadHandlerOption {
  pluginId: string;
  pluginName: string;
  handlerId: string;
  label: string;
  description?: string;
  acceptMimeTypes: string[];
  maxFileBytes: number;
}

export interface ActiveImageUploadHandler {
  pluginId: string;
  handlerId: string;
}

export interface PluginImageUploadHandlersResponse {
  handlers: PluginImageUploadHandlerOption[];
  active: ActiveImageUploadHandler | null;
}

export interface PluginImageUploadRunResult {
  success: true;
  url: string;
  filename: string;
  alt?: string;
  message?: string;
  executionId: string;
}

export interface PluginContributionRecord {
  pluginId: string;
  publisher?: string;
  pluginName?: string;
  editorActions?: PluginEditorActionContribution[];
  imageUploadHandlers?: PluginImageUploadHandlerContribution[];
  noteThemes?: PluginNoteThemeContribution[];
  noteTemplates?: PluginNoteTemplateContribution[];
  promptPacks?: PluginPromptPackContribution[];
  uiComponents?: PluginUiActionContribution[];
  [key: string]: unknown;
}

export const NOVEL_STUDIO_PLUGIN_ID = "nowenlab.novel-studio";

export interface BundledOfficialPlugin {
  id: string;
  name: string;
  description: string;
  version: string;
  apiVersion: 2;
  publisher: string;
  categories: string[];
  keywords: string[];
  repository?: string;
  license?: string;
  runtime: "sandbox-js" | "node-action" | "declarative";
  engines: { nowen: string };
  uiPlatform?: Array<"web" | "desktop" | "android" | "ios">;
  permissions: string[];
  permissionConfig?: { externalFetchHosts?: string[]; allowLocalHttp?: boolean; allowAnyHost?: boolean };
  trustLevel: "official";
  installed: boolean;
  status: InstalledPlugin["status"] | null;
  hasData: boolean;
}

export interface InstalledPlugin {
  apiVersion?: 1 | 2 | 3 | 4;
  id: string;
  name: string;
  description: string;
  version: string;
  runtime: "node-action" | "sandbox-js" | "declarative" | "unrestricted";
  executionMode?: "executable" | "declarative-zero-code" | "sandboxed-ui" | "unrestricted";
  source: string;
  trustLevel: string;
  status: "quarantined" | "disabled" | "enabled" | "error" | "incompatible";
  checksum: string;
  lastError?: string | null;
  previousVersion?: string | null;
  publisher?: string | null;
  nowenRange?: string;
  /** Paths inside the package; shown through the server, see `ExtensionListing.pictures`. */
  icon?: string;
  screenshots?: string[];
  signatureState?: string;
  advisoryState?: string;
  nodeRuntimeConfirmedAt?: string | null;
  nodeRuntimeConfirmedBy?: string | null;
  compatibility?:
    | { allowed: true; runner: "node-action" | "sandbox-js" | "declarative" | "unrestricted" }
    | { allowed: false; code: string; reason: string; confirmationRequired?: true };
  updatePolicy?: "manual" | "notify" | "automatic";
  pinnedVersion?: string | null;
  probationRemaining?: number;
  autoRollbackReason?: string | null;
  contributes?: {
    inboundWebhooks?: Array<{ id: string; path: string; action: string; methods: Array<"GET" | "POST">; maxBodyBytes: number; backgroundAction?: string }>;
    settings?: Array<{ key: string; title: string; type: "string" | "number" | "boolean" | "select"; description?: string; options?: Array<string | number>; default?: string | number | boolean; secret?: boolean }>;
    automationTemplates?: Array<{ id: string; title: string; description?: string }>;
    commands?: Array<{ id: string; title: string; action: string; category?: string }>;
    menus?: Array<{ location: string; command: string }>;
    noteThemes?: PluginNoteThemeContribution[];
    noteTemplates?: PluginNoteTemplateContribution[];
    promptPacks?: PluginPromptPackContribution[];
    uiComponents?: PluginUiActionContribution[];
    imageUploadHandlers?: PluginImageUploadHandlerContribution[];
    appPages?: Array<Pick<PluginAppPage, "id" | "title" | "entry" | "platforms" | "requiredPermissions">>;
  };
  hasPersistentData?: boolean;
  versions?: PluginVersion[];
  permissionDiff?: { added: string[]; removed: string[] };
  category?: string;
  keywords?: string[];
  repository?: string;
  homepage?: string;
  license?: string;
  connections?: PluginConnection[];
  actions: PluginAction[];
  permissions: PluginPermissionRow[];
}

export interface PluginVersion { version: string; checksum: string; source: string; trustLevel: string; status: string; installedAt: string; verifiedAt?: string | null }
export interface PluginConnection { id: string; name: string; type: "bearer" | "api-key-header" | "basic"; headerName?: string; description?: string; configured?: boolean }
export interface PluginExecution { id: string; actionId: string; status: string; durationMs?: number | null; errorMessage?: string | null; progressCurrent?: number | null; progressTotal?: number | null; progressMessage?: string | null }
export interface RegistrySource {
  id: string;
  name: string;
  indexUrl: string;
  official: boolean;
  enabled: boolean;
  registryKeyId: string | null;
  registryPublicKey: string | null;
}
export interface RegistryPlugin {
  id: string;
  publisher: string;
  name: string;
  description?: string;
  category?: string;
  keywords?: string[];
  latestVersion: string;
  runtime?: InstalledPlugin["runtime"];
  trustLevel?: string;
  repository?: string;
}
export interface PluginUpdate { pluginId: string; currentVersion: string; availableVersion: string; permissionDiff: { added: string[]; addedHosts?: string[]; removed?: string[] }; changelog?: Array<{ version: string; text: string }>; confirmationRequired: boolean; advisoryState?: string }
/** Signed V2 Registry index as verified and returned by the server (optional display fields may be absent). */
export interface RegistryIndexVersion {
  version: string; apiVersion?: number; runtime?: InstalledPlugin["runtime"]; nowen?: string; permissions?: string[];
  permissionConfig?: { externalFetchHosts?: string[] }; platforms?: string[]; runtimePlatform?: string[]; uiPlatform?: string[];
  channel?: string; publishedAt?: string; changelog?: string;
}
export interface RegistryIndexExtension {
  author?: string;
  id: string; publisher: string; name: string; description?: string; trustLevel?: string; category?: string; categories?: string[];
  keywords?: string[]; repository?: string; homepage?: string; license?: string; icon?: unknown; screenshots?: unknown[]; versions: RegistryIndexVersion[];
}
export interface RegistryIndexDocument { extensions: RegistryIndexExtension[]; advisories?: Array<{ pluginId: string; state?: string; severity?: string; title?: string }> }

function readExtensionMetadata<T>(path: string): Promise<T> {
  return sameTurnRead(path, getBaseUrl(), getCurrentWorkspace(), getAccessToken(), () => request<T>(path));
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getAccessToken();
  const response = await fetchWithAuthRefresh(`${getBaseUrl()}${path}`, {
    ...init,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(init.headers || {}),
    },
  }, getBaseUrl());
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || `HTTP ${response.status}`), {
    code: payload.code,
    status: response.status,
    confirmNodeRuntimeAllowed: payload.confirmNodeRuntimeAllowed === true,
  });
  return payload as T;
}

/** An enabled API V4 plugin as the frontend loader sees it; URLs are server paths below /api. */
export interface FrontendPluginManifestItem {
  id: string; name: string; version: string; frontendUrl: string | null; styleUrls: string[]; assetsBaseUrl: string; reloadNonce: number;
}
export interface PluginDevScanResult {
  root: string;
  plugins: Array<{ directory: string; id?: string; version?: string; status: string; code?: string; error?: string }>;
}

export const PLUGIN_CONTRIBUTIONS_CHANGED_EVENT = "nowen:plugin-contributions-changed";
export const PLUGIN_IMAGE_UPLOAD_HANDLER_CHANGED_EVENT = "nowen:image-upload-handler-changed";

async function contributionMutation<T>(operation: Promise<T>): Promise<T> {
  const result = await operation;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PLUGIN_CONTRIBUTIONS_CHANGED_EVENT));
  return result;
}

export const pluginApi = {
  personalAppAIStatus: (signal?: AbortSignal) => request<{ available: boolean; code?: "STUDIO_AI_UNAVAILABLE" | "STUDIO_AI_NOT_CONFIGURED" }>("/plugins/personal-apps/ai-status", { signal }),
  previewPersonalAppAI: (instruction: string, spec?: StudioSpec, signal?: AbortSignal) => request<{ spec: StudioSpec }>("/plugins/personal-apps/ai-preview", { method: "POST", body: JSON.stringify({ instruction, ...(spec ? {spec}: {}) }), signal }),
  personalAppVersions: (id: string) => request<StudioVersion[]>(`/plugins/personal-apps/${encodeURIComponent(id)}/versions`),
  restorePersonalApp: (id: string, revision: number, expectedRevision: number) => request<StudioApp>(`/plugins/personal-apps/${encodeURIComponent(id)}/restore`, { method: "POST", body: JSON.stringify({ revision, expectedRevision }) }),
  personalApps: () => request<StudioApp[]>("/plugins/personal-apps"),
  personalApp: (id: string) => request<StudioApp>(`/plugins/personal-apps/${encodeURIComponent(id)}`),
  createPersonalApp: (spec: StudioSpec) => request<StudioApp>("/plugins/personal-apps", { method: "POST", body: JSON.stringify(spec) }),
  updatePersonalApp: (id: string, expectedRevision: number, spec: StudioSpec) => request<StudioApp>(`/plugins/personal-apps/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ expectedRevision, spec }) }),
  deletePersonalApp: (id: string, expectedRevision: number) => request<{ success: true }>(`/plugins/personal-apps/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ expectedRevision }) }),
  features: () => readExtensionMetadata<ExtensionPlatformFeatureFlags>("/plugins/features"),
  widgets: (platform: string, workspaceId: string) => request<PluginDashboardWidget[]>(`/plugins/widgets?platform=${encodeURIComponent(platform)}&workspaceId=${encodeURIComponent(workspaceId)}`),
  widgetEvents: (workspaceId: string, signal: AbortSignal) => fetchWithAuthRefresh(`${getBaseUrl()}/plugins/widget-events`, { method: "POST", signal, headers: { Authorization: `Bearer ${getAccessToken() || ""}`, "Content-Type": "application/json" }, body: JSON.stringify({ workspaceId }) }, getBaseUrl()),
  exportData: (id: string, workspaceId: string) => request<PluginDataSnapshot>(`/plugins/data/${encodeURIComponent(id)}/export?workspaceId=${encodeURIComponent(workspaceId)}`),
  importData: (id: string, workspaceId: string, snapshot: PluginDataSnapshot, expectedDigest: string) => contributionMutation(request(`/plugins/data/${encodeURIComponent(id)}/import`, { method: "POST", body: JSON.stringify({ workspaceId, snapshot, expectedDigest }) })),
  list: () => request<InstalledPlugin[]>("/plugins"),
  installRequests: () => request<PluginInstallRequest[]>("/plugins/install-requests"),
  requestInstall: (pluginId: string) => request<PluginInstallRequest>("/plugins/install-requests", { method: "POST", body: JSON.stringify({ pluginId }) }),
  rejectInstallRequest: (id: string) => request<{ success: true }>(`/plugins/install-requests/${encodeURIComponent(id)}/reject`, { method: "POST" }),
  image: async (path: string, signal?: AbortSignal) => {
    const response = await fetchWithAuthRefresh(`${getBaseUrl()}${path}`, { signal, headers: { Authorization: `Bearer ${getAccessToken() || ""}` } }, getBaseUrl());
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.blob();
  },
  bundled: () => request<BundledOfficialPlugin[]>("/plugins/bundled"),
  installBundled: (id: string) => contributionMutation(request<{ success: true; plugin: InstalledPlugin }>(`/plugins/bundled/${encodeURIComponent(id)}/install`, { method: "POST" })),
  actions: () => request<Array<PluginAction & { pluginId: string; actionId: string }>>("/plugins/actions"),
  contributions: () => readExtensionMetadata<PluginContributionRecord[]>("/plugins/contributions"),
  imageUploadHandlers: () => request<PluginImageUploadHandlersResponse>("/plugins/image-upload-handlers"),
  setActiveImageUploadHandler: async (target: ActiveImageUploadHandler | null) => {
    const result = await request<{ success: true } & PluginImageUploadHandlersResponse>("/plugins/image-upload-handlers/active", {
      method: "PUT",
      body: JSON.stringify(target ? { pluginId: target.pluginId, handlerId: target.handlerId } : { pluginId: null }),
    });
    if (typeof window !== "undefined") window.dispatchEvent(new Event(PLUGIN_IMAGE_UPLOAD_HANDLER_CHANGED_EVENT));
    return result;
  },
  runImageUploadHandler: (
    pluginId: string,
    handlerId: string,
    params: { file: File; filename: string; noteId?: string; source?: string },
  ) => {
    const form = new FormData();
    form.append("file", params.file, params.filename);
    form.append("filename", params.filename);
    if (params.noteId) form.append("noteId", params.noteId);
    if (params.source) form.append("source", params.source);
    return request<PluginImageUploadRunResult>(
      `/plugins/${encodeURIComponent(pluginId)}/image-upload-handlers/${encodeURIComponent(handlerId)}/run`,
      { method: "POST", body: form },
    );
  },
  runEditorAction: (pluginId: string, actionId: string, body: { noteId: string; editor: PluginEditorKind; text?: string }, signal?: AbortSignal) =>
    request<PluginEditorActionRunResult>(`/plugins/${encodeURIComponent(pluginId)}/editor-actions/${encodeURIComponent(actionId)}/run`, { method: "POST", body: JSON.stringify(body), signal }),
  apps: (platform: string) => readExtensionMetadata<PluginAppPage[]>(`/plugins/apps?platform=${encodeURIComponent(platform)}`),
  inspectors: (platform: string, resourceType: PluginInspectorResource["type"], workspaceId: string) => request<PluginInspector[]>(`/plugins/inspectors?platform=${encodeURIComponent(platform)}&resourceType=${resourceType}&workspaceId=${encodeURIComponent(workspaceId)}`),
  appSession: (page: PluginAppPage, context: { workspaceId: string; platform: string; theme: string; inspector?: PluginInspectorContext }, signal?: AbortSignal) => request<PluginAppSession>(`/plugins/apps/${encodeURIComponent(page.pluginId)}/${encodeURIComponent(page.id)}/session`, { method: "POST", body: JSON.stringify(context), signal }),
  appCall: (id: string, message: unknown, signal?: AbortSignal) => request<{ protocol: "nowen.plugin-ui.v3"; kind: "response"; pluginId: string; instanceId: string; requestId: string; ok: boolean; data: unknown }>(`/plugins/app-sessions/${encodeURIComponent(id)}/call`, { method: "POST", body: JSON.stringify(message), signal }),
  closeAppSession: (id: string, nonce: string) => request(`/plugins/app-sessions/${encodeURIComponent(id)}/close`, { method: "POST", body: JSON.stringify({ nonce }) }),
  appEvents: (id: string, nonce: string, signal: AbortSignal) => fetchWithAuthRefresh(`${getBaseUrl()}/plugins/app-sessions/${encodeURIComponent(id)}/events`, {
    method: "POST", signal, headers: { Authorization: `Bearer ${getAccessToken() || ""}`, "Content-Type": "application/json" }, body: JSON.stringify({ nonce }),
  }, getBaseUrl()),
  get: (id: string) => request<InstalledPlugin>(`/plugins/${encodeURIComponent(id)}`),
  install: (file: File, confirmNodeRuntime = false) => {
    const form = new FormData();
    form.append("file", file);
    if (confirmNodeRuntime) form.append("confirmNodeRuntime", "true");
    return contributionMutation(request<{ success: true; plugin: InstalledPlugin }>("/plugins/install", { method: "POST", body: form }));
  },
  grant: (id: string, granted: string[]) => contributionMutation(request(`/plugins/${encodeURIComponent(id)}/permissions`, { method: "PUT", body: JSON.stringify({ granted }) })),
  enable: (id: string) => contributionMutation(request(`/plugins/${encodeURIComponent(id)}/enable`, { method: "POST" })),
  disable: (id: string) => contributionMutation(request(`/plugins/${encodeURIComponent(id)}/disable`, { method: "POST" })),
  reload: (id: string) => contributionMutation(request(`/plugins/${encodeURIComponent(id)}/reload`, { method: "POST" })),
  uninstall: (id: string, deleteAppData = false, retainAppData = false) => contributionMutation(request(`/plugins/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ deleteAppData, retainAppData }) })),
  execute: (pluginId: string, actionId: string, input: Record<string, unknown>) => request<{ success: boolean; executionId: string; data: unknown }>(`/plugins/${encodeURIComponent(pluginId)}/actions/${encodeURIComponent(actionId)}/execute`, { method: "POST", body: JSON.stringify({ input }) }),
  executions: (id: string) => request<PluginExecution[]>(`/plugins/${encodeURIComponent(id)}/executions`),
  versions: (id: string) => request<PluginVersion[]>(`/plugins/${encodeURIComponent(id)}/versions`),
  rollback: (id: string, version?: string) => contributionMutation(request(`/plugins/${encodeURIComponent(id)}/rollback`, { method: "POST", body: JSON.stringify({ version }) })),
  connections: (id: string) => request<PluginConnection[]>(`/plugins/${encodeURIComponent(id)}/connections`),
  setConnection: (id: string, name: string, value: string) => request(`/plugins/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ value }) }),
  removeConnection: (id: string, name: string) => request(`/plugins/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}`, { method: "DELETE" }),
  registrySources: () => request<RegistrySource[]>("/plugins/ecosystem/sources"),
  setRegistrySource: (source: Pick<RegistrySource, "id" | "name" | "indexUrl" | "registryKeyId" | "registryPublicKey"> & { enabled?: boolean }) => request<RegistrySource[]>("/plugins/ecosystem/sources", { method: "PUT", body: JSON.stringify(source) }),
  registryCatalog: async (source = "official-v2") => {
    const index = await request<{ extensions: Array<Omit<RegistryPlugin, "latestVersion"> & { versions: Array<{ version: string; runtime?: InstalledPlugin["runtime"] }> }> }>(`/plugins/ecosystem/catalog?source=${encodeURIComponent(source)}`);
    return index.extensions.map((extension) => {
      const latest = [...extension.versions].sort((left, right) => right.version.localeCompare(left.version, undefined, { numeric: true }))[0];
      return { ...extension, latestVersion: latest?.version || "", runtime: latest?.runtime };
    });
  },
  registryIndex: (source: string, signal?: AbortSignal) => request<RegistryIndexDocument>(`/plugins/ecosystem/catalog?source=${encodeURIComponent(source)}`, { signal }),
  installFromRegistry: (sourceId: string, pluginId: string, version?: string, confirmed?: boolean) => contributionMutation(request<{ success: true; plugin: InstalledPlugin }>("/plugins/ecosystem/install", { method: "POST", body: JSON.stringify({ sourceId, pluginId, version, confirmed }) })),
  getRuntimePolicy: () => request<{ allowNodeRuntime: boolean }>("/plugins/policy"),
  setRuntimePolicy: (allowNodeRuntime: boolean) => contributionMutation(request<{ allowNodeRuntime: boolean }>("/plugins/policy", { method: "PUT", body: JSON.stringify({ allowNodeRuntime }) })),
  getDeveloperMode: () => request<{ enabled: boolean; available: boolean }>("/plugins/developer-mode"),
  setDeveloperMode: (enabled: boolean) => request<{ enabled: boolean }>("/plugins/developer-mode", { method: "PUT", body: JSON.stringify({ enabled }) }),
  frontendManifest: () => request<FrontendPluginManifestItem[]>("/plugins/frontend-manifest"),
  scanDevelopment: () => contributionMutation(request<PluginDevScanResult>("/plugins/dev/scan", { method: "POST" })),
  loadDevelopment: (directory: string, confirmNodeRuntime = false) => contributionMutation(request("/plugins/dev/load", { method: "POST", body: JSON.stringify({ directory, confirmNodeRuntime }) })),
  checkUpdates: (source = "official-v2") => request<PluginUpdate[]>(`/plugins/ecosystem/updates?source=${encodeURIComponent(source)}`),
  applyUpdate: (sourceId: string, pluginId: string, version: string, confirmed = false) => contributionMutation(request("/plugins/ecosystem/update", { method: "POST", body: JSON.stringify({ sourceId, pluginId, version, confirmed }) })),
  setUpdatePolicy: (id: string, policy: "manual" | "notify" | "automatic", pinnedVersion?: string | null) => request(`/plugins/${encodeURIComponent(id)}/update-policy`, { method: "PUT", body: JSON.stringify({ policy, pinnedVersion }) }),
  settings: (id: string) => request<Record<string, unknown>>(`/plugins/${encodeURIComponent(id)}/settings`),
  inboundWebhooks: (id: string) => request<Array<{ hookId: string }>>(`/plugins/${encodeURIComponent(id)}/inbound-webhooks`),
  createInboundWebhook: (id: string, hookId: string) => request<{ path: string }>(`/plugins/${encodeURIComponent(id)}/inbound-webhooks/${encodeURIComponent(hookId)}`, { method: "POST" }),
  removeInboundWebhook: (id: string, hookId: string) => request(`/plugins/${encodeURIComponent(id)}/inbound-webhooks/${encodeURIComponent(hookId)}`, { method: "DELETE" }),
  setSettings: (id: string, values: Record<string, unknown>) => request<Record<string, unknown>>(`/plugins/${encodeURIComponent(id)}/settings`, { method: "PUT", body: JSON.stringify(values) }),
  installAutomationTemplate: (id: string, templateId: string) => request(`/plugins/${encodeURIComponent(id)}/automation-templates/${encodeURIComponent(templateId)}/install`, { method: "POST" }),
  createNoteFromTemplate: (id: string, templateId: string, input: { workspaceId?: string | null; parentId?: string | null; values?: Record<string, unknown> }) => request<{ success: true; noteId: string; node: { id: string } }>("/plugins/" + encodeURIComponent(id) + "/note-templates/" + encodeURIComponent(templateId) + "/create", { method: "POST", body: JSON.stringify(input) }),
};

export interface WechatInboxItem {
  id: string; url: string; status: string; createdAt: string;
  note: { id: string; title: string } | null; error: string | null;
  accountId?: string | null;
  accountName?: string | null;
  source?: "link" | "browser";
}
export interface WechatCaptureStatus {
  pluginReady: boolean; clipboardPrompt: boolean; clipboardAvailable?: boolean; items: WechatInboxItem[];
}
export const wechatCaptureApi = {
  status: () => request<WechatCaptureStatus>("/wechat-capture"),
  preferences: (clipboardPrompt: boolean) => contributionMutation(request<{ clipboardPrompt: boolean }>("/wechat-capture/preferences", { method: "PUT", body: JSON.stringify({ clipboardPrompt }) })),
  collect: (text: string) => request<{ accepted: number; duplicates: number }>("/wechat-capture/collect", { method: "POST", body: JSON.stringify({ text }) }),
  clip: (article: { url: string; title: string; html: string }) => request<{ duplicate: boolean; note: { id: string; title: string } }>("/wechat-capture/clip", { method: "POST", body: JSON.stringify(article) }),
  retry: (id: string) => request(`/wechat-capture/items/${encodeURIComponent(id)}/retry`, { method: "POST" }),
};

export interface PluginDashboardWidget {
  id: string; title: string; type: "shortcut" | "statistic" | "status" | "list" | "app";
  pageId: string; defaultSize: "small" | "medium" | "large"; pluginId: string; runtimeId: string;
  page: PluginAppPage; preview: { total: number; done?: number; open?: number; items: Array<{ id: string; title: string }> } | null; error?: string;
}
export interface PluginDataSnapshot { format: 1; pluginId: string; digest: string; entries: Array<{ key: string; value: unknown }> }
