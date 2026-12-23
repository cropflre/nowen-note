// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const NOTE_A = "123e4567-e89b-42d3-a456-426614174216";
vi.mock("@/lib/api", () => ({ api: { getNotebooks: async () => [], getWorkspaces: async () => [] } }));
vi.mock("@/lib/folderSyncRunner", () => ({ runFolderSyncOnce: vi.fn() }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn() }));

import FolderSyncSettings from "../FolderSyncSettings";
import { getCurrentNoteAppRoute, subscribeNoteAppPath } from "@/lib/noteDeepLink";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  const config = { folderId: "folder", folderPath: "D:/notes", targetNotebookId: "nb", includeSubfolders: true, fileTypes: [".md"], enabled: false, intervalMinutes: null };
  Object.assign(window, { nowenDesktop: { isDesktop: true, folderSync: {
    getConfigs: async () => [config],
    listConfigs: async () => [config],
    getIndex: async () => [{ relativePath: "a.md", status: "synced", size: 1, noteId: NOTE_A }],
    getLogs: async () => [],
  } } });
  window.history.replaceState(null, "", "/");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, "nowenDesktop");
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
