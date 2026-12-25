import { useEffect, useState } from "react";
import { getQueue, subscribe, type OfflineQueueItem } from "@/lib/offlineQueue";
import { subscribeUnsentCollab, waitingCollabNotes, type UnsentCollabNote } from "@/lib/yjsUnsentNotes";

/** 还没送到服务器的修改。其他标签页送达或新增时也会更新。 */
export function useOfflineQueue(): OfflineQueueItem[] {
  const [items, setItems] = useState(getQueue);
  useEffect(() => {
    const read = () => setItems(getQueue());
    read();
    return subscribe(read);
  }, []);
  return items;
}

/** 协同写下、还没送到服务器的笔记，它们不进待同步队列。 */
export function useWaitingCollabNotes(): UnsentCollabNote[] {
  const [notes, setNotes] = useState(waitingCollabNotes);
  useEffect(() => {
    const read = () => setNotes(waitingCollabNotes());
    read();
    return subscribeUnsentCollab(read);
  }, []);
  return notes;
}
