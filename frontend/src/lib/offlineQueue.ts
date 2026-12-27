/**
 * Offline mutation queue for note writes.
 *
 * Queue entries are scoped by server + user, persisted in localStorage, and
 * replayed serially. Failed entries are never silently discarded: retryable
 * failures remain available for retry and permanent failures keep their local
 * payload for diagnostics/export.
 *
 * 暂时送不到（断网、登录待续期、限流、服务器出错）的修改自动重试，间隔逐步拉长，不会停住；
 * 服务器明确拒绝的（没有权限、笔记已删、内容过大等）停下来等用户处理，不反复去撞。
 */

import { getOfflineQueueStorageKey, STORAGE_KEY_PREFIX } from "./offlineScope";
export { getOfflineQueueStorageKey } from "./offlineScope";
import { assertConversionMutation } from "./encryptedNotes/conversionBarrier";
import { CONVERSION_REPLAY_LOCK, ConversionCleanupError } from "./encryptedNotes/conversionCoordination";
import { getNoteSyncReceipt, acknowledgeRestNoteReceipt } from "./noteSyncReceipt";
import { keepEarliestTitleBase } from "./noteTitleBase";
import {
  addNoteBodyMark, getPageBodies, getServerBodyAt, hasPageBodies, isKnownNoteBody, isPageBody, markNoteBody, PAGE_ID, rememberPageBody, type NoteBodyMark,
} from "./noteBody";
import { forgetUnsentCollabNote } from "./yjsUnsentNotes";
import i18n from "i18next";

export type OfflineMutationType = "createNote" | "updateNote" | "deleteNote";

/** 冲突副本，以及存进去时正文的指纹；指纹对不上说明那篇副本后来又被改过。 */
export interface ConflictCopyRef {
  id: string;
  content?: string;
}

export interface OfflineQueueItem {
  id: string;
  type: OfflineMutationType;
  noteId: string;
  url: string;
  method: "POST" | "PUT" | "DELETE";
  body: Record<string, unknown> | null;
  enqueuedAt: number;
  retryCount: number;
  conflict?: boolean;
  blocked?: boolean;
  retryable?: boolean;
  errorCode?: "VERSION_CONFLICT" | string;
  serverVersion?: number;
  localPayload?: Record<string, unknown> | null;
  failedAt?: number;
  lastAttemptAt?: number;
  lastHttpStatus?: number;
  message?: string;
  /** 自动重试在这之前不再发；用户要求重试或网络刚恢复时不看它。 */
  nextAttemptAt?: number;
  /** 新建还没得到确认时，后来的修改也并了进来。 */
  editedAfterCreate?: boolean;
  /**
   * 这处修改已经包含在内的几份内容：动手改时服务器上的那一版，以及送出去却没收到回音的每一版。
   * 服务器上正好是其中一份，说明别处没有改过正文。
   */
  knownBodies?: NoteBodyMark[];
  /** 正文最后由哪个页面写进来。几个标签页共用这份队列，别的页面写的正文不能合并，也不能丢。 */
  writer?: string;
  /** 处理冲突的时候还在接着写：前面那段已经存进这篇副本，这一条接着更新它，不再多出一篇。 */
  copy?: ConflictCopyRef;
  /** 加密笔记没有别的本机副本，离开后再打开靠它补齐其余信息。只用来显示，不发给服务器。 */
  note?: Record<string, unknown>;
}

export interface OfflineQueueFetchContext {
  idempotencyKey: string;
  item: OfflineQueueItem;
}

/** 服务器的答复。成功时是笔记，拒绝时是原因；内容没有核对过，用之前要看类型。 */
type OfflineQueueReplyBody = Partial<Record<"id" | "version" | "currentVersion" | "code" | "error" | "message", unknown>>;

export interface OfflineQueueReply {
  ok: boolean;
  status: number;
  data?: OfflineQueueReplyBody | null;
  retryAfterMs?: number;
}

export type OfflineQueueFetch = (
  url: string,
  method: string,
  body: Record<string, unknown> | null,
  context?: OfflineQueueFetchContext,
) => Promise<OfflineQueueReply>;

export type FlushResult = {
  success: number;
  failed: number;
  remaining: number;
  /** 重放途中又写进来新内容，还要接着送。 */
  continued?: boolean;
};

const LEGACY_STORAGE_KEY = "nowen-offline-queue";
const LEGACY_LOCAL_ID_MAP_KEY = "nowen-offline-id-map";
const LOCAL_ID_MAP_KEY_PREFIX = "nowen-offline-id-map:v2";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** 暂时送不到时，每次自动重试前等多久。 */
const RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000, 900_000];
/** 连续几条都碰上服务器出错，就当是服务器整体有问题，这一轮不再逐条去试。 */
const SERVER_DOWN_AFTER = 3;
/** 等其他标签页重放的上限。对方可能被系统挂起；同时重放有版本号和固定编号兜底，不会写坏数据。 */
const OTHER_TAB_WAIT_MS = 60_000;

const retryDelay = (attempt: number) => RETRY_DELAYS_MS[Math.min(Math.max(attempt, 1), RETRY_DELAYS_MS.length) - 1];

function generateId(): string {
  return `oq_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getLocalIdMapStorageKey(): string {
  const queueScope = getOfflineQueueStorageKey().slice(STORAGE_KEY_PREFIX.length + 1);
  return `${LOCAL_ID_MAP_KEY_PREFIX}:${queueScope}`;
}

/**
 * 旧版本断网保存加密笔记时，把整篇笔记都当成了改动：服务器看到里面的目录和锁定状态，会当成移动、改锁定而拒绝，
 * 别处后来的置顶和移动也可能被改回去。真正改过的只有标题和正文；因此被拒绝过的，去掉多余的部分再送。
 */
function separateUnchangedFields(item: OfflineQueueItem): OfflineQueueItem {
  if (item.type !== "updateNote" || typeof item.body?.userId !== "string") return item;
  const { title, content, contentText, contentFormat, version, ...note } = item.body;
  const body = { title, content, contentText, contentFormat, version };
  const kept = item.lastHttpStatus === 403 ? clearFailureState(item) : item;
  return { ...kept, body, note, ...(kept.localPayload ? { localPayload: body } : {}) };
}

function parseQueue(raw: string | null): OfflineQueueItem[] {
  const parsed = raw ? JSON.parse(raw) : [];
  return Array.isArray(parsed) ? parsed.map(separateUnchangedFields) : [];
}

const readQueueFromKey = (key: string) => parseQueue(localStorage.getItem(key));

function uuidV4Fallback(): string {
  const bytes = new Uint8Array(16);
  const cryptoApi = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (cryptoApi?.getRandomValues) {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Offline-created notes use a UUID accepted by the backend. Replaying the same
 * create operation therefore becomes idempotent instead of producing a second
 * note with a new server-side id.
 */
export function generateLocalNoteId(): string {
  const randomUUID = typeof globalThis !== "undefined" ? globalThis.crypto?.randomUUID : undefined;
  return typeof randomUUID === "function" ? randomUUID.call(globalThis.crypto) : uuidV4Fallback();
}

function persistQueue(items: OfflineQueueItem[], key = getOfflineQueueStorageKey()): boolean {
  try {
    if (items.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(items));
    return true;
  } catch (error) {
    console.warn("[offlineQueue] persistQueue failed:", error);
    return false;
  }
}

export function getQueue(key = getOfflineQueueStorageKey()): OfflineQueueItem[] {
  try {
    let items = readQueueFromKey(key);
    if (items.length === 0) {
      const legacy = readQueueFromKey(LEGACY_STORAGE_KEY);
      if (legacy.length > 0) {
        items = legacy;
        localStorage.setItem(key, JSON.stringify(items));
        localStorage.removeItem(LEGACY_STORAGE_KEY);
      }
    }
    return items;
  } catch {
    return [];
  }
}

function clearFailureState(item: OfflineQueueItem): OfflineQueueItem {
  const next = { ...item };
  delete next.conflict;
  delete next.blocked;
  delete next.retryable;
  delete next.errorCode;
  delete next.serverVersion;
  delete next.localPayload;
  delete next.failedAt;
  delete next.lastAttemptAt;
  delete next.lastHttpStatus;
  delete next.message;
  delete next.nextAttemptAt;
  return next;
}

/** 别处也改过这篇笔记，由冲突处理负责保留两边的内容。 */
export const isVersionConflict = (item: OfflineQueueItem) => item.type === "updateNote"
  && (!!item.conflict || item.errorCode === "VERSION_CONFLICT");

/** 放多久再送都安全：新建有固定编号，带版本号的修改由服务器判断是否已经过时。 */
const isSafeWhenLate = (item: OfflineQueueItem) => item.type === "createNote" || typeof item.body?.version === "number";

/** 旧版本会因为登录过期、限流、连续出错或放了 7 天而一直停住，这些现在都自动继续。 */
function isOutdatedStop(item: OfflineQueueItem): boolean {
  return item.errorCode === "MAX_RETRY_REACHED"
    || [401, 408, 425, 429].includes(item.lastHttpStatus ?? 0)
    || (item.errorCode === "QUEUE_ITEM_EXPIRED" && isSafeWhenLate(item));
}

/** 停下来等用户处理的修改；版本冲突不算在内。 */
export const isStoppedQueueItem = (item: OfflineQueueItem) => !!item.blocked && !isVersionConflict(item) && !isOutdatedStop(item);

/** 服务器上还没有这篇笔记：后来的修改要并进同一条新建，直接发只会得到 404。 */
export const getPendingCreate = (noteId: string) =>
  getQueue().find((item) => item.type === "createNote" && item.noteId === noteId);

export const isWaitingForCreate = (noteId: string) => !!getPendingCreate(noteId);

export const hasUnsentEdit = (noteId: string) =>
  getQueue().some((item) => item.noteId === noteId && item.type !== "deleteNote");

const editOf = (item: OfflineQueueItem): Record<string, unknown> => ({ ...item.body, ...item.localPayload });

const carriesText = (item: OfflineQueueItem) => typeof editOf(item).content === "string";

/** 有正文还排着队没送到服务器；只改了置顶、标题这些的不算。 */
export const hasUnsentText = (noteId: string) =>
  getQueue().some((item) => item.noteId === noteId && item.type !== "deleteNote" && carriesText(item));

/**
 * 队列里这篇笔记的几份正文中，本页接着写时已经包含在内的：本页写的，和本页编辑器显示过的。
 * 编辑器没有打开过这篇时（AI、插件直接改），写入的内容来自读取时合上去的最后那一份。
 */
function ownTexts(noteId: string, queue: readonly OfflineQueueItem[] = getQueue()): OfflineQueueItem[] {
  const written = queue.filter((item) => item.noteId === noteId && item.type !== "deleteNote" && carriesText(item));
  const own = written.filter((item) => item.writer === PAGE_ID || isPageBody(noteId, editOf(item).content));
  return own.length > 0 || hasPageBodies(noteId) ? own : written.slice(-1);
}

/** 本页接着写的内容包含了这处修改，可以合并或取代。置顶、改标题这些不带正文的，不分是哪一页改的。 */
export const isOwnEdit = (item: OfflineQueueItem, queue?: readonly OfflineQueueItem[]) =>
  !carriesText(item) || ownTexts(item.noteId, queue).some((own) => own.id === item.id);

function applyUnsentEdit<T extends { id: string; version: number }>(note: T, item: OfflineQueueItem, propertiesOnly: boolean): T {
  const change = propertiesOnly ? notePropertiesOf(editOf(item)) : editOf(item);
  const merged: Record<string, unknown> = { ...note };
  for (const field of Object.keys(change)) {
    if (field in note && field !== "id" && change[field] !== undefined) merged[field] = change[field];
  }
  // 换了笔记本，原来在目录树里的位置就不算数了。
  if (merged.notebookId !== (note as Record<string, unknown>).notebookId) delete merged.treeParentId;
  // 版本号跟着自己改的那一版：别处若也改过，由服务器判为冲突，两边都保留。
  if (item.type === "createNote" || typeof change.version !== "number") merged.version = note.version;
  return merged as T;
}

/**
 * 还没送到服务器的修改合到笔记上。打开、列出、导出时都要看到自己最后写的内容：
 * 显示旧正文，接着写就会把没送到的那一段盖掉。几个标签页各写了一份时先用本页的，本页没写过就用最后写的那份。
 * `openNote`：结果要交给本页正打开的编辑器，别的标签页写的正文不能换进去。
 */
export function withUnsentEdits<T extends { id: string; version: number }>(notes: T[], { openNote = false } = {}): T[] {
  const queue = getQueue();
  const edits = new Map<string, OfflineQueueItem[]>();
  for (const item of queue) {
    if (item.type !== "deleteNote") edits.set(item.noteId, [...(edits.get(item.noteId) ?? []), item]);
  }
  if (edits.size === 0) return notes;
  return notes.map((note) => {
    const items = edits.get(note.id);
    if (!items) return note;
    const texts = items.filter(carriesText);
    const own = ownTexts(note.id, queue);
    const shown = own[own.length - 1] ?? (openNote ? undefined : texts[texts.length - 1]);
    return items.reduce((merged, item) => applyUnsentEdit(merged, item, carriesText(item) && item.id !== shown?.id), note);
  });
}

export const withUnsentEdit = <T extends { id: string; version: number }>(note: T, options?: { openNote?: boolean }): T =>
  withUnsentEdits([note], options)[0];

/** 置顶、移动这类和标题正文无关的修改，服务器收到就改，不核对版本号。 */
const PROPERTY_FIELDS = ["isPinned", "isFavorite", "isLocked", "isArchived", "isTrashed", "notebookId", "sortOrder", "colorMark"];

export const notePropertiesOf = (body: Record<string, unknown> | null | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(body ?? {}).filter(([field, value]) => PROPERTY_FIELDS.includes(field) && value !== undefined));

/** 同一篇笔记还没送达的两次更新合成一次，前一次改过、后一次没提到的都要留着。 */
function mergePendingUpdate(
  previous: Record<string, unknown> | null,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const merged = keepEarliestTitleBase(previous, next);
  if (next.content !== undefined) {
    const title = previous?.title === undefined ? {} : { title: previous.title };
    return { ...notePropertiesOf(previous), ...title, ...merged };
  }
  // 改标题、置顶、移动这类请求不带正文，不能把没送达的正文顶掉。
  // 版本号跟着正文走：拿更新的版本号去交旧正文，会盖掉别处刚写的内容。
  if (previous?.content !== undefined) return { ...previous, ...merged, version: previous.version };
  return { ...previous, ...merged };
}

/** 送出去没收到回音时，服务器上可能已经是这一份了。记下来，免得把自己刚存的内容当成别人的修改。 */
function withSentBody(item: OfflineQueueItem, sent: OfflineQueueItem["body"]): OfflineQueueItem {
  if (item.type !== "updateNote" || !sent) return item;
  const base = getServerBodyAt(item.noteId, sent.version) ?? item.knownBodies?.[0];
  return { ...item, knownBodies: addNoteBodyMark(item.knownBodies, markNoteBody(sent, base)) };
}

/** 存不进本机就不能说“已存本机”，要让调用方按保存失败处理。 */
function persistNewEdit(items: OfflineQueueItem[], scope: string): void {
  if (!persistQueue(items, scope)) throw new Error(i18n.t("unsentEdits.storageFull"));
  notifyListeners();
}

const noteOf = (item: OfflineQueueItem) => (item.note ? { note: item.note } : {});

/** `sent`：请求已经发出去过，只是没收到回音。`scope`：修改属于哪个账号，默认是现在登录的这个。 */
export function enqueue(
  item: Omit<OfflineQueueItem, "id" | "enqueuedAt" | "retryCount">,
  { sent = false, scope = getOfflineQueueStorageKey() }: { sent?: boolean; scope?: string } = {},
): void {
  assertConversionMutation(item.noteId, item.body, scope);
  let queue = getQueue(scope);
  const newItem: OfflineQueueItem = {
    ...item,
    id: generateId(),
    enqueuedAt: Date.now(),
    retryCount: 0,
  };
  const withText = carriesText(newItem);
  // 块级保存送出后若因休眠丢了回音，再退回整篇并入队，此前本页在该版本上已经写过的内容要持久记进 knownBodies，
  // 刷新页面后重放队列时才不会把服务器已经落盘的那份块级修改误判为他端冲突。
  const priorPageBodies = withText && typeof newItem.body?.version === "number"
    ? [...getPageBodies(newItem.noteId, newItem.body.version)]
    : [];
  if (withText) {
    newItem.writer = PAGE_ID;
    // 接着写的内容已经包含这几份，它们从此算本页的。
    const own = new Set(ownTexts(newItem.noteId, queue).map((queued) => queued.id));
    queue = queue.map((queued) => (own.has(queued.id) ? { ...queued, writer: PAGE_ID } : queued));
    if (newItem.body) rememberPageBody(newItem.noteId, newItem.body);
  }
  const mayMerge = (queued: OfflineQueueItem) => !withText || !carriesText(queued) || queued.writer === PAGE_ID;
  const withKnownBodies = (queued: OfflineQueueItem) => {
    if (queued.type !== "updateNote") return queued;
    let known = addNoteBodyMark(queued.knownBodies, getServerBodyAt(queued.noteId, queued.body?.version));
    if (priorPageBodies.length > 0 && queued.body?.version === newItem.body?.version) {
      for (const mark of priorPageBodies) known = addNoteBodyMark(known, mark);
    }
    const next = known.length > 0 ? { ...queued, knownBodies: known } : queued;
    return sent && newItem.body?.version === queued.body?.version ? withSentBody(next, newItem.body) : next;
  };

  // 用户明确移入回收站时，删除意图优先于此前尚未处理的内容更新或版本冲突。
  // 这里只替换同一笔记的 update，保留新的回收站操作等待服务器确认。
  if (newItem.type === "updateNote" && newItem.body?.isTrashed === 1) {
    const next = queue.filter(
      (queued) => queued.noteId !== newItem.noteId || queued.type !== "updateNote",
    );
    next.push(newItem);
    persistNewEdit(next, scope);
    forgetUnsentCollabNote(newItem.noteId);
    return;
  }

  // 本页写的内容正等着处理冲突：接着写的并进同一条，免得处理完又多出一篇副本。
  const conflictIndex = withText && !newItem.conflict
    ? queue.findIndex((queued) => queued.noteId === newItem.noteId && isVersionConflict(queued) && queued.writer === PAGE_ID)
    : -1;
  if (conflictIndex !== -1) {
    const body = { ...notePropertiesOf(queue[conflictIndex].body), ...newItem.body };
    queue[conflictIndex] = { ...queue[conflictIndex], ...noteOf(newItem), body, localPayload: body };
    persistNewEdit(queue, scope);
    return;
  }

  if (newItem.type === "updateNote" && !newItem.conflict) {
    const createIndex = queue.findIndex(
      (queued) => queued.type === "createNote" && queued.noteId === newItem.noteId && !queued.conflict,
    );
    if (createIndex !== -1 && mayMerge(queue[createIndex])) {
      const existing = clearFailureState(queue[createIndex]);
      queue[createIndex] = {
        ...existing,
        body: { ...(existing.body || {}), ...(newItem.body || {}) },
        retryCount: 0,
        editedAfterCreate: true,
        ...(withText ? { writer: PAGE_ID } : {}),
      };
      persistNewEdit(queue, scope);
      return;
    }
    // 别的标签页新建并写过的笔记：带上不可能对得上的版本号，送到时由服务器判为冲突，两份都保留。
    if (createIndex !== -1) newItem.body = { ...newItem.body, version: 0 };

    const updates = queue.flatMap((queued, index) => (
      queued.type === "updateNote" && queued.noteId === newItem.noteId && !queued.conflict && mayMerge(queued) ? [index] : []));
    const ownIndex = updates.filter((index) => queue[index].writer === PAGE_ID).pop();
    const updateIndex = ownIndex ?? updates.pop() ?? -1;
    if (updateIndex !== -1) {
      const existing = clearFailureState(queue[updateIndex]);
      if (withText) existing.writer = PAGE_ID;
      const body = newItem.body && mergePendingUpdate(existing.body, newItem.body);
      // 换成在更新的一版上改的，旧的那几份就不再算数：别处把内容改回去也是一次修改。
      if (Number(body?.version) > Number(existing.body?.version)) delete existing.knownBodies;
      queue[updateIndex] = withKnownBodies({ ...existing, ...noteOf(newItem), url: newItem.url, method: newItem.method, body, retryCount: 0 });
      persistNewEdit(queue, scope);
      return;
    }
  }

  if (newItem.type === "deleteNote") {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const queued = queue[index];
      if (queued.noteId === newItem.noteId && queued.type === "updateNote") {
        queue.splice(index, 1);
      }
    }
  }

  queue.push(withKnownBodies(newItem));
  persistNewEdit(queue, scope);
}

export function dequeue(itemId: string): void {
  const queue = getQueue();
  persistQueue(queue.filter((item) => item.id !== itemId));
  notifyListeners();
}

/** 服务器确认笔记已删除后，按 noteId 精准移除对应的全部队列记录。 */
export function discardNoteQueueItems(noteIds: readonly string[]): number {
  if (noteIds.length === 0) return 0;
  noteIds.forEach(forgetUnsentCollabNote);
  const ids = new Set(noteIds);
  const queue = getQueue();
  const next = queue.filter((item) => !ids.has(item.noteId));
  const removed = queue.length - next.length;
  if (removed > 0) {
    persistQueue(next);
    notifyListeners();
  }
  return removed;
}

export function updateItem(
  itemId: string,
  change: Partial<OfflineQueueItem> | ((item: OfflineQueueItem) => OfflineQueueItem),
): void {
  const queue = getQueue();
  const index = queue.findIndex((item) => item.id === itemId);
  if (index === -1) return;
  queue[index] = typeof change === "function" ? change(queue[index]) : { ...queue[index], ...change };
  persistQueue(queue);
  notifyListeners();
}

/** 标题和正文已经存好，这一条里只剩置顶、移动这类修改要送；没有剩下的就去掉。 */
export function keepOnlyProperties(itemId: string, properties: Record<string, unknown>): void {
  if (Object.keys(properties).length === 0) dequeue(itemId);
  else updateItem(itemId, (current) => ({ ...clearFailureState(current), body: properties, knownBodies: undefined, retryCount: 0 }));
}

/** 用新身份替换队列项，使在途处理能够识别期间发生的本地内容更新。 */
export function replaceItem(
  itemId: string,
  patch: Partial<OfflineQueueItem>,
): OfflineQueueItem | null {
  const queue = getQueue();
  const index = queue.findIndex((item) => item.id === itemId);
  if (index === -1) return null;
  const replacement: OfflineQueueItem = {
    ...queue[index],
    ...patch,
    id: generateId(),
    enqueuedAt: Date.now(),
    retryCount: 0,
  };
  queue[index] = replacement;
  persistQueue(queue);
  notifyListeners();
  return replacement;
}

function queuePayloadFingerprint(item: OfflineQueueItem): string {
  return JSON.stringify(item.localPayload ?? item.body ?? null);
}

const carriesTitle = (item: OfflineQueueItem) => editOf(item).title !== undefined;

/** 后面这一份送到后，前面那一份就不用再送：删除让之前的修改都作废；同一页写的正文，后一份是接着前一份写的。 */
function supersedes(later: OfflineQueueItem, earlier: OfflineQueueItem): boolean {
  if (later.type === "deleteNote") return true;
  if (carriesText(earlier)) return carriesText(later) && later.writer === earlier.writer;
  return carriesTitle(earlier) && carriesTitle(later);
}

/**
 * 仅当待处理项的身份和 payload 都未变化时，清理它，以及同一笔记更早的、已经被它取代的队列项。
 * 若处理期间出现新编辑，保留新队列项和所有恢复数据。
 * `editedAgain`：写它的那一页后来又写了标题或正文，还没送到。
 */
export function discardResolvedQueueItems(expected: OfflineQueueItem): {
  discarded: boolean;
  remainingForNote: boolean;
  editedAgain: boolean;
} {
  const queue = getQueue();
  const resolvedIndex = queue.findIndex((item) => item.id === expected.id);
  const discarded = resolvedIndex !== -1 && queuePayloadFingerprint(queue[resolvedIndex]) === queuePayloadFingerprint(expected);
  const next = discarded
    ? queue.filter((item, index) => item.noteId !== expected.noteId || index > resolvedIndex
      || (index < resolvedIndex && !supersedes(expected, item)))
    : queue;
  if (discarded) {
    persistQueue(next);
    notifyListeners();
  }
  const remaining = next.filter((item) => item.noteId === expected.noteId);
  return {
    discarded,
    remainingForNote: remaining.length > 0,
    editedAgain: remaining.some((item) => (carriesText(item) ? item.writer === expected.writer : carriesTitle(item))),
  };
}

/** 停下来的修改另存一份本机内容。请求途中可能又写了字，以队列里现在的为准。 */
const localPayloadOf = (item: OfflineQueueItem) => (item.body ? { ...item.body } : null);

function markVersionConflict(item: OfflineQueueItem, currentVersion?: number): void {
  const message = "版本冲突：已停止自动覆盖，并保留本地内容等待处理。";
  updateItem(item.id, (current) => ({
    ...current,
    conflict: true,
    blocked: true,
    retryable: false,
    errorCode: "VERSION_CONFLICT",
    serverVersion: currentVersion,
    localPayload: localPayloadOf(current),
    failedAt: Date.now(),
    lastAttemptAt: Date.now(),
    lastHttpStatus: 409,
    message,
    retryCount: 0,
    nextAttemptAt: undefined,
  }));
  console.warn("[offlineQueue] VERSION_CONFLICT stopped auto overwrite:", {
    noteId: item.noteId,
    localVersion: item.body?.version,
    serverVersion: currentVersion,
  });
}

function messageFromResponse(status: number, data: any): string {
  const detail = data?.error || data?.message || data?.code;
  return detail ? `HTTP ${status}: ${String(detail)}` : `HTTP ${status}`;
}

function markBlockedFailure(
  item: OfflineQueueItem,
  errorCode: string,
  message: string,
  options: { blocked?: boolean; retryable: boolean; status?: number },
): void {
  updateItem(item.id, (current) => ({
    ...current,
    blocked: options.blocked ?? true,
    retryable: options.retryable,
    errorCode,
    message,
    failedAt: Date.now(),
    lastAttemptAt: Date.now(),
    lastHttpStatus: options.status,
    localPayload: localPayloadOf(current),
  }));
}

/** 暂时送不到：过一会儿自动再试。同一种失败接连出现，等得越来越久。 */
function markTemporaryFailure(
  item: OfflineQueueItem,
  errorCode: string,
  message: string,
  response: { status?: number; retryAfterMs?: number } = {},
): number {
  const retryCount = item.errorCode === errorCode ? item.retryCount + 1 : 1;
  const delay = Math.max(response.retryAfterMs ?? 0, retryDelay(retryCount));
  const mayHaveArrived = errorCode !== "AUTH_REQUIRED" && errorCode !== "RATE_LIMITED";
  updateItem(item.id, (current) => ({
    ...(mayHaveArrived ? withSentBody(current, item.body) : current),
    retryCount,
    blocked: undefined,
    retryable: true,
    errorCode,
    message,
    failedAt: Date.now(),
    lastAttemptAt: Date.now(),
    lastHttpStatus: response.status,
    nextAttemptAt: Date.now() + delay,
  }));
  return delay;
}

/** 自动处理没成的冲突不必每次同步都再来一遍，间隔同样逐步拉长。 */
export function postponeConflict(itemId: string): void {
  updateItem(itemId, (item) => ({
    ...item,
    retryCount: item.retryCount + 1,
    nextAttemptAt: Date.now() + retryDelay(item.retryCount + 1),
  }));
}

/** 网络、登录或服务器整体的问题：逐条去试没有意义，一起等。 */
function postponeQueue(delay: number): void {
  const nextAttemptAt = Date.now() + delay;
  persistQueue(getQueue().map((item) => (isVersionConflict(item) || isStoppedQueueItem(item) ? item : { ...item, nextAttemptAt })));
  notifyListeners();
}

/** 服务器上已经有这篇新笔记：新建之后写进来的内容改成一次更新，不能跟着新建一起算作完成。 */
function continueAsUpdate(item: OfflineQueueItem, noteId: string, version: number): void {
  updateItem(item.id, (current) => {
    const body: Record<string, unknown> = { ...current.body, version };
    for (const field of ["id", "workspaceId", "noteType", "treeParentId"]) delete body[field];
    return withSentBody({
      ...clearFailureState(current),
      type: "updateNote",
      noteId,
      url: `/notes/${noteId}`,
      method: "PUT",
      body,
      retryCount: 0,
      editedAfterCreate: undefined,
    }, item.body);
  });
}

/**
 * 请求途中又写了字：服务器这一版就是刚送去的那份，接着用它的版本号送，
 * 否则下一次会把自己刚存的内容当成别人的修改，多出一篇冲突副本。
 */
function rebaseOnConfirmed(sent: OfflineQueueItem, data: OfflineQueueReply["data"]): void {
  const version = data?.version;
  if (sent.type === "createNote") {
    const noteId = typeof data?.id === "string" && data.id ? data.id : sent.noteId;
    continueAsUpdate(sent, noteId, typeof version === "number" ? version : 1);
    if (noteId !== sent.noteId) setLocalIdMapping(sent.noteId, noteId);
    return;
  }
  updateItem(sent.id, (current) => {
    const next: OfflineQueueItem = withSentBody({ ...clearFailureState(current), retryCount: 0, knownBodies: undefined }, sent.body);
    if (typeof version !== "number" || !current.body || current.body.version !== sent.body?.version) return next;
    const body: Record<string, unknown> = { ...current.body, version };
    if (body.baseTitle !== undefined && sent.body?.title !== undefined) body.baseTitle = sent.body.title;
    return { ...next, body };
  });
}

/** 服务器现在的内容已经包含在这处修改里，别处没有改过它要写的标题或正文。 */
export const isBuiltOn = (item: OfflineQueueItem, server: { title?: unknown; content?: unknown; contentFormat?: unknown }) =>
  isKnownNoteBody(server, item.knownBodies, editOf(item));

/** 判成了冲突，其实只是版本号往前走了：换上服务器的版本号接着送。 */
export function continueOnServerVersion(itemId: string, server: { version: number; title: string }): void {
  updateItem(itemId, (current) => {
    const body: Record<string, unknown> = { ...(current.localPayload ?? current.body), version: server.version };
    if (body.baseTitle !== undefined) body.baseTitle = server.title;
    return { ...clearFailureState(current), body, retryCount: 0 };
  });
}

export function getQueueLength(): number {
  return getQueue().length;
}

/** 服务器没有接受、停下来等用户处理的修改。 */
export function getStoppedQueueItems(): OfflineQueueItem[] {
  return getQueue().filter(isStoppedQueueItem);
}

/** 现在有没有该自动处理的：还没到重试时间的、等用户处理的都不算。 */
export function hasDueQueueItems(): boolean {
  const now = Date.now();
  return nextQueueItem(new Set(), new Set(), false) !== null
    || getQueue().some((item) => isVersionConflict(item) && (item.nextAttemptAt ?? 0) <= now);
}

export function getFailedQueueItems(): OfflineQueueItem[] {
  return getQueue().filter(
    (item) => item.conflict || item.blocked || !!item.errorCode || item.retryCount > 0,
  );
}

export function retryQueueItem(itemId: string): boolean {
  const queue = getQueue();
  const index = queue.findIndex((item) => item.id === itemId);
  if (index === -1 || isVersionConflict(queue[index])) return false;
  const reset = clearFailureState(queue[index]);
  queue[index] = { ...reset, retryCount: 0, enqueuedAt: Date.now() };
  persistQueue(queue);
  notifyListeners();
  return true;
}

export function retryFailedQueueItems(): number {
  const queue = getQueue();
  let changed = 0;
  const next = queue.map((item) => {
    const failed = item.blocked || !!item.errorCode || item.retryCount > 0;
    if (!failed || isVersionConflict(item)) return item;
    changed += 1;
    return { ...clearFailureState(item), retryCount: 0, enqueuedAt: Date.now() };
  });
  if (changed > 0) {
    persistQueue(next);
    notifyListeners();
  }
  return changed;
}

export function exportQueueDiagnostics(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    generatedAt: new Date().toISOString(),
    storageKey: getOfflineQueueStorageKey(),
    pending: getQueueLength(),
    items: getQueue(),
    ...extra,
  }, null, 2);
}

export function clearQueue(): void {
  persistQueue([]);
  notifyListeners();
}

export function getLocalIdMap(): Record<string, string> {
  try {
    const key = getLocalIdMapStorageKey();
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
    const legacy = localStorage.getItem(LEGACY_LOCAL_ID_MAP_KEY);
    if (legacy) {
      localStorage.setItem(key, legacy);
      localStorage.removeItem(LEGACY_LOCAL_ID_MAP_KEY);
      return JSON.parse(legacy);
    }
    return {};
  } catch {
    return {};
  }
}

export function setLocalIdMapping(localId: string, realId: string): void {
  const map = getLocalIdMap();
  map[localId] = realId;
  try { localStorage.setItem(getLocalIdMapStorageKey(), JSON.stringify(map)); } catch { /* ignore */ }

  const queue = getQueue();
  let changed = false;
  for (const item of queue) {
    if (item.noteId === localId) {
      item.noteId = realId;
      item.url = item.url.replace(localId, realId);
      changed = true;
    }
  }
  if (changed) {
    persistQueue(queue);
    notifyListeners();
  }
}

export function clearLocalIdMap(): void {
  try { localStorage.removeItem(getLocalIdMapStorageKey()); } catch { /* ignore */ }
}

let flushPromise: Promise<FlushResult> | null = null;

/** Conversion must not discard/replay a captured queue while a flush is in flight. */
export function isOfflineQueueFlushing(): boolean { return flushPromise !== null; }

/** 下一条该送的修改。服务器曾经对它出错的排在后面，不拦住别的。 */
function nextQueueItem(tried: ReadonlySet<string>, heldNotes: ReadonlySet<string>, retryNow: boolean): OfflineQueueItem | null {
  const now = Date.now();
  const waiting = new Set(heldNotes);
  let failedBefore: OfflineQueueItem | null = null;
  for (const item of getQueue()) {
    if (tried.has(item.id) || waiting.has(item.noteId) || isVersionConflict(item) || isStoppedQueueItem(item)) continue;
    // 同一篇笔记的操作有先后：前面的没送到，后面的不能抢先（先删后建会让删掉的笔记又冒出来）。
    waiting.add(item.noteId);
    if (!retryNow && (item.nextAttemptAt ?? 0) > now) continue;
    if ((item.lastHttpStatus ?? 0) < 500) return item;
    failedBefore = failedBefore ?? item;
  }
  return failedBefore;
}

async function flushQueueInternal(fetchFn: OfflineQueueFetch, retryNow: boolean): Promise<FlushResult> {
  const result: FlushResult = { success: 0, failed: 0, remaining: 0 };
  const scope = getOfflineQueueStorageKey();
  const assertScope = () => {
    if (scope !== getOfflineQueueStorageKey()) throw new ConversionCleanupError("scope_changed");
  };
  const tried = new Set<string>();
  const heldNotes = new Set<string>();
  let serverErrors = 0;
  try {
    for (;;) {
      assertScope();
      const item = nextQueueItem(tried, heldNotes, retryNow);
      if (!item) break;
      tried.add(item.id);
      try { assertConversionMutation(item.noteId, item.body, scope); }
      catch {
        markBlockedFailure(item, "CONVERTED_NOTE", "笔记已转换或无法确认转换状态，已暂停旧操作，请手动处理本地副本。", { retryable: false });
        result.failed += 1;
        continue;
      }

      if (Date.now() - item.enqueuedAt >= MAX_AGE_MS && !isSafeWhenLate(item)) {
        markBlockedFailure(item, "QUEUE_ITEM_EXPIRED", "该操作已等待超过 7 天，已保留本地副本，请手动重试或导出诊断。", {
          retryable: true,
        });
        result.failed += 1;
        continue;
      }

      try {
        const receiptRevision = getNoteSyncReceipt(item.noteId)?.localRevision ?? 0;
        const replayBody = item.type === "createNote" && item.body && !item.body.id && !item.noteId.startsWith("local-")
          ? { ...item.body, id: item.noteId }
          : item.body;
        const response = await fetchFn(item.url, item.method, replayBody, {
          idempotencyKey: item.id,
          item,
        });
        assertScope();

        const { status } = response;
        // 反向代理和上网认证页也会回 200 或 404，只有应用自己的 JSON 才能当作结果；内容过大通常就是代理拦下的。
        const fromApp = !!response.data && typeof response.data === "object";
        if (status === 401 && fromApp) {
          postponeQueue(markTemporaryFailure(item, "AUTH_REQUIRED", messageFromResponse(status, response.data), response));
          result.failed += 1;
          break;
        }
        if (status === 429) {
          postponeQueue(markTemporaryFailure(item, "RATE_LIMITED", messageFromResponse(status, response.data), response));
          result.failed += 1;
          break;
        }
        if (status >= 500 || status === 408 || status === 425 || (!fromApp && status !== 413)) {
          const code = status >= 500 || status === 408 || status === 425 ? "SERVER_ERROR" : "UNEXPECTED_RESPONSE";
          const delay = markTemporaryFailure(item, code, messageFromResponse(status, response.data), response);
          heldNotes.add(item.noteId);
          result.failed += 1;
          serverErrors += 1;
          if (serverErrors < SERVER_DOWN_AFTER) continue;
          postponeQueue(delay);
          break;
        }
        serverErrors = 0;

        if (response.ok) {
          // A new edit can replace the same queued item while its previous
          // payload is in flight. Never dequeue or ACK the newer snapshot.
          const removal = discardResolvedQueueItems(item);
          if (!removal.discarded && getQueue().some((queued) => queued.id === item.id)) {
            rebaseOnConfirmed(item, response.data);
            heldNotes.add(item.noteId);
            result.continued = true;
            continue;
          }
          if (removal.discarded && item.type === "createNote" &&
              item.noteId.startsWith("local-") && typeof response.data?.id === "string" && response.data.id) {
            setLocalIdMapping(item.noteId, response.data.id);
          }
          if (removal.discarded && !removal.remainingForNote && item.type !== "deleteNote") {
            const version = typeof response.data?.version === "number" ? response.data.version : NaN;
            const baseVersion = item.type === "createNote" ? 0 : Number(item.body?.version);
            const verified = Number.isSafeInteger(version) && Number.isFinite(baseVersion) && version > baseVersion;
            if (verified) acknowledgeRestNoteReceipt(item.noteId, receiptRevision, version, typeof item.body?.content === "string");
          }
          if (removal.discarded) result.success += 1;
          continue;
        }

        if (item.type === "createNote" && status === 409 && response.data?.code === "NOTE_ID_CONFLICT") {
          // 上一次其实已经建好，只是没收到回音。之后又写进来的内容还得送到。
          if (!item.editedAfterCreate && discardResolvedQueueItems(item).discarded) {
            result.success += 1;
          } else {
            continueAsUpdate(item, item.noteId, 1);
            heldNotes.add(item.noteId);
            result.continued = true;
          }
          continue;
        }

        if (item.type === "updateNote" && (status === 409 || response.data?.code === "VERSION_CONFLICT")) {
          const currentVersion = typeof response.data?.currentVersion === "number"
            ? response.data.currentVersion
            : undefined;
          markVersionConflict(item, currentVersion);
          result.failed += 1;
          continue;
        }

        // 笔记已经不在了，删除或移到回收站的目的就达到了。
        if (status === 404 && (item.type === "deleteNote" || item.body?.isTrashed === 1)) {
          discardResolvedQueueItems(item);
          result.success += 1;
          continue;
        }

        if (status === 404 && item.type === "updateNote") {
          markBlockedFailure(item, "NOTE_NOT_FOUND", "服务端已不存在该笔记，更新未丢弃；可导出本地内容后处理。", {
            retryable: false,
            status,
          });
          result.failed += 1;
          continue;
        }

        const code = String(response.data?.code || `HTTP_${status}`);
        // 移动时目录恰好锁上了：解锁后再发就能成功，所以继续自动重试。
        const waitingForUnlock = code === "FOLDER_UNLOCK_REQUIRED";
        markBlockedFailure(item, code, messageFromResponse(status, response.data), {
          blocked: !waitingForUnlock,
          retryable: waitingForUnlock,
          status,
        });
        if (waitingForUnlock) heldNotes.add(item.noteId);
        result.failed += 1;
      } catch (error) {
        assertScope();
        const message = error instanceof Error ? error.message : String(error || "Network error");
        postponeQueue(markTemporaryFailure(item, "NETWORK_ERROR", message));
        result.failed += 1;
        break;
      }
    }
  } finally {
    result.remaining = getQueueLength();
    notifyListeners();
  }
  return result;
}

/** 几个标签页共用一份队列，轮流重放，不把同一条修改同时发两遍。没有这种锁的浏览器照常重放。 */
async function withQueueLock<T>(run: () => Promise<T>): Promise<T> {
  const replay = () => navigator.locks.request(CONVERSION_REPLAY_LOCK, { mode: "shared" }, run) as Promise<T>;
  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), OTHER_TAB_WAIT_MS);
  let started = false;
  try {
    return await navigator.locks.request(
      `nowen-offline-queue-flush:v1:${getOfflineQueueStorageKey()}`,
      { mode: "exclusive", signal: waiting.signal },
      () => {
        started = true;
        clearTimeout(timer);
        return replay();
      },
    ) as T;
  } catch (error) {
    if (started || !waiting.signal.aborted) throw error;
    return replay();
  } finally {
    clearTimeout(timer);
  }
}

let flushRetriesNow = false;

/**
 * 依次送出还没到服务器的修改，每条每轮最多送一次。
 * `retryNow`：用户要求重试、重新登录或网络刚恢复，不等自动重试的间隔。
 */
export function flushQueue(fetchFn: OfflineQueueFetch, { retryNow = false }: { retryNow?: boolean } = {}): Promise<FlushResult> {
  if (flushPromise) {
    // 进行中的这一轮会跳过没到时间的，等它结束再来一轮。
    if (!retryNow || flushRetriesNow) return flushPromise;
    const again = () => flushQueue(fetchFn, { retryNow });
    return flushPromise.then(again, again);
  }
  flushRetriesNow = retryNow;
  const run = () => flushQueueInternal(fetchFn, retryNow);
  const replay = typeof navigator !== "undefined" && typeof navigator.locks?.request === "function" ? withQueueLock(run) : run();
  flushPromise = replay.finally(() => {
    flushPromise = null;
  });
  return flushPromise;
}

/** 另一个标签页从队列里去掉的修改：送到了，冲突处理完了，或是用户放弃了。 */
export function removedByOtherTab(event: StorageEvent): OfflineQueueItem[] {
  if (event.key !== getOfflineQueueStorageKey()) return [];
  try {
    const left = new Set(parseQueue(event.newValue).map((item) => item.id));
    return parseQueue(event.oldValue).filter((item) => !left.has(item.id));
  } catch {
    return [];
  }
}

type Listener = (count: number) => void;
const listeners = new Set<Listener>();

// 其他标签页送到或新增了修改，本页的状态也要跟着变。
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === getOfflineQueueStorageKey()) notifyListeners();
  });
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function notifyListeners(): void {
  const count = getQueueLength();
  listeners.forEach((listener) => {
    try { listener(count); } catch { /* listener isolation */ }
  });
}

export function shouldEnqueue(url: string, method: string, error: any): boolean {
  const normalizedMethod = method.toUpperCase();
  if (normalizedMethod !== "POST" && normalizedMethod !== "PUT" && normalizedMethod !== "DELETE") return false;
  if (!isNotesMutationUrl(url)) return false;
  if (isNetworkError(error)) return true;
  if (error?.name === "RefreshUnavailableError") return true;
  return error?.status >= 500 || [408, 425, 429].includes(error?.status);
}

function isNotesMutationUrl(url: string): boolean {
  return /^\/notes(\/[^/]+)?$/.test(url);
}

export function isNetworkError(error: any): boolean {
  if (!error) return false;
  if (error instanceof TypeError || error.name === "TypeError") return true;
  if (error.name === "AbortError") return false;
  return !error.status && !!error.message && /fetch|network|ERR_/i.test(error.message);
}

export function inferMutationType(url: string, method: string): OfflineMutationType | null {
  const normalizedMethod = method.toUpperCase();
  if (normalizedMethod === "POST" && url === "/notes") return "createNote";
  if (normalizedMethod === "PUT" && /^\/notes\/[^/]+$/.test(url)) return "updateNote";
  if (normalizedMethod === "DELETE" && /^\/notes\/[^/]+$/.test(url)) return "deleteNote";
  return null;
}

export function extractNoteId(url: string): string {
  const match = url.match(/^\/notes\/([^/?]+)/);
  return match ? match[1] : "";
}
