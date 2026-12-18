import { version } from "../../package.json";

export const PLUGIN_API_VERSION = 2;
export const NOWEN_VERSION = version;
export const EXTENSION_V21_TARGET_NOWEN_VERSION = "1.6.0";

export interface ExtensionPlatformFeatureFlags {
  extensionsV21: boolean;
  pluginStudio: boolean;
  uiExtensions: boolean;
  uiLayoutEditor: boolean;
  sandboxedPluginUi: boolean;
  fileProcessingExtensions: boolean;
  experimentalDocumentTypes: boolean;
  /** Editor actions (contribution contract v5); fail-closed, independent of the V2.1 declarative gate. */
  editorActions: boolean;
  /** Open extension platform (API V4): no install approval, relaxed V2/V3 quotas, in-process plugins. */
  openMode: boolean;
}

export const PLUGIN_PERMISSIONS = [
  "notes:read", "notes:write",
  "notebooks:read", "notebooks:write",
  "tags:read", "tags:write",
  "tasks:read", "tasks:write",
  "attachments:read", "attachments:write",
  "diary:read", "diary:write",
  "mindmaps:read", "mindmaps:write",
  "plugin-storage:read", "plugin-storage:write",
  "external:fetch", "secrets:use",
  "capture:write",
  "ai:invoke", "editor:write",
] as const;

export type PluginPermission = typeof PLUGIN_PERMISSIONS[number];
export type PluginStatus = "quarantined" | "disabled" | "enabled" | "error" | "incompatible";
export type PluginSource = "package" | "official" | "registry" | "dev" | "restore";
export type PluginTrustLevel = "official" | "verified" | "community" | "developer";
export type PluginLifecycleState =
  | "installed"
  | "preflight"
  | "probation"
  | "stable"
  | "rollback_pending"
  | "rolling_back"
  | "disabled";
export type PluginUpdateStage =
  | "downloaded"
  | "verified"
  | "staged"
  | "preflight"
  | "switching"
  | "probation"
  | "rollback_pending"
  | "rolling_back"
  | "stable"
  | "failed"
  | "rolled_back";

export interface RegistryMetadataState {
  sourceId: string;
  highestSeenSequence: number;
  documentDigest: string;
  generatedAt: string;
  expiresAt: string;
  verifiedAt: string;
  signerKeyId: string;
  documentJson: string;
}

export interface PluginConnectionManifest {
  id: string;
  name: string;
  type: "bearer" | "api-key-header" | "basic";
  headerName?: string;
  description?: string;
}

export interface PluginActionInputField {
  type: "string" | "number" | "boolean" | "object" | "array";
  required?: boolean;
  description?: string;
  enum?: Array<string | number | boolean>;
  default?: unknown;
}

export interface PluginActionManifest {
  id: string;
  name: string;
  description?: string;
  execution?: "interactive" | "background";
  idempotent?: boolean;
  retryable?: boolean;
  input?: Record<string, PluginActionInputField>;
}

export interface PluginManifestV1 {
  id: string;
  name: string;
  description: string;
  version: string;
  apiVersion: 1;
  engines: { nowen: string };
  runtime: "node-action";
  main: string;
  author?: { name: string; url?: string };
  category?: string;
  keywords?: string[];
  repository?: string;
  homepage?: string;
  license?: string;
  icon?: string;
  screenshots?: string[];
  connections?: PluginConnectionManifest[];
  output?: Record<string, unknown>;
  permissions: PluginPermission[];
  permissionConfig?: {
    externalFetchHosts?: string[];
    allowLocalHttp?: boolean;
    allowAnyHost?: boolean;
  };
  actions: PluginActionManifest[];
  events?: string[];
  eventHandlers?: Array<{ event: string; action: string }>;
}

export interface PluginCommandContribution { id: string; title: string; action: string; category?: string }
export interface PluginMenuContribution { location: "commandPalette" | "note.contextMenu" | "notebook.contextMenu" | "editor.toolbar.actions" | "attachment.contextMenu" | "task.contextMenu" | "settings.plugin" | "automation.template"; command: string }
export interface PluginSettingContribution { key: string; title: string; type: "string" | "number" | "boolean" | "select"; description?: string; options?: Array<string | number>; default?: string | number | boolean; secret?: boolean }
export interface PluginAutomationTemplateContribution { id: string; title: string; file: string; description?: string }
export interface PluginNoteThemeTokens {
  surface?: string;
  text?: string;
  heading?: string;
  muted?: string;
  border?: string;
  accent?: string;
  accentHover?: string;
  inlineCodeBackground?: string;
  inlineCodeText?: string;
  preBackground?: string;
  preText?: string;
  quoteBorder?: string;
  quoteText?: string;
  softBackground?: string;
  tableStripe?: string;
  markBackground?: string;
  selection?: string;
  contentMaxWidth?: string;
  lineHeight?: string;
}
export interface PluginNoteThemeContribution {
  id: string;
  name: string;
  description?: string;
  base?: "nowen.default";
  modes: { light: PluginNoteThemeTokens; dark?: PluginNoteThemeTokens };
}
export interface PluginStaticInputField {
  id: string;
  label?: string;
  type: "string" | "number" | "boolean";
  required?: boolean;
  default?: string | number | boolean;
}
export interface PluginNoteTemplateContribution {
  id: string;
  name: string;
  description?: string;
  contentFormat: "markdown" | "tiptap-json";
  body: string;
  variables?: PluginStaticInputField[];
  suggestedTags?: string[];
  documentTypes?: Array<"note" | "markdown">;
}
export interface PluginPromptPackContribution {
  id: string;
  name: string;
  description?: string;
  prompt: string;
  inputs?: PluginStaticInputField[];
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

export type PluginEditorActionPlacement = "editor.slash" | "editor.selection" | "editor.toolbar.actions";
export type PluginEditorKind = "tiptap" | "markdown";
export type PluginEditorSelectionMode = "none" | "text" | "optional-text";
export type PluginEditorResultMode = "none" | "insert" | "replace-selection" | "open-preview";
/** Runs a declared command (sandboxed code) or prompt (host AI); the host only passes the selection as text. */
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
  selectionMode: PluginEditorSelectionMode;
  resultMode: PluginEditorResultMode;
  requiresConfirmation?: boolean;
  uiPlatform?: Array<"web" | "desktop" | "android" | "ios">;
}

export interface PluginImageUploadHandlerContribution {
  id: string;
  label: string;
  description?: string;
  action: string;
  acceptMimeTypes?: string[];
  maxFileBytes?: number;
}

export interface PluginContributionManifest {
  inboundWebhooks?: PluginInboundWebhookContribution[];
  commands?: PluginCommandContribution[];
  menus?: PluginMenuContribution[];
  settings?: PluginSettingContribution[];
  automationTemplates?: PluginAutomationTemplateContribution[];
  noteThemes?: PluginNoteThemeContribution[];
  noteTemplates?: PluginNoteTemplateContribution[];
  promptPacks?: PluginPromptPackContribution[];
  uiComponents?: PluginUiActionContribution[];
  editorActions?: PluginEditorActionContribution[];
  imageUploadHandlers?: PluginImageUploadHandlerContribution[];
}

export interface PluginInboundWebhookContribution {
  id: string;
  path: string;
  action: string;
  methods: Array<"GET" | "POST">;
  maxBodyBytes: number;
  backgroundAction?: string;
}

export interface PluginDeclarativeContributionManifest {
  settings?: PluginSettingContribution[];
  automationTemplates?: PluginAutomationTemplateContribution[];
  noteThemes?: PluginNoteThemeContribution[];
  noteTemplates?: PluginNoteTemplateContribution[];
  promptPacks?: PluginPromptPackContribution[];
  uiComponents?: PluginUiActionContribution[];
}

interface PluginManifestV2Base {
  id: string;
  name: string;
  description: string;
  version: string;
  apiVersion: 2;
  publisher: string;
  engines: { nowen: string };
  categories: string[];
  keywords?: string[];
  repository: string;
  homepage?: string;
  license: string;
  icon?: string;
  screenshots?: string[];
  platforms?: Array<"server" | "desktop-full">;
  runtimePlatform?: Array<"server" | "desktop-full">;
  uiPlatform?: Array<"web" | "desktop" | "android" | "ios">;
  output?: Record<string, unknown>;
  permissions: PluginPermission[];
  permissionConfig?: { externalFetchHosts?: string[]; allowLocalHttp?: boolean; allowAnyHost?: boolean };
  extensionDependencies?: Record<string, string>;
}

export interface PluginManifestV2Executable extends PluginManifestV2Base {
  runtime: "sandbox-js" | "node-action";
  main: string;
  connections?: PluginConnectionManifest[];
  actions: PluginActionManifest[];
  events?: string[];
  eventHandlers?: Array<{ event: string; action: string }>;
  contributes?: PluginContributionManifest;
}

export interface PluginManifestV2Declarative extends PluginManifestV2Base {
  runtime: "declarative";
  contributes: PluginDeclarativeContributionManifest;
  permissions: [];
  main?: never;
  connections?: never;
  actions?: never;
  events?: never;
  eventHandlers?: never;
}

export type PluginManifestV2 = PluginManifestV2Executable | PluginManifestV2Declarative;
export interface PluginManifestV3 {
  id: string;
  name: string;
  description: string;
  version: string;
  apiVersion: 3;
  publisher: string;
  engines: { nowen: string };
  runtime: "declarative";
  categories: string[];
  repository: string;
  license: string;
  keywords?: string[];
  homepage?: string;
  icon?: string;
  screenshots?: string[];
  permissions: PluginPermission[];
  permissionConfig?: never;
  main?: never;
  connections?: never;
  actions?: never;
  contributes: {
    appPages: Array<{
      id: string;
      title: string;
      entry: string;
      platforms: Array<"web" | "desktop" | "android" | "ios">;
      requiredPermissions: PluginPermission[];
    }>;
    uiAssets: Record<string, string>;
    widgets?: import("./dashboardV3.js").PluginWidgetV3[];
    inspectors?: import("./inspectorV3.js").PluginInspectorV3[];
  };
}

/** API V4 runs inside the Nowen process and page with full trust; it only loads while open mode is on. */
export interface PluginManifestV4 {
  id: string;
  name: string;
  description: string;
  version: string;
  apiVersion: 4;
  runtime: "unrestricted";
  publisher?: string;
  engines?: { nowen?: string };
  categories?: string[];
  keywords?: string[];
  icon?: string;
  /** Informational: in-process code is not sandboxed. Omitted or ["*"] both mean "everything". */
  permissions?: PluginPermission[] | ["*"];
  entries: {
    /** Resident backend entry (ESM), e.g. "server/index.mjs". */
    server?: string;
    /** Native frontend entry (ESM), e.g. "frontend/index.js". */
    frontend?: string;
    styles?: string[];
    /** Static files served from /api/ext-assets/:pluginId/*; defaults to "assets". */
    assetsDir?: string;
  };
  contributes?: Partial<PluginContributionManifest> & {
    appPages?: Array<{
      id: string;
      title: string;
      entry: string;
      platforms?: Array<"web" | "desktop" | "android" | "ios">;
    }>;
    widgets?: import("./dashboardV3.js").PluginWidgetV3[];
  };
}

// V3 apps have no Node/QuickJS entry; UI scripts are isolated browser assets.
export type PluginManifest = PluginManifestV1 | PluginManifestV2 | PluginManifestV3 | PluginManifestV4;

export function isDeclarativePluginManifest(manifest: PluginManifest): manifest is PluginManifestV2Declarative | PluginManifestV3 {
  return manifest.runtime === "declarative";
}

export function pluginManifestMain(manifest: PluginManifest): string {
  if (manifest.apiVersion === 4) return manifest.entries.server || "";
  return isDeclarativePluginManifest(manifest) ? "" : manifest.main;
}

export function pluginManifestActions(manifest: PluginManifest): PluginActionManifest[] {
  return manifest.apiVersion === 4 || isDeclarativePluginManifest(manifest) ? [] : manifest.actions;
}

/** Files a V4 manifest names directly; a package or development directory must contain all of them. */
export function manifestFilesV4(manifest: PluginManifestV4): string[] {
  const { server, frontend, styles = [] } = manifest.entries;
  return [...new Set([
    manifest.icon, server, frontend, ...styles,
    ...(manifest.contributes?.appPages || []).map((page) => page.entry),
    ...(manifest.contributes?.automationTemplates || []).map((template) => template.file),
  ].filter((file): file is string => Boolean(file)))];
}

/** Permissions that get an approval row. V4's "everything" has nothing to approve one by one. */
export function pluginManifestPermissions(manifest: PluginManifest): PluginPermission[] {
  return (manifest.permissions || []).filter((permission): permission is PluginPermission => permission !== "*");
}

export function pluginManifestPublisher(manifest: PluginManifest): string | null {
  return manifest.apiVersion === 1 ? null : manifest.publisher || null;
}

export function pluginManifestConnections(manifest: PluginManifest): PluginConnectionManifest[] {
  return manifest.apiVersion === 4 ? [] : manifest.connections || [];
}

/** These run a V1/V2 Action or a V3 page. V4 has neither, so it may declare them but Nowen does not offer them. */
export const CONTRIBUTIONS_NOT_IN_V4 = ["inboundWebhooks", "commands", "menus", "editorActions", "imageUploadHandlers", "widgets"] as const;

export interface PluginRegistryRecord {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  runtime: string;
  main: string;
  source: PluginSource;
  trustLevel: PluginTrustLevel;
  status: PluginStatus;
  checksum: string;
  manifestJson: string;
  installedPath: string;
  installedBy: string | null;
  installedAt: string;
  updatedAt: string;
  lastError: string | null;
  previousVersion: string | null;
  publisher?: string | null;
  signatureState?: string;
  advisoryState?: string;
  updatePolicy?: string;
  pinnedVersion?: string | null;
  probationVersion?: string | null;
  probationRemaining?: number;
  autoRollbackReason?: string | null;
  lifecycleState: PluginLifecycleState;
  previousStableVersion: string | null;
  activeOperationId: string | null;
  stateUpdatedAt: string;
  nodeRuntimeConfirmedAt: string | null;
  nodeRuntimeConfirmedBy: string | null;
}

export interface PluginVersionRecord {
  pluginId: string;
  version: string;
  manifestJson: string;
  checksum: string;
  installedPath: string;
  source: PluginSource;
  trustLevel: PluginTrustLevel;
  status: string;
  installedAt: string;
  verifiedAt: string | null;
  publisherKeyId?: string | null;
  signature?: string | null;
  signatureState?: string;
  artifactUrl?: string | null;
}

export interface PluginExecutionContext {
  executionId: string;
  pluginId: string;
  actionId: string;
  userId: string;
  workspaceId: string | null;
  source?: "user" | "plugin" | "workflow" | "sync" | "system";
  sourceId?: string;
  correlationId?: string;
  causationId?: string;
  depth?: number;
  idempotencyKey?: string;
}

export interface PluginExecutionResult {
  success: boolean;
  data?: unknown;
  text?: string;
  error?: string;
}

export interface HostCall {
  method: string;
  args: unknown;
}

export interface PluginProgress {
  current?: number;
  total?: number;
  message?: string;
}
