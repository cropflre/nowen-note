// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSyncIndicator } from "../useSyncIndicator";
import { MOBILE_SYNC_SETTINGS_CHANGED_EVENT, MOBILE_SYNC_STATUS_CHANGED_EVENT } from "../mobileSyncStatus";
import { resetMobileSyncStatusForTests } from "../useMobileSyncStatus";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(async () => ({ mode: "local" })), diagnostics: vi.fn(async () => ({})), readiness: vi.fn(),
}));
vi.mock("../syncLocalApi", () => ({
  fetchSyncSettings: mocks.settings, fetchSyncDiagnostics: mocks.diagnostics, fetchOfflineReadiness: mocks.readiness,
}));

let root: Root;
let shown: ReturnType<typeof useSyncIndicator>;
function Badge({ saving = false }: { saving?: boolean }) { shown = useSyncIndicator(saving); return null; }
const render = (node: React.ReactNode) => act(async () => root.render(node));
const emit = (event: string, target: EventTarget = window) => act(async () => { target.dispatchEvent(new Event(event)); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks(); resetMobileSyncStatusForTests();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  Reflect.deleteProperty(window, "Capacitor"); Reflect.deleteProperty(document, "visibilityState");
  vi.useRealTimers();
});

it("refreshes after a save, without a redundant pre-save read or losing status events", async () => {
  await render(<Badge />);
  expect(mocks.settings).toHaveBeenCalledOnce();
  await render(<Badge saving />);
  expect(mocks.settings).toHaveBeenCalledOnce();
  await emit(MOBILE_SYNC_STATUS_CHANGED_EVENT);
  expect(mocks.settings).toHaveBeenCalledTimes(2);
  await render(<Badge />);
  expect(mocks.settings).toHaveBeenCalledTimes(3);
});

it("保存后照常读取，同步信息不变时复用快照，待传数量和冲突变化立即可见", async () => {
  mocks.settings.mockResolvedValue({ mode: "local" });
  await render(<Badge />);
  const local = shown;
  await render(<Badge saving />);
  await render(<Badge />);
  expect(mocks.settings).toHaveBeenCalledTimes(2);
  expect(shown).toBe(local);

  mocks.settings.mockResolvedValue({ mode: "server" });
  const diagnostics = { pendingMutations: 1, conflictCount: 0, lastError: null, lastSyncAt: null };
  mocks.diagnostics.mockResolvedValue(diagnostics);
  await emit("online");
  const remote = shown;
  expect(remote).toMatchObject({ state: "syncing", syncEnabled: true, pendingMutations: 1 });
  await emit("online");
  expect(shown).toBe(remote);
  mocks.diagnostics.mockResolvedValue({ ...diagnostics, pendingAttachments: 1 });
  await emit("online");
  expect(shown.pendingMutations).toBe(2);
  mocks.diagnostics.mockResolvedValue({ ...diagnostics, pendingAttachments: 1, conflictCount: 1 });
  await emit("online");
  expect(shown.conflictCount).toBe(1);
  mocks.settings.mockResolvedValue({ mode: "local" });
  await emit("online");
  expect(shown).toEqual(local);
});

it("其他平台仍是每 15 秒查一次", async () => {
  vi.useFakeTimers();
  await render(<Badge />);
  await wait(15_000);
  expect(mocks.settings).toHaveBeenCalledTimes(2);
});

describe("安卓靠事件刷新同步状态", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
    mocks.settings.mockResolvedValue({ mode: "server" });
    mocks.diagnostics.mockResolvedValue({ pendingMutations: 0, conflictCount: 0, lastError: null, lastSyncAt: "2026-12-21T00:00:00Z" });
  });

  it("DCC-011: 连续多次变化只查一次，多个组件共用结果，也不触发离线校验", async () => {
    await render(<><Badge /><Badge /></>);
    expect(mocks.diagnostics).toHaveBeenCalledOnce();
    expect(shown.mobile?.kind).toBe("synced");
    mocks.diagnostics.mockResolvedValue({ pendingMutations: 2, conflictCount: 0, lastError: null, lastSyncAt: "2026-12-21T00:00:00Z" });
    for (let index = 0; index < 10; index++) { await emit(MOBILE_SYNC_STATUS_CHANGED_EVENT); await wait(20); }
    expect(mocks.diagnostics).toHaveBeenCalledOnce();
    await wait(300);
    expect(mocks.diagnostics).toHaveBeenCalledTimes(2);
    expect(shown.mobile).toMatchObject({ kind: "syncing", values: { count: 2 } });
    expect(mocks.readiness).not.toHaveBeenCalled();
  });

  it.each(["online", "offline", MOBILE_SYNC_SETTINGS_CHANGED_EVENT])("收到 %s 后刷新", async (event) => {
    await render(<Badge />);
    await emit(event); await wait(300);
    expect(mocks.settings).toHaveBeenCalledTimes(2);
  });

  it("没有事件时每 60 秒兜底一次，在后台不刷新，回到前台马上刷新", async () => {
    await render(<Badge />);
    await wait(59_000);
    expect(mocks.settings).toHaveBeenCalledOnce();
    await wait(1_300);
    expect(mocks.settings).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await emit(MOBILE_SYNC_STATUS_CHANGED_EVENT); await wait(180_000);
    expect(mocks.settings).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await emit("visibilitychange", document); await wait(300);
    expect(mocks.settings).toHaveBeenCalledTimes(3);
  });
});
