// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

const capacitorState = vi.hoisted(() => ({
  native: true,
  platform: "android",
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: () => capacitorState.native,
    getPlatform: () => capacitorState.platform,
  },
  CapacitorHttp: {
    request: vi.fn(),
  },
}));

import {
  classifyMobileBootstrapTarget,
  clearMobileStartupCache,
  installMobileStartupBridge,
  type MobileBootstrapPayload,
} from "@/lib/mobileStartupBridge";
import { SERVER_ENDPOINT_CHANGED_EVENT } from "@/lib/serverEndpointState";

const payload: MobileBootstrapPayload = {
  schemaVersion: 1,
  workspaceId: "personal",
  generatedAt: 1,
  notebooks: [
    { id: "root", parentId: null },
    { id: "child", parentId: "root" },
    { id: "other", parentId: null },
  ],
  tags: [],
  sharedNoteIds: ["a"],
  sharedNotebooks: [],
  preferences: {},
};

describe("mobile startup bootstrap routing", () => {
  it("only intercepts safe collection reads", () => {
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notebooks?workspaceId=personal"))).toBe("notebooks");
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/tags"))).toBe("tags");
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/shares/status/batch"))).toBe("shared-note-ids");
    // 笔记列表有自己的增量接口，不从合并响应里拿。
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notes?workspaceId=personal"))).toBeNull();
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notes/abc"))).toBeNull();
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notebooks"), "POST")).toBeNull();
  });

  it("启动时只读使用偏好，不会顺带下载整份目录、标签和笔记", async () => {
    const transport = vi.fn<[RequestInfo | URL], Promise<Response>>(async () => new Response(JSON.stringify({ revision: 1, userId: "user-1" }), { status: 200 }));
    const originalFetch = window.fetch;
    window.fetch = transport as typeof fetch;
    const cleanup = installMobileStartupBridge();
    try {
      for (const path of ["/api/user-preferences", "/api/shares/status/batch", "/api/notebooks/shared-with-me", "/api/notes?workspaceId=personal"]) await window.fetch(`https://nas.test${path}`);
      expect(transport.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/api/user-preferences", "/api/shares/status/batch", "/api/notebooks/shared-with-me", "/api/notes"]);
    } finally {
      cleanup?.();
      window.fetch = originalFetch;
    }
  });
});

describe("mobile startup preference fallback and endpoint invalidation", () => {
  const originalFetch = window.fetch;

  afterEach(() => {
    clearMobileStartupCache();
    window.fetch = originalFetch;
    delete (window as typeof window & Record<string, unknown>).__nowenMobileStartupBridgeInstalled;
    capacitorState.native = true;
    capacitorState.platform = "android";
    vi.restoreAllMocks();
  });

  it("falls through to /api/user-preferences when bootstrap preferences lack revision or userId", async () => {
    const fullPreferences = {
      readingDensity: "compact",
      hiddenNavigationModules: ["finance"],
      timeZone: "Asia/Shanghai",
      hasPreferences: true,
      userId: "user-1",
      revision: 3,
    };
    const transport = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://nas.test/");
      if (url.pathname === "/api/user-preferences/mobile-bootstrap") {
        return new Response(JSON.stringify({
          ...payload,
          preferences: { readingDensity: "compact", hasPreferences: true },
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.pathname === "/api/user-preferences") {
        return new Response(JSON.stringify(fullPreferences), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected request: ${url.pathname}`);
    });
    window.fetch = transport as typeof fetch;

    const cleanup = installMobileStartupBridge();
    const headers = { Authorization: "Bearer token", "Content-Type": "application/json" };
    expect(await (await window.fetch("https://nas.test/api/notebooks", { headers })).json()).toEqual(payload.notebooks);
    const res = await window.fetch("https://nas.test/api/user-preferences", { headers });
    expect(await res.json()).toEqual(fullPreferences);
    expect(transport).toHaveBeenCalledTimes(2);
    cleanup?.();
  });

  it("invalidates startup cache when the resolved server endpoint changes", async () => {
    let calls = 0;
    const transport = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://nas.test/");
      if (url.pathname === "/api/user-preferences/mobile-bootstrap") {
        calls++;
        return new Response(JSON.stringify({
          ...payload,
          notebooks: [{ id: calls === 1 ? "old-server" : "new-server" }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`unexpected request: ${url.pathname}`);
    });
    window.fetch = transport as typeof fetch;

    const cleanup = installMobileStartupBridge();
    const first = await window.fetch("https://nas.test/api/notebooks", {
      headers: { Authorization: "Bearer token" },
    });
    expect(await first.json()).toEqual([{ id: "old-server" }]);

    window.dispatchEvent(new CustomEvent(SERVER_ENDPOINT_CHANGED_EVENT, { detail: { serverUrl: "https://nas.test" } }));

    const second = await window.fetch("https://nas.test/api/notebooks", {
      headers: { Authorization: "Bearer token" },
    });
    expect(await second.json()).toEqual([{ id: "new-server" }]);
    expect(calls).toBe(2);
    cleanup?.();
  });
});
