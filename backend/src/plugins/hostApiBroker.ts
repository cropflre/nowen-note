import { getDb } from "../db/schema.js";
import {
  getUserWorkspaceRole,
  hasPermission,
  hasRole,
  isFeatureEnabled,
  resolveNotePermission,
  resolveNotebookPermission,
  resolveWorkspaceFeatures,
} from "../middleware/acl.js";
import { ensureMindmapSchema } from "../lib/mindmap-schema.js";
import { ApplicationCommandGateway } from "../services/applicationCommandGateway.js";
import {
  createHostMethodNotFound,
  HOST_API_BUDGETS,
  HOST_API_CONTRACT,
  HOST_API_CONTRACT_VERSION,
  requireHostMethod,
  requireV2CombinationPermission,
  type HostRuntime,
} from "./hostApiContract.js";
import { appBridgeLimitsV3 } from "./appBridgeV3.js";
import { isPluginOpenMode } from "./featureFlags.js";
import { PluginPermissions, type PermissionRow } from "./permissions.js";
import { PluginRegistry } from "./registry.js";
import { secureExternalFetch, type ExternalFetchRequest } from "./secureExternalFetch.js";
import { buildMultipartFormData, readStagedPluginUpload } from "./uploadStaging.js";
import { resolveUserChatSettings } from "../services/user-chat-settings.js";
import { hasAIAuth } from "../services/ai-provider-config.js";
import { callAIChat, type ChatMessage } from "../services/ai-client.js";
import { PluginSecrets } from "./secrets.js";
import crypto from "node:crypto";
import { callPluginDataV3, checkPluginStorageQuota, COLLECTION_PREFIX, PLUGIN_DATA_TRANSFER_BYTES, pluginDataLimitsV3 } from "./pluginDataV3.js";
import { importArticleUrl } from "../services/article-import.js";
import { INSPECTOR_METHODS, INSPECTOR_PERMISSIONS, type InspectorResourceV3 } from "./inspectorV3.js";
import { getApplicationV3FeatureFlags } from "./applicationV3.js";
import { pluginManifestConnections, type HostCall, type PluginExecutionContext, type PluginManifest } from "./types.js";

type JsonObject = Record<string, any>;

function forbidden(message: string, code = "RESOURCE_FORBIDDEN"): never {
  throw Object.assign(new Error(message), { code });
}

function argsObject(args: unknown): JsonObject {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Host API 参数必须是对象");
  return args as JsonObject;
}

function requireJsonBudget(
  value: unknown,
  maxBytes: number,
  sizeErrorCode: "HOST_ARGS_TOO_LARGE" | "HOST_RESULT_TOO_LARGE",
  serializationErrorCode: "INVALID_ARGUMENT" | "PLUGIN_ERROR",
  label: string,
): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw Object.assign(new Error(`${label}必须是可序列化 JSON`), { code: serializationErrorCode });
  }
  if (serialized === undefined) {
    throw Object.assign(new Error(`${label}必须是可序列化 JSON`), { code: serializationErrorCode });
  }
  if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    throw Object.assign(new Error(`${label}超过 ${maxBytes} 字节限制`), { code: sizeErrorCode });
  }
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} 必须是非空字符串`);
  return value;
}

function allowedWorkspace(workspaceId: string | null, userId: string, write = false): boolean {
  if (!workspaceId) return true;
  const role = getUserWorkspaceRole(workspaceId, userId);
  return write ? hasRole(role, "editor") : role !== null;
}

/** 个人任务永远只能由所有者读取；工作区任务按当前成员身份判断。 */
function canReadPluginTask(task: { userId: string; workspaceId: string | null }, actorId: string): boolean {
  if (!actorId) return false;
  return task.workspaceId ? allowedWorkspace(task.workspaceId, actorId) : task.userId === actorId;
}

function canWritePluginTask(task: { userId: string; workspaceId: string | null }, actorId: string): boolean {
  if (!actorId) return false;
  return task.workspaceId ? allowedWorkspace(task.workspaceId, actorId, true) : task.userId === actorId;
}

export class HostApiBroker {
  constructor(
    private readonly permissions = new PluginPermissions(),
    private readonly secrets = new PluginSecrets(),
    private readonly commands = new ApplicationCommandGateway(),
    private readonly registry = new PluginRegistry(),
  ) {}

  async call(context: PluginExecutionContext, call: HostCall): Promise<unknown> {
    const record = this.registry.get(context.pluginId);
    // V3 UI uses the existing V2 sandbox permission contract, through its allowlisted adapter.
    const apiVersion = record?.apiVersion === 3 ? 3 : record?.apiVersion === 2 ? 2 : 1;
    const runtime: HostRuntime = record?.runtime === "sandbox-js" || record?.apiVersion === 3 ? "sandbox-js" : "node-action";
    const contract = requireHostMethod(call.method, apiVersion, runtime);
    const methodPermission = contract.permission === null
      ? null
      : this.permissions.require(context.pluginId, contract.permission);
    const [namespace, operation] = call.method.split(".");
    const args = argsObject(call.args ?? {});
    // V1/V2 calls stay within their runner's IPC limits. A V3 page in open mode may fill a whole Bridge message.
    const openBytes = apiVersion === 3 && isPluginOpenMode() ? appBridgeLimitsV3().messageBytes : 0;
    const maxArgsBytes = openBytes && call.method === "data.import" ? PLUGIN_DATA_TRANSFER_BYTES : Math.max(contract.maxArgsBytes, openBytes);
    requireJsonBudget(args, maxArgsBytes, "HOST_ARGS_TOO_LARGE", "INVALID_ARGUMENT", "Host API 参数");
    let result: unknown;
    switch (namespace) {
      case "notes": result = await this.notes(context, operation, args); break;
      case "notebooks": result = await this.notebooks(context, operation, args); break;
      case "tags": result = await this.tags(context, operation, args); break;
      case "tasks": result = await this.tasks(context, operation, args, apiVersion === 3 && context.actionId === "ui"); break;
      case "attachments": result = this.attachments(context, operation, args); break;
      case "diary": result = await this.diary(context, operation, args); break;
      case "mindmaps": result = await this.mindmaps(context, operation, args); break;
      case "storage": result = this.storage(context, operation, args); break;
      case "data": {
        if (record?.apiVersion !== 3) forbidden("V3 data is unavailable", "HOST_METHOD_UNSUPPORTED");
        const write = !["query", "get", "export"].includes(operation);
        if (context.workspaceId && !allowedWorkspace(context.workspaceId, context.userId, write)) forbidden("无权访问工作区插件数据");
        result = callPluginDataV3(context, operation, args); break;
      }
      case "external": result = await this.external(context, operation, args, methodPermission); break;
      case "runtime": result = this.runtime(context, operation); break;
      case "capture": result = await importArticleUrl(context, args); break;
      case "settings": result = (await import("./pluginService.js")).getPluginService().getSettings(context.pluginId, context.userId); break;
      case "secrets": result = this.secretOperation(context, operation, args); break;
      case "ai": result = await this.ai(context, operation, args); break;
      default: throw createHostMethodNotFound(call.method);
    }
    // Exporting always has room for a full scope: data stored in open mode must not get stuck after switching it off.
    const maxResultBytes = call.method === "data.export" ? PLUGIN_DATA_TRANSFER_BYTES : Math.max(contract.maxResultBytes, openBytes);
    requireJsonBudget(result, maxResultBytes, "HOST_RESULT_TOO_LARGE", "PLUGIN_ERROR", "Host API 结果");
    return result;
  }

  /** Inspector UI receives metadata for one host-bound resource, never bodies or file URLs. */
  inspectResource(context: PluginExecutionContext, resource: InspectorResourceV3): JsonObject {
    if (!getApplicationV3FeatureFlags().inspectors) forbidden("Inspector is disabled", "PLUGIN_V3_FEATURE_DISABLED");
    if (this.registry.get(context.pluginId)?.apiVersion !== 3) throw createHostMethodNotFound(INSPECTOR_METHODS[resource.type]);
    this.permissions.require(context.pluginId, INSPECTOR_PERMISSIONS[resource.type]);
    const db = getDb(), workspaceId = context.workspaceId || null;
    let row: JsonObject | undefined;
    if (resource.type === "note") {
      if (!hasPermission(resolveNotePermission(resource.id, context.userId).permission, "read")) forbidden("无权检查该资源");
      row = db.prepare("SELECT id,title,contentFormat,version,createdAt,updatedAt,length(contentText) AS characterCount FROM notes WHERE id=? AND isTrashed=0 AND workspaceId IS ? AND contentFormat NOT LIKE 'encrypted-%'").get(resource.id, workspaceId) as JsonObject | undefined;
    } else if (resource.type === "task") {
      const task = db.prepare("SELECT id,userId,workspaceId,title,status,priority,dueDate,createdAt,updatedAt FROM tasks WHERE id=? AND workspaceId IS ?").get(resource.id, workspaceId) as JsonObject | undefined;
      if (!task || !canReadPluginTask(task as { userId: string; workspaceId: string | null }, context.userId)) forbidden("无权检查该资源");
      const { userId: _user, workspaceId: _workspace, ...metadata } = task; row = metadata;
    } else {
      row = db.prepare("SELECT a.id,a.noteId,a.filename AS title,a.mimeType,a.size,a.createdAt FROM attachments a JOIN notes n ON n.id=a.noteId WHERE a.id=? AND a.trashedAt IS NULL AND a.workspaceId IS ? AND (a.userId=? OR a.workspaceId IS NOT NULL) AND n.isTrashed=0 AND n.workspaceId IS ? AND n.contentFormat NOT LIKE 'encrypted-%'").get(resource.id, workspaceId, context.userId, workspaceId) as JsonObject | undefined;
      if (row && !hasPermission(resolveNotePermission(row.noteId, context.userId).permission, "read")) forbidden("无权检查该资源");
    }
    if (!row) forbidden("无权检查该资源");
    return { type: resource.type, ...row };
  }

  private secretOperation(context: PluginExecutionContext, operation: string, args: JsonObject): string {
    const manifest = JSON.parse(this.registry.get(context.pluginId)!.manifestJson) as PluginManifest;
    if (!pluginManifestConnections(manifest).some((connection) => connection.id === args.connection)) forbidden("未声明的密钥连接", "PLUGIN_PERMISSION_DENIED");
    const secret = this.secrets.get(context.pluginId, context.userId, args.connection);
    if (operation === "digest") {
      if (!["sha1", "sha256"].includes(args.algorithm) || !Array.isArray(args.parts) || args.parts.length > 10 || args.parts.some((part: unknown) => typeof part !== "string")) throw new Error("摘要参数无效");
      const parts = [...args.parts, secret];
      if (args.sort === true) parts.sort();
      return crypto.createHash(args.algorithm).update(parts.join("")).digest("hex");
    }
    if (operation === "crypt") {
      // Raw AES-CBC primitive: framing/padding/protocol stay in the plugin.
      if (!/^[A-Za-z0-9+/]{43}=?$/.test(secret) || typeof args.data !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(args.data)) throw new Error("AES-CBC 参数无效");
      const key = Buffer.from(secret.replace(/=$/, "") + "=", "base64");
      const data = Buffer.from(args.data, "base64");
      if (!data.length || data.length % 16 !== 0 || !["encrypt", "decrypt"].includes(args.operation)) throw new Error("AES-CBC 数据长度/操作无效");
      const cipher = args.operation === "encrypt" ? crypto.createCipheriv("aes-256-cbc", key, key.subarray(0, 16)) : crypto.createDecipheriv("aes-256-cbc", key, key.subarray(0, 16));
      cipher.setAutoPadding(false);
      return Buffer.concat([cipher.update(data), cipher.final()]).toString("base64");
    }
    throw createHostMethodNotFound(`secrets.${operation}`);
  }

  private runtime(context: PluginExecutionContext, operation: string): unknown {
    if (operation !== "capabilities") throw createHostMethodNotFound(`runtime.${operation}`);
    const record = this.registry.get(context.pluginId);
    const apiVersion = record?.apiVersion === 3 ? 3 : record?.apiVersion === 2 ? 2 : 1;
    const runtime: HostRuntime = record?.runtime === "sandbox-js" || record?.apiVersion === 3 ? "sandbox-js" : "node-action";
    const supportedMethods = Object.freeze(HOST_API_CONTRACT.filter(
      (entry) => apiVersion >= entry.sinceApiVersion && (entry.runtimes as readonly HostRuntime[]).includes(runtime),
    ));
    return {
      apiVersion, runtime,
      platform: process.env.ELECTRON_USER_DATA ? "desktop-full" : "server",
      contractVersion: HOST_API_CONTRACT_VERSION,
      budgets: HOST_API_BUDGETS,
      methods: supportedMethods,
      hostApis: [...new Set(supportedMethods.map((entry) => entry.method.split(".")[0]))],
      notes: { read: 2, write: 2 }, notebooks: { read: 1, write: 1 }, tasks: { read: 1, write: 1 },
      automation: 1, workspace: 1, declarativeContributions: 1,
    };
  }

  private async notes(context: PluginExecutionContext, operation: string, args: JsonObject): Promise<unknown> {
    if (operation === "inspect") return this.inspectResource(context, { type: "note", id: requireString(args.id, "id") });
    const db = getDb();
    if (operation === "get") {
      const id = requireString(args.id ?? args.noteId, "noteId");
      if (!hasPermission(resolveNotePermission(id, context.userId).permission, "read")) forbidden("无权读取该笔记");
      return db.prepare("SELECT id, notebookId, title, content, contentText, contentFormat, workspaceId, version, createdAt, updatedAt FROM notes WHERE id=? AND isTrashed=0").get(id) || null;
    }
    if (operation === "list") {
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 50));
      if (args.metadataOnly === true && this.registry.get(context.pluginId)?.apiVersion === 3) {
        const rows = db.prepare("SELECT id,title,workspaceId,updatedAt FROM notes WHERE isTrashed=0 AND workspaceId IS ? ORDER BY updatedAt DESC LIMIT 500").all(context.workspaceId || null) as JsonObject[];
        return rows.filter(row => hasPermission(resolveNotePermission(row.id, context.userId).permission, "read")).slice(0, limit);
      }
      const rows = db.prepare("SELECT id, notebookId, title, contentText, contentFormat, workspaceId, version, createdAt, updatedAt FROM notes WHERE isTrashed=0 ORDER BY updatedAt DESC LIMIT 500").all() as JsonObject[];
      return rows.filter((row) => hasPermission(resolveNotePermission(row.id, context.userId).permission, "read")).slice(0, limit);
    }
    if (operation === "create") {
      const notebookId = requireString(args.notebookId, "notebookId");
      const access = resolveNotebookPermission(notebookId, context.userId);
      if (!hasPermission(access.permission, "write")) forbidden("无权在该笔记本创建笔记");
      const created = await this.commands.createNote(context.userId, {
        notebookId,
        title: String(args.title || "无标题笔记"),
        content: typeof args.content === "string" ? args.content : undefined,
        contentFormat: typeof args.contentFormat === "string" ? args.contentFormat : "markdown",
      }, context);
      return { id: created.id, version: created.version };
    }
    if (operation === "update") {
      const id = requireString(args.id ?? args.noteId, "noteId");
      if (!hasPermission(resolveNotePermission(id, context.userId).permission, "write")) forbidden("无权修改该笔记");
      const current = db.prepare("SELECT title,content,contentText,contentFormat,version FROM notes WHERE id=?").get(id) as JsonObject | undefined;
      if (!current) throw new Error("笔记不存在");
      const updated = await this.commands.updateNote(context.userId, id, {
        ...(args.title !== undefined ? { title: args.title } : {}),
        ...(args.content !== undefined ? { content: args.content } : {}),
        ...(args.contentFormat !== undefined ? { contentFormat: args.contentFormat } : {}),
        version: Number(current.version || 0),
        writeSource: "plugin-host-api",
      }, context);
      return { id, version: updated.version };
    }
    throw createHostMethodNotFound(`notes.${operation}`);
  }

  private async notebooks(context: PluginExecutionContext, operation: string, args: JsonObject): Promise<unknown> {
    const db = getDb();
    if (operation === "get") {
      const id = requireString(args.id ?? args.notebookId, "notebookId");
      if (!hasPermission(resolveNotebookPermission(id, context.userId).permission, "read")) forbidden("无权读取该笔记本");
      return db.prepare("SELECT id,parentId,name,description,icon,color,workspaceId,createdAt,updatedAt FROM notebooks WHERE id=? AND isDeleted=0").get(id) || null;
    }
    if (operation === "list") {
      const rows = db.prepare("SELECT id,parentId,name,description,icon,color,workspaceId,createdAt,updatedAt FROM notebooks WHERE isDeleted=0 ORDER BY sortOrder,name").all() as JsonObject[];
      return rows.filter((row) => hasPermission(resolveNotebookPermission(row.id, context.userId).permission, "read"));
    }
    if (operation === "create") {
      const workspaceId = typeof args.workspaceId === "string" && args.workspaceId ? args.workspaceId : null;
      if (!allowedWorkspace(workspaceId, context.userId, true)) forbidden("无权在该工作区创建笔记本");
      if (args.parentId && !hasPermission(resolveNotebookPermission(String(args.parentId), context.userId).permission, "write")) forbidden("无权使用该父笔记本");
      const created = await this.commands.createNotebook(context.userId, {
        workspaceId,
        parentId: args.parentId || null,
        name: requireString(args.name, "name"),
        icon: String(args.icon || "📒"),
        color: args.color || null,
      }, context);
      return { id: created.id };
    }
    throw createHostMethodNotFound(`notebooks.${operation}`);
  }

  private async tags(context: PluginExecutionContext, operation: string, args: JsonObject): Promise<unknown> {
    const db = getDb();
    if (operation === "list") {
      const rows = db.prepare("SELECT id,name,color,workspaceId,createdAt FROM tags WHERE userId=? OR workspaceId IS NOT NULL ORDER BY name").all(context.userId) as JsonObject[];
      return rows.filter((row) => !row.workspaceId || allowedWorkspace(row.workspaceId, context.userId));
    }
    if (operation === "create") {
      const workspaceId = typeof args.workspaceId === "string" && args.workspaceId ? args.workspaceId : null;
      if (!allowedWorkspace(workspaceId, context.userId, true)) forbidden("无权在该工作区创建标签");
      const created = await this.commands.createTag(context.userId, {
        workspaceId,
        name: requireString(args.name, "name"),
        color: String(args.color || "#58a6ff"),
      }, context);
      return { id: created.id };
    }
    if (operation === "addToNote" || operation === "removeFromNote") {
      const noteId = requireString(args.noteId, "noteId");
      const tagId = requireString(args.tagId, "tagId");
      if (!hasPermission(resolveNotePermission(noteId, context.userId).permission, "write")) forbidden("无权修改该笔记标签");
      await this.commands.setNoteTag(context.userId, noteId, tagId, operation === "addToNote", context);
      return { success: true };
    }
    throw createHostMethodNotFound(`tags.${operation}`);
  }

  private async tasks(context: PluginExecutionContext, operation: string, args: JsonObject, appSessionScoped: boolean): Promise<unknown> {
    if (operation === "inspect") return this.inspectResource(context, { type: "task", id: requireString(args.id, "id") });
    const db = getDb();
    if (operation === "get") {
      const row = db.prepare("SELECT * FROM tasks WHERE id=?").get(requireString(args.id ?? args.taskId, "taskId")) as JsonObject | undefined;
      if (!row || !canReadPluginTask(row as { userId: string; workspaceId: string | null }, context.userId)) forbidden("无权读取该任务");
      return row;
    }
    if (operation === "list") {
      const limit = Math.max(1, Math.min(100, Number(args.limit) || 50));
      if (args.metadataOnly === true && this.registry.get(context.pluginId)?.apiVersion === 3) {
        const rows = db.prepare("SELECT id,userId,title,status,workspaceId,updatedAt FROM tasks WHERE workspaceId IS ? ORDER BY updatedAt DESC LIMIT 500").all(context.workspaceId || null) as JsonObject[];
        return rows.filter(row => canReadPluginTask(row as { userId: string; workspaceId: string | null }, context.userId)).slice(0, limit);
      }
      const offset = Math.max(0, Math.min(50000, Math.trunc(Number(args.offset) || 0)));
      // 个人任务使用数据库级分页，供定时任务简报逐页统计；默认列表仍兼容工作区任务。
      if (args.scope === "personal") {
        return db.prepare("SELECT * FROM tasks WHERE userId=? AND workspaceId IS NULL ORDER BY updatedAt DESC, id DESC LIMIT ? OFFSET ?")
          .all(context.userId, limit, offset);
      }
      const rows = db.prepare("SELECT * FROM tasks ORDER BY updatedAt DESC, id DESC LIMIT ? OFFSET ?").all(500, offset) as JsonObject[];
      return rows.filter((row) => canReadPluginTask(row as { userId: string; workspaceId: string | null }, context.userId)).slice(0, limit);
    }
    if (operation === "create") {
      const workspaceId = appSessionScoped
        ? context.workspaceId
        : typeof args.workspaceId === "string" && args.workspaceId ? args.workspaceId : null;
      if (!allowedWorkspace(workspaceId, context.userId, true)) forbidden("无权在该工作区创建任务");
      const created = await this.commands.createTask(context.userId, workspaceId, {
        ...args,
        title: requireString(args.title, "title"),
      }, context);
      return { id: created.id };
    }
    if (operation === "update") {
      const id = requireString(args.id ?? args.taskId, "taskId");
      const current = db.prepare("SELECT * FROM tasks WHERE id=?").get(id) as JsonObject | undefined;
      if (!current || (appSessionScoped && current.workspaceId !== context.workspaceId)
        || !canWritePluginTask(current as { userId: string; workspaceId: string | null }, context.userId)) forbidden("无权修改该任务");
      if (appSessionScoped && context.workspaceId && !isFeatureEnabled(resolveWorkspaceFeatures(context.workspaceId), "tasks")) {
        forbidden("该功能在当前工作区已被管理员关闭", "FEATURE_DISABLED");
      }
      const { taskId: _taskId, ...changes } = args;
      const input = appSessionScoped ? { ...changes, workspaceId: context.workspaceId } : args;
      const updated = await this.commands.updateTask(context.userId, id, input, context);
      return { id: updated.task?.id || id };
    }
    throw createHostMethodNotFound(`tasks.${operation}`);
  }

  private attachments(context: PluginExecutionContext, operation: string, args: JsonObject): unknown {
    if (operation === "inspect") return this.inspectResource(context, { type: "attachment", id: requireString(args.id, "id") });
    const db = getDb();
    if (operation === "get") {
      const row = db.prepare("SELECT id,noteId,filename,mimeType,size,createdAt FROM attachments WHERE id=?").get(requireString(args.id ?? args.attachmentId, "attachmentId")) as JsonObject | undefined;
      if (!row || !hasPermission(resolveNotePermission(row.noteId, context.userId).permission, "read")) forbidden("无权读取该附件");
      return row;
    }
    if (operation === "list") {
      const rows = db.prepare("SELECT id,noteId,filename,mimeType,size,createdAt FROM attachments ORDER BY createdAt DESC LIMIT 500").all() as JsonObject[];
      return rows.filter((row) => hasPermission(resolveNotePermission(row.noteId, context.userId).permission, "read")).slice(0, Math.max(1, Math.min(100, Number(args.limit) || 50)));
    }
    throw createHostMethodNotFound(`attachments.${operation}`);
  }

  private async diary(context: PluginExecutionContext, operation: string, args: JsonObject): Promise<unknown> {
    const db = getDb();
    if (operation === "get") {
      const row = db.prepare("SELECT id,userId,workspaceId,contentText,mood,images,media,createdAt FROM diaries WHERE id=?")
        .get(requireString(args.id ?? args.diaryId, "diaryId")) as JsonObject | undefined;
      if (!row || (row.userId !== context.userId && !allowedWorkspace(row.workspaceId, context.userId))) forbidden("无权读取该日记");
      return row;
    }
    if (operation === "list") {
      const rows = db.prepare("SELECT id,userId,workspaceId,contentText,mood,images,media,createdAt FROM diaries ORDER BY createdAt DESC LIMIT 500").all() as JsonObject[];
      return rows.filter((row) => row.userId === context.userId || allowedWorkspace(row.workspaceId, context.userId)).slice(0, Math.max(1, Math.min(100, Number(args.limit) || 50)));
    }
    if (operation === "create") {
      const workspaceId = typeof args.workspaceId === "string" && args.workspaceId ? args.workspaceId : null;
      if (!allowedWorkspace(workspaceId, context.userId, true)) forbidden("无权在该工作区创建日记");
      const created = await this.commands.createDiary(context.userId, workspaceId, {
        contentText: String(args.contentText || ""),
        mood: String(args.mood || ""),
        media: Array.isArray(args.media) ? args.media : [],
        images: Array.isArray(args.images) ? args.images : [],
        ...(args.createdAt ? { createdAt: args.createdAt } : {}),
      }, context);
      return { id: created.id };
    }
    throw createHostMethodNotFound(`diary.${operation}`);
  }

  private async mindmaps(context: PluginExecutionContext, operation: string, args: JsonObject): Promise<unknown> {
    ensureMindmapSchema();
    const db = getDb();
    if (operation === "get") {
      const row = db.prepare("SELECT * FROM mindmaps WHERE id=?").get(requireString(args.id ?? args.mindmapId, "mindmapId")) as JsonObject | undefined;
      if (!row || (row.userId !== context.userId && !allowedWorkspace(row.workspaceId, context.userId))) forbidden("无权读取该思维导图");
      return row;
    }
    if (operation === "list") {
      const rows = db.prepare("SELECT id,userId,workspaceId,title,starred,folderId,createdAt,updatedAt FROM mindmaps ORDER BY updatedAt DESC LIMIT 500").all() as JsonObject[];
      return rows.filter((row) => row.userId === context.userId || allowedWorkspace(row.workspaceId, context.userId)).slice(0, Math.max(1, Math.min(100, Number(args.limit) || 50)));
    }
    if (operation === "create") {
      const workspaceId = typeof args.workspaceId === "string" && args.workspaceId ? args.workspaceId : null;
      if (!allowedWorkspace(workspaceId, context.userId, true)) forbidden("无权在该工作区创建思维导图");
      const title = String(args.title || "无标题导图");
      const data = args.data ?? { root: { id: "root", text: title, children: [] } };
      const created = await this.commands.createMindmap(context.userId, workspaceId, { title, data }, context);
      return { id: created.id };
    }
    if (operation === "update") {
      const id = requireString(args.id ?? args.mindmapId, "mindmapId");
      const row = db.prepare("SELECT * FROM mindmaps WHERE id=?").get(id) as JsonObject | undefined;
      if (!row || (row.userId !== context.userId && !allowedWorkspace(row.workspaceId, context.userId, true))) forbidden("无权修改该思维导图");
      const updated = await this.commands.updateMindmap(context.userId, id, args, context);
      return { id: updated.id || id };
    }
    throw createHostMethodNotFound(`mindmaps.${operation}`);
  }

  private storage(context: PluginExecutionContext, operation: string, args: JsonObject): unknown {
    const db = getDb();
    const scopeType = args.scopeType === "workspace" ? "workspace" : "user";
    const scopeId = scopeType === "workspace" ? requireString(args.scopeId ?? context.workspaceId, "workspace scopeId") : context.userId;
    if (scopeType === "workspace" && !allowedWorkspace(scopeId, context.userId, operation !== "get")) forbidden("无权访问该工作区插件存储");
    const key = requireString(args.key, "key");
    const v3 = this.registry.get(context.pluginId)?.apiVersion === 3;
    if (v3 && key.startsWith(COLLECTION_PREFIX)) forbidden("集合数据只能通过 data API 访问", "PLUGIN_DATA_INVALID");
    if (Buffer.byteLength(key) > 200) throw new Error("storage key 过长");
    if (operation === "get") {
      const row = db.prepare("SELECT value FROM plugin_storage WHERE pluginId=? AND scopeType=? AND scopeId=? AND key=?")
        .get(context.pluginId, scopeType, scopeId, key) as { value: string } | undefined;
      return row ? JSON.parse(row.value) : null;
    }
    if (operation === "set") {
      const value = JSON.stringify(args.value);
      const maxValueBytes = Math.max(256 * 1024, v3 ? pluginDataLimitsV3().recordBytes : 0);
      if (Buffer.byteLength(value) > maxValueBytes) throw new Error(`plugin storage value 超过 ${maxValueBytes / 1024}KB`);
      const write = () => {
        if (v3) checkPluginStorageQuota({ ...context, workspaceId: scopeType === "workspace" ? scopeId : null }, key, value);
        db.prepare(`INSERT INTO plugin_storage(pluginId,scopeType,scopeId,key,value,updatedAt) VALUES (?,?,?,?,?,?)
          ON CONFLICT(pluginId,scopeType,scopeId,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt`)
          .run(context.pluginId, scopeType, scopeId, key, value, new Date().toISOString());
        return { success: true };
      };
      return v3 ? db.transaction(write)() : write();
    }
    if (operation === "delete") {
      db.prepare("DELETE FROM plugin_storage WHERE pluginId=? AND scopeType=? AND scopeId=? AND key=?")
        .run(context.pluginId, scopeType, scopeId, key);
      return { success: true };
    }
    throw createHostMethodNotFound(`storage.${operation}`);
  }

  private async external(
    context: PluginExecutionContext,
    operation: string,
    args: JsonObject,
    methodPermission: PermissionRow | null,
  ): Promise<unknown> {
    if (operation !== "fetch") throw createHostMethodNotFound(`external.${operation}`);
    if (!methodPermission) {
      throw Object.assign(new Error("external.fetch 合同缺少方法权限"), { code: "HOST_METHOD_UNSUPPORTED" });
    }
    let config: { hosts?: string[]; allowLocalHttp?: boolean; allowAnyHost?: boolean };
    try {
      config = JSON.parse(methodPermission.configJson || "{}") as { hosts?: string[]; allowLocalHttp?: boolean; allowAnyHost?: boolean };
    } catch {
      forbidden("external.fetch 白名单配置无效", "EXTERNAL_FETCH_DENIED");
    }
    const trustedHeaders: Record<string, string> = {};
    if (args.connection) {
      this.permissions.require(context.pluginId, requireV2CombinationPermission("secrets:use"));
      const connectionId = String(args.connection);
      const record = this.registry.get(context.pluginId);
      const manifest = record ? JSON.parse(record.manifestJson) as PluginManifest : undefined;
      const connection = manifest && pluginManifestConnections(manifest).find((item) => item.id === connectionId);
      if (!connection) forbidden(`Manifest 未声明 Connection: ${connectionId}`, "INVALID_ARGUMENT");
      const secret = this.secrets.get(context.pluginId, context.userId, connectionId);
      if (connection.type === "bearer") trustedHeaders.Authorization = `Bearer ${secret}`;
      else if (connection.type === "api-key-header") trustedHeaders[connection.headerName || "X-API-Key"] = secret;
      else trustedHeaders.Authorization = `Basic ${Buffer.from(secret, "utf8").toString("base64")}`;
    }

    const requestHeaders: Record<string, unknown> = args.headers && typeof args.headers === "object" && !Array.isArray(args.headers)
      ? { ...(args.headers as Record<string, unknown>) }
      : {};
    let body: unknown = args.body;
    if (args.multipartFile !== undefined) {
      if (!args.multipartFile || typeof args.multipartFile !== "object" || Array.isArray(args.multipartFile)) {
        forbidden("multipartFile 参数无效", "INVALID_ARGUMENT");
      }
      const mp = args.multipartFile as Record<string, unknown>;
      const handle = requireString(mp.handle, "multipartFile.handle");
      const staged = readStagedPluginUpload(handle, context.pluginId, context.userId);
      const extraFields: Record<string, string | number | boolean> = {};
      if (mp.extraFields && typeof mp.extraFields === "object" && !Array.isArray(mp.extraFields)) {
        for (const [key, val] of Object.entries(mp.extraFields as Record<string, unknown>)) {
          if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
            extraFields[key] = val;
          }
        }
      }
      const built = buildMultipartFormData({
        fieldName: typeof mp.fieldName === "string" && mp.fieldName.trim() ? mp.fieldName.trim() : "file",
        filename: typeof mp.filename === "string" && mp.filename.trim() ? mp.filename.trim() : staged.filename,
        contentType: typeof mp.contentType === "string" && mp.contentType.trim() ? mp.contentType.trim() : staged.mimeType,
        buffer: staged.buffer,
        extraFields,
      });
      body = built.body;
      for (const key of Object.keys(requestHeaders)) {
        if (key.toLowerCase() === "content-type") delete requestHeaders[key];
      }
      requestHeaders["Content-Type"] = built.contentType;
    } else if (typeof args.binaryBodyHandle === "string" && args.binaryBodyHandle.trim()) {
      const staged = readStagedPluginUpload(args.binaryBodyHandle.trim(), context.pluginId, context.userId);
      body = staged.buffer;
      if (!Object.keys(requestHeaders).some((key) => key.toLowerCase() === "content-type")) {
        requestHeaders["Content-Type"] = staged.mimeType;
      }
    }

    // Open mode does not limit plugins to declared hosts, public addresses or HTTPS.
    const allowLocalHttp = config.allowLocalHttp === true || isPluginOpenMode();
    const allowAnyHost = config.allowAnyHost === true || isPluginOpenMode();
    return await secureExternalFetch({
      url: requireString(args.url, "url"),
      method: typeof args.method === "string" ? args.method : undefined,
      headers: requestHeaders as ExternalFetchRequest["headers"],
      body,
      trustedHeaders,
    }, {
      allowedHosts: Array.isArray(config.hosts) ? config.hosts.filter((host): host is string => typeof host === "string") : [],
      timeoutMs: typeof args.timeoutMs === "number" && Number.isSafeInteger(args.timeoutMs)
        ? Math.max(1_000, Math.min(30_000, args.timeoutMs))
        : 20_000,
      maxRedirects: 5,
      maxResponseBytes: 2 * 1024 * 1024,
      allowInsecureHttp: allowLocalHttp,
      allowPrivateNetworks: allowLocalHttp,
      allowAnyHost,
    });
  }

  private async ai(context: PluginExecutionContext, operation: string, args: JsonObject): Promise<{ text: string }> {
    if (operation !== "chat") throw createHostMethodNotFound(`ai.${operation}`);
    if (!Array.isArray(args.messages) || args.messages.length === 0 || args.messages.length > 50) {
      forbidden("messages 必须是非空数组（最多 50 条）", "INVALID_ARGUMENT");
    }
    const messages: ChatMessage[] = [];
    for (const entry of args.messages) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        forbidden("messages 元素无效", "INVALID_ARGUMENT");
      }
      const role = String((entry as Record<string, unknown>).role || "");
      const content = (entry as Record<string, unknown>).content;
      if (!["system", "user", "assistant"].includes(role) || typeof content !== "string" || !content.trim()) {
        forbidden("messages 必须包含合法的 role 与非空 content", "INVALID_ARGUMENT");
      }
      messages.push({ role: role as ChatMessage["role"], content });
    }
    const settings = resolveUserChatSettings(context.userId);
    if (!settings.ai_api_url || !hasAIAuth(settings)) {
      throw Object.assign(new Error("请先在设置中配置 AI 模型"), { code: "PLUGIN_AI_NOT_CONFIGURED" });
    }
    const temperature = typeof args.temperature === "number" && Number.isFinite(args.temperature)
      ? Math.max(0, Math.min(2, args.temperature))
      : 0.7;
    const max_tokens = typeof args.maxTokens === "number" && Number.isSafeInteger(args.maxTokens)
      ? Math.max(64, Math.min(16000, args.maxTokens))
      : 4000;
    const timeout_ms = typeof args.timeoutMs === "number" && Number.isSafeInteger(args.timeoutMs)
      ? Math.max(5_000, Math.min(120_000, args.timeoutMs))
      : 60_000;
    const text = await callAIChat(settings, messages, { temperature, max_tokens, timeout_ms });
    return { text };
  }
}
