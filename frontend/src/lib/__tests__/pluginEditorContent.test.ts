import { afterEach, describe, expect, it } from "vitest";
import { Mark, mergeAttributes, Node } from "@tiptap/core";
import { repairTiptapJson } from "@/lib/tiptapSchemaRepair";
import { markdownToTiptapJSON, tiptapJsonToMarkdown } from "@/lib/contentFormat";
import { noteContentToExportHtml } from "@/lib/exportServiceCore";
import {
  addPluginTiptapEntry, PLUGIN_BLOCK_PLACEHOLDER, PLUGIN_INLINE_PLACEHOLDER, PLUGIN_MARK_PLACEHOLDER, pluginTiptapRevision,
} from "@/lib/editorPluginRegistry";

/** A block a plugin would add: an interactive counter whose state lives in an attribute. */
const Counter = Node.create({
  name: "kitchenCounter",
  group: "block",
  atom: true,
  addAttributes: () => ({
    count: { default: 0, parseHTML: (element) => Number(element.getAttribute("data-count") || 0), renderHTML: (attrs) => ({ "data-count": String(attrs.count) }) },
  }),
  parseHTML: () => [{ tag: "div[data-kitchen-counter]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-kitchen-counter": "" })],
});
const Glow = Mark.create({
  name: "pluginGlow",
  addAttributes: () => ({ color: { default: null, parseHTML: (element) => element.getAttribute("data-glow"), renderHTML: (attrs) => ({ "data-glow": attrs.color }) } }),
  parseHTML: () => [{ tag: "span[data-glow]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", HTMLAttributes, 0],
});

const counter = { type: "kitchenCounter", attrs: { count: 3 } };
const chip = { type: "pluginChip", attrs: { label: "inline thing" } };
const glowMark = { type: "pluginGlow", attrs: { color: "red" } };
const note = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "before" }] },
    counter,
    { type: "paragraph", content: [{ type: "text", text: "glowing", marks: [glowMark] }, chip, { type: "text", text: " after" }] },
  ],
};

type JsonNode = { type: string; attrs?: Record<string, unknown>; marks?: Array<{ type: string; attrs?: Record<string, unknown> }>; content?: JsonNode[]; text?: string };
const nodes = (doc: unknown): JsonNode[] => {
  const all: JsonNode[] = [];
  const walk = (node: JsonNode) => { all.push(node); node.content?.forEach(walk); };
  walk(doc as JsonNode);
  return all;
};
const originals = (doc: unknown, type: string) => nodes(doc).filter((node) => node.type === type).map((node) => JSON.parse(String(node.attrs?.original)));

let disposers: Array<() => void> = [];
afterEach(() => { disposers.forEach((dispose) => dispose()); disposers = []; });

describe("content of plugins that are not loaded", () => {
  it("DCC-002: survives the schema repair every note load runs, instead of becoming an empty document", () => {
    const repaired = repairTiptapJson(note);
    expect(nodes(repaired).filter((node) => node.type === "text").map((node) => node.text)).toEqual(["before", "glowing", " after"]);
    expect(originals(repaired, PLUGIN_BLOCK_PLACEHOLDER)).toEqual([counter]);
    expect(originals(repaired, PLUGIN_INLINE_PLACEHOLDER)).toEqual([chip]);
    const glowing = nodes(repaired).find((node) => node.text === "glowing")!;
    expect(glowing.marks?.map((mark) => [mark.type, JSON.parse(String(mark.attrs?.original))])).toEqual([[PLUGIN_MARK_PLACEHOLDER, glowMark]]);
    // Loading it again changes nothing.
    expect(repairTiptapJson(repaired)).toEqual(repaired);
  });

  it("DCC-002: survives switching to Markdown and back, and export", () => {
    const markdown = tiptapJsonToMarkdown(repairTiptapJson(note));
    expect(markdown).toContain("before");
    expect(markdown).toContain("data-nowen-plugin-node");
    const back = markdownToTiptapJSON(markdown);
    expect(originals(back, PLUGIN_BLOCK_PLACEHOLDER)).toEqual([counter]);
    expect(originals(back, PLUGIN_INLINE_PLACEHOLDER)).toEqual([chip]);
    // Straight from the stored note, without a repair first.
    expect(tiptapJsonToMarkdown(note)).toContain("data-nowen-plugin-node");
    expect(noteContentToExportHtml(JSON.stringify(note), "before glowing after")).toContain("data-nowen-plugin-node");
  });

  it("DCC-002: comes back as the plugin's own node once the plugin is loaded again", () => {
    const stored = repairTiptapJson(note);
    const before = pluginTiptapRevision();
    disposers.push(addPluginTiptapEntry({ key: "dev.kitchen:counter", pluginId: "dev.kitchen", id: "counter", extensions: [Counter, Glow] }));
    expect(pluginTiptapRevision()).toBeGreaterThan(before);

    const restored = repairTiptapJson(stored);
    expect(nodes(restored).find((node) => node.type === "kitchenCounter")?.attrs).toEqual({ count: 3 });
    expect(nodes(restored).find((node) => node.text === "glowing")?.marks).toEqual([glowMark]);
    // Still unknown: stays a placeholder.
    expect(originals(restored, PLUGIN_INLINE_PLACEHOLDER)).toEqual([chip]);
  });
});

describe("Markdown rules of plugins", () => {
  it("are used while the plugin is loaded and dropped with it", () => {
    disposers.push(addPluginTiptapEntry({
      key: "dev.kitchen:counter", pluginId: "dev.kitchen", id: "counter", extensions: [Counter],
      markdownRule: {
        name: "counter",
        filter: (element) => element.hasAttribute("data-kitchen-counter"),
        replacement: (_content, element) => `\n\n<div data-kitchen-counter="" data-count="${element.getAttribute("data-count")}" data-from-rule="1"></div>\n\n`,
      },
    }));
    const markdown = tiptapJsonToMarkdown({ type: "doc", content: [counter] });
    expect(markdown).toContain('data-from-rule="1"');
    expect(nodes(markdownToTiptapJSON(markdown)).find((node) => node.type === "kitchenCounter")?.attrs).toEqual({ count: 3 });

    disposers.pop()!();
    expect(tiptapJsonToMarkdown({ type: "doc", content: [counter] })).not.toContain("data-from-rule");
  });

  it("DCC-002: a plugin node without a rule goes through Markdown as a placeholder and is restored on load", () => {
    disposers.push(addPluginTiptapEntry({ key: "dev.kitchen:counter", pluginId: "dev.kitchen", id: "counter", extensions: [Counter, Glow] }));
    const markdown = tiptapJsonToMarkdown(note);
    expect(markdown).toContain("data-nowen-plugin-node");
    expect(markdown).toContain("data-nowen-plugin-mark");
    const restored = repairTiptapJson(markdownToTiptapJSON(markdown));
    expect(nodes(restored).find((node) => node.type === "kitchenCounter")?.attrs).toEqual({ count: 3 });
    expect(nodes(restored).find((node) => node.text === "glowing")?.marks).toEqual([glowMark]);
  });

  it("a rule that throws keeps the block as HTML instead of losing it", () => {
    disposers.push(addPluginTiptapEntry({
      key: "dev.kitchen:counter", pluginId: "dev.kitchen", id: "counter", extensions: [Counter],
      markdownRule: { name: "broken", filter: (element) => element.hasAttribute("data-kitchen-counter"), replacement: () => { throw new Error("rule failed"); } },
    }));
    const original = console.error;
    console.error = () => {};
    try {
      const back = markdownToTiptapJSON(tiptapJsonToMarkdown({ type: "doc", content: [counter] }));
      expect(nodes(back).find((node) => node.type === "kitchenCounter")?.attrs).toEqual({ count: 3 });
    } finally { console.error = original; }
  });
});
