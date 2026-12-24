// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
async function render(component: React.ReactElement) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(component));
  return { container: host };
}
function getByText(value: string) {
  const element = [...document.body.querySelectorAll<HTMLElement>("*")].find(e => e.textContent?.trim() === value && ![...e.children].some(c => c.textContent?.trim() === value));
  expect(element, value).toBeTruthy();
  return element!;
}
async function click(value: string) {
  const element = getByText(value);
  await act(async () => element.click());
}

import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import ObsidianImport from "../ObsidianImport";
import RoundTripImportBatchCenter from "../RoundTripImportBatchCenter";

const mocks = vi.hoisted(() => ({
  scan: vi.fn(), run: vi.fn(), confirm: vi.fn(), list: vi.fn(), get: vi.fn(), undo: vi.fn(),
  actions: { setNotebooks: vi.fn(), refreshNotes: vi.fn() },
}));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => mocks.actions }));
vi.mock("@/lib/api", () => ({ api: { getNotebooks: async () => [] } }));
vi.mock("@/lib/obsidianImportService", () => ({
  scanObsidianFolder: mocks.scan, scanObsidianZip: mocks.scan,
  runObsidianImport: mocks.run, formatObsidianFileSize: (n: number) => String(n),
}));
vi.mock("../RoundTripImportReviewCenter", () => ({ default: () => null }));
vi.mock("../ui/confirm", () => ({ confirm: mocks.confirm }));
vi.mock("@/lib/roundTripImportBatches", () => ({
  listRoundTripImportBatches: mocks.list, getRoundTripImportBatch: mocks.get,
  undoRoundTripImportBatch: mocks.undo, openRoundTripImportHistory: vi.fn(),
  ROUND_TRIP_IMPORT_COMPLETED_EVENT: "test-completed", ROUND_TRIP_IMPORT_HISTORY_EVENT: "test-history",
}));

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  host?.remove();
  vi.clearAllMocks();
  localStorage.clear();
  await i18n.changeLanguage("zh-CN");
});

describe("import interface localization", () => {
  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])("renders Obsidian options in %s without changing source names", async (locale) => {
    await i18n.changeLanguage(locale);
    const file = new File(["# 内容"], "原始笔记.md");
    mocks.scan.mockReturnValue({
      rootFolderName: "原始资料库", entries: [{ kind: "note", selected: true, vaultPath: "目录/原始笔记.md", fileName: file.name, size: 10 }],
      stats: { notes: 1, folders: 1, attachments: 0, images: 0, videos: 0, pdfs: 0, totalBytes: 10 },
    });
    const { container } = await render(<ObsidianImport />);
    expect(getByText(i18n.t("obsidianUi.chooseFolder"))).toBeTruthy();
    const input = container.querySelector("input[type=file]")!;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect([...container.querySelectorAll("input")].some(input => input.value === "原始资料库")).toBe(true);
    expect(getByText("原始笔记.md")).toBeTruthy();
    expect(getByText(i18n.t("obsidianUi.unused"))).toBeTruthy();
    await click(i18n.t("obsidianUi.update"));
    mocks.run.mockResolvedValue({ createdCount: 0, updatedCount: 1, skippedCount: 0, attachmentCount: 0, fileNodeCount: 0, errors: [], warnings: [], missingReferences: [], ambiguousReferences: [] });
    await click(i18n.t("obsidianUi.importSelected", { count: 1 }));
    expect(mocks.run).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ rootName: "原始资料库", duplicateStrategy: "update", includeUnusedAttachments: false }));
    getByText(i18n.t("obsidianUi.done"));
  });

  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"])("renders batch history and safe undo dialog in %s", async (locale) => {
    await i18n.changeLanguage(locale);
    const batch = {
      id: "fixture-batch", workspaceId: "原始空间", importMode: "sync", packageKind: "markdown",
      sourceInstanceId: "origin-id", sourceExportBatchId: "export-id", status: "completed",
      createdAt: "2026-12-01T00:00:00Z", completedAt: null, undoneAt: null,
      undo: { available: true, expiresAt: "2026-12-31T00:00:00Z", reason: null, error: null },
      counts: { notes: 2 }, warningCount: 0, errorCount: 0,
      preview: {}, result: { conflicts: [{ originalName: "原始笔记", importedName: "新副本" }] },
    };
    mocks.list.mockResolvedValue([batch]); mocks.get.mockResolvedValue(batch);
    mocks.confirm.mockResolvedValue(false);
    await render(<RoundTripImportBatchCenter />);
    await act(async () => { window.dispatchEvent(new CustomEvent("test-history", { detail: { batchId: batch.id } })); });
    getByText(i18n.t("importBatchUi.canUndo"));
    expect(getByText(i18n.t("importBatchUi.target", { value: "原始空间" }))).toBeTruthy();
    expect(getByText("原始笔记")).toBeTruthy();
    await click(i18n.t("importBatchUi.undo"));
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: i18n.t("importBatchUi.undoTitle"), description: i18n.t("importBatchUi.undoDescription"), danger: true }));
    expect(mocks.undo).not.toHaveBeenCalled();
  });
});
