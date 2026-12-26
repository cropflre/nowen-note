// @vitest-environment jsdom
import React, { act } from "react";
import i18n from "@/i18n";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setStoredFileSaver, type StoredDeviceFile } from "@/lib/storedDeviceFile";

const mocks = vi.hoisted(() => {
  const createNote = vi.fn(), updateNote = vi.fn();
  return {
    payloads: [] as unknown[],
    completed: vi.fn(),
    upload: vi.fn(),
    localMode: false,
    createNote,
    updateNote,
    api: {
      getWorkspaces: vi.fn(async () => []),
      attachmentFolders: { list: vi.fn(async () => ({ folders: [] })) },
      getNotebooks: vi.fn(async () => [{ id: "nb", name: "收集" }]),
      getNotes: vi.fn(async () => []),
      getNote: vi.fn(),
      createNote,
      updateNote,
    },
    toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
  };
});
const FILE = { id: "item-1", name: "照片.png", declaredMimeType: "image/png", mimeType: "image/png", size: 9, sha256: "a".repeat(64), status: "ready" };

vi.mock("@/lib/api", () => ({ api: mocks.api, getBaseUrl: () => "https://server.example/api", getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn() }));
vi.mock("@/lib/mobileLocalMode", async (original) => ({ ...await original<object>(), isMobileLocalMode: () => mocks.localMode }));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Filesystem: { readdir: async ({ path }: { path: string }) => ({ files: path === "pending-share-imports/share-1" ? [{ name: "item-1.png" }] : [] }) },
}));
vi.mock("@/lib/androidShareImport", async (original) => ({
  ...await original<object>(),
  isAndroidShareImportAvailable: () => true,
  getPendingAndroidShares: async () => ({ payloads: mocks.payloads }),
  completeAndroidShareItems: async (...args: unknown[]) => { mocks.completed(...args); mocks.payloads = []; },
  onAndroidShareReceived: async () => ({ remove: async () => undefined }),
  onAndroidShareUploadProgress: async () => ({ remove: async () => undefined }),
  uploadAndroidShareItem: mocks.upload,
}));

import AndroidShareImportCenter from "../AndroidShareImportCenter";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const saved = vi.fn(async (file: StoredDeviceFile, noteId: string | null) => ({ id: "local-file", url: "/api/attachments/local-file", filename: file.filename, mimeType: file.mimeType, size: file.size, category: "image" as const, noteId }));

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  mocks.localMode = false;
  localStorage.setItem("nowen-token", "test");
  mocks.payloads = [{ id: "share-1", action: "android.intent.action.SEND", createdAt: 1, sourcePackage: "", sourceLabel: "图库", subject: "", text: "", url: "", items: [FILE] }];
  mocks.createNote.mockImplementation(async (data: object) => ({ id: "new-note", version: 1, ...data }));
  mocks.updateNote.mockImplementation(async (id: string, data: object) => ({ id, ...data }));
  mocks.upload.mockResolvedValue({ success: true, response: { id: "server-file", url: "/api/attachments/server-file", filename: FILE.name, mimeType: FILE.mimeType, size: FILE.size, category: "image" } });
  setStoredFileSaver(saved);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setStoredFileSaver(null);
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

async function open() {
  await act(async () => { root.render(<AndroidShareImportCenter />); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.includes(label))!;
  await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
}

it("DCC-007: 分享的图片放进新笔记时先存在手机里，不去找还不认识这篇笔记的服务器", async () => {
  await open();
  await click("导入笔记");
  expect(saved).toHaveBeenCalledWith({ path: "pending-share-imports/share-1/item-1.png", filename: "照片.png", mimeType: "image/png", size: 9, sha256: FILE.sha256 }, "new-note");
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.updateNote).toHaveBeenCalledWith("new-note", expect.objectContaining({ content: expect.stringContaining("/api/attachments/local-file") }));
  expect(mocks.completed).toHaveBeenCalledWith("share-1", ["item-1"], true);
});

it("目标笔记还没同步到手机时，文件照旧直接交给服务器", async () => {
  setStoredFileSaver(async () => null);
  await open();
  await click("导入笔记");
  expect(mocks.upload).toHaveBeenCalledWith(expect.objectContaining({ destination: "attachment", noteId: "new-note" }));
  expect(mocks.updateNote).toHaveBeenCalledWith("new-note", expect.objectContaining({ content: expect.stringContaining("/api/attachments/server-file") }));
});

it("在「仅此设备」空间保存到文件管理时留在手机里，不传到还登录着的账号", async () => {
  mocks.localMode = true;
  await open();
  await click("保存到文件管理");
  await click("保存文件");
  expect(saved).toHaveBeenCalledWith(expect.objectContaining({ filename: "照片.png" }), null);
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.completed).toHaveBeenCalledWith("share-1", ["item-1"], false);
});

it("在账号里保存到文件管理时仍然直接传到服务器", async () => {
  await open();
  await click("保存到文件管理");
  await click("保存文件");
  expect(saved).not.toHaveBeenCalled();
  expect(mocks.upload).toHaveBeenCalledWith(expect.objectContaining({ destination: "files", workspaceId: "personal" }));
});

it("没有登录、只在本机使用时也能接收分享", async () => {
  localStorage.removeItem("nowen-token");
  mocks.localMode = true;
  await open();
  await click("导入笔记");
  expect(saved).toHaveBeenCalledOnce();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it("登录页上不弹出导入窗口", async () => {
  localStorage.removeItem("nowen-token");
  await open();
  expect(host.innerHTML).toBe("");
});
