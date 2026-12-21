// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Editor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { expect, it, vi } from "vitest";
import { AttachmentNoteContext } from "@/hooks/useAttachmentImageRenderSource";
import { createResizableImageNodeView } from "../ResizableImageView";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "zh-CN" } }) }));
vi.mock("../MotionPhotoOverlay", () => ({ MotionPhotoOverlay: () => null }));
vi.mock("@/lib/downloadFile", () => ({ downloadAttachment: vi.fn(async () => undefined) }));

it("renders an independent non-overlapping placeholder card when an image fails to load", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const editor = new Editor({
    editable: true,
    extensions: [
      StarterKit,
      Image.extend({ addNodeView: createResizableImageNodeView }).configure({ inline: true }),
    ],
    content: '<ul><li><p><img src="/broken-empty-alt.jpg" alt=""><img src="/broken-named.jpg" alt="IMG_20261216_194155.jpg"></p></li></ul>',
  });

  try {
    await act(async () => {
      root.render(
        <AttachmentNoteContext.Provider value="note-1">
          <EditorContent editor={editor} />
        </AttachmentNoteContext.Provider>,
      );
    });

    const images = [...host.querySelectorAll<HTMLImageElement>(".resizable-image-wrapper img")];
    expect(images).toHaveLength(2);
    await act(async () => {
      for (const img of images) {
        img.dispatchEvent(new Event("error"));
      }
    });

    // 加载失败后不再保留底层破损 <img>，避免浏览器裂图 alt 文本与提示文案重叠
    expect(host.querySelectorAll(".resizable-image-wrapper img")).toHaveLength(0);

    const cards = [...host.querySelectorAll<HTMLElement>('[data-image-load-error="true"]')];
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card.style.position).not.toBe("absolute");
      expect(card.style.display).toBe("inline-flex");
      expect(card.style.flexDirection).toBe("column");
      expect(card.style.minWidth).toBe("160px");
      expect(card.textContent).toContain("图片加载失败");
      expect(card.textContent).toContain("下载原件");
    }
    expect(cards[1].textContent).toContain("IMG_20261216_194155.jpg");
  } finally {
    await act(async () => root.unmount());
    editor.destroy();
    host.remove();
    vi.unstubAllGlobals();
  }
});
