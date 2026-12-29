import {MarkdownBases,mergeNote} from "./markdownMerge";
import {applyConflictResolution} from "./resolve";
import { cleanupNoteDeletionFiles } from "./noteDeletion";
import { closeAgreedAssetConflicts, normalizeIncomingAssetMetadata, prepareAssetBaseline, receiveAssetMetadata } from "./assetOrganization";
import { reconcileTransferTags, includeTransferTagPredecessors } from "./transferTags";
import { resumeTransferTagRepair } from "../db/transferTagRepairMigration.js";
import { touchDevice } from "./device";
import type Database from "better-sqlite3";
import {
  SYNC_PERSONAL_SCOPE_KEY,
  SYNC_PUSH_MAX_MUTATIONS,
  SYNC_PUSH_MAX_PAYLOAD_BYTES,
  SYNC_SNAPSHOT_MAX_PAGE_SIZE,
  SYNC_SNAPSHOT_REBUILD_PAGE_SIZE,
  syncRetryDelayMs,
  syncSnapshotMaxPages,
} from "./constants";
import { SyncError, isRetryableSyncError, isSyncErrorCode, type SyncFailureDiagnostic } from "./errors";
import { classifyApplyFailure, diagnosticLogFields, redactEntityId } from "./diagnostics";
import { relinkNotebookParents } from "./notebookApply";
import {
  pullAttachmentBlobs,
  pushAttachmentBlobs,
  verifyAttachmentBlobs,
  type SyncBlobClient,
} from "./blob";
import { syncTaskBlobs } from "./taskBlobs";
import { syncDiaryBlobs } from "./diaryBlobs";
import { countWorkspaceUploadBacklog, hasUntouchedPendingDownloads, listPersonalTransfers } from "./attachments";
import { parseSyncScopeKey, type SyncScopeDescriptor } from "./scope";
import { logSyncError, logSyncInfo, logSyncWarn } from "./log";
import {
  advanceSyncState,
  getProfile,
  getSyncState,
  recordSyncError,
  resetSyncState,
} from "./profile";
import {
  countPendingMutations,
  listPendingMutations,
  listPendingMutationBatch,
  markMutationFailed,
  markMutationInflight,
  markMutationSynced,
  recoverInflightMutations,
} from "./outbox";
import { acknowledgeNotePush, coalesceMutations, markLocalMutationApplied } from "./push";
import { applyRemoteChanges } from "./applyLocal";
import type { RemoteEntityPayload } from "./applyLocal";
import { countUnresolvedConflicts, recordConflict } from "./conflict";
import { runKnowledgeTreeBaseline } from "./knowledgeTreeBaseline";
import { applyKnowledgeTreeChangesLocal } from "./knowledgeTreeApplyLocal";
import {
  isKnowledgeTreeSyncReady,
  resetKnowledgeTreeSyncReadiness,
} from "./knowledgeTreeReadiness";
import type {
  RemoteSnapshotOutline,
  RemoteSnapshotPage,
  SyncProtocolSubscription,
  SyncRemoteClient,
} from "./remote";
import {
  SYNC_V2_NEGOTIATED_ENTITY_TYPES,
  SYNC_V2_ASSET_ENTITY_TYPES,
  type SyncEnginePhase,
  type SyncEngineState,
  type SyncNegotiatedEntityType,
} from "./types";
import {
  listWorkspaceScopeStates,
  markWorkspaceScopeActive,
  markWorkspaceScopeRevoked,
  refreshWorkspaceScopeStates,
} from "./workspaceScopes";
import { runWithOutboxSuppressed } from "./context";
import { runChangeFeedSuppressed } from "./suppression";
import { announceAppliedLocalNotes, flushLocalNote, recordNoteVersionRebase } from "./localNoteBridge";
import { notifyLocalTasksChanged } from "./notify";
import { fetchSnapshotEntities } from "./snapshotSeek";
import { resolveMissingNoteNotebooks } from "./missingNotebooks";
import { recoverVerifiedOwnerWorkspaceTransfers } from "./workspaceOwnerTransfer";

/**
 * Desktop Sync Engine。
 *
 * 运行在 Embedded Backend 内，不在 React renderer 里——
 * renderer 永远只访问 localhost，Remote URL 只有本引擎会用。
 *
 * 一轮同步的顺序固定为 Push → Pull → Apply → ACK：
 * 先把本地修改推上去，再拉远端变更，这样本地内容不会被自己的旧版本覆盖。
 *
 * 状态机：
 *   disabled  未配置或用户关闭同步
 *   idle      空闲，等待下一轮
 *   syncing   正在同步（细分 pushing / pulling / applying）
 *   offline   网络不可用，Outbox 原样保留
 *   error     远端异常或授权失效，同步暂停但本地完全可用
 *   conflict  存在未解决冲突，需要用户介入
 */

export interface SyncEngineStatus {
  state: SyncEngineState;
  phase: SyncEnginePhase | null;
  profileId: string | null;
  deviceId: string | null;
  localCursor: number;
  remoteSequence: number;
  pendingMutations: number;
  conflictCount: number;
  lastPushAt: string | null;
  lastPullAt: string | null;
  lastError: string | null;
  lastErrorDiagnostic: SyncFailureDiagnostic | null;
  retryCount: number;
  scopes: ReturnType<typeof listWorkspaceScopeStates>;
}

export interface SyncEngineOptions {
  markdownMerge?: boolean;
  db: Database.Database;
  profileId: string;
  deviceId: string;
  userId: string;
  client: SyncRemoteClient;
  /**
   * 附件二进制通道客户端。
   *
   * 可选：缺失时元数据同步照常工作，只是附件二进制不传输。
   * 这样部署在受限环境（无对象存储/带宽紧张）也能先跑起正文同步。
   */
  blobClient?: SyncBlobClient | null;
  /** 周期同步间隔；0 表示只在被显式触发时同步。 */
  intervalMs?: number;
  /**
   * 检查本机新写入（Outbox 新条目）的间隔；检测到后约 localChangeDelayMs 推送。
   * 默认：有周期同步时 1000ms，intervalMs 为 0 时关闭。
   */
  localChangePollMs?: number;
  localChangeDelayMs?: number;
  /** 允许测试注入定时器控制。 */
  scheduler?: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  };
}

const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_LOCAL_CHANGE_POLL_MS = 1_000;
/** 连续输入时编辑器约每 0.5 秒保存一次；稍等片刻再推，一次带上这段时间的全部修改。 */
const DEFAULT_LOCAL_CHANGE_DELAY_MS = 1_500;

type TreeRemotePayload = {
  entityType: "knowledge_tree_node";
  entityId: string;
  operation: "upsert" | "delete";
  payload?: Record<string, unknown>;
};

type AssetRemotePayload = {entityType:"attachment_organization";entityId:string;operation:"upsert"|"delete";payload?:Record<string,unknown>};
type EngineRemotePayload = AssetRemotePayload | RemoteEntityPayload | TreeRemotePayload;

const TREE_STRUCTURE_COMPARE_FIELDS = [
  "resourceType", "resourceId", "nodeType", "parentId", "sortOrder", "isDeleted", "deletedAt",
] as const;

function isSameTreeStructure(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return TREE_STRUCTURE_COMPARE_FIELDS.every((key) => (a[key] ?? null) === (b[key] ?? null));
}

export class SyncEngine {
  private readonly idleAcks = new Map<string,{key:string;at:number}>();
  private readonly pausedScopes = new Set<string>();
  private state: SyncEngineState = "idle";
  private phase: SyncEnginePhase | null = null;
  private running = false;
  /**
   * 是否已被显式停止（stop() 或 Profile 停用）。
   *
   * 与 state 分开：state 是"当前同步健康度"，会随网络/授权变化；
   * stopped 是"用户意图"，只有 start() 能清除。
   * 二者混用会导致一次网络故障把引擎永久关停。
   */
  private stopped = false;
  private timer: unknown = null;
  /** timer 预定触发的时刻，用于"不推迟已排得更早的一轮"。 */
  private timerDueAt = 0;
  private localChangeTimer: unknown = null;
  /**
   * 最近一轮开始时的 Outbox 检查点：since 为当时的 SQLite 时间（秒级），known 为那一秒内
   * 已在队列里的条目。此后入队、且不在 known 里的条目才算"新写入"。
   */
  private outboxCheckpoint: { since: string; known: Set<string> } | null = null;
  private abortController: AbortController | null = null;
  private inflightPushIds: string[] = [];
  private retryCount = 0;
  private lastPushAt: string | null = null;
  private lastPullAt: string | null = null;
  private lastError: string | null = null;
  private lastErrorDiagnostic: SyncFailureDiagnostic | null = null;
  private remoteSequence = 0;
  /** 一轮同步进行中又收到触发时置位，结束后立即再跑一轮。 */
  private rerunRequested = false;
  /** 老服务器不支持 negotiated entityTypes 时，本次进程不重复探测。 */
  private readonly unsupportedTreeScopes = new Set<string>();
  private readonly checkedRevokedOwnerScopes = new Set<string>();
  private readonly blockedRevokedOwnerTransfers = new Set<string>();
  /** 队列确认后，对单侧缺失或回收状态差异，每个空间最多重新核对一次知识树。 */
  private readonly recheckedTreeScopes = new Set<string>();
  /** 弱网超时或断流后逐次减半快照页大小，最低降到 1 条，完整重建后恢复默认值。 */
  private snapshotPageLimit = SYNC_SNAPSHOT_REBUILD_PAGE_SIZE;
  /** 请求超限或超时后缩小各批次，待当前积压发完再恢复默认预算。 */
  private pushMaxPayloadBytes = SYNC_PUSH_MAX_PAYLOAD_BYTES;

  private readonly db: Database.Database;
  private readonly profileId: string;
  private readonly deviceId: string;
  private readonly userId: string;
  private readonly client: SyncRemoteClient;
  private readonly blobClient: SyncBlobClient | null;
  private readonly intervalMs: number;
  private readonly localChangePollMs: number;
  private readonly localChangeDelayMs: number;
  private readonly scheduler: NonNullable<SyncEngineOptions["scheduler"]>;

  private readonly bases?: MarkdownBases;
  constructor(options: SyncEngineOptions) {
    if(options.markdownMerge ?? (process.env.NOWEN_SYNC_MARKDOWN_MERGE==="1"))this.bases=new MarkdownBases();
    this.db = options.db;
    this.profileId = options.profileId;
    this.deviceId = options.deviceId;
    this.userId = options.userId;
    this.client = options.client;
    this.blobClient = options.blobClient ?? null;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.localChangePollMs = options.localChangePollMs
      ?? (this.intervalMs > 0 ? DEFAULT_LOCAL_CHANGE_POLL_MS : 0);
    this.localChangeDelayMs = options.localChangeDelayMs ?? DEFAULT_LOCAL_CHANGE_DELAY_MS;
    this.scheduler = options.scheduler ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    };
  }

  private ensureAbortSignal(): void {
    if (!this.abortController || this.abortController.signal.aborted) {
      this.abortController = new AbortController();
    }
    this.client.setAbortSignal?.(this.abortController.signal);
    this.blobClient?.setAbortSignal?.(this.abortController.signal);
  }

  // -------------------------------------------------------------------------
  // 生命周期
  // -------------------------------------------------------------------------

  /**
   * 启动引擎。
   *
   * 第一件事是复位 inflight：上次进程若在推送中被强杀，
   * 那些条目会永久停留在 inflight，之后再也不会被取出。
   * 重复推送是安全的——服务端按 mutationId 幂等。
   */
  start(): void {
    const recovered = recoverInflightMutations(this.db);
    if (recovered > 0) {
      logSyncWarn("engine.recovered-inflight", {
        profileId: this.profileId,
        deviceId: this.deviceId,
        pendingCount: recovered,
      });
    }
    this.unsupportedTreeScopes.clear();
    this.stopped = false;
    this.state = "idle";
    this.ensureAbortSignal();
    this.scheduleNext(0);
    this.scheduleLocalChangeCheck();
  }

  /**
   * 停止引擎。
   *
   * 只停调度，**不动任何本地数据**：笔记、附件、未同步的 Outbox、
   * 冲突记录全部原样保留。这是"关闭同步不等于删除数据"的落地点。
   */
  stop(): void {
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.localChangeTimer !== null) {
      this.scheduler.clearTimeout(this.localChangeTimer);
      this.localChangeTimer = null;
    }
    this.stopped = true;
    this.state = "disabled";
    this.phase = null;
    this.rerunRequested = false;
    // 立即中止在途 HTTP 请求：避免重登/切换同步后新旧引擎并发拉取 /snapshot 撞服务端会话锁（400 INVALID_PAYLOAD）。
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.recoverCurrentPush();
  }

  /** 网络恢复或远端通知时触发一轮；遇到不可重试错误（如 DATA_STRUCTURE / AUTH_EXPIRED）时不再自动死循环重试。 */
  notifyNetworkOnline(): void {
    if (this.stopped) return;
    if (this.lastError && isSyncErrorCode(this.lastError) && !isRetryableSyncError(this.lastError)) {
      return;
    }
    this.scheduleNext(0);
  }

  private scheduleNext(delayMs: number): void {
    if (this.timer !== null) {
      this.scheduler.clearTimeout(this.timer);
      this.timer = null;
    }
    // 已停止就不再排程，否则 stop() 之后仍会被残留定时器唤醒。
    if (this.stopped) return;
    this.timerDueAt = Date.now() + delayMs;
    this.timer = this.scheduler.setTimeout(() => {
      this.timer = null;
      void this.syncOnce(true);
    }, delayMs);
  }

  /** 安排一轮同步，但不推迟已经排得更早的那一轮。 */
  private scheduleSoon(delayMs: number): void {
    if (this.timer !== null && this.timerDueAt <= Date.now() + delayMs) return;
    this.scheduleNext(delayMs);
  }

  private scheduleLocalChangeCheck(): void {
    if (this.stopped || this.localChangePollMs <= 0 || this.localChangeTimer !== null) return;
    this.localChangeTimer = this.scheduler.setTimeout(() => {
      this.localChangeTimer = null;
      this.checkLocalChanges();
      this.scheduleLocalChangeCheck();
    }, this.localChangePollMs);
  }

  /**
   * 本机有新入队的修改就尽快推送。
   *
   * Outbox 由数据库触发器写入（REST、Yjs 落盘、导入都经过它），引擎原先只在周期到点
   * （60 秒）、收到远端通知或用户点"立即同步"时推送：电脑上刚保存的修改最多要等一分钟
   * 才上云，其他设备这段时间里打开的都是旧内容，接着编辑就变成冲突。
   * 只在引擎健康且空闲时提前；离线或出错时仍按退避节奏重试，连续输入不会放大成请求风暴。
   * 一轮开始后才入队的条目才算新写入，暂时推不出去的旧条目不会让引擎空转。
   */
  private checkLocalChanges(): void {
    const checkpoint = this.outboxCheckpoint;
    if (this.stopped || this.running || this.lastError !== null || !checkpoint) return;
    let fresh = false;
    try {
      fresh = this.pendingMutationsSince(checkpoint.since).some((id) => !checkpoint.known.has(id));
    } catch {
      return; // 读取失败（如备份恢复换库中）时等下一次检查或周期同步。
    }
    if (fresh) this.scheduleSoon(this.localChangeDelayMs);
  }

  private pendingMutationsSince(since: string): string[] {
    return (this.db.prepare(`
      SELECT mutationId FROM sync_outbox
      WHERE profileId = ? AND status = 'pending' AND createdAt >= ?
    `).all(this.profileId, since) as Array<{ mutationId: string }>).map((row) => row.mutationId);
  }

  /** 一轮开始时记下检查点：之后入队的条目才会触发提前推送。 */
  private markOutboxCheckpoint(): void {
    try {
      const since = (this.db.prepare("SELECT datetime('now') AS now").get() as { now: string }).now;
      this.outboxCheckpoint = { since, known: new Set(this.pendingMutationsSince(since)) };
    } catch { /* 取不到时沿用上一轮的检查点；最坏情况多跑一轮 */ }
  }

  // -------------------------------------------------------------------------
  // 状态查询（设置页诊断信息）
  // -------------------------------------------------------------------------

  isSyncing(): boolean { return this.running; }

  getStatus(): SyncEngineStatus {
    const conflicts = countUnresolvedConflicts(this.db,this.profileId);
    const cursor = getSyncState(this.db, this.profileId, SYNC_PERSONAL_SCOPE_KEY);
    return {
      // 有未解决冲突时对外呈现 conflict，让用户知道需要介入；
      // 但引擎本身仍然继续同步其他实体。
      state: conflicts > 0 && this.state === "idle" ? "conflict" : this.state,
      phase: this.phase,
      profileId: this.profileId,
      deviceId: this.deviceId,
      localCursor: cursor?.lastSequence ?? 0,
      remoteSequence: this.remoteSequence,
      pendingMutations: countPendingMutations(this.db,this.profileId),
      conflictCount: conflicts,
      lastPushAt: this.lastPushAt,
      lastPullAt: this.lastPullAt,
      lastError: this.lastError,
      lastErrorDiagnostic: this.lastErrorDiagnostic,
      retryCount: this.retryCount,
      scopes: listWorkspaceScopeStates(this.db, this.profileId),
    };
  }

  // -------------------------------------------------------------------------
  // 一轮同步
  // -------------------------------------------------------------------------

  /**
   * 执行一轮 Push → Pull → ACK。
   *
   * 是否允许同步由 **Profile 是否启用** 决定，而不是"调度器有没有跑起来"。
   * 否则手动触发（如用户点"立即同步"、网络恢复回调）就必须先 start()，
   * 很容易漏调而表现为"点了没反应"。
   *
   * 并发保护：同一时刻只允许一轮。重入请求记为 rerunRequested，
   * 结束后立刻补跑，避免"用户刚编辑完却要等一整个周期"。
   */
  private retryOnly=false;
  async retryFailures(){
    if(this.running||this.stopped)throw new SyncError("VERSION_CONFLICT");
    this.retryOnly=true;
    try{return await this.syncOnce()}finally{this.retryOnly=false}
  }

  async syncOnce(automatic = false): Promise<SyncEngineStatus> {
    if (this.stopped) return this.getStatus();
    if (this.running) {
      this.rerunRequested = true;
      return this.getStatus();
    }

    const profile = getProfile(this.db, this.profileId);
    if (!profile || profile.enabled !== 1) {
      // Profile 被停用或删除：停止调度，但绝不清理本地数据。
      this.stop();
      return this.getStatus();
    }

    this.running = true;
    this.state = "syncing";
    this.ensureAbortSignal();
    const startedAt = Date.now();
    this.markOutboxCheckpoint();

    try {
      const descriptors = await this.client.listScopes();
      if (this.stopped) return this.getStatus();
      try { touchDevice(this.db, this.deviceId); } catch { /* 诊断时间戳更新失败不影响同步 */ }
      const states = refreshWorkspaceScopeStates(this.db,this.profileId,descriptors,this.userId);
      resumeTransferTagRepair(this.db, this.profileId, this.userId);
      // Reconcile verified owner transfers before personal knowledge-tree baseline
      // or push: otherwise same IDs stranded in a revoked workspace can prevent
      // the entire personal scope from ever advancing.
      await recoverVerifiedOwnerWorkspaceTransfers({db:this.db,profileId:this.profileId,userId:this.userId,
        deviceId:this.deviceId,descriptors,checked:this.checkedRevokedOwnerScopes,blocked:this.blockedRevokedOwnerTransfers,isStopped:()=>this.stopped,
        fetchPage:(cursor,limit)=>this.client.snapshot(cursor,0,limit,"personal")});

      let failed: { scope: string; error: unknown } | undefined;
      if (!automatic) this.pausedScopes.clear();
      for (const descriptor of descriptors) {
        if (this.pausedScopes.has(descriptor.scopeKey)) continue;
        if (this.stopped) return this.getStatus();
        const local = states.find((item) => item.scopeKey === descriptor.scopeKey);
        if (!local || local.accessStatus === "access_revoked") continue;
        try {
          if (!descriptor.workspaceId && descriptor.assetOrganization !== "personal-v1"
            && this.db.prepare("SELECT 1 FROM asset_sync_bindings WHERE profileId=? AND userId=?").get(this.profileId,this.userId)) {
            throw new SyncError("SERVER_ERROR","服务器不支持已绑定的附件目录同步，已保留本地数据与游标");
          }
          await reconcileTransferTags({
            db: this.db, profileId: this.profileId, userId: this.userId, deviceId: this.deviceId,
            scope: descriptor, client: this.client, stopped: () => this.stopped,
          });
          if (this.stopped) return this.getStatus();
          if (local.accessStatus === "replan_required") {
            resetKnowledgeTreeSyncReadiness(this.db, this.profileId, descriptor.scopeKey);
            this.unsupportedTreeScopes.delete(descriptor.scopeKey);
            await this.runSnapshotRebuild(descriptor);
            if (this.stopped) return this.getStatus();
            markWorkspaceScopeActive(
              this.db,
              this.profileId,
              descriptor.scopeKey,
              descriptor.accessFingerprint,
            );
          }
          let assetFoldersMissing = false;
          try {
            await this.ensureKnowledgeTreeBaseline(descriptor);
            if (this.stopped) return this.getStatus();
            assetFoldersMissing = await this.ensureAssetSubscription(descriptor);
          } catch (error) {
            if (!this.stopped && error instanceof SyncError && error.code === "NETWORK_UNAVAILABLE") {
              await this.pushWhileSnapshotBlocked(descriptor);
            }
            throw error;
          }
          if (this.stopped) return this.getStatus();
          if (assetFoldersMissing) {
            // 与整份重建时的先后一致：先跟上服务器，再推送本机修改。两边都改过的内容由推送结果判断，本机正文保持不变。
            await this.runPull(descriptor, { keepPending: true });
            if (this.stopped) return this.getStatus();
          }
          await this.runPush(descriptor);
          if (this.stopped) return this.getStatus();
          if (!descriptor.workspaceId) closeAgreedAssetConflicts(this.db,this.profileId,this.userId);
          await this.runPull(descriptor);
          if (this.stopped) return this.getStatus();
          if (assetFoldersMissing && await this.bindAssetFolders(descriptor)) {
            // 绑定前排队的附件目录修改不能推送，绑定后在同一轮补上。
            await this.runPush(descriptor);
            if (this.stopped) return this.getStatus();
            await this.runPull(descriptor);
          }
          if (this.stopped) return this.getStatus();
          // 拉取远端待办项目（task_projects），避免 PC 端任务带着 projectId 却看不到所属项目。
          await this.syncTaskProjects(descriptor);
          if (this.stopped) return this.getStatus();
          // 附件二进制放在最后：它耗时最长且不影响正文一致性。
          if(!this.retryOnly)await this.runBlobs(descriptor);
        } catch (error: any) {
          if (this.stopped) return this.getStatus();
          if (error?.code === "ACCESS_REVOKED" || error?.code === "SCOPE_FORBIDDEN") {
            markWorkspaceScopeRevoked(this.db,this.profileId,descriptor.scopeKey,this.userId);
            continue;
          }
          if (descriptor.scopeKey === "personal" && this.blockedRevokedOwnerTransfers.size && error?.code === "DATA_STRUCTURE") {
            error = new SyncError("DATA_STRUCTURE", "已撤权工作区与个人空间存在迁移冲突：远端归属证明不完整，原始数据和同步队列已保留。请在工作区恢复入口先核对或复制数据。", {step:"workspace.owner-transfer",reason:"WORKSPACE_TRANSFER_PARTIAL_PROOF"});
          }
          this.recoverCurrentPush();
          const classified = classifyApplyFailure(error, { stage: "engine:" + this.phase });
          const code = classified instanceof SyncError ? classified.code : "SERVER_ERROR";
          if (code === "AUTH_EXPIRED" || code === "NETWORK_UNAVAILABLE") throw classified;
          recordSyncError(this.db, this.profileId, code, descriptor.scopeKey,
            classified instanceof SyncError ? classified.diagnostic : null);
          if (!isRetryableSyncError(code) && descriptors.length > 1) this.pausedScopes.add(descriptor.scopeKey);
          failed ??= {scope:descriptor.scopeKey, error:classified};
        }
      }

      if (this.stopped) return this.getStatus();
      if (failed) {
        this.handleCycleError(failed.error, failed.scope);
        if (this.pausedScopes.has(failed.scope) && descriptors.length > this.pausedScopes.size) this.scheduleNextAfterSuccess();
        return this.getStatus();
      }
      if (this.pausedScopes.size) {
        this.state = "error";
        this.scheduleNextAfterSuccess();
        return this.getStatus();
      }
      this.state = "idle";
      this.lastError = null;
      this.lastErrorDiagnostic = null;
      this.retryCount = 0;
      this.snapshotPageLimit = SYNC_SNAPSHOT_REBUILD_PAGE_SIZE;
      logSyncInfo("engine.cycle-done", {
        profileId: this.profileId,
        deviceId: this.deviceId,
        durationMs: Date.now() - startedAt,
        pendingCount: countPendingMutations(this.db,this.profileId),
        conflictCount: countUnresolvedConflicts(this.db,this.profileId),
      });
      this.scheduleNextAfterSuccess();
    } catch (error: any) {
      this.recoverCurrentPush();
      this.handleCycleError(error);
    } finally {
      this.running = false;
      this.phase = null;
      if (this.rerunRequested) {
        this.rerunRequested = false;
        if (!this.lastError) this.scheduleNext(0);
      }
    }

    return this.getStatus();
  }

  private scheduleNextAfterSuccess(): void {
    if (this.intervalMs > 0) this.scheduleNext(this.intervalMs);
  }

  private assetSubscribed = false;
  private assetNegotiated = false;

  /** 返回 true：只差附件目录这一段，等本轮收发完再由 bindAssetFolders 补上。 */
  private async ensureAssetSubscription(scope: SyncScopeDescriptor): Promise<boolean> {
    if (scope.workspaceId || !isKnowledgeTreeSyncReady(this.db,this.profileId,scope.scopeKey) || this.assetNegotiated) return false;
    const binding = this.db.prepare("SELECT ready FROM asset_sync_bindings WHERE profileId=? AND userId=?").get(this.profileId,this.userId) as {ready:number}|undefined;
    if (scope.assetOrganization !== "personal-v1") {
      if (binding) throw new SyncError("SERVER_ERROR","服务器不支持已绑定的附件目录同步，已保留本地数据和队列");
      this.assetNegotiated = true; return false;
    }
    const subscription = {entityTypes:SYNC_V2_ASSET_ENTITY_TYPES,deviceId:this.deviceId};
    const cursor = getSyncState(this.db, this.profileId, scope.scopeKey);
    let planResetRequired = true;
    try {
      const plan = await this.client.plan(cursor?.lastSequence ?? 0,scope.scopeKey,subscription);
      if (this.stopped) return false;
      this.assetSubscribed = plan.assetOrganization === "personal-v1" && Array.isArray(plan.entityTypes) && plan.entityTypes.length === 12 && SYNC_V2_ASSET_ENTITY_TYPES.every(type=>plan.entityTypes!.includes(type));
      planResetRequired = plan.resetRequired !== false;
    } catch (error) {
      if ((error as {code?:string}).code !== "INVALID_PAYLOAD") throw error;
    }
    if (!this.assetSubscribed && binding) throw new SyncError("SERVER_ERROR","服务器不支持已绑定的附件目录同步，已保留本地数据和队列");
    if (this.assetSubscribed) {
      // 两端均已完成 12 实体绑定且本机游标有效时，直接进入增量 Push/Pull，
      // 不在每次重启或重新登录后重复拉取全量 Snapshot（大库跨 Tailscale 极易超时卡死）。
      const alreadyBound = binding?.ready === 1 && !planResetRequired && !!cursor;
      if (!alreadyBound) {
        // 其余实体已经完整下载并跟得上增量时，不为附件目录把整个知识库再下载一遍。
        if (cursor && cursor.lastSequence > 0) {
          const plan = await this.client.plan(cursor.lastSequence, scope.scopeKey, {
            entityTypes: SYNC_V2_NEGOTIATED_ENTITY_TYPES, deviceId: this.deviceId,
          });
          if (plan.resetRequired === false || this.stopped) {
            this.assetSubscribed = false;
            return !this.stopped;
          }
        }
        await this.runSnapshotRebuild(scope);
      }
    }
    if (!this.stopped) this.assetNegotiated = true;
    return false;
  }

  /**
   * 单独补上附件目录并完成 12 类实体的绑定。协议要求从头走完整份快照，这里只要附件目录的内容，其余只回 ID。
   *
   * 服务端把第一页的序号当作绑定起点，并要求 ACK 同一个序号：只有本机游标正好落在这个序号时才能绑定。
   * 刚拉取完又出现新变更就留到下一轮，不确认尚未落库的变更（DCC-005）。
   */
  private async bindAssetFolders(scope: SyncScopeDescriptor): Promise<boolean> {
    this.phase = "applying";
    const subscription = {entityTypes:SYNC_V2_ASSET_ENTITY_TYPES,deviceId:this.deviceId};
    const sequence = getSyncState(this.db, this.profileId, scope.scopeKey)?.lastSequence ?? 0;
    const remoteUserId = getProfile(this.db, this.profileId)?.remoteUserId ?? null;
    const entries: Record<string,unknown>[] = [];
    let cursor: string | null = null;
    let pageSize = this.snapshotPageLimit;
    do {
      let page: RemoteSnapshotOutline<SyncNegotiatedEntityType>;
      try {
        page = await this.client.snapshot<SyncNegotiatedEntityType>(
          cursor, cursor ? sequence : 0, pageSize, scope.scopeKey, subscription, ["attachment_organization"],
        );
      } catch (error) {
        if (!this.stopped && error instanceof SyncError && error.code === "NETWORK_UNAVAILABLE") {
          this.snapshotPageLimit = Math.max(1, Math.floor(this.snapshotPageLimit / 2));
        }
        throw error;
      }
      if (this.stopped) return false;
      if (page.snapshotSequence > sequence) {
        this.rerunRequested = true;
        return false;
      }
      if (page.snapshotSequence < sequence) {
        // 本机游标比服务端还新（服务端恢复过旧备份）：增量不可信，仍按原方式整份重建。
        this.assetSubscribed = true;
        await this.runSnapshotRebuild(scope);
        this.assetNegotiated = !this.stopped;
        return !this.stopped;
      }
      if (page.nextCursor && page.nextCursor === cursor) throw new SyncError("SERVER_ERROR","Snapshot 分页游标没有前进");
      for (const entry of page.items) {
        if (entry.entityType === "attachment_organization") {
          entries.push(normalizeIncomingAssetMetadata(entry.entityId,entry.payload!,this.userId,remoteUserId));
        } else if (!entry.payload) {
          // 服务端支持只回 ID，每页都很小，改用最大页减少往返。
          pageSize = SYNC_SNAPSHOT_MAX_PAGE_SIZE;
        }
      }
      cursor = page.nextCursor;
    } while (cursor);

    this.receiveAssetBaseline(entries);
    await this.client.ack(this.deviceId, sequence, scope.scopeKey, subscription);
    this.markAssetBindingReady();
    this.assetSubscribed = true;
    this.assetNegotiated = true;
    logSyncInfo("engine.asset-folders-bound", { profileId: this.profileId, pullSequence: sequence, applyCount: entries.length });
    return true;
  }

  private receiveAssetBaseline(entries: Record<string,unknown>[]): void {
    this.db.transaction(()=> {
      prepareAssetBaseline(this.db,entries,this.profileId,this.deviceId,this.userId);
      receiveAssetMetadata(this.db,entries,this.profileId,this.userId);
      this.db.prepare("INSERT INTO asset_sync_bindings(profileId,userId,ready) VALUES (?,?,0) ON CONFLICT(profileId) DO NOTHING").run(this.profileId,this.userId);
    })();
  }

  private markAssetBindingReady(): void {
    this.db.prepare(`INSERT INTO asset_sync_bindings(profileId,userId,ready) VALUES (?,?,1)
      ON CONFLICT(profileId) DO UPDATE SET ready=1`).run(this.profileId,this.userId);
  }

  private treeSubscription(scopeKey: string): SyncProtocolSubscription | undefined {
    return isKnowledgeTreeSyncReady(this.db, this.profileId, scopeKey)
      ? { entityTypes: scopeKey === "personal" && this.assetSubscribed ? SYNC_V2_ASSET_ENTITY_TYPES : SYNC_V2_NEGOTIATED_ENTITY_TYPES, deviceId: this.deviceId }
      : undefined;
  }

  private businessBootstrapReady(): boolean {
    const row = this.db.prepare(
      "SELECT bootstrapStatus FROM sync_profiles WHERE id = ?",
    ).get(this.profileId) as { bootstrapStatus?: string } | undefined;
    return row?.bootstrapStatus === "ready";
  }

  private hasUnresolvedTreeConflict(scopeKey: string, entityId?: string): boolean {
    const row = this.db.prepare(`
      SELECT 1 FROM sync_conflicts
      WHERE profileId = ? AND scopeKey = ?
        AND entityType = 'knowledge_tree_node' AND status = 'unresolved'
        ${entityId ? "AND entityId = ?" : ""}
      LIMIT 1
    `).get(...(entityId
      ? [this.profileId, scopeKey, entityId]
      : [this.profileId, scopeKey]));
    return Boolean(row);
  }

  private hasUnresolvedRealTreeConflict(scopeKey: string): boolean {
    const row = this.db.prepare(`
      SELECT 1 FROM sync_conflicts
      WHERE profileId = ? AND scopeKey = ?
        AND entityType = 'knowledge_tree_node' AND status = 'unresolved'
        AND localPayload IS NOT NULL
      LIMIT 1
    `).get(this.profileId, scopeKey);
    return Boolean(row);
  }

  private hasRecheckableTreeConflict(scopeKey: string): boolean {
    const row = this.db.prepare(`
      SELECT 1 FROM sync_conflicts
      WHERE profileId = ? AND scopeKey = ?
        AND entityType = 'knowledge_tree_node' AND status = 'unresolved'
        AND (localPayload IS NULL OR remotePayload IS NULL OR
          CASE WHEN json_valid(localPayload) AND json_valid(remotePayload) THEN
            json_extract(localPayload,'$.resourceType')='note' AND json_extract(localPayload,'$.isDeleted')=1
            AND json_extract(remotePayload,'$.isDeleted')=0 END)
      LIMIT 1
    `).get(this.profileId, scopeKey);
    return Boolean(row);
  }

  private async ensureKnowledgeTreeBaseline(scope: SyncScopeDescriptor): Promise<void> {
    const needsTreeRecheck =
      !this.recheckedTreeScopes.has(scope.scopeKey)
      && countPendingMutations(this.db, this.profileId, scope.scopeKey) === 0
      && this.hasRecheckableTreeConflict(scope.scopeKey);
    if (this.treeSubscription(scope.scopeKey)
      || this.unsupportedTreeScopes.has(scope.scopeKey)
      || !this.businessBootstrapReady()
      || (this.hasUnresolvedRealTreeConflict(scope.scopeKey) && !needsTreeRecheck)) {
      return;
    }
    // 转移先创建副本、再回收原件。首次绑定知识树前，先让已有的业务写入送达，
    // 避免把尚未收到副本或回收操作的远端快照当作用户修改。
    if (this.db.prepare(`
      SELECT 1 FROM sync_outbox WHERE profileId=? AND scopeKey=? AND entityType='note' AND operation='upsert'
        AND (baseVersion IS NULL OR CASE WHEN json_valid(payload) THEN json_extract(payload,'$.isTrashed')=1 END)
      LIMIT 1
    `).get(this.profileId, scope.scopeKey)) return;
    let result;
    try {
      result = await runKnowledgeTreeBaseline({
        db: this.db,
        profileId: this.profileId,
        deviceId: this.deviceId,
        userId: this.userId,
        scopeKey: scope.scopeKey,
        workspaceId: scope.workspaceId,
        client: this.client,
        pageSize: this.snapshotPageLimit,
      });
    } catch (error) {
      if (!this.stopped && error instanceof SyncError && error.code === "NETWORK_UNAVAILABLE") {
        this.snapshotPageLimit = Math.max(1, Math.floor(this.snapshotPageLimit / 2));
      }
      throw error;
    }
    if (needsTreeRecheck) this.recheckedTreeScopes.add(scope.scopeKey);
    if (result.status === "unsupported") {
      this.unsupportedTreeScopes.add(scope.scopeKey);
      logSyncInfo("engine.tree-protocol-unsupported", {
        profileId: this.profileId,
        scopeKey: scope.scopeKey,
      });
      return;
    }
    if (result.status === "conflict") {
      logSyncWarn("engine.tree-baseline-conflict", {
        profileId: this.profileId,
        scopeKey: scope.scopeKey,
        conflictCount: result.conflictCount,
      });
      return;
    }
    logSyncInfo("engine.tree-baseline-ready", {
      profileId: this.profileId,
      scopeKey: scope.scopeKey,
      pullSequence: result.snapshotSequence,
    });
  }

  /**
   * 分类处理一轮失败。
   *
   * 关键点：无论哪种失败，本地数据与 Outbox 都保持原样。
   * 同步失败只是"等待同步"，绝不是"保存失败"。
   */
  private handleCycleError(rawError: any, scopeKey: string = SYNC_PERSONAL_SCOPE_KEY): void {
    // 引擎已显式停止（如切换服务器/重登触发 stop() 中止在途请求）：
    // 不污染 lastError、不写库、不排程重试。
    if (this.stopped) return;

    // 落库阶段抛出的约束类 SQLite 错误在这里也要归类：它们是 DATA_STRUCTURE（不可重试），
    // 不能再被当成"服务端错误"按退避无限重试。
    const stage = `engine:${this.phase ?? "cycle"}`;
    const error: any = classifyApplyFailure(rawError, { stage });
    const code = isSyncErrorCode(error?.code)
      ? error.code
      : "SERVER_ERROR";
    const diagnostic = error instanceof SyncError && error.diagnostic
      ? { stage, ...error.diagnostic }
      : null;
    this.lastError = code;
    this.lastErrorDiagnostic = diagnostic;
    recordSyncError(this.db, this.profileId, code, scopeKey, diagnostic);

    if (code === "NETWORK_UNAVAILABLE") {
      // 离线不是错误状态：本地照常工作，等网络回来。
      this.state = "offline";
      this.retryCount += 1;
      logSyncInfo("engine.offline", {
        profileId: this.profileId,
        retryCount: this.retryCount,
        pendingCount: countPendingMutations(this.db,this.profileId),
        stage: diagnostic?.stage ?? `engine:${this.phase ?? "cycle"}`,
        step: diagnostic?.step,
        reason: diagnostic?.reason,
      });
      this.scheduleNext(Math.round(syncRetryDelayMs(this.retryCount) * (0.85 + Math.random() * 0.15)));
      return;
    }

    if (code === "AUTH_EXPIRED") {
      // 凭据失效只暂停同步，不影响本地读写；重试也没用，等用户重新授权。
      this.state = "error";
      logSyncWarn("engine.auth-expired", { profileId: this.profileId, errorCode: code });
      return;
    }

    this.state = "error";
    this.retryCount += 1;
    logSyncError("engine.cycle-failed", {
      profileId: this.profileId,
      retryCount: this.retryCount,
      ...diagnosticLogFields(code, error instanceof SyncError ? error.diagnostic : undefined, isRetryableSyncError(code)),
    });
    if (isRetryableSyncError(code)) {
      this.scheduleNext(Math.round(syncRetryDelayMs(this.retryCount) * (0.85 + Math.random() * 0.15)));
    }
  }

  // -------------------------------------------------------------------------
  // Push
  // -------------------------------------------------------------------------

  /**
   * 传输附件二进制。
   *
   * 与元数据分开且**失败不抛出**：附件传不上去不该让整轮同步进入 error 状态，
   * 用户的笔记正文已经同步成功了。失败只累加 retryCount，下轮继续。
   *
   * blobClient 缺失（未配置或测试未注入）时静默跳过，
   * 保证元数据同步在任何情况下都能独立工作。
   */
  private async runBlobs(scope: SyncScopeDescriptor): Promise<void> {
    if (!this.blobClient) return;
    this.phase = "applying";
    try {
      const workspaceId = parseSyncScopeKey(scope.scopeKey).workspaceId;
      const personal = workspaceId ? undefined : { profileId: this.profileId, userId: this.userId };
      if (personal) {
        const pushed = await pushAttachmentBlobs(this.db, this.blobClient, { scopeKey: scope.scopeKey, personal });
        // 个人库也要连续清空多批原件。只剩本轮失败项时回到正常周期，避免断网时空转。
        if (pushed.uploaded || pushed.skipped || pushed.failed) {
          const next = listPersonalTransfers(this.db, personal, "upload", 1)[0];
          if (next && (next.retryCount === 0 || pushed.uploaded > 0 || pushed.skipped > 0)) this.rerunRequested = true;
        }
      }
      // 只读成员不核对也不上传；撤权的空间在上层就跳过了。待上传记录原样保留，权限恢复后继续。
      else if (workspaceId && scope.canWrite) await this.uploadWorkspaceBlobs(this.blobClient, scope, workspaceId);
      if (this.stopped) return;
      const result = await pullAttachmentBlobs(this.db, this.blobClient, { scopeKey: scope.scopeKey, personal });
      // Drain another bounded batch promptly when blobs downloaded, or when head-of-line BLOB_NOT_READY/failed items
      // were rotated past untouched (retryCount=0) pending downloads; all-failed/deferred retries use normal backoff.
      if (result.downloaded > 0 || ((result.skipped > 0 || result.failed > 0) && (
        personal ? listPersonalTransfers(this.db, personal, "download", 1)[0]?.retryCount === 0
          : hasUntouchedPendingDownloads(this.db, workspaceId)
      ))) {
        this.rerunRequested = true;
      }
      // 说说附件排在笔记附件之后。旧版服务端没有这条通道：本机文件保留，升级后自动补传。
      if (!this.stopped && scope.diaryAttachments === "v1" && scope.features?.diaries !== false) {
        const diary = await syncDiaryBlobs(this.db, this.blobClient, {
          profileId: this.profileId, userId: this.userId, workspaceId, scopeKey: scope.scopeKey,
          upload: !workspaceId || scope.canWrite,
        });
        if (diary.progressed && diary.remaining) this.rerunRequested = true;
      }
      if (!this.stopped && scope.taskAttachments === "v1" && scope.features?.tasks !== false) {
        const tasks = await syncTaskBlobs(this.db, this.blobClient, {
          profileId: this.profileId, userId: this.userId, workspaceId, scopeKey: scope.scopeKey,
          upload: !workspaceId || scope.canWrite, stopped: () => this.stopped,
        });
        if (tasks.changed.size) notifyLocalTasksChanged(this.userId, workspaceId, [...tasks.changed]);
        if (tasks.remaining) this.rerunRequested = true;
      }
    } catch (error) {
      // 只记日志：附件是次要通道，不能污染整轮同步的状态判定。
      logSyncWarn("engine.blob-cycle-failed", {
        profileId: this.profileId,
        errorCode: error instanceof SyncError ? error.code : "SERVER_ERROR",
      });
    }
  }

  /** 团队空间：先核对旧版本记成 synced 的行，再上传待上传的文件。 */
  private async uploadWorkspaceBlobs(client: SyncBlobClient, scope: SyncScopeDescriptor, workspaceId: string): Promise<void> {
    const workspace = { profileId: this.profileId, workspaceId, features: scope.features };
    if (countWorkspaceUploadBacklog(this.db, workspace) === 0) return;
    await verifyAttachmentBlobs(this.db, client, { scopeKey: scope.scopeKey, workspace });
    if (this.stopped) return;
    const beforePush = countWorkspaceUploadBacklog(this.db, workspace);
    await pushAttachmentBlobs(this.db, client, { scopeKey: scope.scopeKey, workspace });
    // 上传有进展且还有剩余时立即续传；只做核对或全部失败时等下一个周期。
    const remaining = countWorkspaceUploadBacklog(this.db, workspace);
    if (remaining > 0 && remaining < beforePush) this.rerunRequested = true;
  }

  /**
   * 知识树基线或附件目录绑定的全量快照因网络拉不完时，先把本机修改推上去。
   *
   * 大库跨外网时这两步可能连续多日拉不完；若一直卡在它们后面，电脑上的修改永远到不了服务器。
   * 这里只走这两步尚未完成时本来就会用的协议：知识树未就绪时不带订阅，就绪后用不含附件目录的订阅，
   * 附件目录修改留在队列里等绑定完成。只推送不拉取、不 ACK，不改动服务端的订阅绑定与游标；
   * 失败只记日志，本轮仍按原来的网络错误收尾。账号身份变化引起的重新规划不走这里（DCC-006）。
   */
  private async pushWhileSnapshotBlocked(scope: SyncScopeDescriptor): Promise<void> {
    const phase = this.phase;
    try {
      for (let round = 0; round < 10 && !this.stopped; round += 1) {
        const before = countPendingMutations(this.db, this.profileId, scope.scopeKey);
        await this.runPush(scope, { withoutAssets: true });
        if (countPendingMutations(this.db, this.profileId, scope.scopeKey) >= before) break;
      }
    } catch (error) {
      if (error instanceof SyncError && (error.code === "ACCESS_REVOKED" || error.code === "SCOPE_FORBIDDEN")) throw error;
      logSyncWarn("engine.push-while-snapshot-blocked-failed", {
        profileId: this.profileId,
        errorCode: error instanceof SyncError ? error.code : "SERVER_ERROR",
      });
    } finally {
      this.phase = phase;
    }
  }

  private async runPush(scope: SyncScopeDescriptor, options: { withoutAssets?: boolean } = {}): Promise<void> {
    // A viewer still has read access. Sending its retained edits would return
    // SCOPE_FORBIDDEN and make the whole scope look revoked, skipping Pull.
    // Keep the frozen queue untouched until the server grants writes again.
    if (scope.workspaceId && !scope.canWrite) return;
    this.phase = "pushing";
    const treeSubscription = this.treeSubscription(scope.scopeKey);
    const subscription = options.withoutAssets && treeSubscription
      ? { entityTypes: SYNC_V2_NEGOTIATED_ENTITY_TYPES, deviceId: this.deviceId }
      : treeSubscription;

    const rows = listPendingMutationBatch(
      this.db,
      SYNC_PUSH_MAX_MUTATIONS,
      this.profileId,
      scope.scopeKey,
      Boolean(subscription),
      !options.withoutAssets && this.assetSubscribed && scope.workspaceId === null,
      this.retryOnly,
    );
    if (rows.length === 0) return;

    const allBatched = coalesceMutations(rows);
    // SQLite 触发器执行顺序可能让 knowledge_tree_node 比对应的 note/notebook/mindmap 更早入队；
    // 服务端应用知识树结构变更时要求业务实体已存在，因此必须按依赖阶段稳定排序：
    // 0: 业务实体（note/notebook/mindmap/attachment 等） -> 1: knowledge_tree_node -> 2: attachment_organization。
    const pushPhase = (entityType: string): number => (
      entityType === "attachment_organization"
        ? 2
        : entityType === "knowledge_tree_node"
          ? 1
          : 0
    );
    allBatched.sort((a, b) => pushPhase(a.entityType) - pushPhase(b.entityType));

    // 按请求体字节预算截断前缀（保持父先子后顺序且至少推 1 条），避免多篇长文合并成超大 POST 触发弱网超时或反代 413。
    const batch: typeof allBatched = [];
    let batchBytes = 0;
    for (const item of allBatched) {
      let itemBytes = 256;
      if (item.payload !== undefined) {
        try {
          itemBytes += Buffer.byteLength(JSON.stringify(item.payload), "utf8");
        } catch {
          itemBytes += 1024;
        }
      }
      if (batch.length > 0 && batchBytes + itemBytes > this.pushMaxPayloadBytes) {
        break;
      }
      batch.push(item);
      batchBytes += itemBytes;
    }
    const truncatedByBytes = batch.length < allBatched.length;

    if(batch.some(item=>item.entityType==="note" && item.operation==="delete") && scope.noteDeletionLifecycle!=="trash-before-delete-v1") {
      throw new SyncError("NOTE_DELETION_UPGRADE_REQUIRED","请升级服务器以确认笔记回收站生命周期；删除队列和恢复副本已保留");
    }
    if (batch.some(item => item.entityType === "task" && ["stop","series"].includes(String(item.payload?.recurrenceAction))) && scope.taskRecurrenceLifecycle !== "v1") {
      throw new SyncError("SERVER_ERROR","请升级服务器以同步循环任务操作；本机修改已保留");
    }
    includeTransferTagPredecessors(this.db, batch);
    this.inflightPushIds = batch.flatMap((mutation) => [mutation.mutationId, ...mutation.supersededIds]);
    for (const id of this.inflightPushIds) markMutationInflight(this.db, id);

    let response;
    const remoteUserId = getProfile(this.db, this.profileId)?.remoteUserId ?? null;
    try {
      response = await this.client.push(
        this.deviceId,
        batch.map(({ supersededIds: _ignored, ...payload }) => {
          if (payload.entityType === "note" && payload.operation === "delete") {
            return { ...payload, payload: undefined };
          }
          if (payload.entityType === "attachment_organization" && payload.payload && remoteUserId) {
            return { ...payload, payload: { ...payload.payload, userId: remoteUserId } };
          }
          return payload;
        }),
        scope.scopeKey,
        subscription,
      );
    } catch (error) {
      // 请求失败（断网、超时、服务端异常）时必须把 inflight 退回 pending。
      // 否则这些条目在本次进程内再也不会被取出——只有重启才能恢复，
      // 表现为"断网后即使网络恢复也永远不再上传"。
      this.recoverCurrentPush();
      if (!this.stopped && batch.length > 1 && error instanceof SyncError) {
        const oversized = error.code === "INVALID_PAYLOAD" && error.diagnostic?.reason === "HTTP_413";
        const timedOut = error.code === "NETWORK_UNAVAILABLE"
          && ["REQUEST_TIMEOUT", "HTTP_408_TIMEOUT"].includes(error.diagnostic?.reason ?? "");
        if (oversized || timedOut) this.pushMaxPayloadBytes = Math.floor(batchBytes / 2);
        if (oversized) {
          throw new SyncError("SERVER_ERROR", "单批推送体积超出网关限制，已自动拆小批次重试", {
            stage: "engine:pushing",
            step: "http.post/push",
            reason: "HTTP_413_SPLIT_RETRY",
          });
        }
      }
      throw error;
    }
    if (this.stopped) return;
    // Validate the complete envelope before committing any individual receipt.
    const expected = new Set(batch.map(item => item.mutationId));
    if ((response.scopeKey !== undefined && response.scopeKey !== scope.scopeKey)
      || (response.accessFingerprint !== undefined && response.accessFingerprint !== scope.accessFingerprint)
      || !Number.isSafeInteger(response.serverSequence) || response.serverSequence < 0
      || !Array.isArray(response.results) || response.results.length !== batch.length
      || response.results.some(r => !r || !expected.delete(r.mutationId)
        || !["applied","duplicate","conflict","rejected"].includes(r.status)
        || ((r.status === "applied" || r.status === "duplicate") && (r.code != null || (r.version != null && (!Number.isSafeInteger(r.version) || r.version < 0))))
        || ((r.status === "conflict"||r.status==="rejected") && !isSyncErrorCode(r.code)))) {
      throw new SyncError("SERVER_ERROR","Invalid push acknowledgement",{reason:"INVALID_PUSH_ACK"});
    }
    this.remoteSequence = response.serverSequence;
    this.lastPushAt = new Date().toISOString();

    const byMutation = new Map(batch.map((m) => [m.mutationId, m]));

    for (const result of response.results) {
      if (this.stopped) return;
      const source = byMutation.get(result.mutationId);
      if (!source) continue;
      const superseded = source.supersededIds;

      if (result.status === "applied" || result.status === "duplicate") {
        const trashStage=source.entityType === "note" && source.operation === "upsert"
          && rows.some(row=>row.entityType === "note" && row.entityId===source.entityId && row.operation === "delete");
        if(trashStage && (!Number.isSafeInteger(result.version) || Number(result.version)<1)) {
          throw new SyncError("SERVER_ERROR","回收站阶段 ACK 缺少有效版本，删除队列与恢复副本已保留");
        }
        if (source.entityType === "attachment_organization" && (!Number.isSafeInteger(result.version) || Number(result.version)<1)) {
          throw new SyncError("SERVER_ERROR","附件目录 ACK 缺少有效版本");
        }
        // 出队：这是唯一允许删除 Outbox 条目的路径。
        const rebase = this.db.transaction(() => {
          markLocalMutationApplied(this.db, result.mutationId, this.deviceId);
          markMutationSynced(this.db, result.mutationId);
          for (const id of superseded) markMutationSynced(this.db, id);
          if (source.entityType === "attachment_organization") {
            const remaining = this.db.prepare(`UPDATE sync_outbox SET baseVersion=? WHERE profileId=? AND entityType='attachment_organization' AND entityId=?`).run(result.version,this.profileId,source.entityId);
            if (!remaining.changes) runChangeFeedSuppressed(this.db,()=>this.db.prepare("UPDATE asset_sync_metadata SET version=? WHERE id=? AND userId=?").run(result.version,source.entityId,this.userId));
          }
          return acknowledgeNotePush(
            this.db, source, result.version, this.profileId, scope.scopeKey,
            this.userId, scope.workspaceId,
          );
        })();
        // 事务已提交：让本机编辑器与 Yjs 房间改用服务端版本号，正在路上的旧版本号保存仍可放行。
        if (rebase) recordNoteVersionRebase(this.db, rebase);
        if(source.entityType === "note" && source.operation === "delete") {
          try { await cleanupNoteDeletionFiles(this.db,(source.payload?._deletionRecovery as {attachments?:Array<{id:string;path:string}>}|undefined)?.attachments || []); }
          catch { /* ACK is durable; unreferenced bytes can be reclaimed by the normal orphan scan. */ }
        }
        continue;
      }

      if (result.status==="conflict" && result.code === "VERSION_CONFLICT") {
        const base = scope.workspaceId===null && source.entityType==="note" && source.operation==="upsert"
          ? this.bases?.get(source.entityId,source.baseVersion) : null;
        if(base) flushLocalNote(source.entityId,true);
        const merged=this.db.transaction(() => {
          const conflictId=this.recordPushConflict(result.mutationId,result.serverVersion,result.serverPayload,rows,scope.scopeKey,base);
          markMutationSynced(this.db, result.mutationId);
          for (const id of superseded) markMutationSynced(this.db, id);
          const remote=result.serverPayload;
          if(!conflictId || !base || !source.payload || !remote || remote.userId!==remoteUserId
            || remote.version!==result.serverVersion || this.db.prepare("SELECT 1 FROM sync_outbox WHERE entityType='note' AND entityId=?").get(source.entityId)) return false;
          const current=this.db.prepare("SELECT * FROM notes WHERE userId=? AND workspaceId IS NULL AND id=?").get(this.userId,source.entityId) as Record<string,unknown>|undefined;
          if(!current || current.content!==source.payload.content || current.title!==source.payload.title || current.version!==source.payload.version) return false;
          const mergedPayload=mergeNote(base,source.payload,remote);
          if(!mergedPayload)return false;
          applyConflictResolution(this.db,{conflictId,deviceId:this.deviceId,userId:this.userId,resolution:"manual",mergedPayload});
          return true;
        })();
        if(merged){
          announceAppliedLocalNotes(this.userId,[{noteId:source.entityId,operation:"upsert"}]);
          this.rerunRequested=true;
        }
        continue;
      }

      // 其它失败保留在 Outbox 等待重试；retryCount 只增不删。
      markMutationFailed(this.db, result.mutationId, result.code || "SERVER_ERROR");
      for (const id of superseded) {
        markMutationFailed(this.db, id, result.code || "SERVER_ERROR");
      }
    }

    // 兜底：服务端若漏回某些 mutation 的结果（部分响应、协议不一致），
    // 对应条目会留在 inflight 而永不重试。统一退回 pending，
    // 重复推送由 mutationId 幂等保证安全。
    this.recoverCurrentPush();
    if (truncatedByBytes) this.rerunRequested = true;
    else if (rows.length < SYNC_PUSH_MAX_MUTATIONS) this.pushMaxPayloadBytes = SYNC_PUSH_MAX_PAYLOAD_BYTES;
  }

  private recoverCurrentPush(): void {
    recoverInflightMutations(this.db, this.inflightPushIds);
    this.inflightPushIds = [];
  }

  /**
   * 把 push 冲突落入冲突台账。
   *
   * 必须同时保留本地 payload 与服务端当前内容，否则用户无法恢复其中一方。
   */
  private recordPushConflict(
    mutationId: string,
    serverVersion: number | undefined,
    serverPayload: Record<string,unknown> | undefined,
    rows: ReturnType<typeof listPendingMutations>,
    scopeKey: string,
    basePayload?: Record<string,unknown>|null,
  ): string | undefined {
    const source = rows.find((row) => row.mutationId === mutationId);
    if (!source) return;

    let localPayload: Record<string, unknown> | null = null;
    try {
      const terminal=source.entityType === "note" ? rows.find(row=>row.entityType === "note" && row.entityId===source.entityId && row.operation === "delete") : undefined;
      localPayload = terminal?.payload ? JSON.parse(terminal.payload) : source.payload ? JSON.parse(source.payload) : null;
    } catch {
      localPayload = null;
    }

    const id=recordConflict(this.db, {
      profileId: this.profileId,
      scopeKey,basePayload,
      entityType: source.entityType,
      entityId: source.entityId,
      localVersion: source.baseVersion,
      remoteVersion: serverVersion ?? null,
      localPayload,
      remotePayload: serverPayload ?? (serverVersion === undefined ? null : {version:serverVersion}),
    });

    logSyncWarn("engine.conflict", {
      profileId: this.profileId,
      entityType: source.entityType,
      entityId: source.entityId,
      errorCode: "VERSION_CONFLICT",
    });
    return id;
  }

  // -------------------------------------------------------------------------
  // Pull + Apply + ACK
  // -------------------------------------------------------------------------

  /** keepPending：有未推送修改的内容只跳过、不登记冲突，留给紧接着的推送判断。 */
  private async runPull(scope: SyncScopeDescriptor, options: { keepPending?: boolean } = {}): Promise<void> {
    this.phase = "pulling";

    const cursor = getSyncState(this.db, this.profileId, scope.scopeKey);
    let after = cursor?.lastSequence ?? 0;

    const subscription = this.treeSubscription(scope.scopeKey);
    const changes = subscription
      ? await this.client.changes<SyncNegotiatedEntityType>(
        after, undefined, scope.scopeKey, subscription,
      )
      : await this.client.changes(after, undefined, scope.scopeKey);
    if (this.stopped) return;
    this.remoteSequence = changes.serverSequence;
    this.lastPullAt = new Date().toISOString();

    if (changes.resetRequired) {
      // 游标太旧，增量已被清理。复位游标走 snapshot 重建；
      // 只清游标，不动本地数据与 Outbox。
      logSyncWarn("engine.reset-required", {
        profileId: this.profileId,
        pullSequence: after,
      });
      this.idleAcks.delete(scope.scopeKey);
      if(changes.accessFingerprint && changes.accessFingerprint!==scope.accessFingerprint)throw new SyncError("SERVER_ERROR","SCOPE_CHANGED");
      await this.runSnapshotRebuild(scope,true);
      return;
    }

    if (changes.items.length === 0) {
      if(changes.hasMore)this.rerunRequested=true;
      const key=JSON.stringify([scope.accessFingerprint,subscription?.entityTypes,changes.nextSequence]);
      const previous=this.idleAcks.get(scope.scopeKey);
      if(after===changes.nextSequence && !cursor?.lastError && previous?.key===key && performance.now()-previous.at<30000)return;
      this.idleAcks.delete(scope.scopeKey);
      advanceSyncState(this.db, this.profileId, changes.nextSequence, scope.scopeKey);
      const receipt=await this.client.ack(this.deviceId, changes.nextSequence, scope.scopeKey, subscription);
      if(receipt.lastSequence===changes.nextSequence && receipt.accessFingerprint===scope.accessFingerprint)
        this.idleAcks.set(scope.scopeKey,{key,at:performance.now()});
      return;
    }

    // Change Feed 只给"哪些实体变了"，完整内容通过 snapshot 单点拉取。
    // 这样协议不必在 feed 里塞正文，也避免历史变更累积成巨大响应。
    this.phase = "applying";
    const payloads = await this.fetchEntityPayloads(changes.items, scope, subscription);
    if (this.stopped) return;
    const businessPayloads = payloads.filter(
      (item): item is RemoteEntityPayload => item.entityType !== "knowledge_tree_node" && item.entityType !== "attachment_organization",
    );
    const missingNotebooks = await resolveMissingNoteNotebooks({
      db: this.db,
      items: businessPayloads,
      scope,
      fetchSnapshotPage: (cursor, limit) => this.client.snapshot(cursor, 0, limit, scope.scopeKey),
    });
    if (this.stopped) return;
    const effectiveBusinessPayloads = missingNotebooks.length > 0
      ? [...missingNotebooks, ...businessPayloads]
      : businessPayloads;
    const treePayloads = payloads.filter(
      (item): item is TreeRemotePayload => item.entityType === "knowledge_tree_node",
    );
    const noteIds = [...new Set(effectiveBusinessPayloads.filter((item) => item.entityType === "note").map((item) => item.entityId))];
    // 本机 Yjs 房间里尚未落盘的输入先写回 notes：它们随之进入 Outbox，下面按"本机有未推送修改"
    // 处理（保留两边/登记冲突），不会被这次拉取覆盖后又在落盘时因版本号对不上被静默丢弃。
    for (const noteId of noteIds) flushLocalNote(noteId);
    const notesBefore = this.readNoteFingerprints(noteIds, scope);
    const result = applyRemoteChanges(this.db,effectiveBusinessPayloads,{
      userId:this.userId,scopeKey:scope.scopeKey,workspaceId:scope.workspaceId,profileId:this.profileId,
    });
    if(this.bases && scope.workspaceId===null && !result.skipped){
      for(const item of effectiveBusinessPayloads)if(item.entityType==="note" && item.operation==="upsert" && item.payload)
        this.bases.remember(item.payload);
    }
    const notesAfter = this.readNoteFingerprints(noteIds, scope);
    this.restoreParentLinks(effectiveBusinessPayloads,scope);
    if (result.tasksApplied) notifyLocalTasksChanged(this.userId, scope.workspaceId);
    const treeResult = this.applyKnowledgeTreePayloads(treePayloads, scope);
    const remoteUserId = getProfile(this.db, this.profileId)?.remoteUserId ?? null;
    receiveAssetMetadata(this.db,payloads.filter(item=>item.entityType==="attachment_organization").map(item=>{
      if (item.operation !== "upsert" || !item.payload) throw new SyncError("SERVER_ERROR","附件目录缺少版本化快照");
      return normalizeIncomingAssetMetadata(item.entityId,item.payload,this.userId,remoteUserId);
    }),this.profileId,this.userId);

    for (const conflict of options.keepPending ? [] : result.pendingConflicts) {
      // 本地有未推送修改，远端也变了：登记冲突，两侧都保留。
      recordConflict(this.db, {
        profileId: this.profileId,
        scopeKey: scope.scopeKey,
        entityType: conflict.entityType,
        entityId: conflict.entityId,
        remotePayload: conflict.payload ?? null,
        localPayload: this.readLocalSnapshot(conflict, scope),
      });
    }

    // 其他设备的修改已落库：通知本机打开这些笔记的编辑器（含 Markdown 的 Yjs 房间）换成新内容。
    // 否则编辑器继续显示旧正文，接着编辑就只能被判冲突，这些修改也再传不回去。
    announceAppliedLocalNotes(this.userId, noteIds.flatMap((noteId) => {
      const before = notesBefore.get(noteId);
      const now = notesAfter.get(noteId);
      if (before === now) return [];
      return [{ noteId, operation: now === undefined ? "delete" as const : "upsert" as const }];
    }));

    advanceSyncState(this.db, this.profileId, changes.nextSequence, scope.scopeKey);
    await this.client.ack(
      this.deviceId, changes.nextSequence, scope.scopeKey, subscription,
    );

    logSyncInfo("engine.pull-applied", {
      profileId: this.profileId,
      pullSequence: changes.nextSequence,
      applyCount: result.applied + treeResult.applied,
      conflictCount: result.pendingConflicts.length + treeResult.conflicts,
    });

    // 服务端还有更多变更时立即续拉，不必等下个周期。
    if (changes.hasMore) this.rerunRequested = true;
  }

  /**
   * 轻量拉取远端待办项目（GET /api/task-projects）并幂等写入本地 task_projects。
   * - 兼容尚未升级协议的旧版 NAS；
   * - 仅 upsert 远端存在的项目，绝不删除本机自建项目，也不阻断主同步循环。
   */
  private async syncTaskProjects(scope: SyncScopeDescriptor): Promise<void> {
    if (typeof this.client.listTaskProjects !== "function") return;
    const hasTable = Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_projects'").get(),
    );
    if (!hasTable) return;
    try {
      const projects = await this.client.listTaskProjects(scope.workspaceId);
      if (this.stopped || !Array.isArray(projects) || projects.length === 0) return;
      const upsert = this.db.prepare(`
        INSERT INTO task_projects (id, userId, workspaceId, name, icon, color, sortOrder, createdAt, updatedAt)
        VALUES (@id, @userId, @workspaceId, @name, @icon, @color, @sortOrder,
                COALESCE(@createdAt, datetime('now')), COALESCE(@updatedAt, datetime('now')))
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          icon = excluded.icon,
          color = excluded.color,
          sortOrder = excluded.sortOrder,
          updatedAt = COALESCE(@updatedAt, task_projects.updatedAt)
        WHERE task_projects.workspaceId IS excluded.workspaceId
          AND (excluded.workspaceId IS NOT NULL OR task_projects.userId = excluded.userId)
          AND (task_projects.name IS NOT excluded.name
            OR task_projects.icon IS NOT excluded.icon
            OR task_projects.color IS NOT excluded.color
            OR task_projects.sortOrder IS NOT excluded.sortOrder
            OR task_projects.updatedAt IS NOT COALESCE(@updatedAt, task_projects.updatedAt))
      `);
      const changed = runWithOutboxSuppressed(() => this.db.transaction(() => runChangeFeedSuppressed(this.db, () => {
        let changed = false;
        for (const project of projects) {
          if (!project || typeof project.id !== "string" || !project.id || typeof project.name !== "string") continue;
          const sortOrder = Number.isFinite(Number(project.sortOrder)) ? Math.trunc(Number(project.sortOrder)) : 0;
          const result = upsert.run({
            id: project.id,
            userId: this.userId,
            workspaceId: scope.workspaceId,
            name: project.name,
            icon: typeof project.icon === "string" && project.icon ? project.icon : "folder",
            color: typeof project.color === "string" && project.color ? project.color : "#6366f1",
            sortOrder,
            createdAt: typeof project.createdAt === "string" && project.createdAt ? project.createdAt : null,
            updatedAt: typeof project.updatedAt === "string" && project.updatedAt ? project.updatedAt : null,
          });
          if (result.changes > 0) changed = true;
        }
        return changed;
      }))());
      if (changed) notifyLocalTasksChanged(this.userId, scope.workspaceId);
    } catch {
      /* 远端项目拉取失败不阻断核心笔记与任务同步，下一轮自动重试 */
    }
  }

  /**
   * 按 Change Feed 条目取回实体内容。
   *
   * delete 不需要内容；upsert 通过 snapshot 精确定位。
   * 这里逐类批量拉取，避免为每条变更单独发一次请求。
   */
  private async fetchEntityPayloads(
    items: Array<{ entityType: SyncNegotiatedEntityType; entityId: string; operation: string }>,
    scope: SyncScopeDescriptor,
    subscription?: SyncProtocolSubscription,
  ): Promise<EngineRemotePayload[]> {
    const includeFolders = items.some(item=>item.entityType==="attachment_organization");
    const deletions: EngineRemotePayload[] = [];
    const wanted = new Set<string>();

    // Only the last operation per identity describes its state in Snapshot.
    const latest = new Map(items.map((item) => [`${item.entityType}\u0000${item.entityId}`, item]));
    for (const item of latest.values()) {
      if (item.operation === "delete") {
        deletions.push(item.entityType === "knowledge_tree_node"
          ? {
              entityType: "knowledge_tree_node",
              entityId: item.entityId,
              operation: "delete",
            }
          : {
              entityType: item.entityType as RemoteEntityPayload["entityType"],
              entityId: item.entityId,
              operation: "delete",
            });
        continue;
      }
      wanted.add(`${item.entityType}\u0000${item.entityId}`);
    }

    if (wanted.size === 0) return deletions;

    // 按实体精确定位 snapshot 条目，不再从库首逐页翻（见 snapshotSeek.ts）。
    const entries = await fetchSnapshotEntities<SyncNegotiatedEntityType>({
      wanted: [...wanted].map((key) => {
        const [entityType, entityId] = key.split("\u0000") as [SyncNegotiatedEntityType, string];
        return { entityType, entityId };
      }),
      includeAssetFolders: includeFolders,
      fetchPage: (cursor, limit) => (subscription
        ? this.client.snapshot<SyncNegotiatedEntityType>(cursor, 0, limit, scope.scopeKey, subscription)
        : this.client.snapshot(cursor, 0, limit, scope.scopeKey)) as Promise<RemoteSnapshotPage<SyncNegotiatedEntityType>>,
    });
    const upserts: EngineRemotePayload[] = [];
    for (const entry of entries) {
      wanted.delete(`${entry.entityType}\u0000${entry.entityId}`);
      upserts.push(entry.entityType === "knowledge_tree_node"
        ? {
            entityType: "knowledge_tree_node",
            entityId: entry.entityId,
            operation: "upsert",
            payload: entry.payload,
          }
        : {
            entityType: entry.entityType as RemoteEntityPayload["entityType"],
            entityId: entry.entityId,
            operation: "upsert",
            payload: entry.payload,
          });
    }

    if (wanted.size > 0) {
      throw new SyncError(
        "SERVER_ERROR",
        `Snapshot 未返回 ${wanted.size} 个 Change Feed upsert payload，禁止推进同步游标`,
        { step: "snapshot.hydrate-change-feed", reason: "SNAPSHOT_PAYLOAD_MISSING" },
      );
    }

    // Apply only the final operation for each entity in this feed page.
    return [...upserts, ...deletions];
  }

  private readLocalTreeSnapshot(
    entityId: string,
    scope: SyncScopeDescriptor,
  ): Record<string, unknown> | null {
    const row = this.db.prepare(`
      SELECT id, userId, workspaceId, parentId, nodeType, resourceType, resourceId,
             sortOrder, isDeleted, deletedAt, createdAt, updatedAt
      FROM knowledge_tree_nodes
      WHERE id = ? AND workspaceId IS ? AND (? IS NOT NULL OR userId = ?)
    `).get(entityId, scope.workspaceId, scope.workspaceId, this.userId) as
      | Record<string, unknown>
      | undefined;
    return row || null;
  }

  private applyKnowledgeTreePayloads(
    items: TreeRemotePayload[],
    scope: SyncScopeDescriptor,
  ): { applied: number; conflicts: number } {
    if (items.length === 0) return { applied: 0, conflicts: 0 };
    const applicable: Array<
      ({ entityId: string; operation: "upsert"; payload: Record<string, unknown> })
      | { entityId: string; operation: "delete" }
    > = [];
    let conflicts = 0;

    for (const item of items) {
      if (this.hasUnresolvedTreeConflict(scope.scopeKey, item.entityId)) {
        conflicts += 1;
        continue;
      }
      const pending = this.db.prepare(`
        SELECT 1 FROM sync_outbox
        WHERE profileId = ? AND scopeKey = ?
          AND entityType = 'knowledge_tree_node' AND entityId = ?
          AND status IN ('pending', 'inflight', 'failed')
        LIMIT 1
      `).get(this.profileId, scope.scopeKey, item.entityId);
      if (pending) {
        const localPayload = this.readLocalTreeSnapshot(item.entityId, scope);
        const remotePayload = item.operation === "upsert" ? item.payload ?? null : null;
        if (!localPayload && !remotePayload) {
          throw new SyncError(
            "VERSION_CONFLICT",
            "知识树删除与本机待同步删除发生竞争，禁止推进同步游标",
            {
              step: "knowledge_tree_node",
              entityType: "knowledge_tree_node",
              entityId: redactEntityId(item.entityId),
              reason: "TREE_DELETE_RACE",
            },
          );
        }
        // 本机与远端结构字段完全一致（如刚推上去的业务实体触发了服务端树投影回声，仅 userId / updatedAt 不同）
        // 不是目录冲突，跳过误报；保留待推队列由后续 push 幂等收敛。
        if (localPayload && remotePayload && isSameTreeStructure(localPayload, remotePayload)) {
          continue;
        }
        recordConflict(this.db, {
          profileId: this.profileId,
          scopeKey: scope.scopeKey,
          entityType: "knowledge_tree_node",
          entityId: item.entityId,
          localPayload,
          remotePayload,
        });
        conflicts += 1;
        continue;
      }
      if (item.operation === "upsert") {
        if (!item.payload) throw new SyncError("SERVER_ERROR", "知识树 upsert 缺少 payload");
        applicable.push({
          entityId: item.entityId,
          operation: "upsert",
          payload: item.payload,
        });
      } else {
        applicable.push({ entityId: item.entityId, operation: "delete" });
      }
    }

    if (applicable.length > 0) {
      applyKnowledgeTreeChangesLocal(this.db, applicable, {
        userId: this.userId,
        workspaceId: scope.workspaceId,
        profileId: this.profileId,
      });
    }
    return { applied: applicable.length, conflicts };
  }

  /** 笔记可见状态的指纹（版本、回收站、标题、正文），用于判断拉取是否真的改了它。 */
  private readNoteFingerprints(noteIds: string[], scope: SyncScopeDescriptor): Map<string, string> {
    const fingerprints = new Map<string, string>();
    for (let offset = 0; offset < noteIds.length; offset += 200) {
      const ids = noteIds.slice(offset, offset + 200);
      const rows = this.db.prepare(`
        SELECT id, version, isTrashed, title, content FROM notes
        WHERE id IN (${ids.map(() => "?").join(",")}) AND workspaceId IS ? AND (? IS NOT NULL OR userId = ?)
      `).all(...ids, scope.workspaceId, scope.workspaceId, this.userId) as
        Array<{ id: string; version: number; isTrashed: number; title: string; content: string }>;
      for (const row of rows) {
        fingerprints.set(row.id, `${row.version}\u0000${row.isTrashed}\u0000${row.title}\u0000${row.content}`);
      }
    }
    return fingerprints;
  }

  /** 读取本地当前内容，作为冲突的 local 一方留存。 */
  private readLocalSnapshot(
    item: RemoteEntityPayload,
    scope: SyncScopeDescriptor,
  ): Record<string, unknown> | null {
    if (item.entityType !== "note") return null;
    const row = this.db.prepare(`
      SELECT id, title, content, contentText, themeId, version, updatedAt
      FROM notes WHERE id = ? AND workspaceId IS ? AND (? IS NOT NULL OR userId = ?)
    `).get(item.entityId, scope.workspaceId, scope.workspaceId, this.userId) as
      | Record<string, unknown>
      | undefined;
    return row || null;
  }

  /**
   * Snapshot 全量重建。
   *
   * 只在服务端明确要求 reset 时执行。逐页应用，
   * 期间同样抑制 Outbox，避免把远端内容当成本地修改推回去。
   */
  private async runSnapshotRebuild(scope: SyncScopeDescriptor, reset = false): Promise<void> {
    this.phase = "applying";
    const subscription = this.treeSubscription(scope.scopeKey);
    let cursor: string | null = null;
    let snapshotSequence = 0;
    let guard = 0;
    let applied = 0;
    let tasksApplied = false;
    const seen = new Map<string,Set<string>>();
    const parentLinks:RemoteEntityPayload[] = [];
    const assetEntries:Record<string,unknown>[] = [];
    const allTreeEntries:TreeRemotePayload[] = [];
    let heldNotebooks:RemoteEntityPayload[] = [];
    const remoteUserId = getProfile(this.db, this.profileId)?.remoteUserId ?? null;

    do {
      if (this.stopped) return;
      let page: RemoteSnapshotPage<SyncNegotiatedEntityType>;
      try {
        page = subscription
          ? await this.client.snapshot<SyncNegotiatedEntityType>(
            cursor, snapshotSequence, this.snapshotPageLimit, scope.scopeKey, subscription,
          )
          : await this.client.snapshot(
            cursor, snapshotSequence, this.snapshotPageLimit, scope.scopeKey,
          );
      } catch (error) {
        if (!this.stopped && error instanceof SyncError && error.code === "NETWORK_UNAVAILABLE") {
          this.snapshotPageLimit = Math.max(1, Math.floor(this.snapshotPageLimit / 2));
        }
        throw error;
      }
      if (this.stopped) return;
      if (page.nextCursor && page.nextCursor === cursor) {
        throw new SyncError("SERVER_ERROR","Snapshot 分页游标没有前进");
      }
      if (snapshotSequence === 0) snapshotSequence = page.snapshotSequence;
      for (const entry of page.items) {
        const ids=seen.get(entry.entityType) || new Set<string>();
        ids.add(entry.entityId);
        seen.set(entry.entityType,ids);
        if (entry.entityType === "notebook" || entry.entityType === "task") {
          parentLinks.push({
            entityType:entry.entityType,
            entityId:entry.entityId,
            operation:"upsert",
            payload:entry.payload,
          });
        }
      }

      const businessEntries: RemoteEntityPayload[] = [];
      for (const entry of page.items) {
        if (entry.entityType === "attachment_organization") {
          assetEntries.push(normalizeIncomingAssetMetadata(entry.entityId,entry.payload,this.userId,remoteUserId));
        } else if (entry.entityType === "knowledge_tree_node") {
          allTreeEntries.push({
            entityType: "knowledge_tree_node",
            entityId: entry.entityId,
            operation: "upsert",
            payload: entry.payload,
          });
        } else if (entry.entityType === "notebook") {
          heldNotebooks.push({
            entityType: "notebook",
            entityId: entry.entityId,
            operation: "upsert",
            payload: entry.payload,
          });
        } else {
          businessEntries.push({
            entityType: entry.entityType as RemoteEntityPayload["entityType"],
            entityId: entry.entityId,
            operation: "upsert",
            payload: entry.payload,
          });
        }
      }
      // 目录跨页攒齐再按父先子后整体落库，避免跨页父子目录先被拍平或笔记先于目录到达。
      const notebookSegmentOpen = Boolean(page.nextCursor) && businessEntries.length === 0 && allTreeEntries.length === 0 && assetEntries.length === 0 && heldNotebooks.length > 0;
      if (!notebookSegmentOpen && (heldNotebooks.length > 0 || businessEntries.length > 0)) {
        let pageBatch = heldNotebooks.length > 0 ? [...heldNotebooks, ...businessEntries] : businessEntries;
        heldNotebooks = [];
        const missingNotebooks = await resolveMissingNoteNotebooks({
          db: this.db,
          items: pageBatch,
          scope,
          fetchSnapshotPage: (seekCursor, limit) => this.client.snapshot(seekCursor, 0, limit, scope.scopeKey),
        });
        if (this.stopped) return;
        if (missingNotebooks.length > 0) {
          const seenNotebooks = seen.get("notebook") || new Set<string>();
          for (const nb of missingNotebooks) {
            seenNotebooks.add(nb.entityId);
            parentLinks.push(nb);
          }
          seen.set("notebook", seenNotebooks);
          pageBatch = [...missingNotebooks, ...pageBatch];
        }
        const result = applyRemoteChanges(
          this.db,
          pageBatch,
          { userId:this.userId,scopeKey:scope.scopeKey,workspaceId:scope.workspaceId,profileId:this.profileId },
        );
        applied += result.applied;
        tasksApplied ||= result.tasksApplied;
      }

      cursor = page.nextCursor;
      guard += 1;
    } while (cursor && guard < syncSnapshotMaxPages(this.snapshotPageLimit));

    if (this.stopped) return;
    if (cursor) throw new SyncError("SERVER_ERROR","Snapshot 分页超过安全上限");
    if (heldNotebooks.length > 0) {
      const result = applyRemoteChanges(
        this.db,
        heldNotebooks,
        { userId:this.userId,scopeKey:scope.scopeKey,workspaceId:scope.workspaceId,profileId:this.profileId },
      );
      applied += result.applied;
    }
    this.restoreParentLinks(parentLinks,scope);
    if (allTreeEntries.length > 0) {
      const treeResult = this.applyKnowledgeTreePayloads(allTreeEntries, scope);
      applied += treeResult.applied;
    }
    if (this.assetSubscribed && scope.workspaceId === null) this.receiveAssetBaseline(assetEntries);
    const tasksRemoved = scope.workspaceId ? this.pruneWorkspaceSnapshot(scope, seen) : false;
    if (tasksApplied || tasksRemoved) notifyLocalTasksChanged(this.userId, scope.workspaceId);

    // 重建完成后游标落在 snapshot 时间点，之后继续增量。
    this.db.transaction(()=>{
      if(reset)resetSyncState(this.db, this.profileId, scope.scopeKey);
      advanceSyncState(this.db, this.profileId, snapshotSequence, scope.scopeKey);
    })();
    await this.client.ack(
      this.deviceId, snapshotSequence, scope.scopeKey, subscription,
    );

    if (this.assetSubscribed && scope.workspaceId === null) this.markAssetBindingReady();

    logSyncInfo("engine.snapshot-rebuilt", {
      profileId: this.profileId,
      pullSequence: snapshotSequence,
      applyCount: applied,
    });
  }

  private restoreParentLinks(items:RemoteEntityPayload[],scope:SyncScopeDescriptor):void {
    const links=items.filter((item)=>item.operation === "upsert"
      && (item.entityType === "notebook" || item.entityType === "task")
      && typeof item.payload?.parentId === "string");
    if (!links.length) return;
    const failure:SyncFailureDiagnostic={stage:"engine:applying"};
    try {
      runWithOutboxSuppressed(()=>runChangeFeedSuppressed(this.db,()=>this.db.transaction(()=>{
        // 目录的父子链接受数据库触发器守卫（父目录必须未删除），不能直接 UPDATE parentId：
        // 已删除的父目录要由 relinkNotebookParents 按同样的规则临时处理。
        // 有未上传改动的目录已被 applyRemoteChanges 跳过（交冲突流程），这里同样不能重新挂父目录，
        // 否则用户尚未上传的"移动"会被远端的父目录悄悄覆盖。
        const pendingNotebooks=new Set((this.db.prepare(`SELECT DISTINCT entityId FROM sync_outbox
          WHERE profileId=? AND entityType='notebook' AND scopeKey=? AND status IN ('pending','inflight','failed')`)
          .all(this.profileId,scope.scopeKey) as Array<{entityId:string}>).map((row)=>row.entityId));
        relinkNotebookParents(this.db,links.filter((item)=>item.entityType === "notebook")
          .map((item)=>({id:item.entityId,parentId:String(item.payload!.parentId)})),
        {userId:this.userId,workspaceId:scope.workspaceId},failure,pendingNotebooks);
        for(const item of links){
          if(item.entityType !== "task")continue;
          const parentId=String(item.payload!.parentId);
          const parent=this.db.prepare("SELECT 1 FROM tasks WHERE id=? AND workspaceId IS ?")
            .get(parentId,scope.workspaceId);
          if(parent)this.db.prepare("UPDATE tasks SET parentId=? WHERE id=? AND workspaceId IS ?")
            .run(parentId,item.entityId,scope.workspaceId);
        }
      })()));
    } catch (error) {
      throw classifyApplyFailure(error,{...failure});
    }
  }

  private pruneWorkspaceSnapshot(scope:SyncScopeDescriptor,seen:Map<string,Set<string>>):boolean {
    const removeMissing=(table:string,entityType:string,extra="")=>{
      const ids=[...(seen.get(entityType) || [])];
      const placeholders=ids.map(()=>"?").join(",");
      return this.db.prepare(`DELETE FROM ${table} WHERE workspaceId=?
        ${ids.length ? `AND id NOT IN (${placeholders})` : ""}
        AND NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.profileId=? AND o.scopeKey=?
          AND o.entityType=? AND o.entityId=${table}.id AND o.status IN ('pending','inflight','failed'))
        AND NOT EXISTS (SELECT 1 FROM sync_conflicts c WHERE c.profileId=? AND c.scopeKey=?
          AND c.entityType=? AND c.entityId=${table}.id AND c.status='unresolved')
        ${extra}`).run(scope.workspaceId,...ids,this.profileId,scope.scopeKey,entityType,this.profileId,scope.scopeKey,entityType);
    };
    const removeComposite=(table:string,entityType:string,idSql:string,scopeSql:string)=>{
      const ids=[...(seen.get(entityType) || [])];
      const placeholders=ids.map(()=>"?").join(",");
      this.db.prepare(`DELETE FROM ${table} WHERE ${scopeSql}
        ${ids.length ? `AND (${idSql}) NOT IN (${placeholders})` : ""}
        AND NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.profileId=? AND o.scopeKey=?
          AND o.entityType=? AND o.entityId=(${idSql}) AND o.status IN ('pending','inflight','failed'))
        AND NOT EXISTS (SELECT 1 FROM sync_conflicts c WHERE c.profileId=? AND c.scopeKey=?
          AND c.entityType=? AND c.entityId=(${idSql}) AND c.status='unresolved')`)
        .run(scope.workspaceId,...ids,this.profileId,scope.scopeKey,entityType,this.profileId,scope.scopeKey,entityType);
    };
    return runWithOutboxSuppressed(()=>runChangeFeedSuppressed(this.db,()=>this.db.transaction(()=>{
      removeMissing("attachments","attachment");
      removeComposite("favorites","favorite","favorites.userId || ':' || favorites.noteId","favorites.workspaceId=?");
      removeComposite("note_tags","note_tag","note_tags.noteId || ':' || note_tags.tagId","note_tags.noteId IN (SELECT id FROM notes WHERE workspaceId=?)");
      removeComposite("task_reminders","task_reminder","task_reminders.id","task_reminders.taskId IN (SELECT id FROM tasks WHERE workspaceId=?)");
      const tasksRemoved = removeMissing("tasks","task","AND NOT EXISTS (SELECT 1 FROM task_reminders r WHERE r.taskId=tasks.id)").changes > 0;
      removeMissing("diaries","diary");
      removeMissing("mindmaps","mindmap");
      removeMissing("notes","note",`AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.noteId=notes.id)
        AND NOT EXISTS (SELECT 1 FROM note_tags nt WHERE nt.noteId=notes.id)
        AND NOT EXISTS (SELECT 1 FROM favorites f WHERE f.noteId=notes.id)`);
      removeMissing("notebooks","notebook",`AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.notebookId=notebooks.id)
        AND NOT EXISTS (SELECT 1 FROM notebooks child WHERE child.parentId=notebooks.id)`);
      removeMissing("tags","tag","AND NOT EXISTS (SELECT 1 FROM note_tags nt WHERE nt.tagId=tags.id)");
      return tasksRemoved;
    })()));
  }
}
