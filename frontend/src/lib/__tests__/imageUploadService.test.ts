// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  imageUploadHandlers: vi.fn(),
  runImageUploadHandler: vi.fn(),
  getAccessToken: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ api: { attachments: { upload: mocks.upload } }, getServerUrl: () => "" }));
vi.mock("@/lib/toast", () => ({ toast: {} }));
vi.mock("@/lib/authSession", () => ({
  getAccessToken: mocks.getAccessToken,
  fetchWithAuthRefresh: vi.fn(),
}));
vi.mock("@/lib/pluginApi", () => ({
  PLUGIN_CONTRIBUTIONS_CHANGED_EVENT: "nowen:plugin-contributions-changed",
  PLUGIN_IMAGE_UPLOAD_HANDLER_CHANGED_EVENT: "nowen:image-upload-handler-changed",
  pluginApi: {
    imageUploadHandlers: mocks.imageUploadHandlers,
    runImageUploadHandler: mocks.runImageUploadHandler,
  },
}));
import { setLocalRepository, type LocalRepository } from "../localRepository";
import {
  invalidateActiveImageUploadHandlerCache,
  uploadImage,
  uploadPhotoSelection,
} from "../imageUploadService";

describe("Markdown image upload URLs", () => {
  const imageUrl = "https://files.example/api/attachments/123e4567-e89b-42d3-a456-426614174216/image.png";
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateActiveImageUploadHandlerCache();
    mocks.getAccessToken.mockReturnValue("test-token");
    mocks.imageUploadHandlers.mockResolvedValue({ handlers: [], active: null });
    mocks.upload.mockResolvedValue({ id: "image-id", url: "/api/attachments/image-id", imageUrl, filename: "wrong.jpg", mimeType: "image/png", category: "image" });
  });
  afterEach(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  });

  it("inserts the server's absolute URL with the real image extension in Markdown", async () => {
    const result = await uploadImage({ file: new File(["png"], "wrong.jpg"), filename: "wrong.jpg", noteId: "note", source: "markdown" });
    expect(result.url).toBe(imageUrl);
    expect(result.target).toBe("local");
  });
  it("preserves canonical attachment references for rich text", async () => {
    const result = await uploadImage({ file: new File(["png"], "wrong.jpg"), filename: "wrong.jpg", noteId: "note", source: "editor" });
    expect(result.url).toBe("/api/attachments/image-id");
    expect(result.target).toBe("local");
  });
  it("also uses the named image URL for Markdown photo selection", async () => {
    expect(await uploadPhotoSelection("note", [new File(["png"], "photo.png", { type: "image/png" })], "markdown"))
      .toEqual([{ url: imageUrl, filename: "wrong.jpg" }]);
  });

  it("routes uploads to the active external image upload handler plugin when configured", async () => {
    mocks.imageUploadHandlers.mockResolvedValue({
      handlers: [{ pluginId: "diy.pic", pluginName: "DIY Pic", handlerId: "default", label: "DIY", acceptMimeTypes: ["image/*"], maxFileBytes: 1024 * 1024 }],
      active: { pluginId: "diy.pic", handlerId: "default" },
    });
    mocks.runImageUploadHandler.mockResolvedValue({
      success: true,
      url: "https://img.example.test/abc.png",
      filename: "abc.png",
      executionId: "exec-1",
    });

    const result = await uploadImage({ file: new File(["png"], "pic.png", { type: "image/png" }), filename: "pic.png", noteId: "note", source: "paste" });
    expect(result).toEqual({
      success: true,
      url: "https://img.example.test/abc.png",
      filename: "abc.png",
      target: "plugin",
    });
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.runImageUploadHandler).toHaveBeenCalledWith("diy.pic", "default", expect.objectContaining({
      filename: "pic.png",
      noteId: "note",
      source: "paste",
    }));
  });

  it("does not silently fall back to built-in attachments when the active plugin handler fails", async () => {
    mocks.imageUploadHandlers.mockResolvedValue({
      handlers: [{ pluginId: "diy.pic", pluginName: "DIY Pic", handlerId: "default", label: "DIY", acceptMimeTypes: ["image/*"], maxFileBytes: 1024 * 1024 }],
      active: { pluginId: "diy.pic", handlerId: "default" },
    });
    mocks.runImageUploadHandler.mockRejectedValue(new Error("锁定、加密或受密码保护的笔记不会通过外部图床插件上传图片"));

    const result = await uploadImage({ file: new File(["png"], "pic.png", { type: "image/png" }), filename: "pic.png", noteId: "locked-note", source: "editor" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("图床插件上传失败");
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("rejects plugin upload while offline without falling back to local attachments", async () => {
    mocks.imageUploadHandlers.mockResolvedValue({
      handlers: [{ pluginId: "diy.pic", pluginName: "DIY Pic", handlerId: "default", label: "DIY", acceptMimeTypes: ["image/*"], maxFileBytes: 1024 * 1024 }],
      active: { pluginId: "diy.pic", handlerId: "default" },
    });
    mocks.runImageUploadHandler.mockResolvedValue({
      success: true,
      url: "https://img.example.test/warm.png",
      filename: "warm.png",
      executionId: "exec-warm",
    });
    // Prime cache while online
    await uploadImage({ file: new File(["png"], "warm.png", { type: "image/png" }), filename: "warm.png", noteId: "note", source: "editor" });

    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    const offlineResult = await uploadImage({ file: new File(["png"], "off.png", { type: "image/png" }), filename: "off.png", noteId: "note", source: "editor" });
    expect(offlineResult.success).toBe(false);
    expect(offlineResult.errorCode).toBe("OFFLINE");
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("DCC-003: 手机本机库就绪时断网也能插入图片，启用图床插件时仍拒绝", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    const insert = () => uploadImage({ file: new File(["png"], "a.png"), filename: "a.png", noteId: "note", source: "paste" });
    expect(await insert()).toMatchObject({ success: false, errorCode: "OFFLINE" });
    setLocalRepository({} as LocalRepository);
    try {
      expect(await insert()).toMatchObject({ success: true, url: "/api/attachments/image-id" });
      Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
      mocks.imageUploadHandlers.mockResolvedValue({ handlers: [], active: { pluginId: "p", handlerId: "h" } });
      mocks.runImageUploadHandler.mockResolvedValue({ url: "https://img.example/a.png" });
      await insert();
      Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
      expect(await insert()).toMatchObject({ success: false, errorCode: "OFFLINE" });
      expect(mocks.upload).toHaveBeenCalledTimes(1);
    } finally { setLocalRepository(null); }
  });
});
