import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import NoteAttachmentsPanel from "../NoteAttachmentsPanel";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  copyText: vi.fn(),
  resolveAttachmentUrl: vi.fn((src: string) => `http://127.0.0.1:10001${src}`),
}));

vi.mock("@/lib/api", () => ({
  api: { files: { list: mocks.list } },
  resolveAttachmentUrl: mocks.resolveAttachmentUrl,
}));

vi.mock("@/lib/clipboard", () => ({ copyText: mocks.copyText }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/attachmentDetail/AttachmentDetailDrawer", () => ({ default: () => null }));
vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// 服务器存的是 UTC 时间，不带时区。
const UPLOADED_AT = new Date().toISOString().slice(0, 19).replace("T", " ");

describe("NoteAttachmentsPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    mocks.copyText.mockReset().mockResolvedValue(true);
    mocks.resolveAttachmentUrl.mockClear();
    mocks.list.mockReset().mockResolvedValue({
      items: [{
        id: "attachment-1",
        filename: "新样式链.dotx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
        size: 18 * 1024,
        createdAt: UPLOADED_AT,
        url: "/api/attachments/attachment-1",
      }],
      total: 1,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<NoteAttachmentsPanel noteId="note-1" noteTitle="word文档" onClose={() => {}} />);
    });
    await vi.waitFor(() => {
      expect(container.querySelector('button[title="复制笔记内链接"]')).not.toBeNull();
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("上传时间按当地时间显示，不差出时区", () => {
    const local = new Date(`${UPLOADED_AT.replace(" ", "T")}Z`);
    expect(container.textContent).toContain(`今天 ${String(local.getHours()).padStart(2, "0")}:${String(local.getMinutes()).padStart(2, "0")}`);
  });

  it("复制可写入笔记的相对附件地址，而不是当前后端的绝对地址", async () => {
    const copyButton = container.querySelector('button[title="复制笔记内链接"]') as HTMLButtonElement;

    await act(async () => {
      copyButton.click();
    });

    expect(mocks.copyText).toHaveBeenCalledWith("/api/attachments/attachment-1");
  });
});
