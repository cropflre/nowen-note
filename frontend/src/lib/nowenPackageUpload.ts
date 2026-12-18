/**
 * Nowen 数据包分片上传。
 *
 * 几百 MB 的数据包走 NAS 远程访问中继等外网链路时，单个大请求很容易中途断开，
 * 而预演、切换导入策略、正式导入原本各要整包重传一次。这里先按 4MiB 分片把包暂存到服务端
 * （同一个文件只传一次，断线后按服务端确认的偏移续传），之后预演与导入都以异步任务读取这份暂存并轮询进度。
 * 服务端还没有分片接口（旧版本）时返回 null，由调用方退回整包上传。
 */
import { getBaseUrl } from "./api";
import type { RoundTripPackagePreview } from "./roundTripImportReview";

type PackageJobResult = RoundTripPackagePreview & { error?: string };

interface PackageResponse {
  status: number;
  body: {
    error?: string;
    code?: string;
    uploadId?: string;
    offset?: number;
    complete?: boolean;
    jobId?: string;
    percent?: number;
    current?: number;
    total?: number;
  } & (
    | { phase: "done"; result: PackageJobResult }
    | { phase: "error"; result?: PackageJobResult }
    | { phase?: NowenPackageJobProgress["phase"] }
  );
}

const PACKAGE_PATH = "/settings/import-batches/package";
const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_TRANSIENT_FAILURES = 5;

export interface NowenPackageJobProgress {
  phase: "parsing" | "attachments" | "importing" | "finalizing";
  percent: number;
  current?: number;
  total?: number;
}

export interface StagedNowenPackageJobParams {
  dryRun: boolean;
  importMode?: "new-root" | "into-target" | "merge" | "sync";
  targetNotebookId?: string;
  workspaceId?: string;
  applyPermissions?: boolean;
  permissionMappings?: Record<string, string>;
}

/** 已在服务端暂存（可能还没传完）的文件，用于预演、切换策略与正式导入之间复用和续传。 */
const stagedUploads = new WeakMap<File, string>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function readToken(): string | null {
  try {
    return localStorage.getItem("nowen-token");
  } catch {
    return null;
  }
}

async function requestJson(
  path: string,
  init: { method: string; json?: unknown; body?: Blob },
): Promise<PackageResponse> {
  const token = readToken();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  if (init.json !== undefined) headers["Content-Type"] = "application/json";
  if (init.body) headers["Content-Type"] = "application/octet-stream";
  const response = await fetch(`${getBaseUrl()}${PACKAGE_PATH}${path}`, {
    method: init.method,
    credentials: "include",
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

function failure(result: PackageResponse): Error {
  return new Error(result.body?.error || `HTTP ${result.status}`);
}

/**
 * 把数据包暂存到服务端并返回上传 ID；同一个文件已暂存时直接复用，上次没传完则从服务端偏移续传。
 * 网络中断或网关 5xx 会稍等后按服务端偏移重试；服务端不支持分片上传时返回 null。
 */
export async function stageNowenPackage(
  file: File,
  options: { workspaceId?: string; onProgress?: (loadedBytes: number, totalBytes: number) => void; retryDelayMs?: number } = {},
): Promise<string | null> {
  const retryDelayMs = options.retryDelayMs ?? 1_000;
  let uploadId = stagedUploads.get(file) ?? null;
  let offset = 0;
  if (uploadId) {
    const status = await requestJson(`/uploads/${uploadId}`, { method: "GET" });
    if (status.status === 200 && status.body?.complete) return uploadId;
    if (status.status === 200) {
      offset = Number(status.body?.offset) || 0;
    } else {
      stagedUploads.delete(file);
      uploadId = null;
    }
  }
  if (!uploadId) {
    const created = await requestJson("/uploads", {
      method: "POST",
      json: { filename: file.name, size: file.size, workspaceId: options.workspaceId },
    });
    if (created.status === 404 || created.status === 405) return null;
    if (created.status !== 201 || typeof created.body?.uploadId !== "string") throw failure(created);
    uploadId = created.body.uploadId;
    stagedUploads.set(file, uploadId);
  }

  let failures = 0;
  while (offset < file.size) {
    let result: PackageResponse | null = null;
    try {
      result = await requestJson(`/uploads/${uploadId}/chunks?offset=${offset}`, {
        method: "PUT",
        body: file.slice(offset, Math.min(file.size, offset + CHUNK_BYTES)),
      });
    } catch {
      result = null; // 网络中断：这一片可能已写入，也可能没有，下面按服务端偏移续传
    }
    if (result?.status === 200) {
      offset = Number(result.body?.offset) || offset;
      failures = 0;
      options.onProgress?.(offset, file.size);
      continue;
    }
    if (result?.status === 409 && typeof result.body?.offset === "number") {
      // 服务端已确认到别处（多半是上一片写入了但响应丢了），从服务端偏移继续。
      if (result.body.code === "NOWEN_PACKAGE_UPLOAD_BUSY") {
        failures += 1;
        if (failures > MAX_TRANSIENT_FAILURES) throw failure(result);
        await sleep(retryDelayMs);
      }
      offset = result.body.offset;
      continue;
    }
    if (result && result.status < 500) throw failure(result);
    failures += 1;
    if (failures > MAX_TRANSIENT_FAILURES) throw result ? failure(result) : new Error("网络中断，数据包没有上传完整");
    await sleep(retryDelayMs * failures);
    try {
      const status = await requestJson(`/uploads/${uploadId}`, { method: "GET" });
      if (status.status === 200) offset = Number(status.body?.offset) || 0;
    } catch { /* 下一轮继续重试 */ }
  }
  return uploadId;
}

/** 用暂存的数据包启动预演或正式导入任务，轮询到结束；中间偶尔查询失败会继续等。 */
export async function runStagedNowenPackageJob(
  uploadId: string,
  params: StagedNowenPackageJobParams,
  options: { onProgress?: (progress: NowenPackageJobProgress) => void; pollMs?: number } = {},
): Promise<PackageJobResult> {
  const started = await requestJson("/jobs", { method: "POST", json: { uploadId, ...params } });
  if (started.status !== 202 || typeof started.body?.jobId !== "string") throw failure(started);
  const jobId = encodeURIComponent(started.body.jobId);
  let failures = 0;
  while (true) {
    await sleep(options.pollMs ?? 350);
    let job: PackageResponse;
    try {
      job = await requestJson(`/jobs/${jobId}`, { method: "GET" });
    } catch (error) {
      failures += 1;
      if (failures > MAX_TRANSIENT_FAILURES) throw error;
      continue;
    }
    if (job.status >= 500 && failures < MAX_TRANSIENT_FAILURES) {
      failures += 1;
      continue;
    }
    if (job.status !== 200) throw failure(job);
    failures = 0;
    if (job.body?.phase === "done") return job.body.result;
    if (job.body?.phase === "error") {
      if (job.body.result) return job.body.result;
      throw new Error(job.body.error || "导入失败");
    }
    options.onProgress?.({
      phase: job.body?.phase || "importing",
      percent: Number(job.body?.percent) || 0,
      current: job.body?.current,
      total: job.body?.total,
    });
  }
}

/** 用户放弃导入：请服务端删掉暂存。失败也无妨，闲置的暂存会过期清理。 */
export function discardStagedNowenPackage(file: File): void {
  const uploadId = stagedUploads.get(file);
  stagedUploads.delete(file);
  if (uploadId) void requestJson(`/uploads/${uploadId}`, { method: "DELETE" }).catch(() => undefined);
}

/** 正式导入成功后服务端已删除暂存，这里只忘掉本地记录。 */
export function forgetStagedNowenPackage(file: File): void {
  stagedUploads.delete(file);
}
