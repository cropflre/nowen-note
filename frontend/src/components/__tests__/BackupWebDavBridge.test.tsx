import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BackupWebDavBridge from "../BackupWebDavBridge";
import zh from "@/i18n/locales/zh-CN.json";

import { confirm as confirmDialog } from "@/components/ui/confirm";
import { withSudo } from "@/lib/api";

const i18nMock = vi.hoisted(() => ({ value: null as null | { t: (key: string) => string; i18n: { language: string } } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => {
    i18nMock.value ??= {
      t: (key: string) => {
        const found = key.split(".").reduce<unknown>(
          (value, part) => (value as Record<string, unknown> | undefined)?.[part],
          zh,
        );
        return typeof found === "string" ? found : key;
      },
      i18n: { language: "zh-CN" },
    };
    return i18nMock.value;
  },
}));
vi.mock("@/lib/api", () => ({ getBaseUrl: () => "", withSudo: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn(), prompt: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const config = {
  enabled: true,
  configured: true,
  endpoint: "http://nas.local/dav",
  username: "backup",
  passwordSet: true,
  remotePath: "nowen-note/backups",
  uploadOnAutoBackup: false,
  insecureHttp: true,
  remoteDirectory: "nowen-note/backups",
  status: { lastTestAt: null, lastTestOk: null, lastUploadAt: null, lastFilename: null, lastError: null },
};
// 文件名里的时间戳来自 toISOString()（UTC）；createdAt 才是真实时刻。
const rows = [
  { filename: "nowen-backup-full-2026-11-06T23-35-20-f269eb1e.zip", type: "full", size: 34_700_000, createdAt: "2026-11-06T23:35:20.000Z" },
  { filename: "nowen-backup-db-only-2026-11-06T23-33-11-c2d651f4.bak", type: "db-only", size: 4_800_000, createdAt: "2026-11-06T23:33:11.000Z" },
];

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(String(url).endsWith("/backups/webdav") ? config : rows),
  })));
  const slot = document.createElement("div");
  slot.setAttribute("data-nowen-backup-webdav-host", "true");
  document.body.appendChild(slot);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const mount = async () => {
  await act(async () => { root.render(<BackupWebDavBridge />); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const toggle = document.querySelector<HTMLButtonElement>('[data-nowen-backup-webdav-host] button[aria-expanded]');
  if (toggle && toggle.getAttribute("aria-expanded") !== "true") {
    await act(async () => { toggle.click(); });
  }
};
const options = () => Array.from(document.querySelectorAll<HTMLOptionElement>("select option"));

describe("WebDAV 手动上传下拉的备份时间", () => {
  it("显示 createdAt 的本地时间，而不是文件名里的 UTC 时间戳", async () => {
    await mount();
    const [full, dbOnly] = options();

    expect(full.textContent).toContain(new Date(rows[0].createdAt).toLocaleString("zh-CN"));
    expect(dbOnly.textContent).toContain(new Date(rows[1].createdAt).toLocaleString("zh-CN"));
    expect(full.textContent).not.toContain("23-35-20");
    expect(full.textContent).not.toContain("nowen-backup-");
  });

  it("同时给出备份类型和大小，且上传仍以真实文件名为值", async () => {
    await mount();
    const [full, dbOnly] = options();

    expect(full.textContent).toContain(zh.dataManager.overview.full);
    expect(full.textContent).toContain("33.1 MB");
    expect(dbOnly.textContent).toContain(zh.dataManager.overview.databaseOnly);
    expect(full.value).toBe(rows[0].filename);
    expect(dbOnly.value).toBe(rows[1].filename);
  });

  it("支持直接删除当前选中的本地备份（即便未启用 WebDAV）并同步刷新列表", async () => {
    let currentRows = [...rows];
    const deleteCalls: Array<{ url: string; method?: string; sudoToken?: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        const headers = init.headers as Record<string, string> | undefined;
        deleteCalls.push({ url, method: init.method, sudoToken: headers?.["X-Sudo-Token"] ?? null });
        currentRows = currentRows.filter((row) => !url.endsWith(encodeURIComponent(row.filename)));
        return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(
          String(url).endsWith("/backups/webdav") ? { ...config, enabled: false } : currentRows,
        ),
      };
    }));
    vi.mocked(confirmDialog).mockResolvedValueOnce(true);
    vi.mocked(withSudo).mockImplementationOnce(async (action) => ({
      result: await action("sudo-tok-1"),
      sudoToken: "sudo-tok-1",
    }));

    const changed = vi.fn();
    window.addEventListener("nowen-backups-changed", changed);
    try {
      await mount();
      const uploadButton = Array.from(document.querySelectorAll("button"))
        .find((btn) => btn.textContent?.includes(zh.webdav.uploadToWebdav))!;
      const deleteButton = Array.from(document.querySelectorAll("button"))
        .find((btn) => btn.textContent?.includes(zh.webdav.deleteBackup))!;

      expect(uploadButton.disabled).toBe(true);
      expect(deleteButton.disabled).toBe(false);

      await act(async () => { deleteButton.click(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

      expect(confirmDialog).toHaveBeenCalledWith(expect.objectContaining({
        title: zh.webdav.deleteBackupTitle,
        danger: true,
      }));
      expect(deleteCalls).toEqual([{
        url: `/backups/${encodeURIComponent(rows[0].filename)}`,
        method: "DELETE",
        sudoToken: "sudo-tok-1",
      }]);
      expect(changed).toHaveBeenCalledTimes(1);
      expect(options().map((opt) => opt.value)).toEqual([rows[1].filename]);
    } finally {
      window.removeEventListener("nowen-backups-changed", changed);
    }
  });
});
