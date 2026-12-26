/** 界面上任何地方要新建笔记时发这个事件，与快捷键、桌面菜单走同一处。 */
export const NEW_NOTE_EVENT = "nowen:new-note";

// Only the next editor opening of this newly created note bypasses lockOnOpen.
// The marker is intentionally session-only and never changes note.isLocked.
let pendingNoteId: string | null = null;

export function markNewNoteForImmediateEdit(noteId: string): void {
  pendingNoteId = noteId;
}

export function consumeNewNoteImmediateEdit(noteId: string): boolean {
  const matched = pendingNoteId === noteId;
  pendingNoteId = null;
  return matched;
}

export function shouldApplyDefaultViewLock(noteId: string, lockOnOpen: boolean): boolean {
  const newlyCreated = consumeNewNoteImmediateEdit(noteId);
  return lockOnOpen && !newlyCreated;
}
