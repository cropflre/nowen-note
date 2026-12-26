/**
 * 服务器地址工具
 *
 * 核心概念：serverBaseUrl = protocol://host[:port][/path-prefix]
 *   - 不含 /api 后缀（由 getBaseUrl() 拼接）
 *   - 不含末尾斜杠
 *   - 保留反代 path 前缀
 *   - IPv6 字面量始终使用 URI 标准方括号格式
 */

import { getServerTransportUrl } from "./serverEndpointState";
import { STATIC_MODULE_ROUTE_SEGMENTS } from "./moduleRoutes";

const STATIC_MODULE_ROUTE_SUFFIX_RE = new RegExp(
  `\\/(?:login|mcp-consent|${STATIC_MODULE_ROUTE_SEGMENTS.join("|")})$`,
);

export type ServerScheme = "http" | "https";
export type ProxyCompatibilityMode = "standard" | "public-prefix" | "public-concat";

export interface ServerPathCandidate {
  mode: ProxyCompatibilityMode;
  serverBaseUrl: string;
  apiBaseUrl: string;
  apiPath: string;
  websocketUrl: string;
  websocketPath: string;
}

export interface ResolvedServerConnection extends ServerPathCandidate {
  resolvedAt: number;
}

const RESOLVED_SERVER_CONNECTION_KEY = "nowen-resolved-server-connections-v2";
const LEGACY_RESOLVED_SERVER_CONNECTION_KEY = "nowen-resolved-server-connection-v1";
const MAX_RESOLVED_SERVER_CONNECTIONS = 20;

interface ResolvedServerConnectionCache {
  version: 2;
  connections: Record<string, Partial<ResolvedServerConnection>>;
}

export interface ServerAddressParts {
  protocol: ServerScheme;
  host: string;
  /** 字符串形式，空串表示不指定 */
  port: string;
  /** 反代路径前缀，如 /user:3001；空串表示无 path */
  path: string;
}

function stripApiSuffix(pathname: string): string {
  const apiSuffixRe = /\/api(\/.*)?$/;
  const match = pathname.match(apiSuffixRe);
  if (!match) return pathname;
  return pathname.slice(0, match.index) || "";
}

function colonCount(value: string): number {
  return (value.match(/:/g) || []).length;
}

function removeIpv6Brackets(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("[") && trimmed.endsWith("]")
    ? trimmed.slice(1, -1)
    : trimmed;
}

function looksLikeIpv6Authority(value: string): boolean {
  const authority = value.trim();
  if (!authority) return false;
  if (authority.startsWith("[")) return authority.includes("]");
  return colonCount(authority) >= 2;
}

/** 把 IPv6 主机格式化成 URI authority 所需的 [address] 形式。 */
export function formatServerHost(host: string): string {
  const trimmed = host.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) return trimmed;
  return looksLikeIpv6Authority(trimmed) ? `[${trimmed}]` : trimmed;
}

/** URL.hostname 在不同 WebView/Node 版本中可能返回 ::1 或 [::1]。 */
export function isLoopbackServerHostname(hostname: string): boolean {
  const normalized = removeIpv6Brackets(hostname).toLowerCase();
  return normalized === "localhost" || normalized === "::1" || normalized.startsWith("127.");
}

/**
 * 地址是否指向桌面端内置服务。它优先监听 57892，被占用时依次顺延到 57895（见 electron/main.js 的 getFreePort）；
 * 浏览器插件也只在这几个端口上自动查找桌面端，与 packages/nowen-clipper/src/lib/localChannel.ts 保持一致。
 */
export function isDesktopServiceUrl(url: string | null | undefined): boolean {
  return /^http:\/\/127\.0\.0\.1:5789[2-5]$/.test(normalizeServerBaseUrl(url));
}

/**
 * 目标是明文 HTTP 且不在本机时返回 true：密码、登录令牌和笔记正文都会以明文经过网络。
 * 本机回环地址（含 *.localhost）的流量不离开设备，不算在内。
 */
export function isUnencryptedRemoteServerUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== "http:") return false;
    const host = removeIpv6Brackets(hostname).toLowerCase();
    return !isLoopbackServerHostname(host) && !host.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** 判断显式主机名是否属于本机或局域网；公共域名/IP 不应触发 mDNS 发现。 */
export function isLanServerHostname(hostname: string): boolean {
  const normalized = removeIpv6Brackets(hostname).trim().replace(/\.$/, "").toLowerCase();
  if (!normalized) return false;
  if (isLoopbackServerHostname(normalized)) return true;
  if (normalized.endsWith(".local")) return true;

  const ipv4 = normalized.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((value) => value > 255)) return false;
    const [a, b] = octets;
    return a === 10
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168);
  }

  if (normalized.includes(":")) {
    return /^f[cd][0-9a-f]{2}:/.test(normalized) || /^fe[89ab][0-9a-f]:/.test(normalized);
  }

  // 无点的单标签主机名通常由局域网 DNS/hosts 解析，例如 nas、nowen-note。
  return !normalized.includes(".");
}

function authorityFromInput(value: string): string {
  const withoutScheme = value.replace(/^https?:\/\//i, "");
  const boundary = withoutScheme.search(/[/?#]/);
  return boundary >= 0 ? withoutScheme.slice(0, boundary) : withoutScheme;
}

/**
 * 用户常从 NAS 网络页复制 `240e:...::1/128`。/128 是网段前缀长度，
 * 不是 HTTP 路径。合法 IPv6 CIDR 会清掉；超过 128 的前缀直接判非法，
 * 避免静默请求到错误的 `/129` 路径。
 */
function stripIpv6CidrSuffix(value: string): { value: string; invalid: boolean } {
  const match = value.match(/^(.*)\/(\d{1,3})\/?$/);
  if (!match) return { value, invalid: false };

  const authority = authorityFromInput(match[1]);
  if (!looksLikeIpv6Authority(authority)) return { value, invalid: false };

  const prefix = Number(match[2]);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) {
    return { value: "", invalid: true };
  }
  return { value: match[1], invalid: false };
}

function splitAuthorityAndSuffix(value: string): { authority: string; suffix: string } {
  const boundary = value.search(/[/?#]/);
  if (boundary < 0) return { authority: value, suffix: "" };
  return { authority: value.slice(0, boundary), suffix: value.slice(boundary) };
}

function normalizeAuthority(authority: string): string {
  const trimmed = authority.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[")) return trimmed;
  return looksLikeIpv6Authority(trimmed) ? `[${trimmed}]` : trimmed;
}

/**
 * 在交给 WHATWG URL 之前修正裸 IPv6：
 *   240e:...::1       -> http://[240e:...::1]
 *   http://240e:...::1 -> http://[240e:...::1]
 *
 * IPv6 + 端口必须采用标准 `[IPv6]:port`。未加方括号时无法可靠区分
 * 最后一个 hextet 和端口，因此不会猜测端口。
 */
function prepareUrlInput(input: string): string {
  const cidr = stripIpv6CidrSuffix(input);
  if (cidr.invalid || !cidr.value) return "";
  const cleaned = cidr.value;

  const schemeMatch = cleaned.match(/^(https?):\/\/(.*)$/i);
  if (schemeMatch) {
    const { authority, suffix } = splitAuthorityAndSuffix(schemeMatch[2]);
    const normalizedAuthority = normalizeAuthority(authority);
    return normalizedAuthority
      ? `${schemeMatch[1].toLowerCase()}://${normalizedAuthority}${suffix}`
      : "";
  }

  const { authority, suffix } = splitAuthorityAndSuffix(cleaned);
  const normalizedAuthority = normalizeAuthority(authority);
  return normalizedAuthority ? `http://${normalizedAuthority}${suffix}` : "";
}

/**
 * 将用户输入归一化为 serverBaseUrl。
 * 支持域名、IPv4、裸/方括号 IPv6、端口和反向代理路径。
 */
export function normalizeServerBaseUrl(input: string | null | undefined): string {
  if (!input) return "";
  const raw = input.trim();
  if (!raw) return "";
  if (raw === "null" || raw === "undefined" || raw === "file://" || raw.startsWith("file:")) {
    return "";
  }

  const prepared = prepareUrlInput(raw);
  if (!prepared) return "";

  let url: URL;
  try {
    url = new URL(prepared);
  } catch {
    return "";
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  if (!url.hostname) return "";

  // url.host 会保留 IPv6 方括号和显式端口，不能再用 hostname 手动拼接。
  const protocol = url.protocol === "https:" ? "https" : "http";
  const pathPrefix = stripApiSuffix(url.pathname).replace(/\/+$/, "");
  return `${protocol}://${url.host}${pathPrefix}`;
}

/** 客户端身份由运行环境决定，不受服务器配置或当前页面路径影响。 */
export function isNativeClientRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const runtime = window as Window & { nowenDesktop?: { isDesktop?: boolean }; Capacitor?: { isNativePlatform?: () => boolean; platform?: string } };
  return window.location?.protocol === "file:"
    || window.location?.protocol === "capacitor:"
    || !!runtime.nowenDesktop?.isDesktop
    || !!runtime.Capacitor?.isNativePlatform?.()
    || (!!runtime.Capacitor?.platform && runtime.Capacitor.platform !== "web");
}

/**
 * Web 端被部署在反向代理子路径时，从当前页面地址推断 serverBaseUrl。
 * 原生客户端与 Electron 使用显式服务器地址，不走这里。
 */
export function inferBrowserServerBaseUrl(
  locationLike: Pick<Location, "protocol" | "origin" | "pathname"> | null =
    typeof window !== "undefined" ? window.location : null,
): string {
  if (!locationLike || !/^https?:$/.test(locationLike.protocol)) return "";

  let pathname = locationLike.pathname.replace(/\/+$/, "");
  const routeSuffix = pathname.match(/\/(?:share|notebook-share)\/[A-Za-z0-9_-]+$/)?.[0]
    || pathname.match(/\/issues(?:\/[A-Za-z0-9-]+)?$/)?.[0]
    || pathname.match(/\/apps\/[a-z0-9]+(?:[.-][a-z0-9]+)+\/[a-z][a-z0-9-]{0,63}$/)?.[0]
    || pathname.match(/\/apps\/(?:studio\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|personal\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|studio|dashboard|manage|discover)$/)?.[0]
    || (!locationLike.pathname.endsWith("/") ? pathname.match(/\/apps$/)?.[0] : "")
    // Pages of API V4 plugins; the part after the plugin id is the plugin's own and may be any depth.
    || pathname.match(/\/ext\/[a-z0-9]+(?:[.-][a-z0-9]+)+(?:\/.*)?$/)?.[0]
    || pathname.match(/\/(?:notes|mindmaps|sheets|excel)(?:\/[^/]+)?$/i)?.[0]
    || pathname.match(/\/public(?:\/[^/]+)?$/)?.[0]
    || pathname.match(STATIC_MODULE_ROUTE_SUFFIX_RE)?.[0]
    || "";
  if (routeSuffix) pathname = pathname.slice(0, -routeSuffix.length);
  if (!pathname || pathname === "/") return "";
  return normalizeServerBaseUrl(`${locationLike.origin}${pathname}`);
}

/** 把浏览器 pathname 转换为去除反代前缀后的应用内路由。 */
export function stripServerBasePath(pathname: string, serverBaseUrl: string): string {
  if (!serverBaseUrl) return pathname || "/";
  try {
    const basePath = new URL(serverBaseUrl).pathname.replace(/\/+$/, "");
    if (!basePath || basePath === "/") return pathname || "/";
    if (pathname === basePath) return "/";
    if (pathname.startsWith(`${basePath}/`)) return pathname.slice(basePath.length) || "/";
  } catch {
    // 无效地址交给调用方按原路径处理。
  }
  return pathname || "/";
}

export function isValidServerUrl(input: string | null | undefined): boolean {
  return normalizeServerBaseUrl(input) !== "";
}

/**
 * 反向代理路径候选。所有候选只在用户输入的同一 origin/path-prefix 下扩展，
 * 不跟随或构造第三方 hostname。
 */
export function buildServerPathCandidates(
  input: string | null | undefined,
): ServerPathCandidate[] {
  const serverBaseUrl = normalizeServerBaseUrl(input);
  if (!serverBaseUrl) return [];
  const wsBaseUrl = serverBaseUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
  const paths: Array<Pick<ServerPathCandidate, "mode" | "apiPath" | "websocketPath">> = [
    { mode: "standard", apiPath: "/api", websocketPath: "/ws" },
    { mode: "public-prefix", apiPath: "/public/api", websocketPath: "/public/ws" },
    { mode: "public-concat", apiPath: "/publicapi", websocketPath: "/publicws" },
  ];
  return paths.map((candidate) => ({
    ...candidate,
    serverBaseUrl,
    apiBaseUrl: `${serverBaseUrl}${candidate.apiPath}`,
    websocketUrl: `${wsBaseUrl}${candidate.websocketPath}`,
  }));
}

function normalizeCachedResolvedConnection(
  candidates: ServerPathCandidate[],
  parsed: Partial<ResolvedServerConnection> | null | undefined,
): ResolvedServerConnection | null {
  if (!parsed) return null;
  const apiCandidate = candidates.find((candidate) => (
    candidate.mode === parsed.mode
    && candidate.apiBaseUrl === parsed.apiBaseUrl
    && candidate.serverBaseUrl === parsed.serverBaseUrl
  ));
  const websocketCandidate = candidates.find((candidate) => (
    candidate.websocketUrl === parsed.websocketUrl
    && candidate.websocketPath === parsed.websocketPath
  ));
  if (!apiCandidate || !websocketCandidate) return null;
  return {
    ...apiCandidate,
    websocketUrl: websocketCandidate.websocketUrl,
    websocketPath: websocketCandidate.websocketPath,
    resolvedAt: typeof parsed.resolvedAt === "number" ? parsed.resolvedAt : 0,
  };
}

function readResolvedServerConnectionCache(): ResolvedServerConnectionCache {
  const empty: ResolvedServerConnectionCache = { version: 2, connections: {} };
  if (typeof localStorage === "undefined") return empty;
  try {
    const raw = localStorage.getItem(RESOLVED_SERVER_CONNECTION_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<ResolvedServerConnectionCache>;
    if (parsed?.version !== 2 || !parsed.connections || typeof parsed.connections !== "object") {
      return empty;
    }
    return { version: 2, connections: parsed.connections };
  } catch {
    return empty;
  }
}

function writeResolvedServerConnectionCache(cache: ResolvedServerConnectionCache): void {
  if (typeof localStorage === "undefined") return;
  try {
    const entries = Object.values(cache.connections)
      .filter((entry): entry is ResolvedServerConnection => (
        !!entry
        && typeof entry.serverBaseUrl === "string"
        && typeof entry.resolvedAt === "number"
      ))
      .sort((a, b) => b.resolvedAt - a.resolvedAt)
      .slice(0, MAX_RESOLVED_SERVER_CONNECTIONS);
    const connections: Record<string, ResolvedServerConnection> = {};
    for (const entry of entries) connections[entry.serverBaseUrl] = entry;
    localStorage.setItem(RESOLVED_SERVER_CONNECTION_KEY, JSON.stringify({
      version: 2,
      connections,
    }));
  } catch {
    // Restricted storage falls back to the standard path for the next request.
  }
}

function readResolvedServerConnection(
  input: string | null | undefined,
): ResolvedServerConnection | null {
  const candidates = buildServerPathCandidates(input);
  if (candidates.length === 0 || typeof localStorage === "undefined") return null;
  const serverBaseUrl = candidates[0].serverBaseUrl;

  const currentCache = readResolvedServerConnectionCache();
  const current = normalizeCachedResolvedConnection(
    candidates,
    currentCache.connections[serverBaseUrl],
  );
  if (current) return current;

  // v1 只保存一个服务器。首次读取时迁移到按 serverBaseUrl 分桶的 v2，避免
  // 桌面端多服务器/账号切换时后一个探测结果覆盖前一个服务器的代理兼容路径。
  try {
    const legacyRaw = localStorage.getItem(LEGACY_RESOLVED_SERVER_CONNECTION_KEY);
    if (!legacyRaw) return null;
    const legacy = normalizeCachedResolvedConnection(
      candidates,
      JSON.parse(legacyRaw) as Partial<ResolvedServerConnection>,
    );
    if (!legacy) return null;
    currentCache.connections[serverBaseUrl] = legacy;
    writeResolvedServerConnectionCache(currentCache);
    localStorage.removeItem(LEGACY_RESOLVED_SERVER_CONNECTION_KEY);
    return legacy;
  } catch {
    return null;
  }
}

export function cacheResolvedServerConnection(
  connection: Omit<ResolvedServerConnection, "resolvedAt"> | ResolvedServerConnection,
): void {
  if (typeof localStorage === "undefined") return;
  const candidates = buildServerPathCandidates(connection.serverBaseUrl);
  const apiCandidate = candidates.find((candidate) => (
    candidate.mode === connection.mode && candidate.apiBaseUrl === connection.apiBaseUrl
  ));
  const websocketCandidate = candidates.find((candidate) => (
    candidate.websocketUrl === connection.websocketUrl
  ));
  if (!apiCandidate || !websocketCandidate) return;

  const normalized: ResolvedServerConnection = {
    ...apiCandidate,
    websocketUrl: websocketCandidate.websocketUrl,
    websocketPath: websocketCandidate.websocketPath,
    resolvedAt: Date.now(),
  };
  const cache = readResolvedServerConnectionCache();
  cache.connections[normalized.serverBaseUrl] = normalized;
  writeResolvedServerConnectionCache(cache);
  try { localStorage.removeItem(LEGACY_RESOLVED_SERVER_CONNECTION_KEY); } catch { /* ignore */ }
}

export function clearResolvedServerConnection(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(RESOLVED_SERVER_CONNECTION_KEY);
    localStorage.removeItem(LEGACY_RESOLVED_SERVER_CONNECTION_KEY);
  } catch { /* ignore */ }
}

export function getConfiguredApiBaseUrl(input: string | null | undefined): string {
  const serverBaseUrl = normalizeServerBaseUrl(input);
  if (!serverBaseUrl) return "/api";
  return readResolvedServerConnection(serverBaseUrl)?.apiBaseUrl || `${serverBaseUrl}/api`;
}

export function getResolvedApiBaseUrl(input: string | null | undefined): string {
  return getConfiguredApiBaseUrl(getServerTransportUrl(normalizeServerBaseUrl(input)));
}

export function getResolvedWebSocketUrl(input: string | null | undefined): string {
  const candidates = buildServerPathCandidates(getServerTransportUrl(normalizeServerBaseUrl(input)));
  if (candidates.length === 0) return "";
  return readResolvedServerConnection(candidates[0].serverBaseUrl)?.websocketUrl
    || candidates[0].websocketUrl;
}

export function parseServerUrl(input: string | null | undefined): ServerAddressParts {
  const fallback: ServerAddressParts = { protocol: "http", host: "", port: "", path: "" };
  const normalized = normalizeServerBaseUrl(input);
  if (!normalized) return fallback;

  try {
    const url = new URL(normalized);
    return {
      protocol: url.protocol === "https:" ? "https" : "http",
      // Chromium/Node 对 IPv6 hostname 会保留 []；buildServerUrl 同时兼容带/不带括号。
      host: url.hostname,
      port: url.port || "",
      path: stripApiSuffix(url.pathname).replace(/\/+$/, ""),
    };
  } catch {
    return fallback;
  }
}

function normalizeHost(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  // 调用方偶尔把完整 URL 塞进 host；优先走统一解析，避免另一套 IPv6 规则。
  if (/^https?:\/\//i.test(trimmed)) {
    const normalized = normalizeServerBaseUrl(trimmed);
    if (!normalized) return "";
    try { return new URL(normalized).hostname; } catch { return ""; }
  }

  const cidr = stripIpv6CidrSuffix(trimmed);
  if (cidr.invalid || !cidr.value) return "";
  let value = cidr.value.replace(/^\/\//, "");
  const boundary = value.search(/[/?#]/);
  if (boundary >= 0) value = value.slice(0, boundary);

  if (value.startsWith("[")) {
    const close = value.indexOf("]");
    if (close < 0) return "";
    return value.slice(0, close + 1);
  }

  if (looksLikeIpv6Authority(value)) return formatServerHost(value);
  return value.replace(/:\d+$/, "");
}

function normalizePort(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return /^\d+$/.test(trimmed) ? trimmed : "";
}

export function buildServerUrl(parts: ServerAddressParts): string {
  const host = normalizeHost(parts.host);
  if (!host) return "";
  const port = normalizePort(parts.port);
  let base = `${parts.protocol}://${host}`;
  if (port) base += `:${port}`;
  const path = (parts.path || "").replace(/\/+$/, "");
  if (path) base += path.startsWith("/") ? path : `/${path}`;
  return normalizeServerBaseUrl(base);
}
