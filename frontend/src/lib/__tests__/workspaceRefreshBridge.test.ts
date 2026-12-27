// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const realtimeHarness = vi.hoisted(() => {
  const listeners = new Map<string, (payload: unknown) => void>();
  const on = vi.fn((event: string, listener: (payload: unknown) => void) => {
    listeners.set(event, listener);
    return () => listeners.delete(event);
  });
  const emit = vi.fn((event: string, payload: unknown) => {
    listeners.get(event)?.(payload);
  });
  return { listeners, on, emit };
});

const syncHarness = vi.hoisted(() => ({ syncNow: vi.fn() }));

vi.mock("@/lib/realtime", () => ({
  realtime: { on: realtimeHarness.on, emit: realtimeHarness.emit },
}));
vi.mock("@/lib/syncEngine", () => ({
  SYNC_SNAPSHOT_APPLIED_EVENT: "sync-snapshot-applied",
  syncNow: syncHarness.syncNow,
}));

describe("workspace refresh button placement", () => {
  beforeEach(() => {
    vi.resetModules();
    realtimeHarness.listeners.clear();
    realtimeHarness.on.mockClear();
    realtimeHarness.emit.mockClear();
    syncHarness.syncNow.mockReset();
    syncHarness.syncNow.mockResolvedValue({ ok: true });
    localStorage.clear();
    document.body.innerHTML = `
      <div>
        <button data-nowen-notebook-sort type="button">sort</button>
        <button type="button"><svg class="lucide-panel-left-close"></svg></button>
      </div>`;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    (window as Window & { __NOWEN_WORKSPACE_REFRESH_BRIDGE__?: () => void })
      .__NOWEN_WORKSPACE_REFRESH_BRIDGE__?.();
    document.body.innerHTML = "";
  });

  it("mounts immediately before the notebook sort button", async () => {
    await import("@/lib/workspaceRefreshBridge");

    const refresh = document.querySelector<HTMLButtonElement>("button[data-nowen-workspace-refresh]");
    const sort = document.querySelector<HTMLButtonElement>("button[data-nowen-notebook-sort]");

    expect(refresh).not.toBeNull();
    expect(refresh?.nextElementSibling).toBe(sort);
  });

  it("refreshes the knowledge tree when an import broadcasts notes:imported", async () => {
    const changed = vi.fn();
    window.addEventListener("nowen:knowledge-tree-changed", changed, { once: true });
    await import("@/lib/workspaceRefreshBridge");

    realtimeHarness.listeners.get("notes:imported")?.({ reason: "siyuan-import" });

    expect(changed).toHaveBeenCalledTimes(1);
    const event = changed.mock.calls[0][0] as CustomEvent<{ reason: string }>;
    expect(event.detail.reason).toBe("siyuan-import");
  });

  it("does not refresh the knowledge tree when a poll applies a sync snapshot", async () => {
    const changed = vi.fn();
    window.addEventListener("nowen:knowledge-tree-changed", changed);
    localStorage.setItem("nowen-token", "test-token");
    syncHarness.syncNow.mockImplementation(async () => {
      expect(document.querySelector("button[data-nowen-workspace-refresh]")?.getAttribute("aria-busy"))
        .not.toBe("true");
      window.dispatchEvent(new CustomEvent("sync-snapshot-applied"));
      return { ok: true };
    });
    const { refreshWorkspaceCollections } = await import("@/lib/workspaceRefreshBridge");

    await refreshWorkspaceCollections("poll", { force: true });

    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener("nowen:knowledge-tree-changed", changed);
  });

  it("announces one snapshot without sending a second synthetic import", async () => {
    const applied = vi.fn();
    const changed = vi.fn();
    window.addEventListener("nowen:workspace-refresh-applied", applied, { once: true });
    window.addEventListener("nowen:knowledge-tree-changed", changed, { once: true });
    await import("@/lib/workspaceRefreshBridge");
    window.dispatchEvent(new Event("sync-snapshot-applied"));
    expect(applied).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledOnce();
    expect(realtimeHarness.emit).not.toHaveBeenCalled();
  });

  it("leaves recovery to useNetworkStatus but still refreshes after returning from background", async () => {
    vi.useFakeTimers();
    localStorage.setItem("nowen-token", "test-token");
    await import("@/lib/workspaceRefreshBridge");
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(200);
    expect(syncHarness.syncNow).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(900);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(200);
    expect(syncHarness.syncNow).toHaveBeenCalledOnce();
    expect(syncHarness.syncNow).toHaveBeenCalledWith({ retryNow: false });
  });

  it("triggers immediate retryNow after returning from a long sleep/background pause (>=15s)", async () => {
    vi.useFakeTimers();
    localStorage.setItem("nowen-token", "test-token");
    await import("@/lib/workspaceRefreshBridge");
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(20_000);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(200);
    expect(syncHarness.syncNow).toHaveBeenCalledWith({ retryNow: true });
  });

  it("keeps the immediate retry when focus and the desktop poll follow visibilitychange", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("nowenDesktop", { isDesktop: true });
    localStorage.setItem("nowen-token", "test-token");
    await import("@/lib/workspaceRefreshBridge");
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("blur"));
    // The next 30 s poll is due 50 ms after the page is visible again.
    await vi.advanceTimersByTimeAsync(29_950);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(300);
    expect(syncHarness.syncNow.mock.calls).toEqual([[{ retryNow: true }]]);

    // Only that refresh retries at once; the later polls leave the backoff alone.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(syncHarness.syncNow.mock.calls.slice(1)).toEqual([[{ retryNow: false }]]);
  });

  it("still retries at once when a refresh from before the sleep has not finished", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("nowenDesktop", { isDesktop: true });
    localStorage.setItem("nowen-token", "test-token");
    let finish!: (result: { ok: boolean }) => void;
    syncHarness.syncNow.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await import("@/lib/workspaceRefreshBridge");
    await vi.advanceTimersByTimeAsync(30_010);
    expect(syncHarness.syncNow.mock.calls).toEqual([[{ retryNow: false }]]);

    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(20_000);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(200);
    finish({ ok: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(syncHarness.syncNow.mock.calls.slice(1)).toEqual([[{ retryNow: true }]]);
  });

  it("leaves native network recovery to the local-first engine", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Capacitor", { platform: "android" });
    localStorage.setItem("nowen-token", "test-token");
    await import("@/lib/workspaceRefreshBridge");
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(900);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(200);
    expect(syncHarness.syncNow).not.toHaveBeenCalled();
  });
});
