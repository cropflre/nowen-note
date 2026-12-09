import path from "node:path";
import { z } from "zod";
import { getExtensionPlatformFeatureFlags, isExtensionV21Enabled, isPluginOpenMode } from "./featureFlags.js";
import { isV2SupportedPluginPermission } from "./hostApiContract.js";
import { NOWEN_VERSION, PLUGIN_PERMISSIONS, type PluginActionManifest, type PluginManifest, type PluginManifestV1, type PluginManifestV2 } from "./types.js";
import { widgetV3Schema } from "./dashboardV3.js";
import { getApplicationV3FeatureFlags, parseAppPageDeclarationsV3, validateUiAssetPathV3, validatePackagedImageV3, APPLICATION_V3_TARGET_NOWEN } from "./applicationV3.js";
import { inspectorV3Schema, INSPECTOR_PERMISSIONS } from "./inspectorV3.js";
import { EXTENSION_CAPABILITY_CATALOG } from "./capabilityCatalog.generated.js";

const inputFieldSchema = z.object({
  type: z.enum(["string", "number", "boolean", "object", "array"]),
  required: z.boolean().optional(),
  description: z.string().max(500).optional(),
  enum: z.array(z.union([z.string(), z.number(), z.boolean()])).max(100).optional(),
  default: z.unknown().optional(),
}).strict();

const actionSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  execution: z.enum(["interactive", "background"]).default("interactive"),
  idempotent: z.boolean().optional(),
  retryable: z.boolean().optional(),
  input: z.record(inputFieldSchema).default({}),
}).strict();

const connectionSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  name: z.string().min(1).max(100),
  type: z.enum(["bearer", "api-key-header", "basic"]),
  headerName: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
}).strict();

export const pluginManifestV1Schema = z.object({
  id: z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/).max(150),
  name: z.string().min(1).max(100),
  description: z.string().max(1000).default(""),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  apiVersion: z.literal(1),
  engines: z.object({ nowen: z.string().min(1).max(100) }).strict(),
  runtime: z.literal("node-action"),
  main: z.string().min(1).max(300),
  author: z.object({ name: z.string().min(1).max(100), url: z.string().url().optional() }).strict().optional(),
  category: z.string().min(1).max(50).optional(),
  keywords: z.array(z.string().min(1).max(50)).max(20).optional(),
  repository: z.string().url().optional(),
  homepage: z.string().url().optional(),
  license: z.string().min(1).max(100).optional(),
  icon: z.string().min(1).max(300).optional(),
  screenshots: z.array(z.string().min(1).max(300)).max(10).optional(),
  connections: z.array(connectionSchema).max(20).optional(),
  output: z.record(z.unknown()).optional(),
  permissions: z.array(z.enum(PLUGIN_PERMISSIONS)).max(32).default([]),
  permissionConfig: z.object({
    externalFetchHosts: z.array(z.string().min(1).max(253)).max(50).optional(),
    allowLocalHttp: z.boolean().optional(),
    allowAnyHost: z.boolean().optional(),
  }).strict().optional(),
  actions: z.array(actionSchema).min(1).max(50),
  events: z.array(z.string().min(1).max(100)).max(50).optional(),
  eventHandlers: z.array(z.object({ event: z.string().min(1).max(100), action: z.string().min(1).max(64) }).strict()).max(50).optional(),
}).strict().superRefine((manifest, ctx) => {
  if (new Set(manifest.actions.map((action) => action.id)).size !== manifest.actions.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["actions"], message: "Action id 不能重复" });
  if (manifest.connections && new Set(manifest.connections.map((connection) => connection.id)).size !== manifest.connections.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["connections"], message: "Connection id 不能重复" });
  if (manifest.connections?.length && !manifest.permissions.includes("secrets:use")) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissions"], message: "声明 connections 必须请求 secrets:use" });
  for (const connection of manifest.connections || []) {
    if (connection.type === "api-key-header" && connection.headerName && /^(authorization|cookie|proxy-authorization)$/i.test(connection.headerName)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["connections", connection.id, "headerName"], message: "API Key Header 名称不安全" });
  }
  const normalized = manifest.main.replace(/\\/g, "/");
  if (path.posix.isAbsolute(normalized) || normalized.split("/").includes("..")) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["main"], message: "main 必须位于插件目录内" });
});

const commandSchema = z.object({ id: z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/), title: z.string().min(1).max(100), action: z.string().min(1).max(64), category: z.string().max(50).optional() }).strict();
const menuSchema = z.object({
  location: z.enum(["commandPalette", "note.contextMenu", "notebook.contextMenu", "editor.toolbar.actions", "attachment.contextMenu", "task.contextMenu", "settings.plugin", "automation.template"]),
  command: z.string().min(1).max(150),
}).strict();
const settingSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/), title: z.string().min(1).max(100),
  type: z.enum(["string", "number", "boolean", "select"]), description: z.string().max(500).optional(),
  options: z.array(z.union([z.string(), z.number()])).max(100).optional(), default: z.union([z.string(), z.number(), z.boolean()]).optional(), secret: z.boolean().optional(),
}).strict();
const automationTemplateSchema = z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), title: z.string().min(1).max(100), file: z.string().min(1).max(300), description: z.string().max(500).optional() }).strict();
const noteThemeColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/, "Note Theme 颜色必须是 #RRGGBB 或 #RRGGBBAA");
const noteThemeWidthSchema = z.string().regex(/^\d{3,4}px$/, "contentMaxWidth 必须是 px 长度").refine((value) => {
  const width = Number.parseInt(value, 10);
  return width >= 480 && width <= 1200;
}, "contentMaxWidth 必须介于 480px 与 1200px");
const noteThemeLineHeightSchema = z.string().regex(/^\d(?:\.\d{1,2})?$/, "lineHeight 必须是无单位数值").refine((value) => {
  const lineHeight = Number(value);
  return lineHeight >= 1.2 && lineHeight <= 2.2;
}, "lineHeight 必须介于 1.2 与 2.2");
const noteThemeTokensSchema = z.object({
  surface: noteThemeColorSchema.optional(), text: noteThemeColorSchema.optional(), heading: noteThemeColorSchema.optional(),
  muted: noteThemeColorSchema.optional(), border: noteThemeColorSchema.optional(), accent: noteThemeColorSchema.optional(),
  accentHover: noteThemeColorSchema.optional(), inlineCodeBackground: noteThemeColorSchema.optional(),
  inlineCodeText: noteThemeColorSchema.optional(), preBackground: noteThemeColorSchema.optional(), preText: noteThemeColorSchema.optional(),
  quoteBorder: noteThemeColorSchema.optional(), quoteText: noteThemeColorSchema.optional(), softBackground: noteThemeColorSchema.optional(),
  tableStripe: noteThemeColorSchema.optional(), markBackground: noteThemeColorSchema.optional(), selection: noteThemeColorSchema.optional(),
  contentMaxWidth: noteThemeWidthSchema.optional(), lineHeight: noteThemeLineHeightSchema.optional(),
}).strict().superRefine((tokens, ctx) => {
  if (Object.keys(tokens).length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Note Theme token 不能为空" });
});
const noteThemeSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), name: z.string().min(1).max(100),
  description: z.string().max(500).optional(), base: z.literal("nowen.default").default("nowen.default"),
  modes: z.object({ light: noteThemeTokensSchema, dark: noteThemeTokensSchema.optional() }).strict(),
}).strict();

const staticInputFieldSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  label: z.string().min(1).max(100).optional(),
  type: z.enum(["string", "number", "boolean"]),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
}).strict().superRefine((field, ctx) => {
  if (field.default !== undefined && typeof field.default !== field.type) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["default"], message: "变量默认值类型与 type 不一致" });
  }
});
const unsafeStaticContent = /(?:<\s*(?:script|iframe|object)\b|javascript\s*:|data\s*:\s*text\/html)/i;
const noteTemplateSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  contentFormat: z.enum(["markdown", "tiptap-json"]),
  body: z.string().min(1),
  variables: z.array(staticInputFieldSchema).max(50).optional(),
  suggestedTags: z.array(z.string().min(1).max(64)).max(20).optional(),
  documentTypes: z.array(z.enum(["note", "markdown"])).min(1).max(2).optional(),
}).strict().superRefine((template, ctx) => {
  if (Buffer.byteLength(template.body, "utf8") > 262144) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body"], message: "Note Template body 不能超过 256KiB" });
  if (unsafeStaticContent.test(template.body)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body"], message: "Note Template 包含不安全内容" });
  if (template.contentFormat === "tiptap-json") {
    try { JSON.parse(template.body); } catch { ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body"], message: "tiptap-json 模板必须是合法 JSON" }); }
  }
  const ids = (template.variables || []).map((item) => item.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["variables"], message: "模板变量 id 不能重复" });
});
const promptPackSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  prompt: z.string().min(1),
  inputs: z.array(staticInputFieldSchema).max(50).optional(),
  context: z.array(z.enum(["title", "note", "selection", "tags"])).max(4).optional(),
  outputMode: z.enum(["text", "markdown", "replace-selection", "append"]).default("markdown"),
  uiPlatform: z.array(z.enum(["web", "desktop", "android", "ios"])).max(4).optional(),
}).strict().superRefine((prompt, ctx) => {
  if (Buffer.byteLength(prompt.prompt, "utf8") > 65536) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["prompt"], message: "Prompt 不能超过 64KiB" });
  if (unsafeStaticContent.test(prompt.prompt)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["prompt"], message: "Prompt 包含不安全内容" });
  const ids = (prompt.inputs || []).map((item) => item.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["inputs"], message: "Prompt input id 不能重复" });
});

const uiSlotSchema = z.enum(["floating-layer"]);
const uiComponentSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  kind: z.literal("action"),
  label: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  icon: z.enum(["home", "star", "files", "diary", "tasks", "mindmap", "ai", "shares", "settings"]),
  allowedSlots: z.array(uiSlotSchema).min(1).max(1),
  defaultPlacement: z.object({ slot: uiSlotSchema, order: z.number().int().min(0).max(999).optional() }).strict().optional(),
  action: z.object({
    type: z.literal("navigation.open"),
    target: z.enum(["all", "favorites", "files", "diary", "tasks", "mindmaps", "ai-chat", "shares", "settings"]),
  }).strict(),
  uiPlatform: z.array(z.enum(["web", "desktop", "android", "ios"])).min(1).max(4).optional(),
}).strict().superRefine((component, ctx) => {
  if (new Set(component.allowedSlots).size !== component.allowedSlots.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["allowedSlots"], message: "UI Slot 不能重复" });
  }
  if (component.defaultPlacement && !component.allowedSlots.includes(component.defaultPlacement.slot)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["defaultPlacement", "slot"], message: "默认位置必须位于 allowedSlots 中" });
  }
});

/** Editor actions (contribution contract v5): enums and limits come from the generated contract. */
export const EDITOR_ACTION_LIMITS = EXTENSION_CAPABILITY_CATALOG.contributions.editorAction;
const editorActionSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  command: z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/).max(150).optional(),
  prompt: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional(),
  label: z.string().min(1).max(60),
  description: z.string().max(200).optional(),
  icon: z.enum(EDITOR_ACTION_LIMITS.icons).optional(),
  keywords: z.array(z.string().min(1).max(30)).max(10).optional(),
  placements: z.array(z.enum(EDITOR_ACTION_LIMITS.placements)).min(1).max(EDITOR_ACTION_LIMITS.placements.length),
  appliesTo: z.array(z.enum(EDITOR_ACTION_LIMITS.editors)).min(1).max(EDITOR_ACTION_LIMITS.editors.length),
  selectionMode: z.enum(EDITOR_ACTION_LIMITS.selectionModes),
  resultMode: z.enum(EDITOR_ACTION_LIMITS.resultModes),
  requiresConfirmation: z.boolean().optional(),
  uiPlatform: z.array(z.enum(["web", "desktop", "android", "ios"])).min(1).max(4).optional(),
}).strict().superRefine((action, ctx) => {
  const issue = (path: Array<string | number>, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  if (Boolean(action.command) === Boolean(action.prompt)) issue([], "Editor Action 必须且只能引用一个 command 或 prompt");
  if (new Set(action.placements).size !== action.placements.length) issue(["placements"], "Editor Action placements 不能重复");
  if (new Set(action.appliesTo).size !== action.appliesTo.length) issue(["appliesTo"], "Editor Action appliesTo 不能重复");
  if (action.placements.includes("editor.slash") && action.selectionMode === "text") issue(["placements"], "斜杠菜单没有选区，selectionMode 不能为 text");
  if (action.placements.includes("editor.selection") && action.selectionMode === "none") issue(["placements"], "选区菜单中的动作必须读取选区");
  if (action.resultMode === "replace-selection" && action.selectionMode !== "text") issue(["resultMode"], "replace-selection 需要 selectionMode 为 text");
  if (action.prompt && (action.selectionMode !== "text" || action.resultMode === "none")) issue(["prompt"], "Prompt 动作需要选区文本并返回结果");
});

const v2BaseShape = {
  id: z.string().regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/).max(150),
  name: z.string().min(1).max(100), description: z.string().max(1000).default(""),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/), apiVersion: z.literal(2),
  publisher: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/), engines: z.object({ nowen: z.string().min(1).max(100) }).strict(),
  categories: z.array(z.string().min(1).max(50)).min(1).max(10), keywords: z.array(z.string().min(1).max(50)).max(20).optional(),
  repository: z.string().url(), homepage: z.string().url().optional(), license: z.string().min(1).max(100),
  icon: z.string().min(1).max(300).optional(), screenshots: z.array(z.string().min(1).max(300)).max(10).optional(),
  platforms: z.array(z.enum(["server", "desktop-full"])).min(1).max(2).optional(),
  runtimePlatform: z.array(z.enum(["server", "desktop-full"])).min(1).max(2).optional(),
  uiPlatform: z.array(z.enum(["web", "desktop", "android", "ios"])).max(4).optional(),
  output: z.record(z.unknown()).optional(),
  permissionConfig: z.object({
    externalFetchHosts: z.array(z.string().min(1).max(253)).max(50).optional(),
    allowLocalHttp: z.boolean().optional(),
    allowAnyHost: z.boolean().optional(),
  }).strict().optional(),
  extensionDependencies: z.record(z.string().min(1).max(100)).optional(),
};

const IMAGE_UPLOAD_HANDLER_MAX_BYTES = 50 * 1024 * 1024;
const IMAGE_UPLOAD_HANDLER_HOST_INPUTS = new Set([
  "uploadHandle",
  "filename",
  "mimeType",
  "size",
  "sha256",
  "noteId",
  "source",
  "settings",
]);
const imageUploadHandlerSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  label: z.string().min(1).max(80),
  description: z.string().max(300).optional(),
  action: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  acceptMimeTypes: z.array(z.string().regex(/^[a-z0-9][a-z0-9.+-]*\/(?:\*|[a-z0-9][a-z0-9.+-]*)$/i)).min(1).max(20).optional(),
  maxFileBytes: z.number().int().min(1024).max(IMAGE_UPLOAD_HANDLER_MAX_BYTES).optional(),
}).strict();

const executableContributesSchema = z.object({
  inboundWebhooks: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
    path: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
    action: z.string().min(1).max(64),
    methods: z.array(z.enum(["GET", "POST"])).min(1).max(2),
    maxBodyBytes: z.number().int().min(1).max(262144),
    backgroundAction: z.string().min(1).max(64).optional(),
  }).strict()).max(10).optional(),
  commands: z.array(commandSchema).max(100).optional(), menus: z.array(menuSchema).max(100).optional(),
  settings: z.array(settingSchema).max(100).optional(), automationTemplates: z.array(automationTemplateSchema).max(50).optional(),
  noteThemes: z.array(noteThemeSchema).max(20).optional(),
  noteTemplates: z.array(noteTemplateSchema).max(100).optional(),
  promptPacks: z.array(promptPackSchema).max(100).optional(),
  uiComponents: z.array(uiComponentSchema).max(50).optional(),
  editorActions: z.array(editorActionSchema).max(EDITOR_ACTION_LIMITS.maxActionsPerPlugin).optional(),
  imageUploadHandlers: z.array(imageUploadHandlerSchema).max(10).optional(),
}).strict().optional();

const declarativeContributesSchema = z.object({
  settings: z.array(settingSchema).max(100).optional(),
  automationTemplates: z.array(automationTemplateSchema).max(50).optional(),
  noteThemes: z.array(noteThemeSchema).max(20).optional(),
  noteTemplates: z.array(noteTemplateSchema).max(100).optional(),
  promptPacks: z.array(promptPackSchema).max(100).optional(),
  uiComponents: z.array(uiComponentSchema).max(50).optional(),
}).strict().superRefine((contributes, ctx) => {
  if (!(contributes.settings?.length || contributes.automationTemplates?.length || contributes.noteThemes?.length || contributes.noteTemplates?.length || contributes.promptPacks?.length || contributes.uiComponents?.length)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "声明式插件必须至少提供一个静态 Contribution" });
  }
  if (contributes.settings?.some((setting) => setting.secret)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["settings"], message: "声明式插件不能声明 Secret Setting" });
  }
});

const executableV2Schema = z.object({
  ...v2BaseShape,
  runtime: z.enum(["sandbox-js", "node-action"]), main: z.string().min(1).max(300),
  connections: z.array(connectionSchema).max(20).optional(),
  permissions: z.array(z.enum(PLUGIN_PERMISSIONS)).max(32).default([]),
  actions: z.array(actionSchema).min(1).max(50), events: z.array(z.string().min(1).max(100)).max(50).optional(),
  eventHandlers: z.array(z.object({ event: z.string().min(1).max(100), action: z.string().min(1).max(64) }).strict()).max(50).optional(),
  contributes: executableContributesSchema,
}).strict();

const declarativeV2Schema = z.object({
  ...v2BaseShape,
  runtime: z.literal("declarative"),
  permissions: z.array(z.enum(PLUGIN_PERMISSIONS)).max(0).default([]),
  contributes: declarativeContributesSchema,
}).strict();

export const pluginManifestV2Schema = z.union([executableV2Schema, declarativeV2Schema]).superRefine((manifest, ctx) => {
  if (!manifest.id.startsWith(`${manifest.publisher}.`)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["id"], message: "插件 ID 必须位于 Publisher namespace" });
  const noteThemeIds = (manifest.contributes?.noteThemes || []).map((theme) => theme.id);
  if (new Set(noteThemeIds).size !== noteThemeIds.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "noteThemes"], message: "Note Theme id 不能重复" });
  const noteTemplateIds = (manifest.contributes?.noteTemplates || []).map((item) => item.id);
  if (new Set(noteTemplateIds).size !== noteTemplateIds.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "noteTemplates"], message: "Note Template id 不能重复" });
  const promptPackIds = (manifest.contributes?.promptPacks || []).map((item) => item.id);
  if (new Set(promptPackIds).size !== promptPackIds.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "promptPacks"], message: "Prompt Pack id 不能重复" });
  const uiComponentIds = (manifest.contributes?.uiComponents || []).map((item) => item.id);
  if (new Set(uiComponentIds).size !== uiComponentIds.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "uiComponents"], message: "UI Component id 不能重复" });
  for (const [index, permission] of manifest.permissions.entries()) {
    if (!isV2SupportedPluginPermission(permission)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissions", index], message: permission === "attachments:write" ? "Plugin API V2 不支持 attachments:write" : `Plugin API V2 不支持权限 ${permission}` });
  }
  if (manifest.runtime === "declarative") {
    if (manifest.permissionConfig) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissionConfig"], message: "声明式插件不能声明权限配置" });
    return;
  }
  if (new Set(manifest.actions.map((action) => action.id)).size !== manifest.actions.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["actions"], message: "Action id 不能重复" });
  const actionIds = new Set(manifest.actions.map((action) => action.id));
  const hooks = manifest.contributes?.inboundWebhooks || [];
  if (new Set(hooks.map((hook) => hook.id)).size !== hooks.length || new Set(hooks.map((hook) => hook.path)).size !== hooks.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "inboundWebhooks"], message: "Inbound Webhook id/path 不能重复" });
  for (const hook of hooks) {
    if (!actionIds.has(hook.action) || (hook.backgroundAction && !manifest.actions.some((action) => action.id === hook.backgroundAction && action.execution === "background"))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "inboundWebhooks"], message: "Inbound Webhook Action 不存在或后台 Action 未声明" });
    if (new Set(hook.methods).size !== hook.methods.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "inboundWebhooks"], message: "Inbound Webhook methods 不能重复" });
  }
  for (const command of manifest.contributes?.commands || []) if (!actionIds.has(command.action)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "commands"], message: `Command Action 不存在: ${command.action}` });
  const commandIds = new Set((manifest.contributes?.commands || []).map((command) => command.id));
  for (const menu of manifest.contributes?.menus || []) if (!commandIds.has(menu.command)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "menus"], message: `Menu Command 不存在: ${menu.command}` });
  const editorActions = manifest.contributes?.editorActions || [];
  if (new Set(editorActions.map((item) => item.id)).size !== editorActions.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "editorActions"], message: "Editor Action id 不能重复" });
  for (const [index, editorAction] of editorActions.entries()) {
    const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "editorActions", index], message });
    if (editorAction.command) {
      const command = (manifest.contributes?.commands || []).find((item) => item.id === editorAction.command);
      const action = command && manifest.actions.find((item) => item.id === command.action);
      if (!action) { issue(`Editor Action Command 不存在: ${editorAction.command}`); continue; }
      if (action.execution === "background") issue("Editor Action 不能引用后台 Action");
      const fields = Object.entries(action.input || {});
      // The host passes exactly { text } (or {} when no selection is read); nothing else can be required.
      if (editorAction.selectionMode !== "none" && action.input?.text?.type !== "string") issue("读取选区的 Editor Action 必须声明 string 类型的 text 输入");
      if (fields.some(([key, field]) => field.required && (key !== "text" || editorAction.selectionMode === "none"))) issue("Editor Action 引用的 Action 不能有 Host 无法提供的必填输入");
    } else if (editorAction.prompt) {
      const prompt = (manifest.contributes?.promptPacks || []).find((item) => item.id === editorAction.prompt);
      if (!prompt) { issue(`Editor Action Prompt 不存在: ${editorAction.prompt}`); continue; }
      if ((prompt.context || []).some((item) => item !== "selection")) issue("Editor Action Prompt 只能使用选区上下文");
      if ((prompt.inputs || []).some((field) => field.required && field.default === undefined)) issue("Editor Action Prompt 的输入必须有默认值");
    }
  }
  const imageUploadHandlers = manifest.contributes?.imageUploadHandlers || [];
  if (new Set(imageUploadHandlers.map((item) => item.id)).size !== imageUploadHandlers.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "imageUploadHandlers"], message: "Image Upload Handler id 不能重复" });
  }
  for (const [index, handler] of imageUploadHandlers.entries()) {
    const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "imageUploadHandlers", index], message });
    const action = manifest.actions.find((item) => item.id === handler.action);
    if (!action) { issue(`Image Upload Handler Action 不存在: ${handler.action}`); continue; }
    if (action.execution === "background") issue("Image Upload Handler 不能引用后台 Action");
    const fields = Object.entries(action.input || {});
    if (fields.some(([key, field]) => field.required && !IMAGE_UPLOAD_HANDLER_HOST_INPUTS.has(key))) {
      issue("Image Upload Handler 引用的 Action 不能有 Host 无法提供的必填输入");
    }
  }
  for (const handler of manifest.eventHandlers || []) if (!actionIds.has(handler.action)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["eventHandlers"], message: `Event Handler Action 不存在: ${handler.action}` });
  if (manifest.connections?.length && !manifest.permissions.includes("secrets:use")) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissions"], message: "声明 connections 必须请求 secrets:use" });
  const normalized = manifest.main.replace(/\\/g, "/");
  if (path.posix.isAbsolute(normalized) || normalized.split("/").includes("..")) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["main"], message: "main 必须位于插件目录内" });
  if (manifest.runtime === "sandbox-js" && !normalized.endsWith(".js")) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["main"], message: "sandbox-js 入口必须是 .js IIFE bundle" });
});

export const pluginManifestV3Schema = z.object({
  id: v2BaseShape.id,
  name: v2BaseShape.name,
  description: v2BaseShape.description,
  version: v2BaseShape.version,
  apiVersion: z.literal(3),
  publisher: v2BaseShape.publisher,
  engines: v2BaseShape.engines,
  categories: v2BaseShape.categories,
  keywords: v2BaseShape.keywords,
  repository: v2BaseShape.repository,
  homepage: v2BaseShape.homepage,
  license: v2BaseShape.license,
  icon: v2BaseShape.icon,
  screenshots: v2BaseShape.screenshots,
  runtime: z.literal("declarative"),
  permissions: z.array(z.enum(PLUGIN_PERMISSIONS)).max(PLUGIN_PERMISSIONS.length),
  contributes: z.object({
    appPages: z.array(z.object({
      id: z.string(), title: z.string(), entry: z.string(),
      platforms: z.array(z.enum(["web", "desktop", "android", "ios"])),
      requiredPermissions: z.array(z.enum(PLUGIN_PERMISSIONS)),
    }).strict()).min(1).max(16),
    widgets: z.array(widgetV3Schema).max(8).optional(),
    inspectors: z.array(inspectorV3Schema).max(8).optional(),
    uiAssets: z.record(z.string().regex(/^sha256:[a-f0-9]{64}$/))
      .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 200),
  }).strict(),
}).strict().superRefine((manifest, ctx) => {
  if (!manifest.id.startsWith(manifest.publisher + ".")) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["id"], message: "插件 ID 必须位于 Publisher namespace" });
  if (new Set(manifest.permissions).size !== manifest.permissions.length ||
    manifest.permissions.some((p) => !isV2SupportedPluginPermission(p))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissions"], message: "V3 权限必须是允许的现有 Host API 权限且不能重复" });
  }
  try {
    parseAppPageDeclarationsV3(manifest.id, manifest.contributes.appPages, manifest.permissions);
  } catch (error) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "appPages"], message: (error as Error).message });
  }
  for (const asset of Object.keys(manifest.contributes.uiAssets)) {
    try { validateUiAssetPathV3(asset); }
    catch (error) { ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "uiAssets", asset], message: (error as Error).message }); }
  }
  for (const page of manifest.contributes.appPages) {
    if (!Object.prototype.hasOwnProperty.call(manifest.contributes.uiAssets, page.entry)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "appPages", page.id], message: "应用 HTML 入口必须在 uiAssets 中声明 SHA-256" });
    }
  }
  const widgetIds = new Set<string>();
  const inspectorIds = new Set<string>();
  for (const inspector of manifest.contributes.inspectors || []) {
    if (inspectorIds.has(inspector.id) || !manifest.contributes.appPages.some(page => page.id === inspector.pageId)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "inspectors"], message: "Inspector ID 重复或关联页面不存在" });
    if (inspector.resourceTypes.some(type => !manifest.permissions.includes(INSPECTOR_PERMISSIONS[type]))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissions"], message: "Inspector 需要对应资源的读取权限" });
    inspectorIds.add(inspector.id);
  }
  for (const widget of manifest.contributes.widgets || []) {
    if (widgetIds.has(widget.id) || !manifest.contributes.appPages.some(page => page.id === widget.pageId)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "widgets"], message: "Widget ID 重复或关联页面不存在" });
    if (["statistic", "status", "list"].includes(widget.type) && !manifest.permissions.includes("plugin-storage:read")) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissions"], message: "数据卡片需要 plugin-storage:read" });
    widgetIds.add(widget.id);
  }
  for (const image of [manifest.icon, ...(manifest.screenshots || [])].filter((item): item is string => item !== undefined)) {
    try { validatePackagedImageV3(image); }
    catch (error) { ctx.addIssue({ code: z.ZodIssueCode.custom, path: image === manifest.icon ? ["icon"] : ["screenshots"], message: (error as Error).message }); }
    if (!Object.prototype.hasOwnProperty.call(manifest.contributes.uiAssets, image)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["contributes", "uiAssets", image], message: "V3 图标和截图必须在 uiAssets 中声明 SHA-256" });
    }
  }
});

const packagePathV4Schema = z.string().min(1).max(300).refine(
  (value) => value.split("/").every((segment) => segment && segment !== "." && segment !== ".." && !/[\\:\0]/.test(segment)),
  "必须是插件目录内的相对路径，用 / 分隔，且不能包含 . 或 ..",
);

/** Open platform: unknown metadata is ignored, but a misspelled entry would silently load nothing, so entries stay strict. */
export const pluginManifestV4Schema = z.object({
  id: v2BaseShape.id,
  name: v2BaseShape.name,
  description: v2BaseShape.description,
  version: v2BaseShape.version,
  apiVersion: z.literal(4),
  runtime: z.literal("unrestricted"),
  publisher: z.string().min(1).max(100).optional(),
  engines: z.object({ nowen: z.string().min(1).max(100).optional() }).optional(),
  categories: z.array(z.string().min(1).max(50)).max(10).optional(),
  keywords: v2BaseShape.keywords,
  icon: packagePathV4Schema.optional(),
  permissions: z.union([z.tuple([z.literal("*")]), z.array(z.enum(PLUGIN_PERMISSIONS)).max(PLUGIN_PERMISSIONS.length)]).optional(),
  entries: z.object({
    server: packagePathV4Schema.optional(),
    frontend: packagePathV4Schema.optional(),
    styles: z.array(packagePathV4Schema).max(50).optional(),
    assetsDir: packagePathV4Schema.optional(),
  }).strict(),
  contributes: executableContributesSchema.unwrap().extend({
    appPages: z.array(z.object({
      id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), title: z.string().trim().min(1).max(100), entry: packagePathV4Schema,
      platforms: z.array(z.enum(["web", "desktop", "android", "ios"])).min(1).max(4).optional(),
    }).strict()).max(50).optional(),
    widgets: z.array(widgetV3Schema).max(50).optional(),
  }).optional(),
});

function parseVersion(value: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareVersion(a: [number, number, number], b: [number, number, number]): number {
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/** 支持常见的 >=x.y.z、>、<=、< 和空格 AND 组合。 */
export function nowenVersionSatisfies(range: string, current = NOWEN_VERSION): boolean {
  const actual = parseVersion(current);
  if (!actual) return false;
  const clauses = range.trim().split(/\s+/).filter(Boolean);
  if (clauses.length === 0) return false;
  return clauses.every((clause) => {
    const match = /^(>=|<=|>|<|=|\^|~)?(\d+\.\d+\.\d+)/.exec(clause);
    if (!match) return false;
    const expected = parseVersion(match[2]);
    if (!expected) return false;
    const comparison = compareVersion(actual, expected);
    switch (match[1] || "=") {
      case ">=": return comparison >= 0;
      case "<=": return comparison <= 0;
      case ">": return comparison > 0;
      case "<": return comparison < 0;
      case "^": return actual[0] === expected[0] && comparison >= 0;
      case "~": return actual[0] === expected[0] && actual[1] === expected[1] && comparison >= 0;
      default: return comparison === 0;
    }
  });
}

function requiresApplicationV3Version(range: string): boolean {
  // V3 accepts the existing AND comparator syntax, with complete stable versions.
  const clauses = range.trim().split(/\s+/).map((clause) => /^(>=|<=|>|<|=|\^|~)?(\d+\.\d+\.\d+)$/.exec(clause));
  if (clauses.some((clause) => !clause || !parseVersion(clause[2])!.every(Number.isSafeInteger))) return false;
  const minimum = parseVersion(APPLICATION_V3_TARGET_NOWEN)!;
  return clauses.some((clause) => {
    const operator = clause![1] || "=";
    return !["<", "<="].includes(operator) && compareVersion(parseVersion(clause![2])!, minimum) >= 0;
  });
}

export interface ParsePluginManifestOptions {
  currentVersion?: string;
  extensionsV21?: boolean;
  uiExtensions?: boolean;
  editorActions?: boolean;
}

export function parsePluginManifest(value: unknown, options: ParsePluginManifestOptions = {}): PluginManifest {
  const apiVersion = Number((value as { apiVersion?: unknown } | null)?.apiVersion);
  const manifest = (apiVersion === 1 ? pluginManifestV1Schema.parse(value)
    : apiVersion === 2 ? pluginManifestV2Schema.parse(value)
      : apiVersion === 3 ? pluginManifestV3Schema.parse(value)
        : apiVersion === 4 ? pluginManifestV4Schema.parse(value)
          : (() => { throw new Error(`不支持 Plugin API V${apiVersion || "unknown"}`); })()) as PluginManifest;
  if (manifest.apiVersion === 4 && !isPluginOpenMode()) {
    throw Object.assign(new Error("插件开放模式已关闭（NOWEN_PLUGIN_OPEN_MODE），不能安装或加载 API V4 插件"), { code: "PLUGIN_OPEN_MODE_REQUIRED" });
  }
  if (manifest.apiVersion === 3) {
    if (!getApplicationV3FeatureFlags().appPages) {
      throw Object.assign(new Error("V3 应用级插件尚未启用完整沙箱功能"), { code: "PLUGIN_V3_FEATURE_DISABLED" });
    }
    if (!requiresApplicationV3Version(manifest.engines.nowen)) {
      throw Object.assign(new Error(`V3 插件必须声明真实 Nowen >=${APPLICATION_V3_TARGET_NOWEN} 兼容范围`), { code: "PLUGIN_NOWEN_INCOMPATIBLE" });
    }
  }
  if (manifest.apiVersion === 2 && manifest.runtime === "declarative") {
    if (!(options.extensionsV21 ?? isExtensionV21Enabled())) throw Object.assign(new Error("声明式 Extension 当前未启用"), { code: "PLUGIN_V21_FEATURE_DISABLED" });
    if (!nowenVersionSatisfies(manifest.engines.nowen, "1.6.0") || nowenVersionSatisfies(manifest.engines.nowen, "1.5.0")) {
      throw Object.assign(new Error("声明式 Extension 必须要求 engines.nowen >=1.6.0"), { code: "PLUGIN_NOWEN_INCOMPATIBLE" });
    }
  }
  if (manifest.apiVersion === 2 && manifest.contributes?.noteThemes?.length) {
    if (!(options.extensionsV21 ?? isExtensionV21Enabled())) throw Object.assign(new Error("Note Theme Contribution 当前未启用"), { code: "PLUGIN_V21_FEATURE_DISABLED" });
    if (!nowenVersionSatisfies(manifest.engines.nowen, "1.6.0") || nowenVersionSatisfies(manifest.engines.nowen, "1.5.0")) {
      throw Object.assign(new Error("Note Theme Contribution 必须要求 engines.nowen >=1.6.0"), { code: "PLUGIN_NOWEN_INCOMPATIBLE" });
    }
  }
  if (manifest.apiVersion === 2 && manifest.contributes?.uiComponents?.length) {
    const flags = getExtensionPlatformFeatureFlags();
    if (!(options.uiExtensions ?? flags.uiExtensions)) {
      throw Object.assign(new Error("UI Contribution 当前未启用"), { code: "PLUGIN_UI_FEATURE_DISABLED" });
    }
    if (!nowenVersionSatisfies(manifest.engines.nowen, "1.6.0") || nowenVersionSatisfies(manifest.engines.nowen, "1.5.0")) {
      throw Object.assign(new Error("UI Contribution 必须要求 engines.nowen >=1.6.0"), { code: "PLUGIN_NOWEN_INCOMPATIBLE" });
    }
  }
  if (manifest.apiVersion === 2 && (manifest.contributes as { editorActions?: unknown[] } | undefined)?.editorActions?.length && !(options.editorActions ?? getExtensionPlatformFeatureFlags().editorActions)) {
    // Fail closed like UI contributions: a disabled host never stores an unrenderable editor contract.
    throw Object.assign(new Error("Editor Action Contribution 当前未启用"), { code: "PLUGIN_EDITOR_ACTIONS_DISABLED" });
  }
  const currentVersion = options.currentVersion || NOWEN_VERSION;
  const requiredVersion = manifest.engines?.nowen; // Only V4 may omit it.
  if (requiredVersion && !nowenVersionSatisfies(requiredVersion, currentVersion)) throw new Error(`插件要求 Nowen ${requiredVersion}，当前版本为 ${currentVersion}`);
  return manifest;
}

export function validateActionInput(action: PluginActionManifest, input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Action input 必须是对象");
  const result = input as Record<string, unknown>;
  const declared = action.input || {};
  for (const key of Object.keys(result)) if (!declared[key]) throw new Error(`未知参数: ${key}`);
  for (const [key, field] of Object.entries(declared)) {
    const value = result[key];
    if (value === undefined || value === null) {
      if (field.required) throw new Error(`缺少必填参数: ${key}`);
      continue;
    }
    const actualType = Array.isArray(value) ? "array" : typeof value;
    if (actualType !== field.type) throw new Error(`参数 ${key} 应为 ${field.type}`);
    if (field.enum && !field.enum.includes(value as never)) throw new Error(`参数 ${key} 不在允许范围内`);
  }
  return result;
}
