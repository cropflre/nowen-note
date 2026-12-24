/**
 * 没传上去、或传好后没能放进正文的附件。
 *
 * 文件留在内存里：网络问题会自动重传并放回原来的位置，其余的在正文下方说明原因并可以手动重试，
 * 用户不用重新选文件。换账号后不再发送，也不再显示。
 */
import { useMemo, useSyncExternalStore } from "react";
import i18n from "i18next";

import { isDeviceStorageFull } from "./deviceStorage";
import type { MediaUploadResult } from "./mediaUploadService";
import { getOfflineQueueStorageKey, isWaitingForCreate } from "./offlineQueue";
import { toast } from "./toast";
import { uploadErrorMetadata, UploadRequestError } from "./uploadRequest";

/** 传好以后要放进正文的内容。 */
export type UploadedContent =
  | { kind: "image"; url: string; filename: string; alt?: string }
  | { kind: "video"; video: Omit<MediaUploadResult, "source"> }
  | { kind: "file"; url: string; filename: string; size: number };

/** 正文里留给一次上传的位置。 */
export interface InsertionSpot {
  /** 编辑器开着、没换笔记、也不是只读，内容还放得进去。 */
  available: () => boolean;
  /** 放进正文；放不进去返回 false。 */
  insert: (contents: UploadedContent[]) => Promise<boolean>;
  release: () => void;
}

export type UploadFailureReason =
  | "offline" | "unreachable" | "server" | "noteWaiting"
  | "notInserted" | "login" | "forbidden" | "noSpace" | "other"
  | "tooLarge" | "typeNotAllowed" | "encryptedNote";

/** 等一等就可能好，自动重传。 */
const TEMPORARY: ReadonlySet<UploadFailureReason> = new Set<UploadFailureReason>(["offline", "unreachable", "server", "noteWaiting"]);
/** 同一个文件再传多少次都一样，不提供重试。 */
const FINAL: ReadonlySet<UploadFailureReason> = new Set<UploadFailureReason>(["tooLarge", "typeNotAllowed", "encryptedNote"]);
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 120_000, 300_000];
/** 传好却一直没放进正文的附件会被当成没人用的清掉（宽限 24 小时），隔久了先重新确认。 */
const CONTENTS_FRESH_MS = 60 * 60_000;

interface UploadFailure {
  reason: UploadFailureReason;
  /** 服务器允许的大小，只有 tooLarge 时才可能知道。 */
  limit?: number;
  /** 原因是 other 时附上原来的报错。 */
  detail?: string;
}

export interface FailedUpload extends UploadFailure {
  id: string;
  noteId: string;
  /** 第一个文件的名字；一次选中的照片算一项，`count` 是文件数。 */
  name: string;
  count: number;
  uploading: boolean;
  canRetry: boolean;
  /** 会自动重传；换过笔记的只能手动，因为原来的位置已经不在。 */
  automatic: boolean;
}

interface Entry extends Omit<FailedUpload, "uploading" | "automatic"> {
  scope: string;
  attempts: number;
  upload: (signal: AbortSignal) => Promise<UploadedContent[]>;
  contents?: UploadedContent[];
  uploadedAt: number;
  spot: InsertionSpot;
  controller: AbortController | null;
  timer?: ReturnType<typeof setTimeout>;
}

let entries: Entry[] = [];
let sequence = 0;
let sending: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function changed(next: Entry[] = [...entries]): void {
  entries = next;
  listeners.forEach((listener) => listener());
}

function describeFailure(error: unknown, noteId: string): UploadFailure {
  if (isDeviceStorageFull(error)) return { reason: "noSpace" };
  // 不是上传请求本身的错误（例如选的不是照片），原样说明，不自动重传。
  if (!(error instanceof UploadRequestError)) return { reason: "other", detail: uploadErrorMetadata(error).message };
  const { code, status, serverCode, maxSizeBytes, message } = error;
  if (code === "OFFLINE") return { reason: "offline" };
  if (code === "ATTACHMENT_TOO_LARGE" || status === 413) return { reason: "tooLarge", limit: maxSizeBytes };
  if (status === 415) return { reason: "typeNotAllowed" };
  if (serverCode === "ENCRYPTED_NOTE_ATTACHMENT_FORBIDDEN") return { reason: "encryptedNote" };
  if (status === 401) return { reason: "login" };
  // 断网时新建的笔记还没送到服务器，附件要等它先建好。
  if (status === 403 || status === 404) return { reason: isWaitingForCreate(noteId) ? "noteWaiting" : "forbidden" };
  if (status !== undefined && (status >= 500 || status === 408 || status === 425 || status === 429)) return { reason: "server" };
  if (code === "NETWORK_ERROR" || code === "UPLOAD_TIMEOUT") return { reason: "unreachable" };
  return { reason: "other", detail: message };
}

/** 没传上去的原因，提示和列表共用。 */
export function describeUploadFailure({ reason, limit, detail }: UploadFailure): string {
  if (reason === "tooLarge" && limit) {
    return i18n.t("failedUploads.reasons.tooLargeLimit", { limit: `${Math.round(limit / 1024 / 1024 * 10) / 10} MB` });
  }
  if (reason === "other" && detail) return detail;
  return i18n.t(`failedUploads.reasons.${reason}`);
}

/** 上传失败时的提示。 */
export function uploadFailureMessage(error: unknown, noteId: string): string {
  const failure = describeFailure(error, noteId);
  const reason = describeUploadFailure(failure);
  return failure.detail ? reason : i18n.t("failedUploads.failed", { reason });
}

function setFailure(entry: Entry, failure: UploadFailure): void {
  entry.reason = failure.reason;
  entry.limit = failure.limit;
  entry.detail = failure.detail;
  entry.canRetry = !FINAL.has(failure.reason);
}

function scheduleRetry(entry: Entry): void {
  if (!TEMPORARY.has(entry.reason) || entry.reason === "offline" || !entry.spot.available()) return;
  const delay = RETRY_DELAYS_MS[entry.attempts];
  if (delay === undefined) return;
  entry.timer = setTimeout(() => {
    entry.attempts += 1;
    send(entry);
  }, delay);
}

/** 一次只传一个，先失败的先传。 */
function send(entry: Entry): void {
  if (entry.controller || !entries.includes(entry)) return;
  if (entry.scope !== getOfflineQueueStorageKey()) {
    dropFailedUpload(entry.id);
    return;
  }
  clearTimeout(entry.timer);
  const controller = entry.controller = new AbortController();
  changed();
  sending = sending.then(() => attempt(entry, controller.signal)).catch((error) => {
    console.warn("[failed-uploads] retry failed", error);
  });
}

async function attempt(entry: Entry, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  try {
    if (!entry.contents || Date.now() - entry.uploadedAt > CONTENTS_FRESH_MS) {
      entry.contents = await entry.upload(signal);
      entry.uploadedAt = Date.now();
    }
    if (signal.aborted) return;
    if (entry.scope !== getOfflineQueueStorageKey()) {
      dropFailedUpload(entry.id);
      return;
    }
    if (await entry.spot.insert(entry.contents)) {
      dropFailedUpload(entry.id);
      toast.success(i18n.t("failedUploads.inserted", { name: entry.name }));
      return;
    }
    setFailure(entry, { reason: "notInserted" });
  } catch (error) {
    if (signal.aborted) return;
    setFailure(entry, describeFailure(error, entry.noteId));
  }
  entry.controller = null;
  scheduleRetry(entry);
  changed();
}

/** 留下一次没有完成的上传。已经传好、只是没放进正文的带上 `contents`，不会再传一遍。 */
export function keepFailedUpload({ noteId, files, error, contents, upload, spot }: {
  noteId: string;
  files: File[];
  error?: unknown;
  contents?: UploadedContent[];
  upload: (signal: AbortSignal) => Promise<UploadedContent[]>;
  spot: InsertionSpot;
}): void {
  if (!spot.available()) {
    // 笔记已经换掉，列表不在眼前，说一声留在哪里。
    toast.info(i18n.t(contents ? "failedUploads.keptUploaded" : "failedUploads.kept", { name: files[0]?.name ?? "" }), 6_000);
  }
  const entry: Entry = {
    id: `upload-${sequence += 1}`,
    noteId,
    name: files[0]?.name ?? "",
    count: files.length,
    reason: "notInserted",
    canRetry: true,
    scope: getOfflineQueueStorageKey(),
    attempts: 0,
    upload,
    contents,
    uploadedAt: Date.now(),
    spot,
    controller: null,
  };
  if (!contents) setFailure(entry, describeFailure(error, noteId));
  scheduleRetry(entry);
  changed([...entries, entry]);
}

/** 用户点了重试。原来的位置已经不在时，放到 `spotAtCursor` 给出的位置。 */
export function retryFailedUpload(id: string, spotAtCursor?: () => InsertionSpot | null): void {
  const entry = entries.find((item) => item.id === id);
  if (!entry || entry.controller) return;
  if (!entry.spot.available()) {
    const spot = spotAtCursor?.();
    if (spot) {
      entry.spot.release();
      entry.spot = spot;
    }
  }
  entry.attempts = 0;
  send(entry);
}

/** 不要这个文件了：正在传的也停下。 */
export function dropFailedUpload(id: string): void {
  const entry = entries.find((item) => item.id === id);
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.controller?.abort();
  entry.spot.release();
  changed(entries.filter((item) => item !== entry));
}

/** 重新连上服务器后调用，等网络的那些马上重传。 */
export function resumeFailedUploads(): void {
  for (const entry of entries) {
    if (entry.controller || !TEMPORARY.has(entry.reason) || !entry.spot.available()) continue;
    entry.attempts = 0;
    send(entry);
  }
}

/** 不指定笔记时给出这个账号的全部。 */
const visible = (all: Entry[], noteId?: string): FailedUpload[] => {
  const scope = getOfflineQueueStorageKey();
  return all.filter((entry) => (noteId === undefined || entry.noteId === noteId) && entry.scope === scope)
    .map(({ id, noteId, name, count, reason, limit, detail, canRetry, controller, spot }) => ({
      id, noteId, name, count, reason, limit, detail, canRetry,
      uploading: controller !== null,
      automatic: TEMPORARY.has(reason) && spot.available(),
    }));
};

export const getFailedUploads = (noteId?: string): FailedUpload[] => visible(entries, noteId);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useFailedUploads(noteId: string): FailedUpload[] {
  const all = useSyncExternalStore(subscribe, () => entries, () => entries);
  return useMemo(() => visible(all, noteId), [all, noteId]);
}
