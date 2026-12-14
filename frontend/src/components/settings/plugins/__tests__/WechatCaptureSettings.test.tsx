import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ status: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), collect: vi.fn(), clip: vi.fn(), retry: vi.fn(), configuration: vi.fn(), configure: vi.fn() }));
vi.mock("@/lib/pluginApi", () => ({ wechatCaptureApi: mocks, PLUGIN_CONTRIBUTIONS_CHANGED_EVENT: "plugin-changed" }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }) }));
import { WechatCaptureSettings } from "../WechatCaptureSettings";

describe("WeChat inbox", () => {
  let root: Root, host: HTMLDivElement;
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks(); mocks.status.mockResolvedValue({ ready: false, pluginReady: true, connected: false, notebookId: null, items: [] });
    mocks.connect.mockResolvedValue({ qrUrl: "https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=real-api-ticket", expiresAt: Date.now() + 600000 });
    mocks.collect.mockResolvedValue({ accepted: 2, duplicates: 1 }); mocks.retry.mockResolvedValue({ success: true });
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  const render = async () => { await act(async () => root.render(<WechatCaptureSettings />)); };
  const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;
  const fill = async (text: string) => {
    const textarea = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const submit = async () => {
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  };
  it("offers capture without secret fields, QR codes, or session parameters", async () => {
    await render();
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelectorAll('input[type="password"]')).toHaveLength(0);
    expect(host.querySelectorAll("textarea")).toHaveLength(1);
    expect(host.textContent).not.toContain("wechatAssistant.connect");
    expect(host.textContent).toContain("wechatCapture.accountHelp");
    expect(mocks.configuration).not.toHaveBeenCalled();
  });
  it("submits links without notebook IDs or tags and catches failed requests", async () => {
    await render();
    const text = "公众号文章 https://mp.weixin.qq.com/s/one?key=session\nhttps://mp.weixin.qq.com/s/two";
    await fill(text);
    await submit();
    expect(mocks.collect).toHaveBeenCalledWith("https://mp.weixin.qq.com/s/one\nhttps://mp.weixin.qq.com/s/two");
    expect(host.querySelector("[role=status]")).not.toBeNull();
    mocks.collect.mockRejectedValueOnce(new Error("采集失败"));
    await fill(text);
    await submit();
    expect(host.querySelector("[role=alert]")?.textContent).toBe("采集失败");
    expect(host.querySelector("textarea")?.value).toBe(text);
  });
  it.each([
    ["公众号首页 https://mp.weixin.qq.com/mp/profile_ext", "wechatCapture.linkMissing"],
    [Array.from({ length: 21 }, (_, index) => `https://mp.weixin.qq.com/s/article-${index}`).join("\n"), "wechatCapture.tooManyLinks"],
  ])("rejects unsupported input with a specific hint (%s)", async (text, hint) => {
    await render();
    await fill(text);
    await submit();
    expect(host.querySelector("[role=alert]")?.textContent).toBe(hint);
    expect(mocks.collect).not.toHaveBeenCalled();
  });
  it("preserves manually entered links when the clipboard is empty or unreadable", async () => {
    const readText = vi.fn().mockResolvedValueOnce("plain text").mockRejectedValueOnce(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { readText } });
    await render();
    const text = "https://mp.weixin.qq.com/s/article";
    await fill(text);
    await act(async () => button("wechatCapture.readClipboard").click());
    expect(host.querySelector("[role=alert]")?.textContent).toBe("wechatCapture.clipboardNoLinks");
    await act(async () => button("wechatCapture.readClipboard").click());
    expect(host.querySelector("[role=alert]")?.textContent).toBe("wechatCapture.clipboardUnreadable");
    expect(host.querySelector("textarea")?.value).toBe(text);
  });
  it("offers pasted body recovery for a verification failure and keeps failed saves editable", async () => {
    const url = "https://mp.weixin.qq.com/s/verified-article";
    mocks.status.mockResolvedValue({ pluginReady: true, items: [{
      id: "blocked", url: `${url}?key=redacted-fixture`, status: "failed",
      createdAt: "2026-12-11T01:00:00Z", error: "微信要求完成访问验证，当前请求未取得文章正文。", source: "link",
    }] });
    await render();
    expect(host.textContent).toContain("wechatCapture.verificationBlocked");
    expect(button("wechatAssistant.retry")).toBeUndefined();
    expect(host.querySelector("a")?.getAttribute("href")).toBe(url);
    await act(async () => button("wechatCapture.pasteBody").click());

    const form = host.querySelectorAll("form")[1];
    const textarea = form.querySelector("textarea")!;
    const body = "原文标题\n\n带 <字样> 的正文。";
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, body);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    mocks.clip.mockRejectedValueOnce(new Error("保存未完成"));
    await act(async () => button("wechatCapture.manualSave").click());
    expect(form.querySelector("[role=alert]")?.textContent).toBe("保存未完成");
    expect(textarea.value).toBe(body);

    mocks.clip.mockResolvedValueOnce({ duplicate: false, note: { id: "saved", title: "原文标题" } });
    await act(async () => button("wechatCapture.manualSave").click());
    expect(mocks.clip).toHaveBeenLastCalledWith({ url, title: "原文标题", html: "<p>原文标题</p><p>带 &lt;字样&gt; 的正文。</p>" });
    expect(host.querySelectorAll("form")).toHaveLength(1);
    expect(host.textContent).toContain("wechatCapture.manualSaved");
  });
  it("polls while queued to show capture results", async () => {
    vi.useFakeTimers();
    mocks.status.mockResolvedValue({ ready: true, pluginReady: true, connected: true, items: [{ id: "pending", url: "https://mp.weixin.qq.com/s/pending", status: "queued", createdAt: new Date().toISOString(), note: null, error: null }] });
    await render(); expect(mocks.status).toHaveBeenCalledOnce();
    mocks.status.mockResolvedValue({ ready: true, pluginReady: true, connected: true, items: [{ id: "new", url: "https://example.com/new", status: "completed", createdAt: new Date().toISOString(), note: { id: "new-note", title: "新收到的文章" }, error: null }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(mocks.status).toHaveBeenCalledTimes(2); expect(host.textContent).toContain("新收到的文章");
  });
  it("groups articles by account ID and filters legacy entries separately", async () => {
    const item = { status: "completed", createdAt: "2026-12-11T01:00:00Z", error: null };
    mocks.status.mockResolvedValue({ pluginReady: true, items: [
      { ...item, id: "one", url: "https://mp.weixin.qq.com/s/one", accountId: "account-1", note: { id: "note-1", title: "第一篇技巧" } },
      { ...item, id: "two", url: "https://mp.weixin.qq.com/s/two", accountId: "account-1", accountName: "笔记技巧", source: "browser", note: { id: "note-2", title: "第二篇技巧" } },
      { ...item, id: "three", url: "https://mp.weixin.qq.com/s/three", accountId: "account-2", accountName: "资料整理", note: { id: "note-3", title: "整理索引" } },
      { ...item, id: "legacy", url: "https://mp.weixin.qq.com/s/legacy", note: { id: "note-4", title: "旧文章" } },
    ] });
    await render();
    const groups = [...host.querySelectorAll("h5")].map((heading) => heading.textContent);
    expect(groups).toEqual(["笔记技巧", "资料整理", "wechatCapture.unknownAccount"]);
    const filter = host.querySelector<HTMLSelectElement>('select[aria-label="wechatCapture.filterByAccount"]')!;
    await act(async () => {
      filter.value = "id:account-1";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.textContent).toContain("第一篇技巧");
    expect(host.textContent).toContain("第二篇技巧");
    expect(host.textContent).not.toContain("整理索引");
    expect(host.textContent).not.toContain("旧文章");

    await act(async () => {
      filter.value = "unknown";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.textContent).toContain("旧文章");
    expect(host.textContent).not.toContain("第一篇技巧");
  });
  it("refreshes the inbox when the browser tab becomes visible again", async () => {
    await render();
    expect(mocks.status).toHaveBeenCalledOnce();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(mocks.status).toHaveBeenCalledOnce();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(mocks.status).toHaveBeenCalledTimes(2);
  });
  it("shows per-article status with retry and opens the completed note", async () => {
    const noteId = "550e8400-e29b-41d4-a716-446655440000";
    mocks.status.mockResolvedValue({ ready: false, pluginReady: true, connected: false, items: [
      { id: "failed", url: "https://example.com/failed", status: "failed", createdAt: new Date().toISOString(), note: null, error: "正文无法读取" },
      { id: "clip", url: "https://mp.weixin.qq.com/s/clip", status: "failed", createdAt: new Date().toISOString(), note: null, error: null, source: "browser" },
      { id: "done", url: "https://example.com/done", status: "completed", createdAt: new Date().toISOString(), note: { id: noteId, title: "文章标题" }, error: null },
    ] }); await render(); expect(host.textContent).toContain("正文无法读取");
    expect(host.textContent).toContain("wechatCapture.retryFromBrowser");
    expect([...host.querySelectorAll("button")].filter((item) => item.textContent === "wechatAssistant.retry")).toHaveLength(1);
    await act(async () => button("wechatAssistant.retry").click()); expect(mocks.retry).toHaveBeenCalledWith("failed");
    const open = vi.fn();
    window.addEventListener("nowen:open-note-link", open, { once: true });
    await act(async () => button("wechatAssistant.open").click());
    expect(open.mock.calls[0][0].detail).toMatchObject({ noteId });
  });
});
