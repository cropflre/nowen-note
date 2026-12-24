import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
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
let host: HTMLDivElement;
let requests: Record<string, unknown>[];
let blocked = false;
const button = (text: string) => Array.from(document.querySelectorAll("button")).find(b => b.textContent?.trim() === text)!;
const checkbox = (path: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${path}"]`)!;
const click = async (element: HTMLElement) => { await act(async () => element.click()); };
const open = async (notebookId?: string) => {
  await act(async () => { window.dispatchEvent(new CustomEvent("nowen:open-note-transfer", { detail: { notebookId } })); });
};

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await i18n.changeLanguage("zh-CN");
  requests = [];
  blocked = false;
  localStorage.setItem("nowen-token", "test");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/workspaces")) return Response.json([{ id: "team", name: "团队" }]);
    if (url.includes("/knowledge-tree/?")) return Response.json({ nodes: url.endsWith("personal") ? tree : [] });
    if (url.includes("/notes?")) return Response.json([{ id: "doc", title: "草稿", notebookId: "child" }]);
    requests.push(JSON.parse(String(init.body)));
    if (url.endsWith("/preview")) return Response.json({
      canExecute: !blocked, folderRevision: "snapshot", notebookCount: 2, noteCount: 1, sourceVersions: { doc: 3 },
      attachmentCount: 2, attachmentBytes: 100, tagCount: 1,
      warnings: ["分享、评论、历史版本、ACL、任务和提醒不会随笔记转移", "有 2 个附件文件缺失或不可读取，复制时将跳过并在结果中报告"],
      blockers: blocked ? [{ code: "SOURCE_NOTE_LOCKED", message: "锁定笔记不能移动，请先解锁" }] : [],
    });
    return Response.json({ copiedNotebookCount: 2, copiedNoteCount: 1, copiedAttachmentCount: 0, items: [{}], mode: "move" });
  }));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<NoteTransferCenter />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.removeItem("nowen-token");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("zh-CN");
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

it("按 Esc 关闭窗口并把焦点还给原处，正在预检时不关", async () => {
  const opener = document.body.appendChild(document.createElement("button"));
  opener.focus();
  const escape = () => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  await open("root");
  expect(document.activeElement).toBe(document.querySelector("[role=dialog]"));

  const respond = vi.mocked(fetch).getMockImplementation()!;
  let finish = () => undefined as void;
  vi.mocked(fetch).mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => { finish = resolve; });
    return respond(...args);
  });
  await click(button("预检"));
  await escape();
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  await act(async () => finish());

  await escape();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(document.activeElement).toBe(opener);
  opener.remove();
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

it("translates all space transfer controls and live preview feedback, preserving workspace and folder names", async () => {
  // Access through the same event as the real workspace rail.
  await open("root");
  const toggle = document.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
  await click(toggle);
  await click(button("预检"));
  expect(requests).toHaveLength(1);
  const expected = [
    ["en", "Space transfer", "Source space", "Destination space", "Personal space", "Copy attachments"],
    ["zh-TW", "空間搬家", "來源空間", "目標空間", "個人空間", "複製附件"],
    ["ja", "スペース間転送", "元のスペース", "転送先スペース", "個人スペース", "添付ファイルをコピー"],
    ["ko", "공간 전송", "원본 공간", "대상 공간", "개인 공간", "첨부 파일 복사"],
  ] as const;
  for (const [lang, title, sourceLabel, targetLabel, personal, attach] of expected) {
    await act(async () => { await i18n.changeLanguage(lang); });
    expect(document.querySelector("h2")?.textContent).toBe(title);
    const source = document.querySelector<HTMLSelectElement>(`select[aria-label="${sourceLabel}"]`)!;
    const target = document.querySelector<HTMLSelectElement>(`select[aria-label="${targetLabel}"]`)!;
    expect(source.value).toBe("personal");
    expect(source.selectedOptions[0].text).toContain(personal);
    expect(target.value).toBe("team");
    expect(target.selectedOptions[0].text).toContain("团队");
    expect(checkbox("工作").checked).toBe(true);
    expect(checkbox("工作 / 设计").checked).toBe(true);
    expect(document.body.textContent).toContain(attach);
    expect(document.body.textContent).toContain(i18n.t("noteTransfer.omittedFeatures"));
    expect(document.body.textContent).toContain(i18n.t("noteTransfer.missingCopyAttachments", { count: 2 }));
    expect(document.body.textContent).not.toContain("noteTransfer.");
    expect(document.body.textContent).not.toContain("分享、评论、历史版本、ACL、任务和提醒不会随笔记转移");
  }
  // Changing language must not clear a valid preflight or selected source IDs.
  expect(button(i18n.t("noteTransfer.executeCopy")).disabled).toBe(false);
  expect(requests).toHaveLength(1);
});

it("localizes blockers and the move confirmation without executing a transfer", async () => {
  await open("root");
  await click(button("安全移动"));
  blocked = true;
  await click(button("预检"));
  await act(async () => { await i18n.changeLanguage("en"); });
  expect(document.body.textContent).toContain("Locked notes cannot be moved. Unlock them first.");
  expect(button("Start safe move").disabled).toBe(true);
  blocked = false;
  await click(button("Preflight"));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await click(button("Start safe move"));
  expect(confirm.mock.calls[0][0]).toContain("source folders (2) and notes (1)");
  expect(confirm.mock.calls[0][0]).toContain("团队");
  expect(requests).toHaveLength(2); // Only preflight requests, no actual execute.
});

it("keeps the hidden navigation bridge locale-independent", async () => {
  const trigger = document.querySelector<HTMLButtonElement>('button[data-note-transfer-trigger]');
  expect(trigger?.getAttribute("aria-label")).toBe("跨空间转移笔记");
  await act(async () => { await i18n.changeLanguage("ja"); });
  expect(trigger?.getAttribute("aria-label")).toBe("スペース間でノートを転送");
  expect(document.querySelector("button[data-note-transfer-trigger]")).toBe(trigger);
  await open("root");
  expect(document.querySelector("h2")?.textContent).toBe("スペース間転送");
  expect(checkbox("工作").checked).toBe(true);
});
