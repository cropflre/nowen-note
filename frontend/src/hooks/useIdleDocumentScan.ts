import { useCallback, useEffect, useRef } from "react";
import type { EditorView } from "@codemirror/view";
import type { Text } from "@codemirror/state";

const IDLE_MS = 250;
/** 一直有改动（例如别人在协同输入）时，最多拖这么久也要算一次。 */
const MAX_WAIT_MS = 3_000;

/**
 * 字数和大纲都要扫描全文。连续输入时等停顿再扫，不占用按键到上屏的时间；
 * 打开、切换笔记和外部更新时立即扫；正文没变就不重复扫。
 */
export function useIdleDocumentScan(scan: (view: EditorView) => void) {
  const scanRef = useRef(scan);
  scanRef.current = scan;
  const pending = useRef<{ timer: ReturnType<typeof setTimeout> | null; since: number; scanned: Text | null }>({ timer: null, since: 0, scanned: null });

  const cancel = useCallback(() => {
    if (pending.current.timer !== null) clearTimeout(pending.current.timer);
    pending.current.timer = null;
  }, []);

  const scanNow = useCallback((view: EditorView) => {
    cancel();
    if (pending.current.scanned === view.state.doc) return;
    pending.current.scanned = view.state.doc;
    scanRef.current(view);
  }, [cancel]);

  const scanWhenIdle = useCallback((view: EditorView) => {
    const now = Date.now();
    if (pending.current.timer === null) pending.current.since = now;
    cancel();
    const wait = Math.max(0, Math.min(IDLE_MS, pending.current.since + MAX_WAIT_MS - now));
    pending.current.timer = setTimeout(() => scanNow(view), wait);
  }, [cancel, scanNow]);

  useEffect(() => cancel, [cancel]);

  return { scanNow, scanWhenIdle };
}
