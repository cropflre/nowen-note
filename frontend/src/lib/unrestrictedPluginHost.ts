/**
 * Frontend runtime for API V4 ("unrestricted") plugins.
 *
 * The server lists enabled V4 plugins at /plugins/frontend-manifest. Each frontend entry is a native ES module that is
 * imported into the page and receives a host of its own in `onload(host)`. Everything registered through that host
 * belongs to the plugin and is removed when it is unloaded, reloaded or disabled, even if the plugin forgets to.
 * Plugin code runs with the page's full trust; what keeps Nowen usable is that every slot renders inside an error
 * boundary (see PluginSlotRenderer) and every call into plugin code is guarded.
 */
import * as React from "react";
import * as ReactDOMClient from "react-dom/client";
import { useSyncExternalStore } from "react";
import { getBaseUrl, getCurrentWorkspace } from "./api.impl";
import { pushAppPathState } from "./appPathNavigation";
import { fetchWithAuthRefresh, getAccessToken } from "./authSession";
import {
  addPluginCodeMirrorEntry, addPluginSlashCommand, addPluginTiptapEntry, beginEditorPluginStartup, emitEditorEvent, getActiveEditorBridge, onEditorEvent,
  type ActiveEditorBridge, type EditorActionRuntimeContext, type EditorEventName, type MarkdownRule,
} from "./editorPluginRegistry";
import { pluginApi, type FrontendPluginManifestItem } from "./pluginApi";
import { toast } from "./toast";
import i18n from "@/i18n";

export type PluginViewRenderer<TProps = Record<string, unknown>> =
  | { type: "dom"; mount: (container: HTMLElement, props: TProps) => void | (() => void) }
  | { type: "react"; Component: React.ComponentType<TProps> };

export type PluginIconValue = string | React.ReactNode;
export type PluginContextMenuTarget = "note" | "notebook" | "editor" | "task" | "attachment";

export interface EditorPanelContext extends Record<string, unknown> {
  note: { id: string; title: string; notebookId: string | null; contentFormat: string | null };
  canWrite: boolean;
  close: () => void;
}

interface Owned { pluginId: string; id: string; key: string }
export interface PluginNavItem extends Owned { label: string; icon?: PluginIconValue; route: string; render: PluginViewRenderer<{ path: string }> }
export interface PluginEditorPanel extends Owned { title: string; icon?: PluginIconValue; position: "right" | "bottom"; render: PluginViewRenderer<EditorPanelContext> }
export interface PluginContextMenuEntry extends Owned {
  target: PluginContextMenuTarget; label: string; icon?: string;
  when?: (ctx: Record<string, unknown>) => boolean;
  onClick: (ctx: Record<string, unknown>) => void | Promise<void>;
}
export interface PluginDashboardWidget extends Owned { title: string; defaultSize: "small" | "medium" | "large"; render: PluginViewRenderer }
export interface PluginCommand extends Owned { title: string; shortcut?: string; run: () => void | Promise<void> }
export interface PluginStatusBarItem extends Owned { align: "left" | "right"; render: PluginViewRenderer }
export interface PluginModal extends Owned { title: string; width?: number | string; render: PluginViewRenderer<{ close: () => void }>; close: () => void }

export interface PluginSlots {
  navItems: PluginNavItem[];
  editorPanels: PluginEditorPanel[];
  contextMenuItems: PluginContextMenuEntry[];
  dashboardWidgets: PluginDashboardWidget[];
  commands: PluginCommand[];
  statusBarItems: PluginStatusBarItem[];
  modals: PluginModal[];
  /** Loaded plugins; `error` is set when the frontend entry failed to start. */
  plugins: Array<{ id: string; name: string; version: string; error: string | null }>;
  /** The first sync with the server is over, so a missing page really is missing. */
  ready: boolean;
}
type SlotName = Exclude<keyof PluginSlots, "plugins" | "ready">;

export interface HostContextState {
  userId: string | null;
  workspaceId: string | null;
  theme: "light" | "dark";
  activeNoteId: string | null;
}

/** What `onload(host)` receives. */
export interface NowenFrontendHostApi {
  pluginId: string;
  React: typeof React;
  ReactDOM: typeof ReactDOMClient;
  api: {
    /** A Nowen API path such as "/api/notes", sent with the signed-in user's credentials. */
    fetch(path: string, init?: RequestInit): Promise<Response>;
    /** A route of a plugin's own server entry: extFetch("dev.x", "/items") calls /api/ext/dev.x/items. */
    extFetch(pluginId: string, path: string, init?: RequestInit): Promise<Response>;
  };
  context: { getState(): HostContextState; subscribe(listener: () => void): () => void };
  ui: {
    registerNavItem(item: { id: string; label: string; icon?: PluginIconValue; route: string; render: PluginViewRenderer<{ path: string }> }): () => void;
    registerEditorSidebar(panel: { id: string; title: string; icon?: PluginIconValue; position?: "right" | "bottom"; render: PluginViewRenderer<EditorPanelContext> }): () => void;
    registerContextMenuItem(item: Omit<PluginContextMenuEntry, keyof Owned> & { id: string }): () => void;
    registerDashboardWidget(widget: { id: string; title: string; defaultSize?: "small" | "medium" | "large"; render: PluginViewRenderer }): () => void;
    registerCommand(cmd: { id: string; title: string; shortcut?: string; run: () => void | Promise<void> }): () => void;
    registerStatusBarItem(item: { id: string; align?: "left" | "right"; render: PluginViewRenderer }): () => void;
    showToast(message: string, type?: "info" | "success" | "warning" | "error"): void;
    openModal(options: { title: string; width?: number | string; render: PluginViewRenderer<{ close: () => void }> }): () => void;
    navigate(path: string): void;
  };
  editor: {
    /**
     * A Tiptap Node, Mark or Extension (or a list of them) for the rich-text editor, created with the libraries from
     * libraries(). markdownRule is a Turndown rule; emit HTML that the node's parseHTML recognises, so the block comes back
     * when the note is switched to rich text again.
     */
    registerTiptapExtension(ext: { id: string; createExtension: () => unknown; markdownRule?: MarkdownRule }): () => void;
    /** A CodeMirror 6 extension for the Markdown editor; applied to open editors at once. */
    registerCodeMirrorExtension(ext: { id: string; createExtension: () => unknown }): () => void;
    registerSlashCommand(cmd: { id: string; label: string; description?: string; keywords?: string[]; run: (ctx: EditorActionRuntimeContext) => void | Promise<void> }): () => void;
    on(event: EditorEventName, handler: (payload: Record<string, unknown>) => void): () => void;
    getActiveEditor(): ActiveEditorBridge | null;
    /** The editor libraries Nowen itself uses. Extensions must be built with these: a second copy is not compatible. */
    libraries(): Promise<EditorLibraries>;
  };
}

export interface EditorLibraries {
  tiptap: { core: typeof import("@tiptap/core"); react: typeof import("@tiptap/react") };
  codemirror: { state: typeof import("@codemirror/state"); view: typeof import("@codemirror/view") };
}

let librariesPromise: Promise<EditorLibraries> | null = null;
function loadEditorLibraries(): Promise<EditorLibraries> {
  librariesPromise ??= Promise.all([import("@tiptap/core"), import("@tiptap/react"), import("@codemirror/state"), import("@codemirror/view")])
    .then(([core, react, state, view]) => ({ tiptap: { core, react }, codemirror: { state, view } }));
  return librariesPromise;
}

const TIPTAP_TYPES = new Set(["node", "mark", "extension"]);
function tiptapExtensionsOf(value: unknown): Array<{ name: string; type: string }> {
  const list = (Array.isArray(value) ? value : [value]) as Array<{ name?: unknown; type?: unknown }>;
  if (!list.length || list.some((item) => !item || typeof item.name !== "string" || !TIPTAP_TYPES.has(String(item.type)))) {
    throw new Error("createExtension() 必须返回 Tiptap 的 Node、Mark 或 Extension（或它们的数组），请用 editor.libraries() 提供的 @tiptap/core 创建");
  }
  return list as Array<{ name: string; type: string }>;
}

/** window.NowenHost: shared pieces for code that runs outside onload. Registrations go through the host given to onload. */
export type NowenGlobalHost = Pick<NowenFrontendHostApi, "React" | "ReactDOM" | "api" | "context"> & { editorLibraries(): Promise<EditorLibraries> };

interface PluginModule {
  onload?: (host: NowenFrontendHostApi) => void | Promise<void>;
  onunload?: () => void | Promise<void>;
}

interface LoadedPlugin {
  id: string;
  name: string;
  version: string;
  nonce: number;
  module: PluginModule | null;
  disposers: Set<() => void>;
  links: HTMLLinkElement[];
  disposed: boolean;
  error: string | null;
}

// ---------- slot store ----------

let slots: PluginSlots = { navItems: [], editorPanels: [], contextMenuItems: [], dashboardWidgets: [], commands: [], statusBarItems: [], modals: [], plugins: [], ready: false };
const slotListeners = new Set<() => void>();

function updateSlots(patch: Partial<PluginSlots>): void {
  slots = { ...slots, ...patch };
  for (const listener of [...slotListeners]) listener();
}

export function subscribePluginSlots(listener: () => void): () => void {
  slotListeners.add(listener);
  return () => { slotListeners.delete(listener); };
}

export function getPluginSlots(): PluginSlots {
  return slots;
}

export function usePluginSlots(): PluginSlots {
  return useSyncExternalStore(subscribePluginSlots, getPluginSlots, getPluginSlots);
}

// ---------- host context ----------

let hostContext: HostContextState = { userId: null, workspaceId: null, theme: "light", activeNoteId: null };
const contextListeners = new Set<() => void>();

export function updateHostContext(patch: Partial<HostContextState>): void {
  const next = { ...hostContext, ...patch };
  if ((Object.keys(next) as Array<keyof HostContextState>).every((key) => next[key] === hostContext[key])) return;
  const opened = next.activeNoteId && next.activeNoteId !== hostContext.activeNoteId ? next.activeNoteId : null;
  hostContext = next;
  if (opened) emitEditorEvent("note.open", { noteId: opened });
  for (const listener of [...contextListeners]) {
    try { listener(); } catch (error) { console.error("[plugins] context listener failed:", error); }
  }
}

export function getHostContextState(): HostContextState {
  return hostContext;
}

const context: NowenFrontendHostApi["context"] = {
  getState: getHostContextState,
  subscribe: (listener) => { contextListeners.add(listener); return () => { contextListeners.delete(listener); }; },
};

// ---------- requests ----------

function apiUrl(path: string): string {
  if (!/^\/api(\/|$)/.test(path)) throw new Error(`NowenHost.api.fetch 只接受以 /api/ 开头的路径: ${path}`);
  return `${getBaseUrl()}${path.slice(4)}`;
}

/** Server paths of the manifest ("/api/ext-assets/...") resolved against the server the app talks to. */
export function pluginAssetUrl(path: string): string {
  return apiUrl(path);
}

const api: NowenFrontendHostApi["api"] = {
  fetch: (path, init = {}) => {
    const headers = new Headers(init.headers);
    const token = getAccessToken();
    if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
    return fetchWithAuthRefresh(apiUrl(path), { ...init, headers }, getBaseUrl());
  },
  extFetch: (pluginId, path, init) => api.fetch(`/api/ext/${encodeURIComponent(pluginId)}${path.startsWith("/") ? path : `/${path}`}`, init),
};

// ---------- loading ----------

const ONLOAD_TIMEOUT_MS = 10_000;
const ONUNLOAD_TIMEOUT_MS = 5_000;

const plugins = new Map<string, LoadedPlugin>();
let importModule = (url: string): Promise<PluginModule> => import(/* @vite-ignore */ url);
let modalSequence = 0;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Waits for a plugin's lifecycle hook, but only so long: plugins load one after the other, so one that hangs would stop all. */
async function withinTime(hook: void | Promise<void>, ms: number, name: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${name} 在 ${ms / 1000} 秒内没有完成`)), ms); });
  try { await Promise.race([hook, expired]); }
  finally { clearTimeout(timer); }
}

function publishPlugins(): void {
  updateSlots({ plugins: [...plugins.values()].map(({ id, name, version, error }) => ({ id, name, version, error })) });
}

function createScopedHost(record: LoadedPlugin): NowenFrontendHostApi {
  const own = (dispose: () => void): (() => void) => {
    // An onload that timed out may still be running; nothing would ever clean up what it adds now.
    if (record.disposed) { dispose(); throw new Error(`插件 ${record.id} 已卸载，不能再注册界面`); }
    let done = false;
    const disposer = () => {
      if (done) return;
      done = true;
      record.disposers.delete(disposer);
      dispose();
    };
    record.disposers.add(disposer);
    return disposer;
  };
  const guard = (id: unknown) => {
    if (record.disposed) throw new Error(`插件 ${record.id} 已卸载，不能再注册界面`);
    if (typeof id !== "string" || !id) throw new Error("注册项必须有 id");
  };
  const register = <S extends SlotName>(slot: S, input: { id: string }, entry: Omit<PluginSlots[S][number], keyof Owned>): (() => void) => {
    guard(input.id);
    const key = `${record.id}:${input.id}`;
    if ((slots[slot] as Owned[]).some((item) => item.key === key)) throw new Error(`插件 ${record.id} 已注册过 ${slot} ${input.id}`);
    const item = { ...entry, pluginId: record.id, id: input.id, key } as PluginSlots[S][number];
    updateSlots({ [slot]: [...slots[slot], item] } as Partial<PluginSlots>);
    return own(() => updateSlots({ [slot]: (slots[slot] as Owned[]).filter((other) => other !== item) } as Partial<PluginSlots>));
  };
  return {
    pluginId: record.id,
    React,
    ReactDOM: ReactDOMClient,
    api,
    context: {
      getState: context.getState,
      subscribe: (listener) => own(context.subscribe(listener)),
    },
    ui: {
      registerNavItem: (item) => register("navItems", item, { label: item.label, icon: item.icon, route: item.route.replace(/^\/+|\/+$/g, ""), render: item.render }),
      registerEditorSidebar: (panel) => register("editorPanels", panel, { title: panel.title, icon: panel.icon, position: panel.position || "right", render: panel.render }),
      registerContextMenuItem: (item) => register("contextMenuItems", item, { target: item.target, label: item.label, icon: item.icon, when: item.when, onClick: item.onClick }),
      registerDashboardWidget: (widget) => register("dashboardWidgets", widget, { title: widget.title, defaultSize: widget.defaultSize || "small", render: widget.render }),
      registerCommand: (cmd) => register("commands", cmd, { title: cmd.title, shortcut: cmd.shortcut, run: cmd.run }),
      registerStatusBarItem: (item) => register("statusBarItems", item, { align: item.align || "left", render: item.render }),
      showToast: (message, type = "info") => { (toast[type] || toast.info)(String(message)); },
      openModal: (options) => {
        let close = () => {};
        close = register("modals", { id: `modal-${++modalSequence}` }, { title: options.title, width: options.width, render: options.render, close: () => close() });
        return close;
      },
      navigate: (path) => pushAppPathState(path),
    },
    editor: {
      registerTiptapExtension: (ext) => {
        guard(ext.id);
        const extensions = tiptapExtensionsOf(ext.createExtension());
        return own(addPluginTiptapEntry({ key: `${record.id}:${ext.id}`, pluginId: record.id, id: ext.id, extensions: extensions as never, markdownRule: ext.markdownRule }));
      },
      registerCodeMirrorExtension: (ext) => {
        guard(ext.id);
        return own(addPluginCodeMirrorEntry({ key: `${record.id}:${ext.id}`, pluginId: record.id, id: ext.id, extension: ext.createExtension() }));
      },
      registerSlashCommand: (cmd) => {
        guard(cmd.id);
        return own(addPluginSlashCommand({ key: `${record.id}:${cmd.id}`, pluginId: record.id, id: cmd.id, label: cmd.label, description: cmd.description, keywords: cmd.keywords, run: cmd.run }));
      },
      on: (event, handler) => own(onEditorEvent((name, payload) => {
        if (name === event) runPluginCallback(record.id, `编辑器事件 ${event} `, () => handler(payload));
      })),
      getActiveEditor: getActiveEditorBridge,
      libraries: loadEditorLibraries,
    },
  };
}

/** Runs everything the plugin registered and removes its styles. */
function cleanUp(record: LoadedPlugin): void {
  record.disposed = true;
  for (const dispose of [...record.disposers]) {
    try { dispose(); } catch (error) { console.error(`[plugin:${record.id}] 清理失败:`, error); }
  }
  for (const link of record.links) link.remove();
  record.links = [];
}

async function loadPlugin(item: FrontendPluginManifestItem): Promise<void> {
  const record: LoadedPlugin = {
    id: item.id, name: item.name, version: item.version, nonce: item.reloadNonce, module: null,
    disposers: new Set(), links: [], disposed: false, error: null,
  };
  plugins.set(item.id, record);
  for (const href of item.styleUrls) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = pluginAssetUrl(href);
    link.dataset.nowenPluginStyle = item.id;
    document.head.appendChild(link);
    record.links.push(link);
  }
  try {
    if (item.frontendUrl) {
      record.module = await importModule(pluginAssetUrl(item.frontendUrl));
      await withinTime(record.module.onload?.(createScopedHost(record)), ONLOAD_TIMEOUT_MS, "onload()");
    }
  } catch (error) {
    record.error = messageOf(error);
    console.error(`[plugin:${item.id}] 前端启动失败:`, error);
    toast.error(i18n.t("remainingAiUi.pluginStartup", { name: item.name, message: record.error }));
    cleanUp(record);
  }
}

async function unloadPlugin(pluginId: string): Promise<void> {
  const record = plugins.get(pluginId);
  if (!record) return;
  plugins.delete(pluginId);
  if (record.module && !record.error) {
    try { await withinTime(record.module.onunload?.(), ONUNLOAD_TIMEOUT_MS, "onunload()"); } catch (error) { console.error(`[plugin:${pluginId}] onunload 出错:`, error); }
  }
  cleanUp(record);
}

let syncing: Promise<void> = Promise.resolve();

async function sync(): Promise<void> {
  let manifest: FrontendPluginManifestItem[] = [];
  if (getAccessToken()) {
    try { manifest = await pluginApi.frontendManifest(); }
    catch (error) {
      // Keep what runs: a server that is briefly unreachable is no reason to tear plugins down.
      console.warn("[plugins] 读取前端插件清单失败:", messageOf(error));
      updateSlots({ ready: true });
      return;
    }
  }
  const wanted = new Map(manifest.map((item) => [item.id, item]));
  for (const [id, record] of [...plugins]) if (wanted.get(id)?.reloadNonce !== record.nonce) await unloadPlugin(id);
  for (const item of manifest) if (!plugins.has(item.id)) await loadPlugin(item);
  publishPlugins();
  updateSlots({ ready: true });
}

/** Brings the loaded plugins in line with the server: loads new ones, reloads changed ones, unloads the rest. */
export function syncUnrestrictedPlugins(): Promise<void> {
  // Marked at once, not when the queued sync starts: an editor rendered in between would be built without the plugins.
  const end = beginEditorPluginStartup();
  syncing = syncing.then(sync, sync);
  void syncing.then(end, end);
  return syncing;
}

/** Unloads every plugin, e.g. on sign-out. */
export function unloadAllUnrestrictedPlugins(): Promise<void> {
  syncing = syncing.then(async () => {
    for (const id of [...plugins.keys()]) await unloadPlugin(id);
    publishPlugins();
  });
  return syncing;
}

export function installNowenGlobalHost(): void {
  const host: NowenGlobalHost = { React, ReactDOM: ReactDOMClient, api, context, editorLibraries: loadEditorLibraries };
  (window as unknown as { NowenHost?: NowenGlobalHost }).NowenHost = host;
}

// ---------- helpers for slots ----------

/** Calls plugin code, reporting a failure as a toast instead of letting it escape into Nowen. */
function localizedPluginAction(what: string): string {
  const key = ({ "命令": "pluginActionCommand", "菜单命令": "pluginActionMenu", "快捷键命令": "pluginActionShortcut", "斜杠命令": "pluginActionSlash" } as Record<string, string>)[what];
  if (key) return i18n.t(`remainingAiUi.${key}`);
  const event = /^编辑器事件 (.+?)\s*$/u.exec(what);
  return event ? i18n.t("remainingAiUi.pluginActionEditor", { event: event[1] }) : what;
}

export function runPluginCallback(pluginId: string, what: string, fn: () => void | Promise<void>): void {
  const report = (error: unknown) => {
    console.error(`[plugin:${pluginId}] ${what}出错:`, error);
    toast.error(i18n.t("remainingAiUi.pluginCallback", { id: pluginId, action: localizedPluginAction(what), message: messageOf(error) }));
  };
  try {
    const result = fn();
    if (result && typeof (result as Promise<void>).then === "function") (result as Promise<void>).catch(report);
  } catch (error) { report(error); }
}

export const PLUGIN_MENU_ACTION_PREFIX = "nowen-plugin-menu:";

/** The context menu entries of plugins for one target whose `when` accepts this context. */
export function pluginMenuEntries(items: PluginContextMenuEntry[], target: PluginContextMenuTarget, ctx: Record<string, unknown>): PluginContextMenuEntry[] {
  return items.filter((item) => {
    if (item.target !== target) return false;
    if (!item.when) return true;
    try { return item.when(ctx) !== false; }
    catch (error) { console.error(`[plugin:${item.pluginId}] 菜单 when() 出错:`, error); return false; }
  });
}

/** Runs the plugin menu entry behind a menu action id; false when the id is not a plugin's. */
export function runPluginMenuAction(actionId: string, ctx: Record<string, unknown>): boolean {
  if (!actionId.startsWith(PLUGIN_MENU_ACTION_PREFIX)) return false;
  const key = actionId.slice(PLUGIN_MENU_ACTION_PREFIX.length);
  const item = slots.contextMenuItems.find((entry) => entry.key === key);
  if (item) runPluginCallback(item.pluginId, "菜单命令", () => item.onClick(ctx));
  return true;
}

/** "Mod+Shift+K": Mod is ⌘ on macOS and Ctrl elsewhere. */
export function matchesShortcut(shortcut: string, event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, mac: boolean): boolean {
  const parts = shortcut.split("+").map((part) => part.trim().toLowerCase()).filter(Boolean);
  const key = parts.pop();
  if (!key) return false;
  const wants = { mod: parts.includes("mod"), ctrl: parts.includes("ctrl"), meta: parts.includes("meta") || parts.includes("cmd"), alt: parts.includes("alt"), shift: parts.includes("shift") };
  const ctrl = wants.ctrl || (wants.mod && !mac);
  const meta = wants.meta || (wants.mod && mac);
  if (event.ctrlKey !== ctrl || event.metaKey !== meta || event.altKey !== wants.alt || event.shiftKey !== wants.shift) return false;
  if (event.key.toLowerCase() === key) return true;
  // Alt and Shift change event.key (e.g. Alt+K is "˚" on macOS); the physical key still says which one it is.
  return /^[a-z]$/.test(key) ? event.code === `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? event.code === `Digit${key}` : false;
}

/** Current state for the host context, read from what the page already knows. */
export function readHostContextFromPage(): Pick<HostContextState, "userId" | "workspaceId" | "theme"> {
  let userId: string | null = null;
  try {
    const token = getAccessToken();
    const payload = token?.split(".")[1];
    if (payload) userId = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))).userId ?? null;
  } catch { /* not a JWT */ }
  return {
    userId,
    workspaceId: getAccessToken() ? getCurrentWorkspace() : null,
    theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
  };
}

/** Test hooks. */
export const __unrestrictedPluginHostTesting = {
  setImporter(importer: (url: string) => Promise<PluginModule>) { importModule = importer; },
  async reset() {
    await unloadAllUnrestrictedPlugins();
    updateSlots({ ready: false });
    hostContext = { userId: null, workspaceId: null, theme: "light", activeNoteId: null };
  },
};
