import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";

const urls = () => vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url), "http://localhost"));
const params = (index: number) => Object.fromEntries(urls()[index].searchParams);

describe("分页搜索", () => {
  beforeEach(() => { localStorage.setItem("nowen-token", "token"); });
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

  it("条件和游标都交给服务器，旧服务器返回数组时如实说明没有筛过", async () => {
    localStorage.setItem("nowen-current-workspace", "team");
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ items: [{ id: "one" }], nextCursor: "0.150" }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: "two" }], nextCursor: null }))
      .mockResolvedValueOnce(Response.json([{ id: "old" }])));
    const filter = { isFavorite: "1", tagIds: "t1,t2" };
    expect(await api.searchPage("合同", { filter })).toEqual({ items: [{ id: "one" }], nextCursor: "0.150", filtered: true });
    expect(await api.searchPage("合同", { filter, cursor: "0.150" })).toEqual({ items: [{ id: "two" }], nextCursor: null, filtered: true });
    expect(await api.searchPage("合同")).toEqual({ items: [{ id: "old" }], nextCursor: null, filtered: false });
    const common = { q: "合同", workspaceId: "team", listPageSize: "150" };
    expect([0, 1, 2].map(params)).toEqual([{ ...common, ...filter }, { ...common, ...filter, pageAfter: "0.150" }, common]);
  });

  it("DCC-010: 服务器一直报错或断网时补试一次就如实报错，不会不停地重发", async () => {
    for (const fail of [async () => Response.json({ error: "数据库忙" }, { status: 500 }), async () => { throw new TypeError("Failed to fetch"); }]) {
      vi.stubGlobal("fetch", vi.fn(async () => {
        if (vi.mocked(fetch).mock.calls.length > 20) throw new Error("请求停不下来");
        return fail();
      }));
      await expect(api.search("合同")).rejects.toThrow();
      const calls = vi.mocked(fetch).mock.calls.length;
      expect(calls).toBeLessThanOrEqual(6);
      await expect(api.searchPage("合同", { filter: { isFavorite: "1" }, cursor: "0.150" })).rejects.toThrow();
      // 补试那一次也带着同样的条件和位置，否则会把没筛过的第一页当成下一页。
      for (const url of urls().slice(calls)) {
        expect(Object.fromEntries(url.searchParams)).toEqual({ q: "合同", isFavorite: "1", listPageSize: "150", pageAfter: "0.150" });
      }
    }
  });

  it("关键字变了以后，上一次还没回来的翻页会被取消", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => url.includes("pageAfter")
      ? new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
      : Promise.resolve(Response.json({ items: [{ id: "new" }], nextCursor: null }))));
    const stale = api.searchPage("合同", { cursor: "0.150" }).catch((error: Error) => error.name);
    expect((await api.searchPage("发票")).items).toEqual([{ id: "new" }]);
    expect(await stale).toBe("AbortError");
  });

  it("在命令面板里搜索不会打断笔记列表正在加载的下一页", async () => {
    let respond: (page: Response) => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => url.includes("pageAfter")
      ? new Promise((resolve, reject) => {
        respond = resolve;
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })
      : Promise.resolve(Response.json([]))));
    const nextPage = api.searchPage("合同", { cursor: "0.150" });
    await api.search("发票");
    respond(Response.json({ items: [{ id: "one" }], nextCursor: null }));
    expect((await nextPage).items).toEqual([{ id: "one" }]);
  });
});
