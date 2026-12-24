import { encryptedBlocksInContent, isProtectedNotePayload } from "./encryptedNotes/blockDocument";
import type { Note } from "@/types";
import { api } from "@/lib/api";
import i18n from "i18next";
import {
  continueOnServerVersion,
  discardResolvedQueueItems,
  enqueue,
  getQueue,
  isBuiltOn,
  isOwnEdit,
  notePropertiesOf,
  removedByOtherTab,
  withUnsentEdit,
  type ConflictCopyRef,
  type OfflineQueueItem,
} from "@/lib/offlineQueue";
import { fingerprintNoteContent, isPageBody, PAGE_ID, sameNoteBody } from "@/lib/noteBody";
import { deleteNote as deleteCachedNote, getNote as getCachedNote } from "@/lib/localStore";
import * as draftStorage from "@/lib/draftStorage";
import { clearOfflineNoteSnapshot, isCurrentlyOffline } from "@/lib/offlineRead";
import { clearNoteSyncConflict } from "@/lib/noteSyncSafety";
import { getServerNote } from "@/lib/serverNote";
import { isEncryptedNoteFormat, readEncryptedNoteEnvelope } from "@/lib/encryptedNotes/noteDocument";

export type ConflictResolutionChoice = "keep-local" | "use-server";
export const NOTE_CONFLICT_AUTO_RESOLVED_EVENT = "nowen:note-conflict-auto-resolved";
const DELETE_GUARD_INSTALL_KEY = "__NOWEN_CONFLICT_COPY_DELETE_GUARD_V1__" as const;
const PENDING_STATUS_BRIDGE_INSTALL_KEY = "__NOWEN_PENDING_SYNC_STATUS_BRIDGE_V1__" as const;
const NOTE_SYNC_PENDING_EVENT_NAME = "nowen:note-sync-pending";
const OFFLINE_QUEUED_EVENT_NAME = "nowen:offline-queued";

export interface NoteConflictAutoResolvedDetail {
  note: Note;
  resolvedLocal: {
    title: string;
    content: string;
    contentText: string;
  };
  /** 本机内容另存成的副本；处理期间又写了字时，接着更新它。 */
  copy?: ConflictCopyRef;
}

export function shouldPersistPendingConflictSnapshot(
  snapshot: { content: string; contentText: string; title?: string },
  currentTitle: string,
  detail: NoteConflictAutoResolvedDetail,
): boolean {
  const snapshotTitle = snapshot.title ?? currentTitle;
  const matchesResolvedLocal = snapshot.content === detail.resolvedLocal.content
    && snapshotTitle === detail.resolvedLocal.title;
  const matchesServer = snapshot.content === detail.note.content
    && snapshotTitle === detail.note.title;
  return !matchesResolvedLocal && !matchesServer;
}

export interface ConflictResolutionResult {
  note: Note;
  conflictCopy?: Note;
  resolvedLocal: NoteConflictAutoResolvedDetail["resolvedLocal"];
  /** 正文处理完，还有置顶、移动等修改排着要送。 */
  resend?: boolean;
}

export interface AutoConflictResolutionResult {
  attempted: number;
  resolved: number;
  /** 还要再送一次的：别处没有改过正文、换上了新版本号，或者还剩置顶、移动等修改。 */
  resend: number;
  failed: number;
  failures: Array<{ noteId: string; message: string }>;
}

type ConflictPayload = {
  title: string;
  content: string;
  contentText: string;
  contentFormat?: Note["contentFormat"];
};

type DraftStorageCompatibility = {
  clearDraft: (noteId: string) => unknown;
  forceClearDraft?: (noteId: string) => void;
};

type ConflictBridgeWindow = Window & typeof globalThis & {
  [DELETE_GUARD_INSTALL_KEY]?: () => void;
  [PENDING_STATUS_BRIDGE_INSTALL_KEY]?: () => void;
};

function payloadFromQueue(item: OfflineQueueItem): Partial<ConflictPayload> {
  const payload = item.localPayload || item.body || {};
  return {
    title: typeof payload.title === "string" ? payload.title : undefined,
    content: typeof payload.content === "string" ? payload.content : undefined,
    contentText: typeof payload.contentText === "string" ? payload.contentText : undefined,
    contentFormat: typeof payload.contentFormat === "string"
      ? payload.contentFormat as Note["contentFormat"]
      : undefined,
  };
}

/** 几个标签页共用一格草稿：别的页面写的不是这一条的内容，不能拿来用，也不能跟着它一起清掉。 */
function isOtherPagesDraft(item: OfflineQueueItem, draft: draftStorage.NoteDraft | null): boolean {
  if (!draft?.writer || !item.writer || draft.writer === item.writer) return false;
  return draft.writer !== PAGE_ID || !isOwnEdit(item);
}

export function getConflictLocalPayload(
  item: OfflineQueueItem,
  remote: Note,
): ConflictPayload {
  const queued = payloadFromQueue(item);
  if (isProtectedNotePayload(queued) || isProtectedNotePayload(remote)) {
    const content = queued.content ?? remote.content;
    const contentFormat = queued.contentFormat ?? remote.contentFormat;
    const whole = isEncryptedNoteFormat(contentFormat);
    if (whole) readEncryptedNoteEnvelope({ content, contentFormat });
    else encryptedBlocksInContent(content, contentFormat);
    return { title: queued.title ?? remote.title, content, contentText: whole ? "" : queued.contentText ?? remote.contentText, contentFormat };
  }
  const stored = draftStorage.loadDraft(item.noteId);
  const draft = isOtherPagesDraft(item, stored) ? null : stored;
  return {
    title: draft?.title ?? queued.title ?? remote.title,
    content: draft?.content ?? queued.content ?? remote.content,
    contentText: draft?.contentText ?? queued.contentText ?? remote.contentText,
    contentFormat: queued.contentFormat ?? remote.contentFormat,
  };
}

const sameContent = (local: ConflictPayload, remote: Pick<Note, "title" | "content" | "contentFormat">) =>
  sameNoteBody({ ...local, contentFormat: local.contentFormat || remote.contentFormat }, remote);

/** 副本放在哪里、用什么格式；服务器上没有原笔记时也能给出。 */
type CopyTarget = Pick<Note, "notebookId" | "workspaceId" | "contentFormat">;

function sameConflictCopyContent(copy: Note, local: ConflictPayload, remote: CopyTarget): boolean {
  return copy.content === local.content
    && copy.contentFormat === (local.contentFormat || remote.contentFormat);
}

function formatConflictCopyTitle(title: string, now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return `${title || "未命名笔记"}（冲突副本 ${stamp}）`;
}

/**
 * Generate a stable RFC4122-shaped UUID from the queue item id. If a request reaches the server
 * but the response is lost, a retry addresses the same copy instead of creating duplicates.
 */
export function getConflictCopyId(itemId: string): string {
  const bytes = new Uint8Array(16);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let index = 0; index < itemId.length; index += 1) {
    const code = itemId.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + index), 0x85ebca6b) >>> 0;
  }
  for (let index = 0; index < 16; index += 1) {
    h1 = Math.imul(h1 ^ (h1 >>> 13), 0x5bd1e995) >>> 0;
    h2 = Math.imul(h2 ^ (h2 >>> 15), 0x27d4eb2d) >>> 0;
    bytes[index] = ((index % 2 === 0 ? h1 : h2) >>> ((index % 4) * 8)) & 0xff;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function clearResolvedConflict(item: OfflineQueueItem): boolean {
  const keepDraft = !!item.writer && isOtherPagesDraft(item, draftStorage.loadDraft(item.noteId));
  const cleanup = discardResolvedQueueItems(item);
  if (!cleanup.discarded || cleanup.editedAgain) return false;
  // This is an explicit conflict resolution, not an asynchronous autosave ACK.
  // Production always exposes forceClearDraft. The compatibility view models older
  // Vitest mocks where only clearDraft exists, without weakening production behavior.
  const storage = draftStorage as unknown as DraftStorageCompatibility;
  const clearResolvedDraft = "forceClearDraft" in storage
    && typeof storage.forceClearDraft === "function"
    ? storage.forceClearDraft
    : storage.clearDraft;
  if (!keepDraft) clearResolvedDraft(item.noteId);
  clearNoteSyncConflict(item.noteId);
  clearOfflineNoteSnapshot(item.noteId);
  return true;
}

/** 正文的冲突处理完了，同一条里还带着的置顶、移动等修改接着单独送。 */
function resendProperties(item: OfflineQueueItem, server: Note): boolean {
  const body = Object.fromEntries(Object.entries(notePropertiesOf(item.localPayload ?? item.body))
    .filter(([field, value]) => (server as unknown as Record<string, unknown>)[field] !== value));
  if (Object.keys(body).length === 0) return false;
  enqueue({ type: "updateNote", noteId: item.noteId, url: `/notes/${item.noteId}`, method: "PUT", body });
  return true;
}

/**
 * When a user deletes a generated conflict copy, discard the source conflict generation too.
 * Otherwise the next sync pass recreates the same copy and makes deletion appear broken.
 */
export function discardConflictStateForDeletedCopy(copyId: string): string | null {
  const item = getQueue().find(
    (queued) => queued.type === "updateNote"
      && (queued.conflict || queued.errorCode === "VERSION_CONFLICT")
      && getConflictCopyId(queued.id) === copyId,
  );
  if (!item) return null;
  return clearResolvedConflict(item) ? item.noteId : null;
}

/**
 * Conflict copies are ordinary notes in the tree, so the regular trash action is the only reliable
 * place to learn that the user intentionally discarded one. Install an outer API guard after App
 * lazy-load: a confirmed trash write clears the source conflict generation and prevents sync from
 * recreating the same deterministic copy.
 */
export function installConflictCopyDeletionGuard(): void {
  if (typeof window === "undefined" || typeof (api as any).updateNote !== "function") return;
  const guardedWindow = window as ConflictBridgeWindow;
  if (guardedWindow[DELETE_GUARD_INSTALL_KEY]) return;

  const originalUpdateNote = api.updateNote.bind(api);
  (api as any).updateNote = async (noteId: string, data: Partial<Note>): Promise<Note> => {
    const updated = await originalUpdateNote(noteId, data);
    if ((data as Partial<Note>).isTrashed === 1) {
      discardConflictStateForDeletedCopy(noteId);
    }
    return updated;
  };

  guardedWindow[DELETE_GUARD_INSTALL_KEY] = () => {
    (api as any).updateNote = originalUpdateNote;
    delete guardedWindow[DELETE_GUARD_INSTALL_KEY];
  };
}

/**
 * EditorPane historically reports every resolved update Promise as "saved" and resets it to idle
 * two seconds later. Pending conflict/offline responses are deliberately resolved so autosave does
 * not enter its failure/requeue loop, therefore reassert the existing global "queued" UI event
 * after both transitions while the note still has a durable queue item.
 */
export function installPendingSyncStatusBridge(): void {
  if (typeof window === "undefined") return;
  const guardedWindow = window as ConflictBridgeWindow;
  if (guardedWindow[PENDING_STATUS_BRIDGE_INSTALL_KEY]) return;

  const publishQueuedIfPending = (noteId: string) => {
    if (!getQueue().some((item) => item.noteId === noteId)) return;
    window.dispatchEvent(new CustomEvent(OFFLINE_QUEUED_EVENT_NAME, {
      detail: { noteId, pending: true },
    }));
  };
  const onPending = (event: Event) => {
    const noteId = (event as CustomEvent<{ noteId?: string }>).detail?.noteId;
    if (!noteId) return;
    window.setTimeout(() => publishQueuedIfPending(noteId), 0);
    window.setTimeout(() => publishQueuedIfPending(noteId), 2200);
  };

  window.addEventListener(NOTE_SYNC_PENDING_EVENT_NAME, onPending);
  guardedWindow[PENDING_STATUS_BRIDGE_INSTALL_KEY] = () => {
    window.removeEventListener(NOTE_SYNC_PENDING_EVENT_NAME, onPending);
    delete guardedWindow[PENDING_STATUS_BRIDGE_INSTALL_KEY];
  };
}

async function keepLocalVersion(
  item: OfflineQueueItem,
  remote: Note,
  local: ConflictPayload,
): Promise<ConflictResolutionResult> {
  const updated = await api.updateNoteConfirmed(item.noteId, {
    title: local.title,
    content: local.content,
    contentText: local.contentText,
    contentFormat: local.contentFormat || remote.contentFormat,
    version: remote.version,
  });
  if (typeof updated.version !== "number" || updated.version <= remote.version) {
    throw new Error("服务器尚未确认此设备版本，请保持页面打开后重试。");
  }
  if (!clearResolvedConflict(item)) {
    throw new Error("处理期间本地内容已更新，等待下一次后台同步。");
  }
  resendProperties(item, updated);
  return { note: updated, resolvedLocal: local };
}

async function updateExistingConflictCopy(
  existing: Note,
  remote: CopyTarget,
  local: ConflictPayload,
): Promise<Note> {
  if (sameConflictCopyContent(existing, local, remote)) return existing;
  const updated = await api.updateNoteConfirmed(existing.id, {
    content: local.content,
    contentText: local.contentText,
    contentFormat: local.contentFormat || remote.contentFormat,
    version: existing.version,
  });
  if (typeof updated.version !== "number" || updated.version <= existing.version) {
    throw new Error("冲突副本尚未得到服务器确认，请稍后重试。");
  }
  return updated;
}

const pausedAutoConflictKeys = new Set<string>();

export function resetPausedAutoConflicts(): void {
  pausedAutoConflictKeys.clear();
}

function isNonRetryableConflictError(error: unknown): boolean {
  const details = error as { status?: number; code?: string; message?: string } | null;
  if (!details) return false;
  if (details.status === 401 || details.status === 403) return true;
  if (details.code === "FORBIDDEN" || details.code === "UNAUTHENTICATED") return true;
  const msg = String(details.message || "");
  return /\b(401|403)\b/.test(msg) || msg.includes("无创建权限") || msg.includes("无权限");
}

async function resolveFallbackWritableNotebookId(excludedNotebookId?: string | null): Promise<string | null> {
  if (typeof api.getNotebooks !== "function") return null;
  try {
    const notebooks = await api.getNotebooks() as Array<{
      id: string;
      workspaceId?: string | null;
      isShared?: boolean;
      permission?: string;
      isDeleted?: number;
    }>;
    const writable = (Array.isArray(notebooks) ? notebooks : []).find((nb) => {
      if (!nb?.id || nb.id === excludedNotebookId) return false;
      if (nb.isDeleted === 1) return false;
      if (nb.workspaceId) return false;
      if (nb.isShared && nb.permission && nb.permission !== "write" && nb.permission !== "manage" && nb.permission !== "owner" && nb.permission !== "admin") {
        return false;
      }
      return !nb.id.startsWith("__nowen_root_documents__");
    });
    return writable?.id || null;
  } catch {
    return null;
  }
}

/** 处理冲突的时候还在写：接着更新刚才那篇副本。它已经删掉、放不进去或者又被改过时返回 null，另存一篇。 */
async function continueConflictCopy(copy: ConflictCopyRef, remote: CopyTarget, local: ConflictPayload): Promise<Note | null> {
  try {
    const existing = await getServerNote(copy.id);
    if (existing.isTrashed) return null;
    if (fingerprintNoteContent(existing.content) !== copy.content && !sameConflictCopyContent(existing, local, remote)) return null;
    return await updateExistingConflictCopy(existing, remote, local);
  } catch (error) {
    if ([403, 404, 409].includes((error as { status?: number } | null)?.status ?? 0)) return null;
    throw error;
  }
}

async function createOrLoadConflictCopy(
  item: OfflineQueueItem,
  remote: CopyTarget,
  local: ConflictPayload,
  title = formatConflictCopyTitle(local.title),
): Promise<Note> {
  const continued = item.copy ? await continueConflictCopy(item.copy, remote, local) : null;
  if (continued) return continued;
  const copyId = getConflictCopyId(item.id);
  const createWithTarget = (notebookId: string, workspaceId: string | null) => api.createNoteConfirmed({
    id: copyId,
    notebookId,
    workspaceId,
    title,
    content: local.content,
    contentText: local.contentText,
    contentFormat: local.contentFormat || remote.contentFormat,
  });

  try {
    return await createWithTarget(remote.notebookId, remote.workspaceId);
  } catch (error) {
    const details = error as { status?: number; code?: string };
    if (details.status === 409 && details.code === "NOTE_ID_CONFLICT") {
      // The previous request may have committed successfully while its response was lost. Because
      // the id is deterministic for this conflict, load and refresh that same copy with the latest
      // local snapshot instead of creating a second timestamped document.
      const existing = await getServerNote(copyId);
      return updateExistingConflictCopy(existing, remote, local);
    }

    // 原目录无创建权限或已删时，优先降级保存到当前用户自己的可写个人笔记本，避免本地改动无法落库且反复 403。
    if (details.status === 403 || details.status === 404 || (details.status === 400 && details.code === "NOTEBOOK_TRASHED")) {
      const fallbackNotebookId = await resolveFallbackWritableNotebookId(remote.notebookId);
      if (fallbackNotebookId) {
        try {
          return await createWithTarget(fallbackNotebookId, null);
        } catch (fallbackError) {
          const fbDetails = fallbackError as { status?: number; code?: string };
          if (fbDetails.status === 409 && fbDetails.code === "NOTE_ID_CONFLICT") {
            const existing = await getServerNote(copyId);
            return updateExistingConflictCopy(existing, remote, local);
          }
          throw fallbackError;
        }
      }
    }

    throw error;
  }
}

async function applyServerVersion(
  item: OfflineQueueItem,
  remote: Note,
  local: ConflictPayload,
): Promise<ConflictResolutionResult> {
  let conflictCopy: Note | undefined;
  if (!sameContent(local, remote)) {
    conflictCopy = await createOrLoadConflictCopy(item, remote, local);
  }
  if (!clearResolvedConflict(item)) {
    throw new Error("处理期间本地内容已更新，等待下一次后台同步。");
  }
  return { note: remote, conflictCopy, resolvedLocal: local, resend: resendProperties(item, remote) };
}

/** 页面上还开着这篇笔记时，换成服务器的版本；编辑器里又有新改动时由它自己保留。 */
function showServerVersion(note: Note, resolvedLocal: NoteConflictAutoResolvedDetail["resolvedLocal"], copy?: ConflictCopyRef): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<NoteConflictAutoResolvedDetail>(NOTE_CONFLICT_AUTO_RESOLVED_EVENT, {
    detail: { note: withUnsentEdit(note, { openNote: true }), resolvedLocal, copy },
  }));
}

/**
 * 本页写的内容由另一个标签页送到、另存或放弃了：换上服务器的版本号或正文。
 * 不换的话，接着写的每一次保存都会再判成冲突，再多出一篇副本。
 */
async function followOtherTab(item: OfflineQueueItem): Promise<void> {
  const local = payloadFromQueue(item);
  if (!isPageBody(item.noteId, local.content) || isCurrentlyOffline()) return;
  const server = await getServerNote(item.noteId).catch(() => null);
  if (!server || server.isTrashed) return;
  showServerVersion(
    server,
    { title: local.title ?? server.title, content: local.content ?? "", contentText: local.contentText ?? "" },
    { id: item.copy?.id ?? getConflictCopyId(item.id), content: fingerprintNoteContent(local.content) },
  );
}

/** 盯着页面上打开的这篇笔记，返回停止的方法。 */
export function watchOtherTabs(openNoteId: () => string | undefined): () => void {
  const onStorage = (event: StorageEvent) => {
    const settled = removedByOtherTab(event).filter((item) => item.noteId === openNoteId()).pop();
    if (settled) void followOtherTab(settled);
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

async function forgetUnsentEdit(item: OfflineQueueItem, local: ConflictPayload | null): Promise<void> {
  const own = isOwnEdit(item);
  if (!clearResolvedConflict(item)) throw new Error(i18n.t("unsentEdits.changedMeanwhile"));
  if (item.type === "createNote") {
    await deleteCachedNote(item.noteId);
    return;
  }
  if (!local || !own || isCurrentlyOffline()) return;
  // 读一次顺带把本机缓存也换成服务器的版本；服务器上已经没有这篇时保持原样。
  const remote = await getServerNote(item.noteId).catch(() => null);
  if (remote) showServerVersion(remote, local);
}

async function localPayloadForCopy(item: OfflineQueueItem): Promise<{ local: ConflictPayload; target: CopyTarget }> {
  const cached = await getCachedNote(item.noteId);
  const body = item.localPayload ?? item.body ?? {};
  const base = {
    title: "", content: "", contentText: "", contentFormat: "tiptap-json", workspaceId: null, notebookId: "", ...cached, ...item.note, ...body,
  } as unknown as Note;
  return { local: getConflictLocalPayload(item, base), target: base };
}

/**
 * 服务器没有接受的修改另存成一篇新笔记：先放原来的笔记本，那里放不了就放到自己的笔记本。
 * 新笔记得到服务器确认之后，才清掉原来那条记录。
 */
export async function saveUnsentEditAsNote(item: OfflineQueueItem): Promise<Note> {
  const { local, target } = await localPayloadForCopy(item);
  const notebookId = target.notebookId || await resolveFallbackWritableNotebookId();
  if (!notebookId) throw new Error(i18n.t("unsentEdits.saveAsFailed"));
  const copy = await createOrLoadConflictCopy(
    item,
    { ...target, notebookId, workspaceId: target.notebookId ? target.workspaceId : null },
    local,
    i18n.t("unsentEdits.copyTitle", { title: local.title || i18n.t("unsentEdits.untitled") }),
  );
  await forgetUnsentEdit(item, local);
  return copy;
}

/** 用户明确放弃：清掉这处修改和它的本机草稿，页面换回服务器的版本。 */
export async function discardUnsentEdit(item: OfflineQueueItem): Promise<void> {
  const payload = item.localPayload ?? item.body;
  const local = typeof payload?.content === "string" ? (await localPayloadForCopy(item)).local : null;
  await forgetUnsentEdit(item, local);
}

export async function resolveNoteConflict(
  item: OfflineQueueItem,
  choice: ConflictResolutionChoice,
): Promise<ConflictResolutionResult> {
  if (!(item.conflict || item.errorCode === "VERSION_CONFLICT")) {
    throw new Error("该项目不是版本冲突，不能使用冲突处理流程。");
  }

  const remote = await getServerNote(item.noteId);
  const local = getConflictLocalPayload(item, remote);

  if (choice === "keep-local") {
    return keepLocalVersion(item, remote, local);
  }
  return applyServerVersion(item, remote, local);
}

export async function resolveQueuedNoteConflicts(
  items: ReadonlyArray<OfflineQueueItem>,
): Promise<AutoConflictResolutionResult> {
  const latest = new Map<string, OfflineQueueItem>();
  for (const item of items) {
    if (item.type !== "updateNote" || !(item.conflict || item.errorCode === "VERSION_CONFLICT")) continue;
    if (pausedAutoConflictKeys.has(`${item.id}:${item.enqueuedAt}`)) continue;
    // Never auto-select between opaque encrypted versions; keep the durable ciphertext until the user explicitly
    // resolves the conflict. Only an edit whose base is known can turn out not to be a conflict at all.
    if ((isProtectedNotePayload(item.body) || isProtectedNotePayload(item.localPayload)) && !item.knownBodies?.length) continue;
    // 几个标签页各写了一份时，每一份都要保留。
    const key = `${item.noteId}:${item.writer ?? ""}`;
    const previous = latest.get(key);
    if (!previous || item.enqueuedAt >= previous.enqueuedAt) latest.set(key, item);
  }

  const conflicts = [...latest.values()].sort((left, right) => left.enqueuedAt - right.enqueuedAt);
  const failures: AutoConflictResolutionResult["failures"] = [];
  let resolved = 0;
  let resend = 0;

  for (const item of conflicts) {
    try {
      // 服务器当前 revision 作为正式版本；清理冲突前先确认本地副本已经落库。
      const remote = await getServerNote(item.noteId);
      const local = getConflictLocalPayload(item, remote);
      const own = isOwnEdit(item, items);
      if (!sameContent(local, remote)) {
        if (isBuiltOn(item, remote)) {
          continueOnServerVersion(item.id, remote);
          clearNoteSyncConflict(item.noteId);
          resend += 1;
          continue;
        }
        if (isProtectedNotePayload(remote) || isProtectedNotePayload(local)) continue;
      }
      const result = await applyServerVersion(item, remote, local);
      // 别的标签页写的由它自己换：本页编辑器里的不是这一份。
      const copy = result.conflictCopy;
      if (own) showServerVersion(result.note, result.resolvedLocal, copy && { id: copy.id, content: fingerprintNoteContent(copy.content) });
      if (result.resend) resend += 1;
      resolved += 1;
    } catch (error) {
      if (isNonRetryableConflictError(error)) {
        pausedAutoConflictKeys.add(`${item.id}:${item.enqueuedAt}`);
      }
      failures.push({
        noteId: item.noteId,
        message: error instanceof Error ? error.message : String(error || "自动处理失败"),
      });
    }
  }

  return {
    attempted: conflicts.length,
    resolved,
    resend,
    failed: failures.length,
    failures,
  };
}

installConflictCopyDeletionGuard();
installPendingSyncStatusBridge();
