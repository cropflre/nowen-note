/**
 * Resident runtime for API V4 ("unrestricted") plugins.
 *
 * Plugin code runs inside the Nowen process with full trust. Two rules still hold:
 * - Core data (notes, notebooks, tasks, tags, attachments...) is reached through ctx.api.fetch, i.e. the same routes the
 *   UI uses, so ACL, versions, indexes and Sync V2 keep working. A plugin's own data lives in plugins-data/<id>/.
 * - A failing plugin must not take Nowen down: every call into plugin code is guarded, and stray errors are traced back to
 *   the plugin through AsyncLocalStorage.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import nodeModule from "node:module";
import path from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import cronParser from "cron-parser";
import { Hono, type Context } from "hono";
import { getMimeType } from "hono/utils/mime";
import { eventPublisher, MAX_EVENT_DEPTH } from "../automation/eventPublisher.js";
import type { NowenEvent } from "../automation/types.js";
import { getDb } from "../db/schema.js";
import { IDENTITY_HEADERS, signLoginToken } from "../lib/auth-security.js";
import { compatibilityInputFromRecord } from "./extensionCompatibility.js";
import { ExtensionPolicy } from "./extensionPolicy.js";
import { PluginRegistry } from "./registry.js";
import { CONTRIBUTIONS_NOT_IN_V4, type PluginManifestV4, type PluginRegistryRecord } from "./types.js";

export interface UnrestrictedMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, meta: { userId: string }) => Promise<unknown>;
}

/** Passed to `register(ctx)` of a V4 server entry. Everything registered through it is undone on unload. */
export interface UnrestrictedServerContext {
  pluginId: string;
  version: string;
  pluginDir: string;
  /** The plugin's own directory for files. */
  dataDir: string;
  /** The plugin's own SQLite database, opened on first use. */
  db: Database.Database;
  /** Mounted at /api/ext/:pluginId/*. Routes below /public/ are reachable without login and carry no identity. */
  router: Hono;
  api: {
    /**
     * Calls a Nowen HTTP API in-process with full authentication and ACL. Acts for the user of the current request or
     * event, for whoever installed the plugin in background work, or for `userId` when given.
     */
    fetch(path: string, init?: RequestInit & { userId?: string }): Promise<Response>;
  };
  events: {
    /** Pattern: "note.created", "note.*" or "*". */
    on(eventPattern: string, handler: (event: Record<string, unknown>) => void | Promise<void>): () => void;
    /** Reaches the event handlers of loaded plugins only: nothing is stored and no workflow is triggered. */
    emit(eventName: string, payload: Record<string, unknown>): void;
  };
  scheduler: {
    /** A run that is still in progress is not started again. */
    setInterval(fn: () => void | Promise<void>, ms: number): () => void;
    cron(expression: string, fn: () => void | Promise<void>, options?: { timezone?: string }): () => void;
  };
  mcp: { registerTool(def: UnrestrictedMcpTool): () => void };
  logger: Pick<Console, "info" | "warn" | "error" | "debug">;
  onDispose(fn: () => void | Promise<void>): void;
}

interface PluginInstance {
  id: string;
  version: string;
  checksum: string;
  installedBy: string | null;
  manifest: PluginManifestV4;
  root: string;
  nonce: number;
  router: Hono;
  db: Database.Database | null;
  /** Timers, event subscriptions and MCP tools. */
  cleanups: Set<() => void>;
  disposers: Array<() => void | Promise<void>>;
  /** Aborted on unload. */
  lifetime: AbortController;
}

/** What plugin code is currently running for. */
interface PluginScope {
  instance: PluginInstance;
  /** undefined: background work; null: an anonymous request to a public route. */
  userId?: string | null;
  depth: number;
  correlationId?: string;
  causationId?: string;
  /** Set while an MCP tool runs: Nowen APIs are called with the caller's API token, so its scopes and grants apply. */
  apiToken?: { bearer: string; allowWrite: boolean };
}

const REGISTER_TIMEOUT_MS = 30_000;
const DISPOSE_TIMEOUT_MS = 5_000;
/** setTimeout and setInterval treat anything above this as 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;
const INTERNAL_ORIGIN = "http://nowen.internal";
/** lastError while a server entry is loading: still there on the next start means the load killed the process. */
const LOADING_MARK = "正在加载";

// Preserve native ESM import when the backend is compiled/bundled to CommonJS.
const importEsm = new Function("url", "return import(url)") as (url: string) => Promise<{
  register?: (ctx: UnrestrictedServerContext) => unknown;
  dispose?: () => void | Promise<void>;
}>;

export function getPluginDataRoot(): string {
  return path.join(process.env.ELECTRON_USER_DATA || path.join(process.cwd(), "data"), "plugins-data");
}

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  try { return await Promise.race([task, expired]); }
  finally { clearTimeout(timer); }
}

/** Ends an event stream when its plugin is unloaded, so clients reconnect to the new code instead of listening to the old. */
function endWithPlugin(response: Response, signal: AbortSignal): Response {
  if (!response.body || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) return response;
  const reader = response.body.getReader();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stop = () => {
        try { controller.close(); } catch { /* already over */ }
        void reader.cancel().catch(() => undefined);
      };
      if (signal.aborted) stop(); // Unloaded while the handler was still preparing its answer.
      else signal.addEventListener("abort", stop, { once: true });
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (signal.aborted) return;
      if (!done) return controller.enqueue(value);
      signal.removeEventListener("abort", stop);
      controller.close();
    },
    cancel(reason) {
      signal.removeEventListener("abort", stop);
      return reader.cancel(reason);
    },
  });
  return new Response(body, response);
}

/**
 * Assets are public, like Nowen's own frontend files: import() and <link> cannot send a login token. So only what a page
 * needs is served, i.e. assetsDir and the directories of the frontend entry, styles and app pages; never server code,
 * manifest.json or dotfiles.
 */
function resolveAsset(record: PluginRegistryRecord, requested: string): string | null {
  const { entries, icon, contributes } = JSON.parse(record.manifestJson) as PluginManifestV4;
  const assetsDir = entries.assetsDir || "assets";
  const files = [entries.frontend, ...(entries.styles || []), ...(contributes?.appPages || []).map((page) => page.entry)].filter((file): file is string => Boolean(file));
  const directories = [assetsDir, ...files.map((file) => path.posix.dirname(file)).filter((directory) => directory !== ".")];
  const serverDir = entries.server ? path.posix.dirname(entries.server) : ".";
  const isPublic = (file: string) => {
    if (file === entries.server) return false;
    if (serverDir !== "." && !directories.includes(serverDir) && file.startsWith(`${serverDir}/`)) return false;
    return file === icon || files.includes(file) || directories.some((directory) => file.startsWith(`${directory}/`));
  };
  const relative = requested.replace(/^~\d+\//, "");
  if (relative.split("/").some((segment) => !segment || segment.startsWith(".") || /[\\:\0]/.test(segment))) return null;
  try {
    const root = fs.realpathSync.native(record.installedPath);
    for (const file of [relative, `${assetsDir}/${relative}`]) {
      if (!isPublic(file) || !fs.existsSync(path.join(root, file))) continue;
      // The real location must be the requested one: rules out symlinks and case variants that would dodge the checks above.
      const real = fs.realpathSync.native(path.join(root, file));
      if (path.relative(root, real).split(path.sep).join("/").normalize() === file.normalize() && fs.statSync(real).isFile()) return real;
    }
  } catch { /* plugin directory is gone */ }
  return null;
}

export class UnrestrictedPluginHost {
  private readonly registry = new PluginRegistry();
  private readonly policy = new ExtensionPolicy();
  private readonly scopes = new AsyncLocalStorage<PluginScope>();
  private readonly instances = new Map<string, PluginInstance>();
  /** One load or unload at a time per plugin. */
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly nonces = new Map<string, number>();
  /** file:// prefixes of plugin directories whose modules are reloadable. */
  private readonly moduleRoots = new Set<string>();
  private readonly subscriptions = new Set<{ instance: PluginInstance; pattern: string; handler: (event: Record<string, unknown>) => void | Promise<void> }>();
  private readonly tools = new Map<string, UnrestrictedMcpTool & { pluginId: string }>();
  private dispatch: ((request: Request) => Response | Promise<Response>) | null = null;
  private prepared = false;

  /** Called once the HTTP app is ready: ctx.api.fetch goes through it, and enabled plugins start. */
  async start(dispatch: (request: Request) => Response | Promise<Response>): Promise<void> {
    this.dispatch = dispatch;
    // One after the other: if a plugin kills the process while it loads, only that plugin is left out of the next start.
    let previous: Promise<void> | undefined;
    for (const record of this.registry.list()) {
      if (record.apiVersion !== 4) continue;
      if (record.lastError === LOADING_MARK) {
        this.registry.setStatus(record.id, record.status === "enabled" ? "error" : record.status, "Nowen 上次在加载此插件时异常退出，本次启动没有加载它；确认无误后可重新加载");
        continue;
      }
      // An error may have been temporary, so every start tries again.
      if (record.status === "error" && this.isAllowed(record)) this.registry.setStatus(record.id, "enabled");
      previous = this.reconcile(record.id, previous);
    }
    await previous;
  }

  /** Loads this exact version; throws if register() fails, leaving nothing running. */
  load(record: PluginRegistryRecord): Promise<void> {
    return this.enqueue(record.id, async () => {
      await this.stop(record.id);
      await this.run(record);
    });
  }

  unload(pluginId: string): Promise<void> {
    return this.enqueue(pluginId, () => this.stop(pluginId));
  }

  /** Fresh code for an enabled plugin, or another try for one that failed to start. The registry records the outcome. */
  reload(pluginId: string): Promise<void> {
    return this.enqueue(pluginId, async () => {
      await this.stop(pluginId);
      const record = this.registry.get(pluginId);
      if (!record) return;
      try {
        this.policy.assertAllowed(compatibilityInputFromRecord(record));
        await this.run(record);
        this.registry.setStatus(pluginId, "enabled");
      } catch (error) {
        this.registry.setStatus(pluginId, "error", messageOf(error));
        throw error;
      }
    });
  }

  /** Brings what is running in line with the registry, which status changes, policies, advisories and rollbacks may have moved. */
  reconcile(pluginId: string, after?: Promise<void>): Promise<void> {
    return this.enqueue(pluginId, async () => {
      await after;
      const record = this.registry.get(pluginId);
      if (!record || !this.isRunnable(record)) return this.stop(pluginId);
      const instance = this.instances.get(pluginId);
      if (instance && instance.version === record.version && instance.checksum === record.checksum) return;
      await this.stop(pluginId);
      try { await this.run(record); }
      catch (error) { this.registry.setStatus(pluginId, "error", messageOf(error)); }
    });
  }

  async disposeAll(timeoutMs = DISPOSE_TIMEOUT_MS): Promise<void> {
    const ids = new Set([...this.instances.keys(), ...this.queues.keys()]);
    await withTimeout(Promise.all([...ids].map((id) => this.enqueue(id, () => this.stop(id, timeoutMs)))), timeoutMs, "插件没有在限定时间内停止")
      .catch((error) => console.warn("[plugins]", messageOf(error)));
    // Leaving on purpose while a plugin is still loading is not a crash.
    try { getDb().prepare("UPDATE plugin_registry SET lastError=NULL WHERE lastError=?").run(LOADING_MARK); } catch { /* database closed or just replaced by a backup */ }
  }

  /** Enabled plugins for the frontend loader. Waits for loads in progress, so a page opened during startup misses none. */
  async frontendManifest(): Promise<Array<Record<string, unknown>>> {
    await Promise.all(this.queues.values());
    return this.registry.list().flatMap((record) => {
      const instance = this.instances.get(record.id);
      if (!instance || !this.isRunnable(record)) return [];
      const assetsBaseUrl = `/api/ext-assets/${record.id}/`;
      // The nonce is a path segment, not a query: relative imports inside the entry then get fresh URLs after a reload too.
      const versioned = (file: string) => `${assetsBaseUrl}~${instance.nonce}/${file.split("/").map(encodeURIComponent).join("/")}`;
      const { frontend, styles = [] } = instance.manifest.entries;
      return [{
        id: record.id, name: record.name, version: record.version,
        frontendUrl: frontend ? versioned(frontend) : null, styleUrls: styles.map(versioned), assetsBaseUrl, reloadNonce: instance.nonce,
      }];
    });
  }

  /** Changes with every (re)load; null while the plugin is not running. */
  reloadNonce(pluginId: string): number | null {
    return this.instances.get(pluginId)?.nonce ?? null;
  }

  /** Tools registered by loaded plugins. */
  mcpTools(): Array<UnrestrictedMcpTool & { pluginId: string }> {
    return [...this.tools.values()];
  }

  /**
   * Runs a plugin's MCP tool for the owner of an API token. ctx.api.fetch inside it presents that token, not a session,
   * so the token's scopes and notebook grants and the read-only setting of MCP limit what the tool can do in Nowen.
   */
  async callMcpTool(name: string, args: Record<string, unknown>, caller: { userId: string; bearer: string; allowWrite: boolean }): Promise<unknown> {
    const tool = this.tools.get(name);
    const instance = tool && this.instances.get(tool.pluginId);
    if (!tool || !instance) throw coded("PLUGIN_MCP_TOOL_NOT_FOUND", `MCP 工具 ${name} 不存在`);
    const scope: PluginScope = { instance, userId: caller.userId, depth: 0, apiToken: { bearer: caller.bearer, allowWrite: caller.allowWrite } };
    return this.scopes.run(scope, async () => {
      try { return await tool.handler(args, { userId: caller.userId }); }
      catch (error) { this.report(instance, `MCP 工具 ${name} `, error); throw error; }
    });
  }

  /** Behind the login middleware. */
  readonly handleExtRequest = (c: Context): Promise<Response> => this.handle(c, false);
  /** /api/ext/:pluginId/public/*, mounted before the login middleware. */
  readonly handlePublicRequest = (c: Context): Promise<Response> => this.handle(c, true);

  readonly handleAssetRequest = (c: Context): Response => {
    const prefix = `/api/ext-assets/${c.req.param("pluginId")}/`;
    const { pathname } = new URL(c.req.url);
    const record = pathname.startsWith(prefix) ? this.registry.get(c.req.param("pluginId") || "") : undefined;
    let file: string | null = null;
    try { if (record && this.isRunnable(record)) file = resolveAsset(record, decodeURIComponent(pathname.slice(prefix.length))); }
    catch { /* malformed escape sequence */ }
    if (!file) return c.json({ success: false, code: "PLUGIN_ASSET_NOT_FOUND", error: "插件资源不存在" }, 404);
    const stat = fs.statSync(file);
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const headers = {
      "Content-Type": getMimeType(file) || "application/octet-stream", "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache", ETag: etag,
    };
    if (c.req.header("If-None-Match")?.split(",").some((value) => value.trim() === etag)) return new Response(null, { status: 304, headers });
    if (c.req.method === "HEAD") return new Response(null, { headers });
    return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, { headers });
  };

  private async handle(c: Context, anonymous: boolean): Promise<Response> {
    const pluginId = c.req.param("pluginId") || "";
    const prefix = `/api/ext/${pluginId}`;
    const url = new URL(c.req.url);
    // Hono matches the raw path but the URL parser resolves "..": check the path the plugin will really receive, or
    // /public/../private would reach a protected route without login.
    const inside = anonymous ? url.pathname.startsWith(`${prefix}/public/`) : url.pathname === prefix || url.pathname.startsWith(`${prefix}/`);
    if (inside) await this.queues.get(pluginId);
    const record = inside ? this.registry.get(pluginId) : undefined;
    const instance = this.instances.get(pluginId);
    if (!record || !instance || !this.isRunnable(record)) return c.json({ success: false, code: "PLUGIN_NOT_ENABLED", error: "插件不存在或未启用" }, 404);
    url.pathname = url.pathname.slice(prefix.length) || "/";
    const request = new Request(url, c.req.raw);
    if (anonymous) for (const name of IDENTITY_HEADERS) request.headers.delete(name);
    const scope: PluginScope = {
      instance, userId: request.headers.get("X-User-Id"),
      depth: Math.max(0, Math.floor(Number(request.headers.get("X-Nowen-Event-Depth")) || 0)),
      correlationId: request.headers.get("X-Nowen-Correlation-Id") || undefined,
    };
    return this.scopes.run(scope, async () => {
      try { return endWithPlugin(await instance.router.fetch(request), instance.lifetime.signal); }
      catch (error) { return this.failure(instance, error); }
    });
  }

  private failure(instance: PluginInstance, error: unknown): Response {
    // A Hono HTTPException is a deliberate answer, not a fault.
    const deliberate = (error as { getResponse?: () => Response } | null)?.getResponse?.();
    if (deliberate) return deliberate;
    this.report(instance, "处理请求", error);
    const anonymous = this.scopes.getStore()?.userId === null;
    return Response.json({ success: false, code: "PLUGIN_RUNTIME_ERROR", error: anonymous ? "插件运行出错" : messageOf(error) }, { status: 500 });
  }

  private isAllowed(record: PluginRegistryRecord): boolean {
    return record.apiVersion === 4 && this.policy.resolve(compatibilityInputFromRecord(record)).allowed;
  }

  private isRunnable(record: PluginRegistryRecord): boolean {
    return record.status === "enabled" && this.isAllowed(record);
  }

  private enqueue<T>(pluginId: string, task: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(pluginId) || Promise.resolve()).then(task);
    const settled = result.catch(() => undefined).then(() => { if (this.queues.get(pluginId) === settled) this.queues.delete(pluginId); });
    this.queues.set(pluginId, settled);
    return result;
  }

  private async run(record: PluginRegistryRecord): Promise<void> {
    const manifest = JSON.parse(record.manifestJson) as PluginManifestV4;
    const nonce = Math.max((this.nonces.get(record.id) || 0) + 1, Date.now());
    this.nonces.set(record.id, nonce);
    const instance: PluginInstance = {
      id: record.id, version: record.version, checksum: record.checksum, installedBy: record.installedBy, manifest, nonce,
      root: fs.realpathSync.native(record.installedPath), router: new Hono(), db: null,
      cleanups: new Set(), disposers: [], lifetime: new AbortController(),
    };
    instance.router.onError((error) => this.failure(instance, error));
    if (manifest.entries.server) {
      this.prepareProcess();
      this.moduleRoots.add(pathToFileURL(instance.root + path.sep).href);
      for (const file of Object.keys(require.cache)) if (file.startsWith(instance.root + path.sep)) delete require.cache[file];
      getDb().prepare("UPDATE plugin_registry SET lastError=? WHERE id=?").run(LOADING_MARK, record.id);
      try {
        await this.scopes.run({ instance, depth: 0 }, () => withTimeout((async () => {
          const module = await importEsm(`${pathToFileURL(path.join(instance.root, manifest.entries.server!)).href}?v=${nonce}`);
          if (typeof module.register !== "function") throw new Error(`${manifest.entries.server} 没有导出 register(ctx)`);
          if (typeof module.dispose === "function") instance.disposers.push(() => module.dispose!());
          await module.register(this.createContext(instance));
        })(), REGISTER_TIMEOUT_MS, `register() 在 ${REGISTER_TIMEOUT_MS / 1000} 秒内没有完成`));
      } catch (error) {
        this.report(instance, "启动", error);
        await this.close(instance);
        throw Object.assign(coded("PLUGIN_RUNTIME_ERROR", `插件启动失败: ${messageOf(error)}`), { cause: error });
      } finally {
        getDb().prepare("UPDATE plugin_registry SET lastError=NULL WHERE id=? AND lastError=?").run(record.id, LOADING_MARK);
      }
    }
    const ignored = CONTRIBUTIONS_NOT_IN_V4.filter((key) => manifest.contributes?.[key]?.length);
    if (ignored.length) console.warn(`[plugin:${instance.id}] API V4 没有 Action 和 V3 页面，以下声明不会生效: ${ignored.join(", ")}`);
    this.instances.set(record.id, instance);
  }

  private async stop(pluginId: string, timeoutMs?: number): Promise<void> {
    const instance = this.instances.get(pluginId);
    if (!instance) return;
    this.instances.delete(pluginId);
    await this.close(instance, timeoutMs);
  }

  private async close(instance: PluginInstance, timeoutMs = DISPOSE_TIMEOUT_MS): Promise<void> {
    const cleanUp = () => { for (const cleanup of [...instance.cleanups]) cleanup(); instance.cleanups.clear(); };
    cleanUp(); // Nothing new may start while the plugin shuts down.
    await this.scopes.run({ instance, depth: 0 }, () => withTimeout((async () => {
      for (const dispose of instance.disposers.reverse()) {
        try { await dispose(); } catch (error) { this.report(instance, "清理", error); }
      }
    })(), timeoutMs, `没有在 ${timeoutMs} 毫秒内清理完成`).catch((error) => this.report(instance, "清理", error)));
    instance.lifetime.abort();
    cleanUp();
    try { instance.db?.close(); } catch (error) { this.report(instance, "关闭数据库", error); }
  }

  private createContext(instance: PluginInstance): UnrestrictedServerContext {
    const dataRoot = path.join(getPluginDataRoot(), instance.id);
    const dataDir = path.join(dataRoot, "files");
    fs.mkdirSync(dataDir, { recursive: true });
    const assertLoaded = () => { if (instance.lifetime.signal.aborted) throw coded("PLUGIN_UNLOADED", "插件已卸载或重新加载，旧的 ctx 不能再使用"); };
    const track = (cleanup: () => void) => {
      instance.cleanups.add(cleanup);
      return () => { if (instance.cleanups.delete(cleanup)) cleanup(); };
    };
    const job = (what: string, fn: () => void | Promise<void>) => {
      let running = false;
      return () => {
        if (running) return;
        running = true;
        void this.background({ instance, depth: 0 }, what, fn).finally(() => { running = false; });
      };
    };
    const log = (level: "info" | "warn" | "error" | "debug") => (...args: unknown[]) => console[level](`[plugin:${instance.id}]`, ...args);
    return {
      pluginId: instance.id,
      version: instance.version,
      pluginDir: instance.root,
      dataDir,
      get db() {
        assertLoaded();
        if (!instance.db) {
          instance.db = new Database(path.join(dataRoot, "plugin.db"));
          instance.db.pragma("journal_mode = WAL");
        }
        return instance.db;
      },
      router: instance.router,
      api: { fetch: async (target, init) => { assertLoaded(); return this.callApi(instance, target, init); } },
      events: {
        on: (pattern, handler) => {
          assertLoaded();
          const subscription = { instance, pattern, handler };
          this.subscriptions.add(subscription);
          return track(() => this.subscriptions.delete(subscription));
        },
        emit: (type, payload) => {
          assertLoaded();
          const scope = this.scopes.getStore();
          const depth = this.nextDepth(scope);
          const id = crypto.randomUUID();
          const event: NowenEvent = {
            id, type, apiVersion: 1, occurredAt: new Date().toISOString(), actor: { userId: scope?.userId || "system" },
            scope: { type: "personal" }, resource: { type: "plugin", id: instance.id }, data: structuredClone(payload),
            metadata: { source: "plugin", sourceId: instance.id, correlationId: scope?.correlationId || id, ...(scope?.causationId ? { causationId: scope.causationId } : {}), depth },
          };
          setImmediate(() => this.deliver(event));
        },
      },
      scheduler: {
        setInterval: (fn, ms) => {
          assertLoaded();
          if (!(ms >= 1 && ms <= MAX_TIMER_MS)) throw new RangeError(`间隔必须在 1 到 ${MAX_TIMER_MS} 毫秒之间，更长的周期请用 cron`);
          const timer = setInterval(job("定时任务", fn), ms).unref();
          return track(() => clearInterval(timer));
        },
        cron: (expression, fn, options = {}) => {
          assertLoaded();
          const next = () => cronParser.parseExpression(expression, { currentDate: new Date(), tz: options.timezone }).next().getTime();
          const tick = job("定时任务", fn);
          let timer: NodeJS.Timeout;
          const arm = (at: number) => {
            timer = setTimeout(() => {
              if (Date.now() < at) return arm(at); // Woke early, or the run is further away than one timer can wait.
              arm(next());
              tick();
            }, Math.min(Math.max(at - Date.now(), 0), MAX_TIMER_MS)).unref();
          };
          arm(next()); // An invalid expression throws here, while the plugin is registering.
          return track(() => clearTimeout(timer));
        },
      },
      mcp: {
        registerTool: (tool) => {
          assertLoaded();
          if (!/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) || tool.name.startsWith("nowen_")) throw coded("PLUGIN_MCP_TOOL_INVALID", "MCP 工具名只能包含字母、数字、_ 和 -，且不能以 nowen_ 开头");
          if (typeof tool.handler !== "function" || !tool.inputSchema || typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema)) throw coded("PLUGIN_MCP_TOOL_INVALID", "MCP 工具需要 handler 函数和 JSON Schema 对象 inputSchema");
          if (this.tools.has(tool.name)) throw coded("PLUGIN_MCP_TOOL_CONFLICT", `MCP 工具 ${tool.name} 已被 ${this.tools.get(tool.name)!.pluginId} 注册`);
          this.tools.set(tool.name, { ...tool, pluginId: instance.id });
          return track(() => this.tools.delete(tool.name));
        },
      },
      logger: { info: log("info"), warn: log("warn"), error: log("error"), debug: log("debug") },
      onDispose: (fn) => { assertLoaded(); instance.disposers.push(fn); },
    };
  }

  private async callApi(instance: PluginInstance, target: string, init: RequestInit & { userId?: string } = {}): Promise<Response> {
    if (!this.dispatch) throw coded("PLUGIN_API_UNAVAILABLE", "Nowen 还没有启动完成");
    const url = new URL(target, INTERNAL_ORIGIN);
    if (!target.startsWith("/") || url.origin !== INTERNAL_ORIGIN) throw coded("PLUGIN_API_PATH_INVALID", "ctx.api.fetch 只接受以 / 开头的站内路径");
    const scope = this.scopes.getStore();
    const { userId: explicitUserId, ...requestInit } = init;
    if (scope?.apiToken) return this.callApiWithToken(instance, scope, url, requestInit, explicitUserId);
    // An anonymous request never inherits the installer's rights; a public route has to name the user it acts for.
    const userId = explicitUserId || (scope?.userId === undefined ? instance.installedBy : scope.userId);
    const user = userId ? getDb().prepare("SELECT username,tokenVersion,isDisabled FROM users WHERE id=?").get(userId) as { username: string; tokenVersion: number | null; isDisabled: number | null } | undefined : undefined;
    if (!userId || !user || user.isDisabled) throw coded("PLUGIN_API_USER_REQUIRED", "没有可代表的有效用户，请在 ctx.api.fetch 的参数中指定 userId");
    const headers = new Headers(requestInit.headers);
    headers.set("Authorization", `Bearer ${signLoginToken({ userId, username: user.username, tokenVersion: user.tokenVersion ?? 0 })}`);
    headers.set("X-Nowen-Command-Source", "plugin-unrestricted");
    headers.set("X-Nowen-Source-Id", instance.id);
    // Checked before the call: the event of a write that has already been committed could no longer be refused.
    headers.set("X-Nowen-Event-Depth", String(this.nextDepth(scope)));
    if (scope?.correlationId) headers.set("X-Nowen-Correlation-Id", scope.correlationId);
    if (scope?.causationId) headers.set("X-Nowen-Causation-Id", scope.causationId);
    headers.delete("X-Request-Id"); // Events are de-duplicated by it, so a forwarded one would swallow the second write of a request.
    const request = new Request(url, { ...requestInit, headers, ...(requestInit.body ? { duplex: "half" } : {}) } as RequestInit);
    // Nowen's own code must not run in the plugin's scope, or its faults would be blamed on the plugin.
    return this.scopes.exit(() => this.dispatch!(request));
  }

  /** ctx.api.fetch inside an MCP tool: the caller's token decides, exactly as for the built-in MCP tools. */
  private async callApiWithToken(instance: PluginInstance, scope: PluginScope, url: URL, requestInit: RequestInit, explicitUserId?: string): Promise<Response> {
    const { bearer, allowWrite } = scope.apiToken!;
    if (explicitUserId && explicitUserId !== scope.userId) throw coded("PLUGIN_API_USER_MISMATCH", "MCP 工具只能代表调用它的用户访问 Nowen");
    const method = (requestInit.method || "GET").toUpperCase();
    if (!allowWrite && !["GET", "HEAD", "OPTIONS"].includes(method)) throw coded("MCP_READ_ONLY", "MCP 服务是只读的，插件工具不能写入 Nowen");
    const headers = new Headers(requestInit.headers);
    headers.set("Authorization", `Bearer ${bearer}`);
    headers.set("X-Nowen-Command-Source", "plugin-unrestricted");
    headers.set("X-Nowen-Source-Id", instance.id);
    headers.set("X-Nowen-Event-Depth", String(this.nextDepth(scope)));
    headers.delete("X-Request-Id");
    const request = new Request(url, { ...requestInit, headers, ...(requestInit.body ? { duplex: "half" } : {}) } as RequestInit);
    return this.scopes.exit(() => this.dispatch!(request));
  }

  private nextDepth(scope: PluginScope | undefined): number {
    const depth = (scope?.depth || 0) + 1;
    if (depth > MAX_EVENT_DEPTH) throw coded("AUTOMATION_LOOP_DETECTED", `插件触发的事件嵌套超过 ${MAX_EVENT_DEPTH} 层，可能是处理事件时又触发了同一事件`);
    return depth;
  }

  private deliver(event: NowenEvent): void {
    for (const { instance, pattern, handler } of [...this.subscriptions]) {
      if (pattern !== "*" && pattern !== event.type && !(pattern.endsWith(".*") && event.type.startsWith(pattern.slice(0, -1)))) continue;
      const { correlationId, depth } = event.metadata;
      const userId = event.actor.userId === "system" ? undefined : event.actor.userId;
      void this.background({ instance, userId, depth, correlationId, causationId: event.id }, `处理事件 ${event.type} `, () => handler(structuredClone(event) as unknown as Record<string, unknown>));
    }
  }

  private background(scope: PluginScope, what: string, fn: () => void | Promise<void>): Promise<void> {
    return this.scopes.run(scope, async () => {
      try { await fn(); } catch (error) { this.report(scope.instance, what, error); }
    });
  }

  private report(instance: PluginInstance, what: string, error: unknown): void {
    console.error(`[plugin:${instance.id}] ${what}出错:`, error);
  }

  /** Process-wide hooks, installed only once a plugin really brings server code. */
  private prepareProcess(): void {
    if (this.prepared) return;
    this.prepared = true;

    // ESM modules are cached by URL for good, so the entry's ?v= is handed on to the plugin's own files. node_modules stay cached.
    nodeModule.registerHooks({
      resolve: (specifier, context, nextResolve) => {
        const result = nextResolve(specifier, context);
        const version = /\?v=(\d+)$/.exec(context.parentURL || "");
        if (!version || result.url.includes("?") || result.url.includes("/node_modules/")) return result;
        const owned = [...this.moduleRoots].some((root) => context.parentURL!.startsWith(root) && result.url.startsWith(root));
        return owned ? { ...result, url: `${result.url}?v=${version[1]}` } : result;
      },
    });

    eventPublisher.onPublished = (event) => {
      if (!this.subscriptions.size) return;
      // The event may be part of a transaction that still rolls back; by the next turn of the event loop that is settled.
      setImmediate(() => {
        try { if (getDb().prepare("SELECT 1 FROM automation_events WHERE id=?").get(event.id)) this.deliver(event); }
        catch (error) { console.error("[plugins] 事件派发失败:", messageOf(error)); }
      });
    };

    // A floating promise or a throwing callback in a plugin would otherwise end the process.
    const names = ["uncaughtException", "unhandledRejection"] as const;
    const listeners = names.map((name) => (error: unknown) => {
      const instance = this.scopes.getStore()?.instance || this.instanceFromStack(error);
      if (instance) return this.report(instance, "后台代码", error);
      if (process.listenerCount(name) > 1) return; // Someone else decides.
      names.forEach((event, index) => process.removeListener(event, listeners[index]));
      setImmediate(() => { throw error; }); // Not a plugin: crash the way Node does by default.
    });
    names.forEach((name, index) => process.on(name, listeners[index]));
  }

  private instanceFromStack(error: unknown): PluginInstance | undefined {
    const stack = error instanceof Error ? error.stack || "" : "";
    return [...this.instances.values()].find(({ root }) => stack.includes(root + path.sep) || stack.includes(pathToFileURL(root + path.sep).href));
  }
}

export const unrestrictedHost = new UnrestrictedPluginHost();
