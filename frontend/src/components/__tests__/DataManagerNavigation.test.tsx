import type { api } from "@/lib/api";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import SystemFullDataTransferBridge from "../SystemFullDataTransferBridge";
import DataManager, { DataFileSection } from "../DataManager";
import { consumeMobileBack, registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import zh from "@/i18n/locales/zh-CN.json";
import en from "@/i18n/locales/en.json";
const mocks = vi.hoisted(() => ({ me: vi.fn(), health: vi.fn(), vacuum: vi.fn(), cleanup: vi.fn(), confirm: vi.fn(), download: vi.fn(), dryRun: vi.fn(), import: vi.fn(), export: vi.fn(), backupStatus: vi.fn(), deviceOnly: false,
  getStorageConfig: vi.fn(), putStorageConfig: vi.fn(), getInfo: vi.fn(), getStorageStatus: vi.fn(), language: "zh-CN",
  workspace: vi.fn(), actions: { refreshNotes: vi.fn(), refreshNotebooks: vi.fn(), setNotebooks: vi.fn(), setSelectedNotebook: vi.fn(), setActiveNote: vi.fn(), setViewMode: vi.fn(), setMobileView: vi.fn() },
}));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => translate(key) } }));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm, prompt: vi.fn() }));
vi.mock("@/lib/mobileLocalMode", () => ({ isMobileLocalMode: () => mocks.deviceOnly }));
// MigrationHub 的加载副作用依赖 t；与 react-i18next 一样保持 t 引用稳定，避免测试中反复重载。
const translate = (key: string, params?: Record<string, unknown> | string) => {
  const translations = mocks.language === "en" ? en : zh;
  const copy = (key.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], translations) as string | undefined) || key;
  return copy.replace(/{{(\w+)}}/g, (whole, name) => typeof params === "object" && params !== null ? String(params[name] ?? whole) : whole);
};
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate }) }));
vi.mock("@/store/AppContext", () => ({ useApp: () => ({ state: { notebooks: [] } }), useAppActions: () => mocks.actions }));
vi.mock("@/lib/api", () => ({ getBaseUrl: () => "/api", getServerUrl: () => "", getCurrentWorkspace: () => "other-global-space", setCurrentWorkspace: mocks.workspace, withSudo: async (run: (token: string) => Promise<unknown>) => ({ result: await run("sudo"), sudoToken: "sudo" }), api: {
  dataFile: { vacuum: mocks.vacuum, getInfo: mocks.getInfo, cleanupOrphans: mocks.cleanup },
  attachmentsAdmin: {
    getStorageConfig: mocks.getStorageConfig, putStorageConfig: mocks.putStorageConfig,
    getStorageStatus: mocks.getStorageStatus, scanHealth: mocks.health,
  },
  getMe: mocks.me, getWorkspaces: async () => [{ id: "chosen-space", name: "工作区 A" }], downloadNowenPackage: mocks.download, dryRunNowenPackage: mocks.dryRun, importNowenPackage: mocks.import,
  backup: { status: mocks.backupStatus, list: async () => [] },
  getNotebooks: async () => [{ id: "import-folder", name: "语雀导入" }],
  getNote: async (id: string) => ({ id, notebookId: "import-folder", title: "导入的文档" }),
} }));
vi.mock("@/lib/exportService", () => ({ exportAllNotes: mocks.export }));
vi.mock("@/lib/backupWebDavApi", () => ({ backupWebDavApi: { config: async () => ({ enabled: false, configured: false }) } }));
vi.mock("@/lib/desktopBridge", () => ({
  isDesktop: () => false,
  getDesktopMigrationBridge: () => null,
}));
vi.mock("@/components/MiCloudImport", () => ({ default: () => null }));
vi.mock("@/components/OppoCloudImport", () => ({ default: () => null }));
vi.mock("@/components/iCloudImport", () => ({ default: () => null }));
vi.mock("@/components/YoudaoImport", () => ({ default: () => null }));
vi.mock("@/components/ObsidianImport", () => ({ default: () => null }));
vi.mock("@/components/YuqueFileImport", () => ({ default: (props: any) => <div>
  <span>yuque-target:{props.workspaceId}</span>
  <button onClick={() => props.onBusyChange(true)}>yuque-busy</button>
  <button onClick={() => void props.onView({ firstNoteId: "imported-note" })}>yuque-view</button>
</div> }));
vi.mock("@/components/WeChatFavoritesImport", () => ({ default: () => null }));
vi.mock("@/components/UrlImport", () => ({ default: () => null }));
vi.mock("@/components/RemoteImageLocalizationPanel", () => ({ default: () => null }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
beforeEach(() => {
  vi.clearAllMocks(); mocks.me.mockResolvedValue({ id: "admin", username: "admin", role: "admin" });
  localStorage.clear();
  mocks.deviceOnly = false;
  mocks.language = "zh-CN";
  mocks.getInfo.mockResolvedValue(null);
  mocks.getStorageStatus.mockResolvedValue({ storage: { driver: "local" }, db: { rows: 0 }, local: { files: 0 } });
  mocks.backupStatus.mockResolvedValue({ backupDirWritable: true, autoBackupRunning: false, autoBackupIntervalHours: 24 });
  mocks.download.mockResolvedValue({ blob: new Blob(["test"]), filename: "data.nowen.zip" });
  mocks.dryRun.mockResolvedValue({ success: true, package: { counts: { notes: 1, attachments: 1 } } });
  mocks.import.mockResolvedValue({ success: true, counts: { notes: 1, attachments: 1 } });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:test"), revokeObjectURL: vi.fn() }));
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const mount = async () => { await act(async () => root.render(<DataManager />)); };
const click = async (text: string) => { const button = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === text)!; await act(async () => button.click()); };
describe("数据管理首页和迁移范围", () => {
  const openMaintenance = async () => {
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    await act(async () => root.render(<DataFileSection />));
    const toggle = Array.from(host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"))
      .find(button => button.textContent?.includes(zh.dataManager.dataFile.title))!;
    await act(async () => toggle.click());
  };

  it("完整备份面板替换旧版 .data 导入导出时保留全部维护按钮", async () => {
    await openMaintenance();
    await act(async () => root.render(<><DataFileSection /><SystemFullDataTransferBridge /></>));
    expect(host.textContent).toContain(zh.systemTransferUi.download);
    expect(host.querySelector('input[accept*=".sqlite"]')?.closest('[style*="display: none"]')).toBeTruthy();
    const { healthCheckButton, scanOrphansButton, cleanupOrphansButton, vacuumButton } = zh.dataManager.dataFile;
    for (const label of [healthCheckButton, scanOrphansButton, cleanupOrphansButton, vacuumButton]) {
      const button = Array.from(host.querySelectorAll("button")).find(el => el.textContent?.trim() === label);
      expect(button?.closest('[style*="display: none"], [hidden]'), label).toBeNull();
    }
    expect(mocks.cleanup).not.toHaveBeenCalled();
    await act(async () => root.render(<DataFileSection />));
    expect(host.querySelector('input[accept*=".sqlite"]')?.closest('[style*="display: none"]')).toBeNull();
  });

  it("DCC-007: 孤儿附件清理先预演，取消或统计变化时不删除", async () => {
    await openMaintenance();
    const preview = { dryRun: true, revision: "original", totalRemovedItems: 2, totalFreedBytes: 512 };
    mocks.cleanup.mockResolvedValue(preview);
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    await click(zh.dataManager.dataFile.cleanupOrphansButton);
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true, confirmText: "确认清理 2 项" }));
    expect(mocks.cleanup.mock.calls).toEqual([[{ dryRun: true }]]);

    mocks.cleanup.mockResolvedValueOnce(preview).mockResolvedValueOnce({ ...preview, totalRemovedItems: 3 });
    await click(zh.dataManager.dataFile.cleanupOrphansButton);
    expect(mocks.cleanup.mock.calls).toEqual(Array(3).fill([{ dryRun: true }]));
    await click(zh.dataManager.dataFile.cleanupOrphansButton);
    expect(mocks.cleanup.mock.calls.slice(3)).toEqual([[{ dryRun: true }], [{ dryRun: true }], [{ dryRun: false, revision: "original" }]]);

    mocks.cleanup.mockResolvedValueOnce({ dryRun: true, revision: "empty", totalRemovedItems: 0 });
    await click(zh.dataManager.dataFile.cleanupOrphansButton);
    expect(host.textContent).toContain(zh.fileExplorer.storage.nothing);
    expect(mocks.confirm).toHaveBeenCalledTimes(3);
    expect(mocks.cleanup.mock.calls.slice(6)).toEqual([[{ dryRun: true }]]);
  });

  it("清理清单换成等量文件或旧服务器未提供清单时拒绝删除", async () => {
    await openMaintenance();
    const preview = { dryRun: true, totalRemovedItems: 1, totalFreedBytes: 32 };
    mocks.cleanup.mockResolvedValueOnce({ ...preview, revision: "first" })
      .mockResolvedValueOnce({ ...preview, revision: "second" }).mockResolvedValueOnce(preview);
    mocks.confirm.mockResolvedValue(true);
    await click(zh.dataManager.dataFile.cleanupOrphansButton);
    expect(host.textContent).toContain(zh.fileExplorer.storage.changed);
    await click(zh.dataManager.dataFile.cleanupOrphansButton);
    expect(host.textContent).toContain(zh.dataManager.dataFile.upgradeForCleanup);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.cleanup.mock.calls).toEqual(Array(3).fill([{ dryRun: true }]));
  });

  it("清理后刷新体检与容量，区分损坏、待同步和数据库繁忙", async () => {
    await openMaintenance();
    const report = { ok: true, checkedAt: new Date().toISOString(), missingPhysicalFiles: [], danglingReferences: [],
      sharedPhysicalFiles: [], orphans: { reclaimableBytes: 0 } };
    mocks.health.mockResolvedValueOnce({ ...report, ok: false, corruptFiles: [{ id: "1", filename: "bad.jpg" }],
      pendingAttachments: [{ id: "2", filename: "pending.jpg" }] }).mockResolvedValue(report);
    await click(zh.dataManager.dataFile.healthCheckButton);
    expect(host.textContent).toContain("bad.jpg");
    expect(host.textContent).toContain("pending.jpg");
    const calls = mocks.getStorageStatus.mock.calls.length;
    mocks.cleanup.mockResolvedValue({ revision: "catalog", totalRemovedItems: 1, totalFreedBytes: 512 });
    mocks.confirm.mockResolvedValue(true);
    await click(zh.dataManager.dataFile.cleanupOrphansButton);
    expect(mocks.health).toHaveBeenCalledTimes(2);
    expect(mocks.getStorageStatus).toHaveBeenCalledTimes(calls + 1);
    expect(host.textContent).not.toContain("bad.jpg");
    expect(host.textContent).not.toContain("pending.jpg");
    mocks.vacuum.mockRejectedValueOnce({ code: "VACUUM_BUSY" });
    await click(zh.dataManager.dataFile.vacuumButton);
    expect(host.textContent).toContain(zh.dataManager.dataFile.vacuumBusy);
  });

  it("localizes advanced attachment storage, usage counts, and expanded controls", async () => {
    mocks.language = "en";
    mocks.getStorageStatus.mockResolvedValue({ storage: { driver: "local" }, db: { rows: 0, bytes: 0 }, local: { files: 0, bytes: 0, dir: "/data" } });
    mocks.getStorageConfig.mockResolvedValue({ enabled: true, source: "settings", endpoint: "https://s3.example.test", bucket: "notes", region: "auto", prefix: "", accessKeyId: "", customDomain: "" });
    mocks.getInfo.mockResolvedValue({ user: { totalBytes: 29 * 1024, notes: { count: 25, bytes: 29 * 1024 }, attachments: { count: 0, bytes: 0 }, notebookCount: 1 }, dbFile: { total: 5.6 * 1024 * 1024, main: 5.6 * 1024 * 1024, wal: 0, shm: 0 }, system: { noteCount: 25, userCount: 1 } });
    await act(async () => root.render(<DataFileSection />));
    expect(host.textContent).toContain("Attachments: 0 · 0 B (object storage available)");
    expect(host.textContent).toContain("My data: 29 KB · Database: 5.6 MB");
    expect(host.textContent).toContain("25 notes");
    const storageToggle = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
      .find(b => b.textContent?.includes("Attachment storage"))!;
    await act(async () => storageToggle.click());
    expect(host.textContent).toContain("Object-storage settings");
    expect(host.textContent).toContain("Download attachments using direct S3 links");
    expect(host.textContent).toContain("Save and test");
    expect(host.querySelector('input[aria-label="S3 custom domain"]')).not.toBeNull();
    expect(host.textContent).not.toMatch(/[\u3400-\u9fff]/);
  });
  it("仅启用对象存储后显示 S3 直链选项，保存后回显并允许关闭", async () => {
    let config = {
      enabled: false,
      endpoint: "https://storage.example",
      region: "auto",
      bucket: "test",
      accessKeyId: "test",
      prefix: "",
      directDownload: false,
      directPreview: false,
      customDomain: "",
      customDomainPublic: false,
    };
    mocks.getStorageConfig.mockImplementation(async () => config);
    mocks.putStorageConfig.mockImplementation(async input => (config = { ...config, ...input }));
    await act(async () => root.render(<DataFileSection />));
    const storageToggle = Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'))
      .find(b => b.textContent?.includes("附件存储"))!;
    expect(storageToggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => storageToggle.click());
    const checkbox = (label: string) => Array.from(host.querySelectorAll("label"))
      .find(el => el.textContent?.trim() === label)?.querySelector("input");
    const direct = () => checkbox("使用 S3 直链下载附件");
    const preview = () => checkbox("使用 S3 直链预览附件");
    const customDomainPublic = () => checkbox("自定义域名为公开 / CDN 域名（不附带 S3 签名）");
    const customDomainInput = () => host.querySelector<HTMLInputElement>('input[aria-label="S3 自定义域名"]');
    expect(preview()).toBeUndefined();
    expect(direct()).toBeUndefined();
    expect(customDomainPublic()).toBeUndefined();
    expect(customDomainInput()).not.toBeNull();
    await act(async () => checkbox("启用")!.click());
    expect(preview()?.checked).toBe(false);
    expect(customDomainPublic()).toBeUndefined();
    await act(async () => preview()!.click());
    await click("保存配置");
    expect(mocks.putStorageConfig).toHaveBeenCalledWith(expect.objectContaining({
      directPreview: true,
      directDownload: false,
      customDomain: "",
      customDomainPublic: false,
    }), "sudo");
    expect(direct()?.checked).toBe(false);
    await act(async () => direct()!.click());
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      nativeInputValueSetter.call(customDomainInput()!, "https://cdn.example.com");
      customDomainInput()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(customDomainPublic()?.checked).toBe(false);
    await act(async () => customDomainPublic()!.click());
    await click("保存配置");
    expect(mocks.putStorageConfig).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true,
      directDownload: true,
      customDomain: "https://cdn.example.com",
      customDomainPublic: true,
      secretAccessKey: undefined,
    }), "sudo");
    expect(direct()?.checked).toBe(true);
    expect(customDomainPublic()?.checked).toBe(true);
    await act(async () => direct()!.click());
    await click("保存配置");
    expect(config.directDownload).toBe(false);
    expect(preview()?.checked).toBe(true);
    expect(config.customDomain).toBe("https://cdn.example.com");
    expect(config.customDomainPublic).toBe(true);
  });
  it("首页只给出备份、恢复、导入、导出入口；范围在进入迁移流程后出现", async () => {
    await mount();
    expect(host.querySelector("select")).toBeNull();
    expect(host.textContent).not.toContain("本地优先同步");
    expect(host.textContent).not.toContain("任务数据");
    expect(host.textContent).not.toContain("数据库文件");
    await click("导出数据");
    expect(host.querySelector('select[aria-label="选择数据范围"]')).not.toBeNull();
    expect(host.querySelectorAll('input[name="data-export-format"]')).toHaveLength(2);
    await click("返回数据管理");
    expect(host.querySelector("select")).toBeNull();
  });
  it("手机返回键先退回上一页，不会直接关掉设置；导出进行中不离开", async () => {
    const closeSettings = vi.fn();
    const withdraw = registerMobileBackHandler("modal", closeSettings);
    const back = () => act(async () => { consumeMobileBack(); });
    const onOverview = () => host.textContent!.includes("立即备份");
    await mount();
    await click("导出数据");
    await back();
    expect(onOverview()).toBe(true);
    expect(closeSettings).not.toHaveBeenCalled();

    await click("导出数据");
    let finish!: (value: unknown) => void;
    mocks.download.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => host.querySelector<HTMLInputElement>('input[value="nowen"]')!.click());
    await click(zh.note.nowenPackage);
    await back();
    expect(onOverview()).toBe(false);
    await act(async () => finish({ blob: new Blob(["test"]), filename: "data.nowen.zip" }));
    await back();
    expect(onOverview()).toBe(true);

    await back();
    expect(closeSettings).toHaveBeenCalledTimes(1);
    withdraw();
  });
  it("Nowen 数据包导出使用流程中所选工作区，不受全局侧栏空间影响", async () => {
    mocks.download.mockImplementation(async (opts: Parameters<typeof api.downloadNowenPackage>[0]) => {
      opts?.onProgress?.({ phase: "packing", percent: 55, current: 11, total: 20 });
      opts?.onProgress?.({ phase: "done", percent: 100, stats: { notes: 20, attachments: 3, warnings: 0 } });
      return { blob: new Blob(["test"]), filename: "data.nowen.zip" };
    });
    await mount(); await click("导出数据");
    const scope = host.querySelector<HTMLSelectElement>('select[aria-label="选择数据范围"]')!;
    await act(async () => { scope.value = "workspace"; scope.dispatchEvent(new Event("change", { bubbles: true })); });
    const nowen = host.querySelector<HTMLInputElement>('input[value="nowen"]')!;
    await act(async () => nowen.click());
    await click(zh.note.nowenPackage);
    expect(mocks.download).toHaveBeenCalledWith({ workspaceId: "chosen-space", onProgress: expect.any(Function) });
    const progressEl = host.querySelector('[data-testid="nowen-export-progress"]');
    expect(progressEl).not.toBeNull();
    expect(progressEl?.textContent).toContain("100%");
    expect(progressEl?.textContent).toContain("20 篇笔记");
  });
  it("普通用户没有全库备份/高级维护入口，管理员禁用个人导出仍生效", async () => {
    mocks.me.mockResolvedValue({ id: "user", username: "user", role: "user", personalExportEnabled: false });
    await mount();
    expect(host.textContent).not.toContain("立即备份");
    expect(host.textContent).not.toContain("高级数据管理");
    await click("导出数据");
    expect(host.textContent).toContain(zh.dataManager.scope.personalExportDisabled);
    expect(host.querySelector('option[value="workspace"]')).toBeNull();
    const exportButton = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(zh.dataManager.exportAsZip))!;
    expect(exportButton.disabled).toBe(true);
  });
  it("Android 独立本机空间不请求服务器备份状态", async () => {
    mocks.deviceOnly = true;
    await mount();
    expect(mocks.backupStatus).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("立即备份");
    expect(host.textContent).toContain("导出数据");
  });
  it("Nowen 导入的预览与正式导入使用同一个所选工作区", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mocks.import.mockImplementation(async (_file: File, opts: Parameters<typeof api.importNowenPackage>[1]) => {
      opts?.onProgress?.({ phase: "importing", percent: 78, current: 1, total: 1 });
      opts?.onProgress?.({ phase: "done", percent: 100, counts: { notes: 1, attachments: 1 } });
      return { success: true, counts: { notes: 1, attachments: 1 } };
    });
    await mount(); await click("导入笔记"); await click("其他格式（Word、有道云、语雀、微信收藏等）");
    const method = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(zh.dataManager.importMethodNowenDesc))!;
    await act(async () => method.click());
    const scope = host.querySelector<HTMLSelectElement>('select[aria-label="选择数据范围"]')!;
    await act(async () => { scope.value = "workspace"; scope.dispatchEvent(new Event("change", { bubbles: true })); });
    const file = new File(["fixture"], "notes.nowen.zip", { type: "application/zip" });
    const input = host.querySelector<HTMLInputElement>('#nowen-package-import-input')!;
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(mocks.dryRun).toHaveBeenCalledWith(file, { workspaceId: "chosen-space", onProgress: expect.any(Function) });
    expect(mocks.import).toHaveBeenCalledWith(file, { workspaceId: "chosen-space", onProgress: expect.any(Function) });
    const progressEl = host.querySelector('[data-testid="nowen-import-progress"]');
    expect(progressEl).not.toBeNull();
    expect(progressEl?.textContent).toContain("100%");
    expect(progressEl?.textContent).toContain("1 篇笔记");
  });
  it("语雀使用所选空间，查看结果切换空间并直接打开移动端编辑页", async () => {
    await mount(); await click("导入笔记"); await click("其他格式（Word、有道云、语雀、微信收藏等）");
    const method = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(zh.yuqueFileImport.sourceDescription))!;
    await act(async () => method.click());
    const scope = host.querySelector<HTMLSelectElement>('select[aria-label="选择数据范围"]')!;
    await act(async () => { scope.value = "workspace"; scope.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.textContent).toContain("yuque-target:chosen-space");
    const dispatch = vi.spyOn(window, "dispatchEvent");
    await click("yuque-view");
    expect(mocks.workspace).toHaveBeenCalledWith("chosen-space");
    expect(mocks.actions.setActiveNote).toHaveBeenCalledWith(expect.objectContaining({ id: "imported-note" }));
    expect(mocks.actions.setSelectedNotebook).toHaveBeenCalledWith("import-folder");
    expect(mocks.actions.setViewMode).toHaveBeenCalledWith("notebook");
    expect(mocks.actions.setMobileView).toHaveBeenCalledWith("editor");
    expect(dispatch.mock.calls.some(([event]) => event.type === "nowen:close-settings")).toBe(true);
    await click("yuque-busy");
    expect(scope.disabled).toBe(true);
    expect(method.disabled).toBe(true);
  });
});
