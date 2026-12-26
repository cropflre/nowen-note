import i18n from "i18next";
import { getOfflineQueueStorageKey } from "./offlineScope";
import { withConversionRequestLease } from "./encryptedNotes/conversionBarrier";
import { withEncryptedBlocksSupport } from "./encryptedNotes/blockDocument";
export * from "./api.impl";

import { api as baseApi, getBaseUrl, getCurrentWorkspace, getServerUrl } from "./api.impl";
import { invalidateNotebooks } from "./notebookInvalidation";
import {
  getPersistentAttachmentUrl,
  registerAttachmentAccessUrls,
} from "./noteAttachmentAccessBridge";
import {
  reportTransientNoteImageSource,
  stabilizeNoteMutationPayload,
} from "./noteContentPersistence";
import { getProgressiveSearchExtraDelayMs } from "./searchRequestPolicy";
import { installTaskOfflineApi } from "./taskOfflineApi";
import { emitTaskReminderScheduleChanged } from "./taskNotificationSchedule";
import { toast } from "./toast";
import {
  ATTACHMENT_UPLOAD_MIN_TIMEOUT_MS,
  fetchJsonWithUploadDeadline,
  isElectronFullLocalRuntime,
  UploadRequestError,
} from "./uploadRequest";
import { getEffectiveTimezoneOffsetMinutes } from "./dateTime";
import type { Note, SearchResult, Task } from "@/types";
import { fetchWithAuthRefresh, getAccessToken, isSameAuthSession } from "./authSession";
import { newLocalId } from "./localRepository";

export interface SpeechSettings { apiUrl: string; model: string; language: string | null; apiKeySet: boolean; configured: boolean }
async function voiceRequest<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const response = await fetchWithAuthRefresh(`${getBaseUrl()}/voice${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(getAccessToken() ? { Authorization: `Bearer ${getAccessToken()}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, getBaseUrl());
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result as T;
}
export const voiceApi = {
  settings: () => voiceRequest<SpeechSettings>("/settings"),
  saveSettings: (settings: { apiUrl: string; model: string; language: string | null; apiKey?: string }) => voiceRequest<SpeechSettings>("/settings", settings, "PUT"),
  test: () => voiceRequest<{ success: boolean }>("/test", {}),
  transcribe: (attachmentId: string, language?: string) => voiceRequest<{ text: string; language: string | null; model: string }>("/transcriptions", { attachmentId, language }),
};

export type TaskActivityEvent = {
  id: string;
  taskId: string | null;
  taskTitle: string;
  eventType: "created" | "completed";
  userId: string;
  workspaceId: string | null;
  projectId: string | null;
  occurredAt: string;
  createdAt: string;
};

type TaskActivityQuery = {
  from?: string;
  to?: string;
  limit?: number;
};

export type SearchRequestOptions = {
  signal?: AbortSignal;
  /** Internal escape hatch for explicit callers that already debounce short terms. */
  skipProgressiveDelay?: boolean;
};

export type SearchPageOptions = SearchRequestOptions & {
  /** 列表接口的目录、收藏和标签参数，由服务器或本机库在分页之前筛选。 */
  filter?: Record<string, string>;
  /** 置顶的笔记排在最前，免得翻到后面几页时才跳上来。手机本机库不支持。 */
  pinnedFirst?: boolean;
  /** 上一页返回的 nextCursor。 */
  cursor?: string;
};

export type SearchPage = {
  items: SearchResult[];
  /** 为空表示没有更多。 */
  nextCursor: string | null;
  /** 旧服务器不认识这些条件，只会一次返回前 100 条没筛过的结果，要由调用方自己核对。 */
  filtered: boolean;
};

const SEARCH_PAGE_SIZE = "150";

type EnhancedApi = Omit<typeof baseApi, "search"> & {
  search: (q: string, options?: SearchRequestOptions) => Promise<SearchResult[]>;
  searchPage: (q: string, options?: SearchPageOptions) => Promise<SearchPage>;
  getTaskActivityEvents: (params?: TaskActivityQuery) => Promise<TaskActivityEvent[]>;
  restoreTaskCompletedAt: (taskId: string, completedAt: string) => Promise<Task>;
  /**
   * Conflict resolution writes must be confirmed by the server immediately. Unlike the normal
   * note mutation methods, these calls never turn a network failure into an optimistic offline
   * queue item, because doing so would make the UI claim that a conflict was resolved too early.
   */
  createNoteConfirmed: (data: Partial<Note>) => Promise<Note>;
  updateNoteConfirmed: (id: string, data: Partial<Note>) => Promise<Note>;
  getNoteConfirmed: (id: string) => Promise<Note>;
};

async function authenticatedJson<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAccessToken();
  const response = await fetchWithAuthRefresh(`${getBaseUrl()}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/vnd.nowen.internal-note+json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers || {}),
    },
  }, getBaseUrl());
  const text = await response.text();
  let payload: any = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const error = new Error(
      typeof payload?.error === "string" ? payload.error : `HTTP ${response.status}`,
    ) as Error & { code?: string; status?: number; currentVersion?: number };
    error.code = payload?.code;
    error.status = response.status;
    if (typeof payload?.currentVersion === "number") error.currentVersion = payload.currentVersion;
    throw error;
  }
  return payload as T;
}

function generateConfirmedNoteId(): string {
  const randomUUID = typeof crypto !== "undefined" ? (crypto as any).randomUUID : undefined;
  if (typeof randomUUID === "function") return randomUUID.call(crypto);
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}-4${Math.random().toString(16).slice(2, 5)}-${Math.random().toString(16).slice(2, 6)}-${Math.random().toString(16).slice(2, 14)}`;
}

async function confirmedNoteJson<T>(path: string, init: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 30_000);
  try {
    return await authenticatedJson<T>(path, { ...init, signal: controller.signal });
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") {
      throw Object.assign(new Error("服务器确认超时，请检查网络后重试。"), { code: "NOTE_CONFIRMATION_TIMEOUT" });
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function isExplicitlyOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function isDesktopFullLocalUploadRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return isElectronFullLocalRuntime(
    getServerUrl(),
    Boolean((window as any).nowenDesktop?.isDesktop),
  );
}

function offlineUploadError(message: string): UploadRequestError {
  return new UploadRequestError(message, {
    code: "OFFLINE",
    retryable: true,
  });
}

const api = baseApi as EnhancedApi;
// 下面会换掉 api.search，它和 baseApi 是同一个对象，先留住原来的方法，否则失败后会一直调用自己。
const requestSearch = baseApi.search;
/** 命令面板和笔记列表各用一个：新的搜索只取消同一处还没返回的上一次。 */
class SearchChannel {
  sequence = 0;
  controller: AbortController | null = null;
  delayTimer: ReturnType<typeof setTimeout> | null = null;
  rejectDelayed: ((reason: unknown) => void) | null = null;
}
let lastReminderFailureToastAt = 0;

function createSearchAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("Search superseded", "AbortError");
  }
  const error = new Error("Search superseded");
  error.name = "AbortError";
  return error;
}

function cancelActiveSearch(channel: SearchChannel): void {
  channel.controller?.abort();
  channel.controller = null;
  if (channel.delayTimer !== null) {
    clearTimeout(channel.delayTimer);
    channel.delayTimer = null;
  }
  const reject = channel.rejectDelayed;
  channel.rejectDelayed = null;
  reject?.(createSearchAbortError());
}

function executeSearch<T>(
  channel: SearchChannel,
  normalized: string,
  sequence: number,
  options: SearchPageOptions,
): Promise<T> {
  const controller = new AbortController();
  channel.controller = controller;
  const abortFromCaller = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener("abort", abortFromCaller, { once: true });
  }

  const filter = options.filter ?? {};
  const params = new URLSearchParams({ q: normalized });
  const workspace = getCurrentWorkspace();
  if (workspace && workspace !== "personal") params.set("workspaceId", workspace);
  for (const [name, value] of Object.entries(filter)) params.set(name, value);

  return authenticatedJson<T>(`/search?${params.toString()}`, {
    signal: controller.signal,
  }).catch((error) => {
    if ((error as { name?: string })?.name === "AbortError") throw error;
    return requestSearch<T>(normalized, filter);
  }).finally(() => {
    options.signal?.removeEventListener("abort", abortFromCaller);
    if (sequence === channel.sequence && channel.controller === controller) {
      channel.controller = null;
    }
  });
}

function latestSearch<T>(channel: SearchChannel, normalized: string, options: SearchPageOptions, empty: T): Promise<T> {
  const sequence = ++channel.sequence;
  cancelActiveSearch(channel);
  if (!normalized) return Promise.resolve(empty);

  const extraDelay = options.skipProgressiveDelay
    ? 0
    : getProgressiveSearchExtraDelayMs(normalized);
  if (extraDelay === 0) return executeSearch<T>(channel, normalized, sequence, options);

  return new Promise<T>((resolve, reject) => {
    const abortDelayed = () => {
      if (sequence !== channel.sequence) return;
      if (channel.delayTimer !== null) {
        clearTimeout(channel.delayTimer);
        channel.delayTimer = null;
      }
      channel.rejectDelayed = null;
      reject(createSearchAbortError());
    };

    if (options.signal?.aborted) {
      reject(createSearchAbortError());
      return;
    }
    options.signal?.addEventListener("abort", abortDelayed, { once: true });

    channel.rejectDelayed = (reason) => {
      options.signal?.removeEventListener("abort", abortDelayed);
      reject(reason);
    };
    channel.delayTimer = setTimeout(() => {
      channel.delayTimer = null;
      channel.rejectDelayed = null;
      options.signal?.removeEventListener("abort", abortDelayed);
      if (sequence !== channel.sequence) {
        reject(createSearchAbortError());
        return;
      }
      void executeSearch<T>(channel, normalized, sequence, options).then(resolve, reject);
    }, extraDelay);
  });
}

const topSearch = new SearchChannel();
const listSearch = new SearchChannel();

/** 最靠前的 100 条，给命令面板这类只看开头的地方用。 */
api.search = (q, options = {}) => latestSearch<SearchResult[]>(topSearch, q.trim(), options, []);

api.searchPage = async (q, options = {}) => {
  const page = await latestSearch<SearchResult[] | Omit<SearchPage, "filtered">>(listSearch, q.trim(), {
    ...options,
    // 翻页不是在打字，不用等。
    skipProgressiveDelay: options.skipProgressiveDelay || Boolean(options.cursor),
    filter: {
      ...options.filter, listPageSize: SEARCH_PAGE_SIZE,
      ...(options.pinnedFirst ? { pinnedFirst: "1" } : {}), ...(options.cursor ? { pageAfter: options.cursor } : {}),
    },
  }, { items: [], nextCursor: null });
  return Array.isArray(page) ? { items: page, nextCursor: null, filtered: false } : { ...page, filtered: true };
};

/**
 * 传过的文件用的编号。同一个文件再传时先按编号问服务器收到没有，没收到才用原编号重传，不会多出一份附件。
 * 上传成功后也留着：内容没来得及放进正文时，重试直接拿到已经传好的那份。
 */
const sentUploads = new WeakMap<File, { target: string; uploadId: string }>();

api.attachments.upload = (async (noteId: string, file: File, options: { signal?: AbortSignal } = {}) => {
  if (isExplicitlyOffline() && !isDesktopFullLocalUploadRuntime()) {
    throw offlineUploadError("当前处于离线状态，图片尚未上传；请恢复网络后重试");
  }
  const { signal } = options;
  const token = localStorage.getItem("nowen-token");
  const apiBaseUrl = getBaseUrl();
  const fullUrl = `${apiBaseUrl}/attachments`;
  const target = `${getOfflineQueueStorageKey()}\n${fullUrl}\n${noteId}`;
  type UploadResult = Awaited<ReturnType<typeof baseApi.attachments.upload>>;
  const validResult = (value: UploadResult | null | undefined): value is UploadResult =>
    !!value && typeof value.id === "string" && !!value.id && typeof value.url === "string" && !!value.url;
  // 上传途中换了账号或服务器，后面的请求就不能再发了；令牌续期不算换账号。
  const sameSession = () => {
    const current = localStorage.getItem("nowen-token");
    return getBaseUrl() === apiBaseUrl && (current === token || (!!token && !!current && isSameAuthSession(token, current)));
  };
  const headers = () => {
    const current = localStorage.getItem("nowen-token");
    return current ? { Authorization: `Bearer ${current}` } : undefined;
  };
  const send = (url: string, init: RequestInit, transport: typeof globalThis.fetch) =>
    fetchWithAuthRefresh(url, init, apiBaseUrl, transport);
  // 服务器回的是实际收到的字节数，对不上说明存坏了，不能再用。
  const complete = (saved: UploadResult) => !(saved.size > 0) || !file.size || saved.size === file.size;
  /** 按编号取回已经存好的上传；没有、不完整、问不到或中途换了账号都返回 null。 */
  const findSaved = async (uploadId: string): Promise<UploadResult | null> => {
    if (!sameSession()) return null;
    try {
      const saved = await fetchJsonWithUploadDeadline<UploadResult>(
        `${fullUrl}/upload-result/${uploadId}?noteId=${encodeURIComponent(noteId)}`,
        { method: "GET", headers: headers(), signal },
        { timeoutMs: 5_000, timeoutMessage: "查询附件上传结果超时", httpErrorMessage: "查询附件上传结果失败", send },
      );
      return validResult(saved) && saved.id === uploadId && complete(saved) && sameSession() ? saved : null;
    } catch {
      // Old servers do not expose recovery. The caller keeps the original actionable error.
      return null;
    }
  };
  const post = async (uploadId: string): Promise<UploadResult> => {
    const form = new FormData();
    form.append("file", file);
    form.append("noteId", noteId);
    form.append("uploadId", uploadId);
    sentUploads.set(file, { target, uploadId });
    try {
      const uploaded = await fetchJsonWithUploadDeadline<UploadResult>(
        fullUrl,
        { method: "POST", headers: headers(), body: form, signal },
        {
          timeoutMs: ATTACHMENT_UPLOAD_MIN_TIMEOUT_MS,
          timeoutMessage: "附件上传超时，请检查本地服务或网络后重试",
          httpErrorMessage: "附件上传失败",
          send,
        },
      );
      if (!validResult(uploaded)) throw new UploadRequestError("附件上传响应无效", { code: "NETWORK_ERROR" });
      return uploaded;
    } catch (error) {
      const uncertainResult = error instanceof UploadRequestError
        && (error.code === "NETWORK_ERROR" || error.code === "UPLOAD_TIMEOUT" || (error.status !== undefined && error.status >= 500));
      if (!uncertainResult) throw error;
      // The server may already have saved the file. Recover that operation by ID,
      // never blindly POST it again and create a second unreferenced attachment.
      const saved = await findSaved(uploadId);
      if (!saved) throw error;
      return saved;
    }
  };

  const sent = sentUploads.get(file);
  const earlier = sent?.target === target ? sent.uploadId : null;
  let payload = earlier ? await findSaved(earlier) : null;
  if (!payload) {
    const uploadId = earlier ?? newLocalId();
    try {
      payload = await post(uploadId);
    } catch (error) {
      if (!earlier || !(error instanceof UploadRequestError) || error.serverCode !== "UPLOAD_ID_CONFLICT") throw error;
      // 编号已经用掉：上一次刚好存完就取回来；那份附件已经不能用了（例如被移到回收站）就换个编号重传。
      payload = await findSaved(earlier) ?? await post(newLocalId());
    }
  }
  registerAttachmentAccessUrls(payload.accessUrls, fullUrl);
  const stableUrl = getPersistentAttachmentUrl(payload.url)
    || getPersistentAttachmentUrl(`/api/attachments/${payload.id}`);
  return stableUrl ? { ...payload, url: stableUrl } : payload;
}) as typeof baseApi.attachments.upload;

const nativeMoveNotebook = baseApi.moveNotebook.bind(baseApi);
const nativeReorderNotebooks = baseApi.reorderNotebooks.bind(baseApi);
const nativeUpdateNotebook = baseApi.updateNotebook.bind(baseApi);

api.moveNotebook = (async (...args: Parameters<typeof baseApi.moveNotebook>) => {
  const moved = await nativeMoveNotebook(...args);
  invalidateNotebooks("move");
  return moved;
}) as typeof baseApi.moveNotebook;

api.reorderNotebooks = (async (...args: Parameters<typeof baseApi.reorderNotebooks>) => {
  const reordered = await nativeReorderNotebooks(...args);
  invalidateNotebooks("reorder");
  return reordered;
}) as typeof baseApi.reorderNotebooks;

api.updateNotebook = (async (...args: Parameters<typeof baseApi.updateNotebook>) => {
  const updated = await nativeUpdateNotebook(...args);
  const patch = args[1] as Record<string, unknown> | undefined;
  if (patch && Object.prototype.hasOwnProperty.call(patch, "parentId")) {
    invalidateNotebooks("move");
  }
  return updated;
}) as typeof baseApi.updateNotebook;

api.getTaskActivityEvents = (params: TaskActivityQuery = {}) => {
  const search = new URLSearchParams();
  const workspace = getCurrentWorkspace();
  if (workspace && workspace !== "personal") search.set("workspaceId", workspace);
  if (params.from) search.set("from", params.from);
  if (params.to) search.set("to", params.to);
  if (params.limit) search.set("limit", String(params.limit));
  const query = search.toString();
  return authenticatedJson<TaskActivityEvent[]>(`/tasks/stats/activity-events${query ? `?${query}` : ""}`);
};

api.restoreTaskCompletedAt = (taskId: string, completedAt: string) =>
  authenticatedJson<Task>(`/tasks/${encodeURIComponent(taskId)}/completed-at`, {
    method: "PATCH",
    body: JSON.stringify({ completedAt }),
  });

api.getNoteConfirmed = (id: string) => confirmedNoteJson<Note>(`/notes/${encodeURIComponent(id)}`, { cache: "no-store" });

api.createNoteConfirmed = async (data: Partial<Note>) => {
  const cacheScope = getOfflineQueueStorageKey();
  let payload: Partial<Note> & { id: string };
  try {
    payload = withEncryptedBlocksSupport(stabilizeNoteMutationPayload({
      ...data,
      id: data.id || generateConfirmedNoteId(),
    }));
  } catch (error) {
    reportTransientNoteImageSource(error, { operation: "createNoteConfirmed" });
    throw error;
  }
  const created = await withConversionRequestLease(payload.id, payload, () => confirmedNoteJson<Note>("/notes", {
    method: "POST",
    body: JSON.stringify(payload),
  }));
  void import("@/lib/syncEngine").then((module) => module.cacheNoteContent(created, cacheScope)).catch(() => {});
  return created;
};

api.updateNoteConfirmed = async (id: string, data: Partial<Note>) => {
  const cacheScope = getOfflineQueueStorageKey();
  let payload: Partial<Note>;
  try {
    payload = withEncryptedBlocksSupport(stabilizeNoteMutationPayload(data));
  } catch (error) {
    reportTransientNoteImageSource(error, { operation: "updateNoteConfirmed", noteId: id });
    throw error;
  }
  const updated = await withConversionRequestLease(id, payload, () => confirmedNoteJson<Note>(`/notes/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  }));
  void import("@/lib/syncEngine").then((module) => module.cacheNoteContent(updated, cacheScope)).catch(() => {});
  return updated;
};

const nativeCreateTask = baseApi.createTask.bind(baseApi);
api.createTask = (async (data: Partial<Task>) => {
  const created = await nativeCreateTask(data);
  if (!created.isCompleted || !data.completedAt) return created;
  const parsed = new Date(data.completedAt);
  if (Number.isNaN(parsed.getTime())) return created;
  try {
    return await api.restoreTaskCompletedAt(created.id, parsed.toISOString());
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status === 404 || status === 405 || status === 501) {
      console.warn("[task-import] old backend cannot restore completedAt; keeping imported task", error);
      return created;
    }
    throw error;
  }
}) as typeof baseApi.createTask;

const nativeGetHabitCheckinLog = baseApi.getHabitCheckinLog.bind(baseApi);
api.getHabitCheckinLog = ((params?: {
  from?: string;
  to?: string;
  includeArchived?: boolean;
}) => {
  const year = new Date().getFullYear();
  return nativeGetHabitCheckinLog({
    ...params,
    from: params?.from || `${year}-01-01`,
    to: params?.to || `${year}-12-31`,
  });
}) as typeof baseApi.getHabitCheckinLog;

installTaskOfflineApi(api, {
  getServerUrl,
  getWorkspaceId: getCurrentWorkspace,
});

api.createTaskReminder = (async (taskId: string, offsetMinutes: number) => {
  let lastError: unknown;
  const timezoneOffsetMinutes = getEffectiveTimezoneOffsetMinutes();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const reminder = await authenticatedJson<Awaited<ReturnType<typeof baseApi.createTaskReminder>>>(
        `/task-reminders/${encodeURIComponent(taskId)}`,
        {
          method: "POST",
          body: JSON.stringify({ offsetMinutes, timezoneOffsetMinutes }),
        },
      );
      emitTaskReminderScheduleChanged();
      return reminder;
    } catch (error) {
      lastError = error;
      const status = (error as { status?: number })?.status;
      const retryable = status === undefined || status >= 500;
      if (attempt === 0 && retryable) {
        await new Promise((resolve) => setTimeout(resolve, 120));
        continue;
      }
      break;
    }
  }

  const now = Date.now();
  if (now - lastReminderFailureToastAt > 2_000) {
    lastReminderFailureToastAt = now;
    toast.error(i18n.t("tasks.reminderCreateFailed"));
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error("Task reminder creation failed");
}) as typeof baseApi.createTaskReminder;

export { api };
