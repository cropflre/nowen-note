import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Editor } from "@tiptap/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast }));
vi.mock("react-i18next", async (original) => ({
  ...await original<typeof import("react-i18next")>(), useTranslation: () => ({ t: (key: string) => key }),
}));

import { getTiptapExtensions } from "@/lib/contentFormat";
import RichTextContextMenu from "../RichTextContextMenu";

/** jsdom 没有剪贴板事件；这里只补编辑器用到的部分。 */
class Data {
  readonly values = new Map<string, string>();
  readonly files: File[] = [];
  readonly items = { add: (file: File) => { this.files.push(file); } };
  get types() { return [...this.values.keys()]; }
  getData(type: string) { return this.values.get(type) ?? ""; }
  setData(type: string, value: string) { this.values.set(type, value); }
  clearData() { this.values.clear(); }
}
class PasteEvent extends Event {
  readonly clipboardData: Data;
  constructor(type: string, init: EventInit & { clipboardData?: Data } = {}) { super(type, init); this.clipboardData = init.clipboardData ?? new Data(); }
}

const table = { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "单元格" }] }] }] }] };
let editor: Editor;
let root: Root;
let clipboard: Data;
const onCopySelection = vi.fn(async () => {});

async function choose(key: string) {
  await act(async () => root.render(<RichTextContextMenu editor={editor} editable isGuest={false} isTrashed={false} aiAvailable={false}
    state={{ open: true, top: 0, left: 0, blockPos: 1 }} onClose={() => {}} onCopySelection={onCopySelection} onSelectAll={() => {}}
    onOpenLinkEditor={() => {}} onInsertImage={() => {}} onInsertTextBox={() => {}} />));
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent!.includes(key))!;
  await act(async () => item.click());
}
const browser = (read: Partial<Clipboard> | undefined) => vi.stubGlobal("navigator", { platform: "Win32", userAgent: "Chrome", clipboard: read });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("DataTransfer", Data);
  vi.stubGlobal("ClipboardEvent", PasteEvent);
  Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  for (const mock of [toast.success, toast.error, toast.info, onCopySelection]) mock.mockClear();
  clipboard = new Data();
  editor = new Editor({ element: document.body.appendChild(document.createElement("div")), extensions: getTiptapExtensions(), content: { type: "doc", content: [table, { type: "paragraph" }] } });
  document.execCommand = vi.fn((command: string) => { editor.view.dom.dispatchEvent(new PasteEvent(command, { clipboardData: clipboard, cancelable: true }) as Event); return true; });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => { act(() => root.unmount()); editor.destroy(); document.body.innerHTML = ""; vi.unstubAllGlobals(); Reflect.deleteProperty(document, "execCommand"); Reflect.deleteProperty(Range.prototype, "getClientRects"); Reflect.deleteProperty(Range.prototype, "getBoundingClientRect"); });

describe("富文本右键菜单的剪切、复制、粘贴与快捷键效果相同", () => {
  it("粘贴纯文本时保留换行和尖括号里的字", async () => {
    editor.commands.setContent("<p></p>");
    browser({ readText: async () => "第一行\n第二行 a <b && c> d" });
    await choose("common.paste");
    expect(editor.getText({ blockSeparator: "\n" })).toBe("第一行\n第二行 a <b && c> d");
  });

  it("粘贴带格式的内容和截图时交给编辑器的粘贴处理", async () => {
    editor.commands.setContent("<p></p>");
    const pasted = vi.fn();
    editor.view.dom.addEventListener("paste", (event) => { const data = (event as unknown as PasteEvent).clipboardData; pasted(data.getData("text/html"), data.files.map((file) => [file.name, file.type])); });
    const item = (type: string, value: string) => ({ types: [type], getType: async () => Object.assign(new Blob([value], { type }), { text: async () => value }) }) as unknown as ClipboardItem;
    browser({ read: async () => [item("text/html", "<h2>标题</h2>"), item("image/png", "png")] });
    await choose("common.paste");
    expect(pasted).toHaveBeenCalledWith("<h2>标题</h2>", [["image.png", "image/png"]]);
    expect(editor.getHTML()).toContain("标题</h2>");
  });

  it("读不到剪贴板时提示改用快捷键，而不是没有反应", async () => {
    browser(undefined);
    await choose("common.paste");
    expect(toast.info).toHaveBeenCalledWith("editorExperience.pasteShortcutHint");
  });

  it("剪切表格时连同结构一起放进剪贴板", async () => {
    editor.commands.selectAll();
    await choose("common.cut");
    expect(clipboard.getData("text/html")).toContain("<table");
    expect(editor.getText()).not.toContain("单元格");
  });

  it("没能放进剪贴板时不删除选中的内容", async () => {
    editor.commands.selectAll();
    vi.mocked(document.execCommand).mockReturnValue(false);
    await choose("common.cut");
    expect(editor.getText()).toContain("单元格");
    expect(toast.info).toHaveBeenCalledWith("tiptap.copySelectionFail");
  });

  it("复制保留格式，浏览器不允许时退回纯文字", async () => {
    editor.commands.selectAll();
    await choose("common.copy");
    expect(clipboard.getData("text/html")).toContain("<table");
    expect(onCopySelection).not.toHaveBeenCalled();
    vi.mocked(document.execCommand).mockReturnValue(false);
    await choose("common.copy");
    expect(onCopySelection).toHaveBeenCalledOnce();
  });
});
