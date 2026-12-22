import { readFileSync } from "node:fs";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileSyncStatusRow } from "../noteList/MobileSyncStatusRow";
import { MOBILE_SYNC_STATUS_CHANGED_EVENT } from "@/lib/mobileSyncStatus";
import { resetMobileSyncStatusForTests } from "@/lib/useMobileSyncStatus";
import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({ settings: vi.fn(), diagnostics: vi.fn(), login: vi.fn(), reload: vi.fn(), open: vi.fn() }));
vi.mock("@/lib/syncLocalApi", () => ({ fetchSyncSettings: mocks.settings, fetchSyncDiagnostics: mocks.diagnostics, triggerSyncNow: vi.fn() }));
vi.mock("@/lib/nativeRuntimeReload", () => ({ reloadApp: mocks.reload }));
vi.mock("@/lib/desktopSyncEvents", () => ({ openSyncSettings: mocks.open, DESKTOP_SYNC_CHANGED_EVENT: "desktop" }));
vi.mock("@/lib/mobileLocalMode", () => ({ isAndroidNativeRuntime: () => true, requestMobileAccountLogin: mocks.login }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root, host: HTMLElement;
const healthy = { pendingMutations: 0, conflictCount: 0, lastError: null as string | null, lastSyncAt: "2026-12-21T00:00:00Z", attachmentUploads: { pending: 0, failed: 0 } };
const show = async (diagnostics: Partial<typeof healthy>, settings: object = {}) => {
  mocks.settings.mockResolvedValue({ mode: "server", authorizationState: "ready", ...settings });
  mocks.diagnostics.mockResolvedValue({ ...healthy, ...diagnostics });
  await act(async () => { window.dispatchEvent(new Event(MOBILE_SYNC_STATUS_CHANGED_EVENT)); await vi.advanceTimersByTimeAsync(300); });
};
const row = () => host.querySelector<HTMLButtonElement>("[data-mobile-sync-status]");
const announced = () => host.querySelector('[aria-live="polite"]')!.textContent;

beforeEach(async () => {
  vi.useFakeTimers(); vi.clearAllMocks(); resetMobileSyncStatusForTests();
  await i18n.changeLanguage("zh-CN");
  mocks.settings.mockResolvedValue({ mode: "server", authorizationState: "ready" });
  mocks.diagnostics.mockResolvedValue(healthy);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => root.render(<div><MobileSyncStatusRow /><div data-note-list-scroll-viewport="virtual" /></div>));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

describe("手机列表的同步状态行", () => {
  it("已同步和仅此设备不占地方", async () => {
    expect(row()).toBeNull();
    await show({}, { mode: "device-only" });
    expect(row()).toBeNull();
  });

  it("保存后很快同步完就不闪，超过 2 秒才显示正在同步", async () => {
    await show({ pendingMutations: 1 });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(row()).toBeNull();
    await show({});
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(row()).toBeNull();
    await show({ pendingMutations: 4 });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(row()?.textContent).toBe("正在同步，还剩 4 项");
  });

  it("DCC-011: 附件传不了时说明有几个失败，点一下进入同步设置", async () => {
    await show({ attachmentUploads: { pending: 2, failed: 3 } });
    expect(row()?.textContent).toBe("3 个附件上传失败");
    expect(row()?.className).toContain("min-h-[44px]");
    await act(async () => row()!.click());
    expect(mocks.open).toHaveBeenCalledOnce();
    expect(mocks.login).not.toHaveBeenCalled();
  });

  it("登录过期时点一下直接去登录", async () => {
    await show({}, { authorizationState: "expired" });
    expect(row()?.textContent).toBe("登录已过期，修改都保存在手机里");
    await act(async () => row()!.click());
    expect(mocks.login).toHaveBeenCalledOnce();
    expect(mocks.reload).toHaveBeenCalledOnce();
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("只有数字变化时读屏不重复播报，换了状态才播报", async () => {
    await show({ attachmentUploads: { pending: 0, failed: 3 } });
    expect(announced()).toBe("3 个附件上传失败");
    await show({ attachmentUploads: { pending: 0, failed: 2 } });
    expect(row()?.textContent).toBe("2 个附件上传失败");
    expect(announced()).toBe("3 个附件上传失败");
    await show({ lastError: "NETWORK_UNAVAILABLE" });
    expect(announced()).toBe("连不上服务器，会自动重试");
    await show({});
    expect(announced()).toBe("");
  });

  it("出现和消失时补上滚动位置，正在看的笔记不跳动", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(44);
    const viewport = host.querySelector<HTMLElement>("[data-note-list-scroll-viewport]")!;
    viewport.scrollTop = 200;
    await show({ lastError: "SERVER_ERROR" });
    expect(viewport.scrollTop).toBe(244);
    await show({});
    expect(viewport.scrollTop).toBe(200);
    height.mockRestore();
  });

  it("普通模式和精简模式的标题栏后面共用同一行", () => {
    const source = readFileSync("src/components/NoteList.tsx", "utf8").replace(/\r\n/g, "\n");
    expect(source).toContain("      </header>\n      )}\n      <MobileSyncStatusRow />");
    expect(source.match(/<MobileSyncStatusRow \/>/g)).toHaveLength(1);
  });
});
