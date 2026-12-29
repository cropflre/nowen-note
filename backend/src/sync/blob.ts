import {setTimeout as wait} from "node:timers/promises";
import {PART,append,bounded,eligible,publish,segment,sha,withPrefix,type Transfer} from "./blobParts";
// backend/src/sync/blob.ts
//
// 附件二进制的客户端传输层（阶段 H）。
//
// 与 metadata 的分工：
//   metadata（filename 等）走 Sync V2 的 push/pull —— 小、频繁、需要冲突检测；
//   binary  走本模块的独立通道         —— 大、一次性、只需要幂等与校验。
//
// 两者独立重试。一个 20MB 的附件传输失败，不该让同批次的 50 条笔记修改
// 一起卡住；反过来一次冲突也不该让已经传了 18MB 的附件重头再来。
//
// 顺序约束：**元数据必须先于二进制**。
//   服务端 PUT /blob/:id 要求 attachments 行已存在（applyAttachment 也是同样要求），
//   否则会产生一个无人引用的孤儿文件。因此上传器只处理 metadata 已 synced 的条目。

import crypto from "node:crypto";
import fs from 'node:fs/promises';
import path from 'node:path';
import type Database from "better-sqlite3";

import { SYNC_PERSONAL_SCOPE_KEY, SYNC_V2_BLOB_PATH, SYNC_V2_DIARY_BLOB_PATH, SYNC_V2_TASK_BLOB_PATH } from "./constants";
import { parseSyncScopeKey } from "./scope";
import { SyncError, classifyHttpStatus } from "./errors";
import { logSyncInfo, logSyncWarn } from "./log";
import { runChangeFeedSuppressed } from "./suppression";
import type { RemoteCredentials } from "./remote";
import {
  listPendingDownloads,
  listPendingUploads,
  listPersonalTransfers,
  listUnconfirmedUploads,
  listWorkspaceUploads,
  markAttachmentDownloadDeferred,
  markAttachmentDownloaded,
  markRemoteCheckFailed,
  markRemoteConfirmed,
  markRemoteMissing,
  markUploadFailed,
  markUploaded,
  markUploading,
  type PersonalTransferTarget,
  type WorkspaceUploadTarget,
} from "./attachments";
import {
  readAttachmentObject,
  writeAttachmentObject,
  ensureAttachmentsDir,
  getUploadMonthPath,
  getAttachmentStorageInfo,
  getLocalAttachmentPath,
} from "../services/attachment-storage";

/** 单轮处理的附件数量上限。 */
const DEFAULT_BATCH = 4;

/**
 * 并发上限。
 *
 * 刻意保守：附件动辄数 MB，同时开 10 个连接会把用户的上行带宽吃光，
 * 导致笔记正文的同步（真正影响体验的部分）被饿死。
 */
const DEFAULT_CONCURRENCY = 2;

/** 单轮核对服务端内容的团队附件数量；每个只发一次 HEAD。 */
const DEFAULT_VERIFY_BATCH = 50;

export interface BlobClientOptions {
  serverUrl: string;
  credential: RemoteCredentials;
  /** 单次请求超时；附件大所以远比 JSON 请求宽松。 */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  getToken?: () => string;
  refreshToken?: () => Promise<string | null>;
}

export interface BlobTransferResult {
  uploaded: number;
  downloaded: number;
  failed: number;
  skipped: number;
}

/** Parse only structured error metadata; never log or rethrow remote response text. */
export async function classifyBlobHttpFailure(res: Response, action: string): Promise<SyncError> {
  let code: unknown;
  // HEAD responses have no body; text or HTML from reverse proxies is ignored.
  if (res.status !== 204 && res.status !== 304) {
    try {
      const body: unknown = await res.json();
      if (body && typeof body === "object" && "code" in body) {
        code = (body as { code?: unknown }).code;
      }
    } catch {
      // Proxy HTML / empty body: fall back to HTTP semantics.
    }
  }
  return new SyncError(classifyHttpStatus(res.status, code), `${action}: HTTP ${res.status}`);
}

/** 远端二进制通道客户端。 */
export class SyncBlobClient {
  private signal?: AbortSignal;
  private nextPartAt = 0;
  private readonly partRateKiB = Number(process.env.NOWEN_SYNC_PART_KIB_PER_SECOND);

  // Reserve a slot before awaiting so parallel transfers share the same budget.
  private async pace(bytes:number) {
    if (!Number.isFinite(this.partRateKiB) || this.partRateKiB < 1) return;
    const now = performance.now();
    const start = Math.max(now, this.nextPartAt);
    this.nextPartAt = start + bytes * 1000 / (1024 * this.partRateKiB);
    if (start > now) await wait(start-now,undefined,{signal:this.signal});
  }
  setAbortSignal(signal:AbortSignal){this.signal=signal}
  private readonly base: string;
  private readonly credential: RemoteCredentials;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly getToken?: () => string;
  private readonly refreshToken?: () => Promise<string | null>;

  constructor(options: BlobClientOptions) {
    this.base = options.serverUrl.replace(/\/+$/, "");
    this.credential = options.credential;
    // 60s：20MB 在 3Mbps 上行下约需 55s，太短会让大附件永远传不完。
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.getToken = options.getToken;
    this.refreshToken = options.refreshToken;
  }

  private url(attachmentId: string, scopeKey: string, basePath: string): string {
    return `${this.base}${basePath}/${encodeURIComponent(attachmentId)}?scopeKey=${encodeURIComponent(scopeKey)}`;
  }

  private headers(extra?: Record<string, string>, tokenOverride?: string): Record<string, string> {
    const activeToken = tokenOverride ?? (this.getToken ? this.getToken() : this.credential.token);
    return {
      Authorization: `Bearer ${activeToken}`,
      ...(extra || {}),
    };
  }

  private async request(
    attachmentId: string,
    init: RequestInit,
    scopeKey = "personal",
    retriedAuth = false,
    basePath: string = SYNC_V2_BLOB_PATH,
    parts = false,
  ): Promise<Response> {
    // Keep the deadline active while consuming a streaming response body.
    const deadline = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(attachmentId, scopeKey, basePath).replace("?",parts?"/parts?":"?"), {
        ...init,
        signal: this.signal ? AbortSignal.any([deadline,this.signal]) : deadline,
        redirect: "manual",
      });
    } catch (error) {
      // 断网与超时都归为可重试的网络错误：本地数据不受影响，
      // 下一轮同步会自然重试。
      throw new SyncError(
        "NETWORK_UNAVAILABLE",
        `附件传输失败: ${(error as Error)?.message || error}`,
      );

    }
    if (response.status === 401 && !retriedAuth && this.refreshToken) {
      const refreshed = await this.refreshToken();
      if (refreshed) {
        const nextHeaders = new Headers(init.headers);
        nextHeaders.set("Authorization", `Bearer ${refreshed}`);
        return this.request(attachmentId, { ...init, headers: nextHeaders }, scopeKey, true, basePath,parts);
      }
    }
    return response;
  }

  async uploadParts(m:Transfer,key:string,scope="personal"):Promise<boolean>{
    let offset=0,session="";
    for(;;){
      this.signal?.throwIfAborted();
      const part=session?await segment(key,offset,m.size):null;
      if(part)await this.pace(part.length);
      const headers:Record<string,string>={"X-Blob-Hash":m.hash};
      if(part)Object.assign(headers,{"X-Part-Session":session,"X-Part-Offset":String(offset),"X-Part-Hash":sha(part)});
      const res=await this.request(m.id,{method:part?"PUT":"POST",headers:this.headers(headers),body:part?new Uint8Array(part):undefined},scope,false,SYNC_V2_BLOB_PATH,true);
      if(!part&&[404,405].includes(res.status))return false;
      if(!res.ok)throw await classifyBlobHttpFailure(res,"part");
      const ack=await res.json() as {hash:string;size:number;partSize:number;session:string;stored:boolean;offset:number};
      this.signal?.throwIfAborted();
      if(ack.hash!==m.hash||ack.size!==m.size||ack.partSize!==PART||!/^[a-f0-9]{64}$/.test(ack.session)||
         !Number.isSafeInteger(ack.offset)||ack.offset<0||ack.offset>m.size||
         (part&&(session!==ack.session||ack.offset!==offset+part.length))||ack.stored!==(ack.offset===m.size))throw new SyncError("VALIDATION_FAILED");
      if(ack.stored)return true;
      session=ack.session;
      offset=ack.offset;
    }
  }

  async downloadParts(m:Transfer,scope:string,profile:string|null,mime:string,filename:string):Promise<string|null>{
    return withPrefix(["download",this.base,profile,scope,m.id,m.hash,m.size],m.size,async(file,offset)=>{
      // Even a complete prefix from a crashed process needs a fresh authorized response.
      if(offset===m.size){offset=Math.floor((m.size-1)/PART)*PART;await fs.truncate(file,offset)}
      while(offset<m.size){
        this.signal?.throwIfAborted();
        await this.pace(Math.min(PART,m.size-offset));
        const res=await this.request(m.id,{method:"GET",headers:this.headers({"X-Blob-Hash":m.hash,"X-Part-Offset":String(offset)})},scope,false,SYNC_V2_BLOB_PATH,true);
        if([404,405].includes(res.status))return null;
        if(res.status!==206)throw await classifyBlobHttpFailure(res,"part");
        const data=await bounded(res.body,Math.min(PART,m.size-offset));
        if(res.headers.get("X-Part-Offset")!==String(offset)||sha(data)!==res.headers.get("X-Part-Hash"))throw new SyncError("VALIDATION_FAILED");
        await append(file,offset,data);
        offset+=data.length;
      }
      this.signal?.throwIfAborted();
      const key=await publish(m,file,mime,filename);
      await fs.unlink(file).catch(()=>{});
      this.signal?.throwIfAborted();
      return key;
    });
  }

  taskRequest(
    id: string,
    method: "GET" | "PUT" | "DELETE",
    scopeKey: string,
    options: { headers?: Record<string, string>; body?: Uint8Array<ArrayBuffer> } = {},
  ): Promise<Response> {
    return this.request(id, { method, headers: this.headers(options.headers), body: options.body },
      scopeKey, false, SYNC_V2_TASK_BLOB_PATH);
  }

  /** 说说附件通道（/diary-blobs），鉴权、超时和续期与笔记附件相同。 */
  diaryRequest(
    attachmentId: string,
    method: "HEAD" | "GET" | "PUT",
    scopeKey: string,
    options: { headers?: Record<string, string>; body?: Uint8Array<ArrayBuffer> } = {},
  ): Promise<Response> {
    return this.request(attachmentId, { method, headers: this.headers(options.headers), body: options.body },
      scopeKey, false, SYNC_V2_DIARY_BLOB_PATH);
  }

  /** 探测远端是否已有该二进制，避免重复上传（hash 去重下很常见）。 */
  async exists(attachmentId: string, scopeKey = "personal", expected?: { hash: string | null; size: number | null }): Promise<boolean> {
    const res = await this.request(
      attachmentId,
      { method: "HEAD", headers: this.headers() },
      scopeKey,
    );
    if (res.status === 200) {
      const hash = res.headers.get("X-Blob-Hash");
      const size = res.headers.get("X-Blob-Size");
      if (hash && expected?.hash && hash !== expected.hash) throw new SyncError("VALIDATION_FAILED");
      if (hash && /^[a-f0-9]{64}$/.test(hash)) return true;
      if (!expected?.hash && size && /^[1-9][0-9]*$/.test(size) && (!expected?.size || Number(size) === expected.size)) return true;
      // Older hosts omit custom HEAD headers. Verify an authorized GET against
      // the local digest before accepting a response from a reverse proxy.
      if (expected?.hash && !eligible(expected)) {
        const { buffer } = await this.download(attachmentId, scopeKey);
        if (sha(buffer) === expected.hash) return true;
      }
      throw new SyncError("VALIDATION_FAILED");
    }
    // v1.5.5 及更早的服务端把 HEAD 交给 GET 处理，用 409 BLOB_NOT_READY 表示尚未上传。
    if (res.status === 404 || res.status === 409) return false;
    throw await classifyBlobHttpFailure(res, "HEAD 失败");
  }

  /** 上传二进制。幂等：重复上传只是覆盖同一内容。 */
  async upload(
    attachmentId: string,
    buffer: Buffer,
    mimeType?: string,
    scopeKey = "personal",
  ): Promise<void> {
    const res = await this.request(attachmentId, {
      method: "PUT",
      headers: this.headers({
        "Content-Type": mimeType || "application/octet-stream",
      }),
      body: new Uint8Array(buffer),
    }, scopeKey);
    if (res.ok) {
      const ack = await res.json().catch(() => null);
      if (ack?.stored !== true ||
        (ack.attachmentId !== undefined && ack.attachmentId !== attachmentId) ||
        (ack.size !== undefined && ack.size !== buffer.length) ||
        (ack.hash !== undefined && ack.hash !== sha(buffer))) throw new SyncError("VALIDATION_FAILED");
      return;
    }

    // Content integrity and access failures must retain a stable code.
    // Never match against arbitrary response text or echo raw upstream content.
    const failure = await classifyBlobHttpFailure(res, "上传失败");
    // 团队空间里元数据推送完成后仍 404，是服务端不允许当前账号修改这篇笔记。
    if (res.status === 404 && scopeKey !== SYNC_PERSONAL_SCOPE_KEY) {
      throw new SyncError("SCOPE_FORBIDDEN", failure.message);
    }
    throw failure;
  }

  /** 下载二进制。 */
  async download(
    attachmentId: string,
    scopeKey = "personal",
  ): Promise<{ buffer: Buffer; hash: string | null }> {
    const res = await this.request(
      attachmentId,
      { method: "GET", headers: this.headers() },
      scopeKey,
    );
    if (res.status === 409) {
      // 对端还没上传：这不是错误，只是还没准备好。
      throw new SyncError("BLOB_NOT_READY", "远端附件二进制尚未就绪");
    }
    if (!res.ok) {
      throw await classifyBlobHttpFailure(res, "下载失败");
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, hash: res.headers.get("X-Blob-Hash") };
  }
}

/**
 * 以受限并发执行任务。
 *
 * 不用 Promise.all 一把梭：那会同时打开全部连接。
 */
async function runLimited<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

interface AttachmentMetaRow {
  id: string;
  path: string | null;
  mimeType: string | null;
  filename: string | null;
  hash: string | null;
  size: number | null;
  workspaceId: string | null;
}

function loadMeta(db: Database.Database, attachmentId: string): AttachmentMetaRow | undefined {
  return db.prepare(`
    SELECT a.id, a.path, a.mimeType, a.filename, a.hash, a.size, n.workspaceId
      FROM attachments a JOIN notes n ON n.id = a.noteId WHERE a.id = ?
  `).get(attachmentId) as AttachmentMetaRow | undefined;
}

/**
 * 推送待上传的附件二进制。
 *
 * 失败只累加 retryCount，**永不删除本地附件**：
 * 同步不成功和"用户不再需要这个文件"是两件完全不同的事。
 */
export async function pushAttachmentBlobs(
  db: Database.Database,
  client: SyncBlobClient,
  options: { batchSize?: number; concurrency?: number; scopeKey?: string; workspace?: WorkspaceUploadTarget; personal?: PersonalTransferTarget } = {},
): Promise<BlobTransferResult> {
  const expectedWorkspace = parseSyncScopeKey(options.scopeKey || "personal").workspaceId;
  const rows = options.workspace
    ? listWorkspaceUploads(db, options.workspace, options.batchSize ?? DEFAULT_BATCH)
    : options.personal
      ? listPersonalTransfers(db, options.personal, "upload", options.batchSize ?? DEFAULT_BATCH)
      : listPendingUploads(db,options.batchSize ?? DEFAULT_BATCH,expectedWorkspace);
  const result: BlobTransferResult = { uploaded: 0, downloaded: 0, failed: 0, skipped: 0 };
  if (rows.length === 0) return result;

  await runLimited(rows, options.concurrency ?? DEFAULT_CONCURRENCY, async (row) => {
    const meta = loadMeta(db, row.attachmentId);
    if (!meta || !meta.path) {
      // 元数据缺失说明附件已被删除（FK CASCADE 会清掉状态行），
      // 或元数据还没同步过来。跳过而非标失败：不是传输问题。
      result.skipped += 1;
      return;
    }
    if (meta.workspaceId !== expectedWorkspace) {
      result.skipped += 1;
      return;
    }

    markUploading(db, row.attachmentId);
    try {
      // 先探测：hash 去重下服务端常已有同一份内容，省去整个上传。
      if (await client.exists(row.attachmentId, options.scopeKey, meta)) {
        markUploaded(db, row.attachmentId);
        result.skipped += 1;
        return;
      }

      if (eligible(meta) && await client.uploadParts(meta,meta.path,options.scopeKey)) {
        if(loadMeta(db,meta.id)?.hash!==meta.hash)throw new SyncError("VERSION_CONFLICT");
        markUploaded(db,meta.id);
        result.uploaded++;
        return;
      }
      const buffer = await readAttachmentObject(meta.path);
      if (!buffer || buffer.length === 0) {
        // 本地文件不见了：标失败保留记录，不静默丢弃。
        markUploadFailed(db, row.attachmentId, "LOCAL_BLOB_MISSING");
        result.failed += 1;
        return;
      }

      if (meta.hash && crypto.createHash("sha256").update(buffer).digest("hex") !== meta.hash) {
        markUploadFailed(db, row.attachmentId, "VALIDATION_FAILED");
        result.failed += 1;
        return;
      }

      await client.upload(
        row.attachmentId,
        buffer,
        meta.mimeType || undefined,
        options.scopeKey,
      );
      markUploaded(db, row.attachmentId);
      result.uploaded += 1;
    } catch (error) {
      const code = error instanceof SyncError ? error.code : "SERVER_ERROR";
      markUploadFailed(db, row.attachmentId, code);
      result.failed += 1;
      logSyncWarn("blob.upload-failed", { entityId: row.attachmentId, errorCode: code });
    }
  });

  if (result.uploaded > 0 || result.failed > 0) {
    logSyncInfo("blob.push-done", {
      pushCount: result.uploaded,
      retryCount: result.failed,
    });
  }
  return result;
}

/**
 * 核对团队空间里状态是 synced、但没确认过服务端内容的附件。
 *
 * 旧版本把本机新增的团队附件在元数据回流时直接记成 synced，内容从未上传；换服务器后沿用的记录同理。
 * 服务端没有内容的改回待上传。遇到网络或服务端错误就停下，下一轮接着核对。
 */
export async function verifyAttachmentBlobs(
  db: Database.Database,
  client: SyncBlobClient,
  options: { scopeKey: string; workspace: WorkspaceUploadTarget; batchSize?: number },
): Promise<void> {
  for (const row of listUnconfirmedUploads(db, options.workspace, options.batchSize ?? DEFAULT_VERIFY_BATCH)) {
    try {
      if (await client.exists(row.attachmentId, options.scopeKey, loadMeta(db,row.attachmentId) ?? undefined)) markRemoteConfirmed(db, row.attachmentId);
      else markRemoteMissing(db, row.attachmentId);
    } catch (error) {
      markRemoteCheckFailed(db, row.attachmentId);
      logSyncWarn("blob.verify-failed", {
        entityId: row.attachmentId,
        errorCode: error instanceof SyncError ? error.code : "SERVER_ERROR",
      });
      return;
    }
  }
}

export type SingleBlobDownloadResult =
  | { ok: true; path: string }
  | { ok: false; reason: "skipped" | "not_ready" | "failed"; code?: string };

const singleBlobDownloadsInFlight = new WeakMap<
  Database.Database,
  Map<string, Promise<SingleBlobDownloadResult>>
>();

async function downloadAttachmentBlobCore(
  db: Database.Database,
  client: SyncBlobClient,
  attachmentId: string,
  options: { scopeKey?: string; profileId?: string | null; expectedWorkspace?: string | null } = {},
): Promise<SingleBlobDownloadResult> {
  const meta = loadMeta(db, attachmentId);
  if (!meta) return { ok: false, reason: "skipped" };
  const expectedWorkspace = options.expectedWorkspace !== undefined
    ? options.expectedWorkspace
    : parseSyncScopeKey(options.scopeKey || "personal").workspaceId;
  if (meta.workspaceId !== expectedWorkspace) return { ok: false, reason: "skipped" };
  let preserveExisting = false;
  if (meta.path && !meta.path.startsWith("pending-sync:")) {
    const existing = await readAttachmentObject(meta.path).catch(() => null);
    if (existing && existing.length > 0) {
      // 元数据回流或磁盘复核可能把原件送进下载队列。存在不等于内容正确，也不等于服务器已有。
      const state = db.prepare("SELECT remoteOnly,status,lastError FROM attachment_sync_state WHERE attachmentId=?")
        .get(attachmentId) as { remoteOnly: number; status: string; lastError: string | null } | undefined;
      if (!state?.remoteOnly) return { ok: true, path: meta.path };
      const matches = meta.hash
        ? crypto.createHash("sha256").update(existing).digest("hex") === meta.hash
        : existing.length === meta.size && (state.status === "pending" || state.lastError === "LOCAL_FILE_MISSING");
      if (matches) {
        db.transaction(() => {
          if (meta.size !== existing.length) {
            runChangeFeedSuppressed(db, () => {
              db.prepare("UPDATE attachments SET size=? WHERE id=?").run(existing.length, attachmentId);
            });
          }
          db.prepare(`UPDATE attachment_sync_state SET remoteOnly=0, status='pending', remoteConfirmed=0,
            retryCount=0, lastError=NULL, updatedAt=datetime('now') WHERE attachmentId=? AND remoteOnly=1`).run(attachmentId);
        })();
        return { ok: true, path: meta.path };
      }
      // 旧文件可能仍被其他附件引用，下载新版本时保留原件。
      preserveExisting = true;
    }
  }

  try {
    if(eligible(meta)){
      const key=await client.downloadParts(meta,options.scopeKey??"personal",options.profileId??null,meta.mimeType??"application/octet-stream",meta.filename??"");
      if(key){
        db.transaction(()=>{
          if(JSON.stringify(loadMeta(db,attachmentId))!==JSON.stringify(meta))throw new SyncError("VERSION_CONFLICT");
          runChangeFeedSuppressed(db,()=>{
            db.prepare("UPDATE attachments SET path=? WHERE id=?").run(key,attachmentId);
            markAttachmentDownloaded(db,attachmentId,options.profileId);
          });
        })();
        return {ok:true,path:key};
      }
    }
    const { buffer, hash } = await client.download(attachmentId, options.scopeKey);

    // 完整性校验：元数据或响应头带 hash 就必须对得上。
    // 宁可重试也不写入损坏内容 —— 坏文件无法自愈，而重试是免费的。
    const expected = meta.hash || hash;
    if (expected) {
      const actual = crypto.createHash("sha256").update(buffer).digest("hex");
      if (actual !== expected) {
        markUploadFailed(db, attachmentId, "CHECKSUM_MISMATCH");
        return { ok: false, reason: "failed", code: "CHECKSUM_MISMATCH" };
      }
      // 与上传端（sync-v2-blob.ts）保持一致：hash 已证明字节完整时，历史 size 偏差仅告警并回填真实大小。
      if (meta.size !== null && meta.size > 0 && meta.size !== buffer.length) {
        logSyncWarn("blob.size-mismatch", { entityId: attachmentId });
      }
    } else if (meta.size !== null && meta.size > 0 && meta.size !== buffer.length) {
      markUploadFailed(db, attachmentId, "SIZE_MISMATCH");
      return { ok: false, reason: "failed", code: "SIZE_MISMATCH" };
    }

    // path 可能为空或 pending-sync 占位（元数据先于二进制同步过来），此时分配本地路径。
    let relPath = preserveExisting ? null : meta.path;
    if (!relPath || relPath.startsWith("pending-sync:")) {
      const dot = (meta.filename || "").lastIndexOf(".");
      const rawExt = dot > 0 ? (meta.filename as string).slice(dot + 1) : "bin";
      const ext = /^[A-Za-z0-9]{1,16}$/.test(rawExt) ? rawExt : "bin";
      const safeId = /^[A-Za-z0-9_-]{1,128}$/.test(attachmentId)
        ? attachmentId
        : crypto.createHash("sha256").update(attachmentId).digest("hex");
      relPath = `${getUploadMonthPath()}/${preserveExisting ? crypto.randomUUID() : safeId}.${ext}`;
    }

    ensureAttachmentsDir();
    if (getAttachmentStorageInfo().driver === "local") {
      const target = getLocalAttachmentPath(relPath);
      const root = path.resolve(getAttachmentStorageInfo().localDir);
      if (!path.resolve(target).startsWith(`${root}${path.sep}`)) throw new Error("Invalid attachment path");
      await fs.mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.${crypto.randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, buffer, { flag: "wx" });
        await fs.rename(temporary, target);
      } finally { await fs.rm(temporary, { force: true }); }
    } else await writeAttachmentObject(relPath, buffer, meta.mimeType || undefined);

    // 落盘成功后才更新元数据与状态，顺序不能颠倒：
    // 先置 available 再写盘，中途崩溃会让 UI 以为图片已就绪。
    // 回填本地 path/size/hash 属于下行同步落地，必须抑制触发器，避免再次进入 Outbox。
    db.transaction(() => {
      runChangeFeedSuppressed(db, () => {
        db.prepare(`
          UPDATE attachments
             SET path = ?, size = ?, hash = COALESCE(hash, ?)
           WHERE id = ?
        `).run(
          relPath,
          buffer.length,
          crypto.createHash("sha256").update(buffer).digest("hex"),
          attachmentId,
        );
        markAttachmentDownloaded(db, attachmentId, options.profileId);
      });
    })();
    return { ok: true, path: relPath };
  } catch (error) {
    const code = error instanceof SyncError ? error.code : "SERVER_ERROR";
    if (code === "BLOB_NOT_READY") {
      // 对端还没上传，不算失败；轮转到下载队尾，避免队头少数未就绪附件长期饿死后续已就绪附件。
      markAttachmentDownloadDeferred(db, attachmentId);
      return { ok: false, reason: "not_ready", code };
    }
    markUploadFailed(db, attachmentId, code);
    logSyncWarn("blob.download-failed", { entityId: attachmentId, errorCode: code });
    return { ok: false, reason: "failed", code };
  }
}

/**
 * 按附件 ID 立即下载单个待同步二进制（供桌面端打开笔记时按需优先拉取，内置单飞去重）。
 */
export function downloadAttachmentBlobById(
  db: Database.Database,
  client: SyncBlobClient,
  attachmentId: string,
  options: { scopeKey?: string; profileId?: string | null } = {},
): Promise<SingleBlobDownloadResult> {
  let inFlight = singleBlobDownloadsInFlight.get(db);
  if (!inFlight) {
    inFlight = new Map();
    singleBlobDownloadsInFlight.set(db, inFlight);
  }
  const existing = inFlight.get(attachmentId);
  if (existing) return existing;
  const task = downloadAttachmentBlobCore(db, client, attachmentId, options)
    .finally(() => {
      if (inFlight!.get(attachmentId) === task) inFlight!.delete(attachmentId);
    });
  inFlight.set(attachmentId, task);
  return task;
}

/**
 * 拉取远端已有、本地缺失的附件二进制。
 *
 * 下载完成才置 remoteOnly=0 —— 在此之前 UI 应显示"正在获取"而不是破图。
 */
export async function pullAttachmentBlobs(
  db: Database.Database,
  client: SyncBlobClient,
  options: { batchSize?: number; concurrency?: number; scopeKey?: string; profileId?: string | null; personal?: PersonalTransferTarget } = {},
): Promise<BlobTransferResult> {
  const expectedWorkspace = parseSyncScopeKey(options.scopeKey || "personal").workspaceId;
  const rows = options.personal
    ? listPersonalTransfers(db, options.personal, "download", options.batchSize ?? DEFAULT_BATCH)
    : listPendingDownloads(db,options.batchSize ?? DEFAULT_BATCH,expectedWorkspace);
  const result: BlobTransferResult = { uploaded: 0, downloaded: 0, failed: 0, skipped: 0 };
  if (rows.length === 0) return result;

  await runLimited(rows, options.concurrency ?? DEFAULT_CONCURRENCY, async (row) => {
    const outcome = await downloadAttachmentBlobById(db, client, row.attachmentId, {
      scopeKey: options.scopeKey,
      profileId: options.profileId,
    });
    if (outcome.ok) result.downloaded += 1;
    else if (outcome.reason === "failed") result.failed += 1;
    else result.skipped += 1;
  });

  if (result.downloaded > 0 || result.failed > 0) {
    logSyncInfo("blob.pull-done", {
      applyCount: result.downloaded,
      retryCount: result.failed,
    });
  }
  return result;
}
