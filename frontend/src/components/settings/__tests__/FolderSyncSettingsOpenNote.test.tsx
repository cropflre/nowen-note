// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const NOTE_A = "123e4567-e89b-42d3-a456-426614174216";
vi.mock("@/lib/api", () => ({ api: { getNotebooks: async () => [{ id: "nb", name: "用户笔记本" }], getWorkspaces: async () => [] } }));
vi.mock("@/lib/folderSyncRunner", () => ({ runFolderSyncOnce: vi.fn() }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn() }));

import i18n from "@/i18n";
import FolderSyncSettings from "../FolderSyncSettings";
import { getCurrentNoteAppRoute, subscribeNoteAppPath } from "@/lib/noteDeepLink";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  const config = { folderId: "folder", folderPath: "D:/我的目录", targetNotebookId: "nb", includeSubfolders: true, fileTypes: [".md"], enabled: false, intervalMinutes: null };
  Object.assign(window, { nowenDesktop: { isDesktop: true, folderSync: {
    getConfigs: async () => [config],
    listConfigs: async () => [config],
    getIndex: async () => [{ relativePath: "文件.md", status: "synced", size: 1, noteId: NOTE_A }],
    getLogs: async () => [],
  } } });
  window.history.replaceState(null, "", "/");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, "nowenDesktop");
  await i18n.changeLanguage("zh-CN");
});

it.each(["/", `/notes/${NOTE_A}`])("扫描报告里的“打开对应笔记”会关掉设置并打开笔记（当前路径 %s）", async (path) => {
  window.history.replaceState(null, "", path);
  const order: string[] = [];
  const onClose = () => order.push("close");
  window.addEventListener("nowen:close-settings", onClose);
  const off = subscribeNoteAppPath(() => order.push("open"));
  try {
    await act(async () => { root.render(<FolderSyncSettings />); });
    await act(async () => { [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("查看扫描报告"))!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[title="打开对应笔记"]')!.click(); });
  } finally {
    window.removeEventListener("nowen:close-settings", onClose);
    off();
  }
  expect(order).toEqual(["close", "open"]);
  expect(getCurrentNoteAppRoute().noteId).toBe(NOTE_A);
});

it("localizes folder policies, scan report, and built-in scope labels while preserving file paths and draft values", async () => {
  await act(async () => { root.render(<FolderSyncSettings />); });
  const edit = host.querySelector<HTMLButtonElement>('button[title="编辑配置"]')!;
  await act(async () => { edit.click(); });
  await act(async () => { [...host.querySelectorAll("button")].find(button => button.textContent?.includes("查看扫描报告"))!.click(); });
  const exclude = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(exclude, "**/私密/**");
    exclude.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const cases = [
    ["en", "Local folder sync", "Personal space", "One-way synchronization and conflict protection", "Open linked note", "Synced"],
    ["zh-TW", "本機資料夾同步", "個人空間", "單向同步與衝突保護", "開啟對應筆記", "已同步"],
    ["ja", "ローカルフォルダー同期", "個人スペース", "一方向同期と競合保護", "対応するノートを開く", "同期済み"],
    ["ko", "로컬 폴더 동기화", "개인 공간", "단방향 동기화 및 충돌 보호", "연결된 노트 열기", "동기화됨"],
  ] as const;
  for (const [lang, title, personal, protection, openNote, status] of cases) {
    await act(async () => { await i18n.changeLanguage(lang); });
    expect(host.textContent).toContain(title);
    expect(host.textContent).toContain(personal + " / 用户笔记本");
    expect(host.textContent).toContain(protection);
    expect(host.textContent).toContain("D:/我的目录");
    expect(host.textContent).toContain("文件.md");
    expect(host.textContent).toContain(status);
    expect(host.querySelector(`button[title="${openNote}"]`)).not.toBeNull();
    expect(host.querySelector("textarea")?.value).toBe("**/私密/**");
    expect(host.textContent).not.toContain("folderSyncUi.");
  }
});

it("shows a localized platform boundary on web and mobile without accessing the filesystem", async () => {
  Reflect.deleteProperty(window, "nowenDesktop");
  await i18n.changeLanguage("en");
  await act(async () => { root.render(<FolderSyncSettings />); });
  expect(host.textContent).toContain("Folder sync is available only in the Electron desktop app");
  expect(host.textContent).toContain("Web and mobile clients do not have access to the local file system.");
  expect(host.querySelector("button")).toBeNull();
});
