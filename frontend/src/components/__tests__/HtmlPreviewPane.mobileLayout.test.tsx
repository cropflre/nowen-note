// @vitest-environment jsdom
import React, { act } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";
import { encodeHtmlLesson } from "@/lib/htmlLesson";
import HtmlPreviewPane from "@/components/HtmlPreviewPane";
import type { Note } from "@/types";
import type { NoteEditorHandle } from "@/components/editors/types";
import { resetAttachmentAccessStateForTests } from "@/lib/noteAttachmentAccessBridge";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
const signedRender = vi.hoisted(() => ({ query: "" }));
vi.mock("@/lib/api", () => ({
  getBaseUrl: () => "https://notes.example.com/api",
  resolveAttachmentUrl: (url: string) => url.startsWith("/api/attachments/")
    ? `http://127.0.0.1:3000${url}${signedRender.query && url.includes("123e4567-e89b-42d3-a456-426614174216") ? `?${signedRender.query}` : ""}`
    : url,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const longUrl = `https://mp.weixin.qq.com/s/${"very-long-source-url-".repeat(20)}`;
const fragment = [
  `<blockquote><p>作者：测试 · 来源：<a href="${longUrl}">${longUrl}</a></p></blockquote>`,
  `<section style="width:980px;min-width:980px;white-space:nowrap">`,
  `<p style="white-space:nowrap">手机上不能整段截断。</p>`,
  `<img src="/api/attachments/image-id" width="1200" style="width:1200px;height:700px" alt="正文配图">`,
  `</section>`,
  `<pre><code>const veryLongLine = "${"x".repeat(300)}";</code></pre>`,
  `<script>alert('unsafe')</script>`,
].join("");

function mockNote(content: string): Note {
  return { id: "note-1", content } as Note;
}

describe("HtmlPreviewPane responsive clipped article (#789)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetAttachmentAccessStateForTests();
    localStorage.clear();
    signedRender.query = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    resetAttachmentAccessStateForTests();
  });

  it("keeps imported markup read-only while applying the fragment-only responsive wrapper", async () => {
    const note = mockNote(fragment);
    const editorRef = React.createRef<NoteEditorHandle>();
    const onUpdate = vi.fn();
    await act(async () => {
      root.render(<HtmlPreviewPane ref={editorRef} note={note} onUpdate={onUpdate} />);
    });

    const article = host.querySelector<HTMLElement>(".html-preview-content");
    expect(article).not.toBeNull();
    expect(article?.parentElement?.className).toContain("min-w-0");
    expect(host.querySelector("iframe")).toBeNull();
    expect(article?.querySelector("a")?.getAttribute("href")).toBe(longUrl);
    expect(article?.querySelector("a")?.textContent).toBe(longUrl);
    expect(article?.querySelector("section")?.getAttribute("style")).toContain("min-width:980px");
    expect(article?.querySelector("img")?.getAttribute("src")).toBe("http://127.0.0.1:3000/api/attachments/image-id");
    expect(article?.querySelector("script")).toBeNull();
    expect(article?.querySelector("pre code")?.textContent).toContain("veryLongLine");
    expect(editorRef.current?.getSnapshot?.()?.content).toBe(fragment);
    expect(onUpdate).not.toHaveBeenCalled();
    // Clipped fragments open in the editor by default; the preview is chosen on purpose, without a read-only banner.
    expect(host.textContent).not.toContain("editor.htmlPreview.banner");
  });


  it("defers an imported article's unsigned images, then shows them after note-scoped signing", async () => {
    const id = "123e4567-e89b-42d3-a456-426614174216";
    const html = `<article><p>微信正文</p><img src="/api/attachments/${id}" alt="wechat"></article>`;
    localStorage.setItem("nowen-token", "jwt-token");
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn((_url: RequestInfo | URL) => new Promise<Response>((resolve) => { finish = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const onUpdate = vi.fn();
    await act(async () => {
      root.render(<HtmlPreviewPane note={mockNote(html)} onUpdate={onUpdate} />);
    });

    const before = host.querySelector<HTMLImageElement>('img[alt="wechat"]')!;
    expect(before.hasAttribute("src")).toBe(false);
    expect(before.dataset.nowenAttachmentPending).toBe("true");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("noteId=note-1");

    signedRender.query = "exp=2000000000&sig=ready&scope=v2.scope";
    await act(async () => {
      finish(new Response(JSON.stringify({
        urls: { [id]: `/api/attachments/${id}?${signedRender.query}` },
      }), { status: 200, headers: { "content-type": "application/json" } }));
      await Promise.resolve();
    });

    const after = host.querySelector<HTMLImageElement>('img[alt="wechat"]')!;
    expect(after.getAttribute("src")).toContain("sig=ready");
    expect(after.dataset.nowenAttachmentPending).toBeUndefined();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("scopes fixed-width, nowrap and media guards to mobile fragments while preserving scrollable tables and code", () => {
    // Vite maps import.meta.url to a browser URL under jsdom and stubs CSS imports.
    // Read the actual file from the frontend working directory instead.
    const responsiveStyles = readFileSync(resolve(process.cwd(), "src/components/HtmlPreviewPane.css"), "utf8");
    expect(responsiveStyles).toContain(".html-preview-content");
    expect(responsiveStyles).toContain("@media (max-width: 639px)");
    expect(responsiveStyles).toMatch(/:where\(a\)[\s\S]*?overflow-wrap: anywhere !important/);
    expect(responsiveStyles).toMatch(/:where\(img, picture, video, canvas, svg\)[\s\S]*?max-width: 100% !important/);
    expect(responsiveStyles).toMatch(/:where\(table, pre\)[\s\S]*?overflow-x: auto/);
    expect(responsiveStyles).toMatch(/:where\(div, section, article, p, blockquote, figure, figcaption, ul, ol, li\)[\s\S]*?min-width: 0 !important/);
    expect(responsiveStyles).toMatch(/:where\(pre, pre \*, code, code \*\)[\s\S]*?white-space: pre !important/);
  });

  it("gives headings, lists, links and quotes a default look that inline styles can still override", () => {
    const styles = readFileSync(resolve(process.cwd(), "src/components/HtmlPreviewPane.css"), "utf8");
    const base = styles.slice(0, styles.indexOf("@media"));
    for (const [tag, property] of [
      ["h1", "font-size"], ["h2", "font-size"], ["h3", "font-size"], ["h4", "font-weight"], ["p", "margin"],
      ["ul", "list-style"], ["ol", "list-style"], ["a", "color"], ["blockquote", "border-left"], ["code", "background"],
    ]) {
      const rules = [...base.matchAll(/^\.html-preview-content :where\(([^)]*)\) \{([^}]*)\}/gm)]
        .filter(([, tags, body]) => tags.split(", ").includes(tag) && new RegExp(`^\\s*${property}:`, "m").test(body));
      expect(rules, `${tag} ${property}`).toHaveLength(1);
      expect(rules[0][2]).not.toMatch(new RegExp(`${property}:[^;]*!important`));
    }
  });

  it("requires a click, keeps the sandbox on fullscreen toggle and discards it when the note changes", async () => {
    const page = "<html><body>Quiz</body></html>";
    const lesson = encodeHtmlLesson('<button onclick="quiz()">运行</button>');
    const note = { id: "lesson", content: page + lesson, contentFormat: "html" } as Note;
    const onUpdate = vi.fn();
    const render = (current: Note, guest = false) => act(async () => {
      root.render(<HtmlPreviewPane note={current} onUpdate={onUpdate} isGuest={guest} />);
    });
    await render(note);
    expect(document.querySelector("dialog")).toBeNull();
    expect(host.querySelector("iframe")!.srcdoc).not.toContain("nowen-interactive");
    expect(host.textContent).toContain("htmlPlayground.trust");
    await act(async () => host.querySelector("button")!.click());
    const frame = document.querySelector("dialog iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toMatch(/\/html-preview-v1\.html$/);
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="htmlPlayground.full"]')!.click());
    expect(document.querySelector("dialog iframe")).toBe(frame);
    expect(document.querySelector('[aria-label="htmlPlayground.exitFull"]')).not.toBeNull();
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(document.querySelector("dialog iframe")).toBe(frame);
    expect(document.querySelector('[aria-label="htmlPlayground.full"]')).not.toBeNull();
    await act(async () => { expect(consumeMobileBack()).toBe(true); });
    expect(document.querySelector("dialog")).toBeNull();
    await act(async () => host.querySelector("button")!.click());
    await render({ ...note, content: page + encodeHtmlLesson("<script>void 0</script>") });
    expect(document.querySelector("dialog")).toBeNull();
    await render(note);
    expect(document.querySelector("dialog")).toBeNull();
    await act(async () => host.querySelector("button")!.click());
    await render({ ...note, id: "other" });
    expect(document.querySelector("dialog")).toBeNull();
    await render(note, true);
    expect(host.querySelector("button")).toBeNull();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it("keeps static presentations scriptless and fails closed for an unreadable source", async () => {
    const note = { id: "static", content: "<html><body>CSS</body></html>", contentFormat: "html" } as Note;
    await act(async () => root.render(<HtmlPreviewPane note={note} onUpdate={vi.fn()} />));
    await act(async () => host.querySelector("button")!.click());
    expect(document.querySelector("dialog iframe")?.getAttribute("sandbox")).toBe("");
    await act(async () => root.render(<HtmlPreviewPane note={{ ...note, content: note.content + "<!--nowen-interactive-v1:!@-->" }} onUpdate={vi.fn()} />));
    await act(async () => host.querySelector("button")!.click());
    expect(document.querySelector("dialog iframe")).toBeNull();
    expect(document.querySelector("dialog [role=alert]")?.textContent).toContain("htmlPlayground.unavailable");
  });

  it("continues rendering full-page clones in a sandboxed iframe without the fragment CSS wrapper", async () => {
    const fullPage = '<!DOCTYPE html><html><head><title>网页克隆</title></head><body><p style="width:980px">完整网页</p></body></html>';
    await act(async () => {
      root.render(<HtmlPreviewPane note={mockNote(fullPage)} onUpdate={vi.fn()} />);
    });
    const iframe = host.querySelector<HTMLIFrameElement>("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("sandbox")).not.toContain("allow-scripts");
    expect(iframe?.getAttribute("srcdoc")).toContain("完整网页");
    expect(host.querySelector(".html-preview-content")).toBeNull();
    // Full-page clones cannot be edited, so they still explain why they are read-only.
    expect(host.textContent).toContain("editor.htmlPreview.fullPageBanner");
  });

  it("isolates a styled fragment without a DOCTYPE in the sandboxed iframe so its CSS cannot leak into the app", async () => {
    const styled = '<style>p.lead{color:#c00}</style><p class="lead">带样式的片段</p><script>alert("unsafe")</script>';
    await act(async () => {
      root.render(<HtmlPreviewPane note={mockNote(styled)} onUpdate={vi.fn()} />);
    });
    const iframe = host.querySelector<HTMLIFrameElement>("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("sandbox")).not.toContain("allow-scripts");
    expect(iframe?.getAttribute("srcdoc")).toContain("p.lead{color:#c00}");
    expect(iframe?.getAttribute("srcdoc")).toContain("带样式的片段");
    expect(iframe?.getAttribute("srcdoc")).not.toContain("unsafe");
    expect(host.querySelector(".html-preview-content")).toBeNull();
  });

  it("tells readers an html-format note must be converted to rich text before editing, in both render modes", async () => {
    await act(async () => {
      root.render(<HtmlPreviewPane note={{ id: "html-fragment", content: "<p>导入的片段</p>", contentFormat: "html" } as Note} onUpdate={vi.fn()} />);
    });
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector(".html-preview-content")?.textContent).toContain("导入的片段");
    expect(host.textContent).toContain("htmlNoteFormat.previewBanner");

    await act(async () => {
      root.render(<HtmlPreviewPane note={{ id: "html-page", content: "<!DOCTYPE html><html><body><p>导入的网页</p></body></html>", contentFormat: "html" } as Note} onUpdate={vi.fn()} />);
    });
    expect(host.querySelector("iframe")).not.toBeNull();
    expect(host.textContent).toContain("htmlNoteFormat.previewBanner");
    expect(host.textContent).not.toContain("editor.htmlPreview.fullPageBanner");
  });

  it("preserves WeChat HTML tables with colspan/rowspan and grid borders in fragment preview", async () => {
    const tableHtml = [
      `<blockquote><p>来源：<a href="https://mp.weixin.qq.com/s/test">https://mp.weixin.qq.com/s/test</a></p></blockquote>`,
      `<table style="width:569px"><tbody>`,
      `<tr><td colspan="4" style="border-color:#888888"><section style="text-align:center"><span>各学段知识点重要程度表</span></section></td></tr>`,
      `<tr><th>知识点</th><th>小学</th><th>初中</th><th>高中</th></tr>`,
      `<tr><td rowspan="2" style="border-color:#888888">数与代数</td><td>⭐⭐⭐⭐⭐</td><td>⭐⭐⭐⭐</td><td>⭐</td></tr>`,
      `<tr><td>4种</td><td>6种</td><td>7种</td></tr>`,
      `</tbody></table>`,
    ].join("");
    await act(async () => {
      root.render(<HtmlPreviewPane note={{ id: "wechat-table", content: tableHtml, contentFormat: "html" } as Note} onUpdate={vi.fn()} />);
    });

    const table = host.querySelector(".html-preview-content table");
    expect(table).not.toBeNull();
    expect(table?.querySelectorAll("tr")).toHaveLength(4);
    expect(table?.querySelector('td[colspan="4"]')?.textContent).toContain("各学段知识点重要程度表");
    expect(table?.querySelector('td[rowspan="2"]')?.textContent).toContain("数与代数");
    expect(table?.querySelectorAll("th")).toHaveLength(4);

    const responsiveStyles = readFileSync(resolve(process.cwd(), "src/components/HtmlPreviewPane.css"), "utf8");
    expect(responsiveStyles).toMatch(/:where\(table\)[\s\S]*?border-collapse:\s*collapse/);
    expect(responsiveStyles).toMatch(/:where\(th, td\)[\s\S]*?border:\s*1px solid/);
  });
});
