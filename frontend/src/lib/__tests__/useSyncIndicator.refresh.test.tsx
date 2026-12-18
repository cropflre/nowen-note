// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useSyncIndicator } from "../useSyncIndicator";

const settings = vi.hoisted(() => vi.fn(async () => ({ mode: "local" })));
vi.mock("../syncLocalApi", () => ({ fetchSyncSettings: settings }));
vi.mock("../desktopSyncEvents", () => ({ DESKTOP_SYNC_CHANGED_EVENT: "desktop-change" }));
vi.mock("../mobileSyncStatus", () => ({ MOBILE_SYNC_STATUS_CHANGED_EVENT: "mobile-change" }));

it("refreshes after a save, without a redundant pre-save read or losing status events", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  function Badge({ saving }: { saving: boolean }) {
    useSyncIndicator(saving);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Badge saving={false} />));
    expect(settings).toHaveBeenCalledOnce();
    await act(async () => root.render(<Badge saving />));
    expect(settings).toHaveBeenCalledOnce();
    await act(async () => window.dispatchEvent(new Event("mobile-change")));
    expect(settings).toHaveBeenCalledTimes(2);
    await act(async () => root.render(<Badge saving={false} />));
    expect(settings).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
  }
});
