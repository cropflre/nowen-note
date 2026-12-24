import { getBaseUrl, type EmbeddedMcpStatus } from "./api";
import { fetchWithAuthRefresh, getAccessToken } from "./authSession";
import { getOfflineQueueStorageKey } from "./offlineScope";

export type McpClient = "claude-code" | "cursor" | "codex" | "workbuddy" | "codebuddy" | "trae-cn" | "qoder" | "kimi-code" | "qwen-code";
export const MCP_CLIENT_NAMES: Record<McpClient, string> = {
  workbuddy: "WorkBuddy", codebuddy: "CodeBuddy Code", "trae-cn": "TRAE 国内版", qoder: "Qoder",
  "kimi-code": "Kimi Code", "qwen-code": "Qwen Code（千问）",
  "claude-code": "Claude Code", cursor: "Cursor", codex: "Codex",
};
export const MCP_CLIENT_GROUPS: { id: "domestic" | "other"; label: string; clients: McpClient[] }[] = [
  { id: "domestic", label: "国内助手", clients: ["workbuddy", "codebuddy", "trae-cn", "qoder", "kimi-code", "qwen-code"] },
  { id: "other", label: "其他助手", clients: ["claude-code", "cursor", "codex"] },
];
const clientLocations: Record<McpClient, string> = {
  workbuddy: "~/.workbuddy/mcp.json",
  codebuddy: "CodeBuddy Code 的用户级 MCP 配置（先沿用已有且生效的 ~/.codebuddy/.mcp.json、~/.codebuddy/mcp.json 或 ~/.codebuddy.json；均不存在时才新建 ~/.codebuddy/.mcp.json）",
  "trae-cn": "TRAE 国内版的用户级 MCP 配置",
  qoder: "~/.qoder/settings.json",
  "kimi-code": "~/.kimi-code/mcp.json",
  "qwen-code": "~/.qwen/settings.json",
  "claude-code": "Claude Code 的用户级 MCP 配置", cursor: "~/.cursor/mcp.json", codex: "~/.codex/config.toml",
};
export interface McpNotebookOption {
  id: string; name: string; parentId: string | null; canWrite: boolean;
  /** 团队笔记本的工作区；个人空间与他人共享给我的笔记本为 null。 */
  workspaceId?: string | null; workspaceName?: string | null; shared?: boolean;
}
export interface SavedMcpConnection { id: string; name: string; expiresAt: string | null; revokedAt: string | null }
export interface McpConnection {
  id: string; token: string; url: string; client: McpClient; writable: boolean; expiresAt: string | null;
}

/** 消息保留中文便于日志排查；界面按 code 取多语言文案。 */
export type McpConnectionErrorCode =
  | "accountChanged" | "sessionExpired" | "forbidden" | "unavailable" | "invalidAddress" | "probeFailed"
  | "notNowen" | "toolsMissing" | "grantCheckFailed" | "noNotebook" | "invalidExpiry" | "credentialMissing"
  | "crossOriginBlocked";
export type McpProbeStage = "initialize" | "tools" | "grant";
export interface McpProbeResult {
  mode: "direct" | "server";
  protocolVersion?: string;
  toolCount?: number;
}
function validProbeStage(value: unknown): value is McpProbeStage {
  return value === "initialize" || value === "tools" || value === "grant";
}
function probeMetadata(protocolVersion: unknown, toolCount: unknown) {
  return typeof protocolVersion === "string" && /^\d{4}-\d{2}-\d{2}$/.test(protocolVersion)
    && typeof toolCount === "number" && Number.isSafeInteger(toolCount) && toolCount >= 1
    ? { protocolVersion, toolCount } : {};
}
export class McpConnectionError extends Error {
  constructor(readonly code: McpConnectionErrorCode, message: string, readonly stage?: McpProbeStage) {
    super(message);
    this.name = "McpConnectionError";
  }
}

export type McpNotebookSpaceKind = "personal" | "shared" | "workspace";
export interface McpNotebookSpace {
  /** personal、shared 或工作区 ID。 */
  key: string;
  kind: McpNotebookSpaceKind;
  workspaceName: string | null;
  /** 按父子顺序展开的笔记本，depth 用于缩进。 */
  notebooks: Array<McpNotebookOption & { depth: number }>;
}

function spaceKey(option: McpNotebookOption): string {
  return option.workspaceId || (option.shared ? "shared" : "personal");
}

/** 按「个人空间 / 与我共享 / 各团队」分组，组内保持服务端顺序并按父子关系缩进。 */
export function groupMcpNotebookOptions(options: McpNotebookOption[]): McpNotebookSpace[] {
  const groups = new Map<string, McpNotebookOption[]>();
  for (const option of options) groups.set(spaceKey(option), [...(groups.get(spaceKey(option)) || []), option]);
  const spaces = Array.from(groups, ([key, members]): McpNotebookSpace => {
    const ids = new Set(members.map((option) => option.id));
    const children = new Map<string | null, McpNotebookOption[]>();
    for (const option of members) {
      // 父笔记本不可授权（或不在同组）时，子笔记本作为该组的顶层显示。
      const parent = option.parentId && ids.has(option.parentId) ? option.parentId : null;
      children.set(parent, [...(children.get(parent) || []), option]);
    }
    const ordered: McpNotebookSpace["notebooks"] = [];
    const visit = (parent: string | null, depth: number) => {
      for (const option of children.get(parent) || []) {
        if (ordered.some((item) => item.id === option.id)) continue;
        ordered.push({ ...option, depth });
        visit(option.id, depth + 1);
      }
    };
    visit(null, 0);
    const kind: McpNotebookSpaceKind = key === "personal" ? "personal" : key === "shared" ? "shared" : "workspace";
    return { key, kind, workspaceName: kind === "workspace" ? members[0].workspaceName || null : null, notebooks: ordered };
  });
  const rank = { personal: 0, shared: 1, workspace: 2 };
  return spaces.sort((a, b) => rank[a.kind] - rank[b.kind]
    || (a.workspaceName || a.key).localeCompare(b.workspaceName || b.key));
}

/** 最小权限：默认只选中本人个人空间的笔记本，团队与共享笔记本必须主动勾选。 */
export function defaultMcpNotebookSelection(options: McpNotebookOption[]): string[] {
  return options.filter((option) => spaceKey(option) === "personal").map((option) => option.id);
}

export function isValidMcpExpiryDays(days?: number): boolean {
  return days === undefined || (Number.isSafeInteger(days) && days > 0
    && Number.isFinite(new Date(Date.now() + days * 86400_000).getTime()));
}

function endpoint(value: string): string {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
      || !url.pathname.endsWith("/mcp")) throw new McpConnectionError("invalidAddress", "连接地址有误，请联系管理员检查");
  return url.href;
}

export function buildMcpClientConfig(connection: McpConnection): string {
  const url = endpoint(connection.url);
  if (connection.client === "codex") {
    return `[mcp_servers.nowen-note]\nurl = ${JSON.stringify(url)}\nhttp_headers = { Authorization = ${JSON.stringify(`Bearer ${connection.token}`)} }`;
  }
  return JSON.stringify({ mcpServers: { "nowen-note": {
    ...(["claude-code", "codebuddy", "qoder"].includes(connection.client) ? { type: "http" } :
      connection.client === "workbuddy" ? { type: "streamableHttp" } : {}),
    ...(connection.client === "qwen-code" ? { httpUrl: url } : { url }),
    headers: { Authorization: `Bearer ${connection.token}` },
  } } }, null, 2);
}

/** For the user's explicit local-app install click; never fetch or log this URL. */
export function buildMcpInstallLink(connection: McpConnection): string | null {
  if (connection.client !== "cursor" && connection.client !== "trae-cn") return null;
  const config = JSON.stringify({ url: endpoint(connection.url), headers: { Authorization: `Bearer ${connection.token}` } });
  const encoded = btoa(Array.from(new TextEncoder().encode(config), byte => String.fromCharCode(byte)).join(""));
  const link = connection.client === "trae-cn" ? "trae-cn://trae.ai-ide/mcp-import?type=http&" : "cursor://anysphere.cursor-deeplink/mcp/install?";
  return `${link}name=nowen-note&config=${encodeURIComponent(encoded)}`;
}

export function buildCursorInstallLink(connection: McpConnection): string {
  return buildMcpInstallLink({ ...connection, client: "cursor" })!;
}

export function buildMcpAgentInstructions(connection: McpConnection): string {
  const client = MCP_CLIENT_NAMES[connection.client];
  const location = clientLocations[connection.client];
  return [
    `请帮我把 Nowen Note 连接到 ${client}，使用远程 HTTP MCP，无需安装 npm 包或本地 MCP 服务。`,
    `我已为这次连接选择笔记本并授予${connection.writable ? "查看、新建、修改和移入回收站" : "只读"}权限，服务端会强制限制访问范围，共享只读笔记仍不可修改。`,
    ...(connection.writable ? ["删除笔记前请先预览并征得我的明确确认，再按预览版本移入回收站，不得永久删除。"] : []),
    `请将下面的连接合并到 ${location}，保留现有配置和其他 MCP 服务。如需宿主确认或重载，请告诉我下一步。`,
    "如果已有同名但地址不同的连接，请先询问我，不要覆盖。",
    "配置包含专属授权，只保存到本机私有配置，不写入项目、版本库或日志，也不要在回复中复述密钥。", "",
    buildMcpClientConfig(connection), "",
    "完成后请实际连接 MCP 并调用 nowen_list_notebooks，只列出可访问的笔记本名称和所属空间（团队笔记本按 workspaceId 区分）。若当前环境不能修改配置或加载 MCP，请明确说明，不能声称已连接。",
  ].join("\n");
}

/** Captures server/account identity for the whole flow; credentials never enter an offline queue. */
export function createMcpConnectionSession() {
  const apiBase = getBaseUrl();
  const scope = getOfflineQueueStorageKey();
  const current = () => scope === getOfflineQueueStorageKey() && apiBase === getBaseUrl();
  const check = (signal?: AbortSignal) => {
    if (!current()) throw new McpConnectionError("accountChanged", "账号或服务器已切换，请重新创建连接");
    signal?.throwIfAborted();
  };
  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    check(init.signal ?? undefined);
    const token = getAccessToken();
    const response = await fetchWithAuthRefresh(`${apiBase}${path}`, {
      ...init, credentials: "include", cache: "no-store",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }, apiBase);
    check(init.signal ?? undefined);
    const body = await response.json();
    check(init.signal ?? undefined);
    if (!response.ok) {
      throw response.status === 401 ? new McpConnectionError("sessionExpired", "登录已失效，请重新登录")
        : response.status === 403 ? new McpConnectionError("forbidden", "当前账号没有连接权限，请联系管理员")
          : new McpConnectionError("unavailable", "暂时无法连接，请稍后重试");
    }
    return body as T;
  }
  const serverProbeErrorCodes = new Set<McpConnectionErrorCode>([
    "forbidden", "unavailable", "invalidAddress", "probeFailed", "notNowen", "toolsMissing", "grantCheckFailed",
  ]);
  async function probeViaServer(connection: McpConnection, signal: AbortSignal): Promise<McpProbeResult> {
    check(signal);
    const token = getAccessToken();
    const response = await fetchWithAuthRefresh(`${apiBase}/mcp/probe`, {
      method: "POST", signal, credentials: "include", cache: "no-store",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ token: connection.token }),
    }, apiBase);
    check(signal);
    let body: { ok?: unknown; mode?: unknown; publicUrl?: unknown; code?: unknown; stage?: unknown; protocolVersion?: unknown; toolCount?: unknown } | null = null;
    try { body = await response.json(); } catch { body = null; }
    check(signal);
    if (response.ok) {
      // A proxy login page or stale server configuration must not count as a verified connection.
      if (body?.ok !== true || body.mode !== "server" || typeof body.publicUrl !== "string") {
        throw new McpConnectionError("probeFailed", "连接检测失败，请检查服务地址或授权后重试");
      }
      if (endpoint(body.publicUrl) !== endpoint(connection.url)) {
        throw new McpConnectionError("invalidAddress", "连接地址有误，请联系管理员检查");
      }
      return { mode: "server", ...probeMetadata(body.protocolVersion, body.toolCount) };
    }
    if (response.status === 401) throw new McpConnectionError("sessionExpired", "登录已失效，请重新登录");
    if (response.status === 404) {
      throw new McpConnectionError("crossOriginBlocked", "当前页面地址与 AI 接入地址不同，浏览器拦截了跨地址检测。请改用 AI 接入地址所在域名打开页面后重试。");
    }
    if (typeof body?.code === "string" && serverProbeErrorCodes.has(body.code as McpConnectionErrorCode)) {
      throw new McpConnectionError(
        body.code as McpConnectionErrorCode,
        "连接检测失败，请检查服务地址或授权后重试",
        validProbeStage(body.stage) ? body.stage : undefined,
      );
    }
    if (response.status === 403) throw new McpConnectionError("forbidden", "当前账号没有连接权限，请联系管理员");
    throw new McpConnectionError("probeFailed", "连接检测失败，请检查服务地址或授权后重试");
  }
  async function probeDirect(targetUrl: string, token: string, signal: AbortSignal): Promise<McpProbeResult> {
    const call = async (stage: McpProbeStage, method: string, params: unknown, id: number) => {
      check(signal);
      try {
        const response = await fetch(targetUrl, {
          method: "POST", signal, redirect: "error", credentials: "omit", cache: "no-store",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json",
            Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-03-26" },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        });
        check(signal);
        const body = await response.json() as { result?: { protocolVersion?: unknown; serverInfo?: { name?: string }; tools?: { name?: string }[]; content?: unknown; isError?: boolean }; error?: unknown } | null;
        check(signal);
        if (!response.ok || !body || body.error) throw new Error("invalid MCP response");
        return body.result;
      } catch {
        check(signal);
        throw new McpConnectionError("probeFailed", "连接检测失败，请检查服务地址或授权后重试", stage);
      }
    };
    const initialized = await call("initialize", "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "nowen-quick-connect", version: "1" } }, 1);
    if (initialized?.serverInfo?.name !== "nowen-note") throw new McpConnectionError("notNowen", "这个地址不是 Nowen Note MCP 服务", "initialize");
    const listing = await call("tools", "tools/list", {}, 2);
    if (!Array.isArray(listing?.tools) || !listing.tools.some(tool => tool?.name === "nowen_list_notebooks")) throw new McpConnectionError("toolsMissing", "服务尚未提供笔记工具", "tools");
    const result = await call("grant", "tools/call", { name: "nowen_list_notebooks", arguments: {} }, 3);
    if (!Array.isArray(result?.content) || result.isError) throw new McpConnectionError("grantCheckFailed", "笔记本授权检测未通过，请检查所选范围", "grant");
    return { mode: "direct", ...probeMetadata(initialized.protocolVersion, listing.tools.length) };
  }
  async function probe(connection: McpConnection, signal: AbortSignal): Promise<McpProbeResult> {
    const targetUrl = endpoint(connection.url);
    const targetOrigin = new URL(targetUrl).origin;
    const hasWindow = typeof window !== "undefined";
    const apiOrigin = hasWindow ? new URL(apiBase, window.location.href).origin : new URL(apiBase).origin;
    const pageProtocol = hasWindow ? window.location.protocol : "https:";
    const pageOrigin = hasWindow ? window.location.origin : apiOrigin;
    const isHttpPage = pageProtocol === "http:" || pageProtocol === "https:";
    // 浏览器访问地址与 MCP publicUrl 不同源（例如通过内网 IP 访问公网配置的实例，或在原生壳子内）时，
    // 浏览器直连会被 CSP connect-src 'self' 及 /mcp 的 Origin 校验拦截，改由同源服务端完成探测。
    if (hasWindow && (!isHttpPage || apiOrigin !== targetOrigin)) {
      return await probeViaServer(connection, signal);
    }
    try {
      return await probeDirect(targetUrl, connection.token, signal);
    } catch (caught) {
      if (signal.aborted || !current()) throw caught;
      const shouldFallback = hasWindow && pageOrigin !== targetOrigin
        && (!(caught instanceof McpConnectionError) || caught.code === "probeFailed");
      if (!shouldFallback) throw caught;
      return await probeViaServer(connection, signal);
    }
  }
  return {
    current,
    status: (signal: AbortSignal) => request<EmbeddedMcpStatus>("/mcp", { signal }),
    consent: (input: { request: string; userId: string; approved: boolean; writableIds: string[]; notebookIds: string[]; extendedRead?: boolean }, signal: AbortSignal) =>
      request<{ redirect: string }>("/mcp/oauth/consent", { method: "POST", body: JSON.stringify(input), signal, redirect: "error" }),
    list: async (signal?: AbortSignal) => {
      const result = await request<{ tokens: SavedMcpConnection[] }>("/tokens", { signal });
      return result.tokens.filter(value => value.name.startsWith("MCP · ") && !value.revokedAt
        && (!value.expiresAt || Date.parse(value.expiresAt) > Date.now()));
    },
    notebooks: (signal?: AbortSignal) => request<{ notebooks: McpNotebookOption[] }>("/tokens/notebook-options", { signal }),
    enable: (settings: Pick<EmbeddedMcpStatus, "enabled" | "allowWrite" | "publicUrl">, signal?: AbortSignal) =>
      request<EmbeddedMcpStatus>("/mcp", { method: "PUT", body: JSON.stringify(settings), signal }),
    create: async (input: { client: McpClient; notebooks: Pick<McpNotebookOption, "id" | "canWrite">[]; writable: boolean; url: string; expiresInDays?: number }, signal?: AbortSignal): Promise<McpConnection> => {
      const url = endpoint(input.url);
      if (!input.notebooks.length) throw new McpConnectionError("noNotebook", "请至少选择一个笔记本");
      if (!isValidMcpExpiryDays(input.expiresInDays)) throw new McpConnectionError("invalidExpiry", "有效期请填写有效的正整数天数，留空为永久");
      const notebooks = [...new Map(input.notebooks.map(book => [book.id, book])).values()];
      const created = await request<{ id: string; token: string; expiresAt: string | null }>("/tokens", {
        method: "POST", signal, body: JSON.stringify({
          name: `MCP · ${MCP_CLIENT_NAMES[input.client]}`, resourceMode: "restricted",
          ...(input.expiresInDays === undefined ? { expiresAt: null } : { expiresInDays: input.expiresInDays }),
          scopes: ["notes:read", "notebooks:read", ...(input.writable ? ["notes:write"] : [])],
          notebookResources: notebooks.map(book => ({ notebookId: book.id, permission: input.writable && book.canWrite ? "write" : "read", includeDescendants: false })),
        }),
      });
      if (!created.id || !created.token?.startsWith("nkn_")) throw new McpConnectionError("credentialMissing", "未能获取连接授权，请在授权管理中检查后重试");
      return { id: created.id, token: created.token, expiresAt: created.expiresAt, url, client: input.client, writable: input.writable };
    },
    revoke: async (id: string, signal?: AbortSignal) => {
      await request(`/tokens/${encodeURIComponent(id)}`, { method: "DELETE", signal });
    },
    probe,
  };
}
