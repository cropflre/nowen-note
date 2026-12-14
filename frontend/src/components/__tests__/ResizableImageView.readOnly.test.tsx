import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Editor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { expect, it, vi } from "vitest";
import { AttachmentNoteContext } from "@/hooks/useAttachmentImageRenderSource";
import { publishEditorEditable } from "@/lib/editorEditableStore";
import { createResizableImageNodeView } from "../ResizableImageView";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "zh-CN" } }) }));
vi.mock("../MotionPhotoOverlay", () => ({ MotionPhotoOverlay: () => null }));

it("rotates read-only images without document changes and clears temporary angles across notes and editing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const editor = new Editor({
    editable: false,
    extensions: [
      StarterKit,
      Image.extend({ addNodeView: createResizableImageNodeView }).configure({ inline: true }),
    ],
    content: '<p><img src="/same.png" data-image-rotation="90"><img src="/same.png"></p>',
  });
  const snapshot = editor.state.doc;
  const onUpdate = vi.fn();
  const onDocumentClick = vi.fn();
  editor.on("update", onUpdate);
  const renderNote = (noteId: string) => act(async () => root.render(
    <AttachmentNoteContext.Provider value={noteId}>
      <div onClick={onDocumentClick}><EditorContent editor={editor} /></div>
    </AttachmentNoteContext.Provider>
  ));
  const rotationButtons = (wrapper: Element) => wrapper.querySelectorAll<HTMLButtonElement>("button");
  const rotateRight = (wrapper: Element) => act(() => {
    wrapper.querySelector<HTMLButtonElement>('button[aria-label="向右临时旋转 90°"]')!.click();
  });
  const rotateLeft = (wrapper: Element) => act(() => {
    wrapper.querySelector<HTMLButtonElement>('button[aria-label="向左临时旋转 90°"]')!.click();
  });
  const setEditable = (editable: boolean) => act(() => {
    editor.setEditable(editable, false);
    publishEditorEditable(editor);
  });

  try {
    await renderNote("note-1");
    const [first, second] = host.querySelectorAll<HTMLElement>(".resizable-image-wrapper");
    expect(rotationButtons(first)).toHaveLength(2);
    expect(first.dataset.imageRotation).toBe("90");
    rotateRight(first);
    rotateRight(first);
    expect(first.dataset.imageRotation).toBe("270");
    expect(second.dataset.imageRotation).toBe("0");
    rotateLeft(first);
    expect(first.dataset.imageRotation).toBe("180");
    expect(onDocumentClick).not.toHaveBeenCalled();
    act(() => first.querySelector("img")!.click());
    expect(onDocumentClick).toHaveBeenCalledOnce();

    await renderNote("note-2");
    expect(first.dataset.imageRotation).toBe("90");
    rotateRight(first);
    setEditable(true);
    expect(rotationButtons(first)).toHaveLength(0);
    expect(first.dataset.imageRotation).toBe("90");
    setEditable(false);
    expect(rotationButtons(first)).toHaveLength(2);
    expect(first.dataset.imageRotation).toBe("90");
    expect(editor.state.doc).toBe(snapshot);
    expect(onUpdate).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    editor.destroy();
    host.remove();
    vi.unstubAllGlobals();
  }
});
