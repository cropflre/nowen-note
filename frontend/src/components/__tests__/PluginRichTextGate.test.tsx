import i18n from "@/i18n";
import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Node } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPluginTiptapEntry, beginEditorPluginStartup } from "@/lib/editorPluginRegistry";
import { PluginRichTextGate } from "../PluginRichTextGate";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const cleanups: Array<() => void> = [];
let editors = 0;

/** Stands in for the rich-text editor: counts how often one is built. */
function Editor() {
  useEffect(() => { editors++; }, []);
  return <div data-editor="" />;
}

function addPluginBlock(id: string) {
  const dispose = addPluginTiptapEntry({ key: `dev.test:${id}`, pluginId: "dev.test", id, extensions: [Node.create({ name: id, group: "block", atom: true })] });
  cleanups.push(dispose);
  return dispose;
}

async function render(props: { canRebuild?: () => Promise<boolean>; onRebuilt?: () => void }) {
  await act(async () => {
    root.render(<PluginRichTextGate canRebuild={props.canRebuild ?? (async () => true)} onRebuilt={props.onRebuilt}><Editor /></PluginRichTextGate>);
  });
}

const banner = () => container.querySelector("[data-plugin-editor-reload]");
const reload = () => act(async () => { (banner()!.querySelector("button") as HTMLButtonElement).click(); });

beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
  editors = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("PluginRichTextGate", () => {
  it("builds the editor at once when no plugins are starting", async () => {
    const onRebuilt = vi.fn();
    await render({ onRebuilt });
    expect(editors).toBe(1);
    expect(banner()).toBeNull();
    expect(onRebuilt).not.toHaveBeenCalled();
  });

  it("waits for plugins that are starting, then builds the editor once, with their extensions", async () => {
    const end = beginEditorPluginStartup();
    cleanups.push(end);
    const onRebuilt = vi.fn();
    await render({ onRebuilt });
    expect(editors).toBe(0);
    expect(container.querySelector("[aria-busy=true]")).not.toBeNull();

    // The plugin registers its block while starting: no editor without it, so no reload is offered afterwards.
    await act(async () => { addPluginBlock("counter"); });
    expect(editors).toBe(0);
    await act(async () => { end(); });
    expect(editors).toBe(1);
    expect(banner()).toBeNull();
    // The editor came later than the note: the page records its clean rendering again.
    expect(onRebuilt).toHaveBeenCalledTimes(1);
  });

  it("DCC-002: offers a reload when plugin extensions change, and rebuilds only when nothing would be lost", async () => {
    const canRebuild = vi.fn(async () => false);
    const onRebuilt = vi.fn();
    await render({ canRebuild, onRebuilt });
    await act(async () => { addPluginBlock("counter"); });
    expect(banner()?.textContent).toContain("插件的编辑器扩展有变化");
    expect(editors).toBe(1);

    // Unsaved edits: the editor that shows them stays.
    await reload();
    expect(canRebuild).toHaveBeenCalledTimes(1);
    expect(editors).toBe(1);
    expect(banner()).not.toBeNull();
    expect(onRebuilt).not.toHaveBeenCalled();

    canRebuild.mockResolvedValue(true);
    await reload();
    expect(editors).toBe(2);
    expect(banner()).toBeNull();
    expect(onRebuilt).toHaveBeenCalledTimes(1);
  });

  it("rebuilds with the extensions of the moment the rebuild is allowed", async () => {
    let allow: (value: boolean) => void = () => {};
    const canRebuild = vi.fn(() => new Promise<boolean>((resolve) => { allow = resolve; }));
    await render({ canRebuild });
    await act(async () => { addPluginBlock("counter"); });
    await act(async () => { (banner()!.querySelector("button") as HTMLButtonElement).click(); });
    // Another change while the pending edit is being saved.
    await act(async () => { addPluginBlock("todo"); });
    await act(async () => { allow(true); });
    expect(editors).toBe(2);
    expect(banner()).toBeNull();
  });
});
