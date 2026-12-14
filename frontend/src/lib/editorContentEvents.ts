/**
 * 编辑器正文变化通知。
 *
 * 侧栏面板需要感知尚未保存的输入，而编辑器实例会随切换笔记、切换模式、协同同步被重建；
 * 按笔记 ID 广播，订阅方就不必跟踪实例、反复重连。只通知“变了”，正文仍由订阅方向编辑器读取。
 */
type Listener = (noteId: string) => void;

const listeners = new Set<Listener>();

export function notifyEditorContentChanged(noteId: string): void {
  listeners.forEach((listener) => listener(noteId));
}

export function subscribeEditorContentChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
