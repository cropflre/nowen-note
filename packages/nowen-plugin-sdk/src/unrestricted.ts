/**
 * API V4 ("unrestricted") plugins: types for the manifest, the server entry and the frontend entry.
 *
 * These mirror what Nowen passes at runtime (backend/src/plugins/unrestrictedHost.ts and
 * frontend/src/lib/unrestrictedPluginHost.ts); tests in both places fail when they drift apart. They are structural, so
 * the SDK needs no dependencies: at runtime `ctx.router` is a Hono app, `ctx.db` a better-sqlite3 database and the
 * editor libraries are Nowen's own Tiptap and CodeMirror. Install `hono`, `@types/better-sqlite3`, `@tiptap/core` etc.
 * as dev dependencies only if you want their complete types.
 */

// ---------------- manifest ----------------

export interface PluginManifestV4 {
  /** Lowercase, dot or dash separated, e.g. "dev.my-plugin". */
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
  /** Open mode grants everything; may be omitted or ["*"]. */
  permissions?: string[];
  entries: {
    /** Resident server entry (ESM), exporting register(ctx) and optionally dispose(). */
    server?: string;
    /** Frontend entry (native ESM), exporting onload(host) and optionally onunload(). */
    frontend?: string;
    /** Style sheets injected into Nowen while the plugin is loaded. */
    styles?: string[];
    /** Static files served at /api/ext-assets/<id>/*; defaults to "assets". */
    assetsDir?: string;
  };
  contributes?: Record<string, unknown>;
}

// ---------------- server ----------------

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface PluginSqliteStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

/** The plugin's own SQLite database (better-sqlite3, WAL mode). Nowen's notes are not in it. */
export interface PluginSqliteDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): PluginSqliteStatement;
  pragma(source: string, options?: { simple?: boolean }): unknown;
}

/** The request context a route handler receives (a Hono Context). */
export interface PluginRouteContext {
  req: {
    raw: Request;
    url: string;
    method: string;
    param(name: string): string | undefined;
    query(name: string): string | undefined;
    header(name: string): string | undefined;
    json<T = unknown>(): Promise<T>;
    text(): Promise<string>;
  };
  json(body: unknown, status?: number): Response;
  text(body: string, status?: number): Response;
  body(data: string | ArrayBuffer | ReadableStream | null, status?: number): Response;
}

export type PluginRouteHandler = (c: PluginRouteContext) => Response | Promise<Response>;

/**
 * Mounted at /api/ext/<id>/*. Requests carry the signed-in user in the X-User-Id header; routes below /public/ are
 * reachable without login and carry no identity.
 */
export interface PluginRouter {
  get(path: string, ...handlers: PluginRouteHandler[]): unknown;
  post(path: string, ...handlers: PluginRouteHandler[]): unknown;
  put(path: string, ...handlers: PluginRouteHandler[]): unknown;
  patch(path: string, ...handlers: PluginRouteHandler[]): unknown;
  delete(path: string, ...handlers: PluginRouteHandler[]): unknown;
  all(path: string, ...handlers: PluginRouteHandler[]): unknown;
}

export interface PluginMcpTool {
  /** Letters, digits, _ and -; must not start with nowen_. */
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>;
  /**
   * Return a value (sent as JSON text) or an MCP result with `content`. Throwing yields a result with isError.
   * ctx.api.fetch inside the handler uses the caller's API token: its scopes, notebook grants and MCP's read-only
   * setting apply.
   */
  handler: (args: Record<string, unknown>, meta: { userId: string }) => Promise<unknown>;
}

/** Passed to register(ctx). Everything registered through it is undone when the plugin is unloaded or reloaded. */
export interface UnrestrictedServerContext {
  pluginId: string;
  version: string;
  pluginDir: string;
  /** The plugin's own directory for files. */
  dataDir: string;
  db: PluginSqliteDatabase;
  router: PluginRouter;
  api: {
    /**
     * Calls a Nowen API such as "/api/notes" in-process, with authentication, permissions, versions and sync. Acts for
     * the user of the current request or event, for the installer in background work, or for `userId` when given.
     */
    fetch(path: string, init?: RequestInit & { userId?: string }): Promise<Response>;
  };
  events: {
    /** "note.created", "note.*" or "*". */
    on(eventPattern: string, handler: (event: Record<string, unknown>) => void | Promise<void>): () => void;
    /** Reaches loaded plugins only: nothing is stored and no workflow runs. */
    emit(eventName: string, payload: Record<string, unknown>): void;
  };
  scheduler: {
    setInterval(fn: () => void | Promise<void>, ms: number): () => void;
    cron(expression: string, fn: () => void | Promise<void>, options?: { timezone?: string }): () => void;
  };
  mcp: { registerTool(tool: PluginMcpTool): () => void };
  logger: Pick<Console, "info" | "warn" | "error" | "debug">;
  onDispose(fn: () => void | Promise<void>): void;
}

export interface UnrestrictedServerPlugin {
  register(ctx: UnrestrictedServerContext): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

// ---------------- frontend ----------------

/** Nowen's own React and editor libraries; their types are not repeated here. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/**
 * Plain DOM (any framework, or none): mount into the container and return a cleanup. React: a component built with
 * host.React, which receives TProps.
 */
export type PluginViewRenderer<TProps = Record<string, unknown>> =
  | { type: "dom"; mount: (container: HTMLElement, props: TProps) => void | (() => void) }
  | { type: "react"; Component: Untyped };

/** An emoji or short text, an SVG string, or a React node. */
export type PluginIcon = string | Untyped;
export type PluginContextMenuTarget = "note" | "notebook" | "editor" | "task" | "attachment";

export interface EditorPanelContext extends Record<string, unknown> {
  note: { id: string; title: string; notebookId: string | null; contentFormat: string | null };
  canWrite: boolean;
  close: () => void;
}

export interface HostContextState {
  userId: string | null;
  workspaceId: string | null;
  theme: "light" | "dark";
  activeNoteId: string | null;
}

export interface ActiveEditorBridge {
  kind: "tiptap" | "markdown";
  noteId: string;
  getText(): string;
  getSelectionText(): string;
  insertText(text: string): void;
  /** The Tiptap Editor, for kind "tiptap". */
  tiptap?: unknown;
  /** The CodeMirror EditorView, for kind "markdown". */
  codemirror?: unknown;
}

export interface EditorActionRuntimeContext { noteId: string; editor: ActiveEditorBridge }
export type EditorEventName = "note.open" | "selection.change" | "before.save";

/** A Turndown rule. Emit HTML that the node's parseHTML recognises, so the block comes back as rich text. */
export interface MarkdownRule {
  name: string;
  filter: string | ((node: HTMLElement) => boolean);
  replacement: (content: string, node: HTMLElement) => string;
}

/** Nowen's own editor libraries. Build editor extensions with these: a second copy is not compatible. */
export interface EditorLibraries {
  tiptap: { core: Untyped; react: Untyped };
  codemirror: { state: Untyped; view: Untyped };
}

/** What onload(host) receives. Every register* returns a disposer; whatever is left is removed on unload. */
export interface NowenFrontendHostApi {
  pluginId: string;
  React: Untyped;
  ReactDOM: Untyped;
  api: {
    /** A Nowen API path such as "/api/notes", sent with the signed-in user's credentials. */
    fetch(path: string, init?: RequestInit): Promise<Response>;
    /** A route of a plugin's server entry: extFetch("dev.x", "/items") calls /api/ext/dev.x/items. */
    extFetch(pluginId: string, path: string, init?: RequestInit): Promise<Response>;
  };
  context: { getState(): HostContextState; subscribe(listener: () => void): () => void };
  ui: {
    /** Page at /ext/<pluginId>/<route>, with an entry in the navigation rail. */
    registerNavItem(item: { id: string; label: string; icon?: PluginIcon; route: string; render: PluginViewRenderer<{ path: string }> }): () => void;
    registerEditorSidebar(panel: { id: string; title: string; icon?: PluginIcon; position?: "right" | "bottom"; render: PluginViewRenderer<EditorPanelContext> }): () => void;
    registerContextMenuItem(item: {
      id: string; target: PluginContextMenuTarget; label: string; icon?: string;
      when?: (ctx: Record<string, unknown>) => boolean;
      onClick: (ctx: Record<string, unknown>) => void | Promise<void>;
    }): () => void;
    registerDashboardWidget(widget: { id: string; title: string; defaultSize?: "small" | "medium" | "large"; render: PluginViewRenderer }): () => void;
    /** shortcut like "Mod+Shift+K" (Mod is ⌘ on macOS, Ctrl elsewhere); Nowen's own shortcuts take precedence. */
    registerCommand(cmd: { id: string; title: string; shortcut?: string; run: () => void | Promise<void> }): () => void;
    registerStatusBarItem(item: { id: string; align?: "left" | "right"; render: PluginViewRenderer }): () => void;
    showToast(message: string, type?: "info" | "success" | "warning" | "error"): void;
    openModal(options: { title: string; width?: number | string; render: PluginViewRenderer<{ close: () => void }> }): () => void;
    navigate(path: string): void;
  };
  editor: {
    /** A Tiptap Node, Mark or Extension (or a list) created with libraries().tiptap.core. */
    registerTiptapExtension(ext: { id: string; createExtension: () => unknown; markdownRule?: MarkdownRule }): () => void;
    /** A CodeMirror 6 extension created with libraries().codemirror; applied to open editors at once. */
    registerCodeMirrorExtension(ext: { id: string; createExtension: () => unknown }): () => void;
    registerSlashCommand(cmd: { id: string; label: string; description?: string; keywords?: string[]; run: (ctx: EditorActionRuntimeContext) => void | Promise<void> }): () => void;
    on(event: EditorEventName, handler: (payload: Record<string, unknown>) => void): () => void;
    getActiveEditor(): ActiveEditorBridge | null;
    libraries(): Promise<EditorLibraries>;
  };
}

export interface UnrestrictedFrontendPlugin {
  onload(host: NowenFrontendHostApi): void | Promise<void>;
  onunload?(): void | Promise<void>;
}

/** Type helpers; at runtime they return their argument unchanged. Export the members as named exports. */
export function defineServerPlugin<T extends UnrestrictedServerPlugin>(plugin: T): T { return plugin; }
export function defineFrontendPlugin<T extends UnrestrictedFrontendPlugin>(plugin: T): T { return plugin; }
