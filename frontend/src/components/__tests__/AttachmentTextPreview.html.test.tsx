// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AttachmentPreview from "@/components/attachmentPreview/AttachmentPreview";
import i18n from "@/i18n";
import { sanitizeAttachmentHtmlForPreview } from "@/lib/attachmentHtmlPreview";

vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RESUME_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <style>:root{--ink:#171c24}.page{width:210mm;color:var(--ink)}</style>
</head>
<body>
  <main class="page">
    <h1>个人简历</h1>
    <a href="https://example.com/portfolio">作品集</a>
    <a href="#experience">工作经历</a>
    <img src="data:image/png;base64,iVBORw0KGgo=" alt="avatar">
  </main>
  <script>window.__xss = true;</script>
</body>
</html>`;

function mockResponse(text: string, status = 200) {
  return { ok: true, status, arrayBuffer: async () => new TextEncoder().encode(text).buffer };
}

function mockBytesResponse(bytes: Uint8Array, contentType = "text/html") {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "Content-Type": contentType }),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

describe("HTML attachment preview", () => {
  let host: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    fetchMock = vi.fn().mockResolvedValue(mockResponse(RESUME_HTML));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function renderAttachment(filename = "简历.html", mimeType = "text/html; charset=utf-8", size = RESUME_HTML.length) {
    await act(async () => {
      root.render(<AttachmentPreview url="/api/attachments/html-file" filename={filename} mimeType={mimeType} size={size} />);
    });
    for (let i = 0; i < 20; i++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      if (host.querySelector("iframe") || host.querySelector("pre")) return;
    }
    throw new Error(`HTML preview did not render: ${host.innerHTML}`);
  }

  it("renders .html attachments in a scriptless opaque-origin sandbox iframe with HTML badge", async () => {
    await renderAttachment();

    expect(fetchMock).toHaveBeenCalledWith("/api/attachments/html-file", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const iframe = host.querySelector("iframe");
    expect(iframe).not.toBeNull();
    const sandbox = iframe?.getAttribute("sandbox") || "";
    expect(sandbox).not.toContain("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");
    expect(sandbox).toContain("allow-popups");
    expect(iframe?.getAttribute("referrerpolicy")).toBe("no-referrer");

    const srcDoc = iframe?.getAttribute("srcdoc") || "";
    expect(srcDoc).toContain("个人简历");
    expect(srcDoc).toContain(":root{--ink:#171c24}");
    expect(srcDoc).not.toContain("<script");
    expect(srcDoc).toContain('http-equiv="Content-Security-Policy"');
    expect(srcDoc).toContain("script-src 'none'");

    const badge = host.querySelector(".font-mono");
    expect(badge?.textContent?.trim().toLowerCase()).toBe("html");
    expect(document.querySelector("dialog")).toBeNull();
    const run = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "运行交互")!;
    await act(async () => run.click());
    expect(document.querySelector("dialog iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("switches between rendered HTML view and untouched HTML source without re-fetching", async () => {
    await renderAttachment("resume.htm", "application/octet-stream");

    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect(tabs).toHaveLength(2);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector("iframe")).not.toBeNull();

    await act(async () => { tabs[1].click(); });
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("pre")?.textContent).toBe(RESUME_HTML);
    expect(host.textContent).toContain("折行");

    await act(async () => { tabs[0].click(); });
    expect(host.querySelector("iframe")).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("strips dangerous tags, event handlers, and script URLs while keeping styles and safe links", () => {
    const dirty = `<!doctype html>
    <html>
      <head>
        <base href="https://evil.example/">
        <meta http-equiv="refresh" content="0;url=https://evil.example">
        <style>body { font-family: sans-serif; }</style>
      </head>
      <body onload="alert(1)">
        <script>alert(2)</script>
        <iframe src="https://evil.example"></iframe>
        <object data="https://evil.example/x.swf"></object>
        <img src="data:image/png;base64,abc" onerror="alert(3)">
        <a id="bad" href="  java&#10;script:alert(4)">bad</a>
        <a id="ext" href="https://nowen.example/doc">ext</a>
        <a id="anchor" href="#section-1">anchor</a>
      </body>
    </html>`;

    const clean = sanitizeAttachmentHtmlForPreview(dirty);
    const parsed = new DOMParser().parseFromString(clean, "text/html");

    expect(parsed.querySelector("script")).toBeNull();
    expect(parsed.querySelector("iframe")).toBeNull();
    expect(parsed.querySelector("object")).toBeNull();
    expect(parsed.querySelector("base")).toBeNull();
    expect(parsed.querySelector('meta[http-equiv="refresh"]')).toBeNull();
    expect(parsed.body.hasAttribute("onload")).toBe(false);
    expect(parsed.querySelector("img")?.hasAttribute("onerror")).toBe(false);
    expect(parsed.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,abc");
    expect(parsed.querySelector("#bad")?.hasAttribute("href")).toBe(false);

    const extLink = parsed.querySelector("#ext");
    expect(extLink?.getAttribute("target")).toBe("_blank");
    expect(extLink?.getAttribute("rel")).toBe("noopener noreferrer");

    const anchorLink = parsed.querySelector("#anchor");
    expect(anchorLink?.getAttribute("href")).toBe("#section-1");
    expect(anchorLink?.hasAttribute("target")).toBe(false);

    expect(parsed.querySelector("style")?.textContent).toContain("font-family: sans-serif");
  });

  it("fetches HTML archives up to 20MB in full and only range-limits larger ones to the first 2MB", async () => {
    await renderAttachment("archive.html", "text/html", 3 * 1024 * 1024);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/attachments/html-file", expect.objectContaining({ headers: {} }));
    expect(host.textContent).not.toContain("已截断");

    await act(async () => root.unmount());
    root = createRoot(host);
    fetchMock.mockResolvedValue(mockResponse("<!doctype html><html><body><h1>大文件</h1></body></html>", 206));
    await renderAttachment("large.html", "text/html", 20 * 1024 * 1024 + 1);

    expect(fetchMock).toHaveBeenLastCalledWith("/api/attachments/html-file", expect.objectContaining({
      headers: { Range: "bytes=0-2097151" },
    }));
    expect(host.textContent).toContain("已截断");
    expect(host.textContent).not.toContain("运行交互");
    expect(host.querySelector("iframe")).not.toBeNull();
  });

  it("keeps the 2MB Range guard for non-HTML text attachments", async () => {
    fetchMock.mockResolvedValue(mockResponse("line 1\nline 2", 206));
    await renderAttachment("server.log", "text/plain", 2 * 1024 * 1024 + 1);

    expect(fetchMock).toHaveBeenCalledWith("/api/attachments/html-file", expect.objectContaining({
      headers: { Range: "bytes=0-204799" },
    }));
    expect(host.textContent).toContain("已截断");
  });

  it("decodes GBK HTML via its meta charset instead of rendering mojibake", async () => {
    const ascii = (value: string) => Array.from(value, (char) => char.charCodeAt(0));
    // 「国际法」的 GBK 编码
    const bytes = new Uint8Array([
      ...ascii('<html><head><meta charset="gbk"><title>t</title></head><body><h1>'),
      0xb9, 0xfa, 0xbc, 0xca, 0xb7, 0xa8,
      ...ascii("</h1></body></html>"),
    ]);
    fetchMock.mockResolvedValue(mockBytesResponse(bytes));
    await renderAttachment("gbk.html", "text/html", bytes.length);

    const srcDoc = host.querySelector("iframe")?.getAttribute("srcdoc") || "";
    expect(srcDoc).toContain("国际法");
    expect(srcDoc).not.toContain("\ufffd");
  });

  it("reveals WeChat-style script-hidden content, resolves lazy images and gives the frame a viewport height", async () => {
    const wechat = `<!doctype html><html><head><meta charset="utf-8"></head>
      <body style="display: none;">
        <div class="rich_media_content" id="js_content" style="visibility: hidden;">
          <p>正文段落</p>
          <img data-src="https://mmbiz.qpic.cn/a.png" src="data:image/gif;base64,R0lGOD">
        </div>
      </body></html>`;
    fetchMock.mockResolvedValue(mockResponse(wechat));
    await renderAttachment("wechat.html", "text/html", wechat.length);

    const iframe = host.querySelector("[data-testid='attachment-html-preview-frame']");
    expect(iframe?.className).toContain("h-[60vh]");
    expect(iframe?.className).toContain("min-h-[400px]");
    const parsed = new DOMParser().parseFromString(iframe?.getAttribute("srcdoc") || "", "text/html");
    expect(parsed.body.getAttribute("style") || "").not.toContain("display");
    expect(parsed.querySelector("style[data-nowen-preview-reveal]")?.textContent).toContain("#js_content");
    expect(parsed.querySelector("img")?.getAttribute("src")).toBe("https://mmbiz.qpic.cn/a.png");
    expect(parsed.querySelector('meta[name="referrer"]')?.getAttribute("content")).toBe("no-referrer");
    expect(host.querySelector("[role='status']")).toBeNull();
  });

  it("explains script-only pages instead of showing a silent blank frame", async () => {
    const spa = `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/app.js"></script></body></html>`;
    fetchMock.mockResolvedValue(mockResponse(spa));
    await renderAttachment("app.html", "text/html", spa.length);

    const notice = host.querySelector("[role='status']");
    expect(notice?.textContent).toContain("页面没有可直接显示的静态内容");
    await act(async () => notice?.querySelector("button")?.click());
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("pre")?.textContent).toBe(spa);
  });
});
