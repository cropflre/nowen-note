export function shouldSkipTitleChange({
  eventIsComposing,
  isComposing,
}: {
  eventIsComposing?: boolean;
  isComposing: boolean;
}): boolean {
  return Boolean(eventIsComposing || isComposing);
}

export function shouldSyncTitleValue({
  inputValue,
  noteTitle,
  isComposing,
  lastEmittedTitle,
}: {
  inputValue: string;
  noteTitle: string;
  isComposing: boolean;
  /** 编辑器上一次发出的标题；父组件写回它时，输入框里可能已经有更新的文字。 */
  lastEmittedTitle?: string;
}): boolean {
  return !isComposing && inputValue !== noteTitle && noteTitle !== lastEmittedTitle;
}

export function shouldEmitTitleUpdate({
  title,
  noteTitle,
  lastEmittedTitle,
}: {
  title: string;
  noteTitle: string;
  lastEmittedTitle: string;
}): boolean {
  return title !== noteTitle && title !== lastEmittedTitle;
}
