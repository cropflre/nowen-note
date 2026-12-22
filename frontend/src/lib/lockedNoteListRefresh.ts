import { api } from "@/lib/api";
import { loadUnlockedFolderIds } from "@/lib/knowledgeTreePassword";
import { realtime } from "@/lib/realtime";

interface LockedNoteNotice {
  noteId?: string;
  version?: number;
  actorUserId?: string;
  actorConnectionId?: string | null;
}

/**
 * 加了密码的目录里，笔记保存后服务端不推送标题和正文摘要（它分不清哪个页面解锁过），只发 note:list-stale。
 * 解锁过的页面带着凭证重读一次元数据，再当作普通的 note:list-updated 交给列表、标签页和编辑器处理。
 */
async function refreshLockedNote(notice: LockedNoteNotice): Promise<void> {
  if (!notice.noteId || loadUnlockedFolderIds().size === 0) return;
  try {
    const note = await api.getNoteSlim(notice.noteId);
    // 手机端读的是本机库，可能还没同步到这次修改。
    if (typeof notice.version === "number" && note.version < notice.version) return;
    realtime.emit("note:list-updated", {
      type: "note:list-updated",
      note,
      actorUserId: notice.actorUserId,
      actorConnectionId: notice.actorConnectionId ?? null,
    });
  } catch {
    // 这篇笔记所在的目录没解锁，或暂时读不到：保持原样，列表下次刷新时再更新。
  }
}

export function installLockedNoteListRefresh(): () => void {
  return realtime.on("note:list-stale", (notice: LockedNoteNotice) => { void refreshLockedNote(notice); });
}
