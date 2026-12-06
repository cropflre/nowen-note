// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  buildRtfFallbackHtml,
  clipboardHtmlToMarkdown,
  extractDataImageUrlsFromHtml,
  prepareClipboardHtmlForMarkdown,
  shouldConvertClipboardHtmlToMarkdown,
  shouldPreferRichHtmlOverClipboardImages,
  stripUnavailableImagesFromHtml,
  uploadDataImagesInHtml,
} from "../markdownClipboardPaste";

describe("markdownClipboardPaste routing", () => {
  it("网页图文 HTML 走转 Markdown 路径", () => {
    const html = `
      <p>前几天老张打开 PS 出现了弹窗</p>
      <figure><img src="https://images.laoliang.net/uploads/2026/11/a.jpg" width="1024"></figure>
      <h2>说明</h2>
    `;
    expect(shouldConvertClipboardHtmlToMarkdown({ html, text: "前几天老张打开 PS 出现了弹窗\n说明" })).toBe(true);
  });

  it("纯文本粘贴（含 Ctrl+Shift+V 粘贴为纯文本）不拦截", () => {
    expect(shouldConvertClipboardHtmlToMarkdown({ html: "", text: "普通纯文本" })).toBe(false);
  });

  it("仅用 div/span/p 包裹的纯 Markdown 外壳不转义，保留原文", () => {
    const text = "## 标题\n\n- 列表项 A\n- 列表项 B";
    const html = "<div>## 标题</div><div><br></div><p>- 列表项 A</p><p>- 列表项 B</p>";
    expect(shouldConvertClipboardHtmlToMarkdown({ html, text })).toBe(false);
  });

  it("VS Code 复制的代码或 Markdown 走纯文本", () => {
    const html = '<div style="color:#d4d4d4;background-color:#1e1e1e"><span style="color:#569cd6">const</span> a = 1;</div>';
    expect(shouldConvertClipboardHtmlToMarkdown({
      html,
      text: "const a = 1;",
      types: ["text/plain", "text/html", "vscode-editor-data"],
    })).toBe(false);
  });

  it("仅有颜色/背景/字号内联样式的 IDE HTML 不走转换，避免破坏代码或 Markdown", () => {
    const html = '<div style="background-color:#1e1e1e;font-size:14px"><span style="color:#569cd6">const</span> x = 1;</div>';
    expect(shouldConvertClipboardHtmlToMarkdown({ html, text: "const x = 1;" })).toBe(false);
  });

  it("带 font-weight:bold 等语义内联样式的普通正文走转换，但原样 Markdown 不被破坏", () => {
    expect(shouldConvertClipboardHtmlToMarkdown({
      html: '<p><span style="font-weight:700">重要提示</span></p>',
      text: "重要提示",
    })).toBe(true);
    expect(shouldConvertClipboardHtmlToMarkdown({
      html: '<div><span style="font-weight:700">## 二级标题</span></div>',
      text: "## 二级标题",
    })).toBe(false);
  });

  it("光标在代码块内时始终不把 HTML 转成 Markdown", () => {
    expect(shouldConvertClipboardHtmlToMarkdown({
      html: '<p><img src="https://example.com/a.png"></p>',
      text: "code",
      inCodeContext: true,
    })).toBe(false);
  });

  it("RTF 携带图片时路由为富内容", () => {
    expect(shouldConvertClipboardHtmlToMarkdown({
      html: "",
      text: "Word 内容",
      rtf: "{\\rtf1{\\pict\\pngblip 89504E47}}",
    })).toBe(true);
  });
});

describe("shouldPreferRichHtmlOverClipboardImages", () => {
  it("纯截图和右键单图复制继续走直接上传剪贴板图片文件", () => {
    expect(shouldPreferRichHtmlOverClipboardImages({ html: "", text: "" })).toBe(false);
    expect(shouldPreferRichHtmlOverClipboardImages({
      html: '<html><body><img src="https://example.com/photo.png" alt="photo"></body></html>',
      text: "",
    })).toBe(false);
  });

  it("图文混排、多图选区或 Word RTF 优先走富文本转 Markdown", () => {
    expect(shouldPreferRichHtmlOverClipboardImages({
      html: '<p>正文</p><img src="https://example.com/1.png">',
      text: "正文",
    })).toBe(true);
    expect(shouldPreferRichHtmlOverClipboardImages({
      html: '<img src="https://example.com/1.png"><img src="https://example.com/2.png">',
      text: "",
    })).toBe(true);
    expect(shouldPreferRichHtmlOverClipboardImages({
      html: "",
      text: "",
      rtf: "{\\rtf1{\\pict\\jpegblip FFD8FFE0}}",
    })).toBe(true);
  });
});

describe("prepareClipboardHtmlForMarkdown & clipboardHtmlToMarkdown", () => {
  it("WordPress 图文（含自指灯箱链接、width/srcset、标题、有序列表）转为干净 Markdown", () => {
    const rawHtml = `
      <p style="color: rgb(51, 51, 51); font-size: 16px; text-align: justify;">前几天老张打开了 <strong>PS</strong>。</p>
      <figure class="wp-block-image">
        <a href="https://images.laoliang.net/uploads/2026/11/a.jpg">
          <img width="1024" height="576" src="https://images.laoliang.net/uploads/2026/11/a.jpg" srcset="https://images.laoliang.net/uploads/2026/11/a-300.jpg 300w, https://images.laoliang.net/uploads/2026/11/a.jpg 1024w" />
        </a>
      </figure>
      <h2 style="text-align: center;">弹窗说明</h2>
      <ol>
        <li>去官方购买正版</li>
        <li>防火墙禁止联网</li>
      </ol>
    `;
    const prepared = prepareClipboardHtmlForMarkdown(rawHtml);
    const md = clipboardHtmlToMarkdown(prepared.html);

    expect(md).toContain("前几天老张打开了 **PS**。");
    expect(md).toContain("![](https://images.laoliang.net/uploads/2026/11/a.jpg)");
    expect(md).not.toContain("[![](");
    expect(md).not.toContain("<img");
    expect(md).not.toContain("<span");
    expect(md).not.toContain("<p style=");
    expect(md).toContain("## 弹窗说明");
    expect(md).toContain("1. 去官方购买正版");
    expect(md).toContain("2. 防火墙禁止联网");
  });

  it("微信公众号懒加载图片（1x1 占位图 + data-src）与内联粗体样式能完整转出", () => {
    const rawHtml = `
      <section style="color:#333;font-size:16px;text-align:justify;">
        <p><span style="font-weight:bold;">重点结论</span>：请看下图</p>
        <p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-src="https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png" alt="配图" /></p>
      </section>
    `;
    const prepared = prepareClipboardHtmlForMarkdown(rawHtml);
    const md = clipboardHtmlToMarkdown(prepared.html);

    expect(prepared.imageStats.rescued).toBe(1);
    expect(md).toContain("**重点结论**：请看下图");
    expect(md).toContain("![配图](https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png)");
  });

  it("知乎文章中的 noscript 镜像不产生重复图片，且能救回 data-actualsrc", () => {
    const rawHtml = `
      <p>原理如图：</p>
      <figure>
        <noscript><img src="https://picx.zhimg.com/real.jpg"></noscript>
        <img src="data:image/svg+xml;utf8,<svg/>" data-actualsrc="https://picx.zhimg.com/real.jpg" />
        <figcaption>架构图</figcaption>
      </figure>
    `;
    const prepared = prepareClipboardHtmlForMarkdown(rawHtml);
    const md = clipboardHtmlToMarkdown(prepared.html);
    const matches = md.match(/https:\/\/picx\.zhimg\.com\/real\.jpg/g) || [];

    expect(matches).toHaveLength(1);
    expect(md).toContain("![](https://picx.zhimg.com/real.jpg)");
    expect(md).toContain("架构图");
  });

  it("Discuz ignore_js_op 与相对路径 zoomfile 能正确补全并输出图片", () => {
    const rawHtml = `
      <a href="https://forum.example.com/thread-1.html">原帖</a>
      <ignore_js_op><img src="static/image/common/none.gif" zoomfile="data/attachment/forum/pic.jpg" /></ignore_js_op>
    `;
    const prepared = prepareClipboardHtmlForMarkdown(rawHtml);
    const md = clipboardHtmlToMarkdown(prepared.html);

    expect(md).toContain("[原帖](https://forum.example.com/thread-1.html)");
    expect(md).toContain("![](https://forum.example.com/data/attachment/forum/pic.jpg)");
  });

  it("含空格或括号的图片 URL 使用尖括号包裹以保持 Markdown 语法合法", () => {
    const md = clipboardHtmlToMarkdown('<p><img src="https://example.com/a (1).png" alt="截图[1]" /></p>');
    expect(md).toBe("![截图\\[1\\]](<https://example.com/a (1).png>)");
  });

  it("支持 GFM 表格、删除线、高亮、任务列表、代码块与 Nowen 内部链接", () => {
    const html = `
      <table>
        <thead><tr><th>名称</th><th>说明</th></tr></thead>
        <tbody><tr><td>Alpha</td><td>含 | 符号</td></tr></tbody>
      </table>
      <p><del>旧文案</del> 与 <mark>重点</mark></p>
      <ul>
        <li data-type="taskItem" data-checked="true"><p>已完成</p></li>
        <li data-type="taskItem" data-checked="false"><p>待处理</p></li>
      </ul>
      <pre><code class="language-ts">const x = 1;\n</code></pre>
      <p><a href="note:abc-123" rel="nowen-title-alias">关联笔记</a></p>
    `;
    const md = clipboardHtmlToMarkdown(html);

    expect(md).toContain("| 名称 | 说明 |\n| --- | --- |\n| Alpha | 含 \\| 符号 |");
    expect(md).toContain("~~旧文案~~ 与 ==重点==");
    expect(md).toContain("- [x] 已完成\n- [ ] 待处理");
    expect(md).toContain("```ts\nconst x = 1;\n```");
    expect(md).toContain("[[note:abc-123|关联笔记]]");
  });

  it("不可用的空图片占位在清理后被移除并统计数量，不输出空 ![]()", () => {
    const prepared = prepareClipboardHtmlForMarkdown('<p>正文<img src="file:///C:/clip.png"></p>');
    const cleaned = stripUnavailableImagesFromHtml(prepared.html);
    expect(cleaned.removedCount).toBe(1);
    expect(clipboardHtmlToMarkdown(cleaned.html)).toBe("正文");
  });

  it("uploadDataImagesInHtml 去重上传 data:image 并替换 src，失败项保留原值", async () => {
    const png1 = `data:image/png;base64,${btoa("png-one")}`;
    const png2 = `data:image/png;base64,${btoa("png-two")}`;
    const html = `<p><img src="${png1}"><img src="${png1}"><img src="${png2}"></p>`;
    expect(extractDataImageUrlsFromHtml(html)).toEqual([png1, png2]);

    const upload = vi.fn()
      .mockResolvedValueOnce({ url: "/api/attachments/one.png" })
      .mockRejectedValueOnce(new Error("network"));

    const result = await uploadDataImagesInHtml(html, "note-1", upload);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(result.uploaded).toBe(1);
    expect(result.failed).toBe(1);
    const md = clipboardHtmlToMarkdown(result.html);
    expect(md).toContain("![](/api/attachments/one.png)![](/api/attachments/one.png)");
    expect(md).toContain(`![](${png2})`);
  });

  it("buildRtfFallbackHtml 在 HTML 通道为空时按文本行与图片顺序拼出完整 HTML", () => {
    const html = buildRtfFallbackHtml("第一段\n第二段", ["data:image/png;base64,AAAA"]);
    const md = clipboardHtmlToMarkdown(html);
    expect(md).toContain("第一段\n\n第二段");
    expect(md).toContain("![](data:image/png;base64,AAAA)");
  });
});
