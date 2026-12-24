import { Capacitor } from "@capacitor/core";
import { NATIVE_ENCRYPTED_NOTE_GUARDS } from "./encryptedNotes/nativeStorageGuards";
import { NATIVE_TASK_REPEAT_COLUMNS } from "./nativeTaskFields";
import { NATIVE_TASK_DELETION_STATEMENTS } from "./nativeTaskRecurrenceDeletion";
import { NativeDatabaseUpgradeRequiredError, setNativeDatabaseOpenFailure } from "./nativeRuntimeState";
import {
  CapacitorSQLite,
  SQLiteConnection,
  type SQLiteDBConnection,
} from "@capacitor-community/sqlite";

export { getNativeDatabaseOpenFailure, NativeDatabaseUpgradeRequiredError } from "./nativeRuntimeState";

export interface NativeDatabase {
  // Outer calls are serialized behind active transactions. A transaction body
  // must use its tx view; awaiting the outer queue inside it would deadlock.
  run(
    sql: string,
    values?: unknown[],
  ): Promise<{ changes: number; lastId?: number }>;
  query<T>(sql: string, values?: unknown[]): Promise<T[]>;
  transaction<T>(work: (tx: NativeDatabase) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** 只有事务里的 tx 提供；请用 nativeDeferredWrites 的 deferRun。 */
  defer?(sql: string, values?: unknown[]): Promise<void>;
}

/** 一批最多这么多条、这么多字，避免一条消息里塞进整库正文。 */
const BATCH_STATEMENTS = 500;
const BATCH_CHARS = 1_000_000;

interface CachedDatabase {
  openPromise: Promise<NativeDatabaseImpl>;
  closePromise?: Promise<void>;
}

interface NativeDatabaseGlobalState {
  connection: SQLiteConnection;
  databases: Map<string, CachedDatabase>;
  lifecycleQueue: Promise<void>;
  /** 本次页面加载是否已经回滚过上一个页面残留的事务。 */
  leftoversRolledBack?: boolean;
}

type NativeDatabaseGlobal = typeof globalThis & {
  __nowenNoteNativeDatabaseState?: NativeDatabaseGlobalState;
};

const SCHEMA_VERSION = 13;
const DATABASE_PREFIX = "nowen_local_";

const ENTITY_TYPE_CHECK = `
  'notebook', 'note', 'tag', 'note_tag', 'favorite', 'attachment',
  'task', 'task_reminder', 'diary', 'mindmap', 'knowledge_tree_node', 'attachment_organization'
`;

const SCOPE_CHECK = `
  (scopeKey = 'personal' AND workspaceId IS NULL)
  OR (
    workspaceId IS NOT NULL
    AND workspaceId <> ''
    AND scopeKey = 'workspace:' || workspaceId
  )
`;

const MOBILE_MODULE_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    isCompleted INTEGER NOT NULL DEFAULT 0 CHECK (isCompleted IN (0, 1)),
    completedAt TEXT,
    archivedAt TEXT,
    priority INTEGER NOT NULL DEFAULT 2,
    dueDate TEXT,
    dueAt TEXT,
    startDate TEXT,
    noteId TEXT,
    parentId TEXT,
    sortOrder INTEGER NOT NULL DEFAULT 0,
    projectId TEXT,
    status TEXT NOT NULL DEFAULT 'todo',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_tasks_scope_updated
    ON tasks(scopeKey, isCompleted, updatedAt)`,
  `CREATE TABLE IF NOT EXISTS task_reminders (
    id TEXT PRIMARY KEY,
    taskId TEXT NOT NULL,
    userId TEXT NOT NULL,
    offsetMinutes INTEGER NOT NULL DEFAULT 30,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    lastNotifiedAt TEXT,
    snoozedUntil TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY (taskId) REFERENCES tasks(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_task_reminders_task
    ON task_reminders(taskId, enabled)`,
  `CREATE TABLE IF NOT EXISTS diaries (
    id TEXT PRIMARY KEY,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    contentText TEXT NOT NULL DEFAULT '',
    mood TEXT NOT NULL DEFAULT '',
    images TEXT NOT NULL DEFAULT '[]',
    media TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_diaries_scope_created
    ON diaries(scopeKey, createdAt DESC)`,
  `CREATE TABLE IF NOT EXISTS mindmaps (
    id TEXT PRIMARY KEY,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    title TEXT NOT NULL,
    data TEXT NOT NULL,
    starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
    folderId TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_mindmaps_scope_updated
    ON mindmaps(scopeKey, updatedAt DESC)`,
  `CREATE TABLE IF NOT EXISTS mindmap_folders (
    id TEXT PRIMARY KEY,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    parentId TEXT,
    name TEXT NOT NULL,
    sortOrder INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_mindmap_folders_scope_parent
    ON mindmap_folders(scopeKey, parentId, sortOrder)`,
] as const;

const ASSET_SYNC_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS native_asset_metadata (
    id TEXT PRIMARY KEY,userId TEXT NOT NULL,version INTEGER NOT NULL,payload TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mobile_local_attachment_folders (
    id TEXT PRIMARY KEY,userId TEXT NOT NULL,name TEXT NOT NULL,parentId TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL
  )`,
] as const;

// Structural metadata only. This table is never evidence of ACL/password access
// and is deliberately outside the locally writable Outbox entity registry.
const KNOWLEDGE_TREE_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS native_knowledge_tree_nodes (
    scopeKey TEXT NOT NULL,
    workspaceId TEXT,
    id TEXT NOT NULL,
    userId TEXT NOT NULL,
    parentId TEXT,
    nodeType TEXT NOT NULL,
    resourceType TEXT NOT NULL CHECK (resourceType IN ('notebook','note','mindmap','file')),
    resourceId TEXT NOT NULL,
    sortOrder INTEGER NOT NULL,
    isDeleted INTEGER NOT NULL CHECK (isDeleted IN (0,1)),
    deletedAt TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    PRIMARY KEY (scopeKey, id),
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_tree_parent
    ON native_knowledge_tree_nodes(scopeKey,parentId,sortOrder)`,
] as const;

const SCHEMA_V1_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS notebooks (
    id TEXT NOT NULL,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    parentId TEXT,
    name TEXT NOT NULL,
    description TEXT,
    icon TEXT NOT NULL DEFAULT '📒',
    color TEXT,
    sortOrder INTEGER NOT NULL DEFAULT 0,
    isExpanded INTEGER NOT NULL DEFAULT 1 CHECK (isExpanded IN (0, 1)),
    isDeleted INTEGER NOT NULL DEFAULT 0 CHECK (isDeleted IN (0, 1)),
    deletedAt TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    PRIMARY KEY (scopeKey, id),
    FOREIGN KEY (scopeKey, parentId)
      REFERENCES notebooks(scopeKey, id) ON DELETE CASCADE,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_notebooks_scope_parent
    ON notebooks(scopeKey, parentId, isDeleted, sortOrder)`,
  `CREATE INDEX IF NOT EXISTS idx_native_notebooks_workspace
    ON notebooks(workspaceId, updatedAt)`,

  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT NOT NULL,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    notebookId TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '无标题笔记',
    content TEXT NOT NULL DEFAULT '{}',
    contentText TEXT NOT NULL DEFAULT '',
    contentFormat TEXT NOT NULL DEFAULT 'tiptap-json',
    noteType TEXT NOT NULL DEFAULT 'normal',
    colorMark TEXT,
    isPinned INTEGER NOT NULL DEFAULT 0 CHECK (isPinned IN (0, 1)),
    isFavorite INTEGER NOT NULL DEFAULT 0 CHECK (isFavorite IN (0, 1)),
    isLocked INTEGER NOT NULL DEFAULT 0 CHECK (isLocked IN (0, 1)),
    isArchived INTEGER NOT NULL DEFAULT 0 CHECK (isArchived IN (0, 1)),
    isTrashed INTEGER NOT NULL DEFAULT 0 CHECK (isTrashed IN (0, 1)),
    trashedAt TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    sortOrder INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    PRIMARY KEY (scopeKey, id),
    FOREIGN KEY (scopeKey, notebookId)
      REFERENCES notebooks(scopeKey, id) ON DELETE CASCADE,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_notes_scope_notebook
    ON notes(scopeKey, notebookId, isTrashed, isArchived, updatedAt)`,
  `CREATE INDEX IF NOT EXISTS idx_native_notes_scope_updated
    ON notes(scopeKey, updatedAt)`,
  `CREATE INDEX IF NOT EXISTS idx_native_notes_workspace
    ON notes(workspaceId, updatedAt)`,
  `CREATE INDEX IF NOT EXISTS idx_native_notes_color_mark
    ON notes(scopeKey, colorMark)`,

  `CREATE TABLE IF NOT EXISTS tags (
    id TEXT NOT NULL,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#58a6ff',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    PRIMARY KEY (scopeKey, id),
    UNIQUE (scopeKey, name),
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_tags_workspace
    ON tags(workspaceId, name)`,

  `CREATE TABLE IF NOT EXISTS note_tags (
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    noteId TEXT NOT NULL,
    tagId TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    PRIMARY KEY (scopeKey, noteId, tagId),
    FOREIGN KEY (scopeKey, noteId)
      REFERENCES notes(scopeKey, id) ON DELETE CASCADE,
    FOREIGN KEY (scopeKey, tagId)
      REFERENCES tags(scopeKey, id) ON DELETE CASCADE,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_note_tags_tag
    ON note_tags(scopeKey, tagId, noteId)`,

  `CREATE TABLE IF NOT EXISTS favorites (
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    noteId TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    PRIMARY KEY (scopeKey, userId, noteId),
    FOREIGN KEY (scopeKey, noteId)
      REFERENCES notes(scopeKey, id) ON DELETE CASCADE,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_favorites_scope_created
    ON favorites(scopeKey, createdAt)`,

  `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT NOT NULL,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    noteId TEXT NOT NULL,
    userId TEXT NOT NULL,
    filename TEXT NOT NULL,
    mimeType TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    localPath TEXT,
    folderId TEXT,
    assetTrashedAt TEXT,
    hash TEXT,
    available INTEGER NOT NULL DEFAULT 0 CHECK (available IN (0, 1)),
    transferStatus TEXT NOT NULL DEFAULT 'remote' CHECK (
      transferStatus IN (
        'local', 'pending_upload', 'uploading', 'uploaded',
        'remote', 'pending_download', 'downloading', 'ready', 'failed'
      )
    ),
    transferError TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    PRIMARY KEY (scopeKey, id),
    FOREIGN KEY (scopeKey, noteId)
      REFERENCES notes(scopeKey, id) ON DELETE CASCADE,
    CHECK (${SCOPE_CHECK}),
    CHECK (available = 0 OR localPath IS NOT NULL)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_attachments_scope_note
    ON attachments(scopeKey, noteId, createdAt)`,
  `CREATE INDEX IF NOT EXISTS idx_native_attachments_transfer
    ON attachments(transferStatus, updatedAt)`,
  `CREATE INDEX IF NOT EXISTS idx_native_attachments_hash
    ON attachments(hash) WHERE hash IS NOT NULL`,

  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    isCompleted INTEGER NOT NULL DEFAULT 0 CHECK (isCompleted IN (0, 1)),
    completedAt TEXT,
    archivedAt TEXT,
    priority INTEGER NOT NULL DEFAULT 2,
    dueDate TEXT,
    dueAt TEXT,
    startDate TEXT,
    noteId TEXT,
    parentId TEXT,
    sortOrder INTEGER NOT NULL DEFAULT 0,
    projectId TEXT,
    status TEXT NOT NULL DEFAULT 'todo',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_tasks_scope_updated
    ON tasks(scopeKey, isCompleted, updatedAt)`,

  `CREATE TABLE IF NOT EXISTS task_reminders (
    id TEXT PRIMARY KEY,
    taskId TEXT NOT NULL,
    userId TEXT NOT NULL,
    offsetMinutes INTEGER NOT NULL DEFAULT 30,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    lastNotifiedAt TEXT,
    snoozedUntil TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY (taskId) REFERENCES tasks(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_task_reminders_task
    ON task_reminders(taskId, enabled)`,

  `CREATE TABLE IF NOT EXISTS diaries (
    id TEXT PRIMARY KEY,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    contentText TEXT NOT NULL DEFAULT '',
    mood TEXT NOT NULL DEFAULT '',
    images TEXT NOT NULL DEFAULT '[]',
    media TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_diaries_scope_created
    ON diaries(scopeKey, createdAt DESC)`,

  `CREATE TABLE IF NOT EXISTS mindmaps (
    id TEXT PRIMARY KEY,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    title TEXT NOT NULL,
    data TEXT NOT NULL,
    starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
    folderId TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_mindmaps_scope_updated
    ON mindmaps(scopeKey, updatedAt DESC)`,

  `CREATE TABLE IF NOT EXISTS mindmap_folders (
    id TEXT PRIMARY KEY,
    scopeKey TEXT NOT NULL DEFAULT 'personal',
    workspaceId TEXT,
    userId TEXT NOT NULL,
    parentId TEXT,
    name TEXT NOT NULL,
    sortOrder INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    CHECK (${SCOPE_CHECK})
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_mindmap_folders_scope_parent
    ON mindmap_folders(scopeKey, parentId, sortOrder)`,

  `CREATE TABLE IF NOT EXISTS sync_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    serverUrl TEXT NOT NULL,
    remoteUserId TEXT,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    authStatus TEXT NOT NULL DEFAULT 'ready' CHECK (
      authStatus IN ('ready', 'auth_required')
    ),
    bootstrapStatus TEXT NOT NULL DEFAULT 'pending' CHECK (
      bootstrapStatus IN (
        'pending', 'preparing', 'pulling', 'reconciling',
        'pushing', 'verifying', 'ready', 'failed'
      )
    ),
    bootstrapCursor TEXT,
    bootstrapSequence INTEGER,
    bootstrapError TEXT,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_native_sync_profiles_server_user
    ON sync_profiles(serverUrl, remoteUserId)
    WHERE remoteUserId IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_native_sync_profiles_single_active
    ON sync_profiles(enabled) WHERE enabled = 1`,

  `CREATE TABLE IF NOT EXISTS sync_devices (
    profileId TEXT NOT NULL,
    deviceId TEXT NOT NULL,
    deviceName TEXT,
    platform TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    lastSeenAt TEXT,
    PRIMARY KEY (profileId, deviceId),
    FOREIGN KEY (profileId) REFERENCES sync_profiles(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_sync_devices_device
    ON sync_devices(deviceId)`,

  `CREATE TABLE IF NOT EXISTS sync_state (
    profileId TEXT NOT NULL,
    scopeKey TEXT NOT NULL,
    lastSequence INTEGER NOT NULL DEFAULT 0,
    lastSyncAt TEXT,
    lastError TEXT,
    accessFingerprint TEXT,
    accessStatus TEXT NOT NULL DEFAULT 'active' CHECK (
      accessStatus IN ('active', 'replan_required', 'access_revoked')
    ),
    accessChangedAt TEXT,
    PRIMARY KEY (profileId, scopeKey),
    FOREIGN KEY (profileId) REFERENCES sync_profiles(id) ON DELETE CASCADE,
    CHECK (scopeKey = 'personal' OR (
      scopeKey LIKE 'workspace:%' AND length(scopeKey) > 10
    ))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_sync_state_access
    ON sync_state(profileId, accessStatus)`,

  `CREATE TABLE IF NOT EXISTS sync_outbox (
    id TEXT PRIMARY KEY,
    mutationId TEXT NOT NULL UNIQUE,
    profileId TEXT NOT NULL,
    deviceId TEXT NOT NULL,
    scopeKey TEXT NOT NULL,
    entityType TEXT NOT NULL CHECK (entityType IN (${ENTITY_TYPE_CHECK})),
    entityId TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
    baseVersion INTEGER,
    payload TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
      status IN ('pending', 'inflight', 'failed')
    ),
    retryCount INTEGER NOT NULL DEFAULT 0,
    lastAttemptAt TEXT,
    lastError TEXT,
    createdAt TEXT NOT NULL,
    FOREIGN KEY (profileId, deviceId)
      REFERENCES sync_devices(profileId, deviceId) ON DELETE CASCADE,
    CHECK (scopeKey = 'personal' OR (
      scopeKey LIKE 'workspace:%' AND length(scopeKey) > 10
    ))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_sync_outbox_pending
    ON sync_outbox(profileId, scopeKey, status, createdAt)`,
  `CREATE INDEX IF NOT EXISTS idx_native_sync_outbox_entity
    ON sync_outbox(profileId, scopeKey, entityType, entityId, status)`,

  `CREATE TABLE IF NOT EXISTS sync_conflicts (
    id TEXT PRIMARY KEY,
    profileId TEXT NOT NULL,
    scopeKey TEXT NOT NULL,
    entityType TEXT NOT NULL CHECK (entityType IN (${ENTITY_TYPE_CHECK})),
    entityId TEXT NOT NULL,
    localVersion INTEGER,
    remoteVersion INTEGER,
    basePayload TEXT,
    localPayload TEXT,
    remotePayload TEXT,
    status TEXT NOT NULL DEFAULT 'unresolved' CHECK (
      status IN ('unresolved', 'resolved')
    ),
    createdAt TEXT NOT NULL,
    resolvedAt TEXT,
    FOREIGN KEY (profileId) REFERENCES sync_profiles(id) ON DELETE CASCADE,
    CHECK (scopeKey = 'personal' OR (
      scopeKey LIKE 'workspace:%' AND length(scopeKey) > 10
    ))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_native_sync_conflicts_unresolved
    ON sync_conflicts(profileId, scopeKey, status, createdAt)`,
  `CREATE INDEX IF NOT EXISTS idx_native_sync_conflicts_entity
    ON sync_conflicts(profileId, scopeKey, entityType, entityId)`,

  `CREATE TABLE IF NOT EXISTS sync_workspace_scopes (
    profileId TEXT NOT NULL,
    scopeKey TEXT NOT NULL,
    workspaceId TEXT NOT NULL,
    workspaceName TEXT NOT NULL,
    role TEXT NOT NULL CHECK (
      role IN ('owner', 'admin', 'editor', 'commenter', 'viewer')
    ),
    canWrite INTEGER NOT NULL DEFAULT 0 CHECK (canWrite IN (0, 1)),
    accessFingerprint TEXT NOT NULL,
    accessStatus TEXT NOT NULL DEFAULT 'active' CHECK (
      accessStatus IN ('active', 'replan_required', 'access_revoked')
    ),
    updatedAt TEXT NOT NULL,
    PRIMARY KEY (profileId, scopeKey),
    FOREIGN KEY (profileId) REFERENCES sync_profiles(id) ON DELETE CASCADE,
    CHECK (workspaceId <> '' AND scopeKey = 'workspace:' || workspaceId)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_native_workspace_scopes_workspace
    ON sync_workspace_scopes(profileId, workspaceId)`,
  `CREATE INDEX IF NOT EXISTS idx_native_workspace_scopes_access
    ON sync_workspace_scopes(profileId, accessStatus)`,

  `CREATE TABLE IF NOT EXISTS native_runtime_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  )`,
] as const;

const SYNC_OUTBOX_V2_STATEMENTS = [
  "DROP TABLE IF EXISTS sync_outbox_v2",
  `CREATE TABLE sync_outbox_v2 (
    id TEXT PRIMARY KEY,
    mutationId TEXT NOT NULL UNIQUE,
    profileId TEXT NOT NULL,
    deviceId TEXT NOT NULL,
    scopeKey TEXT NOT NULL,
    entityType TEXT NOT NULL CHECK (entityType IN (${ENTITY_TYPE_CHECK})),
    entityId TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
    baseVersion INTEGER,
    payload TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
      status IN ('pending', 'inflight', 'failed')
    ),
    retryCount INTEGER NOT NULL DEFAULT 0,
    lastAttemptAt TEXT,
    lastError TEXT,
    createdAt TEXT NOT NULL,
    FOREIGN KEY (profileId, deviceId)
      REFERENCES sync_devices(profileId, deviceId) ON DELETE CASCADE,
    CHECK (scopeKey = 'personal' OR (
      scopeKey LIKE 'workspace:%' AND length(scopeKey) > 10
    ))
  )`,
  `INSERT INTO sync_outbox_v2 (
    id,mutationId,profileId,deviceId,scopeKey,entityType,entityId,operation,
    baseVersion,payload,status,retryCount,lastAttemptAt,lastError,createdAt
  ) SELECT
    id,mutationId,profileId,deviceId,scopeKey,entityType,entityId,operation,
    baseVersion,payload,status,retryCount,lastAttemptAt,lastError,createdAt
  FROM sync_outbox ORDER BY rowid`,
  "DROP TABLE sync_outbox",
  "ALTER TABLE sync_outbox_v2 RENAME TO sync_outbox",
  `CREATE INDEX idx_native_sync_outbox_pending
    ON sync_outbox(profileId, scopeKey, status, createdAt)`,
  `CREATE INDEX idx_native_sync_outbox_entity
    ON sync_outbox(profileId, scopeKey, entityType, entityId, status)`,
] as const;

const SYNC_CONFLICTS_V2_STATEMENTS = [
  "DROP TABLE IF EXISTS sync_conflicts_v2",
  `CREATE TABLE sync_conflicts_v2 (
    id TEXT PRIMARY KEY,
    profileId TEXT NOT NULL,
    scopeKey TEXT NOT NULL,
    entityType TEXT NOT NULL CHECK (entityType IN (${ENTITY_TYPE_CHECK})),
    entityId TEXT NOT NULL,
    localVersion INTEGER,
    remoteVersion INTEGER,
    basePayload TEXT,
    localPayload TEXT,
    remotePayload TEXT,
    status TEXT NOT NULL DEFAULT 'unresolved' CHECK (
      status IN ('unresolved', 'resolved')
    ),
    createdAt TEXT NOT NULL,
    resolvedAt TEXT,
    FOREIGN KEY (profileId) REFERENCES sync_profiles(id) ON DELETE CASCADE,
    CHECK (scopeKey = 'personal' OR (
      scopeKey LIKE 'workspace:%' AND length(scopeKey) > 10
    ))
  )`,
  `INSERT INTO sync_conflicts_v2 (
    id,profileId,scopeKey,entityType,entityId,localVersion,remoteVersion,
    basePayload,localPayload,remotePayload,status,createdAt,resolvedAt
  ) SELECT
    id,profileId,scopeKey,entityType,entityId,localVersion,remoteVersion,
    basePayload,localPayload,remotePayload,status,createdAt,resolvedAt
  FROM sync_conflicts ORDER BY rowid`,
  "DROP TABLE sync_conflicts",
  "ALTER TABLE sync_conflicts_v2 RENAME TO sync_conflicts",
  `CREATE INDEX idx_native_sync_conflicts_unresolved
    ON sync_conflicts(profileId, scopeKey, status, createdAt)`,
  `CREATE INDEX idx_native_sync_conflicts_entity
    ON sync_conflicts(profileId, scopeKey, entityType, entityId)`,
] as const;

async function executeSchemaStatements(
  raw: SQLiteDBConnection,
  statements: readonly string[],
): Promise<void> {
  for (const statement of statements) await raw.execute(statement, false);
}

async function upgradeSignedTreeOrdering(raw: SQLiteDBConnection): Promise<void> {
  const rows = await raw.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='native_knowledge_tree_nodes'");
  if (!String(rows.values?.[0]?.sql || "").includes("CHECK (sortOrder >= 0)")) return;
  await raw.execute(KNOWLEDGE_TREE_SCHEMA_STATEMENTS[0].replace(
    "IF NOT EXISTS native_knowledge_tree_nodes", "native_knowledge_tree_nodes_v12",
  ), false);
  await raw.execute("INSERT INTO native_knowledge_tree_nodes_v12 SELECT * FROM native_knowledge_tree_nodes", false);
  await raw.execute("DROP TABLE native_knowledge_tree_nodes", false);
  await raw.execute("ALTER TABLE native_knowledge_tree_nodes_v12 RENAME TO native_knowledge_tree_nodes", false);
  await raw.execute(KNOWLEDGE_TREE_SCHEMA_STATEMENTS[1], false);
}

async function upgradeSchemaV1ToV2(raw: SQLiteDBConnection): Promise<void> {
  await executeSchemaStatements(raw, MOBILE_MODULE_SCHEMA_STATEMENTS);

  const rows = await raw.query(
    "SELECT name,sql FROM sqlite_master WHERE type='table' AND name IN ('sync_outbox','sync_conflicts')",
  );
  const schemas = new Map(
    (rows.values || []).map((row) => [String(row.name), String(row.sql || "")]),
  );
  if (!schemas.get("sync_outbox")?.includes("'task'")) {
    await executeSchemaStatements(raw, SYNC_OUTBOX_V2_STATEMENTS);
  }
  if (!schemas.get("sync_conflicts")?.includes("'task'")) {
    await executeSchemaStatements(raw, SYNC_CONFLICTS_V2_STATEMENTS);
  }
}

async function upgradeSchemaV2ToV3(raw: SQLiteDBConnection): Promise<void> {
  const rows = await raw.query("PRAGMA table_info(notes)");
  const columns = new Set((rows.values || []).map((row) => String(row.name || "")));
  if (!columns.has("colorMark")) await raw.execute("ALTER TABLE notes ADD COLUMN colorMark TEXT", false);
  await raw.execute("CREATE INDEX IF NOT EXISTS idx_native_notes_color_mark ON notes(scopeKey, colorMark)", false);
}

/**
 * 说说文件附件（Issue #928）。纯增量列且带默认值，所以不提升 user_version：
 * 每次打开幂等补列，回退到旧版 App 时数据库仍能打开，旧版写入也不会碰这一列。
 */
async function ensureDiaryAttachmentsColumn(raw: SQLiteDBConnection): Promise<void> {
  const rows = await raw.query("PRAGMA table_info(diaries)");
  const columns = new Set((rows.values || []).map((row) => String(row.name || "")));
  if (columns.size > 0 && !columns.has("attachments")) {
    await raw.execute("ALTER TABLE diaries ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'", false);
  }
}

/**
 * 笔记业务类型（Excel / 轻量表格 / Word / PPT / 日记）。纯增量列且带安全默认值，
 * 保持 user_version 不变，避免热更新回退时触发旧版库保护页（DCC-013）。
 */
async function ensureNoteTypeColumn(raw: SQLiteDBConnection): Promise<void> {
  const rows = await raw.query("PRAGMA table_info(notes)");
  const columns = new Set((rows.values || []).map((row) => String(row.name || "")));
  if (columns.size > 0 && !columns.has("noteType")) {
    await raw.execute("ALTER TABLE notes ADD COLUMN noteType TEXT NOT NULL DEFAULT 'normal'", false);
  }
}

async function upgradeTaskRecurrence(raw: SQLiteDBConnection): Promise<void> {
  const rows = await raw.query("PRAGMA table_info(tasks)");
  const columns = new Set((rows.values || []).map(row => String(row.name)));
  for (const [field, type] of Object.entries(NATIVE_TASK_REPEAT_COLUMNS)) {
    if (!columns.has(field)) await raw.execute(`ALTER TABLE tasks ADD COLUMN ${field} ${type}`, false);
  }
}

function getGlobalState(): NativeDatabaseGlobalState {
  const root = globalThis as NativeDatabaseGlobal;
  if (!root.__nowenNoteNativeDatabaseState) {
    root.__nowenNoteNativeDatabaseState = {
      connection: new SQLiteConnection(CapacitorSQLite),
      databases: new Map(),
      lifecycleQueue: Promise.resolve(),
    };
  } else if (!root.__nowenNoteNativeDatabaseState.lifecycleQueue) {
    // HMR 可能保留旧版全局对象；清掉旧适配器缓存后复用插件连接字典。
    root.__nowenNoteNativeDatabaseState.databases.clear();
    root.__nowenNoteNativeDatabaseState.lifecycleQueue = Promise.resolve();
  }
  return root.__nowenNoteNativeDatabaseState;
}

function runConnectionLifecycle<T>(
  state: NativeDatabaseGlobalState,
  work: () => Promise<T>,
): Promise<T> {
  const scheduled = state.lifecycleQueue.then(work, work);
  state.lifecycleQueue = scheduled.then(
    () => undefined,
    () => undefined,
  );
  return scheduled;
}

async function hashAccountId(accountId: string): Promise<string> {
  const normalizedAccountId = accountId.trim();
  if (!normalizedAccountId) {
    throw new Error("无法打开原生数据库：accountId 不能为空");
  }

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("无法打开原生数据库：当前原生运行时不支持 SHA-256");
  }

  const digest = await subtle.digest(
    "SHA-256",
    new TextEncoder().encode(normalizedAccountId),
  );
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

class NativeDatabaseImpl implements NativeDatabase {
  private queue: Promise<void> = Promise.resolve();
  private closing = false;
  private closed = false;
  private closePromise?: Promise<void>;

  constructor(
    private readonly dbName: string,
    private readonly raw: SQLiteDBConnection,
    private readonly state: NativeDatabaseGlobalState,
    private readonly cacheEntry: CachedDatabase,
  ) {}

  async initialize(accountHash: string): Promise<void> {
    await this.enqueue(async () => {
      await this.raw.execute("PRAGMA foreign_keys = ON", false);
      await this.withImmediateTransaction(async () => {
        const versionRows = await this.raw.query("PRAGMA user_version");
        const version = Number(versionRows.values?.[0]?.user_version ?? 0);

        if (!Number.isInteger(version) || version < 0) {
          throw new Error(`原生数据库版本无效：${String(version)}`);
        }
        if (version > SCHEMA_VERSION) {
          throw new NativeDatabaseUpgradeRequiredError(version, SCHEMA_VERSION);
        }

        if (version === 0) {
          for (const statement of SCHEMA_V1_STATEMENTS) {
            await this.raw.execute(statement, false);
          }
          await executeSchemaStatements(this.raw, KNOWLEDGE_TREE_SCHEMA_STATEMENTS);
          await executeSchemaStatements(this.raw, ASSET_SYNC_SCHEMA_STATEMENTS);
          await upgradeTaskRecurrence(this.raw);
          await executeSchemaStatements(this.raw, NATIVE_TASK_DELETION_STATEMENTS);
          for (const statement of NATIVE_ENCRYPTED_NOTE_GUARDS) await this.raw.execute(statement, false);
          await ensureDiaryAttachmentsColumn(this.raw);
          await ensureNoteTypeColumn(this.raw);
          await this.raw.run(
            `INSERT INTO native_runtime_meta (key, value, updatedAt)
             VALUES ('accountHash', ?, datetime('now'))`,
            [accountHash],
            false,
          );
          // 只有所有 schema 和账户绑定元数据都成功后才推进版本号。
          await this.raw.execute(`PRAGMA user_version = ${SCHEMA_VERSION}`, false);
          return;
        }

        const binding = await this.raw.query(
          "SELECT value FROM native_runtime_meta WHERE key = 'accountHash'",
        );
        const boundHash = binding.values?.[0]?.value;
        if (typeof boundHash === "string" && boundHash !== accountHash) {
          throw new Error("原生数据库账户绑定不一致，已拒绝打开");
        }
        if (boundHash == null) {
          await this.raw.run(
            `INSERT INTO native_runtime_meta (key, value, updatedAt)
             VALUES ('accountHash', ?, datetime('now'))`,
            [accountHash],
            false,
          );
        }

        if (version === 1) {
          await upgradeSchemaV1ToV2(this.raw);
          await upgradeSchemaV2ToV3(this.raw);
        } else if (version === 2) {
          await upgradeSchemaV2ToV3(this.raw);
        }
        if (version < 13) {
          for (const statement of NATIVE_ENCRYPTED_NOTE_GUARDS) await this.raw.execute(statement, false);
        }
        if (version < 6) {
          await executeSchemaStatements(this.raw, KNOWLEDGE_TREE_SCHEMA_STATEMENTS);
        }
        if (version < 9) {
          const columns = await this.raw.query("PRAGMA table_info(tasks)");
          if (!columns.values?.some((column: { name: string }) => column.name === "archivedAt")) {
            await this.raw.execute("ALTER TABLE tasks ADD COLUMN archivedAt TEXT", false);
          }
        }
        if (version < 11) {
          // Preserve mutation IDs, payloads, retries and conflict history while
          // widening the entity CHECK. Both rebuilds share the migration TX.
          await executeSchemaStatements(this.raw, SYNC_OUTBOX_V2_STATEMENTS);
          await executeSchemaStatements(this.raw, SYNC_CONFLICTS_V2_STATEMENTS);
        }
        if (version < 9) {
          await upgradeTaskRecurrence(this.raw);
        }
        if (version < 10) await executeSchemaStatements(this.raw, NATIVE_TASK_DELETION_STATEMENTS);
        if (version < 11) {
          await executeSchemaStatements(this.raw, ASSET_SYNC_SCHEMA_STATEMENTS);
          const columns = await this.raw.query("PRAGMA table_info(attachments)");
          for (const column of ["folderId", "assetTrashedAt"]) if (!columns.values?.some((row: {name:string})=>row.name===column)) {
            await this.raw.execute(`ALTER TABLE attachments ADD COLUMN ${column} TEXT`,false);
          }
        }
        if (version < 12) await upgradeSignedTreeOrdering(this.raw);
        await ensureDiaryAttachmentsColumn(this.raw);
        await ensureNoteTypeColumn(this.raw);
        await this.raw.execute(`PRAGMA user_version = ${SCHEMA_VERSION}`, false);
      });
    });
  }

  run(
    sql: string,
    values: unknown[] = [],
  ): Promise<{ changes: number; lastId?: number }> {
    this.assertAcceptingWork();
    return this.enqueue(() => this.runDirect(sql, values));
  }

  query<T>(sql: string, values: unknown[] = []): Promise<T[]> {
    this.assertAcceptingWork();
    return this.enqueue(() => this.queryDirect<T>(sql, values));
  }

  transaction<T>(work: (tx: NativeDatabase) => Promise<T>): Promise<T> {
    this.assertAcceptingWork();
    return this.enqueue(async () => {
      const transactionView = this.createTransactionView();
      try {
        return await this.withImmediateTransaction(async () => {
          try {
            const result = await work(transactionView.database);
            await transactionView.flush();
            return result;
          } finally {
            transactionView.deactivate();
          }
        });
      } finally {
        transactionView.deactivate();
      }
    });
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.closePromise) return this.closePromise;

    this.closing = true;
    const closeWork = this.enqueue(() =>
      runConnectionLifecycle(this.state, async () => {
        // 一致性重置后旧句柄可能已被新实例替代，不能误关新连接。
        if (this.state.databases.get(this.dbName) !== this.cacheEntry) return;
        await this.state.connection.closeConnection(this.dbName, false);
        this.state.databases.delete(this.dbName);
      }),
    );

    this.closePromise = closeWork.then(
      () => {
        this.closed = true;
        this.removeCacheEntry();
      },
      (error: unknown) => {
        this.closing = false;
        this.closePromise = undefined;
        this.cacheEntry.closePromise = undefined;
        throw error;
      },
    );
    this.cacheEntry.closePromise = this.closePromise;
    return this.closePromise;
  }

  private assertAcceptingWork(): void {
    if (this.closed) throw new Error("原生数据库连接已关闭");
    if (this.closing) throw new Error("原生数据库连接正在关闭");
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const scheduled = this.queue.then(work, work);
    this.queue = scheduled.then(
      () => undefined,
      () => undefined,
    );
    return scheduled;
  }

  private async runDirect(
    sql: string,
    values: unknown[] = [],
  ): Promise<{ changes: number; lastId?: number }> {
    const result = await this.raw.run(sql, values, false);
    const changes = result.changes?.changes ?? 0;
    const lastId = result.changes?.lastId;
    return lastId == null ? { changes } : { changes, lastId };
  }

  private async queryDirect<T>(
    sql: string,
    values: unknown[] = [],
  ): Promise<T[]> {
    const result = await this.raw.query(sql, values);
    return (result.values ?? []) as T[];
  }

  private createTransactionView(): {
    database: NativeDatabase;
    flush: () => Promise<void>;
    deactivate: () => void;
  } {
    let active = true;
    let queued: Array<{ statement: string; values: unknown[] }> = [];
    let queuedChars = 0;
    let sent: Promise<unknown> | undefined;
    /** 攒着的写入先发出去，再执行 work；一批失败后，这个事务里后面的调用都不再执行。 */
    const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
      if (queued.length) {
        const batch = queued;
        queued = [];
        queuedChars = 0;
        sent = (sent ?? Promise.resolve()).then(() => this.raw.executeSet(batch, false));
      }
      return sent ? sent.then(work) : work();
    };
    const flush = () => inOrder(async () => undefined);
    const assertActive = () => {
      if (!active) {
        throw new Error(
          "原生数据库事务视图已失效；只能在 transaction 回调执行期间使用 tx",
        );
      }
    };

    return {
      database: {
        run: (sql, values = []) => {
          assertActive();
          return inOrder(() => this.runDirect(sql, values));
        },
        query: <T>(sql: string, values: unknown[] = []) => {
          assertActive();
          return inOrder(() => this.queryDirect<T>(sql, values));
        },
        defer: async (sql, values = []) => {
          assertActive();
          queued.push({ statement: sql, values });
          for (const value of values) if (typeof value === "string") queuedChars += value.length;
          if (queued.length >= BATCH_STATEMENTS || queuedChars >= BATCH_CHARS) await flush();
        },
        transaction: async () => {
          assertActive();
          throw new Error("原生数据库不支持嵌套事务；请继续使用当前 tx");
        },
        close: async () => {
          assertActive();
          throw new Error("不能从事务视图关闭原生数据库");
        },
      },
      flush,
      deactivate: () => {
        active = false;
      },
    };
  }

  private async withImmediateTransaction<T>(work: () => Promise<T>): Promise<T> {
    let transactionStarted = false;
    try {
      await this.raw.execute("BEGIN IMMEDIATE", false);
      transactionStarted = true;
      const result = await work();
      await this.raw.execute("COMMIT", false);
      return result;
    } catch (error) {
      if (transactionStarted) {
        try {
          await this.raw.execute("ROLLBACK", false);
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            "原生数据库事务失败，且回滚未成功",
          );
        }
      }
      throw error;
    }
  }

  private removeCacheEntry(): void {
    if (this.state.databases.get(this.dbName) === this.cacheEntry) {
      this.state.databases.delete(this.dbName);
    }
  }
}

/**
 * 原生连接不随页面销毁：上一个页面在事务中途重载时，没提交的事务仍占着写锁，
 * 之后每次打开都会报 database is locked。检查一致性之前先回滚；没提交的写入本来就没有生效。
 */
async function rollbackLeftoverTransactions(state: NativeDatabaseGlobalState): Promise<void> {
  if (state.leftoversRolledBack) return;
  state.leftoversRolledBack = true;
  let names: string[] = [];
  try { names = (await state.connection.getDatabaseList()).values ?? []; } catch { /* 还没有任何本机库 */ }
  for (const name of names) {
    if (!name.startsWith(DATABASE_PREFIX)) continue;
    try { await CapacitorSQLite.rollbackTransaction({ database: name.replace(/SQLite\.db$/, "") }); }
    catch { /* 没有连接或没有残留事务，正是我们要的状态。 */ }
  }
}

async function ensureConnectionsConsistent(
  state: NativeDatabaseGlobalState,
): Promise<void> {
  await rollbackLeftoverTransactions(state);
  const result = await state.connection.checkConnectionsConsistency();
  if (result.result === true) return;

  // v8 会在返回 false 时清空 JS 连接字典并移除不一致的原生连接。
  state.databases.clear();
}

async function cleanupFailedConnection(
  state: NativeDatabaseGlobalState,
  dbName: string,
  raw?: SQLiteDBConnection,
): Promise<void> {
  try {
    if ((await state.connection.isConnection(dbName, false)).result === true) {
      await state.connection.closeConnection(dbName, false);
      return;
    }
  } catch {
    // 只继续清理当前 dbName，不影响其他账号的健康连接。
  }

  if (raw) {
    try {
      await raw.close();
    } catch {
      // 继续尝试通过连接管理器移除当前连接。
    }
  }

  try {
    if ((await state.connection.isConnection(dbName, false)).result === true) {
      await state.connection.closeConnection(dbName, false);
    }
  } catch {
    // v8 没有“只删 JS 字典项”的 API；禁止为一个坏连接关闭其他账号。
  }
}

async function createDatabase(
  dbName: string,
  accountHash: string,
  state: NativeDatabaseGlobalState,
  cacheEntry: CachedDatabase,
): Promise<NativeDatabaseImpl> {
  let raw: SQLiteDBConnection | undefined;
  try {
    const hasConnection = await state.connection.isConnection(dbName, false);
    raw = hasConnection.result
      ? await state.connection.retrieveConnection(dbName, false)
      : await state.connection.createConnection(
          dbName,
          false,
          "no-encryption",
          SCHEMA_VERSION,
          false,
        );

    const isOpen = await raw.isDBOpen();
    if (!isOpen.result) await raw.open();

    const database = new NativeDatabaseImpl(dbName, raw, state, cacheEntry);
    await database.initialize(accountHash);
    return database;
  } catch (error) {
    await cleanupFailedConnection(state, dbName, raw);
    throw error;
  }
}

type OpenDecision =
  | { kind: "open"; openPromise: Promise<NativeDatabaseImpl> }
  | { kind: "close"; closePromise: Promise<void> }
  | {
      kind: "create";
      cacheEntry: CachedDatabase;
      resolve: (database: NativeDatabaseImpl) => void;
      reject: (error: unknown) => void;
    };

function createOpenDecision(): Extract<OpenDecision, { kind: "create" }> {
  let resolve!: (database: NativeDatabaseImpl) => void;
  let reject!: (error: unknown) => void;
  const openPromise = new Promise<NativeDatabaseImpl>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  // 创建任务会在生命周期队列内完成，先挂拒绝处理避免短暂未观察的 rejection。
  void openPromise.catch(() => undefined);
  return {
    kind: "create",
    cacheEntry: { openPromise },
    resolve,
    reject,
  };
}

export async function openNativeDatabase(accountId: string): Promise<NativeDatabase> {
  try {
    const database = await openNativeDatabaseOnce(accountId);
    setNativeDatabaseOpenFailure(null);
    return database;
  } catch (error) {
    setNativeDatabaseOpenFailure(error);
    throw error;
  }
}

async function openNativeDatabaseOnce(accountId: string): Promise<NativeDatabase> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error("原生数据库只能在 Android 或 iOS 运行时打开");
  }

  const accountHash = await hashAccountId(accountId);
  const dbName = `${DATABASE_PREFIX}${accountHash}`;
  const state = getGlobalState();

  while (true) {
    const decision = await runConnectionLifecycle<OpenDecision>(
      state,
      async () => {
        await ensureConnectionsConsistent(state);

        const cached = state.databases.get(dbName);
        if (cached?.closePromise) {
          return { kind: "close", closePromise: cached.closePromise };
        }
        if (cached) {
          return { kind: "open", openPromise: cached.openPromise };
        }

        const createDecision = createOpenDecision();
        state.databases.set(dbName, createDecision.cacheEntry);
        return createDecision;
      },
    );

    if (decision.kind === "close") {
      // close 自身也需要生命周期锁，必须释放当前临界区后再等待。
      await decision.closePromise;
      continue;
    }
    if (decision.kind === "open") {
      // 同 dbName single-flight：锁外等待唯一的 openPromise。
      return decision.openPromise;
    }

    await runConnectionLifecycle(state, async () => {
      if (state.databases.get(dbName) !== decision.cacheEntry) {
        decision.reject(new Error("原生数据库连接状态已变化，请重新打开"));
        return;
      }

      try {
        const database = await createDatabase(
          dbName,
          accountHash,
          state,
          decision.cacheEntry,
        );
        decision.resolve(database);
      } catch (error) {
        if (state.databases.get(dbName) === decision.cacheEntry) {
          state.databases.delete(dbName);
        }
        decision.reject(error);
      }
    });

    // 创建过程持有生命周期锁，但不在锁内等待自己登记的 openPromise。
    return decision.cacheEntry.openPromise;
  }
}
