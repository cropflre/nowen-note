import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { SYNC_PERSONAL_SCOPE_KEY, SYNC_TABLES } from "./constants";
import { SyncError, type SyncFailureDiagnostic } from "./errors";
import type { SyncProfileRow, SyncStateRow } from "./types";

/**
 * SyncProfile：一份"本机 ↔ 某个远端服务器"的同步关系。
 *
 * 为什么不允许直接改写 serverUrl：
 * Server A 与 Server B 的 sequence 游标、远端用户身份、设备关系、
 * 已应用 mutation 完全无关。直接改地址会让 B 服务器沿用 A 的游标，
 * 导致大量变更被跳过或被误判为已同步。因此切换服务器必须新建 Profile。
 */

export interface CreateProfileInput {
  name: string;
  serverUrl: string;
  remoteUserId?: string | null;
  localUserId?: string | null;
}

const profileIdentityColumnsChecked = new WeakSet<object>();

function ensureProfileIdentityColumns(db: Database.Database): void {
  if (profileIdentityColumnsChecked.has(db as object)) return;
  const cols = db.prepare(`PRAGMA table_info(${SYNC_TABLES.profiles})`).all() as Array<{ name: string }>;
  if (cols.length > 0 && !cols.some((c) => c.name === "localUserId")) {
    db.exec(`ALTER TABLE ${SYNC_TABLES.profiles} ADD COLUMN localUserId TEXT`);
  }
  if (cols.length > 0 && !cols.some((c) => c.name === "serverInstanceId")) {
    db.exec(`ALTER TABLE ${SYNC_TABLES.profiles} ADD COLUMN serverInstanceId TEXT`);
  }
  profileIdentityColumnsChecked.add(db as object);
}

// 仅在远端登录成功后做地址识别。公开版本探测不携带凭据，失败时不推断同源。
export async function readServerInstanceId(serverUrl: string): Promise<string | null> {
  try {
    const response = await fetch(`${serverUrl}/api/version`, {
      redirect: "error", signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return null;
    const { serverInstanceId } = await response.json() as { serverInstanceId?: unknown };
    return typeof serverInstanceId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(serverInstanceId)
      ? serverInstanceId : null;
  } catch {
    return null;
  }
}

export async function identifyLoginServer(
  db: Database.Database, serverUrl: string, remoteUserId: string, userId: string,
) {
  const instanceId = await readServerInstanceId(serverUrl);
  if (!instanceId || findProfileByServer(db, serverUrl, remoteUserId, userId)) return { instanceId };
  const candidates = listProfiles(db).filter(p => p.localUserId === userId && p.remoteUserId === remoteUserId
    && (!p.serverInstanceId || p.serverInstanceId === instanceId));
  // 旧版配置没有记录实例号，只探测唯一候选。禁止把已有 HTTPS 关系降级到明文连接。
  if (candidates.length !== 1 || !/^https:\/\//i.test(serverUrl)) return { instanceId };
  const previous = candidates[0];
  const previousId = previous.serverInstanceId || await readServerInstanceId(previous.serverUrl);
  return { instanceId, previous: previousId === instanceId ? previous : undefined };
}

function normalizeServerUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function createProfile(
  db: Database.Database,
  input: CreateProfileInput,
): SyncProfileRow {
  ensureProfileIdentityColumns(db);
  const serverUrl = normalizeServerUrl(input.serverUrl);
  if (!serverUrl) {
    throw new Error("[sync-v2] createProfile 需要有效的 serverUrl");
  }

  const id = randomUUID();
  db.prepare(`
    INSERT INTO ${SYNC_TABLES.profiles} (
      id, name, serverUrl, remoteUserId, localUserId, enabled, createdAt, updatedAt
    ) VALUES (?, ?, ?, ?, ?, 0, datetime('now'), datetime('now'))
  `).run(id, input.name, serverUrl, input.remoteUserId ?? null, input.localUserId ?? null);

  return getProfile(db, id) as SyncProfileRow;
}

export function getProfile(
  db: Database.Database,
  profileId: string,
): SyncProfileRow | null {
  ensureProfileIdentityColumns(db);
  const row = db.prepare(`SELECT * FROM ${SYNC_TABLES.profiles} WHERE id = ?`)
    .get(profileId) as SyncProfileRow | undefined;
  return row || null;
}

export function listProfiles(db: Database.Database): SyncProfileRow[] {
  ensureProfileIdentityColumns(db);
  return db.prepare(`
    SELECT * FROM ${SYNC_TABLES.profiles} ORDER BY createdAt ASC
  `).all() as SyncProfileRow[];
}

/**
 * 配置是否绑定了别的本机账号。
 *
 * 同一台电脑可以有多个本机账号，而配置、队列和凭据按安装存放，必须靠绑定的账号区分。
 * 旧版本留下的配置没有绑定账号，由下一个登录的账号接手。
 */
export function belongsToOtherUser(
  profile: Pick<SyncProfileRow, "localUserId">,
  localUserId: string,
): boolean {
  return Boolean(profile.localUserId) && profile.localUserId !== localUserId;
}

/**
 * 查找这个本机账号到同一服务器 + 同一远端账号的既有 Profile。
 *
 * 用户重新填写同一台服务器时应复用原有 Profile 及其游标，
 * 而不是新建一份从零全量拉取。其他本机账号的 Profile 不参与匹配。
 */
export function findProfileByServer(
  db: Database.Database,
  serverUrl: string,
  remoteUserId: string | null,
  localUserId: string,
): SyncProfileRow | null {
  ensureProfileIdentityColumns(db);
  const normalized = normalizeServerUrl(serverUrl);
  const rows = db.prepare(`
    SELECT * FROM ${SYNC_TABLES.profiles} WHERE serverUrl = ?
  `).all(normalized) as SyncProfileRow[];
  const matches = rows.filter((profile) => (profile.remoteUserId || null) === (remoteUserId || null)
    && !belongsToOtherUser(profile, localUserId));
  return matches.find((profile) => profile.localUserId === localUserId) ?? matches[0] ?? null;
}

/** A directory key identifies an account, never a password or an access token. */
export function accountLibraryKey(serverUrl: string, userId: string, instanceId?: string | null): string {
  const scope = instanceId ? ["instance", instanceId] : ["url", normalizeServerUrl(serverUrl)];
  return createHash("sha256").update(JSON.stringify([...scope, userId])).digest("hex");
}

/** DCC-006: 首次对账会上传本机独有的实体。停用不会清空库，因而也不能解除数据归属。 */
export function assertLibraryOwner(db: Database.Database, input: {
  serverUrl: string; remoteUserId: string | null; localUserId: string;
  serverInstanceId?: string | null; previousProfile?: SyncProfileRow;
}): void {
  const url = normalizeServerUrl(input.serverUrl);
  const profiles = listProfiles(db);
  const libraryKey = process.env.NOWEN_DESKTOP_LIBRARY_ID;
  const known = profiles.find(p => p.localUserId === input.localUserId && p.remoteUserId === input.remoteUserId && p.serverUrl === url);
  const instanceId = input.serverInstanceId === undefined ? known?.serverInstanceId : input.serverInstanceId;
  // 老服务器后来支持实例标识时，仍可在原地址打开原有 URL 键的库。
  if (libraryKey && (!input.remoteUserId || (libraryKey !== accountLibraryKey(url, input.remoteUserId, instanceId)
    && libraryKey !== accountLibraryKey(url, input.remoteUserId)))) {
    throw new SyncError("SCOPE_FORBIDDEN", "此独立库仅供原同步账号使用，请切换本地库");
  }
  for (const p of profiles) {
    if (belongsToOtherUser(p, input.localUserId)) continue;
    if (!p.remoteUserId) {
      if (p.bootstrapStatus && p.bootstrapStatus !== "pending") {
        throw new SyncError("SCOPE_FORBIDDEN", "无法确认旧库的同步账号，请保留原库并使用独立本地库");
      }
      continue;
    }
    const verifiedMove = input.previousProfile?.id === p.id && input.serverInstanceId
      && (!p.serverInstanceId || p.serverInstanceId === input.serverInstanceId)
      && /^https:\/\//i.test(url);
    if (p.remoteUserId !== input.remoteUserId || (p.serverUrl !== url && !verifiedMove)) {
      throw new SyncError("SCOPE_FORBIDDEN", "服务器或账号已改变，请使用独立本地库。原库、同步队列和凭据均已保留。");
    }
    if (p.serverInstanceId && input.serverInstanceId !== undefined && p.serverInstanceId !== input.serverInstanceId) {
      throw new SyncError("VERSION_CONFLICT", "无法确认该地址仍属于原服务器，已保留原同步配置");
    }
  }
}

/**
 * 同一个远端账号在本机只能有一份副本。
 *
 * 另一个本机账号连过它时，下载下来的笔记和目录（哪怕只下了一部分）都归那个账号，
 * 再连只会卡在 ID 冲突或唯一索引上，因此直接说明原因。
 */
export function assertRemoteAccountAvailable(
  db: Database.Database,
  input: { serverUrl: string; remoteUserId: string | null; localUserId: string },
): void {
  ensureProfileIdentityColumns(db);
  if (!input.remoteUserId) return;
  const hasUsers = Boolean(db.prepare("SELECT 1 FROM users LIMIT 1").get());
  const conflict = hasUsers
    ? db.prepare(`
      SELECT 1 FROM ${SYNC_TABLES.profiles} p JOIN users u ON u.id = p.localUserId
      WHERE p.serverUrl = ? AND p.remoteUserId = ? AND p.localUserId <> ?
    `).get(normalizeServerUrl(input.serverUrl), input.remoteUserId, input.localUserId)
    : db.prepare(`
      SELECT 1 FROM ${SYNC_TABLES.profiles} p
      WHERE p.serverUrl = ? AND p.remoteUserId = ? AND p.localUserId IS NOT NULL AND p.localUserId <> ?
    `).get(normalizeServerUrl(input.serverUrl), input.remoteUserId, input.localUserId);
  if (conflict) {
    throw new SyncError("SCOPE_FORBIDDEN", "这个云端账号已由本机的另一个账号同步，请切换到那个本机账号后使用；本机数据没有改动");
  }
}

/**
 * 绑定的本机账号已删除的配置不会再有人使用，却仍占着"服务器 + 远端账号"的唯一位置。
 *
 * 只让出这个位置：没传完的修改、冲突和凭据都留在它名下，不会混进新配置，也不会上传。
 */
export function releaseOrphanedProfile(db: Database.Database, serverUrl: string, remoteUserId: string | null): void {
  if (!remoteUserId) return;
  if (!db.prepare("SELECT 1 FROM users LIMIT 1").get()) return;
  db.prepare(`
    UPDATE ${SYNC_TABLES.profiles}
    SET remoteUserId = NULL, updatedAt = datetime('now')
    WHERE serverUrl = ? AND remoteUserId = ?
      AND localUserId IS NOT NULL AND localUserId NOT IN (SELECT id FROM users)
  `).run(normalizeServerUrl(serverUrl), remoteUserId);
}

/**
 * 取得这个本机账号到某台服务器的 Profile，没有就新建；只绑定归属，不启用。
 * 返回绑定之前读到的记录。
 */
export function claimProfile(
  db: Database.Database,
  input: { serverUrl: string; remoteUserId: string | null; localUserId: string; name?: string; serverInstanceId?: string | null },
): SyncProfileRow {
  const { serverUrl, remoteUserId, localUserId } = input;
  return db.transaction(() => {
    assertLibraryOwner(db, input);
    assertRemoteAccountAvailable(db, input);
    releaseOrphanedProfile(db, serverUrl, remoteUserId);
    let profile = findProfileByServer(db, serverUrl, remoteUserId, localUserId);
    if (!profile && remoteUserId) {
      // 先填了地址、还没登录过的配置：首次登录成功时补上远端身份。
      profile = findProfileByServer(db, serverUrl, null, localUserId);
      if (profile) setProfileRemoteUser(db, profile.id, remoteUserId);
    }
    profile ??= createProfile(db, {
      name: input.name || new URL(serverUrl).host, serverUrl, remoteUserId, localUserId,
    });
    if (!profile.localUserId) setProfileLocalUser(db, profile.id, localUserId);
    if (input.serverInstanceId && !profile.serverInstanceId) {
      db.prepare("UPDATE sync_profiles SET serverInstanceId = ? WHERE id = ?").run(input.serverInstanceId, profile.id);
    }
    return profile;
  })();
}

/**
 * 底层开关，**不保证唯一性**。
 *
 * 生产代码不应直接用它启用 Profile —— 请用 switchActiveProfile()。
 * 单独启用会绕过"最多一个 active"的业务不变量；数据库层的
 * idx_sync_profiles_single_active（v88）会挡住第二个 enabled=1，
 * 表现为 SQLITE_CONSTRAINT_UNIQUE，而不是静默出现两个 active。
 *
 * 保留导出是为了：停用（enabled=false 永远安全）、迁移脚本、测试。
 * @internal
 */
export function setProfileEnabled(
  db: Database.Database,
  profileId: string,
  enabled: boolean,
): void {
  db.prepare(`
    UPDATE ${SYNC_TABLES.profiles}
    SET enabled = ?, updatedAt = datetime('now')
    WHERE id = ?
  `).run(enabled ? 1 : 0, profileId);
}

/**
 * 切换当前唯一的 Active Profile。
 *
 * 这是**生产代码启用 Profile 的唯一入口**。
 *
 * 事务内先全部停用再启用目标，顺序不可颠倒：先启用会让
 * 数据库瞬间存在两个 enabled=1，直接触发 partial unique index 冲突。
 *
 * 事务保证不会出现"停了旧的但没启新的"或"两个同时 active"的中间态；
 * 任何一步失败则整体回滚，同步关系维持原状。
 *
 * 只改同步开关 —— 本地笔记、附件、未推送的 Outbox、冲突记录一个字都不删。
 */
export function switchActiveProfile(
  db: Database.Database,
  profileId: string,
): SyncProfileRow {
  const run = db.transaction(() => {
    const target = getProfile(db, profileId);
    if (!target) {
      throw new Error(`[sync-v2] switchActiveProfile: Profile ${profileId} 不存在`);
    }
    // 含目标自身一并停用：避免"目标已启用"时 UPDATE 无实际变化，
    // 后续启用语句反而与索引冲突。
    db.prepare(`
      UPDATE ${SYNC_TABLES.profiles}
      SET enabled = 0, updatedAt = datetime('now')
      WHERE enabled = 1
    `).run();
    setProfileEnabled(db, profileId, true);
    return getProfile(db, profileId) as SyncProfileRow;
  });
  return run();
}

/**
 * 停用全部 Profile，即回到"仅此设备"。
 *
 * 返回被停用的 Profile ID，供调用方清理对应的远端凭据。
 */
export function disableAllProfiles(db: Database.Database): string[] {
  const run = db.transaction(() => {
    const active = db.prepare(
      `SELECT id FROM ${SYNC_TABLES.profiles} WHERE enabled = 1`,
    ).all() as Array<{ id: string }>;
    db.prepare(`
      UPDATE ${SYNC_TABLES.profiles}
      SET enabled = 0, updatedAt = datetime('now')
      WHERE enabled = 1
    `).run();
    return active.map((r) => r.id);
  });
  return run();
}

/** 当前唯一的 Active Profile；"仅此设备"时为 null。 */
export function getActiveProfile(db: Database.Database): SyncProfileRow | null {
  ensureProfileIdentityColumns(db);
  const row = db.prepare(`
    SELECT * FROM ${SYNC_TABLES.profiles}
    WHERE enabled = 1
    ORDER BY updatedAt DESC
    LIMIT 1
  `).get() as SyncProfileRow | undefined;
  return row || null;
}

/** 首次授权成功后回填远端用户身份。 */
export function setProfileRemoteUser(
  db: Database.Database,
  profileId: string,
  remoteUserId: string,
): void {
  db.prepare(`
    UPDATE ${SYNC_TABLES.profiles}
    SET remoteUserId = ?, updatedAt = datetime('now')
    WHERE id = ?
  `).run(remoteUserId, profileId);
}

/** 绑定本机账号 ID，避免多账号桌面库里引擎误选到其他本地用户导致 NOTEBOOK_ID_COLLISION。 */
export function setProfileLocalUser(
  db: Database.Database,
  profileId: string,
  localUserId: string,
): void {
  ensureProfileIdentityColumns(db);
  db.prepare(`
    UPDATE ${SYNC_TABLES.profiles}
    SET localUserId = ?, updatedAt = datetime('now')
    WHERE id = ?
  `).run(localUserId, profileId);
}

/**
 * 停用一个 Profile。
 *
 * 只停止同步关系，本地数据一个字都不删除：
 * 笔记、附件、未同步的 Outbox、冲突记录全部原样保留。
 * 这正是 "关闭同步 / 切换服务器不得删除本地数据" 的落地点。
 */
export function disableProfile(db: Database.Database, profileId: string): void {
  setProfileEnabled(db, profileId, false);
}

// ---------------------------------------------------------------------------
// 同步游标
// ---------------------------------------------------------------------------

const diagnosticColumnChecked = new WeakSet<object>();

function ensureSyncStateDiagnosticColumn(db: Database.Database): void {
  if (diagnosticColumnChecked.has(db as object)) return;
  const cols = db.prepare(`PRAGMA table_info(${SYNC_TABLES.state})`).all() as Array<{ name: string }>;
  if (cols.length > 0 && !cols.some((c) => c.name === "lastErrorDiagnostic")) {
    db.exec(`ALTER TABLE ${SYNC_TABLES.state} ADD COLUMN lastErrorDiagnostic TEXT`);
  }
  diagnosticColumnChecked.add(db as object);
}

function sanitizeSyncStateDiagnostic(diagnostic?: SyncFailureDiagnostic | null): string | null {
  if (!diagnostic) return null;
  const safe: Record<string, string> = {};
  for (const key of ["stage", "step", "reason", "sqliteCode", "entityType", "entityId", "parentId", "parentState"] as const) {
    const val = diagnostic[key];
    if (typeof val === "string" && val.length > 0) safe[key] = val.slice(0, 120);
  }
  return Object.keys(safe).length > 0 ? JSON.stringify(safe) : null;
}

export function getSyncState(
  db: Database.Database,
  profileId: string,
  scopeKey: string = SYNC_PERSONAL_SCOPE_KEY,
): SyncStateRow | null {
  ensureSyncStateDiagnosticColumn(db);
  const row = db.prepare(`
    SELECT * FROM ${SYNC_TABLES.state}
    WHERE profileId = ? AND scopeKey = ?
  `).get(profileId, scopeKey) as SyncStateRow | undefined;
  return row || null;
}

/**
 * 推进拉取游标。
 *
 * 只允许前进不允许后退：乱序 ACK 或迟到响应若把游标改小，
 * 会导致已应用的变更被重复拉取。真正需要回退时走 resetSyncState。
 */
export function advanceSyncState(
  db: Database.Database,
  profileId: string,
  sequence: number,
  scopeKey: string = SYNC_PERSONAL_SCOPE_KEY,
): void {
  ensureSyncStateDiagnosticColumn(db);
  db.prepare(`
    INSERT INTO ${SYNC_TABLES.state} (profileId, scopeKey, lastSequence, lastSyncAt, lastError, lastErrorDiagnostic)
    VALUES (?, ?, ?, datetime('now'), NULL, NULL)
    ON CONFLICT(profileId, scopeKey) DO UPDATE SET
      lastSequence = MAX(lastSequence, excluded.lastSequence),
      lastSyncAt = excluded.lastSyncAt,
      lastError = NULL,
      lastErrorDiagnostic = NULL
  `).run(profileId, scopeKey, sequence);
}

export function recordSyncError(
  db: Database.Database,
  profileId: string,
  errorCode: string,
  scopeKey: string = SYNC_PERSONAL_SCOPE_KEY,
  diagnostic?: SyncFailureDiagnostic | null,
): void {
  ensureSyncStateDiagnosticColumn(db);
  const encoded = sanitizeSyncStateDiagnostic(diagnostic);
  db.prepare(`
    INSERT INTO ${SYNC_TABLES.state} (profileId, scopeKey, lastSequence, lastSyncAt, lastError, lastErrorDiagnostic)
    VALUES (?, ?, 0, NULL, ?, ?)
    ON CONFLICT(profileId, scopeKey) DO UPDATE SET
      lastError = excluded.lastError,
      lastErrorDiagnostic = excluded.lastErrorDiagnostic
  `).run(profileId, scopeKey, errorCode, encoded);
}

/**
 * 游标复位，用于服务端返回 resetRequired 或恢复备份之后。
 *
 * 只清游标，不动业务数据、不动 Outbox：复位意味着"重新对账"，
 * 而不是"丢弃本地修改"。
 */
export function resetSyncState(
  db: Database.Database,
  profileId: string,
  scopeKey: string = SYNC_PERSONAL_SCOPE_KEY,
): void {
  ensureSyncStateDiagnosticColumn(db);
  db.prepare(`
    INSERT INTO ${SYNC_TABLES.state} (profileId, scopeKey, lastSequence, lastSyncAt, lastError, lastErrorDiagnostic)
    VALUES (?, ?, 0, NULL, NULL, NULL)
    ON CONFLICT(profileId, scopeKey) DO UPDATE SET
      lastSequence = 0,
      lastSyncAt = NULL,
      lastError = NULL,
      lastErrorDiagnostic = NULL
  `).run(profileId, scopeKey);
}
