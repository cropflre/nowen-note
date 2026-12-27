import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncSettingsPanel } from "../settings/SyncSettingsPanel";
import type { SyncSettingsResponse } from "@/lib/syncLocalApi";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import zhCN from "../../i18n/locales/zh-CN.json";
import zhTW from "../../i18n/locales/zh-TW.json";
import en from "../../i18n/locales/en.json";
import ja from "../../i18n/locales/ja.json";
import ko from "../../i18n/locales/ko.json";
const locales = { "zh-CN": zhCN, "zh-TW": zhTW, en, ja, ko };
const i18n = createInstance();


const mocks = vi.hoisted(() => ({
  prepare: vi.fn(), preview: vi.fn(), apply: vi.fn(), settings: vi.fn(), diagnostics: vi.fn(), login: vi.fn(), bootstrap: vi.fn(),
  disable: vi.fn(), connect: vi.fn(), syncNow: vi.fn(),
}));
vi.mock("@/lib/syncLocalApi", () => ({
  prepareAccountLibrary: mocks.prepare, previewTreeQueueRepair: mocks.preview, applyTreeQueueRepair: mocks.apply,
  fetchSyncSettings: mocks.settings, fetchSyncDiagnostics: mocks.diagnostics,
  loginSyncServer: mocks.login, startSyncBootstrap: mocks.bootstrap,
  disableSync: mocks.disable, connectSyncServer: mocks.connect,
  triggerSyncNow: mocks.syncNow,
  SyncV2DisabledError: class extends Error {},
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement, settings: SyncSettingsResponse;
const profile = { id: "profile-1", name: "My server", serverUrl: "https://notes.example.com", enabled: true };
beforeEach(async () => {
  if (!i18n.isInitialized) {
    await i18n.use(initReactI18next).init({
      lng: "zh-CN", fallbackLng: false, interpolation: { escapeValue: false },
      resources: Object.fromEntries(Object.entries(locales).map(([lang, translation]) => [lang, { translation }])),
    });
  } else {
    await i18n.changeLanguage("zh-CN");
  }
  vi.resetAllMocks();
  settings = { mode: "device-only", activeProfile: null, profiles: [], authorized: false, authorizationState: "missing", engineRunning: false };
  mocks.settings.mockImplementation(async () => settings);
  mocks.diagnostics.mockResolvedValue({ pendingMutations: 2, conflictCount: 0, localCursor: 0, pendingSample: [] });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const mount = async () => { await act(async () => root.render(<I18nextProvider i18n={i18n}><SyncSettingsPanel /></I18nextProvider>)); };
const button = (name: string) => [...host.querySelectorAll("button")].find(node => node.textContent === name)!;
const click = async (name: string) => { await act(async () => button(name).click()); };
const fill = async (name: string, value: string) => {
  const input = [...host.querySelectorAll("input")].find(node => node.type !== "checkbox" && node.labels?.[0]?.textContent?.includes(name))!;
  expect(input, `labeled input: ${name}`).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const submit = async () => {
  await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
};
const enable = (engineRunning = true) => {
  settings = { mode: "server", activeProfile: profile, profiles: [profile], authorized: true, authorizationState: "ready", engineRunning };
};

describe("desktop sync settings actions", () => {
  it("verifies a separate library with 2FA without changing the current binding or passing credentials to Electron", async () => {
    enable();
    settings.supportsAccountLibraries = true;
    const library = { id: "b".repeat(64), username: "bob", serverUrl: profile.serverUrl };
    const switchTo = vi.fn().mockResolvedValue({ ok: false, canceled: true });
    const list = vi.fn().mockResolvedValue({ activeId: "default", libraries: [] });
    vi.stubGlobal("nowenDesktop", { accountLibraries: { list, switchTo } });
    try {
      mocks.prepare.mockResolvedValueOnce({ requiresTwoFactor: true, ticket: "ticket", username: "bob" })
        .mockResolvedValueOnce({ library });
      await mount();
      await click("添加独立账号库");
      await fill("账号", "bob");
      await fill("密码", "private-password");
      await submit();
      expect(switchTo).not.toHaveBeenCalled();
      await fill("双重验证代码或恢复码", "123456");
      await submit();
      expect(mocks.prepare).toHaveBeenLastCalledWith({ serverUrl: profile.serverUrl, ticket: "ticket", code: "123456" });
      expect(switchTo.mock.calls).toEqual([[library]]);
      expect(mocks.login).not.toHaveBeenCalled();
      expect(mocks.bootstrap).not.toHaveBeenCalled();
      await click("取消添加");
      expect(host.querySelector("form")).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("prefills only the account name and address in an empty library and can return to the default library", async () => {
    settings.supportsAccountLibraries = true;
    const library = { id: "a".repeat(64), username: "alice", serverUrl: profile.serverUrl };
    const switchTo = vi.fn().mockResolvedValue({ ok: true });
    const list = vi.fn().mockResolvedValue({ activeId: library.id, libraries: [library] });
    vi.stubGlobal("nowenDesktop", { accountLibraries: { list, switchTo } });
    try {
      await mount();
      expect([...host.querySelectorAll("form input")].map(node => (node as HTMLInputElement).value))
        .toEqual([library.serverUrl, library.username, ""]);
      const select = host.querySelector("select")!;
      await act(async () => {
        select.value = "default";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(switchTo).toHaveBeenCalledWith("default");
      expect(mocks.login).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it("shows a requested follow-up check separately from a completed check", async () => {
    enable();
    mocks.syncNow.mockResolvedValue({ engineRunning: true, inProgress: true, rerunRequested: true, status: { state: "syncing" } });
    await mount();
    await click("立即同步");
    expect(host.textContent).toContain("已请求在本轮结束后再检查一次");
  });

  it("DCC-004: 目录队列阻塞时展示本机对象和原因，先预览再明确确认，诊断不含标题", async () => {
    enable();
    const issue = { entityId: "notebook:a", title: "新手教程", operation: "delete", reason: "MISSING_DEPENDENCY" };
    mocks.diagnostics.mockResolvedValue({ profileId: profile.id, pendingMutations: 1, conflictCount: 0,
      pendingSample: [], lastError: "VERSION_CONFLICT", treeQueueIssues: [issue] });
    mocks.preview.mockResolvedValue({ token: "preview-1", changes: [{ title: issue.title,
      local: { parentId: "left", sortOrder: 4 }, remote: { parentId: "right", sortOrder: 8 } }] });
    mocks.apply.mockResolvedValue({ backupFilename: "safe.zip", resolved: 1 });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      await mount();
      expect(host.textContent).not.toContain("无冲突");
      expect(host.textContent).toContain(issue.title);
      expect(host.textContent).toContain("缺少依赖");
      await click("复制诊断");
      expect(writeText.mock.calls[0][0]).not.toContain(issue.title);
      await click("预览修复");
      expect(mocks.preview).toHaveBeenCalledWith(issue.entityId);
      expect(mocks.apply).not.toHaveBeenCalled();
      await click("取消");
      expect(mocks.apply).not.toHaveBeenCalled();
      await click("预览修复");
      await click("备份并采用服务器版本");
      expect(mocks.apply).toHaveBeenCalledWith(issue.entityId, "preview-1");
      expect(host.textContent).toContain("safe.zip");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(Object.entries(locales))("renders localized desktop status and connection form in %s", async (language, messages) => {
    await mount();
    await act(async () => { await i18n.changeLanguage(language); });
    expect(host.textContent).toContain(messages.desktopSyncPanel.title);
    expect(host.textContent).toContain(messages.desktopSyncPanel.notEnabled);
    expect(host.textContent).toContain(messages.desktopSyncPanel.connectTitle);
    expect(host.textContent).toContain(messages.desktopSyncPanel.serverAddress);
    expect(host.textContent).toContain(messages.desktopSyncPanel.loginSync);
    if (language === "en" || language === "ko") expect(host.textContent).not.toMatch(/[\p{Script=Han}]/u);
    expect(mocks.login).not.toHaveBeenCalled();
    expect(mocks.disable).not.toHaveBeenCalled();
  });
  it("replaces misleading radios with a status and labeled connection form", async () => {
    await mount();
    expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    expect(host.textContent).toContain("未开启");
    expect(button("登录并开启同步")).toBeTruthy();
    await fill("服务器地址", profile.serverUrl);
    await fill("账号", "alice");
    await fill("密码", "test-password");
    mocks.login.mockImplementation(async () => { enable(); return { bootstrapRequired: false, engineRunning: true }; });
    await submit();
    expect(mocks.login).toHaveBeenCalledWith({ serverUrl: profile.serverUrl, username: "alice", password: "test-password" });
    expect(host.textContent).toContain("已开启");
    expect(button("关闭同步")).toBeTruthy();
    expect(host.textContent).not.toContain("同步已完成");
  });

  it("shows login and initialization progress and prevents duplicate submissions (DCC-001)", async () => {
    let loginDone!: (value: unknown) => void, bootstrapDone!: (value: unknown) => void;
    mocks.login.mockImplementation(() => new Promise(resolve => { loginDone = resolve; }));
    mocks.bootstrap.mockImplementation(() => new Promise(resolve => { bootstrapDone = resolve; }));
    await mount();
    await fill("服务器地址", profile.serverUrl); await fill("账号", "alice"); await fill("密码", "password");
    await submit();
    expect(button("正在登录…").disabled).toBe(true);
    expect([...host.querySelectorAll("input")].every(input => input.disabled)).toBe(true);
    await submit();
    expect(mocks.login).toHaveBeenCalledOnce();
    await act(async () => { enable(false); loginDone({ bootstrapRequired: true }); });
    expect(button("正在初始化同步…").disabled).toBe(true);
    await act(async () => { bootstrapDone({ status: "failed", engineRunning: false, error: "network unavailable" }); });
    expect(host.textContent).toContain("network unavailable");
    expect(host.textContent).toContain("待完成首次同步");
    expect(host.textContent).not.toContain("首次同步已完成");
    expect(button("继续首次同步")).toBeTruthy();
  });

  it("supports two-factor login and code submission", async () => {
    mocks.login.mockResolvedValueOnce({ requiresTwoFactor: true, ticket: "ticket", username: "alice" });
    await mount();
    await fill("服务器地址", profile.serverUrl); await fill("账号", "alice"); await fill("密码", "password");
    await submit();
    expect(button("验证并开启同步")).toBeTruthy();
    await fill("双重验证代码或恢复码", "recovery-code");
    mocks.login.mockImplementationOnce(async () => { enable(); return { bootstrapRequired: false }; });
    await submit();
    expect(mocks.login).toHaveBeenLastCalledWith({ serverUrl: profile.serverUrl, ticket: "ticket", code: "recovery-code" });
    expect(host.textContent).toContain("已开启");
  });

  it("keeps the form available after rejected credentials without enabling sync", async () => {
    mocks.login.mockRejectedValueOnce(new Error("账号或密码错误"));
    await mount();
    await fill("服务器地址", profile.serverUrl); await fill("账号", "alice"); await fill("密码", "wrong-password");
    await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("账号或密码错误");
    expect(host.textContent).toContain("未开启");
    expect(button("登录并开启同步").disabled).toBe(false);
    expect(mocks.bootstrap).not.toHaveBeenCalled();
  });

  it("continues initialization and shows enabled only after confirmed settings reload", async () => {
    enable(false);
    mocks.bootstrap.mockImplementation(async () => { enable(); return { status: "ready", engineRunning: true }; });
    await mount();
    expect(host.textContent).toContain("待完成首次同步");
    await click("继续首次同步");
    expect(mocks.bootstrap).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("已开启");
    expect(host.textContent).toContain("同步初始化已完成");
    expect(button("继续首次同步")).toBeUndefined();
  });

  it("closes sync explicitly and keeps the saved server for re-login (DCC-003)", async () => {
    enable();
    mocks.disable.mockImplementation(async () => {
      settings = { ...settings, mode: "device-only", activeProfile: null, authorized: false, authorizationState: "missing", engineRunning: false };
      return { message: "已停止同步，本机笔记和待同步修改仍保留。" };
    });
    await mount(); await click("关闭同步");
    expect(mocks.disable).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("未开启");
    expect(host.textContent).toContain("待同步修改仍保留");
    expect(button("登录并开启同步")).toBeTruthy();
    expect(host.querySelector<HTMLInputElement>('input[type="url"]')?.value).toBe(profile.serverUrl);
  });

  it("does not show a successful state change when closing fails", async () => {
    enable(); mocks.disable.mockRejectedValueOnce(new Error("database unavailable"));
    await mount(); await click("关闭同步");
    expect(host.textContent).toContain("已开启");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("database unavailable");
  });

  it("shows read failure with retry instead of assuming sync is off", async () => {
    mocks.settings.mockRejectedValueOnce(new Error("database unavailable"));
    await mount();
    expect(host.textContent).toContain("暂时无法读取同步设置");
    expect(host.textContent).not.toContain("未开启");
    expect(host.querySelector("form")).toBeNull();
    await click("重试");
    expect(host.textContent).toContain("未开启");
    expect(host.textContent).not.toContain("database unavailable");
  });

  it("shows unknown state after a refresh fails, then recovers on retry", async () => {
    enable(); await mount();
    mocks.settings.mockRejectedValueOnce(new Error("database unavailable"));
    await click("刷新");
    expect(host.textContent).toContain("暂时无法读取同步设置");
    expect(button("关闭同步")).toBeUndefined();
    await click("重试");
    expect(host.textContent).toContain("已开启");
  });

  it("keeps confirmed settings when only diagnostics fail without claiming sync completion (DCC-001)", async () => {
    enable(); mocks.diagnostics.mockRejectedValueOnce(new Error("diagnostics unavailable"));
    await mount();
    expect(host.textContent).toContain("已开启");
    expect(host.textContent).toContain("诊断信息暂时不可用");
    expect(button("刷新状态")).toBeTruthy();
    expect(host.textContent).not.toContain("同步已完成");
  });

  it("requests re-login after authorization expires and preserves the configured address", async () => {
    enable(); settings = { ...settings, authorized: false, authorizationState: "expired" };
    await mount();
    expect(host.textContent).toContain("需要重新登录");
    expect(host.textContent).toContain("未同步修改仍保留在本机");
    expect(button("登录并开启同步")).toBeTruthy();
    expect(host.querySelector<HTMLInputElement>('input[type="url"]')?.value).toBe(profile.serverUrl);
  });

  it("resumes an authorized paused profile using its existing server", async () => {
    settings = { ...settings, authorized: true, authorizationState: "ready", profiles: [profile] };
    mocks.connect.mockImplementation(async () => { enable(); return { message: "已恢复后台同步。" }; });
    await mount(); await click("恢复同步");
    expect(mocks.connect).toHaveBeenCalledWith({ serverUrl: profile.serverUrl });
    expect(host.textContent).toContain("已开启");
  });

  it("DCC-001: an empty outbox does not hide personal attachment uploads from the summary or diagnostics", async () => {
    enable();
    const attachmentUploads = { pending: 7, failed: 1, unconfirmed: 3 };
    mocks.diagnostics.mockResolvedValue({ pendingMutations: 0, conflictCount: 0, pendingSample: [], attachmentUploads });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    try {
      await mount();
      expect(host.textContent).not.toContain("已全部上传");
      expect(host.textContent).toContain("7 个附件待上传");
      expect(host.textContent).toContain("1 个上传失败");
      expect(host.textContent).toContain("3 个待核对");
      await click("复制诊断");
      expect(JSON.parse(writeText.mock.calls[0][0]).attachmentUploads).toEqual(attachmentUploads);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("provides one-click manual sync and keeps active attachment downloads ahead of minor failures", async () => {
    enable();
    mocks.diagnostics.mockResolvedValue({
      profileId: profile.id,
      serverUrl: profile.serverUrl,
      deviceId: "dev-1",
      localCursor: 42,
      pendingMutations: 0,
      conflictCount: 0,
      lastSyncAt: "2026-11-27 08:30:00",
      lastSeenAt: "2026-11-27 08:30:00",
      lastError: null,
      pendingSample: [],
      offline: {
        supported: true,
        scopeKey: "personal",
        contentState: "ready",
        verifiedSequence: 42,
        verifiedAt: "2026-11-27 08:30:00",
        attachments: { total: 100, available: 25, pendingDownloads: 74, failedDownloads: 1, missingFiles: 0 },
        fullyAvailable: false,
        verificationPending: false,
      },
    });
    mocks.syncNow.mockResolvedValueOnce({ engineRunning: true });
    await mount();
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("25");
    expect(host.textContent).toContain("另有 1 个附件暂未下载成功");
    expect(host.querySelector("details")?.open).toBe(false);
    await click("立即同步");
    expect(mocks.syncNow).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("已触发一轮同步检查");
  });

  it("uses the actual engine pendingMutations and reports a cycle already in progress", async () => {
    enable();
    mocks.syncNow.mockResolvedValueOnce({ engineRunning: true, status: { state: "idle", pendingMutations: 7 } })
      .mockResolvedValueOnce({ engineRunning: true, status: { state: "syncing", pendingMutations: 0 } });
    await mount();
    await click("立即同步");
    expect(host.textContent).toContain("仍有 7 条修改等待上传");
    await click("立即同步");
    expect(host.textContent).toContain("同步已在后台持续进行");
  });

  it.each([
    [{ state: "idle", pendingMutations: 0, pendingCount: 9 }, "已触发一轮同步检查。"],
    [{ state: "offline", pendingMutations: 2 }, "当前处于离线状态"],
    [{ state: "conflict", conflictCount: 3, pendingMutations: 1 }, "发现 3 项冲突"],
  ])("distinguishes completed, offline and conflict results %j", async (status, label) => {
    enable();
    mocks.syncNow.mockResolvedValueOnce({ engineRunning: true, status });
    await mount();
    await click("立即同步");
    expect(host.textContent).toContain(label);
    expect(host.textContent).not.toContain("仍有 9 条修改等待上传");
  });

  it("does not prompt a mixed library to start reconciling", async () => {
    enable(false);
    settings.libraryBlocked = true;
    settings.authorized = false;
    await mount();
    expect(host.textContent).toContain("无法确认原库的唯一同步账号");
    expect(host.querySelector("form")).toBeNull();
    expect(mocks.bootstrap).not.toHaveBeenCalled();
  });

  it("reports real sync failure from triggerSyncNow instead of showing a misleading success notice", async () => {
    enable();
    mocks.syncNow.mockResolvedValueOnce({
      engineRunning: true,
      status: { running: true, state: "error", lastError: "AUTH_EXPIRED", localAuthoritative: true },
    });
    await mount();
    await click("立即同步");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("登录授权已失效");
  });

  it("reloads diagnostics immediately when desktop sync changed event fires", async () => {
    enable();
    mocks.diagnostics
      .mockResolvedValueOnce({ pendingMutations: 0, conflictCount: 2, localCursor: 10, pendingSample: [] })
      .mockResolvedValueOnce({ pendingMutations: 0, conflictCount: 0, localCursor: 11, pendingSample: [] });
    await mount();
    expect(host.textContent).toContain("2 项待处理");

    await act(async () => {
      window.dispatchEvent(new CustomEvent("nowen:desktop-sync-changed"));
    });
    expect(host.textContent).toContain("无冲突");
  });

  it("warns and requires confirmation before switching to a different server when local notes already exist", async () => {
    mocks.settings.mockResolvedValue({
      mode: "device-only",
      activeProfile: null,
      profiles: [{
        id: "old-p",
        name: "192.168.1.192:3001",
        serverUrl: "http://192.168.1.192:3001",
        remoteUserId: "u-old",
        enabled: false,
      }],
      localNoteCount: 250,
      authorized: false,
      authorizationState: "missing",
      engineRunning: false,
    });
    await mount();
    await fill("服务器地址", "http://note.nowen.cn");
    await fill("账号", "cropflre");
    await fill("密码", "secret");

    expect(host.textContent).toContain("本机已有 250 篇笔记");
    expect(host.textContent).toContain("http://192.168.1.192:3001");

    // 未勾选确认前提交会被拦截，不会误把旧库上传到新服务器
    await submit();
    expect(mocks.login).not.toHaveBeenCalled();

    // 勾选确认后才允许提交连接
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => { checkbox.click(); });
    await submit();
    expect(mocks.login).toHaveBeenCalledWith({
      serverUrl: "http://note.nowen.cn",
      username: "cropflre",
      password: "secret",
    });
  });

  it("stops spinning and hides the stuck progress bar when remaining attachments are deferred on server (DCC-005)", async () => {
    enable();
    mocks.diagnostics.mockResolvedValue({
      profileId: profile.id,
      serverUrl: profile.serverUrl,
      deviceId: "dev-1",
      localCursor: 42,
      pendingMutations: 0,
      conflictCount: 0,
      lastSyncAt: "2026-12-02 16:39:46",
      lastSeenAt: "2026-12-02 16:39:46",
      lastError: null,
      pendingSample: [],
      offline: {
        supported: true,
        scopeKey: "personal",
        contentState: "ready",
        verifiedSequence: 42,
        verifiedAt: "2026-12-02 16:39:46",
        attachments: {
          total: 485,
          available: 472,
          pendingDownloads: 12,
          deferredDownloads: 12,
          failedDownloads: 1,
          deferredFailedDownloads: 1,
          missingFiles: 0,
        },
        fullyAvailable: false,
        verificationPending: false,
      },
    });
    await mount();
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(host.querySelector('.animate-spin')).toBeNull();
    expect(host.textContent).toContain(zhCN.offlineAvailability.partialReady);
    expect(host.textContent).toContain(i18n.t("offlineAvailability.countsUnavailable", { available: 472, total: 485, unavailable: 13 }));
    expect(host.textContent).toContain(i18n.t("offlineAvailability.skippedRemoteHint", { count: 13 }));
    expect(host.textContent).not.toContain(zhCN.offlineAvailability.attachments);
    expect(host.textContent).not.toContain("另有 1 个附件暂未下载成功");
  });
});
