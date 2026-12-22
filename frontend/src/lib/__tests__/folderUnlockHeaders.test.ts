import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api } from "@/lib/api";
import { knowledgeTreeApi } from "@/lib/knowledgeTreeApi";
import { rememberUnlockedFolder } from "@/lib/knowledgeTreePassword";
import { notebookPermissionManagementApi } from "@/lib/notebookPermissionManagementApi";
import { splitMarkdownNote, undoMarkdownNoteSplit } from "@/lib/noteSplitApi";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { noteTransferApi } from "@/lib/noteTransferApi";
import { offlineQueueFetch } from "@/lib/offlineQueueFetch";

// 服务端要求先解锁才能把内容移出、复制出或公开密码目录。
// 这些请求少带一个头，已经解锁的用户也会被拒绝。
const token = (payload: object) => `header.${btoa(JSON.stringify(payload))}.signature`;
const unlock = token({ userId: "user", exp: Date.now() / 1000 + 3600 });
const transfer = {
  sourceNoteIds: ["note"], targetWorkspaceId: "team", targetNotebookId: "target", mode: "copy" as const,
  includeAttachments: true, includeTags: true, expectedVersions: { note: 1 },
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("nowen-token", token({ userId: "user" }));
  rememberUnlockedFolder("notebook:folder", unlock);
});
afterEach(() => { vi.restoreAllMocks(); });

const requests: Array<[string, () => Promise<unknown>]> = [
  ["在目录树里移动", () => knowledgeTreeApi.move("note:note", { parentId: null })],
  ["批量移动", () => knowledgeTreeApi.batchMove(["note:note"], { parentId: null })],
  ["删除目录但保留子内容", () => knowledgeTreeApi.remove("notebook:folder", "promote")],
  ["修改笔记所在目录", () => api.updateNote("note", { notebookId: "target" })],
  ["断网时排队的移动", () => offlineQueueFetch("/notes/note", "PUT", { notebookId: "target" })],
  ["移动目录", () => api.moveNotebook("notebook", { parentId: null })],
  ["转交目录所有者", () => notebookPermissionManagementApi.transferOwnership("notebook", "colleague")],
  ["创建笔记副本", () => api.duplicateNote("note")],
  ["拆分笔记", () => splitMarkdownNote("note", { version: 1, headingLevel: 1, sectionIndexes: [0], preservePreamble: true })],
  ["撤销拆分", () => undoMarkdownNoteSplit("note", "operation")],
  ["保存为模板", () => noteTemplatesApi.createFromNote("note", "模板")],
  ["跨空间转移前的预检", () => noteTransferApi.preview(transfer)],
  ["跨空间转移", () => noteTransferApi.execute(transfer)],
  ["读取脑图", () => api.getMindMap("map")],
  ["分享脑图", () => api.createShare({ mindmapId: "map" })],
  ["修改分享", () => api.updateShare("share", { isActive: 1 })],
];

it.each(requests)("%s时带上已解锁目录的令牌", async (_name, send) => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 200 }));
  await send().catch(() => undefined); // 只看发出去的请求，不关心这份空响应能不能用
  const request = fetchMock.mock.calls.find(([, init]) => init?.method !== "HEAD");
  expect(new Headers(request?.[1]?.headers).get("X-Folder-Unlock-Tokens")).toBe(unlock);
});
