import type { RoundTripPackagePreview } from "../roundTripImportReview";
import { request, getToken } from "./client";
import { getCurrentWorkspace, getBaseUrl, fetch } from "./connection";

type ImportNotePayload = {
  title: string;
  content: string;
  contentText: string;
  contentFormat?: "tiptap-json" | "markdown" | "html";
  createdAt?: string;
  updatedAt?: string;
  notebookName?: string;
  notebookPath?: string[];
};

type ImportNotesResponse = {
  success: boolean;
  count: number;
  notebookId: string;
  notebookIds?: string[];
  notes: any[];
  workspaceId?: string | null;
};

type SiyuanImportResult = ImportNotesResponse & {
  createdNoteIds?: string[];
  createdFolderIds?: string[];
  warnings?: string[];
  stats?: {
    syFiles: number;
    importedDocuments: number;
    assets: number;
    importedAssets: number;
    unresolvedAssets: number;
    unsupportedNodes?: Record<string, number>;
    parsedNotes?: number;
    createdNotes?: number;
    createdFolders?: number;
    createdAttachments?: number;
    failedNotes?: number;
  };
};

type SiyuanImportJob = {
  id: string;
  requestId: string;
  status: "queued" | "running" | "completed" | "failed";
  phase: string;
  message: string;
  progressCurrent: number | null;
  progressTotal: number | null;
  result: SiyuanImportResult | null;
  error: string | null;
  updatedAt: string;
};

type SiyuanImportRecovery = {
  requestId: string;
  jobId: string | null;
  baseUrl: string;
  filename: string;
  size: number;
  lastModified: number;
  workspaceId: string;
  targetNotebookId: string;
  contentFormat: "tiptap-json" | "markdown";
};

const SIYUAN_IMPORT_RECOVERY_KEY = "nowen-siyuan-import-recovery";
const SIYUAN_IMPORT_CREATE_RECOVERY_MS = 2 * 60_000;
const SIYUAN_IMPORT_STATUS_SILENCE_MS = 2 * 60_000;
const SIYUAN_IMPORT_MAX_WAIT_MS = 2 * 60 * 60_000;

function readSiyuanImportRecovery(): SiyuanImportRecovery | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(SIYUAN_IMPORT_RECOVERY_KEY) || "null") as SiyuanImportRecovery | null;
    return parsed?.requestId && parsed.baseUrl ? parsed : null;
  } catch {
    return null;
  }
}

function writeSiyuanImportRecovery(value: SiyuanImportRecovery): void {
  try { localStorage.setItem(SIYUAN_IMPORT_RECOVERY_KEY, JSON.stringify(value)); } catch {}
}

function clearSiyuanImportRecovery(requestId: string): void {
  const current = readSiyuanImportRecovery();
  if (!current || current.requestId !== requestId) return;
  try { localStorage.removeItem(SIYUAN_IMPORT_RECOVERY_KEY); } catch {}
}

const IMPORT_NOTES_MAX_BATCH_BODY_CHARS = 8 * 1024 * 1024;
const IMPORT_NOTES_MAX_BATCH_COUNT = 20;

function estimateImportNoteChars(note: ImportNotePayload): number {
  // 只做保守估算，避免为了估算大小又提前 JSON.stringify 整个大对象。
  let total = 256;
  total += note.title.length + note.content.length + note.contentText.length;
  total += (note.createdAt?.length || 0) + (note.updatedAt?.length || 0);
  total += note.notebookName?.length || 0;
  total += note.notebookPath?.reduce((sum, part) => sum + part.length + 8, 0) || 0;
  return total;
}

function splitImportNoteBatches(notes: ImportNotePayload[]): ImportNotePayload[][] {
  const batches: ImportNotePayload[][] = [];
  let current: ImportNotePayload[] = [];
  let currentChars = 512;

  for (const note of notes) {
    const noteChars = estimateImportNoteChars(note);
    const wouldOverflow =
      current.length > 0 &&
      (current.length >= IMPORT_NOTES_MAX_BATCH_COUNT ||
        currentChars + noteChars > IMPORT_NOTES_MAX_BATCH_BODY_CHARS);
    if (wouldOverflow) {
      batches.push(current);
      current = [];
      currentChars = 512;
    }
    current.push(note);
    currentChars += noteChars;
  }

  if (current.length > 0) batches.push(current);
  return batches;
}

function isInvalidStringLengthError(error: unknown): boolean {
  return error instanceof RangeError && /Invalid string length/i.test(error.message);
}

function isPayloadTooLargeError(error: unknown): boolean {
  const anyErr = error as { status?: number; message?: string } | null;
  if (anyErr?.status === 413) return true;
  const msg = anyErr?.message || "";
  return /\b413\b|payload too large|entity too large|request entity too large/i.test(msg);
}

async function postImportNoteBatchWithSplit(
  batch: ImportNotePayload[],
  postBatch: (batch: ImportNotePayload[]) => Promise<ImportNotesResponse>,
): Promise<ImportNotesResponse[]> {
  try {
    return [await postBatch(batch)];
  } catch (error) {
    if (batch.length > 1 && (isInvalidStringLengthError(error) || isPayloadTooLargeError(error))) {
      const mid = Math.ceil(batch.length / 2);
      return [
        ...(await postImportNoteBatchWithSplit(batch.slice(0, mid), postBatch)),
        ...(await postImportNoteBatchWithSplit(batch.slice(mid), postBatch)),
      ];
    }
    throw error;
  }
}

function mergeImportNoteResponses(results: ImportNotesResponse[]): ImportNotesResponse {
  const notebookIds = Array.from(new Set(results.flatMap((result) => result.notebookIds || [])));
  const notes = results.flatMap((result) => result.notes || []);
  return {
    success: results.every((result) => result.success),
    count: results.reduce((sum, result) => sum + (result.count || 0), 0),
    notebookId: results.find((result) => result.notebookId)?.notebookId || notebookIds[0] || "",
    notebookIds: notebookIds.length > 0 ? notebookIds : undefined,
    notes,
    workspaceId: results.find((result) => result.workspaceId !== undefined)?.workspaceId,
  };
}

export const importsApi = {
  resolveImportOrigins: (
    sourceType: string,
    externalIds: string[],
  ) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<{
      origins: Record<string, {
        externalId: string;
        noteId: string;
        contentHash: string | null;
        metadata: string | null;
        title: string;
        notebookId: string;
        version: number;
        updatedAt: string;
        isTrashed: number;
      }>;
    }>(`/export/import/origins/resolve${qs}`, {
      method: "POST",
      body: JSON.stringify({ sourceType, externalIds }),
    });
  },

  registerImportOrigin: (input: {
    sourceType: string;
    externalId: string;
    noteId: string;
    contentHash?: string | null;
    metadata?: unknown;
  }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<{
      created: boolean;
      conflict: boolean;
      noteId: string;
    }>(`/export/import/origins/register${qs}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  importNotes: async (
    notes: ImportNotePayload[],
    notebookId?: string,
    notebookName?: string,
    workspaceId?: string,
  ) => {
    const ws = workspaceId ?? getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const postBatch = (batch: ImportNotePayload[]) =>
      request<ImportNotesResponse>(`/export/import${qs}`, {
        method: "POST",
        body: JSON.stringify({ notes: batch, notebookId, notebookName }),
      });

    const batches = splitImportNoteBatches(notes);
    const results: ImportNotesResponse[] = [];

    for (const batch of batches) {
      results.push(...await postImportNoteBatchWithSplit(batch, postBatch));
    }

    return mergeImportNoteResponses(results);
  },
  /** 服务端任务化导入思源 .sy 数据包：流式上传后按任务状态等待最终结果。 */
  importSiyuanPackage: async (
    file: File,
    opts?: {
      targetNotebookId?: string;
      workspaceId?: string;
      contentFormat?: "tiptap-json" | "markdown";
      onProgress?: (job: SiyuanImportJob) => void;
    },
  ): Promise<SiyuanImportResult> => {
    const token = getToken();
    const ws = opts?.workspaceId ?? getCurrentWorkspace();
    const params = new URLSearchParams();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    if (opts?.targetNotebookId) params.set("targetNotebookId", opts.targetNotebookId);
    if (opts?.contentFormat) params.set("contentFormat", opts.contentFormat);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const form = new FormData();
    form.append("file", file);
    const baseUrl = getBaseUrl();
    const targetWorkspaceId = ws || "personal";
    const targetNotebookId = opts?.targetNotebookId || "";
    const contentFormat = opts?.contentFormat || "tiptap-json";
    const storedRecovery = readSiyuanImportRecovery();
    const canResume = !!storedRecovery
      && storedRecovery.baseUrl === baseUrl
      && storedRecovery.filename === file.name
      && storedRecovery.size === file.size
      && storedRecovery.lastModified === file.lastModified
      && storedRecovery.workspaceId === targetWorkspaceId
      && storedRecovery.targetNotebookId === targetNotebookId
      && storedRecovery.contentFormat === contentFormat;
    let recovery: SiyuanImportRecovery = canResume
      ? storedRecovery!
      : {
        requestId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `siyuan-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        jobId: null,
        baseUrl,
        filename: file.name,
        size: file.size,
        lastModified: file.lastModified,
        workspaceId: targetWorkspaceId,
        targetNotebookId,
        contentFormat,
      };
    if (!canResume) writeSiyuanImportRecovery(recovery);
    const requestHeaders = () => ({
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-Import-Request-Id": recovery.requestId,
    });
    const wait = (ms: number) => new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms));
    const httpError = (message: string, status: number): Error & { status: number } =>
      Object.assign(new Error(message), { status });
    const isClientHttpError = (error: unknown): boolean => {
      const status = Number((error as { status?: number } | null)?.status);
      return status >= 400 && status < 500;
    };

    const readJobResponse = async (url: string): Promise<{ job: SiyuanImportJob | null; status: number }> => {
      const response = await fetch(url, { credentials: "include", headers: requestHeaders() });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return { job: data.job as SiyuanImportJob, status: response.status };
      if (response.status === 404 || response.status >= 500) return { job: null, status: response.status };
      throw httpError(data.error || `HTTP ${response.status}`, response.status);
    };

    const createTask = async (): Promise<SiyuanImportJob | null> => {
      const response = await fetch(`${baseUrl}/export/import/siyuan-package${qs}`, {
        method: "POST",
        credentials: "include",
        headers: requestHeaders(),
        body: form,
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return data.job as SiyuanImportJob;
      if (response.status >= 500) return null;
      throw httpError(data.error || `HTTP ${response.status}`, response.status);
    };

    let job: SiyuanImportJob | null = null;
    let shouldCreateTask = !canResume;
    if (canResume) {
      try {
        const recovered = await readJobResponse(
          recovery.jobId
            ? `${baseUrl}/export/import/siyuan-package/jobs/${encodeURIComponent(recovery.jobId)}`
            : `${baseUrl}/export/import/siyuan-package/jobs/by-request/${encodeURIComponent(recovery.requestId)}`,
        );
        job = recovered.job;
        if (!job && recovered.status === 404 && recovery.jobId) {
          const byRequest = await readJobResponse(
            `${baseUrl}/export/import/siyuan-package/jobs/by-request/${encodeURIComponent(recovery.requestId)}`,
          );
          job = byRequest.job;
          if (!job && byRequest.status === 404) {
            clearSiyuanImportRecovery(recovery.requestId);
            shouldCreateTask = true;
          }
        } else if (!job && recovered.status === 404) {
          clearSiyuanImportRecovery(recovery.requestId);
          shouldCreateTask = true;
        }
      } catch (error) {
        if (isClientHttpError(error)) throw error;
      }
    }

    if (!job && shouldCreateTask) {
      if (canResume) {
        recovery = {
          ...recovery,
          requestId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `siyuan-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          jobId: null,
        };
      }
      writeSiyuanImportRecovery(recovery);
      try {
        job = await createTask();
      } catch (error) {
        if (isClientHttpError(error)) throw error;
      }
    }

    const recoveryStartedAt = Date.now();
    let recoveryAttempts = 0;
    while (!job) {
      try {
        const recovered = await readJobResponse(
          `${baseUrl}/export/import/siyuan-package/jobs/by-request/${encodeURIComponent(recovery.requestId)}`,
        );
        job = recovered.job;
        if (recovered.status === 404 && Date.now() - recoveryStartedAt >= SIYUAN_IMPORT_CREATE_RECOVERY_MS) {
          clearSiyuanImportRecovery(recovery.requestId);
          throw httpError("思源导入任务创建失败，服务端未找到对应任务", 404);
        }
      } catch (error) {
        if (isClientHttpError(error)) throw error;
      }
      if (job) break;
      recoveryAttempts += 1;
      if (Date.now() - recoveryStartedAt >= SIYUAN_IMPORT_CREATE_RECOVERY_MS) {
        throw new Error("思源导入任务状态查询超时，可重新查询状态");
      }
      await wait(Math.min(10_000, 1_000 * 2 ** Math.min(Math.floor(recoveryAttempts / 5), 3)));
    }

    recovery = { ...recovery, jobId: job.id };
    writeSiyuanImportRecovery(recovery);

    const pollingStartedAt = Date.now();
    let lastSuccessfulQueryAt = Date.now();
    let pollingDelay = 1_200;
    while (true) {
      opts?.onProgress?.(job);
      if (job.status === "failed") {
        clearSiyuanImportRecovery(recovery.requestId);
        throw new Error(job.error || job.message || "思源导入失败");
      }
      if (job.status === "completed") {
        if (!job.result) throw new Error("思源导入任务已完成，但结果缺失");
        const parsedNotes = job.result.stats?.parsedNotes ?? job.result.stats?.syFiles ?? 0;
        const createdNotes = job.result.stats?.createdNotes ?? job.result.count ?? 0;
        const failedNotes = job.result.stats?.failedNotes ?? Math.max(0, parsedNotes - createdNotes);
        if (!job.result.success || createdNotes <= 0 || createdNotes !== job.result.count || failedNotes > 0) {
          clearSiyuanImportRecovery(recovery.requestId);
          throw new Error(`已成功解析 ${parsedNotes} 篇思源文档，但 ${createdNotes} 篇写入成功，${failedNotes} 篇失败`);
        }
        clearSiyuanImportRecovery(recovery.requestId);
        return job.result;
      }
      if (Date.now() - pollingStartedAt >= SIYUAN_IMPORT_MAX_WAIT_MS) {
        throw new Error(`思源导入任务等待超时，可重新查询状态（任务 ${job.id}）`);
      }
      await wait(pollingDelay);
      try {
        const current = await readJobResponse(
          `${baseUrl}/export/import/siyuan-package/jobs/${encodeURIComponent(job.id)}`,
        );
        if (current.job) {
          job = current.job;
          lastSuccessfulQueryAt = Date.now();
          pollingDelay = 1_200;
        } else if (current.status === 404) {
          throw httpError("思源导入任务不存在，无法继续查询", 404);
        } else {
          pollingDelay = Math.min(15_000, pollingDelay * 2);
        }
      } catch (error) {
        if (isClientHttpError(error)) throw error;
        pollingDelay = Math.min(15_000, pollingDelay * 2);
      }
      if (Date.now() - lastSuccessfulQueryAt >= SIYUAN_IMPORT_STATUS_SILENCE_MS) {
        throw new Error(`思源导入任务状态长时间未更新，可重新查询状态（任务 ${job.id}）`);
      }
    }
  },
  /** Nowen 数据包 dry-run 预检（支持上传与预检进度回调） */
  dryRunNowenPackage: async (
    file: File,
    opts?: {
      workspaceId?: string;
      onProgress?: (progress: {
        phase: "uploading" | "analyzing" | "parsing" | "attachments" | "importing" | "finalizing" | "done" | "error";
        percent: number;
        current?: number;
        total?: number;
        loadedBytes?: number;
        totalBytes?: number;
        counts?: { notes?: number; attachments?: number };
        message?: string;
      }) => void;
    },
  ) => {
    const token = getToken();
    const form = new FormData();
    form.append("file", file);
    const params = new URLSearchParams({ dryRun: "1" });
    if (opts?.workspaceId) params.set("workspaceId", opts.workspaceId);
    const url = `${getBaseUrl()}/export/import/nowen-package?${params}`;
    const onProgress = opts?.onProgress;

    if (!onProgress || typeof XMLHttpRequest === "undefined") {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    }

    onProgress({ phase: "uploading", percent: 5, loadedBytes: 0, totalBytes: file.size });
    return await new Promise<RoundTripPackagePreview>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      xhr.withCredentials = true;
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          const pct = Math.max(5, Math.min(70, Math.round((ev.loaded / ev.total) * 70)));
          onProgress({ phase: "uploading", percent: pct, loadedBytes: ev.loaded, totalBytes: ev.total });
        }
      };
      xhr.upload.onload = () => {
        onProgress({ phase: "analyzing", percent: 75, loadedBytes: file.size, totalBytes: file.size });
      };
      xhr.onerror = () => reject(new Error("网络请求失败"));
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || "{}");
          if (xhr.status < 200 || xhr.status >= 300) {
            reject(new Error(data.error || `HTTP ${xhr.status}`));
            return;
          }
          onProgress({ phase: "analyzing", percent: 100 });
          resolve(data);
        } catch {
          reject(new Error(`HTTP ${xhr.status}`));
        }
      };
      xhr.send(form);
    });
  },
  /** Nowen 数据包正式导入（支持上传 + 服务端解析/附件/笔记真实进度回调） */
  importNowenPackage: async (
    file: File,
    opts?: {
      workspaceId?: string;
      importMode?: "new-root" | "into-target";
      targetNotebookId?: string;
      onProgress?: (progress: {
        phase: "uploading" | "analyzing" | "parsing" | "attachments" | "importing" | "finalizing" | "done" | "error";
        percent: number;
        current?: number;
        total?: number;
        loadedBytes?: number;
        totalBytes?: number;
        counts?: { notes?: number; attachments?: number };
        message?: string;
      }) => void;
    },
  ) => {
    const token = getToken();
    const params = new URLSearchParams();
    if (opts?.workspaceId) params.set("workspaceId", opts.workspaceId);
    if (opts?.importMode) params.set("importMode", opts.importMode);
    if (opts?.targetNotebookId) params.set("targetNotebookId", opts.targetNotebookId);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const onProgress = opts?.onProgress;

    const directImport = async () => {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${getBaseUrl()}/export/import/nowen-package${qs}`, {
        method: "POST",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data?.success) onProgress?.({ phase: "done", percent: 100, counts: data.counts });
      return data;
    };

    if (!onProgress) {
      return directImport();
    }

    onProgress({ phase: "uploading", percent: 2, loadedBytes: 0, totalBytes: file.size });
    const uploadJob = async (): Promise<{ status: number; data: { jobId?: string; error?: string } }> => {
      const form = new FormData();
      form.append("file", file);
      const url = `${getBaseUrl()}/export/import/nowen-package/jobs${qs}`;
      if (typeof XMLHttpRequest === "undefined") {
        const res = await fetch(url, {
          method: "POST",
          credentials: "include",
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        return { status: res.status, data };
      }
      return await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url, true);
        xhr.withCredentials = true;
        if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.max(2, Math.min(30, Math.round((ev.loaded / ev.total) * 30)));
            onProgress({ phase: "uploading", percent: pct, loadedBytes: ev.loaded, totalBytes: ev.total });
          }
        };
        xhr.upload.onload = () => {
          onProgress({ phase: "parsing", percent: 32, loadedBytes: file.size, totalBytes: file.size });
        };
        xhr.onerror = () => reject(new Error("网络请求失败"));
        xhr.onload = () => {
          try {
            resolve({ status: xhr.status, data: JSON.parse(xhr.responseText || "{}") });
          } catch {
            resolve({ status: xhr.status, data: {} });
          }
        };
        xhr.send(form);
      });
    };

    const started = await uploadJob();
    if (started.status === 404) {
      onProgress({ phase: "importing", percent: 50 });
      return directImport();
    }
    if (started.status < 200 || started.status >= 300 || !started.data?.jobId) {
      throw new Error(started.data?.error || `HTTP ${started.status}`);
    }

    const jobId = String(started.data.jobId);
    const authHeaders = { ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const statusRes = await fetch(`${getBaseUrl()}/export/import/nowen-package/jobs/${encodeURIComponent(jobId)}`, {
        credentials: "include",
        headers: authHeaders,
      });
      const status = await statusRes.json().catch(() => ({})) as {
        phase?: "parsing" | "attachments" | "importing" | "finalizing" | "done" | "error";
        percent?: number;
        current?: number;
        total?: number;
        result?: RoundTripPackagePreview;
        error?: string;
      };
      if (!statusRes.ok) {
        throw new Error(status.error || `HTTP ${statusRes.status}`);
      }
      if (status.phase === "error") {
        if (status.result) return status.result;
        throw new Error(status.error || "Import failed");
      }
      if (status.phase === "done") {
        onProgress({ phase: "done", percent: 100, counts: status.result?.counts });
        return status.result;
      }
      const mappedPercent = Math.max(32, Math.min(98, Math.round(30 + ((status.percent ?? 0) / 100) * 68)));
      onProgress({
        phase: status.phase || "importing",
        percent: mappedPercent,
        current: status.current,
        total: status.total,
      });
    }
  },
};
