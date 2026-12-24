// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  revision: 0,
  listener: null as (() => void) | null,
  signedUrl: "",
  platform: "web",
  acquire: vi.fn(() => vi.fn()),
  prepareNative: vi.fn(async () => ({
    uri: "file:///data/user/0/com.nowen.note/cache/attachment-video/video.mp4",
    size: 1024,
  })),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    getPlatform: () => fixture.platform,
    convertFileSrc: (uri: string) => `local:${uri}`,
  },
  registerPlugin: () => ({ prepare: fixture.prepareNative }),
}));

vi.mock("@/lib/noteAttachmentAccessBridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/noteAttachmentAccessBridge")>(),
  subscribeAttachmentAccess: (listener: () => void) => {
    fixture.listener = listener;
    return () => {
      if (fixture.listener === listener) fixture.listener = null;
    };
  },
  getAttachmentAccessSnapshot: () => fixture.revision,
  getAttachmentRenderSource: (raw: string | null | undefined) => ({
    attachmentId: "123e4567-e89b-42d3-a456-426614174216",
    persistentSrc: raw || "",
  }),
  acquireAttachmentRenderUrl: fixture.acquire,
}));

vi.mock("@/lib/api", () => ({
  resolveAttachmentUrl: (src: string) => (
    fixture.signedUrl || `https://note.example.com${src.startsWith("/") ? src : `/${src}`}`
  ),
}));

import {
  getAndroidAttachmentVideoPreparation,
  toAndroidAttachmentVideoUrl,
  useAttachmentVideoRenderSource,
} from "../useAttachmentVideoRenderSource";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const PERSISTED_SRC = "/api/attachments/123e4567-e89b-42d3-a456-426614174216";

function Probe() {
  const source = useAttachmentVideoRenderSource(PERSISTED_SRC);
  return <video data-testid="video" data-render-key={source.renderKey} data-error={source.error?.message || ""} src={source.renderSrc || undefined} />;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  fixture.revision = 0;
  fixture.listener = null;
  fixture.signedUrl = "";
  fixture.platform = "web";
  fixture.acquire.mockClear();
  fixture.prepareNative.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("useAttachmentVideoRenderSource", () => {
  it("prepares signed clear-text Android media as an app-local file", () => {
    const signed = `http://192.168.1.171:3001${PERSISTED_SRC}?exp=123&sig=signed&scope=user`;

    expect(getAndroidAttachmentVideoPreparation(signed, "android")).toEqual({
      attachmentId: "123e4567-e89b-42d3-a456-426614174216",
      url: signed,
    });
    expect(toAndroidAttachmentVideoUrl(signed, "android", "https://localhost")).toBe("");
  });

  it("waits for a signature instead of issuing an unsigned Android media request", () => {
    expect(toAndroidAttachmentVideoUrl(
      `http://192.168.1.171:3001${PERSISTED_SRC}?inline=1`,
      "android",
      "https://localhost",
    )).toBe("");
  });

  it("keeps web, HTTPS and non-attachment media URLs unchanged", () => {
    const signedHttp = `http://192.168.1.171:3001${PERSISTED_SRC}?exp=1&sig=s&scope=user`;
    const signedHttps = signedHttp.replace("http://", "https://");

    expect(toAndroidAttachmentVideoUrl(signedHttp, "web", "https://localhost")).toBe(signedHttp);
    expect(toAndroidAttachmentVideoUrl(signedHttps, "android", "https://localhost")).toBe(signedHttps);
    expect(toAndroidAttachmentVideoUrl(
      "http://192.168.1.171:3001/public/video.mp4",
      "android",
      "https://localhost",
    )).toBe("http://192.168.1.171:3001/public/video.mp4");
  });

  it("waits for the Android native cache and then renders its local file", async () => {
    fixture.platform = "android";
    fixture.signedUrl = `http://192.168.1.171:3001${PERSISTED_SRC}?exp=123&sig=signed&scope=user`;

    await act(async () => {
      root.render(<Probe />);
    });

    expect(fixture.prepareNative).toHaveBeenCalledWith({
      attachmentId: "123e4567-e89b-42d3-a456-426614174216",
      url: fixture.signedUrl,
    });
    expect(host.querySelector("video")?.getAttribute("src"))
      .toBe("local:file:///data/user/0/com.nowen.note/cache/attachment-video/video.mp4");
  });

  it("手机上已经存在本机的视频和录音直接播放，不等服务器签名", async () => {
    fixture.platform = "android";
    fixture.signedUrl = `https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/2d0f97ea2fe2242c/123e4567-e89b-42d3-a456-426614174216`;
    await act(async () => { root.render(<Probe />); });
    expect(host.querySelector("video")?.getAttribute("src")).toBe(fixture.signedUrl);
    expect(host.querySelector("video")?.dataset.error).toBe("");
    expect(fixture.prepareNative).not.toHaveBeenCalled();
  });

  it("retries an Android HTTP video through Nowen when native HTTP cannot follow the S3 redirect", async () => {
    fixture.platform = "android";
    fixture.signedUrl = `http://192.168.1.171:3001${PERSISTED_SRC}?exp=123&sig=signed&scope=user`;
    fixture.prepareNative.mockRejectedValueOnce(new Error("Attachment response status 302"));
    await act(async () => root.render(<Probe />));
    expect(fixture.prepareNative).toHaveBeenCalledTimes(2);
    expect(fixture.prepareNative).toHaveBeenLastCalledWith(expect.objectContaining({ url: fixture.signedUrl + "&proxy=1" }));
    expect(host.querySelector("video")?.getAttribute("src")).toContain("local:file:");
  });

  it("原生动态缓存失败时暴露错误，照片可返回静态封面", async () => {
    fixture.platform = "android";
    fixture.signedUrl = `http://192.168.1.171:3001${PERSISTED_SRC}?exp=123&sig=signed&scope=user&variant=motion`;
    fixture.prepareNative.mockRejectedValueOnce(new Error("动态缓存失败"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await act(async () => root.render(<Probe />));
    expect(host.querySelector("video")?.getAttribute("src")).toBeNull();
    expect(host.querySelector("video")?.getAttribute("data-error")).toBe("动态缓存失败");
  });

  it("switches to a late signed URL without downloading the whole video as a blob", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await act(async () => {
      root.render(<Probe />);
    });

    expect(host.querySelector("video")?.getAttribute("src")).toBeNull();
    expect(host.querySelector("video")?.getAttribute("data-error")).toContain("未获取到附件授权");
    expect(fixture.prepareNative).not.toHaveBeenCalled();

    fixture.signedUrl = `${PERSISTED_SRC}?exp=123&sig=signed&scope=user`;
    await act(async () => {
      fixture.revision += 1;
      fixture.listener?.();
    });

    const refreshedVideo = host.querySelector("video");
    expect(refreshedVideo?.getAttribute("src")).toBe(fixture.signedUrl);
    expect(refreshedVideo?.getAttribute("data-render-key")).toBe(fixture.signedUrl);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
