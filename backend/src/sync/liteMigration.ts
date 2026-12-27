// backend/src/sync/liteMigration.ts
//
// Legacy Lite → Local-first 真迁移（阶段 E）。
//
// 背景：v1.4.x 的 Lite 模式**没有本地数据库**，renderer 直接把远端服务器
// 当 API baseUrl。升级到 v1.5.0 后如果直接切到 Local Runtime，用户会打开
// 一个空的知识库 —— 这是本项目最高优先级要避免的事故。
//
// 因此迁移必须真实搬数据：
//   远端 Snapshot → 本地 SQLite → 附件二进制 → 完整性校验 → 建 SyncProfile
//   → Bootstrap 建基线 → 才切 Local Runtime
//
// 与 Bootstrap 的分工：
//   Bootstrap 负责"两边数据的对账"，是通用能力；
//   本模块负责"Lite 用户的一次性搬迁"，额外承担附件二进制下载与完整性校验，
//   并且**在校验通过前绝不允许切换运行时**。
//
// 安全底线（任一条不成立就算实现错误）：
//   - 失败时保留 legacy remote path，用户可继续用旧方式工作
//   - 绝不删除远端数据（迁移是复制，不是搬走）
//   - 绝不清空本地已有数据
//   - 可中断、可重试、幂等

import type Database from "better-sqlite3";

import { logSyncInfo, logSyncWarn } from "./log";
import { SyncError, isRetryableSyncError, isSyncErrorCode, type SyncFailureDiagnostic } from "./errors";
import { describeSyncFailure, diagnosticLogFields } from "./diagnostics";
import type { SyncRemoteClient } from "./remote";
import type { SyncBlobClient } from "./blob";
import type { RemoteSnapshotOutline } from './remote';
import { listPersonalTransfers } from "./attachments";
import { pullAttachmentBlobs } from "./blob";
import { runWithOutboxSuppressed } from "./context";
import { runChangeFeedSuppressed } from "./suppression";
import { applyRemoteChanges, type RemoteEntityPayload } from "./applyLocal";
import { resolveMissingNoteNotebooks } from "./missingNotebooks";
import {
  assertLibraryOwner,
  assertRemoteAccountAvailable,
  belongsToOtherUser,
  claimProfile,
  getProfile,
  switchActiveProfile,
} from "./profile";
import { ensureDevice } from "./device";
import {
  SYNC_CHANGES_PAGE_SIZE,
  SYNC_PERSONAL_SCOPE_KEY,
  SYNC_SNAPSHOT_MAX_PAGE_SIZE,
  SYNC_SNAPSHOT_REBUILD_PAGE_SIZE,
} from "./constants";
import { listLocalIds, markBootstrapReady, readLocalState, reconcile, validateBootstrapPage } from "./bootstrap";
import { adoptKnowledgeTreeOnCleanDownload } from "./knowledgeTreeBaseline";
import { recordConflict } from './conflict';
import { enqueueMutation } from './outbox';
import type { SyncEntityType, SyncOperation } from "./types";

/**
 * 迁移阶段。
 *
 * 比 Bootstrap 多出 downloading / attachments / verifying / switching：
 * Lite 用户的数据完全在远端，必须先整体搬过来并校验，
 * 而 Bootstrap 面对的是"本地已有数据"的场景。
 */
export type LiteMigrationStage =
  | "pending"
  | "auth_required"
  | "preparing"
  | "downloading"
  | "applying"
  | "attachments"
  | "verifying"
  | "switching"
  | "complete"
  | "failed";

export interface LiteMigrationProgress {
  stage: LiteMigrationStage;
  remoteUrl: string | null;
  /** 已下载的实体条数，供 UI 显示进度。 */
  downloaded: number;
  /** 已应用到本地库的条数。 */
  applied: number;
  /** 附件二进制已下载数 / 待下载数。 */
  attachmentsDone: number;
  attachmentsPending: number;
  /** 远端 snapshot 的 sequence 高水位。 */
  snapshotSequence: number;
  /** 失败原因（已截断，不含正文与凭据）。 */
  error: string | null;
  /** 失败分类（SyncErrorCode）。成功或尚未失败时为 null。 */
  errorCode: string | null;
  /**
   * 失败是否值得自动重试。false 表示同一份数据再试必然得到同样的结果（如 DATA_STRUCTURE），
   * 调用方应停止自动重试并让用户选择继续在线使用；null 表示没有失败记录。
   */
  retryable: boolean | null;
  /** 失败现场的脱敏诊断（阶段、步骤、原因标记、SQLite 错误码、父目录状态），不含任何内容。 */
  diagnostic: SyncFailureDiagnostic | null;
  /** 迁移完成后建立的 SyncProfile。 */
  profileId: string | null;
  /** 完整性校验明细，失败时供人工核对。 */
  verification: LiteVerification | null;
}

export interface LiteVerification {
  ok: boolean;
  remote: Record<string, number>;
  local: Record<string, number>;
  /** 数量不一致的实体类型。 */
  mismatched: string[];
  /** 远端有但本地缺失的实体 ID 抽样（最多 20 个，便于排查）。 */
  missingSample: string[];
}

const MIGRATION_TABLE = "lite_migration_state";

/** 父实体先于子实体：应用时不会因缺少父实体而失败。 */
const ENTITY_ORDER: SyncEntityType[] = [
  "notebook",
  "tag",
  "note",
  "note_tag",
  "favorite",
  "attachment",
  "task", "task_reminder", "diary", "mindmap",
];

/**
 * 确保状态表存在。
 *
 * 建在这里而不是 migration 里：这张表只在 Lite 用户升级路径上使用，
 * 绝大多数安装（Full 用户、新装用户）永远不会用到它。
 * 放进全局 migration 会让所有部署都多一张永远为空的表。
 */
function ensureStateTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (
      singletonKey INTEGER PRIMARY KEY CHECK (singletonKey = 1),
      stage TEXT NOT NULL DEFAULT 'pending',
      remoteUrl TEXT,
      profileId TEXT,
      snapshotSequence INTEGER NOT NULL DEFAULT 0,
      -- snapshot 分页游标：中断后从这里继续，不用从头重下。
      cursor TEXT,
      downloaded INTEGER NOT NULL DEFAULT 0,
      applied INTEGER NOT NULL DEFAULT 0,
      lastError TEXT,
      lastErrorCode TEXT,
      lastErrorDiagnostic TEXT,
      verification TEXT,
      startedAt TEXT,
      updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // 这张表是按需建的，老安装里没有失败分类列：补上，已有行与进度原样保留。
  const columns = new Set(
    (db.prepare(`PRAGMA table_info(${MIGRATION_TABLE})`).all() as Array<{ name: string }>).map((column) => column.name),
  );
  for (const column of ["lastErrorCode", "lastErrorDiagnostic"]) {
    if (!columns.has(column)) db.exec(`ALTER TABLE ${MIGRATION_TABLE} ADD COLUMN ${column} TEXT`);
  }
}

interface StateRow {
  stage: LiteMigrationStage;
  remoteUrl: string | null;
  profileId: string | null;
  snapshotSequence: number;
  cursor: string | null;
  downloaded: number;
  applied: number;
  lastError: string | null;
  lastErrorCode: string | null;
  lastErrorDiagnostic: string | null;
  verification: string | null;
}

const EMPTY_STATE: StateRow = {
  stage: "pending",
  remoteUrl: null,
  profileId: null,
  snapshotSequence: 0,
  cursor: null,
  downloaded: 0,
  applied: 0,
  lastError: null,
  lastErrorCode: null,
  lastErrorDiagnostic: null,
  verification: null,
};

function readState(db: Database.Database): StateRow {
  ensureStateTable(db);
  const row = db.prepare(`
    SELECT stage, remoteUrl, profileId, snapshotSequence, cursor,
           downloaded, applied, lastError, lastErrorCode, lastErrorDiagnostic, verification
      FROM ${MIGRATION_TABLE} WHERE singletonKey = 1
  `).get() as StateRow | undefined;

  return row || EMPTY_STATE;
}

function writeState(db: Database.Database, patch: Partial<StateRow>): void {
  ensureStateTable(db);
  const current = readState(db);
  const next = { ...current, ...patch };
  db.prepare(`
    INSERT INTO ${MIGRATION_TABLE} (
      singletonKey, stage, remoteUrl, profileId, snapshotSequence, cursor,
      downloaded, applied, lastError, lastErrorCode, lastErrorDiagnostic, verification, startedAt, updatedAt
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(
      (SELECT startedAt FROM ${MIGRATION_TABLE} WHERE singletonKey = 1),
      datetime('now')
    ), datetime('now'))
    ON CONFLICT(singletonKey) DO UPDATE SET
      stage = excluded.stage,
      remoteUrl = excluded.remoteUrl,
      profileId = excluded.profileId,
      snapshotSequence = excluded.snapshotSequence,
      cursor = excluded.cursor,
      downloaded = excluded.downloaded,
      applied = excluded.applied,
      lastError = excluded.lastError,
      lastErrorCode = excluded.lastErrorCode,
      lastErrorDiagnostic = excluded.lastErrorDiagnostic,
      verification = excluded.verification,
      updatedAt = datetime('now')
  `).run(
    next.stage,
    next.remoteUrl,
    next.profileId,
    next.snapshotSequence,
    next.cursor,
    next.downloaded,
    next.applied,
    next.lastError,
    next.lastErrorCode,
    next.lastErrorDiagnostic,
    next.verification,
  );
}

function parseDiagnostic(raw: string | null): SyncFailureDiagnostic | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SyncFailureDiagnostic;
  } catch {
    return null;
  }
}

/** 整机只有一份进度。它属于别的本机账号时，对当前账号来说就是还没开始。 */
function startedByOtherUser(db: Database.Database, state: StateRow, userId: string): boolean {
  const profile = state.profileId ? getProfile(db, state.profileId) : null;
  return Boolean(profile && belongsToOtherUser(profile, userId));
}

/** 当前迁移进度。传入 userId 时不返回别的本机账号的进度。 */
export function getLiteMigrationProgress(db: Database.Database, userId?: string): LiteMigrationProgress {
  const current = readState(db);
  const state = userId && startedByOtherUser(db, current, userId) ? EMPTY_STATE : current;
  const code = state.lastErrorCode;
  return {
    stage: state.stage,
    remoteUrl: state.remoteUrl,
    downloaded: state.downloaded,
    applied: state.applied,
    attachmentsDone: countAttachments(db, { remoteOnly: 0, userId }),
    attachmentsPending: countAttachments(db, { remoteOnly: 1, userId }),
    snapshotSequence: state.snapshotSequence,
    error: state.lastError,
    errorCode: code,
    retryable: code ? !isSyncErrorCode(code) || isRetryableSyncError(code) : null,
    diagnostic: parseDiagnostic(state.lastErrorDiagnostic),
    profileId: state.profileId,
    verification: state.verification
      ? (JSON.parse(state.verification) as LiteVerification)
      : null,
  };
}

/** 待下载（remoteOnly=1）或本机已有（remoteOnly=0）的附件数。传入 userId 时不计入别的本机账号的。 */
function countAttachments(db: Database.Database, filter: { remoteOnly: 0 | 1; userId?: string }): number {
  try {
    const row = db.prepare(`
      SELECT COUNT(*) AS c FROM attachment_sync_state
      WHERE remoteOnly = @remoteOnly
        AND (@userId IS NULL OR attachmentId IN (SELECT id FROM attachments WHERE userId = @userId))
    `).get({ remoteOnly: filter.remoteOnly, userId: filter.userId ?? null }) as { c: number };
    return row.c;
  } catch {
    return 0;
  }
}

/**
 * 本地各实体的数量统计。
 *
 * 只统计个人空间：Sync V2 第一版范围，工作区数据不在迁移范围内
 * （工作区本身就在服务端，Lite 用户切到 Local 后仍通过同步访问）。
 */
function countLocal(db: Database.Database, userId: string): Record<string, number> {
  const q = (sql: string): number => {
    try {
      return (db.prepare(sql).get(userId) as { c: number }).c;
    } catch {
      return 0;
    }
  };
  return {
    notebook: q("SELECT COUNT(*) AS c FROM notebooks WHERE userId = ? AND workspaceId IS NULL"),
    tag: q("SELECT COUNT(*) AS c FROM tags WHERE userId = ? AND workspaceId IS NULL"),
    note: q("SELECT COUNT(*) AS c FROM notes WHERE userId = ? AND workspaceId IS NULL"),
    attachment: q("SELECT COUNT(*) AS c FROM attachments WHERE userId = ? AND workspaceId IS NULL"),
  };
}

export interface LiteMigrationOptions {
  db: Database.Database;
  /** 远端 Lite 服务器地址。 */
  remoteUrl: string;
  /** 本机 Desktop 账号 ID（数据落到这个用户名下）。 */
  userId: string;
  remoteUserId?: string;
  serverInstanceId?: string | null;
  client: SyncRemoteClient;
  /** 附件二进制通道；缺失时跳过二进制下载，元数据仍会迁移。 */
  blobClient?: SyncBlobClient | null;
  /** snapshot 分页大小，测试可调小。 */
  pageSize?: number;
  /**
   * 附件下载轮数上限。
   *
   * 不无限循环：附件可能因远端缺失而永远拿不到，
   * 那种情况下应当让迁移完成（元数据已就位），二进制留给后台同步继续补。
   */
  maxAttachmentRounds?: number;
}

/**
 * 执行（或续跑）Lite → Local 迁移。
 *
 * 幂等且可断点续跑：任意阶段中断后重新调用即可继续。
 * 已 complete 时直接返回，不产生网络请求。
 *
 * **失败时不切换运行时**：settings 的 liteMigrationStatus 保持非 complete，
 * electron/settings.js 的 deriveRuntimeFields 会强制回退 runtime=remote，
 * 用户继续用旧的 Lite 方式工作，数据一个字都不会少。
 */
export async function runLiteMigration(
  options: LiteMigrationOptions,
): Promise<LiteMigrationProgress> {
  const { db, remoteUrl, userId, client, blobClient } = options;
  const pageSize = options.pageSize ?? SYNC_SNAPSHOT_REBUILD_PAGE_SIZE;

  ensureStateTable(db);
  const account = { serverInstanceId: options.serverInstanceId, serverUrl: remoteUrl, remoteUserId: options.remoteUserId ?? null, localUserId: userId };
  assertLibraryOwner(db, account);
  assertRemoteAccountAvailable(db, account);
  let state = readState(db);
  const previousProfile = state.profileId ? getProfile(db, state.profileId) : null;
  const otherUser = startedByOtherUser(db, state, userId);
  if (otherUser && state.stage !== "complete") {
    throw new SyncError("SCOPE_FORBIDDEN", "本机的另一个账号正在把云端数据下载到本机，请先在那个账号里完成");
  }
  const switchingServerAfterComplete = state.stage === "complete"
    && Boolean(state.remoteUrl)
    && (otherUser || state.remoteUrl !== remoteUrl);
  if (switchingServerAfterComplete) {
    // 上一次迁移早已完成，现在用户显式连接了新的服务器（或换了本机账号）并请求下载到本机：
    // 重置迁移进度并解绑历史 remoteUrl / profileId（旧 Profile 与本地数据均完整保留），
    // 不拿历史完成状态卡死新服务器；同服务器切换其他远端账号仍严格拦截，防止跨账号混库（DCC-006）。
    resetLiteMigration(db);
    writeState(db, { remoteUrl: null, profileId: null });
    state = readState(db);
  }
  const activePreviousProfile = switchingServerAfterComplete ? null : previousProfile;
  if (state.remoteUrl && state.remoteUrl !== remoteUrl) {
    throw new SyncError('INVALID_PAYLOAD', '迁移来源已改变，请继续使用原服务器完成迁移');
  }
  if (activePreviousProfile?.remoteUserId && options.remoteUserId && activePreviousProfile.remoteUserId !== options.remoteUserId) {
    throw new SyncError('INVALID_PAYLOAD', '迁移账号已改变，已保留原账号数据和迁移进度');
  }

  if (state.stage === "complete") {
    return getLiteMigrationProgress(db);
  }

  // 失败时诊断要报告"实际卡在哪一步"。持久化的 stage 要到第一页落库后才变成 applying，
  // 不能拿来定位，所以单独跟踪。
  let phase: LiteMigrationStage = "preparing";
  // 记录首次下载前本机是否没有任何知识树节点：只有全新空库下载才直接采用远端知识树结构，
  // 已有本地笔记/目录的设备仍交由 runKnowledgeTreeBaseline 保留真实冲突（DCC-004）。
  const localTreeEmptyBeforeImport = state.downloaded === 0
    && Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'knowledge_tree_nodes'").get())
    && Number((db.prepare(`
      SELECT COUNT(*) AS c FROM knowledge_tree_nodes
      WHERE userId = ? AND workspaceId IS NULL
    `).get(userId) as { c: number } | undefined)?.c ?? 0) === 0;

  try {
    // ---------------- preparing ----------------
    // 取远端 plan：拿到 sequence 高水位与各实体数量（后者用于最终校验）。
    writeState(db, { stage: "preparing", remoteUrl, lastError: null, lastErrorCode: null, lastErrorDiagnostic: null });

    // after=0：Lite 用户本地无任何同步游标，从最开始算。
    const plan = await client.plan(0);
    const profile = claimProfile(db, account);
    writeState(db, { profileId: profile.id });
    // sequence 必须落库：重试时若重新取 plan 会拿到更大的 sequence，
    // 从而漏掉两次之间产生的远端变更。
    const snapshotSequence = state.snapshotSequence > 0
      ? state.snapshotSequence
      : plan.serverSequence;
    writeState(db, { snapshotSequence });

    logSyncInfo("lite-migration.prepared", {
      pullSequence: snapshotSequence,
      state: "preparing",
    });

    // ---------------- downloading + applying ----------------
    // 分页下载并**边下边应用**：不把整个知识库堆在内存里。
    // 1000 篇笔记的正文可能有数百 MB，全量入内存会直接 OOM。
    writeState(db, { stage: "downloading" });
    phase = "downloading";

    let cursor = state.cursor;
    let downloaded = state.downloaded;
    let applied = state.applied;

    // 目录（notebook）成段、整体落库。
    //
    // Snapshot 先给全部目录再给其它实体，但目录内部的顺序只是 id 顺序：子目录可能在这一页、
    // 它的父目录却在下一页。逐页落库时父目录还不存在，链接就丢了。目录本身很小，所以把目录段
    // 攒齐再按依赖顺序一次性写入。
    //
    // 攒着的目录只在内存里：此时落库的游标只能停在目录段起点，否则被强杀后续传会直接跳过
    // 这些"已下载、未写入"的目录（DCC-005：游标不得先于数据落库）。
    let heldNotebooks: RemoteEntityPayload[] = [];
    let segmentCursor = cursor;
    let segmentDownloaded = downloaded;

    const applyPage = (notebooks: RemoteEntityPayload[], others: RemoteEntityPayload[]): void => {
      // 按依赖顺序分组应用：同一页里可能同时有 notebook 与 note。
      const byType = new Map<SyncEntityType, RemoteEntityPayload[]>();
      if (notebooks.length > 0) byType.set("notebook", notebooks);
      for (const item of others) {
        const list = byType.get(item.entityType) || [];
        list.push(item);
        byType.set(item.entityType, list);
      }

      db.transaction(() => runWithOutboxSuppressed(() => {
        runChangeFeedSuppressed(db, () => {
          for (const entityType of ENTITY_ORDER) {
            const batch = byType.get(entityType);
            if (!batch || batch.length === 0) continue;
            const comparison = reconcile(readLocalState(db, userId, entityType, batch.map((item) => item.entityId)), batch);
            for (const { local, remote } of comparison.conflicts) {
              const alreadyOpen = db.prepare(`
                SELECT 1 FROM sync_conflicts
                WHERE profileId = ? AND scopeKey = ? AND entityType = ? AND entityId = ? AND status = 'unresolved'
                LIMIT 1
              `).get(profile.id, SYNC_PERSONAL_SCOPE_KEY, entityType, remote.entityId);
              if (alreadyOpen) continue;
              recordConflict(db, { profileId: profile.id, entityType, entityId: remote.entityId,
                localPayload: local.payload ?? null, remotePayload: remote.payload ?? null, basePayload: null,
                localVersion: Number(local.payload?.version) || null, remoteVersion: Number(remote.payload?.version) || null });
            }
            const result = applyRemoteChanges(db, comparison.toApply, { userId, profileId: profile.id });
            applied += result.applied;
          }
        });
      }))();
    };

    for (;;) {
      phase = "downloading";
      const page = await client.snapshot(cursor, snapshotSequence, pageSize);
      validateBootstrapPage(page.items);

      const others: RemoteEntityPayload[] = [];
      let sawNotebook = false;
      const heldBefore = heldNotebooks.length;
      for (const item of page.items) {
        const entry: RemoteEntityPayload = {
          entityType: item.entityType,
          entityId: item.entityId,
          operation: "upsert",
          payload: item.payload,
        };
        if (item.entityType === "notebook") {
          heldNotebooks.push(entry);
          sawNotebook = true;
        } else {
          others.push(entry);
        }
      }
      if (heldBefore === 0 && sawNotebook) {
        segmentCursor = cursor;
        segmentDownloaded = downloaded;
      }
      downloaded += page.items.length;

      // 页里已经出现非目录实体，或没有后续页：目录段到此结束，可以整体落库。
      const segmentOpen = page.hasMore && others.length === 0 && heldNotebooks.length > 0;
      if (!segmentOpen && (heldNotebooks.length > 0 || others.length > 0)) {
        const missingNotebooks = await resolveMissingNoteNotebooks({
          db,
          items: [...heldNotebooks, ...others],
          scope: { scopeKey: SYNC_PERSONAL_SCOPE_KEY, workspaceId: null },
          fetchSnapshotPage: (seekCursor, limit) => client.snapshot(seekCursor, 0, limit),
        });
        if (missingNotebooks.length > 0) heldNotebooks.push(...missingNotebooks);
        phase = "applying";
        applyPage(heldNotebooks, others);
        heldNotebooks = [];
      }

      cursor = page.nextCursor;
      // 每页都落游标：中途被强杀后从这一页继续，而不是整个重下。
      // 目录段尚未落库时落在段起点（连同对应的已下载计数）。
      writeState(db, segmentOpen
        ? { stage: "applying", cursor: segmentCursor, downloaded: segmentDownloaded, applied }
        : { stage: "applying", cursor, downloaded, applied });
      if (!page.hasMore) break;
    }

    logSyncInfo("lite-migration.applied", { applyCount: applied, state: "applying" });

    // ---------------- attachments ----------------
    // 附件二进制：限并发、多轮拉取。
    // 不一次性把全部 binary 读入内存（可能是几 GB）。
    writeState(db, { stage: "attachments" });
    phase = "attachments";

    let attachmentRounds = 0;
    const maxRounds = options.maxAttachmentRounds ?? 50;
    if (blobClient) {
      // 只取当前账号的附件：别的本机账号也可能有待下载的，那要用他自己的登录去取。
      const personal = { profileId: profile.id, userId };
      for (;;) {
        if (listPersonalTransfers(db, personal, "download", 1).length === 0) break;
        if (attachmentRounds++ >= maxRounds) {
          // 达到上限不算失败：元数据已就位，图片会由后台同步继续补。
          // 让迁移卡在这里反而更糟 —— 用户看不到自己的笔记。
          logSyncWarn("lite-migration.attachments-deferred", {
            pendingCount: countAttachments(db, { remoteOnly: 1, userId }),
          });
          break;
        }
        const result = await pullAttachmentBlobs(db, blobClient, {
          batchSize: 8,
          concurrency: 2,
          profileId: profile.id,
          personal,
        });
        // 一轮什么都没下载且已没有未尝试过的待下载条目（按重试次数排在最前），说明剩下的都拿不到，停止空转。
        if (result.downloaded === 0 && listPersonalTransfers(db, personal, "download", 1)[0]?.retryCount !== 0) break;
      }
    }

    // ---------------- verifying ----------------
    // 完整性校验：数量 + 全部实体 ID。
    // 只比数量会漏掉"数量对但内容是别人的"这种极端情况，
    // 因此还要逐个核对 ID 是否真的存在于本地。
    writeState(db, { stage: "verifying" });
    phase = "verifying";

    const remoteIds = new Set<string>();
    const verification = await verifyMigration(db, userId, plan, client, snapshotSequence, remoteIds);
    writeState(db, { verification: JSON.stringify(verification) });

    if (!verification.ok) {
      // 校验失败绝不切运行时：宁可让用户继续用 Lite，
      // 也不能把他们扔进一个不完整的本地库。
      writeState(db, {
        stage: "failed",
        lastError: `完整性校验未通过：${verification.mismatched.join(",")}`,
      });
      logSyncWarn("lite-migration.verify-failed", {
        state: verification.mismatched.join(","),
      });
      return getLiteMigrationProgress(db);
    }

    // ---------------- switching ----------------
    // 建 SyncProfile 并把基线标记为 ready。
    //
    // 数据是刚从这台服务器完整下载的，本地与远端此刻定义上一致，
    // 因此不需要再跑一次全量对账 —— 那会白白重新下载一遍。
    // 直接置 ready 让增量引擎接管。
    writeState(db, { stage: "switching" });
    phase = "switching";

    const device = ensureDevice(db, { profileId: profile.id, platform: process.platform });

    // 基线：游标落在 snapshot 高水位，并置 ready 让触发器开始记录增量。
    // 下载期间服务器上的变更只在校验时看过、没有落库：游标停在快照序号，由增量引擎补拉，
    // 在这里推进到最新序号会丢掉那些修改。
    db.transaction(() => {
      switchActiveProfile(db, profile.id);
      markBootstrapReady(db, profile.id, snapshotSequence);
      // Preserve local-only data as durable intent when the migration binds it
      // to this account. Imported remote entities must never be echoed back.
      for (const entityType of ENTITY_ORDER) for (const item of readLocalState(db, userId, entityType,
        listLocalIds(db, userId, entityType).filter((id) => !remoteIds.has(entityKey(entityType, id))))) {
        const pending = db.prepare('SELECT 1 FROM sync_outbox WHERE profileId=? AND entityType=? AND entityId=? LIMIT 1').get(profile.id, entityType, item.entityId);
        // 笔记在服务器上还不存在，这是新建，不能带 baseVersion：服务端把"带 baseVersion 的不存在笔记"
        // 判为"远端笔记已删除"的版本冲突（防止旧设备复活已删除笔记），本机已有笔记就永远传不上去。
        if (!pending) enqueueMutation(db, { profileId: profile.id, deviceId: device.id, entityType, entityId: item.entityId, operation: 'upsert', baseVersion: entityType === 'note' ? null : 0, payload: item.payload });
      }
      writeState(db, { stage: "complete", profileId: profile.id, lastError: null });
    })();
    if (localTreeEmptyBeforeImport) {
      await adoptKnowledgeTreeOnCleanDownload({
        db,
        profileId: profile.id,
        deviceId: device.id,
        userId,
        scopeKey: SYNC_PERSONAL_SCOPE_KEY,
        workspaceId: null,
        client,
        pageSize,
      });
    }
    logSyncInfo("lite-migration.complete", {
      profileId: profile.id,
      deviceId: device.id,
      applyCount: applied,
    });

    return getLiteMigrationProgress(db);
  } catch (error) {
    // 先归类：约束类失败（DATA_STRUCTURE）不可重试；断网、5xx 等保持可重试。
    // 无论哪一类，本机数据、远端数据与已落库的游标都保持原样。
    const failure = describeSyncFailure(error, `lite-migration:${phase}`);
    const stage: LiteMigrationStage = failure.code === "AUTH_EXPIRED" ? "auth_required" : "failed";
    writeState(db, {
      stage,
      lastError: failure.message,
      lastErrorCode: failure.code,
      lastErrorDiagnostic: JSON.stringify(failure.diagnostic),
    });
    logSyncWarn("lite-migration.failed", diagnosticLogFields(failure.code, failure.diagnostic, failure.retryable));
    return getLiteMigrationProgress(db);
  }
}

/**
 * 完整性校验。
 *
 * 完整遍历快照并核对核心实体身份；二进制可延后补，不能将其计入完整离线声明。
 */
async function verifyMigration(
  db: Database.Database,
  userId: string,
  plan: Awaited<ReturnType<SyncRemoteClient["plan"]>>,
  client: SyncRemoteClient,
  snapshotSequence: number,
  remoteIds: Set<string>,
): Promise<LiteVerification> {
  const local = countLocal(db, userId);
  // plan 只回 notebook / note / tag 三项计数（协议第一版范围）。
  // 附件元数据没有权威计数可比，因此逐页核对其实体 ID ——
  // 编造一个 0 去比较会让校验永远"通过"，等于没校验。
  const remote: Record<string, number> = {
    notebook: plan.notebookCount ?? 0,
    note: plan.noteCount ?? 0,
    tag: plan.tagCount ?? 0,
  };

  // 逐页核对全部 ID：只比数量或只抽第一页都证明不了完整。内容已经下载过，这里只要 ID。
  const missing: string[] = [];
  const lookups = new Map(Object.entries({
    notebook: "notebooks",
    note: "notes",
    tag: "tags",
    attachment: "attachments",
  }).map(([type, table]) => [type, db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND userId = ?`)] as const));
  let cursor: string | null = null;
  let pageSize = SYNC_SNAPSHOT_REBUILD_PAGE_SIZE;
  do {
    const page: RemoteSnapshotOutline = await client.snapshot(
      cursor, snapshotSequence, pageSize, SYNC_PERSONAL_SCOPE_KEY, undefined, [],
    );
    for (const item of page.items) {
      const key = entityKey(item.entityType, item.entityId);
      remoteIds.add(key);
      const lookup = lookups.get(item.entityType);
      if (lookup && !lookup.get(item.entityId, userId)) missing.push(key);
      // 服务端支持只回 ID，每页都很小，改用最大页减少往返。
      if (!item.payload) pageSize = SYNC_SNAPSHOT_MAX_PAGE_SIZE;
    }
    cursor = page.nextCursor;
    if (!page.hasMore) break;
  } while (true);

  // 下载可能持续几分钟，其间服务器上新增、删除的实体不算下载不完整：增量引擎会从快照序号补拉。
  // 已经在服务器上删除的也要记入 remoteIds，否则会被当成"只在本机有"再传回去。
  const changed = await listChangedSince(client, snapshotSequence);
  for (const key of changed.keys()) remoteIds.add(key);
  const missingSample = missing.filter((key) => !changed.has(key)).slice(0, 20);

  const mismatched: string[] = [];
  for (const key of Object.keys(remote)) {
    const deleted = [...changed].filter(([entity, operation]) => operation === "delete" && entity.startsWith(`${key}:`)).length;
    // 本地允许**多于**远端：用户可能在迁移前就在本机建过笔记
    // （例如先装了 Full 版试用）。少于远端才是数据丢失。
    if (local[key] < remote[key] - deleted) mismatched.push(key);
  }
  if (missingSample.length > 0) mismatched.push("sample");

  return { ok: mismatched.length === 0, remote, local, mismatched, missingSample };
}

/** 收藏的 ID 前半段是账号，本机账号与服务器账号不同，只能按笔记认作同一条。 */
function entityKey(entityType: string, entityId: string): string {
  return entityType === "favorite"
    ? `favorite:${entityId.slice(entityId.lastIndexOf(":") + 1)}`
    : `${entityType}:${entityId}`;
}

/** 快照序号之后服务器上变过的实体，以及它最后一次是写入还是删除。 */
async function listChangedSince(client: SyncRemoteClient, sequence: number): Promise<Map<string, SyncOperation>> {
  const changed = new Map<string, SyncOperation>();
  let after = sequence;
  for (;;) {
    const page = await client.changes(after, SYNC_CHANGES_PAGE_SIZE);
    for (const item of page.items) changed.set(entityKey(item.entityType, item.entityId), item.operation);
    if (!page.hasMore || page.nextSequence <= after) return changed;
    after = page.nextSequence;
  }
}

/**
 * 重置迁移状态以便重试。传入 userId 时不动别的本机账号的进度。
 *
 * 只清进度，**不动任何已下载的业务数据** —— 那些数据是正确的，
 * 重跑时 upsert 会自然覆盖，重新下载一遍纯属浪费。
 */
export function resetLiteMigration(db: Database.Database, userId?: string): LiteMigrationProgress {
  if (userId && startedByOtherUser(db, readState(db), userId)) return getLiteMigrationProgress(db, userId);
  writeState(db, {
    stage: "pending",
    cursor: null,
    downloaded: 0,
    applied: 0,
    lastError: null,
    lastErrorCode: null,
    lastErrorDiagnostic: null,
    verification: null,
    snapshotSequence: 0,
  });
  return getLiteMigrationProgress(db);
}

/** 迁移是否已完成，供 Electron 决定能否切换到 Local Runtime。 */
export function isLiteMigrationComplete(db: Database.Database): boolean {
  return readState(db).stage === "complete";
}
