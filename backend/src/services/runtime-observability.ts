/**
 * 进程级脱敏运行期观测（E11）。
 *
 * 严格约束：
 *   - 仅收集数字、固定路由模板与脱敏请求 ID；不记录查询参数、正文、SQL 参数、路径或 Token。
 *   - 全部本地内存中维护，绝不向外发送遥测数据。
 *   - 仅通过管理员鉴权的诊断接口读取。
 */
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { safeRequestRoute } from "../middleware/request-logging.js";
import { getRealtimeStats } from "./realtime.js";
import { getThumbnailQueueStats } from "./thumbnails.js";
import { getYjsStats } from "./yjs.js";

export interface SlowRequestRecord {
  method: string;
  route: string;
  status: number;
  durationMs: number;
  requestId: string;
  at: string;
}

const DEFAULT_SLOW_REQUEST_THRESHOLD_MS = 500;
const MAX_RECENT_SLOW_REQUESTS = 32;
const LOOP_SAMPLE_MS = 1_000;
const LOOP_SAMPLE_INTERVAL_MS = 10;

let totalSlowRequests = 0;
const recentSlowRequests: SlowRequestRecord[] = [];

/** 现场量一秒，平时不留定时器。直方图记的是两次采样相隔多久，减去采样间隔才是延迟。 */
async function sampleEventLoopDelay() {
  const histogram = monitorEventLoopDelay({ resolution: LOOP_SAMPLE_INTERVAL_MS });
  histogram.enable();
  await delay(LOOP_SAMPLE_MS);
  histogram.disable();
  const late = (ns: number) => Number(Math.max(0, ns / 1e6 - LOOP_SAMPLE_INTERVAL_MS).toFixed(1));
  return { p50: late(histogram.percentile(50)), p95: late(histogram.percentile(95)), max: late(histogram.max) };
}

export function slowRequestThresholdMs(): number {
  const configured = Number(process.env.NOWEN_SLOW_REQUEST_MS || "");
  return Number.isFinite(configured) && configured >= 50 && configured <= 60_000
    ? Math.trunc(configured)
    : DEFAULT_SLOW_REQUEST_THRESHOLD_MS;
}

export function recordSlowRequest(input: {
  method: string;
  route: string;
  status: number;
  durationMs: number;
  requestId: string;
}): void {
  const threshold = slowRequestThresholdMs();
  if (!Number.isFinite(input.durationMs) || input.durationMs < threshold) return;
  totalSlowRequests += 1;
  recentSlowRequests.push({
    method: input.method.toUpperCase().slice(0, 12),
    route: safeRequestRoute(input.route),
    status: input.status,
    durationMs: Math.round(input.durationMs),
    requestId: input.requestId.slice(0, 64),
    at: new Date().toISOString(),
  });
  while (recentSlowRequests.length > MAX_RECENT_SLOW_REQUESTS) {
    recentSlowRequests.shift();
  }
}

export function resetRuntimeObservabilityForTests(): void {
  totalSlowRequests = 0;
  recentSlowRequests.length = 0;
}

let reading: ReturnType<typeof takeSnapshot> | null = null;

/** 量的时候又有人来读就共用这一次：读得再勤，也是每秒最多一份开销。 */
export function getRuntimeObservabilitySnapshot(): ReturnType<typeof takeSnapshot> {
  reading ??= takeSnapshot().finally(() => { reading = null; });
  return reading;
}

async function takeSnapshot() {
  const eventLoopDelayMs = await sampleEventLoopDelay();
  const mem = process.memoryUsage();
  const realtime = getRealtimeStats();
  const yjs = getYjsStats();
  const thumbnails = getThumbnailQueueStats();

  return {
    uptimeSeconds: Math.round(process.uptime()),
    memory: {
      rssMB: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMB: Math.round(mem.heapUsed / (1024 * 1024)),
      heapTotalMB: Math.round(mem.heapTotal / (1024 * 1024)),
    },
    eventLoopDelayMs,
    realtime: {
      clients: realtime.clients,
      rooms: realtime.rooms,
      droppedEphemeralFrames: realtime.droppedEphemeralFrames,
      backpressureClosed: realtime.backpressureClosed,
    },
    yjs: {
      totalRooms: yjs.rooms,
      activeRooms: yjs.details.filter((item) => !item.idle).length,
      idleRooms: yjs.details.filter((item) => item.idle).length,
    },
    thumbnails: {
      concurrency: thumbnails.concurrency,
      active: thumbnails.active,
      queued: thumbnails.queued,
      completed: thumbnails.completed,
      failed: thumbnails.failed,
      rejected: thumbnails.rejected,
      inflightKeys: thumbnails.inflightKeys,
    },
    slowRequests: {
      thresholdMs: slowRequestThresholdMs(),
      totalCount: totalSlowRequests,
      recent: recentSlowRequests.slice(-16),
    },
  };
}
