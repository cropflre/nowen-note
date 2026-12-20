import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import NoteTransferCenter from "../NoteTransferCenter";

vi.mock("@/lib/api.impl", () => ({ getBaseUrl: () => "/api", getCurrentWorkspace: () => "personal" }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), warning: vi.fn() } }));

const folder = (id: string, title: string, parentId: string | null = null) => ({
  id: "notebook:" + id, resourceId: id, resourceType: "notebook", title, parentId,
  access: { capabilities: { canManageMembers: true, canDownload: true, canCreate: true } },
});
const tree = [
  folder("root", "工作"), folder("child", "设计", "notebook:root"), folder("empty", "空目录"),
  { id: "note:doc", resourceType: "note", parentId: "notebook:child", title: "草稿" },
];
let root: Root;
let requests: Record<string, unknown>[];
const button = (text: string) => Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === text)!;
const checkbox = (path: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${path}"]`)!;
const click = async (element: HTMLElement) => { await act(async () => element.click()); };
const open = async (notebookId?: string) => {
  await act(async () => { window.dispatchEvent(new CustomEvent("nowen:open-note-transfer", { detail: { notebookId } })); });
};

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  requests = [];
  localStorage.setItem("nowen-token", "test");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/workspaces")) return Response.json([{ id: "team", name: "团队" }]);
    if (url.includes("/knowledge-tree/?")) return Response.json({ nodes: url.endsWith("personal") ? tree : [] });
    if (url.includes("/notes?")) return Response.json([{ id: "doc", title: "草稿", notebookId: "child" }]);
    requests.push(JSON.parse(String(init.body)));
    if (url.endsWith("/preview")) return Response.json({
      canExecute: true, folderRevision: "snapshot", notebookCount: 2, noteCount: 1, sourceVersions: { doc: 3 },
      warnings: [], blockers: [],
    });
    return Response.json({ copiedNotebookCount: 2, copiedNoteCount: 1, copiedAttachmentCount: 0, items: [{}], mode: "move" });
  }));
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<NoteTransferCenter />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  localStorage.removeItem("nowen-token");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens from the folder menu and confirms the server's recursive counts and revision", async () => {
  await open("root");
  expect(checkbox("工作").checked).toBe(true);
  expect(checkbox("工作 / 设计").checked).toBe(true);
  expect(checkbox("工作 / 设计").disabled).toBe(true);
  expect(document.body.textContent).toContain("空间根目录");
  await click(button("安全移动"));
  await click(button("预检"));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  await click(button("执行安全移动"));
  expect(confirm.mock.calls[0][0]).toContain("2 个目录和 1 篇笔记");
  expect(requests[1]).toMatchObject({ sourceNotebookIds: ["root"], sourceNoteIds: [], mode: "move",
    targetWorkspaceId: "team", targetNotebookId: "", expectedVersions: { doc: 3 }, expectedFolderRevision: "snapshot" });
  expect(document.body.textContent).toContain("操作完成");
});

it("switches selection modes, deduplicates descendants and invalidates stale previews", async () => {
  await open();
  expect(document.body.textContent).toContain("草稿");
  await click(button("按目录"));
  await click(checkbox("工作 / 设计"));
  await click(checkbox("工作"));
  await click(button("预检"));
  expect(requests[0].sourceNotebookIds).toEqual(["root"]);
  expect(button("执行复制").disabled).toBe(false);
  await click(checkbox("空目录"));
  expect(button("执行复制").disabled).toBe(true);
  await click(button("预检"));
  expect(requests[1].sourceNotebookIds).toEqual(["root", "empty"]);
  await click(button("按笔记"));
  expect(button("预检").disabled).toBe(true);
  expect(button("执行复制").disabled).toBe(true);
});

it("collapses secondary options by default and swaps source and target spaces", async () => {
  await open("root");
  const toggle = document.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.body.textContent).not.toContain("复制附件");
  await click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).toContain("复制附件");

  const sourceSelect = document.querySelector<HTMLSelectElement>('select[aria-label="源空间"]')!;
  const targetSelect = document.querySelector<HTMLSelectElement>('select[aria-label="目标空间"]')!;
  expect(sourceSelect.value).toBe("personal");
  expect(targetSelect.value).toBe("team");

  const swapBtn = document.querySelector<HTMLButtonElement>('button[aria-label="互换源空间与目标空间"]')!;
  await click(swapBtn);
  expect(sourceSelect.value).toBe("team");
  expect(targetSelect.value).toBe("personal");
});

it("does not contact the account server in device-only mode with a retained token", async () => {
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true, getPlatform: () => "android" });
  localStorage.setItem("nowen-mobile-force-local-mode", "1");
  try {
    await open("root");
    expect(fetch).not.toHaveBeenCalled();
    expect(button("预检")).toBeUndefined();
  } finally {
    localStorage.removeItem("nowen-mobile-force-local-mode");
  }
});
