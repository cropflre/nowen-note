import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const slots = vi.hoisted(() => ({ contextMenuItems: [] as unknown[] }));
const ran = vi.hoisted(() => vi.fn());
vi.mock("@/lib/unrestrictedPluginHost", () => ({
  usePluginSlots: () => slots, getHostContextState: () => ({ activeNoteId: "note-1" }), runPluginMenuAction: ran,
}));
vi.mock("@/components/PluginSlotRenderer", () => ({
  pluginContextMenuItems: (_target: string, _ctx: unknown, items: Array<{ key: string; label: string }>) => items.map((item) => ({ id: item.key, label: item.label })),
}));
vi.mock("@/components/ContextMenu", () => ({
  default: ({ items, onAction }: { items: Array<{ id: string; label: string }>; onAction: (id: string) => void }) =>
    <div role="menu">{items.map((item) => <button key={item.id} data-id={item.id} onClick={() => onAction(item.id)}>{item.label}</button>)}</div>,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { writeEditorExperiencePrefs } from "@/lib/editorExperiencePreferences";
import MarkdownPluginContextMenu, { type MarkdownPluginContextMenuHandle } from "../MarkdownPluginContextMenu";

/** Internal block identity, hidden in the editor and none of a plugin's business. */
const MARKER = " ^blk_69c86a2b-ab5b-426d-8239-f859ba3b93af";
let root: Root;
let view: EditorView;
const handle = createRef<MarkdownPluginContextMenuHandle>();
const rightClick = (init: MouseEventInit = {}) => new MouseEvent("contextmenu", { cancelable: true, clientX: 10, clientY: 10, ...init });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  ran.mockReset().mockReturnValue(true);
  slots.contextMenuItems = [{ key: "dev.a:count", label: "Count" }];
  view = new EditorView({ state: EditorState.create({ doc: `one two${MARKER}`, selection: { anchor: 4, head: 7 + MARKER.length } }), parent: document.body });
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root.render(<MarkdownPluginContextMenu ref={handle} />));
});
afterEach(() => { act(() => root.unmount()); view.destroy(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("plugin entries in the Markdown editor's context menu", () => {
  it("gives the command the same context as the rich text editor", async () => {
    const event = rightClick();
    await act(async () => { expect(handle.current!.open(event, view)).toBe(true); });
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    expect(event.defaultPrevented).toBe(true);
    await act(async () => document.querySelector<HTMLButtonElement>('[data-id="dev.a:count"]')!.click());
    expect(ran).toHaveBeenCalledWith("dev.a:count", { noteId: "note-1", selectionText: "two", from: 4, to: 7 + MARKER.length });
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("leaves the browser's menu alone without plugin entries, with Shift, or when switched off", () => {
    const shifted = rightClick({ shiftKey: true });
    expect(handle.current!.open(shifted, view)).toBe(false);
    expect(shifted.defaultPrevented).toBe(false);
    writeEditorExperiencePrefs({ enableEditorContextMenu: false });
    expect(handle.current!.open(rightClick(), view)).toBe(false);
    writeEditorExperiencePrefs({ enableEditorContextMenu: true });
    slots.contextMenuItems = [];
    act(() => root.render(<MarkdownPluginContextMenu ref={handle} key="empty" />));
    expect(handle.current!.open(rightClick(), view)).toBe(false);
  });
});
