import i18n from "@/i18n";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ footerText: "", pageWidth: "standard", bannerEnabled: false, bannerImage: "" }));
vi.mock("@/hooks/useSiteSettings", () => ({
  useSiteSettings: () => ({ siteConfig: { shareFooterText: mocks.footerText, sharePageWidth: mocks.pageWidth, shareBannerEnabled: mocks.bannerEnabled, shareBannerImage: mocks.bannerImage } }),
}));
vi.mock("@/components/TiptapEditor", () => ({ default: () => null }));

import { api } from "@/lib/api";
import SharedNoteView from "../SharedNoteView";
import SharedMindMapPreview from "../SharedMindMapPreview";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("分享页底部标识", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    mocks.pageWidth = "standard";
    mocks.bannerEnabled = false;
    mocks.bannerImage = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.spyOn(api, "getMe").mockRejectedValue(new Error("未登录"));
    vi.spyOn(api, "getShareInfo").mockResolvedValue({
      id: "share-1", noteTitle: "分享测试", permission: "view", needPassword: false,
      ownerName: "作者", expiresAt: null, createdAt: "2026-10-08T00:00:00Z",
    });
    vi.spyOn(api, "getSharedContent").mockResolvedValue({
      title: "分享测试", content: "正文", contentText: "正文", contentFormat: "markdown", permission: "view",
      updatedAt: "2026-10-08T00:00:00Z", version: 1,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("localizes the actual shared note reader and diagram labels in all five locales without refetching or changing shared content", async () => {
    mocks.footerText = "";
    vi.mocked(api.getShareInfo).mockResolvedValue({
      id: "share-1", noteTitle: "真实共享笔记", permission: "comment", needPassword: false,
      ownerName: "真实作者", expiresAt: null, createdAt: "2026-10-08T00:00:00Z",
    });
    vi.mocked(api.getSharedContent).mockResolvedValue({
      title: "真实共享笔记", content: "# 章节正文", contentText: "章节正文", contentFormat: "markdown", permission: "comment",
      updatedAt: "2026-10-08T00:00:00Z", version: 1,
    });
    const comments = vi.spyOn(api, "getSharedComments").mockResolvedValue([]);
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    const initialInfoCalls = vi.mocked(api.getShareInfo).mock.calls.length;
    const initialContentCalls = vi.mocked(api.getSharedContent).mock.calls.length;
    const initialCommentsCalls = comments.mock.calls.length;
    for (const locale of ["zh-CN", "zh-TW", "en", "ja", "ko"]) {
      await act(async () => i18n.changeLanguage(locale));
      const t = i18n.getFixedT(locale);
      expect(host.textContent).toContain(t("sharedReader.canComment"));
      expect(host.textContent).toContain("真实共享笔记");
      expect(host.textContent).toContain("章节正文");
      expect(host.textContent).toContain(t("sharedReader.sharedBy", { name: "真实作者" }));
      expect(host.querySelector("footer")?.textContent).toContain(t("sharedReader.footer"));
      expect(host.querySelector(".shared-note-outline")?.textContent).toContain(t("sharedReader.outline"));
      await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${t("sharedReader.toggleComments")}"]`)!.click());
      expect(host.textContent).toContain(t("sharedReader.noComments"));
      expect(host.querySelector(`input[placeholder="${t("sharedReader.commentPrompt")}"]`)).not.toBeNull();
      await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${t("sharedReader.toggleComments")}"]`)!.click());
    }
    expect(api.getShareInfo).toHaveBeenCalledTimes(initialInfoCalls);
    expect(api.getSharedContent).toHaveBeenCalledTimes(initialContentCalls);
    expect(comments).toHaveBeenCalledTimes(initialCommentsCalls);
  });

  it("localizes password verification prompts and known legacy errors without bypassing verification", async () => {
    vi.mocked(api.getShareInfo).mockResolvedValue({
      id: "share-1", noteTitle: "真实共享笔记", permission: "view", needPassword: true,
      ownerName: "真实作者", expiresAt: null, createdAt: "2026-10-08T00:00:00Z",
    });
    const verify = vi.spyOn(api, "verifySharePassword").mockRejectedValue(new Error("访问凭证错误"));
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(api.getSharedContent).not.toHaveBeenCalled();
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "secret");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === i18n.t("sharedReader.confirmAccess"))!.click());
    expect(verify).toHaveBeenCalledWith("test-token", "secret");
    for (const locale of ["en", "zh-TW", "ja", "ko", "zh-CN"]) {
      await act(async () => i18n.changeLanguage(locale));
      const t = i18n.getFixedT(locale);
      expect(host.textContent).toContain(t("sharedReader.passwordRequired"));
      expect(host.textContent).toContain(t("sharedReader.accessInvalid"));
      expect(host.textContent).toContain(t("sharedReader.noteSharedBy", { name: "真实作者" }));
      expect(input.placeholder).toBe(t("sharedReader.passwordPlaceholder"));
    }
    expect(api.getSharedContent).not.toHaveBeenCalled();
  });

  it("localizes shared mindmap controls and retains node data", async () => {
    const data = JSON.stringify({ root: { id: "root", text: "真实节点", children: [{ id: "child", text: "原始子节点", children: [] }] } });
    const onSave = vi.fn();
    await act(async () => root.render(<SharedMindMapPreview data={data} title="真实脑图" editable onSave={onSave} />));
    for (const locale of ["zh-CN", "zh-TW", "en", "ja", "ko"]) {
      await act(async () => i18n.changeLanguage(locale));
      const t = i18n.getFixedT(locale);
      expect(host.textContent).toContain(t("sharedReader.mapEditing"));
      expect(host.textContent).toContain(t("sharedReader.mapOutline"));
      expect(host.textContent).toContain(t("sharedReader.nodeCount", { count: 2 }));
      expect(host.querySelector(`button[aria-label="${t("sharedReader.zoomIn")}"]`)).not.toBeNull();
      expect(host.querySelector(`button[aria-label="${t("sharedReader.addChild")}"]`)).not.toBeNull();
      expect([...host.querySelectorAll<HTMLInputElement>("input")].map(i => i.value)).toEqual(["真实脑图", "真实节点", "原始子节点"]);
    }
    expect(onSave).not.toHaveBeenCalled();
  });

  it.each(["", "   "])("空文字 %j 显示默认标识", async (text) => {
    mocks.footerText = text;
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(host.querySelector("footer p")?.textContent).toBe("通过 Nowen Note 分享");
  });

  it("自定义文字按纯文本显示，清空后恢复默认", async () => {
    mocks.footerText = "  <img src=x onerror=alert(1)> 团队知识库  ";
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    const footer = host.querySelector("footer")!;
    expect(footer.querySelector("p")?.textContent).toBe("<img src=x onerror=alert(1)> 团队知识库");
    expect(footer.querySelector("img")).toBeNull();
    // 换成自己的标识也不能去掉许可证要求的源码入口。
    expect(footer.querySelector("a")?.textContent).toBe("项目源码");
    mocks.footerText = "";
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(footer.querySelector("p")?.textContent).toBe("通过 Nowen Note 分享");
  });

  it("横幅默认不显示，开启后位于正文前，关闭或删除立即隐藏", async () => {
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(host.querySelector("[data-shared-note-banner]")).toBeNull();
    mocks.bannerEnabled = true;
    mocks.bannerImage = "data:image/jpeg;base64,aW1hZ2U=";
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    const banner = host.querySelector("[data-shared-note-banner]")!;
    expect(banner.querySelector("img")?.getAttribute("src")).toBe(mocks.bannerImage);
    expect(banner.nextElementSibling?.tagName).toBe("MAIN");
    mocks.bannerEnabled = false;
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(host.querySelector("[data-shared-note-banner]")).toBeNull();
    mocks.bannerEnabled = true; mocks.bannerImage = "";
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(host.querySelector("[data-shared-note-banner]")).toBeNull();
  });

  it.each([["standard", "max-w-4xl"], ["wide", "max-w-6xl"], ["full", "max-w-none"]])("%s 档同步调整正文和页头宽度，恢复标准布局", async (width, className) => {
    mocks.pageWidth = width;
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(host.querySelector("main")?.classList.contains(className)).toBe(true);
    expect(host.querySelector("header > div")?.classList.contains(className)).toBe(true);
    mocks.pageWidth = "standard";
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(host.querySelector("main")?.classList.contains("max-w-4xl")).toBe(true);
  });

  it.each(["wide", "full"])("%s 档保留大纲和可收缩的正文列", async (width) => {
    mocks.pageWidth = width;
    vi.mocked(api.getSharedContent).mockResolvedValue({
      title: "分享测试", content: "# 章节\n正文", contentText: "章节 正文", contentFormat: "markdown", permission: "view",
      updatedAt: "2026-10-08T00:00:00Z", version: 1,
    });
    await act(async () => root.render(<SharedNoteView shareToken="test-token" />));
    expect(host.querySelector("main")?.className).toContain("lg:grid-cols-[minmax(0,1fr)_16rem]");
    expect(host.querySelector(".shared-note-outline")).not.toBeNull();
  });
});
