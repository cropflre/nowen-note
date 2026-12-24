/**
 * Transport used by the offline queue. It intentionally bypasses the normal API
 * wrapper so a failed replay cannot enqueue itself again, but shares its login
 * renewal: 断网一段时间后访问令牌通常已经过期，恢复时要先续期再送。
 */
import { fetch, getBaseUrl } from "@/lib/api/connection";
import { folderUnlockRequestHeaders } from "@/lib/knowledgeTreePassword";
import type { OfflineQueueReply } from "@/lib/offlineQueue";
import {
  reportTransientNoteImageSource,
  stabilizeNoteMutationPayload,
} from "@/lib/noteContentPersistence";

/** 服务器一直没有回音时放弃的时间；大正文按很慢的上行网速（约 32 KB/s）另外留够。 */
const REPLAY_TIMEOUT_MS = 60_000;
const SLOWEST_BYTES_PER_MS = 32;

function getToken(): string | null {
  return localStorage.getItem("nowen-token");
}

/** Retry-After 可以是秒数，也可以是一个时间。 */
function readRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const wait = Number.isFinite(seconds) ? seconds * 1000 : new Date(value).getTime() - Date.now();
  return wait > 0 ? wait : undefined;
}

export async function offlineQueueFetch(
  url: string,
  method: string,
  body: Record<string, unknown> | null,
): Promise<OfflineQueueReply> {
  const token = getToken();
  const fullUrl = `${getBaseUrl()}${url}`;
  let stableBody = body;
  if (body) {
    try {
      stableBody = stabilizeNoteMutationPayload(body);
    } catch (error) {
      reportTransientNoteImageSource(error, { operation: "replayOfflineQueue", url });
      return {
        ok: false,
        status: 400,
        data: { code: "TRANSIENT_IMAGE_SOURCE", error: "离线队列包含无法恢复的临时图片地址" },
      };
    }
  }

  const payload = stableBody ? JSON.stringify(stableBody) : undefined;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    // 一个汉字占 3 个字节，按最多的算。
    REPLAY_TIMEOUT_MS + ((payload?.length ?? 0) * 3) / SLOWEST_BYTES_PER_MS,
  );
  try {
    const response = await fetch(fullUrl, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...folderUnlockRequestHeaders(),
      },
      body: payload,
      signal: controller.signal,
    });
    // 中断读取不算“没有内容”，要按没送到处理。
    const text = await response.text();
    let data: OfflineQueueReply["data"];
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
    return {
      ok: response.ok,
      status: response.status,
      data,
      retryAfterMs: readRetryAfter(response.headers.get("Retry-After")),
    };
  } finally {
    clearTimeout(timer);
  }
}
