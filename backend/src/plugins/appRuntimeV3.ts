import crypto from "node:crypto";
import { z } from "zod";
import { getUserWorkspaceRole } from "../middleware/acl.js";
import { appBridgeLimitsV3, appBridgeMethodsV3, AppBridgeSessionGuardV3, type AppBridgeResponseV3 } from "./appBridgeV3.js";
import { buildAppRegistryV3, getApplicationV3FeatureFlags, type AppPlatformV3 } from "./applicationV3.js";
import { buildAppDocumentV3 } from "./appDocumentV3.js";
import { compatibilityInputFromRecord } from "./extensionCompatibility.js";
import { isPluginOpenMode } from "./featureFlags.js";
import { pluginManifestV3Schema } from "./manifest.js";
import type { PluginRegistry } from "./registry.js";
import type { PluginPermissions } from "./permissions.js";
import type { ExtensionPolicy } from "./extensionPolicy.js";
import type { HostApiBroker } from "./hostApiBroker.js";
import type { PluginExecutionResult, PluginManifestV3 } from "./types.js";
import { inspectorContextV3Schema, INSPECTOR_METHODS, type InspectorResourceV3 } from "./inspectorV3.js";

const TTL = 20 * 60 * 1000;
const NAVIGATION = new Set(["all", "favorites", "files", "diary", "tasks", "mindmaps", "ai-chat", "shares"]);
/** Creating one of these without a workspaceId means "in the space this page was opened in". */
const SPACE_DEFAULT = new Set(["notebooks.create", "tags.create", "diary.create", "mindmaps.create"]);
const actionExecuteParams = z.object({ pluginId: z.string().min(1), actionId: z.string().min(1), input: z.record(z.unknown()).default({}) }).strict();
const taskWriteFields = z.object({
  title: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  priority: z.number().int().min(1).max(3).optional(),
  status: z.enum(["todo", "doing", "blocked", "done"]).optional(),
  dueDate: z.string().nullable().optional(),
  dueAt: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  projectId: z.string().min(1).max(128).nullable().optional(),
  repeatRule: z.string().optional(),
  repeatInterval: z.number().int().positive().optional(),
  repeatEndDate: z.string().nullable().optional(),
  repeatEndCount: z.number().int().positive().nullable().optional(),
  repeatRuleJson: z.record(z.unknown()).nullable().optional(),
}).strict();
const taskCreateParams = taskWriteFields.required({ title: true });
const taskUpdateParams = taskWriteFields.extend({ taskId: z.string().min(1).max(128) })
  .refine(input => Object.keys(input).length > 1);
export interface AppActorV3 { userId: string; credential: string }
type ExecuteAction = (pluginId: string, actionId: string, userId: string, workspaceId: string | null, input: unknown) => Promise<{ executionId: string; result: PluginExecutionResult }>;
interface AppSessionV3 {
  guard: AppBridgeSessionGuardV3; actor: AppActorV3; workspaceId: string | null;
  version: string; checksum: string; grants: string; expiresAt: number;
  platform: AppPlatformV3; theme: "light" | "dark"; listeners: Set<() => void>;
  resource?: InspectorResourceV3;
}
function deny(code = "PLUGIN_UI_SESSION_REVOKED"): never { throw Object.assign(new Error(code), { code }); }

export class AppRuntimeV3 {
  private readonly sessions = new Map<string, AppSessionV3>();
  private readonly documents = new Map<string, { id: string; html: string; expiresAt: number }>();
  constructor(private registry: PluginRegistry, private permissions: PluginPermissions, private policy: ExtensionPolicy, private broker: HostApiBroker, private executeAction: ExecuteAction) {}

  private grants(pluginId: string): string {
    return JSON.stringify(this.permissions.list(pluginId).map(row => [row.permission, row.granted, row.configJson, row.grantedAt]));
  }
  eligible(pluginId: string) {
    if (!getApplicationV3FeatureFlags().appPages) deny("PLUGIN_V3_FEATURE_DISABLED");
    const record = this.registry.get(pluginId);
    if (!record || record.apiVersion !== 3 || record.status !== "enabled" || record.activeOperationId || record.lifecycleState !== "stable" || !this.permissions.allDeclaredGranted(pluginId)) deny();
    this.policy.assertAllowed(compatibilityInputFromRecord(record));
    return record;
  }
  create(pluginId: string, pageId: string, actor: AppActorV3, input: { workspaceId?: unknown; platform?: unknown; theme?: unknown; inspector?: unknown }) {
    if (!actor.userId || !actor.credential) deny("RESOURCE_FORBIDDEN");
    const platform = input.platform || "web";
    if (platform !== "web" && platform !== "desktop") deny("PLUGIN_UI_PLATFORM_UNSUPPORTED");
    const workspaceId = input.workspaceId === null || input.workspaceId === undefined || input.workspaceId === "personal" ? null : input.workspaceId;
    if (typeof workspaceId !== "string" && workspaceId !== null) deny("RESOURCE_FORBIDDEN");
    if (workspaceId && !getUserWorkspaceRole(workspaceId, actor.userId)) deny("RESOURCE_FORBIDDEN");
    const record = this.eligible(pluginId);
    const manifest = pluginManifestV3Schema.parse(JSON.parse(record.manifestJson)) as PluginManifestV3;
    const page = buildAppRegistryV3([record], platform).find(page => page.id === pageId);
    if (!page) deny("PLUGIN_UI_PAGE_NOT_FOUND");
    let resource: InspectorResourceV3 | undefined;
    if (input.inspector !== undefined) {
      if (!getApplicationV3FeatureFlags().inspectors) deny("PLUGIN_V3_FEATURE_DISABLED");
      const inspector = inspectorContextV3Schema.safeParse(input.inspector);
      if (!inspector.success) deny("PLUGIN_UI_INVALID_PAYLOAD");
      const declaration = manifest.contributes.inspectors?.find(item => item.id === inspector.data.id && item.pageId === pageId && item.resourceTypes.includes(inspector.data.resource.type));
      if (!declaration) deny("PLUGIN_UI_PAGE_NOT_FOUND");
      resource = inspector.data.resource;
      this.broker.inspectResource({ executionId: "inspector", pluginId, actionId: "inspector", userId: actor.userId, workspaceId }, resource);
    }
    for (const [id, session] of this.sessions) if (session.expiresAt <= Date.now()) this.revoke(id);
    for (const document of this.documents.values()) if (document.expiresAt <= Date.now()) this.revoke(document.id);
    if (this.sessions.size >= 128 || [...this.sessions.values()].filter(session => session.actor.userId === actor.userId).length >= 8) deny("PLUGIN_UI_RATE_LIMITED");
    const identity = { pluginId, instanceId: crypto.randomUUID(), nonce: crypto.randomBytes(32).toString("hex") };
    const document = buildAppDocumentV3(record.installedPath, manifest, page.entry, identity);
    if ([...this.documents.values()].reduce((size, document) => size + Buffer.byteLength(document.html), Buffer.byteLength(document)) > (isPluginOpenMode() ? 128 : 16) * 1024 * 1024) deny("PLUGIN_UI_RATE_LIMITED");
    const expiresAt = Date.now() + TTL;
    this.sessions.set(identity.instanceId, {
      guard: new AppBridgeSessionGuardV3(identity), actor: { ...actor }, workspaceId,
      version: record.version, checksum: record.checksum, grants: this.grants(pluginId), expiresAt,
      platform, theme: input.theme === "dark" ? "dark" : "light", listeners: new Set(),
      resource,
    });
    const ticket = crypto.randomBytes(32).toString("hex");
    this.documents.set(ticket, { id: identity.instanceId, html: document, expiresAt: Date.now() + 30000 });
    const { messageBytes, inFlight, callsPerMinute } = appBridgeLimitsV3();
    return { ...identity, expiresAt, documentPath: `/plugin-ui-v3/${ticket}`, limits: { messageBytes, inFlight, callsPerMinute } };
  }
  takeDocument(ticket: string): { html: string; platform: AppPlatformV3 } {
    const document = this.documents.get(ticket); this.documents.delete(ticket);
    if (!document || document.expiresAt <= Date.now()) deny();
    const session = this.sessions.get(document.id); if (!session) deny();
    this.check(document.id, session.guard.session.nonce, session.actor);
    return { html: document.html, platform: session.platform };
  }
  check(id: string, nonce: string, actor: AppActorV3): AppSessionV3 {
    const session = this.sessions.get(id);
    if (!session || session.actor.userId !== actor.userId || session.actor.credential !== actor.credential || session.guard.session.nonce !== nonce) deny();
    try {
      const record = this.eligible(session.guard.session.pluginId);
      if (session.expiresAt <= Date.now() || record.version !== session.version || record.checksum !== session.checksum || session.grants !== this.grants(record.id)) deny();
      if (session.workspaceId && !getUserWorkspaceRole(session.workspaceId, actor.userId)) deny("RESOURCE_FORBIDDEN");
      if (session.resource) {
        if (!getApplicationV3FeatureFlags().inspectors) deny("PLUGIN_V3_FEATURE_DISABLED");
        this.broker.inspectResource({ executionId: id, pluginId: record.id, actionId: "inspector", userId: actor.userId, workspaceId: session.workspaceId }, session.resource);
      }
    } catch (error) { this.revoke(id); throw error; }
    return session;
  }
  async call(id: string, actor: AppActorV3, message: unknown): Promise<AppBridgeResponseV3> {
    const nonce = (message as { nonce?: string } | null)?.nonce;
    const session = this.check(id, typeof nonce === "string" ? nonce : "", actor);
    const request = session.guard.accept(message);
    try {
      let data: unknown;
      if (session.resource && !["context.get", "inspector.getResource"].includes(request.method)) deny("HOST_METHOD_UNSUPPORTED");
      if (request.method === "context.get") {
        if (Object.keys(request.params).length) deny("PLUGIN_UI_INVALID_PAYLOAD");
        data = { protocol: "nowen.plugin-ui.v3", methods: session.resource ? ["context.get", "inspector.getResource"] : isPluginOpenMode() ? [...appBridgeMethodsV3()].filter(method => !["inspector.getResource", "notification.show"].includes(method)) : ["context.get", "storage.get", "storage.set", "storage.delete", "navigation.open", "data.query", "data.get", "data.put", "data.delete", "data.migrate", "data.restore", "notes.list", "tasks.list", "tasks.create", "tasks.update"], workspaceId: session.workspaceId, theme: session.theme, platform: session.platform, ...(session.resource ? { selection: { ...session.resource } } : {}) };
      }
      else if (request.method === "inspector.getResource") {
        if (!session.resource || Object.keys(request.params).length) deny("PLUGIN_UI_INVALID_PAYLOAD");
        data = await this.broker.call({ executionId: id, pluginId: session.guard.session.pluginId, actionId: "inspector", userId: actor.userId, workspaceId: session.workspaceId }, { method: INSPECTOR_METHODS[session.resource.type], args: { id: session.resource.id } });
      }
      else if (request.method === "tasks.create" || request.method === "tasks.update") {
        const schema = request.method === "tasks.create" ? taskCreateParams : taskUpdateParams;
        const parsed = schema.safeParse(request.params);
        if (!parsed.success) deny("PLUGIN_UI_INVALID_PAYLOAD");
        data = await this.broker.call({ executionId: id, pluginId: session.guard.session.pluginId, actionId: "ui", userId: actor.userId, workspaceId: session.workspaceId }, {
          method: request.method, args: parsed.data,
        });
      }
      else if (request.method.startsWith("data.") || ["notes.list", "tasks.list"].includes(request.method)) {
        const context = { executionId: id, pluginId: session.guard.session.pluginId, actionId: "ui", userId: actor.userId, workspaceId: session.workspaceId };
        if (request.method.startsWith("data.")) data = await this.broker.call(context, { method: request.method, args: request.params });
        else if (Object.keys(request.params).length) {
          if (!isPluginOpenMode()) deny("PLUGIN_UI_INVALID_PAYLOAD");
          data = await this.broker.call(context, { method: request.method, args: request.params });
        } else {
          const items = await this.broker.call(context, { method: request.method, args: { limit: 20, metadataOnly: true } }) as Array<Record<string, unknown>>;
          data = items.filter(row => (row.workspaceId || null) === session.workspaceId).map(row => ({ id: row.id, title: row.title, updatedAt: row.updatedAt, ...(request.method === "tasks.list" ? { status: row.status } : {}) }));
        }
      }
      else if (["storage.get", "storage.set", "storage.delete"].includes(request.method)) {
        if (Object.keys(request.params).some(key => !["key", "value"].includes(key))) deny("PLUGIN_UI_INVALID_PAYLOAD");
        // Scope and identity come exclusively from the authenticated host session.
        data = await this.broker.call({ executionId: id, pluginId: session.guard.session.pluginId, actionId: "ui", userId: actor.userId, workspaceId: session.workspaceId }, {
          method: request.method, args: { ...request.params, scopeType: session.workspaceId ? "workspace" : "user", scopeId: session.workspaceId },
        });
      } else if (request.method === "navigation.open") {
        if (Object.keys(request.params).some(key => !["target", "noteId"].includes(key))) deny("PLUGIN_UI_INVALID_PAYLOAD");
        if (typeof request.params.target !== "string" || !NAVIGATION.has(request.params.target)) deny("PLUGIN_UI_NAVIGATION_DENIED");
        data = { target: request.params.target };
        if (request.params.noteId !== undefined) {
          if (request.params.target !== "all" || typeof request.params.noteId !== "string") deny("PLUGIN_UI_NAVIGATION_DENIED");
          const note = await this.broker.call({ executionId: id, pluginId: session.guard.session.pluginId, actionId: "ui", userId: actor.userId, workspaceId: session.workspaceId }, { method: "notes.get", args: { id: request.params.noteId } }) as { workspaceId?: string } | null;
          if (!note || (note.workspaceId || null) !== session.workspaceId) deny("RESOURCE_FORBIDDEN");
          data = { target: "all", noteId: request.params.noteId };
        }
      } else if (!isPluginOpenMode()) deny("HOST_METHOD_UNSUPPORTED");
      else if (request.method === "action.execute") {
        const action = actionExecuteParams.safeParse(request.params);
        if (!action.success) deny("PLUGIN_UI_INVALID_PAYLOAD");
        data = await this.executeAction(action.data.pluginId, action.data.actionId, actor.userId, session.workspaceId, action.data.input);
      } else {
        data = await this.broker.call({ executionId: id, pluginId: session.guard.session.pluginId, actionId: "ui", userId: actor.userId, workspaceId: session.workspaceId }, {
          method: request.method, args: SPACE_DEFAULT.has(request.method) ? { workspaceId: session.workspaceId, ...request.params } : request.params,
        });
      }
      this.check(id, nonce!, actor);
      const response: AppBridgeResponseV3 = { protocol: request.protocol, kind: "response", pluginId: request.pluginId, instanceId: id, requestId: request.requestId, ok: true, data };
      if (Buffer.byteLength(JSON.stringify(response)) > appBridgeLimitsV3().messageBytes) deny("PLUGIN_UI_RESULT_TOO_LARGE");
      return response;
    } finally { session.guard.complete(request.requestId); }
  }
  subscribe(id: string, nonce: string, actor: AppActorV3, listener: () => void): () => void {
    const session = this.check(id, nonce, actor); session.listeners.add(listener);
    return () => session.listeners.delete(listener);
  }
  revoke(id: string): void {
    const session = this.sessions.get(id); if (!session) return;
    this.sessions.delete(id); session.guard.revoke();
    for (const [ticket, document] of this.documents) if (document.id === id) this.documents.delete(ticket);
    for (const listener of session.listeners) listener(); session.listeners.clear();
  }
  revokePlugin(pluginId: string): void { for (const [id, session] of this.sessions) if (session.guard.session.pluginId === pluginId) this.revoke(id); }
}
