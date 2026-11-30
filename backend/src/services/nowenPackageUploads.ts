/**
 * Nowen 数据包分片暂存。
 *
 * 几百 MB 的数据包走 NAS 远程访问中继等外网链路时，单个 multipart 请求很容易中途断开，
 * 而预演、切换导入策略、正式导入原本各要整包重传一次。这里让前端按分片上传一次，
 * 之后的预演与导入都读这份暂存文件：
 * - 只有上传者本人能读写、能拿来导入，其他账号一律当作不存在；
 * - 分片必须按服务端确认的偏移顺序追加，断线后按服务端偏移续传；
 * - 闲置超过 TTL 自动清理，正式导入成功后立即删除。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const NOWEN_PACKAGE_CHUNK_BYTES = 4 * 1024 * 1024;
/** 导入时要把整包读进一个 Buffer，fs.readFile 单文件上限是 2GiB。 */
export const NOWEN_PACKAGE_MAX_BYTES = 2 * 1024 * 1024 * 1024 - 1;
/** 每个账号同时暂存的总字节上限，防止反复上传占满磁盘。 */
const USER_STAGED_BYTES = 4 * 1024 * 1024 * 1024;
const UPLOAD_TTL_MS = 12 * 60 * 60 * 1000;
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class NowenPackageUploadError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 413,
    readonly offset?: number,
  ) {
    super(message);
  }
}

interface UploadMeta {
  id: string;
  userId: string;
  filename: string;
  size: number;
  updatedAt: number;
}

export interface NowenPackageUploadView {
  uploadId: string;
  filename: string;
  size: number;
  offset: number;
  complete: boolean;
  chunkBytes: number;
}

/** 正在追加分片或正在导入的暂存：同一时刻只允许一个操作，避免并发追加写乱文件、并发导入各持一份整包。 */
const busy = new Set<string>();

const root = () => path.join(process.env.ELECTRON_USER_DATA || path.join(process.cwd(), "data"), "nowen-package-uploads");
const dirOf = (id: string) => path.join(root(), id);
const fileOf = (id: string) => path.join(dirOf(id), "package.zip");
const metaOf = (id: string) => path.join(dirOf(id), "meta.json");

function notFound(): NowenPackageUploadError {
  return new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_NOT_FOUND", "上传记录不存在或已过期，请重新选择文件", 404);
}

function readMeta(id: string): UploadMeta | null {
  if (!UPLOAD_ID.test(id)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(metaOf(id), "utf8")) as UploadMeta;
    return meta && meta.id === id ? meta : null;
  } catch {
    return null;
  }
}

function writeMeta(meta: UploadMeta): void {
  fs.writeFileSync(metaOf(meta.id), JSON.stringify(meta));
}

function receivedBytes(id: string): number {
  try {
    return fs.statSync(fileOf(id)).size;
  } catch {
    return 0;
  }
}

function owned(userId: string, id: string): UploadMeta {
  const meta = readMeta(id);
  if (!meta || meta.userId !== userId || Date.now() - meta.updatedAt > UPLOAD_TTL_MS) throw notFound();
  return meta;
}

function view(meta: UploadMeta): NowenPackageUploadView {
  const offset = receivedBytes(meta.id);
  return {
    uploadId: meta.id,
    filename: meta.filename,
    size: meta.size,
    offset,
    complete: offset === meta.size,
    chunkBytes: NOWEN_PACKAGE_CHUNK_BYTES,
  };
}

function removeUpload(id: string): void {
  fs.rmSync(dirOf(id), { recursive: true, force: true });
}

/** 清理闲置过期或残缺的暂存；正在使用的不动。 */
export function pruneExpiredNowenPackageUploads(now = Date.now()): void {
  let entries: string[];
  try {
    entries = fs.readdirSync(root());
  } catch {
    return;
  }
  for (const id of entries) {
    if (busy.has(id)) continue;
    const meta = readMeta(id);
    if (!meta || now - meta.updatedAt > UPLOAD_TTL_MS) removeUpload(id);
  }
}

export function createNowenPackageUpload(userId: string, input: unknown): NowenPackageUploadView {
  const body = (input && typeof input === "object" ? input : {}) as { filename?: unknown; size?: unknown };
  const size = Number(body.size);
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_INVALID", "数据包大小无效", 400);
  }
  if (size > NOWEN_PACKAGE_MAX_BYTES) {
    throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_TOO_LARGE", "数据包超过 2GB，请拆分后分别导入", 413);
  }
  const filename = path.basename(String(body.filename || "package.nowen.zip")).slice(0, 255) || "package.nowen.zip";

  pruneExpiredNowenPackageUploads();
  let staged = 0;
  try {
    for (const id of fs.readdirSync(root())) {
      const meta = readMeta(id);
      if (meta?.userId === userId) staged += meta.size;
    }
  } catch { /* 目录还不存在 */ }
  if (staged + size > USER_STAGED_BYTES) {
    throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_QUOTA", "暂存的数据包过多，请先完成或取消之前的导入", 413);
  }

  const meta: UploadMeta = { id: crypto.randomUUID(), userId, filename, size, updatedAt: Date.now() };
  fs.mkdirSync(dirOf(meta.id), { recursive: true });
  fs.writeFileSync(fileOf(meta.id), "");
  writeMeta(meta);
  return view(meta);
}

export function getNowenPackageUpload(userId: string, id: string): NowenPackageUploadView {
  return view(owned(userId, id));
}

export async function appendNowenPackageChunk(
  userId: string,
  id: string,
  offset: number,
  chunk: Uint8Array,
): Promise<NowenPackageUploadView> {
  const meta = owned(userId, id);
  if (busy.has(id)) {
    throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_BUSY", "这个数据包正在处理中，请稍后再试", 409, receivedBytes(id));
  }
  busy.add(id);
  try {
    const current = receivedBytes(id);
    if (offset !== current) {
      // 常见于上一个分片已写入但响应丢了：告诉客户端服务端已确认到哪里，从那里继续。
      throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_OFFSET", "上传偏移与服务端记录不一致", 409, current);
    }
    if (chunk.byteLength === 0 || current + chunk.byteLength > meta.size) {
      throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_INVALID", "分片超出声明的文件大小", 400, current);
    }
    await fs.promises.appendFile(fileOf(id), chunk);
    writeMeta({ ...meta, updatedAt: Date.now() });
    return view(meta);
  } finally {
    busy.delete(id);
  }
}

/**
 * 取出完整的暂存数据包供一次导入任务使用，任务结束前必须调用 release。
 * 同一份暂存同时只允许一个导入任务，避免多个任务各自持有一份整包。
 */
export async function claimNowenPackageUpload(
  userId: string,
  id: string,
): Promise<{ buffer: Buffer; release: () => void }> {
  const meta = owned(userId, id);
  if (busy.has(id)) {
    throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_BUSY", "这个数据包正在处理中，请稍后再试", 409, receivedBytes(id));
  }
  if (receivedBytes(id) !== meta.size) {
    throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_INCOMPLETE", "数据包还没有上传完整", 409, receivedBytes(id));
  }
  busy.add(id);
  try {
    const buffer = await fs.promises.readFile(fileOf(id));
    writeMeta({ ...meta, updatedAt: Date.now() });
    let released = false;
    return {
      buffer,
      release: () => {
        if (released) return;
        released = true;
        busy.delete(id);
      },
    };
  } catch (error) {
    busy.delete(id);
    throw error;
  }
}

export function deleteNowenPackageUpload(userId: string, id: string): void {
  owned(userId, id);
  if (busy.has(id)) {
    throw new NowenPackageUploadError("NOWEN_PACKAGE_UPLOAD_BUSY", "这个数据包正在处理中，请稍后再试", 409);
  }
  removeUpload(id);
}

/** 正式导入成功后由服务端调用：不再需要这份暂存。 */
export function discardNowenPackageUpload(id: string): void {
  if (UPLOAD_ID.test(id) && !busy.has(id)) removeUpload(id);
}
