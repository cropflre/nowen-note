import crypto from "crypto";
import type { NowenPackageExportPhase, NowenPackageExportProgress } from "./nowenPackageExport";
import { createStableNowenPackageExport } from "./nowenPackageExportStable";

export interface NowenPackageExportJobView {
  jobId: string;
  phase: NowenPackageExportPhase;
  percent: number;
  current: number;
  total: number;
  filename?: string;
  size?: number;
  stats?: {
    notes: number;
    notebooks: number;
    tags: number;
    noteTags: number;
    attachments: number;
    warnings: number;
  };
  error?: string;
  errorCode?: string;
}

interface StoredExportJob extends NowenPackageExportJobView {
  userId: string;
  createdAt: number;
  updatedAt: number;
  buffer?: Buffer;
}

const JOB_TTL_MS = 10 * 60 * 1000;
const MAX_JOBS = 20;
const jobs = new Map<string, StoredExportJob>();

function pruneExpiredJobs(now = Date.now()) {
  for (const [id, job] of jobs.entries()) {
    if (now - job.updatedAt > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }
  if (jobs.size > MAX_JOBS) {
    const oldest = Array.from(jobs.values()).sort((a, b) => a.updatedAt - b.updatedAt);
    for (const item of oldest.slice(0, jobs.size - MAX_JOBS)) {
      jobs.delete(item.jobId);
    }
  }
}

function toView(job: StoredExportJob): NowenPackageExportJobView {
  return {
    jobId: job.jobId,
    phase: job.phase,
    percent: job.percent,
    current: job.current,
    total: job.total,
    filename: job.filename,
    size: job.size,
    stats: job.stats,
    error: job.error,
    errorCode: job.errorCode,
  };
}

export function startNowenPackageExportJob(
  params: Omit<Parameters<typeof createStableNowenPackageExport>[0], "onProgress">,
): NowenPackageExportJobView {
  pruneExpiredJobs();
  const jobId = crypto.randomUUID();
  const now = Date.now();
  const job: StoredExportJob = {
    jobId,
    userId: params.userId,
    phase: "preparing",
    percent: 2,
    current: 0,
    total: 0,
    createdAt: now,
    updatedAt: now,
  };
  jobs.set(jobId, job);

  const onProgress = (progress: NowenPackageExportProgress) => {
    const currentJob = jobs.get(jobId);
    if (!currentJob) return;
    currentJob.phase = progress.phase;
    currentJob.percent = progress.percent;
    currentJob.current = progress.current;
    currentJob.total = progress.total;
    currentJob.updatedAt = Date.now();
  };

  // Defer execution by one tick so POST /nowen-package/jobs returns immediately.
  setImmediate(() => {
    void createStableNowenPackageExport({ ...params, onProgress })
      .then((result) => {
        const currentJob = jobs.get(jobId);
        if (!currentJob) return;
        currentJob.phase = "ready";
        currentJob.percent = 100;
        currentJob.filename = result.filename;
        currentJob.size = result.buffer.length;
        currentJob.stats = result.stats;
        currentJob.buffer = result.buffer;
        currentJob.updatedAt = Date.now();
      })
      .catch((err: any) => {
        const currentJob = jobs.get(jobId);
        if (!currentJob) return;
        currentJob.phase = "error";
        currentJob.error = err?.message || "Export failed";
        currentJob.errorCode = typeof err?.code === "string" ? err.code : "EXPORT_FAILED";
        currentJob.updatedAt = Date.now();
      });
  });

  return toView(job);
}

export function getNowenPackageExportJob(jobId: string, userId: string): NowenPackageExportJobView | null {
  pruneExpiredJobs();
  const job = jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  return toView(job);
}

export function getNowenPackageExportDownload(
  jobId: string,
  userId: string,
): { status: "not_found" } | { status: "not_ready"; phase: NowenPackageExportPhase; error?: string; errorCode?: string } | {
  status: "ready";
  buffer: Buffer;
  filename: string;
  stats: NonNullable<StoredExportJob["stats"]>;
} {
  pruneExpiredJobs();
  const job = jobs.get(jobId);
  if (!job || job.userId !== userId) return { status: "not_found" };
  if (job.phase !== "ready" || !job.buffer || !job.filename || !job.stats) {
    return { status: "not_ready", phase: job.phase, error: job.error, errorCode: job.errorCode };
  }
  job.updatedAt = Date.now();
  return {
    status: "ready",
    buffer: job.buffer,
    filename: job.filename,
    stats: job.stats,
  };
}
