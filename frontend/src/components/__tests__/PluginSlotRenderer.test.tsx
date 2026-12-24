import i18n from "@/i18n";
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  manifest: vi.fn(),
  token: vi.fn((): string | null => "token"),
  navigate: vi.fn(),
}));
vi.mock("@/lib/pluginApi", () => ({ pluginApi: { frontendManifest: mocks.manifest }, PLUGIN_CONTRIBUTIONS_CHANGED_EVENT: "nowen:plugin-contributions-changed" }));
vi.mock("@/lib/authSession", () => ({ getAccessToken: mocks.token, fetchWithAuthRefresh: vi.fn() }));
vi.mock("@/lib/api.impl", () => ({ getBaseUrl: () => "/api", getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/appPathNavigation", () => ({ pushAppPathState: mocks.navigate }));
vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: { activeNote: { id: "note-1" } } }) }));

import {
  __unrestrictedPluginHostTesting as testing, getHostContextState, syncUnrestrictedPlugins, type NowenFrontendHostApi,
} from "@/lib/unrestrictedPluginHost";
import { PluginEditorPanelButtons, PluginEditorPanelSlot, PluginEditorSidebarHost } from "../PluginEditorSidebarHost";
import { PluginExtPage, PluginView, pluginContextMenuItems, UnrestrictedPluginRuntime } from "../PluginSlotRenderer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function render(element: React.ReactNode) {
  await act(async () => { root.render(element); });
}

/** Loads one plugin whose onload is `onload`. */
async function loadPlugin(onload: (host: NowenFrontendHostApi) => void) {
  testing.setImporter(async () => ({ onload }));
  mocks.manifest.mockResolvedValue([{ id: "dev.test", name: "Test", version: "1.0.0", frontendUrl: "/api/ext-assets/dev.test/~1/index.js", styleUrls: [], assetsBaseUrl: "/api/ext-assets/dev.test/", reloadNonce: 1 }]);
  await act(async () => { await syncUnrestrictedPlugins(); });
}

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  await testing.reset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.token.mockReturnValue("token");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  await act(async () => { await testing.reset(); });
  vi.restoreAllMocks();
});

describe("PluginView", () => {
  it("keeps a throwing plugin inside its own slot, for React and DOM views alike", async () => {
    const Broken = () => { throw new Error("render failed"); };
    await render(<>
      <PluginView pluginId="dev.react" renderer={{ type: "react", Component: Broken }} props={{}} />
      <PluginView pluginId="dev.dom" renderer={{ type: "dom", mount: () => { throw new Error("mount failed"); } }} props={{}} />
      <PluginView pluginId="dev.ok" renderer={{ type: "react", Component: () => <p>still here</p> }} props={{}} />
    </>);
    const alerts = [...container.querySelectorAll('[role="alert"]')].map((element) => element.textContent);
    expect(alerts).toEqual([expect.stringContaining("render failed"), expect.stringContaining("mount failed")]);
    expect(container.textContent).toContain("still here");
  });

  it("mounts DOM views into their container and runs their cleanup when they go away", async () => {
    const cleanup = vi.fn();
    const renderer = { type: "dom" as const, mount: (element: HTMLElement, props: { text: string }) => { element.textContent = props.text; return cleanup; } };
    const props = { text: "from plain DOM" };
    await render(<PluginView pluginId="dev.dom" renderer={renderer} props={props} />);
    expect(container.textContent).toBe("from plain DOM");
    await render(null);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});

describe("slots", () => {
  it("a plugin page receives the path below its route; an unknown page says so once plugins are loaded", async () => {
    await loadPlugin((host) => {
      host.ui.registerNavItem({ id: "home", label: "Home", route: "home", render: { type: "react", Component: ({ path }) => <p>home:{path}</p> } });
      host.ui.registerNavItem({ id: "detail", label: "Detail", route: "home/items", render: { type: "react", Component: ({ path }) => <p>detail:{path}</p> } });
    });
    await render(<PluginExtPage pluginId="dev.test" path="home/items/42" />);
    expect(container.textContent).toContain("detail:home/items/42");
    await render(<PluginExtPage pluginId="dev.test" path="home" />);
    expect(container.textContent).toContain("home:home");
    await render(<PluginExtPage pluginId="dev.other" path="" />);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("插件页面不存在");
  });

  it("context menu entries come after a separator and carry action ids the menus can route", async () => {
    await loadPlugin((host) => { host.ui.registerContextMenuItem({ id: "export", target: "note", label: "Export", onClick: () => {} }); });
    const { getPluginSlots } = await import("@/lib/unrestrictedPluginHost");
    const items = pluginContextMenuItems("note", { id: "n1" }, getPluginSlots().contextMenuItems);
    expect(items.map((item) => [item.id, item.separator ?? false])).toEqual([["nowen-plugin-menu-separator", true], ["nowen-plugin-menu:dev.test:export", false]]);
    expect(pluginContextMenuItems("task", {}, getPluginSlots().contextMenuItems)).toEqual([]);
  });

  it("an editor panel opens from the toolbar, follows the note and keeps its state across note switches", async () => {
    function Counter({ note }: { note: { id: string } }) {
      const [count, setCount] = useState(0);
      return <button type="button" data-testid="counter" onClick={() => setCount((value) => value + 1)}>{note.id}:{count}</button>;
    }
    await loadPlugin((host) => {
      host.ui.registerEditorSidebar({ id: "outline", title: "Outline", render: { type: "react", Component: Counter as never } });
    });
    const editor = (noteId: string) => <PluginEditorSidebarHost>
      <PluginEditorPanelButtons />
      {/* key: the editor is rebuilt for every note, like EditorPane is. */}
      <div key={noteId}><PluginEditorPanelSlot note={{ id: noteId, title: noteId, notebookId: null, contentFormat: null }} canWrite /></div>
    </PluginEditorSidebarHost>;
    await render(editor("note-a"));
    expect(container.querySelector("[data-plugin-editor-panel]")).toBeNull();
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-plugin-editor-panel-button="dev.test:outline"]')!.click(); });
    const counter = () => container.querySelector<HTMLButtonElement>('[data-testid="counter"]')!;
    expect(counter().textContent).toBe("note-a:0");
    await act(async () => { counter().click(); });
    await render(editor("note-b"));
    expect(counter().textContent).toBe("note-b:1");
  });
});

describe("UnrestrictedPluginRuntime", () => {
  it("loads plugins, follows the active note, runs shortcuts and shows status bar items and dialogs", async () => {
    const run = vi.fn();
    let host: NowenFrontendHostApi | undefined;
    testing.setImporter(async () => ({
      onload: (given: NowenFrontendHostApi) => {
        host = given;
        given.ui.registerCommand({ id: "go", title: "Go", shortcut: "Mod+Shift+K", run });
        given.ui.registerStatusBarItem({ id: "words", align: "right", render: { type: "react", Component: () => <span>42 words</span> } });
      },
    }));
    mocks.manifest.mockResolvedValue([{ id: "dev.test", name: "Test", version: "1.0.0", frontendUrl: "/api/ext-assets/dev.test/~1/index.js", styleUrls: [], assetsBaseUrl: "/api/ext-assets/dev.test/", reloadNonce: 1 }]);
    await render(<UnrestrictedPluginRuntime />);
    await act(async () => { await syncUnrestrictedPlugins(); });

    expect(getHostContextState().activeNoteId).toBe("note-1");
    expect(container.querySelector('[data-plugin-status-bar="right"]')?.textContent).toBe("42 words");

    // A shortcut Nowen already handled stays Nowen's.
    const handled = new KeyboardEvent("keydown", { key: "K", code: "KeyK", ctrlKey: true, shiftKey: true, cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(run).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "K", code: "KeyK", ctrlKey: true, metaKey: false, shiftKey: true, cancelable: true }));
    expect(run).toHaveBeenCalledTimes(1);

    await act(async () => { host!.ui.openModal({ title: "Settings", render: { type: "react", Component: ({ close }) => <button type="button" onClick={close}>done</button> } }); });
    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe("Settings");
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(window.NowenHost?.React.useState).toBe(React.useState); // one React for Nowen and its plugins
  });
});

declare global {
  interface Window { NowenHost?: { React: typeof React } }
}
