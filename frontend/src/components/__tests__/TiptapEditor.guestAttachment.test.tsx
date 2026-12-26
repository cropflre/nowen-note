import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/types";

const mocks = vi.hoisted(() => ({
  filesGet: vi.fn(),
  downloadAttachment: vi.fn<[string, string], Promise<void>>().mockResolvedValue(undefined),
  toastError: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  api: {
    aiPrompts: { list: async () => ({ items: [] }) },
    attachments: { upload: vi.fn() },
    files: { get: mocks.filesGet },
  },
  getServerUrl: () => "",
  getCurrentWorkspace: () => null,
  resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/lib/aiConnection", () => ({ useAIConnectionAvailable: () => false }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: {} }) }));
vi.mock("@/hooks/useKeyboardVisible", () => ({ useKeyboardVisible: () => ({ visible: false }) }));
vi.mock("../ResizableImageView", () => ({
  createResizableImageNodeView: () => () => ({ dom: document.createElement("span") }),
}));
vi.mock("@/components/TagInput", () => ({ default: () => null }));
vi.mock("@/components/attachmentDetail/AttachmentDetailDrawer", () => ({ default: () => null }));
vi.mock("@/lib/downloadFile", () => ({ downloadAttachment: mocks.downloadAttachment }));
vi.mock("@/lib/toast", () => ({
  toast: { error: mocks.toastError, success: vi.fn(), info: vi.fn() },
}));

import TiptapEditor from "../TiptapEditor";
import {
  registerAttachmentAccessUrls,
  resetAttachmentAccessStateForTests,
} from "@/lib/noteAttachmentAccessBridge";
import i18n from "@/i18n";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ATTACHMENT_ID = "123e4567-e89b-42d3-a456-426614174000";
const PUBLIC_SIGNED_URL = `/api/attachments/${ATTACHMENT_ID}?exp=2000000000&sig=pub&scope=publication`;

const attachmentLinkContent = (href: string) => JSON.stringify({
  type: "doc",
  content: [{
    type: "paragraph",
    attrs: { blockId: "blk_guest0" },
    content: [{
      type: "text",
      text: "📎 US小型变频器说明书.pdf (3.4 MB)",
      marks: [{ type: "link", attrs: { href } }],
    }],
  }],
});

function makeNote(content: string): Note {
  return {
    id: "public-note",
    userId: "owner",
    notebookId: "book",
    workspaceId: null,
    title: "US小型变频器手册",
    content,
    contentText: "",
    contentFormat: "tiptap-json",
    version: 1,
    tags: [],
    isTrashed: 0,
  } as unknown as Note;
}

describe("公开分享页附件链接不依赖登录态", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.clearAllMocks();
    resetAttachmentAccessStateForTests();
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    Object.defineProperties(Range.prototype, {
      getClientRects: { configurable: true, value: () => [] },
      getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
    });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => null });
    await i18n.changeLanguage("zh-CN");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    resetAttachmentAccessStateForTests();
    vi.unstubAllGlobals();
  });

  async function mountEditor(href: string, isGuest: boolean) {
    await act(async () => {
      root.render(
        <TiptapEditor
          note={makeNote(attachmentLinkContent(href))}
          editable={!isGuest}
          isGuest={isGuest}
          onUpdate={vi.fn()}
        />,
      );
    });
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }
    return container.querySelector(".ProseMirror a") as HTMLAnchorElement;
  }

  it("访客点击 📎 附件链接时使用签发地址下载，而不是请求需要登录的 /api/files/:id", async () => {
    registerAttachmentAccessUrls(
      { [ATTACHMENT_ID]: PUBLIC_SIGNED_URL },
      "https://nas.example/api/public/notebooks/demo",
    );
    const anchor = await mountEditor(`/api/attachments/${ATTACHMENT_ID}`, true);
    expect(anchor).not.toBeNull();

    await act(async () => {
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(mocks.filesGet).not.toHaveBeenCalled();
    expect(mocks.downloadAttachment).toHaveBeenCalledTimes(1);
    const [downloadUrl, filename] = mocks.downloadAttachment.mock.calls[0];
    expect(String(downloadUrl)).toContain(`/api/attachments/${ATTACHMENT_ID}`);
    expect(String(downloadUrl)).toContain("sig=pub");
    expect(String(downloadUrl)).toContain("scope=publication");
    expect(filename).toBe("US小型变频器说明书.pdf");
  });

  it("访客拿不到签名地址时提示刷新，不退回需要登录的详情接口", async () => {
    const anchor = await mountEditor(`/api/attachments/${ATTACHMENT_ID}`, true);
    expect(anchor).not.toBeNull();

    await act(async () => {
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(mocks.filesGet).not.toHaveBeenCalled();
    expect(mocks.downloadAttachment).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith(i18n.t("tiptap.attachmentLinkExpired"));
  });

  it("访客下载失败时提示错误信息", async () => {
    registerAttachmentAccessUrls(
      { [ATTACHMENT_ID]: PUBLIC_SIGNED_URL },
      "https://nas.example/api/public/notebooks/demo",
    );
    mocks.downloadAttachment.mockRejectedValueOnce(new Error("HTTP 403"));
    const anchor = await mountEditor(`/api/attachments/${ATTACHMENT_ID}`, true);
    expect(anchor).not.toBeNull();

    await act(async () => {
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(mocks.toastError).toHaveBeenCalledWith("HTTP 403");
  });

  it("登录用户仍走原有附件详情/预览流程", async () => {
    mocks.filesGet.mockResolvedValue({
      id: ATTACHMENT_ID,
      filename: "US小型变频器说明书.pdf",
      mimeType: "application/pdf",
    });
    const anchor = await mountEditor(`/api/attachments/${ATTACHMENT_ID}`, false);
    expect(anchor).not.toBeNull();

    await act(async () => {
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(mocks.filesGet).toHaveBeenCalledWith(ATTACHMENT_ID);
    expect(mocks.downloadAttachment).not.toHaveBeenCalled();
  });
});
