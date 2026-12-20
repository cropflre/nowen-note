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
  selectNotesFromBootstrap,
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
  notes: [
    {
      id: "a",
      notebookId: "root",
      title: "Beta",
      contentText: "beta preview",
      contentLength: 9000,
      isPinned: 0,
      isFavorite: 1,
      sortOrder: 2,
      createdAt: "2026-07-01 00:00:00",
      updatedAt: "2026-07-10 00:00:00",
    },
    {
      id: "b",
      notebookId: "child",
      title: "Alpha",
      contentText: "alpha preview",
      contentLength: 12000,
      isPinned: 1,
      isFavorite: 0,
      sortOrder: 9,
      createdAt: "2026-07-02 00:00:00",
      updatedAt: "2026-07-11 00:00:00",
    },
    {
      id: "c",
      notebookId: "other",
      title: "Gamma",
      contentText: "gamma preview",
      contentLength: 200,
      isPinned: 0,
      isFavorite: 1,
      sortOrder: 1,
      createdAt: "2026-07-03 00:00:00",
      updatedAt: "2026-07-12 00:00:00",
    },
  ],
  tags: [],
  sharedNoteIds: ["a"],
  sharedNotebooks: [],
  preferences: {},
};

describe("mobile startup bootstrap routing", () => {
  it("only intercepts safe collection reads", () => {
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notes?workspaceId=personal"))).toBe("notes");
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notebooks?workspaceId=personal"))).toBe("notebooks");
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/shares/status/batch"))).toBe("shared-note-ids");
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notes?workspaceId=personal&isTrashed=1"))).toBeNull();
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notes?workspaceId=personal&tagIds=x"))).toBeNull();
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notes/abc"))).toBeNull();
    expect(classifyMobileBootstrapTarget(new URL("https://nas.test/api/notes"), "POST")).toBeNull();
  });

  it("keeps pinned notes first and sorts updatedAt descending", () => {
    const selected = selectNotesFromBootstrap(
      payload,
      new URL("https://nas.test/api/notes?workspaceId=personal&sortBy=updatedAt&sortOrder=desc"),
    );
    expect(selected?.map((note) => note.id)).toEqual(["b", "c", "a"]);
  });

  it("includes descendant notebooks without returning sibling notes", () => {
    const selected = selectNotesFromBootstrap(
      payload,
      new URL("https://nas.test/api/notes?workspaceId=personal&notebookId=root"),
    );
    expect(selected?.map((note) => note.id)).toEqual(["b", "a"]);
  });

  it("supports favorite and date filters while preserving compact metadata", () => {
    const selected = selectNotesFromBootstrap(
      payload,
      new URL("https://nas.test/api/notes?workspaceId=personal&isFavorite=1&dateFrom=2026-07-11"),
    );
    expect(selected?.map((note) => note.id)).toEqual(["c"]);
    expect(selected?.[0].contentLength).toBe(200);
  });

  it("does not serve a snapshot from another workspace", () => {
    expect(selectNotesFromBootstrap(
      payload,
      new URL("https://nas.test/api/notes?workspaceId=workspace-1"),
    )).toBeNull();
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
    const res = await window.fetch("https://nas.test/api/user-preferences", {
      headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
    });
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
          preferences: {
            readingDensity: calls === 1 ? "cozy" : "compact",
            hasPreferences: true,
            userId: "user-1",
            revision: calls,
          },
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error(`unexpected request: ${url.pathname}`);
    });
    window.fetch = transport as typeof fetch;

    const cleanup = installMobileStartupBridge();
    const first = await window.fetch("https://nas.test/api/user-preferences", {
      headers: { Authorization: "Bearer token" },
    });
    expect((await first.json()).readingDensity).toBe("cozy");

    window.dispatchEvent(new CustomEvent(SERVER_ENDPOINT_CHANGED_EVENT, { detail: { serverUrl: "https://nas.test" } }));

    const second = await window.fetch("https://nas.test/api/user-preferences", {
      headers: { Authorization: "Bearer token" },
    });
    expect((await second.json()).readingDensity).toBe("compact");
    expect(calls).toBe(2);
    cleanup?.();
  });
});
