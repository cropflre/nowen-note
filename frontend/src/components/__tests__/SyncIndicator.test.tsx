import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/locales/en.json";
import type { SyncStatus } from "@/store/AppContext";
import { SyncIndicator } from "../editorPane/SyncIndicator";

const state = vi.hoisted(() => ({ conflict: false, android: false }));
vi.mock("@/lib/noteSyncSafety", () => ({ hasPendingNoteSyncConflict: () => state.conflict }));
vi.mock("@/lib/mobileLocalMode", () => ({ isAndroidNativeRuntime: () => state.android }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key === "coreUiI18n.savedOnDevice" ? en.coreUiI18n.savedOnDevice : key, i18n: { resolvedLanguage: "en" } }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.conflict = false;
  state.android = false;
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show(syncStatus: SyncStatus, noteId = "n") {
  act(() => root.render(
    <SyncIndicator syncStatus={syncStatus} lastSyncedAt="2026-12-22T00:00:00.000Z" onManualSync={vi.fn()} noteId={noteId} />,
  ));
  return host.querySelector("button")!;
}

describe("SyncIndicator", () => {
  it("keeps one saving label across rapid acknowledgements and settles after typing stops", () => {
    vi.useFakeTimers();
    const button = show("saving");
    const label = button.textContent;
    for (let i = 0; i < 3; i++) {
      show("saving");
      show("saved");
      act(() => vi.advanceTimersByTime(80));
      expect(button.textContent).toBe(label);
      expect(button.title).toBe("editor.saving");
    }
    act(() => vi.advanceTimersByTime(150));
    expect(button.textContent).toContain("editor.savedStatus");
    expect(button.disabled).toBe(false);
  });

  it("never delays a failed or queued save and never carries a pending label to another note", () => {
    vi.useFakeTimers();
    for (const status of ["error", "queued"] as const) {
      show("saving");
      show("saved");
      const button = show(status);
      expect(button.title).toBe(status === "error" ? "editor.saveFailed" : "editor.queuedHint");
      expect(button.disabled).toBe(false);
      act(() => vi.advanceTimersByTime(250));
      expect(button.title).toBe(status === "error" ? "editor.saveFailed" : "editor.queuedHint");
    }
    show("saving");
    show("saved");
    expect(show("saved", "other").textContent).toContain("editor.savedStatus");
  });

  it("says a failed save failed and that it can be retried", () => {
    const button = show("error");
    expect(button.textContent).toBe("editor.saveFailedStatus");
    expect(button.title).toBe("editor.saveFailed");
    expect(button.disabled).toBe(false);
  });

  it("never calls a change that only exists on this device synced", () => {
    const button = show("queued");
    expect(button.textContent).toBe("editor.queuedStatus");
    expect(button.title).toBe("editor.queuedHint");
    expect(button.disabled).toBe(false);
  });

  it("names a conflict", () => {
    state.conflict = true;
    const button = show("queued");
    expect(button.textContent).toBe("syncBadge.receipt.conflict");
    expect(button.title).toBe("editor.conflictHint");
  });

  it("keeps the Android wording: a queued change is already saved on the device", () => {
    state.android = true;
    expect(show("queued").textContent).toContain("Saved on this device");
  });
});
