import React, { useEffect } from "react";
import type { NoteListItem } from "@/types";
import { realtime } from "@/lib/realtime";
import { syncNow } from "@/lib/syncEngine";
import { deleteNote as deleteLocalNote, getNote as getLocalNote, putNote as putLocalNote } from "@/lib/localStore";
import type { ListActions } from "./types";

interface NoteListRealtimeOptions {
  actions: ListActions;
  notesRef: React.RefObject<NoteListItem[]>;
}

export function useNoteListRealtime({ actions, notesRef }: NoteListRealtimeOptions) {
  // 监听 WebSocket：外部导入 / 同账号其它设备保存后自动刷新列表
  useEffect(() => {
    realtime.connect();
    const offImported = realtime.on("notes:imported", () => {
      actions.refreshNotes();
      actions.refreshNotebooks();
    });
    const offListUpdated = realtime.on("note:list-updated", (msg: any) => {
      const note = msg?.note;
      if (!note?.id) return;
      const exists = notesRef.current.some((n) => n.id === note.id);
      if (exists) {
        actions.updateNoteInList({
          id: note.id,
          title: note.title,
          contentText: note.contentText,
          updatedAt: note.updatedAt,
          version: note.version,
          isPinned: note.isPinned,
          isTrashed: note.isTrashed,
          notebookId: note.notebookId,
          workspaceId: note.workspaceId,
          ...(note.colorMark !== undefined ? { colorMark: note.colorMark } : {}),
        } as any);
      } else {
        // 当前筛选下原本没有这条笔记；可能是移动/恢复/新建，低频场景全量刷新更稳。
        actions.refreshNotes();
      }
    });
    // 全局监听笔记删除/回收站事件（SYNC-DELETE-01-B）
    // 服务端通过 broadcastToUser 推送，列表页也能收到
    const offNoteDeleted = realtime.on("note:deleted", (msg: any) => {
      const noteId = msg?.noteId || msg?.id;
      if (!noteId) return;
      // 排除自己触发的回声
      const myConnectionId = realtime.getConnectionId();
      if (myConnectionId && msg.actorConnectionId === myConnectionId) return;
      console.log("[NoteList] note:deleted received", { noteId, trashed: msg.trashed, myConnectionId });
      // 立即从列表移除
      actions.removeNoteFromList(noteId);
      actions.removeNoteTab(noteId);
      if (msg.trashed === true) {
        // 移入回收站：同步更新 IndexedDB 中的 isTrashed 字段，
        // 防止关闭/重启后旧缓存把笔记"复活"到普通列表
        void getLocalNote(noteId).then((existing) => {
          if (existing) {
            void putLocalNote({ ...existing, isTrashed: 1, trashedAt: new Date().toISOString() }).catch(() => {});
          }
        }).catch(() => {});
      } else {
        // 永久删除：直接从 IndexedDB 移除
        void deleteLocalNote(noteId).catch(() => {});
      }
      // 异步 syncNow 兜底：确保 IndexedDB 中的 isTrashed / 删除状态与服务端一致
      void syncNow().catch(() => {});
    });

    return () => {
      offImported();
      offListUpdated();
      offNoteDeleted();
    };
  }, [actions, notesRef]);
}
