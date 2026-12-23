import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import type { Editor } from "@tiptap/react";
import type { Note } from "@/types";

vi.mock("@/lib/api", () => ({
  api: { aiPrompts: { list: async () => ({ items: [] }) }, attachments: { upload: vi.fn() } },
  getServerUrl: () => "", getCurrentWorkspace: () => null, resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: {} }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("../ResizableImageView", () => ({ createResizableImageNodeView: () => () => ({ dom: document.createElement("img") }) }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
import TiptapEditor from "../TiptapEditor";
import i18n from "@/i18n";

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const table = {
  type: "table",
  content: [1, 2, 3].map((r) => ({ type: "tableRow", content: [1, 2, 3].map((c) => ({ type: "tableCell", content: [paragraph(`${r}${c}`)] })) })),
};
const note = {
  id: "table-note", userId: "owner", notebookId: "book", workspaceId: null, title: "表格",
  content: JSON.stringify({ type: "doc", content: [paragraph("前文"), table, paragraph("后文")] }),
  contentText: "", contentFormat: "tiptap-json", version: 1, tags: [], isTrashed: 0,
} as unknown as Note;

describe("富文本表格控件", () => {
  let host: HTMLDivElement;
  let root: Root;
  let mobile = false;

  const wait = async (ms = 0) => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); }); };
  const flush = async () => { for (let i = 0; i < 4; i += 1) await wait(20); };
  const editor = () => (host.querySelector(".tiptap") as HTMLElement & { editor: Editor }).editor;
  const cells = () => [...host.querySelectorAll<HTMLElement>(".tiptap td, .tiptap th")];
  const bar = () => host.ownerDocument.querySelector("[data-table-floating-bar]");
  const labelled = (key: string, params?: Record<string, unknown>) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t(key, params)}"]`);
  const click = async (element: HTMLElement | null) => { expect(element).not.toBeNull(); await act(async () => element!.click()); await flush(); };
  const texts = () => [...host.querySelectorAll<HTMLTableRowElement>(".tiptap table tr")].map((row) => [...row.cells].map((item) => item.textContent));
  const caretIn = async (index: number) => {
    await act(async () => { editor().commands.setTextSelection(editor().view.posAtDOM(cells()[index], 0) + 1); });
    await flush();
  };
  const selectCells = async (from: number, to: number) => {
    await act(async () => {
      const { state, view } = editor();
      const start = state.doc.child(0).nodeSize + 1;
      const { map } = TableMap.get(state.doc.child(1));
      view.dispatch(state.tr.setSelection(CellSelection.create(state.doc, start + map[from], start + map[to])));
    });
    await flush();
  };
  const rightClick = async (element: HTMLElement) => {
    await act(async () => { element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 50, clientY: 50 })); });
    await flush();
  };
  async function render(props: Partial<React.ComponentProps<typeof TiptapEditor>> = {}) {
    await act(async () => root.render(<TiptapEditor note={note} onUpdate={() => {}} {...props} />));
    await flush();
    vi.spyOn(editor().view, "hasFocus").mockReturnValue(true);
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    mobile = false;
    for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: mobile && query.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
    // jsdom 没有布局：给表格一个可视尺寸，让轨道和悬浮栏能算出位置。
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const cell = this.closest("td, th") as HTMLTableCellElement | null;
      const row = this.closest("tr");
      if (cell && row) return new DOMRect(100 + cell.cellIndex * 100, 200 + row.rowIndex * 40, 100, 40);
      if (row) return new DOMRect(100, 200 + row.rowIndex * 40, 300, 40);
      if (this.matches("table, .tableWrapper")) {
        const target = this.querySelector("tr") ? this : null;
        const count = target?.querySelectorAll("tr").length ?? 0;
        return new DOMRect(100, 200, (target?.querySelector("tr")?.children.length ?? 0) * 100, count * 40);
      }
      return new DOMRect(0, 0, 0, 0);
    });
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
    await i18n.changeLanguage("zh-CN");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("光标在单元格里打字不弹悬浮栏；框选单元格才弹出", async () => {
    await render();
    await caretIn(4);
    await act(async () => { editor().commands.insertContent("输入"); });
    await flush();
    expect(texts()[1][1]).toContain("输入");
    expect(bar()).toBeNull();

    await selectCells(0, 4);
    expect(bar()).not.toBeNull();
    expect(bar()!.textContent).toContain(i18n.t("tiptap.tableMergeCells"));
    expect(bar()!.textContent).not.toContain(i18n.t("tiptap.tableSplitCell"));
    await caretIn(4);
    expect(bar()).toBeNull();
  });

  it("行列手柄选中整行整列，再次点击打开菜单", async () => {
    await render();
    await caretIn(0);
    await click(labelled("tiptap.tableSelectColumn", { index: 2 }));
    expect(cells().filter((item) => item.classList.contains("selectedCell")).map((item) => item.textContent)).toEqual(["12", "22", "32"]);
    expect(bar()).not.toBeNull();
    await click(labelled("tiptap.tableSelectColumn", { index: 2 }));
    expect(document.querySelector('[role="menu"]')?.textContent).toContain(i18n.t("tiptap.tableInsertColumnLeft"));
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await click(labelled("tiptap.tableSelectRow", { index: 3 }));
    expect(cells().filter((item) => item.classList.contains("selectedCell")).map((item) => item.textContent)).toEqual(["31", "32", "33"]);
    await click(labelled("tiptap.tableSelectAll"));
    expect(host.querySelectorAll(".selectedCell")).toHaveLength(9);
  });

  it("表外 + 在末尾追加，缝隙 + 在指定位置插入，均不受光标位置影响", async () => {
    await render();
    await caretIn(0);
    await click(labelled("tiptap.tableAppendRow"));
    expect(texts().map((row) => row[0])).toEqual(["11", "21", "31", ""]);
    await click(labelled("tiptap.tableAppendColumn"));
    expect(texts()[0]).toEqual(["11", "12", "13", ""]);
    await click(labelled("tiptap.tableInsertRowHere", { index: 2 }));
    expect(texts().map((row) => row[0])).toEqual(["11", "21", "", "31", ""]);
    await click(labelled("tiptap.tableInsertColumnHere", { index: 1 }));
    expect(texts()[0]).toEqual(["11", "", "12", "13", ""]);
  });

  it("“表格设置”入口在普通光标下打开悬浮栏，可设置背景色", async () => {
    await render();
    await caretIn(4);
    await click(labelled("tiptap.tableSettings"));
    expect(bar()).not.toBeNull();
    await click(labelled("tiptap.tableCellBackground"));
    await click(labelled("tiptap.tableBg.red"));
    expect(cells()[4].getAttribute("data-nowen-cell-bg")).toBe("red");
    expect(cells()[0].hasAttribute("data-nowen-cell-bg")).toBe(false);
  });

  it("右键菜单保留框选并作用于整个选区", async () => {
    await render();
    await selectCells(0, 4);
    await rightClick(cells()[0]);
    const menu = document.querySelector<HTMLElement>(`[role="menu"][aria-label="${i18n.t("tiptap.tableCellMenu")}"]`)!;
    expect(menu).not.toBeNull();
    expect(host.querySelectorAll(".selectedCell")).toHaveLength(4);
    await click([...menu.querySelectorAll("button")].find((item) => item.textContent === i18n.t("tiptap.tableClearCells")) ?? null);
    expect(texts()).toEqual([["", "", "13"], ["", "", "23"], ["31", "32", "33"]]);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("只读时没有轨道、悬浮栏和右键菜单", async () => {
    await render({ editable: false });
    await selectCells(0, 4);
    await rightClick(cells()[0]);
    expect(document.querySelector("[data-table-edge-layer]")).toBeNull();
    expect(bar()).toBeNull();
    expect(document.querySelector(`[role="menu"][aria-label="${i18n.t("tiptap.tableCellMenu")}"]`)).toBeNull();
  });

  it("移动端只显示底部工具栏，一级动作可直接加行加列", async () => {
    mobile = true;
    await render();
    await caretIn(0);
    const mobileBar = document.querySelector<HTMLElement>("[data-table-mobile-bar]")!;
    expect(mobileBar).not.toBeNull();
    expect(bar()).toBeNull();
    expect(document.querySelector("[data-table-edge-layer]")).toBeNull();
    const action = (key: string) => [...mobileBar.querySelectorAll("button")].find((item) => item.textContent === i18n.t(key)) ?? null;
    await click(action("tiptap.tableAddRowShort"));
    expect(texts().map((row) => row[0])).toEqual(["11", "", "21", "31"]);
    await click(action("tiptap.tableAddColumnShort"));
    expect(texts()[0]).toEqual(["11", "", "12", "13"]);
    expect(mobileBar.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
