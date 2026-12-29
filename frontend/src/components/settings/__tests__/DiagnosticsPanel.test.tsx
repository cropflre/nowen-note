// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  collect: vi.fn(),
  admin: vi.fn(),
  check: vi.fn(),
  sync: vi.fn(),
  retry: vi.fn(),
  saveFile: vi.fn(),
  fsWriteFile: vi.fn(),
  canUseAndroidFiles: false,
}));
vi.mock("@/lib/systemDiagnostics", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/systemDiagnostics")>(),
  collectDiagnostics: calls.collect,
  fetchAdminDiagnostics: calls.admin,
  runDatabaseCheck: calls.check,
}));
vi.mock("@/lib/syncLocalApi", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/syncLocalApi")>(),
  triggerSyncNow: calls.sync,
  retryAttachmentUploads: calls.retry,
}));
vi.mock("@/lib/generatedFileDownload", () => ({
  saveGeneratedFile: calls.saveFile,
}));
vi.mock("@/lib/androidFileActions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/androidFileActions")>(),
  canUseAndroidFiles: () => calls.canUseAndroidFiles,
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Documents: "DOCUMENTS", Cache: "CACHE" },
  Encoding: { UTF8: "utf8" },
  Filesystem: { writeFile: calls.fsWriteFile },
}));

import i18n from "@/i18n";
import { AndroidSaveError } from "@/lib/androidFileActions";
import type { DiagnosticSnapshot } from "@/lib/systemDiagnostics";
import { toast } from "@/lib/toast";
import DiagnosticsPanel from "../DiagnosticsPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const snapshot: DiagnosticSnapshot = {
  collectedAt: "2026-12-22T00:00:00.000Z", runtime: "desktop", online: true, clientVersion: "1.6.7", serverVersion: "1.6.7",
  server: { state: "ok", latencyMs: 20, httpStatus: 200 }, login: "ok", localDatabase: { state: "ok", usedBytes: 2048 },
  sync: { mode: "server", pendingChanges: 0, conflicts: 1, lastSyncAt: "2026-12-21T00:00:00.000Z", lastErrorCode: null },
  attachments: { pendingUpload: 0, pendingDownload: 0, failed: 2 },
};
let host: HTMLDivElement;
let root: Root;
const onOpenSync = vi.fn();
const render = (isAdmin: boolean) => act(async () => { root.render(<DiagnosticsPanel isAdmin={isAdmin} onOpenSync={onOpenSync} />); });
const click = (selector: string) => act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
const item = (id: string) => host.querySelector(`[data-diagnostic-item="${id}"]`);

beforeAll(async () => { await i18n.changeLanguage("zh-CN"); });
beforeEach(() => {
  vi.clearAllMocks();
  calls.collect.mockResolvedValue(snapshot);
  calls.admin.mockResolvedValue(null);
  calls.check.mockResolvedValue({ result: "ok", durationMs: 12, checkedAt: "2026-12-22T00:00:00.000Z" });
  calls.sync.mockResolvedValue({ engineRunning: true });
  calls.saveFile.mockReset().mockResolvedValue(true);
  calls.fsWriteFile.mockReset().mockResolvedValue({ uri: "" });
  calls.canUseAndroidFiles = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("explains problems in plain words and uses the existing safe entries", async () => {
  await render(false);
  expect(item("attachments")?.textContent).toContain("2 个附件传输失败");
  expect(host.textContent).not.toMatch(/diagnostics\./);
  await click('[data-diagnostic-action="retryAttachments"]');
  expect(calls.sync).toHaveBeenCalledTimes(1);
  expect(calls.retry).not.toHaveBeenCalled();
  await click('[data-diagnostic-action="openConflicts"]');
  expect(onOpenSync).toHaveBeenCalledTimes(1);
});

it("手机上的重试会把已经停止自动重试的附件重新排队", async () => {
  Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
  try {
    await render(false);
    await click('[data-diagnostic-action="retryAttachments"]');
    expect(calls.retry).toHaveBeenCalledOnce();
    expect(calls.sync).toHaveBeenCalledOnce();
  } finally { Reflect.deleteProperty(window, "Capacitor"); }
});

it("never requests or shows server checks for ordinary users", async () => {
  await render(false);
  expect(calls.admin).not.toHaveBeenCalled();
  expect(item("databaseCheck")).toBeNull();
});

it("runs the database check only after an administrator clicks", async () => {
  await render(true);
  expect(calls.check).not.toHaveBeenCalled();
  await click('[data-diagnostic-action="runDatabaseCheck"]');
  expect(calls.check).toHaveBeenCalledTimes(1);
  expect(item("databaseCheck")?.textContent).toContain("数据库完好");
});

it("previews the report before anything is saved", async () => {
  await render(false);
  expect(host.querySelector("[data-diagnostics-save]")).toBeNull();
  await click("[data-diagnostics-export]");
  expect(JSON.parse(host.querySelector("[data-diagnostics-report]")!.textContent!)).toMatchObject({ format: "nowen-diagnostics", clientVersion: "1.6.7" });
  expect(host.querySelector("[data-diagnostics-save]")).not.toBeNull();
});

it("手机端保存诊断报告走统一导出链路，不直写 Directory.Documents，取消或失败时不误报成功", async () => {
  calls.collect.mockResolvedValue({ ...snapshot, runtime: "mobile" });
  calls.canUseAndroidFiles = true;
  const successToast = vi.spyOn(toast, "success");
  const errorToast = vi.spyOn(toast, "error");

  await render(false);
  await click("[data-diagnostics-export]");

  await click("[data-diagnostics-save]");
  expect(calls.saveFile).toHaveBeenCalledTimes(1);
  expect(calls.fsWriteFile).not.toHaveBeenCalled();
  expect(successToast).not.toHaveBeenCalled();

  calls.saveFile.mockResolvedValueOnce("canceled");
  await click("[data-diagnostics-save]");
  expect(successToast).not.toHaveBeenCalled();
  expect(errorToast).not.toHaveBeenCalled();

  calls.saveFile.mockRejectedValueOnce(new AndroidSaveError("手机存储空间不足，文件没有保存", "NO_SPACE"));
  await click("[data-diagnostics-save]");
  expect(errorToast).toHaveBeenCalledWith("手机存储空间不足，文件没有保存");
  expect(successToast).not.toHaveBeenCalled();
  successToast.mockRestore();
  errorToast.mockRestore();
});
