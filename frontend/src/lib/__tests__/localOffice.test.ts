import JSZip from "jszip";
import { afterEach, expect, it, vi } from "vitest";
import { openOffice } from "../localOffice";
import { mountBinaryDocument, type BinaryBridge } from "../binaryDocument";
import { workbookFixture } from "./xlsxFixture";

async function sampleWord() {
  const zip = new JSZip();
  zip.file("word/document.xml", '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>正文</w:t></w:r></w:p></w:body></w:document>');
  zip.file("word/media/image.png", "unchanged");
  return zip.generateAsync({ type: "arraybuffer" });
}

function input(node: Element, text: string) {
  node.textContent = text;
  node.dispatchEvent(new Event("input", { bubbles: true }));
}

afterEach(() => {
  document.body.replaceChildren();
  document.body.className = "";
  document.onkeydown = document.onfullscreenchange = null;
  vi.useRealTimers();
});

it("DCC-002: 未编辑使用打开时的快照，另存和导入同一版本时字节一致", async () => {
  const source = await sampleWord();
  const word = await openOffice("docx", source, vi.fn());
  expect(await word.exportCopy()).toBeNull();
  input(word.pages[0].render().querySelector("span")!, " <新 & 内容> ");
  vi.useFakeTimers({ toFake: ["Date"] });
  const first = await word.exportCopy();
  vi.setSystemTime(Date.now() + 30000);
  const second = await word.exportCopy();
  expect(new Uint8Array(second!)).toEqual(new Uint8Array(first!));
  const copy = await JSZip.loadAsync(first!);
  expect(await copy.file("word/media/image.png")!.async("string")).toBe("unchanged");
  const reopened = await openOffice("docx", first!, vi.fn());
  expect(reopened.pages[0].render().textContent).toContain(" <新 & 内容> ");
});

it("DCC-004: 另存期间继续修改、原件冲突或切换语言均保留未保存版本", async () => {
  const file = { kind: "docx" as const, name: "a.docx", bytes: await sampleWord(), locale: "en" };
  let finish!: (saved: boolean) => void;
  const pending = new Promise<boolean>(resolve => { finish = resolve; });
  const bridge = {
    read: async () => file, openWith: vi.fn(), onLanguage: vi.fn(), onChanged: vi.fn(), dirty: vi.fn(),
    copy: vi.fn(() => pending), importNote: vi.fn().mockResolvedValue("imported"),
  } satisfies BinaryBridge;
  await mountBinaryDocument(bridge, file);
  const click = (id: string) => document.getElementById(id)!.click();
  expect(bridge.importNote).not.toHaveBeenCalled();
  click("edit");
  const run = document.querySelector(".office-text")!;
  input(run, "一");
  click("save");
  await vi.waitFor(() => expect(bridge.copy).toHaveBeenCalledOnce());
  input(run, "二");
  bridge.onChanged.mock.calls[0][0](true);
  finish(true);
  await bridge.onLanguage.mock.calls[0][0]("zh-CN");
  expect(document.querySelector("aside")!.hidden).toBe(false);
  expect(document.querySelector("#state")!.textContent).toBe("未保存");
  expect(run.textContent).toBe("二");
  click("import");
  await vi.waitFor(() => expect(bridge.importNote).toHaveBeenCalledOnce());
  const reopened = await openOffice("docx", bridge.importNote.mock.calls[0][0], vi.fn());
  expect(reopened.pages[0].render().textContent).toContain("二");
  expect(bridge.dirty).not.toHaveBeenCalledWith(false);
});

it("多工作表的编辑保留公式、共享字符串和未编辑的工作表", async () => {
  const xml = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>A2+1</f><v>8</v></c></row></sheetData></worksheet>';
  const data = await workbookFixture([{ name: "甲", xml }, { name: "乙", xml }], {
    "xl/sharedStrings.xml": "<sst><si><t>原始</t></si></sst>",
  });
  const book = await openOffice("xlsx", data, vi.fn());
  expect(book.pages.map(p => p.sheet)).toEqual(["甲", "乙"]);
  const table = book.pages[0].render();
  expect(table.querySelector('[aria-label="B1"]')!.classList.contains("office-text")).toBe(false);
  input(table.querySelector('[aria-label="A1"]')!, "=1+1");
  input(table.querySelector('[aria-label="A2"]')!, "123");
  const copy = (await book.exportCopy())!;
  const reopened = await openOffice("xlsx", copy, vi.fn());
  const reopenedTable = reopened.pages[0].render();
  expect(reopenedTable.textContent).toContain("=1+18");
  expect(reopenedTable.querySelector('[aria-label="B1"]')?.getAttribute("title")).toBe("=A2+1");
  expect(reopened.pages[1].render().textContent).toContain("原始");
  const zip = await JSZip.loadAsync(copy);
  const out = await zip.file("xl/worksheets/custom0.xml")!.async("string");
  expect(out).toContain('<f>A2+1</f><v>8</v>');
  expect(out).toContain('<v>123</v>');
  expect(out).not.toContain("<f>1+1");
});

it("幻灯片按关系顺序播放，编辑保留其他页面，拒绝空白或损坏的包", async () => {
  const zip = new JSZip();
  zip.file("ppt/presentation.xml", '<presentation xmlns:r="urn:test/relationships"><sldId r:id="b"/><sldId r:id="a"/></presentation>');
  zip.file("ppt/_rels/presentation.xml.rels", '<Relationships><Relationship Id="a" Target="slides/1.xml"/><Relationship Id="b" Target="slides/2.xml"/></Relationships>');
  for (const n of [1, 2]) zip.file("ppt/slides/" + n + ".xml", "<sld><spTree><sp><p><r><t>" + n + "</t></r></p></sp></spTree></sld>");
  const deck = await openOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }), vi.fn());
  expect(deck.pages.map(p => p.render().textContent)).toEqual(["2", "1"]);
  input(deck.pages[0].render().querySelector("span")!, "标题");
  const next = await openOffice("pptx", (await deck.exportCopy())!, vi.fn());
  expect(next.pages.map(p => p.render().textContent)).toEqual(["标题", "1"]);
  zip.file("ppt/presentation.xml", "<!DOCTYPE test><test/>");
  await expect(openOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }), vi.fn())).rejects.toThrow("DOCTYPE");
  await expect(openOffice("pptx", await sampleWord(), vi.fn())).rejects.toThrow("MISSING");
});

const pdf = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ ...pdf, GlobalWorkerOptions: {} }));
vi.mock("pdfjs-dist/legacy/build/pdf.worker.mjs?url", () => ({ default: "./pdf.worker.mjs" }));

it("离线 PDF 只读，翻页、缩放后仍使用主进程原始快照另存", async () => {
  const file = { kind: "pdf" as const, name: "a.pdf", bytes: new Uint8Array([1, 2, 3]).buffer, locale: "ja" };
  const bridge = {
    read: async () => file, openWith: vi.fn(), onLanguage: vi.fn(), onChanged: vi.fn(), dirty: vi.fn(),
    copy: vi.fn().mockResolvedValue(true), importNote: vi.fn(),
  } satisfies BinaryBridge;
  const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  const getPage = vi.fn().mockResolvedValue({
    getViewport: ({ scale }: {scale: number}) => ({ width: 600 * scale, height: 800 * scale }), render,
  });
  pdf.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: 2, getPage }) });
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
  try {
    await mountBinaryDocument(bridge, file);
    expect(pdf.getDocument).toHaveBeenCalledWith(expect.objectContaining({
      data: new Uint8Array(file.bytes), isEvalSupported: false,
    }));
    expect(document.querySelector("#edit")!.hasAttribute("hidden")).toBe(true);
    document.getElementById("next")!.click();
    expect(getPage).toHaveBeenLastCalledWith(2);
    document.getElementById("plus")!.click();
    expect(document.getElementById("zoom")!.textContent).toBe("125%");
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    expect(bridge.copy).toHaveBeenCalledWith(null);
    expect(bridge.importNote).not.toHaveBeenCalled();
  } finally {
    canvas.mockRestore();
  }
});
