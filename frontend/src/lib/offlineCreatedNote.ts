import type { Note } from "@/types";
import { getOfflineUserId } from "./offlineScope";

/** 新建请求没带正文时服务器存成什么，这里就显示什么。 */
const EMPTY_CONTENT: Record<string, string> = { plaintext: "", html: "{}", markdown: "# 无标题 Markdown\n\n" };

/** 离线新建、服务器还没有的笔记，按服务器的默认值补齐字段，打开和列出时与普通笔记一样。 */
export function newOfflineNote(id: string, body: Record<string, unknown> | null): Note {
  const workspace = localStorage.getItem("nowen-current-workspace") || "personal";
  const now = new Date().toISOString();
  const contentFormat = typeof body?.contentFormat === "string" ? body.contentFormat : "tiptap-json";
  return {
    userId: getOfflineUserId(),
    workspaceId: workspace === "personal" ? null : workspace,
    title: "",
    content: EMPTY_CONTENT[contentFormat] ?? "{}",
    contentText: "",
    contentFormat,
    isPinned: 0,
    isFavorite: 0,
    isLocked: 0,
    isArchived: 0,
    isTrashed: 0,
    trashedAt: null,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    ...body,
    id,
    version: 1,
  } as unknown as Note;
}
