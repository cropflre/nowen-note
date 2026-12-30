import type { JSONContent } from "@tiptap/core";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { saveAs } = vi.hoisted(() => ({ saveAs: vi.fn() }));
vi.mock("file-saver", () => ({ saveAs }));

import { api } from "@/lib/api";
import {
  buildPrintableHtml,
  buildStandaloneNoteHtml,
  exportSingleNote,
  exportSingleNoteAsHtml,
} from "@/lib/exportServiceCore";
import { prepareHtmlNoteImport } from "@/lib/htmlNoteFormat";
import { convertNoteContent } from "@/lib/noteFormatConversion";
import { exportNoteAsDocx } from "@/lib/wordNoteService";

const ATTACHMENT_ID = "11fe46d6-1a50-4a3b-b251-8486a1e7e9ea";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DATA_URI = `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`;

/** 导入进来的完整网页：声明了 GBK，带样式表、脚本、内联事件与 javascript: 链接。 */
function page(withImage = true): string {
  return [
    "<!DOCTYPE html><html><head>",
    "<meta http-equiv=\"Content-Type\" content=\"text/html; charset=gbk\">",
    "<title>原网页标题</title>",
    "<style>.card{color:#c00}</style>",
    "<script>alert('head')</script>",
    "</head><body>",
    "<div class=\"card\" onclick=\"steal()\">网页正文</div>",
    withImage ? `<img src="/api/attachments/${ATTACHMENT_ID}" alt="配图">` : "",
    "<table><tr><th>项目</th><th>状态</th></tr><tr><td>导出</td><td>完成</td></tr></table>",
    "<a href=\"javascript:alert(1)\">危险链接</a>",
    "</body></html>",
  ].join("");
}

function htmlNote(content = page()) {
  return {
    id: "note-html",
    title: "导入的网页",
    content,
    contentText: "网页正文 项目 状态 导出 完成 危险链接",
    contentFormat: "html",
    createdAt: "2026-12-04 10:00:00",
    updatedAt: "2026-12-04 10:00:00",
  };
}

const text = (value: string): JSONContent => ({ type: "text", text: value });
const richDoc: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [text("周报")] },
    { type: "paragraph", content: [{ type: "text", text: "完成", marks: [{ type: "bold" }] }, text(" HTML 导出")] },
    { type: "paragraph", content: [{ type: "image", attrs: { src: `/api/attachments/${ATTACHMENT_ID}`, alt: "截图" } }] },
    {
      type: "taskList",
      content: [{ type: "taskItem", attrs: { checked: true }, content: [{ type: "paragraph", content: [text("写测试")] }] }],
    },
  ],
};

function richNote() {
  return {
    id: "note-rich",
    title: "周报 <草稿>",
    content: JSON.stringify(richDoc),
    contentText: "周报 完成 HTML 导出 写测试",
    contentFormat: "tiptap-json",
  };
}

function readBlob(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error || new Error("failed to read Blob"));
    reader.readAsArrayBuffer(blob);
  });
}

async function readBlobText(blob: Blob): Promise<string> {
  return new TextDecoder("utf-8").decode(await readBlob(blob));
}

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

beforeEach(() => {
  saveAs.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(PNG, { status: 200, headers: { "Content-Type": "image/png" } })));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("HTML note export", () => {
  it("does not include the encoded interactive original in a static HTML export", async () => {
    const imported = prepareHtmlNoteImport(new TextEncoder().encode(page(false)), "source.html");
    expect(imported.content).toContain("nowen-interactive-v1");
    const { html } = await buildStandaloneNoteHtml(htmlNote(imported.content));
    expect(html).toContain("网页正文");
    expect(html).not.toMatch(/nowen-interactive|<script|onclick/);
  });

  it("exports an html note as a standalone UTF-8 page that keeps its styles, inlines attachment images and strips scripts", async () => {
    vi.spyOn(api, "getNote").mockResolvedValue(htmlNote() as Awaited<ReturnType<typeof api.getNote>>);

    await expect(exportSingleNoteAsHtml("note-html")).resolves.toBe(true);

    expect(saveAs).toHaveBeenCalledTimes(1);
    const [blob, filename] = saveAs.mock.calls[0] as [Blob, string];
    expect(filename).toBe("导入的网页.html");
    expect(blob.type).toBe("text/html;charset=utf-8");
    const html = await readBlobText(blob);
    const doc = parse(html);
    expect(html.startsWith("<!DOCTYPE html>\n<html>")).toBe(true);
    expect(doc.querySelector("style")?.textContent).toBe(".card{color:#c00}");
    expect(doc.querySelector(".card")?.textContent).toBe("网页正文");
    expect(doc.querySelectorAll("td")).toHaveLength(2);
    expect(doc.querySelector("img")?.getAttribute("src")).toBe(PNG_DATA_URI);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes(`/api/attachments/${ATTACHMENT_ID}`))).toBe(true);
    expect(doc.querySelectorAll("script")).toHaveLength(0);
    expect(html).not.toMatch(/onclick|javascript:|alert\(/i);
    // 文件按 UTF-8 写出：原网页的 GBK 声明换成唯一一条放在 head 最前面的 UTF-8 声明，否则浏览器会按 GBK 解码而乱码。
    const charsetDeclarations = Array.from(doc.querySelectorAll("meta"))
      .filter((meta) => meta.hasAttribute("charset") || meta.hasAttribute("http-equiv"))
      .map((meta) => meta.outerHTML);
    expect(charsetDeclarations).toEqual(["<meta charset=\"utf-8\">"]);
    expect(doc.head.firstElementChild?.getAttribute("charset")).toBe("utf-8");
    expect(doc.title).toBe("导入的网页");
  });

  it("wraps rich-text notes in the same document shell as convert-to-HTML and inlines their images", async () => {
    const note = richNote();
    const { html, failedImages } = await buildStandaloneNoteHtml(note);
    const doc = parse(html);

    expect(failedImages).toBe(0);
    expect(html).toContain("<title>周报 &lt;草稿&gt;</title>");
    expect(doc.title).toBe("周报 <草稿>");
    const shell = parse(convertNoteContent(note.content, note.contentText, "html", note.title).content);
    const headElements = (target: Document) => Array.from(target.head.children, (element) => element.outerHTML);
    expect(headElements(doc)).toEqual(headElements(shell));
    expect(doc.querySelector("h2")?.textContent).toBe("周报");
    expect(doc.querySelector("strong")?.textContent).toBe("完成");
    expect(doc.querySelector("img")?.getAttribute("src")).toBe(PNG_DATA_URI);
    expect(doc.querySelector("li[data-type=\"taskItem\"] input[type=\"checkbox\"]")).not.toBeNull();
  });

  it("renders Markdown and plain-text notes instead of dumping their source", async () => {
    const markdown = await buildStandaloneNoteHtml({
      title: "清单",
      content: "## 小节\n\n- [x] 已完成\n- [ ] 待办\n\n普通段落",
      contentText: "小节 已完成 待办 普通段落",
      contentFormat: "markdown",
    });
    const markdownDoc = parse(markdown.html);
    expect(markdownDoc.querySelector("h2")?.textContent).toBe("小节");
    expect(markdownDoc.querySelectorAll("li[data-type=\"taskItem\"] input[type=\"checkbox\"]")).toHaveLength(2);
    expect(markdownDoc.body.lastElementChild?.textContent).toBe("普通段落");
    expect(markdownDoc.body.textContent).not.toMatch(/##|\[x\]/);

    const plain = await buildStandaloneNoteHtml({
      title: "纯文本",
      content: "第一行\n<script>alert(1)</script>",
      contentText: "第一行",
      contentFormat: "plaintext",
    });
    const plainDoc = parse(plain.html);
    expect(plainDoc.querySelector("pre")?.textContent).toBe("第一行\n<script>alert(1)</script>");
    expect(plainDoc.querySelectorAll("script")).toHaveLength(0);
  });

  it("re-imports an exported file as an equivalent html note, and exporting it again gives the same file", async () => {
    for (const note of [htmlNote(), richNote()]) {
      const exported = (await buildStandaloneNoteHtml(note)).html;
      const imported = prepareHtmlNoteImport(new TextEncoder().encode(exported), `${note.title}.html`);

      expect(imported.title).toBe(note.title);
      expect(imported.content).toBe(exported);
      expect(imported.contentText).not.toBe("");

      const again = await buildStandaloneNoteHtml({
        id: "note-reimported",
        title: imported.title,
        content: imported.content,
        contentText: imported.contentText,
        contentFormat: "html",
      });
      expect(again.html).toBe(exported);
    }
  });

  it("exports only the visible body of an html note to Markdown and PDF, without its CSS, title or scripts", async () => {
    vi.spyOn(api, "getNote").mockResolvedValue(htmlNote(page(false)) as Awaited<ReturnType<typeof api.getNote>>);

    await expect(exportSingleNote("note-html")).resolves.toBe(true);
    expect(saveAs).toHaveBeenCalledTimes(1);
    const [blob, filename] = saveAs.mock.calls[0] as [Blob, string];
    expect(filename).toBe("导入的网页.md");
    const markdown = await readBlobText(blob);
    expect(markdown).toContain("网页正文");
    expect(markdown).toContain("危险链接");
    expect(markdown).not.toMatch(/\.card|color:#c00|原网页标题|alert|steal/);

    const printable = await buildPrintableHtml(htmlNote());
    const printableDoc = parse(printable);
    expect(printableDoc.querySelector(".content")?.textContent).toContain("网页正文");
    expect(printableDoc.querySelector(".content img")?.getAttribute("src")).toBe(PNG_DATA_URI);
    expect(printable).not.toMatch(/color:#c00|原网页标题|<script|steal/);
  });

  it("converts an html note into document structure for Word instead of writing its source as text", async () => {
    const blob = await exportNoteAsDocx(page(false), "导入的网页");
    const zip = await JSZip.loadAsync(await readBlob(blob));
    const body = await zip.file("word/document.xml")!.async("string");

    expect(body).toContain("网页正文");
    expect(body).toContain("<w:tbl>");
    expect(body).toContain("完成");
    expect(body).not.toMatch(/&lt;|color:#c00|原网页标题|alert/);
  });

  it("exports a Markdown note that starts with an HTML tag to Word as formatted text", async () => {
    const markdown = '<p align="center">封面</p>\n\n**重点**内容\n\n[文档](https://example.com/a_b)\n\n- 第一条';
    const blob = await exportNoteAsDocx(markdown, "说明", undefined, undefined, "markdown");
    const zip = await JSZip.loadAsync(await readBlob(blob));
    const body = await zip.file("word/document.xml")!.async("string");

    for (const text of ["封面", "重点", "文档", "第一条"]) expect(body).toContain(text);
    expect(body).toContain("<w:b/>");
    expect(body).not.toMatch(/\*\*|\]\(|&lt;p/);
  });
});
