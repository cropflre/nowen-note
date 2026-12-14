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

export interface NoteOpenReadOnlyModes {
  viewLocked: boolean;
  mobileReading: boolean;
}

/**
 * 统一解析打开笔记时的默认只读态（会话锁与移动端自动阅读模式共用一次新建标记消费）：
 *   - 刚新建的笔记首次打开直接进入编辑态；
 *   - 已有笔记若命中账号偏好 lockOnOpen，进入会话锁（解锁后直接可编辑）；
 *   - 否则在移动端自动阅读模式开启时，进入移动端阅读态。
 */
export function resolveNoteOpenReadOnlyModes(
  noteId: string,
  options: { lockOnOpen: boolean; mobileAutoRead: boolean },
): NoteOpenReadOnlyModes {
  const newlyCreated = consumeNewNoteImmediateEdit(noteId);
  if (newlyCreated) {
    return { viewLocked: false, mobileReading: false };
  }
  const viewLocked = options.lockOnOpen;
  return {
    viewLocked,
    mobileReading: options.mobileAutoRead && !viewLocked,
  };
}
