import { useEffect, useRef } from "react";
import { getQueue, subscribe } from "@/lib/offlineQueue";
import { useApp, useAppActions, type SyncStatus } from "@/store/AppContext";

interface QueuedStatusOptions {
  noteId: string | null;
  syncStatus: SyncStatus;
  actions: Pick<ReturnType<typeof useAppActions>, "setSyncStatus" | "setLastSynced">;
}

/**
 * 这篇还有没有没送到的字，要看待发队列，不能看最近一次请求的结果。
 * 状态每变一次都要再对一遍：别处清掉状态、报告保存成功时，队列里可能还留着这篇的修改。
 */
export function useQueuedStatus({ noteId, syncStatus, actions }: QueuedStatusOptions) {
  const queuedNoteIdRef = useRef<string | null>(null);
  const shownNoteIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (shownNoteIdRef.current !== noteId) {
      // The status is shared by all notes: at this point it still describes the note that was left.
      shownNoteIdRef.current = noteId;
      queuedNoteIdRef.current = null;
      if (syncStatus !== "idle") actions.setSyncStatus("idle");
    }
    if (!noteId) return;
    const showQueueState = () => {
      if (getQueue().some((item) => item.noteId === noteId)) {
        queuedNoteIdRef.current = noteId;
        if (syncStatus === "idle" || syncStatus === "saved") actions.setSyncStatus("queued");
      } else if (queuedNoteIdRef.current === noteId) {
        queuedNoteIdRef.current = null;
        if (syncStatus === "queued") {
          actions.setSyncStatus("idle");
          actions.setLastSynced(new Date().toISOString());
        }
      }
    };
    showQueueState();
    return subscribe(showQueueState);
  }, [noteId, syncStatus, actions]);
}

/** 每存一次，同步状态要变好几回。由这个不画东西的组件订阅，编辑区和编辑器不用跟着重画。 */
export function QueuedStatusWatcher({ noteId }: { noteId: string | null }) {
  const { state } = useApp("syncStatus");
  useQueuedStatus({ noteId, syncStatus: state.syncStatus, actions: useAppActions() });
  return null;
}
