/**
 * Phase 3: Y.js Provider（复用自有 WebSocket 通道）
 * ----------------------------------------------------------------
 * 职责：
 *   1. 维护一个 Y.Doc + Awareness，供 CodeMirror 的 yCollab 扩展绑定
 *   2. 监听 Y.Doc / Awareness 的本地 update，通过 realtime 单例发出
 *   3. 监听 realtime 的 y:* 事件，applyUpdate 回本地 Doc/Awareness
 *   4. IndexedDB 持久化：断网/刷新不丢字；按服务器/用户/笔记隔离
 *   5. 断线后根据服务端 stateVector 自动补传本地缺失 update
 *   6. 每次 update 必须收到服务端持久化 ACK 才能进入 saved 状态
 *   7. 没送到的笔记登记在本机，重启后由 yjsUnsentDelivery 补送，不必等用户再打开它
 */

import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import { IndexeddbPersistence } from "y-indexeddb";
import { withoutInternalMarkdownMarkers } from "./markdownUserContent";
import { realtime, base64ToUint8 } from "./realtime";
import { replaceSharedText } from "./textChanges";
import { getYjsPersistenceName } from "./yjsPersistenceName";
import { forgetUnsentCollab, hasUnsentCollab, markCollabDelivered, rememberUnsentCollab } from "./yjsUnsentNotes";
import {
  createYjsOperationId,
  encodeMissingYjsUpdate,
  isYjsUploadReady,
  YjsDurabilityTracker,
  type YjsDurabilitySnapshot,
  type YjsMarkSentOptions,
} from "./yjsDurability";

export { getYjsPersistenceName };

export interface ProviderUser {
  userId: string;
  username: string;
  color?: string;
}

export type ProviderStatus = "connecting" | "syncing" | "synced" | "disconnected";
export type ProviderDurabilityState = YjsDurabilitySnapshot;
/** 服务器把共享正文写回了笔记。 */
export interface PersistedNoteText {
  version: number;
  updatedAt?: string;
}
interface YSyncMessage {
  state: string;
  permission?: unknown;
  followsNotes?: unknown;
  persistedAt?: unknown;
}
type ProviderEvent = "status" | "synced" | "durability" | "persisted" | "restored" | "closed";

type Listener = (payload: any) => void;

const MAX_UPDATE_BYTES = 1 * 1024 * 1024;
const MAX_PENDING_UPDATES = 500;
const ACK_TIMEOUT_MS = 12_000;
/** 出错后重连的间隔，一直不成功就逐次加倍。 */
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** 送到以后，等服务器把正文写回笔记再撤掉登记；早先的服务器不会说写回了没有，最多等这么久。 */
const WRITE_BACK_WAIT_MS = 5_000;
/** 本机有没送出的修改时，等服务器多久就先用本机这份。 */
const LOCAL_COPY_WAIT_MS = 1_500;
const providers = new WeakMap<Y.Doc, NowenYjsProvider>();
/** 正在用的 provider。同一连接上一篇笔记只能有一个：先离开的会把后来的也带出房间。 */
const providersInUse = new Map<string, NowenYjsProvider>();

/** 这篇笔记正开着，由它自己的 provider 收发。 */
export const isCollabNoteOpen = (noteId: string): boolean => providersInUse.has(noteId);

/** 负责收发这份共享文档的 provider。 */
export const getYjsProvider = (doc: Y.Doc): NowenYjsProvider | undefined => providers.get(doc);

export class NowenYjsProvider {
  readonly noteId: string;
  readonly doc: Y.Doc;
  readonly awareness: Awareness;

  private user: ProviderUser;
  private status: ProviderStatus = "connecting";
  private joined = false;
  private serverPermission: "read" | "comment" | "write" | "manage" | null | undefined;
  private destroyed = false;
  private hasEverSynced = false;

  private listeners = new Map<string, Set<Listener>>();
  private unsubscribers: Array<() => void> = [];

  private idbPersistence: IndexeddbPersistence | null = null;
  private idbSynced = false;
  /** 服务器的内容先到了，等本机副本读出来再合。 */
  private heldSync: YSyncMessage | null = null;
  private serverSynced = false;
  private serverStateVector: Uint8Array | null = null;
  private serverPersistedAt: string | null = null;

  /** Memory queue is only an optimization; IndexedDB + state-vector reconciliation is authoritative. */
  private pendingUpdates: Uint8Array[] = [];
  private durability = new YjsDurabilityTracker();
  private ackTimers = new Map<string, number>();
  private readonly persistenceName: string;
  private readonly inBackground: boolean;
  private serverFollowsNotes = false;
  private localCopyOffered = false;
  private localCopyTimer: number | undefined;
  private retryTimer: number | undefined;
  private retryDelay = RETRY_MIN_MS;
  private unsent: boolean;
  private forgetTimer: number | undefined;

  /** inBackground：只补送修改，不出现在别人的在线名单里；同一篇笔记打开时自动让位。 */
  constructor(noteId: string, user: ProviderUser, existingDoc?: Y.Doc, { inBackground = false } = {}) {
    this.noteId = noteId;
    this.user = user;
    this.doc = existingDoc || new Y.Doc();
    this.awareness = new Awareness(this.doc);
    this.inBackground = inBackground;
    this.persistenceName = getYjsPersistenceName(noteId, user.userId);
    this.unsent = hasUnsentCollab(this.persistenceName);
    providers.set(this.doc, this);
    const current = providersInUse.get(noteId);
    if (current?.inBackground) current.destroy();
    providersInUse.set(noteId, this);

    this.awareness.setLocalState(inBackground ? null : {
      user: {
        id: user.userId,
        name: user.username,
        color: user.color || stringToColor(user.userId),
      },
    });

    this.bindListeners();
    this.initIndexedDb();

    if (realtime.isOpen()) this.sendJoinAndSync();
    else realtime.connect();
  }

  getStatus(): ProviderStatus {
    return this.status;
  }

  getDurabilityState(): ProviderDurabilityState {
    return this.durability.getSnapshot();
  }

  isSyncedOnce(): boolean {
    return this.hasEverSynced;
  }

  /** 别处改了正文时，服务器会把它并进共享文档；早先的服务器不会。 */
  followsNotes(): boolean {
    return this.serverFollowsNotes;
  }

  /** 写过的字还没送到，或者送到了还没写回笔记，这时列表和离线副本都还是旧的。 */
  hasUnsettledText(): boolean {
    return this.unsent;
  }

  requestResync() {
    if (this.destroyed) return;
    this.clearAllAckTimers();
    this.emitDurability(this.durability.markDisconnected());
    this.sendJoinAndSync();
  }

  /** 等手里的修改都送到服务器；没送成时返回 false，修改仍留在本机。 */
  deliver(limitMs: number): Promise<boolean> {
    if (this.getDurabilityState().status === "saved") return Promise.resolve(true);
    if (this.hasEverSynced) this.requestResync();
    return new Promise((resolve) => {
      const stops: Array<() => void> = [];
      const finish = (delivered: boolean) => {
        window.clearTimeout(timer);
        stops.forEach((stop) => stop());
        resolve(delivered);
      };
      const timer = window.setTimeout(() => finish(false), limitMs);
      stops.push(this.on("durability", ({ status }: ProviderDurabilityState) => {
        if (status === "saved") finish(true);
        else if (status === "error") finish(false);
      }), this.on("closed", () => finish(false)));
    });
  }

  on(type: ProviderEvent, listener: Listener): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);

    if (type === "synced" && this.hasEverSynced) {
      try { listener(true); } catch { /* ignore */ }
    } else if (type === "durability") {
      try { listener(this.getDurabilityState()); } catch { /* ignore */ }
    } else if (type === "restored" && this.localCopyOffered) {
      try { listener(true); } catch { /* ignore */ }
    }
    return () => set!.delete(listener);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearAllAckTimers();
    window.clearTimeout(this.localCopyTimer);
    window.clearTimeout(this.retryTimer);
    window.clearTimeout(this.forgetTimer);
    if (!this.inBackground && this.getDurabilityState().dirty) rememberUnsentCollab(this.persistenceName, this.noteId);
    if (providersInUse.get(this.noteId) === this) providersInUse.delete(this.noteId);
    try {
      const clientIds = [this.awareness.clientID];
      const update = encodeAwarenessUpdate(this.awareness, clientIds);
      realtime.yAwareness(this.noteId, update);
    } catch { /* ignore */ }
    try { realtime.yLeave(this.noteId); } catch {}
    for (const off of this.unsubscribers) {
      try { off(); } catch {}
    }
    this.unsubscribers = [];
    this.awareness.destroy();
    if (this.idbPersistence) {
      try { this.idbPersistence.destroy(); } catch {}
      this.idbPersistence = null;
    }
    this.emit("closed", true);
  }

  private initIndexedDb() {
    try {
      this.idbPersistence = new IndexeddbPersistence(this.persistenceName, this.doc);
      this.idbPersistence.once("synced", () => {
        this.idbSynced = true;
        if (this.heldSync) this.applyServerSync(this.heldSync);
        this.offerLocalCopy(navigator.onLine === false ? 0 : LOCAL_COPY_WAIT_MS);
      });
    } catch (e) {
      console.warn("[yjs-provider] IndexedDB init failed:", e);
      this.idbPersistence = null;
      this.idbSynced = true;
      this.maybePushLocalDiff();
      this.maybeFinalizeSyncedStatus();
    }
  }

  /** 服务器迟迟没有回应、本机又留着没送出的修改时，先把本机这份给编辑器，免得看不到自己写过的字。 */
  private offerLocalCopy(wait: number) {
    if (this.destroyed || this.hasEverSynced || !this.unsent) return;
    this.localCopyTimer = window.setTimeout(() => {
      if (this.hasEverSynced) return;
      this.localCopyOffered = true;
      this.emit("restored", true);
    }, wait);
  }

  private isLocalPersistenceReady(): boolean {
    return !this.idbPersistence || this.idbSynced;
  }

  private isUploadReady(): boolean {
    if (!this.canUpload()) return false;
    return isYjsUploadReady({
      socketOpen: realtime.isOpen(),
      joined: this.joined,
      serverSynced: this.serverSynced,
      localPersistenceReady: this.isLocalPersistenceReady(),
    });
  }

  private canUpload(): boolean {
    // Older servers do not advertise a permission; they still authorize each update.
    return this.serverPermission === undefined || this.serverPermission === "write" || this.serverPermission === "manage";
  }

  private acceptPermission(permission: unknown): void {
    if (permission !== null && permission !== "read" && permission !== "comment"
      && permission !== "write" && permission !== "manage") return;
    const before = this.serverPermission;
    this.serverPermission = permission;
    if (!this.canUpload()) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      this.clearAllAckTimers();
      // Keep all local pending text and IndexedDB. A denied change is not an ACK.
      if (this.getDurabilityState().dirty || this.unsent) {
        this.emitDurability(this.durability.fail(null, "forbidden"));
      }
    }
    if (permission === null) {
      this.joined = false;
      this.heldSync = null;
      this.serverSynced = false;
      this.serverStateVector = null;
      this.setStatus("disconnected");
    } else if (before === null || ((before === "read" || before === "comment") && this.canUpload())) {
      // Re-establish the authoritative baseline before replaying retained edits.
      this.sendJoinAndSync();
    }
  }

  private maybeFinalizeSyncedStatus() {
    if (!this.serverSynced || !this.isLocalPersistenceReady()) return;
    this.setStatus("synced");
  }

  private bindListeners() {
    const docUpdateHandler = (update: Uint8Array, origin: any) => {
      if (origin === this) return;
      if (this.idbPersistence && origin === this.idbPersistence) return;

      if (update.byteLength > MAX_UPDATE_BYTES) {
        console.warn(`[yjs-provider] local update too large (${update.byteLength}), preserved locally only`);
        this.emitDurability(this.durability.fail(null, "too_large"));
        return;
      }

      this.emitDurability(this.durability.markLocalChange());
      // During join/rejoin the server baseline or IndexedDB baseline may still be
      // incomplete. Queue edits until both are known, then upload one exact diff.
      if (!this.isUploadReady()) {
        this.enqueuePending(update);
        return;
      }
      this.sendDurableUpdate(update, { localChanges: 1 });
    };
    this.doc.on("update", docUpdateHandler);
    this.unsubscribers.push(() => this.doc.off("update", docUpdateHandler));

    const awarenessUpdateHandler = (
      { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
      origin: any,
    ) => {
      if (origin === "remote") return;
      const changedClients = added.concat(updated, removed);
      if (changedClients.length === 0 || !realtime.isOpen()) return;
      try {
        const update = encodeAwarenessUpdate(this.awareness, changedClients);
        realtime.yAwareness(this.noteId, update);
      } catch (e) {
        console.warn("[yjs-provider] awareness encode failed:", e);
      }
    };
    this.awareness.on("update", awarenessUpdateHandler);
    this.unsubscribers.push(() => this.awareness.off("update", awarenessUpdateHandler));

    const offSync = realtime.on("y:sync", (msg: any) => {
      if (msg.noteId !== this.noteId) return;
      if (!msg.state) {
        console.warn(`[yjs-provider] y:sync for ${this.noteId} has no state payload`);
        return;
      }
      if (this.destroyed) return;
      if (msg.permission === null) return;
      if (msg.permission === "read" || msg.permission === "comment"
          || msg.permission === "write" || msg.permission === "manage") {
        this.serverPermission = msg.permission;
      }
      // 本机副本还没读出来：等两边都在手里再合，才看得出是不是同一份文字。
      if (this.isLocalPersistenceReady()) this.applyServerSync(msg);
      else this.heldSync = msg;
    });
    this.unsubscribers.push(offSync);

    const offStep2 = realtime.on("y:sync-step2", (msg: any) => {
      if (msg.noteId !== this.noteId || !msg.update || this.serverPermission === null) return;
      try {
        const update = base64ToUint8(msg.update);
        Y.applyUpdate(this.doc, update, this);
      } catch (e) {
        console.warn("[yjs-provider] applyStep2 failed:", e);
      }
    });
    this.unsubscribers.push(offStep2);

    const offUpdate = realtime.on("y:update", (msg: any) => {
      if (msg.noteId !== this.noteId || !msg.update || this.serverPermission === null) return;
      try {
        const update = base64ToUint8(msg.update);
        Y.applyUpdate(this.doc, update, this);
      } catch (e) {
        console.warn("[yjs-provider] applyUpdate failed:", e);
      }
    });
    this.unsubscribers.push(offUpdate);

    const offAck = realtime.on("y:ack", (msg: any) => {
      if (msg.noteId !== this.noteId || typeof msg.operationId !== "string") return;
      this.clearAckTimer(msg.operationId);
      const persistedAt = typeof msg.persistedAt === "string"
        ? msg.persistedAt
        : new Date().toISOString();
      this.emitDurability(this.durability.acknowledge(msg.operationId, persistedAt));
    });
    this.unsubscribers.push(offAck);

    const offPersisted = realtime.on("y:persisted", (msg: { noteId?: string; version?: unknown; updatedAt?: string }) => {
      if (msg.noteId !== this.noteId || typeof msg.version !== "number") return;
      const saved: PersistedNoteText = { version: msg.version, updatedAt: msg.updatedAt };
      this.emit("persisted", saved);
      if (this.unsent && !this.getDurabilityState().dirty) this.forgetUnsent();
    });
    this.unsubscribers.push(offPersisted);

    const offAwareness = realtime.on("y:awareness", (msg: any) => {
      if (msg.noteId !== this.noteId || !msg.update || this.serverPermission === null) return;
      try {
        const update = base64ToUint8(msg.update);
        applyAwarenessUpdate(this.awareness, update, "remote");
      } catch (e) {
        console.warn("[yjs-provider] applyAwareness failed:", e);
      }
    });
    this.unsubscribers.push(offAwareness);

    const offOpen = realtime.on("open", () => {
      if (!this.destroyed) this.sendJoinAndSync();
    });
    this.unsubscribers.push(offOpen);

    const offClose = realtime.on("close", () => {
      if (this.destroyed) return;
      this.joined = false;
      this.heldSync = null;
      this.serverSynced = false;
      this.serverStateVector = null;
      this.clearAllAckTimers();
      this.emitDurability(this.durability.markDisconnected());
      this.setStatus("disconnected");
    });
    this.unsubscribers.push(offClose);

    const offPermission = realtime.on("note:permission-changed", (msg: unknown) => {
      if (typeof msg === "object" && msg !== null && "noteId" in msg && msg.noteId === this.noteId
        && "permission" in msg) this.acceptPermission(msg.permission);
    });
    this.unsubscribers.push(offPermission);

    const offPermissionsChanged = realtime.on("workspace:permissions-changed", () => {
      // The revoked room no longer receives content events. A committed ACL change
      // may grant back access, but only a new server join can authorize recovery.
      if (this.serverPermission === null && realtime.isOpen()) this.sendJoinAndSync();
    });
    this.unsubscribers.push(offPermissionsChanged);

    const offError = realtime.on("error", (msg: any) => {
      if (msg.noteId !== this.noteId) return;
      const operationId = typeof msg.operationId === "string" ? msg.operationId : null;
      if (operationId) this.clearAckTimer(operationId);
      const code = typeof msg.code === "string" ? msg.code : "server_error";
      this.emitDurability(this.durability.fail(operationId, code));
      if (code === "forbidden" && this.serverPermission !== undefined) {
        // A current server explicitly reports revoked/downgraded access. Older
        // servers do not send permission frames; keep their paced compatibility retry.
        if (this.canUpload()) this.acceptPermission("read");
        return;
      }

      // Transient failures remain recoverable from IndexedDB. Rejoin to compare
      // state vectors and resend only the missing diff. Oversize updates require
      // explicit user action and must not loop forever.
      if (code !== "too_large" && this.canUpload() && this.retryTimer === undefined) {
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = undefined;
          this.requestResync();
        }, this.retryDelay);
        this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS);
      }
    });
    this.unsubscribers.push(offError);
  }

  private applyServerSync(msg: YSyncMessage) {
    this.heldSync = null;
    try {
      const state = base64ToUint8(msg.state);
      const text = this.doc.getText("content");
      const mine = text.toString();
      let theirs: string;
      const serverDoc = new Y.Doc();
      try {
        Y.applyUpdate(serverDoc, state);
        this.serverStateVector = Y.encodeStateVector(serverDoc);
        theirs = serverDoc.getText("content").toString();
      } finally {
        serverDoc.destroy();
      }
      Y.applyUpdate(this.doc, state, this);
      // 早先的版本把断网写的字从协同和普通保存各送一次：两边明明一样，合起来却多出一遍。
      if (text.toString() !== theirs && withoutInternalMarkdownMarkers(mine) === withoutInternalMarkdownMarkers(theirs)) {
        replaceSharedText(text, theirs);
      }
      this.serverSynced = true;
      this.serverFollowsNotes = msg.followsNotes === true;
      this.serverPersistedAt = typeof msg.persistedAt === "string"
        ? msg.persistedAt
        : new Date().toISOString();
    } catch (e) {
      console.warn("[yjs-provider] applySync failed:", e);
      this.emitDurability(this.durability.fail(null, "sync_invalid"));
      return;
    }

    // Keep the original server->client diff request for compatibility, then
    // independently send the client->server missing diff.
    this.sendSyncStep1();
    this.maybePushLocalDiff();
    this.maybeFinalizeSyncedStatus();

    try {
      const update = encodeAwarenessUpdate(this.awareness, [this.awareness.clientID]);
      realtime.yAwareness(this.noteId, update);
    } catch { /* 在线状态送不出去不影响正文 */ }
  }

  private sendJoinAndSync() {
    if (this.destroyed) return;
    this.heldSync = null;
    this.serverSynced = false;
    this.serverStateVector = null;
    this.setStatus("connecting");
    const ok = realtime.yJoin(this.noteId);
    this.joined = ok;
    if (ok) {
      this.setStatus("syncing");
      const joinedAt = Date.now();
      window.setTimeout(() => {
        if (this.destroyed || this.serverSynced) return;
        console.warn(
          `[yjs-provider] ${this.noteId} waiting for y:sync for ${Date.now() - joinedAt}ms`,
        );
      }, 5_000);
    }
  }

  private sendSyncStep1() {
    if (this.destroyed || !this.joined) return;
    try {
      realtime.ySyncStep1(this.noteId, Y.encodeStateVector(this.doc));
    } catch (e) {
      console.warn("[yjs-provider] sendSyncStep1 failed:", e);
    }
  }

  /**
   * Once both server state and IndexedDB state are loaded, compute the exact
   * client-only diff. This is the recovery path for updates created before a
   * refresh, while offline, or before the previous process received an ACK.
   */
  private maybePushLocalDiff() {
    if (this.destroyed || !this.canUpload() || !this.serverSynced || !this.serverStateVector) return;
    if (!this.isLocalPersistenceReady()) return;

    this.pendingUpdates = [];
    let missing: Uint8Array | null = null;
    try {
      missing = encodeMissingYjsUpdate(this.doc, this.serverStateVector);
    } catch (e) {
      console.warn("[yjs-provider] encode local missing diff failed:", e);
      this.emitDurability(this.durability.fail(null, "diff_failed"));
      return;
    }

    if (missing) {
      // IDB-restored changes do not emit normal local update events. Register a
      // synthetic local unit, then declare that this state-vector diff covers
      // every local-only change known by the tracker.
      this.emitDurability(this.durability.markLocalChange());
      this.sendDurableUpdate(missing, { coversAllLocalChanges: true });
      return;
    }

    this.emitDurability(
      this.durability.markServerBaseline(this.serverPersistedAt || new Date().toISOString()),
    );
  }

  private sendDurableUpdate(
    update: Uint8Array,
    options: YjsMarkSentOptions = { localChanges: 1 },
  ) {
    if (update.byteLength > MAX_UPDATE_BYTES) {
      this.emitDurability(this.durability.fail(null, "too_large"));
      return;
    }
    if (!this.isUploadReady()) {
      this.enqueuePending(update);
      return;
    }

    const operationId = createYjsOperationId(this.noteId);
    this.emitDurability(this.durability.markSent(operationId, options));
    const sent = realtime.yUpdate(this.noteId, update, operationId);
    if (!sent) {
      this.enqueuePending(update);
      this.emitDurability(this.durability.markDisconnected());
      return;
    }

    const timer = window.setTimeout(() => {
      if (!this.ackTimers.has(operationId) || this.destroyed) return;
      this.ackTimers.delete(operationId);
      this.emitDurability(this.durability.fail(operationId, "ack_timeout"));
      this.requestResync();
    }, ACK_TIMEOUT_MS);
    this.ackTimers.set(operationId, timer);
  }

  private enqueuePending(update: Uint8Array) {
    if (this.pendingUpdates.length >= MAX_PENDING_UPDATES) {
      try {
        this.pendingUpdates = [Y.mergeUpdates(this.pendingUpdates)];
      } catch {
        this.pendingUpdates = this.pendingUpdates.slice(-Math.floor(MAX_PENDING_UPDATES / 2));
      }
    }
    this.pendingUpdates.push(update);
  }

  /** Backward-compatible fallback when a server does not provide a usable baseline. */
  private flushPendingUpdates() {
    if (this.pendingUpdates.length === 0 || !this.isUploadReady()) return;
    const representedLocalChanges = this.pendingUpdates.length;
    let payload: Uint8Array;
    try {
      payload = this.pendingUpdates.length === 1
        ? this.pendingUpdates[0]
        : Y.mergeUpdates(this.pendingUpdates);
    } catch (e) {
      console.warn("[yjs-provider] mergeUpdates failed:", e);
      return;
    }
    this.pendingUpdates = [];
    this.sendDurableUpdate(payload, { localChanges: representedLocalChanges });
  }

  private clearAckTimer(operationId: string) {
    const timer = this.ackTimers.get(operationId);
    if (timer != null) window.clearTimeout(timer);
    this.ackTimers.delete(operationId);
  }

  private clearAllAckTimers() {
    for (const timer of this.ackTimers.values()) window.clearTimeout(timer);
    this.ackTimers.clear();
  }

  private emitDurability(snapshot: ProviderDurabilityState) {
    if (snapshot.dirty) {
      window.clearTimeout(this.forgetTimer);
      this.forgetTimer = undefined;
      if (!this.unsent) rememberUnsentCollab(this.persistenceName, this.noteId);
      this.unsent = true;
      markCollabDelivered(this.persistenceName, false);
    } else if (snapshot.status === "saved") {
      this.retryDelay = RETRY_MIN_MS;
      if (this.unsent) markCollabDelivered(this.persistenceName, true);
      if (this.unsent && this.forgetTimer === undefined) {
        this.forgetTimer = window.setTimeout(() => this.forgetUnsent(), WRITE_BACK_WAIT_MS);
      }
    }
    this.emit("durability", snapshot);
  }

  private forgetUnsent() {
    window.clearTimeout(this.forgetTimer);
    this.forgetTimer = undefined;
    this.unsent = false;
    forgetUnsentCollab(this.persistenceName);
  }

  private emit(type: ProviderEvent, payload: unknown) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) try { listener(payload); } catch { /* 一个监听出错不影响其他监听 */ }
  }

  private setStatus(next: ProviderStatus) {
    if (this.status === next) return;
    const prev = this.status;
    this.status = next;
    if (typeof window !== "undefined" && (window as any).__NOWEN_DEBUG_Y__) {
      console.debug(`[yjs-provider] status ${prev} → ${next} for ${this.noteId}`);
    }
    this.emit("status", next);
    if (next === "synced") {
      this.hasEverSynced = true;
      this.emit("synced", true);
    }
  }
}

export function stringToColor(s: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = (hash * 0x01000193) >>> 0;
  }
  const hue = hash % 360;
  return `hsl(${hue}, 65%, 55%)`;
}
