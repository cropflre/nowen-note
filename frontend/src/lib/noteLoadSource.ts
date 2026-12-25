import { getOfflineQueueStorageKey } from "./offlineScope";
import { ConversionCleanupError } from "./encryptedNotes/conversionCoordination";
import { assertConversionNote } from "./encryptedNotes/conversionBarrier";
import type { Note } from "@/types";
import { pendingEncryptedNote } from "./encryptedNotes/pendingNote";
import { hasUnsentEdit, isWaitingForCreate, withUnsentEdit } from "./offlineQueue";
import { getUnconfirmedSave, isNoteSaving } from "./noteSaves";
import { missedSave, withSavingEdit } from "./noteSyncSafety";
import { getBaseUrl } from "@/lib/api";
import { rememberServerBody } from "./noteBody";
import { KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT } from "./knowledgeTreePassword";
import { isAndroidNativeRuntime } from "./mobileLocalMode";
import { isUnreachable } from "./offlineRead";
import {
  getNote as getCachedNote,
  isNoteDetailCached,
  putNote,
  type CachedNote,
} from "@/lib/localStore";
import {
  hasPersistentNoteAttachmentReference,
  primeNoteAttachmentAccess,
} from "@/lib/noteAttachmentAccessPriming";
import {
  reportTransientNoteImageSource,
  stabilizeNoteMutationPayload,
} from "@/lib/noteContentPersistence";

export interface CacheFirstNoteLoadOptions {
  noteId: string;
  fetchRemote: () => Promise<Note>;
  onRevalidated?: (remote: Note, cached: CachedNote) => void | Promise<void>;
  /** Authorize before exposing any locally cached text on an online Web session. */
  verifyCachedAccess?: () => Promise<Partial<Note> | void>;
  /**
   * Optional runtime preparation hook. Custom callers may still return a Promise when they truly
   * need a prerequisite before publishing the note. The default attachment preparation is now
   * deliberately fire-and-forget so note text is never held behind media authorization/network IO.
   */
  beforeUseCached?: (cached: CachedNote) => void | Promise<void>;
}

export interface RevalidatedNoteGuardInput {
  current: Note | null | undefined;
  cached: Note;
  remote: Note;
  hasDraft: boolean;
  pendingNoteId: string | null;
}

export function canApplyRevalidatedNote({
  current,
  cached,
  remote,
  hasDraft,
  pendingNoteId,
}: RevalidatedNoteGuardInput): boolean {
  if (!current || hasDraft || pendingNoteId) return false;
  if (current.id !== cached.id || remote.id !== cached.id) return false;
  if (remote.version <= cached.version) return false;

  return current.version === cached.version
    && current.title === cached.title
    && current.content === cached.content
    && current.contentText === cached.contentText
    && current.updatedAt === cached.updatedAt;
}

async function persistDetail(note: Note): Promise<void> {
  try {
    const stableNote = stabilizeNoteMutationPayload(note);
    await putNote({ ...stableNote, __detailCached: true });
  } catch (error) {
    reportTransientNoteImageSource(error, { operation: "persistNoteDetail", noteId: note.id });
  }
}

function prepareNoteRuntime(note: CachedNote): void {
  if (!hasPersistentNoteAttachmentReference(note.content)) return;
  // Media access is a renderer enhancement, not a prerequisite for reading note text. Starting
  // it here keeps the request warm while allowing cache/remote content to become visible at once.
  void primeNoteAttachmentAccess(note.id, getBaseUrl()).catch((error) => {
    console.warn("[noteLoadSource] attachment preparation failed:", error);
  });
}

/** 等服务器核对权限的时限。要早于打开笔记的总时限，否则连不上时只会看到“加载超时”。 */
const ACCESS_CHECK_WAIT_MS = 6_000;
/** 刚刚就没等到回答时，不必每篇都再等那么久。 */
const ACCESS_CHECK_SHORT_WAIT_MS = 1_500;
let serverNotAnswering = false;

/** 服务器明确说这篇看不了：没有权限、目录上了锁或已删除。登录失效不算，重新登录后缓存照样能用。 */
const isRefused = (error: unknown) => [403, 404].includes(Number((error as { status?: unknown } | null)?.status));

/** 断网后也不能再打开这份缓存，直到服务器重新给出这篇笔记。 */
const withdrawCached = (cached: CachedNote) => putNote({ ...cached, __detailCached: false }).catch(() => undefined);

/** 先显示了缓存才收到拒绝：从界面上收起来。 */
async function hideRefusedNote(cached: CachedNote): Promise<void> {
  await withdrawCached(cached);
  window.dispatchEvent(new CustomEvent(KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, { detail: { noteIds: [cached.id] } }));
}

/**
 * 显示缓存前先向服务器核对权限。连不上或迟迟没有回答时和断网一样先看缓存，返回空；
 * 晚到的拒绝再把它收起来。
 */
async function checkCachedAccess(cached: CachedNote, verify: () => Promise<Partial<Note> | void>): Promise<Partial<Note> | null> {
  let shown = false;
  const answer = verify().then((verified) => {
    serverNotAnswering = false;
    return verified || null;
  }, async (error) => {
    serverNotAnswering = isUnreachable(error);
    if (serverNotAnswering) return null;
    if (isRefused(error)) await (shown ? hideRefusedNote(cached) : withdrawCached(cached));
    throw error;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      shown = true;
      serverNotAnswering = true;
      resolve(null);
    }, serverNotAnswering ? ACCESS_CHECK_SHORT_WAIT_MS : ACCESS_CHECK_WAIT_MS);
  });
  try {
    return await Promise.race([answer, waited]);
  } finally {
    clearTimeout(timer);
  }
}

export async function loadNoteCacheFirst({
  noteId,
  fetchRemote,
  onRevalidated,
  verifyCachedAccess,
  beforeUseCached = prepareNoteRuntime,
}: CacheFirstNoteLoadOptions): Promise<Note> {
  const scope = getOfflineQueueStorageKey();
  const assertCurrent = (note: Note) => {
    if (scope !== getOfflineQueueStorageKey()) throw new ConversionCleanupError("scope_changed");
    assertConversionNote(note);
  };
  // Native 的 fetchRemote 已接入本机 SQLite，登录态还会校验目录密码。
  // 仅此设备模式断网时也不能先挂载旧的 WebView 缓存，否则编辑器可能把它回写到本机。
  const nativeRead = isAndroidNativeRuntime();
  // 合上了没送到的修改的内容不是服务器的版本，不能写回缓存；服务器的原文在读取时已经存过。
  const saving = getUnconfirmedSave(noteId);
  const hadUnsentEdit = !!saving || hasUnsentEdit(noteId);
  const persistRemote = async (note: Note) => {
    if (!hadUnsentEdit && !hasUnsentEdit(noteId) && !isNoteSaving(noteId)) await persistDetail(note);
  };
  const pending = nativeRead ? null : pendingEncryptedNote(noteId);
  if (pending) return pending;
  const cached = nativeRead ? null : await getCachedNote(noteId);
  if (cached && isNoteDetailCached(cached)) {
    // A folder may have been locked or its password changed since IDB cached
    // this plaintext. Validate the server ACL first, not asynchronously after
    // rendering it. A 404/403 must never fall back to stale protected content;
    // a server that cannot be reached is treated like being offline.
    let cacheStale = false;
    // 新建还没送到的笔记，服务器上没有可以核对的权限。
    if (verifyCachedAccess && !isWaitingForCreate(noteId) && (typeof navigator === "undefined" || navigator.onLine)) {
      const verified = await checkCachedAccess(cached, verifyCachedAccess);
      assertCurrent(cached);
      if (verified) {
        const remoteVersionNewer = typeof verified.version === "number" && verified.version > cached.version;
        const remoteColorChanged = verified.colorMark !== undefined
          && (verified.colorMark ?? null) !== (cached.colorMark ?? null);
        if (remoteVersionNewer || remoteColorChanged) {
          cacheStale = true;
        }
      }
    }
    if (!cacheStale && !missedSave(saving, cached)) {
      // Start freshness revalidation immediately. Runtime/media preparation is best-effort by default;
      // custom callers can still explicitly provide a blocking prerequisite through beforeUseCached.
      void fetchRemote()
        .then(async (remote) => {
          assertCurrent(remote);
          await persistRemote(remote);
          try {
            await beforeUseCached(remote);
          } catch (error) {
            console.warn("[noteLoadSource] revalidated-note preparation failed:", error);
          }
          assertCurrent(remote);
          await onRevalidated?.(remote, cached);
        })
        .catch(async (error) => {
          console.warn("[noteLoadSource] background revalidation failed:", error);
          if (isRefused(error)) await hideRefusedNote(cached);
        });

      try {
        await beforeUseCached(cached);
      } catch (error) {
        // Cached notes must remain available offline. The background revalidation above may still
        // recover the runtime prerequisite when connectivity returns.
        console.warn("[noteLoadSource] cached-note preparation failed:", error);
      }
      assertCurrent(cached);
      // 缓存里只存服务器的版本；编辑器从这一份改起，保存时才判断得出别处有没有改过正文。
      if (!isWaitingForCreate(noteId)) rememberServerBody(cached);
      return withSavingEdit(withUnsentEdit(cached));
    }
  }

  const remote = await fetchRemote();
  assertCurrent(remote);
  await persistRemote(remote);
  try {
    // The default preparation starts signed-URL priming but resolves synchronously. This keeps
    // first-load text responsive while image/video NodeViews subscribe to the access bridge and
    // upgrade themselves as soon as the signed URL map arrives.
    await beforeUseCached(remote);
  } catch (error) {
    console.warn("[noteLoadSource] remote-note preparation failed:", error);
  }
  assertCurrent(remote);
  return remote;
}
