import { persistNativeActiveSession } from "../nativeSessionPersistence";
import { fetchWithAuthRefresh } from "@/lib/authSession";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { MobileLocalModeRemoteRequestError } from "@/lib/mobileLocalModeError";
import {
  normalizeServerBaseUrl as _normalizeBase,
  isNativeClientRuntime,
  inferBrowserServerBaseUrl as _inferBrowserServerBaseUrl,
  clearResolvedServerConnection as _clearResolvedServerConnection,
  getResolvedApiBaseUrl as _getResolvedApiBaseUrl,
} from "@/lib/serverUrl";

// 本模块所有显式携带 Authorization 的请求共享同一套 401 刷新与单飞锁；
// 公共请求不带 Authorization，authSession 会原样透传。
export const fetch: typeof globalThis.fetch = (input, init) => {
  if (isMobileLocalMode()) {
    return Promise.reject(new MobileLocalModeRemoteRequestError(String(input)));
  }
  return fetchWithAuthRefresh(input, init, getBaseUrl());
};

// 公开分享接口（/shared/*）专用：Authorization 是密码换来的访问令牌，不能替换成登录令牌；
// 需要登录的请求带 X-Login-Token，刷新与重试规则同上。
export const sharedFetch: typeof globalThis.fetch = (input, init) => {
  if (isMobileLocalMode()) {
    return Promise.reject(new MobileLocalModeRemoteRequestError(String(input)));
  }
  return fetchWithAuthRefresh(input, init, getBaseUrl(), undefined, "X-Login-Token");
};

// 服务器地址管理
const SERVER_URL_KEY = "nowen-server-url";
export const SERVER_URL_CHANGED_EVENT = "nowen:server-url-changed";

// ========== 当前工作区（Phase 1 协作） ==========
const WORKSPACE_KEY = "nowen-current-workspace";

/**
 * 获取当前激活的工作区 ID
 *   'personal' → 个人空间（默认）
 *   <workspaceId> → 指定工作区
 */
export function getCurrentWorkspace(): string {
  return localStorage.getItem(WORKSPACE_KEY) || "personal";
}

export function setCurrentWorkspace(workspaceId: string) {
  localStorage.setItem(WORKSPACE_KEY, workspaceId);
}

export function clearCurrentWorkspace() {
  localStorage.removeItem(WORKSPACE_KEY);
}

/**
 * 判定存储的 serverUrl 是否合法。
 * 合法 = 能被 URL() 解析 + 协议是 http/https（或 capacitor 里常见的 capacitor:）。
 * 历史上遇到过写入脏值（例如空串、只写了域名没协议、写成了前端自己的页面 URL）
 * 的情况，导致 `${server}/api` 拼出 "localhost:5173/api" 这种跑到前端静态服务器
 * 的路径，接口返回 index.html，前端再 JSON.parse 就炸 `<!DOCTYPE`。
 */
/**
 * 判定存储的 serverUrl 是否合法（通过 normalizeServerBaseUrl 归一化后非空即合法）。
 */
function isValidServerUrl(url: string): boolean {
  return _normalizeBase(url) !== "";
}

function readServerUrlFromQuery(): string {
  if (typeof window === "undefined") return "";
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("serverUrl") || params.get("nowen-server-url") || "";
    return _normalizeBase(raw);
  } catch {
    return "";
  }
}

function isLoopbackServerUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || (u.hostname === "::1" || u.hostname === "[::1]");
  } catch {
    return false;
  }
}

function shouldPreferInjectedServerUrl(stored: string, injected: string): boolean {
  if (!injected) return false;
  if (!stored) return true;
  // Electron full 本地模式每次启动后端端口可能变化；如果二者都是 loopback，
  // 注入地址代表本次真实后端，应覆盖旧端口。
  if (isLoopbackServerUrl(stored) && isLoopbackServerUrl(injected)) return true;
  // 从 full 本地切到 lite 远端时，主进程注入远端 URL；若 storage 里还残留旧本地
  // loopback，以主进程本次注入为准。
  if (isLoopbackServerUrl(stored) && !isLoopbackServerUrl(injected)) return true;
  // 反过来：full 桌面端通过 MigrationModal 手动切云时，loadFile 的 query 仍可能是
  // 本地 loopback。此时不能每次 getServerUrl 都把手动云端地址冲回本地，否则会出现
  // 云端/本地状态抖动甚至反复刷新。
  return false;
}

/**
 * 纯读：返回当前生效的 serverBaseUrl。
 * 不写 localStorage，无副作用。
 */
export function getServerUrl(): string {
  if (!isNativeClientRuntime()) return _inferBrowserServerBaseUrl();
  const injected = readServerUrlFromQuery();
  const stored = localStorage.getItem(SERVER_URL_KEY) || "";
  const raw = shouldPreferInjectedServerUrl(stored, injected) ? injected : stored;
  return _normalizeBase(raw);
}

/**
 * 用户主动保存服务器地址（登录页 / 设置页调用）。
 */
export function setServerUrl(url: string) {
  const normalized = _normalizeBase(url);
  if (!normalized) return;
  try { localStorage.setItem(SERVER_URL_KEY, normalized); } catch { /* ignore */ }
  void persistNativeActiveSession({ serverUrl: normalized });
  try {
    window.dispatchEvent(new CustomEvent(SERVER_URL_CHANGED_EVENT, { detail: { serverUrl: normalized } }));
  } catch { /* ignore */ }
}

/**
 * 清除服务器地址。
 */
export function clearServerUrl() {
  try { localStorage.removeItem(SERVER_URL_KEY); } catch { /* ignore */ }
  _clearResolvedServerConnection();
  try {
    window.dispatchEvent(new CustomEvent(SERVER_URL_CHANGED_EVENT, { detail: { serverUrl: "" } }));
  } catch { /* ignore */ }
}

/**
 * 应用启动时调用一次，处理：
 *   1. Electron query serverUrl → 迁移到 localStorage
 *   2. 清理非法 stored 值（"null" / "file://" / 空串 / 非 http/https）
 *   3. 归一化 stored 值（去末尾 /、剥离 API 子路径）
 *
 * 调用时机：App.tsx 最顶层 useEffect，仅执行一次。
 */
export function initializeServerUrlFromRuntime(): void {
  if (!isNativeClientRuntime()) return;
  const injected = readServerUrlFromQuery();
  const stored = localStorage.getItem(SERVER_URL_KEY) || "";

  // 1. 清理非法 stored 值
  if (stored && !isValidServerUrl(stored)) {
    console.warn("[api] clearing invalid stored serverUrl:", stored);
    try { localStorage.removeItem(SERVER_URL_KEY); } catch { /* ignore */ }
  }

  // 2. 如果注入值更优先，迁移到 localStorage
  if (injected && shouldPreferInjectedServerUrl(stored, injected)) {
    try { localStorage.setItem(SERVER_URL_KEY, injected); } catch { /* ignore */ }
    return;
  }

  // 3. 归一化 stored 值（去末尾 /、剥离 API 子路径等）
  const storedNorm = _normalizeBase(stored);
  if (stored && storedNorm !== stored) {
    try { localStorage.setItem(SERVER_URL_KEY, storedNorm); } catch { /* ignore */ }
  }
}

export function getBaseUrl(): string {
  const server = getServerUrl();
  return _getResolvedApiBaseUrl(server);
}

export function isNativeCapacitor(): boolean {
  return typeof window !== "undefined" && !!(window as any).Capacitor?.isNativePlatform?.();
}

export function isAndroidInvalidServerUrl(url: string): boolean {
  if (!url) return true;
  try {
    const u = new URL(url);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || (u.hostname === "::1" || u.hostname === "[::1]");
  } catch {
    return true;
  }
}

export function shouldTryNativeHttpFallback(error: unknown, method = "GET"): boolean {
  const normalizedMethod = method.toUpperCase();
  if (normalizedMethod !== "GET" && normalizedMethod !== "HEAD") return false;

  const err = error as { name?: unknown; message?: unknown };
  const name = typeof err?.name === "string" ? err.name : "";
  const message = typeof err?.message === "string" ? err.message : String(error || "");
  return (
    name === "TypeError" ||
    name === "NetworkError" ||
    name === "AbortError" ||
    /failed to fetch|network\s*error|load failed|timeout|cors|aborted/i.test(message)
  );
}

function headersInitToRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;

  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }

  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      if (value !== undefined && value !== null) out[key] = String(value);
    }
    return out;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) out[key] = String(value);
  }
  return out;
}

function bodyToNativeData(body: BodyInit | null | undefined): unknown {
  if (body === undefined || body === null) return undefined;
  if (typeof body !== "string") return body;
  if (!body) return body;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

function nativeDataToResponseBody(data: unknown): string {
  if (data === undefined || data === null) return "";
  return typeof data === "string" ? data : JSON.stringify(data);
}

export async function nativeHttpFetch(fullUrl: string, init: RequestInit): Promise<Response> {
  const { CapacitorHttp } = await import("@capacitor/core");
  const method = (init.method || "GET").toUpperCase();
  const headers = headersInitToRecord(init.headers);
  const nativeRes = await CapacitorHttp.request({
    url: fullUrl,
    method,
    headers,
    data: bodyToNativeData(init.body),
    responseType: "json",
  });

  const responseHeaders = new Headers(headersInitToRecord(nativeRes.headers as HeadersInit | undefined));
  const body = nativeDataToResponseBody(nativeRes.data);
  if (body && !responseHeaders.has("content-type")) {
    responseHeaders.set("content-type", "application/json");
  }
  if (nativeRes.status < 200 || nativeRes.status > 599) {
    throw new Error(`Native HTTP returned invalid status: ${nativeRes.status}`);
  }
  return new Response(body, {
    status: nativeRes.status,
    statusText: String(nativeRes.status),
    headers: responseHeaders,
  });
}
