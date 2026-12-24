// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearMobileWebStartupCache,
  installMobileWebStartupBridge,
  shouldEnableMobileWebStartup,
} from "@/lib/mobileWebStartupBridge";
import type { MobileBootstrapPayload } from "@/lib/mobileStartupBridge";

const payload: MobileBootstrapPayload = {
  schemaVersion: 1,
  workspaceId: "personal",
  generatedAt: 1,
  notebooks: [{ id: "notebook-1", parentId: null }],
  tags: [{ id: "tag-1", name: "Tag" }],
  sharedNoteIds: ["note-1"],
  sharedNotebooks: [],
  preferences: { showNoteListUpdatedTime: true, hasPreferences: true, userId: "user-1", revision: 1 },
};

const originalFetch = window.fetch;

afterEach(() => {
  clearMobileWebStartupCache();
  window.fetch = originalFetch;
  delete (window as typeof window & Record<string, unknown>).__nowenMobileWebStartupBridgeInstalled;
  vi.restoreAllMocks();
});

describe("mobile web startup runtime detection", () => {
  it("enables Android/iOS mobile web and touch-first narrow PWAs", () => {
    expect(shouldEnableMobileWebStartup({ userAgent: "Mozilla/5.0 (Linux; Android 15) Mobile" })).toBe(true);
    expect(shouldEnableMobileWebStartup({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)" })).toBe(true);
    expect(shouldEnableMobileWebStartup({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)",
      maxTouchPoints: 5,
      coarsePointer: true,
      narrowViewport: true,
    })).toBe(true);
  });

  it("does not double-install over native Android or ordinary desktop web", () => {
    expect(shouldEnableMobileWebStartup({
      nativeAndroid: true,
      userAgent: "Mozilla/5.0 (Linux; Android 15) Mobile",
    })).toBe(false);
    expect(shouldEnableMobileWebStartup({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      maxTouchPoints: 0,
      coarsePointer: false,
      narrowViewport: false,
    })).toBe(false);
  });
});

describe("mobile web startup fetch coalescing", () => {
  it("serves duplicate collection reads from one compact bootstrap response", async () => {
    const transport = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://nas.test/");
      if (url.pathname === "/api/user-preferences/mobile-bootstrap") {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected fallback request: ${url.pathname}`);
    });
    window.fetch = transport as typeof fetch;

    const cleanup = installMobileWebStartupBridge({ force: true });
    expect(cleanup).toBeTypeOf("function");

    const [notebooksResponse, tagsResponse, sharesResponse, preferencesResponse] = await Promise.all([
      window.fetch("https://nas.test/api/notebooks?workspaceId=personal", {
        headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
      }),
      window.fetch("https://nas.test/api/tags?workspaceId=personal", {
        headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
      }),
      window.fetch("https://nas.test/api/shares/status/batch", {
        headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
      }),
      window.fetch("https://nas.test/api/user-preferences", {
        headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
      }),
    ]);

    expect(transport).toHaveBeenCalledTimes(1);
    // 笔记列表走自己的增量接口，合并响应里不再要一遍全部笔记。
    expect(String(transport.mock.calls[0][0])).toContain("/api/user-preferences/mobile-bootstrap?workspaceId=personal&notes=0");
    expect(await notebooksResponse.json()).toEqual(payload.notebooks);
    expect(await tagsResponse.json()).toEqual(payload.tags);
    expect(await sharesResponse.json()).toEqual(payload.sharedNoteIds);
    expect(await preferencesResponse.json()).toEqual(payload.preferences);
    expect(notebooksResponse.headers.get("X-Nowen-Mobile-Bootstrap")).toBe("web-hit");

    cleanup?.();
  });

  it("使用偏好和笔记列表不会触发合并下载，各自只读自己的接口", async () => {
    const transport = vi.fn<[RequestInfo | URL], Promise<Response>>(async () => new Response("[]", { status: 200 }));
    window.fetch = transport as typeof fetch;
    const cleanup = installMobileWebStartupBridge({ force: true });
    await window.fetch("https://nas.test/api/user-preferences");
    await window.fetch("https://nas.test/api/notes?listTags=&workspaceId=personal");
    await window.fetch("https://nas.test/api/notes?workspaceId=personal");
    expect(transport.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(["/api/user-preferences", "/api/notes", "/api/notes"]);
    cleanup?.();
  });

  it("invalidates protected folder snapshots when folder lock state changes", async () => {
    let locked = false;
    let bootstrapReads = 0;
    const transport = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://nas.test/");
      if (url.pathname !== "/api/user-preferences/mobile-bootstrap") {
        throw new Error(`unexpected request: ${url.pathname}`);
      }
      bootstrapReads++;
      return new Response(JSON.stringify({
        ...payload,
        notebooks: locked ? [] : [{ ...payload.notebooks[0], name: "Previously unlocked secret" }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    window.fetch = transport as typeof fetch;
    const cleanup = installMobileWebStartupBridge({ force: true });

    const url = "https://nas.test/api/notebooks?workspaceId=personal";
    const headers = { Authorization: "Bearer active-account" };
    const first = await window.fetch(url, { headers });
    expect((await first.json())[0].name).toBe("Previously unlocked secret");
    locked = true;
    window.dispatchEvent(new Event("nowen:knowledge-tree-password-session-changed"));
    const second = await window.fetch(url, { headers });
    expect(await second.json()).toEqual([]);
    expect(bootstrapReads).toBe(2);
    cleanup?.();
  });

  it("never publishes a snapshot fetched before folder locking", async () => {
    let release!: (value: Response) => void;
    const pendingBootstrap = new Promise<Response>((resolve) => { release = resolve; });
    const transport = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://nas.test/");
      if (url.pathname === "/api/user-preferences/mobile-bootstrap") return pendingBootstrap;
      if (url.pathname === "/api/notebooks") {
        return new Response(JSON.stringify([]), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected: ${url.pathname}`);
    });
    window.fetch = transport as typeof fetch;
    const cleanup = installMobileWebStartupBridge({ force: true });
    const request = window.fetch("https://nas.test/api/notebooks?workspaceId=personal", {
      headers: { Authorization: "Bearer account" },
    });
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new Event("nowen:knowledge-tree-password-locked"));
    release(new Response(JSON.stringify({
      ...payload, notebooks: [{ ...payload.notebooks[0], name: "SECRET FROM OLD SNAPSHOT" }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const response = await request;
    expect(await response.json()).toEqual([]);
    expect(transport).toHaveBeenCalledTimes(2);
    cleanup?.();
  });

  it("falls back to the original endpoint when an older backend lacks bootstrap", async () => {
    const transport = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://nas.test/");
      if (url.pathname === "/api/user-preferences/mobile-bootstrap") {
        return new Response("not found", { status: 404 });
      }
      if (url.pathname === "/api/notebooks") {
        return new Response(JSON.stringify([{ id: "legacy" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected request: ${url.pathname}`);
    });
    window.fetch = transport as typeof fetch;

    const cleanup = installMobileWebStartupBridge({ force: true });
    const response = await window.fetch("https://nas.test/api/notebooks?workspaceId=personal", {
      headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
    });

    expect(await response.json()).toEqual([{ id: "legacy" }]);
    expect(transport).toHaveBeenCalledTimes(2);
    cleanup?.();
  });

  it("falls through to /api/user-preferences when bootstrap preferences omit revision or userId", async () => {
    const fullPreferences = {
      showNoteListUpdatedTime: true,
      hiddenNavigationModules: ["finance"],
      timeZone: "Asia/Shanghai",
      hasPreferences: true,
      userId: "user-1",
      revision: 2,
    };
    const transport = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://nas.test/");
      if (url.pathname === "/api/user-preferences/mobile-bootstrap") {
        return new Response(JSON.stringify({
          ...payload,
          preferences: { showNoteListUpdatedTime: true, hasPreferences: true },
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

    const cleanup = installMobileWebStartupBridge({ force: true });
    const headers = { Authorization: "Bearer token", "Content-Type": "application/json" };
    expect(await (await window.fetch("https://nas.test/api/notebooks", { headers })).json()).toEqual(payload.notebooks);
    const response = await window.fetch("https://nas.test/api/user-preferences", { headers });

    expect(await response.json()).toEqual(fullPreferences);
    expect(transport).toHaveBeenCalledTimes(2);
    cleanup?.();
  });
});
