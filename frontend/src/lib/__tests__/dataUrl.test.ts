import { describe, expect, it } from "vitest";
import { dataUrlToBlob } from "../dataUrl";

const read = (blob: Blob) => new Promise<Uint8Array>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(blob);
});

describe("data: 地址解码", () => {
  it("base64 内容逐字节还原，类型保留", async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    const encoded = btoa(String.fromCharCode(...bytes));
    for (const body of [encoded, encodeURIComponent(encoded)]) {
      const blob = dataUrlToBlob(`data:image/png;base64,${body}`);
      expect(blob.type).toBe("image/png");
      expect(Array.from(await read(blob))).toEqual(Array.from(bytes));
    }
  });

  it("文本内容解码合法的 %XX，手写 SVG 里的百分号原样保留", async () => {
    const svg = dataUrlToBlob('data:image/svg+xml;charset=utf-8,<svg width="100%" fill="%23fff">%E5%9B%BE</svg>');
    expect(svg.type).toBe("image/svg+xml;charset=utf-8");
    expect(new TextDecoder().decode(await read(svg))).toBe('<svg width="100%" fill="#fff">图</svg>');
    expect(dataUrlToBlob("data:,a").type).toBe("text/plain");
  });

  it("不是 data: 地址或内容损坏时抛错", () => {
    expect(() => dataUrlToBlob("blob:https://localhost/1")).toThrow();
    expect(() => dataUrlToBlob("data:image/png;base64,%%%")).toThrow();
  });
});
