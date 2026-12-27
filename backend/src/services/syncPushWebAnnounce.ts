import type Database from "better-sqlite3";
import { broadcastNoteDeleted, broadcastNoteUpdated, broadcastToUser, getRealtimeStats } from "./realtime";
import { getYjsStats, yFollowStoredContent } from "./yjs";

export interface SyncPushedNoteChange {
  noteId: string;
  operation: "upsert" | "delete";
}

type AnnouncedNoteRow = {
  id: string;
  notebookId: string | null;
  workspaceId: string | null;
  title: string;
  contentText: string;
  isPinned: number;
  isTrashed: number;
  version: number;
  updatedAt: string;
  colorMark: string | null;
};

/**
 * Sync V2 Push 落库后，让打开中的 Web / 桌面编辑器得到与 REST 保存相同的实时更新。
 *
 * 浏览器端不消费 sync.changed（它没有 Sync V2 游标），只认 note:updated、
 * note:list-updated 和 Yjs 更新。历史上 Push 只发 sync.changed，Android 的修改
 * 因此不会出现在打开中的 Web 编辑器里。
 *
 * 与 REST PUT 相同：
 * - 打开着的 Markdown 协同房间换成新的正文，否则页面接着写时会盖掉 Android 的修改；
 * - 广播只带版本与元数据，编辑器仍经 REST 拉取权威正文。
 *
 * 必须在事务提交后调用；任何失败都不影响已提交的数据（Pull 与补偿检查兜底）。
 */
export function announceSyncPushedNotes(
  db: Database.Database,
  userId: string,
  changes: SyncPushedNoteChange[],
): void {
  if (!changes.length) return;
  // 无任何在线实时客户端且无活跃协同房间时，跳过批量查库与空广播（节省批量同步 CPU 与内存）。
  if (getRealtimeStats().clients === 0 && getYjsStats().rooms === 0) return;

  const selectNote = db.prepare(`
    SELECT id, notebookId, workspaceId, title, contentText,
      isPinned, isTrashed, version, updatedAt, colorMark
    FROM notes WHERE id = ?
  `);
  const seen = new Set<string>();
  for (let i = changes.length - 1; i >= 0; i -= 1) {
    const change = changes[i];
    if (seen.has(change.noteId)) continue;
    seen.add(change.noteId);
    try {
      announceOne(selectNote, userId, change);
    } catch (error) {
      console.warn("[sync-v2] push web announce failed:", (error as Error)?.message || error);
    }
  }
}

/** 工具、访客等不经过编辑器的保存提交后，也要让打开着的页面跟上。 */
export function announceNoteSaved(db: Database.Database, userId: string, noteId: string): void {
  announceSyncPushedNotes(db, userId, [{ noteId, operation: "upsert" }]);
}

function announceOne(selectNote: Database.Statement, userId: string, change: SyncPushedNoteChange): void {
  const note = selectNote.get(change.noteId) as AnnouncedNoteRow | undefined;

  if (change.operation === "delete" || !note) {
    broadcastNoteDeleted(change.noteId, { actorUserId: userId, trashed: false });
    return;
  }

  yFollowStoredContent(note.id);

  if (note.isTrashed) {
    broadcastNoteDeleted(note.id, { actorUserId: userId, trashed: true });
  } else {
    broadcastNoteUpdated(note.id, {
      version: note.version,
      updatedAt: note.updatedAt,
      title: note.title,
      contentText: note.contentText,
      actorUserId: userId,
    });
  }
  broadcastToUser(userId, {
    type: "note:list-updated",
    note: {
      id: note.id,
      title: note.title,
      contentText: note.contentText,
      updatedAt: note.updatedAt,
      version: note.version,
      isPinned: note.isPinned,
      isTrashed: note.isTrashed,
      notebookId: note.notebookId,
      workspaceId: note.workspaceId,
      colorMark: note.colorMark ?? null,
    },
    actorUserId: userId,
    actorConnectionId: null,
  } as never);
}
