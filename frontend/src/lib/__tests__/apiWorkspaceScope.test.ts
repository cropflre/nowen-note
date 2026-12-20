import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";

describe("API 工作区参数", () => {
  beforeEach(() => {
    Object.assign(window, { nowenDesktop: { isDesktop: true } });
  });

  afterEach(() => {
    Reflect.deleteProperty(window, "nowenDesktop");
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("分页带工作区与游标，兼容旧服务器返回的完整数组", async () => {
    localStorage.setItem("nowen-current-workspace", "team");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [{ id: "one" }], nextCursor: "next+中" }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: "two" }], nextCursor: null }))
      .mockResolvedValueOnce(Response.json([{ id: "old" }]));
    vi.stubGlobal("fetch", fetchMock);
    const sort = { sortBy: "updatedAt", sortOrder: "desc", pinnedFirst: true };
    const first = await api.getNotesPage(sort);
    expect(first.items).toEqual([{ id: "one" }]);
    const second = await api.getNotesPage(sort, first.nextCursor!);
    expect(second.items).toEqual([{ id: "two" }]);
    const params = new URL(String(fetchMock.mock.calls[1][0]), "http://localhost").searchParams;
    expect(params.get("workspaceId")).toBe("team");
    expect(params.get("pageAfter")).toBe("next+中");
    expect(params.get("listPageSize")).toBe("150");
    expect(params.has("limit")).toBe(false);
    expect(await api.getNotesPage(sort)).toEqual({ items: [{ id: "old" }], nextCursor: null });
  });

  it("个人空间不传 workspaceId，兼容旧服务端", async () => {
    localStorage.setItem("nowen-server-url", "https://note.example.com");
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => new Response("[]", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await Promise.all([api.getNotes(), api.getNotebooks(), api.getTags(), api.getNotesWithTag("tag-1"), api.search("测试")]);

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls).toContain("https://note.example.com/api/notes");
    expect(urls).toContain("https://note.example.com/api/notebooks");
    expect(urls).toContain("https://note.example.com/api/tags");
    expect(urls).toContain("https://note.example.com/api/notes?tagId=tag-1");
    expect(urls).toContain("https://note.example.com/api/search?q=%E6%B5%8B%E8%AF%95");
    expect(urls.every((url) => !url.includes("workspaceId=personal"))).toBe(true);
  });

  it("协作工作区继续传 workspaceId", async () => {
    localStorage.setItem("nowen-server-url", "https://note.example.com");
    localStorage.setItem("nowen-current-workspace", "workspace-1");
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => new Response("[]", {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await Promise.all([api.getNotes(), api.getNotebooks(), api.getTags(), api.getNotesWithTag("tag-1")]);

    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.every((url) => url.includes("workspaceId=workspace-1"))).toBe(true);
  });

  it("脑图选择与创建以笔记空间为准，而非当前导航空间", async () => {
    localStorage.setItem("nowen-server-url", "https://note.example.com");
    localStorage.setItem("nowen-current-workspace", "workspace-navigation");
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(
      init?.method === "POST" ? "{}" : "[]",
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    await api.getMindMaps(null);
    await api.createMindMap({ title: "个人导图" }, null);
    await api.getMindMaps("workspace-note");
    await api.createMindMap({ title: "团队导图" }, "workspace-note");

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      "https://note.example.com/api/mindmaps",
      "https://note.example.com/api/mindmaps",
      "https://note.example.com/api/mindmaps?workspaceId=workspace-note",
      "https://note.example.com/api/mindmaps?workspaceId=workspace-note",
    ]);
  });
});
