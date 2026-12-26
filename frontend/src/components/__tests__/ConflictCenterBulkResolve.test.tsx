import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConflictCenter } from "../settings/ConflictCenter";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const {
  hasNativeSyncLocalAdminAdapterMock,
  fetchKnowledgeTreeRepairBackupMock,
  downloadBlobMock,
  applyKnowledgeTreeRepairMock,
  previewKnowledgeTreeRepairMock,
  triggerSyncNowMock,
  fetchConflictDetailMock,
  exportSyncScopeMock,
  fetchConflictsMock,
  fetchResolvedConflictsMock,
  forkConflictMock,
  reopenConflictMock,
  resolveConflictMock,
} = vi.hoisted(() => ({
  hasNativeSyncLocalAdminAdapterMock: vi.fn(),
  fetchKnowledgeTreeRepairBackupMock: vi.fn(),
  downloadBlobMock: vi.fn(),
  applyKnowledgeTreeRepairMock: vi.fn(),
  previewKnowledgeTreeRepairMock: vi.fn(),
  triggerSyncNowMock: vi.fn(),
  fetchConflictDetailMock: vi.fn(),
  exportSyncScopeMock: vi.fn(),
  fetchConflictsMock: vi.fn(),
  fetchResolvedConflictsMock: vi.fn(),
  forkConflictMock: vi.fn(),
  reopenConflictMock: vi.fn(),
  resolveConflictMock: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  getCurrentWorkspace: () => "personal",
  getServerUrl: () => "",
  api: { attachmentFolders: { list: async () => ({ folders: [] }) } },
}));

vi.mock("@/lib/mindmapExport", () => ({ downloadBlob: downloadBlobMock }));

vi.mock("@/lib/knowledgeTreeApi", () => ({
  knowledgeTreeApi: {
    list: async () => ({
      nodes: [
        { id: "notebook:folder-0", title: "项目目录" },
        { id: "folder-a", title: "本机目录" },
        { id: "folder-b", title: "云端目录" },
      ],
    }),
  },
}));

vi.mock("@/lib/syncLocalApi", () => ({
  SYNC_CONFLICT_ENTITY_TYPES: [
    "notebook",
    "note",
    "tag",
    "note_tag",
    "favorite",
    "attachment",
    "task",
    "task_reminder",
    "diary",
    "mindmap",
  ],
  applyKnowledgeTreeRepair: applyKnowledgeTreeRepairMock,
  fetchKnowledgeTreeRepairBackup: fetchKnowledgeTreeRepairBackupMock,
  previewKnowledgeTreeRepair: previewKnowledgeTreeRepairMock,
  triggerSyncNow: triggerSyncNowMock,
  hasNativeSyncLocalAdminAdapter: hasNativeSyncLocalAdminAdapterMock,
  fetchConflictDetail: fetchConflictDetailMock,
  exportSyncScope: exportSyncScopeMock,
  fetchConflicts: fetchConflictsMock,
  fetchResolvedConflicts: fetchResolvedConflictsMock,
  forkConflict: forkConflictMock,
  reopenConflict: reopenConflictMock,
  resolveConflict: resolveConflictMock,
}));

const conflicts = [
  {
    id: "conflict-1",
    entityType: "note",
    entityId: "note-1",
    localVersion: 2,
    remoteVersion: 3,
    createdAt: "2026-08-23T01:00:00.000Z",
    diffFields: ["content"],
    localTitle: "项目计划",
    remoteTitle: "项目计划（服务器）",
  },
  {
    id: "conflict-2",
    entityType: "task",
    entityId: "task-1",
    localVersion: null,
    remoteVersion: null,
    createdAt: "2026-08-23T02:00:00.000Z",
    diffFields: ["title"],
    localTitle: "本机任务",
    remoteTitle: "服务器任务",
  },
];

async function waitFor(assertion: () => void) {
  const startedAt = Date.now();
  let lastError: unknown;
  while (Date.now() - startedAt < 1000) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

describe("冲突中心批量处理", () => {
  let root: Root | null = null;

  beforeEach(async () => {
    await (await import("@/i18n")).default.changeLanguage("zh-CN");
    document.body.innerHTML = "";
    fetchConflictsMock.mockReset();
    exportSyncScopeMock.mockReset().mockResolvedValue({ recovery: { pendingMutations: [{ marker: "preserved" }] } });
    fetchResolvedConflictsMock.mockReset();
    fetchResolvedConflictsMock.mockResolvedValue({ total: 0, items: [] });
    hasNativeSyncLocalAdminAdapterMock.mockReset().mockReturnValue(false);
    downloadBlobMock.mockReset();
    fetchKnowledgeTreeRepairBackupMock.mockReset();
    applyKnowledgeTreeRepairMock.mockReset();
    previewKnowledgeTreeRepairMock.mockReset();
    triggerSyncNowMock.mockReset();
    fetchConflictDetailMock.mockReset();
    forkConflictMock.mockReset();
    reopenConflictMock.mockReset();
    reopenConflictMock.mockResolvedValue({
      conflictId: "resolved",
      reopened: true,
      alreadyOpen: false,
      remainingConflicts: 1,
      message: "已重新放回冲突中心，请重新选择要采用的版本。",
    });
    resolveConflictMock.mockReset();
    resolveConflictMock.mockResolvedValue({
      conflictId: "resolved",
      resolution: "keep-local",
      remainingConflicts: 0,
    });
    vi.stubGlobal("confirm", vi.fn(() => true));
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
  });

  it("个人目录队列阻塞时，空冲突列表提示检查待上传修改", async () => {
    fetchConflictsMock.mockResolvedValue({ total: 0, items: [] });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<ConflictCenter deviceId="local" queueBlocked />));
    await waitFor(() => expect(host.textContent).toContain("同步受阻，请检查待上传修改"));
    expect(host.textContent).not.toContain("没有需要处理的冲突");
  });

  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])("renders conflict actions and history in %s without changing note names", async (language) => {
    const i18n = (await import("@/i18n")).default;
    fetchConflictsMock.mockResolvedValue({ total: 1, items: [conflicts[0]] });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<ConflictCenter deviceId="synthetic-device" />));
    await act(async () => { await i18n.changeLanguage(language); });
    await waitFor(() => {
      expect(host.textContent).toContain(i18n.t("conflictCenter.titleCount", { count: 1 }));
      expect(host.textContent).toContain(i18n.t("conflictCenter.keepBoth"));
      expect(host.textContent).toContain(i18n.t("conflictCenter.keepLocal"));
      expect(host.textContent).toContain(i18n.t("conflictCenter.keepRemote"));
      expect(host.textContent).toContain(i18n.t("conflictCenter.autoAll"));
      expect(host.textContent).toContain(conflicts[0].localTitle);
      if (language === "en" || language === "ko") expect(host.textContent?.replace(conflicts[0].localTitle, "")).not.toMatch(/[\p{Script=Han}]/u);
    });
    expect(resolveConflictMock).not.toHaveBeenCalled();
    expect(forkConflictMock).not.toHaveBeenCalled();
  });

  it("加密冲突不开放 JSON 手动合并，批量智能合并也保留两侧版本", async () => {
    fetchConflictsMock.mockResolvedValue({ total: 1, items: [conflicts[0]] });
    const encrypted = { id: "note-1", contentFormat: "encrypted-note-v1", content: "opaque envelope", title: "旧标题" };
    fetchConflictDetailMock.mockResolvedValue({ ...conflicts[0], status: "unresolved", resolvedAt: null,
      base: encrypted, local: { ...encrypted, title: "本机标题" }, remote: { ...encrypted, content: "remote envelope" } });
    const host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root?.render(<ConflictCenter deviceId="encrypted-device" />); });
    await waitFor(() => expect(host.textContent).toContain("冲突（1）"));
    const compare = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.trim() === "查看");
    expect(compare).toBeDefined();
    await act(async () => compare?.click());
    await waitFor(() => expect(host.textContent).toContain("请选择保留本机版本或云端版本"));
    expect(host.textContent).not.toContain("手动编辑并合并");
    expect(host.textContent).not.toContain("opaque envelope");
    expect(host.textContent).not.toContain("remote envelope");
    expect(host.textContent).not.toContain("encrypted-note-v1");
    expect([...host.querySelectorAll("button")].some((button) => button.textContent?.trim() === "保留本机版本")).toBe(true);
    expect([...host.querySelectorAll("button")].some((button) => button.textContent?.trim() === "保留云端版本")).toBe(true);
    await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="全选冲突"]')?.click());
    const merge = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("智能合并选中项"));
    await act(async () => merge?.click());
    await waitFor(() => expect(host.textContent).toContain("请选择保留本机版本或云端版本"));
    expect(resolveConflictMock).not.toHaveBeenCalled();
  });

  it("全选后批量采用本机版本", async () => {
    fetchConflictsMock
      .mockResolvedValueOnce({ total: conflicts.length, items: conflicts })
      .mockResolvedValueOnce({ total: 0, items: [] });
    const onResolved = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<ConflictCenter deviceId="device-1" onResolved={onResolved} />);
    });
    await waitFor(() => expect(host.textContent).toContain("冲突（2）"));

    const selectAll = host.querySelector<HTMLInputElement>('input[aria-label="全选冲突"]');
    await act(async () => selectAll?.click());
    expect(host.textContent).toContain("已选 2 项");

    const bulkLocal = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent === "一键采用本机");
    await act(async () => bulkLocal?.click());

    await waitFor(() => {
      expect(resolveConflictMock).toHaveBeenCalledTimes(2);
      expect(onResolved).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain("没有需要处理的冲突");
    });
    expect(resolveConflictMock).toHaveBeenNthCalledWith(1, "conflict-1", {
      resolution: "keep-local",
      deviceId: "device-1",
    });
    expect(resolveConflictMock).toHaveBeenNthCalledWith(2, "conflict-2", {
      resolution: "keep-local",
      deviceId: "device-1",
    });
  });

  it("只处理勾选项并采用服务器版本", async () => {
    fetchConflictsMock
      .mockResolvedValueOnce({ total: conflicts.length, items: conflicts })
      .mockResolvedValueOnce({ total: 1, items: [conflicts[1]] });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<ConflictCenter deviceId="device-2" />);
    });
    await waitFor(() => expect(host.textContent).toContain("冲突（2）"));

    const first = host.querySelector<HTMLInputElement>('input[aria-label="选择冲突 项目计划"]');
    await act(async () => first?.click());
    const bulkRemote = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent === "一键采用云端");
    await act(async () => bulkRemote?.click());

    await waitFor(() => expect(resolveConflictMock).toHaveBeenCalledTimes(1));
    expect(resolveConflictMock).toHaveBeenCalledWith("conflict-1", {
      resolution: "keep-remote",
      deviceId: "device-2",
    });
    expect(host.textContent).toContain("本机任务");
    expect(host.textContent).not.toContain("项目计划（服务器）");
  });

  it("智能合并不重叠字段并保留同字段冲突", async () => {
    fetchConflictsMock
      .mockResolvedValueOnce({ total: conflicts.length, items: conflicts })
      .mockResolvedValueOnce({ total: 1, items: [conflicts[1]] });
    fetchConflictDetailMock.mockImplementation(async (id: string) => {
      if (id === "conflict-1") {
        return {
          ...conflicts[0],
          status: "unresolved",
          resolvedAt: null,
          base: { id: "note-1", title: "旧标题", content: "旧正文" },
          local: { id: "note-1", title: "项目计划", content: "旧正文" },
          remote: { id: "note-1", title: "旧标题", content: "服务器正文" },
        };
      }
      return {
        ...conflicts[1],
        status: "unresolved",
        resolvedAt: null,
        base: { id: "task-1", title: "旧任务" },
        local: { id: "task-1", title: "本机任务" },
        remote: { id: "task-1", title: "服务器任务" },
      };
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<ConflictCenter deviceId="device-3" />);
    });
    await waitFor(() => expect(host.textContent).toContain("冲突（2）"));

    const selectAll = host.querySelector<HTMLInputElement>('input[aria-label="全选冲突"]');
    await act(async () => selectAll?.click());
    const smartMerge = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("智能合并选中项"));
    await act(async () => smartMerge?.click());

    await waitFor(() => {
      expect(resolveConflictMock).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain("已智能合并 1 条，1 条仍需手动处理");
    });
    expect(resolveConflictMock).toHaveBeenCalledWith("conflict-1", {
      resolution: "manual",
      mergedPayload: {
        content: "服务器正文",
        id: "note-1",
        title: "项目计划",
      },
      deviceId: "device-3",
    });
    expect(host.textContent).toContain("重叠字段：title");
    expect(host.textContent).toContain("本机任务");
  });

  it("查看已解决历史并撤销处理后重新选择", async () => {
    const historyItem = {
      ...conflicts[0],
      resolvedAt: "2026-08-23T04:00:00.000Z",
    };
    fetchConflictsMock
      .mockResolvedValueOnce({ total: 0, items: [] })
      .mockResolvedValueOnce({ total: 1, items: [conflicts[0]] });
    fetchResolvedConflictsMock.mockReset();
    fetchResolvedConflictsMock
      .mockResolvedValueOnce({ total: 1, items: [historyItem] })
      .mockResolvedValueOnce({ total: 0, items: [] });
    fetchConflictDetailMock.mockResolvedValue({
      ...historyItem,
      status: "resolved",
      base: { id: "note-1", title: "旧标题" },
      local: { id: "note-1", title: "项目计划" },
      remote: { id: "note-1", title: "项目计划（服务器）" },
    });
    const onResolved = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<ConflictCenter deviceId="device-4" onResolved={onResolved} />);
    });
    await waitFor(() => expect(host.textContent).toContain("已解决冲突（1）"));

    const historyToggle = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("已解决冲突（1）"));
    await act(async () => historyToggle?.click());
    expect(host.textContent).toContain("不会自动回滚当前内容");

    const view = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent === "查看记录");
    await act(async () => view?.click());
    await waitFor(() => {
      expect(host.textContent).toContain("这是已解决冲突的历史记录");
      expect(host.textContent).not.toContain("手动编辑并合并");
    });

    const reopen = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("撤销处理"));
    await act(async () => reopen?.click());
    await waitFor(() => {
      expect(reopenConflictMock).toHaveBeenCalledWith("conflict-1");
      expect(host.textContent).toContain("冲突（1）");
      expect(host.textContent).toContain("已重新放回冲突中心");
      expect(onResolved).toHaveBeenCalledTimes(1);
    });
  });

  it("分页加载已解决历史并按实体类型筛选", async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      ...conflicts[0],
      id: `history-${index + 1}`,
      entityId: `note-history-${index + 1}`,
      localTitle: `历史笔记 ${index + 1}`,
      resolvedAt: `2026-08-23T${String(20 - index).padStart(2, "0")}:00:00.000Z`,
    }));
    const lastItem = {
      ...conflicts[0],
      id: "history-21",
      entityId: "note-history-21",
      localTitle: "历史笔记 21",
      resolvedAt: "2026-08-22T23:00:00.000Z",
    };
    const taskItem = {
      ...conflicts[1],
      id: "history-task",
      localTitle: "本机任务历史",
      resolvedAt: "2026-08-23T21:00:00.000Z",
    };
    fetchConflictsMock.mockResolvedValue({ total: 0, items: [] });
    fetchResolvedConflictsMock.mockImplementation(async (options?: {
      offset?: number;
      entityType?: string;
    }) => {
      if (options?.entityType === "task") {
        return { total: 1, limit: 20, offset: 0, hasMore: false, items: [taskItem] };
      }
      if (options?.offset === 20) {
        return { total: 21, limit: 20, offset: 20, hasMore: false, items: [lastItem] };
      }
      return { total: 21, limit: 20, offset: 0, hasMore: true, items: firstPage };
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<ConflictCenter deviceId="device-5" />);
    });
    await waitFor(() => expect(host.textContent).toContain("已解决冲突（21）"));

    const historyToggle = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("已解决冲突（21）"));
    await act(async () => historyToggle?.click());
    const loadMore = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("加载更多"));
    await act(async () => loadMore?.click());
    await waitFor(() => expect(host.textContent).toContain("历史笔记 21"));
    expect(fetchResolvedConflictsMock).toHaveBeenCalledWith({
      limit: 20,
      offset: 20,
      entityType: undefined,
    });
    expect(host.textContent).not.toContain("加载更多（");

    const filter = host.querySelector<HTMLSelectElement>('select[aria-label="筛选已解决冲突类型"]');
    await act(async () => {
      if (!filter) return;
      filter.value = "task";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await waitFor(() => {
      expect(host.textContent).toContain("已解决冲突（1）");
      expect(host.textContent).toContain("本机任务历史");
      expect(host.textContent).not.toContain("历史笔记 1");
    });
    expect(fetchResolvedConflictsMock).toHaveBeenCalledWith({
      limit: 20,
      offset: 0,
      entityType: "task",
    });
  });
  it("知识树 28 条基线冲突可就地查看，单边数据不允许批量覆盖或手动合并", async () => {
    const treeItems = Array.from({ length: 28 }, (_, i) => ({
      id: "tree-conflict-" + i,
      entityType: "knowledge_tree_node",
      entityId: "notebook:folder-" + i,
      localVersion: null, remoteVersion: null,
      localTitle: null, remoteTitle: null,
      diffFields: [],
      createdAt: "2026-10-10T03:00:00.000Z",
    }));
    fetchConflictsMock.mockResolvedValue({ total: 28, items: treeItems });
    fetchConflictDetailMock.mockResolvedValue({
      ...treeItems[0],
      status: "unresolved", resolvedAt: null, base: null,
      local: {
        id: treeItems[0].entityId,
        resourceType: "notebook", resourceId: "folder-0",
        nodeType: "folder", parentId: null, sortOrder: 5, isDeleted: 0, deletedAt: null,
      },
      remote: null,
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root?.render(<ConflictCenter deviceId="tree-device" />); });
    await waitFor(() => expect(host.textContent).toContain("冲突（28）"));

    const cards = [...host.querySelectorAll("li")].filter((el) => el.textContent?.includes("知识树结构差异"));
    expect(cards).toHaveLength(28);
    expect(cards[0].textContent).toContain("不代表正文冲突");
    const view = [...cards[0].querySelectorAll("button")].find((b) => b.textContent === "查看");
    expect(view).toBeDefined();
    await act(async () => { view?.click(); });
    await waitFor(() => expect(cards[0].textContent).toContain("仅本机有此知识树节点"));
    expect(cards[0].querySelector('[data-conflict-detail-id="tree-conflict-0"]')).not.toBeNull();
    expect(cards[0].textContent).toContain("云端结构：");
    expect(cards[0].textContent).toContain("父目录");
    expect(cards[0].textContent).not.toContain("两侧内容一致");
    expect(cards[0].textContent).not.toContain("手动编辑并合并");
    const buttons = [...cards[0].querySelectorAll("button")];
    expect(buttons.find((b) => b.textContent === "保留本机版本")?.disabled).toBe(false);
    const singleCloud = buttons.find((b) => b.textContent === "保留云端版本");
    expect(singleCloud?.disabled).toBe(false);
    previewKnowledgeTreeRepairMock.mockRejectedValueOnce(new Error("云端仍然缺少结构"));
    await act(async () => { singleCloud?.click(); });
    expect(previewKnowledgeTreeRepairMock).toHaveBeenCalledWith("keep-remote", [treeItems[0].id]);
    expect(applyKnowledgeTreeRepairMock).not.toHaveBeenCalled();
    expect(buttons.find((b) => b.textContent?.includes("手动合并"))).toBeUndefined();
    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="全选冲突"]')?.click(); });
    const bulk = [...host.querySelectorAll("button")].find((b) => b.textContent === "一键采用本机");
    await act(async () => { bulk?.click(); });
    expect(resolveConflictMock).not.toHaveBeenCalled();
    expect(bulk?.disabled).toBe(true);
    expect(host.textContent).toContain("0 条可尝试批量处理，28 条需预检知识树结构");
    expect(host.textContent).toContain("项目目录");
    expect(host.textContent).not.toContain("notebook:folder-0");
    const preview = [...host.querySelectorAll("button")].find((b) => b.textContent === "预览以云端为准修复");
    previewKnowledgeTreeRepairMock.mockRejectedValueOnce(new Error("云端缺少结构"));
    await act(async () => { preview?.click(); });
    await waitFor(() => expect(host.textContent).toContain("云端缺少结构"));
    const confirmRepair = [...host.querySelectorAll("button")].find((b) => b.textContent === "确认修复目录结构");
    expect(confirmRepair?.disabled).toBe(true);
    await act(async () => { confirmRepair?.click(); });
    expect(applyKnowledgeTreeRepairMock).not.toHaveBeenCalled();
    const smart = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("智能合并选中项"));
    await act(async () => { smart?.click(); });
    expect(resolveConflictMock).not.toHaveBeenCalled();
  });

  it("历史 29 条冲突仅预检个人 2 条，27 条撤权冲突独立导出", async () => {
    const item = (i: number) => ({
      id: `historic-${i}`, entityType: "knowledge_tree_node", entityId: `note:${i}`,
      localVersion: null, remoteVersion: null, diffFields: ["parentId"],
      localTitle: null, remoteTitle: null, createdAt: "2026-10-10T03:00:00.000Z",
      scopeKey: i < 2 ? "personal" : "workspace:revoked",
      scopeDisposition: i < 2 ? "personal" : "access_revoked",
    });
    fetchConflictsMock.mockResolvedValue({total:29,items:Array.from({length:29},(_,i)=>item(i)), recovery:{
      activePendingMutations:1706,frozenPendingMutations:370,activeConflicts:2,frozenConflicts:27,
      scopes:[{scopeKey:"personal",workspaceName:null,disposition:"personal",frozen:false,pendingMutations:1706,inflightMutations:0,conflictCount:2},
      {scopeKey:"workspace:revoked",workspaceName:"已删工作区",disposition:"access_revoked",frozen:true,pendingMutations:370,inflightMutations:0,conflictCount:27}],
    }});
    previewKnowledgeTreeRepairMock.mockRejectedValueOnce(new Error("其他个人空间修改需要先处理"));
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root?.render(<ConflictCenter deviceId="historical-device" />));
    await waitFor(() => expect(host.textContent).toContain("冲突（29）"));
    const frozen = host.querySelector("[data-frozen-conflicts]")!;
    expect(frozen.textContent).toContain("已删工作区");
    expect(frozen.textContent).toContain("370");
    expect(frozen.textContent).toContain("27");
    expect([...host.querySelectorAll("li")].filter(el=>el.textContent?.includes("知识树结构差异"))).toHaveLength(2);
    await act(async ()=> {[...host.querySelectorAll("button")].find(b=>b.textContent==="预览以云端为准修复")?.click();});
    expect(previewKnowledgeTreeRepairMock).toHaveBeenCalledWith("keep-remote",["historic-0","historic-1"]);
    expect(resolveConflictMock).not.toHaveBeenCalled();
    await act(async()=>{frozen.querySelector("button")?.click();});
    expect(exportSyncScopeMock).toHaveBeenCalledWith("workspace:revoked");
    expect(downloadBlobMock).toHaveBeenCalledTimes(1);
  });

  it("知识树双方完整时显示结构字段，查看加载失败时在原卡片展示错误", async () => {
    const item = {
      id: "tree-both", entityType: "knowledge_tree_node", entityId: "note:n123",
      localVersion: null, remoteVersion: null, diffFields: ["parentId"],
      localTitle: null, remoteTitle: null, createdAt: "2026-10-10T03:00:00.000Z",
    };
    fetchConflictsMock.mockResolvedValue({ total: 1, items: [item] });
    fetchConflictDetailMock.mockRejectedValueOnce(new Error("详情暂时不可用")).mockResolvedValue({
      ...item, status: "unresolved", resolvedAt: null, base: null,
      local: { resourceType: "note", resourceId: "n123", parentId: "folder-a", sortOrder: 0, isDeleted: 0 },
      remote: { resourceType: "note", resourceId: "n123", parentId: "folder-b", sortOrder: 0, isDeleted: 0 },
    });
    const host = document.createElement("div");
    document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root?.render(<ConflictCenter deviceId="tree-device" />); });
    await waitFor(() => expect(host.textContent).toContain("冲突（1）"));
    const card = host.querySelector("li")!;
    const view = () => [...card.querySelectorAll("button")].find((b) => b.textContent === "查看")!;
    await act(async () => { view()?.click(); });
    await waitFor(() => expect(card.querySelector('[role="alert"]')?.textContent).toContain("详情暂时不可用"));
    expect(card.querySelector('[data-conflict-detail-id="tree-both"]')).toBeNull();
    await act(async () => { view()?.click(); });
    await waitFor(() => expect(card.textContent).toContain("本机目录"));
    expect(card.textContent).toContain("云端目录");
    expect([...card.querySelectorAll("button")].find((b) => b.textContent === "保留本机版本")?.disabled).toBe(false);
  });

  it("Android 同步完成后重新读取冲突", async () => {
    hasNativeSyncLocalAdminAdapterMock.mockReturnValue(true);
    fetchConflictsMock.mockResolvedValue({ total: 0, items: [] });
    const host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root?.render(<ConflictCenter deviceId="native-device" />); });
    await waitFor(() => expect(host.textContent).toContain("没有需要处理的冲突。"));
    fetchConflictsMock.mockResolvedValue({ total: 1, items: [conflicts[0]] });
    await act(async () => { window.dispatchEvent(new Event("nowen:mobile-sync-status-changed")); });
    await waitFor(() => expect(host.textContent).toContain(conflicts[0].localTitle!));
    expect(host.querySelectorAll('input[type="checkbox"]').length).toBeGreaterThan(0);
  });

  it("18 条知识树冲突独立预检，二次确认后批量采用云端并请求同步", async () => {
    const treeItems = Array.from({ length: 18 }, (_, index) => ({
      ...conflicts[0],
      id: `tree-${index}`,
      entityType: "knowledge_tree_node",
      entityId: `note:note-${index}`,
      localTitle: `项目笔记 ${index}`,
      diffFields: ["parentId", "sortOrder"],
    }));
    const snapshot = {
      id: "note:note-0", parentId: "folder-a", sortOrder: 0, isDeleted: 0,
      deletedAt: null, resourceType: "note", resourceId: "note-0", nodeType: "note",
    };
    fetchConflictsMock.mockResolvedValue({ total: 19, items: [...conflicts.slice(0, 1), ...treeItems] });
    previewKnowledgeTreeRepairMock.mockResolvedValue({
      token: "tree-plan",
      changes: treeItems.map((item) => ({
        id: item.id,
        title: item.localTitle,
        local: { ...snapshot, content: "never export body" },
        remote: { ...snapshot, parentId: "folder-b", sortOrder: 4 },
      })),
    });
    applyKnowledgeTreeRepairMock.mockImplementation(async () => {
      fetchConflictsMock.mockResolvedValue({ total: 1, items: conflicts.slice(0, 1) });
      return { resolved: 18, backupId: "backup-id", backupFilename: "full-backup.zip" };
    });
    triggerSyncNowMock.mockResolvedValue({ engineRunning: true });
    const onResolved = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root?.render(<ConflictCenter deviceId="tree-device" onResolved={onResolved} />); });
    await waitFor(() => expect(host.textContent).toContain("知识树结构冲突（18）"));
    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="全选冲突"]')?.click(); });
    expect(host.textContent).toContain("1 条可尝试批量处理，18 条需预检知识树结构");
    const button = (label: string) => [...host.querySelectorAll("button")].find((entry) => entry.textContent === label);
    await act(async () => { button("预览以云端为准修复")?.click(); });

    const ids = treeItems.map((item) => item.id);
    expect(previewKnowledgeTreeRepairMock).toHaveBeenCalledWith("keep-remote", ids);
    expect(applyKnowledgeTreeRepairMock).not.toHaveBeenCalled();
    expect(resolveConflictMock).not.toHaveBeenCalled();
    const review = host.querySelector('[aria-label="知识树修复预览"]');
    expect(review?.querySelectorAll("tbody tr")).toHaveLength(18);
    expect(review?.textContent).toContain("本机目录 · 排序 0 · 正常");
    expect(review?.textContent).toContain("云端目录 · 排序 4 · 正常");
    await act(async () => { button("导出本机结构快照")?.click(); });
    expect(downloadBlobMock).toHaveBeenCalledOnce();
    const [blob, fileName] = downloadBlobMock.mock.calls[0] as [Blob, string];
    const exported = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob);
    });
    expect(fileName).toMatch(/^nowen-tree-structure-.*\.json$/);
    expect(JSON.parse(exported).nodes[0]).toEqual(snapshot);
    expect(exported).not.toContain("never export body");
    expect(exported).not.toContain("tree-plan");
    await act(async () => { button("确认修复目录结构")?.click(); });

    expect(applyKnowledgeTreeRepairMock).toHaveBeenCalledWith("keep-remote", ids, "tree-plan");
    expect(triggerSyncNowMock).toHaveBeenCalledOnce();
    expect(onResolved).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("本机已修复 18 条知识树结构冲突。");
    expect(host.textContent).toContain("当前列表还有 0 条知识树结构冲突。");
    expect(host.textContent).toContain("full-backup.zip");
    expect(host.textContent).toContain("冲突（1）");
  });

  it("Android 修复结束后可以重新导出保存的原始结构", async () => {
    hasNativeSyncLocalAdminAdapterMock.mockReturnValue(true);
    const item = { ...conflicts[0], id: "tree-native", entityType: "knowledge_tree_node" };
    const local = { id: "note:note-1", parentId: "folder-a", sortOrder: 2, isDeleted: 0,
      deletedAt: null, resourceType: "note", resourceId: "note-1", nodeType: "note" };
    const changes = [{ id: item.id, title: item.localTitle, local, remote: { ...local, parentId: "folder-b" } }];
    fetchConflictsMock.mockResolvedValue({ total: 1, items: [item] });
    previewKnowledgeTreeRepairMock.mockResolvedValue({ token: "native-plan", changes });
    applyKnowledgeTreeRepairMock.mockImplementation(async () => {
      fetchConflictsMock.mockResolvedValue({ total: 0, items: [] });
      return { resolved: 1, backupId: "saved-native" };
    });
    triggerSyncNowMock.mockResolvedValue({ engineRunning: true });
    fetchKnowledgeTreeRepairBackupMock.mockResolvedValue({ id: "saved-native", strategy: "keep-remote", createdAt: "before", changes });
    const host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root?.render(<ConflictCenter deviceId="native-device" />); });
    const button = (label: string) => [...host.querySelectorAll("button")].find((entry) => entry.textContent === label);
    await act(async () => { host.querySelector<HTMLInputElement>('[aria-label="全选冲突"]')?.click(); });
    await act(async () => { button("预览以云端为准修复")?.click(); });
    await act(async () => { button("确认修复目录结构")?.click(); });
    await act(async () => { button("导出修复前保存的结构快照")?.click(); });
    expect(fetchKnowledgeTreeRepairBackupMock).toHaveBeenCalledWith("saved-native");
    expect(downloadBlobMock).toHaveBeenCalledWith(expect.any(Blob), "nowen-tree-before-repair-saved-native.json");
  });

  it("Android 回收站冲突逐项确认，沿用专门的生命周期处理", async () => {
    hasNativeSyncLocalAdminAdapterMock.mockReturnValue(true);
    const item = { ...conflicts[0], entityType: "knowledge_tree_node", entityId: "notebook:folder-a" };
    fetchConflictsMock.mockResolvedValue({ total: 1, items: [item] });
    fetchConflictDetailMock.mockResolvedValue({
      ...item,
      status: "unresolved",
      base: null,
      local: { lifecycle: "trash", isDeleted: 1 },
      remote: { lifecycleSubtree: [], isDeleted: 0 },
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root?.render(<ConflictCenter deviceId="native-device" />); });
    const button = (label: string) => [...host.querySelectorAll("button")].find((entry) => entry.textContent === label);
    await waitFor(() => expect(button("查看")).toBeDefined());
    await act(async () => { button("查看")?.click(); });
    expect(button("保留云端版本")?.disabled).toBe(false);
    await act(async () => { button("保留云端版本")?.click(); });
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("回收站状态"));
    expect(resolveConflictMock).toHaveBeenCalledWith(item.id, { resolution: "keep-remote", deviceId: "native-device" });
    expect(previewKnowledgeTreeRepairMock).not.toHaveBeenCalled();
  });

  it("附件整理冲突逐项选择，隐藏 JSON 合并并跳过批量覆盖",async()=>{
    const item={...conflicts[0],id:"asset-conflict",entityType:"attachment_organization",entityId:"folder:asset",diffFields:["name"]};
    fetchConflictsMock.mockResolvedValue({total:1,items:[item]});
    fetchConflictDetailMock.mockResolvedValue({...item,status:"unresolved",resolvedAt:null,base:null,
      local:{name:"本机目录",parentId:null,deleted:0},remote:{name:"服务器目录",parentId:null,deleted:0}});
    const host=document.createElement("div");document.body.appendChild(host);root=createRoot(host);
    await act(async()=>root?.render(<ConflictCenter deviceId="asset-device"/>));
    await waitFor(()=>expect(host.textContent).toContain("冲突（1）"));
    const card=host.querySelector("li")!;
    await act(async()=>[...card.querySelectorAll("button")].find(button=>button.textContent==="查看")?.click());
    await waitFor(()=>expect(card.textContent).toContain("服务器目录"));
    expect(card.textContent).toContain("本机目录");expect(card.textContent).not.toContain("手动合并");
    await act(async()=>host.querySelector<HTMLInputElement>('[aria-label="全选冲突"]')?.click());
    await act(async()=>[...host.querySelectorAll("button")].find(button=>button.textContent==="一键采用本机")?.click());
    expect(resolveConflictMock).not.toHaveBeenCalled();expect(host.textContent).toContain("附件整理冲突需逐项核对");
  });

  it("免勾选即可一键全部解决普通冲突，并广播工作区与同步面板刷新事件", async () => {
    fetchConflictsMock
      .mockResolvedValueOnce({ total: conflicts.length, items: conflicts })
      .mockResolvedValueOnce({ total: 0, items: [] });
    const desktopSyncEvents: Event[] = [];
    const onDesktopSync = (event: Event) => desktopSyncEvents.push(event);
    window.addEventListener("nowen:desktop-sync-changed", onDesktopSync);
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    try {
      await act(async () => { root?.render(<ConflictCenter deviceId="device-easy" />); });
      await waitFor(() => expect(host.textContent).toContain("冲突（2）"));

      // 未勾选任何项时，直接提供一键全部采用本机
      const bulkAllLocal = Array.from(host.querySelectorAll("button"))
        .find((button) => button.textContent === "全部保留本机");
      expect(bulkAllLocal?.disabled).toBe(false);
      await act(async () => bulkAllLocal?.click());

      await waitFor(() => {
        expect(resolveConflictMock).toHaveBeenCalledTimes(2);
        expect(host.textContent).toContain("没有需要处理的冲突");
      });
      expect(desktopSyncEvents.length).toBeGreaterThanOrEqual(1);
    } finally {
      window.removeEventListener("nowen:desktop-sync-changed", onDesktopSync);
    }
  });

  it("点击保留两份（另存副本）时一步另存并解决冲突，且支持单条知识树免展开直接预检", async () => {
    const treeItem = {
      id: "tree-direct",
      entityType: "knowledge_tree_node",
      entityId: "note:note-direct",
      localVersion: null,
      remoteVersion: null,
      localTitle: "目录冲突项",
      remoteTitle: null,
      diffFields: ["parentId"],
      createdAt: "2026-10-10T03:00:00.000Z",
    };
    fetchConflictsMock
      .mockResolvedValueOnce({ total: 2, items: [conflicts[0], treeItem] })
      .mockResolvedValueOnce({ total: 1, items: [treeItem] });
    forkConflictMock.mockResolvedValueOnce({ noteId: "forked-1", resolvedOriginal: true, remainingConflicts: 1 });
    previewKnowledgeTreeRepairMock.mockResolvedValueOnce({ token: "direct-token", changes: [] });

    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root?.render(<ConflictCenter deviceId="device-easy" />); });
    await waitFor(() => expect(host.textContent).toContain("冲突（2）"));

    const keepBothBtn = Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent === "保留两份（另存副本）");
    expect(keepBothBtn).toBeDefined();
    await act(async () => keepBothBtn?.click());

    await waitFor(() => {
      expect(forkConflictMock).toHaveBeenCalledWith("conflict-1", "remote", "device-easy", true);
      expect(host.textContent).toContain("已保留两份");
    });

    // 不必先点「查看」，单条知识树卡片的「保留云端版本」可直接点击触发预检
    const treeCard = host.querySelector("li")!;
    const treeRemoteBtn = [...treeCard.querySelectorAll("button")]
      .find((button) => button.textContent === "保留云端版本");
    expect(treeRemoteBtn?.disabled).toBe(false);
    await act(async () => treeRemoteBtn?.click());
    expect(previewKnowledgeTreeRepairMock).toHaveBeenCalledWith("keep-remote", ["tree-direct"]);
  });

});
