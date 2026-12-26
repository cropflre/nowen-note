// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderDurabilityState } from "@/lib/yjsProvider";

const provider = vi.hoisted(() => ({
  handlers: {} as Record<string, (value: unknown) => void>, dirty: true,
}));
vi.mock("@/lib/api", () => ({ api: { getNotebooks: vi.fn(async () => []) } }));
vi.mock("@/lib/realtime", () => ({ realtime: { connect: vi.fn() } }));
vi.mock("@/lib/noteSaves", () => ({ isNoteSaving: () => false }));
vi.mock("@/lib/offlineQueue", () => ({ hasUnsentText: () => false, subscribe: () => () => undefined }));
vi.mock("@/lib/yjsUnsentDelivery", () => ({ deliverUnsentCollab: vi.fn() }));
vi.mock("@/lib/yjsProvider", () => ({
  NowenYjsProvider: class {
    getStatus() { return "synced"; }
    getDurabilityState() { return { status: "idle", pendingCount: 0, dirty: provider.dirty, lastPersistedAt: null, errorCode: null }; }
    on(event: string, handler: (value: unknown) => void) { provider.handlers[event] = handler; return () => undefined; }
    hasUnsettledText() { return false; }
    destroy() {}
  },
}));

import { AppProvider, useApp, useAppActions } from "@/store/AppContext";
import { useYDoc } from "@/hooks/useYDoc";

describe("协同正文的同步状态", () => {
  let host: HTMLDivElement;
  let root: Root;
  let actions: ReturnType<typeof useAppActions>;
  const user = { userId: "u", username: "u" };

  function Page() {
    actions = useAppActions();
    const { state } = useApp("syncStatus");
    useYDoc({ noteId: "note", user, enabled: true, trackDurabilityState: false });
    return <output>{state.syncStatus}</output>;
  }
  const report = (status: ProviderDurabilityState["status"], lastPersistedAt: string | null = null) =>
    act(() => provider.handlers.durability({ status, pendingCount: 1, dirty: status !== "saved", lastPersistedAt, errorCode: null }));
  const shown = () => host.textContent;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    provider.handlers = {};
    host = document.createElement("div");
    root = createRoot(host);
    act(() => root.render(<AppProvider><Page /></AppProvider>));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it("DCC-001: 标题存好、手动同步等把状态改成已保存以后，正文还没送到就继续照实显示", () => {
    for (const [status, text] of [["saving", "saving"], ["local", "queued"], ["error", "error"]] as const) {
      report(status);
      expect(shown()).toBe(text);
      act(() => actions.setSyncStatus("saved"));
      report(status);
      expect(shown(), status).toBe(text);
    }
  });

  it("DCC-001: 断线时还有没送到的字，又被别处改成已同步，再次断线仍显示等待发送", () => {
    act(() => provider.handlers.status("disconnected"));
    expect(shown()).toBe("queued");
    act(() => actions.setSyncStatus("idle"));
    act(() => provider.handlers.status("disconnected"));
    expect(shown()).toBe("queued");
    report("saved", "2026-12-26T00:00:00.000Z");
    expect(shown()).toBe("saved");
  });
});
