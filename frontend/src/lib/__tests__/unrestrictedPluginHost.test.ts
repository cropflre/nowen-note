import i18n from "@/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  manifest: vi.fn(),
  token: vi.fn((): string | null => "token"),
  fetch: vi.fn(async () => new Response("{}")),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("@/lib/pluginApi", () => ({ pluginApi: { frontendManifest: mocks.manifest } }));
vi.mock("@/lib/authSession", () => ({ getAccessToken: mocks.token, fetchWithAuthRefresh: mocks.fetch }));
vi.mock("@/lib/api.impl", () => ({ getBaseUrl: () => "http://nas:5173/api", getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/toast", () => ({ toast: { error: mocks.toastError, info: mocks.toastInfo, success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/lib/appPathNavigation", () => ({ pushAppPathState: mocks.navigate }));

import {
  __unrestrictedPluginHostTesting as testing, getPluginSlots, matchesShortcut, pluginMenuEntries, runPluginMenuAction, runPluginCallback,
  syncUnrestrictedPlugins, updateHostContext, type NowenFrontendHostApi,
} from "../unrestrictedPluginHost";

type Module = { onload?: (host: NowenFrontendHostApi) => void | Promise<void>; onunload?: () => void | Promise<void> };

function item(id: string, nonce = 1, extra: Record<string, unknown> = {}) {
  return { id, name: id, version: "1.0.0", frontendUrl: `/api/ext-assets/${id}/~${nonce}/frontend/index.js`, styleUrls: [], assetsBaseUrl: `/api/ext-assets/${id}/`, reloadNonce: nonce, ...extra };
}

const modules = new Map<string, Module>();
const imported: string[] = [];
const dom = { type: "dom" as const, mount: () => {} };

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  await testing.reset();
  modules.clear();
  imported.length = 0;
  vi.clearAllMocks();
  mocks.token.mockReturnValue("token");
  testing.setImporter(async (url) => {
    imported.push(url);
    const module = [...modules].find(([id]) => url.includes(`/ext-assets/${id}/`))?.[1];
    if (!module) throw new Error(`no module for ${url}`);
    return module;
  });
});

afterEach(async () => {
  await testing.reset();
});

it("localizes plugin callback errors across all five languages, preserving the plugin ID and original diagnostic", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const [locale, action] of [["zh-CN", "快捷键命令"], ["zh-TW", "快捷鍵命令"], ["en", "shortcut command"], ["ja", "ショートカットコマンド"], ["ko", "단축키 명령"]]) {
      await i18n.changeLanguage(locale);
      runPluginCallback("dev.test", "快捷键命令", () => { throw new Error("original diagnostic"); });
      await Promise.resolve();
      const message = mocks.toastError.mock.calls.at(-1)?.[0];
      expect(message).toContain(action);
      expect(message).toContain("dev.test");
      expect(message).toContain("original diagnostic");
    }
  } finally {
    log.mockRestore();
  }
});

describe("loading API V4 plugin frontends", () => {
  it("loads the entry and styles from the server, and a reload removes everything the old code registered", async () => {
    const unloaded = vi.fn();
    let host: NowenFrontendHostApi | undefined;
    modules.set("dev.alpha", {
      onload: (given) => {
        host = given;
        given.ui.registerNavItem({ id: "home", label: "Alpha", route: "/home/", render: dom });
        given.ui.registerCommand({ id: "hello", title: "Hello", shortcut: "Mod+Shift+K", run: () => {} });
        // Never disposed by the plugin: the host has to clean up after it.
        given.ui.registerStatusBarItem({ id: "clock", render: dom });
      },
      onunload: unloaded,
    });
    mocks.manifest.mockResolvedValue([item("dev.alpha", 1, { styleUrls: ["/api/ext-assets/dev.alpha/~1/frontend/style.css"] })]);
    await syncUnrestrictedPlugins();

    expect(imported).toEqual(["http://nas:5173/api/ext-assets/dev.alpha/~1/frontend/index.js"]);
    expect([...document.querySelectorAll<HTMLLinkElement>('link[data-nowen-plugin-style="dev.alpha"]')].map((link) => link.href))
      .toEqual(["http://nas:5173/api/ext-assets/dev.alpha/~1/frontend/style.css"]);
    expect(host?.pluginId).toBe("dev.alpha");
    const slots = getPluginSlots();
    expect(slots.navItems.map((nav) => [nav.key, nav.route])).toEqual([["dev.alpha:home", "home"]]);
    expect(slots.commands).toHaveLength(1);
    expect(slots.statusBarItems[0].align).toBe("left");
    expect(slots.plugins).toEqual([{ id: "dev.alpha", name: "dev.alpha", version: "1.0.0", error: null }]);
    expect(slots.ready).toBe(true);

    // Same nonce: nothing to do.
    await syncUnrestrictedPlugins();
    expect(imported).toHaveLength(1);

    const oldHost = host!;
    mocks.manifest.mockResolvedValue([item("dev.alpha", 2)]);
    await syncUnrestrictedPlugins();
    expect(unloaded).toHaveBeenCalledTimes(1);
    expect(imported).toEqual([
      "http://nas:5173/api/ext-assets/dev.alpha/~1/frontend/index.js",
      "http://nas:5173/api/ext-assets/dev.alpha/~2/frontend/index.js",
    ]);
    expect(document.querySelectorAll('link[data-nowen-plugin-style="dev.alpha"]')).toHaveLength(0);
    expect(getPluginSlots().navItems).toHaveLength(1);
    expect(getPluginSlots().statusBarItems).toHaveLength(1);

    expect(() => oldHost.ui.registerCommand({ id: "late", title: "Late", run: () => {} })).toThrow(/已卸载/);
  });

  it("gives up on an onload that never settles after 10 seconds, marks the plugin and loads the others", async () => {
    vi.useFakeTimers();
    try {
      let host: NowenFrontendHostApi | undefined;
      modules.set("dev.stuck", {
        onload: (given) => {
          host = given;
          given.ui.registerNavItem({ id: "half", label: "Half", route: "/half", render: dom });
          return new Promise<void>(() => {});
        },
      });
      modules.set("dev.fine", { onload: (given) => { given.ui.registerNavItem({ id: "ok", label: "OK", route: "/ok", render: dom }); } });
      mocks.manifest.mockResolvedValue([item("dev.stuck"), item("dev.fine")]);
      const synced = syncUnrestrictedPlugins();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(getPluginSlots().ready).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await synced;

      expect(getPluginSlots().ready).toBe(true);
      expect(getPluginSlots().navItems.map((nav) => nav.key)).toEqual(["dev.fine:ok"]);
      expect(getPluginSlots().plugins.find((plugin) => plugin.id === "dev.stuck")?.error).toContain("10");
      expect(() => host!.ui.registerCommand({ id: "late", title: "Late", run: () => {} })).toThrow(/已卸载/);
      const late = vi.fn();
      expect(() => host!.context.subscribe(late)).toThrow(/已卸载/);
      updateHostContext({ activeNoteId: "late-note" });
      expect(late).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait for an onunload that never settles longer than 5 seconds", async () => {
    vi.useFakeTimers();
    try {
      modules.set("dev.sticky", {
        onload: (given) => { given.ui.registerNavItem({ id: "home", label: "Home", route: "/home", render: dom }); },
        onunload: () => new Promise<void>(() => {}),
      });
      modules.set("dev.next", { onload: (given) => { given.ui.registerNavItem({ id: "ok", label: "OK", route: "/ok", render: dom }); } });
      mocks.manifest.mockResolvedValue([item("dev.sticky")]);
      await syncUnrestrictedPlugins();
      mocks.manifest.mockResolvedValue([item("dev.next")]);
      const synced = syncUnrestrictedPlugins();
      await vi.advanceTimersByTimeAsync(5_000);
      await synced;
      expect(getPluginSlots().navItems.map((nav) => nav.key)).toEqual(["dev.next:ok"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a plugin that fails to start leaves nothing behind and does not stop the others", async () => {
    modules.set("dev.broken", {
      onload: (host) => {
        host.ui.registerDashboardWidget({ id: "half", title: "Half", render: dom });
        throw new Error("boom");
      },
    });
    modules.set("dev.fine", { onload: (host) => { host.ui.registerDashboardWidget({ id: "ok", title: "OK", render: dom }); } });
    mocks.manifest.mockResolvedValue([item("dev.broken"), item("dev.fine")]);
    await syncUnrestrictedPlugins();

    expect(getPluginSlots().dashboardWidgets.map((widget) => widget.key)).toEqual(["dev.fine:ok"]);
    expect(getPluginSlots().plugins.find((plugin) => plugin.id === "dev.broken")?.error).toBe("boom");
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });

  it("signing out or disabling unloads plugins; a server that cannot be reached keeps them running", async () => {
    const unloaded = vi.fn();
    modules.set("dev.alpha", { onload: (host) => { host.ui.registerCommand({ id: "c", title: "C", run: () => {} }); }, onunload: unloaded });
    mocks.manifest.mockResolvedValue([item("dev.alpha")]);
    await syncUnrestrictedPlugins();

    mocks.manifest.mockRejectedValueOnce(new Error("offline"));
    await syncUnrestrictedPlugins();
    expect(getPluginSlots().commands).toHaveLength(1);

    mocks.token.mockReturnValue(null);
    await syncUnrestrictedPlugins();
    expect(unloaded).toHaveBeenCalledTimes(1);
    expect(getPluginSlots().commands).toHaveLength(0);
    expect(getPluginSlots().plugins).toEqual([]);
  });

  it("rejects a second registration with the same id and lets one id be reused after its disposer ran", async () => {
    modules.set("dev.alpha", {
      onload: (host) => {
        const dispose = host.ui.registerCommand({ id: "same", title: "One", run: () => {} });
        expect(() => host.ui.registerCommand({ id: "same", title: "Two", run: () => {} })).toThrow(/已注册/);
        dispose();
        host.ui.registerCommand({ id: "same", title: "Three", run: () => {} });
      },
    });
    mocks.manifest.mockResolvedValue([item("dev.alpha")]);
    await syncUnrestrictedPlugins();
    expect(getPluginSlots().commands.map((command) => command.title)).toEqual(["Three"]);
  });
});

describe("host services", () => {
  it("api.fetch sends the user's token to the Nowen server and only accepts /api paths", async () => {
    let host: NowenFrontendHostApi | undefined;
    modules.set("dev.alpha", { onload: (given) => { host = given; } });
    mocks.manifest.mockResolvedValue([item("dev.alpha")]);
    await syncUnrestrictedPlugins();

    await host!.api.fetch("/api/notes?limit=1", { method: "GET" });
    await host!.api.extFetch("dev.alpha", "items/1");
    const calls = mocks.fetch.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls[0][0]).toBe("http://nas:5173/api/notes?limit=1");
    expect(new Headers(calls[0][1].headers).get("Authorization")).toBe("Bearer token");
    expect(calls[1][0]).toBe("http://nas:5173/api/ext/dev.alpha/items/1");
    expect(() => host!.api.fetch("https://elsewhere.example/steal")).toThrow(/\/api\//);
  });

  it("menu entries run with their context; broken when() hides only that entry", async () => {
    const clicked = vi.fn();
    modules.set("dev.alpha", {
      onload: (host) => {
        host.ui.registerContextMenuItem({ id: "a", target: "note", label: "A", onClick: clicked });
        host.ui.registerContextMenuItem({ id: "b", target: "note", label: "B", when: () => { throw new Error("bad"); }, onClick: () => {} });
        host.ui.registerContextMenuItem({ id: "c", target: "task", label: "C", onClick: () => {} });
      },
    });
    mocks.manifest.mockResolvedValue([item("dev.alpha")]);
    await syncUnrestrictedPlugins();

    const entries = pluginMenuEntries(getPluginSlots().contextMenuItems, "note", { id: "n1" });
    expect(entries.map((entry) => entry.label)).toEqual(["A"]);
    expect(runPluginMenuAction("rename", { id: "n1" })).toBe(false);
    expect(runPluginMenuAction("nowen-plugin-menu:dev.alpha:a", { id: "n1" })).toBe(true);
    expect(clicked).toHaveBeenCalledWith({ id: "n1" });
  });

  it("modals close through the function openModal returns, and unloading closes them too", async () => {
    let host: NowenFrontendHostApi | undefined;
    modules.set("dev.alpha", { onload: (given) => { host = given; } });
    mocks.manifest.mockResolvedValue([item("dev.alpha")]);
    await syncUnrestrictedPlugins();

    const close = host!.ui.openModal({ title: "One", render: dom });
    host!.ui.openModal({ title: "Two", render: dom });
    expect(getPluginSlots().modals.map((modal) => modal.title)).toEqual(["One", "Two"]);
    close();
    getPluginSlots().modals[0].close();
    expect(getPluginSlots().modals).toEqual([]);

    host!.ui.openModal({ title: "Three", render: dom });
    mocks.manifest.mockResolvedValue([]);
    await syncUnrestrictedPlugins();
    expect(getPluginSlots().modals).toEqual([]);
  });
});

describe("matchesShortcut", () => {
  const key = (init: Partial<KeyboardEvent>) => ({ key: "", code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });
  it("maps Mod to Cmd on macOS and Ctrl elsewhere", () => {
    expect(matchesShortcut("Mod+Shift+K", key({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(matchesShortcut("Mod+Shift+K", key({ key: "K", code: "KeyK", metaKey: true, shiftKey: true }), false)).toBe(false);
    expect(matchesShortcut("Mod+Shift+K", key({ key: "K", code: "KeyK", metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(matchesShortcut("Mod+K", key({ key: "k", code: "KeyK", ctrlKey: true, shiftKey: true }), false)).toBe(false);
  });
  it("recognises the physical key when Alt changes the character", () => {
    expect(matchesShortcut("Alt+K", key({ key: "˚", code: "KeyK", altKey: true }), true)).toBe(true);
    expect(matchesShortcut("Alt+1", key({ key: "¡", code: "Digit1", altKey: true }), true)).toBe(true);
  });
});

describe("editor extensions", () => {
  it("registers Tiptap, CodeMirror and slash command extensions for the plugin and removes them on unload", async () => {
    const registry = await import("@/lib/editorPluginRegistry");
    const { updateHostContext } = await import("../unrestrictedPluginHost");
    const opened: unknown[] = [];
    let libraries: Awaited<ReturnType<NowenFrontendHostApi["editor"]["libraries"]>> | undefined;
    modules.set("dev.alpha", {
      onload: async (host) => {
        libraries = await host.editor.libraries();
        const { Node } = libraries.tiptap.core;
        expect(() => host.editor.registerTiptapExtension({ id: "bad", createExtension: () => ({ not: "an extension" }) })).toThrow(/Tiptap/);
        host.editor.registerTiptapExtension({ id: "block", createExtension: () => Node.create({ name: "alphaBlock", group: "block", atom: true }) });
        host.editor.registerCodeMirrorExtension({ id: "theme", createExtension: () => libraries!.codemirror.view.EditorView.theme({}) });
        host.editor.registerSlashCommand({ id: "hello", label: "Hello", run: () => {} });
        host.editor.on("note.open", (payload) => { opened.push(payload); });
        host.editor.on("selection.change", () => { throw new Error("listener failed"); });
      },
    });
    const revision = registry.pluginTiptapRevision();
    mocks.manifest.mockResolvedValue([item("dev.alpha")]);
    await syncUnrestrictedPlugins();

    expect(registry.pluginTiptapExtensions().map((extension) => extension.name)).toEqual(["alphaBlock"]);
    expect(registry.pluginTiptapRevision()).toBeGreaterThan(revision);
    expect(registry.pluginCodeMirrorEntries().map((entry) => entry.key)).toEqual(["dev.alpha:theme"]);
    expect(registry.pluginSlashCommands().map((command) => command.label)).toEqual(["Hello"]);

    updateHostContext({ activeNoteId: "note-1" });
    updateHostContext({ activeNoteId: "note-1" });
    expect(opened).toEqual([{ noteId: "note-1" }]);
    registry.emitEditorEvent("selection.change", { text: "x" });
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("listener failed"));

    mocks.manifest.mockResolvedValue([]);
    await syncUnrestrictedPlugins();
    expect(registry.pluginTiptapExtensions()).toEqual([]);
    expect(registry.pluginCodeMirrorEntries()).toEqual([]);
    expect(registry.pluginSlashCommands()).toEqual([]);
    updateHostContext({ activeNoteId: "note-2" });
    expect(opened).toHaveLength(1);
  });

  it("marks plugins as starting from the moment a sync is asked for until it has loaded them", async () => {
    const registry = await import("@/lib/editorPluginRegistry");
    let finish: (() => void) | undefined;
    modules.set("dev.alpha", { onload: () => new Promise<void>((resolve) => { finish = resolve; }) });
    mocks.manifest.mockResolvedValue([item("dev.alpha")]);

    const synced = syncUnrestrictedPlugins();
    // Already before the queued sync runs: an editor rendered now would be built without the plugin.
    expect(registry.editorPluginsStarting()).toBe(true);
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(registry.editorPluginsStarting()).toBe(true);
    finish!();
    await synced;
    expect(registry.editorPluginsStarting()).toBe(false);
  });

  it("stops holding editors back once a plugin has taken EDITOR_PLUGIN_STARTUP_WAIT_MS to start", async () => {
    const registry = await import("@/lib/editorPluginRegistry");
    let finish: (() => void) | undefined;
    modules.set("dev.alpha", { onload: () => new Promise<void>((resolve) => { finish = resolve; }) });
    mocks.manifest.mockResolvedValue([item("dev.alpha")]);
    vi.useFakeTimers();
    let synced: Promise<void> | undefined;
    try {
      synced = syncUnrestrictedPlugins();
      await vi.advanceTimersByTimeAsync(registry.EDITOR_PLUGIN_STARTUP_WAIT_MS - 1);
      expect(finish).toBeDefined();
      expect(registry.editorPluginsStarting()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(registry.editorPluginsStarting()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    finish!();
    await synced;
    expect(registry.editorPluginsStarting()).toBe(false);
  });
});
