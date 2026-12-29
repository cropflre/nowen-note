/**
 * Phase 2: 实时协作（WebSocket Hub）
 *
 * 设计要点：
 *   1. 房间模型：note:<noteId>, workspace:<workspaceId>
 *   2. Presence：谁在线 + 谁在看哪篇笔记 + 谁正在编辑（软锁）
 *   3. Y.js 更新只有写入 append-only 恢复日志后才 ACK 和广播
 *   4. 心跳：每 30s ping；60s 未响应视为断线，清理 Presence
 */
import type { IncomingMessage } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { URL } from "url";
import { verifyLoginToken } from "../lib/auth-security";
import { canViewNoteThroughFolderPasswords } from "../lib/knowledgeTreePasswordAccess";
import { getDb } from "../db/schema";
import {
  getUserAccessibleWorkspaceIds,
  resolveNotePermission,
  resolveNotebookPermission,
} from "../middleware/acl";
import { onServerYjsUpdate, onYjsTextSaved, yJoin, yLeave, yFlushAll, yEncodeDiffSinceStateVector } from "./yjs";
import { yApplyUpdateDurably } from "./yjsDurability";

// ---------------- 类型 ----------------
export interface ClientInfo {
  userId: string;
  username: string;
  /** 服务端分配的连接 ID（同一用户多标签页也会有不同 connectionId） */
  connectionId: string;
  /** 当前正在查看的笔记，null 表示未聚焦任何笔记 */
  activeNoteId: string | null;
  /** 是否处于编辑态（进入编辑框 / 最近 N 秒内有输入） */
  editing: boolean;
  /** 最近一次心跳时间戳（毫秒） */
  lastSeen: number;
  /** 加入的房间集合 */
  rooms: Set<string>;
  /** 已加入的 CRDT 笔记房间集合（用于断线时批量释放） */
  yRooms: Set<string>;
}

interface ClientMessage {
  type:
    | "subscribe"
    | "unsubscribe"
    | "presence"
    | "ping"
    | "editing"
    | "cursor"
    | "y:join"
    | "y:leave"
    | "y:update"
    | "y:awareness"
    | "y:sync-step1";
  room?: string;
  noteId?: string | null;
  editing?: boolean;
  cursor?: { line?: number; ch?: number; selection?: string };
  /** Base64 Y update 或 awareness update */
  update?: string;
  /** 客户端为一次持久化发送生成的唯一 ID，服务端原样回传 y:ack/error */
  operationId?: string;
  /** y:sync-step1 携带的客户端 stateVector（Base64） */
  stateVector?: string;
}

interface ServerMessage {
  type:
    | "clipper:pair"
    | "connected"
    | "presence"
    | "note:permission-changed"
    | "workspace:permissions-changed"
    | "workspace:membership-changed"
    | "note:updated"
    | "note:list-updated"
    | "note:list-stale"
    | "note:deleted"
    | "notes:deleted"
    | "workspace:updated"
    | "pong"
    | "error"
    | "y:sync"
    | "y:sync-step2"
    | "y:update"
    | "y:ack"
    | "y:persisted"
    | "y:awareness"
    | "force-logout";
  [key: string]: any;
}

const clients = new Map<string, { ws: WebSocket; info: ClientInfo }>();
const rooms = new Map<string, Set<string>>();

const HEARTBEAT_INTERVAL_MS = 30_000;
const CLIENT_TIMEOUT_MS = 60_000;
/** 慢客户端积压超过 256 KiB 时丢弃可丢弃的临时态帧（光标/awareness/pong），避免拖垮协同正文。 */
export const EPHEMERAL_DROP_BUFFERED_BYTES = 256 * 1024;
/** 积压超过 4 MiB 视为僵尸/卡死连接，主动断开由客户端重连后按 Yjs stateVector 无损补齐。 */
export const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;
/** 连同页面自己要的整篇内容在内，一个连接最多占用这么多发送缓冲。 */
export const MAX_WS_PENDING_BYTES = 64 * 1024 * 1024;
/**
 * 整篇协同内容可能有几 MiB，外网慢的时候要传一阵子。它是页面自己要的，还在路上不算积压，
 * 只算排在它后面的消息；否则大篇笔记每次都传到一半就被断开，重连后又从头传，永远打不开。
 */
const REQUESTED_REPLY_TYPES = new Set<ServerMessage["type"]>(["y:sync", "y:sync-step2"]);
/** 每个连接最近一次整篇应答之后又送出的字节数；没有应答过就是送出的总数。 */
const bytesAfterReply = new WeakMap<WebSocket, number>();

let heartbeatTimer: NodeJS.Timeout | null = null;
let droppedEphemeralFrames = 0;
let backpressureClosed = 0;

export type BackpressureAction = "send" | "drop_ephemeral" | "close_stalled";

/** 光标、心跳这类消息过后还会再来，少一条没有影响。完整的在线名单不行：丢了就一直显示错的人。 */
const isEphemeral = (msg: ServerMessage) =>
  msg.type === "y:awareness" || msg.type === "pong" || (msg.type === "presence" && !msg.users);

export function evaluateRealtimeBackpressure(
  bufferedAmount: number,
  msg: ServerMessage,
  afterReply = bufferedAmount,
): BackpressureAction {
  const backlog = Math.min(bufferedAmount, afterReply);
  if (bufferedAmount > MAX_WS_PENDING_BYTES || backlog > MAX_WS_BUFFERED_BYTES) return "close_stalled";
  if (backlog > EPHEMERAL_DROP_BUFFERED_BYTES && isEphemeral(msg)) return "drop_ephemeral";
  return "send";
}

function genId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

/** 广播给多人时先序列化一次，由 serialized 传进来。 */
function send(ws: WebSocket, msg: ServerMessage, connectionId?: string, serialized = JSON.stringify(msg)) {
  if (ws.readyState !== WebSocket.OPEN) return;
  const afterReply = bytesAfterReply.get(ws) ?? 0;
  const action = evaluateRealtimeBackpressure(ws.bufferedAmount, msg, afterReply);
  if (action === "drop_ephemeral") {
    droppedEphemeralFrames += 1;
    return;
  }
  if (action === "close_stalled") {
    backpressureClosed += 1;
    try { ws.close(1008, "backpressure"); } catch {}
    if (connectionId) cleanupClient(connectionId);
    return;
  }
  bytesAfterReply.set(ws, REQUESTED_REPLY_TYPES.has(msg.type) ? 0 : afterReply + Buffer.byteLength(serialized));
  try {
    ws.send(serialized);
  } catch (e) {
    console.warn("[realtime] send failed:", e);
  }
}

function joinRoom(connectionId: string, room: string) {
  let set = rooms.get(room);
  if (!set) {
    set = new Set();
    rooms.set(room, set);
  }
  set.add(connectionId);
  const client = clients.get(connectionId);
  if (client) client.info.rooms.add(room);
}

function leaveRoom(connectionId: string, room: string) {
  const set = rooms.get(room);
  if (!set) return;
  set.delete(connectionId);
  if (set.size === 0) rooms.delete(room);
  const client = clients.get(connectionId);
  if (client) client.info.rooms.delete(room);
}

function canJoinNoteRoom(noteId: string, userId: string): boolean {
  const { permission } = resolveNotePermission(noteId, userId);
  return permission !== null;
}

function canJoinNotebookResource(notebookId: string, userId: string): boolean {
  const { permission } = resolveNotebookPermission(notebookId, userId);
  return permission !== null;
}

function canJoinWorkspaceRoom(workspaceId: string, userId: string): boolean {
  const accessible = getUserAccessibleWorkspaceIds(userId);
  return accessible.includes(workspaceId);
}

/** Recheck committed workspace ACLs even without a subsequent content broadcast.
 * Only report note IDs which the same connection previously subscribed to. */
export function reauthorizeWorkspaceRealtime(workspaceId: string): void {
  const changedPresence = new Set<string>();
  for (const [cid, client] of Array.from(clients.entries())) {
    if (client.info.rooms.has(`workspace:${workspaceId}`) && !canJoinWorkspaceRoom(workspaceId, client.info.userId)) {
      leaveRoom(cid, `workspace:${workspaceId}`);
    }
    for (const room of Array.from(client.info.rooms)) {
      if (!room.startsWith("note:")) continue;
      const noteId = room.slice(5);
      const { permission, workspaceId: noteWorkspaceId } = resolveNotePermission(noteId, client.info.userId);
      if (noteWorkspaceId !== workspaceId) continue;
      send(client.ws, { type: "note:permission-changed", noteId, permission }, cid);
      if (!permission) {
        revokeNoteRoom(cid, noteId);
        changedPresence.add(noteId);
      } else if (permission !== "write" && permission !== "manage" && client.info.activeNoteId === noteId) {
        client.info.editing = false;
        changedPresence.add(noteId);
      }
    }
  }
  for (const noteId of changedPresence) broadcastPresence(noteId);
}

function revokeNoteRoom(connectionId: string, noteId: string) {
  const client = clients.get(connectionId);
  if (!client) return;
  leaveRoom(connectionId, `note:${noteId}`);
  if (client.info.yRooms.delete(noteId)) {
    try { yLeave(noteId); } catch {}
  }
  if (client.info.activeNoteId === noteId) {
    client.info.activeNoteId = null;
    client.info.editing = false;
  }
}

/**
 * Re-check note access at send time, not only when the socket joined the room.
 * Revoking a member must immediately stop presence, cursor and Yjs delivery even
 * when the browser keeps an old WebSocket connection alive.
 */
function broadcastRoom(room: string, msg: ServerMessage, excludeConnectionId?: string) {
  const set = rooms.get(room);
  if (!set) return;
  const noteId = room.startsWith("note:") ? room.slice(5) : null;
  const workspaceId = room.startsWith("workspace:") ? room.slice(10) : null;
  let serialized: string | null = null;
  for (const cid of Array.from(set)) {
    if (cid === excludeConnectionId) continue;
    const client = clients.get(cid);
    if (!client) continue;
    if (workspaceId && !canJoinWorkspaceRoom(workspaceId, client.info.userId)) {
      leaveRoom(cid, room);
      continue;
    }
    if (noteId && !canJoinNoteRoom(noteId, client.info.userId)) {
      send(client.ws, { type: "note:permission-changed", noteId, permission: null }, cid);
      revokeNoteRoom(cid, noteId);
      continue;
    }
    serialized ??= JSON.stringify(msg);
    send(client.ws, msg, cid, serialized);
  }
}

function buildNotePresence(noteId: string) {
  const room = `note:${noteId}`;
  const set = rooms.get(room);
  if (!set) return [];
  const users: Array<{
    userId: string;
    username: string;
    connectionId: string;
    editing: boolean;
  }> = [];
  for (const cid of Array.from(set)) {
    const c = clients.get(cid);
    if (!c) continue;
    if (!canJoinNoteRoom(noteId, c.info.userId)) {
      send(c.ws, { type: "note:permission-changed", noteId, permission: null }, cid);
      revokeNoteRoom(cid, noteId);
      continue;
    }
    users.push({
      userId: c.info.userId,
      username: c.info.username,
      connectionId: cid,
      editing: c.info.editing,
    });
  }
  return users;
}

function broadcastPresence(noteId: string) {
  const users = buildNotePresence(noteId);
  broadcastRoom(`note:${noteId}`, {
    type: "presence",
    noteId,
    users,
  });
}

export function attachRealtimeServer(server: import("http").Server) {
  const wss = new WebSocketServer({ noServer: true });
  const acceptedPaths = new Set(["/ws", "/public/ws", "/publicws"]);

  server.on("upgrade", (req: IncomingMessage, socket: any, head) => {
    if (!req.url) {
      socket.destroy();
      return;
    }
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (!acceptedPaths.has(url.pathname)) {
      socket.destroy();
      return;
    }

    // Connection setup needs a credential-free Upgrade check. The probe gets
    // one fixed identity frame and is immediately closed; all actual realtime
    // connections continue through the token validation below.
    if (url.searchParams.get("probe") === "1") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.send(JSON.stringify({
          type: "probe",
          status: "ok",
          service: "nowen-note",
          path: url.pathname,
        }));
        ws.close(1000, "probe-complete");
      });
      return;
    }

    const token = url.searchParams.get("token");
    if (!token) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    const payload = verifyLoginToken(token);
    if (!payload || !payload.userId) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    const db = getDb();
    const user = db
      .prepare("SELECT id, username, isDisabled, tokenVersion FROM users WHERE id = ?")
      .get(payload.userId) as
      | { id: string; username: string; isDisabled: number; tokenVersion: number }
      | undefined;
    if (!user || user.isDisabled || (payload.tver ?? 0) !== (user.tokenVersion ?? 0)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      handleConnection(ws, user.id, user.username);
    });
  });

  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const [cid, client] of clients.entries()) {
      if (now - client.info.lastSeen > CLIENT_TIMEOUT_MS) {
        try { client.ws.terminate(); } catch {}
        cleanupClient(cid);
      } else {
        send(client.ws, { type: "pong", t: now });
      }
    }
  }, HEARTBEAT_INTERVAL_MS);

  console.log("[realtime] WebSocket server attached at /ws (+ proxy compatibility aliases)");
}

function handleConnection(ws: WebSocket, userId: string, username: string) {
  const connectionId = genId();
  const info: ClientInfo = {
    userId,
    username,
    connectionId,
    activeNoteId: null,
    editing: false,
    lastSeen: Date.now(),
    rooms: new Set(),
    yRooms: new Set(),
  };
  clients.set(connectionId, { ws, info });

  send(ws, { type: "connected", connectionId, userId, username });

  ws.on("message", (data) => {
    info.lastSeen = Date.now();
    let msg: ClientMessage;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      send(ws, { type: "error", error: "Invalid JSON" });
      return;
    }
    handleClientMessage(connectionId, msg);
  });

  ws.on("close", () => cleanupClient(connectionId));
  ws.on("error", (e) => {
    console.warn(`[realtime] ws error (${connectionId}):`, e.message);
    cleanupClient(connectionId);
  });
}

function handleClientMessage(connectionId: string, msg: ClientMessage) {
  const client = clients.get(connectionId);
  if (!client) return;
  const { info, ws } = client;

  switch (msg.type) {
    case "ping": {
      send(ws, { type: "pong", t: Date.now() });
      return;
    }

    case "subscribe": {
      const room = msg.room;
      if (!room) {
        send(ws, { type: "error", error: "Missing room" });
        return;
      }
      if (room.startsWith("note:")) {
        const noteId = room.slice(5);
        const { permission } = resolveNotePermission(noteId, info.userId);
        send(ws, { type: "note:permission-changed", noteId, permission }, connectionId);
        if (!permission) {
          revokeNoteRoom(connectionId, noteId);
          send(ws, { type: "error", error: "Forbidden", room, noteId, code: "forbidden" });
          return;
        }
      } else if (room.startsWith("workspace:")) {
        const wsId = room.slice(10);
        if (!canJoinWorkspaceRoom(wsId, info.userId)) {
          send(ws, { type: "error", error: "Forbidden", room });
          return;
        }
      } else {
        send(ws, { type: "error", error: "Unknown room type" });
        return;
      }
      joinRoom(connectionId, room);
      if (room.startsWith("note:")) {
        const noteId = room.slice(5);
        info.activeNoteId = noteId;
        broadcastPresence(noteId);
      }
      return;
    }

    case "unsubscribe": {
      const room = msg.room;
      if (!room) return;
      leaveRoom(connectionId, room);
      if (room.startsWith("note:")) {
        const noteId = room.slice(5);
        if (info.activeNoteId === noteId) {
          info.activeNoteId = null;
          info.editing = false;
        }
        broadcastPresence(noteId);
      }
      return;
    }

    case "presence": {
      const nextNoteId = msg.noteId ?? null;
      const prevNoteId = info.activeNoteId;
      if (nextNoteId && !canJoinNoteRoom(nextNoteId, info.userId)) {
        send(ws, { type: "error", error: "Forbidden", noteId: nextNoteId });
        return;
      }
      info.activeNoteId = nextNoteId;
      const permission = nextNoteId ? resolveNotePermission(nextNoteId, info.userId).permission : null;
      info.editing = !!msg.editing && (permission === "write" || permission === "manage");

      if (prevNoteId && prevNoteId !== nextNoteId) broadcastPresence(prevNoteId);
      if (nextNoteId) {
        const room = `note:${nextNoteId}`;
        if (!info.rooms.has(room)) joinRoom(connectionId, room);
        broadcastPresence(nextNoteId);
      }
      return;
    }

    case "editing": {
      const noteId = msg.noteId ?? info.activeNoteId;
      if (!noteId || !canJoinNoteRoom(noteId, info.userId)) return;
      const permission = resolveNotePermission(noteId, info.userId).permission;
      info.editing = !!msg.editing && (permission === "write" || permission === "manage");
      broadcastPresence(noteId);
      return;
    }

    case "cursor": {
      const noteId = msg.noteId ?? info.activeNoteId;
      if (!noteId || !canJoinNoteRoom(noteId, info.userId)) return;
      broadcastRoom(
        `note:${noteId}`,
        {
          type: "presence",
          noteId,
          cursorUpdate: {
            userId: info.userId,
            username: info.username,
            connectionId,
            cursor: msg.cursor || null,
          },
        },
        connectionId,
      );
      return;
    }

    case "y:join": {
      const noteId = msg.noteId;
      if (!noteId) {
        send(ws, { type: "error", error: "Missing noteId" });
        return;
      }
      const { permission } = resolveNotePermission(noteId, info.userId);
      if (!permission) {
        revokeNoteRoom(connectionId, noteId);
        send(ws, { type: "note:permission-changed", noteId, permission: null }, connectionId);
        send(ws, { type: "error", error: "Forbidden", noteId, code: "forbidden" });
        return;
      }
      const room = `note:${noteId}`;
      if (!info.rooms.has(room)) joinRoom(connectionId, room);
      const alreadyJoined = info.yRooms.has(noteId);
      info.yRooms.add(noteId);

      try {
        const { stateBase64 } = yJoin(noteId, info.userId);
        // yJoin retains a room on each call; retries should not leak a ref.
        if (alreadyJoined) yLeave(noteId);
        send(ws, {
          type: "y:sync",
          noteId,
          permission,
          state: stateBase64,
          persistedAt: new Date().toISOString(),
          // 正文在别处被改时由服务端并进共享文档，页面不用再自己重写一遍。
          followsNotes: true,
        });
      } catch (e) {
        if (!alreadyJoined) info.yRooms.delete(noteId);
        console.warn("[realtime] y:join failed:", e);
        send(ws, { type: "error", error: "y:join failed", noteId });
      }
      return;
    }

    case "y:leave": {
      const noteId = msg.noteId;
      if (!noteId) return;
      if (info.yRooms.has(noteId)) {
        info.yRooms.delete(noteId);
        try { yLeave(noteId); } catch {}
      }
      return;
    }

    case "y:update": {
      const noteId = msg.noteId;
      const operationId = typeof msg.operationId === "string" && msg.operationId
        ? msg.operationId
        : null;
      if (!noteId || !msg.update) return;

      const { permission } = resolveNotePermission(noteId, info.userId);
      if (permission !== "write" && permission !== "manage") {
        if (!permission) revokeNoteRoom(connectionId, noteId);
        send(ws, { type: "note:permission-changed", noteId, permission }, connectionId);
        send(ws, {
          type: "error",
          error: "Forbidden (write)",
          noteId,
          operationId,
          code: "forbidden",
        });
        return;
      }
      if (!info.yRooms.has(noteId)) {
        send(ws, {
          type: "error",
          error: "Not joined",
          noteId,
          operationId,
          code: "no_room",
        });
        return;
      }

      const result = yApplyUpdateDurably(noteId, msg.update, info.userId, operationId);
      if (!result.ok) {
        const errMap: Record<string, string> = {
          too_large: "Update too large",
          invalid: "Bad update",
          no_room: "Not joined",
          persist_failed: "Update persistence failed",
          invalid_operation: "Invalid operation id",
          operation_conflict: "Operation id was reused for different content",
        };
        send(ws, {
          type: "error",
          error: errMap[result.code] || "Bad update",
          noteId,
          operationId,
          code: result.code,
        });
        return;
      }

      if (operationId) {
        send(ws, {
          type: "y:ack",
          noteId,
          operationId,
          updateId: result.updateId,
          persistedAt: result.persistedAt,
          duplicate: result.duplicate,
        });
      }

      broadcastRoom(
        `note:${noteId}`,
        {
          type: "y:update",
          noteId,
          update: msg.update,
          actorConnectionId: connectionId,
          actorUserId: info.userId,
        },
        connectionId,
      );
      return;
    }

    case "y:sync-step1": {
      const noteId = msg.noteId;
      if (!noteId || !msg.stateVector) return;
      if (!canJoinNoteRoom(noteId, info.userId)) {
        send(ws, { type: "error", error: "Forbidden", noteId });
        return;
      }
      if (!info.yRooms.has(noteId)) {
        send(ws, { type: "error", error: "Not joined", noteId });
        return;
      }
      const diff = yEncodeDiffSinceStateVector(noteId, msg.stateVector);
      if (diff == null) {
        send(ws, { type: "error", error: "sync-step1 failed", noteId });
        return;
      }
      send(ws, { type: "y:sync-step2", noteId, update: diff });
      return;
    }

    case "y:awareness": {
      const noteId = msg.noteId;
      if (!noteId || !msg.update) return;
      if (!canJoinNoteRoom(noteId, info.userId)) return;
      broadcastRoom(
        `note:${noteId}`,
        {
          type: "y:awareness",
          noteId,
          update: msg.update,
          actorConnectionId: connectionId,
          actorUserId: info.userId,
        },
        connectionId,
      );
      return;
    }
  }
}

function cleanupClient(connectionId: string) {
  const client = clients.get(connectionId);
  if (!client) return;
  const { info } = client;

  for (const noteId of Array.from(info.yRooms)) {
    try { yLeave(noteId); } catch {}
  }
  info.yRooms.clear();

  for (const room of Array.from(info.rooms)) leaveRoom(connectionId, room);
  clients.delete(connectionId);

  if (info.activeNoteId) broadcastPresence(info.activeNoteId);
}

/**
 * 任一上级目录加了密码的笔记，标题和正文摘要不能经广播发出：实时连接只带登录凭证，分不清对方解锁过没有。
 * 移入回收站的仍按原来的目录判断；判断不了就当作加了密码，不能让已经提交的写入因此报错。
 */
function hidesNoteText(noteId: string): boolean {
  try {
    return !canViewNoteThroughFolderPasswords(getDb(), noteId, new Set(), { includeDeleted: true });
  } catch (error) {
    console.warn("[realtime] folder password check failed:", (error as Error)?.message || error);
    return true;
  }
}

/**
 * 列表消息带着标题和正文摘要。已发布的客户端会把没带的标题写成空，加了密码的不能发缺字段的同类消息，
 * 换成它们会忽略的 note:list-stale：只说哪篇笔记到了哪个版本，解锁过的页面自己带着凭证重读。
 */
function hideLockedNoteText(msg: ServerMessage): ServerMessage {
  const note = msg.type === "note:list-updated" ? msg.note : null;
  if (!note || (note.title === undefined && note.contentText === undefined) || !hidesNoteText(note.id)) return msg;
  return {
    type: "note:list-stale",
    noteId: note.id,
    version: note.version,
    actorUserId: msg.actorUserId,
    actorConnectionId: msg.actorConnectionId,
  };
}

export function broadcastNoteUpdated(
  noteId: string,
  payload: {
    version: number;
    updatedAt: string;
    title?: string;
    contentText?: string;
    actorUserId?: string;
    actorUsername?: string;
    /** 仅版本号被同步确认改写、正文未变时携带：持有该旧版本号的编辑器直接改用 version。 */
    rebasedFromVersion?: number;
  },
  actorConnectionId?: string,
) {
  const room = `note:${noteId}`;
  if (!rooms.has(room)) return;
  const { version, updatedAt, actorUserId, actorUsername, rebasedFromVersion } = payload;
  broadcastRoom(
    room,
    {
      type: "note:updated",
      noteId,
      actorConnectionId: actorConnectionId || null,
      ...(hidesNoteText(noteId) ? { version, updatedAt, actorUserId, actorUsername, rebasedFromVersion } : payload),
    },
    actorConnectionId,
  );
}

export function broadcastNoteDeleted(
  noteId: string,
  payload: { actorUserId?: string; actorUsername?: string; trashed?: boolean } = {},
  actorConnectionId?: string,
) {
  const deleteMsg = {
    type: "note:deleted" as const,
    noteId,
    actorConnectionId: actorConnectionId || null,
    ...payload,
  };
  console.log("[realtime] broadcastNoteDeleted", {
    noteId,
    actorUserId: payload.actorUserId,
    trashed: payload.trashed,
    actorConnectionId,
  });
  broadcastRoom(`note:${noteId}`, deleteMsg, actorConnectionId);
  if (payload.actorUserId) broadcastToUser(payload.actorUserId, deleteMsg);
}

export function broadcastNotesDeleted(
  noteIds: string[],
  payload: { actorUserId: string; workspaceId?: string; trashed?: boolean },
) {
  if (noteIds.length === 0) return;
  const message = {
    type: "notes:deleted",
    noteIds,
    actorUserId: payload.actorUserId,
    workspaceId: payload.workspaceId || null,
    trashed: payload.trashed ?? false,
  } as const;

  // The actor needs exact IDs to update optimistic local state. Other workspace
  // members receive only a generic refresh signal because deleted nodes may no
  // longer be resolvable for an after-the-fact ACL check.
  broadcastToUser(payload.actorUserId, message);
  if (payload.workspaceId) {
    broadcastRoom(`workspace:${payload.workspaceId}`, {
      type: "workspace:updated",
      workspaceId: payload.workspaceId,
      kind: "note:deleted",
    });
  }
}

export function broadcastYjsUpdate(noteId: string, updateBase64: string) {
  broadcastRoom(`note:${noteId}`, {
    type: "y:update",
    noteId,
    update: updateBase64,
    actorConnectionId: null,
    actorUserId: "server",
  });
}
onServerYjsUpdate(broadcastYjsUpdate);
onYjsTextSaved((noteId, saved) => broadcastRoom(`note:${noteId}`, { type: "y:persisted", noteId, ...saved }));

export function broadcastWorkspaceUpdated(
  workspaceId: string,
  payload: {
    kind:
      | "member:joined"
      | "member:left"
      | "member:updated"
      | "note:created"
      | "note:deleted"
      | "notebook:updated";
    [k: string]: any;
  },
) {
  const room = `workspace:${workspaceId}`;
  const set = rooms.get(room);
  if (!set) return;
  const noteId = typeof payload.noteId === "string" ? payload.noteId : null;
  const notebookId = typeof payload.notebookId === "string" ? payload.notebookId : null;
  const noteIds = Array.isArray(payload.noteIds)
    ? payload.noteIds.filter((id: unknown): id is string => typeof id === "string")
    : null;

  for (const cid of Array.from(set)) {
    const client = clients.get(cid);
    if (!client) continue;
    if (!canJoinWorkspaceRoom(workspaceId, client.info.userId)) {
      leaveRoom(cid, room);
      continue;
    }
    let detailedPayload: Record<string, any> | null = payload;
    if (noteId && !canJoinNoteRoom(noteId, client.info.userId)) detailedPayload = null;
    if (notebookId && !canJoinNotebookResource(notebookId, client.info.userId)) detailedPayload = null;
    if (noteIds) {
      const visibleIds = noteIds.filter((id) => canJoinNoteRoom(id, client.info.userId));
      detailedPayload = visibleIds.length > 0 ? { ...payload, noteIds: visibleIds } : null;
    }
    send(client.ws, detailedPayload
      ? { type: "workspace:updated", workspaceId, ...detailedPayload }
      : { type: "workspace:updated", workspaceId, kind: payload.kind });
  }
}

export function broadcastToUser(userId: string, msg: ServerMessage) {
  let outgoing: ServerMessage | null = null;
  let serialized: string | null = null;
  for (const [cid, client] of clients.entries()) {
    if (client.info.userId !== userId) continue;
    if (!outgoing) {
      outgoing = hideLockedNoteText(msg);
      serialized = JSON.stringify(outgoing);
    }
    send(client.ws, outgoing, cid, serialized!);
  }
}

export function getRealtimeStats() {
  return {
    clients: clients.size,
    rooms: rooms.size,
    droppedEphemeralFrames,
    backpressureClosed,
    roomDetails: Array.from(rooms.entries()).map(([name, set]) => ({
      name,
      size: set.size,
    })),
  };
}

export function disconnectUser(
  userId: string,
  reason: "account_disabled" | "account_deleted" | "password_reset" | "session_revoked",
) {
  for (const [cid, client] of clients.entries()) {
    if (client.info.userId !== userId) continue;
    try { send(client.ws, { type: "force-logout", reason }); } catch {}
    try { client.ws.close(4401, reason); } catch {}
    cleanupClient(cid);
  }
}

export async function shutdownRealtime(): Promise<void> {
  try {
    await yFlushAll();
  } catch (e) {
    console.warn("[shutdown] yFlushAll error:", e);
  }
}
