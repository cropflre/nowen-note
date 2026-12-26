// @vitest-environment jsdom

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { saveAs } from "file-saver";
import { exportNoteImageDetailed } from "@/lib/noteImageExportCore";

const mocks = vi.hoisted(() => ({
  html2canvas: vi.fn(),
  isAndroidNative: vi.fn(() => false),
  isHarmonyNative: vi.fn(() => false),
  saveBlobToSystemFile: vi.fn(),
  saveImageToGalleryDetailed: vi.fn(),
}));
vi.mock("html2canvas", () => ({ default: mocks.html2canvas }));
vi.mock("file-saver", () => ({ saveAs: vi.fn() }));
vi.mock("@/lib/nativeImageSave", () => ({
  isAndroidNative: mocks.isAndroidNative,
  saveImageToGalleryDetailed: mocks.saveImageToGalleryDetailed,
  isHarmonyNative: mocks.isHarmonyNative,
  saveBlobToSystemFile: mocks.saveBlobToSystemFile,
  shareNativeFiles: vi.fn(),
}));

beforeAll(async () => { await i18n.changeLanguage("zh-CN"); });

const note = {
  id: "note-777",
  title: "正文与坏图",
  content: "正文仍需导出\n\n![坏图](https://example.invalid/missing.png)",
  contentText: "正文仍需导出",
  contentFormat: "markdown",
};

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mocks.html2canvas.mockReset();
  mocks.isAndroidNative.mockReset().mockReturnValue(false);
  mocks.isHarmonyNative.mockReset().mockReturnValue(false);
  mocks.saveBlobToSystemFile.mockReset();
  mocks.saveImageToGalleryDetailed.mockReset();
  vi.mocked(saveAs).mockClear();
});

function renderCanvas(): HTMLCanvasElement {
  const pixels = new Uint8ClampedArray(40 * 40 * 4).fill(255);
  pixels.fill(0, 40, 80);
  return {
    width: 40,
    height: 40,
    getContext: () => ({ getImageData: () => ({ data: pixels }) }),
    toBlob: (callback: BlobCallback) => callback(new Blob(["raster"], { type: "image/png" })),
  } as unknown as HTMLCanvasElement;
}

function prepareMocks() {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("missing", { status: 404 })));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0));
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1);
  mocks.html2canvas.mockImplementation(async (clone: HTMLElement) => {
    expect(clone.querySelector(".nowen-note-image-export-body")?.textContent).toContain("正文仍需导出");
    expect(clone.querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    return renderCanvas();
  });
}

describe("note image export failure routing", () => {
  it.each([
    { response: { canceled: true }, expected: { ok: false, canceled: true } },
    { response: { success: true, uri: "file://saved.png" }, expected: { ok: true, displayPath: "file://saved.png" } },
    { response: new Error("write failed"), expected: { ok: false, error: "write failed" } },
  ])("uses the Harmony picker and reports the native save result", async ({ response, expected }) => {
    prepareMocks();
    mocks.isHarmonyNative.mockReturnValue(true);
    if (response instanceof Error) mocks.saveBlobToSystemFile.mockRejectedValue(response);
    else mocks.saveBlobToSystemFile.mockResolvedValue(response);

    const result = await exportNoteImageDetailed(note, { format: "png", destination: "download" });

    expect(result).toMatchObject({ destination: "files", ...expected });
    expect(mocks.saveBlobToSystemFile).toHaveBeenCalledWith(expect.objectContaining({ mimeType: "image/png" }));
    expect(saveAs).not.toHaveBeenCalled();
  });

  it("keeps the body and reports a failed external image while saving PNG", async () => {
    prepareMocks();

    const result = await exportNoteImageDetailed(note, { format: "png", destination: "download" });

    expect(result.ok).toBe(true);
    expect(result.failedResources).toEqual(expect.arrayContaining([
      expect.objectContaining({ src: "https://example.invalid/missing.png", reason: "HTTP 404" }),
    ]));
    expect(result.warnings.join(" ")).toContain("占位图");
    expect(saveAs).toHaveBeenCalledOnce();
  });

  it("does not report Android gallery success when native saving fails", async () => {
    prepareMocks();
    mocks.isAndroidNative.mockReturnValue(true);
    mocks.saveImageToGalleryDetailed.mockRejectedValue(new Error("gallery unavailable"));

    const result = await exportNoteImageDetailed(note, { format: "png", destination: "gallery" });

    expect(result).toMatchObject({ ok: false, error: "gallery unavailable" });
    expect(saveAs).not.toHaveBeenCalled();
  });
});

describe("note image export task items", () => {
  it("renders Markdown task states as checkboxes in the image body", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0));
    let items: { checked: boolean | null; nested: number }[] = [];
    mocks.html2canvas.mockImplementation(async (clone: HTMLElement) => {
      items = Array.from(clone.querySelectorAll('.nowen-note-image-export-body li[data-type="taskItem"]'), (item) => ({
        checked: item.querySelector(':scope > label > input[type="checkbox"]')?.hasAttribute("checked") ?? null,
        nested: item.querySelectorAll(':scope > div > ul[data-type="taskList"] > li').length,
      }));
      return renderCanvas();
    });

    const result = await exportNoteImageDetailed({
      id: "note-tasks",
      title: "任务导出",
      content: "- [ ] 待补充\n- [x] 已完成\n  - [ ] 子任务",
      contentText: "待补充 已完成 子任务",
      contentFormat: "markdown",
    }, { format: "png", destination: "download" });

    expect(result.ok).toBe(true);
    expect(items).toEqual([
      { checked: false, nested: 0 },
      { checked: true, nested: 1 },
      { checked: false, nested: 0 },
    ]);
  });
});
