import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SyncStatusBadge from "../SyncStatusBadge";
import { MOBILE_SYNC_STATUS_CHANGED_EVENT } from "@/lib/mobileSyncStatus";
import { resetMobileSyncStatusForTests } from "@/lib/useMobileSyncStatus";
import i18n from "@/i18n";
const mocks = vi.hoisted(() => ({ settings: vi.fn(), diagnostics: vi.fn() }));
vi.mock("@/lib/syncLocalApi", () => ({
  fetchSyncSettings: mocks.settings, fetchSyncDiagnostics: mocks.diagnostics, SyncV2DisabledError: class extends Error {},
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;
let pending = 0, attachments = 0;
// 状态变化后 300 毫秒内的多次刷新合并成一次。
const statusChanged = () => act(async () => { window.dispatchEvent(new Event(MOBILE_SYNC_STATUS_CHANGED_EVENT)); await vi.advanceTimersByTimeAsync(300); });
const render = async (saving = false) => { await act(async () => root.render(<SyncStatusBadge saving={saving} />)); };
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  pending = 0; attachments = 0;
  vi.useFakeTimers(); resetMobileSyncStatusForTests();
  Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
  mocks.settings.mockResolvedValue({ mode: "server" });
  mocks.diagnostics.mockImplementation(async () => ({ pendingMutations: pending, pendingAttachments: attachments, attachmentUploads: { pending: attachments, failed: 0 }, conflictCount: 0, lastError: null, lastSyncAt: "2026-10-07T00:00:00Z" }));
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); Reflect.deleteProperty(window,"Capacitor"); vi.useRealTimers(); });
describe("Android lightweight editor sync status", () => {
  it("shows synced text on phones and refreshes pending work after local save and ACK", async () => {
    await render(); expect(host.textContent).toBe("已同步");
    expect(host.querySelector(".hidden")).toBeNull();
    await render(true); expect(host.textContent).toBe("");
    pending = 2; await render(false); await statusChanged(); expect(host.textContent).toBe("正在同步，还剩 2 项");
    pending = 0;
    await statusChanged();
    expect(host.textContent).toBe("已同步");
  });
  it("waits for attachment bytes even when entity mutations have been acknowledged", async () => {
    attachments = 1; await render(); expect(host.textContent).toBe("正在同步，还剩 1 项");
  });
  it("hides sync UI for the independent device-only space", async () => {
    mocks.settings.mockResolvedValue({ mode: "device-only" }); await render();
    expect(host.textContent).toBe("");
  });
  it("preserves the quiet synced state on web", async () => {
    Reflect.deleteProperty(window,"Capacitor"); await render(); expect(host.textContent).toBe("");
  });
});
