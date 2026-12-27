import i18n from "i18next";
import { getOfflineQueueStorageKey } from "./offlineScope";
import { isCurrentlyOffline } from "./offlineRead";
import { assertConversionNote } from "./encryptedNotes/conversionBarrier";
import { ConversionCleanupError } from "./encryptedNotes/conversionCoordination";
import { getLocalRepository, getLocalRepositoryStarting } from "./localRepository";
import { emptyNoteListTags } from "./noteListBuckets";
import { api, getCurrentWorkspace } from "@/lib/api";
import {
  beginNoteListPull,
  endNoteListPull,
  setCurrentUser,
  putNotebooks,
  putNoteListItems,
  putNote,
  putTags,
  setMeta,
  getMeta,
  getNote as getCachedNote,
  isReady as localStoreReady,
  type CachedNote,
} from "@/lib/localStore";
import {
  flushQueue,
  discardNoteQueueItems,
  getFailedQueueItems,
  getQueue as getOfflineQueue,
  getQueueLength,
  getStoppedQueueItems,
  isVersionConflict,
  postponeConflict,
  retryFailedQueueItems,
  retryQueueItem,
  subscribe as subscribeOfflineQueue,
  updateItem,
  type OfflineQueueItem,
} from "@/lib/offlineQueue";
import { offlineQueueFetch } from "@/lib/offlineQueueFetch";
import { resetPausedAutoConflicts, resolveQueuedNoteConflicts } from "@/lib/conflictResolution";
import type { Note, User } from "@/types";
import {
  reportTransientNoteImageSource,
  stabilizeNoteMutationPayload,
} from "@/lib/noteContentPersistence";

type SyncState = "idle" | "bootstrapping" | "ready" | "error";
let state: SyncState = "idle";
let lastError: string | null = null;
const stateListeners = new Set<(state: SyncState) => void>();

export const SYNC_SNAPSHOT_APPLIED_EVENT = "nowen:sync-snapshot-applied";

export interface SyncSummary {
  state: SyncState;
  lastError: string | null;
  pending: number;
  versionConflicts: number;
  lastSyncAt: number | null;
}

const summaryListeners = new Set<(summary: SyncSummary) => void>();
let lastSyncAtCache: number | null = null;
let queueSubscribed = false;

function buildSummary(): SyncSummary {
  const pending = getQueueLength();
  return {
    state,
    lastError,
    pending,
    versionConflicts: countVersionConflicts(getFailedQueueItems()),
    lastSyncAt: lastSyncAtCache,
  };
}

function notifySummary(): void {
  const summary = buildSummary();
  summaryListeners.forEach((listener) => {
    try { listener(summary); } catch { /* listener isolation */ }
  });
}

function setState(next: SyncState, error?: string): void {
  state = next;
  lastError = error || null;
  stateListeners.forEach((listener) => {
    try { listener(next); } catch { /* listener isolation */ }
  });
  notifySummary();
}

function describePendingQueue(pending: number): string {
  const stopped = getStoppedQueueItems().length;
  return stopped > 0
    ? i18n.t("unsentEdits.someStopped", { count: stopped })
    : i18n.t("unsentEdits.stillWaiting", { count: pending });
}

export function countVersionConflicts(
  items: ReadonlyArray<Pick<OfflineQueueItem, "conflict" | "errorCode">>,
): number {
  return items.filter((item) => item.conflict || item.errorCode === "VERSION_CONFLICT").length;
}

/** 返回还要不要再送一轮。 */
async function resolveConfiguredVersionConflicts(retryNow: boolean): Promise<boolean> {
  const now = Date.now();
  const due = getOfflineQueue().filter((item) => isVersionConflict(item) && (retryNow || (item.nextAttemptAt ?? 0) <= now));
  if (due.length === 0) return false;
  const result = await resolveQueuedNoteConflicts(due);
  const left = new Set(getOfflineQueue().filter(isVersionConflict).map((item) => item.id));
  for (const item of due) if (left.has(item.id)) postponeConflict(item.id);
  if (result.failed > 0) {
    console.warn("[syncEngine] automatic server-version conflict resolution incomplete", {
      attempted: result.attempted,
      resolved: result.resolved,
      failures: result.failures,
    });
  }
  return result.resend > 0;
}

/** 送出还没到服务器的修改，再处理其中的版本冲突。 */
async function sendUnsentEdits(retryNow: boolean): Promise<void> {
  if (getQueueLength() === 0) return;
  const { continued } = await flushQueue(offlineQueueFetch, { retryNow });
  // 送的时候又写了字，接着送一轮；还在写就留给下一次。
  if (continued) await flushQueue(offlineQueueFetch);
  if (getQueueLength() > 0 && await resolveConfiguredVersionConflicts(retryNow)) await flushQueue(offlineQueueFetch);
}

export function findLocallyDeletedQueuedNoteIds(
  localNotes: ReadonlyArray<{ id: string; isTrashed: number }>,
  queuedItems: ReadonlyArray<Pick<OfflineQueueItem, "noteId" | "type" | "conflict" | "errorCode">>,
): string[] {
  // Only discard obsolete UPDATE conflicts on locally trashed notes.
  // Keep pending delete/create mutations and other unsent changes.
  const queuedIds = new Set(queuedItems
    .filter((item) => item.type === "updateNote" && (item.conflict || item.errorCode === "VERSION_CONFLICT"))
    .map((item) => item.noteId));
  return localNotes
    .filter((note) => note.isTrashed === 1 && queuedIds.has(note.id))
    .map((note) => note.id);
}

export async function findServerDeletedQueuedNoteIds(
  remoteNoteIds: ReadonlySet<string>,
  queuedItems: ReadonlyArray<Pick<OfflineQueueItem, "noteId" | "type" | "conflict" | "errorCode">>,
  fetchNote: (noteId: string) => Promise<{ isTrashed?: number }>,
): Promise<string[]> {
  const candidates = [...new Set(queuedItems
    .filter((item) => (
      item.type === "updateNote"
      && (item.conflict || item.errorCode === "VERSION_CONFLICT")
      && !remoteNoteIds.has(item.noteId)
    ))
    .map((item) => item.noteId))];
  const deleted: string[] = [];

  for (const noteId of candidates) {
    try {
      const note = await fetchNote(noteId);
      if (note.isTrashed === 1) deleted.push(noteId);
    } catch {
      // GET /notes/:id returns the same 404 for missing resources and ACL denial.
      // Without an explicit tombstone, preserve the local version/conflict.
    }
  }

  return deleted;
}

export function getSyncState(): { state: SyncState; lastError: string | null } {
  return { state, lastError };
}

export function subscribeSyncState(listener: (state: SyncState) => void): () => void {
  stateListeners.add(listener);
  return () => { stateListeners.delete(listener); };
}

export function getSyncSummary(): SyncSummary {
  return buildSummary();
}

export function subscribeSyncSummary(listener: (summary: SyncSummary) => void): () => void {
  if (!queueSubscribed) {
    queueSubscribed = true;
    subscribeOfflineQueue(() => notifySummary());
  }
  summaryListeners.add(listener);
  listener(buildSummary());
  return () => { summaryListeners.delete(listener); };
}

interface QueuedPull {
  account: string;
  workspace: string;
  started: boolean;
  done: Promise<void>;
}

let lastQueuedPull: QueuedPull | null = null;

/**
 * 同一时刻只补拉一次。补拉期间再有请求时合并成随后的一次：它在所有调用之后才发出请求，
 * 因此能看到调用之前的全部改动；启动时的首次加载和实时连接恢复不会再各拉一遍完整列表。
 */
function pullServerSnapshot(): Promise<void> {
  // 手机的列表、目录和标签都来自本机 SQLite，由它自己的同步引擎更新；浏览器缓存在那里没人读，不必整份再抄一遍。
  if (getLocalRepository()) return Promise.resolve();
  const starting = getLocalRepositoryStarting();
  if (starting) return starting.then(pullServerSnapshot, pullServerSnapshot);
  const account = getOfflineQueueStorageKey(), workspace = getCurrentWorkspace();
  const last = lastQueuedPull;
  if (last && !last.started && last.account === account && last.workspace === workspace) return last.done;
  const next: QueuedPull = { account, workspace, started: !last, done: Promise.resolve() };
  const run = () => {
    next.started = true;
    return pullOnce(account, workspace);
  };
  next.done = (last ? last.done.then(run, run) : run()).finally(() => {
    if (lastQueuedPull === next) lastQueuedPull = null;
  });
  lastQueuedPull = next;
  return next.done;
}

/** 本地或服务端已经明确进了回收站的笔记，不再保留它此前的更新冲突。 */
async function discardConflictsOfDeletedNotes(remoteIds: ReadonlySet<string>, workspace: string): Promise<void> {
  // 兼容修复前遗留状态。不能仅根据远端普通列表缺失来判断，避免误删离线新建内容。
  const conflictIds = new Set(getOfflineQueue().filter(isVersionConflict).map((item) => item.noteId));
  const cached = (await Promise.all(Array.from(conflictIds, (id) => getCachedNote(id))))
    .filter((note) => note !== undefined && (note.workspaceId ?? "personal") === workspace);
  discardNoteQueueItems(findLocallyDeletedQueuedNoteIds(cached as CachedNote[], getOfflineQueue()));
  // 历史版本可能在删除成功后仍留下冲突队列。对列表中缺失的冲突做轻量确认：
  // 只能根据明确的回收站状态清理；404 也可能是权限拒绝。
  discardNoteQueueItems(await findServerDeletedQueuedNoteIds(
    remoteIds,
    getOfflineQueue(),
    (noteId) => api.getNoteSlim(noteId),
  ));
}

async function pullOnce(account: string, workspace: string): Promise<void> {
  const requireSameAccount = () => {
    if (account !== getOfflineQueueStorageKey()) throw new ConversionCleanupError("scope_changed");
  };
  requireSameAccount();
  const pull = await beginNoteListPull(workspace);
  try {
    // 有冲突时要知道哪些笔记已不在列表里，必须取完整列表。
    if (getOfflineQueue().some(isVersionConflict)) pull.known = emptyNoteListTags();
    const [notebooksResult, notesResult, tagsResult] = await Promise.allSettled([
      api.pullNotebooks(workspace),
      api.pullNotes(workspace, pull.known),
      api.pullTags(workspace),
    ]);
    // 等待期间换了账号或服务器：这些内容属于上一个账号，不能写进当前账号的缓存。
    requireSameAccount();

    const pullErrors: string[] = [];

    if (notebooksResult.status === "fulfilled") {
      // A scoped/filtered snapshot is not a deletion feed. Keep cached notebooks
      // until the server provides an explicit, verified deletion/tombstone.
      await putNotebooks(notebooksResult.value);
    } else {
      console.warn("[syncEngine] pull notebooks failed:", notebooksResult.reason);
      pullErrors.push(`笔记本：${notebooksResult.reason instanceof Error ? notebooksResult.reason.message : String(notebooksResult.reason)}`);
    }

    if (notesResult.status === "fulfilled") {
      const { items, tags } = notesResult.value;
      if (!pull.known.some(Boolean)) await discardConflictsOfDeletedNotes(new Set(items.map((note) => note.id)), workspace);
      requireSameAccount();
      // A filtered remote list is not an authoritative deletion feed. Never silently
      // erase the only surviving local copy just because its ID is missing here.
      await putNoteListItems(items, pull, tags);
    } else {
      console.warn("[syncEngine] pull notes list failed:", notesResult.reason);
      pullErrors.push(`笔记列表：${notesResult.reason instanceof Error ? notesResult.reason.message : String(notesResult.reason)}`);
    }

    requireSameAccount();
    if (tagsResult.status === "fulfilled") {
      // Missing tags may be filtered or temporarily inaccessible, not deleted.
      await putTags(tagsResult.value);
    } else {
      console.warn("[syncEngine] pull tags failed:", tagsResult.reason);
      pullErrors.push(`标签：${tagsResult.reason instanceof Error ? tagsResult.reason.message : String(tagsResult.reason)}`);
    }

    if (pullErrors.length === 3 && isCurrentlyOffline()) throw new Error(i18n.t("auth.serverUnreachable"));
    if (pullErrors.length > 0) {
      throw new Error(`同步补拉未完整完成（${pullErrors.join("；")}）`);
    }

    requireSameAccount();
    lastSyncAtCache = Date.now();
    await setMeta("lastSyncAt", lastSyncAtCache);
    notifySummary();

    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SYNC_SNAPSHOT_APPLIED_EVENT, {
        detail: { lastSyncAt: lastSyncAtCache, notesPulled: true, notebooksPulled: true, tagsPulled: true },
      }));
    }
  } finally {
    endNoteListPull(pull);
  }
}

// 只合并尚未发出的首次补拉。超时或已开始读取后的 open 仍须重新同步，
// 否则会漏掉读取与订阅之间的修改。
let initialConnection: {
  account: string;
  workspace: string;
  finish: (active: boolean) => void;
} | null = null;

export function resumeBootstrapOnOpen(): boolean {
  const pending = initialConnection;
  if (!pending || pending.account !== getOfflineQueueStorageKey() || pending.workspace !== getCurrentWorkspace()) return false;
  pending.finish(true);
  return true;
}

export async function bootstrap(user: User, { waitForRealtime = false } = {}): Promise<void> {
  initialConnection?.finish(false);
  setCurrentUser(user.id);
  const account = getOfflineQueueStorageKey();
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    setState("ready");
    return;
  }

  setState("bootstrapping");
  try {
    if (waitForRealtime && getQueueLength() === 0) {
      const workspace = getCurrentWorkspace();
      const active = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => finish(true), 250);
        function finish(proceed: boolean) {
          clearTimeout(timer);
          initialConnection = null;
          resolve(proceed);
        }
        initialConnection = { account, workspace, finish };
      });
      if (!active || account !== getOfflineQueueStorageKey()) return;
    }
    // 刚登录或刚打开：之前因为登录过期、断网而等着的修改现在就送。
    await sendUnsentEdits(true).catch((error) => {
      console.warn("[syncEngine] flush offline queue before pull failed:", error);
    });
    await pullServerSnapshot();
    const pending = getQueueLength();
    const versionConflicts = countVersionConflicts(getFailedQueueItems());
    if (pending > versionConflicts) setState("error", describePendingQueue(pending));
    else setState("ready");
  } catch (error) {
    console.warn("[syncEngine] bootstrap failed:", error);
    // 已经换了账号时，状态由新账号的同步负责。
    if (account === getOfflineQueueStorageKey()) setState("error", error instanceof Error ? error.message : String(error));
  }
}

export interface SyncResult {
  ok: boolean;
  pending: number;
  versionConflicts: number;
  lastSyncAt?: number;
  error?: string;
}

/** `retryNow`：用户要求同步或网络刚恢复，正在等待自动重试的修改现在就送。 */
export async function syncNow({ retryNow = false }: { retryNow?: boolean } = {}): Promise<SyncResult> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    const error = "offline";
    setState("error", error);
    return {
      ok: false,
      pending: getQueueLength(),
      versionConflicts: countVersionConflicts(getFailedQueueItems()),
      lastSyncAt: lastSyncAtCache ?? undefined,
      error,
    };
  }

  const account = getOfflineQueueStorageKey();
  setState("bootstrapping");
  try {
    await sendUnsentEdits(retryNow);
    await pullServerSnapshot();

    const pending = getQueueLength();
    const versionConflicts = countVersionConflicts(getFailedQueueItems());
    if (pending > versionConflicts) {
      const error = describePendingQueue(pending);
      setState("error", error);
      return { ok: false, pending, versionConflicts, lastSyncAt: lastSyncAtCache ?? undefined, error };
    }

    setState("ready");
    return { ok: true, pending, versionConflicts, lastSyncAt: lastSyncAtCache ?? undefined };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn("[syncEngine] syncNow failed:", error);
    if (account === getOfflineQueueStorageKey()) setState("error", message);
    return {
      ok: false,
      pending: getQueueLength(),
      versionConflicts: countVersionConflicts(getFailedQueueItems()),
      lastSyncAt: lastSyncAtCache ?? undefined,
      error: message,
    };
  }
}

/** 用户要求把停下来的修改再送一次；不指定时全部重试。 */
export function retryUnsentEdits(itemId?: string): Promise<SyncResult> {
  resetPausedAutoConflicts();
  if (!itemId) retryFailedQueueItems();
  else if (!retryQueueItem(itemId)) updateItem(itemId, { nextAttemptAt: undefined });
  return syncNow({ retryNow: !itemId });
}

export function teardown(): void {
  initialConnection?.finish(false);
  setCurrentUser(null);
  setState("idle");
}

export async function getLastSyncAt(): Promise<number | null> {
  if (!localStoreReady()) return null;
  const value = await getMeta<number>("lastSyncAt");
  lastSyncAtCache = typeof value === "number" ? value : null;
  notifySummary();
  return lastSyncAtCache;
}

export function isCompleteNoteDetail(note: unknown): note is Note {
  const value = note as Partial<Note> | null;
  return !!value &&
    typeof value.id === "string" && value.id.length > 0 &&
    typeof value.userId === "string" && value.userId.length > 0 &&
    typeof value.notebookId === "string" && value.notebookId.length > 0 &&
    typeof value.title === "string" &&
    typeof value.content === "string" &&
    typeof value.contentText === "string" &&
    typeof value.version === "number" && Number.isFinite(value.version) &&
    typeof value.createdAt === "string" && value.createdAt.length > 0 &&
    typeof value.updatedAt === "string" && value.updatedAt.length > 0;
}

export async function cacheNoteContent(note: Note, expectedScope = getOfflineQueueStorageKey()): Promise<void> {
  if (!localStoreReady() || expectedScope !== getOfflineQueueStorageKey()) return;
  if (!isCompleteNoteDetail(note)) {
    console.warn("[syncEngine] refused incomplete note detail cache write", {
      id: (note as any)?.id,
      version: (note as any)?.version,
      userId: (note as any)?.userId,
      notebookId: (note as any)?.notebookId,
      hasContent: typeof (note as any)?.content === "string",
      hasContentText: typeof (note as any)?.contentText === "string",
    });
    return;
  }
  let stableNote: Note;
  try {
    stableNote = stabilizeNoteMutationPayload(note);
  } catch (error) {
    reportTransientNoteImageSource(error, { operation: "cacheNoteContent", noteId: note.id });
    return;
  }
  try {
    assertConversionNote(stableNote);
    if (expectedScope !== getOfflineQueueStorageKey()) return;
    await putNote({ ...stableNote, __detailCached: true });
  } catch (error) {
    console.warn("[syncEngine] cacheNoteContent failed:", error);
  }
}
