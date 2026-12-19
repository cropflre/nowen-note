/**
 * 正文图片显示慢或授权失败时的本地诊断，只写入「设置 → 运行日志」（导出日志的 clientErrors）。
 *
 * 记录笔记 GET、/attachments/access/urls 与图片请求的排队、首字节、传输和解码耗时，状态码，
 * 以及授权请求的结束原因（超时、网络、HTTP 状态）。不记录正文、签名 URL（含查询参数）、
 * Cookie 或令牌；笔记和附件 ID 只保留前 8 位。不改变任何超时、重试、缓存或鉴权行为。
 *
 * 默认开启；在浏览器控制台执行 localStorage.setItem("nowen-attachment-diagnostics", "off")
 * 并刷新页面即可关闭。
 */
import { recordClientError } from "./clientErrorLog";

const SWITCH_KEY = "nowen-attachment-diagnostics";
/** 用户能明显感觉到的等待；更快的加载不记录。 */
export const SLOW_ATTACHMENT_MS = 3_000;
/** 等仍在传输的其他附件结束，才能看到它们是否在抢连接或带宽。 */
const SETTLE_MS = 5_000;
const SAME_NOTE_INTERVAL_MS = 60_000;
const MAX_REMEMBERED_ENTRIES = 150;
const ATTACHMENT_FILE_RE = /\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// 浏览器全局资源时间线默认只留 250 条，长时间使用后就不再写入；这里自己保留最近的相关条目。
const rememberedEntries: PerformanceResourceTiming[] = [];
const lastRecordedAt = new Map<string, number>();
// 只在主应用启动时安装；公开分享页等未安装的入口不写诊断。
let installed = false;

function diagnosticsEnabled(): boolean {
  try {
    return typeof localStorage === "undefined" || localStorage.getItem(SWITCH_KEY) !== "off";
  } catch {
    return true;
  }
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function round(value: number): number {
  return Math.max(0, Math.round(value));
}

function shortId(id: string | null | undefined): string {
  return (id || "").slice(0, 8);
}

function pathOf(name: string): string {
  return name.split(/[?#]/)[0];
}

function isRelevant(name: string): boolean {
  const path = pathOf(name);
  return path.includes("/attachments/") || /\/notes\/[^/]+$/.test(path);
}

/** 观察器回调；测试直接传入伪造条目。 */
export function rememberAttachmentResourceEntries(entries: readonly PerformanceEntry[]): void {
  for (const entry of entries) {
    if (entry.entryType === "resource" && isRelevant(entry.name)) {
      rememberedEntries.push(entry as PerformanceResourceTiming);
    }
  }
  if (rememberedEntries.length > MAX_REMEMBERED_ENTRIES) {
    rememberedEntries.splice(0, rememberedEntries.length - MAX_REMEMBERED_ENTRIES);
  }
}

export function installAttachmentLoadDiagnostics(): void {
  if (installed || !diagnosticsEnabled()) return;
  installed = true;
  if (typeof PerformanceObserver === "undefined") return;
  try {
    new PerformanceObserver((list) => rememberAttachmentResourceEntries(list.getEntries()))
      .observe({ type: "resource", buffered: true });
  } catch {
    // 不支持资源时间线时，诊断只缺少分段耗时。
  }
}

function findLatest(match: (entry: PerformanceResourceTiming) => boolean, notAfter: number): PerformanceResourceTiming | null {
  for (let index = rememberedEntries.length - 1; index >= 0; index -= 1) {
    const entry = rememberedEntries[index];
    if (entry.startTime <= notAfter && match(entry)) return entry;
  }
  return null;
}

function noteGetMatcher(noteId: string) {
  return (entry: PerformanceResourceTiming) => pathOf(entry.name).endsWith(`/notes/${noteId}`);
}

function accessMatcher(noteId: string) {
  const query = `noteId=${encodeURIComponent(noteId)}`;
  return (entry: PerformanceResourceTiming) => (
    pathOf(entry.name).endsWith("/attachments/access/urls") && entry.name.includes(query)
  );
}

/** 时间都相对 origin（图片节点出现或授权请求开始）。 */
function phases(entry: PerformanceResourceTiming | null, origin: number) {
  if (!entry) return null;
  // 跨源且没有 Timing-Allow-Origin 时浏览器不给分段时间。
  const detailed = entry.requestStart > 0;
  const status = (entry as PerformanceResourceTiming & { responseStatus?: number }).responseStatus;
  return {
    startMs: Math.round(entry.startTime - origin),
    queuedMs: detailed ? round(entry.requestStart - entry.startTime) : null,
    ttfbMs: detailed ? round(entry.responseStart - entry.requestStart) : null,
    downloadMs: detailed ? round(entry.responseEnd - entry.responseStart) : null,
    totalMs: round(entry.responseEnd - entry.startTime),
    status: typeof status === "number" && status > 0 ? status : null,
    bytes: entry.encodedBodySize || null,
    cached: entry.transferSize === 0 && entry.decodedBodySize > 0,
    protocol: entry.nextHopProtocol || null,
  };
}

function concurrentAttachmentDownloads(from: number, to: number, except?: PerformanceResourceTiming | null) {
  let count = 0;
  let bytes = 0;
  for (const entry of rememberedEntries) {
    if (entry === except || !ATTACHMENT_FILE_RE.test(pathOf(entry.name))) continue;
    if (entry.startTime < to && entry.responseEnd > from) {
      count += 1;
      bytes += entry.encodedBodySize || 0;
    }
  }
  return { count, bytes };
}

function pageState() {
  const connection = (typeof navigator !== "undefined"
    ? (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number; rtt?: number } }).connection
    : undefined);
  return {
    visibility: typeof document !== "undefined" ? document.visibilityState : null,
    online: typeof navigator !== "undefined" ? navigator.onLine : null,
    network: connection
      ? { type: connection.effectiveType ?? null, downlinkMbps: connection.downlink ?? null, rttMs: connection.rtt ?? null }
      : null,
  };
}

function claimSlot(key: string): boolean {
  const at = Date.now();
  const last = lastRecordedAt.get(key);
  if (last !== undefined && at - last < SAME_NOTE_INTERVAL_MS) return false;
  lastRecordedAt.set(key, at);
  return true;
}

function writeLater(write: () => void): void {
  setTimeout(() => {
    try { write(); } catch { /* 诊断失败不能影响图片加载 */ }
  }, SETTLE_MS);
}

export function recordAttachmentAccessFailure(input: {
  noteId: string;
  startedAt: number;
  timeoutMs: number;
  timedOut: boolean;
  error: unknown;
}): void {
  if (!installed || !diagnosticsEnabled() || !claimSlot(`access:${input.noteId}`)) return;
  const endedAt = now();
  const status = (input.error as { status?: unknown } | null)?.status;
  const httpStatus = typeof status === "number" ? status : undefined;
  const reason = input.timedOut
    ? "timeout"
    : httpStatus !== undefined
      ? `http-${httpStatus}`
      : input.error instanceof Error && input.error.name === "TypeError" ? "network" : "error";
  writeLater(() => recordClientError({
    level: "warn",
    source: "api_error",
    module: "attachment-diagnostics",
    message: input.timedOut
      ? `正文图片授权请求超过 ${input.timeoutMs}ms 被取消`
      : "正文图片授权请求失败",
    httpStatus,
    errorCode: reason,
    details: {
      note: shortId(input.noteId),
      reason,
      elapsedMs: round(endedAt - input.startedAt),
      timeoutMs: input.timeoutMs,
      noteGet: phases(findLatest(noteGetMatcher(input.noteId), endedAt), input.startedAt),
      concurrentAttachmentDownloads: concurrentAttachmentDownloads(input.startedAt, endedAt),
      ...pageState(),
    },
  }));
}

export function recordSlowAttachmentImage(input: {
  noteId: string | null;
  attachmentId: string | null;
  renderSrc: string;
  shownAt: number;
  outcome: "load" | "error";
}): void {
  if (!installed || !input.renderSrc || /^(?:blob|data):/i.test(input.renderSrc) || typeof window === "undefined") return;
  const doneAt = now();
  let href: string;
  try {
    href = new URL(input.renderSrc, window.location.href).href;
  } catch {
    return;
  }
  const image = findLatest((entry) => entry.name === href, doneAt);
  const access = input.noteId ? findLatest(accessMatcher(input.noteId), doneAt) : null;
  const waitedForAccessMs = access ? access.responseEnd - input.shownAt : 0;
  const fetchMs = image ? image.responseEnd - image.startTime : 0;
  const decodeMs = image ? doneAt - image.responseEnd : 0;
  // 懒加载图片滚动到才请求，按各段耗时判断，不按节点出现到显示的总时长判断。
  const slow = input.outcome === "error"
    || waitedForAccessMs >= SLOW_ATTACHMENT_MS
    || fetchMs >= SLOW_ATTACHMENT_MS
    || decodeMs >= SLOW_ATTACHMENT_MS;
  if (!slow || !diagnosticsEnabled() || !claimSlot(`image:${input.noteId || ""}`)) return;
  const noteGet = input.noteId ? findLatest(noteGetMatcher(input.noteId), doneAt) : null;
  writeLater(() => recordClientError({
    level: "warn",
    source: "api_error",
    module: "attachment-diagnostics",
    message: input.outcome === "error" ? "正文图片加载失败" : "正文图片显示慢",
    httpStatus: phases(image, input.shownAt)?.status ?? undefined,
    errorCode: input.outcome === "error" ? "image-error" : "image-slow",
    details: {
      note: shortId(input.noteId),
      attachment: shortId(input.attachmentId),
      shownToDoneMs: round(doneAt - input.shownAt),
      noteGet: phases(noteGet, input.shownAt),
      access: phases(access, input.shownAt),
      image: phases(image, input.shownAt),
      decodeMs: image ? round(decodeMs) : null,
      concurrentAttachmentDownloads: image
        ? concurrentAttachmentDownloads(image.startTime, image.responseEnd, image)
        : null,
      ...pageState(),
    },
  }));
}

/** 仅供单元测试重置。 */
export function _resetAttachmentLoadDiagnosticsForTests(): void {
  rememberedEntries.length = 0;
  lastRecordedAt.clear();
  installed = false;
}
