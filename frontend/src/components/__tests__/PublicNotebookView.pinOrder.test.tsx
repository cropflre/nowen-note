// @vitest-environment jsdom

import React, { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getPublicInfo = vi.fn();
const getPublicTree = vi.fn();
const getPublicResource = vi.fn();

vi.mock("@/lib/notebookPublicationApi", () => ({
  notebookPublicationApi: {
    getPublicInfo: (...args: unknown[]) => getPublicInfo(...args),
    getPublicTree: (...args: unknown[]) => getPublicTree(...args),
    getPublicResource: (...args: unknown[]) => getPublicResource(...args),
    getComments: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/components/PublicKnowledgeResourceRenderer", () => ({
  default: ({ resource }: { resource: { title: string } }) =>
    createElement("div", { "data-rendered-title": resource.title }, resource.title),
}));

import PublicNotebookView from "@/components/PublicNotebookView";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flush(times = 6) {
  for (let index = 0; index < times; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("PublicNotebookView pinned and manual order", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    getPublicInfo.mockReset();
    getPublicTree.mockReset();
    getPublicResource.mockReset();

    getPublicInfo.mockResolvedValue({
      token: "pub-token",
      notebookId: "nb-root",
      name: "公开知识库",
      icon: "📚",
      color: null,
      ownerUsername: "alice",
      ownerDisplayName: "Alice",
      accessMode: "public",
      permission: "read",
      allowDownload: true,
      allowComment: false,
      allowEdit: false,
      allowReshare: false,
      expiresAt: null,
      needSecret: false,
      secretLabel: null,
    });
    getPublicResource.mockImplementation(async (_token: string, nodeId: string) => ({
      nodeId,
      parentNodeId: "notebook:nb-root",
      resourceType: "note",
      resourceId: nodeId.replace("note:", ""),
      notebookId: "nb-root",
      title: nodeId,
      contentText: "",
      contentFormat: "markdown",
      updatedAt: "2026-12-06 08:00:00",
      isPinned: nodeId.includes("pinned") ? 1 : 0,
      sortOrder: 0,
      depth: 1,
      content: "# demo",
      permission: "read",
      allowDownload: true,
      allowComment: false,
      allowEdit: false,
    }));
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("renders pinned resources first with pin badges and keeps mobile select aligned with sidebar", async () => {
    getPublicTree.mockResolvedValue({
      notebooks: [
        { id: "nb-root", parentId: null, name: "根目录", icon: "📚", color: null, sortOrder: 0, depth: 0 },
        { id: "nb-sub", parentId: "nb-root", name: "子目录", icon: "📁", color: null, sortOrder: 1, depth: 1 },
      ],
      notes: [],
      resources: [
        {
          nodeId: "note:pinned-1",
          parentNodeId: "notebook:nb-root",
          resourceType: "note",
          resourceId: "pinned-1",
          notebookId: "nb-root",
          title: "置顶公告",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-01 08:00:00",
          isPinned: 1,
          sortOrder: 0,
          depth: 1,
        },
        {
          nodeId: "note:regular-1",
          parentNodeId: "notebook:nb-root",
          resourceType: "note",
          resourceId: "regular-1",
          notebookId: "nb-root",
          title: "普通文档",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-05 08:00:00",
          isPinned: 0,
          sortOrder: 0,
          depth: 1,
        },
        {
          nodeId: "note:sub-pinned",
          parentNodeId: "notebook:nb-sub",
          resourceType: "note",
          resourceId: "sub-pinned",
          notebookId: "nb-sub",
          title: "子目录置顶",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-02 08:00:00",
          isPinned: 1,
          sortOrder: 0,
          depth: 2,
        },
      ],
    });

    await act(async () => {
      root.render(createElement(PublicNotebookView, { token: "pub-token" }));
    });
    await flush();

    // 桌面侧边栏目录按钮顺序
    const sidebarButtons = Array.from(host.querySelectorAll("aside button[title]"));
    expect(sidebarButtons.map((button) => button.textContent?.trim())).toEqual([
      "置顶公告",
      "普通文档",
      "子目录置顶",
    ]);

    // 置顶项显示置顶标记，普通项不显示
    expect(sidebarButtons[0]?.querySelector("[data-public-resource-pinned]")).not.toBeNull();
    expect(sidebarButtons[1]?.querySelector("[data-public-resource-pinned]")).toBeNull();
    expect(sidebarButtons[2]?.querySelector("[data-public-resource-pinned]")).not.toBeNull();

    // 移动端 select 顺序与桌面一致，且置顶项带 📌 前缀
    const options = Array.from(host.querySelectorAll("select option")).map((option) => option.textContent);
    expect(options).toEqual([
      "📌 [文档] 置顶公告",
      "[文档] 普通文档",
      "📌 [文档] 子目录置顶",
    ]);

    // 默认打开第一条置顶笔记
    expect(getPublicResource).toHaveBeenCalledWith("pub-token", "note:pinned-1", undefined);
  });
});
