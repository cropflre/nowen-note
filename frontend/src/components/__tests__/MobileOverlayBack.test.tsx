import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeMobileBack } from "@/lib/mobileBackNavigation";

const mocks = vi.hoisted(() => ({ getFile: vi.fn(), info: vi.fn(), cancel: vi.fn() }));
vi.mock("@/lib/api", () => ({
  api: { files: { list: async () => ({ items: [{ id: "file-1", filename: "a.bin", mimeType: "application/x-test", size: 1, createdAt: "", url: "/api/attachments/file-1" }], total: 1 }), get: mocks.getFile } },
  resolveAttachmentUrl: (url: string) => url, getCurrentWorkspace: () => "personal", getBaseUrl: () => "/api",
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), info: mocks.info, error: vi.fn(), warning: vi.fn() } }));
vi.mock("react-i18next", async (original) => {
  const t = (key: string) => key;
  return { ...await original<typeof import("react-i18next")>(), useTranslation: () => ({ t }) };
});
vi.mock("@/components/PluginInspector", () => ({ default: () => null }));
vi.mock("@/components/fileExplorer/AssetDescription", () => ({ default: () => null }));
vi.mock("@/components/fileExplorer/AssetTagEditor", () => ({ default: () => null }));
vi.mock("@/lib/voiceMemo", () => ({ voiceMemoScope: () => "scope" }));
vi.mock("@/lib/voiceMemoDraftStore", () => ({ voiceMemoDraftStore: { list: async () => [], put: vi.fn(), remove: vi.fn() }, createVoiceMemoDraft: vi.fn() }));
vi.mock("@/lib/voiceRecorder", () => ({
  VoiceRecorderSession: class {
    state = "idle"; durationMs = 0;
    constructor(private onState: (state: string) => void) {}
    async start() { this.state = "recording"; this.onState(this.state); }
    async cancel() { mocks.cancel(); }
  },
  formatVoiceDuration: () => "00:00", recordedVoiceFile: vi.fn(),
}));
vi.mock("@/lib/mediaCapture", async (original) => ({
  ...await original<typeof import("@/lib/mediaCapture")>(), shouldUseManagedPhotoCapture: () => true,
  openCameraStream: () => new Promise(() => {}), stopCameraStream: vi.fn(),
}));

let root: Root, container: HTMLDivElement;
const render = (node: React.ReactNode) => act(async () => { root.render(node); });
const back = async () => { let handled = false; await act(async () => { handled = consumeMobileBack(); }); return handled; };
const buttonWith = (text: string) => Array.from(document.querySelectorAll("button")).find((button) => button.textContent === text)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.clearAllMocks();
  mocks.getFile.mockReturnValue(new Promise(() => {}));
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("手机返回键只关最上面一层", () => {
  it("附件详情叠在附件面板上时，先关详情再关面板", async () => {
    const { default: Panel } = await import("../NoteAttachmentsPanel");
    const onClose = vi.fn();
    await render(<Panel noteId="note" noteTitle="" onClose={onClose} />);
    await act(async () => { document.querySelector("li")!.click(); });
    // 详情抽屉第一次打开时才下载。
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(document.body.textContent).toContain("attachmentDetail.title");
    }, 5_000);
    expect(await back()).toBe(true);
    expect(document.body.textContent).not.toContain("attachmentDetail.title");
    expect(onClose).not.toHaveBeenCalled();
    expect(await back()).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("媒体面板：手机工具栏按钮能打开，返回键关闭", async () => {
    const { default: Media } = await import("../MediaExperienceBridge");
    await render(<><div data-mobile-editor-format-strip=""><button data-editor-media="image" title="插入图片">img</button></div><Media /></>);
    await act(async () => { buttonWith("img").click(); });
    expect(document.querySelector("[data-nowen-media-sheet=picker]")).not.toBeNull();
    expect(await back()).toBe(true);
    expect(document.querySelector("[data-nowen-media-sheet=picker]")).toBeNull();
    expect(await back()).toBe(false);
  });

  it("录音面板：空闲时关闭，录音中不关闭也不丢录音", async () => {
    const { default: Voice } = await import("../VoiceRecorderSheet");
    await render(<Voice />);
    const request = () => act(async () => { window.dispatchEvent(new CustomEvent("nowen:voice-record", { detail: { noteId: "note", insert: vi.fn() } })); });
    await request();
    expect(await back()).toBe(true);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await request();
    await act(async () => { buttonWith("voice.start").click(); });
    expect(await back()).toBe(true);
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    expect(document.body.textContent).toContain("voice.finish");
    expect(mocks.info).toHaveBeenCalledWith("voice.busy");
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("相机预览：返回键与关闭按钮相同", async () => {
    const { default: Camera } = await import("../CameraCaptureBridge");
    await render(<Camera />);
    const input = document.createElement("input"); input.type = "file"; document.body.append(input);
    await act(async () => { input.click(); });
    expect(document.querySelector('[aria-label="attachmentUi.takePhoto"]')).not.toBeNull();
    expect(await back()).toBe(true);
    expect(document.querySelector('[aria-label="attachmentUi.takePhoto"]')).toBeNull();
    expect(input.isConnected).toBe(false);
  });
});
