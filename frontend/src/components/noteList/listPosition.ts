/** 笔记列表的滚动容器：不超过 100 篇时是 Radix 视口，更多时是虚拟列表。 */
export function findNoteListViewport(root: HTMLElement | null): HTMLElement | null {
  return root?.querySelector<HTMLElement>(
    '[data-radix-scroll-area-viewport], [data-note-list-scroll-viewport="virtual"]',
  ) ?? null;
}

export interface NoteListPosition {
  queryKey: string;
  scrollTop: number;
  activeNoteId: string | undefined;
  /** 从列表里点开笔记而离开时，当时列表里的全部笔记；其他离开方式为空。 */
  noteIds: string[];
}

// 手机上打开笔记会卸载整个列表，位置只能留在组件外面。queryKey 含账号、空间、目录、
// 筛选和排序，任何一项变了都不会沿用；刷新页面后重新开始。
let lastPosition: NoteListPosition | null = null;

export function rememberNoteListPosition(position: NoteListPosition | null): void {
  lastPosition = position;
}

/**
 * 回到刚离开的同一个列表时，返回原来的滚动位置，否则返回 null。
 * 期间打开了列表之外的笔记（多半是刚新建或导入的）也不恢复，返回后要能在顶部看到它。
 */
export function recallNoteListPosition(queryKey: string, activeNoteId: string | undefined): number | null {
  if (lastPosition?.queryKey !== queryKey) return null;
  const stillBrowsing = !activeNoteId
    || activeNoteId === lastPosition.activeNoteId
    || lastPosition.noteIds.includes(activeNoteId);
  return stillBrowsing ? lastPosition.scrollTop : null;
}
