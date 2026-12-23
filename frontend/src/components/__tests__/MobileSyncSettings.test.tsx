import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MobileSyncSettings from "../settings/MobileSyncSettings";
import i18n from "@/i18n";
import { MOBILE_SYNC_STATUS_CHANGED_EVENT } from "@/lib/mobileSyncStatus";
import { resetMobileSyncStatusForTests } from "@/lib/useMobileSyncStatus";
const mocks = vi.hoisted(() => ({
  settings: vi.fn(), disable: vi.fn(), connect: vi.fn(), diagnostics: vi.fn(),
  readiness: vi.fn(), uploads: vi.fn(), retry: vi.fn(), syncNow: vi.fn(), openNote: vi.fn(),
  localSpace: false, savedSession: false, resume: vi.fn(), login: vi.fn(), reload: vi.fn(),
}));
vi.mock("@/lib/syncLocalApi", () => ({
  fetchSyncSettings: mocks.settings, disableSync: mocks.disable, connectSyncServer: mocks.connect,
  fetchSyncDiagnostics: mocks.diagnostics, triggerSyncNow: mocks.syncNow,
  fetchOfflineReadiness: mocks.readiness, fetchAttachmentUploads: mocks.uploads, retryAttachmentUploads: mocks.retry,
}));
vi.mock("@/lib/blockNavigation", () => ({ openInternalNoteLink: mocks.openNote }));
vi.mock("@/lib/api", () => ({ getServerUrl: () => "https://notes.example.com" }));
vi.mock("@/lib/mobileLocalMode", () => ({
  isMobileLocalMode: () => mocks.localSpace,
  hasSavedMobileAccountSession: () => mocks.savedSession,
  resumeMobileAccountMode: mocks.resume,
  requestMobileAccountLogin: mocks.login,
}));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;
let mode: "server" | "device-only";
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks(); mode = "server"; resetMobileSyncStatusForTests();
  mocks.uploads.mockResolvedValue({ uploading: null, failed: { total: 0, items: [] }, maxSizeBytes: null });
  mocks.retry.mockImplementation(async (ids?: string[]) => ({ retried: ids?.length ?? 1 }));
  mocks.readiness.mockResolvedValue(null);
  mocks.localSpace = false; mocks.savedSession = false; mocks.resume.mockReturnValue(true);
  const realWindow = window;
  vi.stubGlobal("window", new Proxy(realWindow, {
    get: (target, key) => key === "location" ? { origin: "http://localhost", reload: mocks.reload } : Reflect.get(target, key, target),
  }));
  mocks.settings.mockImplementation(async () => ({
    mode, authorized: true, profiles: [{ serverUrl: "https://notes.example.com" }],
    activeProfile: mode === "server" ? { serverUrl: "https://notes.example.com" } : null,
  }));
  mocks.disable.mockImplementation(async () => { mode = "device-only"; });
  mocks.connect.mockImplementation(async () => { mode = "server"; });
  mocks.diagnostics.mockResolvedValue({ pendingMutations: 0, pendingAttachments: 0, lastSyncAt: null });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const mount = async () => { await act(async () => root.render(<MobileSyncSettings />)); };
const choices = () => host.querySelectorAll<HTMLInputElement>('input[type="radio"]');
describe("Android simple sync choices", () => {
  it("translates the sign-in action for expired authorization in both languages", async () => {
    mocks.settings.mockResolvedValue({ mode: "device-only", authorized: false, authorizationState: "expired", profiles: [] });
    await mount();
    expect([...host.querySelectorAll("button")].some((button) => button.textContent === "登录工作台")).toBe(true);
    await act(async () => { await i18n.changeLanguage("en"); });
    expect([...host.querySelectorAll("button")].some((button) => button.textContent === "Sign In")).toBe(true);
    expect(host.textContent).not.toContain("auth.login");
  });

  it("updates mounted mobile sync labels when switching between Chinese and English", async () => {
    await mount();
    // Inside a signed-in account, turning sync off only pauses it; it never means the separate device-only space.
    expect(host.textContent).toContain("暂停同步，离线使用本账号数据");
    expect(host.textContent).not.toContain("不同步，仅此设备");
    expect(host.textContent).not.toContain("当前是独立的本机空间");
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(host.textContent).toContain("Pause sync and use this account offline");
    expect(host.textContent).toContain("Sync now");
    expect(host.textContent).not.toContain("暂停同步，离线使用本账号数据");
    await act(async () => { await i18n.changeLanguage("zh-CN"); });
    expect(host.textContent).toContain("暂停同步，离线使用本账号数据");
  });

  it("DCC-006: the device-only space offers a one-tap return to the saved account, separate from signing into another one", async () => {
    mocks.localSpace = true; mocks.savedSession = true; mode = "device-only";
    mocks.settings.mockResolvedValue({ mode: "device-only", authorized: false, authorizationState: "missing", profiles: [], activeProfile: null });
    await mount();
    expect(host.textContent).toContain("当前是独立的本机空间");
    expect(host.textContent).toContain("不同步，仅此设备");
    const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;

    await act(async () => button("回到账号数据").click());
    expect(mocks.resume).toHaveBeenCalledOnce();
    expect(mocks.login).not.toHaveBeenCalled();
    expect(mocks.reload).toHaveBeenCalledOnce();

    await act(async () => button("登录其他账号").click());
    expect(mocks.login).toHaveBeenCalledOnce();
    expect(mocks.reload).toHaveBeenCalledTimes(2);

    // Choosing to sync from the device space returns to the saved account instead of asking for the password again.
    await act(async () => choices()[1].click());
    expect(mocks.resume).toHaveBeenCalledTimes(2);
    expect(mocks.login).toHaveBeenCalledOnce();
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.disable).not.toHaveBeenCalled();
  });

  it("keeps sign-in as the only way to sync from the device-only space when no account session is saved", async () => {
    mocks.localSpace = true; mode = "device-only";
    mocks.settings.mockResolvedValue({ mode: "device-only", authorized: false, authorizationState: "missing", profiles: [], activeProfile: null });
    await mount();
    expect(host.textContent).not.toContain("当前是独立的本机空间");
    await act(async () => choices()[1].click());
    expect(mocks.resume).not.toHaveBeenCalled();
    expect(mocks.login).toHaveBeenCalledOnce();
    expect(mocks.reload).toHaveBeenCalledOnce();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("turns sync off and on using the same account, without switching data spaces", async () => {
    await mount();
    expect(choices()).toHaveLength(2);
    expect(choices()[1].checked).toBe(true);
    expect(host.textContent).not.toContain("存储模式");
    await act(async () => choices()[0].click());
    expect(mocks.disable).toHaveBeenCalledOnce();
    expect(choices()[0].checked).toBe(true);
    expect(host.textContent).not.toContain("已连接 https://");
    expect(host.textContent).not.toContain("立即同步");
    await act(async () => choices()[1].click());
    expect(mocks.connect).toHaveBeenCalledWith({ serverUrl: "https://notes.example.com" });
    expect(choices()[1].checked).toBe(true);
    expect(host.textContent).toContain("已连接 https://notes.example.com");
  });
  it("does not show disabled or enabled successfully when changing the mode fails", async () => {
    await mount();
    mocks.disable.mockRejectedValueOnce(new Error("database unavailable"));
    await act(async () => choices()[0].click());
    expect(choices()[1].checked).toBe(true);
    expect(host.textContent).toContain("未能更改同步设置");
  });
  it("does not claim sync is off when settings cannot be read", async () => {
    mocks.settings.mockRejectedValueOnce(new Error("database unavailable"));
    await mount();
    expect(choices()).toHaveLength(0);
    expect(host.textContent).toContain("暂时无法读取同步设置");
  });
});

describe("同步设置页说明状态并处理失败的附件", () => {
  const healthy = { pendingMutations: 0, conflictCount: 0, lastError: null, lastSyncAt: "2026-12-21T00:00:00Z", attachmentUploads: { pending: 0, failed: 0 }, attachmentDownloads: { pending: 0, failed: 0 } };
  const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label || item.getAttribute("aria-label") === label);
  const status = () => host.querySelector("[data-mobile-sync-state]")!.textContent;
  const failed = [
    { id: "a", code: "PAYLOAD_TOO_LARGE", filename: "会议录像.mp4", noteId: "n-1", noteTitle: "周会" },
    { id: "b", code: "LOCAL_FILE_MISSING", filename: "合同.pdf", noteId: "n-2", noteTitle: "合同归档" },
    { id: "c", code: "HTTP_502", filename: "照片.jpg", noteId: "n-3", noteTitle: "旅行" },
    { id: "secret", code: "HTTP_502", filename: null, noteId: null, noteTitle: null },
  ];

  it("DCC-011: 列出失败附件的文件名、笔记和原因，锁着的笔记只显示数量", async () => {
    mocks.diagnostics.mockResolvedValue({ ...healthy, attachmentUploads: { pending: 0, failed: 60 } });
    mocks.uploads.mockResolvedValue({ uploading: null, failed: { total: 60, items: failed }, maxSizeBytes: 50 * 1024 * 1024 });
    await mount();
    expect(status()).toBe("60 个附件上传失败");
    const list = host.querySelector("[data-attachment-uploads]")!.textContent!;
    expect(list).toContain("会议录像.mp4文件超过服务器允许的大小（上限 50 MB）周会");
    expect(list).toContain("合同.pdf手机里的原文件不见了，无法上传");
    expect(list).toContain("照片.jpg上传失败，可以重试");
    expect(list).toContain("1 个受保护笔记里的附件");
    expect(list).toContain("还有 56 个没有列出");
    expect(host.innerHTML).not.toContain("secret");

    await act(async () => button("旅行")!.click());
    expect(mocks.openNote).toHaveBeenCalledWith("note:n-3");
  });

  it("可以重试一个，也可以全部重试", async () => {
    mocks.diagnostics.mockResolvedValue({ ...healthy, attachmentUploads: { pending: 0, failed: 4 } });
    mocks.uploads.mockResolvedValue({ uploading: null, failed: { total: 4, items: failed }, maxSizeBytes: null });
    await mount();
    await act(async () => button("重试 照片.jpg")!.click());
    expect(mocks.retry).toHaveBeenLastCalledWith(["c"]);
    await act(async () => [...host.querySelectorAll("button")].filter((item) => item.textContent === "重试").at(-1)!.click());
    expect(mocks.retry).toHaveBeenLastCalledWith(["secret"]);
    mocks.uploads.mockResolvedValue({ uploading: { filename: "照片.jpg", index: 1, total: 3 }, failed: { total: 0, items: [] }, maxSizeBytes: null });
    await act(async () => button("全部重试")!.click());
    expect(mocks.retry).toHaveBeenLastCalledWith(undefined);
    expect(host.querySelector("[data-attachment-uploads]")!.textContent).toBe("正在上传 照片.jpg，第 1 个，共 3 个");
  });

  it("首次同步显示下载进度，待下载的附件单独说明", async () => {
    mocks.diagnostics.mockResolvedValue({ ...healthy, lastSyncAt: null, bootstrap: { phase: "downloading", notes: 1200, total: 3400 } });
    await mount();
    expect(status()).toBe("正在下载笔记 1200 / 3400");
    vi.useFakeTimers();
    try {
      mocks.diagnostics.mockResolvedValue({ ...healthy, attachmentDownloads: { pending: 3, failed: 1 } });
      await act(async () => { window.dispatchEvent(new Event(MOBILE_SYNC_STATUS_CHANGED_EVENT)); await vi.advanceTimersByTimeAsync(300); });
    } finally { vi.useRealTimers(); }
    expect(status()).toBe("已同步");
    expect(host.textContent).toContain("4 个附件还没下载到手机");
    expect(host.textContent).not.toContain("手机存储空间不足");
  });

  it("手机空间不足下载不了附件时说明原因和下一步", async () => {
    mocks.diagnostics.mockResolvedValue({ ...healthy, attachmentDownloads: { pending: 0, failed: 2, noSpace: 2 } });
    await mount();
    expect(host.textContent).toContain("2 个附件还没下载到手机");
    expect(host.textContent).toContain("手机存储空间不足，附件下载不了。腾出空间后点“立即同步”");
  });

  it("连不上服务器时可以立即重试，登录过期时去登录", async () => {
    mocks.diagnostics.mockResolvedValue({ ...healthy, lastError: "NETWORK_UNAVAILABLE" });
    await mount();
    expect(status()).toBe("连不上服务器，会自动重试");
    mocks.settings.mockResolvedValue({ mode: "server", authorized: false, authorizationState: "expired", profiles: [], activeProfile: null });
    await act(async () => button("立即重试")!.click());
    expect(mocks.syncNow).toHaveBeenCalledOnce();
    expect(status()).toBe("登录已过期，修改都保存在手机里");
    await act(async () => button("去登录")!.click());
    expect(mocks.login).toHaveBeenCalledOnce();
  });

  it("DCC-011: 展开“离线可用”之前不核对附件文件", async () => {
    mocks.diagnostics.mockResolvedValue(healthy);
    await mount();
    expect(mocks.readiness).not.toHaveBeenCalled();
    await act(async () => button("检查离线可用情况")!.click());
    expect(mocks.readiness).toHaveBeenCalledOnce();
  });
});
