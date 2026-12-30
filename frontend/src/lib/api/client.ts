import { notifyOtherDesktopTaskWindows } from "../desktopTaskEvents";
import { withConversionRequestLease } from "../encryptedNotes/conversionBarrier";
import { ConversionCleanupError } from "../encryptedNotes/conversionCoordination";
import { safeDiagnosticRequestTarget, createHttpRequestError } from "../httpError";
import { getClientRuntimeHeader } from "../clientErrorLog";
import { clearMobileTaskWidgetOnLogout } from "../mobileTaskWidgetEvents";
import { shouldRetainNativeOfflineSession, MOBILE_SYNC_AUTH_REQUIRED_EVENT } from "../nativeOfflineSession";
import { newOfflineNote } from "../offlineCreatedNote";
import { getOfflineQueueStorageKey } from "../offlineScope";
import { sameTurnRead } from "../sameTurnRead";
import { getAccessToken, getRefreshToken, clearAuthTokens, isSameAuthSession, fetchWithAuthRefresh } from "@/lib/authSession";
import { folderUnlockRequestHeaders } from "@/lib/knowledgeTreePassword";
import {
  isAndroidNativeRuntime,
  requestMobileAccountLogin,
  isMobileLocalMode,
} from "@/lib/mobileLocalMode";
import { MobileLocalModeRemoteRequestError } from "@/lib/mobileLocalModeError";
import {
  discardNoteQueueItems,
  extractNoteId as _extractNoteId,
  shouldEnqueue as _shouldEnqueue,
  inferMutationType as _inferMutationType,
  generateLocalNoteId,
  isWaitingForCreate as _isWaitingForCreate,
  enqueue as _enqueue,
} from "@/lib/offlineQueue";
import {
  fetch,
  getBaseUrl,
  getCurrentWorkspace,
  isNativeCapacitor,
  shouldTryNativeHttpFallback,
  nativeHttpFetch,
} from "./connection";
import type { YjsSubdocumentManifest } from "./notes";
import { reloadApp } from "@/lib/nativeRuntimeReload";

/**
 * 安全解析响应体为 JSON。
 *
 * 直接 `res.json()` 在服务端返回 HTML（常见于：dev server SPA fallback、
 * Capacitor WebView 内嵌静态服务、反代把 /api 也 fallback 到 index.html）
 * 时会抛出非常不友好的 `Unexpected token '<'`，让人看不到是哪条请求出了问题。
 *
 * 这里统一读 text → 再判断 content-type / 体内容首字符。解析失败只输出
 * 脱敏请求目标、status、content-type，绝不复制响应体或带签名参数的 URL。
 */
async function safeJson<T>(res: Response, fullUrl: string): Promise<T> {
  const ct = res.headers.get("content-type") || "";
  const text = await res.text();
  // 优先按 content-type 判断；但部分后端会返回 text/plain 的 JSON，所以
  // content-type 不像 json 时也尝试 parse，parse 失败再报错。
  const looksJson = /json/i.test(ct) || /^\s*[[{]/.test(text);
  // Never echo a response body or signed URL into logs/diagnostic bundles.
  const safeTarget = safeDiagnosticRequestTarget(fullUrl);
  const safeContentType = ct.slice(0, 80);
  if (!looksJson) {
    throw new Error(
      `Expected JSON from ${safeTarget} but got ${safeContentType || "unknown"} (status=${res.status})`,
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      `Invalid JSON from ${safeTarget} (status=${res.status}, ct=${safeContentType || "unknown"})`,
    );
  }
}

function reconcileAcknowledgedDeletion(
  url: string,
  method: string,
  requestBody: BodyInit | null | undefined,
  responseData: unknown,
): void {
  const data = responseData as { success?: unknown; noteIds?: unknown; trashedNoteIds?: unknown } | null;

  if (method === "PUT" && /^\/notes\/[^/]+$/.test(url) && typeof requestBody === "string") {
    try {
      const body = JSON.parse(requestBody) as { isTrashed?: unknown };
      if (body.isTrashed === 1) discardNoteQueueItems([_extractNoteId(url)]);
    } catch {
      /* 非 JSON 请求体与笔记删除协调无关 */
    }
    return;
  }

  if (/^\/trash(?:\/batch)?(?:\?|$)/.test(url) && Array.isArray(data?.noteIds)) {
    discardNoteQueueItems(data.noteIds.filter((id): id is string => typeof id === "string"));
    return;
  }

  if (method !== "DELETE") return;

  if (/^\/notes\/[^/]+(?:\/permanent)?$/.test(url) && data?.success === true) {
    discardNoteQueueItems([_extractNoteId(url)]);
    return;
  }

  if (/^\/notes\/trash\/empty(?:\?|$)/.test(url) && Array.isArray(data?.noteIds)) {
    discardNoteQueueItems(data.noteIds.filter((id): id is string => typeof id === "string"));
    return;
  }

  if (/^\/notebooks\/[^/]+$/.test(url) && Array.isArray(data?.trashedNoteIds)) {
    discardNoteQueueItems(data.trashedNoteIds.filter((id): id is string => typeof id === "string"));
  }
}

export function getToken(): string | null {
  return getAccessToken();
}

/**
 * L10: 退出登录的统一入口。
 *
 * 设计要点：
 *   - 移除本 tab 的 token，同时通过 `nowen-logout-broadcast` 触发 storage 事件，
 *     让其他 tab 的 AuthGate 也一起退出；
 *   - broadcast 的 value 仅用来触发 storage 事件（不能连续写相同值，否则浏览器会
 *     合并掉不派发事件），因此写 Date.now()；
 *   - 只清 token，不动主题、服务器地址、草稿等用户偏好；
 *   - 调用方可选地传 reason，便于埋点/调试。
 */
async function clearDesktopLocalAuthCache(): Promise<void> {
  if (typeof window === "undefined") return;
  const desktopApi = (window as any).nowenDesktop;
  if (!desktopApi?.isDesktop || typeof desktopApi.clearLocalAuth !== "function") return;
  try {
    await desktopApi.clearLocalAuth();
  } catch {
    // 旧版 preload 或主进程退出期间 IPC 可能失败；不能因此阻塞正常登出。
  }
}

export function broadcastLogout(reason?: string): Promise<void> {
  // Phase 6: 登出时顺便告诉后端吊销当前 session（不等待结果，失败忽略）。
  //   注意必须在 removeItem 前拿到 token；使用 keepalive 以让浏览器关闭时也尽量发出去。
  try {
    const token = getAccessToken();
    const refreshToken = getRefreshToken();
    if (token || refreshToken) {
      fetch(`${getBaseUrl()}/auth/logout`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ refreshToken }),
        keepalive: true,
      }).catch(() => { });
    }
  } catch {
    /* ignore */
  }
  try {
    if (isAndroidNativeRuntime() && reason !== "switch_to_local") {
      requestMobileAccountLogin();
    }
    clearAuthTokens();
    // 清理所有用户缓存（nowen-auth-user:*），防止切换账号后旧缓存被复用
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("nowen-auth-user:")) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
    // 其他 tab 监听到该 key 的 storage 事件后会自己 removeItem("nowen-token") 并回登录页
    localStorage.setItem("nowen-logout-broadcast", `${Date.now()}|${reason || ""}`);
    // 立即删除，这样下次登出也能再次触发（避免 value 相同被合并）
    localStorage.removeItem("nowen-logout-broadcast");
    // 通知同 tab 内的组件（如 SecuritySettings）token 已变化
    try { window.dispatchEvent(new CustomEvent("nowen:token-changed")); } catch { }
  } catch {
    /* 隐私模式下 localStorage 可能不可用，忽略 */
  }
  // Phase 7: 同步清掉 Keystore 中的快速登录镜像。原因：
  //   1) 用户主动登出 → 不希望"快速登录"再用旧 token 一键回到登录态；
  //   2) verify 失败 / 被踢下线 → 旧 token 已无意义，留着只会让下次启动多走
  //      一遭"生物识别 → verify 失败 → 回密码页"。
  // 失败忽略：secure storage 不可用时本来就没东西要清。
  void import("../quickLogin")
    .then((m) => m.disableQuickLogin())
    .catch(() => { });
  // 桌面 full 模式会在页面启动时从主进程重新注入本地 token。
  // 会话失效后必须先清掉这份内存缓存，否则刷新会再次注入同一个失效 token。
  return Promise.all([
    clearDesktopLocalAuthCache(),
    clearMobileTaskWidgetOnLogout().catch(() => { /* 原生快照会在下次启动时重新校验 */ }),
  ]).then(() => undefined);
}

/**
 * 通知其他 tab 认证信息已变更（改密/改用户名），但不登出当前 tab。
 * 与 broadcastLogout 的区别：当前 tab 保持登录态，只通知其他 tab 重新验证。
 */
export function broadcastAuthChanged(reason?: string) {
  try {
    localStorage.setItem("nowen-auth-changed", `${Date.now()}|${reason || ""}`);
    localStorage.removeItem("nowen-auth-changed");
  } catch {
    /* ignore */
  }
}
/**
 * H2: sudo 二次验证辅助工具。
 *
 * 敏感操作（删除用户 / 改角色 / 禁用 / 恢复出厂设置 / 创建管理员）
 * 必须先调 `/auth/sudo`（输入当前密码）拿到一张 5 分钟的 sudoToken，随后在业务请求
 * 里通过 `X-Sudo-Token` header 携带。
 *
 * 为了减少 UI 层负担，request() 会在 options.sudoToken 存在时自动注入该 header；
 * 失败时（403 SUDO_REQUIRED / SUDO_INVALID）抛出带 code 的错误，UI 层捕获后弹密码
 * 框重取 sudoToken 再重试即可。
 */
interface RequestOptions extends RequestInit {
  sudoToken?: string;
  /** 标记此请求不走离线队列拦截（内部使用） */
  _skipOfflineQueue?: boolean;
}

const connIdAcceptedBaseUrls = new Set<string>();

function isCrossOriginRequestUrl(fullUrl: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const pageOrigin = window.location?.origin;
    if (!pageOrigin || pageOrigin === "null") return true;
    return new URL(fullUrl, window.location.href).origin !== pageOrigin;
  } catch {
    return false;
  }
}

/**
 * 仅在“尚未证明服务端支持 X-Connection-Id 的跨域请求遭遇原生网络 TypeError”时，
 * 才可能是旧版后端 CORS allowHeaders 缺该自定义头触发预检失败；
 * 同源请求、已成功接收过该头的远端、超时 AbortError 或休眠续期失败都绝不能盲目重发写请求，
 * 否则在合盖休眠丢响应场景下会立刻打出第二笔旧版本号 PUT 造成伪 409，或永久关闭去重头。
 */
function shouldRetryWithoutConnectionId(error: unknown, fullUrl: string, requestBaseUrl: string): boolean {
  if (connIdAcceptedBaseUrls.has(requestBaseUrl)) return false;
  if (!(error instanceof TypeError)) return false;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  return isCrossOriginRequestUrl(fullUrl);
}

export async function request<T>(url: string, options?: RequestOptions): Promise<T> {
  const match = url.match(/^\/(?:notes|blocks\/note|shares\/note)\/([^/?]+)(?:[/?]|$)/);
  const createsNote = url === "/notes" && options?.method === "POST";
  const body = (match || createsNote) && typeof options?.body === "string" ? JSON.parse(options.body) : null;
  const noteId = match ? decodeURIComponent(match[1]) : createsNote && typeof body?.id === "string" ? body.id : null;
  if (noteId) return withConversionRequestLease(noteId, body, () => requestInternal<T>(url, options));
  const scope = getOfflineQueueStorageKey();
  if (!options && !isMobileLocalMode() && /^\/(?:me|user-preferences|notebooks|tags)(?:\?|$)/.test(url)) {
    return sameTurnRead(url, getBaseUrl(), getCurrentWorkspace(), getToken(), () => requestInternal<T>(url));
  }
  const result = await requestInternal<T>(url, options);
  if ((url === "/notes" || url.startsWith("/notes?")) && scope !== getOfflineQueueStorageKey()) {
    throw new ConversionCleanupError("scope_changed");
  }
  return result;
}

async function requestInternal<T>(url: string, options?: RequestOptions): Promise<T> {
  if (isMobileLocalMode()) {
    throw new MobileLocalModeRemoteRequestError(url);
  }
  const requestScope = getOfflineQueueStorageKey();
  const token = getToken();
  const { sudoToken, _skipOfflineQueue, ...restOptions } = options || {};
  const requestBaseUrl = getBaseUrl();
  const fullUrl = `${requestBaseUrl}${url}`;
  const isCurrentRequestScope = () => {
    const currentToken = getToken();
    return requestScope === getOfflineQueueStorageKey() && requestBaseUrl === getBaseUrl()
      && (currentToken === token || Boolean(currentToken && token && isSameAuthSession(token, currentToken)));
  };

  // ─── 离线队列拦截：网络不可达时直接入队，不发请求 ──────────────
  const method = (restOptions?.method || "GET").toUpperCase();
  const isTaskMutation = /^\/(?:tasks|task-projects|task-reminders)(?:[/?]|$)/.test(url)
    && /^(?:POST|PUT|PATCH|DELETE)$/.test(method);
  if (
    !_skipOfflineQueue &&
    (!navigator.onLine || (method === "PUT" && _isWaitingForCreate(_extractNoteId(url)))) &&
    _shouldEnqueue(url, method, new TypeError("offline"))
  ) {
    return handleOfflineEnqueue<T>(url, method, restOptions?.body as string | undefined, requestScope, { sent: false });
  }

  let res: Response;
  // ─── P0-2: 全局 30s 超时 ──────────────
  // 弱网下 fetch 不会主动失败，可能挂死几十秒甚至几分钟，期间用户继续输入
  // 但 syncStatus 一直是 "saving"，新内容也没机会再触发保存。
  // 用 AbortController 设 30s 硬上限：超时即抛 AbortError → 走 isNetworkError
  // 兜底入队，不影响其他正常请求。
  // 注意：调用方传入的 signal 仍然生效，二者用 "linked controller" 模式合并。
  const linkedController = new AbortController();
  const userSignal = (restOptions as any)?.signal as AbortSignal | undefined;
  if (userSignal) {
    if (userSignal.aborted) linkedController.abort();
    else userSignal.addEventListener("abort", () => linkedController.abort(), { once: true });
  }
  // Android 原生壳里错误地址/弱网下 GET 体感很像"永远加载"；Web 端保持较长读超时。
  // 校验大文件和 SQLite 重写可能超过普通 POST 时限，不自动重放维护请求。
  const maintenance = /^\/(?:data-file\/(?:vacuum|cleanup-orphans)|attachments\/(?:_health\/report|_orphans\/scan))(?:\?|$)/.test(url);
  // Read-only model calls need time to finish their bounded upstream request.
  const TIMEOUT_MS = maintenance ? 600000
    : /^\/files\/ai\/(?:preview|search)(?:\?|$)/.test(url)
      ? 60000
      : method === "GET" || method === "HEAD"
      ? isNativeCapacitor()
        ? 20000
        : 60000
      : 30000;
  const timeoutId = setTimeout(() => {
    try { linkedController.abort(); } catch { /* ignore */ }
  }, TIMEOUT_MS);
  try {
    // P0-3: 自动注入 X-Connection-Id（如果 WebSocket 已连接）。
    // 后端 notes PUT 路由据此从 note:updated 广播中排除发起者连接，
    // 避免"自写 → 服务端广播回自己 → 误推荐重新加载"的输入回退。
    // 运行期动态读取 window 上的 helper，避免 import 循环。WS 未连时返回 null，
    // 此时不设 header，后端行为退化为"广播给所有人含自己"，前端靠
    // selfUserId 守卫兜底。
    let connId: string | null = null;
    try {
      const fn = (window as any)?.__nowenGetConnectionId;
      // 待办写入不需要笔记的连接标识，避免失败后触发可能重复提交的重试。
      if (!isTaskMutation && typeof fn === "function") connId = fn();
    } catch {
      /* SSR / window 不可用时静默 */
    }
    const includeClientTag = !isCrossOriginRequestUrl(fullUrl);
    const buildHeaders = (includeConnId: boolean): HeadersInit => ({
      "Content-Type": "application/json",
      "Accept": "application/vnd.nowen.internal-note+json",
      ...(includeClientTag ? { "X-Nowen-Client": getClientRuntimeHeader() } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(sudoToken ? { "X-Sudo-Token": sudoToken } : {}),
      ...(includeConnId && connId ? { "X-Connection-Id": connId } : {}),
      ...folderUnlockRequestHeaders(),
      ...restOptions?.headers,
    });
    const tryNativeFallback = async (error: unknown, includeConnId: boolean): Promise<Response | null> => {
      if (!isNativeCapacitor()) return null;
      if (!shouldTryNativeHttpFallback(error, method)) return null;
      try {
        const nativeRes = await nativeHttpFetch(fullUrl, {
          ...restOptions,
          headers: buildHeaders(includeConnId),
        });
        // eslint-disable-next-line no-console
        console.warn("[api] fetch failed; using CapacitorHttp fallback for Android native request.", {
          method,
          url,
          errorName: (error as any)?.name,
          errorMessage: (error as any)?.message,
        });
        return nativeRes;
      } catch (nativeErr) {
        // eslint-disable-next-line no-console
        console.warn("[api] CapacitorHttp fallback failed.", {
          method,
          url,
          fetchErrorName: (error as any)?.name,
          nativeErrorName: (nativeErr as any)?.name,
          nativeErrorMessage: (nativeErr as any)?.message,
        });
        return null;
      }
    };
    const requestInit: RequestInit = {
      ...restOptions,
      ...(method === "GET" && url === "/user-preferences" && restOptions.cache === undefined
        ? { cache: "no-store" }
        : {}),
      signal: linkedController.signal,
    };
    try {
      res = await fetchWithAuthRefresh(
        fullUrl,
        { ...requestInit, headers: buildHeaders(true) },
        requestBaseUrl,
      );
      if (connId) connIdAcceptedBaseUrls.add(requestBaseUrl);
    } catch (firstErr: any) {
      if (!isCurrentRequestScope()) throw firstErr;
      if (connId && shouldRetryWithoutConnectionId(firstErr, fullUrl, requestBaseUrl)) {
        try {
          res = await fetchWithAuthRefresh(
            fullUrl,
            { ...requestInit, headers: buildHeaders(false) },
            requestBaseUrl,
          );
          // eslint-disable-next-line no-console
          console.warn(
            "[api] retry without X-Connection-Id succeeded — backend CORS likely missing this header in allowHeaders. Disabling injection for this session.",
          );
          // 关闭后续注入。注意只关一个会话内的注入，不写 storage（升级后端后下次重启即恢复）。
          try { (window as any).__nowenGetConnectionId = () => null; } catch { /* ignore */ }
        } catch (retryErr: any) {
          // 用户主动 abort（非超时） → 原样抛
          if (retryErr?.name === "AbortError" && userSignal?.aborted) throw retryErr;
          const nativeRes = await tryNativeFallback(retryErr, false);
          if (nativeRes) {
            res = nativeRes;
          } else {
            // 超时（linkedController.abort 触发） → 当作网络错误入队
            const isTimeout = retryErr?.name === "AbortError";
            if (!_skipOfflineQueue && (isTimeout || _shouldEnqueue(url, method, retryErr))) {
              if (_shouldEnqueue(url, method, isTimeout ? new TypeError("timeout") : retryErr)) {
                return handleOfflineEnqueue<T>(
                  url,
                  method,
                  restOptions?.body as string | undefined,
                  requestScope,
                  { sent: retryErr?.name !== "RefreshUnavailableError" },
                );
              }
            }
            throw retryErr;
          }
        }
      } else {
        // 用户主动 abort → 原样抛
        if (firstErr?.name === "AbortError" && userSignal?.aborted) throw firstErr;
        const nativeRes = await tryNativeFallback(firstErr, true);
        if (nativeRes) {
          res = nativeRes;
        } else {
          // 超时 → 视为网络错误
          const isTimeout = firstErr?.name === "AbortError";
          if (!_skipOfflineQueue) {
            const enqueueErr = isTimeout ? new TypeError("timeout") : firstErr;
            if (_shouldEnqueue(url, method, enqueueErr)) {
              return handleOfflineEnqueue<T>(
                url,
                method,
                restOptions?.body as string | undefined,
                requestScope,
                { sent: firstErr?.name !== "RefreshUnavailableError" },
              );
            }
          }
          throw firstErr;
        }
      }
    }
  } catch (fetchErr: any) {
    // fetch 抛出 = 网络不可达（TypeError: Failed to fetch 等）
    // 用户主动 abort → 原样抛
    if (fetchErr?.name === "AbortError" && userSignal?.aborted) throw fetchErr;
    const isTimeout = fetchErr?.name === "AbortError";
    if (!_skipOfflineQueue) {
      const enqueueErr = isTimeout ? new TypeError("timeout") : fetchErr;
      if (_shouldEnqueue(url, method, enqueueErr)) {
        return handleOfflineEnqueue<T>(url, method, restOptions?.body as string | undefined, requestScope);
      }
    }
    throw fetchErr;
  } finally {
    clearTimeout(timeoutId);
  }

  // 401 / 403 + ACCOUNT_DISABLED：会话已失效（token 无效、用户被禁用、tokenVersion 被吊销等），
  // 统一清 token 并刷新回登录页。
  // 分享页（/share/:token）是无登录场景，不应 reload —— 否则会把整个分享页刷回登录页。
  const isSharePage =
    typeof window !== "undefined" && /^\/(?:share|notebook-share)\//.test(window.location.pathname);
  if (res.status === 401 || res.status === 403) {
    let errBody: any = {};
    try { errBody = await res.clone().json(); } catch { }
    const code: string | undefined = errBody?.code;
    const sessionRevoked =
      res.status === 401 ||
      code === "ACCOUNT_DISABLED" ||
      code === "TOKEN_REVOKED" ||
      code === "USER_NOT_FOUND" ||
      code === "TOKEN_INVALID" ||
      code === "UNAUTHENTICATED";
    // 续期确认失效时可能已清除令牌，仍需清理当前服务器的桌面登录缓存。
    const canClearSession = isCurrentRequestScope() || (!getToken() && requestBaseUrl === getBaseUrl());
    if (token && sessionRevoked && !isSharePage && canClearSession) {
      if (shouldRetainNativeOfflineSession(code, token)) {
        try { window.dispatchEvent(new Event(MOBILE_SYNC_AUTH_REQUIRED_EVENT)); } catch { /* ignore */ }
        throw createHttpRequestError(res, errBody, "未授权");
      }
      // L10: session 被后端吊销 → 广播给其他 tab 一起下线
      // 桌面端必须等主进程清除本地认证缓存后再刷新，避免旧 token 被重新注入形成循环。
      await broadcastLogout("session_revoked");
      void reloadApp();
      throw createHttpRequestError(res, errBody, "未授权");
    }
    if (res.status === 401) {
      throw createHttpRequestError(res, errBody, "未授权");
    }
    // 403 非会话吊销 → 走下方通用错误路径
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const error = createHttpRequestError(
      res, err, `Request failed: ${res.status}`,
    ) as Error & {
      status?: number;
      code?: string;
      requestId?: string;
      retryable?: boolean;
      currentVersion?: number;
      manifest?: YjsSubdocumentManifest;
    };

    // ─── 弱网/服务端不稳定状态码入队离线重试 ──────────────
    // 覆盖：5xx（服务端故障）+ 408（请求超时）+ 425（Too Early）+ 429（限流）。
    // 这些都不是"用户行为不合法"的错误，重试有意义。
    // 4xx 中 400/401/403/404/409/422 不入队（参数错 / 鉴权失效 / 冲突，应让上层处理）。
    const isRetryable =
      res.status >= 500 ||
      res.status === 408 ||
      res.status === 425 ||
      res.status === 429;
    if (
      !_skipOfflineQueue &&
      isRetryable &&
      _shouldEnqueue(url, method, error)
    ) {
      return handleOfflineEnqueue<T>(url, method, restOptions?.body as string | undefined, requestScope);
    }

    throw error;
  }
  const data = await safeJson<T>(res, fullUrl);
  reconcileAcknowledgedDeletion(url, method, restOptions?.body, data);
  if (isTaskMutation && isCurrentRequestScope()) {
    notifyOtherDesktopTaskWindows(requestScope);
  }
  return data;
}

// ─── 离线入队辅助 ────────────────────────────────────────────────────────────────

/**
 * 把请求入队并返回"假数据"让上层不报错。
 *
 * 返回值策略：
 *   - updateNote → 返回 body 本身（上层用 updated.version / updatedAt）
 *   - createNote → 返回一篇字段齐全的笔记
 *   - deleteNote → 返回 {}
 */
function handleOfflineEnqueue<T>(
  url: string, method: string, bodyStr: string | undefined, cacheScope: string, { sent }: { sent: boolean } = { sent: true },
): T {
  if (cacheScope !== getOfflineQueueStorageKey()) throw new ConversionCleanupError("scope_changed");
  const body = bodyStr ? JSON.parse(bodyStr) : null;
  const mutationType = _inferMutationType(url, method);
  const noteId = mutationType === "createNote"
    ? (body?.id || generateLocalNoteId())
    : _extractNoteId(url);

  _enqueue({
    type: mutationType || "updateNote",
    noteId,
    url,
    method: method as "POST" | "PUT" | "DELETE",
    body,
  }, { sent });

  // 派发自定义事件通知 UI（syncStatus = offline）
  window.dispatchEvent(new CustomEvent("nowen:offline-queued", { detail: { noteId } }));

  // 离线新建的笔记要写进本机缓存，离开后才打得开，重启后也还在列表里。修改不写：
  //   缓存里留着服务器的那一版，读取时再合上队列里的修改（withUnsentEdit）。
  //   动态 import 避免 syncEngine ↔ api 顶层循环。
  if (mutationType === "createNote") {
    const created = newOfflineNote(noteId, body);
    void import("@/lib/syncEngine").then((m) => m.cacheNoteContent(created, cacheScope)).catch(() => { });
    return created as T;
  }
  if (mutationType === "deleteNote") {
    void import("@/lib/localStore").then((m) => m.deleteNote(noteId)).catch(() => { });
    return {} as T;
  }
  // updateNote: 返回 body + noteId，让 EditorPane 的 reconcile 能拿到 version/updatedAt
  return {
    id: noteId,
    __offlineQueued: true,
    version: body?.version || 1,
    updatedAt: new Date().toISOString(),
    title: body?.title || "",
    content: body?.content,
    contentText: body?.contentText,
    ...body,
  } as unknown as T;
}
