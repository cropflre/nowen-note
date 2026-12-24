// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/core", async (load) => ({
  ...await load<typeof import("@capacitor/core")>(),
  Capacitor: { getPlatform: () => "web", isNativePlatform: () => false, convertFileSrc: (value: string) => value },
}));
vi.mock("@/lib/api", async () => {
  const bridge = await import("@/lib/noteAttachmentAccessBridge");
  return {
    getBaseUrl: () => "/api",
    getServerUrl: () => "",
    resolveAttachmentUrl: (value: string | null | undefined) => bridge.resolveAttachmentAccessUrl(value || ""),
  };
});
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

import { MotionPhotoOverlay } from "@/components/MotionPhotoOverlay";
import { AttachmentNoteContext, useAttachmentImageRenderSource } from "@/hooks/useAttachmentImageRenderSource";
import { installNoteAttachmentAccessBridge, resetAttachmentAccessStateForTests } from "@/lib/noteAttachmentAccessBridge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const id = "123e4567-e89b-42d3-a456-426614174216";
const path = `/api/attachments/${id}`;
const transport = vi.fn();
let refusal: () => Response;
let signature: () => string;

/** 与正文图片相同的组合：图片自己取地址，动态照片标记另外探测一次元数据。 */
function Photo() {
  const image = useAttachmentImageRenderSource(path);
  return (
    <span data-error={image.error ? "1" : "0"} data-loading={image.loading ? "1" : "0"}>
      {image.renderSrc && !image.error && <img key={image.renderKey} src={image.renderSrc} onError={image.onError} />}
      <MotionPhotoOverlay source={path} />
    </span>
  );
}

describe("附件拿不到时请求次数有上限", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    window.fetch = transport;
    installNoteAttachmentAccessBridge();
  });
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", undefined);
    resetAttachmentAccessStateForTests();
    localStorage.setItem("nowen-token", "jwt-token");
    signature = () => "same";
    transport.mockReset();
    transport.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
      if (url.pathname.endsWith("/attachments/access/urls")) {
        return Response.json({ urls: { [id]: `${path}?exp=2000000000&sig=${signature()}&scope=v2.scope` } });
      }
      return refusal();
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  async function open() {
    await act(async () => root.render(<AttachmentNoteContext.Provider value="note-1"><Photo /></AttachmentNoteContext.Provider>));
    // 浏览器里每次换地址都会重新加载并报错，这里手动补上这一步。
    for (let round = 0; round < 40; round += 1) {
      await act(async () => {
        host.querySelector("img")?.dispatchEvent(new Event("error"));
        await new Promise((resolve) => setTimeout(resolve, 2));
      });
    }
  }
  const signings = () => transport.mock.calls.filter(([input]) => String(input).includes("/access/urls")).length;
  const state = () => ({ ...host.querySelector<HTMLElement>("[data-error]")!.dataset });

  it("服务器上的文件缺失时提示加载失败，不会反复换签重试", async () => {
    refusal = () => Response.json({ error: "attachment file missing" }, { status: 404 });
    await open();
    expect(signings()).toBeLessThanOrEqual(2);
    expect(transport.mock.calls.length).toBeLessThanOrEqual(5);
    expect(state()).toEqual({ error: "1", loading: "0" });
  });

  it("服务器一直给出同一个被拒的签名时只重试一次", async () => {
    refusal = () => Response.json({ error: "签名无效或已过期", code: "INVALID_SIGNATURE" }, { status: 403 });
    await open();
    expect(signings()).toBeLessThanOrEqual(3);
    expect(transport.mock.calls.length).toBeLessThanOrEqual(8);
    expect(state()).toEqual({ error: "1", loading: "0" });
  });
});
