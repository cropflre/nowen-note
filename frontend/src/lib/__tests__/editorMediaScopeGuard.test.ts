import { describe, expect, it } from "vitest";
import { resolveMediaButtonKind, shouldShieldMediaButton, shouldShieldNonEditorMediaButton } from "@/lib/editorMediaScopeGuard";

describe("editor media scope guard", () => {
  it("shields Diary image buttons from the note-editor media bridge", () => {
    expect(shouldShieldNonEditorMediaButton({
      kind: "image",
      label: "添加图片",
      insideMediaSheet: false,
      insideEditorContext: false,
      insideMarkdownEditorShell: false,
    })).toBe(true);
  });

  it("keeps Tiptap and Markdown editor media buttons managed by the bridge", () => {
    expect(shouldShieldNonEditorMediaButton({
      kind: "image",
      label: "插入图片",
      insideMediaSheet: false,
      insideEditorContext: true,
      insideMarkdownEditorShell: false,
    })).toBe(false);
    expect(shouldShieldNonEditorMediaButton({
      kind: "video",
      label: "插入视频",
      insideMediaSheet: false,
      insideEditorContext: false,
      insideMarkdownEditorShell: true,
    })).toBe(false);
  });

  it("does not interfere with controls inside the media sheet or unrelated icons", () => {
    expect(shouldShieldNonEditorMediaButton({
      kind: "image",
      label: "选择图片",
      insideMediaSheet: true,
      insideEditorContext: false,
      insideMarkdownEditorShell: false,
    })).toBe(false);
    expect(shouldShieldNonEditorMediaButton({
      kind: null,
      label: "上传头像",
      insideMediaSheet: false,
      insideEditorContext: false,
      insideMarkdownEditorShell: false,
    })).toBe(false);
  });

  it("keeps the phone toolbars of both editors and still shields other modules", () => {
    document.body.innerHTML = `
      <div data-mobile-editor-toolbar="compact"><div data-mobile-editor-format-strip="">
        <button id="rich" title="插入图片"><svg class="lucide-image-plus"></svg></button></div></div>
      <div data-markdown-mobile-toolbar="compact"><div data-mobile-editor-format-strip="">
        <button id="markdown" data-editor-media="image" title="插入图片"><svg class="lucide-image"></svg></button>
        <button id="link" data-editor-media="link" title="插入视频链接"><svg class="lucide-film"></svg></button></div></div>
      <div class="diary"><button id="diary" title="添加图片"><svg class="lucide-image-plus"></svg></button></div>
      <div class="task"><button id="task" title="上传视频"><svg class="lucide-film"></svg></button></div>`;
    const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
    expect(["rich", "markdown", "link"].map((id) => shouldShieldMediaButton(button(id)))).toEqual([false, false, false]);
    expect(["diary", "task"].map((id) => shouldShieldMediaButton(button(id)))).toEqual([true, true]);
    expect(resolveMediaButtonKind(button("markdown"))).toBe("image");
    expect(resolveMediaButtonKind(button("link"))).toBeNull();
    document.body.innerHTML = "";
  });
});
