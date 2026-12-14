import { describe, expect, it, vi, afterEach } from "vitest";
import { MessageChannel } from "node:worker_threads";
import { parsePluginAppPath, loadPluginAppPins, savePluginAppPins } from "../pluginApps";
import { connectPluginAppFrame } from "../pluginAppChannel";
import type { PluginAppSession } from "../pluginApi";
import { inferBrowserServerBaseUrl } from "../serverUrl";
import { buildAppPathUrl, resolveCurrentAppPathname } from "../appPathNavigation";

afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("V3 app navigation and account-local pins", () => {
  it("keeps app management routes distinct from server proxy prefixes", () => {
    expect(inferBrowserServerBaseUrl({ protocol: "https:", origin: "https://notes.example", pathname: "/apps/manage" })).toBe("");
    for (const route of ["/apps/studio", "/apps/discover", "/apps/studio/01234567-89ab-cdef-0123-456789abcdef", "/apps/personal/01234567-89ab-cdef-0123-456789abcdef"]) {
      expect(inferBrowserServerBaseUrl({ protocol: "https:", origin: "https://notes.example", pathname: route })).toBe("");
      expect(inferBrowserServerBaseUrl({ protocol: "https:", origin: "https://notes.example", pathname: "/nowen" + route })).toBe("https://notes.example/nowen");
      expect(resolveCurrentAppPathname("https://notes.example/nowen" + route)).toBe(route);
      expect(buildAppPathUrl(route, "https://notes.example/nowen/apps")).toBe("/nowen" + route);
    }
    expect(inferBrowserServerBaseUrl({ protocol: "https:", origin: "https://notes.example", pathname: "/nowen/apps/manage" })).toBe("https://notes.example/nowen");
    expect(resolveCurrentAppPathname("https://notes.example/nowen/apps/manage")).toBe("/apps/manage");
    expect(buildAppPathUrl("/apps", "https://notes.example/nowen/apps/manage")).toBe("/nowen/apps");
  });
  it("routes API V4 plugin pages of any depth, also below a proxy prefix", () => {
    for (const route of ["/ext/dev.smoke", "/ext/dev.smoke/home", "/ext/dev.smoke/home/items/42"]) {
      expect(inferBrowserServerBaseUrl({ protocol: "https:", origin: "https://notes.example", pathname: route })).toBe("");
      expect(inferBrowserServerBaseUrl({ protocol: "https:", origin: "https://notes.example", pathname: "/nowen" + route })).toBe("https://notes.example/nowen");
      expect(resolveCurrentAppPathname("https://notes.example/nowen" + route)).toBe(route);
    }
    expect(parsePluginAppPath("/ext/dev.smoke/home/items/42/")).toEqual({ matched: true, extPluginId: "dev.smoke", extPath: "home/items/42" });
    expect(parsePluginAppPath("/ext/dev.smoke")).toEqual({ matched: true, extPluginId: "dev.smoke", extPath: "" });
    for (const path of ["/ext", "/ext/core/home", "/ext/Dev.Smoke/home"]) expect(parsePluginAppPath(path).matched).toBe(false);
  });
  it("accepts only namespaced app routes without encoded or core-route overrides", () => {
    expect(parsePluginAppPath("/apps").matched).toBe(true);
    expect(parsePluginAppPath("/apps/manage")).toEqual({ matched: true, manage: true });
    expect(parsePluginAppPath("/apps/discover")).toEqual({ matched: true, discover: true });
    expect(parsePluginAppPath("/apps/discover/nowenlab.hello")).toEqual({ matched: false });
    expect(parsePluginAppPath("/apps/studio")).toEqual({ matched: true, studio: true });
    expect(parsePluginAppPath("/apps/personal/01234567-89ab-cdef-0123-456789abcdef")).toEqual({ matched: true, personalId: "01234567-89ab-cdef-0123-456789abcdef" });
    expect(parsePluginAppPath("/apps/studio/01234567-89ab-cdef-0123-456789abcdef")).toEqual({ matched: true, studio: true, studioId: "01234567-89ab-cdef-0123-456789abcdef" });
    expect(parsePluginAppPath("/apps/nowenlab.hello-app/home")).toEqual({ matched: true, pluginId: "nowenlab.hello-app", pageId: "home" });
    for (const path of ["/settings", "/apps/../settings", "/apps/%2e%2e/home", "/apps/nowenlab.app/home?x=1", "/apps/core/home", "/apps/personal/../settings", "/apps/studio/bad"]) expect(parsePluginAppPath(path).matched).toBe(false);
  });
  it("does not inherit another account's pinned apps", () => {
    const token = (id: string) => `x.${btoa(JSON.stringify({ userId: id }))}.x`;
    localStorage.setItem("nowen-token", token("alice")); savePluginAppPins(["nowenlab.hello-app/home"]);
    localStorage.setItem("nowen-token", token("bob")); expect(loadPluginAppPins()).toEqual([]);
    localStorage.setItem("nowen-token", token("alice")); expect(loadPluginAppPins()).toEqual(["nowenlab.hello-app/home"]);
  });
});
describe("V3 MessageChannel identity", () => {
  const session = { instanceId: "instance_12345", pluginId: "nowenlab.hello-app", nonce: "nonce_12345678", documentPath: "/plugin-ui-v3/one-use-ticket", expiresAt: Date.now() + 10000 };
  function setup(call: (message: Record<string, unknown>) => Promise<unknown> = vi.fn(async () => ({ ok: true })), limits?: PluginAppSession["limits"]) {
    vi.stubGlobal("MessageChannel", MessageChannel);
    const frame = document.createElement("iframe"); document.body.append(frame);
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => undefined);
    const fail = vi.fn(), ready = vi.fn();
    const connection = connectPluginAppFrame(frame, { ...session, limits }, call, fail, ready);
    const transfer = post.mock.calls[0] as unknown as [unknown, string, Transferable[]];
    const port = transfer[2][0] as unknown as MessagePort;
    port.start();
    return { port, connection, call, fail, ready, cleanup: () => { connection.close(); port.close(); frame.remove(); } };
  }
  it("uses the exact frame and transferred port, then rejects forged identity", async () => {
    const host = setup();
    try {
      host.port.postMessage({ protocol: "nowen.plugin-ui.v3", kind: "ready", pluginId: session.pluginId, instanceId: session.instanceId, nonce: session.nonce });
      await vi.waitFor(() => expect(host.ready).toHaveBeenCalledOnce());
      host.port.postMessage({ protocol: "nowen.plugin-ui.v3", kind: "request", pluginId: session.pluginId, instanceId: session.instanceId, nonce: "forged", requestId: "a", method: "storage.get", params: {} });
      await vi.waitFor(() => expect(host.fail).toHaveBeenCalledOnce()); expect(host.call).not.toHaveBeenCalled();
    } finally { host.cleanup(); }
  });
  it("rejects cyclic structured-clone payloads without forwarding HTTP calls", async () => {
    const host = setup();
    try {
      const identity = { protocol: "nowen.plugin-ui.v3", pluginId: session.pluginId, instanceId: session.instanceId, nonce: session.nonce };
      host.port.postMessage({ ...identity, kind: "ready" }); await vi.waitFor(() => expect(host.ready).toHaveBeenCalledOnce());
      const params: Record<string, unknown> = {}; params.self = params;
      host.port.postMessage({ ...identity, kind: "request", requestId: "cycle", method: "storage.set", params });
      await vi.waitFor(() => expect(host.fail).toHaveBeenCalledOnce()); expect(host.call).not.toHaveBeenCalled();
    } finally { host.cleanup(); }
  });
  it("relays only responses bound to this plugin, instance and request", async () => {
    const identity = { protocol: "nowen.plugin-ui.v3", pluginId: session.pluginId, instanceId: session.instanceId, nonce: session.nonce };
    const call = vi.fn(async message => ({ ...identity, kind: "response", requestId: message.requestId, ok: true, data: "stored" }));
    const host = setup(call), replies: Array<{ kind?: string; data?: unknown }> = []; host.port.onmessage = event => replies.push(event.data);
    try {
      host.port.postMessage({ ...identity, kind: "ready" }); await vi.waitFor(() => expect(host.ready).toHaveBeenCalledOnce());
      host.port.postMessage({ ...identity, kind: "request", requestId: "read-1", method: "storage.get", params: { key: "message" } });
      await vi.waitFor(() => expect(replies.some(message => message.kind === "response" && message.data === "stored")).toBe(true));
      expect(host.fail).not.toHaveBeenCalled();
    } finally { host.cleanup(); }
  });
  it("takes the message and rate limits from the server's session", async () => {
    const identity = { protocol: "nowen.plugin-ui.v3", pluginId: session.pluginId, instanceId: session.instanceId, nonce: session.nonce };
    const call = async (message: Record<string, unknown>) => ({ ...identity, kind: "response", requestId: message.requestId, ok: true, data: null });
    const send = async (limits?: PluginAppSession["limits"]) => {
      const host = setup(vi.fn(call), limits);
      try {
        host.port.postMessage({ ...identity, kind: "ready" }); await vi.waitFor(() => expect(host.ready).toHaveBeenCalledOnce());
        for (let i = 0; i < 20; i++) host.port.postMessage({ ...identity, kind: "request", requestId: "r" + i, method: "storage.set", params: { key: "note", value: i ? "" : "x".repeat(200_000) } });
        await vi.waitFor(() => expect(vi.mocked(host.fail).mock.calls.length + vi.mocked(host.call).mock.calls.length).toBeGreaterThan(limits ? 19 : 0));
        return { closed: vi.mocked(host.fail).mock.calls.length, forwarded: vi.mocked(host.call).mock.calls.length };
      } finally { host.cleanup(); }
    };
    expect(await send()).toEqual({ closed: 1, forwarded: 0 });
    expect(await send({ messageBytes: 4 * 1024 * 1024, inFlight: 64, callsPerMinute: 3000 })).toEqual({ closed: 0, forwarded: 20 });
  });
  it("closes the channel instead of delivering a response for another plugin", async () => {
    const identity = { protocol: "nowen.plugin-ui.v3", pluginId: session.pluginId, instanceId: session.instanceId, nonce: session.nonce };
    const host = setup(vi.fn(async message => ({ ...identity, pluginId: "other.app", kind: "response", requestId: message.requestId, ok: true, data: "foreign private data" }))), replies: Array<{ kind?: string; data?: unknown }> = [];
    host.port.onmessage = event => replies.push(event.data);
    try {
      host.port.postMessage({ ...identity, kind: "ready" }); await vi.waitFor(() => expect(host.ready).toHaveBeenCalledOnce());
      host.port.postMessage({ ...identity, kind: "request", requestId: "read-1", method: "storage.get", params: { key: "message" } });
      await vi.waitFor(() => expect(host.fail).toHaveBeenCalledOnce());
      expect(replies.some(message => message.kind === "response")).toBe(false);
    } finally { host.cleanup(); }
  });
});
