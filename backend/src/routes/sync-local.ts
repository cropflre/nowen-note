import {inspectPersonal} from "../sync/integrity";
import { Hono, type Context } from "hono";
import { getDb } from "../db/schema";
import { isDesktopRuntime, isLocalDesktopRequest } from "../runtime/desktop-runtime";
import { isLocalFirstSyncV2Enabled } from "../sync/flag";
import {
  countPendingMutations,
  listPendingMutations,
} from "../sync/outbox";
import {
  countResolvedConflicts,
  countUnresolvedConflicts,
  getConflict,
  listResolvedConflicts,
  listUnresolvedConflicts,
  reopenConflict,
} from "../sync/conflict";
import { isSyncEntityType, isSyncNegotiatedEntityType } from "../sync/types";
import {
  applyConflictResolution,
  forkConflictVersion,
  toConflictDetail,
} from "../sync/resolve";
import {
  accountLibraryKey,
  readServerInstanceId,
  assertLibraryOwner,
  belongsToOtherUser,
  disableAllProfiles,
  getActiveProfile,
  getSyncState,
  identifyLoginServer,
  listProfiles,
} from "../sync/profile";
import { ensureDevice, getInstallationDeviceId } from "../sync/device";
import {
  getBootstrapProgress,
  resetBootstrap,
  runBootstrap,
} from "../sync/bootstrap";
import {
  getLiteMigrationProgress,
  resetLiteMigration,
  runLiteMigration,
} from "../sync/liteMigration";
import { SyncRemoteClient } from "../sync/remote";
import { SyncBlobClient } from "../sync/blob";
import {
  clearRemoteCredential,
  createRemoteClientForProfile,
  exchangeRemoteRefreshToken,
  hasRemoteCredential,
  saveRemoteCredential,
} from "../sync/credentials";
import {
  connectProfile,
  getActiveEngine,
  getActiveEngineInfo,
  notifyNetworkOnline,
  reconcileSyncEngine,
  stopSyncEngine,
  triggerSyncNow,
} from "../sync/runtime";
import { SyncError, isRetryableSyncError, isSyncErrorCode, classifyHttpStatus } from "../sync/errors";
import { describeSyncFailure } from "../sync/diagnostics";
import { parseServerUrl, redirectError } from "../sync/serverRequest";
import { SYNC_PERSONAL_SCOPE_KEY } from "../sync/constants";
import { exportRecoveryIntent, readRecoveryScopes, recoveryScopeDisposition, recoveryScopeIsFrozen } from "../sync/recoveryScopes";
import { logSyncInfo } from "../sync/log";
import { personalAttachmentDiagnostics, personalUploadSummary } from "../sync/attachments";
import { readOfflineReadiness } from "../sync/offlineReadiness";
import {
  applyTreeRepair, fetchTreeRepairSnapshot, previewTreeRepair, treeRepairTitle, treeQueueIssues,
} from "../sync/knowledgeTreeRepair.js";
import { getBackupManager } from "../services/backup";
import {
  buildWorkspaceScopeExport,
  copyWorkspaceScopeToPersonal,
  listWorkspaceScopeStates,
} from "../sync/workspaceScopes";

/**
 * 本地同步管理 API（Phase 5 + Phase 7）。
 *
 * 供 Desktop renderer 调用（renderer 永远只访问 localhost）：
 * - 同步设置：不同步 / 我的 Nowen Server
 * - 冲突中心：列表、详情、三种解决方式
 * - 诊断信息：Device ID / 游标 / 待同步数 / 冲突数 / 最近错误
 *
 * 产品层刻意不暴露 Full / Lite / SQLite / Server Mode 这些实现概念——
 * 用户只需要理解"是否同步"这一件事。
 */
const app = new Hono();
const migrationsInFlight = new WeakSet<object>();
const treeRepairsInFlight = new WeakSet<object>();
type TreeRepairSnapshotResult = Awaited<ReturnType<typeof fetchTreeRepairSnapshot>>;
const TREE_REPAIR_SNAPSHOT_CACHE_TTL_MS = 5 * 60_000;
const treeRepairSnapshotCache = new WeakMap<
  object,
  Map<string, { expiresAt: number; snapshot: TreeRepairSnapshotResult }>
>();
const treeRepairSnapshotInFlight = new WeakMap<
  object,
  Map<string, Promise<TreeRepairSnapshotResult>>
>();

async function loadTreeRepairSnapshotCached(
  db: ReturnType<typeof getDb>,
  client: NonNullable<ReturnType<typeof createRemoteClientForProfile>>,
  input: { userId: string; profileId: string; strategy: "keep-local" | "keep-remote"; conflictIds: string[] },
): Promise<TreeRepairSnapshotResult> {
  const state = getSyncState(db, input.profileId, SYNC_PERSONAL_SCOPE_KEY);
  const cacheKey = `${input.profileId}:${state?.lastSequence ?? 0}`;
  let dbCache = treeRepairSnapshotCache.get(db);
  if (!dbCache) {
    dbCache = new Map();
    treeRepairSnapshotCache.set(db, dbCache);
  }
  const hit = dbCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    try {
      if (await hit.snapshot.checkPlan() === hit.snapshot.fingerprint) {
        return hit.snapshot;
      }
    } catch {
      // 游标或远端已变化：清除缓存并重新拉取
    }
    dbCache.delete(cacheKey);
  }
  let inFlightMap = treeRepairSnapshotInFlight.get(db);
  if (!inFlightMap) {
    inFlightMap = new Map();
    treeRepairSnapshotInFlight.set(db, inFlightMap);
  }
  const existing = inFlightMap.get(cacheKey);
  if (existing) return existing;
  const work = fetchTreeRepairSnapshot(db, client, input)
    .then((snapshot) => {
      dbCache!.set(cacheKey, {
        expiresAt: Date.now() + TREE_REPAIR_SNAPSHOT_CACHE_TTL_MS,
        snapshot,
      });
      return snapshot;
    })
    .finally(() => {
      if (inFlightMap!.get(cacheKey) === work) inFlightMap!.delete(cacheKey);
    });
  inFlightMap.set(cacheKey, work);
  return work;
}

/**
 * 统一前置守卫：这组接口能改写本机同步配置、启动引擎、保存云端凭据并连接用户填的地址，
 * 只属于桌面内嵌后端，而且只接受这台电脑上的请求。
 *
 * 服务器部署一律拒绝，与账号角色无关。拒绝发生在任何数据库写入和网络请求之前。
 */
app.use("*", async (c, next) => {
  if (!isDesktopRuntime()) {
    return c.json({ error: "本机同步设置只在桌面客户端提供", code: "SYNC_LOCAL_DESKTOP_ONLY" }, 404);
  }
  if (!isLocalFirstSyncV2Enabled()) {
    return c.json({ error: "Sync V2 未启用", code: "SYNC_V2_DISABLED" }, 404);
  }
  if (!c.req.header("X-User-Id")) {
    return c.json({ error: "缺少用户身份", code: "SYNC_V2_UNAUTHORIZED" }, 401);
  }
  if (!isLocalDesktopRequest(c)) {
    return c.json({ error: "请在安装了桌面客户端的这台电脑上操作", code: "SYNC_LOCAL_FORBIDDEN" }, 403);
  }
  await next();
});

/**
 * 当前账号正在使用的 Profile。
 *
 * 同步配置、队列和引擎按安装存放。另一个本机账号在同步时，对当前账号来说就是没有开启同步。
 */
function ownActiveProfile(c: Context) {
  const active = getActiveProfile(getDb());
  return active && !belongsToOtherUser(active, c.req.header("X-User-Id") as string) ? active : null;
}

/** 正在为当前账号工作的引擎。 */
function ownEngine(c: Context) {
  return getActiveEngine(c.req.header("X-User-Id") as string);
}

function errorResponse(c: any, error: any) {
  const code = error instanceof SyncError && isSyncErrorCode(error.code)
    ? error.code
    : "SERVER_ERROR";
  // 结构性失败不是服务端故障：重试没有意义，用 422 让调用方（和访问日志）区分开。
  const status = code === "INVALID_PAYLOAD" ? 400
    : code === "SCOPE_FORBIDDEN" ? 403
      : code === "VERSION_CONFLICT" ? 409
      : code === "DATA_STRUCTURE" ? 422 : 500;
  return c.json(
    {
      error: error?.message ? String(error.message).slice(0, 200) : code,
      code,
      retryable: isRetryableSyncError(code),
    },
    status,
  );
}

// ---------------------------------------------------------------------------
// 同步设置
// ---------------------------------------------------------------------------

/**
 * 当前同步配置。
 *
 * 语义只有两种：不同步（仅此设备）/ 已连接某个 Nowen Server。
 * 底层数据模式永远是 Local，这里返回的只是"是否启用了可选同步"。
 */
app.get("/settings", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") as string;
  const localNoteCount = Number((db.prepare(`
    SELECT COUNT(*) AS count FROM notes
    WHERE userId = ? AND workspaceId IS NULL AND COALESCE(isTrashed, 0) = 0
  `).get(userId) as { count: number } | undefined)?.count ?? 0);
  const profiles = listProfiles(db).filter((profile) => !belongsToOtherUser(profile, userId))
    .reverse().sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).map((profile) => ({
    id: profile.id,
    name: profile.name,
    serverUrl: profile.serverUrl,
    remoteUserId: profile.remoteUserId ?? null,
    enabled: profile.enabled === 1,
    createdAt: profile.createdAt,
  }));
  const active = profiles.find((profile) => profile.enabled) || null;
  const engine = ownEngine(c);
  const engineStatus = engine?.getStatus() ?? null;
  let libraryBlocked = false;
  if (active) {
    try { assertLibraryOwner(db, { ...active, localUserId: userId }); }
    catch (err) {
      if (!(err instanceof SyncError)) throw err;
      libraryBlocked = true;
    }
  }
  const credentialPresent = active && !libraryBlocked ? hasRemoteCredential(active.id, active.serverUrl, active.remoteUserId) : false;
  const authorizationState = !credentialPresent
    ? "missing"
    : engineStatus?.lastError === "AUTH_EXPIRED"
      ? "expired"
      : "ready";

  return c.json({
    // mode 只用于 UI 展示，不是数据源开关。
    mode: active ? "server" : "device-only",
    supportsAccountLibraries: true,
    ...(libraryBlocked ? { libraryBlocked } : {}),
    activeProfile: active,
    profiles,
    localNoteCount,
    // 区分"已配置服务器"与"真在同步"：用户可能填了地址但还没登录，
    // 或 token 已过期。UI 需要据此显示不同引导。
    authorized: authorizationState === "ready",
    authorizationState,
    engineRunning: engine !== null,
    engineState: engineStatus?.state ?? "disabled",
    lastError: engineStatus?.lastError ?? null,
  });
});

/**
 * 连接到一台 Nowen Server。
 *
 * 关键行为：**不会**改写既有 Profile 的 serverUrl。
 * 换服务器一律新建 Profile —— 两台服务器的 sequence 游标、远端用户身份、
 * 设备关系完全无关，复用会导致大量变更被跳过或被误判为已同步。
 */
app.post("/settings/server", async (c) => {
  const db = getDb();
  let body: {
    serverUrl?: unknown;
    name?: unknown;
    remoteUserId?: unknown;
    token?: unknown;
    refreshToken?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "请求体不是合法 JSON", code: "INVALID_PAYLOAD" }, 400);
  }

  let remoteUserId = typeof body.remoteUserId === "string" ? body.remoteUserId.trim() || null : null;
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const refreshToken = typeof body.refreshToken === "string" && body.refreshToken.trim()
    ? body.refreshToken.trim()
    : undefined;
  const userId = c.req.header("X-User-Id") as string;

  try {
    const serverUrl = parseServerUrl(body.serverUrl);
    // 旧客户端可以直接提交令牌。不能信任客户端填写的账号 ID。
    if (token) {
      const me = await fetch(serverUrl + "/api/me", {
        headers: { Authorization: "Bearer " + token }, redirect: "manual", signal: AbortSignal.timeout(10_000),
      });
      if (!me.ok) throw redirectError(me) ?? new SyncError("AUTH_EXPIRED", "请重新登录原同步账号");
      const identity = await me.json() as { id?: string };
      if (!identity.id || typeof identity.id !== "string" || (remoteUserId && remoteUserId !== identity.id)) {
        throw new SyncError("SCOPE_FORBIDDEN", "服务器账号与声明不一致");
      }
      remoteUserId = identity.id;
    } else if (remoteUserId) {
      const known = listProfiles(db).some(p => p.localUserId === userId && p.serverUrl === serverUrl && p.remoteUserId === remoteUserId);
      if (!known) throw new SyncError("SCOPE_FORBIDDEN", "请先登录以验证同步账号");
    } else {
      // 恢复已停用的关系时，使用原账号，不创建一个身份未知的新配置。
      remoteUserId = listProfiles(db).find(p => p.localUserId === userId && p.serverUrl === serverUrl && p.remoteUserId)?.remoteUserId ?? null;
    }
    const verified = token && remoteUserId ? await identifyLoginServer(db, serverUrl, remoteUserId, userId) : null;
    // 已有同服务器同账号的 Profile 就复用，保住它的游标，避免用户重填一次地址就触发全量重拉。
    const { profile, device } = connectProfile(db, {
      serverUrl,
      remoteUserId,
      localUserId: userId,
      serverInstanceId: verified?.instanceId,
      previousProfile: verified?.previous,
      name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : undefined,
    });

    // 凭据文件留在当前库，不能从其他库复制。
    // 只有显式传了 token 才写，避免"仅改名字"的请求把已有凭据清掉。
    if (token) {
      saveRemoteCredential({
        profileId: profile.id,
        serverUrl: profile.serverUrl,
        token,
        refreshToken,
        remoteUserId,
      });
      // 同一 Profile 重新授权时，旧引擎仍持有构造时的旧 token。
      // 必须重建，不能只调用幂等的 reconcileSyncEngine。
      stopSyncEngine();
    }

    logSyncInfo("settings.server-connected", {
      profileId: profile.id,
      deviceId: device.id,
    });

    // 立即让引擎跟随新配置，用户不需要重启应用。
    // 未授权时返回 null，属正常情况 —— 本地读写始终可用。
    const engine = reconcileSyncEngine(db, { userId });

    return c.json({
      mode: "server",
      profile: {
        id: profile.id,
        name: profile.name,
        serverUrl: profile.serverUrl,
        enabled: profile.enabled === 1,
      },
      deviceId: device.id,
      authorized: hasRemoteCredential(profile.id, profile.serverUrl, profile.remoteUserId),
      engineRunning: engine !== null,
      // 未授权时明确告知 UI 该引导用户登录，而不是让它以为同步已就绪。
      message: engine
        ? "已连接，正在同步。"
        : "已保存服务器信息，等待登录授权后开始同步。",
    });
  } catch (error) {
    return errorResponse(c, error);
  }
});

/**
 * 使用远端账号登录并建立同步授权。
 *
 * renderer 只把账号信息交给 localhost；由 Embedded Backend 请求远端登录，
 * 密码不写数据库、不写凭据文件、不进入日志。成功后只持久化访问 Token。
 * 2FA 分两步完成：第一步返回短期 ticket，第二步用 code 换 Token。
 */
app.post("/settings/server/login", async (c) => {
  let body: {
    serverUrl?: unknown;
    independentLibrary?: unknown;
    username?: unknown;
    password?: unknown;
    ticket?: unknown;
    code?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "请求体不是合法 JSON", code: "INVALID_PAYLOAD" }, 400);
  }

  let serverUrl: string;
  try {
    serverUrl = parseServerUrl(body.serverUrl);
  } catch (error) {
    return errorResponse(c, error);
  }

  const ticket = typeof body.ticket === "string" ? body.ticket.trim() : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (ticket ? !code : (!username || !password)) {
    return c.json({ error: ticket ? "请输入双重验证代码" : "请输入账号和密码", code: "INVALID_PAYLOAD" }, 400);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let response: Response;
  let payload: any;
  try {
    const endpoint = ticket ? "/api/auth/2fa/verify" : "/api/auth/login";
    response = await fetch(`${serverUrl}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ticket ? { ticket, code } : { username, password }),
      signal: controller.signal,
      redirect: "manual",
    });
    payload = await response.json().catch(() => ({}));
  } catch (error) {
    const err = error as Error & { cause?: { code?: string; message?: string } };
    const causeText = `${err?.message || ""} ${err?.cause?.code || ""} ${err?.cause?.message || ""}`;
    const isTlsError = /^https:\/\//i.test(serverUrl)
      && /tls|ssl|cert|EPROTO|ERR_SSL|unrecognized name|wrong version number/i.test(causeText);
    const message = err?.name === "AbortError"
      ? "连接远端服务器超时"
      : isTlsError
        ? "无法建立 HTTPS 连接，如果服务器仅开启了 HTTP，请改用 http:// 地址重试"
        : "无法连接远端服务器";
    return c.json({ error: message, code: "NETWORK_UNAVAILABLE" }, 502);
  } finally {
    clearTimeout(timer);
  }

  const redirected = redirectError(response);
  if (redirected) return c.json({ error: redirected.message, code: redirected.code }, 502);
  if (!response.ok) {
    const message = typeof payload?.error === "string"
      ? payload.error.slice(0, 200)
      : `远端登录失败（HTTP ${response.status}）`;
    const status = response.status >= 400 && response.status < 500 ? response.status : 502;
    return c.json({ error: message, code: payload?.code || "AUTH_EXPIRED" }, status as any);
  }

  const requiresTwoFactor = payload?.requires2FA
    || payload?.requiresTwoFactor
    || payload?.twoFactorRequired;
  if (requiresTwoFactor && typeof payload?.ticket === "string" && payload.ticket) {
    return c.json({
      requiresTwoFactor: true,
      ticket: payload.ticket,
      username: typeof payload.username === "string" ? payload.username : username,
    });
  }

  const token = typeof payload?.token === "string" ? payload.token.trim() : "";
  const refreshToken = typeof payload?.refreshToken === "string" && payload.refreshToken.trim()
    ? payload.refreshToken.trim()
    : null;
  const remoteUserId = typeof payload?.user?.id === "string" ? payload.user.id.trim() : "";
  if (!token || !remoteUserId) {
    return c.json({ error: "远端登录响应缺少 Token 或用户身份", code: "INVALID_PAYLOAD" }, 502);
  }

  const db = getDb();
  const userId = c.req.header("X-User-Id") as string;
  try {
    const { instanceId, previous } = await identifyLoginServer(db, serverUrl, remoteUserId, userId);
    const accountName = typeof payload.user.username === "string" ? payload.user.username.trim().slice(0, 100) : username;
    if (body.independentLibrary === true) {
      // 仅返回已核验身份的目录标识。本次授权不落到当前库，目标库重新登录。
      return c.json({ library: {
        id: accountLibraryKey(serverUrl, remoteUserId, instanceId),
        serverUrl, username: accountName || remoteUserId,
      } });
    }
    const configured = connectProfile(db, {
      serverUrl,
      remoteUserId,
      localUserId: userId,
      serverInstanceId: instanceId,
      previousProfile: previous,
      // 凭据文件写入失败时一并回滚地址变更。进程意外退出时客户端还会检查凭据地址。
      beforeCommit: (profile) => {
        if (accountName) db.prepare("UPDATE sync_profiles SET name=? WHERE id=?").run("@" + accountName, profile.id);
        saveRemoteCredential({ profileId: profile.id, serverUrl, token, refreshToken, remoteUserId });
      },
    });

    // 重新登录必须让运行时丢弃旧 client，下一次启动才会使用新 Token。
    stopSyncEngine();
    const engine = reconcileSyncEngine(db, { userId });
    return c.json({
      mode: "server",
      profile: {
        id: configured.profile.id,
        name: accountName ? "@" + accountName : configured.profile.name,
        remoteUserId,
        serverUrl: configured.profile.serverUrl,
        enabled: true,
      },
      deviceId: configured.device.id,
      authorized: true,
      engineRunning: engine !== null,
      bootstrapRequired: engine === null,
      reusedAddress: previous?.id === configured.profile.id,
      message: engine
        ? "登录授权成功，同步引擎已运行。"
        : "登录授权成功，正在准备首次同步。",
    });
  } catch (error) {
    return errorResponse(c, error);
  }
});

/**
 * 关闭同步。
 *
 * 只停止同步关系：本地笔记、附件、未同步的 Outbox、冲突记录一个字都不删。
 * 这是「已停止同步，此设备中的全部笔记仍完整保留」的落地点。
 */
app.post("/settings/disable", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  const pendingBefore = active ? countPendingMutations(db, active.id) : 0;

  if (active) {
    // 先停引擎，再改数据库状态：反过来的话引擎可能在这中间又启动一轮。
    stopSyncEngine();

    // 清远端凭据：关闭同步后不该继续持有可用 token。
    // 只清凭据 —— 本地笔记、附件、未同步 Outbox、冲突记录一个字都不动。
    for (const id of disableAllProfiles(db)) {
      try { clearRemoteCredential(id); } catch { /* 凭据文件缺失不影响关闭 */ }
    }
  }

  return c.json({
    mode: "device-only",
    // 回传保留数量，让 UI 能明确告诉用户"数据都还在"。
    retainedPendingMutations: pendingBefore,
    message: "已停止同步，此设备中的全部笔记仍完整保留。",
  });
});

// ---------------------------------------------------------------------------
// 手动触发与引擎状态
// ---------------------------------------------------------------------------

/**
 * 立即同步一次。
 *
 * 引擎未运行时返回 200 + engineRunning=false，而不是错误状态码：
 * "没有开启同步"不是失败，用户的本地保存早已成功（RULE 2）。
 */
const SYNC_NOW_WAIT_TIMEOUT_MS = 8_000;

app.post("/retry-failures",async c=>{
  const engine=ownEngine(c),body=await c.req.json().catch(()=>null);
  if(!engine||!body?.profileId||engine.getStatus().profileId!==body.profileId||ownActiveProfile(c)?.id!==body.profileId)
    return c.json({code:"SCOPE_FORBIDDEN"},403);
  try{return c.json({status:await engine.retryFailures()})}catch(e){return errorResponse(c,e)}
});

app.post("/sync-now", async (c) => {
  try {
    const engine = ownEngine(c);
    if (!engine) {
      return c.json({
        engineRunning: false,
        message: "当前未开启同步，笔记已保存在此设备。",
      });
    }

    const rerunRequested = engine.isSyncing();
    const syncPromise = triggerSyncNow();
    // 防止后台未捕获 rejection（即使超过响应等待窗口仍继续在后台跑完）。
    syncPromise.catch(() => {});

    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      syncPromise.then((status) => ({ timedOut: false as const, status })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), SYNC_NOW_WAIT_TIMEOUT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);

    if (outcome.timedOut) {
      return c.json({
        engineRunning: true,
        inProgress: true,
        status: engine.getStatus(),
        message: "同步已在后台持续进行（数据或附件较多时耗时稍长），页面会自动更新最新状态。",
      });
    }

    if (!outcome.status) {
      return c.json({
        engineRunning: false,
        message: "当前未开启同步，笔记已保存在此设备。",
      });
    }
    return c.json({
      engineRunning: true,
      ...(rerunRequested ? { rerunRequested: true } : {}),
      ...(outcome.status.state === "syncing" ? { inProgress: true } : {}),
      status: outcome.status,
    });
  } catch (error) {
    return errorResponse(c, error);
  }
});

/**
 * 引擎实时状态，供状态指示器轮询。
 *
 * 刻意与 /diagnostics 分开：这个端点要足够轻量以便高频轮询，
 * 不做任何统计查询。
 */
app.get("/engine", (c) => {
  const engine = ownEngine(c);
  const info = getActiveEngineInfo();
  if (!engine || !info) {
    return c.json({
      running: false,
      state: "disabled",
      // 关闭同步时本地依旧是可信的，UI 应显示"已保存"而非任何异常措辞。
      localAuthoritative: true,
    });
  }
  return c.json({
    // 先展开 getStatus()：它自带 profileId / deviceId，
    // 下面的显式字段以运行时管理器为准，避免两处不一致。
    ...engine.getStatus(),
    running: true,
    profileId: info.profileId,
    deviceId: info.deviceId,
    localAuthoritative: true,
  });
});

// ---------------------------------------------------------------------------
// Bootstrap / Reconcile（阶段 D）
// ---------------------------------------------------------------------------

/**
 * 触发（或续跑）首次同步对账。
 *
 * 幂等且可断点续跑：网络中断或应用被强杀后再调一次即可从当前阶段继续。
 * 失败不影响任何本地业务数据 —— 最差情况只是同步没建立起来。
 */
app.post("/bootstrap", async (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  if (!active) {
    return c.json(
      { error: "尚未选择同步服务器", code: "SYNC_V2_NO_PROFILE" },
      400,
    );
  }

  const client = createRemoteClientForProfile(active.id, active.serverUrl, active.remoteUserId);
  if (!client) {
    return c.json(
      { error: "尚未完成登录授权，无法开始同步对账", code: "AUTH_EXPIRED" },
      401,
    );
  }

  const userId = c.req.header("X-User-Id") as string;
  try {
    assertLibraryOwner(db, { ...active, localUserId: userId });
    const device = ensureDevice(db, { profileId: active.id, platform: process.platform });
    const progress = await runBootstrap({
      db,
      profileId: active.id,
      deviceId: device.id,
      userId,
      client,
    });
    // 基线建立完成后立刻启动增量引擎，用户无需重启应用。
    const engine = progress.status === "ready" ? reconcileSyncEngine(db, { userId }) : null;
    return c.json({ ...progress, engineRunning: engine !== null });
  } catch (error) {
    // 失败时把当前阶段回传给 UI，便于显示"在哪一步失败了、可否重试"。
    // errorCode / retryable / diagnostic 让调用方区分"稍后自动重试"和"重试没有意义"，
    // diagnostic 只含阶段、固定标记与脱敏 ID，可以直接复制给支持人员。
    const failure = describeSyncFailure(error, "bootstrap");
    return c.json(
      {
        ...getBootstrapProgress(db, active.id),
        error: failure.message,
        errorCode: failure.code,
        retryable: failure.retryable,
        diagnostic: failure.diagnostic,
      },
      failure.code === "SCOPE_FORBIDDEN" ? 403 : failure.code === "VERSION_CONFLICT" ? 409
        : failure.code === "DATA_STRUCTURE" ? 422 : 500,
    );
  }
});

/** 对账进度，供设置页显示当前阶段与失败原因。 */
app.get("/bootstrap", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  if (!active) {
    return c.json({ status: "pending", mode: "device-only" });
  }
  return c.json({
    ...getBootstrapProgress(db, active.id),
    profileId: active.id,
    serverUrl: active.serverUrl,
  });
});

/**
 * 重置对账状态以便重新建立基线。
 *
 * 用于恢复备份之后（旧游标不再可信）或用户手动重试。
 * 只清对账进度，**不动本地业务数据、不动 Outbox、不动冲突台账**。
 */
app.post("/bootstrap/reset", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  if (!active) {
    return c.json({ error: "尚未选择同步服务器", code: "SYNC_V2_NO_PROFILE" }, 400);
  }
  try { assertLibraryOwner(db, { ...active, localUserId: c.req.header("X-User-Id") as string }); }
  catch (error) { return errorResponse(c, error); }
  // 先停引擎：重置后 bootstrapStatus 不再是 ready，引擎不该继续跑。
  stopSyncEngine();
  resetBootstrap(db, active.id);
  return c.json({
    ...getBootstrapProgress(db, active.id),
    message: "已重置同步对账状态，本地数据完整保留。",
  });
});

// ---------------------------------------------------------------------------
// Legacy Lite → Local 迁移（阶段 E）
// ---------------------------------------------------------------------------

/**
 * 触发（或续跑）Lite 数据本地化迁移。
 *
 * 需要客户端提供远端地址与访问令牌 —— Lite 用户的凭据原本存在 renderer 侧，
 * 迁移时必须交给 Embedded Backend 才能下载数据。
 *
 * 幂等且可断点续跑。失败时保持非 complete 状态，
 * Electron 会据此让用户继续用旧的 Lite 方式工作。
 */
app.post("/lite-migration", async (c) => {
  const db = getDb();
  let body: { serverUrl?: unknown; token?: unknown; refreshToken?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "请求体不是合法 JSON", code: "INVALID_PAYLOAD" }, 400);
  }

  let normalized: string;
  try {
    normalized = parseServerUrl(body.serverUrl);
  } catch (error) {
    return errorResponse(c, error);
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const refreshToken = typeof body.refreshToken === "string" && body.refreshToken.trim()
    ? body.refreshToken.trim()
    : undefined;
  if (!token) {
    return c.json({ error: "缺少远端访问令牌", code: "AUTH_EXPIRED" }, 401);
  }

  const userId = c.req.header("X-User-Id") as string;

  if (migrationsInFlight.has(db)) {
    return c.json({
      ...getLiteMigrationProgress(db, userId),
      error: "正在下载到本机，请等待当前操作完成",
      code: "MIGRATION_BUSY",
      errorCode: "MIGRATION_BUSY",
    }, 409);
  }
  migrationsInFlight.add(db);
  try {
    const requestIdentity = async (accessToken: string) => {
      const response = await fetch(`${normalized}/api/me`, {
        headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000), redirect: "manual",
      });
      const redirected = redirectError(response);
      if (redirected) throw redirected;
      return response;
    };
    const identityResponse = await requestIdentity(token);
    if (!identityResponse.ok) throw new SyncError(classifyHttpStatus(identityResponse.status),
      identityResponse.status === 401 ? '请先重新登录原服务器账号' : `服务器身份核验失败（HTTP ${identityResponse.status}），原数据已保留`);
    const identity = await identityResponse.json() as {id?: string; username?: string};
    if (typeof identity.id !== 'string' || !identity.id) throw new SyncError('INVALID_PAYLOAD', '无法核验迁移账号');
    const remoteUsername = typeof identity.username === "string" ? identity.username.trim().slice(0, 100) : "";
    const serverInstanceId = await readServerInstanceId(normalized);
    assertLibraryOwner(db, { serverUrl: normalized, remoteUserId: identity.id, localUserId: userId, serverInstanceId });
    const previousProgress = getLiteMigrationProgress(db, userId);
    const switchingCompletedSource = previousProgress.stage === "complete"
      && Boolean(previousProgress.remoteUrl && previousProgress.remoteUrl !== normalized);
    if (previousProgress.stage !== "complete" || switchingCompletedSource) {
      await getBackupManager().createBackup({ type: "full", description: "下载 NAS 数据到本机前的自动备份" });
    }

    let currentToken = token;
    let currentRefreshToken = refreshToken;
    let migrationRefreshInFlight: Promise<string | null> | null = null;
    const refreshMigrationToken = (): Promise<string | null> => {
      if (migrationRefreshInFlight) return migrationRefreshInFlight;
      if (!currentRefreshToken) return Promise.resolve(null);
      migrationRefreshInFlight = exchangeRemoteRefreshToken(normalized, currentRefreshToken)
        .then(async (refreshed) => {
          if (!refreshed) return null;
          const verified = await requestIdentity(refreshed.token);
          if (!verified.ok) throw new SyncError(classifyHttpStatus(verified.status), "无法核验续期后的迁移账号");
          const refreshedIdentity = await verified.json() as { id?: unknown };
          if (refreshedIdentity.id !== identity.id) {
            throw new SyncError("AUTH_EXPIRED", "续期后的迁移账号已改变，请重新登录原服务器账号");
          }
          currentToken = refreshed.token;
          currentRefreshToken = refreshed.refreshToken;
          return currentToken;
        })
        .finally(() => { migrationRefreshInFlight = null; });
      return migrationRefreshInFlight;
    };
    const progress = await runLiteMigration({
      db,
      remoteUrl: normalized,
      userId,
      serverInstanceId,
      remoteUserId: identity.id,
      client: new SyncRemoteClient(
        { serverUrl: normalized, token: currentToken },
        {
          getToken: () => currentToken,
          refreshToken: refreshMigrationToken,
        },
      ),
      blobClient: new SyncBlobClient({
        serverUrl: normalized,
        credential: { serverUrl: normalized, token: currentToken },
        getToken: () => currentToken,
        refreshToken: refreshMigrationToken,
      }),
    });

    // 迁移成功后保存凭据并启动引擎，用户无需再手动连接一次。
    if (progress.stage === "complete" && progress.profileId) {
      if (remoteUsername) {
        db.prepare("UPDATE sync_profiles SET name = ? WHERE id = ? AND remoteUserId = ?")
          .run("@" + remoteUsername, progress.profileId, identity.id);
      }
      saveRemoteCredential({
        profileId: progress.profileId,
        serverUrl: normalized,
        token: currentToken,
        refreshToken: currentRefreshToken,
        remoteUserId: identity.id,
      });
      const engine = reconcileSyncEngine(db, { userId });
      return c.json({ ...progress, engineRunning: engine !== null });
    }
    return c.json({ ...progress, engineRunning: false });
  } catch (error) {
    const failure = describeSyncFailure(error, "lite-migration");
    return c.json(
      {
        ...getLiteMigrationProgress(db, userId),
        error: failure.message,
        errorCode: failure.code,
        retryable: failure.retryable,
        diagnostic: failure.diagnostic,
      },
      failure.code === "SCOPE_FORBIDDEN" ? 403 : failure.code === "VERSION_CONFLICT" ? 409
        : failure.code === "DATA_STRUCTURE" ? 422 : 500,
    );
  } finally {
    migrationsInFlight.delete(db);
  }
});

/** 迁移进度，供 UI 显示当前阶段与失败原因。 */
app.get("/lite-migration", (c) => {
  return c.json(getLiteMigrationProgress(getDb(), c.req.header("X-User-Id")));
});

/**
 * 重置迁移状态以便重试。
 *
 * 只清进度，**已下载的笔记与附件全部保留** —— 它们是正确数据，
 * 重跑时 upsert 会自然覆盖，重新下载一遍纯属浪费用户带宽。
 */
app.post("/lite-migration/reset", (c) => {
  return c.json({
    ...resetLiteMigration(getDb(), c.req.header("X-User-Id")),
    message: "已重置迁移状态，已下载的数据完整保留。",
  });
});

// ---------------------------------------------------------------------------
// 诊断信息
// ---------------------------------------------------------------------------

/**
 * 同步诊断。
 *
 * 真实用户反馈同步问题时，这一页是唯一能定位的依据，
 * 因此字段要足够但不含任何笔记正文或凭据。
 */
app.get("/diagnostics", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") as string;
  const active = ownActiveProfile(c);
  const state = active ? getSyncState(db, active.id, SYNC_PERSONAL_SCOPE_KEY) : null;
  const device = active
    ? db.prepare("SELECT deviceId AS id, deviceName, platform, lastSeenAt FROM sync_profile_devices WHERE profileId = ? LIMIT 1")
      .get(active.id) as { id: string; lastSeenAt: string | null } | undefined
    : undefined;

  // 待同步条目只回传统计与实体标识，不含 payload。
  const pending = (active ? listPendingMutations(db, 20, active.id) : []).map((row) => ({
    scopeKey: row.scopeKey,
    entityType: row.entityType,
    entityId: row.entityId,
    operation: row.operation,
    status: row.status,
    retryCount: row.retryCount,
    lastError: row.lastError,
    createdAt: row.createdAt,
  }));

  const lastProfile = db.prepare(`SELECT id FROM sync_profiles WHERE localUserId IS NULL OR localUserId = ?
    ORDER BY updatedAt DESC, rowid DESC LIMIT 1`).get(userId) as {id:string} | undefined;
  const offline = await readOfflineReadiness(
    db,
    active?.id ?? lastProfile?.id ?? null,
    userId,
    { batchSize: 512 },
  );
  const attachmentUploads = active
    ? personalUploadSummary(db, { profileId: active.id, userId })
    : undefined;
  const attachmentDiagnostics = personalAttachmentDiagnostics(db, {
    profileId: active?.id ?? lastProfile?.id ?? null,
    userId,
  });
  const pendingUploads = (db.prepare(`SELECT COUNT(*) AS count FROM attachment_sync_state s JOIN attachments a ON a.id=s.attachmentId
    WHERE s.profileId=? AND a.userId=? AND s.remoteOnly=0 AND s.status IN ('pending','failed','uploading')`).get(active?.id ?? null, userId) as {count:number}).count;
  const engineStatus = ownEngine(c)?.getStatus() ?? null;
  let lastErrorDiagnostic: Record<string, unknown> | null = engineStatus?.lastErrorDiagnostic
    ? { ...engineStatus.lastErrorDiagnostic }
    : null;
  if (!lastErrorDiagnostic && state?.lastErrorDiagnostic) {
    try {
      const parsed = JSON.parse(state.lastErrorDiagnostic);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        lastErrorDiagnostic = parsed as Record<string, unknown>;
      }
    } catch { /* ignore malformed diagnostic */ }
  }
  const activePendingDownloads = Math.max(0, offline.attachments.pendingDownloads - offline.attachments.deferredDownloads);
  const activeFailedDownloads = Math.max(0, offline.attachments.failedDownloads - offline.attachments.deferredFailedDownloads);
  const localDatabase = {
    sizeBytes: Number(db.pragma("page_count", { simple: true })) * Number(db.pragma("page_size", { simple: true })),
  };
  return c.json({
    offline,
    localDatabase,
    attachmentUploads,
    attachmentDiagnostics,
    pendingAttachments: pendingUploads + (attachmentUploads?.unconfirmed ?? 0) + activePendingDownloads + activeFailedDownloads + offline.attachments.missingFiles,
    profileId: active?.id ?? null,
    serverUrl: active?.serverUrl ?? null,
    deviceId: device?.id ?? null,
    lastSeenAt: device?.lastSeenAt ?? null,
    localCursor: state?.lastSequence ?? 0,
    lastSyncAt: state?.lastSyncAt ?? null,
    lastError: state?.lastError ?? null,
    lastErrorDiagnostic,
    pendingMutations: active ? countPendingMutations(db,active.id) : 0,
    conflictCount: active ? countUnresolvedConflicts(db,active.id) : 0,
    recovery: active ? readRecoveryScopes(db, active.id) : undefined,
    pendingSample: pending,
    retryableWrites:active?db.prepare(`SELECT COUNT(*) FROM sync_outbox o WHERE profileId=? AND status='failed'
      AND (scopeKey='personal' OR EXISTS(SELECT 1 FROM sync_workspace_scopes s WHERE s.scopeKey=o.scopeKey AND s.profileId=o.profileId AND s.accessStatus='active' AND s.canWrite=1))
      AND NOT EXISTS(SELECT 1 FROM sync_conflicts c WHERE c.profileId=o.profileId AND c.scopeKey=o.scopeKey AND c.entityType=o.entityType AND c.entityId=o.entityId AND c.status='unresolved')`).pluck().get(active.id):undefined,
    treeQueueIssues: active?.localUserId === userId && active.remoteUserId
      ? treeQueueIssues(db, active.id, userId) : undefined,
    // 引擎运行时状态：用户报"改了半天没同步"时，
    // 首先要能区分是引擎没跑、没授权，还是推送失败。
    engineRunning: engineStatus !== null,
    engineStatus,
    authorized: active ? hasRemoteCredential(active.id, active.serverUrl, active.remoteUserId) : false,
    scopes: active
      ? listWorkspaceScopeStates(db, active.id).map((scope) => ({
        ...scope,
        pendingMutations: countPendingMutations(db, active.id, scope.scopeKey),
        conflictCount: Number((db.prepare(`
          SELECT COUNT(*) AS count FROM sync_conflicts
          WHERE profileId = ? AND scopeKey = ? AND status = 'unresolved'
        `).get(active.id, scope.scopeKey) as { count: number } | undefined)?.count || 0),
      }))
      : [],
  });
});

app.get("/scopes", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  if (!active) return c.json({ profileId: null, items: [] });
  // A single local read snapshot, including frozen and inflight work. A zero
  // queue is not a server receipt for every document or every attachment.
  return c.json(db.transaction(() => {
    const recovery = readRecoveryScopes(db, active.id);
    const counts = new Map(recovery.scopes.map((item) => [item.scopeKey, item]));
    const states = new Map((db.prepare(`
      SELECT scopeKey, lastSyncAt, lastError FROM sync_state WHERE profileId=?
    `).all(active.id) as Array<{scopeKey: string; lastSyncAt: string|null; lastError: string|null}>)
      .map((row) => [row.scopeKey, row]));
    return {
      profileId: active.id,
      recovery,
      items: listWorkspaceScopeStates(db, active.id).map((scope) => ({
        ...scope,
        pendingMutations: counts.get(scope.scopeKey)?.pendingMutations ?? 0,
        inflightMutations: counts.get(scope.scopeKey)?.inflightMutations ?? 0,
        conflictCount: counts.get(scope.scopeKey)?.conflictCount ?? 0,
        lastSyncAt: states.get(scope.scopeKey)?.lastSyncAt ?? null,
        lastError: states.get(scope.scopeKey)?.lastError ?? null,
      })),
    };
  })());
});

app.get("/scopes/:scopeKey/export", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  const scopeKey = decodeURIComponent(c.req.param("scopeKey"));
  // Exports include private snapshots, never infer a legacy profile's owner from an arbitrary caller.
  if (!active?.localUserId || active.localUserId !== c.req.header("X-User-Id")) {
    return c.json({ error: "仅当前同步账号可导出恢复记录", code: "SCOPE_FORBIDDEN" }, 403);
  }
  // The workspace ID may also exist on another server; stale UI must not
  // apply a recovery request to whichever profile became active meanwhile.
  const expectedProfileId = c.req.query("profileId");
  if (expectedProfileId !== undefined && active?.id !== expectedProfileId) {
    return c.json({ error: "同步账号或服务器已切换，请刷新后重试", code: "SCOPE_FORBIDDEN" }, 409);
  }
  const scope = listWorkspaceScopeStates(db, active.id).find((item) => item.scopeKey === scopeKey);
  if (!scope?.workspaceId && scopeKey !== SYNC_PERSONAL_SCOPE_KEY
    && !readRecoveryScopes(db, active.id).scopes.some((item) => item.scopeKey === scopeKey)) {
    return c.json({ error: "工作区 Scope 不存在", code: "INVALID_PAYLOAD" }, 404);
  }
  const recovery = exportRecoveryIntent(db, active.id, scopeKey);
  if (!scope?.workspaceId) return c.json(recovery);
  return c.json({ ...buildWorkspaceScopeExport(db, scope.workspaceId), recovery });
});

app.post("/scopes/:scopeKey/copy-to-personal", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  const scopeKey = decodeURIComponent(c.req.param("scopeKey"));
  // The workspace ID may also exist on another server; stale UI must not
  // apply a recovery request to whichever profile became active meanwhile.
  const expectedProfileId = c.req.query("profileId");
  if (expectedProfileId !== undefined && active?.id !== expectedProfileId) {
    return c.json({ error: "同步账号或服务器已切换，请刷新后重试", code: "SCOPE_FORBIDDEN" }, 409);
  }
  const scope = active
    ? listWorkspaceScopeStates(db, active.id).find((item) => item.scopeKey === scopeKey)
    : null;
  if (!scope?.workspaceId) {
    return c.json({ error: "工作区 Scope 不存在", code: "INVALID_PAYLOAD" }, 404);
  }
  if (scope.accessStatus !== "access_revoked") {
    return c.json({ error: "仅撤权后的本地副本需要恢复", code: "INVALID_PAYLOAD" }, 409);
  }
  const userId = c.req.header("X-User-Id") as string;
  if (!active?.localUserId || active.localUserId !== userId) {
    return c.json({ error: "仅当前同步账号可复制工作区", code: "SCOPE_FORBIDDEN" }, 403);
  }
  try {
    const copied = copyWorkspaceScopeToPersonal(db, scope.workspaceId, userId);
    return c.json({
      scopeKey, copied,
      message: copied.alreadyCopied ? "已存在之前的恢复副本，原工作区与恢复记录仍保留。" : "已复制到个人空间，原工作区本地副本仍保留。",
    });
  } catch (error) { return errorResponse(c, error); }
});

// ---------------------------------------------------------------------------
// 冲突中心
// ---------------------------------------------------------------------------

const integrityChecks = new WeakSet<object>();
app.post("/integrity/:action",async c=>{
  const action=c.req.param("action");
  if(action!=="preview"&&action!=="apply")return c.notFound();
  const db=getDb(), profile=ownActiveProfile(c), user=c.req.header("X-User-Id")!;
  const body=await c.req.json().catch(()=>null);
  if(!profile||profile.id!==body?.profileId||profile.localUserId!==user)return c.json({code:"SCOPE_FORBIDDEN"},403);
  const client=createRemoteClientForProfile(profile.id,profile.serverUrl);
  if(!client)return c.json({code:"AUTH_EXPIRED"},401);
  if(integrityChecks.has(db)||ownEngine(c)?.getStatus().state==="syncing")return c.json({code:"VERSION_CONFLICT"},409);
  integrityChecks.add(db);
  try {
    const signal=AbortSignal.any([c.req.raw.signal,AbortSignal.timeout(150000)]);
    client.setAbortSignal(signal);
    const check=await inspectPersonal(db,client,profile.id,user,signal);
    if(action==="preview")return c.json(check.preview);
    if(body.confirm!==true||body.token!==check.preview.token||!check.preview.repairable)return c.json({code:"VERSION_CONFLICT"},409);
    const backup=await getBackupManager().createBackup({type:"full",description:"Sync V2 integrity",preserveNoteHistory:true});
    if(!backup.id||ownEngine(c)?.getStatus().state==="syncing")return c.json({code:"VERSION_CONFLICT"},409);
    return c.json({repaired:await check.apply(body.token),backupId:backup.id});
  }catch(error){return errorResponse(c,error);}
  finally{integrityChecks.delete(db);}
});

app.post("/knowledge-tree/repair/:action", async (c) => {
  const action = c.req.param("action");
  if (action !== "preview" && action !== "apply") return c.notFound();
  const db = getDb();
  const userId = c.req.header("X-User-Id") as string;
  const profile = ownActiveProfile(c);
  const owner = db.prepare("SELECT id FROM users ORDER BY createdAt ASC LIMIT 1").get() as { id: string } | undefined;
  const expectedOwnerId = profile?.localUserId || owner?.id;
  if (expectedOwnerId !== userId) return c.json({ error: "仅本机账号可以修复个人知识树", code: "SCOPE_FORBIDDEN" }, 403);

  const body = await c.req.json().catch(() => null);
  const queueEntityId = body?.queueEntityId;
  if (!body || (body.strategy !== "keep-local" && body.strategy !== "keep-remote")
    || !Array.isArray(body.conflictIds) || body.conflictIds.length > 20_000
    || (queueEntityId === undefined ? !body.conflictIds.length : (
      typeof queueEntityId !== "string" || !queueEntityId || queueEntityId.length > 512
      || body.strategy !== "keep-remote" || body.conflictIds.length !== 0))
    || body.conflictIds.some((id: unknown) => typeof id !== "string" || !id || id.length > 128)
    || new Set(body.conflictIds).size !== body.conflictIds.length
    || (action === "apply" && (typeof body.token !== "string" || !/^[0-9a-f]{64}$/.test(body.token)))) {
    return c.json({ error: "目录修复请求无效", code: "INVALID_PAYLOAD" }, 400);
  }
  if (profile && body.conflictIds.some((id: string) => {
    const row = getConflict(db, id, profile.id);
    return !row || row.scopeKey !== SYNC_PERSONAL_SCOPE_KEY || row.status !== "unresolved" || row.entityType !== "knowledge_tree_node";
  })) return c.json({ error: "目录修复仅支持当前账号个人空间的待处理结构冲突，其他空间的记录保持原样", code: "VERSION_CONFLICT" }, 409);
  const client = profile && createRemoteClientForProfile(profile.id, profile.serverUrl);
  const deviceId = getInstallationDeviceId(db);
  if (!profile || !client || !deviceId) {
    return c.json({ error: "请先连接云端并完成同步初始化", code: "INVALID_PAYLOAD" }, 400);
  }
  if (action === "apply" && treeRepairsInFlight.has(db)) {
    return c.json({ error: "另一项目录修复正在进行，请稍后重试", code: "VERSION_CONFLICT" }, 409);
  }

  if (action === "apply") treeRepairsInFlight.add(db);
  try {
    const input = { userId, profileId: profile.id, strategy: body.strategy, conflictIds: body.conflictIds, queueEntityId };
    const snapshot = queueEntityId ? await fetchTreeRepairSnapshot(db, client, input)
      : await loadTreeRepairSnapshotCached(db, client, input);
    const preview = previewTreeRepair(db, input, snapshot);
    if (action === "preview") return c.json(preview);
    if (body.token !== preview.token) throw new SyncError("VERSION_CONFLICT", "预览后目录已变化，请重新预览");

    const backup = await getBackupManager().createBackup({
      type: "full", description: "知识树目录修复前的备份", preserveNoteHistory: true,
    });
    if (await snapshot.checkPlan() !== snapshot.fingerprint || ownEngine(c)?.getStatus().state === "syncing") {
      throw new SyncError("VERSION_CONFLICT", "同步正在进行或云端状态已变化，请重新预览");
    }
    const currentProfile = ownActiveProfile(c);
    if (currentProfile?.id !== profile.id || currentProfile.remoteUserId !== profile.remoteUserId
      || currentProfile.serverUrl !== profile.serverUrl) {
      throw new SyncError("VERSION_CONFLICT", "同步账号已变化，请重新预览");
    }
    const result = applyTreeRepair(db, input, snapshot, body.token, deviceId);
    treeRepairSnapshotCache.get(db)?.clear();
    return c.json({ ...result, backupId: backup.id, backupFilename: backup.filename });
  } catch (error) {
    if (error instanceof SyncError) {
      return c.json({ error: error.message, code: error.code }, 409);
    }
    console.error("[sync-v2] knowledge-tree.repair.unexpected-error");
    return c.json({ error: "目录修复未完成，本机结构已保留。请检查备份和同步诊断", code: "SERVER_ERROR" }, 500);
  } finally {
    if (action === "apply") treeRepairsInFlight.delete(db);
  }
});

app.get("/conflicts", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  const rows = active ? listUnresolvedConflicts(db,active.id) : [];
  const states = active ? listWorkspaceScopeStates(db, active.id) : [];
  return c.json({
    total: rows.length,
    recovery: active ? readRecoveryScopes(db, active.id) : undefined,
    items: rows.map((row) => {
      const detail = toConflictDetail(row);
      const treeTitle = row.entityType === "knowledge_tree_node" && row.scopeKey === SYNC_PERSONAL_SCOPE_KEY
        ? treeRepairTitle(db, detail.local ?? detail.remote, c.req.header("X-User-Id") as string)
        : null;
      // 列表只给摘要：正文可能很大，逐条返回会让页面卡住。
      return {
        id: detail.id,
        scopeKey: row.scopeKey,
        scopeDisposition: recoveryScopeDisposition(row.scopeKey, states.find((scope) => scope.scopeKey === row.scopeKey)),
        entityType: detail.entityType,
        entityId: detail.entityId,
        localVersion: detail.localVersion,
        remoteVersion: detail.remoteVersion,
        createdAt: detail.createdAt,
        diffFields: detail.diffFields,
        localTitle: typeof detail.local?.title === "string" ? detail.local.title : treeTitle,
        remoteTitle: typeof detail.remote?.title === "string" ? detail.remote.title : null,
      };
    }),
  });
});

app.get("/conflicts/history", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  const requestedLimit = Number(c.req.query("limit") || 50);
  const requestedOffset = Number(c.req.query("offset") || 0);
  const requestedEntityType = c.req.query("entityType") || undefined;
  if (requestedEntityType && !isSyncNegotiatedEntityType(requestedEntityType)) {
    return c.json({ error: "不支持的冲突实体类型", code: "INVALID_PAYLOAD" }, 400);
  }
  const entityType = requestedEntityType && isSyncNegotiatedEntityType(requestedEntityType)
    ? requestedEntityType
    : undefined;
  const limit = Math.max(1, Math.min(200, Math.trunc(requestedLimit) || 50));
  const offset = Math.max(0, Math.trunc(requestedOffset) || 0);
  const total = active
    ? countResolvedConflicts(db, active.id, undefined, entityType)
    : 0;
  const rows = active
    ? listResolvedConflicts(
      db,
      active.id,
      undefined,
      limit,
      offset,
      entityType,
    )
    : [];
  const states = active ? listWorkspaceScopeStates(db, active.id) : [];
  return c.json({
    total,
    limit,
    offset,
    hasMore: offset + rows.length < total,
    items: rows.map((row) => {
      const detail = toConflictDetail(row);
      return {
        id: detail.id,
        scopeKey: row.scopeKey,
        scopeDisposition: recoveryScopeDisposition(row.scopeKey, states.find((scope) => scope.scopeKey === row.scopeKey)),
        entityType: detail.entityType,
        entityId: detail.entityId,
        localVersion: detail.localVersion,
        remoteVersion: detail.remoteVersion,
        createdAt: detail.createdAt,
        resolvedAt: detail.resolvedAt,
        diffFields: detail.diffFields,
        localTitle: typeof detail.local?.title === "string" ? detail.local.title : null,
        remoteTitle: typeof detail.remote?.title === "string" ? detail.remote.title : null,
      };
    }),
  });
});

app.get("/conflicts/:id", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  const row = active ? getConflict(db,c.req.param("id"),active.id) : null;
  if (!row) return c.json({ error: "冲突不存在", code: "INVALID_PAYLOAD" }, 404);
  return c.json(toConflictDetail(row));
});

/**
 * 解决冲突。
 *
 * 三种方式：keep-local / keep-remote / manual。
 * 无论哪一种，三方内容都继续保留在 sync_conflicts 里，
 * 用户事后发现选错仍能回到详情页取回另一版本。
 */
app.post("/conflicts/:id/resolve", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") as string;
  const active = ownActiveProfile(c);
  const row = active ? getConflict(db, c.req.param("id"), active.id) : null;
  if (!active || !row) {
    return c.json({ error: "冲突不存在", code: "INVALID_PAYLOAD" }, 404);
  }

  const scope = active && listWorkspaceScopeStates(db, active.id).find((item) => item.scopeKey === row.scopeKey);
  if (recoveryScopeIsFrozen(recoveryScopeDisposition(row.scopeKey, scope || undefined))) {
    return c.json({ error: "该工作区同步已冻结，原冲突与待同步记录仍保留；请先导出恢复记录", code: "SCOPE_FORBIDDEN" }, 409);
  }
  let body: { resolution?: unknown; mergedPayload?: unknown; deviceId?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "请求体不是合法 JSON", code: "INVALID_PAYLOAD" }, 400);
  }

  const resolution = body.resolution;
  if (resolution !== "keep-local" && resolution !== "keep-remote" && resolution !== "manual") {
    return c.json({ error: "resolution 取值非法", code: "INVALID_PAYLOAD" }, 400);
  }

  const deviceId = typeof body.deviceId === "string" && body.deviceId.trim()
    ? body.deviceId.trim()
    : getInstallationDeviceId(db) ?? undefined;
  if (!deviceId) {
    return c.json({ error: "尚未建立同步设备身份", code: "INVALID_PAYLOAD" }, 400);
  }

  try {
    const result = applyConflictResolution(db, {
      conflictId: c.req.param("id"),
      resolution,
      mergedPayload: body.mergedPayload && typeof body.mergedPayload === "object"
        ? body.mergedPayload as Record<string, unknown>
        : undefined,
      deviceId,
      userId,
    });
    const syncTriggered = Boolean(ownEngine(c));
    if (syncTriggered) {
      // 冲突解决后立即唤醒引擎推送刚入队的版本，避免用户看到“已处理”却要干等下一轮周期。
      try { notifyNetworkOnline(); } catch { /* 引擎未就绪不影响本地已提交的解决结果 */ }
    }
    return c.json({
      ...result,
      syncTriggered,
      remainingConflicts: countUnresolvedConflicts(db,active.id),
    });
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.post("/conflicts/:id/reopen", (c) => {
  const db = getDb();
  const active = ownActiveProfile(c);
  const row = active ? getConflict(db, c.req.param("id"), active.id) : null;
  if (!row) return c.json({ error: "冲突不存在", code: "INVALID_PAYLOAD" }, 404);

  const scope = active && listWorkspaceScopeStates(db, active.id).find((item) => item.scopeKey === row.scopeKey);
  if (recoveryScopeIsFrozen(recoveryScopeDisposition(row.scopeKey, scope || undefined))) {
    return c.json({ error: "该工作区同步已冻结，原冲突与待同步记录仍保留；请先导出恢复记录", code: "SCOPE_FORBIDDEN" }, 409);
  }
  const reopened = row.status === "unresolved"
    ? false
    : reopenConflict(db, row.id, active?.id);
  return c.json({
    conflictId: row.id,
    reopened,
    alreadyOpen: row.status === "unresolved",
    remainingConflicts: countUnresolvedConflicts(db, active?.id),
    message: reopened
      ? "已重新放回冲突中心，请重新选择要采用的版本。"
      : "该冲突已经在待处理列表中。",
  });
});

/**
 * 把冲突的某一方另存为新笔记。
 *
 * 仅在用户显式点击时调用。系统绝不自动生成冲突副本——
 * 那会让知识树被大量重复条目淹没。
 */
app.post("/conflicts/:id/fork", async (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") as string;
  const active = ownActiveProfile(c);
  const row = active ? getConflict(db, c.req.param("id"), active.id) : null;
  if (!active || !row) {
    return c.json({ error: "冲突不存在", code: "INVALID_PAYLOAD" }, 404);
  }

  const scope = active && listWorkspaceScopeStates(db, active.id).find((item) => item.scopeKey === row.scopeKey);
  if (recoveryScopeIsFrozen(recoveryScopeDisposition(row.scopeKey, scope || undefined))) {
    return c.json({ error: "该工作区同步已冻结，原冲突与待同步记录仍保留；请先导出恢复记录", code: "SCOPE_FORBIDDEN" }, 409);
  }
  let body: { side?: unknown; deviceId?: unknown; resolveOriginal?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "请求体不是合法 JSON", code: "INVALID_PAYLOAD" }, 400);
  }

  const side = body.side === "remote" ? "remote" : "local";
  const resolveOriginal = body.resolveOriginal === true;
  const deviceId = typeof body.deviceId === "string" && body.deviceId.trim()
    ? body.deviceId.trim()
    : getInstallationDeviceId(db) ?? undefined;
  if (!deviceId) {
    return c.json({ error: "尚未建立同步设备身份", code: "INVALID_PAYLOAD" }, 400);
  }

  try {
    const result = forkConflictVersion(db, {
      conflictId: c.req.param("id"),
      side,
      userId,
      deviceId,
      resolveOriginal,
    });
    const syncTriggered = Boolean(ownEngine(c));
    if (syncTriggered) {
      try { notifyNetworkOnline(); } catch { /* 忽略唤醒异常 */ }
    }
    return c.json({
      ...result,
      syncTriggered,
      remainingConflicts: countUnresolvedConflicts(db, active.id),
    });
  } catch (error) {
    return errorResponse(c, error);
  }
});

export default app;
