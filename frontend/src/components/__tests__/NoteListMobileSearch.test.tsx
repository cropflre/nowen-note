// @vitest-environment jsdom
import React, { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import type { NoteListItem } from "@/types";

const mocks = vi.hoisted(() => ({ getNotes: vi.fn(), withTag: vi.fn(), withTags: vi.fn(), workspace: "personal", account: "server|a" }));
vi.mock("@/lib/api", () => ({ api: { getNotes: mocks.getNotes, getNotesWithTag: mocks.withTag, getNotesWithTags: mocks.withTags }, getCurrentWorkspace: () => mocks.workspace }));
vi.mock("@/lib/offlineScope", () => ({ getOfflineQueueStorageKey: () => mocks.account }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { useMobileListSearch } from "../noteList/useMobileListSearch";
import { MobileSearchFilterBar } from "../noteList/MobileSearchFilterBar";
import { EMPTY_SEARCH_FILTERS, narrowSearchResults, rememberMobileSearch } from "../noteList/mobileSearchFilters";

type Search = ReturnType<typeof useMobileListSearch>;
let app: { viewMode: string; searchQuery: string; selectedNotebookId: string | null };
let search: Search;
let root: Root, host: HTMLDivElement;

function List({ lite = false }: { lite?: boolean }) {
  const [, redraw] = useState(0);
  const actions = useRef({
    setSearchQuery: (searchQuery: string) => { app = { ...app, searchQuery }; redraw((n) => n + 1); },
    setViewMode: (viewMode: string) => { app = { ...app, viewMode }; redraw((n) => n + 1); },
  }).current;
  search = useMobileListSearch({ mobileLiteActive: lite, state: app, actions, scrollAreaRef: { current: null } } as unknown as Parameters<typeof useMobileListSearch>[0]);
  return <MobileSearchFilterBar filters={search.searchFilters} onChange={search.changeSearchFilters} folderAvailable={!!app.selectedNotebookId}
    tags={[{ id: "t1", name: "工作", color: "#000" }, { id: "t2", name: "生活", color: "#fff" }] as React.ComponentProps<typeof MobileSearchFilterBar>["tags"]} />;
}
const mount = async (lite = false) => { root = createRoot(host); await act(async () => root.render(<List lite={lite} />)); };
const type = async (text: string) => { await act(async () => search.setLiteSearchText(text)); await act(async () => { vi.advanceTimersByTime(200); }); };
const press = (label: string) => act(async () => {
  const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent?.startsWith(label));
  expect(button, label).toBeDefined(); button!.click();
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.workspace = "personal"; mocks.account = "server|a";
  rememberMobileSearch(null);
  app = { viewMode: "notebook", searchQuery: "", selectedNotebookId: "book" };
  host = document.createElement("div"); document.body.append(host);
});
afterEach(async () => { await act(async () => root?.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("手机列表搜索", () => {
  it("从结果打开笔记再返回，关键字、筛选条件和搜索前的视图都还在", async () => {
    await mount();
    await act(async () => search.openMobileInlineSearch());
    await type("计划");
    await press("noteList.favorite");
    await press("noteList.tag"); await press("工作");
    expect(app).toMatchObject({ viewMode: "search", searchQuery: "计划" });

    await act(async () => root.unmount());
    await mount();
    expect(search.isMobileInlineSearchActive).toBe(true);
    expect(search.liteSearchText).toBe("计划");
    expect(search.searchFilters).toMatchObject({ favorite: true, tagIds: ["t1"] });
    await type("计划二");
    expect(app.searchQuery).toBe("计划二");

    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(app).toMatchObject({ viewMode: "notebook", searchQuery: "" });
    expect(search.searchFilters).toEqual(EMPTY_SEARCH_FILTERS);
  });

  it("DCC-006: 换账号或空间后不沿用上一次的搜索和筛选", async () => {
    await mount();
    await act(async () => search.openMobileInlineSearch());
    await type("计划");
    await press("noteList.favorite");
    await act(async () => root.unmount());
    mocks.account = "server|b";
    await mount();
    expect(search.searchFilters).toEqual(EMPTY_SEARCH_FILTERS);
  });

  it("精简模式里从目录面板发起的搜索，输入框带着关键字并能继续输入", async () => {
    app = { viewMode: "search", searchQuery: "来自目录", selectedNotebookId: null };
    await mount(true);
    expect(search.liteSearchText).toBe("来自目录");
    await type("新的");
    expect(app.searchQuery).toBe("新的");
  });

  it("没有关键字也能只按条件筛选，清空筛选后恢复", async () => {
    await mount();
    await act(async () => search.openMobileInlineSearch());
    await press("mobileSearch.currentFolder");
    expect(app.viewMode).toBe("search");
    expect(search.searchFilters.currentFolder).toBe(true);
    await press("mobileSearch.clearFilters");
    expect(search.searchFilters).toEqual(EMPTY_SEARCH_FILTERS);
  });
});

describe("搜索结果筛选", () => {
  const notes = (...ids: string[]) => ids.map((id) => ({ id })) as NoteListItem[];
  const ids = (list: NoteListItem[]) => list.map((note) => note.id);

  it("目录、收藏、标签取交集，保持搜索结果原来的顺序", async () => {
    mocks.getNotes.mockImplementation(async (params: Record<string, string>) => params.isFavorite ? notes("a", "c", "d") : notes("d", "c", "b"));
    mocks.withTags.mockResolvedValue(notes("c", "d", "e"));
    const result = await narrowSearchResults(notes("d", "a", "b", "c"),
      { currentFolder: true, favorite: true, tagIds: ["t1", "t2"], resource: "all" }, { treeParentId: "node", notebookId: "book" });
    expect(ids(result)).toEqual(["d", "c"]);
    expect(mocks.getNotes).toHaveBeenCalledWith(expect.objectContaining({ treeParentId: "node" }));
  });

  it("DCC-009: 某个条件读取失败时报错，不展示没筛过的结果", async () => {
    mocks.getNotes.mockRejectedValue(new Error("offline"));
    await expect(narrowSearchResults(notes("secret"), { ...EMPTY_SEARCH_FILTERS, currentFolder: true }, { treeParentId: undefined, notebookId: "book" })).rejects.toThrow("offline");
  });

  it("只看脑图时不返回笔记，没有条件时原样返回", async () => {
    expect(await narrowSearchResults(notes("a"), { ...EMPTY_SEARCH_FILTERS, resource: "diagram" }, { treeParentId: undefined, notebookId: null })).toEqual([]);
    expect(ids(await narrowSearchResults(notes("a"), { ...EMPTY_SEARCH_FILTERS, resource: "note" }, { treeParentId: undefined, notebookId: null }))).toEqual(["a"]);
    expect(mocks.getNotes).not.toHaveBeenCalled();
  });
});
