/**
 * Phase 2: 实时协作 WebSocket 客户端
 *
 * 职责：
 *   - 与后端 /ws 建立单例连接（自动重连、指数退避）
 *   - 维护房间订阅，断线重连后自动恢复
 *   - 提供 EventTarget 风格的订阅/广播，业务层用 on()/off() 消费
 *   - 对外暴露 presence/editing/cursor/subscribe 四类客户端消息
 *
 * 设计取舍：
 *   - 不使用 socket.io 等重量级库，自己实现够用即可
 *   - 所有消息走 JSON，不做二进制压缩（20 人规模足够）
 *   - Presence 走服务端权威（Hub 汇总后广播），客户端只发 intent
 */

import { getBaseUrl, getServerUrl } from "@/lib/api/connection";
import * as authSession from "@/lib/authSession";
import {
  getResolvedWebSocketUrl,
  inferBrowserServerBaseUrl,
  isNativeClientRuntime,
  normalizeServerBaseUrl,
} from "@/lib/serverUrl";
import { SERVER_ENDPOINT_CHANGED_EVENT } from "@/lib/serverEndpointState";
import { isAndroidNativeRuntime, isMobileLocalMode, requestMobileAccountLogin } from "@/lib/mobileLocalMode";
import { isMobileSyncEnabled, MOBILE_SYNC_SETTINGS_CHANGED_EVENT } from "@/lib/mobileSyncStatus";
import { reloadApp } from "./nativeRuntimeReload";

type Listener = (payload: any) => void;

function isJwtExpiredOrNearExpiry(token: string | null | undefined, skewSeconds = 15): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded)) as { exp?: unknown };
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) return false;
    return payload.exp * 1000 <= Date.now() + skewSeconds * 1000;
  } catch {
    return false;
  }
}

function getAuthSessionFn<K extends keyof typeof authSession>(key: K): (typeof authSession)[K] | null {
  try {
    const candidate = authSession[key];
    return typeof candidate === "function" ? candidate : null;
  } catch {
    return null;
  }
}

const WS_PATH = "/ws";
const RECONNECT_MIN_DELAY = 1000;
const RECONNECT_MAX_DELAY = 30_000;
const HEARTBEAT_INTERVAL_MS = 25_000; // 略短于后端 30s，保证活跃

class RealtimeClient {
  private ws: WebSocket | null = null;
  private listeners = new Map<string, Set<Listener>>();
  private subscribedRooms = new Set<string>();
  private pendingSubs = new Set<string>();
  private connectionId: string | null = null;
  /**
   * 服务端在 "connected" 首帧里告知的当前用户 userId。
   * 给 useRealtimeNote 之类的消费方提供"零等待"的 selfUserId——避免走 /api/me
   * 异步拉取的窗口期内把自己的 presence / note:updated 也当成别人处理，
   * 导致"我在编辑时出现 XX 正在编辑 / XX 更新了笔记"的误提示。
   */
  private selfUserId: string | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectAttempts = 0;
  private manualClosed = false;
  private connecting = false;
  private connectEpoch = 0;
  /** 最近一次 presence intent，重连后自动重放 */
  private lastPresence: { noteId: string | null; editing: boolean } = {
    noteId: null,
    editing: false,
  };

  /**
   * 解析 WebSocket URL：
   *   - Android 设备本地模式：明确禁用实时协作网络层；即使保留了账号 token，
   *     也不能因为旧 token 仍在 localStorage 就偷偷连回服务器。
   *   - 客户端与 REST 请求用同一个地址：桌面端的本机地址由主进程随页面注入，
   *     直接进入本机空间的用户从未保存过地址，端口变化后保存的也只是上次的端口
   *   - 其他模式优先用自定义 server URL（nowen-server-url）
   *   - 否则根据当前页面 origin 推断
   */
  private resolveWsUrl(): string | null {
    if (import.meta.env.VITE_NOWEN_CLOUDFLARE === "1") return null;
    if (isMobileLocalMode()) return null;
    if (isAndroidNativeRuntime() && !isMobileSyncEnabled()) return null;
    const token = localStorage.getItem("nowen-token");
    if (!token) return null;

    const serverUrl = isNativeClientRuntime()
      ? getServerUrl()
      : normalizeServerBaseUrl(localStorage.getItem("nowen-server-url")) || inferBrowserServerBaseUrl();
    let origin: string;
    if (serverUrl) {
      origin = serverUrl.replace(/\/+$/, "");
    } else if (typeof window !== "undefined") {
      origin = window.location.origin;
    } else {
      return null;
    }
    const resolvedWebSocketUrl = getResolvedWebSocketUrl(origin)
      || `${origin.replace(/^http/, "ws")}${WS_PATH}`;
    return `${resolvedWebSocketUrl}?token=${encodeURIComponent(token)}`;
  }

  connect() {
    if (this.connecting || (this.ws && this.ws.readyState === WebSocket.OPEN)) return;
    const initialUrl = this.resolveWsUrl();
    if (!initialUrl) return;

    this.manualClosed = false;
    this.connecting = true;
    const epoch = ++this.connectEpoch;
    const token = localStorage.getItem("nowen-token");
    const refreshToken = localStorage.getItem("nowen-refresh-token");
    const refreshFn = isJwtExpiredOrNearExpiry(token) && refreshToken
      ? getAuthSessionFn("refreshAccessToken")
      : null;
    if (refreshFn) {
      void refreshFn(getBaseUrl())
        .then(() => {
          if (this.manualClosed || this.connectEpoch !== epoch) return;
          const refreshedUrl = this.resolveWsUrl();
          if (!refreshedUrl) {
            this.connecting = false;
            return;
          }
          this.openSocket(refreshedUrl, epoch);
        })
        .catch(() => {
          if (this.connectEpoch !== epoch) return;
          this.connecting = false;
          if (!this.manualClosed && localStorage.getItem("nowen-token")) this.scheduleReconnect();
        });
      return;
    }
    this.openSocket(initialUrl, epoch);
  }

  private openSocket(url: string, epoch: number) {
    if (this.manualClosed || this.connectEpoch !== epoch) return;
    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener("open", () => {
        if (this.ws !== ws) return;
        this.connecting = false;
        this.reconnectAttempts = 0;
        // 重订所有房间
        for (const room of this.subscribedRooms) {
          this.sendRaw({ type: "subscribe", room });
        }
        // 重放 presence
        if (this.lastPresence.noteId) {
          this.sendRaw({
            type: "presence",
            noteId: this.lastPresence.noteId,
            editing: this.lastPresence.editing,
          });
        }
        this.startHeartbeat();
        this.emit("open", {});
      });

      ws.addEventListener("message", (ev) => {
        if (this.ws !== ws) return;
        let msg: any;
        try {
          msg = JSON.parse(typeof ev.data === "string" ? ev.data : "");
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object") return;
        // connected 是第一个消息，保存 connectionId 与 userId
        if (msg.type === "connected" && typeof msg.connectionId === "string") {
          this.connectionId = msg.connectionId;
          if (typeof msg.userId === "string" && msg.userId) {
            this.selfUserId = msg.userId;
            // 同步写入 localStorage，给依赖 localStorage 同步读的初始化逻辑用
            // （例如 EditorPane 的 selfUser 初始值、useRealtimeNote 的 SELF_USERID_CACHE_KEY）
            try { localStorage.setItem("nowen-self-userid", msg.userId); } catch {}
            if (typeof msg.username === "string" && msg.username) {
              try { localStorage.setItem("nowen-self-username", msg.username); } catch {}
            }
          }
        }
        // 服务器强制踢下线（账号被禁用/删除、密码被重置、会话被吊销）
        // 立即清本地 token 并刷新；emit 出去以便业务层可选择展示 toast。
        if (msg.type === "force-logout") {
          this.emit("force-logout", msg);
          this.manualClosed = true;
          try { this.ws?.close(); } catch {}
          if (typeof window !== "undefined") {
            // L10: 广播给其他 tab 一起下线（这里避免 import api.ts 产生循环依赖，手动内联 broadcast）
            try {
              if (isAndroidNativeRuntime()) requestMobileAccountLogin();
              getAuthSessionFn("clearAuthTokens")?.();
              localStorage.setItem("nowen-logout-broadcast", `${Date.now()}|force-logout`);
              localStorage.removeItem("nowen-logout-broadcast");
            } catch {}
            // 给 UI 一点时间显示 toast（业务层订阅 force-logout 可展示原因）
            setTimeout(() => void reloadApp(), 300);
          }
          return;
        }
        this.emit(msg.type, msg);
      });

      ws.addEventListener("close", () => {
        if (this.ws !== ws) return;
        this.connecting = false;
        this.connectionId = null;
        this.stopHeartbeat();
        this.emit("close", {});
        if (!this.manualClosed) this.scheduleReconnect();
      });

      ws.addEventListener("error", () => {
        // onclose 会随后触发，走同一条重连路径
      });
    } catch {
      this.connecting = false;
      this.scheduleReconnect();
    }
  }

  reconnectForEndpoint() {
    if (this.manualClosed || (!this.ws && !this.reconnectTimer && !this.connecting)) return;
    this.connectEpoch += 1;
    const old = this.ws;
    this.ws = null;
    this.connecting = false;
    this.connectionId = null;
    this.stopHeartbeat();
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    try { old?.close(); } catch { /* ignore */ }
    this.emit("close", {});
    // 保留房间和 presence，连接打开后沿用已有重放机制。
    this.connect();
  }

  disconnect(preserveSubscriptions = false) {
    this.connectEpoch += 1;
    this.connecting = false;
    this.manualClosed = true;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    if (!preserveSubscriptions) {
      this.subscribedRooms.clear();
      this.pendingSubs.clear();
    }
  }

  /** 页面从后台/休眠恢复可见时，若正在等待退避重连则立刻唤醒，避免滞留长达 30 秒。 */
  wakeFromBackground() {
    if (this.manualClosed || this.isOpen() || this.connecting) return;
    if (this.reconnectTimer === null) return;
    window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.connect();
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.manualClosed) return;
    this.reconnectAttempts++;
    const delay = Math.min(
      RECONNECT_MAX_DELAY,
      RECONNECT_MIN_DELAY * 2 ** Math.min(this.reconnectAttempts, 5),
    );
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      this.sendRaw({ type: "ping" });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /**
   * Returns true only when the frame was handed to an OPEN WebSocket.
   * Callers that need durability must still wait for a server ACK.
   */
  private sendRaw(msg: any): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  isConnecting(): boolean {
    return this.connecting;
  }

  /** 是否已连接（注意：断线期间也返回 false） */
  isOpen(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  getConnectionId(): string | null {
    return this.connectionId;
  }

  /**
   * 当前已连接会话的用户 id。
   * 来源优先级：WebSocket "connected" 帧 → localStorage 缓存。
   * 若 WS 尚未建立且无本地缓存，返回 null（调用方需做 null 兜底）。
   */
  getSelfUserId(): string | null {
    if (this.selfUserId) return this.selfUserId;
    try {
      const cached = localStorage.getItem("nowen-self-userid");
      if (cached) return cached;
    } catch {}
    return null;
  }

  /** 订阅房间：note:<id> 或 workspace:<id> */
  subscribe(room: string) {
    if (this.subscribedRooms.has(room)) return;
    this.subscribedRooms.add(room);
    if (this.isOpen()) {
      this.sendRaw({ type: "subscribe", room });
    } else {
      this.connect();
    }
  }

  unsubscribe(room: string) {
    if (!this.subscribedRooms.has(room)) return;
    this.subscribedRooms.delete(room);
    if (this.isOpen()) {
      this.sendRaw({ type: "unsubscribe", room });
    }
  }

  /** 声明当前在看哪篇笔记，是否处于编辑态 */
  setPresence(noteId: string | null, editing = false) {
    this.lastPresence = { noteId, editing };
    if (this.isOpen()) {
      this.sendRaw({ type: "presence", noteId, editing });
    } else {
      this.connect();
    }
  }

  /** 仅更新编辑态（不切换笔记） */
  setEditing(noteId: string, editing: boolean) {
    this.lastPresence = { ...this.lastPresence, editing };
    if (this.isOpen()) {
      this.sendRaw({ type: "editing", noteId, editing });
    }
  }

  sendCursor(noteId: string, cursor: { line?: number; ch?: number; selection?: string }) {
    if (this.isOpen()) {
      this.sendRaw({ type: "cursor", noteId, cursor });
    }
  }

  // -------- Phase 3: Y.js CRDT 消息 --------
  /** 订阅某笔记的 CRDT 房间；返回布尔表示是否已发出（未连通时返回 false，由调用方稍后重试） */
  yJoin(noteId: string): boolean {
    if (!this.isOpen()) {
      this.connect();
      return false;
    }
    return this.sendRaw({ type: "y:join", noteId });
  }

  yLeave(noteId: string): void {
    if (!this.isOpen()) return;
    this.sendRaw({ type: "y:leave", noteId });
  }

  /**
   * 发送 Y update（二进制 → base64）。返回 true 只表示帧已发出；
   * 内容是否安全落盘必须等待同 operationId 的 y:ack。
   */
  yUpdate(noteId: string, update: Uint8Array, operationId: string): boolean {
    if (!this.isOpen()) return false;
    return this.sendRaw({
      type: "y:update",
      noteId,
      operationId,
      update: uint8ToBase64(update),
    });
  }

  /** 发送 awareness update */
  yAwareness(noteId: string, update: Uint8Array): void {
    if (!this.isOpen()) return;
    this.sendRaw({ type: "y:awareness", noteId, update: uint8ToBase64(update) });
  }

  /** P2-#6：发送本地 stateVector，请求服务端侧的 diff */
  ySyncStep1(noteId: string, stateVector: Uint8Array): void {
    if (!this.isOpen()) return;
    this.sendRaw({
      type: "y:sync-step1",
      noteId,
      stateVector: uint8ToBase64(stateVector),
    });
  }

  // -------- 事件订阅 --------
  on(type: string, listener: Listener): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
    return () => this.off(type, listener);
  }

  off(type: string, listener: Listener) {
    const set = this.listeners.get(type);
    if (set) {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(type);
    }
  }

  /** 分发一条消息。服务端没带全内容、由本页自己读到后，也用它按原类型补发（见 lockedNoteListRefresh）。 */
  emit(type: string, payload: unknown) {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const l of set) {
      try { l(payload); } catch (e) { console.error("[realtime] listener error:", e); }
    }
  }
}

// 单例
export const realtime = new RealtimeClient();

if (typeof window !== "undefined") {
  window.addEventListener(MOBILE_SYNC_SETTINGS_CHANGED_EVENT, () => {
    if (!isAndroidNativeRuntime()) return;
    if (isMobileSyncEnabled()) realtime.connect();
    else realtime.disconnect(true);
  });
}

// 页面卸载时主动关闭，避免后端堆积连接
if (typeof window !== "undefined") {
  window.addEventListener(SERVER_ENDPOINT_CHANGED_EVENT, (event) => {
    const server = normalizeServerBaseUrl(localStorage.getItem("nowen-server-url"));
    if ((event as CustomEvent<{ serverUrl: string }>).detail.serverUrl === server) realtime.reconnectForEndpoint();
  });
  window.addEventListener("beforeunload", () => {
    realtime.disconnect();
  });
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") realtime.wakeFromBackground();
    });
  }
  // P0-3: 把当前 WebSocket 连接 id 暴露给 api.ts，让所有 REST 请求都能附带
  // X-Connection-Id 头。后端 broadcastNoteUpdated 据此排除发起者，避免
  // "自己保存触发 note:updated 又广播回自己"造成的输入回退误判。
  // 用 window 单向挂载（而非 import）规避潜在的循环依赖风险。
  (window as any).__nowenGetConnectionId = () => realtime.getConnectionId();
}

// --------- Phase 3: Base64 <-> Uint8Array（浏览器环境） ---------
export function uint8ToBase64(u8: Uint8Array): string {
  // 分块避免 call stack overflow（大 update 情况）
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < u8.length; i += CHUNK) {
    const chunk = u8.subarray(i, i + CHUNK);
    binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const u8 = new Uint8Array(len);
  for (let i = 0; i < len; i++) u8[i] = binary.charCodeAt(i);
  return u8;
}
