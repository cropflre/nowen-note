import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import fixture from "@/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json";
import { ENCRYPTED_BLOCK_LANGUAGE, encryptedBlockFence } from "@/lib/encryptedNotes/blockDocument";
import { EncryptedContentError } from "@/lib/encryptedNotes/envelope";
import { convertHtmlToTiptapNote } from "@/lib/htmlAttachmentNote";
import { htmlNoteRichTextPayload, prepareHtmlNoteImport } from "@/lib/htmlNoteFormat";
import { convertNoteContent } from "@/lib/noteFormatConversion";
import { resolveNoteEditorKind } from "@/lib/noteEditorRouting";
import { needsIsolatedHtmlFrame, opensInHtmlPreview } from "@/components/HtmlPreviewPane";

const ATTACHMENT = "/api/attachments/11111111-2222-4333-8444-555555555555";
const gbk = { 国际法: [0xb9, 0xfa, 0xbc, 0xca, 0xb7, 0xa8] };
const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));
const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const cell = (type: "tableHeader" | "tableCell", value: string): JSONContent => ({ type, content: [paragraph(text(value))] });

function nodesOfType(node: JSONContent | null | undefined, type: string, found: JSONContent[] = []): JSONContent[] {
  if (!node || typeof node !== "object") return found;
  if (node.type === type) found.push(node);
  (node.content || []).forEach((child) => nodesOfType(child, type, found));
  return found;
}

const richDoc: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [text("周报")] },
    paragraph({ type: "text", text: "完成", marks: [{ type: "bold" }] }, text(" HTML 导入")),
    paragraph({ type: "image", attrs: { src: ATTACHMENT, alt: "截图" } }),
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell("tableHeader", "项目"), cell("tableHeader", "状态")] },
        { type: "tableRow", content: [cell("tableCell", "导入"), cell("tableCell", "完成")] },
      ],
    },
    { type: "codeBlock", attrs: { language: "ts" }, content: [text("const a = 1;\nconst b = 2;")] },
    {
      type: "taskList",
      content: [
        { type: "taskItem", attrs: { checked: true }, content: [paragraph(text("写测试"))] },
        { type: "taskItem", attrs: { checked: false }, content: [paragraph(text("发版"))] },
      ],
    },
    { type: "bulletList", content: [{ type: "listItem", content: [paragraph(text("要点"))] }] },
  ],
};

describe("prepareHtmlNoteImport", () => {
  it("DCC-002: 导入后静态正文与搜索文字没有脚本，重读同一份正文可以恢复互动原文", async () => {
    const source = '<!doctype html><html><body><button onclick="next()">下一步</button><script>function next(){return "🎈"}</script></body></html>';
    const note = prepareHtmlNoteImport(new TextEncoder().encode(source), "lesson.html");
    expect(note.contentText).toBe("下一步");
    expect(note.content).toContain("<!--nowen-interactive-v1:");
    expect(note.content).not.toMatch(/onclick|next\(|<script/);
    const { splitHtmlLesson, decodeHtmlLesson } = await import("../htmlLesson");
    const { page, payload } = splitHtmlLesson(JSON.parse(JSON.stringify(note)).content);
    expect(page).toBe("<!DOCTYPE html>\n<html><head></head><body><button>下一步</button></body></html>");
    expect(decodeHtmlLesson(payload)).toBe(source);
    expect(decodeHtmlLesson("invalid!")).toBeNull();
    expect(splitHtmlLesson("<html>old</html>").payload).toBe("");
    expect(prepareHtmlNoteImport(new TextEncoder().encode('<script src="https://example.com/a.js"></script>'), "cdn.html").content).not.toContain("nowen-interactive");
  });

  it("keeps <style> and the layout DOM while stripping scripts, frames, handlers and javascript: links", () => {
    const source = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>我的简历</title>
      <style>.card{display:grid;color:#c00}</style><script>alert(1)</script></head>
      <body><header class="card" onclick="steal()">张三 · 前端工程师</header>
      <main><a href="javascript:alert(1)">危险链接</a><a href=" vbscript:msgbox(1)">旧脚本</a><a href="https://example.com/">主页</a>
      <iframe src="https://evil.example/"></iframe><object data="x.swf"></object><embed src="y.swf">
      <img src="photo.png" onerror="steal()" alt="头像"></main></body></html>`;
    const prepared = prepareHtmlNoteImport(new TextEncoder().encode(source), "resume.html");

    expect(prepared.title).toBe("我的简历");
    expect(prepared.content.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(prepared.content).toContain("<style>.card{display:grid;color:#c00}</style>");
    expect(prepared.content).toContain('<header class="card">张三 · 前端工程师</header>');
    expect(prepared.content).toContain('href="https://example.com/"');
    expect(prepared.content).toContain('<img src="photo.png" alt="头像">');
    expect(prepared.content).not.toMatch(/<script|<iframe|<object|<embed|onclick|onerror|javascript:|vbscript:/i);
    expect(prepared.contentText).toContain("张三 · 前端工程师");
    expect(prepared.contentText).not.toContain("display:grid");
    expect(needsIsolatedHtmlFrame(prepared.content)).toBe(true);
  });

  it("decodes GBK pages, takes the og:title and keeps a missing DOCTYPE missing", () => {
    const bytes = Uint8Array.from([
      ...ascii('<html><head><meta charset="gbk"><meta property="og:title" content="'),
      ...gbk.国际法,
      ...ascii('"><style>p{margin:0}</style></head><body><p>'),
      ...gbk.国际法,
      ...ascii("</p></body></html>"),
    ]);
    const prepared = prepareHtmlNoteImport(bytes, "page.htm");

    expect(prepared.title).toBe("国际法");
    expect(prepared.content.startsWith("<html>")).toBe(true);
    expect(prepared.content).toContain("<p>国际法</p>");
    expect(prepared.content).toContain("<style>p{margin:0}</style>");
    expect(prepared.contentText).toBe("国际法");
  });

  it("falls back to the file name when the page has no title", () => {
    const prepared = prepareHtmlNoteImport(new TextEncoder().encode("<p>本周进展</p>"), "周报-第3周.htm");
    expect(prepared.title).toBe("周报-第3周");
    expect(prepared.contentText).toBe("本周进展");
  });
});

describe("HTML note display rules", () => {
  it("always previews contentFormat=html notes; legacy clips only when they are full pages; never plaintext", () => {
    expect(opensInHtmlPreview({ contentFormat: "html", content: "<p>片段</p>" })).toBe(true);
    expect(opensInHtmlPreview({ contentFormat: "html", content: "只有文字" })).toBe(true);
    expect(opensInHtmlPreview({ contentFormat: "tiptap-json", content: "<p>剪藏片段</p>" })).toBe(false);
    expect(opensInHtmlPreview({ contentFormat: "tiptap-json", content: "<!doctype html><html><body>整页</body></html>" })).toBe(true);
    expect(opensInHtmlPreview({ contentFormat: "plaintext", content: "<!doctype html><html><body>源码</body></html>" })).toBe(false);
    expect(resolveNoteEditorKind("html")).toBe("html-preview");
  });

  it("isolates markup with <style> or page structure in the sandboxed iframe", () => {
    expect(needsIsolatedHtmlFrame("<style>p{color:red}</style><p>样式</p>")).toBe(true);
    expect(needsIsolatedHtmlFrame("<body><p>正文</p></body>")).toBe(true);
    expect(needsIsolatedHtmlFrame('<p style="color:red">行内样式</p>')).toBe(false);
    expect(needsIsolatedHtmlFrame("<header>页眉</header><p>片段</p>")).toBe(false);
  });
});

describe("convertNoteContent to display-only HTML", () => {
  it("writes a complete UTF-8 document that keeps attachment images, tables, code blocks and task lists", () => {
    const result = convertNoteContent(JSON.stringify(richDoc), "", "html", "周报 <草稿> & 总结");

    expect(result.contentFormat).toBe("html");
    expect(result.content.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(result.content).toContain('<meta charset="utf-8">');
    expect(result.content).toContain("<title>周报 &lt;草稿&gt; &amp; 总结</title>");
    expect(result.content).toMatch(/<style>[^<]*table\{border-collapse/);
    expect(result.content).toContain(`src="${ATTACHMENT}"`);
    expect(result.content).toMatch(/<table[\s\S]*<th[^>]*><p>项目<\/p><\/th>/);
    expect(result.content).toContain('<pre><code class="language-ts">const a = 1;\nconst b = 2;</code></pre>');
    expect(result.content).toContain('data-type="taskList"');
    expect(result.contentText).toContain("周报");
    expect(needsIsolatedHtmlFrame(result.content)).toBe(true);
  });

  it("converts Markdown with its tables, fenced code and attachment images", () => {
    const markdown = `# 标题\n\n| 列 | 值 |\n| --- | --- |\n| a | 1 |\n\n\`\`\`js\nconsole.log(1)\n\`\`\`\n\n![图](${ATTACHMENT})\n`;
    const result = convertNoteContent(markdown, "", "html", "Markdown 笔记");

    expect(result.contentFormat).toBe("html");
    expect(result.content).toContain("<h1>标题</h1>");
    expect(result.content).toContain("<table");
    expect(result.content).toContain('<code class="language-js">console.log(1)</code>');
    expect(result.content).toContain(`src="${ATTACHMENT}"`);
  });

  it("refuses notes that contain encrypted blocks, in rich text and in Markdown", () => {
    const source = JSON.stringify({ ...fixture.envelope, kind: "block" });
    const encryptedRichText = JSON.stringify({
      type: "doc",
      content: [
        paragraph(text("公开内容")),
        { type: "codeBlock", attrs: { language: ENCRYPTED_BLOCK_LANGUAGE }, content: [text(source)] },
      ],
    });
    expect(() => convertNoteContent(encryptedRichText, "", "html", "加密")).toThrow(EncryptedContentError);
    expect(() => convertNoteContent(`公开内容\n\n${encryptedBlockFence(source)}\n`, "", "html", "加密")).toThrow(EncryptedContentError);
  });
});

describe("HTML note back to rich text", () => {
  it("round-trips rich text → HTML → rich text without losing the core structure", () => {
    const html = convertNoteContent(JSON.stringify(richDoc), "", "html", "周报").content;
    const payload = htmlNoteRichTextPayload({ title: "周报", content: html, contentFormat: "html", version: 7 })!;

    expect(payload).toMatchObject({ contentFormat: "tiptap-json", version: 7, writeSource: "manual-save" });
    const doc = JSON.parse(payload.content) as JSONContent;
    expect(doc.content?.map((node) => node.type)).toEqual([
      "heading", "paragraph", "paragraph", "table", "codeBlock", "taskList", "bulletList",
    ]);
    expect(doc.content?.[0]).toMatchObject({ attrs: { level: 2 }, content: [{ text: "周报" }] });
    expect(nodesOfType(doc, "text").find((node) => node.text === "完成")?.marks).toEqual([{ type: "bold" }]);
    expect(nodesOfType(doc, "image").map((node) => node.attrs?.src)).toEqual([ATTACHMENT]);
    expect(nodesOfType(doc, "tableHeader")).toHaveLength(2);
    expect(nodesOfType(doc, "tableCell").map((node) => node.content?.[0].content?.[0].text)).toEqual(["导入", "完成"]);
    expect(nodesOfType(doc, "codeBlock")[0]).toMatchObject({ attrs: { language: "ts" }, content: [{ text: "const a = 1;\nconst b = 2;" }] });
    expect(nodesOfType(doc, "taskItem").map((node) => node.attrs?.checked)).toEqual([true, false]);
    expect(payload.contentText).toContain("写测试");
  });

  it("converts the whole page instead of cropping to <main>, and plain text HTML notes too", () => {
    const page = "<html><body><header><h1>张三</h1><p>联系方式</p></header><main><p>工作经历</p></main><footer><p>页脚</p></footer></body></html>";
    expect(convertHtmlToTiptapNote(page).contentText).not.toContain("张三");
    const payload = htmlNoteRichTextPayload({ title: "简历", content: page, contentFormat: "html", version: 2 })!;
    expect(payload.contentText).toContain("张三");
    expect(payload.contentText).toContain("工作经历");
    expect(payload.contentText).toContain("页脚");

    const plain = htmlNoteRichTextPayload({ title: "t", content: "只有文字", contentFormat: "html", version: 1 })!;
    expect(JSON.parse(plain.content).content[0]).toMatchObject({ type: "paragraph", content: [{ text: "只有文字" }] });
  });

  it("does not re-convert a note that is no longer HTML", () => {
    expect(htmlNoteRichTextPayload({
      title: "已转换",
      content: JSON.stringify({ type: "doc", content: [paragraph(text("富文本"))] }),
      contentFormat: "tiptap-json",
      version: 3,
    })).toBeNull();
    // 旧剪藏：格式标着 tiptap-json，正文仍是 HTML，照样转换。
    expect(htmlNoteRichTextPayload({ title: "旧剪藏", content: "<p>剪藏<b>正文</b></p>", contentFormat: "tiptap-json", version: 4 }))
      .toMatchObject({ contentFormat: "tiptap-json", version: 4 });
  });
});

describe("Markdown notes that start with an HTML tag", () => {
  const markdown = `<p align="center">封面</p>\n\n![截图](${ATTACHMENT})\n\n[文档](https://example.com/a_b) 与 **重点**\n\n- [x] 完成`;

  it("keeps images, links and task lists when converted to rich text", () => {
    const doc = JSON.parse(convertNoteContent(markdown, "", "tiptap-json", "说明", "markdown").content) as JSONContent;
    expect(nodesOfType(doc, "image").map((image) => image.attrs?.src)).toEqual([ATTACHMENT]);
    expect(nodesOfType(doc, "taskItem").map((item) => item.attrs?.checked)).toEqual([true]);
    const texts = nodesOfType(doc, "text");
    expect(texts.find((node) => node.text === "文档")?.marks?.[0]).toMatchObject({ type: "link", attrs: { href: "https://example.com/a_b" } });
    expect(texts.map((node) => node.text).join("")).not.toMatch(/[\\[\]*]/);
  });

  it("keeps them when converted to display-only HTML", () => {
    const page = new DOMParser().parseFromString(convertNoteContent(markdown, "", "html", "说明", "markdown").content, "text/html");
    expect(page.querySelector("img")?.getAttribute("src")).toBe(ATTACHMENT);
    expect(page.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a_b");
    expect(page.body.textContent).not.toMatch(/[\\[\]*]/);
  });
});

describe("HTML note to Markdown", () => {
  it("converts a full HTML page to Markdown without its title, styles or scripts", () => {
    const page = "<!DOCTYPE html><html><head><meta charset=\"gbk\"><title>原网页标题</title><style>.card{color:#c00}</style>"
      + "<script>alert(1)</script></head><body><h2>小节</h2><div class=\"card\">网页正文</div><p>第二段</p><script>track()</script></body></html>";
    const converted = convertNoteContent(page, "", "markdown", "导入的网页");

    expect(converted.contentFormat).toBe("markdown");
    expect(converted.content).toBe("## 小节\n\n网页正文\n\n第二段");
    expect(converted.contentText).not.toMatch(/原网页标题|color|alert|track/);
  });

  it("keeps the text of HTML table cells that are not wrapped in paragraphs", () => {
    const page = "<html><body><table><tr><th>项目</th><th>状态</th></tr>"
      + "<tr><td>导出 | 导入</td><td>\n  完成\n</td></tr></table></body></html>";
    const converted = convertNoteContent(page, "", "markdown", "表格");
    expect(converted.content).toBe("| 项目 | 状态 |\n| --- | --- |\n| 导出 \\| 导入 | 完成 |");

    // 段落外还有文字的单元格放不进 GFM 表格：整表保留为 HTML，文字一个不丢。
    const mixed = convertNoteContent("<table><tr><td>前缀<p>段落</p></td></tr></table>", "", "markdown", "表格").content;
    expect(mixed).toContain("前缀");
    expect(mixed).toContain("段落");
  });
});
