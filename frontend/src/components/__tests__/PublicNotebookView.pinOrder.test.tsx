// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

const getPublicInfo = vi.fn();
const getPublicTree = vi.fn();
const getPublicResource = vi.fn();
const verifyPublicSecret = vi.fn();
const addComment = vi.fn();

vi.mock("@/lib/notebookPublicationApi", () => ({
  notebookPublicationApi: {
    getPublicInfo: (...args: unknown[]) => getPublicInfo(...args),
    getPublicTree: (...args: unknown[]) => getPublicTree(...args),
    getPublicResource: (...args: unknown[]) => getPublicResource(...args),
    getComments: vi.fn().mockResolvedValue([]),
    verifyPublicSecret: (...args: unknown[]) => verifyPublicSecret(...args),
    addComment: (...args: unknown[]) => addComment(...args),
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

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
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

    // 目录默认收起，仅第一个目录（根目录）默认展开；二级目录默认收起
    const folderButtons = () => Array.from(host.querySelectorAll<HTMLButtonElement>("aside button[aria-expanded]"));
    const folderButton = (name: string) => folderButtons().find((button) => button.textContent?.includes(name));
    const noteButtons = () => Array.from(host.querySelectorAll("aside button[title]"));
    expect(folderButton("根目录")?.getAttribute("aria-expanded")).toBe("true");
    expect(folderButton("子目录")?.getAttribute("aria-expanded")).toBe("false");
    expect(noteButtons().map((button) => button.textContent?.trim())).toEqual([
      "置顶公告",
      "普通文档",
    ]);

    // 置顶项显示置顶标记，普通项不显示
    expect(noteButtons()[0]?.querySelector("[data-public-resource-pinned]")).not.toBeNull();
    expect(noteButtons()[1]?.querySelector("[data-public-resource-pinned]")).toBeNull();

    // 展开二级目录后显示其笔记，并可按置顶顺序排列
    await act(async () => {
      folderButton("子目录")?.click();
    });
    expect(folderButton("子目录")?.getAttribute("aria-expanded")).toBe("true");
    expect(noteButtons().map((button) => button.textContent?.trim())).toEqual([
      "置顶公告",
      "普通文档",
      "子目录置顶",
    ]);
    expect(noteButtons()[2]?.querySelector("[data-public-resource-pinned]")).not.toBeNull();

    // 二级目录可以再次收起
    await act(async () => {
      folderButton("子目录")?.click();
    });
    expect(folderButton("子目录")?.getAttribute("aria-expanded")).toBe("false");
    expect(noteButtons().map((button) => button.textContent?.trim())).toEqual([
      "置顶公告",
      "普通文档",
    ]);

    // 一级目录同样可以收起和展开
    await act(async () => {
      folderButton("根目录")?.click();
    });
    expect(folderButton("根目录")?.getAttribute("aria-expanded")).toBe("false");
    expect(noteButtons()).toHaveLength(0);

    await act(async () => {
      folderButton("根目录")?.click();
    });
    expect(folderButton("根目录")?.getAttribute("aria-expanded")).toBe("true");
    expect(noteButtons().map((button) => button.textContent?.trim())).toEqual([
      "置顶公告",
      "普通文档",
    ]);

    // 移动端 select 顺序保持不变，且置顶项带 📌 前缀
    const options = Array.from(host.querySelectorAll("select option")).map((option) => option.textContent);
    expect(options).toEqual([
      "📌 [文档] 置顶公告",
      "[文档] 普通文档",
      "📌 [文档] 子目录置顶",
    ]);

    // 默认打开第一条置顶笔记
    expect(getPublicResource).toHaveBeenCalledWith("pub-token", "note:pinned-1", undefined);
  });

  describe("searching a collapsible tree", () => {
    const folderButton = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("aside button[aria-expanded]"))
      .find((button) => button.textContent?.includes(name));
    const noteTitles = () => Array.from(host.querySelectorAll("aside button[title]")).map((button) => button.textContent?.trim());
    const toggleFolder = async (name: string) => {
      await act(async () => {
        folderButton(name)?.click();
      });
    };
    const search = async (keyword: string) => {
      const input = host.querySelector<HTMLInputElement>("aside input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, keyword);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    beforeEach(async () => {
      const note = (id: string, notebookId: string, title: string, depth: number) => ({
        nodeId: `note:${id}`,
        parentNodeId: `notebook:${notebookId}`,
        resourceType: "note",
        resourceId: id,
        notebookId,
        title,
        contentText: "",
        contentFormat: "markdown",
        updatedAt: "2026-12-01 08:00:00",
        isPinned: 0,
        sortOrder: 0,
        depth,
      });
      getPublicTree.mockResolvedValue({
        notebooks: [
          { id: "nb-root", parentId: null, name: "产品手册", icon: "📚", color: null, sortOrder: 0, depth: 0 },
          { id: "nb-guide", parentId: "nb-root", name: "入门指南", icon: "📁", color: null, sortOrder: 0, depth: 1 },
          { id: "nb-install", parentId: "nb-guide", name: "安装部署", icon: "📁", color: null, sortOrder: 0, depth: 2 },
        ],
        notes: [],
        resources: [note("intro", "nb-root", "手册说明", 1), note("docker", "nb-install", "Docker 安装", 3)],
      });
      await act(async () => {
        root.render(createElement(PublicNotebookView, { token: "pub-token" }));
      });
      await flush();
    });

    it("re-expands a collapsed ancestor so matches stay visible", async () => {
      // 子目录保持展开、只收起根目录，搜索时必须把根目录重新展开
      await toggleFolder("入门指南");
      await toggleFolder("安装部署");
      await toggleFolder("产品手册");
      expect(noteTitles()).toEqual([]);

      await search("Docker");

      expect(folderButton("产品手册")?.getAttribute("aria-expanded")).toBe("true");
      expect(noteTitles()).toEqual(["Docker 安装"]);
    });

    it("keeps a manual collapse until the keyword changes, then shows matches again", async () => {
      await search("Dock");
      expect(noteTitles()).toEqual(["Docker 安装"]);

      await toggleFolder("入门指南");
      expect(noteTitles()).toEqual([]);

      await search("Docker");
      expect(noteTitles()).toEqual(["Docker 安装"]);
    });
  });

  it("keeps notes returned by the publication notes list when resources only contains folders", async () => {
    getPublicTree.mockResolvedValue({
      notebooks: [
        { id: "nb-root", parentId: null, name: "根目录", icon: "📚", color: null, sortOrder: 0, depth: 0 },
      ],
      notes: [
        {
          id: "existing-note",
          notebookId: "nb-root",
          title: "已有笔记",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-05 08:00:00",
          isPinned: 0,
          sortOrder: 0,
        },
        {
          id: "new-note",
          notebookId: "nb-root",
          title: "新增笔记",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-06 08:00:00",
          isPinned: 0,
          sortOrder: 1,
        },
      ],
      resources: [
        {
          nodeId: "notebook:nb-root",
          parentNodeId: null,
          resourceType: "notebook",
          resourceId: "nb-root",
          notebookId: "nb-root",
          title: "根目录",
          contentText: "",
          contentFormat: null,
          updatedAt: "2026-12-06 08:00:00",
          isPinned: 0,
          sortOrder: 0,
          depth: 0,
        },
      ],
    });

    await act(async () => {
      root.render(createElement(PublicNotebookView, { token: "pub-token" }));
    });
    await flush();

    const sidebarButtons = Array.from(host.querySelectorAll("aside button[title]"));
    expect(sidebarButtons.map((button) => button.textContent?.trim())).toEqual([
      "已有笔记",
      "新增笔记",
    ]);
  });

  it("refreshes the publication tree when the page becomes visible again", async () => {
    getPublicTree.mockResolvedValue({
      notebooks: [
        { id: "nb-root", parentId: null, name: "根目录", icon: "📚", color: null, sortOrder: 0, depth: 0 },
      ],
      notes: [],
      resources: [
        {
          nodeId: "note:old-note",
          parentNodeId: "notebook:nb-root",
          resourceType: "note",
          resourceId: "old-note",
          notebookId: "nb-root",
          title: "旧笔记",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-05 08:00:00",
          isPinned: 0,
          sortOrder: 0,
          depth: 1,
        },
      ],
    });

    await act(async () => {
      root.render(createElement(PublicNotebookView, { token: "pub-token" }));
    });
    await flush();
    expect(getPublicTree).toHaveBeenCalledTimes(1);

    getPublicTree.mockResolvedValue({
      notebooks: [
        { id: "nb-root", parentId: null, name: "根目录", icon: "📚", color: null, sortOrder: 0, depth: 0 },
      ],
      notes: [],
      resources: [
        {
          nodeId: "note:old-note",
          parentNodeId: "notebook:nb-root",
          resourceType: "note",
          resourceId: "old-note",
          notebookId: "nb-root",
          title: "旧笔记",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-05 08:00:00",
          isPinned: 0,
          sortOrder: 0,
          depth: 1,
        },
        {
          nodeId: "note:new-note",
          parentNodeId: "notebook:nb-root",
          resourceType: "note",
          resourceId: "new-note",
          notebookId: "nb-root",
          title: "新增笔记",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-06 08:00:00",
          isPinned: 0,
          sortOrder: 1,
          depth: 1,
        },
      ],
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flush();

    expect(getPublicTree).toHaveBeenCalledTimes(2);
    const sidebarButtons = Array.from(host.querySelectorAll("aside button[title]"));
    expect(sidebarButtons.map((button) => button.textContent?.trim())).toEqual([
      "旧笔记",
      "新增笔记",
    ]);
  });

  it("merges partial resources and fallback notes in sortOrder without pushing fallback notes to the end", async () => {
    getPublicTree.mockResolvedValue({
      notebooks: [
        { id: "nb-root", parentId: null, name: "根目录", icon: "📚", color: null, sortOrder: 0, depth: 0 },
      ],
      notes: [
        {
          id: "note-first",
          notebookId: "nb-root",
          title: "第一篇",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-05 08:00:00",
          isPinned: 0,
          sortOrder: 0,
        },
        {
          id: "note-middle-fallback",
          notebookId: "nb-root",
          title: "缺行第二篇",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-06 08:00:00",
          isPinned: 0,
          sortOrder: 1,
        },
        {
          id: "note-last",
          notebookId: "nb-root",
          title: "第三篇",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-07 08:00:00",
          isPinned: 0,
          sortOrder: 2,
        },
      ],
      resources: [
        {
          nodeId: "note:note-first",
          parentNodeId: "notebook:nb-root",
          resourceType: "note",
          resourceId: "note-first",
          notebookId: "nb-root",
          title: "第一篇",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-05 08:00:00",
          isPinned: 0,
          sortOrder: 0,
          depth: 1,
        },
        {
          nodeId: "note:note-last",
          parentNodeId: "notebook:nb-root",
          resourceType: "note",
          resourceId: "note-last",
          notebookId: "nb-root",
          title: "第三篇",
          contentText: "",
          contentFormat: "markdown",
          updatedAt: "2026-12-07 08:00:00",
          isPinned: 0,
          sortOrder: 2,
          depth: 1,
        },
      ],
    });

    await act(async () => {
      root.render(createElement(PublicNotebookView, { token: "pub-token" }));
    });
    await flush();

    const sidebarButtons = Array.from(host.querySelectorAll("aside button[title]"));
    expect(sidebarButtons.map((button) => button.textContent?.trim())).toEqual([
      "第一篇",
      "缺行第二篇",
      "第三篇",
    ]);
  });

  it("preserves manual folder collapse, throttles back-to-back visibility/focus events, and silently refreshes edited active note", async () => {
    let now = 10_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      getPublicTree.mockResolvedValue({
        notebooks: [
          { id: "nb-root", parentId: null, name: "根目录", icon: "📚", color: null, sortOrder: 0, depth: 0 },
        ],
        notes: [],
        resources: [
          {
            nodeId: "note:active-note",
            parentNodeId: "notebook:nb-root",
            resourceType: "note",
            resourceId: "active-note",
            notebookId: "nb-root",
            title: "初版标题",
            contentText: "",
            contentFormat: "markdown",
            updatedAt: "2026-12-05 08:00:00",
            isPinned: 0,
            sortOrder: 0,
            depth: 1,
          },
        ],
      });
      getPublicResource.mockResolvedValueOnce({
        nodeId: "note:active-note",
        parentNodeId: "notebook:nb-root",
        resourceType: "note",
        resourceId: "active-note",
        notebookId: "nb-root",
        title: "初版标题",
        contentText: "",
        contentFormat: "markdown",
        updatedAt: "2026-12-05 08:00:00",
        isPinned: 0,
        sortOrder: 0,
        depth: 1,
        content: "# 初版",
        permission: "read",
        allowDownload: true,
        allowComment: false,
        allowEdit: false,
      });

      await act(async () => {
        root.render(createElement(PublicNotebookView, { token: "pub-token" }));
      });
      await flush();

      const folderButton = () => host.querySelector<HTMLButtonElement>("aside button[aria-expanded]");
      expect(folderButton()?.getAttribute("aria-expanded")).toBe("true");
      expect(host.querySelector("[data-rendered-title]")?.getAttribute("data-rendered-title")).toBe("初版标题");

      // 用户手动收起根目录
      await act(async () => {
        folderButton()?.click();
      });
      expect(folderButton()?.getAttribute("aria-expanded")).toBe("false");

      // 切回页面时同条目元信息未变：保留折叠状态、不重拉正文，且紧随其后的 focus 被节流
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await flush();
      now += 100;
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await flush();

      expect(getPublicTree).toHaveBeenCalledTimes(2);
      expect(getPublicResource).toHaveBeenCalledTimes(1);
      expect(folderButton()?.getAttribute("aria-expanded")).toBe("false");

      // 超过节流窗口后切回且当前笔记已更新：静默同步最新正文并继续保持折叠状态
      now += 2000;
      getPublicTree.mockResolvedValue({
        notebooks: [
          { id: "nb-root", parentId: null, name: "根目录", icon: "📚", color: null, sortOrder: 0, depth: 0 },
        ],
        notes: [],
        resources: [
          {
            nodeId: "note:active-note",
            parentNodeId: "notebook:nb-root",
            resourceType: "note",
            resourceId: "active-note",
            notebookId: "nb-root",
            title: "新版标题",
            contentText: "",
            contentFormat: "markdown",
            updatedAt: "2026-12-06 09:00:00",
            isPinned: 0,
            sortOrder: 0,
            depth: 1,
          },
        ],
      });
      getPublicResource.mockResolvedValueOnce({
        nodeId: "note:active-note",
        parentNodeId: "notebook:nb-root",
        resourceType: "note",
        resourceId: "active-note",
        notebookId: "nb-root",
        title: "新版标题",
        contentText: "",
        contentFormat: "markdown",
        updatedAt: "2026-12-06 09:00:00",
        isPinned: 0,
        sortOrder: 0,
        depth: 1,
        content: "# 新版",
        permission: "read",
        allowDownload: true,
        allowComment: false,
        allowEdit: false,
      });

      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await flush();

      expect(getPublicTree).toHaveBeenCalledTimes(3);
      expect(getPublicResource).toHaveBeenCalledTimes(2);
      expect(folderButton()?.getAttribute("aria-expanded")).toBe("false");
      expect(host.querySelector("[data-rendered-title]")?.getAttribute("data-rendered-title")).toBe("新版标题");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("访问验证过期后就地重新输入密码，写到一半的评论还在", async () => {
    const info = await getPublicInfo();
    getPublicInfo.mockResolvedValue({ ...info, accessMode: "password", permission: "comment", allowComment: true, needSecret: true });
    const entry = (id: string, title: string, sortOrder: number) => ({
      nodeId: `note:${id}`, parentNodeId: "notebook:nb-root", resourceType: "note", resourceId: id, notebookId: "nb-root", title,
      contentText: "", contentFormat: "markdown", updatedAt: "2026-12-01 08:00:00", isPinned: 0, sortOrder, depth: 1,
    });
    getPublicTree.mockResolvedValue({
      notebooks: [{ id: "nb-root", parentId: null, name: "根目录", icon: "📚", color: null, sortOrder: 0, depth: 0 }],
      notes: [], resources: [entry("first", "第一篇", 0), entry("second", "第二篇", 1)],
    });
    const expired = () => Promise.reject(Object.assign(new Error("需要验证访问凭证"), { status: 401, code: "PUBLICATION_SECRET_REQUIRED" }));
    verifyPublicSecret.mockResolvedValue({ accessToken: "renewed" });
    const input = (selector: string) => host.querySelector<HTMLInputElement>(selector);
    const type = (selector: string, value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(selector), value);
      input(selector)!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const press = async (label: string) => {
      await act(async () => {
        [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(label) || item.getAttribute("aria-label") === label)!.click();
      });
      await flush();
    };
    const enterPassword = async () => {
      expect(input('input[type="password"]')).not.toBeNull();
      await type('input[type="password"]', "1234");
      await press(i18n.t("publicNotebook.verifyAndEnter"));
    };
    const shown = () => host.querySelector("[data-rendered-title]")?.getAttribute("data-rendered-title");
    const commentInput = `input[placeholder="${i18n.t("publicNotebook.commentPlaceholder")}"]`;

    await act(async () => { root.render(createElement(PublicNotebookView, { token: "pub-token" })); });
    await flush();
    await type(commentInput, "写到一半的评论");
    getPublicResource.mockImplementationOnce(expired);
    await press("第二篇");
    await enterPassword();
    expect(getPublicResource).toHaveBeenLastCalledWith("pub-token", "note:second", "renewed");
    expect(shown()).toBe("note:second");
    expect(input(commentInput)?.value).toBe("写到一半的评论");

    await type(`input[placeholder="${i18n.t("publicNotebook.nicknamePlaceholder")}"]`, "访客");
    addComment.mockImplementationOnce(expired);
    await press(i18n.t("publicNotebook.sendComment"));
    await enterPassword();
    expect(input(commentInput)?.value).toBe("写到一半的评论");
  });
});
