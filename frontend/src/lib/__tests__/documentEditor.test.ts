import { openSearchPanel } from "@codemirror/search";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { EditorView } from "@codemirror/view";
import { mountDocument, type DocumentBridge } from "../documentEditor";

beforeAll(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
let view: EditorView;
afterEach(() => {
  view.destroy();
  document.body.replaceChildren();
});

function button(id: string) {
  return document.querySelector<HTMLButtonElement>("#" + id)!;
}

async function open(name = "test.md", content = "# 开头\r\n\r\n**正文**", locale = "zh-CN") {
  const bridge = {
    read: async () => ({ name, content, encoding: "utf-8", hadBom: false, locale }),
    dirty: vi.fn(),
    save: vi.fn<[string], ReturnType<DocumentBridge["save"]>>().mockResolvedValue("saved"),
    copy: vi.fn<[string], ReturnType<DocumentBridge["copy"]>>().mockResolvedValue(true),
    importNote: vi.fn<[string], ReturnType<DocumentBridge["importNote"]>>().mockResolvedValue("imported"),
    onChanged: vi.fn(),
    onLanguage: vi.fn(),
  };
  view = await mountDocument(bridge);
  return bridge;
}

it("DCC-002: 文件打开和保存不创建笔记，主动导入取当前内容且不清除未保存状态", async () => {
  const bridge = await open();
  expect(view.dom.querySelector(".cm-lp-h1")).toBeTruthy();
  expect(button("mode").getAttribute("aria-pressed")).toBe("true");
  expect(bridge.importNote).not.toHaveBeenCalled();
  expect(bridge.save).not.toHaveBeenCalled();
  view.dispatch({ changes: { from: view.state.doc.length, insert: "\n修改" } });
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(bridge.save).toHaveBeenCalledWith("# 开头\r\n\r\n**正文**\r\n修改");
  expect(bridge.dirty).toHaveBeenLastCalledWith(false);
  expect(bridge.importNote).not.toHaveBeenCalled();
  view.dispatch({ changes: { from: 0, insert: "草稿" } });
  button("import").click();
  button("import").click();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(bridge.importNote).toHaveBeenCalledTimes(1);
  expect(bridge.importNote).toHaveBeenCalledWith(view.state.doc.toString());
  expect(bridge.dirty).toHaveBeenLastCalledWith(true);
  expect(bridge.save).toHaveBeenCalledTimes(1);
});

it("DCC-004: 外部冲突和另存副本不丢本地输入，也不冒充写回成功", async () => {
  const bridge = await open("note.txt", "# 纯文本\r\n中间\n最后");
  expect(button("mode").hidden).toBe(true);
  expect(view.dom.querySelector(".cm-lp-h1")).toBeNull();
  bridge.save.mockResolvedValue("conflict");
  view.dispatch({ changes: { from: 0, insert: "新增\n" } });
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(document.querySelector("aside")!.hidden).toBe(false);
  expect(view.state.doc.toString()).toBe("新增\n# 纯文本\n中间\n最后");
  button("copy").click();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(bridge.copy).toHaveBeenCalledWith("新增\r\n# 纯文本\r\n中间\n最后");
  expect(bridge.dirty).toHaveBeenLastCalledWith(true);
  expect(button("save").disabled).toBe(false);
});

it("DCC-002: 确认保存时不覆盖保存途中继续输入的修改", async () => {
  const bridge = await open("test.markdown", "");
  view.dispatch({ changes: { from: 0, insert: "第一版" } });
  button("save").click();
  view.dispatch({ changes: { from: 0, insert: "第二版" } });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(bridge.save).toHaveBeenCalledWith("第一版");
  expect(button("save").disabled).toBe(false);
  expect(bridge.dirty).toHaveBeenLastCalledWith(true);
  expect(document.body.textContent).not.toContain("已保存到原文件");
});

it.each([
  ["zh-CN", "本地文件", "实时预览", "保存", "查找"],
  ["zh-TW", "本機檔案", "即時預覽", "儲存", "尋找"],
  ["en", "Local file", "Live preview", "Save", "Find"],
  ["ja", "ローカルファイル", "ライブプレビュー", "保存", "検索"],
  ["ko", "로컬 파일", "실시간 미리보기", "저장", "찾기"],
])("独立窗口跟随 %s，正文语言不影响界面", async (locale, local, live, save, find) => {
  await open("示例.md", "# 中文", locale);
  expect(document.documentElement.lang).toBe(locale);
  expect(document.querySelector("#state")!.textContent).toBe(local);
  expect(button("mode").textContent).toBe(live);
  expect(button("save").textContent).toBe(save);
  openSearchPanel(view);
  expect(document.querySelector('input[name="search"]')?.getAttribute("placeholder")).toBe(find);
});

it("主应用切换语言后保留未保存输入、选区、源码模式和冲突提示", async () => {
  const bridge = await open("test.md", "原文", "en");
  button("mode").click();
  view.dispatch({ changes: { from: 0, insert: "草稿" }, selection: { anchor: 2 } });
  bridge.save.mockResolvedValue("conflict");
  button("save").click();
  await new Promise(resolve => setTimeout(resolve, 0));
  await bridge.onLanguage.mock.calls[0][0]("zh-TW");
  expect(view.state.doc.toString()).toBe("草稿原文");
  expect(view.state.selection.main.head).toBe(2);
  expect(button("mode").getAttribute("aria-pressed")).toBe("false");
  expect(button("import").textContent).toBe("匯入弄文筆記");
  expect(document.querySelector("#state")!.textContent).toBe("未儲存");
  expect(document.querySelector("aside")!.hidden).toBe(false);
  expect(document.querySelector('[role="status"]')!.textContent).toBe("未覆寫原始檔案");
  expect(bridge.dirty.mock.calls).toEqual([[true]]);
});
