import { beforeEach, describe, expect, it, vi } from "vitest";

type Progress = { transferId: string; loaded: number; total: number };
const mocks = vi.hoisted(() => ({
  hasPlugin: true, download: vi.fn(), listeners: new Set<(event: Progress) => void>(),
  save: vi.fn(), writes: [] as string[], deleted: [] as string[],
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: {
    writeFile: async ({ path, data }: { path: string; data: string }) => { mocks.writes.push(`${path}=${atob(data)}`); return { uri: "" }; },
    getUri: async ({ path }: { path: string }) => ({ uri: `file:///cache/${path}` }),
    deleteFile: async ({ path }: { path: string }) => { mocks.deleted.push(path); },
  },
}));
vi.mock("../nativeImageSave", () => ({
  isAndroidNative: () => true, isHarmonyNative: () => false, saveBlobToSystemFile: vi.fn(), MediaStoreSave: { saveToDownloads: mocks.save },
}));
vi.mock("../attachmentMediaPlugin", () => ({ attachmentMediaPlugin: {} }));
vi.mock("../attachmentTransferPlugin", () => ({
  getAttachmentTransferPlugin: () => mocks.hasPlugin ? {
    downloadExport: mocks.download,
    addListener: async (_event: string, listener: (event: Progress) => void) => {
      mocks.listeners.add(listener);
      return { remove: async () => { mocks.listeners.delete(listener); } };
    },
  } : null,
}));
vi.mock("../authSession", () => ({ getAccessToken: () => "login-token" }));
vi.mock("../toast", () => ({ toast: mocks.toast }));
vi.mock("i18next", () => ({ default: { t: (key: string) => key } }));
vi.mock("../api", () => ({ getBaseUrl: () => "https://nas.example.test/notes/api", api: {} }));

import { AndroidSaveError, saveServerAndroidFile } from "../androidFileActions";

const PACKAGE = "https://nas.example.test/notes/api/export/nowen-package/jobs/j1/download";
const page = vi.fn();
const native = (answer: Record<string, unknown>) => mocks.download.mockImplementation(async ({ transferId }: { transferId: string }) => ({
  status: 200, body: "", path: `/cache/downloads/${transferId}`, size: 600_000_000, contentType: "application/zip; charset=binary", ...answer,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.hasPlugin = true; mocks.writes.length = 0; mocks.deleted.length = 0; mocks.listeners.clear();
  mocks.save.mockReset().mockResolvedValue({ success: true, canceled: false, uri: "content://downloads/1" });
  page.mockReset().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", page);
});

describe("手机保存服务器上现成的文件", () => {
  it("DCC-008: 几百 MB 的包由系统直接写盘，内容不进页面，取回登录信息、进度和文件名", async () => {
    native({ contentDisposition: `attachment; filename="${encodeURIComponent("全部笔记.nowen.zip")}"` });
    const progress: Array<[number, number]> = [];
    mocks.save.mockImplementation(async () => {
      const { transferId } = mocks.download.mock.calls[0][0];
      expect(mocks.deleted).toEqual([]);
      expect(transferId).toBeTruthy();
      return { success: true, canceled: false, uri: "content://downloads/1" };
    });
    const answer = mocks.download.getMockImplementation()!;
    mocks.download.mockImplementation(async (options: { transferId: string }) => {
      for (const listener of mocks.listeners) {
        listener({ transferId: "别的下载", loaded: 1, total: 2 });
        listener({ transferId: options.transferId, loaded: 300_000_000, total: 600_000_000 });
      }
      return answer(options);
    });

    await expect(saveServerAndroidFile({
      url: PACKAGE, headers: { "X-Folder-Unlock-Tokens": "unlocked" }, waitMs: 600_000, onProgress: (loaded, total) => progress.push([loaded, total]),
    })).resolves.toBe(true);

    const { transferId } = mocks.download.mock.calls[0][0];
    expect(mocks.download).toHaveBeenCalledWith({
      transferId, url: PACKAGE, timeoutMs: 600_000,
      headers: { Authorization: "Bearer login-token", "X-Folder-Unlock-Tokens": "unlocked" },
    });
    expect(mocks.save).toHaveBeenCalledWith({ path: `/cache/downloads/${transferId}`, displayName: "全部笔记.nowen.zip", mimeType: "application/zip" });
    expect(progress).toEqual([[300_000_000, 600_000_000]]);
    expect(page).not.toHaveBeenCalled();
    expect(mocks.writes).toEqual([]);
    expect(mocks.deleted).toEqual([`downloads/${transferId}`]);
    expect(mocks.listeners.size).toBe(0);
  });

  it("用户在系统面板里取消时返回 false，也不提示已保存，临时文件照样删掉", async () => {
    native({});
    mocks.save.mockResolvedValue({ success: false, canceled: true, uri: "" });
    await expect(saveServerAndroidFile({ url: PACKAGE, filename: "a.zip" })).resolves.toBe(false);
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.deleted).toHaveLength(1);
  });

  it("服务器拒绝时带出它给的原因和错误码，不当成网络问题", async () => {
    native({ status: 409, path: undefined, body: JSON.stringify({ error: "导出任务尚未完成", code: "EXPORT_JOB_NOT_READY" }) });
    const failure = await saveServerAndroidFile({ url: PACKAGE }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AndroidSaveError);
    expect(failure).toMatchObject({ message: "导出任务尚未完成", code: "EXPORT_JOB_NOT_READY" });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("手机空间不足和网络中断分别说明，都不报成功", async () => {
    mocks.download.mockRejectedValueOnce({ code: "STORAGE_WRITE_FAILED", message: "Attachment transfer failed" });
    await expect(saveServerAndroidFile({ url: PACKAGE })).rejects.toMatchObject({ message: "androidFiles.NO_SPACE", code: "NO_SPACE" });
    mocks.download.mockRejectedValueOnce(new Error("timeout"));
    await expect(saveServerAndroidFile({ url: PACKAGE })).rejects.toMatchObject({ message: "androidFiles.NETWORK", code: "NETWORK" });
    mocks.save.mockRejectedValueOnce(new Error("write failed: ENOSPC (No space left on device)"));
    native({});
    await expect(saveServerAndroidFile({ url: PACKAGE })).rejects.toMatchObject({ code: "NO_SPACE" });
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("旧安装包没有这项能力、或服务器要求跳转时，退回由页面取回", async () => {
    const answer = () => new Response("PK", { status: 200, headers: { "Content-Type": "application/zip", "Content-Disposition": "attachment; filename=\"a.zip\"" } });
    const fallbacks = [
      () => { mocks.hasPlugin = false; },
      () => { mocks.hasPlugin = true; mocks.download.mockRejectedValue({ code: "UNIMPLEMENTED", message: "\"AttachmentTransfer.downloadExport()\" is not implemented on android" }); },
      () => { native({ status: 302, path: undefined }); },
    ];
    for (const prepare of fallbacks) {
      prepare();
      page.mockResolvedValueOnce(answer());
      await expect(saveServerAndroidFile({ url: PACKAGE })).resolves.toBe(true);
      expect(page).toHaveBeenLastCalledWith(PACKAGE, { headers: { Authorization: "Bearer login-token" } });
      expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ displayName: "a.zip", mimeType: "application/zip" }));
    }
    expect(mocks.writes).toHaveLength(fallbacks.length);
  });

  it("别的主机的地址不带登录信息", async () => {
    native({});
    await saveServerAndroidFile({ url: "https://other.example.test/file.zip", headers: { "X-Folder-Unlock-Tokens": "unlocked" } });
    expect(mocks.download.mock.calls[0][0].headers).toEqual({});
  });
});
