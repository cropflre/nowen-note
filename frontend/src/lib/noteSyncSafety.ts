import type { Note } from "@/types";
import { api } from "@/lib/api";
import {
  clearOfflineNoteSnapshot,
  getOfflineNoteSnapshot,
  isCurrentlyOffline,
  markOfflineNoteSnapshot,
} from "@/lib/offlineRead";
import {
  addRetitledBody, fingerprintNoteContent, forgetSeenBodies, getPageBodies, getServerBodyAt, hasWrittenBody, isKnownNoteBody, PAGE_ID,
  rememberServerBody,
} from "@/lib/noteBody";
import {
  dequeue, discardResolvedQueueItems, enqueue, getQueue, isOwnEdit, isWaitingForCreate, keepOnlyProperties, notePropertiesOf, updateItem,
  withUnsentEdit, type ConflictCopyRef, type OfflineQueueItem,
} from "@/lib/offlineQueue";
import { setServerNoteReader } from "@/lib/serverNote";
import { saveDraft } from "@/lib/draftStorage";
import { isUntouchedTitleWrite, keepEarliestTitleBase } from "@/lib/noteTitleBase";
import { getUnconfirmedSave } from "@/lib/noteSaves";
import { beginNoteReceiptWrite, acknowledgeRestNoteReceipt, markNoteReceiptPending, markNoteReceiptError } from "@/lib/noteSyncReceipt";

const INSTALL_KEY = "__NOWEN_NOTE_SYNC_SAFETY_V1__" as const;
const CONFLICT_STORAGE_KEY = "nowen-note-sync-conflicts:v1";
const MAX_CONFLICTS = 20;
const MAX_SNAPSHOT_CHARS = 500_000;
const resolvingNoteIds = new Set<string>();
const confirmedNotes = new Map<string, Note>();

export const NOTE_SYNC_PENDING_EVENT = "nowen:note-sync-pending";

export interface NoteSyncConflictRecord {
  noteId: string;
  baseVersion: number;
  serverVersion?: number;
  serverUpdatedAt?: string;
  localTitle?: string;
  localContent?: string;
  localContentText?: string;
  serverTitle?: string;
  serverContent?: string;
  serverContentText?: string;
  createdAt: number;
  reason: "STALE_OFFLINE_BASE" | "VERSION_CONFLICT" | "REMOTE_BASE_UNVERIFIED";
}

type GuardedWindow = Window & typeof globalThis & { [INSTALL_KEY]?: () => void };
type NoteMutation = Partial<Note> & Record<string, unknown>;
type PendingNote = Note & { __syncPending: true };

export function isVersionedNoteMutation(data: NoteMutation): boolean {
  return ["title", "content", "contentText", "contentFormat"].some((field) => data[field] !== undefined);
}

export function isServerConfirmedNoteWrite(baseVersion: number, responseVersion: unknown): boolean {
  return typeof responseVersion === "number" && Number.isFinite(responseVersion) && responseVersion > baseVersion;
}

function isCompleteNote(value: unknown, noteId?: string): value is Note {
  const note = value as Partial<Note> | null;
  return !!note
    && typeof note.id === "string" && note.id.length > 0
    && (!noteId || note.id === noteId)
    && typeof note.userId === "string" && note.userId.length > 0
    && typeof note.notebookId === "string" && note.notebookId.length > 0
    && typeof note.title === "string"
    && typeof note.content === "string"
    && typeof note.contentText === "string"
    && typeof note.version === "number" && Number.isFinite(note.version)
    && typeof note.createdAt === "string" && note.createdAt.length > 0
    && typeof note.updatedAt === "string" && note.updatedAt.length > 0;
}

function rememberConfirmedNote(note: unknown, noteId?: string): note is Note {
  if (!isCompleteNote(note, noteId)) return false;
  confirmedNotes.set(note.id, note);
  rememberServerBody(note);
  return true;
}

/** 只送改动几块的保存不经过 `api.updateNote`，得到确认以后也要和整篇保存一样记下来。 */
export function rememberSavedNote(saved: Note): void {
  clearOfflineNoteSnapshot(saved.id);
  rememberConfirmedNote(saved, saved.id);
}

/** 协同的正文写回笔记以后，也是服务器确认过的一版；标题等其余字段沿用上一次确认的。没有上一次就返回空。 */
export function rememberSharedSave(noteId: string, saved: Pick<Note, "content" | "contentText" | "version" | "updatedAt">): Note | null {
  const confirmed = confirmedNotes.get(noteId);
  if (!confirmed || confirmed.version > saved.version) return null;
  const note = { ...confirmed, ...saved };
  rememberSavedNote(note);
  return note;
}

export function getQueuedNoteUpdates(noteId: string): OfflineQueueItem[] {
  return getQueue().filter((item) => item.noteId === noteId && item.type === "updateNote");
}

/**
 * 服务器的版本号比编辑器的新，但正文仍是编辑器动手改时的那一版，或是本页写过的（没收到回音，或由别的标签页送到）：
 * 换上新版本号保存不会盖掉别处的修改。
 */
export function isServerBodyUntouched(noteId: string, baseVersion: number, server: Note): boolean {
  const base = getServerBodyAt(noteId, baseVersion);
  const sent = getQueuedNoteUpdates(noteId).filter((item) => isOwnEdit(item)).flatMap((item) => item.knownBodies ?? []);
  return isKnownNoteBody(server, [...(base ? [base] : []), ...sent, ...getPageBodies(noteId, baseVersion)]);
}

/**
 * 保存还没得到回音就重新打开这篇：服务器和缓存给的都是旧的，接着写会把刚写的那一段盖掉，所以要合上去。
 * 别处刚改过正文时原样给出，没送到的那一份由服务器判为冲突，两边都留着。
 */
export function withSavingEdit(note: Note): Note {
  const saving = getUnconfirmedSave(note.id);
  if (!saving) return note;
  const { title = note.title, content, contentText = note.contentText, contentFormat = note.contentFormat } = saving.payload;
  if (content === undefined) return { ...note, title };
  if (note.version > saving.version && !isServerBodyUntouched(note.id, saving.version, note)) return note;
  return { ...note, title, content, contentText, contentFormat, version: Math.max(note.version, saving.version) };
}

/** 读之前就在路上的那次保存，读的时候刚好存好了，读到的还是它之前的那一版。 */
export const missedSave = (before: ReturnType<typeof getUnconfirmedSave>, note: Note) =>
  !!before && note.version <= before.version && !getUnconfirmedSave(note.id);

// Added to every request on its way out; they are not part of what the user changed.
const TRANSPORT_FIELDS = new Set(["version", "baseTitle", "writeSource", "encryptedBlocksVersion"]);
/** 有正文时才有意义，不单独算一项修改。 */
const DERIVED_FIELDS = new Set(["contentText", "contentFormat"]);

/** 队列里这一条带着、但刚刚那次保存没有带的修改。 */
const changesNotIn = (data: NoteMutation, body: Record<string, unknown>) => Object.fromEntries(Object.entries(body)
  .filter(([field]) => !TRANSPORT_FIELDS.has(field) && !DERIVED_FIELDS.has(field) && data[field] === undefined));

/**
 * A confirmed whole-body save contains the older failed uploads this page wrote for the same note. Replaying
 * them later would only hit a version conflict and leave a conflict copy the user never made. An item that
 * changed while the save was in flight, whose title the save did not send, or that another tab wrote, stays
 * queued; of an item that also pins or moves the note only that part is left to send.
 */
export function discardSupersededNoteUpdates(
  queuedBeforeSave: readonly OfflineQueueItem[],
  data: NoteMutation,
  baseVersion: number,
): void {
  if (typeof data.content !== "string") return;
  const current = new Map(getQueue().map((item) => [item.id, item]));
  for (const item of queuedBeforeSave) {
    const now = current.get(item.id);
    if (!now || !isOwnEdit(now) || !item.body || JSON.stringify(now.body) !== JSON.stringify(item.body)) continue;
    if (!(Number(item.body.version) <= baseVersion)) continue;
    const rest = changesNotIn(data, item.body);
    if (rest.title === undefined) keepOnlyProperties(item.id, rest);
  }
}

/**
 * 标题、置顶这类不带正文的修改刚刚直接存好了。排在前面还没送达的修改里若带着同一项的旧值，
 * 送到时会把它改回去，所以要去掉；正文留在队列里，并记住标题已经换过，免得送到时误判为冲突。
 */
function dropSavedFields(queuedBeforeSave: readonly OfflineQueueItem[], data: NoteMutation, saved: Note): void {
  const without = (body: Record<string, unknown> | null | undefined, before: Record<string, unknown> | null) => {
    if (!body) return body;
    return Object.fromEntries(Object.entries(body).filter(([field, value]) =>
      TRANSPORT_FIELDS.has(field) || data[field] === undefined || value !== before?.[field]));
  };
  for (const before of queuedBeforeSave) {
    const item = getQueue().find((queued) => queued.id === before.id);
    if (!item) continue;
    const body = without(item.body, before.body) ?? null;
    if (body?.title === undefined && body?.content === undefined) keepOnlyProperties(item.id, changesNotIn({}, body ?? {}));
    else updateItem(item.id, {
      body,
      localPayload: without(item.localPayload, before.body) as OfflineQueueItem["localPayload"],
      ...(item.knownBodies ? { knownBodies: addRetitledBody(item.knownBodies, saved) } : {}),
    });
  }
}

/** 版本号仍是动手改的那一版：换成服务器的新版本号，接着写就会被当成改过了那一版而盖掉别处的内容。 */
function makePendingNote(server: Note, data: NoteMutation, baseVersion: number): PendingNote {
  return {
    ...server,
    ...(typeof data.title === "string" ? { title: data.title } : {}),
    ...(typeof data.content === "string" ? { content: data.content } : {}),
    ...(typeof data.contentText === "string" ? { contentText: data.contentText } : {}),
    ...(data.contentFormat !== undefined ? { contentFormat: data.contentFormat } : {}),
    version: baseVersion,
    __syncPending: true,
  } as PendingNote;
}

function trimSnapshot(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.length <= MAX_SNAPSHOT_CHARS
    ? value
    : `${value.slice(0, MAX_SNAPSHOT_CHARS)}\n\n[Snapshot truncated locally]`;
}

function readConflictRecords(): NoteSyncConflictRecord[] {
  try {
    const raw = localStorage.getItem(CONFLICT_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function conflictSignature(record: NoteSyncConflictRecord): string {
  return JSON.stringify([
    record.noteId,
    record.baseVersion,
    record.serverVersion ?? null,
    record.localTitle ?? "",
    record.localContent ?? "",
    record.localContentText ?? "",
    record.reason,
  ]);
}

export function listNoteSyncConflicts(): NoteSyncConflictRecord[] {
  return readConflictRecords();
}

export function getNoteSyncConflict(noteId: string): NoteSyncConflictRecord | null {
  return readConflictRecords().find((record) => record.noteId === noteId) || null;
}

export function clearNoteSyncConflict(noteId: string): void {
  try {
    const next = readConflictRecords().filter((record) => record.noteId !== noteId);
    if (next.length === 0) localStorage.removeItem(CONFLICT_STORAGE_KEY);
    else localStorage.setItem(CONFLICT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Queue and draft remain the durable fallback.
  }
}

export function recordNoteSyncConflict(record: NoteSyncConflictRecord): boolean {
  const previous = getNoteSyncConflict(record.noteId);
  const changed = !previous || conflictSignature(previous) !== conflictSignature(record);
  try {
    const records = readConflictRecords().filter((item) => item.noteId !== record.noteId);
    records.unshift(record);
    localStorage.setItem(CONFLICT_STORAGE_KEY, JSON.stringify(records.slice(0, MAX_CONFLICTS)));
  } catch {
    // Queue and draft still contain the complete local edit.
  }
  return changed;
}

function persistLocalDraft(
  noteId: string,
  data: NoteMutation,
  baseVersion: number,
  conflict?: { serverVersion?: number },
): void {
  if (typeof data.content !== "string") return;
  saveDraft({
    noteId,
    editorMode: data.contentFormat === "markdown" ? "md" : "tiptap",
    ...(data.contentFormat === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
    content: data.content,
    contentText: typeof data.contentText === "string" ? data.contentText : "",
    title: typeof data.title === "string" ? data.title : "",
    baseVersion,
    savedAt: Date.now(),
    conflicted: conflict ? true : undefined,
    serverVersion: conflict?.serverVersion,
  });
}

function syncError(code: string, message: string, status?: number): Error {
  const error = new Error(message) as Error & {
    code?: string;
    status?: number;
    queued?: boolean;
    currentVersion?: number;
  };
  error.code = code;
  if (status !== undefined) error.status = status;
  return error;
}

function buildConflictRecord(
  noteId: string,
  data: NoteMutation,
  baseVersion: number,
  server: Partial<Note> | null,
  reason: NoteSyncConflictRecord["reason"],
): NoteSyncConflictRecord {
  return {
    noteId,
    baseVersion,
    serverVersion: typeof server?.version === "number" ? server.version : undefined,
    serverUpdatedAt: server?.updatedAt,
    localTitle: typeof data.title === "string" ? data.title : undefined,
    localContent: trimSnapshot(data.content),
    localContentText: trimSnapshot(data.contentText),
    serverTitle: server?.title,
    serverContent: trimSnapshot(server?.content),
    serverContentText: trimSnapshot(server?.contentText),
    createdAt: Date.now(),
    reason,
  };
}

function isConflictQueueItem(item: { conflict?: boolean; errorCode?: string }): boolean {
  return item.conflict === true || item.errorCode === "VERSION_CONFLICT";
}

function upsertConflictQueueItem(noteId: string, data: NoteMutation, serverVersion?: number, copy?: ConflictCopyRef): void {
  // 只取代本页写的标题和正文；一起排着的置顶、移动要留下来接着送。
  const candidates = getQueuedNoteUpdates(noteId).filter((item) => isOwnEdit(item) && isVersionedNoteMutation(item.body ?? {}));
  const existing = candidates.find(isConflictQueueItem) || candidates[0];
  const body: Record<string, unknown> = Object.assign({}, ...candidates.map((item) => notePropertiesOf(item.body)), data);
  const patch = {
    body,
    localPayload: body,
    conflict: true,
    blocked: true,
    retryable: false,
    errorCode: "VERSION_CONFLICT",
    serverVersion,
    failedAt: Date.now(),
    lastAttemptAt: Date.now(),
    lastHttpStatus: 409,
    message: "版本冲突：本地内容已保留，等待用户选择最终版本。",
    nextAttemptAt: undefined,
    ...(typeof data.content === "string" ? { writer: PAGE_ID } : {}),
    ...(copy ? { copy } : {}),
  } as const;

  if (existing) {
    // Keep the queue id stable so all later edits target the same deterministic copy.
    updateItem(existing.id, patch);
    for (const duplicate of candidates) {
      if (duplicate.id !== existing.id) dequeue(duplicate.id);
    }
    return;
  }

  enqueue({
    type: "updateNote",
    noteId,
    url: `/notes/${noteId}`,
    method: "PUT",
    ...patch,
  });
}

/** 去掉这篇笔记已经处理完的冲突。别的标签页写的内容要留着，除非整篇笔记都进了回收站。 */
function clearResolvedConflictArtifacts(noteId: string, { trashed = false } = {}): void {
  clearNoteSyncConflict(noteId);
  for (const item of getQueuedNoteUpdates(noteId).filter(isConflictQueueItem)) {
    if (trashed || isOwnEdit(item)) dequeue(item.id);
  }
}

/** 本页写的内容还在等冲突处理。别的标签页的冲突由它自己的那一份负责，不影响本页保存。 */
export function hasPendingNoteSyncConflict(noteId: string): boolean {
  const conflicts = getQueuedNoteUpdates(noteId).filter(isConflictQueueItem);
  return conflicts.length > 0 ? conflicts.some((item) => isOwnEdit(item)) : !!getNoteSyncConflict(noteId);
}

export async function runWithNoteConflictResolution<T>(noteId: string, task: () => Promise<T>): Promise<T> {
  resolvingNoteIds.add(noteId);
  try {
    return await task();
  } finally {
    resolvingNoteIds.delete(noteId);
  }
}

function preserveConflict(
  noteId: string,
  data: NoteMutation,
  baseVersion: number,
  server: Partial<Note> | null,
  reason: NoteSyncConflictRecord["reason"],
  copy?: ConflictCopyRef,
): NoteSyncConflictRecord {
  const record = buildConflictRecord(noteId, data, baseVersion, server, reason);
  persistLocalDraft(noteId, data, baseVersion, { serverVersion: record.serverVersion });
  upsertConflictQueueItem(noteId, data, record.serverVersion, copy);
  recordNoteSyncConflict(record);
  markNoteReceiptPending(noteId, null, true);
  return record;
}

export function preserveNoteSyncConflictSnapshot(
  noteId: string,
  data: NoteMutation,
  baseVersion: number,
  server: Partial<Note>,
  copy?: ConflictCopyRef,
): void {
  preserveConflict(noteId, data, baseVersion, server, "VERSION_CONFLICT", copy);
}

function dispatchPending(noteId: string, baseVersion: number, detail?: Record<string, unknown>): void {
  window.dispatchEvent(new CustomEvent(NOTE_SYNC_PENDING_EVENT, {
    detail: { noteId, baseVersion, queued: true, ...detail },
  }));
}

function restorePendingDraft(
  noteId: string,
  data: NoteMutation,
  baseVersion: number,
  conflict: boolean,
  serverVersion?: number,
): void {
  window.setTimeout(() => {
    persistLocalDraft(
      noteId,
      data,
      baseVersion,
      conflict ? { serverVersion } : undefined,
    );
  }, 0);
}

export function installNoteSyncSafety(): void {
  if (typeof window === "undefined") return;
  const guardedWindow = window as GuardedWindow;
  if (guardedWindow[INSTALL_KEY]) return;

  const originalGetNote = api.getNote.bind(api);
  const originalUpdateNote = api.updateNote.bind(api);
  const originalUpdateNoteConfirmed = api.updateNoteConfirmed;

  /** 服务器此刻的版本。连不上时读到的是本机副本，不能拿来比较，按没有读到处理。 */
  async function fetchCurrentServerNote(noteId: string): Promise<Note | null> {
    try {
      const note = await originalGetNote(noteId);
      if (isCurrentlyOffline() || !isCompleteNote(note, noteId)) return null;
      clearOfflineNoteSnapshot(noteId);
      return note;
    } catch {
      return null;
    }
  }

  function completePendingResponse(
    noteId: string,
    data: NoteMutation,
    baseVersion: number,
    server: Note,
    conflict: boolean,
    receiptRevision?: number | null,
  ): PendingNote {
    markNoteReceiptPending(noteId, receiptRevision, conflict);
    persistLocalDraft(noteId, data, baseVersion, conflict ? { serverVersion: server.version } : undefined);
    restorePendingDraft(noteId, data, baseVersion, conflict, server.version);
    dispatchPending(noteId, baseVersion, { conflict, serverVersion: server.version });
    return makePendingNote(server, data, baseVersion);
  }

  /** 服务器已经有这次保存的内容：排在前面还没送达的旧内容也包含在内，不必再送。 */
  function settleSave(
    noteId: string, data: NoteMutation, saved: Note, queuedBeforeSave: readonly OfflineQueueItem[], receiptRevision: number,
  ): Note {
    clearOfflineNoteSnapshot(noteId);
    clearResolvedConflictArtifacts(noteId);
    if (typeof data.content === "string") discardSupersededNoteUpdates(queuedBeforeSave, data, saved.version);
    else dropSavedFields(queuedBeforeSave, data, saved);
    rememberConfirmedNote(saved, noteId);
    acknowledgeRestNoteReceipt(noteId, receiptRevision, saved.version, typeof data.content === "string");
    return saved;
  }

  async function retryOnFreshVersion(
    noteId: string, data: NoteMutation, fresh: Note, queuedBeforeSave: readonly OfflineQueueItem[], receiptRevision: number,
  ): Promise<Note | null> {
    try {
      const updated = await originalUpdateNote(noteId, { ...data, version: fresh.version } as Partial<Note>);
      if (!isCompleteNote(updated, noteId) || !isServerConfirmedNoteWrite(fresh.version, updated.version)) {
        return null;
      }
      return settleSave(noteId, data, updated, queuedBeforeSave, receiptRevision);
    } catch {
      return null;
    }
  }

  async function readServerNote(noteId: string): Promise<Note> {
    const note = await originalGetNote(noteId);
    if (!isCurrentlyOffline() && !isWaitingForCreate(noteId)) clearOfflineNoteSnapshot(noteId);
    rememberConfirmedNote(note, noteId);
    return note;
  }
  setServerNoteReader(readServerNote);
  api.getNote = async (noteId) => {
    const saving = getUnconfirmedSave(noteId);
    let note = await readServerNote(noteId);
    if (missedSave(saving, note)) note = await readServerNote(noteId);
    return withSavingEdit(withUnsentEdit(note));
  };

  /** 置顶、收藏、移动这类修改不带正文，也没有版本号要核对。 */
  async function updateNoteProperties(noteId: string, data: NoteMutation): Promise<Note> {
    const queuedBeforeSave = getQueuedNoteUpdates(noteId);
    const updated = await originalUpdateNote(noteId, data as Partial<Note>) as Note & { __offlineQueued?: boolean };
    // 移入回收站以删除为准；其他修改不能动还没处理完的冲突内容。
    if (data.isTrashed === 1) clearResolvedConflictArtifacts(noteId, { trashed: true });
    if (updated?.__offlineQueued) {
      // 只排进了队列：在读过的那一版上合上没送到的修改，界面才能立刻反映出来。
      const known = confirmedNotes.get(noteId) ?? await readServerNote(noteId).catch(() => null);
      return known ? { ...withUnsentEdit(known, { openNote: true }), __offlineQueued: true } as Note : updated;
    }
    if (!rememberConfirmedNote(updated, noteId)) return updated;
    dropSavedFields(queuedBeforeSave, data, updated);
    // 调用方会拿这份回答替换打开的笔记，没送到的正文要合上去。
    return withUnsentEdit(updated, { openNote: true });
  }

  async function updateNoteSafely(noteId: string, data: NoteMutation): Promise<Note> {
    if (!isVersionedNoteMutation(data)) return updateNoteProperties(noteId, data);
    const baseVersion = Number(data.version);

    if (!Number.isFinite(baseVersion)) {
      throw syncError(
        "VERSION_REQUIRED_CLIENT",
        "缺少服务端版本，已阻止不安全保存。请重新加载笔记后重试。",
        400,
      );
    }

    const receiptRevision = beginNoteReceiptWrite(noteId);

    if (!resolvingNoteIds.has(noteId) && hasPendingNoteSyncConflict(noteId)) {
      let server = confirmedNotes.get(noteId) || null;
      if (!server) {
        server = await originalGetNote(noteId).then((note) => (isCompleteNote(note, noteId) ? note : null), () => null);
        if (server) confirmedNotes.set(noteId, server);
      }
      preserveConflict(
        noteId,
        data,
        baseVersion,
        server,
        getNoteSyncConflict(noteId)?.reason || "VERSION_CONFLICT",
      );
      if (!server) {
        throw syncError("REMOTE_BASE_UNVERIFIED", "无法确认服务端最新版本，已保留本地草稿并阻止覆盖。");
      }
      return completePendingResponse(noteId, data, baseVersion, server, true, receiptRevision);
    }

    persistLocalDraft(noteId, data, baseVersion);
    const queuedBeforeSave = getQueuedNoteUpdates(noteId).filter((item) => isOwnEdit(item));

    // 打开时显示的是本机副本：能连上服务器时，先核对两边是不是同一份再保存。
    // 连不上就和断网一样存进队列，送到时由服务器按版本号判断，“没法核对”不等于有冲突。
    // 新建还没送到时，服务器上没有可比较的版本，修改会并进同一条新建。
    const offlineContent = getOfflineNoteSnapshot(noteId)?.contentFingerprint;
    if (offlineContent && !isCurrentlyOffline() && !isWaitingForCreate(noteId)) {
      const fresh = await fetchCurrentServerNote(noteId);
      if (fresh && (fresh.version !== baseVersion || fingerprintNoteContent(fresh.content) !== offlineContent)
        && !isUntouchedTitleWrite(fresh, data)) {
        if (hasWrittenBody(fresh, data)) return settleSave(noteId, data, fresh, queuedBeforeSave, receiptRevision);
        if (isServerBodyUntouched(noteId, baseVersion, fresh)) {
          const retried = await retryOnFreshVersion(noteId, data, fresh, queuedBeforeSave, receiptRevision);
          if (retried) return retried;
        }
        preserveConflict(noteId, data, baseVersion, fresh, "STALE_OFFLINE_BASE");
        confirmedNotes.set(noteId, fresh);
        return completePendingResponse(noteId, data, baseVersion, fresh, true, receiptRevision);
      }
    }

    const previousConfirmed = confirmedNotes.get(noteId) || null;
    try {
      const updated = await originalUpdateNote(noteId, data as Partial<Note>);
      if (!isServerConfirmedNoteWrite(baseVersion, updated?.version)) {
        persistLocalDraft(noteId, data, baseVersion);
        markOfflineNoteSnapshot({ id: noteId, version: baseVersion, updatedAt: updated?.updatedAt });
        const server = previousConfirmed || (isCompleteNote(updated, noteId) ? updated : null);
        if (server) return completePendingResponse(noteId, data, baseVersion, server, false, receiptRevision);
        markNoteReceiptPending(noteId, receiptRevision);
        dispatchPending(noteId, baseVersion, { responseIncomplete: true });
        const error = syncError("OFFLINE_WRITE_QUEUED", "修改已保存在本地并等待上传，尚未得到服务端确认。") as any;
        error.queued = true;
        throw error;
      }

      return settleSave(noteId, data, updated, queuedBeforeSave, receiptRevision);
    } catch (error: any) {
      if (error?.status !== 409 && error?.code !== "VERSION_CONFLICT") {
        markNoteReceiptError(noteId, receiptRevision);
        throw error;
      }

      const fresh = await fetchCurrentServerNote(noteId);
      if (fresh && hasWrittenBody(fresh, data)) return settleSave(noteId, data, fresh, queuedBeforeSave, receiptRevision);
      if (fresh && (isUntouchedTitleWrite(fresh, data) || isServerBodyUntouched(noteId, baseVersion, fresh))) {
        const retried = await retryOnFreshVersion(noteId, data, fresh, queuedBeforeSave, receiptRevision);
        if (retried) return retried;
      }

      const currentVersion = typeof error.currentVersion === "number" ? error.currentVersion : undefined;
      const fallbackServer = previousConfirmed
        ? ({ ...previousConfirmed, version: currentVersion ?? previousConfirmed.version } as Note)
        : null;
      const server = fresh || fallbackServer;
      const record = preserveConflict(noteId, data, baseVersion, server, "VERSION_CONFLICT");
      if (typeof error.currentVersion !== "number" && typeof record.serverVersion === "number") {
        error.currentVersion = record.serverVersion;
      }
      if (server) {
        if (fresh) confirmedNotes.set(noteId, fresh);
        return completePendingResponse(noteId, data, baseVersion, server, true, receiptRevision);
      }
      throw syncError("REMOTE_BASE_UNVERIFIED", "无法确认服务端最新版本，已保留本地草稿并阻止覆盖。");
    }
  }

  (api as any).updateNote = async (noteId: string, data: NoteMutation): Promise<Note> => {
    // 用户眼前的标题可能还在离线队列里没送达，服务器认识的是那一次的基线。
    // 用它发送，成功后移除被取代的旧标题，否则重放时会变成一条假冲突。
    const queuedTitle = typeof data.baseTitle === "string"
      ? getQueue().find((item) => item.noteId === noteId && item.type === "updateNote"
        && !isConflictQueueItem(item) && item.body?.content === undefined && item.body?.title === data.baseTitle)
      : undefined;
    if (!queuedTitle) return updateNoteSafely(noteId, data);
    const saved = await updateNoteSafely(noteId, keepEarliestTitleBase(queuedTitle.body, data));
    if ((saved as PendingNote).__syncPending !== true) discardResolvedQueueItems(queuedTitle);
    return saved;
  };

  /** 转换格式等操作直接存到服务器。之前没送到的正文已经包含在里面，再送一次只会多出一篇冲突副本。 */
  api.updateNoteConfirmed = async (noteId, data) => {
    const queued = getQueuedNoteUpdates(noteId).filter((item) => !isConflictQueueItem(item));
    const saved = await originalUpdateNoteConfirmed.call(api, noteId, data);
    const included = queued.filter((item) => item.body?.title === undefined || data.title !== undefined || item.body.title === saved.title);
    discardSupersededNoteUpdates(included, { title: saved.title, ...data }, saved.version);
    return saved;
  };

  guardedWindow[INSTALL_KEY] = () => {
    setServerNoteReader(null);
    (api as any).getNote = originalGetNote;
    (api as any).updateNote = originalUpdateNote;
    api.updateNoteConfirmed = originalUpdateNoteConfirmed;
    resolvingNoteIds.clear();
    confirmedNotes.clear();
    forgetSeenBodies();
    delete guardedWindow[INSTALL_KEY];
  };
}
