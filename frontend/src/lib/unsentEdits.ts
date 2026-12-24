import i18n from "i18next";
import { isProtectedNotePayload } from "@/lib/encryptedNotes/blockDocument";
import { isStoppedQueueItem, isVersionConflict, type OfflineQueueItem } from "@/lib/offlineQueue";

/** “没有送到服务器的修改”怎么说明，只读，不改队列。 */

const REASON_BY_STATUS: Record<number, string> = {
  401: "AUTH_REQUIRED", 403: "FORBIDDEN", 404: "NOTE_NOT_FOUND", 408: "NETWORK_ERROR", 413: "TOO_LARGE", 425: "SERVER_ERROR", 429: "RATE_LIMITED",
};
/** 换一篇笔记存同样会被拒绝。 */
const FAILS_AS_NEW_NOTE = new Set(["TOO_LARGE", "TRANSIENT_IMAGE_SOURCE"]);

const payloadOf = (item: OfflineQueueItem) => item.localPayload ?? item.body;
const isProtectedConflict = (item: OfflineQueueItem) => isVersionConflict(item) && isProtectedNotePayload(payloadOf(item));

/** 原因的代号；从没送过时为空。代号本身不含标题、地址等内容。 */
export function unsentEditReasonCode(item: OfflineQueueItem): string | null {
  if (isVersionConflict(item)) return isProtectedConflict(item) ? "ENCRYPTED_CONFLICT" : "VERSION_CONFLICT";
  if (!item.errorCode) return null;
  if (i18n.exists(`unsentEdits.reasons.${item.errorCode}`)) return item.errorCode;
  const status = item.lastHttpStatus ?? 0;
  return REASON_BY_STATUS[status] ?? (status >= 500 ? "SERVER_ERROR" : "other");
}

/** 要用户处理的：服务器明确不接受的，以及不能自动保留两份的加密笔记冲突。 */
export const needsAttention = (item: OfflineQueueItem) => isStoppedQueueItem(item) || isProtectedConflict(item);

export function describeUnsentReason(item: OfflineQueueItem): string {
  const code = unsentEditReasonCode(item);
  return code ? i18n.t(`unsentEdits.reasons.${code}`, { detail: item.message ?? item.errorCode }) : "";
}

export function describeUnsentEdit(item: OfflineQueueItem): string {
  const reason = describeUnsentReason(item);
  if (!reason) return i18n.t("unsentEdits.queued");
  return i18n.t(needsAttention(item) ? "unsentEdits.stopped" : "unsentEdits.waiting", { reason });
}

export function unsentEditKind(item: OfflineQueueItem): "create" | "update" | "trash" | "delete" {
  if (item.type === "createNote") return "create";
  if (item.type === "deleteNote") return "delete";
  return item.body?.isTrashed === 1 ? "trash" : "update";
}

/** 只有带正文、换一篇笔记就能存下的修改才能另存。 */
export function canSaveAsNote(item: OfflineQueueItem): boolean {
  return needsAttention(item)
    && typeof payloadOf(item)?.content === "string"
    && !FAILS_AS_NEW_NOTE.has(unsentEditReasonCode(item) ?? "");
}

/** 打开 设置 → 诊断，那里逐条列出没有送到服务器的修改。 */
export function openUnsentEdits(): void {
  window.dispatchEvent(new CustomEvent("nowen:open-settings", { detail: { tab: "diagnostics" } }));
}
