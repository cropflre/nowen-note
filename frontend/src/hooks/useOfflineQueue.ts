import { useEffect, useState } from "react";
import { getQueue, subscribe, type OfflineQueueItem } from "@/lib/offlineQueue";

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
