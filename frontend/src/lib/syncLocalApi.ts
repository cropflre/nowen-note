import { getBaseUrl } from "@/lib/api";
import { fetchWithAuthRefresh, getAccessToken } from "@/lib/authSession";
import { isDesktop } from "@/lib/desktopBridge";
import { createHttpRequestError } from "./httpError";

/**
 * Sync V2 本地管理 API 客户端（Phase 7）。
 *
 * 全部打向 localhost 上的 Embedded Backend —— renderer 永远不直接访问
 * Remote Server，Remote URL 只有 Sync Engine 会用。
 *
 * 产品层不暴露 Full / Lite / SQLite / Server Mode 这些实现概念，
 * 用户只需要理解一件事：是否同步。
 */

export type SyncMode = "device-only" | "server";

export const SYNC_CONFLICT_ENTITY_TYPES = [
  "notebook",
  "note",
  "tag",
  "note_tag",
  "favorite",
  "attachment",
  "task",
  "task_reminder",
  "diary",
  "mindmap",
  "attachment_organization",
] as const;

export interface SyncProfileSummary {
  id: string;
  name: string;
  serverUrl: string;
  remoteUserId?: string | null;
  enabled: boolean;
  createdAt?: string;
}

export interface SyncSettingsResponse {
  supportsAccountLibraries?: boolean;
  libraryBlocked?: boolean;
  mode: SyncMode;
  activeProfile: SyncProfileSummary | null;
  profiles: SyncProfileSummary[];
  /** 当前本机个人空间未删除的笔记数量，用于切换服务器时提醒可能发生双库合并。 */
  localNoteCount?: number;
  authorized: boolean;
  authorizationState: "missing" | "ready" | "expired";
  engineRunning: boolean;
  engineState?: SyncEngineSnapshot["state"];
  lastError?: string | null;
}

export interface OfflineReadiness {
  supported: boolean;
  scopeKey: string;
  contentState: "not_started" | "downloading" | "ready" | "error" | "unknown";
  verifiedSequence: number | null;
  verifiedAt: string | null;
  attachments: {
    total: number | null;
    available: number | null;
    pendingDownloads: number | null;
    deferredDownloads?: number | null;
    failedDownloads: number | null;
    deferredFailedDownloads?: number | null;
    missingFiles: number | null;
  };
  fullyAvailable: boolean;
  verificationPending: boolean;
}

export interface SyncErrorDiagnostic {
  stage?: string;
  step?: string;
  reason?: string;
  sqliteCode?: string;
  entityType?: string;
  entityId?: string;
  parentId?: string;
  parentState?: string;
}

export interface PersonalAttachmentDiagnostics {
  totalNotes: number;
  totalAttachments: number;
  untracked: number;
  otherProfile: number;
  placeholderPaths: number;
  storageDriver: "local" | "s3" | "do-sqlite" | "other";
  byState: {
    localOnly: number;
    localPending: number;
    localUploading: number;
    localFailed: number;
    localUnconfirmed: number;
    localConfirmed: number;
    remotePending: number;
    remoteDeferred: number;
    remoteFailed: number;
    remoteLocalMissing: number;
    remoteSynced: number;
  };
  errorBreakdown: Record<string, number>;
}

export interface SyncEngineStatusSummary {
  state?: string;
  phase?: string;
  remoteSequence?: number | null;
  retryCount?: number;
  lastPushAt?: string | null;
  lastPullAt?: string | null;
}

export type RecoveryScopeDisposition = "personal" | "active" | "read_only" | "access_revoked" | "unverified";

export interface RecoveryScopeSummary {
  scopeKey: string;
  workspaceName: string | null;
  disposition: RecoveryScopeDisposition;
  frozen: boolean;
  pendingMutations: number;
  inflightMutations: number;
  conflictCount: number;
}

export interface RecoverySummary {
  activePendingMutations: number;
  frozenPendingMutations: number;
  activeConflicts: number;
  frozenConflicts: number;
  scopes: RecoveryScopeSummary[];
}

export interface SyncDiagnostics {
  offline?: OfflineReadiness;
  /** 本机数据库占用；旧版后端不返回。 */
  localDatabase?: { sizeBytes: number };
  profileId: string | null;
  serverUrl: string | null;
  deviceId: string | null;
  lastSeenAt: string | null;
  localCursor: number;
  lastSyncAt: string | null;
  lastError: string | null;
  lastErrorDiagnostic?: SyncErrorDiagnostic | null;
  treeQueueIssues?: Array<{
    entityId: string;
    title: string | null;
    operation: "delete" | "upsert";
    reason: "MISSING_DEPENDENCY" | "VERSION_CONFLICT" | "FAILED";
  }>;
  pendingMutations: number;
  pendingAttachments?: number;
  retryableWrites?: number;
  attachmentUploads?: { pending: number; failed: number; unconfirmed: number; lastError?: string };
  attachmentDiagnostics?: PersonalAttachmentDiagnostics;
  engineRunning?: boolean;
  engineStatus?: SyncEngineStatusSummary | null;
  authorized?: boolean;
  /** 以下两项只有手机本机接口返回。noSpace 是因手机空间不足下载不了的个数。 */
  attachmentDownloads?: { pending: number; failed: number; noSpace?: number };
  /** 首次下载的进度；取不到总数时 total 为 null。 */
  bootstrap?: { phase: "downloading"; notes: number; total: number | null } | { phase: "interrupted" } | null;
  conflictCount: number;
  recovery?: RecoverySummary;
  pendingSample: Array<{
    scopeKey?: string;
    entityType: string;
    entityId: string;
    operation: string;
    status: string;
    retryCount: number;
    lastError: string | null;
    createdAt: string;
  }>;
  scopes?: SyncScopeStatus[];
}

/** 手机上的附件上传情况。锁着的笔记不返回文件名、标题和笔记编号。 */
export interface AttachmentUploadOverview {
  uploading: { filename: string | null; index: number; total: number } | null;
  failed: {
    total: number;
    items: Array<{ id: string; code: string | null; filename: string | null; noteId: string | null; noteTitle: string | null }>;
  };
  /** 服务器给过的单个文件上限。 */
  maxSizeBytes: number | null;
}

export interface SyncScopeStatus {
  profileId: string;
  scopeKey: string;
  workspaceId: string | null;
  workspaceName: string | null;
  role: string | null;
  canWrite: 0 | 1;
  accessFingerprint: string;
  accessStatus: "active" | "replan_required" | "access_revoked";
  pendingMutations: number;
  /** Older clients may omit this; undefined must not be read as zero. */
  inflightMutations?: number;
  conflictCount: number;
  lastSyncAt?: string | null;
  lastError?: string | null;
  updatedAt: string;
}

export interface SyncScopesResponse {
  /** Omitted only by older builds. */
  profileId?: string | null;
  items: SyncScopeStatus[];
  recovery?: RecoverySummary;
}

export interface ConflictSummary {
  id: string;
  scopeKey?: string;
  scopeDisposition?: RecoveryScopeDisposition;
  entityType: string;
  entityId: string;
  localVersion: number | null;
  remoteVersion: number | null;
  createdAt: string;
  diffFields: string[];
  localTitle: string | null;
  remoteTitle: string | null;
}

export interface ConflictDetail extends ConflictSummary {
  status: string;
  resolvedAt: string | null;
  base: Record<string, unknown> | null;
  local: Record<string, unknown> | null;
  remote: Record<string, unknown> | null;
}

export interface ResolvedConflictSummary extends ConflictSummary {
  resolvedAt: string;
}

export interface ResolvedConflictPage {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  items: ResolvedConflictSummary[];
}

export type ConflictResolution = "keep-local" | "keep-remote" | "manual";

/**
 * 当前环境没有本机同步：桌面后端未启用 Sync V2，或正在直接使用服务器上的数据。
 *
 * 这不是错误——它是默认状态。调用方应据此隐藏同步 UI，
 * 而不是弹错误提示打扰用户。
 */
export class SyncV2DisabledError extends Error {
  constructor() {
    super("Sync V2 未启用");
    this.name = "SyncV2DisabledError";
  }
}

export type SyncLocalAdminAdapter = <T>(path:string,init?:RequestInit)=>Promise<T>;
let nativeAdminAdapter:SyncLocalAdminAdapter|null=null;

export function setSyncLocalAdminAdapter(adapter:SyncLocalAdminAdapter|null):void {
  nativeAdminAdapter=adapter;
}

export function hasNativeSyncLocalAdminAdapter(): boolean {
  return nativeAdminAdapter !== null;
}

/** 答复过不提供本机同步的服务器。记住它们，状态灯不用每 15 秒再问一次。 */
const serversWithoutLocalSync = new Set<string>();

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if(nativeAdminAdapter)return nativeAdminAdapter<T>(path,init);
  const baseUrl = getBaseUrl();
  // 本机同步只存在于桌面客户端；网页和 iOS 直接读写服务器，没有可管理的内容。
  if (!isDesktop() || serversWithoutLocalSync.has(baseUrl)) throw new SyncV2DisabledError();
  const token = getAccessToken();
  const response = await fetchWithAuthRefresh(`${baseUrl}/sync/local${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
    cache: "no-store",
  }, baseUrl);

  if (response.status === 404) {
    let code = "";
    try { code = ((await response.clone().json()) as { code?: string })?.code || ""; } catch { /* ignore */ }
    if (code === "SYNC_LOCAL_DESKTOP_ONLY") serversWithoutLocalSync.add(baseUrl);
    if (code === "SYNC_LOCAL_DESKTOP_ONLY" || code === "SYNC_V2_DISABLED") throw new SyncV2DisabledError();
  }
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => ({}));
    throw createHttpRequestError(response, payload, `HTTP ${response.status}`);
  }
  return await response.json() as T;
}

export function fetchSyncSettings(): Promise<SyncSettingsResponse> {
  return request<SyncSettingsResponse>("/settings");
}

/**
 * 连接到一台 Nowen Server。
 *
 * 后端保证：不会改写既有 Profile 的地址，换服务器一律新建 Profile，
 * 且**不会删除任何本地数据**。
 */
export function connectSyncServer(input: {
  serverUrl: string;
  name?: string;
  remoteUserId?: string;
  /**
   * 远端访问令牌。
   *
   * 不传时后端只保存服务器信息、不写凭据，引擎会停在"等待授权"状态。
   * 这允许 UI 分两步走：先填地址，再登录换 token。
   */
  token?: string;
}): Promise<{
  mode: SyncMode;
  profile: SyncProfileSummary;
  deviceId: string;
  authorized: boolean;
  engineRunning: boolean;
  message: string;
}> {
  return request("/settings/server", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export type SyncServerLoginResult =
  | {
      requiresTwoFactor: true;
      ticket: string;
      username: string;
    }
  | {
      requiresTwoFactor?: false;
      mode: SyncMode;
      profile: SyncProfileSummary;
      deviceId: string;
      authorized: true;
      engineRunning: boolean;
      bootstrapRequired: boolean;
      reusedAddress?: boolean;
      message: string;
    };

/** 登录远端账号；密码只用于本次请求，后端仅持久化换得的 Token。 */
export interface AccountLibrary {
  id: string;
  serverUrl: string;
  username: string;
}

export function prepareAccountLibrary(input: { serverUrl: string; username?: string; password?: string; ticket?: string; code?: string }) {
  return request<{ requiresTwoFactor: true; ticket: string; username: string } | { requiresTwoFactor?: false; library: AccountLibrary }>(
    "/settings/server/login", { method: "POST", body: JSON.stringify({ ...input, independentLibrary: true }) },
  );
}

export function loginSyncServer(input: {
  serverUrl: string;
  username?: string;
  password?: string;
  ticket?: string;
  code?: string;
}): Promise<SyncServerLoginResult> {
  return request("/settings/server/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface SyncBootstrapProgress {
  status: "pending" | "preparing" | "pulling" | "reconciling" | "pushing" | "verifying" | "ready" | "failed";
  sequence: number | null;
  cursor: string | null;
  error: string | null;
  pulled: number;
  pushed: number;
  conflicts: number;
  engineRunning?: boolean;
}

export function startSyncBootstrap(): Promise<SyncBootstrapProgress> {
  return request("/bootstrap", { method: "POST" });
}

export function fetchSyncBootstrapProgress(): Promise<SyncBootstrapProgress> {
  return request("/bootstrap");
}

/** 同步引擎实时状态，供状态指示器轮询（比 diagnostics 轻量得多）。 */
export interface SyncEngineSnapshot {
  running: boolean;
  state: "disabled" | "idle" | "syncing" | "offline" | "error" | "conflict";
  phase?: "pushing" | "pulling" | "applying" | null;
  pendingMutations?: number;
  /** Older desktop builds. */
  pendingCount?: number;
  conflictCount?: number;
  lastPushAt?: string | null;
  lastPullAt?: string | null;
  lastError?: string | null;
  /** 恒为 true：本地永远是权威数据源，UI 不应因同步异常显示"保存失败"。 */
  localAuthoritative: boolean;
}

export function fetchSyncEngineStatus(): Promise<SyncEngineSnapshot> {
  return request<SyncEngineSnapshot>("/engine");
}

/**
 * 立即同步一次。
 *
 * engineRunning=false 不是错误：用户可能选择了"仅此设备"，
 * 此时笔记已保存在本机（RULE 2）。
 */
export function triggerSyncNow(): Promise<{
  engineRunning: boolean;
  inProgress?: boolean;
  rerunRequested?: boolean;
  status?: SyncEngineSnapshot;
  message?: string;
}> {
  return request("/sync-now", { method: "POST" });
}

/**
 * 探测 Sync V2 是否可用。
 *
 * 用于决定是否显示同步入口。Flag 关闭是默认状态，不该显示任何
 * 同步相关 UI，也不该弹错误。
 */
export async function probeSyncV2Available(): Promise<boolean> {
  try {
    await fetchSyncSettings();
    return true;
  } catch (error) {
    if (error instanceof SyncV2DisabledError) return false;
    // 其他错误（网络、500）说明端点存在但出了问题，
    // 仍应显示入口，让用户能看到诊断信息。
    return true;
  }
}

/** 关闭同步。本地数据一个字都不会删除。 */
export function disableSync(): Promise<{
  mode: SyncMode;
  retainedPendingMutations: number;
  message: string;
}> {
  return request("/settings/disable", { method: "POST" });
}

/** Only the Android Native adapter handles this local SQLite endpoint. */
export function fetchNoteSyncReceipt(noteId: string): Promise<import("./mobileNoteSyncReceipt").NativeNoteSyncReceipt> {
  return request(`/receipts/${encodeURIComponent(noteId)}`);
}

export function fetchSyncDiagnostics(): Promise<SyncDiagnostics> {
  return request<SyncDiagnostics>("/diagnostics");
}

/** 仅手机：逐个核对本机附件文件，只在用户查看“离线可用”时调用。 */
export function fetchOfflineReadiness(): Promise<OfflineReadiness | null> {
  return request<OfflineReadiness | null>("/offline-readiness");
}

/** 仅手机：正在上传和传不上去的附件。 */
export function fetchAttachmentUploads(): Promise<AttachmentUploadOverview> {
  return request<AttachmentUploadOverview>("/attachments/uploads");
}

/** 仅手机：重试传不上去的附件，不给编号就是全部。 */
export function retryAttachmentUploads(ids?: string[]): Promise<{ retried: number }> {
  return request<{ retried: number }>("/attachments/uploads/retry", { method: "POST", body: JSON.stringify({ ids }) });
}

export function fetchSyncScopes(): Promise<SyncScopesResponse> {
  return request("/scopes");
}

export function exportSyncScope(scopeKey: string, profileId?: string): Promise<Record<string, unknown>> {
  return request(`/scopes/${encodeURIComponent(scopeKey)}/export${profileId ? "?profileId=" + encodeURIComponent(profileId) : ""}`);
}

export function copySyncScopeToPersonal(scopeKey: string, profileId?: string): Promise<{
  copied: { notebooks: number; notes: number; attachments: number; tasks: number; alreadyCopied?: boolean; repairedLinks?: number; recoveredNotes?: number };
  message: string;
}> {
  return request(`/scopes/${encodeURIComponent(scopeKey)}/copy-to-personal${profileId ? "?profileId=" + encodeURIComponent(profileId) : ""}`, {
    method: "POST",
  });
}

export function fetchConflicts(): Promise<{ total: number; items: ConflictSummary[]; recovery?: RecoverySummary }> {
  return request("/conflicts");
}

export function fetchResolvedConflicts(
  options: { limit?: number; offset?: number; entityType?: string } = {},
): Promise<ResolvedConflictPage> {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 20),
    offset: String(options.offset ?? 0),
  });
  if (options.entityType) params.set("entityType", options.entityType);
  return request(`/conflicts/history?${params.toString()}`);
}

export function fetchConflictDetail(id: string): Promise<ConflictDetail> {
  return request<ConflictDetail>(`/conflicts/${encodeURIComponent(id)}`);
}

export function resolveConflict(
  id: string,
  input: {
    resolution: ConflictResolution;
    mergedPayload?: Record<string, unknown>;
    deviceId?: string;
  },
): Promise<{ conflictId: string; resolution: ConflictResolution; remainingConflicts: number }> {
  return request(`/conflicts/${encodeURIComponent(id)}/resolve`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

type TreeRepairStrategy = Extract<ConflictResolution, "keep-local" | "keep-remote">;

interface TreeRepairSnapshot {
  parentTitle?: string | null;
  id: string;
  parentId: string | null;
  sortOrder: number;
  isDeleted: number;
  deletedAt: string | null;
  resourceType: string;
  resourceId: string;
  nodeType: string;
}

export interface TreeRepairPreview {
  token: string;
  changes: Array<{
    id: string;
    title: string | null;
    local: TreeRepairSnapshot | null;
    remote: TreeRepairSnapshot | null;
  }>;
}

export function previewTreeQueueRepair(queueEntityId: string): Promise<TreeRepairPreview> {
  return request("/knowledge-tree/repair/preview", {
    method: "POST",
    body: JSON.stringify({ strategy: "keep-remote", conflictIds: [], queueEntityId }),
  });
}

export function applyTreeQueueRepair(queueEntityId: string, token: string): Promise<{ backupFilename: string }> {
  return request("/knowledge-tree/repair/apply", {
    method: "POST",
    body: JSON.stringify({ strategy: "keep-remote", conflictIds: [], queueEntityId, token }),
  });
}

export function previewKnowledgeTreeRepair(
  strategy: TreeRepairStrategy,
  conflictIds: string[],
): Promise<TreeRepairPreview> {
  return request("/knowledge-tree/repair/preview", {
    method: "POST",
    body: JSON.stringify({ strategy, conflictIds }),
  });
}

export function fetchKnowledgeTreeRepairBackup(id: string): Promise<Omit<TreeRepairPreview, "token"> & {
  id: string; strategy: TreeRepairStrategy; createdAt: string;
}> {
  return request(`/knowledge-tree/repair/backups/${encodeURIComponent(id)}`);
}

export function applyKnowledgeTreeRepair(
  strategy: TreeRepairStrategy,
  conflictIds: string[],
  token: string,
): Promise<{ resolved: number; backupId?: string; backupFilename?: string }> {
  return request("/knowledge-tree/repair/apply", {
    method: "POST",
    body: JSON.stringify({ strategy, conflictIds, token }),
  });
}

export function reopenConflict(id: string): Promise<{
  conflictId: string;
  reopened: boolean;
  alreadyOpen: boolean;
  remainingConflicts: number;
  message: string;
}> {
  return request(`/conflicts/${encodeURIComponent(id)}/reopen`, {
    method: "POST",
  });
}

/**
 * 把冲突的某一方另存为新笔记。
 *
 * 仅在用户显式点击时调用——系统绝不自动生成冲突副本，
 * 那会让知识树被大量重复条目淹没。
 */
export function forkConflict(
  id: string,
  side: "local" | "remote",
  deviceId?: string,
  resolveOriginal?: boolean,
): Promise<{ noteId: string; resolvedOriginal?: boolean; remainingConflicts?: number }> {
  return request(`/conflicts/${encodeURIComponent(id)}/fork`, {
    method: "POST",
    body: JSON.stringify({
      side,
      deviceId,
      ...(resolveOriginal !== undefined ? { resolveOriginal } : {}),
    }),
  });
}

export interface IntegrityPreview {
  differences: Record<string, number>;
  repairable: number;
  token: string;
}

export async function runPersonalCheck(profileId: string, signal: AbortSignal, token?: string) {
  const account = getAccessToken();
  const base = getBaseUrl();
  const result = await request<IntegrityPreview | { repaired: number; backupId: string }>(
    token ? "/integrity/apply" : "/integrity/preview",
    { method: "POST", body: JSON.stringify({ profileId, token, confirm: Boolean(token) }), signal },
  );
  if (account !== getAccessToken() || base !== getBaseUrl() || signal.aborted) throw new Error("PROFILE_CHANGED");
  return result;
}

export function retryFailedWrites(profileId: string, signal: AbortSignal) {
  return request("/retry-failures", { method: "POST", body: JSON.stringify({ profileId }), signal });
}
