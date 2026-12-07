import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { openSearchPanel, search, SearchQuery, setSearchQuery } from "@codemirror/search";
import {
  countSearchMatches,
  createMarkdownSearchPanel,
  markdownSearchPanelTheme,
} from "../markdownSearchPanel";

const views: EditorView[] = [];

afterEach(() => {
  while (views.length > 0) {
    const view = views.pop();
    view?.destroy();
  }
  document.body.innerHTML = "";
});

function mountEditor(doc: string, readOnly = false): EditorView {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc,
      extensions: [
        EditorState.readOnly.of(readOnly),
        EditorState.phrases.of({
          Find: "查找",
          Replace: "替换",
          next: "下一个",
          previous: "上一个",
          all: "全部",
          "match case": "区分大小写",
          regexp: "正则",
          "by word": "全词匹配",
          replace: "替换",
          "replace all": "全部替换",
          close: "关闭",
        }),
        search({ top: true, createPanel: createMarkdownSearchPanel }),
        markdownSearchPanelTheme,
      ],
    }),
  });
  views.push(view);
  return view;
}

describe("markdownSearchPanel", () => {
  it("counts matches accurately and identifies the active selection index", () => {
    const state = EditorState.create({
      doc: "Nowen note supports Nowen search and nowen replace.",
      selection: { anchor: 20, head: 25 },
    });

    const summary = countSearchMatches(state, new SearchQuery({ search: "nowen", caseSensitive: false }));
    expect(summary).toEqual({
      total: 3,
      active: 2,
      truncated: false,
      invalidRegexp: false,
    });

    const caseSummary = countSearchMatches(state, new SearchQuery({ search: "Nowen", caseSensitive: true }));
    expect(caseSummary.total).toBe(2);
    expect(caseSummary.active).toBe(2);

    const invalidSummary = countSearchMatches(state, new SearchQuery({ search: "[", regexp: true }));
    expect(invalidSummary.invalidRegexp).toBe(true);
  });

  it("renders floating search island, syncs external query, counts hits, and toggles replace drawer", () => {
    const view = mountEditor("第一段 任务\n第二段 任务\n第三段 完成");
    openSearchPanel(view);

    const panel = view.dom.querySelector<HTMLElement>(".nowen-md-search-island");
    expect(panel).not.toBeNull();

    const searchInput = panel!.querySelector<HTMLInputElement>("input[name=search]");
    const countBadge = panel!.querySelector<HTMLElement>(".nowen-md-search-count");
    const expandBtn = panel!.querySelector<HTMLButtonElement>(".nowen-md-search-expand");
    const replaceDrawer = panel!.querySelector<HTMLElement>(".nowen-md-search-replace-drawer");
    expect(searchInput?.getAttribute("main-field")).toBe("true");
    expect(replaceDrawer?.hidden).toBe(true);

    // 外部派发 setSearchQuery（如全局搜索跳转）应自动同步输入框和命中计数
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "任务" })) });
    expect(searchInput?.value).toBe("任务");
    expect(countBadge?.textContent).toBe("1/2");

    // 展开替换抽屉
    expandBtn?.click();
    expect(replaceDrawer?.hidden).toBe(false);
    expect(panel!.classList.contains("is-replace-open")).toBe(true);

    // 替换当前与全部替换
    const replaceInput = panel!.querySelector<HTMLInputElement>("input[name=replace]")!;
    replaceInput.value = "事项";
    replaceInput.dispatchEvent(new Event("input", { bubbles: true }));
    panel!.querySelector<HTMLButtonElement>("button[name=replaceAll]")!.click();
    expect(view.state.doc.toString()).toBe("第一段 事项\n第二段 事项\n第三段 完成");
    expect(countBadge?.textContent).toBe("0 命中");
  });

  it("hides replace controls when editor is read-only", () => {
    const view = mountEditor("只读内容", true);
    openSearchPanel(view);

    const expandBtn = view.dom.querySelector<HTMLButtonElement>(".nowen-md-search-expand");
    const replaceDrawer = view.dom.querySelector<HTMLElement>(".nowen-md-search-replace-drawer");
    expect(expandBtn?.hidden).toBe(true);
    expect(replaceDrawer?.hidden).toBe(true);
  });
});
