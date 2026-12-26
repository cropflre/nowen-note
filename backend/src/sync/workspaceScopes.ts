import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { syncReferences } from "../lib/attachmentRefs";
import { relinkAttachmentIds } from "../lib/relinkAttachmentIds";
import { diaryReferences } from "./diaryReferences";
import { orderNotebooksParentsFirst } from "./notebookApply";
import { isRootDocumentNotebookId } from "../services/knowledgeTreeRootDocuments";

import { SYNC_PERSONAL_SCOPE_KEY, SYNC_WORKSPACE_SCOPE_PREFIX } from "./constants";
import { logSyncWarn } from "./log";
import { isWorkspaceRole, type SyncScopeDescriptor } from "./scope";
import type { SyncWorkspaceScopeRow } from "./types";

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
  ).get(table));
}

export function listWorkspaceScopeStates(
  db: Database.Database,
  profileId: string,
): SyncWorkspaceScopeRow[] {
  if (!tableExists(db, "sync_workspace_scopes")) return [];
  return db.prepare(`
    SELECT profileId, scopeKey, workspaceId, workspaceName, role, canWrite,
           accessFingerprint, accessStatus, updatedAt
    FROM sync_workspace_scopes
    WHERE profileId = ?
    ORDER BY CASE WHEN scopeKey = 'personal' THEN 0 ELSE 1 END, workspaceName, scopeKey
  `).all(profileId) as SyncWorkspaceScopeRow[];
}

/**
 * 这个工作区是不是同步建出来的副本（或本机还没有它）。
 *
 * 副本归占位账号 sync-remote-* 所有。其余工作区是本机真实存在的，
 * 名称、所有者和成员权限只由本机决定，远端返回什么都不能改。
 */
function isWorkspaceReplica(db: Database.Database, workspaceId: string): boolean {
  return !db.prepare("SELECT 1 FROM workspaces WHERE id = ? AND ownerId NOT GLOB 'sync-remote-*'").get(workspaceId);
}

/**
 * 只采用能放心落到本机的条目：
 * - 作用域键与工作区必须对得上，否则能借一个作用域写到另一个里；
 * - 本机真实工作区不接受首次映射，重建快照会以远端为准清掉本机内容；旧版本已经在同步的继续同步。
 */
function acceptsDescriptor(db: Database.Database, profileId: string, descriptor: SyncScopeDescriptor): boolean {
  const { scopeKey, workspaceId } = descriptor;
  const accepted = workspaceId
    ? scopeKey === `${SYNC_WORKSPACE_SCOPE_PREFIX}${workspaceId}` && (isWorkspaceReplica(db, workspaceId)
      || Boolean(db.prepare("SELECT 1 FROM sync_workspace_scopes WHERE profileId = ? AND scopeKey = ?").get(profileId, scopeKey)))
    : scopeKey === SYNC_PERSONAL_SCOPE_KEY;
  if (!accepted) logSyncWarn("scope.descriptor-ignored", { profileId, scopeKey });
  return accepted;
}

/**
 * 用服务端最新清单刷新本地 Scope 状态。
 * 指纹变化只复位对应 Scope；从清单消失的 Workspace 进入撤权终态，
 * 本地业务数据、Outbox、Conflict 均保留。
 */
export function refreshWorkspaceScopeStates(
  db: Database.Database,
  profileId: string,
  descriptors: SyncScopeDescriptor[],
  localUserId?: string,
): SyncWorkspaceScopeRow[] {
  const incoming = new Set(descriptors.map((item) => item.scopeKey));
  const transaction = db.transaction(() => {
    for (const descriptor of descriptors) {
      if (!acceptsDescriptor(db, profileId, descriptor)) continue;
      if (descriptor.workspaceId && localUserId && isWorkspaceReplica(db, descriptor.workspaceId)) {
        const remoteOwnerId = `sync-remote-${createHash("sha256")
          .update(`${profileId}:${descriptor.workspaceId}`).digest("hex").slice(0,24)}`;
        db.prepare(`INSERT OR IGNORE INTO users (id,username,passwordHash)
          VALUES (?,?,'!sync-remote-owner!')`).run(remoteOwnerId,remoteOwnerId);
        db.prepare(`INSERT INTO workspaces (id,name,description,icon,ownerId)
          VALUES (?,?,'同步工作区','🏢',?) ON CONFLICT(id) DO UPDATE SET name=excluded.name`)
          .run(descriptor.workspaceId,descriptor.workspaceName || descriptor.workspaceId,remoteOwnerId);
        db.prepare(`INSERT INTO workspace_members (workspaceId,userId,role)
          VALUES (?,?,?) ON CONFLICT(workspaceId,userId) DO UPDATE SET role=excluded.role`)
          .run(descriptor.workspaceId,localUserId,isWorkspaceRole(descriptor.role) ? descriptor.role : "viewer");
      }
      const previous = db.prepare(`
        SELECT accessFingerprint, accessStatus
        FROM sync_workspace_scopes
        WHERE profileId = ? AND scopeKey = ?
      `).get(profileId, descriptor.scopeKey) as
        | { accessFingerprint: string; accessStatus: string }
        | undefined;
      // Personal scope already initialized by liteMigration / runBootstrap must not
      // have its cursor and lastSyncAt wiped on the first SyncEngine cycle.
      const existingPersonalBootstrapped = !previous
        && descriptor.scopeKey === SYNC_PERSONAL_SCOPE_KEY
        && Boolean(db.prepare(`
          SELECT 1
          FROM sync_profiles p
          JOIN sync_state s ON s.profileId = p.id AND s.scopeKey = ?
          WHERE p.id = ?
            AND p.bootstrapStatus = 'ready'
            AND s.lastSyncAt IS NOT NULL
            AND COALESCE(s.accessStatus, 'active') = 'active'
          LIMIT 1
        `).get(SYNC_PERSONAL_SCOPE_KEY, profileId));
      const changed = !existingPersonalBootstrapped
        && (!previous || previous.accessFingerprint !== descriptor.accessFingerprint);
      // 上一轮 Snapshot 重建失败时 previous.accessStatus 仍是 replan_required；
      // 未完成 markWorkspaceScopeActive 之前不能把它翻回 active，否则会跳过重建直接触发知识树误报冲突。
      const status = changed || previous?.accessStatus === "replan_required"
        ? "replan_required"
        : "active";
      db.prepare(`
        INSERT INTO sync_workspace_scopes (
          profileId, scopeKey, workspaceId, workspaceName, role, canWrite,
          accessFingerprint, accessStatus, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(profileId, scopeKey) DO UPDATE SET
          workspaceId = excluded.workspaceId,
          workspaceName = excluded.workspaceName,
          role = excluded.role,
          canWrite = excluded.canWrite,
          accessFingerprint = excluded.accessFingerprint,
          accessStatus = excluded.accessStatus,
          updatedAt = excluded.updatedAt
      `).run(
        profileId,
        descriptor.scopeKey,
        descriptor.workspaceId,
        descriptor.workspaceName,
        descriptor.role,
        descriptor.canWrite ? 1 : 0,
        descriptor.accessFingerprint,
        status,
      );
      if (existingPersonalBootstrapped) {
        db.prepare(`
          UPDATE sync_state
          SET accessFingerprint = ?,
              accessStatus = 'active',
              accessChangedAt = datetime('now')
          WHERE profileId = ? AND scopeKey = ?
        `).run(descriptor.accessFingerprint, profileId, descriptor.scopeKey);
      } else if (changed) {
        db.prepare(`
          INSERT INTO sync_state (
            profileId, scopeKey, lastSequence, lastSyncAt, lastError,
            accessFingerprint, accessStatus, accessChangedAt
          ) VALUES (?, ?, 0, NULL, NULL, ?, 'replan_required', datetime('now'))
          ON CONFLICT(profileId, scopeKey) DO UPDATE SET
            lastSequence = 0,
            lastSyncAt = NULL,
            lastError = NULL,
            accessFingerprint = excluded.accessFingerprint,
            accessStatus = 'replan_required',
            accessChangedAt = excluded.accessChangedAt
        `).run(profileId, descriptor.scopeKey, descriptor.accessFingerprint);
      }
    }

    const existing = db.prepare(`
      SELECT scopeKey FROM sync_workspace_scopes
      WHERE profileId = ? AND scopeKey <> ?
    `).all(profileId, SYNC_PERSONAL_SCOPE_KEY) as Array<{ scopeKey: string }>;
    for (const row of existing) {
      if (incoming.has(row.scopeKey)) continue;
      markWorkspaceScopeRevoked(db,profileId,row.scopeKey,localUserId);
    }
  });
  transaction();
  return listWorkspaceScopeStates(db, profileId);
}

export function markWorkspaceScopeRevoked(
  db: Database.Database,
  profileId: string,
  scopeKey: string,
  localUserId?: string,
): void {
  db.prepare(`
    UPDATE sync_workspace_scopes
    SET accessStatus = 'access_revoked', canWrite = 0, updatedAt = datetime('now')
    WHERE profileId = ? AND scopeKey = ?
  `).run(profileId, scopeKey);
  db.prepare(`
    INSERT INTO sync_state (
      profileId, scopeKey, lastSequence, lastSyncAt, lastError, accessStatus, accessChangedAt
    ) VALUES (?, ?, 0, NULL, 'ACCESS_REVOKED', 'access_revoked', datetime('now'))
    ON CONFLICT(profileId, scopeKey) DO UPDATE SET
      lastError = 'ACCESS_REVOKED', accessStatus = 'access_revoked',
      accessChangedAt = datetime('now')
  `).run(profileId, scopeKey);
  if (localUserId) {
    const scope = db.prepare(`SELECT workspaceId FROM sync_workspace_scopes
      WHERE profileId=? AND scopeKey=?`).get(profileId,scopeKey) as {workspaceId:string|null}|undefined;
    if (scope?.workspaceId && isWorkspaceReplica(db, scope.workspaceId)) {
      db.prepare("DELETE FROM workspace_members WHERE workspaceId=? AND userId=?")
        .run(scope.workspaceId,localUserId);
    }
  }
}

export function markWorkspaceScopeActive(
  db: Database.Database,
  profileId: string,
  scopeKey: string,
  accessFingerprint: string,
): void {
  db.prepare(`
    UPDATE sync_workspace_scopes
    SET accessStatus = 'active', accessFingerprint = ?, updatedAt = datetime('now')
    WHERE profileId = ? AND scopeKey = ?
  `).run(accessFingerprint, profileId, scopeKey);
  db.prepare(`
    UPDATE sync_state
    SET accessStatus = 'active', accessFingerprint = ?, accessChangedAt = datetime('now')
    WHERE profileId = ? AND scopeKey = ?
  `).run(accessFingerprint, profileId, scopeKey);
}

export function buildWorkspaceScopeExport(
  db: Database.Database,
  workspaceId: string,
): Record<string, unknown> {
  const rows = (table: string, sql: string, ...params: unknown[]) =>
    tableExists(db, table) ? db.prepare(sql).all(...params) : [];
  return {
    format: "nowen-workspace-recovery-v1",
    workspaceId,
    exportedAt: new Date().toISOString(),
    notebooks: rows("notebooks", "SELECT * FROM notebooks WHERE workspaceId = ?", workspaceId),
    notes: rows("notes", "SELECT * FROM notes WHERE workspaceId = ?", workspaceId),
    tags: rows("tags", "SELECT * FROM tags WHERE workspaceId = ?", workspaceId),
    noteTags: rows("note_tags", `
      SELECT nt.* FROM note_tags nt JOIN notes n ON n.id = nt.noteId
      WHERE n.workspaceId = ?
    `, workspaceId),
    favorites: rows("favorites", "SELECT * FROM favorites WHERE workspaceId = ?", workspaceId),
    attachments: rows("attachments", `
      SELECT a.* FROM attachments a JOIN notes n ON n.id = a.noteId
      WHERE n.workspaceId = ?
    `, workspaceId),
    tasks: rows("tasks", "SELECT * FROM tasks WHERE workspaceId = ?", workspaceId),
    taskReminders: rows("task_reminders", `
      SELECT r.* FROM task_reminders r JOIN tasks t ON t.id = r.taskId
      WHERE t.workspaceId = ?
    `, workspaceId),
    diaries: rows("diaries", "SELECT * FROM diaries WHERE workspaceId = ?", workspaceId),
    mindmaps: rows("mindmaps", "SELECT * FROM mindmaps WHERE workspaceId = ?", workspaceId),
  };
}

function insertDynamic(
  db: Database.Database,
  table: string,
  row: Record<string, unknown>,
  overrides: Record<string, unknown>,
): void {
  const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .map((item) => item.name)
    .filter((name) => Object.hasOwn(row, name) || Object.hasOwn(overrides, name));
  const values = columns.map((name) => Object.hasOwn(overrides, name) ? overrides[name] : row[name]);
  const quoted = columns.map((name) => `"${name.replaceAll('"', '""')}"`).join(", ");
  db.prepare(`INSERT INTO ${table} (${quoted}) VALUES (${columns.map(() => "?").join(", ")})`)
    .run(...values);
}

/**
 * 说说副本要有自己的附件记录：原记录挂在团队说说上，撤权后副本读不到，原说说删除时还会级联删掉。
 * 本机两份记录共用一个文件（删除时按路径判断是否还在用）；没下载到本机的附件保持原引用。
 */
function copyWorkspaceDiaries(db: Database.Database, workspaceId: string, userId: string): void {
  const rows = db.prepare("SELECT * FROM diaries WHERE workspaceId = ?").all(workspaceId) as Array<Record<string, unknown>>;
  const local = db.prepare("SELECT * FROM diary_attachments WHERE id = ?");
  for (const row of rows) {
    const id = randomUUID();
    const originals = diaryReferences(row as Parameters<typeof diaryReferences>[0])
      .map((ref) => local.get(ref.id) as Record<string, unknown> | undefined)
      .filter((item): item is Record<string, unknown> => Boolean(item?.path));
    const ids = new Map(originals.map((item) => [String(item.id).toLowerCase(), randomUUID()]));
    const relink = (value: unknown) => typeof value === "string" ? relinkAttachmentIds(value, ids) : value;
    insertDynamic(db, "diaries", row, {
      id, userId, workspaceId: null, createdAt: new Date().toISOString(),
      images: relink(row.images), media: relink(row.media), attachments: relink(row.attachments),
    });
    for (const item of originals) insertDynamic(db, "diary_attachments", item, {
      id: ids.get(String(item.id).toLowerCase()), diaryId: id, userId, workspaceId: null,
    });
  }
}

/**
 * 将撤权 Workspace 的本地副本复制到 Personal。原数据不删除；所有引用换新 ID，
 * 新增行由现有 Outbox 触发器作为 Personal mutation 捕获。
 */
export interface WorkspaceCopyResult {
  notebooks: number;
  notes: number;
  attachments: number;
  tasks: number;
  repairedLinks?: number;
  recoveredNotes?: number;
  alreadyCopied?: boolean;
}

export function copyWorkspaceScopeToPersonal(
  db: Database.Database,
  workspaceId: string,
  userId: string,
): WorkspaceCopyResult {
  const notebookMap = new Map<string, string>();
  const noteMap = new Map<string, string>();
  const tagMap = new Map<string, string>();
  const taskMap = new Map<string, string>();
  let repairedLinks = 0;
  let recoveredNotes = 0;
  const run = db.transaction((): WorkspaceCopyResult => {
    // This explicit local recovery is only meaningful for the active profile's revoked scope.
    // A durable transaction receipt prevents a timeout/retry from creating a second library.
    const scope = db.prepare(`SELECT s.profileId, s.accessFingerprint, p.localUserId
      FROM sync_workspace_scopes s JOIN sync_profiles p ON p.id=s.profileId
      WHERE p.enabled=1 AND s.workspaceId=? AND s.accessStatus='access_revoked'`)
      .get(workspaceId) as { profileId: string; accessFingerprint: string; localUserId: string | null } | undefined;
    if (!scope || (scope.localUserId && scope.localUserId !== userId)) {
      throw new Error("仅当前账号已撤权工作区的本地副本可以复制");
    }
    db.exec(`CREATE TABLE IF NOT EXISTS sync_workspace_copy_receipts (
      profileId TEXT NOT NULL REFERENCES sync_profiles(id) ON DELETE CASCADE,
      workspaceId TEXT NOT NULL, userId TEXT NOT NULL, accessFingerprint TEXT NOT NULL,
      resultJson TEXT NOT NULL, createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (profileId, workspaceId, userId, accessFingerprint)
    )`);
    const previous = db.prepare(`SELECT resultJson FROM sync_workspace_copy_receipts
      WHERE profileId=? AND workspaceId=? AND userId=? AND accessFingerprint=?`)
      .get(scope.profileId, workspaceId, userId, scope.accessFingerprint) as { resultJson: string } | undefined;
    if (previous) return { ...JSON.parse(previous.resultJson), alreadyCopied: true };

    const notebooks = db.prepare("SELECT * FROM notebooks WHERE workspaceId = ? ORDER BY createdAt, id")
      .all(workspaceId) as Array<Record<string, unknown>>;
    for (const row of notebooks) notebookMap.set(String(row.id), randomUUID());
    const { ordered, cycleBreakers } = orderNotebooksParentsFirst(notebooks.map((payload) => ({
      entityId: String(payload.id), payload,
    })));
    const copiedDeleted: Array<{ id: string; deletedAt: unknown }> = [];
    // Parent-first, temporarily live nodes. Restore tombstones after attaching every child and note.
    // Original rows remain intact, including corrupt/cross-scope links.
    for (const { entityId, payload: row } of ordered) {
      const parentId = row.parentId && row.parentId !== row.id && !cycleBreakers.has(entityId)
        ? notebookMap.get(String(row.parentId)) ?? null : null;
      if (row.parentId && !parentId) repairedLinks += 1;
      const id = notebookMap.get(entityId)!;
      const hiddenRoot = isRootDocumentNotebookId(String(row.id));
      if (Number(row.isDeleted) === 1 && !hiddenRoot) copiedDeleted.push({ id, deletedAt: row.deletedAt ?? null });
      insertDynamic(db, "notebooks", row, {
        id, userId, workspaceId: null, parentId, isDeleted: 0, deletedAt: null,
        name: hiddenRoot ? "工作区根文档（本地副本）" : `${String(row.name || "工作区副本")}（本地副本）`,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      });
    }

    const tags = db.prepare("SELECT * FROM tags WHERE workspaceId = ? ORDER BY createdAt")
      .all(workspaceId) as Array<Record<string, unknown>>;
    for (const row of tags) {
      const id = randomUUID();
      tagMap.set(String(row.id), id);
      insertDynamic(db, "tags", row, {
        id, userId, workspaceId: null,
        name: `${String(row.name || "标签")}（工作区副本 ${id.slice(0, 6)}）`,
        createdAt: new Date().toISOString(),
      });
    }

    const notes = db.prepare("SELECT * FROM notes WHERE workspaceId = ? ORDER BY createdAt, id")
      .all(workspaceId) as Array<Record<string, unknown>>;
    let recoveryNotebookId: string | null = null;
    for (const row of notes) {
      noteMap.set(String(row.id), randomUUID());
      if (!notebookMap.has(String(row.notebookId))) {
        recoveredNotes += 1;
        if (!recoveryNotebookId) {
          recoveryNotebookId = randomUUID();
          db.prepare("INSERT INTO notebooks (id,userId,workspaceId,name) VALUES (?,?,NULL,?)")
            .run(recoveryNotebookId, userId, "工作区恢复笔记（本地副本）");
        }
      }
    }

    // 附件的新 ID 要在写笔记之前定下来：副本正文必须指向副本附件，团队那份复制后就没权限了。
    // 没下载到本机的附件没有内容可传，不复制，链接保持原样。
    const attachments = (db.prepare(`
      SELECT a.* FROM attachments a JOIN notes n ON n.id = a.noteId
      WHERE n.workspaceId = ? AND a.path <> '' AND a.path NOT LIKE 'pending-sync:%'
    `).all(workspaceId) as Array<Record<string, unknown>>)
      .filter((row) => noteMap.has(String(row.noteId)));
    const attachmentMap = new Map(attachments.map((row) => [String(row.id).toLowerCase(), randomUUID()]));
    const relink = (value: unknown) =>
      typeof value === "string" ? relinkAttachmentIds(value, attachmentMap) : value;
    const copiedContents: Array<[string, string]> = [];

    for (const row of notes) {
      const id = noteMap.get(String(row.id))!;
      const content = relink(row.content);
      insertDynamic(db, "notes", row, {
        id, userId, notebookId: notebookMap.get(String(row.notebookId)) ?? recoveryNotebookId, workspaceId: null,
        content, contentText: relink(row.contentText),
        title: `${String(row.title || "无标题笔记")}（工作区副本）`,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      });
      copiedContents.push([id, String(content ?? "")]);
    }

    const noteTags = db.prepare(`
      SELECT nt.* FROM note_tags nt JOIN notes n ON n.id = nt.noteId
      WHERE n.workspaceId = ?
    `).all(workspaceId) as Array<Record<string, unknown>>;
    for (const row of noteTags) {
      const noteId = noteMap.get(String(row.noteId));
      const tagId = tagMap.get(String(row.tagId));
      if (noteId && tagId) insertDynamic(db, "note_tags", row, { noteId, tagId });
    }

    for (const row of attachments) {
      // workspaceId 必须清掉：个人附件才会登记上传。
      insertDynamic(db, "attachments", row, {
        id: attachmentMap.get(String(row.id).toLowerCase()), noteId: noteMap.get(String(row.noteId)),
        userId, workspaceId: null, createdAt: new Date().toISOString(),
      });
    }
    // 引用表只有 REST 保存会维护；跨笔记引用要靠它换到访问链接。
    for (const [noteId, content] of copiedContents) syncReferences(db, noteId, content);

    if (tableExists(db, "tasks")) {
      const tasks = db.prepare("SELECT * FROM tasks WHERE workspaceId = ? ORDER BY parentId IS NOT NULL, createdAt")
        .all(workspaceId) as Array<Record<string, unknown>>;
      for (const row of tasks) taskMap.set(String(row.id), randomUUID());
      const { ordered: orderedTasks, cycleBreakers: taskCycles } = orderNotebooksParentsFirst(tasks.map((payload) => ({
        entityId: String(payload.id), payload,
      })));
      for (const { entityId, payload: row } of orderedTasks) {
        insertDynamic(db, "tasks", row, {
          id: taskMap.get(entityId), userId, workspaceId: null,
          noteId: row.noteId ? noteMap.get(String(row.noteId)) ?? null : null,
          parentId: row.parentId && row.parentId !== row.id && !taskCycles.has(entityId)
            ? taskMap.get(String(row.parentId)) ?? null : null,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        });
      }
      if (tableExists(db, "task_reminders")) {
        const reminders = db.prepare(`
          SELECT r.* FROM task_reminders r JOIN tasks t ON t.id = r.taskId
          WHERE t.workspaceId = ?
        `).all(workspaceId) as Array<Record<string, unknown>>;
        for (const row of reminders) {
          const taskId = taskMap.get(String(row.taskId));
          if (taskId) insertDynamic(db, "task_reminders", row, {
            id: randomUUID(), taskId, userId, createdAt: new Date().toISOString(),
          });
        }
      }
    }

    if (tableExists(db, "diaries")) copyWorkspaceDiaries(db, workspaceId, userId);
    if (tableExists(db, "mindmaps")) {
      const rows = db.prepare("SELECT * FROM mindmaps WHERE workspaceId = ?").all(workspaceId) as Array<Record<string, unknown>>;
      for (const row of rows) insertDynamic(db, "mindmaps", row, {
        id: randomUUID(), userId, workspaceId: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        data: relink(row.data),
      });
    }
    for (const original of [...copiedDeleted].reverse()) {
      db.prepare("UPDATE notebooks SET isDeleted=1, deletedAt=? WHERE id=?").run(original.deletedAt, original.id);
    }
    const result: WorkspaceCopyResult = {
      notebooks: notebookMap.size + (recoveryNotebookId ? 1 : 0),
      notes: noteMap.size,
      attachments: attachments.length,
      tasks: taskMap.size,
      ...(repairedLinks ? { repairedLinks } : {}),
      ...(recoveredNotes ? { recoveredNotes } : {}),
    };
    db.prepare(`INSERT INTO sync_workspace_copy_receipts
      (profileId, workspaceId, userId, accessFingerprint, resultJson) VALUES (?,?,?,?,?)`)
      .run(scope.profileId, workspaceId, userId, scope.accessFingerprint, JSON.stringify(result));
    return result;
  });
  return run();
}
