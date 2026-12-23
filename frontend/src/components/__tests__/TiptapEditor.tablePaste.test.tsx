import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Editor, JSONContent } from "@tiptap/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { CellSelection } from "@tiptap/pm/tables";
import type { Note } from "@/types";

const mocks = vi.hoisted(() => ({ extract: vi.fn(), editor: null as Editor | null }));
vi.mock("@tiptap/react", async () => {
  const actual = await vi.importActual<typeof import("@tiptap/react")>("@tiptap/react");
  return { ...actual, useEditor: (...args: Parameters<typeof actual.useEditor>) => {
    const editor = actual.useEditor(...args);
    mocks.editor = editor;
    return editor;
  } };
});
vi.mock("@/lib/api", () => ({ api: { attachments: { upload: async () => ({ id: "photo", url: "/api/attachments/photo" }) } }, getServerUrl: () => "", getCurrentWorkspace: () => null, resolveAttachmentUrl: (url: string) => url }));
vi.mock("@/lib/rtfImageWorkerClient", () => ({ extractRtfImagesAsync: mocks.extract }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { remoteImagePasteMode: "keep-remote" } }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("../ResizableImageView", () => ({ createResizableImageNodeView: () => () => ({ dom: document.createElement("img") }) }));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
import TiptapEditor from "../TiptapEditor";
import i18n from "@/i18n";

/** 表格写成二维数组，其余块取文字；格子里不止一段时写成块列表。 */
type Block = string | Block[][];
type Clipboard = Partial<Record<"text/html" | "text/plain" | "text/rtf", string>>;

const note = {
  id: "paste-note", userId: "owner", notebookId: "book", workspaceId: null,
  title: "Paste", content: '{"type":"doc","content":[{"type":"paragraph"}]}',
  contentText: "", contentFormat: "tiptap-json", version: 1, tags: [],
} as unknown as Note;
const paragraph = (text = ""): JSONContent => ({ type: "paragraph", ...(text && { content: [{ type: "text", text }] }) });
const table = (rows: string[][]): JSONContent => ({ type: "table", content: rows.map((row) => ({ type: "tableRow", content: row.map((text) => ({ type: "tableCell", content: [paragraph(text)] })) })) });

const GRID = [["一", "二"], ["三", "四"]];
const GRID_HTML = "<table><tr><td>一</td><td>二</td></tr><tr><td>三</td><td>四</td></tr></table>";
const EXCEL: Clipboard = {
  "text/html": `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta name=Generator content="Microsoft Excel 15"></head><body><!--StartFragment-->${GRID_HTML}<!--EndFragment--></body></html>`,
  "text/plain": "一\t二\n三\t四",
};
const EXCEL_CELL: Clipboard = { "text/html": "<html><body><!--StartFragment--><table><tr><td>苹果</td></tr></table><!--EndFragment--></body></html>", "text/plain": "苹果" };

describe("粘贴表格", () => {
  let host: HTMLDivElement;
  let root: Root;
  const editor = () => mocks.editor!;

  function blocks(parent: ProseMirrorNode = editor().state.doc): Block[] {
    return parent.content.content.map((node) => node.type.name !== "table"
      ? node.textBetween(0, node.content.size, "\n")
      : node.content.content.map((row) => row.content.content.map((cell) => {
        const inside = blocks(cell);
        return inside.length === 1 && typeof inside[0] === "string" ? inside[0] : inside;
      }) as Block[]));
  }
  function startOf(text: string): number {
    let start = -1;
    editor().state.doc.descendants((node, pos) => {
      if (start < 0 && node.isTextblock && node.textContent === text) start = pos + 1;
    });
    return start;
  }
  /** 载入内容，把光标放到某段文字的第 from 个字后面，或选中 from～to。 */
  function open(content: JSONContent[], text: string, from: number, to = from) {
    editor().commands.setContent({ type: "doc", content });
    editor().commands.setTextSelection({ from: startOf(text) + from, to: startOf(text) + to });
    vi.setSystemTime(Date.now() + 5_000); // 与载入内容分成两步撤销
  }
  async function paste(data: Clipboard) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { items: [], files: [], getData: (type: keyof Clipboard) => data[type] || "" } });
    await act(async () => { editor().view.dom.dispatchEvent(event); });
  }
  /** 在编辑器里选中整张表再复制，得到真实的内部剪贴板内容。 */
  function copiedInsideNowen(): Clipboard {
    editor().commands.setContent({ type: "doc", content: [table(GRID), paragraph("后面")] });
    const { state, view } = editor();
    const { dom, text } = view.serializeForClipboard(CellSelection.create(state.doc, startOf("一") - 2, startOf("四") - 2).content());
    return { "text/html": dom.innerHTML, "text/plain": text };
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.useFakeTimers();
    for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    await i18n.changeLanguage("zh-CN");
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => root.render(<TiptapEditor note={note} onUpdate={() => {}} isGuest />));
  });
  afterEach(async () => {
    await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  describe.each([["从 Excel 复制", () => EXCEL], ["在 Nowen 里复制", copiedInsideNowen]])("%s", (_source, clipboard) => {
    it.each<[string, number, number, Block[]]>([
      ["段首", 0, 0, [GRID, "甲乙丙丁", "尾段"]],
      ["段中", 2, 2, ["甲乙", GRID, "丙丁", "尾段"]],
      ["段尾", 4, 4, ["甲乙丙丁", GRID, "尾段"]],
      ["选中几个字", 1, 3, ["甲", GRID, "丁", "尾段"]],
    ])("光标在%s：表格整块插入，后面的文字留在表格外，撤销一次恢复", async (_place, from, to, expected) => {
      const data = clipboard();
      open([paragraph("甲乙丙丁"), paragraph("尾段")], "甲乙丙丁", from, to);
      await paste(data);
      expect(blocks()).toEqual(expected);
      act(() => { editor().commands.undo(); });
      expect(blocks()).toEqual(["甲乙丙丁", "尾段"]);
    });

    it("光标在单元格里：从这一格起按格填入，其余格子不动，撤销一次恢复", async () => {
      const data = clipboard();
      const before = [["甲乙丙丁", "右", "外"], ["下", "角", "外二"]];
      open([table(before), paragraph("尾段")], "甲乙丙丁", 2);
      await paste(data);
      expect(blocks()).toEqual([[["一", "二", "外"], ["三", "四", "外二"]], "尾段"]);
      act(() => { editor().commands.undo(); });
      expect(blocks()).toEqual([before, "尾段"]);
    });
  });

  it("填到表格边缘时自动加行加列", async () => {
    open([table([["左", "右"], ["下", "角"]]), paragraph("尾段")], "角", 1);
    await paste(EXCEL);
    expect(blocks()).toEqual([[["左", "右", ""], ["下", "一", "二"], ["", "三", "四"]], "尾段"]);
  });

  it("先选中几格再粘贴更大的表格：从左上角开始填，放不下的格子不会丢", async () => {
    open([table([["左", "右"], ["下", "角"]]), paragraph("尾段")], "左", 0);
    const { state, view } = editor();
    act(() => view.dispatch(state.tr.setSelection(CellSelection.create(state.doc, startOf("右") - 2, startOf("左") - 2))));
    await paste(EXCEL);
    expect(blocks()).toEqual([GRID, "尾段"]);
  });

  it("右下角是跨行合并的格子、没法按格填入时，整张表格放进当前格，不退化成纯文本", async () => {
    open([table([["甲乙丙丁", "右"]]), paragraph("尾段")], "甲乙丙丁", 2);
    await paste({ "text/html": '<table><tr><td>一</td><td rowspan="2">高</td></tr><tr><td>三</td></tr></table>', "text/plain": "一\t高\n三" });
    expect(blocks()).toEqual([[[["甲乙", [["一", "高"], ["三"]], "丙丁"], "右"]], "尾段"]);
  });

  it.each<[string, string, Block[]]>([
    ["段落＋表格", `<p>前文</p>${GRID_HTML}`, ["甲乙前文", GRID, "丙丁"]],
    ["表格＋段落", `${GRID_HTML}<p>后文</p>`, ["甲乙", GRID, "后文丙丁"]],
  ])("%s一起粘贴", async (_name, html, expected) => {
    open([paragraph("甲乙丙丁")], "甲乙丙丁", 2);
    await paste({ "text/html": html, "text/plain": "文字" });
    expect(blocks()).toEqual(expected);
  });

  it("只复制一格时仍然粘贴里面的文字，不变成单格表格", async () => {
    open([paragraph("甲乙丙丁")], "甲乙丙丁", 2);
    await paste(EXCEL_CELL);
    expect(blocks()).toEqual(["甲乙苹果丙丁"]);
    open([table([["甲乙丙丁", "右"]]), paragraph("尾段")], "甲乙丙丁", 2);
    await paste(EXCEL_CELL);
    expect(blocks()).toEqual([[["甲乙苹果丙丁", "右"]], "尾段"]);
    await paste({ "text/html": "<table><tr><td><p>上段</p><p>下段</p></td></tr></table>", "text/plain": "上段\n下段" });
    expect(blocks()).toEqual([[[["甲乙苹果上段", "下段丙丁"], "右"]], "尾段"]);
  });

  it("把 Markdown 表格转成富文本时，后面的文字留在表格外", async () => {
    open([paragraph("甲乙丙丁"), paragraph("尾段")], "甲乙丙丁", 2);
    await paste({ "text/plain": "| 一 | 二 |\n| --- | --- |\n| 三 | 四 |" });
    const convert = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === i18n.t("tiptap.markdownConvertNow"));
    await act(async () => convert!.click());
    expect(blocks()).toEqual(["甲乙", GRID, "丙丁", "尾段"]);
  });

  it("把选中的 Markdown 表格强制转成富文本时，没选中的文字留在表格外", async () => {
    await act(async () => root.render(<TiptapEditor note={note} onUpdate={() => {}} />));
    const [head, rule, row] = ["| 一 | 二 |", "| --- | --- |", "| 三 | 四 |"];
    const convert = async (last: string) => {
      editor().commands.setContent({ type: "doc", content: [head, rule, last, "尾段"].map(paragraph) });
      editor().commands.setTextSelection({ from: startOf(head), to: startOf(last) + row.length });
      await act(async () => host.querySelector<HTMLElement>(`button[title="${i18n.t("tiptap.markdownForceConvert")}"]`)!.click());
      return blocks();
    };
    expect(await convert(`${row}丙丁`)).toEqual([GRID, "丙丁", "尾段"]);
    expect(await convert(row)).toEqual([GRID, "尾段"]);
  });

  it("Word 内容带图片、以表格结尾时，后面的文字留在表格外", async () => {
    mocks.extract.mockResolvedValue(["data:image/jpeg;base64,AAAA"]);
    open([paragraph("甲乙丙丁"), paragraph("尾段")], "甲乙丙丁", 2);
    await paste({ "text/html": `<p class="MsoNormal">前文<img src="file:///photo.jpg"></p>${GRID_HTML}`, "text/plain": "前文", "text/rtf": "{\\rtf1{\\pict\\jpegblip 00}}" });
    expect(blocks()).toEqual(["甲乙前文", GRID, "丙丁", "尾段"]);
  });

  it.each<[string, string, Block[]]>([
    ["半句话", "<span>半句</span>", ["甲乙半句丙丁"]],
    ["两段", "<p>第一段</p><p>第二段</p>", ["甲乙第一段", "第二段丙丁"]],
    ["标题和段落", "<h1>标题</h1><p>说明</p>", ["甲乙标题", "说明丙丁"]],
    ["列表", "<ul><li>项一</li><li>项二</li></ul>", ["甲乙项一", "项二丙丁"]],
  ])("普通内容照旧接在原来的文字里：%s", async (_name, html, expected) => {
    open([paragraph("甲乙丙丁"), paragraph("尾段")], "甲乙丙丁", 2);
    await paste({ "text/html": html, "text/plain": "文字" });
    expect(blocks()).toEqual([...expected, "尾段"]);
  });
});
