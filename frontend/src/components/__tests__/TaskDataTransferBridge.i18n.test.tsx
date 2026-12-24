import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { OPEN_TASK_DATA_TRANSFER_EVENT } from "@/lib/taskDataTransferBridge";
import { TASK_CENTER_ROOT_CLASS } from "@/lib/taskLayout";
import { translateTaskTransferMessage } from "@/lib/taskTransferMessages";
import Legacy from "../TaskDataTransferBridge";
import Current from "../TaskDataTransferBridgeV2";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mocks = vi.hoisted(() => ({
  parse: vi.fn(), parseZip: vi.fn(), importBackup: vi.fn(), importZip: vi.fn(),
  exportBackup: vi.fn(), exportZip: vi.fn(), saveBlob: vi.fn(), saveFile: vi.fn(),
}));
vi.mock("@/lib/taskDataTransfer", () => ({
  buildTaskCsv: vi.fn(), collectTaskBackup: mocks.exportBackup, importTaskBackup: mocks.importBackup,
  parseTaskImportFile: mocks.parse, saveTaskTransferFile: mocks.saveFile, taskBackupFilename: vi.fn(),
}));
vi.mock("@/lib/taskDataTransferArchive", () => ({
  buildTaskArchive: mocks.exportZip, importTaskArchive: mocks.importZip, parseTaskTransferFile: mocks.parseZip,
  saveTaskTransferBlob: mocks.saveBlob,
}));
vi.mock("@/lib/taskReportExport", () => ({ exportTaskReport: vi.fn() }));
vi.mock("@/lib/nativeRuntimeReload", () => ({ reloadApp: vi.fn() }));
const pkg = { data: { tasks: [{ title: "原始标题" }] } };
const preview = {
  fileName: "备份文件.zip", format: "zip", pkg, projects: 1, tasks: 3, subtasks: 2, completed: 1,
  dependencies: 0, reminders: 2, attachments: 4, attachmentBytes: 2048,
  warnings: ["2 个任务的父任务不在文件中，将作为顶级任务导入", "将恢复 4 张任务图片（2 KB）"],
};
const result = {
  createdTasks: 2, createdProjects: 1, createdDependencies: 0, createdReminders: 1,
  skippedTasks: 1, skippedDependencies: 0, skippedReminders: 1, reusedProjects: 0,
  importedAttachments: 4, skippedAttachments: 0,
  warnings: ["项目“原始项目”已导入，但排序位置未能恢复"],
};
let root: Root;
let host: HTMLDivElement;
function dialog() { return document.querySelector('[role="dialog"]') as HTMLElement; }
function button(name: string) {
  return [...dialog().querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
}
async function open(current: boolean) {
  await act(async () => root.render(current ? <Current /> : <Legacy />));
  await act(async () => {
    if (current) window.dispatchEvent(new Event(OPEN_TASK_DATA_TRANSFER_EVENT));
    else document.querySelector<HTMLButtonElement>('button[title="待办数据导入导出"]')!.click();
  });
}
async function choose() {
  const input = dialog().querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(["placeholder"], "备份文件.zip");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}
async function switchLanguage(locale: string) {
  await act(async () => { await i18n.changeLanguage(locale); });
}
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  host = document.createElement("div");
  const taskRoot = document.createElement("div");
  taskRoot.className = TASK_CENTER_ROOT_CLASS;
  document.body.append(host, taskRoot);
  root = createRoot(host);
  mocks.parse.mockResolvedValue({ ...preview, format: "json" });
  mocks.parseZip.mockResolvedValue(preview);
  mocks.importZip.mockResolvedValue(result);
});
afterEach(async () => {
  act(() => root.unmount());
  document.body.replaceChildren();
  await i18n.changeLanguage("zh-CN");
});
describe("task transfer UI localization", () => {
  it("localizes all current ZIP preview states while keeping source filenames and import options untouched", async () => {
    await open(true);
    await switchLanguage("en");
    expect(dialog().getAttribute("aria-label")).toBe("Task data import / export");
    await choose();
    expect(dialog().textContent).toContain("备份文件.zip");
    expect(dialog().textContent).toContain("2 tasks have missing parents");
    expect(dialog().textContent).toContain("Will restore 4 task images (2 KB)");
    expect(dialog().textContent).not.toContain("已完成安全预检");
    await act(async () => button("Append all as copies").click());
    await switchLanguage("ja");
    expect(dialog().textContent).toContain("インポートを確定");
    await switchLanguage("en");
    expect(dialog().textContent).not.toContain("Images of skipped duplicates");
    await act(async () => button("Confirm import").click());
    expect(mocks.importZip).toHaveBeenCalledWith(preview, expect.objectContaining({ duplicateMode: "append" }));
    expect(dialog().textContent).toContain("Project “原始项目” imported");
    expect(dialog().textContent).toContain("Restored 4 images.");
  });
  it("localizes legacy import launcher and parse failures without real writes", async () => {
    await open(false);
    await switchLanguage("ko");
    expect(dialog().getAttribute("aria-label")).toBe("할 일 데이터 가져오기 / 내보내기");
    mocks.parse.mockRejectedValueOnce(new Error("CSV 存在未闭合的引号"));
    await choose();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("CSV에 닫히지 않은 따옴표가 있습니다");
    await switchLanguage("zh-TW");
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("CSV 存在未閉合的引號");
    expect(mocks.importBackup).not.toHaveBeenCalled();
  });
  it("translates nested app errors and progress, preserving raw unknown diagnostics, across locales", async () => {
    await switchLanguage("en");
    expect(translateTaskTransferMessage(i18n.t, "导入失败，本次新建数据已尽量回滚：任务层级存在循环引用：中文标题"))
      .toBe("Import failed. Newly created data was rolled back where possible: Circular task hierarchy: 中文标题");
    expect(translateTaskTransferMessage(i18n.t, "正在收集任务图片 3/4")).toBe("Collecting task images 3/4");
    expect(translateTaskTransferMessage(i18n.t, "图片“图像.png”下载失败（HTTP 403）")).toBe("Image “图像.png” download failed (HTTP 403)");
    expect(translateTaskTransferMessage(i18n.t, "其他诊断信息")).toBe("其他诊断信息");
  });
});
