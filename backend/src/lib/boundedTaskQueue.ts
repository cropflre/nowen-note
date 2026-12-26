/**
 * 有界并发任务队列（E06 低配 NAS / CPU 密集后台任务治理）。
 *
 * 设计目标：
 *   - 限制同一时刻执行重型任务（缩略图解码、导入解析、媒体分析等）的最大并发数，
 *     防止 1-2 核 / 512MB-1GB 内存设备在突发请求下被并发原生解码撑爆 RSS 或锁死主线程。
 *   - 支持等待队列上限（maxQueued），超过上限时显式抛出 BoundedQueueOverflowError，
 *     让调用方优雅降级（如返回原图或 429），绝不无限积压内存。
 *   - 支持取消/超时和可观测统计（active / queued / rejected / completed）。
 */

export class BoundedQueueOverflowError extends Error {
  readonly code = "QUEUE_OVERFLOW";
  constructor(message = "后台任务队列已满") {
    super(message);
    this.name = "BoundedQueueOverflowError";
  }
}

export interface BoundedTaskQueueOptions {
  /** 最大同时执行数（>= 1）。 */
  concurrency: number;
  /** 允许排队的等待任务上限（0 表示不允许排队；默认 Infinity）。 */
  maxQueued?: number;
}

export interface BoundedTaskQueueStats {
  concurrency: number;
  maxQueued: number;
  active: number;
  queued: number;
  completed: number;
  failed: number;
  rejected: number;
}

interface QueuedEntry<T> {
  task: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export class BoundedTaskQueue {
  private readonly concurrency: number;
  private readonly maxQueued: number;
  private active = 0;
  private completed = 0;
  private failed = 0;
  private rejected = 0;
  private readonly pending: Array<QueuedEntry<any>> = [];

  constructor(options: BoundedTaskQueueOptions) {
    this.concurrency = Math.max(1, Math.floor(options.concurrency));
    this.maxQueued = options.maxQueued === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(0, Math.floor(options.maxQueued));
  }

  run<T>(task: () => Promise<T>, options?: { signal?: AbortSignal }): Promise<T> {
    if (options?.signal?.aborted) {
      return Promise.reject(options.signal.reason ?? new Error("Task aborted"));
    }

    if (this.active < this.concurrency) {
      return this.execute(task);
    }

    if (this.pending.length >= this.maxQueued) {
      this.rejected += 1;
      return Promise.reject(new BoundedQueueOverflowError());
    }

    return new Promise<T>((resolve, reject) => {
      const entry: QueuedEntry<T> = {
        task,
        resolve,
        reject,
        signal: options?.signal,
      };
      if (options?.signal) {
        const onAbort = () => {
          const idx = this.pending.indexOf(entry);
          if (idx >= 0) {
            this.pending.splice(idx, 1);
            reject(options.signal?.reason ?? new Error("Task aborted"));
          }
        };
        entry.onAbort = onAbort;
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
      this.pending.push(entry);
    });
  }

  private execute<T>(task: () => Promise<T>): Promise<T> {
    this.active += 1;
    return Promise.resolve()
      .then(task)
      .then(
        (value) => {
          this.completed += 1;
          return value;
        },
        (err) => {
          this.failed += 1;
          throw err;
        },
      )
      .finally(() => {
        this.active -= 1;
        this.drain();
      });
  }

  private drain(): void {
    while (this.active < this.concurrency && this.pending.length > 0) {
      const next = this.pending.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener("abort", next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(next.signal.reason ?? new Error("Task aborted"));
        continue;
      }
      this.execute(next.task).then(next.resolve, next.reject);
    }
  }

  getStats(): BoundedTaskQueueStats {
    return {
      concurrency: this.concurrency,
      maxQueued: Number.isFinite(this.maxQueued) ? this.maxQueued : -1,
      active: this.active,
      queued: this.pending.length,
      completed: this.completed,
      failed: this.failed,
      rejected: this.rejected,
    };
  }
}
