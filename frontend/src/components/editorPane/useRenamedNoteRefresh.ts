import { useEffect, useRef, type MutableRefObject } from "react";
import { KNOWLEDGE_TREE_CHANGED_EVENT } from "@/hooks/useKnowledgeTreeReload";

/**
 * 在目录树里给打开着的笔记改名，不经过编辑器。这里重新读一遍存储，让编辑器换成新标题和新版本号；
 * 否则它会拿着旧标题继续保存，网页端被判成冲突，安卓端把刚改的名字又盖回去。
 * 其他设备靠服务端广播，本机不等广播：安卓本机保存没有广播，网页的实时连接也可能断着。
 */
export function useRenamedNoteRefresh(
  activeNoteRef: MutableRefObject<{ id: string } | null>,
  reconcileActiveNoteFromStore: (reason: string) => unknown,
): void {
  const reconcileRef = useRef(reconcileActiveNoteFromStore);
  reconcileRef.current = reconcileActiveNoteFromStore;

  useEffect(() => {
    const onTreeChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ reason?: string; resourceId?: string } | null>).detail;
      if (detail?.reason !== "node-renamed" || !activeNoteRef.current) return;
      if (detail.resourceId === activeNoteRef.current.id) void reconcileRef.current("node-renamed");
    };
    window.addEventListener(KNOWLEDGE_TREE_CHANGED_EVENT, onTreeChanged);
    return () => window.removeEventListener(KNOWLEDGE_TREE_CHANGED_EVENT, onTreeChanged);
  }, [activeNoteRef]);
}
