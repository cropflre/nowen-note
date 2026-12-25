import { syncReferences } from "../lib/attachmentRefs";
import { assertEncryptedBlockCollaborationAllowed, holdsEncryptedContent } from "../lib/encryptedBlockWrites.js";
/**
 * Phase 3: Y.js CRDT 服务端
 * --------------------------------------------------------------------
 * 核心职责：
 *   1. 按 noteId 维护一个内存中的 Y.Doc（懒加载、引用计数）
 *   2. 启动时从 SQLite 的 note_ysnapshots + note_yupdates 回放恢复文档
 *   3. 接收客户端 update：applyUpdate 到内存 Doc + 追加写入 note_yupdates
 *   4. 向同房间其他客户端广播该 update
 *   5. 周期性 / 阈值触发快照合并（snapshot = encodeStateAsUpdate）
 *   6. 房间无人时 debounce 清理内存 Doc（N 秒后 flush + 释放）
 *   7. 与 Phase 1/2 的 `notes.content` 双写：每次更新把 Y.Text 序列化回 markdown 写入 notes 表
 *      —— 保证 FTS5 搜索、REST API、版本历史继续工作
 *
 * 协议（复用 Phase 2 WebSocket JSON 通道）：
 *   客户端 → 服务端
 *     { type: "y:join",   noteId }                        订阅 CRDT 房间；立即回 sync
 *     { type: "y:leave",  noteId }                        退订
 *     { type: "y:update", noteId, update: <base64> }      提交 Y update
 *     { type: "y:awareness", noteId, update: <base64> }   提交 awareness update
 *   服务端 → 客户端
 *     { type: "y:sync",   noteId, state: <base64>, followsNotes }  初次同步：整个 Y doc 的 state
 *     { type: "y:update", noteId, update: <base64>, actorConnectionId }
 *     { type: "y:persisted", noteId, version, updatedAt }  正文写进了 notes，成为第 version 版
 *     { type: "y:awareness", noteId, update: <base64>, actorConnectionId }
 *
 * 取舍：
 *   - 使用 JSON + base64 而非 y-protocols 二进制协议（ArrayBuffer）——牺牲几十字节/包的
 *     带宽，换来复用 Phase 2 的 WebSocketServer 与鉴权/路由，逻辑简化很多。20 人规模够用。
 *   - Awareness 走转发模式（服务端不维护状态）；Presence 仍由 Phase 2 管理。
 */

import { createHash } from "node:crypto";
import { v4 as uuid } from "uuid";
import * as Y from "yjs";
import { getDb } from "../db/schema";
import { projectMarkdownForUser } from "../lib/markdownUserContent";
import { plainTextFromNoteContent } from "../lib/noteBlocks";
import { editBetween, mergeEdits } from "../lib/textMerge";
import { noteVersionsRepository, noteYsnapshotsRepository, noteYupdatesRepository } from "../repositories";
import { logNoteWrite } from "./note-write-observability";
import {
  reportTransientPersistedImageSource,
  stabilizePersistedNoteContent,
  TransientPersistedImageSourceError,
} from "../lib/noteContentAttachmentIdentity";
import {
  assertYjsSubdocumentGeneration,
  getYjsSubdocumentSnapshot,
  applyYjsSubdocumentUpdate,
  isYjsSubdocumentsEnabled,
  prepareYjsSubdocuments,
} from "./yjs-subdocuments.js";

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

/** 超过多少条 update 触发一次 snapshot 合并（减少启动恢复耗时） */
const SNAPSHOT_EVERY_N_UPDATES = 100;
/** 房间空闲多久后回收内存 Doc（仍保留 SQLite 持久化） */
const ROOM_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
/** 单条 y:update 二进制大小上限（解码后字节数）——防止恶意 / 误操作塞巨型 patch */
export const MAX_UPDATE_BYTES = 1 * 1024 * 1024; // 1 MiB
/** 兜底：定期对所有内存 Doc 写一次 snapshot（哪怕没到 N 条），避免长期编辑迟迟不归并 */
const PERIODIC_SNAPSHOT_INTERVAL_MS = 60 * 60 * 1000; // 1h

// ---------------------------------------------------------------------------
// 内存状态
// ---------------------------------------------------------------------------

interface RoomState {
  noteId: string;
  doc: Y.Doc;
  /** 活跃连接数；降到 0 时开始空闲计时 */
  refCount: number;
  /** 自上次 snapshot 起累积的 update 数 */
  updatesSinceSnapshot: number;
  /** 空闲清理定时器 */
  idleTimer: NodeJS.Timeout | null;
  /** 是否已把最新 markdown 回写到 notes.content（debounce） */
  persistTimer: NodeJS.Timeout | null;
  /** 最后一位编辑者（用于回写 notes 表时记录 actor） */
  lastActorUserId: string | null;
  /** 最近一次 snapshot 兜底检查的时间戳 */
  lastPeriodicSnapshotAt: number;
  /** 当前 Y.Doc 所基于的 notes.version，用于阻止旧房间回写覆盖外部更新 */
  baseVersion: number;
  /**
   * 房间和 notes 上次一致时的正文；notes 里变成了别的，就是房间之外有人改过。
   * 只有 Markdown 笔记的正文归房间管，其他格式为 null。
   */
  baseText: string | null;
}

const rooms = new Map<string, RoomState>();

/** 房间自己产生的更新（并入别处的修改）要发给连着的页面；realtime 依赖本模块，由它注册。 */
let sendToRoom: (noteId: string, updateBase64: string) => void = () => {};
export function onServerYjsUpdate(send: typeof sendToRoom): void {
  sendToRoom = send;
}

/** 房间正文写进 notes 以后，告诉连着的页面存成了第几版。 */
let tellTextSaved: (noteId: string, saved: { version: number; updatedAt: string }) => void = () => {};
export function onYjsTextSaved(tell: typeof tellTextSaved): void {
  tellTextSaved = tell;
}

interface StoredNote {
  userId: string;
  title: string;
  content: string;
  contentFormat: string;
  version: number;
  updatedAt: string;
}

/** 只有不含加密内容的 Markdown 正文归协同房间管。 */
const ownsText = (note: StoredNote | undefined): note is StoredNote =>
  note?.contentFormat === "markdown" && !holdsEncryptedContent(note);

/**
 * 房间里换行只用 \n：编辑器把一次换行算一个字，\r\n 在房间里却占两个，越往后打的字离光标越远。
 * 导入的 Windows 文件带着 \r\n，只差换行符不算改过，正文真的变了才会存成 \n。
 */
const unixLines = (text: string) => (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text);

function readStoredNote(noteId: string): StoredNote | undefined {
  const note = getDb().prepare(
    "SELECT userId, title, content, contentFormat, version, updatedAt FROM notes WHERE id = ?",
  ).get(noteId) as StoredNote | undefined;
  return note?.contentFormat === "markdown" ? { ...note, content: unixLines(note.content) } : note;
}

// ---------------------------------------------------------------------------
// 持久化：从 SQLite 恢复 / 写入
// ---------------------------------------------------------------------------

/**
 * 初始化 Y.Doc：
 *   1. 若有 snapshot，先 applyUpdate(snapshot)
 *   2. 再按 clock 顺序 applyUpdate(update)
 *   3. 若都没有，但 notes.content 存在 markdown 文本，则作为"种子"导入 Y.Text
 */
function loadDocFromDb(noteId: string): { doc: Y.Doc; replayed: number } {
  const db = getDb();
  const doc = new Y.Doc();

  const snap = noteYsnapshotsRepository.getByNoteId(noteId);

  let appliedAny = false;
  let lastAppliedId = 0;

  if (snap) {
    try {
      Y.applyUpdate(doc, new Uint8Array(snap.snapshot_blob));
      appliedAny = true;
      lastAppliedId = snap.updatesMergedTo || 0;
    } catch (e) {
      console.warn(`[yjs] applySnapshot failed for ${noteId}:`, e);
    }
  }

  const updates = noteYupdatesRepository.listAfterId(noteId, lastAppliedId);

  for (const row of updates) {
    try {
      Y.applyUpdate(doc, new Uint8Array(row.update_blob));
      appliedAny = true;
    } catch (e) {
      console.warn(`[yjs] applyUpdate failed for ${noteId} (updateId=${row.id}):`, e);
    }
  }

  // 冷启动：Y 数据库还没任何 update，但 notes 表里有 markdown → 作为种子导入
  if (!appliedAny) {
    const note = db.prepare("SELECT content, contentText FROM notes WHERE id = ?").get(noteId) as
      | { content: string; contentText: string }
      | undefined;
    if (note) {
      // 只对 markdown 文本笔记做种子导入（Tiptap JSON 的情况由前端判断是否启用协同）
      const seed = inferMarkdownSeed(note.content, note.contentText);
      if (seed) {
        const ytext = doc.getText("content");
        ytext.insert(0, seed);
        // The first client diff is causally based on these exact Yjs structs.
        // Persist them before any client can edit; otherwise a restart can replay
        // the incremental update without its seed and fall back to stale notes.content.
        noteYsnapshotsRepository.upsert(
          noteId,
          Buffer.from(Y.encodeStateAsUpdate(doc)),
          0,
        );
      }
    }
  } else {
    // 修复遗留空 yText：历史版本存在一个 bug ——MD 编辑器在 yDoc 未 synced 时
    // 用空串初始化 CM，挂载 yCollab 后把"空 CM doc"作为 update 持久化到
    // note_yupdates，导致后续加载 appliedAny=true 但 yText 实际为空。此时若
    // notes.content 里还保留着原始内容，直接回种给 yText，避免前端 MD 编辑器空白。
    //
    // 注意：这里的 insert 是就地操作当前 Y.Doc（不走 persistUpdate），由后续
    // 客户端正常编辑产生的 update 自然持久化；下次 idle 卸载后 loadDocFromDb
    // 会重新进入本分支再 seed 一次，保持幂等。
    const ytext = doc.getText("content");
    if (ytext.length === 0) {
      const note = db.prepare("SELECT content, contentText FROM notes WHERE id = ?").get(noteId) as
        | { content: string; contentText: string }
        | undefined;
      if (note) {
        const seed = inferMarkdownSeed(note.content, note.contentText);
        if (seed) {
          ytext.insert(0, seed);
          // Freeze the repaired baseline so later updates replay after eviction or restart.
          noteYsnapshotsRepository.upsert(
            noteId,
            Buffer.from(Y.encodeStateAsUpdate(doc)),
            snap?.updatesMergedTo || 0,
          );
          console.log(`[yjs] fallback-seeded empty yText for note ${noteId} (len=${seed.length})`);
        }
      }
    }
  }

  return { doc, replayed: updates.length };
}

/** 粗略判断 content 是否为 markdown 字符串（而非 Tiptap JSON） */
function inferMarkdownSeed(content: string | null | undefined, contentText: string | null | undefined): string {
  if (!content) return unixLines(contentText || "");
  const trimmed = content.trim();
  if (!trimmed) return unixLines(contentText || "");
  // JSON 风格（Tiptap）：以 { 开头并包含 "type" 字段
  if (trimmed.startsWith("{") && /"type"\s*:/.test(trimmed)) {
    // 无法无损反序列化，回退到纯文本作为只读种子（用户编辑后会覆盖）
    return unixLines(contentText || "");
  }
  return unixLines(content);
}

/** 追加持久化一条 update；新协议同时原子写入 operation receipt。 */
function persistUpdate(
  noteId: string,
  update: Uint8Array,
  userId: string | null,
  operationId: string | null = null,
): number {
  const buffer = Buffer.from(update);
  if (operationId) {
    return noteYupdatesRepository.createWithOperation(noteId, userId || "", buffer, operationId);
  }
  return noteYupdatesRepository.create(noteId, userId || "", buffer);
}

/** 把当前 Y.Doc 合并成一次 snapshot。
 *
 * 原子性策略（修复 P0-#3）：
 *   - 整个写入包在事务里
 *   - **不立即删除已合并的老 update**，只推进水位线 `updatesMergedTo`
 *     → 即使 snapshot 写入中途崩溃，启动时仍能用"snapshot 或老 updates"二选一恢复
 *   - 老 updates 的真正清理由独立的 GC 步骤做（有 safety margin）
 */
function writeSnapshot(noteId: string, doc: Y.Doc) {
  const db = getDb();
  assertEncryptedBlockCollaborationAllowed(db, noteId);
  const state = Y.encodeStateAsUpdate(doc);
  // 取当前最大 updateId 作为水位线（在事务内做，避免并发 insert 造成 off-by-one）
  const tx = db.transaction(() => {
    const maxRow = noteYupdatesRepository.getMaxId(noteId);
    const mergedTo = maxRow?.maxId || 0;
    noteYsnapshotsRepository.upsert(noteId, Buffer.from(state), mergedTo);
  });
  tx();
}

/**
 * 独立的 GC：删除已合并进某个 snapshot 的老 updates。
 * 保留 margin（mergedTo - GC_SAFETY_MARGIN）条，避免 snapshot 刚写完就把依赖删光。
 */
const GC_SAFETY_MARGIN = 50;
function gcMergedUpdates(noteId: string) {
  const snap = noteYsnapshotsRepository.getUpdatesMergedTo(noteId);
  if (!snap) return;
  const safeDeleteBelow = snap.updatesMergedTo - GC_SAFETY_MARGIN;
  if (safeDeleteBelow <= 0) return;
  noteYupdatesRepository.deleteUpTo(noteId, safeDeleteBelow);
}

// ---------------------------------------------------------------------------
// 回写 notes.content / contentText（FTS & REST 兼容）
// ---------------------------------------------------------------------------

/**
 * 把 Y.Text 序列化成 markdown 写回 notes 表。debounce 1.5s，
 * 避免频繁输入时大量 write。
 */
function schedulePersistToNotesTable(room: RoomState) {
  if (room.persistTimer) clearTimeout(room.persistTimer);
  room.persistTimer = setTimeout(() => {
    room.persistTimer = null;
    try {
      persistToNotesTable(room);
    } catch (e) {
      console.warn(`[yjs] persistToNotesTable failed for ${room.noteId}:`, e);
    }
  }, 1500);
}

/** 写回 notes 之后房间要跟着变的部分。事务提交后才生效，回滚就当没发生过。 */
interface PersistOutcome {
  version: number;
  baseText: string | null;
  /** 正文写进了 notes 的时间；没有新内容时为 null。 */
  savedAt: string | null;
  /** 并入了别处的修改：房间和连着的页面也要换成合并后的正文。 */
  update: Uint8Array | null;
}

function persistToNotesTable(room: RoomState) {
  const outcome = getDb().transaction(() => persistNoteContent(room)).immediate();
  if (!outcome) return;
  room.baseVersion = outcome.version;
  room.baseText = outcome.baseText;
  if (outcome.update) {
    applyServerUpdate(room, outcome.update, null);
    sendToRoom(room.noteId, bufferToBase64(outcome.update));
  }
  if (outcome.savedAt) tellTextSaved(room.noteId, { version: outcome.version, updatedAt: outcome.savedAt });
}

/** 房间里的正文，附件地址已换成稳定的；含有临时图片地址、暂时不能落盘时返回 null。 */
function readRoomText(room: RoomState): string | null {
  try {
    return unixLines(stabilizePersistedNoteContent(room.doc.getText("content").toString(), "markdown"));
  } catch (error) {
    if (!(error instanceof TransientPersistedImageSourceError)) throw error;
    reportTransientPersistedImageSource(error, {
      operation: "persistYjsMarkdown",
      noteId: room.noteId,
    });
    return null;
  }
}

function persistNoteContent(room: RoomState): PersistOutcome | null {
  const db = getDb();
  assertEncryptedBlockCollaborationAllowed(db, room.noteId);
  const text = readRoomText(room);
  if (text === null) return null;
  const stored = readStoredNote(room.noteId);
  if (!stored) return null;

  let next = text;
  if (stored.contentFormat === "markdown") {
    next = mergeStoredText(room, text, stored);
  } else if (stored.version !== room.baseVersion) {
    // 笔记已经转成别的格式，房间里还是从前的 Markdown。
    logNoteWrite({
      noteId: room.noteId,
      source: "live-autosave",
      baseVersion: room.baseVersion,
      oldVersion: stored.version,
      newVersion: null,
      outcome: "rejected",
      reason: "stale-yjs-room",
    });
    return null;
  }

  const update = next === text && !room.doc.getText("content").toString().includes("\r") ? null : draftRoomEdit(room, next);
  // 要在写入 update 之前：还没有快照时会先存一份，那一份不含 update。
  if (stored.contentFormat === "markdown" && next !== room.baseText) rememberSavedText(room, next);
  if (update) persistUpdate(room.noteId, update, null);

  let version = stored.version;
  let savedAt: string | null = null;
  if (next !== stored.content) {
    // 正文每变一次就换一个版本号：别的设备凭版本号判断手里是不是最新的正文，
    // 号不变而正文变了，它们的旧正文就会被当成最新的收下。历史版本另有 5 分钟的间隔。
    ({ version, updatedAt: savedAt } = db.prepare(`
      UPDATE notes
         SET content = ?, contentText = ?, version = version + 1, updatedAt = datetime('now')
       WHERE id = ?
   RETURNING version, updatedAt`,
    ).get(next, plainTextFromNoteContent(next, "markdown"), room.noteId) as { version: number; updatedAt: string });
    syncReferences(db, room.noteId, next);
    logNoteWrite({
      noteId: room.noteId,
      source: "live-autosave",
      baseVersion: room.baseVersion,
      oldVersion: stored.version,
      newVersion: version,
      outcome: "committed",
    });
  }
  return { version, savedAt, baseText: stored.contentFormat === "markdown" ? next : null, update };
}

/** notes 在房间之外被改过时，把两边的修改合在一起，返回两边都该有的正文。 */
function mergeStoredText(room: RoomState, text: string, stored: StoredNote): string {
  if (stored.content === room.baseText || stored.content === text) return text;
  if (room.baseText === null || text === room.baseText) return stored.content;
  const merged = mergeEdits(room.baseText, text, stored.content);
  if (merged !== null) return merged;
  keepInHistory(room, stored, stored.content, text);
  return text;
}

/** 两边改了同一处，正文只能留 kept，另一份存进历史版本，用户还能找回来。 */
function keepInHistory(room: RoomState, stored: StoredNote, content: string, kept: string): void {
  // 只差看不见的块标记，没有东西会丢。
  if (projectMarkdownForUser(content) === projectMarkdownForUser(kept)) return;
  const saved = getDb().prepare("SELECT 1 FROM note_versions WHERE noteId = ? AND content = ? LIMIT 1");
  if (!content.trim() || saved.get(room.noteId, content)) return;
  noteVersionsRepository.create({
    id: uuid(),
    noteId: room.noteId,
    userId: stored.userId,
    title: stored.title,
    content,
    contentText: plainTextFromNoteContent(content, "markdown"),
    contentFormat: "markdown",
    version: stored.version,
    changeType: "edit",
    changeSummary: "同时在别处保存的内容",
  });
}

const fingerprint = (text: string) => createHash("sha256").update(text).digest("base64url");

/** 记下房间和 notes 已经一致的正文，进程重启后还分得清是谁改过。 */
function rememberSavedText(room: RoomState, text: string): void {
  if (noteYsnapshotsRepository.setSavedHash(room.noteId, fingerprint(text))) return;
  writeSnapshot(room.noteId, room.doc);
  noteYsnapshotsRepository.setSavedHash(room.noteId, fingerprint(text));
}

/**
 * 把房间正文改成 text 所需的更新，只动不同的那一段：别人的光标和正在打的字都留在原处。
 * 在副本上算，房间本身不动；正文相同时返回 null。
 */
function draftRoomEdit(room: RoomState, text: string): Uint8Array | null {
  const current = room.doc.getText("content").toString();
  if (current === text) return null;
  const edit = editBetween(unixLines(current), text);
  const draft = new Y.Doc();
  try {
    Y.applyUpdate(draft, Y.encodeStateAsUpdate(room.doc));
    let update: Uint8Array | null = null;
    draft.on("update", (produced: Uint8Array) => { update = produced; });
    draft.transact(() => {
      const ytext = draft.getText("content");
      // 旧版本留下的 \r 一个个删：整段重写的话，别的浏览器断网时写的字就找不到原来的位置了。
      for (let at = current.lastIndexOf("\r"); at >= 0; at = at ? current.lastIndexOf("\r", at - 1) : -1) {
        ytext.delete(at, 1);
        if (current[at + 1] !== "\n") ytext.insert(at, "\n");
      }
      if (edit?.remove) ytext.delete(edit.index, edit.remove);
      if (edit?.insert) ytext.insert(edit.index, edit.insert);
    });
    return update;
  } finally {
    draft.destroy();
  }
}

/** 已经写进更新日志的服务端更新，应用到内存里的房间。 */
function applyServerUpdate(room: RoomState, update: Uint8Array, userId: string | null): void {
  Y.applyUpdate(room.doc, update, "server-replace");
  if (userId) room.lastActorUserId = userId;
  countUpdate(room);
}

/** 让房间和 notes 重新一致；两边没有不同时什么也不写。 */
function settleRoom(room: RoomState): void {
  const typed = Boolean(room.persistTimer);
  if (room.persistTimer) {
    clearTimeout(room.persistTimer);
    room.persistTimer = null;
  }
  // 其他格式的正文不归房间管，只有刚刚确实有人在房间里写过才落盘。
  if (typed || room.baseText !== null) persistToNotesTable(room);
}

// ---------------------------------------------------------------------------
// 房间生命周期
// ---------------------------------------------------------------------------

function getOrCreateRoom(noteId: string): RoomState {
  assertEncryptedBlockCollaborationAllowed(getDb(), noteId);
  const format = getDb().prepare("SELECT contentFormat FROM notes WHERE id = ?").get(noteId) as { contentFormat?: string } | undefined;
  if (format?.contentFormat?.startsWith("encrypted-")) throw new Error("ENCRYPTED_NOTE_COLLABORATION_FORBIDDEN");
  const room = rooms.get(noteId) ?? loadRoom(noteId);
  if (room.idleTimer) {
    clearTimeout(room.idleTimer);
    room.idleTimer = null;
  }
  return room;
}

function loadRoom(noteId: string): RoomState {
  const { doc, replayed } = loadDocFromDb(noteId);
  const stored = readStoredNote(noteId);
  const room: RoomState = {
    noteId,
    doc,
    refCount: 0,
    updatesSinceSnapshot: replayed,
    idleTimer: null,
    persistTimer: null,
    lastActorUserId: null,
    lastPeriodicSnapshotAt: Date.now(),
    baseVersion: stored?.version ?? 0,
    baseText: null,
  };
  if (ownsText(stored)) alignLoadedRoom(room, stored);
  rooms.set(noteId, room);
  return room;
}

/**
 * 刚从协同历史恢复的正文和 notes 里的不一样时，决定听谁的。
 * 指纹是房间最后一次写进 notes 的正文：notes 还是那份，说明房间里有字没来得及写回；
 * 房间还是那份，说明别处改过 notes。两边都变了，或旧版本留下的数据没有指纹，就听后写下的，
 * 另一份存进历史版本。
 */
function alignLoadedRoom(room: RoomState, stored: StoredNote): void {
  room.baseText = stored.content;
  const text = readRoomText(room);
  if (text === null) return;
  const saved = noteYsnapshotsRepository.getSavedHash(room.noteId);
  const storedHash = fingerprint(stored.content);
  if (text === stored.content) {
    if (saved !== storedHash) rememberSavedText(room, text);
    return;
  }
  if (saved === storedHash) return; // 房间里的更新，加入房间时会写回 notes。
  if (saved === null || saved !== fingerprint(text)) {
    const typedAt = noteYupdatesRepository.getLastUpdateAt(room.noteId);
    const storedAt = parseServerTime(stored.updatedAt);
    if (typedAt !== null && !(typedAt < storedAt)) {
      keepInHistory(room, stored, stored.content, text);
      return;
    }
    keepInHistory(room, stored, text, stored.content);
  }
  replaceRoomText(room, stored.content, null);
  rememberSavedText(room, stored.content);
}

/** SQLite 的 datetime('now') 是不带时区的 UTC；导入的数据可能是 ISO 格式。认不出来时返回 NaN。 */
function parseServerTime(value: string): number {
  return Date.parse(/Z$|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
}

/** 把房间正文换成 text；先写进更新日志，写不进去时房间保持原样。 */
function replaceRoomText(room: RoomState, text: string, userId: string | null): Uint8Array | null {
  const update = draftRoomEdit(room, text);
  if (!update) return null;
  persistUpdate(room.noteId, update, userId);
  applyServerUpdate(room, update, userId);
  return update;
}

function releaseRoom(noteId: string) {
  const room = rooms.get(noteId);
  if (!room) return;
  room.refCount = Math.max(0, room.refCount - 1);
  if (room.refCount === 0) startIdleTimer(room);
}

/** 房间没人了：N 分钟后写回最后的内容并销毁内存 Doc。 */
function startIdleTimer(room: RoomState) {
  if (room.idleTimer) clearTimeout(room.idleTimer);
  room.idleTimer = setTimeout(() => {
    try { settleRoom(room); } catch {}
    // 保险：再写一次 snapshot
    try { writeSnapshot(room.noteId, room.doc); } catch {}
    room.doc.destroy();
    rooms.delete(room.noteId);
  }, ROOM_IDLE_TIMEOUT_MS);
  room.idleTimer.unref?.();
}

// ---------------------------------------------------------------------------
// 对外 API（供 realtime.ts 的消息处理器调用）
// ---------------------------------------------------------------------------

export interface YJoinResult {
  /** Base64 编码的 sync update；客户端 applyUpdate 即可拿到完整 Y state */
  stateBase64: string;
}

/** 客户端订阅某笔记的 CRDT 房间。返回当前的全量 state 供初次同步。 */
export function yJoin(noteId: string, userId: string | null): YJoinResult {
  if (isYjsSubdocumentsEnabled()) {
    const note = getDb().prepare("SELECT contentFormat FROM notes WHERE id = ?").get(noteId) as
      | { contentFormat: string }
      | undefined;
    if (note?.contentFormat === "tiptap-json") {
      throw new Error("YJS_SUBDOCUMENT_PROTOCOL_REQUIRED");
    }
  }
  const room = getOrCreateRoom(noteId);
  room.refCount++;
  if (userId) room.lastActorUserId = userId;
  try { settleRoom(room); } catch (e) {
    console.warn(`[yjs] settle on join failed for ${noteId}:`, e);
  }
  const state = Y.encodeStateAsUpdate(room.doc);
  return { stateBase64: bufferToBase64(state) };
}

/** 客户端取消订阅 */
export function yLeave(noteId: string) {
  releaseRoom(noteId);
}

/**
 * 应用客户端 update 到服务端 Doc。
 * @returns 应用结果：'ok' | 'too_large' | 'invalid' | 'no_room'
 */
export type YApplyResult = "ok" | "too_large" | "invalid" | "no_room";

export function yApplyUpdate(
  noteId: string,
  updateBase64: string,
  userId: string | null,
  operationId: string | null = null,
): YApplyResult {
  const room = rooms.get(noteId);
  if (!room) return "no_room";
  try { assertEncryptedBlockCollaborationAllowed(getDb(), noteId); } catch { return "invalid"; }
  let update: Uint8Array;
  try {
    update = base64ToUint8(updateBase64);
  } catch {
    return "invalid";
  }
  // P0-#10：大小限制，防止恶意塞巨型 patch
  if (update.byteLength > MAX_UPDATE_BYTES) {
    console.warn(
      `[yjs] reject oversize update for ${noteId}: ${update.byteLength} bytes (limit=${MAX_UPDATE_BYTES})`,
    );
    return "too_large";
  }
  const candidate = new Y.Doc();
  try {
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(room.doc));
    Y.applyUpdate(candidate, update);
    if (/nowen-encrypted/i.test(candidate.getText("content").toString())) return "invalid";
  } catch { return "invalid"; }
  finally { candidate.destroy(); }
  try {
    Y.applyUpdate(room.doc, update);
  } catch (e) {
    console.warn(`[yjs] applyUpdate rejected for ${noteId}:`, e);
    return "invalid";
  }
  try {
    persistUpdate(noteId, update, userId, operationId);
  } catch (e) {
    console.warn(`[yjs] persistUpdate failed for ${noteId}:`, e);
  }
  room.lastActorUserId = userId;
  countUpdate(room);

  // debounce 回写 notes.content（供 FTS / REST）
  schedulePersistToNotesTable(room);

  return "ok";
}

/** 又多了一条更新；攒够 N 条，或者长期编辑没到 N 条但过了一小时，就合并一次快照。 */
function countUpdate(room: RoomState): void {
  room.updatesSinceSnapshot++;
  if (room.updatesSinceSnapshot < SNAPSHOT_EVERY_N_UPDATES
    && Date.now() - room.lastPeriodicSnapshotAt < PERIODIC_SNAPSHOT_INTERVAL_MS) return;
  try {
    compact(room);
  } catch (e) {
    console.warn(`[yjs] writeSnapshot failed for ${room.noteId}:`, e);
  }
}

function compact(room: RoomState): void {
  writeSnapshot(room.noteId, room.doc);
  room.updatesSinceSnapshot = 0;
  room.lastPeriodicSnapshotAt = Date.now();
  // snapshot 之后做一次 GC（带 safety margin）
  try { gcMergedUpdates(room.noteId); } catch {}
}

/**
 * P2-#6：双向 sync 第一步。
 * 客户端发来自己的 stateVector，服务端返回 diff（服务端有、客户端没有的部分）。
 * 用于接入 IndexedDB 后：客户端本地可能已有服务端尚未见过的 update，
 * 只需在本端持续 doc.on("update") → yUpdate 即可自动补发；
 * 但服务端侧这条路只是"把服务端已有的 diff 告诉客户端"。
 */
export function yEncodeDiffSinceStateVector(
  noteId: string,
  stateVectorBase64: string,
): string | null {
  const room = rooms.get(noteId);
  if (!room) return null;
  try {
    const sv = base64ToUint8(stateVectorBase64);
    const diff = Y.encodeStateAsUpdate(room.doc, sv);
    return bufferToBase64(diff);
  } catch (e) {
    console.warn(`[yjs] encodeDiff failed for ${noteId}:`, e);
    return null;
  }
}

/**
 * 强制立即 flush 一篇笔记到 notes.content 和 snapshot。
 * 用于 REST 端点需要最新内容时（例如 GET /notes/:id）。
 */
export function yFlush(noteId: string) {
  const room = rooms.get(noteId);
  if (!room) return;
  try { settleRoom(room); } catch (e) {
    console.warn(`[yjs] flush failed for ${noteId}:`, e);
  }
  if (room.updatesSinceSnapshot === 0) return;
  try { compact(room); } catch {}
}

/**
 * notes 里的 Markdown 正文刚在房间之外改过（按块保存、工具写入、访客编辑、同步……）：
 * 让房间和打开着它的页面换成同一份，否则页面接着写时会用旧正文盖掉刚保存的。
 * 须在提交之后调用。没有打开的房间不用管，下次加入时会自己对齐。
 */
export function yFollowStoredContent(noteId: string): void {
  const room = rooms.get(noteId);
  if (!room) return;
  try {
    if (ownsText(readStoredNote(noteId))) persistToNotesTable(room);
  } catch (e) {
    console.warn(`[yjs] follow stored content failed for ${noteId}:`, e);
  }
}

/**
 * 标题、置顶等不修改正文的 REST 写入也会增加 notes.version。
 * 这类写入不会改变 Y.Text，可以安全地把活动房间的乐观锁基线向前推进。
 */
export function yAdvanceRoomBaseVersion(
  noteId: string,
  previousVersion: number,
  nextVersion: number,
): void {
  const room = rooms.get(noteId);
  if (!room || room.baseVersion !== previousVersion || nextVersion < previousVersion) return;
  room.baseVersion = nextVersion;
}

/**
 * 执行一段只改目录、标题、回收站状态等元数据、不改正文的写入，并让活动房间跟上随之推进的版本号。
 * 不跟上的话，房间会被当成过期副本，之后写的正文再也存不进 notes。
 * run 须是最外层的同步写入：返回即已提交，抛错即已回滚，基线保持不动。
 * 写入前就落后的房间说明正文在别处改过，不跟进，仍由落盘时拒绝。
 */
export function yFollowVersionOnlyWrite<T>(run: () => T): T {
  const readVersion = getDb().prepare("SELECT version FROM notes WHERE id = ?").pluck();
  const before = Array.from(rooms.keys(), (noteId) => [noteId, readVersion.get(noteId)] as const);
  const result = run();
  for (const [noteId, previous] of before) {
    const next = readVersion.get(noteId);
    if (typeof previous === "number" && typeof next === "number") yAdvanceRoomBaseVersion(noteId, previous, next);
  }
  return result;
}

/**
 * 桌面端同步推送确认后，本机笔记的版本号被改成服务端版本号（正文不变，可能变大也可能变小）。
 * 房间若仍以改号前的版本为乐观锁基线，之后的落盘都会因 stale-yjs-room 被拒绝，
 * Markdown 修改从此不再写入 notes、也不再同步。只在基线正是改号前版本时跟随。
 */
export function yRebaseRoomVersion(noteId: string, fromVersion: number, toVersion: number): void {
  const room = rooms.get(noteId);
  if (!room || room.baseVersion !== fromVersion) return;
  room.baseVersion = toVersion;
}

/** 进程退出时调用：把所有房间 flush 到磁盘。返回 Promise，便于 caller await。 */
export function yFlushAll(): Promise<void> {
  const ids = Array.from(rooms.keys());
  for (const id of ids) {
    try { yFlush(id); } catch (e) { console.warn("[yjs] flush failed:", id, e); }
  }
  return Promise.resolve();
}

/**
 * P3-#18：笔记被硬删除时调用，立刻销毁内存 Doc 并清理 SQLite 记录。
 * 外键 CASCADE 会自动删 note_yupdates / note_ysnapshots，这里重点是
 * 把内存 Doc 立即释放，避免悬挂引用。
 */
export function yDestroyDoc(noteId: string) {
  const room = rooms.get(noteId);
  if (!room) return;
  if (room.idleTimer) { clearTimeout(room.idleTimer); room.idleTimer = null; }
  if (room.persistTimer) { clearTimeout(room.persistTimer); room.persistTimer = null; }
  try { room.doc.destroy(); } catch {}
  rooms.delete(noteId);
}

/** 调试：当前房间状态 */
export function canRetireRoomForEncryption(noteId: string, version: number, content: string, format: string): boolean {
  const room = rooms.get(noteId);
  if (!room) return true;
  // Only a settled Markdown room whose complete text matches the stored source.
  // Never flush, cancel a pending write, or infer rich-text content from Y.Text.
  return room.refCount === 0 && !room.persistTimer && room.baseVersion === version
    && format === "markdown" && room.doc.share.get("content")?.toString() === unixLines(content);
}

export function getYjsStats() {
  return {
    rooms: rooms.size,
    details: Array.from(rooms.values()).map((r) => ({
      noteId: r.noteId,
      refCount: r.refCount,
      updatesSinceSnapshot: r.updatesSinceSnapshot,
      idle: r.refCount === 0,
    })),
  };
}

/** 实验协议：为超大富文本建立章节清单，并按需返回单个 Subdocument 快照。 */
export function yPrepareSubdocuments(noteId: string): {
  rootGuid: string;
  generation: number;
  structureVersion: number;
  sections: Array<{ id: string; guid: string; startBlock: number; endBlock: number }>;
} | null {
  if (!isYjsSubdocumentsEnabled()) return null;
  const db = getDb();
  const note = db.prepare("SELECT content, contentFormat FROM notes WHERE id = ?").get(noteId) as
    | { content: string; contentFormat: string }
    | undefined;
  if (!note || note.contentFormat !== "tiptap-json") return null;
  return prepareYjsSubdocuments(db, noteId, note.content);
}

export function yGetSubdocumentState(noteId: string, sectionId: string): { guid: string; stateBase64: string } | null {
  if (!isYjsSubdocumentsEnabled()) return null;
  const snapshot = getYjsSubdocumentSnapshot(getDb(), noteId, sectionId);
  return snapshot ? { guid: snapshot.guid, stateBase64: bufferToBase64(snapshot.snapshot) } : null;
}

export function yApplySubdocumentUpdate(
  noteId: string,
  sectionId: string,
  updateBase64: string,
  userId: string | null,
  expectedGeneration: number,
): {
  content: string;
  contentText: string;
  sectionGuid: string;
  version: number;
  generation: number;
  structureVersion: number;
} | null {
  if (!isYjsSubdocumentsEnabled()) return null;
  const db = getDb();
  assertYjsSubdocumentGeneration(db, noteId, expectedGeneration);
  // 活跃或待回收的旧 room 可能仍含未落盘内容，协议切换必须 fail-closed。
  // 不能在章节 update 完成校验和原子提交前销毁 room 或删除旧历史。
  if (rooms.has(noteId)) throw new Error("SUBDOCUMENT_LEGACY_ROOM_ACTIVE");
  const update = base64ToUint8(updateBase64);
  const result = applyYjsSubdocumentUpdate(db, noteId, sectionId, update, userId, expectedGeneration);
  // 章节写入成功后旧协议历史已不再是写入源；清理失败不能把已提交请求伪装成失败。
  try {
    db.transaction(() => {
      noteYupdatesRepository.deleteByNoteId(noteId);
      noteYsnapshotsRepository.deleteByNoteId(noteId);
    })();
  } catch (error) {
    console.warn(`[yjs] retire legacy history failed for ${noteId}:`, error);
  }
  return result;
}

/**
 * 强制把 yText "content" 替换为给定 markdown，产生一个合法 Y update 并持久化。
 *
 * 使用场景（EditorPane RTE→MD 切换）：
 *   RTE 模式下笔记内容以 Tiptap JSON 存在 notes.content，**y room 里的 yDoc 与它完全脱钩**
 *   （RTE 的 debounce PUT 是普通 REST，不经过 y 房间）。切到 MD 时只改 notes.content 不够，
 *   因为客户端一旦订阅 y:join，拿到的是服务端内存里那份仍然残留着"上次 MD 会话"旧内容
 *   的 yDoc；即便 idleTimer 销毁了 room，重启后 loadDocFromDb 也会 applyUpdate 历史 update
 *   还原成旧 yText（注意此时 appliedAny=true 不会走 seed 分支）。
 *
 *   所以必须在服务端"代写"一次：把 yText 清空并重新插入规范化后的 markdown。
 *   产生的 update 走常规持久化通道（note_yupdates + 阈值 snapshot），并由调用方广播给
 *   正在订阅此 room 的其他客户端（比如同一用户的其他 tab / 其他协作者）。
 *
 * 实现注意：
 *   - 只有当现有 yText 内容与目标 markdown 不同时才执行修改，避免产生无意义的 update。
 *   - 使用 doc.transact 把 delete + insert 合并为一个原子 update（客户端应用时是一次性替换，
 *     不会出现中间空状态的抖动）。
 *   - 返回 update 的 base64 以便 realtime 层广播；若没有产生 update 返回 null。
 *
 * @returns { update: base64, version }  实际产生了 update 时返回；no-op 时返回 null。
 */
export function yReplaceContentAsUpdate(
  noteId: string,
  markdown: string,
  userId: string | null,
): { updateBase64: string } | null {
  assertEncryptedBlockCollaborationAllowed(getDb(), noteId);
  if (/nowen-encrypted/i.test(markdown)) throw new Error("ENCRYPTED_NOTE_COLLABORATION_FORBIDDEN");
  // 手动管理 room：调用方其实没有"持有"一个 ws 连接，不能走 getOrCreateRoom + releaseRoom
  // 这对 refCount 的配对（++ / --）——releaseRoom 会把 refCount 减到负再被 Math.max 钳到 0，
  // 并顺便把原本有人在房间里的 room 误标成 idle，结果是活跃协作者还在但 room 启动了 idleTimer。
  //
  // 这里只借用 room 里的 doc 做一次 yText 替换，不应影响 refCount：
  //   - 若 room 已存在：保留其 refCount 和 idleTimer 语义。如果当前 refCount==0（idle 中），
  //     我们的写入结束后也让它继续 idle；idleTimer 就保持原状（不需要额外处理）。
  //   - 若 room 不存在：临时加载一次到内存，写完保留——因为 syncToYjs 紧接着会被
  //     发起切换的那个 tab 通过 y:join 订阅，等一下就会挂上 refCount；此时再进 idleTimer
  //     也没关系，下一步 y:join 进来会 clearTimeout 把它取消。
  //
  // 所以整体上：只要 getOrCreateRoom 不 ++，releaseRoom 不 --，语义就是干净的"偷看一眼 + 写一下"。
  let room = rooms.get(noteId);
  if (!room) {
    room = loadRoom(noteId);
    startIdleTimer(room);
  }
  // 外部 whole-save 已成为新的权威基线，旧 debounce 不得在替换后继续执行。
  if (room.persistTimer) {
    clearTimeout(room.persistTimer);
    room.persistTimer = null;
  }
  const text = unixLines(markdown);
  const update = replaceRoomText(room, text, userId);
  const stored = readStoredNote(noteId);
  if (stored) {
    room.baseVersion = stored.version;
    room.baseText = stored.contentFormat === "markdown" ? stored.content : null;
    if (stored.content === text && room.baseText !== null) rememberSavedText(room, text);
  }
  return update ? { updateBase64: bufferToBase64(update) } : null;
}

/**
 * 手动把 markdown 种子导入 Y.Doc（供测试/迁移脚本）。
 * 注意：只在 Y.Doc 为空时生效；如果已有内容会 no-op。
 */
export function ySeedIfEmpty(noteId: string, markdown: string) {
  if (/nowen-encrypted/i.test(markdown)) throw new Error("ENCRYPTED_NOTE_COLLABORATION_FORBIDDEN");
  const room = getOrCreateRoom(noteId);
  const ytext = room.doc.getText("content");
  if (ytext.length > 0) {
    releaseRoom(noteId);
    return;
  }
  ytext.insert(0, unixLines(markdown || ""));
  // 导入事务会产生一个 update，通过 observer 机制不会自动持久化这里，手动写一次 snapshot
  try { writeSnapshot(noteId, room.doc); } catch {}
  releaseRoom(noteId);
}

// ---------------------------------------------------------------------------
// 工具：Base64 <-> Uint8Array
// ---------------------------------------------------------------------------

function bufferToBase64(u8: Uint8Array): string {
  return Buffer.from(u8).toString("base64");
}

function base64ToUint8(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}
