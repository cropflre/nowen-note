import type { AttachmentTransferPlugin } from "./attachmentTransferPlugin";
import { rememberAttachmentLimit } from "./attachmentLimitMemory";
import { fetchWithAuthRefresh, getAccessToken, isSameAuthSession } from "./authSession";
import { isActiveAccount } from "./authTokenIdentity";
import { newLocalId } from "./localRepository";
import { notifyMobileSyncStatusChanged } from "./mobileSyncStatus";
import type { NativeAttachmentStore } from "./nativeAttachmentStore";
import type { NativeDatabase } from "./nativeDatabase";
import { SERVER_ENDPOINT_CHANGED_EVENT } from "./serverEndpointState";
import { getResolvedApiBaseUrl } from "./serverUrl";
import { getAttachmentUploadTimeoutMs } from "./uploadRequest";

type Direction = "upload" | "download";

interface TransferRow {
  id: string;
  scopeKey: string;
  size: number;
  hash: string | null;
  mimeType: string;
  transferStatus: string;
  transferError: string | null;
  available: number;
}

export interface AttachmentTransferOptions {
  db: NativeDatabase;
  attachments: NativeAttachmentStore;
  serverUrl: string;
  token: string;
  userId: string;
  profileId: string;
  /** 安卓的原生流式传输，由运行时传入。这里不能直接引用 Capacitor：后端的契约测试也会加载本文件。 */
  transferPlugin?: () => AttachmentTransferPlugin | null;
  onAttachmentReady?: (attachmentId: string) => void;
  onAuthExpired?: () => void;
}

const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;
const PROBE_TIMEOUT_MS = 15_000;
/** 没有原生传输插件时大文件可能每次都内存不足，下载内容也可能一直校验不过；连续失败这么多次就不再自动重试。 */
const MAX_STRIKES = 3;
/** 马上再下载一次也没用的失败：收到的内容和记录对不上，或手机空间不足写不进去。原生插件用同样的错误码回传。 */
const LIMITED_DOWNLOAD_FAILURES = new Set(["DOWNLOAD_INVALID", "STORAGE_WRITE_FAILED"]);
/** 旧安装包的原生请求取消不了，也可能永远不返回；超过这个时间就当它已经结束。 */
const IN_FLIGHT_MAX_MS = 15 * 60_000;

// 以下登记放在模块级：续期或重连会重建引擎，但旧请求可能还在传，不能对同一个附件再发一次。
const inFlight = new Map<string, { done: Promise<void>; startedAt: number }>();
const confirmedUploads = new Set<string>();
const strikes = new Map<string, number>();
/** 本次启动已试过、结论是重试也没用的附件；应用下次启动时再试一次。 */
const settledFailures = new Set<string>();

export function resetAttachmentTransferStateForTests(): void {
  inFlight.clear(); confirmedUploads.clear(); strikes.clear(); settledFailures.clear();
}

class TransferError extends Error {
  constructor(readonly code: string, readonly permanent = false) { super(code); }
}

/** 重试也不会成功的结果。没有错误码的 403 可能来自反向代理，按临时故障处理。 */
function isPermanentFailure(status: number, code: string | undefined): boolean {
  if (code === "FEATURE_DISABLED") return false;
  return status === 400 || status === 404 || status === 413 || code === "CHECKSUM_MISMATCH" || code === "SCOPE_FORBIDDEN";
}

const FALLBACK_CODES: Record<number, string> = { 400: "INVALID_PAYLOAD", 404: "NOT_FOUND", 413: "PAYLOAD_TOO_LARGE" };

const digest = (hash: string) => hash.replace(/^sha256:/i, "").toLowerCase();

// A reverse proxy can answer PUT or HEAD with its own login page and HTTP 200.
// Acknowledge the attachment only after checking the server's storage receipt.
async function verifyUpload(row: TransferRow, response: Response) {
  if (!response.ok) return response;
  const receipt = await response.json().catch(() => null);
  if (receipt?.stored !== true || receipt.attachmentId !== row.id ||
      (receipt.size !== undefined && receipt.size !== row.size) ||
      (receipt.hash !== undefined && row.hash && (typeof receipt.hash !== "string" || digest(receipt.hash) !== digest(row.hash)))) {
    throw new TransferError("UPLOAD_RECEIPT_INVALID");
  }
  return response;
}

export function createAttachmentTransferQueue(options: AttachmentTransferOptions) {
  const { db, attachments, transferPlugin = () => null } = options;
  const scopes = new Set<string>();
  const waits = new Map<string, { failures: number; at: number }>();
  const following = new Set<string>();
  const lanes: Record<Direction, { dirty: boolean; running: Promise<void> | null; current: string | null }> = {
    upload: { dirty: false, running: null, current: null },
    download: { dirty: false, running: null, current: null },
  };
  const lifetime = new AbortController();
  const stopped = () => lifetime.signal.aborted;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 这一轮已经传完的个数，用来说明“第几个”；队列停下后归零。 */
  let uploadedCount = 0;

  const keyOf = (direction: Direction, id: string) => `${options.serverUrl}\n${options.userId}\n${id}\n${direction}`;

  const receiptKey = (row: TransferRow) =>
    JSON.stringify([options.serverUrl, options.userId, options.profileId, row.scopeKey, row.id, row.size, row.hash]);

  // 引擎停止或附件被替换后，旧请求的成功和失败都不能覆盖新文件的状态。
  const write = async (row: TransferRow, assignment: string, values: unknown[] = []) => {
    if (stopped()) return false;
    const result = await db.run(`UPDATE attachments SET ${assignment},updatedAt=? WHERE scopeKey=? AND id=? AND hash IS ? AND size IS ?`,
      [...values, new Date().toISOString(), row.scopeKey, row.id, row.hash, row.size]);
    if (!stopped() && result.changes) notifyMobileSyncStatusChanged();
    return result.changes > 0;
  };

  // failed 且本机有文件的是上传失败，本机没有文件的是下载失败。
  // 附件自己的元数据还在待同步队列里时先不上传：服务端要求元数据先到。
  const select = (direction: Direction, id?: string) => {
    const scopeKeys = [...scopes];
    if (!scopeKeys.length) return Promise.resolve([]);
    return db.query<TransferRow>(`SELECT a.id,a.scopeKey,a.size,a.hash,a.mimeType,a.transferStatus,a.transferError,a.available
      FROM attachments a WHERE a.scopeKey IN (${scopeKeys.map(() => "?").join(",")})
        AND NOT (a.transferStatus='failed' AND COALESCE(a.transferError,'')='LOCAL_FILE_MISSING')
        AND ${direction === "upload"
    ? `(a.transferStatus IN ('pending_upload','uploading') OR (a.transferStatus='failed' AND a.available=1))
          AND NOT EXISTS (SELECT 1 FROM sync_outbox o WHERE o.profileId=? AND o.scopeKey=a.scopeKey AND o.entityType='attachment'
            AND o.entityId=a.id AND o.operation='upsert' AND o.status IN ('pending','failed'))`
    : "(a.transferStatus IN ('pending_download','downloading') OR (a.transferStatus='failed' AND a.available=0))"}
        ${id ? "AND a.id=?" : ""} ORDER BY a.updatedAt,a.id`,
    [...scopeKeys, ...(direction === "upload" ? [options.profileId] : []), ...(id ? [id] : [])]);
  };

  const blocked = (direction: Direction, row: TransferRow): boolean => {
    const key = keyOf(direction, row.id);
    if (row.transferStatus === "failed" && settledFailures.has(key)) return true;
    if ((waits.get(key)?.at ?? 0) > Date.now()) return true;
    const active = inFlight.get(key);
    if (!active) return false;
    if (Date.now() - active.startedAt > IN_FLIGHT_MAX_MS) { inFlight.delete(key); return false; }
    if (!following.has(key)) {
      following.add(key);
      void active.done.then(() => { following.delete(key); waits.delete(key); wake(); });
    }
    return true;
  };

  /**
   * 发出一次请求并登记在途。超时或停止只放弃等待：旧安装包的原生请求还在传，
   * 登记会保留到它真正结束，之后成功的上传直接记为已上传。
   */
  const send = async (direction: Direction, row: TransferRow, transport: typeof fetch, init: RequestInit, onAbort?: () => void) => {
    if (!isActiveAccount(options)) throw new TransferError("AUTH_SESSION_CHANGED");
    const sessionToken = getAccessToken()!;
    const key = keyOf(direction, row.id);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const endpointChanged = (event: Event) => {
      if ((event as CustomEvent<{ serverUrl: string }>).detail.serverUrl === options.serverUrl) cancel();
    };
    // 续期不打断正在传的附件，换了会话才取消。
    const tokenChanged = () => { if (!isSameAuthSession(sessionToken, getAccessToken() || "")) cancel(); };
    const timeout = setTimeout(cancel, init.method === "HEAD" ? PROBE_TIMEOUT_MS : getAttachmentUploadTimeoutMs(row.size));
    lifetime.signal.addEventListener("abort", cancel, { once: true });
    window.addEventListener(SERVER_ENDPOINT_CHANGED_EVENT, endpointChanged);
    window.addEventListener("nowen:token-changed", tokenChanged);
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => { onAbort?.(); reject(new TransferError("TRANSFER_TIMEOUT")); }, { once: true });
    });
    aborted.catch(() => undefined);
    const apiBaseUrl = getResolvedApiBaseUrl(options.serverUrl);
    const transportResult = fetchWithAuthRefresh(
      `${apiBaseUrl}/sync/v2/blob/${encodeURIComponent(row.id)}?scopeKey=${encodeURIComponent(row.scopeKey)}`,
      { ...init, signal: controller.signal, headers: { Authorization: `Bearer ${sessionToken}`, ...init.headers } },
      apiBaseUrl, transport,
    );
    const request = init.method === "PUT"
      ? transportResult.then((response) => verifyUpload(row, response))
      : transportResult;
    if (init.method !== "HEAD") {
      const done = request.then(
        (response) => { if (direction === "upload" && response.ok && row.hash) confirmedUploads.add(receiptKey(row)); }, () => undefined,
      ).finally(() => { if (inFlight.get(key)?.done === done) inFlight.delete(key); });
      inFlight.set(key, { done, startedAt: Date.now() });
    }
    try {
      return await Promise.race([request, aborted]);
    } finally {
      clearTimeout(timeout);
      lifetime.signal.removeEventListener("abort", cancel);
      window.removeEventListener(SERVER_ENDPOINT_CHANGED_EVENT, endpointChanged);
      window.removeEventListener("nowen:token-changed", tokenChanged);
    }
  };

  const assertOk = async (response: Response) => {
    if (response.ok) return;
    const payload = await response.json().catch(() => null) as { code?: string; maxSizeBytes?: number } | null;
    if (response.status === 401) {
      options.onAuthExpired?.();
      throw new TransferError("AUTH_EXPIRED");
    }
    if (response.status === 413) rememberAttachmentLimit(payload?.maxSizeBytes, getResolvedApiBaseUrl(options.serverUrl));
    throw new TransferError(payload?.code || FALLBACK_CODES[response.status] || `HTTP_${response.status}`,
      isPermanentFailure(response.status, payload?.code));
  };

  /** Android 读不到非 2xx 的 HEAD 响应并直接抛错，只表示“没确认”，照常往下走。 */
  const existsOnServer = (direction: Direction, row: TransferRow) =>
    send(direction, row, (input, init) => fetch(input, init), { method: "HEAD" }).then((response) => {
      if (response.status !== 200) return false;
      const hash = response.headers.get("X-Blob-Hash");
      return !!hash && !!row.hash && digest(hash) === digest(row.hash)
        && response.headers.get("X-Blob-Size") === String(row.size);
    }, () => false);

  const bearer = (init?: RequestInit) => (new Headers(init?.headers).get("Authorization") || "").replace(/^Bearer /, "");
  const toResponse = ({ status, body }: { status: number; body: string }) =>
    new Response([204, 205, 304].includes(status) ? null : body, { status: status >= 200 && status <= 599 ? status : 599 });

  const upload = async (row: TransferRow) => {
    const uploaded = async () => {
      if (stopped()) return;
      await write(row, "transferStatus='uploaded',transferError=NULL");
      confirmedUploads.delete(receiptKey(row));
    };
    if (confirmedUploads.has(receiptKey(row))) return uploaded();
    // 上次没得到确认的上传可能已经落地，先问服务器。状态停在 uploading 说明传到一半应用被关掉了。
    if ((row.transferError || row.transferStatus !== "pending_upload") && await existsOnServer("upload", row)) {
      if (stopped()) return;
      if (await attachments.exists(row.id)) return uploaded();
      await write(row, "available=0,transferStatus='pending_download',transferError=NULL");
      run("download");
      return;
    }
    if (row.transferStatus !== "uploading") await write(row, "transferStatus='uploading'");
    if (stopped()) return;
    const native = transferPlugin();
    let response: Response;
    try {
      if (native) {
        const transferId = newLocalId();
        response = await send("upload", row, async (input, init) => toResponse(await native.upload({
          transferId, url: String(input), token: bearer(init), path: attachments.pathFor(row.id), timeoutMs: getAttachmentUploadTimeoutMs(row.size),
        })), { method: "PUT" }, () => { void native.cancel({ transferId }).catch(() => undefined); });
      } else {
        const blob = await attachments.read(row.id, row.mimeType);
        if (stopped()) return;
        // Capacitor 原生 fetch 只把 File 按原字节转交，普通 Blob 会被序列化成 "{}"。
        // MIME 以元数据为准；用 octet-stream，避免 JSON 附件被原生层按文本写出。
        const body = new File([blob], row.id, { type: "application/octet-stream" });
        response = await send("upload", row, (input, init) => fetch(input, init),
          { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body });
      }
    } catch (error) {
      if (stopped()) return;
      if (!(error instanceof TransferError) && !await attachments.exists(row.id)) throw new TransferError("LOCAL_FILE_MISSING", true);
      throw error;
    }
    await assertOk(response);
    await uploaded();
  };

  const install = <T>(work: Promise<T>) => work.catch(() => { throw new TransferError("DOWNLOAD_INVALID"); });

  const download = async (row: TransferRow) => {
    // 旧版离线校验会把没传完的附件误改成“待下载”。本机文件完好就不下载，改回上传。
    if (row.hash && await attachments.exists(row.id)) {
      const file = await attachments.stat(row.id);
      if (stopped()) return;
      if (file && file.size === row.size && file.sha256 === row.hash.replace(/^sha256:/, "").toLowerCase()) {
        const known = await existsOnServer("download", row);
        await write(row, `available=1,localPath=?,transferStatus='${known ? "ready" : "pending_upload"}',transferError=NULL`, [file.path]);
        if (stopped()) return;
        options.onAttachmentReady?.(row.id);
        if (!known) run("upload");
        return;
      }
    }
    if (stopped()) return;
    const native = transferPlugin();
    let stored: { path: string; size: number; sha256: string };
    if (native) {
      const transferId = newLocalId(), temporaryPath = attachments.temporaryPathFor(row.id);
      let received: { size?: number; sha256?: string } = {};
      const response = await send("download", row, async (input, init) => {
        const result = await native.download({
          transferId, url: String(input), token: bearer(init), path: temporaryPath,
          expectedSize: row.size || 0, timeoutMs: getAttachmentUploadTimeoutMs(row.size),
        });
        received = result;
        return toResponse(result);
      }, {}, () => { void native.cancel({ transferId }).catch(() => undefined); });
      await assertOk(response);
      if (stopped()) return;
      stored = await install(attachments.adopt({
        attachmentId: row.id, temporaryPath, size: received.size ?? -1, sha256: received.sha256 || "",
        expectedSize: row.size || undefined, expectedHash: row.hash || undefined,
      }));
    } else {
      const response = await send("download", row, (input, init) => fetch(input, init), {});
      await assertOk(response);
      const blob = await response.blob();
      if (stopped()) return;
      stored = await install(attachments.save({ attachmentId: row.id, data: blob, expectedSize: row.size || undefined, expectedHash: row.hash || undefined }));
    }
    if (stopped()) return;
    await write(row, "localPath=?,hash=?,size=?,available=1,transferStatus='ready',transferError=NULL", [stored.path, stored.sha256, stored.size]);
    options.onAttachmentReady?.(row.id);
  };

  const recordFailure = async (direction: Direction, row: TransferRow, error: unknown) => {
    const key = keyOf(direction, row.id);
    const given = (error as { code?: string } | null)?.code ?? "";
    const code = error instanceof TransferError || LIMITED_DOWNLOAD_FAILURES.has(given) ? given : "TRANSFER_FAILED";
    let permanent = error instanceof TransferError && error.permanent;
    let reported = code;
    // 服务器有回应的失败不计数；页面里传大文件时，内存不足和断网看起来一样，只能按次数判断。
    const legacyFailure = !transferPlugin() && navigator.onLine !== false && (code === "TRANSFER_FAILED" || code === "TRANSFER_TIMEOUT");
    if (legacyFailure || LIMITED_DOWNLOAD_FAILURES.has(code)) {
      const count = (strikes.get(key) || 0) + 1;
      strikes.set(key, count);
      if (count >= MAX_STRIKES) { permanent = true; if (legacyFailure) reported = "APP_UPDATE_REQUIRED"; }
    }
    if (permanent) {
      waits.delete(key);
      const saved = await write(row, `${reported === "LOCAL_FILE_MISSING" ? "available=0," : ""}transferStatus='failed',transferError=?`, [reported]);
      if (saved) settledFailures.add(key);
      else strikes.delete(key);
      return;
    }
    const failures = (waits.get(key)?.failures || 0) + 1;
    const saved = await write(row, `transferStatus='pending_${direction}',transferError=?`, [reported]);
    if (saved) waits.set(key, { failures, at: Date.now() + Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS) });
    else { waits.delete(key); strikes.delete(key); }
  };

  const drain = async (direction: Direction) => {
    const lane = lanes[direction];
    while (lane.dirty && !stopped()) {
      lane.dirty = false;
      for (const candidate of await select(direction)) {
        if (stopped()) return;
        if (blocked(direction, candidate)) continue;
        // 排队期间可能已被删除、改过状态，动手前再读一次。
        const row = (await select(direction, candidate.id)).find((item) => item.scopeKey === candidate.scopeKey);
        if (!row || stopped()) continue;
        lane.current = row.id;
        if (direction === "upload") notifyMobileSyncStatusChanged();
        const key = keyOf(direction, row.id);
        try {
          await (direction === "upload" ? upload(row) : download(row));
          waits.delete(key); strikes.delete(key); settledFailures.delete(key);
          if (direction === "upload") uploadedCount++;
        } catch (error) {
          if (stopped()) return;
          await recordFailure(direction, row, error);
        } finally { lane.current = null; }
      }
    }
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const pending = [...waits.values()].map((wait) => wait.at).filter((at) => at > Date.now());
    if (stopped() || !pending.length) return;
    timer = setTimeout(wake, Math.max(0, Math.min(...pending) - Date.now()));
  };

  const run = (direction: Direction) => {
    const lane = lanes[direction];
    lane.dirty = true;
    if (lane.running || stopped()) return;
    lane.running = drain(direction).catch((error: unknown) => {
      if (!stopped()) console.error("[mobile-sync] attachment transfer failed", error instanceof Error ? error.name : "Error");
    }).finally(() => { lane.running = null; if (direction === "upload") uploadedCount = 0; if (lane.dirty) run(direction); else schedule(); });
  };

  function wake(): void { run("upload"); run("download"); }

  return {
    /** 某个空间的元数据已推送或拉取完，叫醒队列；不等待传输。 */
    wake(scopeKey: string): void { scopes.add(scopeKey); wake(); },
    /** 失去权限的空间不再传输。 */
    forget(scopeKey: string): void { scopes.delete(scopeKey); },
    /** 网络恢复、回到前台或用户要求立即同步：等待中的马上再试。 */
    retryNow(restartExhausted = false): void {
      waits.clear();
      if (restartExhausted) {
        for (const key of strikes.keys()) settledFailures.delete(key);
        strikes.clear();
      }
      wake();
    },
    /** 用户点了“重试”的附件，重新当作没试过。 */
    allow(ids: string[]): void {
      for (const id of ids) for (const direction of ["upload", "download"] as const) {
        const key = keyOf(direction, id);
        waits.delete(key); strikes.delete(key); settledFailures.delete(key);
      }
      wake();
    },
    currentUpload: () => lanes.upload.current ? { id: lanes.upload.current, done: uploadedCount } : null,
    /** 等当前两条队列都停下来，只用于测试。 */
    async idle(): Promise<void> {
      while (lanes.upload.running || lanes.download.running) await Promise.all([lanes.upload.running, lanes.download.running]);
    },
    stop(): void {
      lifetime.abort();
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export type AttachmentTransferQueue = ReturnType<typeof createAttachmentTransferQueue>;
