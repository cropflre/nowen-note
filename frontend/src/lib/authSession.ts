import { getOfflineQueueStorageKey } from "./offlineScope";
import { shouldRetainNativeOfflineSession, MOBILE_SYNC_AUTH_REQUIRED_EVENT } from './nativeOfflineSession';
import { clearNativeActiveSession, persistNativeActiveSession } from "./nativeSessionPersistence";

const ACCESS_TOKEN_KEY = "nowen-token";
const REFRESH_TOKEN_KEY = "nowen-refresh-token";

// 限制同一服务、同一会话在定时续期、切回标签页和并发 401 之间的重复重试。
let refreshBackoff: { key: string; until: number; delay: number } | undefined;
const refreshInFlight = new Map<string, Promise<string>>();

export function getAccessToken(): string | null {
  try { return localStorage.getItem(ACCESS_TOKEN_KEY); } catch { return null; }
}

export function getRefreshToken(): string | null {
  try { return localStorage.getItem(REFRESH_TOKEN_KEY); } catch { return null; }
}

/**
 * 客户端仅做轻量过期判断以在长休眠唤醒重连前主动续期；真正的签名与吊销校验仍由服务端执行。
 * 非三段式 JWT 或不含数字 exp 的测试/兼容令牌返回 false，不触发额外刷新。
 */
export function isAccessTokenExpiredOrNearExpiry(token: string | null | undefined, skewSeconds = 15): boolean {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown };
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) return false;
    return payload.exp <= Math.floor(Date.now() / 1000) + skewSeconds;
  } catch {
    return false;
  }
}

/** 仅用于跨窗口区分令牌续期与切换会话，真正的身份验证仍由服务端执行。 */
export function isSameAuthSession(previous: string, current: string): boolean {
  if (previous === current) return true;
  try {
    const readClaims = (token: string) => JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    const before = readClaims(previous);
    const after = readClaims(current);
    return typeof before.jti === "string" && !!before.jti && before.jti === after.jti
      && typeof before.userId === "string" && !!before.userId && before.userId === after.userId
      && before.tver === after.tver;
  } catch {
    return false;
  }
}

export function storeAuthTokens(tokens: { token: string; refreshToken?: string | null }): void {
  try {
    localStorage.setItem(ACCESS_TOKEN_KEY, tokens.token);
    if (tokens.refreshToken) localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken);
    else if (tokens.refreshToken === null) localStorage.removeItem(REFRESH_TOKEN_KEY);
    void persistNativeActiveSession({
      token: tokens.token,
      ...(tokens.refreshToken !== undefined ? { refreshToken: tokens.refreshToken } : {}),
    });
    window.dispatchEvent(new CustomEvent("nowen:token-changed", {
      detail: { authenticated: true },
    }));
  } catch {
    // localStorage 不可用时沿用调用方现有的登录失败处理。
  }
}

export function clearAuthTokens(): void {
  refreshBackoff = undefined;
  try {
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
  } catch {
    // ignore
  }
  void clearNativeActiveSession();
  try {
    window.dispatchEvent(new CustomEvent("nowen:token-changed", {
      detail: { authenticated: false },
    }));
  } catch {
    // 非浏览器运行时无需派发。
  }
}

class RefreshUnavailableError extends Error {
  constructor(public retryAfterMs = 0) {
    super("暂时无法续期登录状态");
    this.name = "RefreshUnavailableError";
  }
}

async function requestNewAccessToken(apiBaseUrl: string, refreshToken: string): Promise<string> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new RefreshUnavailableError());
    }, 8000);
  });
  // Bound both headers and body reads, even if a remote WebView ignores abort.
  // Only the race result may reach token persistence; a late response is discarded.
  try {
    return await Promise.race([readNewAccessToken(apiBaseUrl, refreshToken, controller.signal), timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

async function readNewAccessToken(apiBaseUrl: string, refreshToken: string, signal: AbortSignal): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
      signal,
    });
  } catch {
    throw new RefreshUnavailableError();
  }

  if (!response.ok) {
    if (response.status >= 500 || response.status === 408 || response.status === 429) {
      const seconds = Number(response.headers?.get("Retry-After"));
      throw new RefreshUnavailableError(Number.isFinite(seconds) ? seconds * 1000 : 0);
    }
    const body = await response.json().catch(() => ({})) as {code?: string};
    const error = new Error("登录续期失败") as Error & { terminal?: boolean; code?: string };
    error.terminal = true;
    error.code = body.code;
    throw error;
  }

  const payload = await response.json().catch(() => ({})) as { token?: string };
  if (!payload.token) throw new RefreshUnavailableError();
  return payload.token;
}

export async function refreshAccessToken(
  apiBaseUrl: string,
  options?: { refreshToken?: string | null; persist?: boolean },
): Promise<string | null> {
  const accountScope = getOfflineQueueStorageKey();
  const refreshToken = options?.refreshToken ?? getRefreshToken();
  if (!refreshToken) return null;
  const refreshKey = `${apiBaseUrl}\n${refreshToken}`;

  let pending = refreshInFlight.get(refreshKey);
  if (!pending) {
    const cloudflare = import.meta.env.VITE_NOWEN_CLOUDFLARE === "1";
    const previous = cloudflare && refreshBackoff?.key === refreshKey ? refreshBackoff : undefined;
    if (previous && previous.until > Date.now()) {
      throw new RefreshUnavailableError(previous.until - Date.now());
    }
    pending = requestNewAccessToken(apiBaseUrl, refreshToken)
      .catch(error => {
        if (cloudflare && error instanceof RefreshUnavailableError && getRefreshToken() === refreshToken) {
          const delay = Math.min(900_000, Math.max(60_000, (previous?.delay ?? 0) * 2, error.retryAfterMs));
          refreshBackoff = { key: refreshKey, until: Date.now() + delay, delay };
          error.retryAfterMs = delay;
        }
        throw error;
      })
      .finally(() => {
        refreshInFlight.delete(refreshKey);
      });
    refreshInFlight.set(refreshKey, pending);
  }

  try {
    const token = await pending;
    if (refreshBackoff?.key === refreshKey) refreshBackoff = undefined;
    if (options?.persist !== false && getOfflineQueueStorageKey() === accountScope && getRefreshToken() === refreshToken) storeAuthTokens({ token });
    return token;
  } catch (error) {
    if ((error as { terminal?: boolean })?.terminal && options?.persist !== false
      && getOfflineQueueStorageKey() === accountScope && getRefreshToken() === refreshToken) {
      if (shouldRetainNativeOfflineSession((error as {code?: string}).code, getAccessToken())) {
        window.dispatchEvent(new Event(MOBILE_SYNC_AUTH_REQUIRED_EVENT));
      } else clearAuthTokens();
    }
    throw error;
  }
}

/** 登录令牌所在的请求头。公开分享接口的 Authorization 放的是访问令牌，登录令牌走 X-Login-Token。 */
export type LoginTokenHeader = "Authorization" | "X-Login-Token";

function withLoginToken(init: RequestInit | undefined, token: string, loginHeader: LoginTokenHeader): RequestInit {
  const headers = new Headers(init?.headers || {});
  headers.set(loginHeader, loginHeader === "Authorization" ? `Bearer ${token}` : token);
  return { ...init, headers };
}

export async function fetchWithAuthRefresh(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  apiBaseUrl: string,
  fetchImpl: typeof globalThis.fetch = fetch,
  loginHeader: LoginTokenHeader = "Authorization",
): Promise<Response> {
  const accountScope = getOfflineQueueStorageKey();
  const initialHeaders = new Headers(init?.headers || {});
  const usesLoginToken = initialHeaders.has(loginHeader);
  const requestToken = getAccessToken();
  const first = await fetchImpl(input, usesLoginToken && requestToken ? withLoginToken(init, requestToken, loginHeader) : init);
  if (first.status !== 401 || !usesLoginToken || !requestToken) return first;

  // A response belonging to the previous account must never replay its body
  // under a newly signed-in account (including note creation and AI requests).
  if (getOfflineQueueStorageKey() !== accountScope) return first;
  const latestToken = getAccessToken();
  if (!latestToken || !isSameAuthSession(requestToken, latestToken)) return first;
  if (latestToken !== requestToken) {
    return fetchImpl(input, withLoginToken(init, latestToken, loginHeader));
  }

  let refreshed: string | null;
  try {
    refreshed = await refreshAccessToken(apiBaseUrl);
  } catch (error) {
    if (error instanceof RefreshUnavailableError) throw error;
    return first;
  }
  const currentToken = getAccessToken();
  if (!refreshed || !currentToken || getOfflineQueueStorageKey() !== accountScope
    || (currentToken !== refreshed && !isSameAuthSession(requestToken, currentToken))) return first;
  return fetchImpl(input, withLoginToken(init, refreshed, loginHeader));
}
