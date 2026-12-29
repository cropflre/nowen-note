import { withEncryptedBlocksSupport } from "../lib/encryptedNotes.js";
import {
  SYNC_PERSONAL_SCOPE_KEY,
  SYNC_V2_BASE_PATH,
  SYNC_V2_ROUTES,
} from "./constants";
import { SyncError } from "./errors";
import { redirectError } from "./serverRequest";
import { isSyncEntityType, isSyncNegotiatedEntityType, isSyncOperation } from "./types";
import type { SyncScopeDescriptor } from "./scope";
import type {
  SyncEntityType,
  SyncNegotiatedEntityType,
  SyncOperation,
} from "./types";

/**
 * Sync V2 远端客户端。
 *
 * 只负责"把请求打到远端并归类错误"，不碰本地数据库。
 * 之所以严格区分错误类别：Engine 要据此决定是继续重试、暂停同步，
 * 还是进入冲突流程。任何情况下这些失败都不得升级为"保存失败"——
 * 本地写入早已成功。
 */

export interface RemoteCredentials {
  serverUrl: string;
  /** 远端访问令牌。过期时同步暂停，本地读写不受影响。 */
  token: string;
}

export interface RemotePlan {
  scopeKey: string;
  accessFingerprint: string;
  assetOrganization?: string | null;
  entityTypes?: SyncNegotiatedEntityType[];
  serverSequence: number;
  minAvailableSequence: number;
  resetRequired: boolean;
  notebookCount: number;
  noteCount: number;
  tagCount: number;
}

export interface RemoteChanges<T extends SyncNegotiatedEntityType = SyncEntityType> {
  scopeKey: string;
  accessFingerprint: string;
  serverSequence: number;
  nextSequence: number;
  hasMore: boolean;
  resetRequired: boolean;
  items: Array<{
    sequence: number;
    entityType: T;
    entityId: string;
    operation: SyncOperation;
  }>;
}

export interface RemoteSnapshotPage<T extends SyncNegotiatedEntityType = SyncEntityType> {
  scopeKey: string;
  accessFingerprint: string;
  snapshotSequence: number;
  hasMore: boolean;
  nextCursor: string | null;
  items: Array<{
    entityType: T;
    entityId: string;
    payload: Record<string, unknown>;
  }>;
}

/** 只要求部分类型带内容的快照页：其余类型可能只有 ID。旧服务端不认识这个要求，会照常带上全部内容。 */
export type RemoteSnapshotOutline<T extends SyncNegotiatedEntityType = SyncEntityType> =
  Omit<RemoteSnapshotPage<T>, "items"> & {
    items: Array<{ entityType: T; entityId: string; payload?: Record<string, unknown> }>;
  };

export interface PushMutationPayload {
  mutationId: string;
  entityType: SyncNegotiatedEntityType;
  entityId: string;
  operation: SyncOperation;
  baseVersion?: number;
  payload?: Record<string, unknown>;
}

export interface PushResultItem {
  mutationId: string;
  status: "applied" | "duplicate" | "conflict" | "rejected";
  version?: number;
  code?: string;
  serverVersion?: number;
  serverPayload?: Record<string, unknown>;
  error?: string;
}

export interface RemotePushResult {
  scopeKey: string;
  accessFingerprint: string;
  serverSequence: number;
  results: PushResultItem[];
}

export interface SyncProtocolSubscription {
  entityTypes: readonly SyncNegotiatedEntityType[];
  deviceId?: string;
}

/** Unknown future entities must stop Pull before the caller advances its cursor or ACKs. */
function assertSupportedItems(
  items: unknown,
  kind: "changes" | "snapshot",
  subscription?: SyncProtocolSubscription,
  payloadTypes?: readonly string[],
): void {
  if (!Array.isArray(items)) throw new SyncError("SERVER_ERROR", "远端同步条目格式无效");
  for (const item of items) {
    if (!item || typeof item !== "object") {
      throw new SyncError("SERVER_ERROR", "远端同步条目格式无效");
    }
    const entry = item as Record<string, unknown>;
    const entitySupported = subscription
      ? isSyncNegotiatedEntityType(entry.entityType)
        && subscription.entityTypes.includes(entry.entityType)
      : isSyncEntityType(entry.entityType);
    if (!entitySupported) {
      throw new SyncError("SERVER_ERROR", `不支持的同步实体：${String(entry.entityType)}`);
    }
    if (typeof entry.entityId !== "string" || !entry.entityId) {
      throw new SyncError("SERVER_ERROR", "远端同步实体 ID 无效");
    }
    if (kind === "changes" && !isSyncOperation(entry.operation)) {
      throw new SyncError("SERVER_ERROR", "远端同步操作无效");
    }
    if (kind === "snapshot" && entry.payload === undefined
      && payloadTypes && !payloadTypes.includes(entry.entityType as string)) continue;
    if (kind === "snapshot" && (!entry.payload || typeof entry.payload !== "object" || Array.isArray(entry.payload))) {
      throw new SyncError("SERVER_ERROR", "远端同步快照载荷无效");
    }
  }
}

export interface RemoteTaskProject {
  id: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  sortOrder?: number | null;
  workspaceId?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

/** 允许测试注入，避免真实网络。 */
export type FetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: "manual";
  },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<any>;
  text: () => Promise<string>;
}>;

const DEFAULT_TIMEOUT_MS = 30_000;
const HEAVY_REQUEST_TIMEOUT_MS = 60_000;
const SAFE_NETWORK_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,48}$/;
/** 复用已被服务端关闭的 keep-alive 连接时，fetch 报出的底层错误码。 */
const STALE_CONNECTION_REASONS = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);
/**
 * 快照单页断流后原样重拉的等待间隔。
 * 全量快照要一页接一页拉完，大库跨外网时只要中途断一页就得从头再来；
 * 连接被重置、复用了已失效的长连接这类断流，换个连接重拉同一页通常马上就好。
 */
const DEFAULT_SNAPSHOT_RETRY_DELAYS_MS: readonly number[] = [300, 1_500];
/** 超时说明这一页对当前链路太重，原样重拉只会再等一轮，交给引擎缩页；引擎停止则不再重拉。 */
const NON_RETRYABLE_SNAPSHOT_REASONS = new Set(["ENGINE_STOPPED", "REQUEST_TIMEOUT", "HTTP_408_TIMEOUT"]);

/** 仅提取标准系统/undici 错误码（如 ECONNRESET / UND_ERR_SOCKET），绝不把 URL、主机名或原文写入诊断。 */
function classifyNetworkErrorReason(error: unknown): string {
  const err = error as { code?: unknown; cause?: { code?: unknown } } | null | undefined;
  const candidate = typeof err?.cause?.code === "string"
    ? err.cause.code
    : typeof err?.code === "string"
      ? err.code
      : "";
  const normalized = candidate.trim().toUpperCase();
  if (normalized && SAFE_NETWORK_ERROR_CODE.test(normalized)) {
    return normalized;
  }
  return "NETWORK_ERROR";
}

function joinUrl(serverUrl: string, route: string, query = "", basePath = SYNC_V2_BASE_PATH): string {
  const base = serverUrl.replace(/\/+$/, "");
  return `${base}${basePath}${route}${query}`;
}

export class SyncRemoteClient {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly hasCustomTimeout: boolean;
  private readonly getToken?: () => string;
  private readonly refreshToken?: () => Promise<string | null>;
  private readonly snapshotRetryDelaysMs: readonly number[];
  private abortSignal: AbortSignal | null = null;

  constructor(
    private readonly credentials: RemoteCredentials,
    options: {
      fetchImpl?: FetchLike;
      timeoutMs?: number;
      getToken?: () => string;
      refreshToken?: () => Promise<string | null>;
      snapshotRetryDelaysMs?: readonly number[];
    } = {},
  ) {
    this.fetchImpl = options.fetchImpl
      ?? (globalThis.fetch as unknown as FetchLike);
    this.hasCustomTimeout = options.timeoutMs !== undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.getToken = options.getToken;
    this.refreshToken = options.refreshToken;
    this.snapshotRetryDelaysMs = options.snapshotRetryDelaysMs ?? DEFAULT_SNAPSHOT_RETRY_DELAYS_MS;
  }

  /** 绑定引擎生命周期取消信号，停机/重登时立即中止在途 HTTP 请求，避免新旧实例竞态。 */
  setAbortSignal(signal: AbortSignal | null): void {
    this.abortSignal = signal;
  }

  /**
   * 统一请求入口。
   *
   * 错误分类是这里最重要的职责：
   * - 网络层异常 / 超时 / 408 → NETWORK_UNAVAILABLE（可重试）
   * - 401                    → 尝试续期并重试一次，仍失效再归为 AUTH_EXPIRED
   * - 403                    → 保留权限拒绝，普通拒绝归为 AUTH_EXPIRED
   * - 404 / 429 / 5xx        → SERVER_ERROR（可重试）
   * - 其它 4xx               → INVALID_PAYLOAD（重发同样会失败，不该无脑轮询）
   */
  private async request<T>(
    route: string,
    init: { method: string; query?: string; body?: unknown; timeoutMs?: number; basePath?: string },
    retriedAuth = false,
    extSignal = this.abortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    const effectiveTimeout = this.hasCustomTimeout
      ? this.timeoutMs
      : (init.timeoutMs ?? this.timeoutMs);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeout);
    const onExtAbort = () => controller.abort();
    if (extSignal?.aborted) {
      controller.abort();
    } else if (extSignal) {
      extSignal.addEventListener("abort", onExtAbort, { once: true });
    }
    let response: Awaited<ReturnType<FetchLike>>;
    let activeRequestToken: string;
    let payload: any;
    let invalidJson = false;
    try {
      controller.signal.throwIfAborted();
      activeRequestToken = this.getToken ? this.getToken() : this.credentials.token;
      response = await this.fetchImpl(
        joinUrl(this.credentials.serverUrl, route, init.query || "", init.basePath),
        {
          method: init.method,
          headers: {
            Authorization: `Bearer ${activeRequestToken}`,
            ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          signal: controller.signal,
          redirect: "manual",
        },
      );
      try {
        payload = await response.json();
      } catch (error) {
        if (controller.signal.aborted || (response.ok && !(error instanceof SyntaxError))) {
          throw error;
        }
        invalidJson = true;
      }
      controller.signal.throwIfAborted();
    } catch (error) {
      const reason = extSignal?.aborted
        ? "ENGINE_STOPPED"
        : timedOut
          ? "REQUEST_TIMEOUT"
          : classifyNetworkErrorReason(error);
      throw new SyncError("NETWORK_UNAVAILABLE", "同步网络请求中断", {
        step: `http.${init.method.toLowerCase()}${route}`,
        reason,
      });
    } finally {
      clearTimeout(timer);
      if (extSignal) extSignal.removeEventListener("abort", onExtAbort);
    }

    if (!response.ok) {
      const redirected = redirectError(response);
      if (redirected) throw redirected;
      const remoteCode = typeof payload?.code === "string" ? payload.code : "";
      if (remoteCode === "ACCESS_REVOKED" || remoteCode === "SCOPE_FORBIDDEN") {
        throw new SyncError(remoteCode, payload?.error || remoteCode);
      }
      if (response.status === 401 && !retriedAuth && this.refreshToken) {
        const refreshed = (this.getToken && this.getToken() !== activeRequestToken)
          || await this.refreshToken();
        if (refreshed) {
          return this.request<T>(route, init, true, extSignal);
        }
      }
      if (response.status === 401 || response.status === 403) {
        throw new SyncError("AUTH_EXPIRED", `远端拒绝访问（${response.status}）`);
      }
      if (response.status === 408) {
        throw new SyncError("NETWORK_UNAVAILABLE", "远端请求超时（408）", {
          step: `http.${init.method.toLowerCase()}${route}`,
          reason: "HTTP_408_TIMEOUT",
        });
      }
      if (response.status === 429) {
        throw new SyncError("SERVER_ERROR", "远端请求频率受限（429）", {
          step: `http.${init.method.toLowerCase()}${route}`,
          reason: "HTTP_429_RATE_LIMITED",
        });
      }
      if (response.status >= 500 || response.status === 404) {
        throw new SyncError("SERVER_ERROR", `远端返回 ${response.status}`);
      }
      throw new SyncError("INVALID_PAYLOAD", `远端返回 ${response.status}`, {
        step: `http.${init.method.toLowerCase()}${route}`,
        reason: `HTTP_${response.status}`,
      });
    }

    if (invalidJson) throw new SyncError("SERVER_ERROR", "远端响应不是合法 JSON");
    return payload as T;
  }

  private query(
    scopeKey: string,
    values: Record<string, string | number | undefined>,
    subscription?: SyncProtocolSubscription,
  ): string {
    const params = new URLSearchParams({ scopeKey });
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined) params.set(key, String(value));
    }
    if (subscription) {
      params.set("entityTypes", subscription.entityTypes.join(","));
      if (subscription.deviceId) params.set("deviceId", subscription.deviceId);
    }
    return `?${params.toString()}`;
  }

  integrity(kind:string,after:string,sequence:number,detail:boolean) {
    return this.request<import("./integrity").IntegrityPage>("/integrity",{
      method:"GET",query:this.query("personal",{v:1,kind,after,sequence,detail:detail?1:0}),
    });
  }

  listScopes(): Promise<SyncScopeDescriptor[]> {
    return this.request<{ items: SyncScopeDescriptor[] }>(SYNC_V2_ROUTES.scopes, {
      method: "GET",
    }).then(({items}) => {
      if(!Array.isArray(items)||!items.some(s=>s?.scopeKey==="personal"&&s.workspaceId===null)
        || new Set(items.map(s=>s.scopeKey)).size!==items.length
        || items.some(s=>!s.accessFingerprint||(s.workspaceId!==null&&typeof s.canWrite!=="boolean")||
          (s.workspaceId===null?s.scopeKey!=="personal":!s.workspaceId||s.scopeKey!=="workspace:"+s.workspaceId)))
        throw new SyncError("SERVER_ERROR","INVALID_SCOPE_LIST");
      return items;
    });
  }

  plan(
    after: number,
    scopeKey = SYNC_PERSONAL_SCOPE_KEY,
    subscription?: SyncProtocolSubscription,
  ): Promise<RemotePlan> {
    return this.request<RemotePlan>(SYNC_V2_ROUTES.plan, {
      method: "GET",
      query: this.query(scopeKey, { after }, subscription),
    });
  }

  changes<T extends SyncNegotiatedEntityType = SyncEntityType>(
    after: number,
    limit?: number,
    scopeKey = SYNC_PERSONAL_SCOPE_KEY,
    subscription?: SyncProtocolSubscription,
  ): Promise<RemoteChanges<T>> {
    const query = this.query(scopeKey, { after, limit }, subscription);
    return this.request<RemoteChanges<T>>(SYNC_V2_ROUTES.changes, { method: "GET", query })
      .then((response) => {
        assertSupportedItems(response.items, "changes", subscription);
        const {nextSequence:next,serverSequence:head}=response;
        // A restored personal server can have a shorter feed. Never ACK that
        // empty page directly. Require a complete rebuild before rebasing.
        if(scopeKey==="personal"&&response.scopeKey===scopeKey&&response.accessFingerprint&&
          Number.isSafeInteger(head)&&head>=0&&head<after&&next===head&&!response.hasMore&&!response.items.length)
          return {...response,resetRequired:true};
        let previous=after;
        if((response.scopeKey!==undefined&&response.scopeKey!==scopeKey)||
          !Number.isSafeInteger(next)||next<after||(response.hasMore&&next===after)||
          (head!==undefined&&(!Number.isSafeInteger(head)||head<0||(!response.resetRequired&&head<next)))||
          response.items.some(({sequence})=>{
            if(!Number.isSafeInteger(sequence)||sequence<=previous||sequence>next)return true;
            previous=sequence;return false;
          }))throw new SyncError("SERVER_ERROR","INVALID_CHANGE_CURSOR");
        return response;
      });
  }

  /**
   * 取一页快照。给出 payloadTypes 时只有这些类型必须带内容，其余类型只核对 ID，
   * 大库核对完整性、取目录结构时不必再下载一遍正文。
   */
  snapshot<T extends SyncNegotiatedEntityType = SyncEntityType>(
    cursor: string | null,
    snapshotSequence: number,
    limit?: number,
    scopeKey?: string,
    subscription?: SyncProtocolSubscription,
  ): Promise<RemoteSnapshotPage<T>>;
  snapshot<T extends SyncNegotiatedEntityType = SyncEntityType>(
    cursor: string | null,
    snapshotSequence: number,
    limit: number,
    scopeKey: string,
    subscription: SyncProtocolSubscription | undefined,
    payloadTypes: readonly SyncNegotiatedEntityType[],
  ): Promise<RemoteSnapshotOutline<T>>;
  async snapshot<T extends SyncNegotiatedEntityType = SyncEntityType>(
    cursor: string | null,
    snapshotSequence: number,
    limit?: number,
    scopeKey = SYNC_PERSONAL_SCOPE_KEY,
    subscription?: SyncProtocolSubscription,
    payloadTypes?: readonly SyncNegotiatedEntityType[],
  ): Promise<RemoteSnapshotPage<T>> {
    const query = this.query(scopeKey, {
      cursor: cursor || undefined,
      snapshotSequence: snapshotSequence > 0 ? snapshotSequence : undefined,
      limit,
      payloads: payloadTypes?.join(","),
    }, subscription);
    let dropped: SyncError | null = null;
    for (let attempt = 0; ; attempt += 1) {
      let response: RemoteSnapshotPage<T>;
      try {
        response = await this.request<RemoteSnapshotPage<T>>(SYNC_V2_ROUTES.snapshot, {
          method: "GET",
          query,
          timeoutMs: HEAVY_REQUEST_TIMEOUT_MS,
        });
      } catch (error) {
        // 旧版服务端发出这一页时已把绑定会话推进到下一页，会拒绝重拉：
        // 仍按断流处理（下一轮从第一页重来），不能让调用方误判成"服务端不支持该协议"。
        if (dropped && error instanceof SyncError && error.code === "INVALID_PAYLOAD"
          && error.diagnostic?.reason === "HTTP_400") {
          throw dropped;
        }
        const retryable = error instanceof SyncError && error.code === "NETWORK_UNAVAILABLE"
          && !NON_RETRYABLE_SNAPSHOT_REASONS.has(error.diagnostic?.reason ?? "");
        if (!retryable || attempt >= this.snapshotRetryDelaysMs.length || this.abortSignal?.aborted) {
          throw error;
        }
        dropped ??= error;
        await new Promise<void>((resolve) => setTimeout(resolve, this.snapshotRetryDelaysMs[attempt]));
        continue;
      }
      assertSupportedItems(response.items, "snapshot", subscription, payloadTypes);
      if((response.scopeKey!==undefined&&response.scopeKey!==scopeKey)||
        !Number.isSafeInteger(response.snapshotSequence)||response.snapshotSequence<0||
        (snapshotSequence>0&&response.snapshotSequence!==snapshotSequence)||
        typeof response.hasMore!=="boolean"||
        (response.hasMore?typeof response.nextCursor!=="string"||!response.nextCursor||response.nextCursor===cursor:response.nextCursor!=null))
        throw new SyncError("SERVER_ERROR","INVALID_SNAPSHOT_CURSOR");
      return response;
    }
  }

  push(
    deviceId: string,
    mutations: PushMutationPayload[],
    scopeKey = SYNC_PERSONAL_SCOPE_KEY,
    subscription?: SyncProtocolSubscription,
  ): Promise<RemotePushResult> {
    return this.postRetryingStaleConnection<RemotePushResult>(SYNC_V2_ROUTES.push, {
      method: "POST",
      query: this.query(scopeKey, {}, subscription),
      timeoutMs: HEAVY_REQUEST_TIMEOUT_MS,
      body: {
        scopeKey, deviceId,
        mutations: mutations.map((mutation) => mutation.entityType === "note" && mutation.operation === "upsert" && mutation.payload
          ? { ...mutation, payload: withEncryptedBlocksSupport(mutation.payload) }
          : mutation),
      },
    });
  }

  ack(
    deviceId: string,
    sequence: number,
    scopeKey = SYNC_PERSONAL_SCOPE_KEY,
    subscription?: SyncProtocolSubscription,
  ): Promise<{ lastSequence: number; accessFingerprint: string }> {
    return this.postRetryingStaleConnection<{ lastSequence: number; accessFingerprint: string }>(SYNC_V2_ROUTES.ack, {
      method: "POST",
      query: this.query(scopeKey, {}, subscription),
      body: { scopeKey, deviceId, sequence },
    }).then(receipt=>{
      if(!Number.isSafeInteger(receipt.lastSequence)||receipt.lastSequence<sequence)throw new SyncError("SERVER_ERROR","INVALID_CURSOR_ACK");
      return receipt;
    });
  }

  /** 拉取远端待办项目列表（兼容旧版 NAS，不依赖新增 Sync V2 实体协议）。 */
  async listTaskProjects(workspaceId: string | null = null): Promise<RemoteTaskProject[]> {
    const query = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : "";
    const result = await this.request<RemoteTaskProject[]>("/task-projects", {
      method: "GET",
      query,
      basePath: "/api",
    });
    return Array.isArray(result) ? result : [];
  }

  /**
   * 上传与 ACK 常紧跟长时间的同步落库（首次同步对账、全量重建）：事件循环被占住期间服务端已关掉空闲的
   * keep-alive 连接，fetch 仍复用它，POST 又不像 GET 那样会自动重试，于是以 ECONNRESET 失败、整轮从头再来。
   * 失败的请求已让连接池丢掉坏连接，连接被重置时立即重发一次；push 按 mutationId 去重、ACK 按序号取最大值，
   * 重发不会重复写入。其他网络错误照旧交给调用方退避。
   */
  private async postRetryingStaleConnection<T>(
    route: string,
    init: { method: "POST"; query: string; body: unknown; timeoutMs?: number },
  ): Promise<T> {
    try {
      return await this.request<T>(route, init);
    } catch (error) {
      if (!(error instanceof SyncError) || !STALE_CONNECTION_REASONS.has(error.diagnostic?.reason ?? "")) throw error;
      return this.request<T>(route, init);
    }
  }
}
