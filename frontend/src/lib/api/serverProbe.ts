import { type ServerConnectionDiagnostic, classifyConnectionFailure, inspectAndroidServerTls } from "../serverConnectionDiagnostics";
import {
  type ProxyCompatibilityMode,
  type ServerPathCandidate,
  normalizeServerBaseUrl as _normalizeBase,
  buildServerPathCandidates as _buildServerPathCandidates,
  cacheResolvedServerConnection as _cacheResolvedServerConnection,
  getConfiguredApiBaseUrl as _getConfiguredApiBaseUrl,
  getResolvedApiBaseUrl as _getResolvedApiBaseUrl,
} from "@/lib/serverUrl";
import type { User } from "@/types";
import { fetch, getBaseUrl } from "./connection";

export interface ServerProbeResult {
  ok: boolean;
  error?: string;
  diagnostic?: ServerConnectionDiagnostic;
  serverBaseUrl?: string;
  apiBaseUrl?: string;
  websocketUrl?: string;
  apiPath?: string;
  websocketPath?: string;
  proxyCompatibilityMode?: ProxyCompatibilityMode;
  proxyRewrittenApiPath?: string;
  proxyRewrittenWebsocketPath?: string;
  apiOk?: boolean;
  websocketOk?: boolean;
}

interface HealthProbeAttempt {
  ok: boolean;
  error?: string;
  diagnostic?: ServerConnectionDiagnostic;
  transportError?: boolean;
  htmlResponse?: boolean;
  proxyRewrittenApiPath?: string;
}

async function probeHealthCandidate(candidate: ServerPathCandidate): Promise<HealthProbeAttempt> {
  const url = `${candidate.apiBaseUrl}/health`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await globalThis.fetch(url, { signal: controller.signal, redirect: "manual" });
    const contentType = res.headers.get("content-type") || "";
    const text = await res.text();
    if (res.status === 400 && url.startsWith("http:") && /The plain HTTP request was sent to HTTPS port/i.test(text)) {
      return { ok: false, error: "HTTP 400", diagnostic: { kind: "httpsRequired" } };
    }
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    if (contentType.includes("text/html") || /^\s*</.test(text)) {
      return { ok: false, htmlResponse: true, error: "返回了网页 HTML，而不是 Nowen Note API" };
    }
    let data: unknown;
    try { data = JSON.parse(text); } catch { return { ok: false, error: "返回内容不是有效 JSON" }; }
    const payload = data as { status?: unknown; service?: unknown; version?: unknown } | null;
    if (
      !payload
      || payload.status !== "ok"
      || (payload.service !== "nowen-note" && typeof payload.version !== "string")
    ) {
      return { ok: false, error: "JSON 响应不符合 Nowen Note 健康检查格式" };
    }
    return {
      ok: true,
      proxyRewrittenApiPath: res.headers.get("x-nowen-proxy-compatibility-path") || undefined,
    };
  } catch (caughtError: unknown) {
    const error = caughtError as Error & { code?: string };
    if (error?.name === "AbortError") return { ok: false, error: "连接超时" };
    return { ok: false, error: error?.message || "连接失败", transportError: true, diagnostic: classifyConnectionFailure(error?.message || "") };
  } finally {
    clearTimeout(timeout);
  }
}

async function probeWebSocketCandidate(websocketUrl: string): Promise<string | null> {
  if (typeof WebSocket === "undefined") return null;
  return new Promise<string | null>((resolve) => {
    let settled = false;
    let socket: WebSocket | null = null;
    const finish = (acceptedPath: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try { socket?.close(); } catch { /* ignore */ }
      resolve(acceptedPath);
    };
    const timeout = setTimeout(() => finish(null), 2500);
    try {
      socket = new WebSocket(`${websocketUrl}?probe=1`);
      socket.addEventListener("message", (event) => {
        try {
          const payload = JSON.parse(typeof event.data === "string" ? event.data : "");
          const acceptedPath = typeof payload?.path === "string" ? payload.path : "";
          finish(
            payload?.type === "probe"
              && payload?.status === "ok"
              && payload?.service === "nowen-note"
              && ["/ws", "/public/ws", "/publicws"].includes(acceptedPath)
              ? acceptedPath
              : null,
          );
        } catch {
          finish(null);
        }
      });
      socket.addEventListener("error", () => finish(null));
      socket.addEventListener("close", () => finish(null));
    } catch {
      finish(null);
    }
  });
}

// 测试服务器连接（不需要 token），标准路径失败后才进入反向代理兼容探测。
export async function testServerConnection(serverUrl: string): Promise<ServerProbeResult> {
  const base = _normalizeBase(serverUrl);
  if (!base) return { ok: false, error: "服务器地址格式无效" };

  const candidates = _buildServerPathCandidates(base);
  const errors: string[] = [];
  let sawHtml = false;
  let resolved: ServerPathCandidate | null = null;
  let proxyRewrittenApiPath: string | undefined;
  let inspectedTls = false;
  for (const candidate of candidates) {
    const attempt = await probeHealthCandidate(candidate);
    if (attempt.ok) {
      resolved = candidate;
      proxyRewrittenApiPath = attempt.proxyRewrittenApiPath;
      break;
    }
    let diagnostic = attempt.diagnostic;
    if (attempt.transportError && base.startsWith("https:") && !inspectedTls) {
      inspectedTls = true;
      diagnostic = await inspectAndroidServerTls(base) || diagnostic;
    }
    if (diagnostic) {
      return { ok: false, apiOk: false, websocketOk: false, error: attempt.error, diagnostic };
    }
    sawHtml ||= attempt.htmlResponse === true;
    errors.push(`${candidate.apiPath}: ${attempt.error || "不可用"}`);
  }

  if (!resolved) {
    const error = sawHtml
      ? "检测到可访问的网页，但标准及兼容 API 路径均不可用。请检查反向代理是否转发 API 请求。"
      : `未检测到 Nowen Note API（${errors.join("；")}）`;
    console.error("[api] server probe failed", { serverUrl: base, errors });
    return { ok: false, apiOk: false, websocketOk: false, error };
  }

  const websocketCandidates = [
    resolved,
    ...candidates.filter((candidate) => candidate.mode !== resolved?.mode),
  ];
  let resolvedWebSocket = resolved;
  let proxyRewrittenWebsocketPath: string | undefined;
  let websocketOk = false;
  for (const candidate of websocketCandidates) {
    const acceptedPath = await probeWebSocketCandidate(candidate.websocketUrl);
    if (acceptedPath) {
      resolvedWebSocket = candidate;
      proxyRewrittenWebsocketPath = acceptedPath;
      websocketOk = true;
      break;
    }
  }

  _cacheResolvedServerConnection({
    ...resolved,
    websocketUrl: resolvedWebSocket.websocketUrl,
    websocketPath: resolvedWebSocket.websocketPath,
  });

  const detectedCompatibilityMode: ProxyCompatibilityMode = proxyRewrittenApiPath === "/public/api"
    ? "public-prefix"
    : proxyRewrittenApiPath === "/publicapi"
      ? "public-concat"
      : resolved.mode;

  return {
    ok: true,
    serverBaseUrl: resolved.serverBaseUrl,
    apiBaseUrl: resolved.apiBaseUrl,
    websocketUrl: resolvedWebSocket.websocketUrl,
    apiPath: resolved.apiPath,
    websocketPath: resolvedWebSocket.websocketPath,
    proxyCompatibilityMode: detectedCompatibilityMode,
    proxyRewrittenApiPath,
    proxyRewrittenWebsocketPath,
    apiOk: true,
    websocketOk,
  };
}

/**
 * 登录请求在当前 API 路径拿到非 Nowen 响应（404、代理页面等）时使用：
 * 在同一入口下用无凭据的健康检查找可用的兼容路径，找到后缓存。
 */
export async function discoverNowenApiPath(serverUrl: string, skipApiBaseUrl?: string): Promise<ServerPathCandidate | null> {
  for (const candidate of _buildServerPathCandidates(_normalizeBase(serverUrl))) {
    if (candidate.apiBaseUrl === skipApiBaseUrl) continue;
    if ((await probeHealthCandidate(candidate)).ok) {
      _cacheResolvedServerConnection(candidate);
      return candidate;
    }
  }
  return null;
}

/**
 * 登录成功后在后台确认 WebSocket 路径，不阻塞进入工作台。
 * 找到可用路径时更新缓存，实时连接下次重连即使用；找不到时由实时连接状态提示离线。
 */
export async function resolveWebSocketPathAfterLogin(serverUrl: string): Promise<boolean> {
  const candidates = _buildServerPathCandidates(_normalizeBase(serverUrl));
  const apiBaseUrl = _getConfiguredApiBaseUrl(serverUrl);
  const api = candidates.find((candidate) => candidate.apiBaseUrl === apiBaseUrl);
  if (!api) return false;
  for (const candidate of [api, ...candidates.filter((item) => item !== api)]) {
    if (await probeWebSocketCandidate(candidate.websocketUrl)) {
      _cacheResolvedServerConnection({ ...api, websocketUrl: candidate.websocketUrl, websocketPath: candidate.websocketPath });
      return true;
    }
  }
  return false;
}

/** 诊断结果 */
export interface DiagnosisResult {
  step: string;
  ok: boolean;
  detail: string;
}

/**
 * 分层连接诊断（未登录状态可用）。
 *
 * 依次测试：
 *   1. URL 格式检查
 *   2. GET /api/health
 *   3. GET /api/version
 *   4. GET /api/auth/register/config
 *   5. 检查返回是否 JSON（反代可能返回 HTML）
 *
 * 返回每一步的结果，便于 UI 逐行展示。
 */
export async function diagnoseConnection(serverUrl: string): Promise<DiagnosisResult[]> {
  const results: DiagnosisResult[] = [];
  const base = _normalizeBase(serverUrl);

  // Step 1: URL 格式
  if (!base) {
    results.push({ step: "url_format", ok: false, detail: "服务器地址格式无效或为空" });
    return results;
  }
  results.push({ step: "url_format", ok: true, detail: base });

  const probe = await testServerConnection(base);
  if (!probe.ok) {
    results.push({ step: "api_health", ok: false, detail: probe.error || "API 不可用" });
    return results;
  }
  results.push({ step: "api_health", ok: true, detail: `API 正常：${probe.apiPath}` });
  results.push({
    step: "websocket",
    ok: probe.websocketOk === true,
    detail: probe.websocketOk
      ? `WebSocket 正常：${probe.proxyRewrittenWebsocketPath || probe.websocketPath}`
      : "API 正常，但 WebSocket Upgrade 不可用；登录可继续，实时同步将受影响",
  });
  if (probe.proxyCompatibilityMode && probe.proxyCompatibilityMode !== "standard") {
    results.push({
      step: "proxy_compatibility",
      ok: true,
      detail: `检测到反向代理路径重写，已启用兼容模式：${probe.proxyRewrittenApiPath || probe.apiPath} / ${probe.proxyRewrittenWebsocketPath || probe.websocketPath}`,
    });
  }

  const baseUrl = probe.apiBaseUrl || _getResolvedApiBaseUrl(base);
  const timeout = 8000;

  async function tryFetch(path: string, label: string): Promise<void> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      const res = await fetch(`${baseUrl}${path}`, { signal: controller.signal });
      clearTimeout(timer);

      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("text/html")) {
        results.push({ step: label, ok: false, detail: `返回了 HTML（HTTP ${res.status}），反代可能没有转发 /api 路径` });
        return;
      }
      if (!res.ok) {
        results.push({ step: label, ok: false, detail: `HTTP ${res.status}` });
        return;
      }
      try {
        await res.clone().json();
        results.push({ step: label, ok: true, detail: `HTTP ${res.status}，JSON 正常` });
      } catch {
        results.push({ step: label, ok: false, detail: `HTTP ${res.status}，但返回内容不是有效 JSON` });
      }
    } catch (e: any) {
      if (e.name === "AbortError") {
        results.push({ step: label, ok: false, detail: "请求超时（" + timeout / 1000 + "s）" });
      } else if (e instanceof TypeError) {
        results.push({ step: label, ok: false, detail: `网络错误：${e.message}（可能为 CORS / Mixed Content / 证书问题）` });
      } else {
        results.push({ step: label, ok: false, detail: e.message || "未知错误" });
      }
    }
  }

  // Step 3: version
  await tryFetch("/version", "api_version");

  // Step 4: register config
  await tryFetch("/auth/register/config", "api_auth");

  return results;
}

/**
 * 登录页使用：注册新账号（无需 token）。
 * 可选 baseUrlOverride 让客户端模式下指向外部服务器。
 */
export async function registerAccount(
  data: { username: string; password: string; email?: string; displayName?: string },
  baseUrlOverride?: string,
): Promise<{ token: string; refreshToken: string; user: User }> {
  const base = baseUrlOverride ? _getResolvedApiBaseUrl(baseUrlOverride) : getBaseUrl();
  const res = await fetch(`${base}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `注册失败: ${res.status}`), { status: res.status });
  return json;
}

/**
 * 登录页使用：查询注册开关（无需 token）。
 */
export async function fetchRegisterConfig(baseUrlOverride?: string): Promise<{ allowRegistration: boolean }> {
  const base = baseUrlOverride ? _getResolvedApiBaseUrl(baseUrlOverride) : getBaseUrl();
  const res = await fetch(`${base}/auth/register/config`);
  if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
  if (!res.ok) return { allowRegistration: true };
  return await res.json();
}
