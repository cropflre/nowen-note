import { assertConversionAttachments, convertedNoteVersion, assertConversionNote, isConversionNoteSafe, withConversionWriteLease } from "./encryptedNotes/conversionBarrier";
import { sameConversionContent } from "./encryptedNotes/noteDocument";
import { openDB, type IDBPDatabase, type IDBPObjectStore, type DBSchema, type StoreNames } from "idb";
import type { Note, NoteListItem, Notebook, Tag } from "@/types";
import { emptyNoteListTags, noteListBucket, type NoteListTags } from "./noteListBuckets";

/** Extra IndexedDB-only metadata. It is never sent to the server. */
export type CachedNote = Note & {
  __detailCached?: boolean;
};

export interface OfflineAttachmentRecord {
  id: string;
  noteId: string;
  filename: string;
  mimeType: string;
  size: number;
  createdAt: string;
  blob: Blob;
  cachedAt: number;
}

export interface OfflineAttachmentJob {
  id: string;
  noteId: string;
  filename: string;
  mimeType: string;
  size: number;
  createdAt: string;
  queuedAt: number;
  retryCount: number;
  lastAttemptAt?: number;
  lastError?: string;
}

export interface OfflineStorageStats {
  cachedNotes: number;
  placeholderNotes: number;
  noteBytes: number;
  attachmentCount: number;
  attachmentBytes: number;
  totalBytes: number;
}

export interface OfflineScopeReconcileOptions {
  noteIds?: ReadonlySet<string>;
  notebookIds?: ReadonlySet<string>;
  tagIds?: ReadonlySet<string>;
  deleteNoteIds?: ReadonlySet<string>;
  preserveNoteIds?: ReadonlySet<string>;
}

interface NowenCacheSchema extends DBSchema {
  notebooks: {
    key: string;
    value: Notebook;
    indexes: {
      "by-parent": string;
      "by-updated": string;
    };
  };
  notes: {
    key: string;
    value: CachedNote;
    indexes: {
      "by-notebook": string;
      "by-updated": string;
      "by-trashed": number;
      "page-updatedAt": IDBValidKey[];
      "page-createdAt": IDBValidKey[];
      "pinned-updatedAt": IDBValidKey[];
      "pinned-createdAt": IDBValidKey[];
    };
  };
  tags: {
    key: string;
    value: Tag;
  };
  offlineAttachments: {
    key: string;
    value: OfflineAttachmentRecord;
    indexes: {
      "by-note": string;
      "by-cached": number;
    };
  };
  offlineAttachmentJobs: {
    key: string;
    value: OfflineAttachmentJob;
    indexes: {
      "by-note": string;
      "by-queued": number;
    };
  };
  meta: {
    key: string;
    value: {
      key: string;
      value: unknown;
      updatedAt: number;
    };
  };
}

const DB_NAME_PREFIX = "nowen-cache-v2-";
const DB_VERSION = 3;

let currentUserId: string | null = null;
let currentCacheIdentity: string | null = null;
let dbPromise: Promise<IDBPDatabase<NowenCacheSchema>> | null = null;

function normalizeDbPart(value: string): string {
  return (value || "unknown").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, "").toLowerCase();
}

function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return false;
  }
}

function getServerScope(): string {
  let server = "";
  try { server = localStorage.getItem("nowen-server-url") || ""; } catch { /* ignore */ }
  const origin = typeof window !== "undefined" && window.location.origin.startsWith("http")
    ? window.location.origin
    : "";
  const isDesktop = typeof window !== "undefined" && !!(window as any).nowenDesktop?.isDesktop;

  if (isDesktop && ((server && isLoopbackUrl(server)) || (!server && origin && isLoopbackUrl(origin)))) {
    return "local-desktop";
  }
  if (server) return normalizeUrl(server);
  if (origin) return normalizeUrl(origin);
  return "same-origin";
}

function getCacheIdentity(userId: string): string {
  return `${normalizeDbPart(getServerScope())}-${normalizeDbPart(userId)}`;
}

function getDbName(cacheIdentity: string): string {
  return `${DB_NAME_PREFIX}${cacheIdentity}`;
}

export function setCurrentUser(userId: string | null): void {
  const nextIdentity = userId ? getCacheIdentity(userId) : null;
  if (currentUserId === userId && currentCacheIdentity === nextIdentity) return;
  if (dbPromise) {
    dbPromise.then((db) => {
      try { db.close(); } catch { /* ignore */ }
    }).catch(() => { /* ignore */ });
    dbPromise = null;
  }
  currentUserId = userId;
  currentCacheIdentity = nextIdentity;
}

function getDb(): Promise<IDBPDatabase<NowenCacheSchema>> | null {
  if (!currentCacheIdentity) return null;
  if (!dbPromise) {
    dbPromise = openDB<NowenCacheSchema>(getDbName(currentCacheIdentity), DB_VERSION, {
      upgrade(db, oldVersion, _version, transaction) {
        if (!db.objectStoreNames.contains("notebooks")) {
          const store = db.createObjectStore("notebooks", { keyPath: "id" });
          store.createIndex("by-parent", "parentId");
          store.createIndex("by-updated", "updatedAt");
        }
        if (!db.objectStoreNames.contains("notes")) {
          const store = db.createObjectStore("notes", { keyPath: "id" });
          store.createIndex("by-notebook", "notebookId");
          store.createIndex("by-updated", "updatedAt");
          store.createIndex("by-trashed", "isTrashed");
        }
        if (oldVersion < 3) {
          const notes = transaction.objectStore("notes");
          for (const field of ["updatedAt", "createdAt"] as const) {
            notes.createIndex(`page-${field}`, ["isTrashed", field, "id"]);
            notes.createIndex(`pinned-${field}`, ["isTrashed", "isPinned", field, "id"]);
          }
        }
        if (!db.objectStoreNames.contains("tags")) {
          db.createObjectStore("tags", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("offlineAttachments")) {
          const store = db.createObjectStore("offlineAttachments", { keyPath: "id" });
          store.createIndex("by-note", "noteId");
          store.createIndex("by-cached", "cachedAt");
        }
        if (!db.objectStoreNames.contains("offlineAttachmentJobs")) {
          const store = db.createObjectStore("offlineAttachmentJobs", { keyPath: "id" });
          store.createIndex("by-note", "noteId");
          store.createIndex("by-queued", "queuedAt");
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
      },
      blocked() {
        console.warn("[localStore] db blocked by another tab/version");
      },
      blocking(_current, _next, event) {
        (event.target as IDBDatabase).close();
        dbPromise = null;
      },
    }).catch((error) => {
      console.warn("[localStore] openDB failed:", error);
      throw error;
    });
  }
  return dbPromise;
}

async function safe<T>(operation: () => Promise<T>, fallback: T, label: string): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    console.warn(`[localStore] ${label} failed:`, error);
    return fallback;
  }
}

export function isNoteDetailCached(note: Partial<CachedNote> | null | undefined): boolean {
  if (!note) return false;
  if (note.__detailCached === true) return true;
  if (note.__detailCached === false) return false;
  // Compatibility for caches written before the marker existed. A non-empty legacy body
  // could only have come from a detail response; an empty body remains ambiguous and is
  // treated as a list placeholder until it is fetched again.
  return typeof note.content === "string" && note.content.length > 0;
}

export async function putNotebooks(notebooks: Notebook[]): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(async () => {
    const db = await connection;
    const transaction = db.transaction("notebooks", "readwrite");
    await Promise.all(notebooks.map((notebook) => transaction.store.put(notebook)));
    await transaction.done;
  }, undefined, "putNotebooks");
}

export async function getAllNotebooks(): Promise<Notebook[]> {
  const connection = getDb();
  if (!connection) return [];
  return safe(async () => (await connection).getAll("notebooks"), [], "getAllNotebooks");
}

export async function deleteNotebook(id: string): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(async () => { await (await connection).delete("notebooks", id); }, undefined, "deleteNotebook");
}

/**
 * Upsert a note while preserving an explicit placeholder/detail marker.
 * Full server-detail callers must pass `__detailCached: true`; metadata-only rewrites from
 * an existing cache object retain `false` and cannot manufacture an empty detail.
 */
export async function putNote(note: CachedNote): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  const detailCached = note.__detailCached === true
    ? true
    : note.__detailCached === false
      ? false
      : typeof note.content === "string" && note.content.length > 0;
  await safe(() => withConversionWriteLease(async (assertScope, scope) => {
    const db = await connection;
    assertScope();
    assertConversionNote(note, scope);
    await writeNote(db, { ...note, __detailCached: detailCached });
  }), undefined, "putNote");
}

/** 一批合并多少条。整份列表放进一个事务时，打开笔记的读取要等几千条全部写完。 */
const LIST_MERGE_BATCH = 200;
/** 数字是缓存里列表字段的写法版本：改变合并规则时要加一，让所有分组重新取一次。 */
const LIST_TAGS_PREFIX = "note-list-tags:1:";
/** 只存在于正文接口或只在本机使用的字段，不参与“缓存与列表是否一致”的判断。 */
const DETAIL_ONLY_FIELDS = new Set(["content", "contentText", "__detailCached", "trashedAt", "blockAuthority", "tags", "permission"]);
/** 正文接口不返回、只有列表才有的字段。 */
const LIST_ONLY_FIELDS = ["treeParentId", "creatorName"] as const;

type MetaStore = IDBPObjectStore<NowenCacheSchema, ArrayLike<StoreNames<NowenCacheSchema>>, "meta", "readwrite">;
type NoteFields = Record<string, unknown>;

/** 一次列表刷新，从发出请求算到写完。 */
export interface NoteListPull {
  workspace: string;
  /** 缓存已有的分组标记，随请求发给服务端。 */
  known: NoteListTags;
  /** 期间本机写过或删过的笔记，比列表新，不能被盖回去。 */
  written: Set<string>;
  /** 合并中的组先记成这个占位；其他写入（包括别的标签页）会把它作废，合并完就不会误记成一致。 */
  merging: string;
}

const listPulls = new Set<NoteListPull>();

function noteWrittenDuringPull(id: string): void {
  for (const pull of listPulls) pull.written.add(id);
}

const sameValue = (left: unknown, right: unknown): boolean => left === right
  || (typeof left === "object" && typeof right === "object" && JSON.stringify(left) === JSON.stringify(right));

/** source 里的列表字段在 target 中是否都一样；allowMissing 时 target 没有的字段不算不同。 */
function sameListFields(source: object, target: object, allowMissing: boolean): boolean {
  const other = target as NoteFields;
  return Object.entries(source).every(([key, value]) => DETAIL_ONLY_FIELDS.has(key)
    || (key in other ? sameValue(value, other[key]) : allowMissing));
}

/** 缓存与某一组列表不再一致时作废它的标记，下次刷新会重新取这一组。 */
async function forgetListTags(meta: MetaStore, ids: Iterable<string>): Promise<void> {
  const buckets = new Set(Array.from(ids, noteListBucket));
  if (buckets.size === 0) return;
  const rows = await meta.getAll(IDBKeyRange.bound(LIST_TAGS_PREFIX, `${LIST_TAGS_PREFIX}\uffff`));
  for (const row of rows) {
    const tags = [...row.value as NoteListTags];
    for (const bucket of buckets) tags[bucket] = "";
    await meta.put({ ...row, value: tags });
  }
}

async function writeNote(db: IDBPDatabase<NowenCacheSchema>, note: CachedNote): Promise<void> {
  const transaction = db.transaction(["notes", "meta"], "readwrite");
  const notes = transaction.objectStore("notes");
  const existing = await notes.get(note.id);
  const next = { ...note };
  if (existing && existing.notebookId === note.notebookId) {
    const from = existing as unknown as NoteFields, to = next as unknown as NoteFields;
    for (const field of LIST_ONLY_FIELDS) if (to[field] === undefined && field in from) to[field] = from[field];
  }
  if (!existing || !sameListFields(existing, next, false)) {
    noteWrittenDuringPull(note.id);
    if (existing) await forgetListTags(transaction.objectStore("meta"), [note.id]);
  }
  await notes.put(next);
  await transaction.done;
}

async function removeNotes(db: IDBPDatabase<NowenCacheSchema>, ids: readonly string[]): Promise<void> {
  const transaction = db.transaction(["notes", "meta"], "readwrite");
  ids.forEach(noteWrittenDuringPull);
  await Promise.all(ids.map((id) => transaction.objectStore("notes").delete(id)));
  await forgetListTags(transaction.objectStore("meta"), ids);
  await transaction.done;
}

/** 列表项里没有的字段沿用缓存；内容没变时返回 null，不必重写。 */
function mergeListItem(existing: CachedNote | undefined, item: NoteListItem): CachedNote | null {
  const keepDetail = !!existing && existing.version === item.version
    && isConversionNoteSafe(existing) && isNoteDetailCached(existing);
  const next = (keepDetail
    ? { ...existing, ...item, content: existing.content, contentText: existing.contentText, __detailCached: true }
    : {
        ...item,
        content: "",
        contentText: item.contentText ?? "",
        trashedAt: existing?.trashedAt ?? null,
        sortOrder: existing?.sortOrder ?? 0,
        __detailCached: false,
      }) as CachedNote;
  if (!existing) return next;
  const before = existing as unknown as NoteFields, after = next as unknown as NoteFields, keys = Object.keys(after);
  return keys.length === Object.keys(before).length && keys.every((key) => key in before && sameValue(after[key], before[key]))
    ? null
    : next;
}

/** 在发出列表请求之前调用；结束后必须调用 endNoteListPull。 */
export async function beginNoteListPull(workspace: string): Promise<NoteListPull> {
  const pull: NoteListPull = {
    workspace, known: emptyNoteListTags(), written: new Set(), merging: `~${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`,
  };
  listPulls.add(pull);
  const known = await getMeta<NoteListTags>(LIST_TAGS_PREFIX + workspace);
  // 上次合并中断留下的占位不是真正的标记。
  if (Array.isArray(known) && known.length === pull.known.length) pull.known = known.map((tag) => tag.startsWith("~") ? "" : tag);
  return pull;
}

export function endNoteListPull(pull: NoteListPull): void {
  listPulls.delete(pull);
}

/**
 * Merge lightweight list metadata without manufacturing a valid empty detail.
 *
 * received 是服务端这次给出的全部分组标记，items 只含标记有变化的组。标记与最后一批数据在同一个事务里落盘，
 * 因此“没变”永远意味着缓存里的列表字段与服务端一致；中途中断、跳过了某条或又有本机写入时，对应的组下次重新取。
 */
export async function putNoteListItems(
  items: NoteListItem[],
  pull: NoteListPull | null = null,
  received: NoteListTags | null = null,
): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(() => withConversionWriteLease(async (assertScope) => {
    const db = await connection;
    const incomplete = new Set<number>();
    let start = 0;
    do {
      assertScope();
      const batch = items.slice(start, start + LIST_MERGE_BATCH);
      const transaction = db.transaction(["notes", "meta"], "readwrite");
      const notes = transaction.objectStore("notes"), meta = transaction.objectStore("meta");
      if (start === 0) {
        await forgetListTags(meta, items.map((item) => item.id));
        if (pull) await updateListTags(meta, pull.workspace, received, (tag, index) => tag === pull.known[index] ? undefined : pull.merging);
      }
      const cached = await Promise.all(batch.map((item) => notes.get(item.id)));
      assertScope();
      batch.forEach((item, index) => {
        const existing = cached[index];
        const newer = pull?.written.has(item.id) && !(existing && sameListFields(item, existing, true));
        if (newer || !isConversionNoteSafe(item)) {
          incomplete.add(noteListBucket(item.id));
          return;
        }
        pull?.written.delete(item.id);
        const next = mergeListItem(existing, item);
        if (next) void notes.put(next).catch(() => { /* transaction.done 会抛出同一个错误 */ });
      });
      start += LIST_MERGE_BATCH;
      if (pull && start >= items.length) {
        await updateListTags(meta, pull.workspace, received, (tag, index, stored) => incomplete.has(index) ? ""
          : stored === pull.merging ? tag : undefined);
      }
      await transaction.done;
    } while (start < items.length);
  }), undefined, "putNoteListItems");
}

/** 逐组更新标记，choose 返回 undefined 表示保持库里现有的。旧服务端不给标记，清掉以前的记录。 */
async function updateListTags(
  meta: MetaStore,
  workspace: string,
  received: NoteListTags | null,
  choose: (tag: string, index: number, stored: string) => string | undefined,
): Promise<void> {
  const key = LIST_TAGS_PREFIX + workspace;
  if (!received) {
    await meta.delete(key);
    return;
  }
  const stored = (await meta.get(key))?.value as NoteListTags | undefined;
  await meta.put({
    key,
    value: received.map((tag, index) => choose(tag, index, stored?.[index] ?? "") ?? stored?.[index] ?? ""),
    updatedAt: Date.now(),
  });
}

/** Audit only an already initialized cache. Never create a database or mask read errors. */
export async function inspectCachedNotePresence(id: string, userId: string): Promise<boolean | null> {
  const pending = dbPromise;
  if (!pending || !currentCacheIdentity || currentUserId !== userId) return null;
  const connection = await pending;
  const present = (await connection.getKey("notes", id)) !== undefined;
  return pending === dbPromise ? present : null;
}

/** Read-only conversion check: an unconfirmed cached detail must never be discarded. */
export async function inspectCachedNoteSource(note: Note): Promise<boolean | null> {
  const pending = dbPromise; const identity = currentCacheIdentity;
  if (!pending || !identity || currentUserId !== note.userId) return null;
  const cached = await (await pending).get("notes", note.id);
  if (pending !== dbPromise || identity !== currentCacheIdentity || currentUserId !== note.userId) return null;
  if (!cached) return true;
  if (cached.version > note.version) return false;
  if (cached.__detailCached === false && !cached.content) return true;
  return sameConversionContent(cached.content, note.content, note.contentFormat) && cached.contentFormat === note.contentFormat && cached.title === note.title;
}

/** Strict conversion cleanup, limited to the already initialized account cache. */
export async function clearCachedNoteForEncryptionConversion(id: string, userId: string, assertScope: () => void): Promise<void> {
  const pending = dbPromise;
  const identity = currentCacheIdentity;
  const check = () => {
    assertScope();
    if (!pending || pending !== dbPromise || !identity || identity !== currentCacheIdentity || currentUserId !== userId) {
      throw new Error("CACHE_SCOPE_UNAVAILABLE");
    }
  };
  check();
  const db = await pending!;
  check();
  const stores = ["notes", "offlineAttachments", "offlineAttachmentJobs"] as const;
  const transaction = db.transaction([...stores, "meta"], "readwrite");
  try {
    for (const name of ["offlineAttachments", "offlineAttachmentJobs"] as const) {
      const store = transaction.objectStore(name);
      for (const key of await store.index("by-note").getAllKeys(id)) {
        check();
        await store.delete(key);
      }
    }
    check();
    noteWrittenDuringPull(id);
    await transaction.objectStore("notes").delete(id);
    await forgetListTags(transaction.objectStore("meta"), [id]);
    check();
    await transaction.done;
  } catch (error) {
    try { transaction.abort(); } catch { /* already settled */ }
    await transaction.done.catch(() => {});
    throw error;
  }
  check();
  const verify = db.transaction(stores, "readonly");
  const remaining = await Promise.all([
    verify.objectStore("notes").getKey(id),
    verify.objectStore("offlineAttachments").index("by-note").count(id),
    verify.objectStore("offlineAttachmentJobs").index("by-note").count(id),
  ]);
  await verify.done;
  check();
  if (remaining[0] !== undefined || remaining[1] || remaining[2]) throw new Error("CACHE_CLEANUP_FAILED");
}

export async function getNote(id: string): Promise<CachedNote | undefined> {
  const connection = getDb();
  if (!connection) return undefined;
  return safe(async () => {
    const note = await (await connection).get("notes", id);
    return note && isConversionNoteSafe(note) ? note : undefined;
  }, undefined, "getNote");
}

export async function getAllNotes(): Promise<CachedNote[]> {
  const connection = getDb();
  if (!connection) return [];
  return safe(async () => (await (await connection).getAll("notes")).filter(isConversionNoteSafe), [], "getAllNotes");
}

export interface CachedPageQuery {
  workspace: string;
  sortBy: string;
  sortOrder: string;
  pinnedFirst: boolean;
  size: number;
}

export const LOCAL_PAGE_PREFIX = "idb:";

// 在同一只读事务里读取置顶组和普通组。时间相同的行用 ID 断开，不依赖上一条仍在库中。
export async function getCachedNotePage(query: CachedPageQuery, cursor?: string) {
  const connection = getDb();
  if (!connection) throw new Error("Offline cache unavailable");
  const field = query.sortBy === "createdAt" ? "createdAt" : "updatedAt";
  const asc = query.sortOrder === "asc";
  const scope = JSON.stringify([currentCacheIdentity, query.workspace, field, asc, query.pinnedFirst]);
  const after = cursor ? JSON.parse(cursor.slice(LOCAL_PAGE_PREFIX.length)) : null;
  if (cursor && after?.scope !== scope) throw new Error("Offline list scope changed");
  const tx = (await connection).transaction("notes");
  const index = tx.store.index(query.pinnedFirst ? `pinned-${field}` : `page-${field}`);
  const items: NoteListItem[] = [];
  let lastKey: IDBValidKey[] | undefined;
  for (const pin of query.pinnedFirst ? [1, 0] : [null]) {
    if (pin === 1 && after?.key[1] === 0) continue;
    const prefix = pin === null ? [0] : [0, pin];
    const resume = after && (pin === null || after.key[1] === pin);
    const range = IDBKeyRange.bound(
      resume && asc ? after.key : prefix,
      resume && !asc ? after.key : [...prefix, []],
      !!resume && asc, !!resume && !asc,
    );
    let row = await index.openCursor(range, asc ? "next" : "prev");
    while (row) {
      const note = row.value;
      if ((note.workspaceId || "personal") === query.workspace && isConversionNoteSafe(note)) {
        if (items.length === query.size) {
          return { items, nextCursor: LOCAL_PAGE_PREFIX + JSON.stringify({ scope, key: lastKey }) };
        }
        const item: NoteListItem & { content?: string; __detailCached?: boolean } = {
          ...note,
          contentText: (note.contentText ?? "").slice(0, 2000),
        };
        delete item.content;
        delete item.__detailCached;
        items.push(item);
        lastKey = row.key;
      }
      row = await row.continue();
    }
  }
  return { items, nextCursor: null };
}

export async function getNotesByNotebook(notebookId: string): Promise<CachedNote[]> {
  const connection = getDb();
  if (!connection) return [];
  return safe(
    async () => (await (await connection).getAllFromIndex("notes", "by-notebook", notebookId)).filter(isConversionNoteSafe),
    [],
    "getNotesByNotebook",
  );
}

export async function deleteNote(id: string): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(async () => {
    await removeNotes(await connection, [id]);
    console.log("[localStore] deleteNote", id);
  }, undefined, "deleteNote");
}

/** 在一个 IndexedDB 事务中批量移除笔记，供清空回收站的实时事件使用。 */
export async function deleteNotes(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const connection = getDb();
  if (!connection) return;
  await safe(async () => removeNotes(await connection, ids), undefined, "deleteNotes");
}

export async function putTags(tags: Tag[]): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(async () => {
    const db = await connection;
    const transaction = db.transaction("tags", "readwrite");
    await Promise.all(tags.map((tag) => transaction.store.put(tag)));
    await transaction.done;
  }, undefined, "putTags");
}

export async function getAllTags(): Promise<Tag[]> {
  const connection = getDb();
  if (!connection) return [];
  return safe(async () => (await connection).getAll("tags"), [], "getAllTags");
}

export async function deleteTag(id: string): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(async () => { await (await connection).delete("tags", id); }, undefined, "deleteTag");
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(async () => {
    await (await connection).put("meta", { key, value, updatedAt: Date.now() });
  }, undefined, "setMeta");
}

export async function getMeta<T = unknown>(key: string): Promise<T | undefined> {
  const connection = getDb();
  if (!connection) return undefined;
  return safe(async () => {
    const row = await (await connection).get("meta", key);
    return row?.value as T | undefined;
  }, undefined, "getMeta");
}

export async function clearAll(): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(async () => {
    const db = await connection;
    const attachmentIds = (await db.getAllKeys("offlineAttachments")).map(String);
    const transaction = db.transaction(["notebooks", "notes", "tags", "offlineAttachments", "offlineAttachmentJobs", "meta"], "readwrite");
    await Promise.all([
      transaction.objectStore("notebooks").clear(),
      transaction.objectStore("notes").clear(),
      transaction.objectStore("tags").clear(),
      transaction.objectStore("offlineAttachments").clear(),
      transaction.objectStore("offlineAttachmentJobs").clear(),
      transaction.objectStore("meta").clear(),
    ]);
    dispatchOfflineAttachmentRemoval(attachmentIds);
    await transaction.done;
  }, undefined, "clearAll");
}



/** Offline snapshot writes are strict: quota or transaction failures must stop cursor advancement. */
export async function putCompleteOfflineNote(note: CachedNote): Promise<void> {
  const connection = getDb();
  if (!connection) throw new Error("离线数据库尚未初始化");
  const detailCached = note.__detailCached === true
    || (note.__detailCached !== false && typeof note.content === "string");
  await withConversionWriteLease(async (assertScope, scope) => {
    const db = await connection;
    assertScope();
    assertConversionNote(note, scope);
    await writeNote(db, { ...note, __detailCached: detailCached });
  });
}

export async function putCompleteOfflineNotebooks(notebooks: Notebook[]): Promise<void> {
  const connection = getDb();
  if (!connection) throw new Error("离线数据库尚未初始化");
  const db = await connection;
  const transaction = db.transaction("notebooks", "readwrite");
  for (const notebook of notebooks) await transaction.store.put(notebook);
  await transaction.done;
}

export async function putCompleteOfflineTags(tags: Tag[]): Promise<void> {
  const connection = getDb();
  if (!connection) throw new Error("离线数据库尚未初始化");
  const db = await connection;
  const transaction = db.transaction("tags", "readwrite");
  for (const tag of tags) await transaction.store.put(tag);
  await transaction.done;
}

function dispatchOfflineAttachmentRemoval(ids: readonly string[]): void {
  if (ids.length === 0 || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("nowen:offline-attachments-removed", {
    detail: { ids: [...ids] },
  }));
}

export async function putOfflineAttachment(record: OfflineAttachmentRecord): Promise<void> {
  const connection = getDb();
  if (!connection) throw new Error("离线数据库尚未初始化");
  await withConversionWriteLease(async (assertScope, scope) => {
    const db = await connection;
    assertScope();
    assertConversionAttachments(record.noteId, scope);
    await db.put("offlineAttachments", record);
  });
}


export async function putOfflineAttachmentJob(job: OfflineAttachmentJob): Promise<void> {
  const connection = getDb();
  if (!connection) throw new Error("离线数据库尚未初始化");
  await withConversionWriteLease(async (assertScope, scope) => {
    const db = await connection;
    assertScope();
    assertConversionAttachments(job.noteId, scope);
    await db.put("offlineAttachmentJobs", job);
  });
}

export async function getAllOfflineAttachmentJobs(): Promise<OfflineAttachmentJob[]> {
  const connection = getDb();
  if (!connection) return [];
  return safe(
    async () => (await (await connection).getAllFromIndex("offlineAttachmentJobs", "by-queued")).filter((job) => convertedNoteVersion(job.noteId) === null),
    [],
    "getAllOfflineAttachmentJobs",
  );
}

export async function deleteOfflineAttachmentJob(id: string): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await (await connection).delete("offlineAttachmentJobs", id);
}

export async function deleteOfflineAttachmentJobsByNote(noteId: string): Promise<string[]> {
  const connection = getDb();
  if (!connection) return [];
  const db = await connection;
  const jobs = await db.getAllFromIndex("offlineAttachmentJobs", "by-note", noteId);
  if (jobs.length === 0) return [];
  const transaction = db.transaction("offlineAttachmentJobs", "readwrite");
  for (const job of jobs) await transaction.store.delete(job.id);
  await transaction.done;
  return jobs.map((job) => job.id);
}

export async function reconcileOfflineAttachmentJobs(
  noteId: string,
  keepIds: ReadonlySet<string>,
): Promise<string[]> {
  const connection = getDb();
  if (!connection) return [];
  const db = await connection;
  const jobs = await db.getAllFromIndex("offlineAttachmentJobs", "by-note", noteId);
  const removed = jobs.filter((job) => !keepIds.has(job.id));
  if (removed.length === 0) return [];
  const transaction = db.transaction("offlineAttachmentJobs", "readwrite");
  for (const job of removed) await transaction.store.delete(job.id);
  await transaction.done;
  return removed.map((job) => job.id);
}

export async function getOfflineAttachment(id: string): Promise<OfflineAttachmentRecord | undefined> {
  const connection = getDb();
  if (!connection) return undefined;
  return safe(async () => {
    const record = await (await connection).get("offlineAttachments", id);
    return record && convertedNoteVersion(record.noteId) === null ? record : undefined;
  }, undefined, "getOfflineAttachment");
}

export async function getOfflineAttachmentsByNote(noteId: string): Promise<OfflineAttachmentRecord[]> {
  const connection = getDb();
  if (!connection) return [];
  return safe(
    async () => {
      const records = await (await connection).getAllFromIndex("offlineAttachments", "by-note", noteId);
      return convertedNoteVersion(noteId) === null ? records : [];
    },
    [],
    "getOfflineAttachmentsByNote",
  );
}

export async function markOfflineAttachmentsAccessed(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const connection = getDb();
  if (!connection) return;
  await safe(async () => {
    const db = await connection;
    const transaction = db.transaction("offlineAttachments", "readwrite");
    const now = Date.now();
    for (const id of ids) {
      const row = await transaction.store.get(id);
      if (row) await transaction.store.put({ ...row, cachedAt: now });
    }
    await transaction.done;
  }, undefined, "markOfflineAttachmentsAccessed");
}

export async function deleteOfflineAttachment(id: string): Promise<void> {
  const connection = getDb();
  if (!connection) return;
  await safe(async () => {
    await (await connection).delete("offlineAttachments", id);
    dispatchOfflineAttachmentRemoval([id]);
  }, undefined, "deleteOfflineAttachment");
}

export async function deleteOfflineAttachmentsByNote(noteId: string): Promise<string[]> {
  const records = await getOfflineAttachmentsByNote(noteId);
  if (records.length === 0) return [];
  const connection = getDb();
  if (!connection) return [];
  const ids = records.map((record) => record.id);
  await safe(async () => {
    const db = await connection;
    const transaction = db.transaction("offlineAttachments", "readwrite");
    await Promise.all(ids.map((id) => transaction.store.delete(id)));
    await transaction.done;
  }, undefined, "deleteOfflineAttachmentsByNote");
  dispatchOfflineAttachmentRemoval(ids);
  return ids;
}

export async function reconcileOfflineAttachments(
  noteId: string,
  keepIds: ReadonlySet<string>,
): Promise<string[]> {
  const current = await getOfflineAttachmentsByNote(noteId);
  const removed = current.filter((record) => !keepIds.has(record.id)).map((record) => record.id);
  if (removed.length === 0) return [];
  const connection = getDb();
  if (!connection) return [];
  await safe(async () => {
    const db = await connection;
    const transaction = db.transaction("offlineAttachments", "readwrite");
    await Promise.all(removed.map((id) => transaction.store.delete(id)));
    await transaction.done;
  }, undefined, "reconcileOfflineAttachments");
  dispatchOfflineAttachmentRemoval(removed);
  return removed;
}

export async function evictOfflineAttachmentsToFit(
  bytesToFree: number,
  preserveIds: ReadonlySet<string> = new Set(),
): Promise<{ freedBytes: number; evictedIds: string[] }> {
  if (bytesToFree <= 0) return { freedBytes: 0, evictedIds: [] };
  const connection = getDb();
  if (!connection) return { freedBytes: 0, evictedIds: [] };
  return safe(async () => {
    const db = await connection;
    const rows = await db.getAllFromIndex("offlineAttachments", "by-cached");
    let freedBytes = 0;
    const evictedIds: string[] = [];
    const transaction = db.transaction("offlineAttachments", "readwrite");
    for (const row of rows) {
      if (freedBytes >= bytesToFree) break;
      if (preserveIds.has(row.id)) continue;
      await transaction.store.delete(row.id);
      freedBytes += Number(row.size || row.blob?.size || 0);
      evictedIds.push(row.id);
    }
    await transaction.done;
    dispatchOfflineAttachmentRemoval(evictedIds);
    return { freedBytes, evictedIds };
  }, { freedBytes: 0, evictedIds: [] }, "evictOfflineAttachmentsToFit");
}

function recordMatchesWorkspace(value: { workspaceId?: string | null }, workspaceId: string | null): boolean {
  return (value.workspaceId ?? null) === workspaceId;
}

export async function reconcileOfflineScope(
  workspaceId: string | null,
  options: OfflineScopeReconcileOptions,
): Promise<string[]> {
  const preserve = options.preserveNoteIds || new Set<string>();
  const localNotes = await getAllNotes();
  const localNotebooks = await getAllNotebooks();
  const localTags = await getAllTags();
  const deleteNoteIds = new Set<string>();

  if (options.deleteNoteIds) {
    for (const id of options.deleteNoteIds) {
      if (!preserve.has(id)) deleteNoteIds.add(id);
    }
  }
  if (options.noteIds) {
    for (const note of localNotes) {
      if (
        recordMatchesWorkspace(note, workspaceId)
        && !options.noteIds.has(note.id)
        && !preserve.has(note.id)
      ) deleteNoteIds.add(note.id);
    }
  }

  const removedAttachmentIds: string[] = [];
  for (const noteId of deleteNoteIds) {
    removedAttachmentIds.push(...await deleteOfflineAttachmentsByNote(noteId));
    await deleteOfflineAttachmentJobsByNote(noteId);
    await deleteNote(noteId);
  }

  const connection = getDb();
  if (!connection) return removedAttachmentIds;
  await safe(async () => {
    const db = await connection;
    if (options.notebookIds) {
      const transaction = db.transaction("notebooks", "readwrite");
      for (const notebook of localNotebooks) {
        if (recordMatchesWorkspace(notebook, workspaceId) && !options.notebookIds.has(notebook.id)) {
          await transaction.store.delete(notebook.id);
        }
      }
      await transaction.done;
    }
    if (options.tagIds) {
      const transaction = db.transaction("tags", "readwrite");
      for (const tag of localTags) {
        if (recordMatchesWorkspace(tag, workspaceId) && !options.tagIds.has(tag.id)) {
          await transaction.store.delete(tag.id);
        }
      }
      await transaction.done;
    }
  }, undefined, "reconcileOfflineScope");
  return removedAttachmentIds;
}

export async function clearOfflineScope(
  workspaceId: string | null,
  preserveNoteIds: ReadonlySet<string> = new Set(),
): Promise<string[]> {
  return reconcileOfflineScope(workspaceId, {
    noteIds: new Set(),
    notebookIds: new Set(),
    tagIds: new Set(),
    preserveNoteIds,
  });
}

export async function getOfflineStorageStats(): Promise<OfflineStorageStats> {
  const connection = getDb();
  if (!connection) {
    return {
      cachedNotes: 0,
      placeholderNotes: 0,
      noteBytes: 0,
      attachmentCount: 0,
      attachmentBytes: 0,
      totalBytes: 0,
    };
  }
  return safe(async () => {
    const db = await connection;
    const [notes, attachments] = await Promise.all([
      db.getAll("notes"),
      db.getAll("offlineAttachments"),
    ]);
    let cachedNotes = 0;
    let placeholderNotes = 0;
    let noteBytes = 0;
    for (const note of notes) {
      if (isNoteDetailCached(note)) cachedNotes += 1;
      else placeholderNotes += 1;
      noteBytes += (note.content?.length || 0) * 2;
      noteBytes += (note.contentText?.length || 0) * 2;
      noteBytes += (note.title?.length || 0) * 2;
    }
    const attachmentBytes = attachments.reduce(
      (sum, attachment) => sum + Number(attachment.size || attachment.blob?.size || 0),
      0,
    );
    return {
      cachedNotes,
      placeholderNotes,
      noteBytes,
      attachmentCount: attachments.length,
      attachmentBytes,
      totalBytes: noteBytes + attachmentBytes,
    };
  }, {
    cachedNotes: 0,
    placeholderNotes: 0,
    noteBytes: 0,
    attachmentCount: 0,
    attachmentBytes: 0,
    totalBytes: 0,
  }, "getOfflineStorageStats");
}

export function isReady(): boolean {
  return !!currentCacheIdentity;
}

export function getCurrentUserId(): string | null {
  return currentUserId;
}
