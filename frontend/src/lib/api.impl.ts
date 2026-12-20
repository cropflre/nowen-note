import type { RoundTripPackagePreview } from "./roundTripImportReview";
import { getEffectiveTimeZone, getEffectiveTzOffsetForApi } from "./dateTime";
import { readAiProvenance } from "./aiContentProvenance";
import type { AssetFilters, AssetTag, AssetSmartFolder, AssetOrganization, AttachmentStorageDriver, SimilarImageResult, FileRenameItem } from "@/types";
import { getOfflineQueueStorageKey } from "./offlineScope";
import { notifyOtherDesktopTaskWindows } from "./desktopTaskEvents";
import { clearMobileTaskWidgetOnLogout } from "./mobileTaskWidgetEvents";
import { withConversionRequestLease } from "./encryptedNotes/conversionBarrier";
import { ConversionCleanupError } from "./encryptedNotes/conversionCoordination";
import type { EncryptionConversionPreflight } from "./encryptedNotes/conversionPreflight";
import type { HtmlAttachmentConvertRequest, HtmlAttachmentConvertResponse } from "./htmlAttachmentNotesApi";
import type { BranchTaskRequest } from "./diagram/branchTasks";
import { withEncryptedBlocksSupport } from "./encryptedNotes/blockDocument";
import type { WorkspaceIssue, WorkspaceIssueDetail, IssueActivity, IssueListResponse, NotificationListResponse } from "@/types/workspaceIssues";
import { Notebook, NotebookMember, NotebookShareLink, Note, NoteListItem, Tag, SearchResult, User, UserPublicInfo, Task, TaskStats, TaskFilter, CustomFont, MindMap, MindMapListItem, Diary, DiaryAttachmentItem, DiaryMediaItem, DiaryTimeline, DiaryStats, Share, ShareInfo, SharedNoteContent, NoteVersion, ShareComment, NoteCommentListResponse, Workspace, WorkspaceAdminItem, WorkspaceMember, WorkspaceInvite, WorkspaceGroup, WorkspaceActivityCategory, WorkspaceActivityResponse, WorkspaceRole, WorkspaceFeatures, FileItem, FileDetail, FileListResponse, FileStats, FileSortKey, FileCategory, FileFilter, FileMyUploadsRef } from "@/types";
import { TASK_REMINDER_SYNC_EVENT, type TaskReminderScheduleItem } from "@/lib/taskNotificationSchedule";

export type TaskMutationResponse = { task: Task; generatedTask: Task | null };

export interface YjsSubdocumentManifest {
  rootGuid: string;
  generation: number;
  structureVersion: number;
  sections: Array<{
    id: string;
    guid: string;
    startBlock: number;
    endBlock: number;
  }>;
}

export interface YjsSubdocumentUpdateResult {
  success: boolean;
  content: string;
  contentText: string;
  sectionGuid: string;
  version: number;
  generation: number;
  structureVersion: number;
}
import {
  shouldEnqueue as _shouldEnqueue,
  enqueue as _enqueue,
  inferMutationType as _inferMutationType,
  extractNoteId as _extractNoteId,
  generateLocalNoteId,
  discardNoteQueueItems,
} from "@/lib/offlineQueue";
import {
  readNotebooks as _readNotebooks,
  readNotesList as _readNotesList,
  readNotesPage,
  readTags as _readTags,
  readNote as _readNote,
} from "@/lib/offlineRead";

import {
  buildServerPathCandidates as _buildServerPathCandidates,
  cacheResolvedServerConnection as _cacheResolvedServerConnection,
  clearResolvedServerConnection as _clearResolvedServerConnection,
  getConfiguredApiBaseUrl as _getConfiguredApiBaseUrl,
  getResolvedApiBaseUrl as _getResolvedApiBaseUrl,
  inferBrowserServerBaseUrl as _inferBrowserServerBaseUrl,
  isNativeClientRuntime,
  normalizeServerBaseUrl as _normalizeBase,
  type ProxyCompatibilityMode,
  type ServerPathCandidate,
} from "@/lib/serverUrl";
import { withShareSessionHeader } from "@/lib/shareSession";
import { diaryAttachmentPath, rememberDiaryAccessUrls } from "./diaryMediaAccess";
import { clearFolderUnlockTokens, folderUnlockRequestHeaders } from "@/lib/knowledgeTreePassword";
import { getServerTransportUrl, rememberServerInstanceId } from "./serverEndpointState";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import { resolveUploadFetch, isNativeCapacitorUploadRuntime } from "@/lib/uploadRequest";
import { sameTurnRead } from "./sameTurnRead";
import { fileUploadProgressFetch } from "@/lib/fileUploadProgress";
import {
  registerAttachmentAccessUrls,
  resolveAttachmentAccessUrl,
} from "@/lib/noteAttachmentAccessBridge";
import {
  reportTransientNoteImageSource,
  stabilizeNoteMutationPayload,
} from "@/lib/noteContentPersistence";
import {
  clearAuthTokens,
  fetchWithAuthRefresh,
  getAccessToken,
  getRefreshToken,
  isSameAuthSession,
  storeAuthTokens,
} from "@/lib/authSession";
import {
  isAndroidNativeRuntime,
  isMobileLocalMode,
  MobileLocalModeRemoteRequestError,
  requestMobileAccountLogin,
} from "@/lib/mobileLocalMode";
import { MOBILE_SYNC_AUTH_REQUIRED_EVENT, shouldRetainNativeOfflineSession } from "./nativeOfflineSession";
import { persistNativeActiveSession } from "./nativeSessionPersistence";
import { createHttpRequestError, safeDiagnosticRequestTarget } from "./httpError";
import { classifyConnectionFailure, inspectAndroidServerTls, type ServerConnectionDiagnostic } from "./serverConnectionDiagnostics";

// 本模块所有显式携带 Authorization 的请求共享同一套 401 刷新与单飞锁；
// 公共请求不带 Authorization，authSession 会原样透传。
const fetch: typeof globalThis.fetch = (input, init) => {
  if (isMobileLocalMode()) {
    return Promise.reject(new MobileLocalModeRemoteRequestError(String(input)));
  }
  return fetchWithAuthRefresh(input, init, getBaseUrl());
};

function protectNoteMutationPayload<T extends Partial<Note>>(
  data: T,
  context: Record<string, unknown>,
): T {
  try {
    return withEncryptedBlocksSupport(stabilizeNoteMutationPayload(data));
  } catch (error) {
    reportTransientNoteImageSource(error, context);
    throw error;
  }
}

// 服务器地址管理
const SERVER_URL_KEY = "nowen-server-url";
export const SERVER_URL_CHANGED_EVENT = "nowen:server-url-changed";

function dispatchTaskReminderScheduleChanged(): void {
  if (typeof window === "undefined") return;
  queueMicrotask(() => window.dispatchEvent(new Event(TASK_REMINDER_SYNC_EVENT)));
}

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

function attachmentFolderScopeQuery(): string {
  const workspace = getCurrentWorkspace();
  return workspace === "personal" ? "" : `?workspaceId=${encodeURIComponent(workspace)}`;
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

async function nativeHttpFetch(fullUrl: string, init: RequestInit): Promise<Response> {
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

// ============================================================================
// SSE 流解析工具（专为 AI 流式接口设计）
// ----------------------------------------------------------------------------
// 为什么需要这个工具？
//   桌面 Chrome 上 fetch().body.getReader() 是真正的"逐 chunk 流"，每次拿到的
//   往往就是一行干净的 `data: {...}\n`，按 \n 拆行就够了。
//   但 Android WebView（System WebView 多个版本 + Capacitor Bridge）行为差异极大：
//     1) 可能直到响应整体结束才一次性把 body 喂回来
//     2) 可能在中间把多帧合并成一坨——表现为 reader.read() 一次返回
//        `data: {"t":"a"}\ndata: {"t":"b"}\n...` 但 \n 被剥成 \r\n / \r / 全没
//     3) 极端情况下 `data:` 前缀也丢了，整段就是 `{"t":"a"}{"t":"b"}{"t":"c"}`
//   截图里"AI 写作助手 · Markdown 格式化"出现的 `{"t":...}{"t":...}` 原样回显，
//   就是症状 (3) 命中——按行拆 + JSON.parse 整块失败 → 落到 catch 把原文塞进 UI。
//
// 设计：
//   1) parseSseChunks 接收一段累积的文本 buffer，返回（已抽出的 data 字符串数组，剩余 buffer）
//      - 同时支持 \n\n、\r\n\r\n（标准）以及 \n / \r\n（部分 server / 代理实现）作为事件边界
//   2) splitConcatenatedJson 把"多个 JSON 对象拼在一起"的字符串按对象拆开
//      —— 用大括号配平 + 字符串感知，比正则可靠
//   3) extractTextFromData 是"针对 AI chunk 的语义层"：
//      接收一段 data 文本，按 {t:"..."} 抽出文本片段；如果整段就是若干 JSON 串接，
//      也能正确逐个解析。无法解析为 JSON 时按"纯文本 chunk"（兼容老格式）处理。
// ----------------------------------------------------------------------------

/**
 * 把 buffer 按 SSE 事件边界切，返回完整事件的 data 内容数组 + 未消费 buffer。
 * 兼容多种行尾：\r\n\r\n（HTTP 标准）、\n\n（文本约定）、单 \n（WebView 合并）。
 */
function parseSseChunks(buffer: string): { events: string[]; rest: string } {
  // 先用"双换行"切事件；切不开就退化为"单换行"按行切
  // 这两条规则覆盖了绝大多数客户端实际收到的形式。
  const events: string[] = [];

  // 归一化 \r\n → \n，避免后面规则各写两份
  const norm = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // 优先按 \n\n 切（每个事件可能含多行 data）
  const parts = norm.split("\n\n");
  // 最后一段可能不完整（没遇到 \n\n），保留到 rest
  const rest = parts.pop() ?? "";

  for (const evt of parts) {
    // 一个事件可能是多行：data:xxx\ndata:yyy → 拼接
    const dataLines: string[] = [];
    for (const line of evt.split("\n")) {
      const ltrim = line.trimStart();
      if (ltrim.startsWith("data:")) {
        dataLines.push(ltrim.slice(5).trimStart());
      }
      // event: / id: / retry: / comment 行直接忽略
    }
    if (dataLines.length > 0) {
      events.push(dataLines.join("\n"));
    }
  }

  // 兜底：如果整段 buffer 一个 \n\n 都没出现（WebView 把分隔符吃光的最坏情况），
  // 但里面已经有完整的 `data:` 行——按单 \n 拆，凡是已经成行（后面跟着另一条 data:
  // 或 buffer 末尾出现完整 JSON）的都先吐出去；剩下不完整的留到 rest。
  // 简化策略：只有当 events 为空、且 rest 中含多个 "data:" 时，才走这个分支，
  // 把除最后一行之外的每条 data: 行都抽出来。
  if (events.length === 0 && (rest.match(/data:/g)?.length ?? 0) >= 2) {
    const lines = rest.split("\n");
    const last = lines.pop() ?? "";
    for (const line of lines) {
      const ltrim = line.trimStart();
      if (ltrim.startsWith("data:")) {
        events.push(ltrim.slice(5).trimStart());
      }
    }
    return { events, rest: last };
  }

  return { events, rest };
}

/**
 * 把一段"可能是多个 JSON 对象拼接"的文本，按顶层对象拆成数组。
 * 例：'{"t":"a"}{"t":"b"}{"t":"c"}' → ['{"t":"a"}','{"t":"b"}','{"t":"c"}']
 *
 * 用大括号深度计数；字符串内的 { } 不计入；处理转义。
 * 拆不出多个对象时返回 [input]，调用方按原样走 fallback。
 */
function splitConcatenatedJson(input: string): string[] {
  const s = input.trim();
  if (!s.startsWith("{") && !s.startsWith("[")) return [s];

  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let escape = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0 && start !== -1) {
        out.push(s.slice(start, i + 1));
        start = -1;
      }
    }
  }

  // 没成功拆出任何完整对象 / 多余尾巴：返回原串让上游用通用兜底
  if (out.length === 0) return [s];
  return out;
}

/**
 * 把一段 SSE data 文本解析成 0..N 个"内容片段"。
 *   - 标准帧：单个 {"t":"..."} → 返回 [t]
 *   - WebView 合并帧：多个 {...}{...}{...} 拼接 → 拆开后每个抽 t
 *   - 数组帧：[{id,title},...] → 通过 onArray 回调分发，不进文本流
 *   - 老格式 / 非 JSON / [DONE] → 调用方处理
 */
function extractContentChunks(
  data: string,
  onArray?: (arr: any[]) => void,
): string[] {
  if (data === "[DONE]") return [];
  const isControlObject = (value: unknown) =>
    !!value
    && typeof value === "object"
    && !Array.isArray(value)
    && typeof (value as { mode?: unknown }).mode === "string"
    && typeof (value as { t?: unknown }).t !== "string";

  // 直接试一次 JSON.parse；最常见的"一个 data: 一个对象"情况这里就直接搞定
  try {
    const parsed = JSON.parse(data);
    if (Array.isArray(parsed)) {
      onArray?.(parsed);
      return [];
    }
    if (parsed && typeof parsed === "object" && typeof parsed.t === "string") {
      return [parsed.t];
    }
    if (isControlObject(parsed)) {
      return [];
    }
  } catch {
    /* 落到下面继续尝试拆分 */
  }

  // 拼接的多对象 / 老格式纯文本
  const parts = splitConcatenatedJson(data);
  if (parts.length > 1) {
    const out: string[] = [];
    for (const p of parts) {
      try {
        const obj = JSON.parse(p);
        if (Array.isArray(obj)) {
          onArray?.(obj);
          continue;
        }
        if (obj && typeof obj === "object" && typeof obj.t === "string") {
          out.push(obj.t);
          continue;
        }
        if (isControlObject(obj)) {
          continue;
        }
        // 解析成功但不是预期结构，按文本兜底
        out.push(p);
      } catch {
        out.push(p);
      }
    }
    return out;
  }

  // 真正的纯文本老格式（无大括号 / 解析失败的单段）
  return [data];
}


/**
 * 把一个附件 URL（可能是相对路径，也可能是旧数据里的 /api/attachments/xxx）
 * 规范化成当前运行环境可访问的 URL。
 *
 * 为什么需要这个：
 *   - 后端写进笔记里的 attachment URL 是 `/api/attachments/<id>` 相对路径。
 *   - Web 端前端与后端同源时没问题；
 *   - 但原生 App / Capacitor / 某些把前端静态部署到独立域的场景，浏览器会
 *     把它解析到**前端自己的 origin**（capacitor://localhost、CDN 域等），
 *     请求打不到后端 → 图片一律 404 或返回 index.html 造成显示失败。
 *
 * 规则：
 *   - data: / blob: / http(s): 绝对 URL → 原样返回
 *   - 以 `/api/` 或 `api/` 开头 → 替换成 `${getServerUrl() || window.location.origin}/api/...`
 *   - 其他相对路径（历史的 `attachments/xxx`、或错误写法）→ 走 `${base}/${path}`
 *
 * 设计权衡：
 *   - 本函数是"渲染时兜底"，读取 localStorage 里的 serverUrl，因此调用方**不**
 *     需要把 serverUrl 写进 Tiptap content；历史笔记里的相对路径也可显示。
 *   - 也正因此，**不要**在上传成功时把绝对 URL 写回笔记——Electron 后端每次
 *     启动端口都可能变（见 electron/main.js getFreePort），把带 port 的 URL
 *     持久化到 notes.content 会让下次启动时所有图片全挂。相对路径 +
 *     渲染时动态补 origin 才是稳健策略。
 */
export function resolveAttachmentUrl(src: string | null | undefined): string {
  if (!src) return "";
  // 已经是绝对 URL 或 data / blob / file 协议时不补 origin；附件裸链仍需换成签名地址。
  if (/^(https?:|data:|blob:|file:|capacitor:)/i.test(src)) {
    return resolveAttachmentAccessUrl(src);
  }

  const server = getServerTransportUrl(getServerUrl()) || (typeof window !== "undefined" ? window.location.origin : "");
  const base = server.replace(/\/+$/, "");

  // 归一化：确保以 / 开头
  const normalized = src.startsWith("/") ? src : `/${src}`;
  if (normalized === "/api" || normalized.startsWith("/api/")) {
    return resolveAttachmentAccessUrl(`${getBaseUrl()}${normalized.slice(4)}`);
  }
  return resolveAttachmentAccessUrl(`${base}${normalized}`);
}

interface AttachmentAccessResponse {
  accessUrls?: Record<string, string>;
}

function registerAttachmentAccessResponse(payload: AttachmentAccessResponse | null | undefined): void {
  registerAttachmentAccessUrls(payload?.accessUrls);
}

/** 登记响应里附带的附件签名地址后原样返回响应。 */
async function withAttachmentAccess<T extends AttachmentAccessResponse | null | undefined>(pending: Promise<T>): Promise<T> {
  const payload = await pending;
  registerAttachmentAccessResponse(payload);
  return payload;
}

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

function getToken(): string | null {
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
  void import("./quickLogin")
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

async function request<T>(url: string, options?: RequestOptions): Promise<T> {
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
    !navigator.onLine &&
    _shouldEnqueue(url, method, new TypeError("offline"))
  ) {
    return handleOfflineEnqueue<T>(url, method, restOptions?.body as string | undefined, requestScope);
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
  const TIMEOUT_MS =
    // Read-only model calls need time to finish their bounded upstream request.
    /^\/files\/ai\/(?:preview|search)(?:\?|$)/.test(url)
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
    const buildHeaders = (includeConnId: boolean): HeadersInit => ({
      "Content-Type": "application/json",
      "Accept": "application/vnd.nowen.internal-note+json",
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
    } catch (firstErr: any) {
      if (!isCurrentRequestScope()) throw firstErr;
      // 兜底：当后端 CORS allowHeaders 没把 X-Connection-Id 加进白名单时，
      //   带它的请求会在 OPTIONS 预检阶段直接被浏览器/WebView 拦下，抛
      //   TypeError: Failed to fetch。一旦发生，剥离这个自定义 header 重试一次：
      //     - 如果重试成功 → 说明就是预检拦截，记一条 warn，本会话内停掉再次注入
      //       该 header（避免每次请求都白白跑两遍）；
      //     - 如果重试还是失败 → 真正的网络不可达，按原逻辑入队 / 抛错。
      //   只在 connId 存在时才尝试，否则跳过直接走原错误路径，避免无谓重试。
      if (connId) {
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
                return handleOfflineEnqueue<T>(url, method, restOptions?.body as string | undefined, requestScope);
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
              return handleOfflineEnqueue<T>(url, method, restOptions?.body as string | undefined, requestScope);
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
      window.location.reload();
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
 *   - createNote → 返回带临时 id 的假 Note
 *   - deleteNote → 返回 {}
 */
function handleOfflineEnqueue<T>(url: string, method: string, bodyStr: string | undefined, cacheScope: string): T {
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
  });

  // 派发自定义事件通知 UI（syncStatus = offline）
  window.dispatchEvent(new CustomEvent("nowen:offline-queued"));

  // Phase D: 离线写也要立刻反映到 localStore，否则用户离线创建的笔记
  //   在重启后会消失（offlineQueue 在 localStorage、笔记本身却没在 IDB 中）。
  //   动态 import 避免 syncEngine ↔ api 顶层循环。
  if (mutationType === "createNote" || mutationType === "updateNote") {
    const optimisticNote = {
      id: noteId,
      title: body?.title || "",
      content: body?.content || "",
      contentText: body?.contentText || "",
      version: body?.version || 1,
      updatedAt: new Date().toISOString(),
      ...body,
    };
    void import("@/lib/syncEngine").then((m) => m.cacheNoteContent(optimisticNote as unknown as Note, cacheScope)).catch(() => { });
  } else if (mutationType === "deleteNote") {
    void import("@/lib/localStore").then((m) => m.deleteNote(noteId)).catch(() => { });
  }

  // 构造乐观返回值
  if (mutationType === "createNote") {
    return {
      id: noteId,
      title: body?.title || "",
      content: body?.content || "",
      contentText: body?.contentText || "",
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...body,
    } as unknown as T;
  }
  if (mutationType === "deleteNote") {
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

type ImportNotePayload = {
  title: string;
  content: string;
  contentText: string;
  contentFormat?: "tiptap-json" | "markdown" | "html";
  createdAt?: string;
  updatedAt?: string;
  notebookName?: string;
  notebookPath?: string[];
};

type ImportNotesResponse = {
  success: boolean;
  count: number;
  notebookId: string;
  notebookIds?: string[];
  notes: any[];
  workspaceId?: string | null;
};

type SiyuanImportResult = ImportNotesResponse & {
  createdNoteIds?: string[];
  createdFolderIds?: string[];
  warnings?: string[];
  stats?: {
    syFiles: number;
    importedDocuments: number;
    assets: number;
    importedAssets: number;
    unresolvedAssets: number;
    unsupportedNodes?: Record<string, number>;
    parsedNotes?: number;
    createdNotes?: number;
    createdFolders?: number;
    createdAttachments?: number;
    failedNotes?: number;
  };
};

type SiyuanImportJob = {
  id: string;
  requestId: string;
  status: "queued" | "running" | "completed" | "failed";
  phase: string;
  message: string;
  progressCurrent: number | null;
  progressTotal: number | null;
  result: SiyuanImportResult | null;
  error: string | null;
  updatedAt: string;
};

type SiyuanImportRecovery = {
  requestId: string;
  jobId: string | null;
  baseUrl: string;
  filename: string;
  size: number;
  lastModified: number;
  workspaceId: string;
  targetNotebookId: string;
  contentFormat: "tiptap-json" | "markdown";
};

const SIYUAN_IMPORT_RECOVERY_KEY = "nowen-siyuan-import-recovery";
const SIYUAN_IMPORT_CREATE_RECOVERY_MS = 2 * 60_000;
const SIYUAN_IMPORT_STATUS_SILENCE_MS = 2 * 60_000;
const SIYUAN_IMPORT_MAX_WAIT_MS = 2 * 60 * 60_000;

function readSiyuanImportRecovery(): SiyuanImportRecovery | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(SIYUAN_IMPORT_RECOVERY_KEY) || "null") as SiyuanImportRecovery | null;
    return parsed?.requestId && parsed.baseUrl ? parsed : null;
  } catch {
    return null;
  }
}

function writeSiyuanImportRecovery(value: SiyuanImportRecovery): void {
  try { localStorage.setItem(SIYUAN_IMPORT_RECOVERY_KEY, JSON.stringify(value)); } catch {}
}

function clearSiyuanImportRecovery(requestId: string): void {
  const current = readSiyuanImportRecovery();
  if (!current || current.requestId !== requestId) return;
  try { localStorage.removeItem(SIYUAN_IMPORT_RECOVERY_KEY); } catch {}
}

const IMPORT_NOTES_MAX_BATCH_BODY_CHARS = 8 * 1024 * 1024;
const IMPORT_NOTES_MAX_BATCH_COUNT = 20;

function estimateImportNoteChars(note: ImportNotePayload): number {
  // 只做保守估算，避免为了估算大小又提前 JSON.stringify 整个大对象。
  let total = 256;
  total += note.title.length + note.content.length + note.contentText.length;
  total += (note.createdAt?.length || 0) + (note.updatedAt?.length || 0);
  total += note.notebookName?.length || 0;
  total += note.notebookPath?.reduce((sum, part) => sum + part.length + 8, 0) || 0;
  return total;
}

function splitImportNoteBatches(notes: ImportNotePayload[]): ImportNotePayload[][] {
  const batches: ImportNotePayload[][] = [];
  let current: ImportNotePayload[] = [];
  let currentChars = 512;

  for (const note of notes) {
    const noteChars = estimateImportNoteChars(note);
    const wouldOverflow =
      current.length > 0 &&
      (current.length >= IMPORT_NOTES_MAX_BATCH_COUNT ||
        currentChars + noteChars > IMPORT_NOTES_MAX_BATCH_BODY_CHARS);
    if (wouldOverflow) {
      batches.push(current);
      current = [];
      currentChars = 512;
    }
    current.push(note);
    currentChars += noteChars;
  }

  if (current.length > 0) batches.push(current);
  return batches;
}

function isInvalidStringLengthError(error: unknown): boolean {
  return error instanceof RangeError && /Invalid string length/i.test(error.message);
}

function isPayloadTooLargeError(error: unknown): boolean {
  const anyErr = error as { status?: number; message?: string } | null;
  if (anyErr?.status === 413) return true;
  const msg = anyErr?.message || "";
  return /\b413\b|payload too large|entity too large|request entity too large/i.test(msg);
}

async function postImportNoteBatchWithSplit(
  batch: ImportNotePayload[],
  postBatch: (batch: ImportNotePayload[]) => Promise<ImportNotesResponse>,
): Promise<ImportNotesResponse[]> {
  try {
    return [await postBatch(batch)];
  } catch (error) {
    if (batch.length > 1 && (isInvalidStringLengthError(error) || isPayloadTooLargeError(error))) {
      const mid = Math.ceil(batch.length / 2);
      return [
        ...(await postImportNoteBatchWithSplit(batch.slice(0, mid), postBatch)),
        ...(await postImportNoteBatchWithSplit(batch.slice(mid), postBatch)),
      ];
    }
    throw error;
  }
}

function mergeImportNoteResponses(results: ImportNotesResponse[]): ImportNotesResponse {
  const notebookIds = Array.from(new Set(results.flatMap((result) => result.notebookIds || [])));
  const notes = results.flatMap((result) => result.notes || []);
  return {
    success: results.every((result) => result.success),
    count: results.reduce((sum, result) => sum + (result.count || 0), 0),
    notebookId: results.find((result) => result.notebookId)?.notebookId || notebookIds[0] || "",
    notebookIds: notebookIds.length > 0 ? notebookIds : undefined,
    notes,
    workspaceId: results.find((result) => result.workspaceId !== undefined)?.workspaceId,
  };
}

async function requireTaskSeriesSupport(): Promise<void> {
  let capabilities: {taskRecurrenceLifecycle?:string};
  try { capabilities = await request("/tasks/recurrence/capabilities"); }
  catch (error) {
    if ((error as {status?:number})?.status !== 404) throw error;
    throw Object.assign(new Error("TASK_RECURRENCE_UNSUPPORTED"),{code:"TASK_RECURRENCE_UNSUPPORTED"});
  }
  if (capabilities.taskRecurrenceLifecycle !== "v1") throw Object.assign(new Error("TASK_RECURRENCE_UNSUPPORTED"),{code:"TASK_RECURRENCE_UNSUPPORTED"});
}

export interface DiaryMediaLimits {
  maxImages: number;
  maxVideos: number;
  maxImageBytes: number;
  maxVideoBytes: number;
  allowMixedImageVideo: boolean;
}

export interface EmbeddedMcpStatus {
  available: boolean;
  canManage: boolean;
  enabled: boolean;
  allowWrite: boolean;
  publicUrl: string;
}

/** 记下说说响应里的签名地址，原样返回。 */
function rememberDiaryAccess<T extends { accessUrls?: Record<string, string> }>(diary: T): T {
  rememberDiaryAccessUrls(diary?.accessUrls);
  return diary;
}

export const api = {
  mcp: {
    status: () => request<EmbeddedMcpStatus>("/mcp", { _skipOfflineQueue: true }),
    configure: (input: Pick<EmbeddedMcpStatus, "enabled" | "allowWrite" | "publicUrl">) =>
      request<EmbeddedMcpStatus>("/mcp", { method: "PUT", body: JSON.stringify(input), _skipOfflineQueue: true }),
  },
  agentLibrary: {
    request: <T>(workspaceId: string, path: string, method = "GET", body?: unknown) => request<T>(`/agent/library${path}?workspaceId=${encodeURIComponent(workspaceId)}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), _skipOfflineQueue: true }),
  },
  agentWorkflows: {
    reviseTasks: (workspaceId: string, id: string, input: { token: string; tasks: import("./agentWorkflow").AgentTaskDraft[] }) => request<import("./agentWorkflow").AgentWorkflow>(`/agent/workflows/${encodeURIComponent(id)}/tasks?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "POST", body: JSON.stringify(input), _skipOfflineQueue: true }),
    list: (workspaceId: string) => request<import("./agentWorkflow").AgentWorkflow[]>(`/agent/workflows?workspaceId=${encodeURIComponent(workspaceId)}`),
    create: (workspaceId: string, input: import("./agentWorkflow").AgentWorkflowInput) => request<{ id: string }>(`/agent/workflows?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "POST", body: JSON.stringify({ ...input, aiContentLabels: "v1" }), _skipOfflineQueue: true }),
    get: (workspaceId: string, id: string) => request<import("./agentWorkflow").AgentWorkflow>(`/agent/workflows/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`),
    action: (workspaceId: string, id: string, action: "approve" | "retry" | "cancel" | "reject", token?: string) => request<import("./agentWorkflow").AgentWorkflow>(`/agent/workflows/${encodeURIComponent(id)}/${action}?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "POST", body: JSON.stringify(token ? { token } : {}), _skipOfflineQueue: true }),
  },
  agent: {
    latest: (noteId: string) => request<import("./agentEdits").AgentRun | null>(`/agent/runs?noteId=${encodeURIComponent(noteId)}`),
    capabilities: () => request<{ enabled: boolean; toolCalling: string | boolean; aiContentLabels?: string }>("/agent/capabilities"),
    create: (input: { noteId: string; skillId?: string; instruction: string; selectedText?: string; content: string; format: string; version: number }) => request<{ id: string }>("/agent/runs", { method: "POST", body: JSON.stringify({ ...input, aiContentLabels: "v1" }) }),
    get: (id: string) => request<import("./agentEdits").AgentRun>(`/agent/runs/${encodeURIComponent(id)}`),
    approve: (id: string, token: string, snapshot: string) => request<import("./agentEdits").AgentProposal>(`/agent/runs/${encodeURIComponent(id)}/approve`, { method: "POST", body: JSON.stringify({ token, snapshot }) }),
    action: (id: string, action: "cancel" | "reject" | "receipt") => request<import("./agentEdits").AgentRun>(`/agent/runs/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" }),
  },
  trash: {
    list: (workspaceId: string) => request<{ items: import("@/features/trash/trashTypes").TrashItem[] }>(`/trash?workspaceId=${encodeURIComponent(workspaceId)}`),
    mutate: (workspaceId: string, action: "restore" | "permanent", ids: string[]) =>
      request<import("@/features/trash/trashTypes").TrashBatchResult>(`/trash/batch?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "POST", body: JSON.stringify({ action, ids }) }),
    empty: (workspaceId: string) => request<import("@/features/trash/trashTypes").TrashBatchResult>(`/trash?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "DELETE" }),
  },
  // 财务与资产中心（仅个人空间，金额为整数分）。写请求不进入离线队列：失败即提示，不假装成功。
  finance: (() => {
    const json = (body: unknown) => ({ body: JSON.stringify(body) });
    const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
      }
      const text = search.toString();
      return text ? `?${text}` : "";
    };
    type T = import("@/features/finance/financeTypes").FinanceTransaction;
    type A = import("@/features/finance/financeTypes").FinanceAsset;
    type Acc = import("@/features/finance/financeTypes").FinanceAccount;
    type Cat = import("@/features/finance/financeTypes").FinanceCategory;
    return {
      overview: (month: string, includeAssets: boolean, today: string) =>
        request<import("@/features/finance/financeTypes").FinanceOverview>(`/finance/overview${qs({ month, includeAssets, today })}`),
      accounts: () => request<Acc[]>("/finance/accounts"),
      createAccount: (data: Partial<Acc>) => request<Acc>("/finance/accounts", { method: "POST", ...json(data) }),
      updateAccount: (id: string, data: Partial<Acc>) => request<Acc>(`/finance/accounts/${encodeURIComponent(id)}`, { method: "PATCH", ...json(data) }),
      deleteAccount: (id: string) => request<{ success: boolean }>(`/finance/accounts/${encodeURIComponent(id)}`, { method: "DELETE" }),
      adjustAccount: (id: string, data: { actualBalanceCents: number; occurredOn?: string; note?: string }) =>
        request<{ transaction: T | null; account: Acc }>(`/finance/accounts/${encodeURIComponent(id)}/adjust`, { method: "POST", ...json(data) }),
      categories: () => request<Cat[]>("/finance/categories"),
      createCategory: (data: Partial<Cat>) => request<Cat>("/finance/categories", { method: "POST", ...json(data) }),
      updateCategory: (id: string, data: Partial<Cat>) => request<Cat>(`/finance/categories/${encodeURIComponent(id)}`, { method: "PATCH", ...json(data) }),
      deleteCategory: (id: string) => request<{ success: boolean }>(`/finance/categories/${encodeURIComponent(id)}`, { method: "DELETE" }),
      transactions: (filters: import("@/features/finance/financeTypes").FinanceTransactionFilters) =>
        request<T[]>(`/finance/transactions${qs({ ...filters })}`),
      createTransaction: (data: import("@/features/finance/financeTypes").FinanceTransactionInput) =>
        request<{ transaction: T; item: A | null }>("/finance/transactions", { method: "POST", ...json(data) }),
      updateTransaction: (id: string, data: Partial<import("@/features/finance/financeTypes").FinanceTransactionInput>) =>
        request<T>(`/finance/transactions/${encodeURIComponent(id)}`, { method: "PATCH", ...json(data) }),
      deleteTransaction: (id: string) => request<{ success: boolean }>(`/finance/transactions/${encodeURIComponent(id)}`, { method: "DELETE" }),
      assets: (filters: { status?: string; keyword?: string; today: string }) => request<A[]>(`/finance/assets${qs(filters)}`),
      asset: (id: string, today: string) =>
        request<import("@/features/finance/financeTypes").FinanceAssetDetail>(`/finance/assets/${encodeURIComponent(id)}${qs({ today })}`),
      createAsset: (data: import("@/features/finance/financeTypes").FinanceAssetInput & { id?: string }) =>
        request<A>("/finance/assets", { method: "POST", ...json(data) }),
      updateAsset: (id: string, data: Partial<import("@/features/finance/financeTypes").FinanceAssetInput>) =>
        request<A>(`/finance/assets/${encodeURIComponent(id)}`, { method: "PATCH", ...json(data) }),
      deleteAsset: (id: string) => request<{ success: boolean }>(`/finance/assets/${encodeURIComponent(id)}`, { method: "DELETE" }),
      sellAsset: (id: string, data: { soldPriceCents: number; soldOn: string; accountId?: string; note?: string }) =>
        request<{ item: A; transaction: T | null }>(`/finance/assets/${encodeURIComponent(id)}/sell`, { method: "POST", ...json(data) }),
      subscriptions: (filters: { kind?: string; status?: string; keyword?: string; withStats?: boolean; today?: string }) =>
        request<import("@/features/finance/financeTypes").FinanceSubscription[]>(
          `/finance/subscriptions${qs({
            kind: filters.kind,
            status: filters.status,
            keyword: filters.keyword,
            withStats: filters.withStats ? "1" : undefined,
            today: filters.today,
          })}`,
        ),
      subscription: (id: string, today?: string) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionDetail>(
          `/finance/subscriptions/${encodeURIComponent(id)}${qs({ today })}`,
        ),
      createSubscription: (data: import("@/features/finance/financeTypes").FinanceSubscriptionInput, today?: string) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionDetail>(
          `/finance/subscriptions${qs({ today })}`,
          { method: "POST", ...json(data) },
        ),
      updateSubscription: (
        id: string,
        data: Partial<import("@/features/finance/financeTypes").FinanceSubscriptionInput>,
        today?: string,
      ) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionDetail>(
          `/finance/subscriptions/${encodeURIComponent(id)}${qs({ today })}`,
          { method: "PATCH", ...json(data) },
        ),
      deleteSubscription: (id: string) =>
        request<{ success: boolean }>(`/finance/subscriptions/${encodeURIComponent(id)}`, { method: "DELETE" }),
      subscriptionCandidates: (options?: { today?: string; includeStopped?: boolean; minCount?: number }) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionCandidatesResponse>(
          `/finance/subscriptions/candidates${qs({
            today: options?.today,
            includeStopped: options?.includeStopped === false ? "0" : undefined,
            minCount: options?.minCount,
          })}`,
        ),
      importSubscriptionCandidates: (
        items: import("@/features/finance/financeTypes").FinanceSubscriptionInput[],
        today?: string,
      ) =>
        request<{
          created: import("@/features/finance/financeTypes").FinanceSubscriptionDetail[];
          createdCount: number;
        }>(`/finance/subscriptions/candidates/import${qs({ today })}`, {
          method: "POST",
          ...json({ items }),
        }),
      renewSubscription: (
        id: string,
        data: import("@/features/finance/financeTypes").FinanceSubscriptionRenewInput,
        today?: string,
      ) =>
        request<{
          subscription: import("@/features/finance/financeTypes").FinanceSubscriptionDetail;
          payment: import("@/features/finance/financeTypes").FinanceSubscriptionPayment;
          transaction: T | null;
        }>(`/finance/subscriptions/${encodeURIComponent(id)}/renew${qs({ today })}`, { method: "POST", ...json(data) }),
      subscriptionPayments: (id: string) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionPayment[]>(
          `/finance/subscriptions/${encodeURIComponent(id)}/payments`,
        ),
      subscriptionMatches: (id: string) =>
        request<import("@/features/finance/financeTypes").FinanceSubscriptionMatch[]>(
          `/finance/subscriptions/${encodeURIComponent(id)}/matches`,
        ),
      previewImport: async (
        file: File,
        options: { source?: string; accountId?: string; accountRef?: string } = {},
      ) => {
        const token = getToken();
        const form = new FormData();
        form.append("file", file);
        if (options.source) form.append("source", options.source);
        if (options.accountId) form.append("accountId", options.accountId);
        if (options.accountRef) form.append("accountRef", options.accountRef);
        const res = await fetch(`${getBaseUrl()}/finance/import/preview`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || `HTTP ${res.status}`) as Error & { code?: string };
          if (data.code) err.code = data.code;
          throw err;
        }
        return data as import("@/features/finance/financeTypes").FinanceImportPreview;
      },
      commitImport: async (
        file: File,
        options: {
          source?: string;
          accountId?: string;
          accountRef?: string;
          autoCreateAccount?: boolean;
          accountName?: string;
          applyInitialBalance?: boolean;
        } = {},
      ) => {
        const token = getToken();
        const form = new FormData();
        form.append("file", file);
        if (options.source) form.append("source", options.source);
        if (options.accountId) form.append("accountId", options.accountId);
        if (options.accountRef) form.append("accountRef", options.accountRef);
        if (options.autoCreateAccount) form.append("autoCreateAccount", "true");
        if (options.accountName) form.append("accountName", options.accountName);
        if (options.applyInitialBalance !== undefined) {
          form.append("applyInitialBalance", options.applyInitialBalance ? "true" : "false");
        }
        const res = await fetch(`${getBaseUrl()}/finance/import/commit`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || `HTTP ${res.status}`) as Error & { code?: string };
          if (data.code) err.code = data.code;
          throw err;
        }
        return data as import("@/features/finance/financeTypes").FinanceImportCommitResult;
      },
      importBatches: () =>
        request<import("@/features/finance/financeTypes").FinanceImportBatch[]>("/finance/imports"),
      importStatementSummaries: (accountId?: string) =>
        request<import("@/features/finance/financeTypes").FinanceImportStatementSummary[]>(
          `/finance/imports/statements${qs({ accountId })}`,
        ),
      downloadImportRaw: async (id: string) => {
        const token = getToken();
        const res = await fetch(`${getBaseUrl()}/finance/imports/${encodeURIComponent(id)}/raw`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        return res.blob();
      },
      revertImportBatch: (id: string) =>
        request<{ batch: import("@/features/finance/financeTypes").FinanceImportBatch; revertedTransactionCount: number }>(
          `/finance/imports/${encodeURIComponent(id)}/revert`,
          { method: "POST" },
        ),
      exportCsv: async (type: "transactions" | "assets", params: Record<string, string | undefined>) => {
        const token = getToken();
        const res = await fetch(`${getBaseUrl()}/finance/export/csv${qs({ type, ...params })}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        return res.blob();
      },
    };
  })(),
  // Public (no auth required)
  getSiteSettingsPublic: async (): Promise<{
    site_title: string;
    site_favicon: string;
    site_share_footer_text?: string;
    site_share_page_width?: "standard" | "wide" | "full";
    site_share_banner_enabled?: boolean | string;
    site_share_banner_image?: string;
    site_icp_beian?: string;
    site_public_web_origin?: string;
    site_public_web_origin_source?: string;
    site_file_public_origin?: string;
    site_file_public_origin_source?: string;
    editor_font_family: string;
    // 功能开关（字符串 "true"/"false"，未写过时 DEFAULTS 保证为 "true"）
    feature_personal_export_enabled?: string;
    feature_personal_import_enabled?: string;
    // AI 对话归档的实例级开关；服务端未返回（旧版本）时视为关闭。
    feature_ai_memory_enabled?: string;
  }> => {
    const res = await fetch(`${getBaseUrl()}/settings`, { cache: "no-store" });
    if (!res.ok)
      return {
        site_title: "nowen-note",
        site_favicon: "",
        site_share_footer_text: "",
        site_share_page_width: "standard",
        site_share_banner_enabled: "false",
        site_share_banner_image: "",
        site_icp_beian: "",
        site_public_web_origin: "",
        site_public_web_origin_source: "current",
        site_file_public_origin: "",
        site_file_public_origin_source: "inherit",
        editor_font_family: "",
        feature_personal_export_enabled: "true",
        feature_personal_import_enabled: "true",
      };
    return res.json();
  },

  // ========== 版本信息（Public，无需 token） ==========
  //
  // 用途：
  //   - UpdateNotifier 周期性轮询 /api/version，与前端构建期注入的 __APP_VERSION__
  //     比对，不一致时弹"有新版本，点击刷新"横幅；
  //   - AboutPanel 展示"当前版本 / 服务器版本 / 最新 release"；
  //
  // 注意：与大多数公开端点（settings / register/config）一致，这里**不**走通用
  // request()——否则 401 时会误触发登出逻辑。失败统一 throw，让调用方自己决定
  // 是否降级到"显示 unknown"。
  getVersion: async (): Promise<{
    appVersion: string;
    schemaVersion: number | null;
    codeSchemaVersion: number | null;
    buildTime?: string;
    /**
     * 当前实例托管的前端 bundle 标识（入口 chunk 的 hashed 文件名）。
     * 存在即表示后端已经部署了"按 buildId 比对"的新方案；前端应优先用它
     * 与本地 bundle 的 buildId 比对，避免"只升后端没升前端"导致的刷新 loop。
     * 旧后端不返回此字段 → 前端降级到 appVersion 比对（向后兼容）。
     */
    frontendBuildId?: string;
    /**
     * 最低兼容客户端版本号（语义化版本字符串，例 "1.0.30"）。
     * 用于 Android 原生壳硬性升级引导：当 __APP_VERSION__ < minClientVersion
     * 时，前端展示不可关闭的"请下载新 APK"卡片，因为 WebView 内只刷 JS 解决
     * 不了原生 plugin 不兼容。Web / Electron 无视此字段（它们走各自的升级通道）。
     */
    minClientVersion?: string;
    serverInstanceId?: string;
  }> => {
    const serverUrl = getServerUrl();
    const configuredEndpoint = getServerTransportUrl(serverUrl) === serverUrl;
    const res = await fetch(`${getBaseUrl()}/version`);
    if (!res.ok) throw new Error(`版本信息获取失败: ${res.status}`);
    const version = await res.json();
    if (configuredEndpoint && typeof version?.serverInstanceId === "string") {
      rememberServerInstanceId(serverUrl, version.serverInstanceId);
    }
    return version;
  },

  // 取 GitHub 仓库最新 release（由后端做代理 + 60s 缓存，失败降级）。
  // 后端永远返回 200：成功 { available: true, ... }；失败 { available: false, reason }。
  getLatestRelease: async (): Promise<
    | {
      available: true;
      tag: string;
      version: string;
      name: string;
      htmlUrl: string;
      publishedAt: string;
      prerelease: boolean;
      draft: boolean;
      body?: string;
      // 资产列表：每条对应一个 GitHub release asset（exe/dmg/apk/fpk/upk 等）。
      // 后端从 GitHub API 整理后下发，前端在「下载客户端」面板里按文件名分类。
      assets: Array<{
        name: string;
        size: number;
        contentType: string;
        browserDownloadUrl: string;
      }>;
    }
    | { available: false; reason: string }
  > => {
    try {
      const res = await fetch(`${getBaseUrl()}/releases/latest`);
      if (!res.ok) return { available: false, reason: `HTTP ${res.status}` };
      return res.json();
    } catch (e) {
      return { available: false, reason: e instanceof Error ? e.message : String(e) };
    }
  },


  // Only returns R2 URLs if the server verified all ten manifest entries against
  // the current official GitHub release, including exact filename and size.
  getLatestReleaseMirror: async (): Promise<
    | { available: true; tag: string; assets: Array<{ name: string; size: number; downloadUrl: string }> }
    | { available: false; tag: string }
  > => {
    try {
      const res = await fetch(`${getBaseUrl()}/releases/latest/mirror`);
      if (!res.ok) return { available: false, tag: "" };
      return res.json();
    } catch {
      return { available: false, tag: "" };
    }
  },

  // User
  getMe: () => request<User>("/me"),
  claimOnboardingWelcome: () => request<{ noteId: string | null }>("/onboarding/welcome", {
    method: "POST",
    _skipOfflineQueue: true,
  }),
  getUserPreferences: () => request<{
    noteTitleAsAppTitle: boolean;
    outlineDefaultOpen: boolean;
    lockOnOpen: boolean;
    readingDensity: "cozy" | "compact";
    editorFontSize: 0 | 14 | 16 | 18 | 20 | 22 | 24;
    noteTypography?: import("./noteTypography").NoteTypography;
    showNoteListUpdatedTime: boolean;
    enableNoteTabs: boolean;
    markdownDefaultViewMode: "source" | "preview" | "split";
    remoteImagePasteMode?: "localize" | "ask" | "keep-remote";
    hiddenNavigationModules?: string[];
    hiddenTaskCenterModules?: string[];
    journalLockOnEntry?: boolean;
    showNoteListDividers?: boolean;
    showTemplateManagement?: boolean;
    codeBlockWordWrap?: boolean;
    hasPreferences?: boolean;
  }>("/user-preferences"),
  updateUserPreferences: (data: {
    noteTitleAsAppTitle: boolean;
    outlineDefaultOpen: boolean;
    lockOnOpen: boolean;
    readingDensity: "cozy" | "compact";
    editorFontSize: 0 | 14 | 16 | 18 | 20 | 22 | 24;
    noteTypography?: import("./noteTypography").NoteTypography;
    showNoteListUpdatedTime: boolean;
    enableNoteTabs: boolean;
    markdownDefaultViewMode: "source" | "preview" | "split";
    remoteImagePasteMode?: "localize" | "ask" | "keep-remote";
    hiddenNavigationModules?: string[];
    hiddenTaskCenterModules?: string[];
    journalLockOnEntry?: boolean;
    showNoteListDividers?: boolean;
    showTemplateManagement?: boolean;
    codeBlockWordWrap?: boolean;
  }) => request<{
    noteTitleAsAppTitle: boolean;
    outlineDefaultOpen: boolean;
    lockOnOpen: boolean;
    readingDensity: "cozy" | "compact";
    editorFontSize: 0 | 14 | 16 | 18 | 20 | 22 | 24;
    noteTypography?: import("./noteTypography").NoteTypography;
    showNoteListUpdatedTime: boolean;
    enableNoteTabs: boolean;
    markdownDefaultViewMode: "source" | "preview" | "split";
    remoteImagePasteMode?: "localize" | "ask" | "keep-remote";
    hiddenNavigationModules?: string[];
    hiddenTaskCenterModules?: string[];
    journalLockOnEntry?: boolean;
    showNoteListDividers?: boolean;
    showTemplateManagement?: boolean;
    codeBlockWordWrap?: boolean;
    hasPreferences?: boolean;
  }>("/user-preferences", { method: "PUT", body: JSON.stringify(data) }),

  // 用户搜索（所有已登录用户可用）
  searchUsers: (q?: string) => {
    const qs = q ? `?q=${encodeURIComponent(q)}` : "";
    return request<UserPublicInfo[]>(`/users/search${qs}`);
  },

  // 管理员 — 用户管理
  adminListUsers: (params?: { q?: string; role?: "admin" | "user"; status?: "active" | "disabled" }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set("q", params.q);
    if (params?.role) qs.set("role", params.role);
    if (params?.status) qs.set("status", params.status);
    const s = qs.toString();
    return request<User[]>(`/users${s ? `?${s}` : ""}`);
  },
  // H2: 敏感管理动作需 sudoToken；非敏感字段（仅 username/email/displayName）可留空。
  adminCreateUser: (
    data: { username: string; password: string; email?: string; displayName?: string; role?: "admin" | "user" },
    sudoToken?: string,
  ) => request<User>("/users", { method: "POST", body: JSON.stringify(data), sudoToken }),
  adminUpdateUser: (
    id: string,
    data: Partial<{
      username: string;
      email: string | null;
      displayName: string | null;
      role: "admin" | "user";
      isDisabled: boolean;
      /**
       * v6 per-user 开关：个人空间导出 / 导入。
       * 非高危字段——后端 PATCH /users/:id 对这两列不要求 sudo，也不 bump tokenVersion。
       */
      personalExportEnabled: boolean;
      personalImportEnabled: boolean;
    }>,
    sudoToken?: string,
  ) => request<User>(`/users/${id}`, { method: "PATCH", body: JSON.stringify(data), sudoToken }),
  adminResetUserPassword: (id: string, newPassword: string, sudoToken?: string) =>
    request<{ success: boolean }>(`/users/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify({ newPassword }),
      sudoToken,
    }),
  /**
   * 删除用户。
   *   - 不传 transferTo：原有语义，用户所有数据随 CASCADE 一起删掉
   *   - 传 transferTo：L3 数据转移，先把被删用户的笔记/工作区/标签/任务等 ownership
   *     迁到 transferTo 用户名下，再删除原账号（整个过程在一个事务里）
   */
  adminDeleteUser: (id: string, sudoToken?: string, transferTo?: string) => {
    const qs = transferTo ? `?transferTo=${encodeURIComponent(transferTo)}` : "";
    return request<{ success: boolean; transferred: boolean; moved?: Record<string, number> }>(
      `/users/${id}${qs}`,
      { method: "DELETE", sudoToken },
    );
  },
  /** L3: 删除预览——统计将被清理或转移的数据量，展示给管理员决策 */
  adminGetUserDataSummary: (id: string) =>
    request<{
      userId: string;
      username: string;
      notebooks: number;
      notes: number;
      tags: number;
      tasks: number;
      diaries: number;
      shares: number;
      ownedWorkspaces: number;
      workspaceMemberships: number;
      noteVersions: number;
      shareComments: number;
      attachments: number;
    }>(`/users/${id}/data-summary`),

  // 注册配置（公开读，管理员写）
  getRegisterConfig: async (baseUrlOverride?: string): Promise<{ allowRegistration: boolean }> => {
    const base = baseUrlOverride ? _getResolvedApiBaseUrl(baseUrlOverride) : getBaseUrl();
    const res = await fetch(`${base}/auth/register/config`);
    if (!res.ok) return { allowRegistration: true };
    return res.json();
  },
  updateRegisterConfig: (allowRegistration: boolean) =>
    request<{ allowRegistration: boolean }>("/auth/register/config", {
      method: "PUT",
      body: JSON.stringify({ allowRegistration }),
    }),

  // Notebooks
  getNotebooks: (workspaceId?: string) => {
    const ws = workspaceId ?? getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    // Phase C: 网络失败时回退到 localStore 缓存
    return _readNotebooks(() => request<Notebook[]>(`/notebooks${qs}`));
  },
  createNotebook: (data: Partial<Notebook>) => {
    // 自动带上当前工作区（除非数据里显式带了 workspaceId 或为个人空间）
    const currentWs = getCurrentWorkspace();
    const payload: any = { ...data };
    if (payload.workspaceId === undefined && currentWs && currentWs !== "personal") {
      payload.workspaceId = currentWs;
    }
    return request<Notebook>("/notebooks", { method: "POST", body: JSON.stringify(payload) });
  },
  updateNotebook: (id: string, data: Partial<Notebook>) => request<Notebook>(`/notebooks/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteNotebook: (id: string) => request(`/notebooks/${id}`, { method: "DELETE" }),
  reorderNotebooks: (items: { id: string; sortOrder: number }[]) =>
    request<{ success: boolean }>("/notebooks/reorder/batch", { method: "PUT", body: JSON.stringify({ items }) }),
  moveNotebook: (id: string, data: { parentId?: string | null; sortOrder?: number }) =>
    request<Notebook>(`/notebooks/${id}/move`, { method: "PUT", body: JSON.stringify(data) }),
  getSharedNotebooks: () => request<Notebook[]>("/notebooks/shared-with-me"),
  getNotebookMembers: (id: string) => request<NotebookMember[]>(`/notebooks/${id}/members`),
  addNotebookMember: (id: string, data: { userId: string; role: "editor" | "viewer" }) =>
    request<NotebookMember>(`/notebooks/${id}/members`, { method: "POST", body: JSON.stringify(data) }),
  updateNotebookMember: (id: string, userId: string, data: { role: "editor" | "viewer" }) =>
    request<{ success: boolean }>(`/notebooks/${id}/members/${userId}`, { method: "PATCH", body: JSON.stringify(data) }),
  removeNotebookMember: (id: string, userId: string) =>
    request<{ success: boolean }>(`/notebooks/${id}/members/${userId}`, { method: "DELETE" }),
  getNotebookShareLink: (id: string) => request<NotebookShareLink | null>(`/notebooks/${id}/share-link`),
  createNotebookShareLink: (id: string, data?: { role?: "editor" | "viewer"; expiresAt?: string | null; maxUses?: number | null }) =>
    request<NotebookShareLink>(`/notebooks/${id}/share-link`, { method: "POST", body: JSON.stringify(data || {}) }),
  updateNotebookShareLink: (
    id: string,
    data: { role?: "editor" | "viewer"; expiresAt?: string | null; enabled?: boolean; maxUses?: number | null; resetUses?: boolean; rotateToken?: boolean },
  ) => request<NotebookShareLink>(`/notebooks/${id}/share-link`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteNotebookShareLink: (id: string) =>
    request<{ success: boolean }>(`/notebooks/${id}/share-link`, { method: "DELETE" }),
  getNotebookShareInfo: (token: string) =>
    request<{
      id: string;
      notebookId: string;
      role: "editor" | "viewer";
      enabled: number;
      expiresAt: string | null;
      createdAt: string;
      maxUses: number | null;
      useCount: number;
      name: string;
      icon: string;
      color: string | null;
      ownerUsername: string;
      ownerDisplayName: string | null;
    }>(`/notebooks/share/${token}`),
  joinNotebookShareLink: (token: string) =>
    request<{ success: boolean; notebookId: string; role: "owner" | "editor" | "viewer" }>(
      `/notebooks/share/${token}/join`,
      { method: "POST" },
    ),

  // Notes
  // 旧服务端忽略 listPageSize 并返回完整数组，不能发送会被旧版截断的 limit。
  getNotesPage: async (params: { sortBy: string; sortOrder: string; pinnedFirst: boolean }, cursor?: string) => {
    const workspace = getCurrentWorkspace();
    const size = 150;
    const query = new URLSearchParams({
      sortBy: params.sortBy, sortOrder: params.sortOrder, pinnedFirst: params.pinnedFirst ? "1" : "0",
      listPageSize: String(size),
    });
    if (workspace !== "personal") query.set("workspaceId", workspace);
    if (cursor) query.set("pageAfter", cursor);
    return readNotesPage(async () => {
      const page = await request<NoteListItem[] | {
        items: NoteListItem[]; nextCursor: string | null;
      }>(`/notes?${query}`);
      return Array.isArray(page) ? { items: page, nextCursor: null } : page;
    }, { ...params, workspace, size }, cursor);
  },
  getNotes: (params?: Record<string, string>) => {
    // 个人空间不传 workspaceId，兼容未支持 "personal" 标识的旧服务端。
    const finalParams: Record<string, string> = { ...(params || {}) };
    const currentWorkspace = getCurrentWorkspace();
    if (!("workspaceId" in finalParams) && currentWorkspace !== "personal") {
      finalParams.workspaceId = currentWorkspace;
    }
    const query = new URLSearchParams(finalParams).toString();
    const qs = query ? `?${query}` : "";
    // Phase C: 网络失败 -> 本地缓存 + 在客户端复刻主要 filter
    //   只覆盖三个高频场景：notebookId / isFavorite / isTrashed；
    //   其他复杂 query（全文搜索 / sort / page 等）离线不支持，让上层报错。
    const offlineWorkspace = finalParams.workspaceId ?? currentWorkspace;
    const offlineFilter = (n: any): boolean => {
      const wsMatch = offlineWorkspace === "personal"
        ? !n.workspaceId
        : n.workspaceId === offlineWorkspace;
      if (!wsMatch) return false;
      if (finalParams.treeParentId) {
        const requestedParentId = finalParams.treeParentId === "root" ? null : finalParams.treeParentId;
        const recursiveRoot = requestedParentId === null && finalParams.includeDescendants !== "0";
        const cachedParentId = n.treeParentId !== undefined
          ? n.treeParentId
          : isRootDocumentNotebookId(n.notebookId)
            ? null
            : undefined;
        if (!recursiveRoot && cachedParentId !== requestedParentId) return false;
      } else if (finalParams.notebookId && n.notebookId !== finalParams.notebookId) {
        return false;
      }
      if (finalParams.isFavorite === "1" && !n.isFavorite) return false;
      if (finalParams.isTrashed === "1" && !n.isTrashed) return false;
      // 默认返回未在垃圾桶的（服务端默认过滤）
      if (finalParams.isTrashed !== "1" && n.isTrashed) return false;
      return true;
    };
    return _readNotesList(
      () => request<NoteListItem[]>(`/notes${qs}`),
      offlineFilter,
      finalParams.treeParentId ? undefined : finalParams.notebookId,
    );
  },
  getEncryptionConversionPreflight: (id: string) => request<EncryptionConversionPreflight>(
    `/notes/${encodeURIComponent(id)}/encryption-preflight`, { cache: "no-store" },
  ),
  getNote: (id: string) => _readNote(id, async () => {
    const cacheScope = getOfflineQueueStorageKey();
    const note = await request<Note>(`/notes/${id}`);
    // Phase C: \u6210\u529f\u62c9\u5230\u7b14\u8bb0\u6b63\u6587 \u2192 \u5199\u5165\u672c\u5730\u7f13\u5b58\uff0c\u4f9b\u540e\u7eed\u79bb\u7ebf\u6253\u5f00
    void import("@/lib/syncEngine").then((m) => m.cacheNoteContent(note, cacheScope)).catch(() => { });
    return note;
  }),
  /**
   * 轻量版笔记 GET：不返回 content / contentText，仅元数据（含 version）。
   *
   * 使用场景：
   *   - 乐观锁 409 冲突重试时只需要 latest version
   *   - optimisticLockApi.makeFetchLatestNoteVersion
   * 背景：
   *   notes.content 可能包含大量 base64 内联图片，完整 GET 一次可能传 10+ MB，
   *   还会阻塞后端事件循环。slim 避开所有重字段。
   *
   * 注意：返回对象里 content / contentText 为 undefined，不要直接赋给 activeNote
   * 否则编辑器会拿到空内容。只在"只用 version / 元数据"的路径使用。
   */
  getNoteSlim: (id: string) =>
    request<Partial<Note> & { id: string; version: number; title: string; updatedAt: string }>(
      `/notes/${id}?slim=1`,
    ),
  // BLOCK-LINKS-UI-01: 获取笔记的标题块列表（兼容旧菜单）
  getNoteHeadings: (id: string) =>
    request<{ headings: Array<{ blockId: string; level: number; text: string; order: number }> }>(
      `/notes/${id}/headings`,
    ),
  getNoteBlocks: (id: string, limit = 500) =>
    request<{ noteId: string; blocks: Array<{
      noteId: string;
      blockId: string;
      blockType: "heading" | "paragraph" | "listItem" | "taskItem" | "blockquote" | "codeBlock";
      parentBlockId: string | null;
      blockOrder: number;
      plainText: string;
      path: string;
      startOffset: number | null;
      endOffset: number | null;
    }> }>(`/blocks/note/${id}?limit=${limit}`),
  getBlock: (noteId: string, blockId: string) =>
    request<any>(`/blocks/${noteId}/${encodeURIComponent(blockId)}`),
  resolveNoteLink: (link: string) => withAttachmentAccess(
    request<any>(`/blocks/resolve?link=${encodeURIComponent(link)}`),
  ),
  /** HTML 附件转为独立笔记，并按需把源笔记里的附件链接换成摘要卡片或笔记链接。 */
  convertHtmlAttachmentsToNotes: (body: HtmlAttachmentConvertRequest) =>
    request<HtmlAttachmentConvertResponse>("/html-attachment-notes/convert", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getBlockBacklinks: (noteId: string, blockId: string) =>
    request<{ backlinks: any[] }>(`/blocks/${noteId}/${encodeURIComponent(blockId)}/backlinks`),
  getKnowledgeGraph: (noteId?: string) =>
    request<{ nodes: Array<{ id: string; title: string; notebookId: string }>; edges: any[] }>(
      `/blocks/graph${noteId ? `?noteId=${encodeURIComponent(noteId)}` : ""}`,
    ),
  createNote: (data: Partial<Note>) => {
    // Phase D: 客户端提前生成 UUID v4，后端接受。
    //   - 优点：离线创建不需要临时 ID + 后期映射；
    //   - 调用方依然可以显式传 id 覆盖（如导入场景）。
    const payload: Partial<Note> & { id?: string } = protectNoteMutationPayload(
      { ...data },
      { operation: "createNote" },
    );
    if (!payload.id) {
      payload.id = (typeof crypto !== "undefined" && (crypto as any).randomUUID)
        ? (crypto as any).randomUUID()
        : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}-4${Math.random().toString(16).slice(2, 5)}-${Math.random().toString(16).slice(2, 6)}-${Math.random().toString(16).slice(2, 14)}`;
    }
    return request<Note>("/notes", { method: "POST", body: JSON.stringify(payload) });
  },
  duplicateNote: (id: string, options?: { placement: "sibling" | "child" }) =>
    request<Note & {
      tags: Tag[];
      treeNodeId: string;
      treeParentId: string | null;
    }>(`/notes/${id}/duplicate`, {
      method: "POST",
      ...(options ? { body: JSON.stringify(options) } : {}),
    }),
  updateNote: (id: string, data: Partial<Note>) => {
    const cacheScope = getOfflineQueueStorageKey();
    const payload = protectNoteMutationPayload(data, { operation: "updateNote", noteId: id });
    const p = request<Note>(`/notes/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    // Phase D: 成功后同步本地缓存，保证离线重启后也能看到最新内容
    p.then((note) => {
      void import("@/lib/syncEngine").then((m) => m.cacheNoteContent(note, cacheScope)).catch(() => { });
    }).catch(() => { /* 失败不写入本地 */ });
    return p;
  },
  // Permanent deletion requires an explicit prior move to trash.
  deleteNote: (id: string) => request(`/notes/${id}/permanent`, { method: "DELETE" }),

  // BACKLINKS-02: 获取笔记的反向链接（哪些笔记引用了当前笔记）
  getBacklinks: (noteId: string, limit = 50) =>
    request<{
      backlinks: Array<{
        sourceNoteId: string;
        sourceBlockId: string | null;
        sourceNotebookId: string;
        title: string;
        updatedAt: string;
        linkText: string | null;
        linkType: "note" | "block";
        targetBlockId: string | null;
        excerpt: string | null;
      }>
    }>(
      `/notes/${noteId}/backlinks?limit=${limit}`
    ),
  getTrashSummary: () => {
    const currentWorkspace = getCurrentWorkspace();
    const qs = currentWorkspace !== "personal"
      ? `?workspaceId=${encodeURIComponent(currentWorkspace)}`
      : "";
    return request<{ count: number; skipped: number }>(`/notes/trash/summary${qs}`);
  },
  emptyTrash: () => {
    const currentWorkspace = getCurrentWorkspace();
    const qs = currentWorkspace !== "personal"
      ? `?workspaceId=${encodeURIComponent(currentWorkspace)}`
      : "";
    return request<{
      success: boolean;
      count: number;
      skipped: number;
      noteIds: string[];
      removedFiles?: number;
      /** 后端是否做了 WAL checkpoint（把 -wal 并回主文件并截断） */
      walTruncated?: boolean;
      /** 本次是否触发了 VACUUM（释放体量 >= 阈值时才做） */
      vacuumed?: boolean;
      /** 估算释放的字节数（笔记文本 + 附件 size 登记值） */
      freedBytesEstimate?: number;
    }>(`/notes/trash/empty${qs}`, { method: "DELETE" });
  },
  reorderNotes: (items: { id: string; sortOrder: number }[]) =>
    request<{ success: boolean }>("/notes/reorder/batch", { method: "PUT", body: JSON.stringify({ items }) }),
  /**
   * 搜索笔记（用于笔记引用）
   * 只返回当前用户有权限访问的笔记；传 workspaceId 时只在那个团队空间里找
   */
  searchNotes: async (query: string, limit: number = 10, workspaceId?: string | null): Promise<Array<{ id: string; title: string; notebookId: string; updatedAt: string }>> => {
    if (!query.trim()) return [];
    const params = new URLSearchParams();
    params.set("q", query.trim());
    if (workspaceId) params.set("workspaceId", workspaceId);
    const data = await request<any>(`/search?${params.toString()}`);
    // 后端返回数组或 { items: [...] }，兼容处理
    const items = Array.isArray(data) ? data : (data?.items || []);
    return items
      .filter((item: { resourceType?: string }) => item?.resourceType !== "mindmap" && item?.resourceType !== "sheet" && item?.resourceType !== "excel")
      .slice(0, limit)
      .map((item: { id: string; title: string; notebookId: string; updatedAt: string }) => ({
      id: item.id,
      title: item.title,
      notebookId: item.notebookId,
        updatedAt: item.updatedAt,
      }));
  },
  /**
   * 释放笔记的 Y.js 房间：销毁服务端内存 Doc，并清空 note_yupdates / note_ysnapshots。
   * MD→RTE 切换时调用，避免下次切回 MD 时恢复出"上次 MD 会话的旧 yDoc"。
   */
  releaseYjsRoom: (id: string) =>
    request<{ success: boolean }>(`/notes/${id}/yjs/release-room`, { method: "POST" }),
  getYjsSubdocumentManifest: (id: string) =>
    request<YjsSubdocumentManifest>(`/notes/${encodeURIComponent(id)}/yjs/subdocuments`),
  getYjsSubdocumentState: (id: string, sectionId: string) =>
    request<{ guid: string; stateBase64: string }>(
      `/notes/${encodeURIComponent(id)}/yjs/subdocuments/${encodeURIComponent(sectionId)}`,
    ),
  applyYjsSubdocumentUpdate: (id: string, sectionId: string, updateBase64: string, generation: number) =>
    request<YjsSubdocumentUpdateResult>(
      `/notes/${encodeURIComponent(id)}/yjs/subdocuments/${encodeURIComponent(sectionId)}`,
      { method: "POST", body: JSON.stringify({ updateBase64, generation }) },
    ),

  // Tags
  // -----------------------------------------------------------------
  // 与 notebooks / notes 一致的工作区隔离：
  //   - getTags 仅在工作区模式带 workspaceId；个人空间沿用服务端默认 scope
  //   - createTag 自动落到当前空间（除非调用方显式覆盖）
  //   - update / delete / attach 由后端按 tag.id 反查空间做 ACL，前端无需传
  getTags: (workspaceId?: string) => {
    const ws = workspaceId ?? getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    // Phase C: 网络失败时回退到 localStore 缓存
    return _readTags(() => request<Tag[]>(`/tags${qs}`));
  },
  createTag: (data: Partial<Tag> & { workspaceId?: string | null }) => {
    const payload: any = { ...data };
    if (payload.workspaceId === undefined) {
      const currentWs = getCurrentWorkspace();
      // 'personal' 不显式传，让后端按缺省走 NULL（个人空间）
      if (currentWs && currentWs !== "personal") {
        payload.workspaceId = currentWs;
      }
    }
    return request<Tag>("/tags", { method: "POST", body: JSON.stringify(payload) });
  },
  updateTag: (id: string, data: Partial<Tag>) => request<Tag>(`/tags/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteTag: (id: string) => request(`/tags/${id}`, { method: "DELETE" }),
  addTagToNote: (noteId: string, tagId: string) => request(`/tags/note/${noteId}/tag/${tagId}`, { method: "POST" }),
  removeTagFromNote: (noteId: string, tagId: string) => request(`/tags/note/${noteId}/tag/${tagId}`, { method: "DELETE" }),
  getNotesWithTag: (tagId: string, params?: Record<string, string>) => {
    const finalParams: Record<string, string> = { tagId, ...(params || {}) };
    const currentWorkspace = getCurrentWorkspace();
    if (!("workspaceId" in finalParams) && currentWorkspace !== "personal") {
      finalParams.workspaceId = currentWorkspace;
    }
    const qs = "?" + new URLSearchParams(finalParams).toString();
    return request<NoteListItem[]>(`/notes${qs}`);
  },
  // TAG-FILTER-MULTI-01: 多标签联合筛选
  getNotesWithTags: (tagIds: string[], params?: Record<string, string>) => {
    // RV1: 排序确保相同组合产生相同请求
    const sorted = [...tagIds].sort();
    const finalParams: Record<string, string> = {
      tagIds: sorted.join(","),
      tagMode: "and",
      ...(params || {}),
    };
    const currentWorkspace = getCurrentWorkspace();
    if (!("workspaceId" in finalParams) && currentWorkspace !== "personal") {
      finalParams.workspaceId = currentWorkspace;
    }
    const qs = "?" + new URLSearchParams(finalParams).toString();
    return request<NoteListItem[]>(`/notes${qs}`);
  },

  // Search
  search: (q: string) => {
    const params = new URLSearchParams();
    params.set("q", q);
    const workspaceId = getCurrentWorkspace();
    if (workspaceId !== "personal") params.set("workspaceId", workspaceId);
    return request<SearchResult[]>(`/search?${params.toString()}`);
  },

  // Tasks
  // Y3: 自动注入当前工作区——personal 不带，workspace 带 ?workspaceId=<uuid>。
  //   - getTasks / getTaskStats / createTask 三个"集合"接口注入 workspaceId；
  //   - getTask / updateTask / toggleTask / deleteTask 按 id 操作，后端按行自带的
  //     workspaceId 做 ACL，不需注入。
  getTasks: (filter?: TaskFilter, noteId?: string, projectId?: string, assigneeId?: string) => {
    const params = new URLSearchParams();
    if (filter && filter !== "all") params.set("filter", filter);
    params.set("timezone", getEffectiveTimeZone());
    if (noteId) params.set("noteId", noteId);
    if (projectId) params.set("projectId", projectId);
    if (assigneeId) params.set("assigneeId", assigneeId);
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return request<Task[]>(`/tasks${qs}`);
  },
  archiveTask: (id: string, archived = true) => request<{ success: boolean; affected: number }>(`/tasks/${id}/archive`, { method: "PATCH", body: JSON.stringify({ archived }) }),
  saveTaskAsNote: (id: string, data: { requestId: string; notebookId: string; title: string; description: string }) => request<Note>(`/tasks/${id}/note`, { method: "POST", body: JSON.stringify(data) }),
  getTask: (id: string) => request<Task>(`/tasks/${id}`),
  createTask: (data: Partial<Task>) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<Task>(`/tasks${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateTask: async (id: string, data: Partial<Task>) => {
    const result = await request<TaskMutationResponse>(`/tasks/${id}`, { method: "PUT", body: JSON.stringify(data) });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  reorderTasks: (items: { id: string; sortOrder: number }[]) =>
    request<{ success: boolean; affected: number }>("/tasks/reorder/batch", { method: "PUT", body: JSON.stringify({ items }) }),
  toggleTask: async (id: string) => {
    const result = await request<TaskMutationResponse>(`/tasks/${id}/toggle`, { method: "PATCH" });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  aiBreakdownTask: (id: string, lang?: string) => request<{ subtasks: { title: string; priority: number; dueDate: string | null; reason: string }[] }>(`/tasks/${id}/ai-breakdown`, { method: "POST", body: JSON.stringify({ lang }) }),
  stopTaskRecurrence: async (id: string) => {
    const result = await request<{ success: boolean; affected: number }>(`/tasks/${id}/recurrence/stop`, { method: "PATCH" });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  deleteTask: async (id: string, mode: "single" | "series" = "single") => {
    if (mode === "series") {
      await requireTaskSeriesSupport();
    }
    const result = await request(`/tasks/${id}${mode === "series" ? "?mode=series" : ""}`, { method: "DELETE" });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  batchTasks: async (ids: string[], action: "complete" | "delete") => {
    const result = await request<{ success: boolean; affected: number; generatedCount?: number }>(
      "/tasks/batch",
      { method: "POST", body: JSON.stringify({ ids, action }) },
    );
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  // Task projects
  getTaskProjects: () => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").TaskProject[]>(`/task-projects${qs}`);
  },
  createTaskProject: (data: { name: string; icon?: string; color?: string }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").TaskProject>(`/task-projects${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateTaskProject: (id: string, data: Partial<import("@/types").TaskProject>) =>
    request<import("@/types").TaskProject>(`/task-projects/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteTaskProject: (id: string) =>
    request(`/task-projects/${id}`, { method: "DELETE" }),
  // Task templates
  getTaskTemplates: () => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").TaskTemplate[]>(`/task-templates${qs}`);
  },
  createTaskTemplate: (data: { name: string; description?: string; icon?: string; color?: string; items: import("@/types").TaskTemplateItem[] }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").TaskTemplate>(`/task-templates${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateTaskTemplate: (id: string, data: Partial<import("@/types").TaskTemplate>) =>
    request<import("@/types").TaskTemplate>(`/task-templates/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteTaskTemplate: (id: string) =>
    request(`/task-templates/${id}`, { method: "DELETE" }),
  applyTaskTemplate: (id: string, options: { projectId?: string | null; parentId?: string | null; baseDate?: string | null }) =>
    request<{ createdTasks: any[]; count: number }>(`/task-templates/${id}/apply`, { method: "POST", body: JSON.stringify(options) }),

  // Task dependencies
  getTaskDependencies: (taskId?: string) => {
    const ws = getCurrentWorkspace();
    const params: string[] = [];
    if (ws && ws !== "personal") params.push("workspaceId=" + encodeURIComponent(ws));
    if (taskId) params.push("taskId=" + encodeURIComponent(taskId));
    const qs = params.length > 0 ? "?" + params.join("&") : "";
    return request<import("@/types").TaskDependency[]>(`/task-dependencies${qs}`);
  },
  createTaskDependency: (data: { predecessorTaskId: string; successorTaskId: string; type?: string }) => {
    return request<import("@/types").TaskDependency>("/task-dependencies", { method: "POST", body: JSON.stringify(data) });
  },
  deleteTaskDependency: (id: string) => {
    return request<{ success: boolean }>(`/task-dependencies/${id}`, { method: "DELETE" });
  },
  // Task reminders
  getTaskReminderSchedule: () =>
    request<{ reminders: TaskReminderScheduleItem[] }>("/task-reminders/schedule"),
  ackRecentReminders: (reminderIds: string[]) =>
    request<{ success: boolean; acked: number }>("/task-reminders/recent/ack", {
      method: "POST",
      body: JSON.stringify({ reminderIds }),
    }),
  getRecentReminders: (since: number) =>
    request<{ reminders: Array<{ reminderId: string; taskId: string; taskTitle: string; triggeredAt: number; type?: string }> }>(
      `/task-reminders/recent?since=${since}`
    ),
  getTaskReminders: (taskId: string) =>
    request<import("@/types").TaskReminder[]>(`/task-reminders/${taskId}`),
  createTaskReminder: async (taskId: string, offsetMinutes: number) => {
    const result = await request<import("@/types").TaskReminder>(`/task-reminders/${taskId}`, {
      method: "POST",
      body: JSON.stringify({ offsetMinutes }),
    });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  updateTaskReminder: async (reminderId: string, data: { offsetMinutes?: number; enabled?: boolean; snoozedUntil?: string | null }) => {
    const result = await request<import("@/types").TaskReminder>(`/task-reminders/${reminderId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  deleteTaskReminder: async (reminderId: string) => {
    const result = await request(`/task-reminders/${reminderId}`, { method: "DELETE" });
    dispatchTaskReminderScheduleChanged();
    return result;
  },
  getReminderOverview: (days?: number) => {
    const ws = getCurrentWorkspace();
    const params: string[] = [];
    if (ws && ws !== "personal") params.push(`workspaceId=${encodeURIComponent(ws)}`);
    if (days) params.push(`days=${days}`);
    const qs = params.length > 0 ? "?" + params.join("&") : "";
    return request<import("@/types").ReminderOverview>(`/task-reminders/overview${qs}`);
  },
  getTaskStats: () => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const timezone = encodeURIComponent(getEffectiveTimeZone());
    return request<TaskStats>(`/tasks/stats/summary${qs}${qs ? "&" : "?"}timezone=${timezone}`);
  },

  // Habits
  getHabits: (includeArchived = false, checkinDate?: string) => {
    const params = new URLSearchParams();
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    if (includeArchived) params.set("includeArchived", "1");
    if (checkinDate) params.set("checkinDate", checkinDate);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return request<import("@/types").Habit[]>(`/habits${qs}`);
  },
  createHabit: (data: { title: string; icon?: string; color?: string; sortOrder?: number }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<import("@/types").Habit>(`/habits${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateHabit: (id: string, data: Partial<import("@/types").Habit>) =>
    request<import("@/types").Habit>(`/habits/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  archiveHabit: (id: string, archived = true) =>
    request<import("@/types").Habit>(`/habits/${id}/archive`, { method: "PATCH", body: JSON.stringify({ archived }) }),
  deleteHabit: (id: string) =>
    request<{ success: boolean }>(`/habits/${id}`, { method: "DELETE" }),
  getHabitCheckins: (id: string, params?: { from?: string; to?: string }) => {
    const search = new URLSearchParams();
    if (params?.from) search.set("from", params.from);
    if (params?.to) search.set("to", params.to);
    const qs = search.toString() ? `?${search.toString()}` : "";
    return request<import("@/types").HabitCheckin[]>(`/habits/${id}/checkins${qs}`);
  },
  getHabitCheckinLog: (params?: { from?: string; to?: string; includeArchived?: boolean }) => {
    const search = new URLSearchParams();
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") search.set("workspaceId", ws);
    if (params?.from) search.set("from", params.from);
    if (params?.to) search.set("to", params.to);
    if (params?.includeArchived === false) search.set("includeArchived", "0");
    const qs = search.toString() ? `?${search.toString()}` : "";
    return request<import("@/types").HabitCheckinListItem[]>(`/habits/checkins${qs}`);
  },
  checkInHabit: (id: string, data: { status: import("@/types").HabitCheckinStatus; note?: string; checkinDate?: string }) =>
    request<import("@/types").HabitCheckin>(`/habits/${id}/checkins`, { method: "POST", body: JSON.stringify(data) }),
  getHabitStats: (includeArchived = false, checkinDate?: string) => {
    const params = new URLSearchParams();
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    if (includeArchived) params.set("includeArchived", "1");
    if (checkinDate) params.set("checkinDate", checkinDate);
    const qs = params.toString() ? `?${params.toString()}` : "";
    return request<import("@/types").HabitStats>(`/habits/stats${qs}`);
  },


  // Task calendar subscription (ICS feed)
  taskCalendarFeed: {
    get: () => request<{ feed: any }>(`/task-calendar/feed`),
    create: () => request<{ feed: any }>(`/task-calendar/feed`, { method: "POST" }),
    update: (data: { enabled?: boolean; includeCompleted?: boolean; includeDescription?: boolean; defaultAlarmMinutes?: number }) =>
      request<{ feed: any }>(`/task-calendar/feed`, { method: "PATCH", body: JSON.stringify(data) }),
    rotateToken: () => request<{ success: boolean }>(`/task-calendar/feed/rotate-token`, { method: "POST" }),
  },

  // Calendar ICS mirror export to S3
  calendarExportTargets: {
    list: () => request<{ targets: any[] }>(`/task-calendar/export-targets`),
    create: (data: {
      feedId: string;
      name?: string;
      enabled?: boolean;
      endpoint: string;
      region?: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      pathPrefix?: string;
      publicBaseUrl: string;
      forcePathStyle?: boolean;
    }) => request<{ target: any }>(`/task-calendar/export-targets`, { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: {
      name?: string;
      enabled?: boolean;
      endpoint?: string;
      region?: string;
      bucket?: string;
      accessKeyId?: string;
      secretAccessKey?: string;
      pathPrefix?: string;
      publicBaseUrl?: string;
      forcePathStyle?: boolean;
    }) => request<{ target: any }>(`/task-calendar/export-targets/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    delete: (id: string) => request<{ success: boolean }>(`/task-calendar/export-targets/${id}`, { method: "DELETE" }),
    test: (id: string) => request<{ ok: boolean; error?: string }>(`/task-calendar/export-targets/${id}/test`, { method: "POST" }),
    exportNow: (id: string) => request<{ success: boolean; publicUrl?: string; error?: string }>(`/task-calendar/export-targets/${id}/export-now`, { method: "POST" }),
  },

  // Folder sync (desktop only)
  folderSync: {
    importFile: (data: {
      filename: string;
      relativePath: string;
      sha256: string;
      targetNotebookId: string;
      contentText?: string;
      sourcePathHash: string;
      existingNoteId?: string;
    }) => request<{
      success: boolean;
      created: boolean;
      updated: boolean;
      skipped: boolean;
      noteId: string;
      sha256: string;
      reason?: string;
    }>(`/folder-sync/import-file`, { method: "POST", body: JSON.stringify(data) }),

    /** 导入附件文件（pdf/docx） */
    importAttachment: async (payload: {
      sourcePathHash: string;
      relativePath: string;
      filename: string;
      sha256: string;
      targetNotebookId: string;
      existingNoteId?: string;
      file: File | Blob;
    }) => {
      const token = getToken();
      const form = new FormData();
      form.append("file", payload.file);
      form.append("sourcePathHash", payload.sourcePathHash);
      form.append("relativePath", payload.relativePath);
      form.append("filename", payload.filename);
      form.append("sha256", payload.sha256);
      form.append("targetNotebookId", payload.targetNotebookId);
      if (payload.existingNoteId) form.append("existingNoteId", payload.existingNoteId);
      const res = await fetch(`${getBaseUrl()}/folder-sync/import-attachment`, {
        method: "POST",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      const data = await res.json() as {
        success: boolean; created: boolean; updated: boolean; skipped: boolean;
        noteId: string; attachmentId?: string; sha256: string;
        extracted?: boolean; extractedChars?: number; extractionTruncated?: boolean;
        extractionError?: string; noText?: boolean;
      };
      if (!res.ok) throw new Error((data as any).error || `HTTP ${res.status}`);
      return data;
    },

    checkDedup: (sourcePathHashes: string[]) =>
      request<Record<string, string>>(`/folder-sync/check-dedup`, { method: "POST", body: JSON.stringify({ sourcePathHashes }) }),
  },

  // Attachment folders
  attachmentFolders: {
    list: () => request<{ supported?: boolean; code?: string; folders: Array<{ id: string; name: string; parentId: string | null; fileCount: number; createdAt: string }> }>(`/attachment-folders${attachmentFolderScopeQuery()}`),
    create: (name: string, parentId?: string) =>
      request<{ id: string; name: string; parentId: string | null; fileCount: number }>(`/attachment-folders${attachmentFolderScopeQuery()}`, {
        method: "POST",
        body: JSON.stringify({ name, parentId }),
      }),
    rename: (id: string, name: string) =>
      request<{ id: string; name: string; parentId: string | null }>(`/attachment-folders/${id}${attachmentFolderScopeQuery()}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      }),
    move: (id: string, parentId: string | null) =>
      request<{ id: string; name: string; parentId: string | null }>(`/attachment-folders/${id}${attachmentFolderScopeQuery()}`, {
        method: "PATCH", body: JSON.stringify({ parentId }),
      }),
    remove: (id: string) =>
      request<{ success: boolean }>(`/attachment-folders/${id}${attachmentFolderScopeQuery()}`, { method: "DELETE" }),
  },

  // Security
  // 注意：后端在修改密码成功后会 bump tokenVersion，让其它端旧 token 立即失效，
  //      同时下发一张新 token 给当前请求方。前端必须把新 token 写回 localStorage，
  //      否则当前 tab 的下次请求会被当成"旧 token"拒绝。
  updateSecurity: async (data: {
    currentPassword: string;
    newUsername?: string;
    newPassword?: string;
    newEmail?: string | null;
    newDisplayName?: string | null;
  }) => {
    const res = await request<{ success: boolean; message: string; token?: string; refreshToken?: string }>(
      "/auth/change-password",
      { method: "POST", body: JSON.stringify(data) },
    );
    if (res.token) {
      storeAuthTokens({ token: res.token, refreshToken: res.refreshToken ?? null });
    }
    return res;
  },
  factoryReset: async (confirmText: string, sudoToken?: string) => {
    // factory-reset 同样会 bump tokenVersion 并下发新 token，必须更新本地存储，
    // 否则管理员当前 tab 会立刻收到 401 被踢下线。
    const res = await request<{ success: boolean; message: string; token?: string; refreshToken?: string; mustChangePassword?: boolean }>(
      "/auth/factory-reset",
      { method: "POST", body: JSON.stringify({ confirmText }), sudoToken },
    );
    if (res.token) {
      storeAuthTokens({ token: res.token, refreshToken: res.refreshToken ?? null });
    }
    return res;
  },

  /**
   * H2: 用当前密码换取短期 sudo token（有效期后端控制，目前 5 分钟）。
   * UI 层在触发敏感操作前先调用它；抛错时通常是密码错误或 429 限流。
   */
  requestSudoToken: (password: string) =>
    request<{ sudoToken: string; expiresIn: number }>("/auth/sudo", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),

  // ========== Phase 6: 2FA（TOTP）==========
  //
  // 前端 UI 流程：
  //   1. setup → 拿到 otpauthUri，显示二维码（或纯密钥）；
  //   2. 用户扫码后输入 6 位码 → activate，拿到 recoveryCodes（明文仅此一次）；
  //   3. disable 需要 sudoToken + 当前 6 位码（或 recovery code）；
  //   4. 登录第二步：LoginPage 拿着 ticket+code 走 /auth/2fa/verify（见 LoginPage）。

  getTwoFactorStatus: () =>
    request<{ enabled: boolean; enabledAt: string | null; recoveryCodesRemaining: number }>(
      "/auth/2fa/status",
    ),
  /** 生成 pending secret，返回 otpauth URI 和一张 5 分钟有效的 pending 令牌 */
  setupTwoFactor: () =>
    request<{ secret: string; otpauthUri: string; pending: string }>("/auth/2fa/setup", {
      method: "POST",
    }),
  /** 提交 pending 和扫码得到的 6 位 TOTP，启用 2FA 并返回明文恢复码 */
  activateTwoFactor: (pending: string, code: string) =>
    request<{ success: boolean; recoveryCodes: string[] }>("/auth/2fa/activate", {
      method: "POST",
      body: JSON.stringify({ pending, code }),
    }),
  /** 关闭 2FA（需 sudo + 当前 6 位码或恢复码） */
  disableTwoFactor: (code: string, sudoToken?: string) =>
    request<{ success: boolean }>("/auth/2fa/disable", {
      method: "POST",
      body: JSON.stringify({ code }),
      sudoToken,
    }),
  /** 重新生成恢复码（作废旧的，需 sudo） */
  regenerateRecoveryCodes: (sudoToken?: string) =>
    request<{ recoveryCodes: string[] }>("/auth/2fa/regenerate-recovery-codes", {
      method: "POST",
      sudoToken,
    }),

  // ========== Phase 6: 会话管理 ==========
  //
  // 展示当前用户所有活跃 session（包含自己当前的 current=true）；支持单个吊销、
  // 批量下线其他端。吊销仅更新 user_sessions.revokedAt，不会 bump tokenVersion，
  // 因此不会误踢其他还在线的设备。

  listSessions: () =>
    request<{
      sessions: Array<{
        id: string;
        createdAt: string;
        lastSeenAt: string;
        expiresAt: string | null;
        ip: string;
        userAgent: string;
        deviceLabel: string | null;
        current: boolean;
      }>;
      currentSessionId: string | null;
    }>("/auth/sessions"),
  revokeSession: (id: string) =>
    request<{ success: boolean }>(`/auth/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  /** 一键下线其他端（默认保留当前 session；keepCurrent=false 则全部下线）*/
  revokeOtherSessions: (keepCurrent = true) =>
    request<{ success: boolean; revoked: number }>(
      `/auth/sessions${keepCurrent ? "" : "?keepCurrent=0"}`,
      { method: "DELETE" },
    ),

  /**
   * 登出：通知后端把当前 session 的 revokedAt 置非 NULL，防止被踢下线后 token 被复用。
   * 无论成功失败都不应阻塞前端清 token 的流程，因此使用方直接忽略异常即可。
   */
  logout: () =>
    request<{ success: boolean }>("/auth/logout", { method: "POST" }).catch(() => ({ success: false })),

  // Export / Import
  // 与其它集合接口（notes / notebooks / tasks 等）保持一致：
  //   - personal 不带 workspaceId（后端按 NULL 落盘 / 过滤）
  //   - workspace 带 ?workspaceId=<uuid>
  // 调用方也可以显式传 workspaceId 覆盖（DataManager 拆"个人空间 / 工作区" Tab 后会用到）。
  getExportNotes: (workspaceId?: string) => {
    const ws = workspaceId ?? getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<any[]>(`/export/notes${qs}`);
  },
  createMarkdownExportJob: (
    notes: Array<{
      id: string;
      title: string;
      notebookName: string | null;
      createdAt: string;
      updatedAt: string;
      contentFormat?: string;
      markdown: string;
      inlineAssets?: Array<{ relPath: string; base64: string }>;
    }>,
    options?: {
      inlineImages?: boolean;
      workspaceId?: string;
      layout?: "notebooks" | "flat";
      filenameBase?: string;
    },
  ) => {
    const params = new URLSearchParams();
    if (options?.workspaceId && options.workspaceId !== "personal") {
      params.set("workspaceId", options.workspaceId);
    }
    const qs = params.toString() ? `?${params.toString()}` : "";
    const submit = () => request<{
      job: {
        id: string;
        state: "queued" | "building" | "ready" | "error";
        current: number;
        total: number;
        message: string;
        filename?: string;
        downloadToken?: string;
        warnings: number;
      };
    }>(`/export/markdown-package/jobs${qs}`, {
      method: "POST",
      body: JSON.stringify({
        notes,
        inlineImages: options?.inlineImages === true,
        layout: options?.layout,
        filenameBase: options?.filenameBase,
      }),
    });
    if (!notes.some(note => readAiProvenance(note.markdown))) return submit();
    return request<{ aiContentLabels?: string }>("/export/markdown-package/capabilities").then(capability => {
      if (capability.aiContentLabels !== "v1") throw new Error("AI 内容导出需要支持标识的新版本服务器");
      return submit();
    });
  },
  getMarkdownExportJob: (jobId: string) =>
    request<{
      job: {
        id: string;
        state: "queued" | "building" | "ready" | "error";
        current: number;
        total: number;
        message: string;
        filename?: string;
        downloadToken?: string;
        warnings: number;
      };
    }>(`/export/markdown-package/jobs/${encodeURIComponent(jobId)}`),
  downloadMarkdownExport: (downloadToken: string, filename?: string) => {
    const a = document.createElement("a");
    a.href = `${getBaseUrl()}/export/download/${encodeURIComponent(downloadToken)}`;
    a.download = filename || "nowen-note.zip";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  },
  stageGeneratedExport: async (blob: Blob, filename: string) => {
    const token = getToken();
    const res = await fetch(`${getBaseUrl()}/export/download-jobs`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": blob.type || "application/octet-stream",
        "X-Export-Filename": encodeURIComponent(filename),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: blob,
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      throw new Error(error.error || `HTTP ${res.status}`);
    }
    return res.json() as Promise<{ downloadToken: string; filename: string; size: number }>;
  },
  /** 导出 Nowen 数据包（.nowen.zip），支持真实打包、压缩与下载进度回调 */
  downloadNowenPackage: async (opts?: {
    workspaceId?: string;
    notebookId?: string;
    includeSubNotebooks?: boolean;
    includeTrashed?: boolean;
    onProgress?: (progress: {
      phase: "preparing" | "attachments" | "packing" | "compressing" | "downloading" | "done" | "error";
      percent: number;
      current?: number;
      total?: number;
      loadedBytes?: number;
      totalBytes?: number;
      stats?: { notes: number; attachments: number; warnings: number };
      message?: string;
    }) => void;
  }) => {
    const ws = opts?.workspaceId ?? getCurrentWorkspace();
    const onProgress = opts?.onProgress;
    const token = getToken();
    const authHeaders = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...folderUnlockRequestHeaders() };

    const readResponseWithProgress = async (res: Response, basePercent: number, spanPercent: number) => {
      const contentDisp = res.headers.get("Content-Disposition") || "";
      const filenameMatch = /filename\*?=(?:UTF-8'')?([^;\n]*)/i.exec(contentDisp);
      const filename = filenameMatch ? decodeURIComponent(filenameMatch[1].replace(/"/g, "")) : "nowen-package.nowen.zip";
      const totalBytesHeader = Number(res.headers.get("Content-Length") || 0);
      const totalBytes = Number.isFinite(totalBytesHeader) && totalBytesHeader > 0 ? totalBytesHeader : undefined;

      if (!onProgress || !res.body || typeof res.body.getReader !== "function") {
        const blob = await res.blob();
        return { blob, filename };
      }

      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let loadedBytes = 0;
      onProgress({ phase: "downloading", percent: basePercent, loadedBytes: 0, totalBytes });
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loadedBytes += value.byteLength;
          const dlRatio = totalBytes ? Math.min(1, loadedBytes / totalBytes) : 0.5;
          onProgress({
            phase: "downloading",
            percent: Math.min(99, Math.round(basePercent + dlRatio * spanPercent)),
            loadedBytes,
            totalBytes,
          });
        }
      }
      const blob = new Blob(chunks as BlobPart[], { type: res.headers.get("Content-Type") || "application/zip" });
      return { blob, filename };
    };

    const fallbackDirectDownload = async () => {
      const params = new URLSearchParams();
      if (ws && ws !== "personal") params.set("workspaceId", ws);
      if (opts?.notebookId) params.set("notebookId", opts.notebookId);
      if (opts?.includeSubNotebooks !== undefined) params.set("includeSubNotebooks", String(opts.includeSubNotebooks));
      if (opts?.includeTrashed) params.set("includeTrashed", "true");
      const qs = params.toString() ? `?${params.toString()}` : "";
      onProgress?.({ phase: "preparing", percent: 15 });
      const res = await fetch(`${getBaseUrl()}/export/nowen-package${qs}`, {
        credentials: "include",
        headers: authHeaders,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Export failed", code: "" }));
        if (err.code === "FOLDER_UNLOCK_REQUIRED") clearFolderUnlockTokens();
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      const result = await readResponseWithProgress(res, 50, 49);
      const stats = {
        notes: Number(res.headers.get("X-Export-Notes") || 0),
        attachments: Number(res.headers.get("X-Export-Attachments") || 0),
        warnings: Number(res.headers.get("X-Export-Warnings") || 0),
      };
      onProgress?.({ phase: "done", percent: 100, stats });
      return { ...result, stats };
    };

    if (!onProgress) {
      return fallbackDirectDownload();
    }

    onProgress({ phase: "preparing", percent: 2 });
    const startRes = await fetch(`${getBaseUrl()}/export/nowen-package/jobs`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", ...authHeaders },
      body: JSON.stringify({
        workspaceId: ws && ws !== "personal" ? ws : undefined,
        notebookId: opts?.notebookId,
        includeSubNotebooks: opts?.includeSubNotebooks,
        includeTrashed: opts?.includeTrashed,
      }),
    });

    if (startRes.status === 404) {
      return fallbackDirectDownload();
    }
    if (!startRes.ok) {
      const err = await startRes.json().catch(() => ({ error: "Export failed", code: "" }));
      if (err.code === "FOLDER_UNLOCK_REQUIRED") clearFolderUnlockTokens();
      throw new Error(err.error || `HTTP ${startRes.status}`);
    }

    const started = await startRes.json() as { jobId: string };
    let finalStats: { notes: number; attachments: number; warnings: number } | undefined;

    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const statusRes = await fetch(`${getBaseUrl()}/export/nowen-package/jobs/${encodeURIComponent(started.jobId)}`, {
        credentials: "include",
        headers: authHeaders,
      });
      if (!statusRes.ok) {
        const err = await statusRes.json().catch(() => ({ error: "Export failed", code: "" }));
        throw new Error(err.error || `HTTP ${statusRes.status}`);
      }
      const status = await statusRes.json() as {
        phase: "preparing" | "attachments" | "packing" | "compressing" | "ready" | "error";
        percent: number;
        current: number;
        total: number;
        stats?: { notes: number; attachments: number; warnings: number };
        error?: string;
        errorCode?: string;
      };
      if (status.phase === "error") {
        if (status.errorCode === "FOLDER_UNLOCK_REQUIRED") clearFolderUnlockTokens();
        throw new Error(status.error || "Export failed");
      }
      if (status.phase === "ready") {
        finalStats = status.stats;
        onProgress({ phase: "downloading", percent: 88, stats: finalStats });
        break;
      }
      const mappedPercent = Math.max(2, Math.min(86, Math.round((status.percent / 100) * 86)));
      onProgress({
        phase: status.phase,
        percent: mappedPercent,
        current: status.current,
        total: status.total,
      });
    }

    const dlRes = await fetch(`${getBaseUrl()}/export/nowen-package/jobs/${encodeURIComponent(started.jobId)}/download`, {
      credentials: "include",
      headers: authHeaders,
    });
    if (!dlRes.ok) {
      const err = await dlRes.json().catch(() => ({ error: "Download failed", code: "" }));
      throw new Error(err.error || `HTTP ${dlRes.status}`);
    }
    const result = await readResponseWithProgress(dlRes, 88, 12);
    const stats = finalStats ?? {
      notes: Number(dlRes.headers.get("X-Export-Notes") || 0),
      attachments: Number(dlRes.headers.get("X-Export-Attachments") || 0),
      warnings: Number(dlRes.headers.get("X-Export-Warnings") || 0),
    };
    onProgress({ phase: "done", percent: 100, stats });
    return { ...result, stats };
  },
  resolveImportOrigins: (
    sourceType: string,
    externalIds: string[],
  ) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<{
      origins: Record<string, {
        externalId: string;
        noteId: string;
        contentHash: string | null;
        metadata: string | null;
        title: string;
        notebookId: string;
        version: number;
        updatedAt: string;
        isTrashed: number;
      }>;
    }>(`/export/import/origins/resolve${qs}`, {
      method: "POST",
      body: JSON.stringify({ sourceType, externalIds }),
    });
  },

  registerImportOrigin: (input: {
    sourceType: string;
    externalId: string;
    noteId: string;
    contentHash?: string | null;
    metadata?: unknown;
  }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<{
      created: boolean;
      conflict: boolean;
      noteId: string;
    }>(`/export/import/origins/register${qs}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  importNotes: async (
    notes: ImportNotePayload[],
    notebookId?: string,
    notebookName?: string,
    workspaceId?: string,
  ) => {
    const ws = workspaceId ?? getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const postBatch = (batch: ImportNotePayload[]) =>
      request<ImportNotesResponse>(`/export/import${qs}`, {
        method: "POST",
        body: JSON.stringify({ notes: batch, notebookId, notebookName }),
      });

    const batches = splitImportNoteBatches(notes);
    const results: ImportNotesResponse[] = [];

    for (const batch of batches) {
      results.push(...await postImportNoteBatchWithSplit(batch, postBatch));
    }

    return mergeImportNoteResponses(results);
  },
  /** 服务端任务化导入思源 .sy 数据包：流式上传后按任务状态等待最终结果。 */
  importSiyuanPackage: async (
    file: File,
    opts?: {
      targetNotebookId?: string;
      workspaceId?: string;
      contentFormat?: "tiptap-json" | "markdown";
      onProgress?: (job: SiyuanImportJob) => void;
    },
  ): Promise<SiyuanImportResult> => {
    const token = getToken();
    const ws = opts?.workspaceId ?? getCurrentWorkspace();
    const params = new URLSearchParams();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    if (opts?.targetNotebookId) params.set("targetNotebookId", opts.targetNotebookId);
    if (opts?.contentFormat) params.set("contentFormat", opts.contentFormat);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const form = new FormData();
    form.append("file", file);
    const baseUrl = getBaseUrl();
    const targetWorkspaceId = ws || "personal";
    const targetNotebookId = opts?.targetNotebookId || "";
    const contentFormat = opts?.contentFormat || "tiptap-json";
    const storedRecovery = readSiyuanImportRecovery();
    const canResume = !!storedRecovery
      && storedRecovery.baseUrl === baseUrl
      && storedRecovery.filename === file.name
      && storedRecovery.size === file.size
      && storedRecovery.lastModified === file.lastModified
      && storedRecovery.workspaceId === targetWorkspaceId
      && storedRecovery.targetNotebookId === targetNotebookId
      && storedRecovery.contentFormat === contentFormat;
    let recovery: SiyuanImportRecovery = canResume
      ? storedRecovery!
      : {
        requestId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `siyuan-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        jobId: null,
        baseUrl,
        filename: file.name,
        size: file.size,
        lastModified: file.lastModified,
        workspaceId: targetWorkspaceId,
        targetNotebookId,
        contentFormat,
      };
    if (!canResume) writeSiyuanImportRecovery(recovery);
    const requestHeaders = () => ({
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-Import-Request-Id": recovery.requestId,
    });
    const wait = (ms: number) => new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms));
    const httpError = (message: string, status: number): Error & { status: number } =>
      Object.assign(new Error(message), { status });
    const isClientHttpError = (error: unknown): boolean => {
      const status = Number((error as { status?: number } | null)?.status);
      return status >= 400 && status < 500;
    };

    const readJobResponse = async (url: string): Promise<{ job: SiyuanImportJob | null; status: number }> => {
      const response = await fetch(url, { credentials: "include", headers: requestHeaders() });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return { job: data.job as SiyuanImportJob, status: response.status };
      if (response.status === 404 || response.status >= 500) return { job: null, status: response.status };
      throw httpError(data.error || `HTTP ${response.status}`, response.status);
    };

    const createTask = async (): Promise<SiyuanImportJob | null> => {
      const response = await fetch(`${baseUrl}/export/import/siyuan-package${qs}`, {
        method: "POST",
        credentials: "include",
        headers: requestHeaders(),
        body: form,
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return data.job as SiyuanImportJob;
      if (response.status >= 500) return null;
      throw httpError(data.error || `HTTP ${response.status}`, response.status);
    };

    let job: SiyuanImportJob | null = null;
    let shouldCreateTask = !canResume;
    if (canResume) {
      try {
        const recovered = await readJobResponse(
          recovery.jobId
            ? `${baseUrl}/export/import/siyuan-package/jobs/${encodeURIComponent(recovery.jobId)}`
            : `${baseUrl}/export/import/siyuan-package/jobs/by-request/${encodeURIComponent(recovery.requestId)}`,
        );
        job = recovered.job;
        if (!job && recovered.status === 404 && recovery.jobId) {
          const byRequest = await readJobResponse(
            `${baseUrl}/export/import/siyuan-package/jobs/by-request/${encodeURIComponent(recovery.requestId)}`,
          );
          job = byRequest.job;
          if (!job && byRequest.status === 404) {
            clearSiyuanImportRecovery(recovery.requestId);
            shouldCreateTask = true;
          }
        } else if (!job && recovered.status === 404) {
          clearSiyuanImportRecovery(recovery.requestId);
          shouldCreateTask = true;
        }
      } catch (error) {
        if (isClientHttpError(error)) throw error;
      }
    }

    if (!job && shouldCreateTask) {
      if (canResume) {
        recovery = {
          ...recovery,
          requestId: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `siyuan-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          jobId: null,
        };
      }
      writeSiyuanImportRecovery(recovery);
      try {
        job = await createTask();
      } catch (error) {
        if (isClientHttpError(error)) throw error;
      }
    }

    const recoveryStartedAt = Date.now();
    let recoveryAttempts = 0;
    while (!job) {
      try {
        const recovered = await readJobResponse(
          `${baseUrl}/export/import/siyuan-package/jobs/by-request/${encodeURIComponent(recovery.requestId)}`,
        );
        job = recovered.job;
        if (recovered.status === 404 && Date.now() - recoveryStartedAt >= SIYUAN_IMPORT_CREATE_RECOVERY_MS) {
          clearSiyuanImportRecovery(recovery.requestId);
          throw httpError("思源导入任务创建失败，服务端未找到对应任务", 404);
        }
      } catch (error) {
        if (isClientHttpError(error)) throw error;
      }
      if (job) break;
      recoveryAttempts += 1;
      if (Date.now() - recoveryStartedAt >= SIYUAN_IMPORT_CREATE_RECOVERY_MS) {
        throw new Error("思源导入任务状态查询超时，可重新查询状态");
      }
      await wait(Math.min(10_000, 1_000 * 2 ** Math.min(Math.floor(recoveryAttempts / 5), 3)));
    }

    recovery = { ...recovery, jobId: job.id };
    writeSiyuanImportRecovery(recovery);

    const pollingStartedAt = Date.now();
    let lastSuccessfulQueryAt = Date.now();
    let pollingDelay = 1_200;
    while (true) {
      opts?.onProgress?.(job);
      if (job.status === "failed") {
        clearSiyuanImportRecovery(recovery.requestId);
        throw new Error(job.error || job.message || "思源导入失败");
      }
      if (job.status === "completed") {
        if (!job.result) throw new Error("思源导入任务已完成，但结果缺失");
        const parsedNotes = job.result.stats?.parsedNotes ?? job.result.stats?.syFiles ?? 0;
        const createdNotes = job.result.stats?.createdNotes ?? job.result.count ?? 0;
        const failedNotes = job.result.stats?.failedNotes ?? Math.max(0, parsedNotes - createdNotes);
        if (!job.result.success || createdNotes <= 0 || createdNotes !== job.result.count || failedNotes > 0) {
          clearSiyuanImportRecovery(recovery.requestId);
          throw new Error(`已成功解析 ${parsedNotes} 篇思源文档，但 ${createdNotes} 篇写入成功，${failedNotes} 篇失败`);
        }
        clearSiyuanImportRecovery(recovery.requestId);
        return job.result;
      }
      if (Date.now() - pollingStartedAt >= SIYUAN_IMPORT_MAX_WAIT_MS) {
        throw new Error(`思源导入任务等待超时，可重新查询状态（任务 ${job.id}）`);
      }
      await wait(pollingDelay);
      try {
        const current = await readJobResponse(
          `${baseUrl}/export/import/siyuan-package/jobs/${encodeURIComponent(job.id)}`,
        );
        if (current.job) {
          job = current.job;
          lastSuccessfulQueryAt = Date.now();
          pollingDelay = 1_200;
        } else if (current.status === 404) {
          throw httpError("思源导入任务不存在，无法继续查询", 404);
        } else {
          pollingDelay = Math.min(15_000, pollingDelay * 2);
        }
      } catch (error) {
        if (isClientHttpError(error)) throw error;
        pollingDelay = Math.min(15_000, pollingDelay * 2);
      }
      if (Date.now() - lastSuccessfulQueryAt >= SIYUAN_IMPORT_STATUS_SILENCE_MS) {
        throw new Error(`思源导入任务状态长时间未更新，可重新查询状态（任务 ${job.id}）`);
      }
    }
  },
  /** Nowen 数据包 dry-run 预检（支持上传与预检进度回调） */
  dryRunNowenPackage: async (
    file: File,
    opts?: {
      workspaceId?: string;
      onProgress?: (progress: {
        phase: "uploading" | "analyzing" | "parsing" | "attachments" | "importing" | "finalizing" | "done" | "error";
        percent: number;
        current?: number;
        total?: number;
        loadedBytes?: number;
        totalBytes?: number;
        counts?: { notes?: number; attachments?: number };
        message?: string;
      }) => void;
    },
  ) => {
    const token = getToken();
    const form = new FormData();
    form.append("file", file);
    const params = new URLSearchParams({ dryRun: "1" });
    if (opts?.workspaceId) params.set("workspaceId", opts.workspaceId);
    const url = `${getBaseUrl()}/export/import/nowen-package?${params}`;
    const onProgress = opts?.onProgress;

    if (!onProgress || typeof XMLHttpRequest === "undefined") {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    }

    onProgress({ phase: "uploading", percent: 5, loadedBytes: 0, totalBytes: file.size });
    return await new Promise<RoundTripPackagePreview>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      xhr.withCredentials = true;
      if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          const pct = Math.max(5, Math.min(70, Math.round((ev.loaded / ev.total) * 70)));
          onProgress({ phase: "uploading", percent: pct, loadedBytes: ev.loaded, totalBytes: ev.total });
        }
      };
      xhr.upload.onload = () => {
        onProgress({ phase: "analyzing", percent: 75, loadedBytes: file.size, totalBytes: file.size });
      };
      xhr.onerror = () => reject(new Error("网络请求失败"));
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText || "{}");
          if (xhr.status < 200 || xhr.status >= 300) {
            reject(new Error(data.error || `HTTP ${xhr.status}`));
            return;
          }
          onProgress({ phase: "analyzing", percent: 100 });
          resolve(data);
        } catch {
          reject(new Error(`HTTP ${xhr.status}`));
        }
      };
      xhr.send(form);
    });
  },
  /** Nowen 数据包正式导入（支持上传 + 服务端解析/附件/笔记真实进度回调） */
  importNowenPackage: async (
    file: File,
    opts?: {
      workspaceId?: string;
      importMode?: "new-root" | "into-target";
      targetNotebookId?: string;
      onProgress?: (progress: {
        phase: "uploading" | "analyzing" | "parsing" | "attachments" | "importing" | "finalizing" | "done" | "error";
        percent: number;
        current?: number;
        total?: number;
        loadedBytes?: number;
        totalBytes?: number;
        counts?: { notes?: number; attachments?: number };
        message?: string;
      }) => void;
    },
  ) => {
    const token = getToken();
    const params = new URLSearchParams();
    if (opts?.workspaceId) params.set("workspaceId", opts.workspaceId);
    if (opts?.importMode) params.set("importMode", opts.importMode);
    if (opts?.targetNotebookId) params.set("targetNotebookId", opts.targetNotebookId);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const onProgress = opts?.onProgress;

    const directImport = async () => {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${getBaseUrl()}/export/import/nowen-package${qs}`, {
        method: "POST",
        credentials: "include",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data?.success) onProgress?.({ phase: "done", percent: 100, counts: data.counts });
      return data;
    };

    if (!onProgress) {
      return directImport();
    }

    onProgress({ phase: "uploading", percent: 2, loadedBytes: 0, totalBytes: file.size });
    const uploadJob = async (): Promise<{ status: number; data: { jobId?: string; error?: string } }> => {
      const form = new FormData();
      form.append("file", file);
      const url = `${getBaseUrl()}/export/import/nowen-package/jobs${qs}`;
      if (typeof XMLHttpRequest === "undefined") {
        const res = await fetch(url, {
          method: "POST",
          credentials: "include",
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        return { status: res.status, data };
      }
      return await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", url, true);
        xhr.withCredentials = true;
        if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.max(2, Math.min(30, Math.round((ev.loaded / ev.total) * 30)));
            onProgress({ phase: "uploading", percent: pct, loadedBytes: ev.loaded, totalBytes: ev.total });
          }
        };
        xhr.upload.onload = () => {
          onProgress({ phase: "parsing", percent: 32, loadedBytes: file.size, totalBytes: file.size });
        };
        xhr.onerror = () => reject(new Error("网络请求失败"));
        xhr.onload = () => {
          try {
            resolve({ status: xhr.status, data: JSON.parse(xhr.responseText || "{}") });
          } catch {
            resolve({ status: xhr.status, data: {} });
          }
        };
        xhr.send(form);
      });
    };

    const started = await uploadJob();
    if (started.status === 404) {
      onProgress({ phase: "importing", percent: 50 });
      return directImport();
    }
    if (started.status < 200 || started.status >= 300 || !started.data?.jobId) {
      throw new Error(started.data?.error || `HTTP ${started.status}`);
    }

    const jobId = String(started.data.jobId);
    const authHeaders = { ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const statusRes = await fetch(`${getBaseUrl()}/export/import/nowen-package/jobs/${encodeURIComponent(jobId)}`, {
        credentials: "include",
        headers: authHeaders,
      });
      const status = await statusRes.json().catch(() => ({})) as {
        phase?: "parsing" | "attachments" | "importing" | "finalizing" | "done" | "error";
        percent?: number;
        current?: number;
        total?: number;
        result?: RoundTripPackagePreview;
        error?: string;
      };
      if (!statusRes.ok) {
        throw new Error(status.error || `HTTP ${statusRes.status}`);
      }
      if (status.phase === "error") {
        if (status.result) return status.result;
        throw new Error(status.error || "Import failed");
      }
      if (status.phase === "done") {
        onProgress({ phase: "done", percent: 100, counts: status.result?.counts });
        return status.result;
      }
      const mappedPercent = Math.max(32, Math.min(98, Math.round(30 + ((status.percent ?? 0) / 100) * 68)));
      onProgress({
        phase: status.phase || "importing",
        percent: mappedPercent,
        current: status.current,
        total: status.total,
      });
    }
  },

  // Site Settings
  getSiteSettings: () =>
    request<{
      site_title: string;
      site_favicon: string;
      site_share_footer_text?: string;
      site_share_page_width?: "standard" | "wide" | "full";
      site_share_banner_enabled?: boolean | string;
      site_share_banner_image?: string;
      site_icp_beian?: string;
      site_public_web_origin?: string;
      site_public_web_origin_source?: string;
      site_file_public_origin?: string;
      site_file_public_origin_source?: string;
      editor_font_family: string;
      feature_personal_export_enabled?: string;
      feature_personal_import_enabled?: string;
      // 调试开关："true" / "false"。仅管理员可写，未写过时为 "false"。
      debug_files_query?: string;
      web_ui_enabled?: string;
      feature_ai_memory_enabled?: string;
      migration_max_upload_mb?: string;
    }>("/settings"),
  updateSiteSettings: (data: {
    site_title?: string;
    site_favicon?: string;
    site_share_footer_text?: string;
    site_share_page_width?: "standard" | "wide" | "full";
    site_share_banner_enabled?: boolean | string;
    site_share_banner_image?: string;
    site_icp_beian?: string;
    site_public_web_origin?: string;
    site_file_public_origin?: string;
    editor_font_family?: string;
    // 布尔值或 "true"/"false" 字符串；后端做归一化
    feature_personal_export_enabled?: boolean | string;
    feature_personal_import_enabled?: boolean | string;
    // 同上：后端归一化为 "true"/"false"
    debug_files_query?: boolean | string;
    web_ui_enabled?: boolean | string;
    // 仅管理员可写；必须是布尔值或 "true"/"false"
    feature_ai_memory_enabled?: boolean | string;
    // 仅管理员可写；导入单包（ZIP）最大体积（MB，100~3584）
    migration_max_upload_mb?: number | string;
  }) =>
    request<{
      site_title: string;
      site_favicon: string;
      site_share_footer_text?: string;
      site_share_page_width?: "standard" | "wide" | "full";
      site_share_banner_enabled?: boolean | string;
      site_share_banner_image?: string;
      site_icp_beian?: string;
      site_public_web_origin?: string;
      site_public_web_origin_source?: string;
      site_file_public_origin?: string;
      site_file_public_origin_source?: string;
      editor_font_family: string;
      feature_personal_export_enabled?: string;
      feature_personal_import_enabled?: string;
      debug_files_query?: string;
      web_ui_enabled?: string;
      feature_ai_memory_enabled?: string;
      migration_max_upload_mb?: string;
    }>("/settings", {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  // Fonts
  getFonts: () => request<CustomFont[]>("/fonts"),
  getFontsPublic: async (): Promise<CustomFont[]> => {
    const res = await fetch(`${getBaseUrl()}/fonts`);
    if (!res.ok) return [];
    return res.json();
  },
  uploadFonts: async (files: FileList | File[]): Promise<{ uploaded: CustomFont[]; errors: string[] }> => {
    const token = getToken();
    const form = new FormData();
    for (const file of Array.from(files)) {
      form.append("files", file);
    }
    const res = await fetch(`${getBaseUrl()}/fonts/upload`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || "上传失败");
    }
    return res.json();
  },
  deleteFont: (id: string) => request(`/fonts/${id}`, { method: "DELETE" }),
  getFontFileUrl: (id: string) => `${getBaseUrl()}/fonts/file/${id}`,

  // ========== Attachments（图片/任意格式附件走文件，不再内联 base64）==========
  //
  // 统一把编辑器里的二进制内容从 data:image;base64,... 迁到 /api/attachments/<id>。
  // 粘贴、拖拽、点"插入图片/插入附件"按钮都应走 uploadAttachment；导入
  // （importService）在解析到本地图片时也走这里把字节落盘。
  //
  // 后端不再限制 MIME（只黑掉极少数高危可执行类型），任何文件都能上传。
  // 响应里多带一个 category: "image" | "file"，前端据此决定编辑器里：
  //   - "image" → 插 <img>
  //   - "file"  → 插「附件链接」（<a download="原文件名">📎 文件名 (大小)</a>）
  //
  // 返回的 url 是用于持久化的相对裸链；accessUrls 是仅供当前会话展示的短期签名。
  // 前端先注册 accessUrls，再由渲染桥替换真实网络请求，避免把过期签名写进笔记。
  attachments: {
    /**
     * 上传一份附件（任意格式）。
     *
     * @param noteId 必须：绑定的笔记 ID，后端用它做 ACL 校验
     * @param file   File 对象（粘贴得到的 File、拖拽文件、或 input.files[0]）
     * @returns      { id, url, mimeType, size, filename, category }
     *
     * 注意：
     *   - 本调用绕过 request() 通用封装，因为 Content-Type 需要让浏览器自动
     *     带上 multipart boundary；
     *   - 错误时抛 Error（与 request() 风格一致）。
     */
    upload: async (
      noteId: string,
      file: File,
    ): Promise<{
      id: string;
      url: string;
      imageUrl?: string;
      mimeType: string;
      size: number;
      filename: string;
      category: "image" | "file";
      accessUrls?: Record<string, string>;
    }> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      form.append("noteId", noteId);
      const res = await fetch(`${getBaseUrl()}/attachments`, {
        method: "POST",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `附件上传失败: ${res.status}`);
      }
      const payload = await res.json();
      registerAttachmentAccessResponse(payload);
      return payload;
    },

    /**
     * 拼出一个附件的完整 URL。
     * 本地部署（前端与后端同源或走 vite 代理）时直接返回 `/api/attachments/<id>`
     * 即可；客户端模式若配置了外部 serverUrl，则前缀带上 serverUrl。
     */
    urlFor: (id: string): string => `${getBaseUrl()}/attachments/${id}`,

    /** 删除一份附件。一般用于编辑器内显式删除 + 管理页。 */
    remove: (id: string) =>
      request<{ success: boolean }>(`/attachments/${id}`, { method: "DELETE" }),

    /** 远程图片本地化：服务端安全下载并保存为当前笔记的附件。 */
    importRemoteImage: (
      noteId: string,
      url: string,
      source?: string,
    ): Promise<{
      id: string;
      url: string;
      mimeType: string;
      size: number;
      filename: string;
      category: "image";
      deduplicated?: boolean;
      accessUrls?: Record<string, string>;
    }> =>
      request<{
        id: string;
        url: string;
        mimeType: string;
        size: number;
        filename: string;
        category: "image";
        deduplicated?: boolean;
        accessUrls?: Record<string, string>;
      }>("/attachments/import-remote-image", {
        method: "POST",
        body: JSON.stringify({ noteId, url, source }),
      }).then((payload) => {
        registerAttachmentAccessResponse(payload);
        return payload;
      }),
  },

  // ========== Task Attachments（待办事项的图片附件）==========
  //
  // 与 attachments 区别：
  //   - 不绑定 noteId，按 userId 做 ACL；
  //   - taskId 可空：新建任务时图片先以"孤儿"形式上传拿到 url，后端 task 创建
  //     成功后再 PATCH /:id/bind 把孤儿绑回 task。这样可以在用户点击"创建"
  //     之前就把图片塞到输入框里预览。
  //
  // url 仍然返回相对路径 `/api/task-attachments/<id>`，<img> 直接消费。
  taskAttachments: {
    /**
     * 上传一张任务图片附件。
     * @param file   File 对象（input.files[0] / 粘贴拿到的 File / 拖拽文件）
     * @param taskId 可选——新建任务流程通常先上传后建 task，此时不传，
     *               拿到 id 后再调用 bind() 关联。
     */
    upload: async (
      file: File,
      taskId?: string,
    ): Promise<{ id: string; url: string; mimeType: string; size: number; filename: string }> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      if (taskId) form.append("taskId", taskId);
      // Y3: 孤儿态（未指定 taskId）时附件的 workspaceId 来自 query；
      //     若指定了 taskId，后端从 task 行继承 workspaceId，query 被忽略。
      const ws = getCurrentWorkspace();
      const qs = !taskId && ws && ws !== "personal"
        ? `?workspaceId=${encodeURIComponent(ws)}`
        : "";
      const res = await fetch(`${getBaseUrl()}/task-attachments${qs}`, {
        method: "POST",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `任务附件上传失败: ${res.status}`);
      }
      return res.json();
    },

    /** 把"孤儿附件"绑定到具体 task（创建 task 后调用）。 */
    bind: (id: string, taskId: string) =>
      request<{ success: boolean }>(`/task-attachments/${id}/bind`, {
        method: "PATCH",
        body: JSON.stringify({ taskId }),
      }),

    /** 删除任务附件。 */
    remove: (id: string) =>
      request<{ success: boolean }>(`/task-attachments/${id}`, { method: "DELETE" }),

    /** 拼出完整 URL（与 attachments 同理）。 */
    urlFor: (id: string): string => `${getBaseUrl()}/task-attachments/${id}`,
  },

  // Mi Cloud
  miCloudVerify: (cookie: string) =>
    request<{ valid: boolean; error?: string }>("/micloud/verify", {
      method: "POST",
      body: JSON.stringify({ cookie }),
    }),
  miCloudNotes: (cookie: string) =>
    request<{ notes: any[]; folders: Record<string, string> }>("/micloud/notes", {
      method: "POST",
      body: JSON.stringify({ cookie }),
    }),
  miCloudImport: (cookie: string, noteIds: string[], notebookId?: string) =>
    request<{ success: boolean; count: number; errors: string[] }>("/micloud/import", {
      method: "POST",
      body: JSON.stringify({ cookie, noteIds, notebookId }),
    }),

  // OPPO Cloud
  oppoCloudImport: (notes: { id: string; title: string; content: string }[], notebookId?: string) =>
    request<{ success: boolean; count: number; notebookId: string; notes: any[]; errors: string[] }>("/oppocloud/import", {
      method: "POST",
      body: JSON.stringify({ notes, notebookId }),
    }),

  // iCloud (iPhone 备忘录)
  icloudImport: (notes: { id: string; title: string; content: string; folder?: string; date?: string; createDate?: string; modifyDate?: string }[], notebookId?: string) =>
    request<{ success: boolean; count: number; notebookId: string; notes: any[]; errors: string[] }>("/icloud/import", {
      method: "POST",
      body: JSON.stringify({ notes, notebookId }),
    }),

  // URL 导入：当前仅支持微信公众号文章
  //   - 带当前 workspaceId（个人空间不带），让导入的笔记落到正确的空间
  //   - 后端会顺手把文章里的图片下载到 attachments 目录，url 改写为 /api/attachments/<id>
  urlImport: (url: string, notebookId?: string, parentId?: string | null) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<{
      success: boolean;
      noteId: string;
      title: string;
      author?: string;
      publishDate?: string;
      notebookId: string;
      parentId?: string | null;
      images: { downloaded: number; failed: number };
    }>(`/url-import${qs}`, {
      method: "POST",
      body: JSON.stringify({ url, notebookId, parentId }),
    });
  },

  // Mind Maps
  // Y4: 与 tasks/diary 一致——"集合"接口自动带当前 workspaceId（personal 不带），
  //   "按 id"接口（get/update/delete）不带，后端按行自带的 workspaceId 做 ACL。
  getMindMaps: (workspaceId?: string | null) => {
    const ws = workspaceId === undefined ? getCurrentWorkspace() : workspaceId;
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<MindMapListItem[]>(`/mindmaps${qs}`);
  },
  getMindMap: (id: string) => request<MindMap>(`/mindmaps/${id}`),
  createMindMap: (data: { title?: string; data?: string }, workspaceId?: string | null) => {
    const ws = workspaceId === undefined ? getCurrentWorkspace() : workspaceId;
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<MindMap>(`/mindmaps${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateMindMap: (
    id: string,
    data: { title?: string; data?: string; expectedUpdatedAt?: string },
  ) =>
    request<MindMap>(`/mindmaps/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteMindMap: (id: string) => request(`/mindmaps/${id}`, { method: "DELETE" }),
  deleteMindMapPermanently: (id: string) => request(`/mindmaps/${id}/permanent`, { method: "DELETE" }),
  toggleStarMindMap: (id: string) => request<MindMap>(`/mindmaps/${id}/star`, { method: "PATCH" }),

  // MindMap Folders
  getMindMapFolders: () => {
    const ws = getCurrentWorkspace();
    const qs = ws ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<any[]>(`/mindmap-folders${qs}`);
  },
  createMindMapFolder: (data: { name?: string; parentId?: string }) => {
    const ws = getCurrentWorkspace();
    const qs = ws ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<any>(`/mindmap-folders${qs}`, { method: "POST", body: JSON.stringify(data) });
  },
  updateMindMapFolder: (id: string, data: { name?: string; parentId?: string; sortOrder?: number }) =>
    request<any>(`/mindmap-folders/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteMindMapFolder: (id: string) => request(`/mindmap-folders/${id}`, { method: "DELETE" }),
  moveMindMap: (id: string, folderId: string | null) =>
    request<any>(`/mindmaps/${id}/move`, { method: "PATCH", body: JSON.stringify({ folderId }) }),

  // Diary (说说/动态)
  // Y2: 自动注入当前工作区。后端按 workspaceId 隔离数据：
  //   - 'personal' 或省略 → 个人空间（diaries.workspaceId IS NULL）
  //   - <uuid>            → 指定工作区（要求成员身份 + diaries 功能开关未关闭）
  // 在工作区中：发布权限按"是否成员 + 功能开关"，删除权限按 canManageResource
  //   （创建者本人 / admin / owner）。
  postDiary: (data: { contentText: string; mood?: string; images?: string[]; media?: DiaryMediaItem[]; attachments?: DiaryAttachmentItem[]; createdAt?: string }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<Diary>(`/diary${qs}`, { method: "POST", body: JSON.stringify(data) }).then(rememberDiaryAccess);
  },
  getDiaryTimeline: (
    cursor?: string,
    limit?: number,
    range?: { from?: string; to?: string; mediaType?: string; mood?: string; q?: string },
    workspaceOverride?: string,
  ) => {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    if (limit) params.set("limit", String(limit));
    if (range?.mediaType && range.mediaType !== "all") params.set("mediaType", range.mediaType);
    if (range?.mood) params.set("mood", range.mood);
    if (range?.q) params.set("q", range.q);
    // from/to 接收 "YYYY-MM-DD" 或完整 ISO 时间；后端会做 normalize
    if (range?.from) params.set("from", range.from);
    if (range?.to) params.set("to", range.to);
    const ws = workspaceOverride ?? getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    const qs = params.toString();
    return request<DiaryTimeline>(`/diary/timeline${qs ? `?${qs}` : ""}`).then((timeline) => {
      timeline?.items?.forEach(rememberDiaryAccess);
      return timeline;
    });
  },
  deleteDiary: (id: string) => request(`/diary/${id}`, { method: "DELETE" }),
  /**
   * 编辑一条说说。仅传入需要修改的字段；图片字段传入即覆盖（差集
   * attach / 反 attach 由后端处理，会自动清理被移除的图片）。
   * 鉴权：作者本人 + 工作区 admin/owner（与 deleteDiary 一致）。
   */
  updateDiary: (
    id: string,
    data: { contentText?: string; mood?: string; images?: string[]; media?: DiaryMediaItem[]; attachments?: DiaryAttachmentItem[]; createdAt?: string },
  ) =>
    request<Diary>(`/diary/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }).then(rememberDiaryAccess),
  getDiaryStats: (range?: { from?: string; to?: string; mediaType?: string; mood?: string; q?: string }) => {
    const params = new URLSearchParams();
    if (range?.from) params.set("from", range.from);
    if (range?.to) params.set("to", range.to);
    if (range?.mediaType && range.mediaType !== "all") params.set("mediaType", range.mediaType);
    if (range?.mood) params.set("mood", range.mood);
    if (range?.q) params.set("q", range.q);
    const ws = getCurrentWorkspace();
    if (ws && ws !== "personal") params.set("workspaceId", ws);
    const qs = params.toString();
    return request<DiaryStats>(`/diary/stats${qs ? `?${qs}` : ""}`);
  },

  // 今日日记
  journals: {
    /** 获取或创建今日日记（POST 语义，避免 GET 副作用） */
    getOrCreateToday: async (localDate?: string) => {
      const result = await request<{ id: string; title: string; existed: boolean;[key: string]: any }>("/journals/today", {
        method: "POST",
        body: JSON.stringify({ localDate }),
      });
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
          detail: { reason: result.existed ? "journal-archive-repaired" : "journal-created" },
        }));
      }
      return result;
    },
    /** 检查今日日记是否存在（只读，不创建） */
    checkToday: (date?: string) => {
      const qs = date ? `?date=${encodeURIComponent(date)}` : "";
      return request<{ exists: boolean; noteId: string | null; title: string | null }>(`/journals/check${qs}`);
    },
    /** 获取或创建当前工作区的共享日期日记 */
    getOrCreateWorkspace: async (workspaceId: string, localDate: string) => {
      const result = await request<{
        id: string;
        title: string;
        existed: boolean;
        canWrite: boolean;
        role: string;
        workspaceId: string;
        scope: "workspace";
        [key: string]: any;
      }>(`/journals/workspace/${encodeURIComponent(workspaceId)}/resolve`, {
        method: "POST",
        body: JSON.stringify({ localDate }),
      });
      if (typeof window !== "undefined" && result.canWrite) {
        window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
          detail: {
            reason: result.existed ? "workspace-journal-repaired" : "workspace-journal-created",
            workspaceId,
          },
        }));
      }
      return result;
    },
    /** 检查工作区共享日记是否存在；只读成员也可调用 */
    checkWorkspace: (workspaceId: string, date?: string) => {
      const qs = date ? `?date=${encodeURIComponent(date)}` : "";
      return request<{
        exists: boolean;
        noteId: string | null;
        title: string | null;
        canWrite: boolean;
        role: string;
        scope: "workspace";
        workspaceId: string;
      }>(`/journals/workspace/${encodeURIComponent(workspaceId)}/check${qs}`);
    },
    /** 将已有日记迁移到真实的个人日记 / 年 / 月目录 */
    organizeArchive: () => request<{
      success: boolean;
      total: number;
      organized: number;
      moved: number;
      alreadyOrganized: number;
      skippedInvalidDate: number;
      skippedWorkspaceJournal: number;
      foldersCreated: number;
      foldersAdopted: number;
      foldersReused: number;
      rootNotebookId: string | null;
    }>("/journals/organize", { method: "POST" }),
    /** 预览迁移后可安全清理的旧空目录 */
    previewArchiveCleanup: () => request<{
      previewToken: string;
      candidateCount: number;
      blockedCount: number;
      candidates: Array<{
        id: string;
        name: string;
        parentId: string | null;
        updatedAt: string;
        evidenceCount: number;
      }>;
      blocked: Array<{
        id: string;
        name: string;
        reasons: string[];
      }>;
    }>("/journals/cleanup-preview"),
    /** 按预览令牌软删除已确认的空旧目录 */
    cleanupArchive: (data: { previewToken: string; candidateIds?: string[] }) => request<{
      success: boolean;
      cleanupId: string;
      cleaned: number;
      alreadyDeleted: number;
      cleanedNotebooks: Array<{ id: string; name: string }>;
    }>("/journals/cleanup", { method: "POST", body: JSON.stringify(data) }),
    /** 撤销一次旧目录清理 */
    restoreArchiveCleanup: (cleanupId: string) => request<{
      success: boolean;
      cleanupId: string;
      restored: number;
      alreadyActive: number;
      missing: number;
      restoredNotebooks: Array<{ id: string; name: string }>;
    }>("/journals/cleanup/restore", { method: "POST", body: JSON.stringify({ cleanupId }) }),
    /** 个人日记隐私状态；状态查询本身不要求已解锁。 */
    getPrivacyStatus: () => request<{
      exists: boolean;
      rootNotebookId: string | null;
      rootNodeId: string | null;
      title: string;
      isPasswordProtected: boolean;
      unlocked: boolean;
    }>("/journals/privacy"),
    /** 只确保稳定的个人日记根存在，不会创建当天日记。 */
    ensurePrivacyRoot: () => request<{
      exists: boolean;
      rootNotebookId: string | null;
      rootNodeId: string | null;
      title: string;
      isPasswordProtected: boolean;
      unlocked: boolean;
    }>("/journals/privacy/ensure", { method: "POST" }),
    /** 获取个人日记轻量档案列表。 */
    list: (options: {
      year?: string;
      month?: string;
      from?: string;
      to?: string;
      mood?: string;
      q?: string;
      sort?: "date_desc" | "date_asc" | "updated_desc" | "updated_asc";
      offset?: number;
      limit?: number;
      tzOffsetMinutes?: number;
    } = {}) => {
      const params = new URLSearchParams();
      if (options.year) params.set("year", options.year);
      if (options.month) params.set("month", options.month);
      if (options.from) params.set("from", options.from);
      if (options.to) params.set("to", options.to);
      if (options.mood) params.set("mood", options.mood);
      if (options.q) params.set("q", options.q);
      if (options.sort) params.set("sort", options.sort);
      if (typeof options.offset === "number") params.set("offset", String(options.offset));
      if (typeof options.limit === "number") params.set("limit", String(options.limit));
      params.set("tzOffsetMinutes", String(
        options.tzOffsetMinutes ?? getEffectiveTzOffsetForApi(),
      ));
      const qs = params.toString();
      return request<{
        items: Array<{
          id: string;
          title: string;
          subtitle: string;
          journalDate: string;
          preview: string;
          moods: string[];
          createdAt: string;
          updatedAt: string;
        }>;
        total: number;
        hasMore: boolean;
        nextOffset: number | null;
        nextCursor: string | null;
      }>(`/journals/list?${qs}`);
    },
    /** 获取日记年月归档结构 */
    getArchive: () =>
      request<{
        years: Array<{
          year: string;
          count: number;
          months: Array<{
            month: string;
            count: number;
            journals: Array<{
              id: string;
              title: string;
              subtitle?: string;
              journalDate: string;
              createdAt: string;
              updatedAt: string;
            }>;
          }>;
        }>;
      }>("/journals/archive"),
  },

  // 说说图片：上传 / 删除悬空 / 拼 URL。
  // 上传时机：用户选好图就立即上传（不是发布时再传），体验上能即时看到缩略图、
  // 失败也能立即提示。返回的 id 在用户点"发布"时一并提交给 postDiary({ images })。
  // kind: "file" 上传任意文件附件（Issue #928），发布时走 postDiary({ attachments })。
  diaryImages: {
    /** 查询服务端说说媒体上限配置（Issue #958），供多端动态对齐上限与互斥口径。 */
    limits: () => request<DiaryMediaLimits>("/diary/limits", { _skipOfflineQueue: true }),
    upload: async (
      file: File,
      options: { kind?: "file" } = {},
    ): Promise<{ id: string; url: string; mimeType: string; size: number; filename?: string; type: "image" | "video" | "file" }> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      if (options.kind === "file") form.append("kind", "file");
      // Y2: 上传时即记录目标工作区，发布时再 attach 一致。
      const ws = getCurrentWorkspace();
      const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
      const res = await fetch(`${getBaseUrl()}/diary/attachments${qs}`, {
        method: "POST",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw Object.assign(
          new Error(err.error || `${options.kind === "file" ? "附件" : "图片"}上传失败: ${res.status}`),
          { status: res.status },
        );
      }
      const uploaded = await res.json();
      rememberDiaryAccessUrls(uploaded?.accessUrls);
      return uploaded;
    },
    /** 删除一张悬空（未发布）的图片。已发布的图片只能通过删除整条说说级联清理。 */
    remove: (id: string) =>
      request<{ success: boolean }>(`/diary/attachments/${id}`, { method: "DELETE" }),
    /** 为草稿、手机端本地时间线里的附件换取签名地址。 */
    sign: async (ids: string[]): Promise<void> => {
      if (!ids.length) return;
      const result = await request<{ accessUrls?: Record<string, string> }>("/diary/attachments/access-urls", {
        method: "POST", body: JSON.stringify({ ids: ids.slice(0, 500) }), _skipOfflineQueue: true,
      });
      rememberDiaryAccessUrls(result?.accessUrls);
    },
    /** 拼出图片完整 URL，给 <img src> 用。 */
    urlFor: (id: string): string => `${getBaseUrl()}${diaryAttachmentPath(id).replace(/^\/api/, "")}`,
  },

  // ========== Files（文件管理模块：统一查看/上传/删除附件资源）==========
  //
  // attachments 表承载编辑器里每一份二进制字节。文件管理模块是它的
  // "聚合视图"——给用户一个图片/文件混排的浏览入口，并支持反向引用跳回
  // 对应的笔记。为避免新增表/新增文件夹，后端直接从 attachments 聚合 +
  // 扫描 notes.content 做反查；前端只要走下面这几个接口即可。
  //
  // 上传支持"无笔记归属"：后端会自动创建/复用一个 isArchived=1 的 holder
  // note 兜底外键约束，用户看到的只是"未归档文件"。
  //
  files: {
    tools: {
      similar: (id: string, after?: string, signal?: AbortSignal) => {
        const qs = new URLSearchParams();
        const workspace = getCurrentWorkspace();
        if (workspace && workspace !== "personal") qs.set("workspaceId", workspace);
        if (after) qs.set("after", after);
        return request<SimilarImageResult>(`/files/tools/similar/${encodeURIComponent(id)}?${qs}`, { signal }).then((payload) => {
          registerAttachmentAccessResponse(payload); return payload;
        });
      },
      batchRename: (items: FileRenameItem[]) => {
        const workspace = getCurrentWorkspace();
        return request<{ success: boolean; renamed: number }>(`/files/tools/batch-rename${workspace && workspace !== "personal" ? `?workspaceId=${encodeURIComponent(workspace)}` : ""}`, { method: "POST", body: JSON.stringify({ items }) });
      },
    },
    organization: {
      aiPreview: (ids: string[], lang: "zh-CN" | "en", signal?: AbortSignal) => request<import("./assetAI").AssetAIPreview>(fileAIPath("/preview"), {method:"POST",body:JSON.stringify({ids,lang,consent:true}),signal}),
      aiConfirm: (requestId: string, items: import("./assetAI").AssetAISuggestion[]) => request<{updated:number;ids:string[];replayed:boolean}>(fileAIPath("/confirm"), {method:"POST",body:JSON.stringify({confirmed:true,requestId,items:items.map(item => ({...item,filename:undefined}))})}),
      aiSearch: (query: string, after?: string, signal?: AbortSignal) => request<import("./assetAI").AssetAISearch>(fileAIPath("/search"), {method:"POST",body:JSON.stringify({query,after,consent:true}),signal}),
      description: (id: string) => request<{description:string}>(fileAIPath(`/metadata/${encodeURIComponent(id)}`)),
      list: (params: { q?: string; tagPage?: number; smartPage?: number } = {}) => request<AssetOrganization>(fileOrganizationPath("", params)),
      get: (id: string) => request<{ tags: AssetTag[]; duplicates: Array<{id: string; filename: string}>; canManage: boolean }>(fileOrganizationPath(`/assets/${encodeURIComponent(id)}`)),
      createTag: (name: string, color?: string) => request<{tag: AssetTag}>(fileOrganizationPath("/tags"), {method: "POST", body: JSON.stringify({name, color})}),
      renameTag: (id: string, name: string, color?: string) => request<{success: boolean}>(fileOrganizationPath(`/tags/${encodeURIComponent(id)}`), {method: "PATCH", body: JSON.stringify({name, color})}),
      deleteTag: (id: string) => request<{success: boolean}>(fileOrganizationPath(`/tags/${encodeURIComponent(id)}`), {method: "DELETE"}),
      tagFiles: (ids: string[], tagIds: string[], operation: "add" | "remove") => request<{success: boolean; updated: number}>(fileOrganizationPath("/tag-files"), {method: "POST", body: JSON.stringify({ids, tagIds, operation})}),
      saveSmartFolder: (name: string, filters: AssetFilters, id?: string) => request<{smartFolder: AssetSmartFolder}>(fileOrganizationPath(`/smart-folders${id ? `/${encodeURIComponent(id)}` : ""}`), {method: id ? "PATCH" : "POST", body: JSON.stringify({name, filters})}),
      deleteSmartFolder: (id: string) => request<{success: boolean}>(fileOrganizationPath(`/smart-folders/${encodeURIComponent(id)}`), {method: "DELETE"}),
    },
    move: (ids: string[], folderId: string | null, expectedFolderIds?: Record<string, string | null>) =>
      request<{ success: boolean; moved: number; folderId: string | null; folderName: string | null }>(
        "/files/batch-move", { method: "POST", body: JSON.stringify({ ids, folderId, expectedFolderIds }) },
      ),
    setExternalAccess: (id: string, enabled: boolean) =>
      request<{ success: boolean; externalAccessEnabled: boolean }>(
        `/files/${id}/external-access`, { method: "PATCH", body: JSON.stringify({ enabled }) },
      ),
    /** 分类聚合统计。侧栏/顶栏展示"X 张图片 / Y 个文件"用。
     *  Y4: 自动注入当前工作区 scope；personal 不带、workspace 带 ?workspaceId=。
     */
    stats: () => {
      const ws = getCurrentWorkspace();
      const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
      return request<FileStats>(`/files/stats${qs}`);
    },

    /** 分页列出文件。所有筛选字段可选；默认按 createdAt desc。
     *  Y4: 自动注入 workspaceId（调用方未显式指定时）。
     *  filter=unreferenced：仅返回 scope 内"没有被任何笔记引用"的附件（含 24h 宽限期）。
     *    与 category 正交——可同时传 category=image 得到"孤儿图片"。
     *  filter=myUploads：仅返回"用户从文件管理页直接上传"的附件（noteId 指向 holder note）；
     *    可叠加 myUploadsRef=referenced/unreferenced 进一步拆分"已被笔记引用 / 还没引用"。
     */
    list: (params: {
      workspaceId?: string | null;
      category?: FileCategory;
      fileKind?: "document" | "video" | "audio" | "archive";
      createdAfter?: string;
      createdBefore?: string; recentDays?: number; minSize?: number; maxSize?: number; tagIds?: string[];
      referenceState?: AssetFilters["referenceState"]; duplicateOnly?: boolean;
      filter?: FileFilter;
      myUploadsRef?: FileMyUploadsRef;
      mime?: string;
      notebookId?: string;
      /** 仅返回"被该笔记引用过"的附件（走 attachment_references 倒排表）。 */
      noteId?: string;
      /** 按附件文件夹筛选。传 "__unarchived" 表示未归档文件。 */
      folderId?: string;
      q?: string;
      sort?: FileSortKey;
      order?: "asc" | "desc";
      page?: number;
      pageSize?: number;
    } = {}): Promise<FileListResponse> => {
      const qs = new URLSearchParams();
      // 注意：FileCategory 已收窄为 "image" | "file"，不再含 "all"。
      // 调用方（FileManager）自己维护 "all" | FileCategory 的 UI 过滤，
      // 在传进来之前就会把 "all" 映射成 undefined，这里只需非空判断。
      if (params.category) qs.set("category", params.category);
      if (params.fileKind) qs.set("fileKind", params.fileKind);
      if (params.createdAfter) qs.set("createdAfter", params.createdAfter);
      for (const key of ["createdBefore", "recentDays", "minSize", "maxSize", "referenceState", "duplicateOnly"] as const) {
        if (params[key] !== undefined && params[key] !== "") qs.set(key, String(params[key]));
      }
      if (params.tagIds?.length) qs.set("tagIds", params.tagIds.join(","));
      if (params.filter) qs.set("filter", params.filter);
      // myUploadsRef 仅在 filter=myUploads 时才有意义；后端会忽略其他场景，
      // 但为了让 URL 干净，前端只在 filter 匹配时传。
      if (params.filter === "myUploads" && params.myUploadsRef) {
        qs.set("myUploadsRef", params.myUploadsRef);
      }
      if (params.mime) qs.set("mime", params.mime);
      if (params.notebookId) qs.set("notebookId", params.notebookId);
      if (params.noteId) qs.set("noteId", params.noteId);
      if (params.folderId) qs.set("folderId", params.folderId);
      if (params.q) qs.set("q", params.q);
      if (params.sort) qs.set("sort", params.sort);
      if (params.order) qs.set("order", params.order);
      if (typeof params.page === "number") qs.set("page", String(params.page));
      if (typeof params.pageSize === "number") qs.set("pageSize", String(params.pageSize));
      // Y4: workspace scope
      const ws = params.workspaceId === undefined ? getCurrentWorkspace() : params.workspaceId;
      if (ws && ws !== "personal") qs.set("workspaceId", ws);
      const s = qs.toString();
      return request<FileListResponse>(`/files${s ? `?${s}` : ""}`).then((payload) => {
        registerAttachmentAccessResponse(payload);
        return payload;
      });
    },

    /** 取单个文件详情，含反向引用的笔记列表。按 id 查，无需 workspaceId。 */
    get: (id: string) => request<FileDetail>(`/files/${id}`).then((payload) => {
      registerAttachmentAccessResponse(payload);
      return payload;
    }),

    trash: {
      list: (page = 1, pageSize = 50) => {
        const qs = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
        const ws = getCurrentWorkspace();
        if (ws && ws !== "personal") qs.set("workspaceId", ws);
        return request<{ supported: boolean; entries: Array<{ id: string; filename: string; mimeType: string; size: number; trashedAt: string; originalFolderId: string | null }>; total: number }>(`/files/trash?${qs}`);
      },
      restore: (ids: string[]) => request<{ count: number; restored: Array<{ id: string; folderId: string | null; fallback: boolean }> }>("/files/trash/restore", { method: "POST", body: JSON.stringify({ ids }) }),
      purge: (ids: string[]) => request<{ count: number; cleanupPending: string[] }>("/files/trash/purge", { method: "POST", body: JSON.stringify({ ids, confirmation: "PERMANENTLY_DELETE" }) }),
      empty: () => {
        const ws = getCurrentWorkspace();
        const qs = ws && ws !== "personal" ? `?${new URLSearchParams({ workspaceId: ws })}` : "";
        return request<{ success: boolean; count: number; skipped: number; skippedIds?: string[]; cleanupPending: string[] }>(`/files/trash/empty${qs}`, {
          method: "POST",
          body: JSON.stringify({ confirmation: "PERMANENTLY_DELETE", ...(ws && ws !== "personal" ? { workspaceId: ws } : {}) }),
        });
      },
    },

    prepareInsert: (id: string, noteId: string) => request<FileItem>(`/files/${id}/prepare-insert`, {
      method: "POST", body: JSON.stringify({ noteId }),
    }).then((payload) => { registerAttachmentAccessResponse(payload); return payload; }),

    /** Move an unused attachment to the recoverable recycle bin after ACL and reference checks. */
    remove: (id: string) =>
      request<{ success: boolean }>(`/files/${id}`, { method: "DELETE" }),

    /**
     * 批量删除附件（含磁盘文件）。
     * 单次最多 200 个；后端逐项做 ACL，部分失败不影响其它项继续删。
     * 返回值里的 failed[] 会列出被跳过的 id 与原因，前端按需提示。
     */
    batchRemove: (ids: string[]) =>
      request<{
        success: boolean;
        deleted: number;
        failed: Array<{ id: string; reason: string }>;
      }>(`/files/batch-delete`, {
        method: "POST",
        body: JSON.stringify({ ids }),
      }),

    /**
     * 重命名附件（仅改 attachments.filename 字段；磁盘上的 <uuid>.<ext> 不动）。
     *
     * - 后端会自动补扩展名：若新名不含点，会把原扩展接上；
     * - 返回 { success, filename }，filename 是后端最终采用的名字（可能补过扩展）。
     */
    rename: (id: string, filename: string) =>
      request<{ success: boolean; filename: string; unchanged?: boolean }>(
        `/files/${id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ filename }),
        },
      ),

    /**
     * 上传一份文件到文件管理（无笔记归属时后端落到 holder note）。
     * 用 FormData；不要手动设 Content-Type，交给浏览器注入 multipart boundary。
     * Y4: 自动把 workspaceId 作为 query 传给后端；后端会把 holder note 与
     *     attachments.workspaceId 一起落到对应 scope。
     */
    upload: async (file: File, opts: { noteId?: string; notebookId?: string; folderId?: string; workspaceId?: string | null; signal?: AbortSignal; onProgress?: (loaded: number, total: number) => void } = {}): Promise<FileItem> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      form.append("originalFilename", file.name);
      if (opts.noteId) form.append("noteId", opts.noteId);
      if (opts.notebookId) form.append("notebookId", opts.notebookId);
      if (opts.folderId) form.append("folderId", opts.folderId);
      const ws = opts.workspaceId === undefined ? getCurrentWorkspace() : opts.workspaceId;
      const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
      const transport = opts.onProgress && !isNativeCapacitorUploadRuntime()
        ? fileUploadProgressFetch(opts.onProgress, file.size) : resolveUploadFetch(form);
      const res = await fetchWithAuthRefresh(`${getBaseUrl()}/files/upload${qs}`, {
        method: "POST",
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: form,
        signal: opts.signal,
      }, getBaseUrl(), transport);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw createHttpRequestError(res, err, `文件上传失败: ${res.status}`);
      }
      const payload = await res.json();
      registerAttachmentAccessResponse(payload);
      return payload;
    },
  },

  /** 图节点的附件：空间跟着图走，与当前打开的工作区无关。 */
  mindMapFiles: {
    list: (map: Pick<MindMap, "workspaceId">, params: { q?: string; sort?: FileSortKey; page?: number; pageSize?: number } = {}): Promise<FileListResponse> =>
      api.files.list({ ...params, workspaceId: map.workspaceId || "personal" }),
    get: (id: string): Promise<FileDetail> => api.files.get(encodeURIComponent(id)),
    /** 上传可能按内容去重到某篇笔记名下的文件，所以之后一律再 attach 一次。 */
    upload: async (map: Pick<MindMap, "id" | "workspaceId">, file: File): Promise<FileItem> => {
      const { id } = await api.files.upload(file, { workspaceId: map.workspaceId || "personal" });
      return api.mindMapFiles.attach(map, id);
    },
    /** 校验权限和空间。笔记名下的文件会在文件库里另存一份，返回的 id 可能与传入的不同，节点要记返回的这个。 */
    attach: (map: Pick<MindMap, "id" | "workspaceId">, id: string): Promise<FileItem> =>
      withAttachmentAccess(request<FileItem & AttachmentAccessResponse>(`/files/${encodeURIComponent(id)}/prepare-insert`, {
        method: "POST", body: JSON.stringify({ mindmapId: map.id }),
      })),
  },

  /**
   * 脑图分支转成的任务：空间跟着图走。重复提交同一个 requestId 不会重复创建。
   * 不进离线队列：离线任务用的是临时编号，不能写进图里。
   */
  mindMapTasks: {
    /** 包括已归档的任务。 */
    list: (map: Pick<MindMap, "workspaceId">): Promise<Task[]> =>
      request<Task[]>(`/tasks?filter=history${map.workspaceId ? `&workspaceId=${encodeURIComponent(map.workspaceId)}` : ""}`),
    create: (map: Pick<MindMap, "workspaceId">, data: BranchTaskRequest): Promise<Task> =>
      request<Task>(`/tasks${map.workspaceId ? `?workspaceId=${encodeURIComponent(map.workspaceId)}` : ""}`, {
        method: "POST", body: JSON.stringify(data), _skipOfflineQueue: true,
      }),
    /** 当前设备的任务中心能否显示这个空间的任务。 */
    canOpen: (() => true) as (map: Pick<MindMap, "workspaceId">) => boolean,
  },

  // Shares (分享管理)
  createShare: (data: { noteId?: string; mindmapId?: string; permission?: string; password?: string; expiresAt?: string; maxViews?: number }) =>
    request<Share>("/shares", { method: "POST", body: JSON.stringify(data) }),
  getShares: () => request<Share[]>("/shares"),
  getShareManagement: (params: import("@/types").ShareManagementQuery = {}) => {
    const qs = new URLSearchParams({ management: "1" });
    if (params.q) qs.set("q", params.q);
    if (params.status) qs.set("status", params.status);
    if (params.permission) qs.set("permission", params.permission);
    if (params.hasPassword !== undefined) qs.set("hasPassword", params.hasPassword ? "1" : "0");
    if (params.sort) qs.set("sort", params.sort);
    if (params.order) qs.set("order", params.order);
    if (params.page) qs.set("page", String(params.page));
    if (params.pageSize) qs.set("pageSize", String(params.pageSize));
    return request<import("@/types").ShareManagementResponse>(`/shares?${qs.toString()}`);
  },
  getSharesByNote: (noteId: string) => request<Share[]>(`/shares/note/${noteId}`),
  getSharesByMindMap: (mindmapId: string) => request<Share[]>(`/shares/mindmap/${mindmapId}`),
  getShare: (id: string) => request<Share>(`/shares/${id}`),
  updateShare: (id: string, data: Partial<{ permission: string; password: string | null; expiresAt: string | null; maxViews: number | null; isActive: number; resetViews: boolean; rotateToken: boolean }>) =>
    request<Share>(`/shares/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteShare: (id: string) => request(`/shares/${id}`, { method: "DELETE" }),

  // 分享状态批量查询
  getSharedNoteIds: () => request<string[]>("/shares/status/batch"),

  // 版本历史
  getNoteVersions: (noteId: string, limit = 20, offset = 0) =>
    request<{ versions: NoteVersion[]; total: number }>(`/shares/note/${noteId}/versions?limit=${limit}&offset=${offset}`),
  getNoteVersion: (noteId: string, versionId: string) =>
    request<NoteVersion>(`/shares/note/${noteId}/versions/${versionId}`),
  restoreNoteVersion: (noteId: string, versionId: string) => {
    const cacheScope = getOfflineQueueStorageKey();
    const p = request<Note>(`/shares/note/${noteId}/versions/${versionId}/restore`, { method: "POST" });
    p.then((note) => {
      void import("@/lib/syncEngine").then((m) => m.cacheNoteContent(note, cacheScope)).catch(() => { });
    }).catch(() => { });
    return p;
  },
  clearNoteVersions: (noteId: string) =>
    request<{ success: boolean; count: number }>(`/shares/note/${noteId}/versions`, { method: "DELETE" }),

  // 评论中心复用现有评论资源，不进入笔记离线写队列。
  getManagedNoteComments: (status = "all", q = "", offset = 0, limit = 30) =>
    request<NoteCommentListResponse>(`/shares/comments?${new URLSearchParams({ status, q, offset: String(offset), limit: String(limit) })}`),

  // 评论批注
  getNoteComments: (noteId: string) => request<ShareComment[]>(`/shares/note/${noteId}/comments`),
  addNoteComment: (noteId: string, data: { content: string; parentId?: string; anchorData?: string }) =>
    request<ShareComment>(`/shares/note/${noteId}/comments`, { method: "POST", body: JSON.stringify(data), _skipOfflineQueue: true }),
  deleteNoteComment: (noteId: string, commentId: string) =>
    request(`/shares/note/${noteId}/comments/${commentId}`, { method: "DELETE", _skipOfflineQueue: true }),
  toggleCommentResolved: (noteId: string, commentId: string) =>
    request<ShareComment>(`/shares/note/${noteId}/comments/${commentId}/resolve`, { method: "PATCH", _skipOfflineQueue: true }),

  // Shared (公开访问，无需 JWT)
  getShareInfo: async (token: string): Promise<ShareInfo> => {
    const res = await fetch(`${getBaseUrl()}/shared/${token}`, {
      headers: withShareSessionHeader(),
      cache: "no-store",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },
  verifySharePassword: async (token: string, password: string): Promise<{ success: boolean; accessToken: string }> => {
    const res = await fetch(`${getBaseUrl()}/shared/${token}/verify`, {
      method: "POST",
      headers: withShareSessionHeader({ "Content-Type": "application/json" }),
      body: JSON.stringify({ password }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },
  getSharedContent: async (token: string, accessToken?: string): Promise<SharedNoteContent> => {
    const headers = withShareSessionHeader(accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined);
    const res = await fetch(`${getBaseUrl()}/shared/${token}/content`, { headers, cache: "no-store" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },

  updateSharedContent: async (
    token: string,
    data: {
      title?: string;
      content?: string;
      contentText?: string;
      contentFormat?: string | null;
      version?: number;
      guestName: string;
      mindmapData?: string;
      expectedUpdatedAt?: string;
    },
    accessToken?: string,
  ): Promise<{ success?: true; noteId?: string; mindmapId?: string; title: string; mindmapData?: string; contentFormat?: string | null; version: number; updatedAt: string; guestName?: string }> => {
    const headers = withShareSessionHeader({
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    });
    const res = await fetch(`${getBaseUrl()}/shared/${token}/content`, {
      method: "PUT", headers, body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const error = new Error(err.error || `请求失败: ${res.status}`) as Error & { code?: string; currentVersion?: number; status?: number };
      error.code = err.code;
      error.currentVersion = err.currentVersion;
      error.status = res.status;
      throw error;
    }
    return res.json();
  },

  pollSharedNote: async (token: string, accessToken?: string): Promise<{ version: number; updatedAt: string }> => {
    const headers = withShareSessionHeader(accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined);
    const res = await fetch(`${getBaseUrl()}/shared/${token}/poll`, { headers, cache: "no-store" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },

  getSharedComments: async (token: string, accessToken?: string): Promise<ShareComment[]> => {
    const headers = withShareSessionHeader(accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined);
    const res = await fetch(`${getBaseUrl()}/shared/${token}/comments`, { headers, cache: "no-store" });
    if (!res.ok) return [];
    return res.json();
  },
  addSharedComment: async (token: string, data: { content: string; parentId?: string; guestName?: string }, accessToken?: string): Promise<ShareComment> => {
    const headers = withShareSessionHeader({
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    });
    const res = await fetch(`${getBaseUrl()}/shared/${token}/comments`, {
      method: "POST", headers, body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `请求失败: ${res.status}`);
    }
    return res.json();
  },

  // AI
  getAISettings: () =>
    request<{ ai_provider: string; ai_api_url: string; ai_api_key: string; ai_api_key_set: boolean; ai_model: string }>("/ai/settings"),
  updateAISettings: (data: { ai_provider?: string; ai_api_url?: string; ai_api_key?: string; ai_model?: string }) =>
    request<{ ai_provider: string; ai_api_url: string; ai_api_key: string; ai_api_key_set: boolean; ai_model: string }>("/ai/settings", {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  testAIConnection: () =>
    request<{ success: boolean; message?: string; error?: string }>("/ai/test", {
      method: "POST",
      body: JSON.stringify({}),
    }),
  getAIModels: () =>
    request<{ models: { id: string; name: string }[] }>("/ai/models"),
  aiChat: async (action: string, text: string, context?: string, onChunk?: (chunk: string) => void, customPrompt?: string): Promise<string> => {
    const token = getToken();
    const res = await fetch(`${getBaseUrl()}/ai/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ action, text, context, ...(customPrompt ? { customPrompt } : {}) }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `AI 请求失败: ${res.status}`);
    }

    let result = "";
    const emit = (chunks: string[]) => {
      for (const c of chunks) {
        if (!c) continue;
        result += c;
        onChunk?.(c);
      }
    };

    // 部分 Android WebView 不支持 res.body 流（返回 null）。这种情况下退化为
    // "等响应结束、整段拿到 text 再按 SSE 协议解析一次"——失去打字机效果，
    // 但至少不会把 {"t":...}{"t":...} 原样喂给用户看。
    if (!res.body || typeof res.body.getReader !== "function") {
      const fullText = await res.text();
      const { events } = parseSseChunks(fullText + "\n\n");
      for (const data of events) {
        if (data === "[DONE]") break;
        emit(extractContentChunks(data));
      }
      return result;
    }

    // 流式路径：用 parseSseChunks 切事件，再用 extractContentChunks 兜底解析
    // "多对象合并到一个 data 行"的 Android WebView 退化情况（见 splitConcatenatedJson 注释）。
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let done = false;
    while (!done) {
      const r = await reader.read();
      done = r.done;
      if (r.value) buffer += decoder.decode(r.value, { stream: true });
      const parsed = parseSseChunks(buffer);
      buffer = parsed.rest;
      for (const data of parsed.events) {
        if (data === "[DONE]") { done = true; break; }
        emit(extractContentChunks(data));
      }
    }
    // 收尾：buffer 里可能残留一帧（流结束时未必有 \n\n），强制再走一遍解析
    if (buffer.trim()) {
      const tail = parseSseChunks(buffer + "\n\n");
      for (const data of tail.events) {
        if (data === "[DONE]") break;
        emit(extractContentChunks(data));
      }
    }
    return result;
  },

  aiAsk: async (
    question: string,
    history?: { role: string; content: string }[],
    onChunk?: (chunk: string) => void,
    onReferences?: (refs: {
      id: string;
      title: string;
      // v8：附件命中时后端会把 kind='attachment' + attachmentId/filename 一起发。
      // 老后端没有这些字段，这里标为可选保持前后向兼容。
      kind?: "note" | "attachment";
      attachmentId?: string;
      attachmentFilename?: string;
    }[]) => void,
    options?: { notebookId?: string; includeChildren?: boolean }
  ): Promise<string> => {
    const token = getToken();
    // v7 RAG 隔离：把当前 scope 透传给后端
    //   personal → 不带 ?workspaceId（后端按 workspaceId IS NULL 走个人空间）
    //   <uuid>   → 带 ?workspaceId=<uuid>（后端校验成员身份后按工作区检索）
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/ask${qs}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ question, history, notebookId: options?.notebookId, includeChildren: options?.includeChildren }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `AI 请求失败: ${res.status}`);
    }

    let result = "";
    const handleArray = (arr: any[]) => {
      // 后端在内容流里夹一条数组 = 参考笔记列表 [{id,title},...]
      if (arr.length > 0 && arr[0]?.id && arr[0]?.title) {
        onReferences?.(arr);
      }
    };
    const emit = (chunks: string[]) => {
      for (const c of chunks) {
        if (!c) continue;
        result += c;
        onChunk?.(c);
      }
    };

    if (!res.body || typeof res.body.getReader !== "function") {
      const fullText = await res.text();
      const { events } = parseSseChunks(fullText + "\n\n");
      for (const data of events) {
        if (data === "[DONE]") break;
        emit(extractContentChunks(data, handleArray));
      }
      return result;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let done = false;
    while (!done) {
      const r = await reader.read();
      done = r.done;
      if (r.value) buffer += decoder.decode(r.value, { stream: true });
      const parsed = parseSseChunks(buffer);
      buffer = parsed.rest;
      for (const data of parsed.events) {
        if (data === "[DONE]") { done = true; break; }
        emit(extractContentChunks(data, handleArray));
      }
    }
    if (buffer.trim()) {
      const tail = parseSseChunks(buffer + "\n\n");
      for (const data of tail.events) {
        if (data === "[DONE]") break;
        emit(extractContentChunks(data, handleArray));
      }
    }
    return result;
  },

  getKnowledgeStats: async (): Promise<{
    noteCount: number;
    ftsCount: number;
    notebookCount: number;
    tagCount: number;
    recentTopics: string[];
    indexed: boolean;
  }> => {
    const token = getToken();
    // v7：按当前 scope 拉统计；个人空间不带 workspaceId
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/knowledge-stats${qs}`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) throw new Error("获取知识库统计失败");
    return res.json();
  },

  // AI 聊天记录：跨会话持久化到后端（v10 起支持多会话）
  notebookSummary: async (notebookId: string, includeChildren = true): Promise<{ summary: string; noteCount: number }> => {
    const token = getToken();
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/notebook-summary${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ notebookId, includeChildren }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || `请求失败: ${res.status}`); }
    return res.json();
  },
  notebookMermaid: async (notebookId: string, includeChildren = true, diagramType: "mindmap" | "flowchart" = "mindmap"): Promise<{ mermaid: string; diagramType: string; noteCount: number }> => {
    const token = getToken();
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/notebook-mermaid${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ notebookId, includeChildren, diagramType }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || `请求失败: ${res.status}`); }
    return res.json();
  },
  fixMermaid: async (source: string, error: string): Promise<{ source: string }> => {
    const token = getToken();
    const res = await fetch(`${getBaseUrl()}/ai/fix-mermaid`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ source, error }),
    });
    if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || `请求失败: ${res.status}`); }
    return res.json();
  },

  // 这些方法失败时抛错由调用方决定如何容错（通常面板加载失败就退回空列表即可）。
  getAiChatHistory: async (
    limit = 100,
    conversationId?: string,
  ): Promise<{
    messages: {
      id: string;
      role: "user" | "assistant";
      content: string;
      references?: {
        id: string;
        title: string;
        kind?: "note" | "attachment";
        attachmentId?: string;
        attachmentFilename?: string;
      }[];
      createdAt: string;
    }[];
    conversationId: string | null;
  }> => {
    const token = getToken();
    const params = new URLSearchParams();
    params.set("limit", String(limit));
    if (conversationId) params.set("conversationId", conversationId);
    const res = await fetch(`${getBaseUrl()}/ai/chat-history?${params.toString()}`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) throw new Error("加载聊天记录失败");
    return res.json();
  },

  appendAiChatHistory: async (msg: {
    id?: string;
    conversationId?: string;
    role: "user" | "assistant";
    content: string;
    references?: {
      id: string;
      title: string;
      kind?: "note" | "attachment";
      attachmentId?: string;
      attachmentFilename?: string;
    }[];
  }): Promise<{ ok: boolean; id?: string; createdAt?: string; skipped?: boolean; conversationId?: string }> => {
    const token = getToken();
    const res = await fetch(`${getBaseUrl()}/ai/chat-history`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(msg),
    });
    if (!res.ok) throw new Error("保存聊天记录失败");
    return res.json();
  },

  clearAiChatHistory: async (conversationId?: string): Promise<{ ok: boolean; deleted: number }> => {
    const token = getToken();
    const params = new URLSearchParams();
    if (conversationId) params.set("conversationId", conversationId);
    const qs = params.toString();
    const res = await fetch(`${getBaseUrl()}/ai/chat-history${qs ? `?${qs}` : ""}`, {
      method: "DELETE",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) throw new Error("清空聊天记录失败");
    return res.json();
  },

  // ========== AI 会话（多对话）==========
  // 约定：一个会话就是一个"话题"，可改名、可删除。消息通过 conversationId 挂到会话。
  // 列表失败由组件自行兜底（退化到"空列表 + 创建默认会话"即可）。
  aiConversations: {
    list: () =>
      request<{
        conversations: {
          id: string;
          title: string;
          archived: boolean;
          createdAt: string;
          updatedAt: string;
          messageCount: number;
          lastMessage: string | null;
          lastRole: string | null;
        }[];
      }>("/ai/conversations"),
    create: (data?: { title?: string }) =>
      request<{
        conversation: {
          id: string;
          title: string;
          archived: boolean;
          createdAt: string;
          updatedAt: string;
          messageCount: number;
          lastMessage: string | null;
          lastRole: string | null;
        };
      }>("/ai/conversations", {
        method: "POST",
        body: JSON.stringify(data || {}),
      }),
    update: (id: string, data: { title?: string; archived?: boolean }) =>
      request<{ ok: boolean }>(`/ai/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    remove: (id: string) =>
      request<{ ok: boolean }>(`/ai/conversations/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
  },

  // ========== AI 自定义指令模板（P2）==========
  // 与写作助手的"自定义指令"配合：列出 / 创建 / 更新 / 删除 / 点击计数。
  // 所有失败情况都抛 Error，调用方自行 toast；列表失败退化为空数组由组件容错。
  aiPrompts: {
    list: () =>
      request<{
        items: {
          id: string;
          name: string;
          prompt: string;
          usageCount: number;
          lastUsedAt: string | null;
          createdAt: string;
          updatedAt: string;
        }[];
      }>("/ai/prompts"),
    create: (data: { name: string; prompt: string }) =>
      request<{
        id: string;
        name: string;
        prompt: string;
        usageCount: number;
        lastUsedAt: string | null;
        createdAt: string;
        updatedAt: string;
      }>("/ai/prompts", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: { name: string; prompt: string }) =>
      request<{
        id: string;
        name: string;
        prompt: string;
        usageCount: number;
        lastUsedAt: string | null;
        createdAt: string;
        updatedAt: string;
      }>(`/ai/prompts/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    remove: (id: string) =>
      request<{ ok: boolean }>(`/ai/prompts/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    touch: (id: string) =>
      request<{ ok: boolean }>(`/ai/prompts/${encodeURIComponent(id)}/touch`, {
        method: "POST",
      }),
  },

  // ========== AI 自动归类（P3）==========
  // 让 AI 根据笔记内容推荐目标笔记本；返回最多 3 条建议按 confidence 降序。
  // 前端拿到建议后可直接用 api.updateNote 移动，或让用户确认后再移动。
  // workspaceId 自动从当前 scope 注入（个人空间不带，沿用其他 AI 端点约定）。
  aiClassify: (params: { noteId?: string; title?: string; content?: string }) => {
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    return request<{
      suggestions: {
        notebookId: string;
        notebookName: string;
        path: string;
        confidence: number;
        reason: string;
      }[];
      currentNotebookId?: string | null;
    }>(`/ai/classify${qs}`, {
      method: "POST",
      body: JSON.stringify({
        noteId: params.noteId,
        title: params.title,
        content: params.content,
      }),
    });
  },



  // ③ 文档智能解析
  parseDocument: async (
    file: File,
    options?: { notebookId?: string; formatMode?: "markdown" | "note" }
  ): Promise<{
    success: boolean;
    markdown: string;
    fileName?: string;
    noteId?: string;
    saved?: boolean;
    error?: string;
  }> => {
    const token = getToken();
    const form = new FormData();
    form.append("file", file);
    if (options?.notebookId) form.append("notebookId", options.notebookId);
    if (options?.formatMode) form.append("formatMode", options.formatMode);
    const res = await fetch(`${getBaseUrl()}/ai/parse-document`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `解析失败: ${res.status}`);
    }
    return res.json();
  },

  // ⑤ 批量 Markdown 格式化
  batchFormatNotes: async (noteIds: string[]): Promise<{
    total: number;
    success: number;
    failed: number;
    results: { id: string; title: string; success: boolean; error?: string }[];
  }> => {
    return request("/ai/batch-format", {
      method: "POST",
      body: JSON.stringify({ noteIds }),
    });
  },

  // ⑥ 知识库文档导入
  importToKnowledge: async (
    files: File[],
    notebookId?: string
  ): Promise<{
    total: number;
    success: number;
    failed: number;
    notebookId: string;
    results: { fileName: string; success: boolean; noteId?: string; error?: string }[];
  }> => {
    const token = getToken();
    const form = new FormData();
    for (const file of files) {
      form.append("files", file);
    }
    if (notebookId) form.append("notebookId", notebookId);
    // v7：与 getKnowledgeStats 一致——按当前 scope 上传；
    // 个人空间不带 workspaceId，工作区把当前 workspaceId 透传给后端，
    // 后端会把笔记/笔记本写到对应 scope，避免落到个人空间。
    const ws = getCurrentWorkspace();
    const qs = ws && ws !== "personal" ? `?workspaceId=${encodeURIComponent(ws)}` : "";
    const res = await fetch(`${getBaseUrl()}/ai/import-to-knowledge${qs}`, {
      method: "POST",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `导入失败: ${res.status}`);
    }
    return res.json();
  },

  issues: {
    list: (workspaceId: string, status = "all", offset = 0) => request<IssueListResponse>(`/workspace-issues?${new URLSearchParams({ workspaceId, status, offset: String(offset) })}`),
    get: (id: string) => request<WorkspaceIssueDetail>(`/workspace-issues/${encodeURIComponent(id)}`),
    create: (data: { workspaceId: string; title: string; content: string; relatedNoteId?: string | null }) => request<WorkspaceIssue>("/workspace-issues", { method: "POST", body: JSON.stringify(data), _skipOfflineQueue: true }),
    update: (id: string, data: { title?: string; content?: string; status?: "open" | "closed"; relatedNoteId?: string | null }) => request<WorkspaceIssue>(`/workspace-issues/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(data), _skipOfflineQueue: true }),
    activity: (id: string, offset = 0) => request<{ items: IssueActivity[]; total: number }>(`/workspace-issues/${encodeURIComponent(id)}/activity?offset=${offset}`),
    comment: (id: string, content: string, parentId?: string) => request<{ id: string }>(`/workspace-issues/${encodeURIComponent(id)}/comments`, { method: "POST", body: JSON.stringify({ content, parentId }), _skipOfflineQueue: true }),
    editComment: (id: string, commentId: string, content: string) => request<{ success: boolean }>(`/workspace-issues/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, { method: "PATCH", body: JSON.stringify({ content }), _skipOfflineQueue: true }),
    deleteComment: (id: string, commentId: string) => request<{ success: boolean }>(`/workspace-issues/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`, { method: "DELETE", _skipOfflineQueue: true }),
  },
  notifications: {
    list: (unread = false, offset = 0, limit = 30) => request<NotificationListResponse>(`/notifications?unread=${unread}&offset=${offset}&limit=${limit}`),
    read: (id: string) => request<{ success: boolean }>(`/notifications/${encodeURIComponent(id)}/read`, { method: "POST", _skipOfflineQueue: true }),
    readAll: () => request<{ success: boolean }>("/notifications/read-all", { method: "POST", _skipOfflineQueue: true }),
  },

  // ========== Workspaces (Phase 1 多用户协作) ==========
  getWorkspaces: () => request<Workspace[]>("/workspaces"),
  /**
   * 系统管理员：列出所有工作区（含 ownerName / ownerUsername），用于
   * 「设置 → 工作区管理」面板。后端用 requireAdmin 闸门，普通用户调用会 403。
   */
  listAllWorkspaces: () => request<WorkspaceAdminItem[]>("/workspaces/all"),
  getWorkspace: (id: string) => request<Workspace>(`/workspaces/${id}`),
  createWorkspace: (data: { name: string; description?: string; icon?: string }) =>
    request<Workspace>("/workspaces", { method: "POST", body: JSON.stringify(data) }),
  updateWorkspace: (id: string, data: { name?: string; description?: string; icon?: string }) =>
    request<Workspace>(`/workspaces/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteWorkspace: (id: string) => request(`/workspaces/${id}`, { method: "DELETE" }),
  leaveWorkspace: (id: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/leave`, { method: "POST" }),

  // 成员
  getWorkspaceMembers: (id: string) => request<WorkspaceMember[]>(`/workspaces/${id}/members`),
  addWorkspaceMember: (id: string, data: { userId: string; role?: WorkspaceRole }) =>
    request<{ success: boolean; userId: string; role: WorkspaceRole }>(`/workspaces/${id}/members`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  transferWorkspaceOwner: (id: string, targetUserId: string) =>
    request<{ success: boolean; ownerId: string }>(`/workspaces/${id}/transfer-owner`, {
      method: "POST",
      body: JSON.stringify({ targetUserId }),
    }),
  updateWorkspaceMember: (id: string, userId: string, role: WorkspaceRole) =>
    request<{ success: boolean }>(`/workspaces/${id}/members/${userId}`, {
      method: "PUT",
      body: JSON.stringify({ role }),
    }),
  removeWorkspaceMember: (id: string, userId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/members/${userId}`, { method: "DELETE" }),

  // 邀请
  getWorkspaceInvites: (id: string) => request<WorkspaceInvite[]>(`/workspaces/${id}/invites`),
  createWorkspaceInvite: (id: string, data: { role?: WorkspaceRole; maxUses?: number; expiresAt?: string }) =>
    request<WorkspaceInvite>(`/workspaces/${id}/invites`, { method: "POST", body: JSON.stringify(data) }),
  deleteWorkspaceInvite: (id: string, inviteId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/invites/${inviteId}`, { method: "DELETE" }),
  joinWorkspace: (code: string) =>
    request<{ success: boolean; workspace?: Workspace; role?: WorkspaceRole; alreadyMember?: boolean; workspaceId?: string }>(
      "/workspaces/join",
      { method: "POST", body: JSON.stringify({ code }) },
    ),

  // ========== 工作区功能开关（Phase 1 数据隔离）==========
  // 约定：
  //   - 后端返回 normalized 结构（所有 key 都有 boolean 值，undefined 语义已被后端回填为 true）。
  //   - 前端可直接 setState，无需再做 undefined=true 的容错。
  //   - PUT 是 PATCH 语义：只传要改的 key，后端会与现有配置合并。
  getWorkspaceFeatures: (id: string) =>
    request<WorkspaceFeatures>(`/workspaces/${id}/features`),
  updateWorkspaceFeatures: (id: string, patch: Partial<WorkspaceFeatures>) =>
    request<WorkspaceFeatures>(`/workspaces/${id}/features`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  // 工作区用户组（P2）
  getWorkspaceGroups: (id: string) =>
    request<WorkspaceGroup[]>(`/workspaces/${id}/groups`),
  createWorkspaceGroup: (id: string, data: { name: string; description?: string }) =>
    request<WorkspaceGroup>(`/workspaces/${id}/groups`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateWorkspaceGroup: (id: string, groupId: string, data: { name?: string; description?: string }) =>
    request<WorkspaceGroup>(`/workspaces/${id}/groups/${groupId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteWorkspaceGroup: (id: string, groupId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/groups/${groupId}`, {
      method: "DELETE",
    }),
  addWorkspaceGroupMember: (id: string, groupId: string, userId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/groups/${groupId}/members`, {
      method: "POST",
      body: JSON.stringify({ userId }),
    }),
  removeWorkspaceGroupMember: (id: string, groupId: string, userId: string) =>
    request<{ success: boolean }>(`/workspaces/${id}/groups/${groupId}/members/${userId}`, {
      method: "DELETE",
    }),

  // 工作区动态流与空间级审计（P2）
  getWorkspaceActivity: (id: string, category: WorkspaceActivityCategory = "all", limit = 30) => {
    const qs = new URLSearchParams({ category, limit: String(limit) });
    return request<WorkspaceActivityResponse>(`/workspaces/${id}/activity?${qs.toString()}`);
  },

  // ========== 数据库文件（.data）导出 / 导入 / 占用统计 ==========
  //
  // - getDataFileInfo  所有登录用户可见；普通用户看自己数据量，管理员额外拿到整库文件大小/data 目录占用
  // - exportDataFile   管理员下载当前 `.data` 文件（SQLite 在线快照）
  // - importDataFile   管理员上传 `.data` 文件覆盖当前库（需 sudo + 重启后端）
  dataFile: {
    getInfo: () =>
      request<{
        dbFile: { path?: string; main: number; wal: number; shm: number; total: number };
        user: {
          notes: { count: number; bytes: number };
          attachments: { count: number; bytes: number };
          notebookCount: number;
          totalBytes: number;
        };
        system: {
          noteCount: number;
          userCount: number;
          notebookCount: number;
          dataDirBytes?: number;
          dataDirPath?: string;
        };
      }>("/data-file/info"),

    /**
     * 下载当前数据库文件。用浏览器原生下载流程：
     *   - fetch 返回 Blob（带 Content-Disposition filename）
     *   - 生成 ObjectURL → <a download> → click → revoke
     * 不走 request()，因为 request 只处理 JSON。
     */
    downloadExport: async () => {
      const token = localStorage.getItem("nowen-token");
      const res = await fetch(`${getBaseUrl()}/data-file/export`, {
        method: "GET",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`导出失败: ${res.status} ${errText}`);
      }
      // 从 Content-Disposition 里提取 filename
      const cd = res.headers.get("Content-Disposition") || "";
      const m = cd.match(/filename="?([^";]+)"?/);
      const fallbackTs = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const filename = m?.[1] || `nowen-note-${fallbackTs}.data`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { filename, size: blob.size };
    },

    /**
     * 上传 `.data` 文件替换当前库。
     * 需要 sudoToken（通过 withSudo 或 requestSudoToken 获取）。
     * 成功后 requireRestart=true —— 调用方必须明确提示用户重启后端。
     */
    uploadImport: async (file: File, sudoToken: string) => {
      const token = localStorage.getItem("nowen-token");
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${getBaseUrl()}/data-file/import`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-Sudo-Token": sudoToken,
          // 注意：不要手动设 Content-Type，浏览器会自动加 boundary
        },
        body: form,
      });
      const body = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) {
        const err = new Error(body?.error || `导入失败: ${res.status}`) as Error & { code?: string; status?: number };
        err.code = body?.code;
        err.status = res.status;
        throw err;
      }
      return body as { success: true; requireRestart: boolean; message: string; size: number; preImportBackup: string };
    },

    /**
     * 清理孤儿附件：
     *   - DB 孤儿：attachments 行对应 note 不存在
     *   - 内容孤儿：note 还在，但 notes.content 里不再引用该附件（解决"清理
     *     完文件管理里还能看到孤立图片"的问题）。有 24h 宽限期避免误杀新上传。
     *   - 磁盘孤儿：磁盘上有文件但 DB 无登记（仅管理员）
     *
     * @param dryRun 仅返回"将要清理"的统计，不真动磁盘/DB。
     *               前端用来显示"可回收 X MB / 共 N 项"的徽标。
     */
    cleanupOrphans: (opts?: { dryRun?: boolean; graceHours?: number }) => {
      const qs = new URLSearchParams();
      if (opts?.dryRun) qs.set("dryRun", "1");
      if (typeof opts?.graceHours === "number") qs.set("graceHours", String(opts.graceHours));
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return request<{
        success: true;
        dryRun: boolean;
        graceHours: number;
        // DB 孤儿
        dbOrphansRemoved: number;
        dbOrphanFilesRemoved: number;
        dbOrphanBytes: number;
        // 内容孤儿（本次新增）
        contentOrphansRemoved: number;
        contentOrphanFilesRemoved: number;
        contentOrphanBytes: number;
        // 磁盘孤儿
        diskOrphansRemoved: number;
        diskOrphanBytes: number;
        diskScanSkipped: boolean;
        // 汇总
        totalFreedBytes: number;
        totalRemovedItems: number;
      }>(`/data-file/cleanup-orphans${suffix}`, { method: "POST" });
    },

    /**
     * 压缩 SQLite 数据库（VACUUM）——真正把删除后的空闲 page 释放回磁盘。
     * 仅管理员可执行。
     */
    vacuum: () =>
      request<{
        success: true;
        before: { main: number; wal: number; shm: number; total: number };
        after: { main: number; wal: number; shm: number; total: number };
        freed: number;
      }>("/data-file/vacuum", { method: "POST" }),
  },

  // ============================================================
  // 数据备份（B 系列）
  // ------------------------------------------------------------
  // 备份与 dataFile 区别：
  //   - dataFile 直接吐 raw `.data` SQLite 文件，给"换机器迁库"用；
  //   - backup   产生带 meta.json 的 zip（含附件 / 字体 / 插件 / 上传文件 / 加密 secret），
  //     是\"灾备\"语义，由后端 BackupManager 周期性写到独立卷。
  //
  // 健康指标 (/status) 字段供前端渲染:
  //   degraded                 → 需要红色横幅
  //   consecutiveFailures      → 连续失败次数（≥3 触发 degraded）
  //   hoursSinceLastSuccess    → 距上次成功小时数；超过 2x 间隔会触发 degraded
  //   sameVolume               → 备份目录与数据目录同卷（黄色告警）
  //   backupDirWritable=false  → 红色：根本写不进去
  //   lastFailureReason        → 鼠标 hover 看具体错误
  // ============================================================
  backup: {
    /** 健康指标（B4） */
    status: () =>
      request<{
        lastSuccessAt: string | null;
        lastFailureAt: string | null;
        lastFailureReason: string | null;
        consecutiveFailures: number;
        degraded: boolean;
        autoBackupRunning: boolean;
        autoBackupIntervalHours: number;
        autoBackupMode?: "interval" | "daily";
        autoBackupDailyAt?: string;
        autoBackupTimeZone?: string | null;
        autoBackupServerTimeZone?: string;
        autoBackupKeepCount?: number;
        autoBackupEmailOnSuccess?: boolean;
        autoBackupEmailTo?: string;
        autoBackupNextRunAt?: string | null;
        hoursSinceLastSuccess: number | null;
        backupDir: string;
        dataDir: string;
        sameVolume: boolean;
        backupDirWritable: boolean;
        backupDirFreeBytes: number | null;
      }>("/backups/status"),

    /** 列出所有备份 */
    list: () =>
      request<Array<{
        id: string;
        filename: string;
        size: number;
        type: "full" | "db-only";
        createdAt: string;
        noteCount: number;
        notebookCount: number;
        checksum: string;
        formatVersion: number;
        schemaVersion: number;
        description?: string;
      }>>("/backups"),

    /** 创建一次备份（管理员 + sudo） */
    create: (type: "full" | "db-only" = "db-only", sudoToken?: string, description?: string) =>
      request<{
        id: string;
        filename: string;
        size: number;
      }>("/backups", { method: "POST", body: JSON.stringify({ type, description }), sudoToken }),

    /** 完整备份后台任务：创建请求立即返回，前端通过 get 轮询直到可下载。 */
    fullJobs: {
      start: (sudoToken?: string, description?: string) =>
        request<{
          id: string;
          state: "queued" | "running" | "ready" | "error";
          message: string;
          backup?: { filename: string; size: number };
          downloadToken?: string;
          error?: string;
        }>("/backups/full-jobs", {
          method: "POST",
          body: JSON.stringify({ description }),
          sudoToken,
        }),
      get: (jobId: string) =>
        request<{
          id: string;
          state: "queued" | "running" | "ready" | "error";
          message: string;
          backup?: { filename: string; size: number };
          downloadToken?: string;
          error?: string;
        }>(`/backups/full-jobs/${encodeURIComponent(jobId)}`),
    },

    /**
     * 导入外部备份文件（.bak / .zip）到当前实例的备份仓库（管理员 + sudo）。
     *
     * 典型场景：
     *   - 管理员收到「发送到邮箱」的 .bak 附件，想在别的实例接上；
     *   - 从 U盘 / 异机拷贝 nowen-backup-*.zip 过来。
     *
     * 导入本身不触及现网数据——文件只是被放进 backupDir 并补齐 meta.json。要真
     * 正应用它，管理员还需要在列表里点「恢复」，走 dryRun 预览 + sudo 二次确认
     * 的完整流程，与就地创建的备份完全同构。
     *
     * 约束（违反会返回 400）：
     *   - 扩展名必须是 .bak / .zip；
     *   - .bak 文件头必须是 SQLite；.zip 必须含 meta.json + db.sqlite；
     *   - 单文件 ≤ 500MB（超限请用服务器文件系统拷贝到 backupDir）。
     *
     * 注意：本调用绕过 request() 通用封装，因为 Content-Type 需要让浏览器
     * 自动带上 multipart boundary；错误同样以 Error 抛出（带 code / status）。
     */
    upload: async (
      file: File,
      sudoToken: string,
      description?: string,
    ): Promise<{
      id: string;
      filename: string;
      size: number;
      type: "full" | "db-only";
      createdAt: string;
      noteCount: number;
      notebookCount: number;
      checksum: string;
      formatVersion: number;
      schemaVersion: number;
      description?: string;
    }> => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      if (description) form.append("description", description);
      const res = await fetch(`${getBaseUrl()}/backups/upload`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-Sudo-Token": sudoToken,
          // 注意：不要手动设 Content-Type，浏览器会自动加 boundary
        },
        body: form,
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const err = new Error(
          (body?.error as string) || `导入失败: ${res.status}`,
        ) as Error & { code?: string; status?: number };
        err.code = body?.code as string | undefined;
        err.status = res.status;
        throw err;
      }
      return body as Awaited<ReturnType<typeof api.backup.upload>>;
    },

    /**
     * 启停自动备份（管理员 + sudo）
     *
     * 后端把全量配置持久化到 system_settings.backup:auto，重启后由
     * BackupManager.readEffectiveAutoConfig 读取并按需启动。
     *
     * 旧签名 setAuto(enabled, intervalHours, sudoToken) 仍可用——
     * 新增的 mode/dailyAt/keepCount/email* 缺省时由后端走默认值；
     * keepCount 只约束 db-only，full 仅支持用户主动删除。
     */
    setAuto: (
      enabled: boolean,
      intervalHours?: number,
      sudoToken?: string,
      extra?: {
        mode?: "interval" | "daily";
        dailyAt?: string;
        timeZone?: string;
        keepCount?: number;
        emailOnSuccess?: boolean;
        emailTo?: string;
      },
    ) =>
      request<{
        success: true;
        message: string;
        enabled: boolean;
        intervalHours: number;
        mode?: "interval" | "daily";
        dailyAt?: string;
        timeZone?: string;
        keepCount?: number;
        emailOnSuccess?: boolean;
        emailTo?: string;
      }>(
        "/backups/auto",
        {
          method: "POST",
          body: JSON.stringify({ enabled, intervalHours, ...(extra || {}) }),
          sudoToken,
        },
      ),

    /** 删除一份备份（管理员 + sudo） */
    remove: (filename: string, sudoToken?: string) =>
      request<{ success: boolean }>(`/backups/${encodeURIComponent(filename)}`, { method: "DELETE", sudoToken }),

    /**
     * 从备份恢复。
     *
     * **强烈推荐两步走**：
     *   1. dryRun=true（无需 sudoToken）→ 拿到将清空 / 插入 多少行的预览，
     *      在 UI 弹"确认"对话框；
     *   2. dryRun=false（**必须** sudoToken）→ 真正执行；后端会先做安全备份再覆盖。
     *
     * 单步直接 dryRun=false 也能跑，只是 UX 极差（用户没机会看到影响范围）。
     */
    restore: (filename: string, dryRun: boolean, sudoToken?: string) =>
      request<{
        success: boolean;
        error?: string;
        stats?: Record<string, number>;
        dryRun?: {
          tables: { name: string; willClear: number; willInsert: number }[];
          files: { attachments: number; fonts: number; plugins: number };
          schemaVersion: number;
          backupType?: "full" | "db-only" | "legacy";
          attachmentAudit?: {
            metaCount: number | null;
            metaBytes: number | null;
            archiveCount: number;
            stagedCount?: number;
            stagedBytes?: number;
            dbRows: number;
            dbDistinctPaths: number;
            missingDbPaths: string[];
            objectStorageEnabled: boolean;
          };
        };
      }>(`/backups/${encodeURIComponent(filename)}/restore?dryRun=${dryRun ? 1 : 0}`, {
        method: "POST",
        body: JSON.stringify({ dryRun }),
        sudoToken: dryRun ? undefined : sudoToken,
      }),

    /**
     * 当前生效的备份目录 + 数据目录。
     * 用于在配置区显示 "现在备份写到哪 / dataDir 是哪"，让管理员判断是否需要切换。
     */
    getDir: () => request<{ backupDir: string; dataDir: string }>("/backups/dir"),

    /**
     * 切换备份目录。
     *
     * **强烈推荐两步走**：
     *   1. dryRun=true（无需 sudoToken）→ 拿到 ok/reason/sameVolume/freeBytes，
     *      在 UI 提前显示 "同卷警告 / 不可写报错 / 可用空间"；
     *   2. dryRun=false（**必须** sudoToken）→ 真正切换并持久化到 system_settings；
     *      切换后旧目录的备份文件不会被自动迁移（需要的话管理员手动 cp）。
     *
     * 后端约束（违反会返回 400 + reason）：
     *   - 必须绝对路径（reason: "not_absolute"）
     *   - 不能等于 dataDir（"equals_data_dir"）
     *   - 不能位于 dataDir 内部（"inside_data_dir"）
     *   - 必须可创建（"create_failed"）+ 可写（"not_writable"）
     */
    setDir: (dirPath: string, dryRun: boolean, sudoToken?: string) =>
      request<{
        ok: boolean;
        dryRun?: boolean;
        resolved: string;
        sameVolume?: boolean;
        freeBytes?: number | null;
        // 失败时
        reason?: "not_absolute" | "inside_data_dir" | "equals_data_dir" | "create_failed" | "not_writable";
        message?: string;
      }>(`/backups/dir?dryRun=${dryRun ? 1 : 0}`, {
        method: "POST",
        body: JSON.stringify({ path: dirPath, dryRun }),
        sudoToken: dryRun ? undefined : sudoToken,
      }),

    /**
     * 将一份备份作为附件发送到指定邮箱（管理员 + sudo）。
     *
     * 前置条件：
     *   - 必须先在 /api/email/smtp 配好 SMTP 并 enabled=true；
     *   - 附件上限 25 MB，超限后端返回 413 + ATTACHMENT_TOO_LARGE。
     *
     * 附件格式选择（createNew）：
     *   - 不传 / "current"：直接发送 URL 里指定的 filename 备份；
     *   - "full"   ：后端现场生成一份新的 .zip 全量备份再发送（会留在备份列表中）；
     *   - "db-only"：后端现场生成一份新的 .bak 数据库快照再发送（会留在备份列表中）。
     *
     * 这样用户不用手动先"创建 → 再发送"，在一步操作内就能完成
     * "归档 + 投递邮箱"，同时保留可追溯的本地副本。
     *
     * 设计注记：
     *   - note 只是一行可选备注，附加在邮件正文固定模板之后，
     *     不允许前端自定义 subject/html —— 避免把本站当钓鱼跳板；
     *   - 后端会返回 SMTP 末次响应文本（lastResponse），前端可直接 toast 展示，
     *     定位"被服务商拒收"这类问题特别高效；
     *   - 成功响应额外带 filename/generatedNew，让前端知道真正发出去的是哪份备份。
     */
    sendEmail: (
      filename: string,
      to: string,
      sudoToken?: string,
      note?: string,
      createNew?: "current" | "full" | "db-only",
    ) =>
      request<{
        success: boolean;
        lastResponse?: string;
        size?: number;
        filename?: string;
        generatedNew?: boolean;
      }>(`/backups/${encodeURIComponent(filename)}/send-email`, {
        method: "POST",
        body: JSON.stringify({ to, note, createNew }),
        sudoToken,
      }),
  },

  // ============================================================
  // 邮件服务（SMTP）配置 —— 管理员专属
  // ------------------------------------------------------------
  // 配套 backup.sendEmail 使用：先 GET 拉现状、PUT 写入、POST /test 验证。
  // 所有接口都走 requireAdmin，非管理员会直接收到 403，前端应根据 /api/me
  // 的 role 字段提前隐藏入口以避免无意义的 403。
  // ============================================================
  email: {
    /** 读取当前 SMTP 配置（密码永远不返回明文，只给 hasPassword 标记） */
    getSmtp: () =>
      request<{
        enabled: boolean;
        host: string;
        port: number;
        secure: boolean;
        username: string;
        fromName: string;
        fromEmail: string;
        hasPassword: boolean;
        updatedAt: string | null;
      }>("/email/smtp"),

    /**
     * 写入 SMTP 配置（管理员 + sudo）。
     *
     * password 字段：
     *   - undefined：保持旧密码不变（用于"只改 host/port" 场景）
     *   - ""       ：显式清空旧密码
     *   - 非空串    ：覆盖为新密码（后端 AES-GCM 加密后落库）
     */
    putSmtp: (
      input: {
        enabled: boolean;
        host: string;
        port: number;
        secure: boolean;
        username: string;
        password?: string;
        fromName: string;
        fromEmail: string;
      },
      sudoToken?: string,
    ) =>
      request<{
        enabled: boolean;
        host: string;
        port: number;
        secure: boolean;
        username: string;
        fromName: string;
        fromEmail: string;
        hasPassword: boolean;
        updatedAt: string | null;
      }>("/email/smtp", { method: "PUT", body: JSON.stringify(input), sudoToken }),

    /** 发送测试邮件，返回 success + SMTP 末次响应 */
    testSmtp: (to: string, sudoToken?: string) =>
      request<{ success: boolean; lastResponse?: string; error?: string }>(
        "/email/smtp/test",
        { method: "POST", body: JSON.stringify({ to }), sudoToken },
      ),
  },

  // ============================================================
  // 附件孤儿扫描（A2 配套）
  // ------------------------------------------------------------
  // 与 dataFile.cleanupOrphans 不同：
  //   - cleanupOrphans 是\"扫 + 删\"一步走（普通用户也能调，作用域是自己）
  //   - scanOrphans 是\"只扫不删\"的预览，仅管理员，可在删除前展示\"将释放 X MB\"
  // ============================================================
  attachmentsAdmin: {
    getStorageStatus: () =>
      request<{
        storage: {
          driver: AttachmentStorageDriver;
          localDir: string;
          bucket?: string;
          endpoint?: string;
          customDomain?: string;
          prefix?: string;
          migrationCommand?: string;
        };
        db: {
          rows: number;
          bytes: number;
          attachments: { count: number; bytes: number };
          diaryAttachments: { count: number; bytes: number };
          taskAttachments: { count: number; bytes: number };
        };
        local: { dir: string; files: number; bytes: number };
        migrationCommand?: string | null;
        checkedAt: string;
      }>("/attachments/_storage/status"),

    getStorageConfig: () =>
      request<{
        enabled: boolean;
        directDownload: boolean;
        directPreview: boolean;
        customDomain: string;
        customDomainPublic: boolean;
        endpoint: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        prefix: string;
        secretAccessKeySet: boolean;
        source: "settings" | "env" | "default";
        updatedAt: string | null;
      }>("/attachments/_storage/config"),

    putStorageConfig: (
      input: {
        enabled: boolean;
        directDownload?: boolean;
        directPreview?: boolean;
        customDomain?: string;
        customDomainPublic?: boolean;
        endpoint: string;
        region?: string;
        bucket: string;
        accessKeyId: string;
        secretAccessKey?: string;
        prefix?: string;
      },
      sudoToken?: string,
    ) =>
      request<{
        enabled: boolean;
        directDownload: boolean;
        directPreview: boolean;
        customDomain: string;
        customDomainPublic: boolean;
        endpoint: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        prefix: string;
        secretAccessKeySet: boolean;
        source: "settings" | "env" | "default";
        updatedAt: string | null;
      }>("/attachments/_storage/config", { method: "PUT", body: JSON.stringify(input), sudoToken }),

    deleteStorageConfig: (sudoToken?: string) =>
      request<{
        enabled: boolean;
        directDownload: boolean;
        directPreview: boolean;
        customDomain: string;
        customDomainPublic: boolean;
        endpoint: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        prefix: string;
        secretAccessKeySet: boolean;
        source: "settings" | "env" | "default";
        updatedAt: string | null;
      }>("/attachments/_storage/config", { method: "DELETE", sudoToken }),

    testStorageConfig: (sudoToken?: string) =>
      request<{ ok: boolean; error?: string }>("/attachments/_storage/test", { method: "POST", sudoToken }),

    checkRemoteStorage: (limit = 50) =>
      request<{
        ok: boolean;
        skipped: boolean;
        reason?: string;
        storage: {
          driver: AttachmentStorageDriver;
          localDir: string;
          bucket?: string;
          endpoint?: string;
          customDomain?: string;
          prefix?: string;
          migrationCommand?: string;
        };
        total: number;
        limit: number;
        checked: number;
        exists: number;
        missing: Array<{ path: string; size: number; refs: number; status?: number }>;
        errors: Array<{ path: string; size: number; refs: number; status?: number; error: string }>;
        checkedAt: string;
      }>(`/attachments/_storage/remote-check?limit=${encodeURIComponent(limit)}`),

    /** GET /api/attachments/_orphans/scan — 仅扫描，不删除 */
    scanOrphans: (graceHours = 24) =>
      request<{
        dbOrphans: Array<{ filename: string; bytes: number }>;
        contentOrphans: Array<{ id: string; filename: string; bytes: number; noteId: string; createdAt: string }>;
        reclaimableBytes: number;
        totalAttachmentBytes: number;
        graceHours: number;
      }>(`/attachments/_orphans/scan?graceHours=${encodeURIComponent(graceHours)}`),

    /** GET /api/attachments/_health/report — 附件健康检查：裂图/悬空引用/共享物理文件 */
    scanHealth: (graceHours = 24) =>
      request<{
        ok: boolean;
        totalAttachments: number;
        totalPhysicalFiles: number;
        totalAttachmentBytes: number;
        missingPhysicalFiles: Array<{
          id: string;
          noteId: string;
          noteTitle?: string;
          filename: string;
          path: string;
          mimeType?: string;
          size: number;
          createdAt: string;
          referencedBy: number;
        }>;
        danglingReferences: Array<{
          attachmentId: string;
          noteId: string;
          noteTitle?: string;
          isTrashed?: boolean;
        }>;
        sharedPhysicalFiles: Array<{
          path: string;
          count: number;
          bytes: number;
          attachmentIds: string[];
        }>;
        orphans: {
          dbOrphans: Array<{ filename: string; bytes: number }>;
          contentOrphans: Array<{ id: string; filename: string; bytes: number; noteId: string; createdAt: string }>;
          reclaimableBytes: number;
          totalAttachmentBytes: number;
          graceHours: number;
        };
        checkedAt: string;
      }>(`/attachments/_health/report?graceHours=${encodeURIComponent(graceHours)}`),

    /** POST /api/attachments/_repair/missing/:id/upload — 上传替代文件修复缺失物理文件 */
    uploadMissingReplacement: async (id: string, file: File, sudoToken: string, opts?: { force?: boolean }) => {
      const token = getToken();
      const form = new FormData();
      form.append("file", file);
      if (opts?.force) form.append("force", "1");
      const res = await fetch(`${getBaseUrl()}/attachments/_repair/missing/${encodeURIComponent(id)}/upload`, {
        method: "POST",
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          "X-Sudo-Token": sudoToken,
        },
        body: form,
      });
      const body = (await res.json().catch(() => ({}))) as any;
      if (!res.ok) {
        const err = new Error(body?.error || `修复失败: ${res.status}`) as Error & { code?: string; status?: number };
        err.code = body?.code;
        err.status = res.status;
        throw err;
      }
      return body as {
        success: true;
        repairedRows: number;
        path: string;
        size: number;
        hash: string;
        health: any;
      };
    },

    /** POST /api/attachments/_repair/dangling/remove — 移除正文中的悬空附件引用 */
    removeDanglingReferences: (body: { attachmentIds: string[]; noteIds?: string[] }, sudoToken: string) =>
      request<{
        success: true;
        notesUpdated: number;
        referencesRemoved: number;
        changed: Array<{ noteId: string; removed: number }>;
        health: any;
      }>("/attachments/_repair/dangling/remove", {
        method: "POST",
        body: JSON.stringify(body),
        sudoToken,
      }),
  },

  // ============================================================
  // Personal API Tokens（个人访问令牌）管理
  // ------------------------------------------------------------
  // 设计原则（与后端 backend/src/routes/tokens.ts 对应）：
  //   - 列表只返回元信息（名称 / scopes / 过期 / 最近使用），永远不返回明文；
  //   - 创建后**只此一次**返回明文（response.token），UI 必须立刻让用户复制；
  //   - 吊销是软删除（保留审计字段 revokedAt），列表里仍可见但状态为"已吊销"；
  //   - 后端禁止用 API Token 自己再创建 Token（防止权限自我增殖）。
  // ============================================================
  tokens: {
    /** GET /api/tokens — 列出当前用户的所有 token + 服务端支持的 scope 集合 */
    list: () =>
      request<{
        tokens: Array<{
          id: string;
          name: string;
          scopes: string[];
          /** ISO 字符串 / null 表示永不过期 */
          expiresAt: string | null;
          lastUsedAt: string | null;
          lastUsedIp: string | null;
          createdAt: string;
          /** ISO 字符串 / null 表示尚未吊销（软删除标记） */
          revokedAt: string | null;
        }>;
        availableScopes: readonly string[];
      }>("/tokens"),

    /**
     * POST /api/tokens — 创建新的 Personal API Token
     *
     * **注意**：返回的 `token` 字段是明文，**仅此一次**！UI 必须立即提示用户复制。
     * - 不传 expiresAt 和 expiresInDays → 永不过期（用户可随时手动吊销）
     * - expiresInDays 优先于 expiresAt（便于"30/90/365 天"快选 UI）
     */
    create: (payload: {
      name: string;
      scopes: string[];
      /** 二选一：指定天数 30/90/365 等，或者直接给 ISO 时间 */
      expiresInDays?: number;
      expiresAt?: string | null;
    }) =>
      request<{
        id: string;
        name: string;
        scopes: string[];
        expiresAt: string | null;
        createdAt: string;
        token: string;
        warning: string;
      }>("/tokens", { method: "POST", body: JSON.stringify(payload) }),

    /** DELETE /api/tokens/:id — 吊销 token（软删，保留审计） */
    revoke: (id: string) =>
      request<{ success: boolean; alreadyRevoked?: boolean }>(`/tokens/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),

    /** DELETE /api/tokens/:id/permanent — 永久删除已吊销令牌及其授权、使用统计。 */
    remove: (id: string) =>
      request<{ success: boolean }>(`/tokens/${encodeURIComponent(id)}/permanent`, {
        method: "DELETE",
      }),

    /**
     * GET /api/tokens/usage?days=N — 个人 token 使用统计
     *
     * 用于 TokenManagement 顶部的"使用概览"卡片：
     *   - total / prevTotal 用于显示总量 + 环比变化
     *   - series 是补零后的逐日折线/柱状图数据
     *   - byToken 已按 count 降序，前端取前 N 即可
     */
    usage: (days: 7 | 14 | 30 | 90 = 7) =>
      request<{
        days: number;
        total: number;
        prevTotal: number;
        series: Array<{ day: string; count: number }>;
        byToken: Array<{ tokenId: string; name: string; count: number }>;
      }>(`/tokens/usage?days=${days}`),
  },
};

// 桌面待办小窗直接复用已确认的 REST 路径，避免第二个窗口并行重放主窗的离线队列。
export const confirmedTaskApi = {
  getTasks: api.getTasks,
  createTask: api.createTask,
  updateTask: api.updateTask,
};

/**
 * H2: 通用的「先走 sudo，再跑敏感操作」包装器。
 *
 * 用法：
 *   await withSudo(
 *     (t) => api.adminDeleteUser(id, t),
 *     () => prompt("请输入当前密码以确认删除"),
 *   );
 *
 * - `action` 拿到 sudoToken 后执行真实业务请求；
 * - `askPassword` 由 UI 负责弹对话框；返回 null/空串表示用户取消；
 * - 如果后端抛 SUDO_REQUIRED / SUDO_INVALID，会再次调 askPassword 并重试一次；
 * - 其它错误（密码错误、429 等）直接抛给调用方，让 UI 给出提示。
 *
 * 多次敏感动作可以让 UI 层自己缓存 sudoToken（例如一次会话内连续改 3 个用户）。
 */
export async function withSudo<T>(
  action: (sudoToken: string) => Promise<T>,
  askPassword: () => string | null | Promise<string | null>,
  cachedToken?: string | null,
): Promise<{ result: T; sudoToken: string } | null> {
  // 先尝试使用已缓存的 sudoToken（若有）
  if (cachedToken) {
    try {
      const result = await action(cachedToken);
      return { result, sudoToken: cachedToken };
    } catch (e: any) {
      if (e?.code !== "SUDO_REQUIRED" && e?.code !== "SUDO_INVALID") throw e;
      // 过期 / 无效，走下面的询问流程
    }
  }

  const password = await askPassword();
  if (!password) return null; // 用户取消

  const { sudoToken } = await api.requestSudoToken(password);
  const result = await action(sudoToken);
  return { result, sudoToken };
}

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

function fileOrganizationPath(path: string, params: Record<string, string | number | undefined> = {}): string {
  const query = new URLSearchParams();
  const workspace = getCurrentWorkspace();
  if (workspace && workspace !== "personal") query.set("workspaceId", workspace);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, String(value));
  return `/files/organization${path}${query.size ? `?${query}` : ""}`;
}

function fileAIPath(path: string): string {
  if (isNativeCapacitor()) throw Object.assign(new Error("File AI is unavailable in Native local mode"), {code:"ASSET_AI_NATIVE_UNSUPPORTED"});
  return fileOrganizationPath("").replace("/organization", `/ai${path}`);
}
