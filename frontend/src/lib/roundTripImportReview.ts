import { api, getBaseUrl, getCurrentWorkspace } from "./api";
import {
  discardStagedNowenPackage,
  forgetStagedNowenPackage,
  runStagedNowenPackageJob,
  stageNowenPackage,
} from "./nowenPackageUpload";
import { announceRoundTripImportCompleted } from "./roundTripImportBatches";
import { requestRoundTripPermissionReview } from "./roundTripPermissionReview";

export type RoundTripImportStrategy = "copy" | "merge" | "sync";

export interface RoundTripPackageCounts {
  notebooks?: number;
  notes?: number;
  tags?: number;
  noteTags?: number;
  attachments?: number;
  renamedRoots?: number;
  mergedNotebooks?: number;
  renamedNotes?: number;
  updatedNotebooks?: number;
  updatedNotes?: number;
  unchangedNotes?: number;
  localConflicts?: number;
  recreatedResources?: number;
  reusedAttachments?: number;
  removedAttachments?: number;
}

export interface RoundTripPackageFormatStats {
  markdown?: number;
  richText?: number;
  html?: number;
}

export type RoundTripImportConflictAction =
  | "rename-root"
  | "merge-directory"
  | "rename-note"
  | "sync-create-directory"
  | "sync-update-directory"
  | "sync-create-note"
  | "sync-update-note"
  | "sync-local-conflict"
  | "sync-replace-attachment";

export interface RoundTripImportConflict {
  action?: RoundTripImportConflictAction;
  resourceType?: "notebook" | "note" | "attachment";
  sourceId?: string;
  originalName?: string;
  importedName?: string;
  parentId?: string | null;
  targetId?: string;
}

export interface RoundTripSyncAvailability {
  available?: boolean;
  linkedResources?: number;
  reason?: string | null;
}

export interface RoundTripPermissionTargetUser {
  id: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface RoundTripPermissionInspection {
  included: boolean;
  valid: boolean;
  canApply: boolean;
  version?: number | null;
  reason?: string | null;
  counts: {
    principals: number;
    workspaceMembers: number;
    notebookMembers: number;
  };
  principals: Array<{
    sourceUserId: string;
    username: string;
    displayName: string | null;
    email: string | null;
    workspaceRole: "owner" | "admin" | "editor" | "commenter" | "viewer" | null;
    suggestedTarget: RoundTripPermissionTargetUser | null;
    match: "email" | "username" | "ambiguous" | "none";
  }>;
  issues: string[];
}

export interface RoundTripPackagePreview {
  success: boolean;
  dryRun?: boolean;
  strategy?: RoundTripImportStrategy;
  package?: {
    format?: string;
    formatVersion?: number;
    schemaVersion?: number;
    exportedAt?: string;
    packageKind?: string;
    sourceInstanceId?: string | null;
    exportBatchId?: string | null;
    sync?: RoundTripSyncAvailability;
    permissions?: RoundTripPermissionInspection;
    counts?: RoundTripPackageCounts;
    formatStats?: RoundTripPackageFormatStats;
  };
  counts?: RoundTripPackageCounts;
  conflicts?: RoundTripImportConflict[];
  warnings?: Array<{
    type?: string;
    message?: string;
    id?: string;
    path?: string;
  }>;
  errors?: string[];
  permissionImport?: {
    included?: boolean;
    requested?: boolean;
    applied?: boolean;
    counts?: Record<string, number>;
    issues?: string[];
  };
  importBatch?: {
    id?: string;
    undoAvailable?: boolean;
    undoExpiresAt?: string | null;
    reason?: string | null;
  };
}

export type RoundTripImportReviewDecision =
  | { accepted: false }
  | { accepted: true; strategy: RoundTripImportStrategy };

export interface RoundTripImportReviewRequest {
  id: number;
  fileName: string;
  targetLabel?: string;
  source: "nowen-panel" | "shared-import";
  preview: RoundTripPackagePreview;
  initialStrategy: RoundTripImportStrategy;
  loadPreview?: (strategy: RoundTripImportStrategy) => Promise<RoundTripPackagePreview>;
}

export interface RoundTripPackageProgress {
  phase: "uploading" | "parsing" | "attachments" | "importing" | "finalizing";
  percent: number;
  loadedBytes?: number;
  totalBytes?: number;
  current?: number;
  total?: number;
}

export interface SubmitRoundTripPackageOptions {
  dryRun: boolean;
  strategy: RoundTripImportStrategy;
  workspaceId?: string;
  targetNotebookId?: string;
  applyPermissions?: boolean;
  permissionMappings?: Record<string, string>;
  onProgress?: (progress: RoundTripPackageProgress) => void;
}

interface RememberedImportDecision {
  strategy: RoundTripImportStrategy;
  workspaceId?: string;
  applyPermissions: boolean;
  permissionMappings: Record<string, string>;
}

type Listener = (requests: RoundTripImportReviewRequest[]) => void;

let sequence = 1;
let requests: RoundTripImportReviewRequest[] = [];
const listeners = new Set<Listener>();
const resolvers = new Map<number, (decision: RoundTripImportReviewDecision) => void>();
const selectedDecisionByFile = new WeakMap<File, RememberedImportDecision>();
let bridgeInstalled = false;

function emit(): void {
  const snapshot = requests.slice();
  for (const listener of listeners) listener(snapshot);
}

function readToken(): string | null {
  try {
    return localStorage.getItem("nowen-token");
  } catch {
    return null;
  }
}

function announceBatch(payload: RoundTripPackagePreview): void {
  const batchId = String(payload?.importBatch?.id || "");
  if (batchId) announceRoundTripImportCompleted(batchId);
}

function packageFailure(payload: (RoundTripPackagePreview & { error?: string }) | null | undefined, status?: number): Error {
  const details = Array.isArray(payload?.errors) && payload.errors.length
    ? payload.errors.join("；")
    : payload?.error;
  return new Error(details || (status ? `HTTP ${status}` : "导入失败"));
}

export async function submitRoundTripPackage(
  file: File,
  options: SubmitRoundTripPackageOptions,
): Promise<RoundTripPackagePreview> {
  const workspaceId = options.workspaceId && options.workspaceId !== "personal" ? options.workspaceId : undefined;
  const importMode = options.strategy === "sync"
    ? "sync"
    : options.strategy === "merge"
      ? "merge"
      : options.targetNotebookId
        ? "into-target"
        : "new-root";

  // 先分片暂存（同一个文件只传一次），预演、切换策略与正式导入都读这份暂存；旧服务端返回 null，走下面的整包上传。
  let uploadedNow = false;
  const uploadId = await stageNowenPackage(file, {
    workspaceId,
    onProgress: (loadedBytes, totalBytes) => {
      uploadedNow = true;
      options.onProgress?.({
        phase: "uploading",
        percent: Math.round(2 + (loadedBytes / totalBytes) * 68),
        loadedBytes,
        totalBytes,
      });
    },
  });
  if (uploadId) {
    let payload: RoundTripPackagePreview & { error?: string };
    try {
      payload = await runStagedNowenPackageJob(uploadId, {
        dryRun: options.dryRun,
        importMode,
        targetNotebookId: options.targetNotebookId,
        workspaceId,
        applyPermissions: !options.dryRun && Boolean(options.applyPermissions),
        permissionMappings: !options.dryRun && options.applyPermissions ? options.permissionMappings || {} : {},
      }, {
        onProgress: (job) => {
          const base = uploadedNow ? 70 : 5;
          options.onProgress?.({
            phase: job.phase,
            percent: Math.round(base + ((100 - base) * Math.max(0, Math.min(100, job.percent))) / 100),
            current: job.current,
            total: job.total,
          });
        },
      });
      if (!payload || payload.success === false) throw packageFailure(payload);
    } catch (error) {
      // 正式导入失败后要重新选择文件，这份暂存用不上了；预演失败交给调用方决定是否保留。
      if (!options.dryRun) discardStagedNowenPackage(file);
      throw error;
    }
    if (!options.dryRun) {
      forgetStagedNowenPackage(file);
      announceBatch(payload);
    }
    return payload;
  }

  const params = new URLSearchParams();
  if (workspaceId) params.set("workspaceId", workspaceId);
  if (options.targetNotebookId) params.set("targetNotebookId", options.targetNotebookId);
  params.set("importMode", importMode);
  if (options.dryRun) params.set("dryRun", "1");

  const form = new FormData();
  form.append("file", file);
  if (!options.dryRun && options.applyPermissions) {
    form.append("applyPermissions", "true");
    form.append("permissionMappings", JSON.stringify(options.permissionMappings || {}));
  }
  const token = readToken();
  const response = await fetch(`${getBaseUrl()}/settings/import-batches/package?${params.toString()}`, {
    method: "POST",
    credentials: "include",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: form,
  });
  const payload = await response.json().catch(() => ({})) as RoundTripPackagePreview & { error?: string };
  if (!response.ok || payload?.success === false) throw packageFailure(payload, response.status);
  if (!options.dryRun) announceBatch(payload);
  return payload;
}

export function subscribeRoundTripImportReviews(listener: Listener): () => void {
  listeners.add(listener);
  listener(requests.slice());
  return () => {
    listeners.delete(listener);
  };
}

export function requestRoundTripImportReview(
  preview: RoundTripPackagePreview,
  options: {
    fileName: string;
    targetLabel?: string;
    source?: RoundTripImportReviewRequest["source"];
    initialStrategy?: RoundTripImportStrategy;
    loadPreview?: RoundTripImportReviewRequest["loadPreview"];
  },
): Promise<RoundTripImportReviewDecision> {
  const id = sequence++;
  const request: RoundTripImportReviewRequest = {
    id,
    fileName: options.fileName,
    targetLabel: options.targetLabel,
    source: options.source || "shared-import",
    preview,
    initialStrategy: options.initialStrategy || preview.strategy || "copy",
    loadPreview: options.loadPreview,
  };
  requests = [...requests, request];
  emit();
  return new Promise<RoundTripImportReviewDecision>((resolve) => {
    resolvers.set(id, resolve);
  });
}

export function resolveRoundTripImportReview(
  id: number,
  decision: RoundTripImportReviewDecision,
): void {
  const resolve = resolvers.get(id);
  resolvers.delete(id);
  requests = requests.filter((request) => request.id !== id);
  emit();
  resolve?.(decision);
}

/** Consume DataManager's legacy confirm after the rich preflight dialog decides. */
function armLegacyConfirmResult(result: boolean): void {
  if (typeof window === "undefined" || typeof window.confirm !== "function") return;
  const previous = window.confirm;
  let timer = 0;
  const restore = () => {
    if (window.confirm === wrapper) window.confirm = previous;
    if (timer) window.clearTimeout(timer);
  };
  const wrapper = ((_message?: string) => {
    restore();
    return result;
  }) as typeof window.confirm;
  window.confirm = wrapper;
  timer = window.setTimeout(restore, 2_000);
}

function normalizeWorkspaceId(value: string | null | undefined): string | undefined {
  return value && value !== "personal" ? value : undefined;
}

/**
 * Enhance the legacy Nowen-package panel without coupling it to the review dialogs.
 * All strategies and permission mapping use the same workspace-aware package endpoint.
 */
export function installRoundTripImportReviewBridge(): void {
  if (bridgeInstalled) return;
  bridgeInstalled = true;

  const nativeImport = api.importNowenPackage.bind(api);

  api.dryRunNowenPackage = (async (file: File, opts?: { workspaceId?: string; onProgress?: (progress: RoundTripPackageProgress) => void }) => {
    // 数据管理里选的范围和侧栏当前空间是两回事，预览必须针对真正要导入的那个。
    const workspaceId = normalizeWorkspaceId(opts?.workspaceId ?? getCurrentWorkspace());
    let preview: RoundTripPackagePreview;
    try {
      preview = await submitRoundTripPackage(file, {
        dryRun: true,
        strategy: "copy",
        workspaceId,
        onProgress: opts?.onProgress,
      });
    } catch (error) {
      discardStagedNowenPackage(file);
      throw error;
    }
    if (!preview?.success) return preview;
    const decision = await requestRoundTripImportReview(preview, {
      fileName: file.name,
      targetLabel: workspaceId ? "所选工作区" : "个人空间",
      source: "nowen-panel",
      initialStrategy: "copy",
      loadPreview: (strategy) => submitRoundTripPackage(file, {
        dryRun: true,
        strategy,
        workspaceId,
      }),
    });
    if (decision.accepted) {
      const permissionDecision = await requestRoundTripPermissionReview(preview.package?.permissions);
      selectedDecisionByFile.set(file, {
        strategy: decision.strategy,
        workspaceId,
        applyPermissions: permissionDecision.applyPermissions,
        permissionMappings: permissionDecision.permissionMappings,
      });
    } else {
      selectedDecisionByFile.delete(file);
      discardStagedNowenPackage(file);
    }
    armLegacyConfirmResult(decision.accepted);
    return preview;
  }) as typeof api.dryRunNowenPackage;

  api.importNowenPackage = (async (file: File, opts?: any) => {
    const remembered = selectedDecisionByFile.get(file);
    selectedDecisionByFile.delete(file);
    if (!remembered) {
      const payload = await nativeImport(file, opts) as RoundTripPackagePreview;
      announceBatch(payload);
      return payload;
    }
    return submitRoundTripPackage(file, {
      dryRun: false,
      strategy: remembered.strategy,
      workspaceId: opts?.workspaceId ?? remembered.workspaceId,
      targetNotebookId: opts?.targetNotebookId,
      applyPermissions: remembered.applyPermissions,
      permissionMappings: remembered.permissionMappings,
      onProgress: opts?.onProgress,
    });
  }) as typeof api.importNowenPackage;
}

export const roundTripImportReviewTestUtils = {
  reset(): void {
    for (const resolve of resolvers.values()) resolve({ accepted: false });
    resolvers.clear();
    requests = [];
    sequence = 1;
    emit();
  },
  pendingCount(): number {
    return requests.length;
  },
};
