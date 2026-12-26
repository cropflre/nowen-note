/**
 * 缩略图服务（v12）
 * ---------------------------------------------------------------------------
 * 背景：
 *   "文件管理 / 图床"网格视图一页 60+ 张图片，全部加载原图（手机截图常 3-5MB）
 *   会让浏览器一次解码上百兆，肉眼可感卡顿，且消耗 Wi-Fi 流量。
 *
 *   方案：在 /api/attachments/:id 上支持可选 `?w=<宽度>` 查询参数，按需生成
 *   webp 缩略图并落盘到 ATTACHMENTS_DIR/.thumbs/<id>_w<width>.webp。
 *   - 第一次请求生成（用 sharp，单张约 30~80ms）；
 *   - 之后命中磁盘缓存直接返回 buffer；
 *   - 原图文件被删除时，主流程 unlink 原图后顺手清理对应缩略图（best-effort）。
 *
 * 设计取舍：
 *   - 只接受**宽度**白名单（不允许任意尺寸），防止"用千万种尺寸打爆磁盘"的 DoS。
 *     当前白名单：240（卡片）/ 480（高分屏卡片）/ 960（DetailDrawer 中等预览）。
 *   - 输出格式统一 webp（兼容性 96%+，体积比 jpg 还小）。
 *   - 透明图（svg / png with alpha）也用 webp（webp 支持 alpha）。
 *   - SVG / GIF 特殊处理：
 *       * SVG：sharp 转 raster 体积反而大、容易丢字体，直接返回原图。
 *       * GIF：转静态首帧 webp（列表页用静态足够；播放动图请打开详情）。
 *   - sharp 不放在 ".thumbs/" 暴露目录里直接读，全部走 /api/attachments/:id 入口，
 *     避免目录穿越。
 *
 * 容错：
 *   - sharp 处理失败（图片损坏 / 不支持的格式 / OOM）→ 返回 null，
 *     调用方应当回退到原图。
 *   - 磁盘写失败也吞掉 → 下次请求会重试，不影响业务。
 */
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { BoundedTaskQueue, BoundedQueueOverflowError, type BoundedTaskQueueStats } from "../lib/boundedTaskQueue";
import { isHeifMime } from "../lib/heif-mime";
import { getOrCreateHeifPreview } from "./heif-preview";
// 使用动态 require，避免 sharp 安装失败时整个后端起不来——
// sharp 是 native 模块，少数平台/CI 没有预编译 binary 时会报错。
// 此处兜底：拿不到 sharp 时缩略图功能整体降级为"返回原图"。
let sharp: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  sharp = require("sharp");
  // 低配 NAS / 小内存容器：收敛 libvips 内部缓存与线程数，避免突发解码长期占用数百 MB 原生内存。
  const lowResourceHost = os.totalmem() <= 2 * 1024 * 1024 * 1024 || os.cpus().length <= 2;
  if (typeof sharp?.cache === "function") {
    sharp.cache({ memory: lowResourceHost ? 32 : 64, files: 10, items: 40 });
  }
  if (lowResourceHost && typeof sharp?.concurrency === "function") {
    sharp.concurrency(1);
  }
} catch (err) {
  console.warn(
    "[thumbnails] sharp 未安装或加载失败，缩略图功能将降级为返回原图。",
    err,
  );
}

function resolveThumbnailConcurrency(): number {
  const envRaw = Number(process.env.NOWEN_THUMBNAIL_CONCURRENCY || "");
  if (Number.isInteger(envRaw) && envRaw >= 1 && envRaw <= 8) return envRaw;
  const cpus = os.cpus().length || 1;
  const lowMemory = os.totalmem() <= 2 * 1024 * 1024 * 1024;
  if (lowMemory || cpus <= 2) return 1;
  return Math.min(2, Math.max(1, Math.floor(cpus / 2)));
}

// 排队的请求只占一个位置，轮到它才读原图。上限放得很宽：排不上就只能把整张原图发出去，
// 比等一会儿更费内存和流量，而一页图片多、几个人同时看时几十个请求很常见。
const thumbnailQueue = new BoundedTaskQueue({
  concurrency: resolveThumbnailConcurrency(),
  maxQueued: 1000,
});
const inflightThumbnails = new Map<string, Promise<ThumbnailResult | null>>();

export function getThumbnailQueueStats(): BoundedTaskQueueStats & { inflightKeys: number } {
  return {
    ...thumbnailQueue.getStats(),
    inflightKeys: inflightThumbnails.size,
  };
}

/** 允许的缩略图宽度白名单。任何不在此列表的 ?w= 都按"不缩略"处理。 */
const ALLOWED_WIDTHS = new Set<number>([240, 480, 960]);

/** 视为可处理图片的 MIME。注意 svg/gif 单独走分支。 */
const RASTER_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/bmp",
]);

const SKIP_MIMES = new Set([
  // SVG 转 raster 收益小（矢量本来就小），且 sharp 可能丢字体
  "image/svg+xml",
  // ico 用 raster 缩没意义，且 sharp 默认不支持 ico
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);

/** 缩略图缓存子目录名（在 ATTACHMENTS_DIR 下） */
const THUMBS_SUBDIR = ".thumbs";

/**
 * 解析 url query 中的 width 参数。
 * - 不传 / 空 / 不在白名单 → 返回 null（调用方应返回原图）
 * - 合法 → 返回 number
 */
export function parseThumbnailWidth(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (!ALLOWED_WIDTHS.has(n)) return null;
  return n;
}

/** 缩略图缓存文件的绝对路径（不保证存在）。 */
function getThumbCachePath(attachmentsDir: string, id: string, width: number): string {
  return path.join(attachmentsDir, THUMBS_SUBDIR, `${id}_w${width}.webp`);
}

/**
 * 判定一个 MIME 是否能走缩略图分支。
 * - true：raster 图片，可生成 webp 缩略图
 * - false：调用方应当直接返回原图（svg / 非图片 / 已禁用）
 */
export function isThumbnailable(mime: string | null | undefined): boolean {
  if (!sharp) return false;
  const m = (mime || "").toLowerCase();
  if (SKIP_MIMES.has(m)) return false;
  if (m === "image/gif") return true; // gif 也允许，但只取首帧
  if (isHeifMime(m)) return true;
  return RASTER_MIMES.has(m);
}

/** 原图：本机文件的路径、已经读进来的内容，或者轮到它生成时再去读的办法。读不到就返回 null。 */
type ThumbnailSource = string | Buffer | (() => Promise<Buffer | null>);

interface ThumbnailResult {
  /** 缩略图字节内容 */
  buffer: Buffer;
  /** 输出 MIME（始终是 "image/webp"） */
  mimeType: string;
  /** 是否本次新生成（false = 命中磁盘缓存）；仅日志用 */
  fromCache: boolean;
}

/**
 * 获取（或生成）指定附件的缩略图。
 *
 * @param attachmentsDir ATTACHMENTS_DIR 绝对路径
 * @param attachmentId   附件 id
 * @param sourcePath     原图绝对路径（已由调用方 stat 过存在）
 * @param sourceMime     原图 MIME
 * @param width          目标宽度（已通过 parseThumbnailWidth 校验在白名单内）
 *
 * @returns 成功返回 { buffer, mimeType: "image/webp", fromCache }；
 *          sharp 不可用 / 处理失败 / MIME 不支持 → 返回 null（调用方回退原图）。
 */
async function getOrCreateThumbnailFromInputAsync(
  attachmentsDir: string,
  attachmentId: string,
  source: ThumbnailSource,
  sourceMime: string,
  width: number,
): Promise<ThumbnailResult | null> {
  if (!sharp) return null;
  if (!isThumbnailable(sourceMime)) return null;

  const cachePath = getThumbCachePath(attachmentsDir, attachmentId, width);

  // 命中磁盘缓存（异步读取，不阻塞事件循环）
  try {
    const buffer = await fs.promises.readFile(cachePath);
    if (buffer.length > 0) {
      return { buffer, mimeType: "image/webp", fromCache: true };
    }
  } catch {
    /* 缓存不存在或读失败：走生成链路 */
  }

  // 同一个 (attachmentsDir, attachmentId, width) 的并发请求合并为一次生成，避免重复解码。
  const existing = inflightThumbnails.get(cachePath);
  if (existing) return existing;

  const taskPromise = thumbnailQueue.run(async (): Promise<ThumbnailResult | null> => {
    // 排队期间可能已被上一个同键请求生成并落盘，再检查一次缓存。
    try {
      const cached = await fs.promises.readFile(cachePath);
      if (cached.length > 0) {
        return { buffer: cached, mimeType: "image/webp", fromCache: true };
      }
    } catch {
      /* cache miss */
    }

    const input = typeof source === "function" ? await source() : source;
    if (!input) return null;
    await fs.promises.mkdir(path.join(attachmentsDir, THUMBS_SUBDIR), { recursive: true });
    let effectiveInput = input;
    if (isHeifMime(sourceMime)) {
      effectiveInput = await getOrCreateHeifPreview(attachmentsDir, attachmentId, async () =>
        typeof input === "string" ? fs.promises.readFile(input) : input,
      );
    }
    const buffer: Buffer = await sharp(effectiveInput, {
      animated: false, // GIF 只取首帧（列表页用静态首帧足矣）
      limitInputPixels: 268_402_689, // sharp 默认值，显式声明：防 50000×50000 撑爆内存
    })
      .rotate() // 自动按 EXIF Orientation 摆正
      .resize({
        width,
        // 按宽度缩放，高度自适应；不裁剪、不放大
        withoutEnlargement: true,
        fit: "inside",
      })
      .webp({
        quality: 78, // 视觉无损边界，体积友好
        effort: 4,   // 0-6，4 是速度/体积的甜点
      })
      .toBuffer();

    // 原子落盘缓存（临时文件 + rename，避免并发读取到半截 webp；写失败不影响本次响应）
    try {
      const tmpPath = `${cachePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      await fs.promises.writeFile(tmpPath, buffer);
      await fs.promises.rename(tmpPath, cachePath);
    } catch (err) {
      console.warn(`[thumbnails] 写缓存失败 ${cachePath}:`, err);
    }
    return { buffer, mimeType: "image/webp", fromCache: false };
  }).catch((err) => {
    if (err instanceof BoundedQueueOverflowError) {
      console.warn(`[thumbnails] 队列已满，降级返回原图 attachment=${attachmentId} w=${width}`);
      return null;
    }
    console.warn(
      `[thumbnails] 生成缩略图失败 attachment=${attachmentId} w=${width}:`,
      err,
    );
    return null;
  }).finally(() => {
    if (inflightThumbnails.get(cachePath) === taskPromise) {
      inflightThumbnails.delete(cachePath);
    }
  });

  inflightThumbnails.set(cachePath, taskPromise);
  return taskPromise;
}

export async function getOrCreateThumbnailAsync(
  attachmentsDir: string,
  attachmentId: string,
  sourcePath: string,
  sourceMime: string,
  width: number,
): Promise<ThumbnailResult | null> {
  return getOrCreateThumbnailFromInputAsync(attachmentsDir, attachmentId, sourcePath, sourceMime, width);
}

export async function getOrCreateThumbnailFromBufferAsync(
  attachmentsDir: string,
  attachmentId: string,
  source: Exclude<ThumbnailSource, string>,
  sourceMime: string,
  width: number,
): Promise<ThumbnailResult | null> {
  return getOrCreateThumbnailFromInputAsync(attachmentsDir, attachmentId, source, sourceMime, width);
}

/**
 * 删除某个附件对应的所有缩略图缓存（best-effort）。
 * 调用时机：附件原图被 unlink 时（在 attachments DELETE / 孤儿 GC 中）。
 * 不影响主流程：任何失败都吞掉。
 */
export function deleteThumbnailsFor(attachmentsDir: string, attachmentId: string): void {
  const dir = path.join(attachmentsDir, THUMBS_SUBDIR);
  if (!fs.existsSync(dir)) return;
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return;
  }
  const prefix = `${attachmentId}_w`;
  for (const f of files) {
    if (!f.startsWith(prefix) && f !== `${attachmentId}_preview.webp` && !f.startsWith(`${attachmentId}_motion_`)) continue;
    try {
      fs.unlinkSync(path.join(dir, f));
    } catch {
      /* ignore */
    }
  }
}

/** 暴露给路由层：当前是否启用缩略图能力（sharp 是否可用）。 */
export function isThumbnailEnabled(): boolean {
  return !!sharp;
}
