// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import type { MindMap, MindMapData } from "@/types";
import {
  clearFolderUnlockTokens,
  forgetUnlockedFolder,
  rememberUnlockedFolder,
} from "@/lib/knowledgeTreePassword";

const SECRET_MAP_ID = "11111111-1111-4111-8111-111111111111";
const PUBLIC_MAP_ID = "22222222-2222-4222-8222-222222222222";
const SECRET_FOLDER_ID = "notebook:secret-folder";
const OTHER_FOLDER_ID = "notebook:other-folder";

const { getMindMap, getMindMaps, updateMindMap, listTree, toastError } = vi.hoisted(() => ({
  getMindMap: vi.fn(),
  getMindMaps: vi.fn(),
  updateMindMap: vi.fn(),
  listTree: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: { getMindMap, getMindMaps, updateMindMap },
  getCurrentWorkspace: () => null,
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({
  knowledgeTreeApi: { list: listTree, create: vi.fn() },
}));
vi.mock("@/lib/toast", () => ({
  toast: { error: toastError, success: vi.fn() },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));

import MindMapCenter from "@/components/MindMapEditor";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal("ResizeObserver", class {
  observe() {}
  disconnect() {}
});

function createJwt(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.sig`;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMap(id: string, title: string, rootText: string): MindMap {
  const data: MindMapData = {
    root: {
      id: "root",
      text: rootText,
      children: [{ id: `${id}-child-1`, text: `${rootText}-子项`, children: [] }],
    },
  };
  return {
    id,
    userId: "user-1",
    workspaceId: null,
    title,
    data: JSON.stringify(data),
    createdAt: "2026-12-22 09:00:00.000",
    updatedAt: "2026-12-22 10:00:00.000",
    canEdit: true,
  };
}

function makeTreeNodes(): KnowledgeTreeNode[] {
  const makeNode = (partial: Partial<KnowledgeTreeNode> & Pick<KnowledgeTreeNode, "id" | "parentId" | "nodeType" | "resourceType" | "resourceId" | "title">): KnowledgeTreeNode => ({
    workspaceId: null,
    userId: "user-1",
    scopeKey: "personal",
    icon: null,
    sortOrder: 0,
    isExpanded: 0,
    isDeleted: 0,
    childCount: 0,
    createdAt: "2026-12-22 09:00:00.000",
    updatedAt: "2026-12-22 09:00:00.000",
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
  return [
    makeNode({
      id: SECRET_FOLDER_ID,
      parentId: null,
      nodeType: "folder",
      resourceType: "notebook",
      resourceId: "secret-folder",
      title: "机密目录",
      isPasswordProtected: 1,
    }),
    makeNode({
      id: OTHER_FOLDER_ID,
      parentId: null,
      nodeType: "folder",
      resourceType: "notebook",
      resourceId: "other-folder",
      title: "其他加密目录",
      sortOrder: 1,
      isPasswordProtected: 1,
    }),
    makeNode({
      id: `mindmap:${SECRET_MAP_ID}`,
      parentId: SECRET_FOLDER_ID,
      nodeType: "mindmap",
      resourceType: "mindmap",
      resourceId: SECRET_MAP_ID,
      title: "机密脑图",
    }),
    makeNode({
      id: `mindmap:${PUBLIC_MAP_ID}`,
      parentId: null,
      nodeType: "mindmap",
      resourceType: "mindmap",
      resourceId: PUBLIC_MAP_ID,
      title: "普通脑图",
      sortOrder: 2,
    }),
  ];
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe("MindMapEditor folder password session handling", () => {
  let host: HTMLDivElement;
  let root: Root;
  let store: Map<string, MindMap>;
  let authToken: string;
  let unlockToken: string;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/mindmaps");

    const exp = Math.floor(Date.now() / 1000) + 3600;
    authToken = createJwt({ userId: "user-1", exp });
    unlockToken = createJwt({ userId: "user-1", exp });
    localStorage.setItem("nowen-token", authToken);

    store = new Map([
      [SECRET_MAP_ID, makeMap(SECRET_MAP_ID, "机密脑图", "机密主题")],
      [PUBLIC_MAP_ID, makeMap(PUBLIC_MAP_ID, "普通脑图", "普通主题")],
    ]);

    getMindMaps.mockImplementation(async () => Array.from(store.values()));
    listTree.mockImplementation(async () => ({ nodes: makeTreeNodes() }));
    getMindMap.mockImplementation(async (id: string) => {
      const found = store.get(id);
      if (!found) throw new Error(`Map not found: ${id}`);
      return { ...found };
    });
    updateMindMap.mockImplementation(async (id: string, payload: { data?: string; title?: string }) => {
      const prev = store.get(id)!;
      const next: MindMap = {
        ...prev,
        title: payload.title ?? prev.title,
        data: payload.data ?? prev.data,
        updatedAt: `2026-12-22 10:00:0${updateMindMap.mock.calls.length}.123`,
      };
      store.set(id, next);
      return { ...next };
    });

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  async function selectRootAndAddChild() {
    const rootNode = host.querySelector<HTMLElement>('[data-mindmap-node-id="root"]');
    expect(rootNode).not.toBeNull();
    await act(async () => {
      rootNode!.click();
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    });
    const input = host.querySelector<HTMLInputElement>("input");
    if (input) {
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    }
  }

  it("flushes pending edits, closes the active map, clears URL, and refreshes list when its folder re-locks", async () => {
    rememberUnlockedFolder(SECRET_FOLDER_ID, unlockToken);

    await act(async () => {
      root.render(<MindMapCenter routeMindMapId={SECRET_MAP_ID} />);
      await flushMicrotasks();
    });
    expect(host.querySelector("h1")?.textContent).toBe("机密脑图");
    expect(window.location.pathname).toBe(`/mindmaps/${SECRET_MAP_ID}`);

    // 编辑但尚未触发 600ms 防抖保存
    await selectRootAndAddChild();
    expect(updateMindMap).not.toHaveBeenCalled();

    const listCallsBeforeLock = getMindMaps.mock.calls.length;
    getMindMaps.mockResolvedValueOnce([store.get(PUBLIC_MAP_ID)!]);

    // 手动重新锁定该目录
    await act(async () => {
      forgetUnlockedFolder(SECRET_FOLDER_ID);
      await flushMicrotasks();
    });

    // 必须先送出待保存内容，再收起脑图、清空 URL 并刷新列表
    expect(updateMindMap).toHaveBeenCalledTimes(1);
    expect(updateMindMap.mock.calls[0][0]).toBe(SECRET_MAP_ID);
    const savedData = JSON.parse((updateMindMap.mock.calls[0][1] as { data: string }).data) as MindMapData;
    expect(savedData.root.children).toHaveLength(2);
    expect(host.querySelector('[data-mindmap-id]')).toBeNull();
    expect(window.location.pathname).toBe("/mindmaps");
    expect(getMindMaps.mock.calls.length).toBeGreaterThan(listCallsBeforeLock);
  });

  it("keeps an unprotected mind map open when protected folders lock", async () => {
    rememberUnlockedFolder(SECRET_FOLDER_ID, unlockToken);

    await act(async () => {
      root.render(<MindMapCenter routeMindMapId={PUBLIC_MAP_ID} />);
      await flushMicrotasks();
    });
    expect(host.querySelector("h1")?.textContent).toBe("普通脑图");

    await act(async () => {
      clearFolderUnlockTokens({ reason: "manual" });
      await flushMicrotasks();
    });

    expect(host.querySelector("h1")?.textContent).toBe("普通脑图");
    expect(window.location.pathname).toBe(`/mindmaps/${PUBLIC_MAP_ID}`);
  });

  it("refreshes the mind map list automatically after unlocking a folder", async () => {
    getMindMaps.mockResolvedValueOnce([store.get(PUBLIC_MAP_ID)!]);
    await act(async () => {
      root.render(<MindMapCenter />);
      await flushMicrotasks();
    });
    const listCallsBefore = getMindMaps.mock.calls.length;
    getMindMaps.mockResolvedValueOnce([store.get(PUBLIC_MAP_ID)!, store.get(SECRET_MAP_ID)!]);

    await act(async () => {
      rememberUnlockedFolder(SECRET_FOLDER_ID, unlockToken);
      await flushMicrotasks();
    });

    expect(getMindMaps.mock.calls.length).toBeGreaterThan(listCallsBefore);
    expect(host.textContent).toContain("机密脑图");
  });

  it("flushes pending edits when onTreeChanged hides a still-existing map because its folder was locked", async () => {
    await act(async () => {
      root.render(<MindMapCenter routeMindMapId={SECRET_MAP_ID} />);
      await flushMicrotasks();
    });
    expect(host.querySelector("h1")?.textContent).toBe("机密脑图");

    await selectRootAndAddChild();
    expect(updateMindMap).not.toHaveBeenCalled();

    // 模拟目录加密码触发 nowen:knowledge-tree-changed：列表不再含该图，但目录树仍存在该节点
    getMindMaps.mockResolvedValueOnce([store.get(PUBLIC_MAP_ID)!]);
    listTree.mockResolvedValueOnce({ nodes: makeTreeNodes() });

    await act(async () => {
      window.dispatchEvent(new Event("nowen:knowledge-tree-changed"));
      await flushMicrotasks();
    });

    expect(updateMindMap).toHaveBeenCalledTimes(1);
    expect(updateMindMap.mock.calls[0][0]).toBe(SECRET_MAP_ID);
    expect(host.querySelector('[data-mindmap-id]')).toBeNull();
    expect(window.location.pathname).toBe("/mindmaps");
  });

  it("drops pending edits without saving when onTreeChanged removes a genuinely deleted map", async () => {
    await act(async () => {
      root.render(<MindMapCenter routeMindMapId={PUBLIC_MAP_ID} />);
      await flushMicrotasks();
    });
    expect(host.querySelector("h1")?.textContent).toBe("普通脑图");

    await selectRootAndAddChild();
    expect(updateMindMap).not.toHaveBeenCalled();

    // 节点已从目录树里消失（真被删除）
    getMindMaps.mockResolvedValueOnce([]);
    listTree.mockResolvedValueOnce({ nodes: [] });

    await act(async () => {
      window.dispatchEvent(new Event("nowen:knowledge-tree-changed"));
      await flushMicrotasks();
    });

    expect(updateMindMap).not.toHaveBeenCalled();
    expect(host.querySelector('[data-mindmap-id]')).toBeNull();
    expect(window.location.pathname).toBe("/mindmaps");
  });

  it("cancels an in-flight load on lock and does not falsely close an open map when tree is unloaded during unlock", async () => {
    // 1) 目录树为空（未加载完）时，解锁别的目录不应误关当前已打开的图
    listTree.mockResolvedValueOnce({ nodes: [] });
    await act(async () => {
      root.render(<MindMapCenter routeMindMapId={PUBLIC_MAP_ID} />);
      await flushMicrotasks();
    });
    expect(host.querySelector("h1")?.textContent).toBe("普通脑图");

    await act(async () => {
      rememberUnlockedFolder(OTHER_FOLDER_ID, unlockToken);
      await flushMicrotasks();
    });
    expect(host.querySelector("h1")?.textContent).toBe("普通脑图");

    // 2) 目录树为空时，发生显式锁定事件（KNOWLEDGE_TREE_PASSWORD_LOCKED_EVENT）应收起无法确认的当前图
    await act(async () => {
      clearFolderUnlockTokens({ reason: "manual" });
      await flushMicrotasks();
    });
    expect(host.querySelector('[data-mindmap-id]')).toBeNull();
    expect(window.location.pathname).toBe("/mindmaps");

    // 3) 正在加载中的图（loadingMapIdRef）遇到目录锁定时，应取消加载，迟到的响应不能重新打开画布
    listTree.mockResolvedValueOnce({ nodes: makeTreeNodes() });
    const pendingMap = createDeferred<MindMap>();
    getMindMap.mockImplementationOnce(() => pendingMap.promise);
    rememberUnlockedFolder(SECRET_FOLDER_ID, unlockToken);

    await act(async () => {
      root.render(<MindMapCenter routeMindMapId={SECRET_MAP_ID} />);
      await flushMicrotasks();
    });

    await act(async () => {
      forgetUnlockedFolder(SECRET_FOLDER_ID);
      await flushMicrotasks();
    });

    await act(async () => {
      pendingMap.resolve(store.get(SECRET_MAP_ID)!);
      await flushMicrotasks();
    });

    expect(host.querySelector("h1")?.textContent).not.toBe("机密脑图");
    expect(window.location.pathname).toBe("/mindmaps");
  });

  it("handles save responses without data field without crashing or reporting an error", async () => {
    updateMindMap.mockImplementationOnce(async (id: string) => ({
      ...store.get(id)!,
      data: undefined as unknown as string,
      updatedAt: "2026-12-22 10:05:00.000",
    }));

    await act(async () => {
      root.render(<MindMapCenter routeMindMapId={SECRET_MAP_ID} />);
      await flushMicrotasks();
    });

    await selectRootAndAddChild();
    await act(async () => {
      vi.advanceTimersByTime(650);
      await flushMicrotasks();
    });

    expect(updateMindMap).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
  });
});
