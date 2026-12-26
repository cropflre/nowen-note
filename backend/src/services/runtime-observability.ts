/**
 * 进程级脱敏运行期观测（E11）。
 *
 * 严格约束：
 *   - 仅收集数字、固定路由模板与脱敏请求 ID；不记录查询参数、正文、SQL 参数、路径或 Token。
 *   - 全部本地内存中维护，绝不向外发送遥测数据。
 *   - 仅通过管理员鉴权的诊断接口读取。
 */
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";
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

let loopHistogram: IntervalHistogram | null = null;
let totalSlowRequests = 0;
const recentSlowRequests: SlowRequestRecord[] = [];

function ensureEventLoopMonitor(): IntervalHistogram | null {
  if (loopHistogram) return loopHistogram;
  try {
    loopHistogram = monitorEventLoopDelay({ resolution: 20 });
    loopHistogram.enable();
    return loopHistogram;
  } catch {
    return null;
  }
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
  loopHistogram?.reset();
}

export function getRuntimeObservabilitySnapshot() {
  const monitor = ensureEventLoopMonitor();
  const mem = process.memoryUsage();
  const realtime = getRealtimeStats();
  const yjs = getYjsStats();
  const thumbnails = getThumbnailQueueStats();
  const toMs = (ns: number | undefined) =>
    typeof ns === "number" && Number.isFinite(ns) && ns > 0 ? Number((ns / 1e6).toFixed(1)) : 0;

  return {
    uptimeSeconds: Math.round(process.uptime()),
    memory: {
      rssMB: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMB: Math.round(mem.heapUsed / (1024 * 1024)),
      heapTotalMB: Math.round(mem.heapTotal / (1024 * 1024)),
    },
    eventLoopDelayMs: {
      p50: toMs(monitor?.percentile(50)),
      p95: toMs(monitor?.percentile(95)),
      max: toMs(monitor?.max),
    },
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
