// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { subscribeToasts, toast, type ToastItem } from "@/lib/toast";

describe("toast burst deduplication", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-04T09:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("collapses the same near-simultaneous Android error into one toast", () => {
    let latest: ToastItem[] = [];
    const unsubscribe = subscribeToasts((items) => {
      latest = items;
    });

    const first = toast.error("权限不足");
    const duplicate = toast.error("权限不足");
    const duplicateAgain = toast.error("权限不足");

    expect(duplicate).toBe(first);
    expect(duplicateAgain).toBe(first);
    expect(latest.filter((item) => item.message === "权限不足")).toHaveLength(1);

    toast.dismiss(first);
    unsubscribe();
  });

  it("allows the same message again after the burst window", () => {
    let latest: ToastItem[] = [];
    const unsubscribe = subscribeToasts((items) => {
      latest = items;
    });

    const first = toast.error("权限不足");
    vi.advanceTimersByTime(901);
    const later = toast.error("权限不足");

    expect(later).not.toBe(first);
    expect(latest.filter((item) => item.message === "权限不足")).toHaveLength(2);

    toast.dismiss(first);
    toast.dismiss(later);
    unsubscribe();
  });
});

describe("network failures", () => {
  it("shows the person's language instead of the raw transport error and never the server address", async () => {
    await i18n.changeLanguage("zh-CN");
    let latest: ToastItem[] = [];
    const unsubscribe = subscribeToasts((items) => { latest = items; });
    const shown = (message: string) => { toast.error(message, 0); return latest[latest.length - 1].message; };
    for (const raw of ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "Failed to connect to /192.168.1.8:3001",
      'Unable to resolve host "note.example.com": No address associated with hostname', "timeout", "unexpected end of stream on http://192.168.1.8:3001/...",
      "Native HTTP request timed out", "Desktop HTTP request failed"]) {
      expect(shown(raw), raw).toBe("暂时无法连接服务器，请重试。");
    }
    for (const kept of ["没有权限", "load failed: 3 items", "Failed to fetch dynamically imported module: /assets/a.js"]) expect(shown(kept)).toBe(kept);
    unsubscribe();
  });
});
