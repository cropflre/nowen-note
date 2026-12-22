import { request } from "./client";

/** includeLocked：用户已在确认框里同意连同锁定的内容一起永久删除。 */
type PermanentDeleteOptions = { includeLocked?: boolean };

export const trashApi = {
  trash: {
    list: (workspaceId: string) => request<{ items: import("@/features/trash/trashTypes").TrashItem[] }>(`/trash?workspaceId=${encodeURIComponent(workspaceId)}`),
    mutate: (workspaceId: string, action: "restore" | "permanent", ids: string[], { includeLocked }: PermanentDeleteOptions = {}) =>
      request<import("@/features/trash/trashTypes").TrashBatchResult>(`/trash/batch?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "POST", body: JSON.stringify({ action, ids, includeLocked: includeLocked || undefined }) }),
    empty: (workspaceId: string, { includeLocked }: PermanentDeleteOptions = {}) =>
      request<import("@/features/trash/trashTypes").TrashBatchResult>(`/trash?workspaceId=${encodeURIComponent(workspaceId)}${includeLocked ? "&includeLocked=1" : ""}`, { method: "DELETE" }),
  },
};
