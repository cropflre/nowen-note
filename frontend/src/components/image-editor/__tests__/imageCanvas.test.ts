import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  exportCanvasToBlob,
  fitCanvasToViewport,
  loadImageAsBitmap,
  renderImageToCanvas,
  type ImageEditTransform,
} from "../imageCanvas";

function mockCanvasApis() {
  const context = {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    restore: vi.fn(),
    rotate: vi.fn(),
    save: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
    configurable: true,
    value(callback: BlobCallback) {
      callback(new Blob(["image"], { type: "image/png" }));
    },
  });
}

function sourceImage(width: number, height: number): CanvasImageSource {
  return {
    width,
    height,
    naturalWidth: width,
    naturalHeight: height,
  } as unknown as CanvasImageSource;
}

describe("imageCanvas", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockCanvasApis();
  });

  it("swaps canvas width and height for 90 degree rotation", () => {
    const transform: ImageEditTransform = { rotate: 90, flipX: false, flipY: false };
    const canvas = renderImageToCanvas({ image: sourceImage(640, 320), transform });

    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(640);
  });

  it("keeps canvas width and height for 180 degree rotation", () => {
    const transform: ImageEditTransform = { rotate: 180, flipX: false, flipY: false };
    const canvas = renderImageToCanvas({ image: sourceImage(640, 320), transform });

    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(320);
  });

  it("fits canvas with one shared scale so the aspect ratio cannot stretch", () => {
    const landscape = fitCanvasToViewport(1920, 1080, 900, 500);
    expect(landscape).not.toBeNull();
    if (!landscape) throw new Error("expected fitted canvas size");
    expect(landscape.width).toBeCloseTo(888.89, 2);
    expect(landscape.height).toBe(500);
    expect(landscape.width / landscape.height).toBeCloseTo(1920 / 1080, 5);
    expect(fitCanvasToViewport(600, 1200, 900, 500)).toEqual({
      width: 250,
      height: 500,
      scale: 500 / 1200,
    });
  });

  it("renders flip transforms without throwing", () => {
    expect(() => {
      renderImageToCanvas({
        image: sourceImage(240, 120),
        transform: { rotate: 0, flipX: true, flipY: true },
      });
    }).not.toThrow();
  });

  it("exports canvas to a blob", async () => {
    const canvas = renderImageToCanvas({
      image: sourceImage(240, 120),
      transform: { rotate: 0, flipX: false, flipY: false },
    });

    await expect(exportCanvasToBlob(canvas)).resolves.toMatchObject({ type: "image/png" });
  });

  it("内嵌在正文里的图片直接解码，页面安全策略不允许请求 data: 地址", async () => {
    const fetchMock = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    const decode = vi.fn(async (source: Blob) => ({ width: source.size, height: 1 }) as ImageBitmap);
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("createImageBitmap", decode);
    try {
      await expect(loadImageAsBitmap(`data:image/png;base64,${btoa("image-bytes")}`)).resolves.toMatchObject({ width: "image-bytes".length });
      expect(decode.mock.calls[0][0].type).toBe("image/png");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
