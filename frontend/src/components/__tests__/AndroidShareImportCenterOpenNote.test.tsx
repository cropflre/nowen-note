// @vitest-environment jsdom
import React, { act } from "react";
import i18n from "@/i18n";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const NOTE_A = "123e4567-e89b-42d3-a456-426614174216";
const mocks = vi.hoisted(() => {
  const updateNote = vi.fn();
  return {
  payloads: [] as unknown[],
  updateNote,
  api: {
    getWorkspaces: vi.fn(async () => []),
    attachmentFolders: { list: vi.fn(async () => ({ folders: [] })) },
    getNotebooks: vi.fn(async () => [{ id: "nb", name: "收集" }]),
    getNotes: vi.fn(),
    getNote: vi.fn(),
    // 其他模块会包装 api.updateNote，断言用原始的替身。
    updateNote,
  },
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
  };
});

vi.mock("@/lib/api", () => ({ api: mocks.api, getBaseUrl: () => "https://server.example/api", getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn() }));
vi.mock("@/lib/androidShareImport", () => ({
  isAndroidShareImportAvailable: () => true,
  getPendingAndroidShares: async () => ({ payloads: mocks.payloads }),
  completeAndroidShareItems: async () => { mocks.payloads = []; },
  onAndroidShareReceived: async () => ({ remove: async () => undefined }),
  onAndroidShareUploadProgress: async () => ({ remove: async () => undefined }),
  uploadAndroidShareItem: vi.fn(),
  cancelAndroidShareUpload: vi.fn(),
  discardAndroidSharePayload: vi.fn(),
}));

import AndroidShareImportCenter from "../AndroidShareImportCenter";
import { getCurrentNoteAppRoute, subscribeNoteAppPath } from "@/lib/noteDeepLink";
import { subscribeOpenInternalNoteLink } from "@/lib/blockNavigation";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const routed = vi.fn();
const reloaded = vi.fn();
const closed = vi.fn();
let cleanups: Array<() => void> = [];

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  localStorage.setItem("nowen-token", "test");
  const note = { id: NOTE_A, title: "收集箱", notebookId: "nb", version: 1, content: "", contentText: "", contentFormat: "markdown" };
  mocks.payloads = [{ id: "share-1", action: "send", createdAt: 1, sourcePackage: "", sourceLabel: "浏览器", subject: "", text: "分享的文字", url: "", items: [] }];
  mocks.api.getNotes.mockResolvedValue([note]);
  mocks.api.getNote.mockResolvedValue(note);
  mocks.updateNote.mockResolvedValue({ ...note, version: 2 });
  window.history.replaceState(null, "", "/");
  window.addEventListener("nowen:close-settings", closed);
  cleanups = [subscribeNoteAppPath(routed), subscribeOpenInternalNoteLink(reloaded), () => window.removeEventListener("nowen:close-settings", closed)];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  cleanups.forEach((run) => run());
  localStorage.clear();
});

async function importIntoExistingNote() {
  await act(async () => { root.render(<AndroidShareImportCenter />); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const submit = [...host.querySelectorAll("button")].find((button) => button.textContent === "导入笔记")!;
  await act(async () => { submit.click(); });
  expect(mocks.updateNote).toHaveBeenCalledOnce();
}

it("分享导入完成后打开目标笔记，并关掉挡在前面的设置", async () => {
  await importIntoExistingNote();
  expect(getCurrentNoteAppRoute().noteId).toBe(NOTE_A);
  expect(routed).toHaveBeenCalledOnce();
  expect(closed).toHaveBeenCalledOnce();
  expect(reloaded).not.toHaveBeenCalled();
});

it("目标笔记本来就开着时重新读取，显示刚导入的内容", async () => {
  window.history.replaceState(null, "", `/notes/${NOTE_A}`);
  await importIntoExistingNote();
  expect(reloaded).toHaveBeenCalledWith(expect.objectContaining({ noteId: NOTE_A }));
  expect(routed).toHaveBeenCalledOnce();
});
