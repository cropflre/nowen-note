import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/react";
import type { TFunction } from "i18next";
import { useImageActions } from "@/components/tiptap/useImageActions";
import type { Note } from "@/types";

const saveAs = vi.hoisted(() => vi.fn());
vi.mock("file-saver", () => ({ saveAs }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.unstubAllGlobals(); });

it("下载正文里内嵌的图片时直接解码，不发请求", async () => {
  // 页面安全策略里 connect-src 不含 data:，真实浏览器一定拒绝。
  const fetchMock = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
  vi.stubGlobal("fetch", fetchMock);
  const editor = {
    isActive: () => true,
    getAttributes: () => ({ src: `data:image/png;base64,${btoa("image-bytes")}`, alt: "截图" }),
    state: { selection: { from: 1 }, doc: { descendants: () => undefined } },
    view: { dom: document.createElement("div") },
  } as unknown as Editor;
  let actions!: ReturnType<typeof useImageActions>;
  const noop = () => undefined;
  function Harness() {
    actions = useImageActions({
      editor, note: { id: "n1" } as Note, editable: true, t: ((key: string) => key) as unknown as TFunction,
      noteRef: { current: { id: "n1" } as Note }, localizingSelectedImage: false, imageEditDialog: null,
      setImageViewer: noop, setLocalizingSelectedImage: noop, setReplacingImage: noop, setImageBubble: noop,
      setImageEditDialog: noop, setImageSizeMenuOpen: noop,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => { root.render(<Harness />); });
  await act(async () => { await actions.handleDownloadSelectedImage(); });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(saveAs).toHaveBeenCalledTimes(1);
  const [blob, filename] = saveAs.mock.calls[0] as [Blob, string];
  expect(blob.type).toBe("image/png");
  expect(blob.size).toBe("image-bytes".length);
  expect(filename).toMatch(/\.png$/);
  await act(async () => { root.unmount(); });
});
