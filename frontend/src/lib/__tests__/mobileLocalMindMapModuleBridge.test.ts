// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { api, setCurrentWorkspace } from "@/lib/api";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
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
    const db = {
      query: vi.fn(async (sql: string) => (sql.includes("FROM mindmaps") ? [cached] : [])),
    } as unknown as NativeDatabase;
    const fetch = vi.fn(async () => Response.json({ error: "无权访问该导图", code: "FORBIDDEN" }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    const makeTreeNode = (partial: Partial<KnowledgeTreeNode> & Pick<KnowledgeTreeNode, "id" | "parentId" | "nodeType" | "resourceType" | "resourceId" | "title">): KnowledgeTreeNode => ({
      workspaceId: null,
      userId: "account",
      scopeKey: "personal",
      icon: null,
      sortOrder: 0,
      isExpanded: 0,
      isDeleted: 0,
      childCount: 0,
      createdAt: "a",
      updatedAt: "a",
      access: {
        nodeId: partial.id,
        rolePreset: "admin",
        source: "owner",
        sourceNodeId: partial.id,
        capabilities: {
          canView: true,
          canComment: true,
          canEdit: true,
          canCreate: true,
          canMove: true,
          canDelete: true,
          canDownload: true,
          canReshare: true,
          canManageMembers: true,
        },
      },
      ...partial,
    });
    vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockResolvedValue({
      nodes: [
        makeTreeNode({
          id: "notebook:plain",
          parentId: null,
          nodeType: "folder",
          resourceType: "notebook",
          resourceId: "plain",
          title: "普通目录",
          isPasswordProtected: 0,
        }),
        makeTreeNode({
          id: `mindmap:${cached.id}`,
          parentId: "notebook:plain",
          nodeType: "mindmap",
          resourceType: "mindmap",
          resourceId: cached.id,
          title: "缓存脑图",
        }),
      ],
    });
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

  it("blocks offline reads of password-protected or unverified mind maps while allowing unsent local creations and writes", async () => {
    Object.assign(window, { Capacitor: { platform: "android" } });
    localStorage.setItem("nowen-token", "account-token");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    const plainMap = { id: "plain-map", userId: "account", workspaceId: null, title: "普通图", data: "{}", starred: 0, folderId: null, createdAt: "a", updatedAt: "a" };
    const secretMap = { id: "secret-map", userId: "account", workspaceId: null, title: "加密图", data: "{}", starred: 0, folderId: null, createdAt: "a", updatedAt: "a" };
    const nestedSecretMap = { id: "nested-secret-map", userId: "account", workspaceId: null, title: "深层加密图", data: "{}", starred: 0, folderId: null, createdAt: "a", updatedAt: "a" };
    const unknownFlagMap = { id: "unknown-flag-map", userId: "account", workspaceId: null, title: "状态不明图", data: "{}", starred: 0, folderId: null, createdAt: "a", updatedAt: "a" };
    const missingFromTreeMap = { id: "missing-tree-map", userId: "account", workspaceId: null, title: "不在快照里的旧图", data: "{}", starred: 0, folderId: null, createdAt: "a", updatedAt: "a" };
    const unsentNewMap = { id: "unsent-new-map", userId: "account", workspaceId: null, title: "本机新建图", data: "{}", starred: 0, folderId: null, createdAt: "a", updatedAt: "a" };
    const allMaps = [plainMap, secretMap, nestedSecretMap, unknownFlagMap, missingFromTreeMap, unsentNewMap];

    const makeTreeNode = (partial: Partial<KnowledgeTreeNode> & Pick<KnowledgeTreeNode, "id" | "parentId" | "nodeType" | "resourceType" | "resourceId" | "title">): KnowledgeTreeNode => ({
      workspaceId: null,
      userId: "account",
      scopeKey: "personal",
      icon: null,
      sortOrder: 0,
      isExpanded: 0,
      isDeleted: 0,
      childCount: 0,
      createdAt: "a",
      updatedAt: "a",
      access: {
        nodeId: partial.id,
        rolePreset: "admin",
        source: "owner",
        sourceNodeId: partial.id,
        capabilities: {
          canView: true,
          canComment: true,
          canEdit: true,
          canCreate: true,
          canMove: true,
          canDelete: true,
          canDownload: true,
          canReshare: true,
          canManageMembers: true,
        },
      },
      ...partial,
    });
    vi.spyOn(knowledgeTreeApi, "listForWorkspace").mockResolvedValue({
      nodes: [
        makeTreeNode({ id: "notebook:plain", parentId: null, nodeType: "folder", resourceType: "notebook", resourceId: "plain", title: "普通", isPasswordProtected: 0 }),
        makeTreeNode({ id: "notebook:secret", parentId: null, nodeType: "folder", resourceType: "notebook", resourceId: "secret", title: "机密", sortOrder: 1, isPasswordProtected: 1 }),
        makeTreeNode({ id: "notebook:secret-child", parentId: "notebook:secret", nodeType: "folder", resourceType: "notebook", resourceId: "secret-child", title: "子目录", isPasswordProtected: 0 }),
        makeTreeNode({ id: "notebook:unknown", parentId: null, nodeType: "folder", resourceType: "notebook", resourceId: "unknown", title: "未知", sortOrder: 2 }),
        makeTreeNode({ id: "mindmap:plain-map", parentId: "notebook:plain", nodeType: "mindmap", resourceType: "mindmap", resourceId: "plain-map", title: "普通图" }),
        makeTreeNode({ id: "mindmap:secret-map", parentId: "notebook:secret", nodeType: "mindmap", resourceType: "mindmap", resourceId: "secret-map", title: "加密图" }),
        makeTreeNode({ id: "mindmap:nested-secret-map", parentId: "notebook:secret-child", nodeType: "mindmap", resourceType: "mindmap", resourceId: "nested-secret-map", title: "深层加密图" }),
        makeTreeNode({ id: "mindmap:unknown-flag-map", parentId: "notebook:unknown", nodeType: "mindmap", resourceType: "mindmap", resourceId: "unknown-flag-map", title: "状态不明图" }),
      ],
    });

    const outboxRows = [
      { entityId: "unsent-new-map", payload: JSON.stringify(unsentNewMap) },
      { entityId: "missing-tree-map", payload: JSON.stringify({ ...missingFromTreeMap, baseUpdatedAt: "a" }) },
    ];

    const db = {
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes("FROM sync_outbox")) return outboxRows;
        if (sql.includes("FROM mindmaps WHERE scopeKey='personal' AND id=?")) {
          const found = allMaps.find((m) => m.id === params?.[0]);
          return found ? [found] : [];
        }
        if (sql.includes("FROM mindmaps")) return allMaps;
        return [];
      }),
      run: vi.fn(async () => ({ changes: 1 })),
    } as unknown as NativeDatabase;
    const repo = { sync: { requestSync: vi.fn(async () => {}) } } as unknown as NativeLocalRepository;
    const restore = installMobileLocalModuleBridge(repo, db, "account");
    try {
      const list = await api.getMindMaps();
      expect(list.map((m) => m.id)).toEqual(["plain-map", "unsent-new-map"]);

      await expect(api.getMindMap("plain-map")).resolves.toMatchObject({ id: "plain-map" });
      await expect(api.getMindMap("unsent-new-map")).resolves.toMatchObject({ id: "unsent-new-map" });
      await expect(api.getMindMap("secret-map")).rejects.toMatchObject({ status: 403, code: "FOLDER_UNLOCK_REQUIRED" });
      await expect(api.getMindMap("nested-secret-map")).rejects.toMatchObject({ status: 403, code: "FOLDER_UNLOCK_REQUIRED" });
      await expect(api.getMindMap("unknown-flag-map")).rejects.toThrow("目录密码状态无法确认");
      await expect(api.getMindMap("missing-tree-map")).rejects.toThrow("目录密码状态无法确认");

      // 断网写入、收藏、移动保持不因密码守卫失败
      await expect(api.updateMindMap("secret-map", { title: "离线修改" })).resolves.toMatchObject({ title: "离线修改" });
      await expect(api.toggleStarMindMap("secret-map")).resolves.toMatchObject({ starred: 1 });
      await expect(api.moveMindMap("secret-map", null)).resolves.toMatchObject({ id: "secret-map" });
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
