import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OfflineSyncRuntime from "../OfflineSyncRuntime";
import { MOBILE_SYNC_APPLIED_EVENT } from "@/lib/mobileSyncStatus";

const actions = vi.hoisted(() => ({ refreshNotes: vi.fn(), refreshNotebooks: vi.fn(), setTags: vi.fn() }));
const legacy = vi.hoisted(() => ({ native: true, useNetworkStatus: vi.fn(), syncAttachments: vi.fn() }));
const app = vi.hoisted(() => ({ isLoading: false }));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => actions, useAppStateRef: () => ({ get current() { return app; } }) }));
vi.mock("@/lib/api", () => ({ api: { getTags: async () => [] } }));
vi.mock("@/lib/mobileLocalMode", () => ({ isAndroidNativeRuntime: () => legacy.native }));
vi.mock("@/hooks/useNetworkStatus", () => ({ useNetworkStatus: legacy.useNetworkStatus }));
vi.mock("@/lib/offlineAttachmentRecovery", () => ({ installOfflineAttachmentRecoveryCapture: legacy.syncAttachments }));
vi.mock("@/lib/syncEngine", () => ({ SYNC_SNAPSHOT_APPLIED_EVENT: "legacy-snapshot" }));

beforeEach(() => {
  vi.clearAllMocks();
  legacy.native = true;
  app.isLoading = false;
});
afterEach(() => { vi.useRealTimers(); });

it("大库首次同步时等列表读完再刷新，连续到来的数据合并成一次，不会让列表一直空着", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  const applied = () => window.dispatchEvent(new CustomEvent(MOBILE_SYNC_APPLIED_EVENT));
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await act(async () => root.render(<OfflineSyncRuntime />));
    applied();
    expect(actions.refreshNotes).toHaveBeenCalledTimes(1);
    // 列表要读 6 秒，期间又落库了 20 页：不能把正在读的这一次作废。
    app.isLoading = true;
    for (let page = 0; page < 20; page++) { applied(); await pass(300); }
    expect(actions.refreshNotes).toHaveBeenCalledTimes(1);
    app.isLoading = false;
    await pass(3_000);
    expect(actions.refreshNotes).toHaveBeenCalledTimes(2);
    expect(actions.refreshNotebooks).toHaveBeenCalledTimes(2);
    await pass(60_000);
    expect(actions.refreshNotes).toHaveBeenCalledTimes(2);

    // 过了一阵再有变化，立即刷新；离开列表时没读完的加载状态不会让以后都不刷新。
    app.isLoading = true;
    applied();
    expect(actions.refreshNotes).toHaveBeenCalledTimes(3);
    applied();
    await pass(30_000);
    expect(actions.refreshNotes).toHaveBeenCalledTimes(4);

    applied(); applied();
    await act(async () => root.unmount());
    const before = actions.refreshNotes.mock.calls.length;
    await pass(60_000);
    expect(actions.refreshNotes).toHaveBeenCalledTimes(before);
  } finally { await act(async () => root.unmount()); }
});

it("refreshes native lists and tree after Apply without starting a second sync engine", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const treeChanged = vi.fn();
  window.addEventListener("nowen:knowledge-tree-changed", treeChanged);
  try {
    await act(async () => root.render(<OfflineSyncRuntime />));
    expect(legacy.useNetworkStatus).not.toHaveBeenCalled();
    expect(legacy.syncAttachments).not.toHaveBeenCalled();
    expect(actions.refreshNotes).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new CustomEvent(MOBILE_SYNC_APPLIED_EVENT)); });
    expect(actions.refreshNotes).toHaveBeenCalledOnce();
    expect(actions.refreshNotebooks).toHaveBeenCalledOnce();
    expect(actions.refreshNotes).toHaveBeenCalledWith({ treeNotified: true });
    expect(actions.setTags).toHaveBeenCalledWith([]);
    expect(treeChanged).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
    window.dispatchEvent(new CustomEvent(MOBILE_SYNC_APPLIED_EVENT));
    expect(actions.refreshNotes).toHaveBeenCalledOnce();
  } finally { window.removeEventListener("nowen:knowledge-tree-changed", treeChanged); }
});

it("refreshes one filtered list and one tree for a web or desktop snapshot", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  legacy.native = false;
  const root = createRoot(document.createElement("div"));
  const changed = vi.fn();
  window.addEventListener("nowen:knowledge-tree-changed", changed);
  try {
    await act(async () => root.render(<OfflineSyncRuntime />));
    await act(async () => window.dispatchEvent(new Event("legacy-snapshot")));
    expect(changed).toHaveBeenCalledOnce();
    expect(actions.refreshNotes).toHaveBeenCalledOnce();
    expect(actions.refreshNotes).toHaveBeenCalledWith({ treeNotified: true });
    expect(actions.refreshNotebooks).toHaveBeenCalledOnce();
    expect(actions.setTags).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("nowen:knowledge-tree-changed", changed);
    await act(async () => root.unmount());
  }
});
