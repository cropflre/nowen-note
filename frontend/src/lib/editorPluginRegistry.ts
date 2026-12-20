/**
 * Editor extensions of API V4 plugins, kept apart from the plugin runtime so that content conversion (contentFormat,
 * schema repair, export) can use them without loading it.
 *
 * Content safety: a note may hold nodes or marks of a plugin that is not loaded here (disabled, not yet started, or
 * another device). ProseMirror cannot build a document with unknown types, and the schema repair that runs on every
 * load would then return an empty document that the next autosave writes back. preservePluginContent() turns such
 * content into placeholders that carry the original JSON, so it survives editing, saving, Markdown and export, and is
 * restored as soon as its plugin is loaded again.
 */
import { getSchema, Mark, Node, type AnyExtension } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type TurndownService from "turndown";
import { useSyncExternalStore } from "react";

// ---------- placeholders ----------

export const PLUGIN_BLOCK_PLACEHOLDER = "nowenPluginBlock";
export const PLUGIN_INLINE_PLACEHOLDER = "nowenPluginInline";
export const PLUGIN_MARK_PLACEHOLDER = "nowenPluginMark";

const placeholderStyle = "display:block;margin:0.5em 0;padding:0.4em 0.6em;border:1px dashed currentColor;border-radius:6px;opacity:0.65;font-size:0.85em;";

function originalType(original: unknown): string {
  try { return String(JSON.parse(String(original)).type || "?"); } catch { return "?"; }
}

const originalAttribute = (selector: string) => ({
  original: {
    default: null,
    parseHTML: (element: HTMLElement) => element.getAttribute(selector),
    renderHTML: (attrs: Record<string, unknown>) => (attrs.original ? { [selector]: attrs.original } : {}),
  },
});

const PluginBlockPlaceholder = Node.create({
  name: PLUGIN_BLOCK_PLACEHOLDER,
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  // Stay below Paragraph (1000) so schema filling and TrailingNode never choose this as the default block.
  priority: 900,
  addAttributes: () => originalAttribute("data-nowen-plugin-node"),
  parseHTML: () => [{ tag: "div[data-nowen-plugin-node]" }],
  renderHTML: ({ HTMLAttributes, node }) => ["div", { ...HTMLAttributes, style: placeholderStyle, contenteditable: "false" }, `插件内容「${originalType(node.attrs.original)}」：对应插件未加载，内容已原样保留`],
  renderText: () => "",
});

const PluginInlinePlaceholder = Node.create({
  name: PLUGIN_INLINE_PLACEHOLDER,
  group: "inline",
  inline: true,
  atom: true,
  priority: 1000,
  addAttributes: () => originalAttribute("data-nowen-plugin-inline"),
  parseHTML: () => [{ tag: "span[data-nowen-plugin-inline]" }],
  renderHTML: ({ HTMLAttributes, node }) => ["span", { ...HTMLAttributes, style: "border-bottom:1px dashed currentColor;opacity:0.65;", contenteditable: "false" }, `[${originalType(node.attrs.original)}]`],
  renderText: () => "",
});

const PluginMarkPlaceholder = Mark.create({
  name: PLUGIN_MARK_PLACEHOLDER,
  // Several unknown marks may sit on the same text.
  excludes: "",
  priority: 1000,
  addAttributes: () => originalAttribute("data-nowen-plugin-mark"),
  parseHTML: () => [{ tag: "span[data-nowen-plugin-mark]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
});

/** Part of every rich-text schema, so placeholders stored in notes always parse. */
export const PLUGIN_CONTENT_PLACEHOLDERS: AnyExtension[] = [PluginBlockPlaceholder, PluginInlinePlaceholder, PluginMarkPlaceholder];

/** Markdown keeps placeholders as HTML, so switching editors or exporting does not drop them. */
export function addPluginPlaceholderMarkdownRule(td: TurndownService): void {
  td.addRule("nowenPluginPlaceholder", {
    filter: (node) => node.nodeType === 1 && ((node as HTMLElement).hasAttribute("data-nowen-plugin-node")
      || (node as HTMLElement).hasAttribute("data-nowen-plugin-inline") || (node as HTMLElement).hasAttribute("data-nowen-plugin-mark")),
    replacement: (content, node) => {
      const element = node as HTMLElement;
      if (element.hasAttribute("data-nowen-plugin-mark")) return `<span data-nowen-plugin-mark="${escapeAttribute(element.getAttribute("data-nowen-plugin-mark") || "")}">${content}</span>`;
      const html = element.cloneNode(false) as HTMLElement;
      return element.hasAttribute("data-nowen-plugin-node") ? `\n\n${html.outerHTML.replace(/\r?\n/g, "&#10;")}\n\n` : html.outerHTML;
    },
  });
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

type JsonNode = { type?: unknown; attrs?: Record<string, unknown>; marks?: JsonMark[]; content?: unknown[]; [key: string]: unknown };
type JsonMark = { type?: unknown; attrs?: Record<string, unknown> };

const schemas = new WeakMap<AnyExtension[], Schema>();
function schemaOf(extensions: AnyExtension[]): Schema {
  let schema = schemas.get(extensions);
  if (!schema) schemas.set(extensions, schema = getSchema(extensions));
  return schema;
}

function parseOriginal(value: unknown): JsonNode | null {
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" && typeof parsed.type === "string" ? parsed : null;
  } catch { return null; }
}

/**
 * Replaces nodes and marks the schema of `extensions` does not know by placeholders, and restores placeholders whose
 * type it knows again. Types in `opaque` are kept as placeholders even though the schema knows them. Everything else is
 * returned as it was.
 */
export function preservePluginContent<T>(json: T, extensions: AnyExtension[], opaque: ReadonlySet<string> = new Set()): T {
  if (!json || typeof json !== "object") return json;
  const known = schemaOf(extensions);
  const schema = opaque.size ? {
    nodes: Object.fromEntries(Object.entries(known.nodes).filter(([name]) => !opaque.has(name))),
    marks: Object.fromEntries(Object.entries(known.marks).filter(([name]) => !opaque.has(name))),
  } as unknown as Schema : known;
  const marks = (list: JsonMark[] | undefined): JsonMark[] | undefined => list?.map((mark) => {
    if (mark?.type === PLUGIN_MARK_PLACEHOLDER) {
      const original = parseOriginal(mark.attrs?.original);
      return original && schema.marks[original.type as string] ? marks([original as JsonMark])![0] : mark;
    }
    return typeof mark?.type === "string" && !schema.marks[mark.type] ? { type: PLUGIN_MARK_PLACEHOLDER, attrs: { original: JSON.stringify(mark) } } : mark;
  });
  const walk = (node: JsonNode, inline: boolean): JsonNode => {
    if (!node || typeof node !== "object") return node;
    if (node.type === PLUGIN_BLOCK_PLACEHOLDER || node.type === PLUGIN_INLINE_PLACEHOLDER) {
      const original = parseOriginal(node.attrs?.original);
      return original && schema.nodes[original.type as string] ? walk(original, inline) : node;
    }
    const type = typeof node.type === "string" ? schema.nodes[node.type] : undefined;
    if (!type) {
      return inline
        ? { type: PLUGIN_INLINE_PLACEHOLDER, attrs: { original: JSON.stringify(node) } }
        : { type: PLUGIN_BLOCK_PLACEHOLDER, attrs: { original: JSON.stringify(node) } };
    }
    const next: JsonNode = { ...node };
    if (Array.isArray(node.marks)) next.marks = marks(node.marks);
    if (Array.isArray(node.content)) {
      // Older Word editors appended empty blocks. Without an original, the HTML round-trip
      // would convert their fallback message into ordinary document text.
      next.content = (node.content as JsonNode[])
        .filter((child) => child?.type !== PLUGIN_BLOCK_PLACEHOLDER || child.attrs?.original != null)
        .map((child) => walk(child, type.inlineContent));
    }
    return next;
  };
  return walk(json as JsonNode, false) as T;
}

// ---------- registry ----------

export interface MarkdownRule {
  name: string;
  filter: string | ((node: HTMLElement) => boolean);
  replacement: (content: string, node: HTMLElement) => string;
}
interface Owned { key: string; pluginId: string; id: string }
export interface PluginTiptapEntry extends Owned { extensions: AnyExtension[]; markdownRule?: MarkdownRule }
export interface PluginCodeMirrorEntry extends Owned { extension: unknown }
export interface PluginSlashCommand extends Owned {
  label: string;
  description?: string;
  keywords?: string[];
  run: (ctx: EditorActionRuntimeContext) => void | Promise<void>;
}

/** What plugins see of the editor that has focus. */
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

let tiptapEntries: PluginTiptapEntry[] = [];
let codeMirrorEntries: PluginCodeMirrorEntry[] = [];
let slashCommands: PluginSlashCommand[] = [];
let tiptapRevision = 0;
let activeEditor: ActiveEditorBridge | null = null;
const listeners = { tiptap: new Set<() => void>(), codemirror: new Set<() => void>(), slash: new Set<() => void>(), starting: new Set<() => void>() };
const startups = new Set<symbol>();
const eventListeners = new Set<(event: EditorEventName, payload: Record<string, unknown>) => void>();

function notify(kind: keyof typeof listeners): void {
  for (const listener of [...listeners[kind]]) listener();
}

function add<T extends Owned>(list: T[], entry: T): T[] {
  if (list.some((other) => other.key === entry.key)) throw new Error(`插件 ${entry.pluginId} 已注册过编辑器扩展 ${entry.id}`);
  return [...list, entry];
}

export function subscribeEditorPlugins(kind: keyof typeof listeners, listener: () => void): () => void {
  listeners[kind].add(listener);
  return () => { listeners[kind].delete(listener); };
}

export function addPluginTiptapEntry(entry: PluginTiptapEntry): () => void {
  tiptapEntries = add(tiptapEntries, entry);
  tiptapRevision++;
  notify("tiptap");
  return () => {
    if (!tiptapEntries.includes(entry)) return;
    tiptapEntries = tiptapEntries.filter((other) => other !== entry);
    tiptapRevision++;
    notify("tiptap");
  };
}

export function addPluginCodeMirrorEntry(entry: PluginCodeMirrorEntry): () => void {
  codeMirrorEntries = add(codeMirrorEntries, entry);
  notify("codemirror");
  return () => { codeMirrorEntries = codeMirrorEntries.filter((other) => other !== entry); notify("codemirror"); };
}

export function addPluginSlashCommand(entry: PluginSlashCommand): () => void {
  slashCommands = add(slashCommands, entry);
  notify("slash");
  return () => { slashCommands = slashCommands.filter((other) => other !== entry); notify("slash"); };
}

/** Changes whenever the set of plugin Tiptap extensions or Markdown rules changes. */
export function pluginTiptapRevision(): number {
  return tiptapRevision;
}

/** How long an editor about to be built waits for plugins that are starting: a plugin that hangs must not keep notes from opening. */
export const EDITOR_PLUGIN_STARTUP_WAIT_MS = 3000;

/**
 * Marks plugins as (re)loading until the returned function is called, or for EDITOR_PLUGIN_STARTUP_WAIT_MS at most.
 * An editor gets the extensions of the moment it is built, so one about to be built waits for them meanwhile.
 */
export function beginEditorPluginStartup(): () => void {
  const startup = Symbol("editor-plugin-startup");
  startups.add(startup);
  notify("starting");
  const end = () => { if (startups.delete(startup)) notify("starting"); };
  const timer = setTimeout(end, EDITOR_PLUGIN_STARTUP_WAIT_MS);
  return () => { clearTimeout(timer); end(); };
}

export function editorPluginsStarting(): boolean {
  return startups.size > 0;
}

export function pluginTiptapExtensions(): AnyExtension[] {
  return tiptapEntries.flatMap((entry) => entry.extensions);
}

export function pluginCodeMirrorEntries(): PluginCodeMirrorEntry[] {
  return codeMirrorEntries;
}

export function pluginSlashCommands(): PluginSlashCommand[] {
  return slashCommands;
}

const combined = new WeakMap<AnyExtension[], { revision: number; extensions: AnyExtension[] }>();
/** `base` followed by the plugin extensions; the same array for as long as they do not change. */
export function withPluginTiptapExtensions(base: AnyExtension[]): AnyExtension[] {
  if (!tiptapEntries.length) return base;
  const cached = combined.get(base);
  if (cached?.revision === tiptapRevision) return cached.extensions;
  const extensions = [...base, ...pluginTiptapExtensions()];
  combined.set(base, { revision: tiptapRevision, extensions });
  return extensions;
}

/**
 * Node and mark types of plugin extensions without a Markdown rule. Markdown has no way to express them, so they go
 * through Markdown as placeholders and come back when the note is loaded as rich text again.
 */
export function pluginTypesWithoutMarkdownRule(): Set<string> {
  return new Set(tiptapEntries.filter((entry) => !entry.markdownRule)
    .flatMap((entry) => entry.extensions.filter((extension) => extension.type !== "extension").map((extension) => extension.name)));
}

export function addPluginMarkdownRules(td: TurndownService): void {
  const rules = tiptapEntries.flatMap((entry) => {
    const rule = entry.markdownRule;
    if (!rule) return [];
    const filter = rule.filter;
    const matches = (node: HTMLElement): boolean => {
      try { return typeof filter === "function" ? filter(node) : node.nodeName.toLowerCase() === String(filter).toLowerCase(); }
      catch (error) { console.error(`[plugin:${entry.pluginId}] Markdown 规则出错:`, error); return false; }
    };
    const replacement = (content: string, node: HTMLElement): string => {
      try { return rule.replacement(content, node); }
      // Better a block kept as HTML than a lost one.
      catch (error) { console.error(`[plugin:${entry.pluginId}] Markdown 转换出错:`, error); return `\n\n${node.outerHTML}\n\n`; }
    };
    td.addRule(`plugin:${entry.key}:${rule.name}`, { filter: (node) => matches(node as HTMLElement), replacement: (content, node) => replacement(content, node as HTMLElement) });
    return [{ matches, replacement }];
  });
  if (!rules.length) return;
  // Turndown answers empty elements with its blank rule before any other rule is asked, and an atom block usually
  // renders as one (<div data-x="..."></div>). Without this the block would disappear from the Markdown.
  const blank = (td as unknown as { rules?: { blankRule?: { replacement: (content: string, node: HTMLElement, options: unknown) => string } } }).rules?.blankRule;
  if (!blank) return;
  const previous = blank.replacement;
  blank.replacement = (content, node, options) => {
    const rule = node.nodeType === 1 ? rules.find((candidate) => candidate.matches(node)) : undefined;
    return rule ? rule.replacement(content, node) : previous(content, node, options);
  };
}

// ---------- active editor and events ----------

/** Called by the editors; `null` only clears it when `bridge` is still the active one. */
export function setActiveEditorBridge(bridge: ActiveEditorBridge | null, previous?: ActiveEditorBridge): void {
  if (bridge === null && previous && activeEditor !== previous) return;
  activeEditor = bridge;
}

export function getActiveEditorBridge(): ActiveEditorBridge | null {
  return activeEditor;
}

export function emitEditorEvent(event: EditorEventName, payload: Record<string, unknown>): void {
  if (!eventListeners.size) return;
  for (const listener of [...eventListeners]) listener(event, payload);
}

export function onEditorEvent(listener: (event: EditorEventName, payload: Record<string, unknown>) => void): () => void {
  eventListeners.add(listener);
  return () => { eventListeners.delete(listener); };
}

export function hasEditorEventListeners(): boolean {
  return eventListeners.size > 0;
}

// ---------- React bindings ----------

export function usePluginSlashCommands(): PluginSlashCommand[] {
  return useSyncExternalStore((listener) => subscribeEditorPlugins("slash", listener), pluginSlashCommands, pluginSlashCommands);
}

export function usePluginTiptapRevision(): number {
  return useSyncExternalStore((listener) => subscribeEditorPlugins("tiptap", listener), pluginTiptapRevision, pluginTiptapRevision);
}

export function useEditorPluginsStarting(): boolean {
  return useSyncExternalStore((listener) => subscribeEditorPlugins("starting", listener), editorPluginsStarting, editorPluginsStarting);
}
