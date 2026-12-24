import { api } from "@/lib/api";
import { getLocalRepository } from "@/lib/localRepository";
import type { Note } from "@/types";

let read: ((noteId: string) => Promise<Note>) | null = null;

export function setServerNoteReader(reader: typeof read): void {
  read = reader;
}

/**
 * 服务器上的笔记（断网时是本机缓存里的那一版），不含这台设备上还没送到的修改。
 * `api.getNote` 会把没送到的修改合上去，判断“服务器收到了什么”只能用这里。
 * 手机没有网页版队列，`api.getNote` 读的就是本机库。
 */
export function getServerNote(noteId: string): Promise<Note> {
  return read && !getLocalRepository() ? read(noteId) : api.getNote(noteId);
}
