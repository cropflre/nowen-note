import crypto from "crypto";
import { importNowenPackage, type ImportParams } from "./nowenPackageImport";
import type { NowenPackageImportPhase, NowenPackageImportProgress } from "./nowenPackageImportV2";

export interface NowenPackageImportJobView {
  jobId: string;
  phase: NowenPackageImportPhase;
  percent: number;
  current: number;
  total: number;
  result?: any;
  error?: string;
}

interface StoredImportJob extends NowenPackageImportJobView {
  userId: string;
  createdAt: number;
  updatedAt: number;
}

const JOB_TTL_MS = 10 * 60 * 1000;
const MAX_JOBS = 20;
const jobs = new Map<string, StoredImportJob>();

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

function toView(job: StoredImportJob): NowenPackageImportJobView {
  return {
    jobId: job.jobId,
    phase: job.phase,
    percent: job.percent,
    current: job.current,
    total: job.total,
    result: job.result,
    error: job.error,
  };
}

export function startNowenPackageImportJob(
  zipBuffer: Buffer,
  params: Omit<ImportParams, "onProgress">,
  onComplete?: (result: any) => void,
  /** 任务结束（成功、失败或抛错）后调用；抛错时 result 为 null。 */
  onSettled?: (result: any | null) => void,
): NowenPackageImportJobView {
  pruneExpiredJobs();
  const jobId = crypto.randomUUID();
  const now = Date.now();
  const job: StoredImportJob = {
    jobId,
    userId: params.userId,
    phase: "parsing",
    percent: 5,
    current: 0,
    total: 0,
    createdAt: now,
    updatedAt: now,
  };
  jobs.set(jobId, job);

  const onProgress = (progress: NowenPackageImportProgress) => {
    const currentJob = jobs.get(jobId);
    if (!currentJob) return;
    currentJob.phase = progress.phase;
    currentJob.percent = progress.percent;
    currentJob.current = progress.current;
    currentJob.total = progress.total;
    currentJob.updatedAt = Date.now();
  };

  setImmediate(() => {
    let settledResult: any | null = null;
    void importNowenPackage(zipBuffer, { ...params, onProgress })
      .then((result) => {
        settledResult = result;
        const currentJob = jobs.get(jobId);
        if (!currentJob) return;
        currentJob.result = result;
        if (result?.success) {
          currentJob.phase = "done";
          currentJob.percent = 100;
          onComplete?.(result);
        } else {
          currentJob.phase = "error";
          currentJob.error = result?.errors?.[0] || "Import failed";
        }
        currentJob.updatedAt = Date.now();
      })
      .catch((err: any) => {
        const currentJob = jobs.get(jobId);
        if (!currentJob) return;
        currentJob.phase = "error";
        currentJob.error = err?.message || "Import failed";
        currentJob.updatedAt = Date.now();
      })
      .finally(() => onSettled?.(settledResult));
  });

  return toView(job);
}

export function getNowenPackageImportJob(jobId: string, userId: string): NowenPackageImportJobView | null {
  pruneExpiredJobs();
  const job = jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  return toView(job);
}
