/**
 * 协同写下、服务器还没收到或还没写回笔记的正文。
 *
 * 正文在 IndexedDB 里，这里只登记是哪几篇：重新打开应用后，不打开那篇笔记也能找出来补送。
 * name 是那份 IndexedDB 的名字，已经按服务器和账号分开。
 */
import { getOfflineUserId } from "./offlineScope";
import { getYjsPersistenceScope } from "./yjsPersistenceName";

const KEY_PREFIX = "nowen-y-unsent:";
const CHANGED_EVENT = "nowen:y-unsent-changed";

export interface UnsentCollabNote {
  name: string;
  noteId: string;
  since: string;
}

const changed = () => window.dispatchEvent(new Event(CHANGED_EVENT));

/** 本页已经送到服务器、只等它写回笔记的。 */
const delivered = new Set<string>();
export function markCollabDelivered(name: string, value: boolean): void {
  if (delivered.has(name) === value) return;
  if (value) delivered.add(name);
  else delivered.delete(name);
  changed();
}

/** 当前账号协同写下、还没送到服务器的笔记。 */
export const waitingCollabNotes = (): UnsentCollabNote[] =>
  listUnsentCollab(getYjsPersistenceScope(getOfflineUserId())).filter((note) => !delivered.has(note.name));

export function rememberUnsentCollab(name: string, noteId: string): void {
  try {
    if (localStorage.getItem(KEY_PREFIX + name)) return;
    localStorage.setItem(KEY_PREFIX + name, JSON.stringify({ noteId, since: new Date().toISOString() }));
  } catch { return; /* 本机存储满了或被禁用：正文仍在 IndexedDB，打开那篇笔记时照常补送 */ }
  changed();
}

export function forgetUnsentCollab(name: string): void {
  delivered.delete(name);
  try {
    if (!localStorage.getItem(KEY_PREFIX + name)) return;
    localStorage.removeItem(KEY_PREFIX + name);
  } catch { return; }
  changed();
}

/** 移入回收站的不再补送。写过的字还在 IndexedDB 里，恢复后打开就会接着送。 */
export function forgetUnsentCollabNote(noteId: string): void {
  for (const note of listUnsentCollab()) {
    if (note.noteId === noteId) forgetUnsentCollab(note.name);
  }
}

export function hasUnsentCollab(name: string): boolean {
  try { return localStorage.getItem(KEY_PREFIX + name) !== null; } catch { return false; }
}

/** scope：同一服务器、同一账号的名字开头；不给就列出这台设备上的全部。 */
export function listUnsentCollab(scope = ""): UnsentCollabNote[] {
  const notes: UnsentCollabNote[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(KEY_PREFIX + (scope && `${scope}-`))) continue;
      try {
        const { noteId, since } = JSON.parse(localStorage.getItem(key)!);
        if (typeof noteId === "string") notes.push({ name: key.slice(KEY_PREFIX.length), noteId, since: String(since) });
      } catch { /* 损坏的登记跳过 */ }
    }
  } catch { return []; }
  return notes.sort((a, b) => a.since.localeCompare(b.since));
}

/** 登记有变化时通知，包括其他标签页里的变化。 */
export function subscribeUnsentCollab(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key.startsWith(KEY_PREFIX)) listener(); };
  window.addEventListener(CHANGED_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGED_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}
