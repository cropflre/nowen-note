import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { decodeHtmlAttachmentBytes } from "@/lib/attachmentHtmlPreview";
import { mightContainHtmlAttachmentLinks } from "@/lib/htmlAttachmentConvertEvents";
import {
  convertHtmlToTiptapNote,
  filenameFromAttachmentLabel,
  findHtmlAttachmentLinks,
} from "@/lib/htmlAttachmentNote";

const PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const HTML_ID = "11111111-2222-4333-8444-555555555555";
const OTHER_ID = "66666666-7777-4888-9999-aaaaaaaaaaaa";

function nodesOfType(node: JSONContent | null | undefined, type: string, found: JSONContent[] = []): JSONContent[] {
  if (!node || typeof node !== "object") return found;
  if (node.type === type) found.push(node);
  (node.content || []).forEach((child) => nodesOfType(child, type, found));
  return found;
}

function linkHrefs(doc: JSONContent): string[] {
  return nodesOfType(doc, "text")
    .flatMap((node) => (node.marks || []).filter((mark) => mark.type === "link"))
    .map((mark) => mark.attrs?.href);
}

describe("convertHtmlToTiptapNote", () => {
  it("uses the Chinese <title>, keeps lists, code blocks, links and embedded images", () => {
    const result = convertHtmlToTiptapNote(`<!doctype html><html><head><meta charset="utf-8">
      <title>国际法的渊源</title></head><body>
      <h2>一、条约</h2>
      <p>条约是<a href="https://example.com/treaty">国际法</a>最主要的渊源。</p>
      <ul><li>双边条约</li><li>多边条约</li></ul>
      <ol><li>国际习惯</li><li>一般法律原则</li></ol>
      <pre><code>const a = 1;<br>const b = 2;</code></pre>
      <p><img src="${PNG_DATA_URI}" alt="图示"></p>
    </body></html>`, { filename: "0001-国际法的渊源.html" });

    const doc = JSON.parse(result.content);
    expect(result.title).toBe("国际法的渊源");
    expect(doc.type).toBe("doc");
    expect(nodesOfType(doc, "heading")[0].content?.[0].text).toBe("一、条约");
    expect(nodesOfType(doc, "bulletList")[0].content).toHaveLength(2);
    expect(nodesOfType(doc, "orderedList")[0].content).toHaveLength(2);
    expect(nodesOfType(doc, "codeBlock")[0].content?.[0].text).toBe("const a = 1;\nconst b = 2;");
    expect(linkHrefs(doc)).toEqual(["https://example.com/treaty"]);
    expect(nodesOfType(doc, "image")[0].attrs?.src).toBe(PNG_DATA_URI);
    expect(result.contentText).toContain("条约是国际法最主要的渊源。");
    expect(result.contentText).toContain("多边条约");
  });

  it("falls back to the filename without extension when the page has no title", () => {
    const result = convertHtmlToTiptapNote("<p>正文</p>", { filename: "0002-国际习惯.htm" });
    expect(result.title).toBe("0002-国际习惯");
  });

  it("removes scripts, iframes, event handlers and javascript: links", () => {
    const result = convertHtmlToTiptapNote(`<html><head><title>安全</title>
      <script>window.stolen = document.cookie</script></head><body>
      <p onclick="alert(1)">保留正文</p>
      <script>alert("body script")</script>
      <iframe src="https://evil.example/frame"></iframe>
      <p><a href="javascript:alert(2)">危险链接</a></p>
    </body></html>`, { filename: "x.html" });

    expect(result.content).not.toMatch(/script|alert|cookie|iframe|onclick|javascript:/i);
    expect(result.contentText).toContain("保留正文");
    expect(result.contentText).toContain("危险链接");
    expect(linkHrefs(JSON.parse(result.content))).toEqual([]);
  });

  it("extracts the WeChat article body even when it is hidden until scripts run", () => {
    const result = convertHtmlToTiptapNote(`<html><head><title></title>
      <meta property="og:title" content="公众号文章标题"></head><body>
      <div class="toolbar">分享 收藏</div>
      <h1 id="activity-name">公众号文章标题</h1>
      <div id="js_content" class="rich_media_content" style="visibility: hidden;">
        <section><span>公众号正文第一段</span></section>
        <p><img data-src="https://mmbiz.qpic.cn/a.png" src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E"></p>
        <p><img src="./saved_files/local.png" alt="本地图"></p>
        <section class="code-snippet__fix"><ul class="code-snippet__line-index"><li></li><li></li></ul>
        <pre class="code-snippet__js"><code><span>line1</span></code><code><span>line2</span></code></pre></section>
      </div></body></html>`, { filename: "wechat.html" });

    const doc = JSON.parse(result.content);
    expect(result.title).toBe("公众号文章标题");
    expect(result.contentText).toContain("公众号正文第一段");
    expect(result.contentText).not.toContain("分享 收藏");
    expect(nodesOfType(doc, "image").map((node) => node.attrs?.src)).toEqual(["https://mmbiz.qpic.cn/a.png"]);
    expect(nodesOfType(doc, "codeBlock")[0].content?.[0].text).toBe("line1\nline2");
    expect(nodesOfType(doc, "bulletList")).toHaveLength(0);
  });

  it("strips hidden watermarks, zero-width chars and WeChat ad widgets while preserving colspan/rowspan tables in wholeDocument mode", () => {
    const wechatHtml = [
      `<p style="-webkit-tap-highlight-color: transparent;">正\u200B文前<span style="font-size:0px">隐藏水印1</span><span style="color:transparent">隐藏水印2</span><span style="opacity:0">隐藏水印3</span><span style="display:none">隐藏水印4</span>正文后 👨‍👩‍👧‍👦</p>`,
      `<div style="width:0;height:0;overflow:hidden">零宽盲水印</div>`,
      `<table style="width:569px"><tbody>`,
      `<tr><td colspan="2" style="border-color:#888888"><section><span>知识占比表</span></section></td></tr>`,
      `<tr><td rowspan="2">数与代数</td><td>74%</td></tr>`,
      `<tr><td>49%</td></tr>`,
      `</tbody></table>`,
      `<section class="mp_profile_iframe_wrp"><mp-common-profile data-pluginname="mpprofile">公众号名片</mp-common-profile></section>`,
      `<section class="js_ad_area"><p>文末广告卡片</p></section>`,
    ].join("");

    const result = convertHtmlToTiptapNote(wechatHtml, { filename: "数学规划", wholeDocument: true });
    const doc = JSON.parse(result.content);
    const tables = nodesOfType(doc, "table");
    const cells = nodesOfType(doc, "tableCell");

    expect(result.contentText).toContain("正文前正文后 👨‍👩‍👧‍👦");
    expect(result.contentText).not.toMatch(/隐藏水印|零宽盲水印|公众号名片|文末广告卡片|[\u200B\u200C\uFEFF]/);
    expect(tables).toHaveLength(1);
    expect(cells.some((cell) => cell.attrs?.colspan === 2)).toBe(true);
    expect(cells.some((cell) => cell.attrs?.rowspan === 2)).toBe(true);
  });
});

describe("decodeHtmlAttachmentBytes", () => {
  const gbkTitle = [0xb9, 0xfa, 0xbc, 0xca, 0xb7, 0xa8]; // 「国际法」的 GBK 编码
  const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

  it("honours <meta charset=gbk>", () => {
    const bytes = Uint8Array.from([
      ...ascii('<html><head><meta charset="gbk"><title>'),
      ...gbkTitle,
      ...ascii("</title></head></html>"),
    ]);
    const decoded = decodeHtmlAttachmentBytes(bytes);
    expect(decoded.charset).toBe("gbk");
    expect(decoded.text).toContain("<title>国际法</title>");
  });

  it("falls back to GB18030 when an undeclared file is not valid UTF-8", () => {
    const decoded = decodeHtmlAttachmentBytes(Uint8Array.from([...ascii("<p>"), ...gbkTitle, ...ascii("</p>")]));
    expect(decoded.text).toBe("<p>国际法</p>");
  });

  it("prefers valid UTF-8 and tolerates a multi-byte character cut by a range request", () => {
    const utf8 = new TextEncoder().encode('<meta charset="gb2312"><p>国际法</p>');
    expect(decodeHtmlAttachmentBytes(utf8).text).toContain("<p>国际法</p>");
    const truncated = new TextEncoder().encode("<p>国际法").subarray(0, -1);
    const decoded = decodeHtmlAttachmentBytes(truncated);
    expect(decoded.charset).toBe("utf-8");
    expect(decoded.text).toBe("<p>国际");
  });
});

describe("findHtmlAttachmentLinks", () => {
  it("finds HTML attachment links in tiptap JSON and ignores other attachments", () => {
    const link = (id: string) => [{ type: "link", attrs: { href: `/api/attachments/${id}` } }];
    const content = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "📎 0001-国际法的渊源.html (12 KB)", marks: link(HTML_ID) }] },
        { type: "paragraph", content: [{ type: "text", text: "📎 讲义.pdf (1.2 MB)", marks: link(OTHER_ID) }] },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [
          { type: "text", text: "📎 0001-国际法的渊源.html (12 KB)", marks: link(HTML_ID) },
        ] }] }] },
      ],
    });

    expect(findHtmlAttachmentLinks(content, "tiptap-json")).toEqual([
      { attachmentId: HTML_ID, label: "📎 0001-国际法的渊源.html (12 KB)", filename: "0001-国际法的渊源.html" },
    ]);
    expect(mightContainHtmlAttachmentLinks(content)).toBe(true);
  });

  it("finds Markdown attachment links but not images", () => {
    const content = [
      `[📎 0002-国际习惯.htm (3 KB)](/api/attachments/${HTML_ID})`,
      `![图.html](/api/attachments/${OTHER_ID})`,
    ].join("\n");
    expect(findHtmlAttachmentLinks(content, "markdown").map((item) => item.filename)).toEqual(["0002-国际习惯.htm"]);
  });

  it("parses attachment labels", () => {
    expect(filenameFromAttachmentLabel("📎 report (final).html (2.5 KB)")).toBe("report (final).html");
    expect(filenameFromAttachmentLabel("📎 plain.html")).toBe("plain.html");
  });
});
