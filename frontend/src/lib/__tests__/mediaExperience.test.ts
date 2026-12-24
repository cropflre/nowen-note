import { describe, expect, it } from "vitest";
import {
  appendDownloadFlag,
  classifyMediaFile,
  dispatchMediaFilesToEditor,
  formatMediaDuration,
  isPreserveSelectionMediaDrop,
  MEDIA_PICKER_ANCHOR_EVENT,
  notifyEditorMediaPickerAnchor,
  prepareMediaFiles,
  type MediaPickerAnchorEventDetail,
} from "@/lib/mediaExperience";

describe("mobile media experience helpers", () => {
  it("classifies image and video files by MIME or extension", () => {
    expect(classifyMediaFile(new File(["x"], "photo.jpg", { type: "" }))).toBe("image");
    expect(classifyMediaFile(new File(["x"], "clip.MP4", { type: "application/octet-stream" }))).toBe("video");
    expect(classifyMediaFile(new File(["x"], "notes.txt", { type: "text/plain" }))).toBeNull();
  });

  it("preflights empty, unsupported and very large files", () => {
    const empty = new File([], "empty.png", { type: "image/png" });
    const unsupported = new File(["x"], "payload.bin", { type: "application/octet-stream" });
    const items = prepareMediaFiles([empty, unsupported]);

    expect(items[0].status).toBe("error");
    expect(items[0].error).toMatch(/文件为空/);
    expect(items[1].error).toMatch(/仅支持图片或视频/);
  });

  it("formats media duration and builds explicit download URLs", () => {
    expect(formatMediaDuration(65.9)).toBe("1:05");
    expect(formatMediaDuration(3661)).toBe("1:01:01");
    const url = appendDownloadFlag("/api/attachments/demo?inline=1&exp=1");
    expect(url).toContain("download=1");
    expect(url).not.toContain("inline=1");
    expect(url).toContain("exp=1");
  });

  it("从面板插入时投放坐标也落在编辑器里，否则富文本编辑器会忽略整次投放", () => {
    const editorDom = document.createElement("div");
    editorDom.className = "ProseMirror";
    editorDom.setAttribute("contenteditable", "true");
    editorDom.getBoundingClientRect = () => DOMRect.fromRect({ x: 16, y: 212, width: 380, height: 229 });
    document.body.appendChild(editorDom);
    let point = { x: 0, y: 0 };
    editorDom.addEventListener("drop", (event) => { point = { x: (event as DragEvent).clientX, y: (event as DragEvent).clientY }; });
    try {
      dispatchMediaFilesToEditor([new File(["img"], "photo.png", { type: "image/png" })], { target: editorDom, preserveSelection: true });
      expect(point.x).toBeGreaterThan(16);
      expect(point.x).toBeLessThan(396);
      expect(point.y).toBeGreaterThan(212);
      expect(point.y).toBeLessThan(441);
    } finally {
      editorDom.remove();
    }
  });

  it("marks toolbar media dispatches with preserveSelection and notifies anchor capture/release", () => {
    const editorDom = document.createElement("div");
    editorDom.className = "ProseMirror";
    editorDom.setAttribute("contenteditable", "true");
    document.body.appendChild(editorDom);

    const actions: Array<MediaPickerAnchorEventDetail["action"]> = [];
    const receivedDrops: boolean[] = [];
    const onAnchor = (event: Event) => {
      actions.push((event as CustomEvent<MediaPickerAnchorEventDetail>).detail.action);
    };
    const onDrop = (event: Event) => {
      receivedDrops.push(isPreserveSelectionMediaDrop(event));
      event.preventDefault();
    };
    editorDom.addEventListener(MEDIA_PICKER_ANCHOR_EVENT, onAnchor);
    editorDom.addEventListener("drop", onDrop);

    try {
      expect(notifyEditorMediaPickerAnchor("capture", editorDom)).toBe(true);
      const file = new File(["img"], "photo.png", { type: "image/png" });
      expect(dispatchMediaFilesToEditor([file], { target: editorDom, preserveSelection: true })).toBe(true);
      expect(dispatchMediaFilesToEditor([file], { target: editorDom })).toBe(true);
      expect(notifyEditorMediaPickerAnchor("release", editorDom)).toBe(true);

      expect(actions).toEqual(["capture", "release"]);
      expect(receivedDrops).toEqual([true, false]);
    } finally {
      editorDom.removeEventListener(MEDIA_PICKER_ANCHOR_EVENT, onAnchor);
      editorDom.removeEventListener("drop", onDrop);
      editorDom.remove();
    }
  });
});
