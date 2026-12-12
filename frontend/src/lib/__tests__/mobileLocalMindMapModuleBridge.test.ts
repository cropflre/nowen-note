// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { api, setCurrentWorkspace } from "@/lib/api";
import { knowledgeTreeApi } from "@/lib/knowledgeTreeApi";
import { installMobileLocalFirstBridge } from "@/lib/mobileLocalFirstBridge";
import { installMobileLocalModuleBridge } from "@/lib/mobileLocalModuleBridge";
import type { NativeDatabase } from "@/lib/nativeDatabase";
import type { NativeLocalRepository } from "@/lib/nativeLocalRepository";

afterEach(() => {
  localStorage.clear();
  delete (window as Window & { Capacitor?: unknown }).Capacitor;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("mobile local mind map module bridge", () => {
  describe.each(["personal", "team-1"])("signed-in space %s", (workspace) => {
    it("DCC-002 / DCC-006: opens server-created mind maps before the native cache syncs", async () => {
      Object.assign(window, { Capacitor: { platform: "android" } });
      localStorage.setItem("nowen-token", "account-token");
      setCurrentWorkspace(workspace);
      const workspaceId = workspace === "personal" ? null : workspace;
      const existing = {
        id: "existing-map", userId: "account", workspaceId, title: "已有脑图",
        data: '{"root":{"id":"root","text":"已有脑图"}}', createdAt: "a", updatedAt: "a",
      };
      const created = { ...existing, id: "new-map", title: "新建脑图" };
      const maps = [existing];
      const patch = { data: '{"root":{"id":"root","text":"模板内容"}}', expectedUpdatedAt: "a" };
      const fetch = vi.fn(async (input: string, init?: RequestInit) => {
        const url = new URL(input, window.location.origin);
        const method = init?.method || "GET";
        if (method === "POST" && url.pathname.endsWith("/knowledge-tree/nodes")) {
          expect(url.searchParams.get("workspaceId")).toBe(workspace);
          maps.push(created);
          return Response.json({ id: `mindmap:${created.id}`, resourceId: created.id }, { status: 201 });
        }
        if (method === "GET" && url.pathname.endsWith("/mindmaps")) {
          expect(url.searchParams.get("workspaceId")).toBe(workspaceId);
          return Response.json(maps);
        }
        if (url.pathname.endsWith(`/mindmaps/${created.id}`)) {
          if (method === "PUT") {
            expect(JSON.parse(String(init?.body))).toEqual(patch);
            Object.assign(created, { data: patch.data, updatedAt: "b" });
          }
          return Response.json({ ...created, canEdit: true });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      });
      vi.stubGlobal("fetch", fetch);
      const db = { query: vi.fn(async () => []), run: vi.fn() } as unknown as NativeDatabase;
      const restore = installMobileLocalFirstBridge({} as NativeLocalRepository, db, "account");
      try {
        const node = await knowledgeTreeApi.create({ parentId: null, nodeType: "mindmap", title: created.title });
        await expect(api.getMindMap(node.resourceId)).resolves.toMatchObject({ id: created.id, canEdit: true });
        await expect(api.updateMindMap(node.resourceId, patch)).resolves.toMatchObject({ updatedAt: "b" });
        await expect(api.getMindMaps()).resolves.toEqual([existing, created]);
        await expect(api.getMindMap(node.resourceId)).resolves.toMatchObject({ data: patch.data });
        expect(db.query).not.toHaveBeenCalled();
        expect(db.run).not.toHaveBeenCalled();
      } finally {
        restore();
      }
    });
  });

  it("DCC-006: keeps online permission denials and uses the personal cache when offline", async () => {
    Object.assign(window, { Capacitor: { platform: "android" } });
    localStorage.setItem("nowen-token", "account-token");
    const cached = { id: "cached-map", userId: "account", workspaceId: null };
    const db = { query: vi.fn(async () => [cached]) } as unknown as NativeDatabase;
    const fetch = vi.fn(async () => Response.json({ error: "无权访问该导图", code: "FORBIDDEN" }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    const restore = installMobileLocalModuleBridge({} as NativeLocalRepository, db, "account");
    try {
      await expect(api.getMindMap(cached.id)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
      expect(db.query).not.toHaveBeenCalled();

      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      await expect(api.getMindMaps()).resolves.toEqual([cached]);
      await expect(api.getMindMap(cached.id)).resolves.toEqual(cached);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("hides trashed maps without removing their source rows", async () => {
    (window as Window & { Capacitor?: unknown }).Capacitor = { platform: "android" };
    localStorage.setItem("nowen-mobile-force-local-mode", "1");
    let map: {
      id: string; userId: string; workspaceId: null; title: string; data: string; starred: number;
      folderId: null; createdAt: string; updatedAt: string;
    } | null = {
      id: "map-1", userId: "android-local-user", workspaceId: null,
      title: "离线脑图", data: "{}", starred: 0, folderId: null,
      createdAt: "2026-09-27T00:00:00Z", updatedAt: "2026-09-27T00:00:00Z",
    };
    let deleted = false;
    const db = {
      run: vi.fn(async (sql: string) => {
        if (sql.includes("INSERT INTO mobile_local_mindmap_tree")) deleted = true;
        if (sql.startsWith("DELETE FROM mindmaps")) map = null;
        if (sql.startsWith("DELETE FROM mobile_local_mindmap_tree")) deleted = false;
        return { changes: 1 };
      }),
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM mindmaps m LEFT JOIN mobile_local_mindmap_tree")) return deleted || !map ? [] : [map];
        if (sql.startsWith("SELECT isDeleted FROM mobile_local_mindmap_tree")) return [{ isDeleted: deleted ? 1 : 0 }];
        return [];
      }),
      transaction: vi.fn(async (work: (tx: NativeDatabase) => Promise<unknown>) => work(db as NativeDatabase)),
    } as unknown as NativeDatabase;
    const restore = installMobileLocalModuleBridge({} as NativeLocalRepository, db, "android-local-user");
    try {
      expect(await api.getMindMaps()).toEqual([map]);
      await api.deleteMindMap(map.id);
      expect(await api.getMindMaps()).toEqual([]);
      await expect(api.getMindMap(map.id)).rejects.toThrow("思维导图不存在");
      expect(db.run).not.toHaveBeenCalledWith("DELETE FROM mindmaps WHERE id=?", [map.id]);
      await api.deleteMindMapPermanently(map.id);
      expect(map).toBeNull();
    } finally {
      restore();
    }
  });
});
