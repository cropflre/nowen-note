import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import DocumentViewerSettingsSection from "../settings/DocumentViewerSettingsSection";

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const bridgeHolder = vi.hoisted(() => ({ current: null as import("@/lib/desktopBridge").DesktopDocumentViewerAPI | null }));
vi.mock("@/lib/desktopBridge", () => ({
  getDesktopDocumentViewerBridge: () => bridgeHolder.current,
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

afterEach(() => {
  bridgeHolder.current = null;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("D07: DocumentViewerSettingsSection", () => {
  it("非桌面端（Web/移动端/Docker）不渲染本模块", async () => {
    bridgeHolder.current = null;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(<DocumentViewerSettingsSection />); });
    expect(host.innerHTML).toBe("");
    await act(async () => { root.unmount(); });
  });

  it("桌面端展示本机阅读设置与系统关联说明，支持保存偏好与清理历史/草稿", async () => {
    const updateSettings = vi.fn().mockResolvedValue({
      ok: true,
      preferences: {
        defaultMarkdownMode: "split",
        defaultZoom: 125,
        rememberReadingPosition: true,
        crashRecoveryEnabled: true,
        recoveryRetentionDays: 14,
        recentFilesEnabled: false,
        theme: "system",
      },
      recoveryCount: 1,
      readingPositionCount: 2,
    });
    const clearHistory = vi.fn().mockResolvedValue({ ok: true });
    const clearRecovery = vi.fn().mockResolvedValue({ ok: true, removedCount: 1 });
    bridgeHolder.current = {
      getSettings: vi.fn().mockResolvedValue({
        ok: true,
        preferences: {
          defaultMarkdownMode: "live",
          defaultZoom: 100,
          rememberReadingPosition: true,
          crashRecoveryEnabled: true,
          recoveryRetentionDays: 14,
          recentFilesEnabled: false,
          theme: "system",
        },
        associations: {
          platform: "darwin",
          isPortable: false,
          isWindowsStore: false,
          defaultHandlerStatus: "check-in-system-settings",
          canOpenSystemDefaultApps: false,
          formats: [
            { ext: "md", kind: "text", role: "editor", editMode: "in-place", maxMb: 10 },
            { ext: "pdf", kind: "pdf", role: "open-with-candidate", editMode: "read-only", maxMb: 100 },
          ],
        },
        recoveryCount: 1,
        readingPositionCount: 2,
        recentFiles: [],
      }),
      updateSettings,
      clearHistory,
      clearRecovery,
      openDefaultApps: vi.fn(),
      openLocalFileDialog: vi.fn(),
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(<DocumentViewerSettingsSection />); });

    expect(host.querySelector('[data-document-viewer-settings="true"]')).toBeTruthy();
    expect(host.textContent).toContain(".MD");
    expect(host.textContent).toContain(".PDF");
    expect(host.textContent).toContain("localDocument.settingsAssocStatus");

    const modeSelect = host.querySelector<HTMLSelectElement>("#doc-viewer-md-mode")!;
    await act(async () => {
      modeSelect.value = "split";
      modeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(updateSettings).toHaveBeenCalledWith({ defaultMarkdownMode: "split" });

    const buttons = Array.from(host.querySelectorAll("button"));
    const clearHistBtn = buttons.find(b => b.textContent?.includes("settingsClearHistory"))!;
    const clearRecBtn = buttons.find(b => b.textContent?.includes("settingsClearRecovery"))!;
    await act(async () => { clearHistBtn.click(); });
    await act(async () => { clearRecBtn.click(); });
    expect(clearHistory).toHaveBeenCalledOnce();
    expect(clearRecovery).toHaveBeenCalledOnce();
    await act(async () => { root.unmount(); });
  });

  it("支持扩展预览格式标签、最近文档缺失标记移除与自选本机 LibreOffice 开关", async () => {
    const updateSettings = vi.fn().mockResolvedValue({
      ok: true,
      preferences: {
        defaultMarkdownMode: "live",
        defaultZoom: 100,
        rememberReadingPosition: true,
        crashRecoveryEnabled: true,
        recoveryRetentionDays: 14,
        recentFilesEnabled: true,
        legacyLibreOfficeConvertEnabled: true,
        theme: "system",
      },
      recoveryCount: 0,
      readingPositionCount: 0,
      recentFiles: [
        { documentKey: "doc-missing", fileName: "moved-book.epub", kind: "epub", openedAt: Date.now(), available: false },
      ],
    });
    const removeRecent = vi.fn().mockResolvedValue({ ok: true, recentFiles: [] });
    bridgeHolder.current = {
      getSettings: vi.fn().mockResolvedValue({
        ok: true,
        preferences: {
          defaultMarkdownMode: "live",
          defaultZoom: 100,
          rememberReadingPosition: true,
          crashRecoveryEnabled: true,
          recoveryRetentionDays: 14,
          recentFilesEnabled: true,
          legacyLibreOfficeConvertEnabled: false,
          theme: "system",
        },
        associations: {
          platform: "darwin",
          isPortable: false,
          isWindowsStore: false,
          defaultHandlerStatus: "check-in-system-settings",
          canOpenSystemDefaultApps: false,
          libreOfficeAvailable: true,
          formats: [{ ext: "md", kind: "text", role: "editor", editMode: "in-place", maxMb: 10 }],
          extendedFormats: [
            { ext: "csv", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 10 },
            { ext: "epub", kind: "preview", role: "in-app-open-only", editMode: "read-only", maxMb: 50 },
          ],
        },
        recoveryCount: 0,
        readingPositionCount: 0,
        recentFiles: [
          { documentKey: "doc-missing", fileName: "moved-book.epub", kind: "epub", openedAt: Date.now(), available: false },
        ],
      }),
      updateSettings,
      clearHistory: vi.fn().mockResolvedValue({ ok: true }),
      clearRecovery: vi.fn().mockResolvedValue({ ok: true, removedCount: 0 }),
      openDefaultApps: vi.fn(),
      openLocalFileDialog: vi.fn(),
      openRecent: vi.fn(),
      removeRecent,
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => { root.render(<DocumentViewerSettingsSection />); });

    expect(host.textContent).toContain(".CSV");
    expect(host.textContent).toContain(".EPUB");
    expect(host.textContent).toContain("moved-book.epub");
    expect(host.textContent).toContain("localDocument.recentFileMissing");
    expect(host.textContent).toContain("localDocument.settingsLegacyDetected");

    const checkboxes = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    const legacyCheckbox = checkboxes[checkboxes.length - 1]!;
    expect(legacyCheckbox.checked).toBe(false);
    await act(async () => { legacyCheckbox.click(); });
    expect(updateSettings).toHaveBeenCalledWith({ legacyLibreOfficeConvertEnabled: true });

    const removeBtn = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "localDocument.recentFileRemove")!;
    await act(async () => { removeBtn.click(); });
    expect(removeRecent).toHaveBeenCalledWith("doc-missing");
    await act(async () => { root.unmount(); });
  });
});
