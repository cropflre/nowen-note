import { attachmentCleanupMigration } from "./attachmentCleanupMigration.js";
import { agentP2Migration } from "./agentP2Migration.js";
import { aiMemoryMigration } from "./aiMemoryMigration.js";
import { diaryFileAttachmentsMigration } from "./diaryFileAttachmentsMigration.js";
import { excelSyncOutboxMigration, excelWorkbookDocumentsMigration } from "./excelWorkbookDocumentsMigration.js";
import { taskAssigneeMigration } from "./taskAssigneeMigration.js";
import { workspaceGroupsMigration } from "./workspaceGroupsMigration.js";
import { workspaceAuditMigration } from "./workspaceAuditMigration.js";
import { workspaceGroupAclMigration } from "./workspaceGroupAclMigration.js";
import { syncAttachmentUpdateTriggerMigration } from "./syncAttachmentUpdateTriggerMigration.js";
import { syncAttachmentGapsMigration } from "./syncAttachmentGapsMigration.js";
import { copiedAttachmentRepairMigration } from "./copiedAttachmentRepairMigration.js";
import { taskAttachmentSyncMigration } from "./taskAttachmentSyncMigration.js";
import { pluginInstallRequestsMigration } from "./pluginInstallRequestsMigration.js";
import { attachmentReferenceBackfillMigration } from "./attachmentReferenceBackfillMigration.js";
import { taskSchedulePlansMigration } from "./taskSchedulePlansMigration.js";
import { syncedNoteTypeRepairMigration } from "./syncedNoteTypeRepairMigration.js";
import { collabSavedTextMigration } from "./collabSavedTextMigration.js";
import { misfiledRichTextRepairMigration } from "./misfiledRichTextRepairMigration.js";
import { syncOutboxAccountGuardMigration } from "./syncOutboxAccountGuardMigration.js";
import { workspaceIssueWorkflowMigration } from "./workspaceIssueWorkflowMigration.js";
import { workspaceArchiveMigration } from "./workspaceArchiveMigration.js";
import { workspaceNotificationPreferencesMigration } from "./workspaceNotificationPreferencesMigration.js";
import { transferTagRepairMigration, transferTagQueueMigration } from "./transferTagRepairMigration.js";
import { queryIndexMigration } from "./queryIndexMigration.js";
import { diaryAttachmentSyncMigration } from "./diaryAttachmentSyncMigration.js";
import { migrationHubMigration, migrationHubRecoveryLedgerMigration } from "./migrationHubMigration.js";
import { migrationDecisionsMigration } from "./migrationDecisionsMigration.js";
import { migrationStableSourcesMigration } from "./migrationStableSourcesMigration.js";
import { migrationUploadSessionsMigration } from "./migrationUploadSessionsMigration.js";
import { sharedAIProfilesMigration, sharedOllamaOptionsMigration } from "./sharedAIProfilesMigration.js";
import { agentWorkflowMigration } from "./agentWorkflowMigration.js";
import { agentMigration } from "./agentMigration.js";
import { noteDeletionLifecycleMigration } from "./noteDeletionLifecycleMigration.js";
import { pluginRetainedStorageMigration } from "./pluginRetainedStorageMigration.js";
import { nowenStudioMigration } from "./nowenStudioMigration.js";
import { nowenStudioHistoryMigration } from "./nowenStudioHistoryMigration.js";
import { assetAIMigration } from "./assetAIMigration.js";
import { assetSyncMigration } from "./assetSyncMigration.js";
import { attachmentTrashMigration } from "./attachmentTrashMigration.js";
import { assetOrganizationMigration } from "./assetOrganizationMigration.js";
import { taskLifecycleMigration } from "./taskLifecycleMigration.js";
import { taskRecurrenceDeletionMigration } from "./taskRecurrenceDeletionMigration.js";
import { wechatAssistantQueueColumnsMigration } from "./wechatAssistantQueueColumnsMigration.js";
import { wechatBrowserCaptureMigration } from "./wechatBrowserCaptureMigration.js";
import { wechatAssistantMigration } from "./wechatAssistantMigration.js";
import { pluginInboundMigration } from "./pluginInboundMigration.js";
import { encryptedNoteConversionMigration } from "./encryptedNoteConversionMigration.js";
import { encryptedNoteDecryptionMigration } from "./encryptedNoteDecryptionMigration.js";
import { encryptedJsonEvaluationMigration } from "./encryptedJsonEvaluationMigration.js";
import { encryptedContentV2Migration } from "./encryptedContentV2Migration.js";
import { taskComposerMigration } from "./taskComposerMigration.js";
import { financeCategoryParentMigration } from "./financeCategoryParentMigration.js";
import { financeMigration } from "./financeMigration.js";
import { financeSubscriptionsMigration } from "./financeSubscriptionsMigration.js";
import { financeSubscriptionEndMigration } from "./financeSubscriptionEndMigration.js";
import { financeBillImportsMigration } from "./financeBillImportsMigration.js";
import { financeStatementImportsMigration } from "./financeStatementImportsMigration.js";
import { novelStudioMigration } from "./novelStudioMigration.js";
import { syncV2SnapshotRepeatPageMigration } from "./syncV2SnapshotRepeatPageMigration.js";
import { syncConflictOneOpenPerEntityMigration } from "./syncConflictOneOpenPerEntityMigration.js";
/**
 * Compatibility wrapper around the historical migration list.
 *
 * PR #243 originally inferred historical task completion time from updatedAt.
 * That value is not a reliable completion timestamp, so v44 now only adds the
 * column and clears impossible stale values. v45 introduces an append-only task
 * activity ledger used by records, trends and heatmaps.
 */
import type Database from "better-sqlite3";
import { assertSchemaCompatibility } from "./schema-compatibility.js";
import { encryptedBlocksMigration } from "./encryptedBlocksMigration.js";
import { encryptedNotesMigration } from "./encryptedNotesMigration.js";
import { markSearchIndexRebuilt, rebuildNormalizedSearchFts, repairSearchContentText } from "../lib/searchIndex.js";
import {
  MIGRATIONS as BASE_MIGRATIONS,
  type Migration,
} from "./migrations.impl.js";
import { roundTripImportLinksMigration } from "./roundtripImportLinksMigration.js";
import { roundTripImportBatchesMigration } from "./roundtripImportBatchesMigration.js";
import { blockAuthorityMigration } from "./blockAuthorityMigration.js";
import { yjsSubdocumentsMigration } from "./yjsSubdocumentsMigration.js";
import { blockAuthorityStaleGuardMigration } from "./blockAuthorityStaleGuardMigration.js";
import { yjsSubdocumentGenerationMigration } from "./yjsSubdocumentGenerationMigration.js";
import { tagScopeUniquenessMigration } from "./tagScopeUniquenessMigration.js";
import { knowledgeTreeMigration } from "./knowledgeTreeMigration.js";
import { knowledgeTreeResourceMigration } from "./knowledgeTreeResourceMigration.js";
import { knowledgeTreeMindmapMigration } from "./knowledgeTreeMindmapMigration.js";
import { knowledgeTreeMindmapFolderMigration } from "./knowledgeTreeMindmapFolderMigration.js";
import { knowledgeTreeParentPreservationMigration } from "./knowledgeTreeParentPreservationMigration.js";
import { knowledgeTreeLegacySyncMigration } from "./knowledgeTreeLegacySyncMigration.js";
import { knowledgeTreeStructuralGuardMigration } from "./knowledgeTreeStructuralGuardMigration.js";
import { knowledgeTreePasswordMigration } from "./knowledgeTreePasswordMigration.js";
import { offlineSyncMigration } from "./offlineSyncMigration.js";
import { newUserOnboardingMigration } from "./newUserOnboardingMigration.js";
import { newUserOnboardingFirstLoginMigration } from "./newUserOnboardingFirstLoginMigration.js";
import { blockSchemaRepairMigration } from "./blockSchemaRepairMigration.js";
import { taskDayPlansMigration } from "./taskDayPlansMigration.js";
import { yjsOperationReceiptsMigration } from "./yjsOperationReceiptsMigration.js";
import { taskMetadataMigration } from "./taskMetadataMigration.js";
import { taskTimePlanningMigration } from "./taskTimePlanningMigration.js";
import { taskInboxMigration } from "./taskInboxMigration.js";
import { workspaceJournalsMigration } from "./workspaceJournalsMigration.js";
import { noteTemplatesMigration } from "./noteTemplatesMigration.js";
import { taskReminderTimezoneMigration } from "./taskReminderTimezoneMigration.js";
import { syncV2LocalStateMigration } from "./syncV2LocalStateMigration.js";
import { syncChangesV2Migration } from "./syncChangesV2Migration.js";
import { attachmentSyncStateMigration } from "./attachmentSyncStateMigration.js";
import { attachmentSyncAutoRegisterMigration } from "./attachmentSyncAutoRegisterMigration.js";
import { syncOutboxCaptureMigration } from "./syncOutboxCaptureMigration.js";
import { syncIdentityAndOutboxMigration } from "./syncIdentityAndOutboxMigration.js";
import { syncBootstrapMigration } from "./syncBootstrapMigration.js";
import { syncPersonalEntitiesMigration } from "./syncPersonalEntitiesMigration.js";
import { syncWorkspaceScopeMigration } from "./syncWorkspaceScopeMigration.js";
import { knowledgeTreeScopeTriggerRepairMigration } from "./knowledgeTreeScopeTriggerRepairMigration.js";
import { knowledgeTreeRuntimeTriggerRepairMigration } from "./knowledgeTreeRuntimeTriggerRepairMigration.js";
import { apiTokenUsageMigration } from "./apiTokenUsageMigration.js";
import { pluginPlatformMigration } from "./pluginPlatformMigration.js";
import { pluginPlatformV11Migration } from "./pluginPlatformV11Migration.js";
import { automationPlatformMigration } from "./automationPlatformMigration.js";
import { extensionEcosystemMigration } from "./extensionEcosystemMigration.js";
import { extensionEcosystemRc1Migration } from "./extensionEcosystemRc1Migration.js";
import { pluginUpdateLifecycleMigration } from "./pluginUpdateLifecycleMigration.js";
import { extensionAdvisoryFreshnessMigration } from "./extensionAdvisoryFreshnessMigration.js";
import { extensionAdvisorySchemaRepairMigration } from "./extensionAdvisorySchemaRepairMigration.js";
import { searchNotebookExclusionsMigration } from "./searchNotebookExclusionsMigration.js";
import { noteThemeContributionMigration } from "./noteThemeContributionMigration.js";
import { pluginStudioMigration } from "./pluginStudioMigration.js";
import { syncV2EntitySubscriptionMigration } from "./syncV2EntitySubscriptionMigration.js";
import { syncV2KnowledgeTreeFeedMigration } from "./syncV2KnowledgeTreeFeedMigration.js";
import { syncV2KnowledgeTreeOutboxMigration } from "./syncV2KnowledgeTreeOutboxMigration.js";
import { syncV2KnowledgeTreeReadinessMigration } from "./syncV2KnowledgeTreeReadinessMigration.js";
import { syncV2KnowledgeTreeConflictMigration } from "./syncV2KnowledgeTreeConflictMigration.js";
import { syncV2KnowledgeTreeScopeReadinessMigration } from "./syncV2KnowledgeTreeScopeReadinessMigration.js";
import { lightweightSheetsMigration } from "./lightweightSheetsMigration.js";
import { attachmentMediaVariantsMigration } from "./attachmentMediaVariantsMigration.js";

import { workspaceIssuesMigration } from "./workspaceIssuesMigration.js";
import { noteColorMarkMigration } from "./noteColorMarkMigration.js";
import { noteCommentNotificationsMigration } from "./noteCommentNotificationsMigration.js";

export type { Migration } from "./migrations.impl.js";

function ensureTaskActivitySchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_activity_events (
      id TEXT PRIMARY KEY,
      taskId TEXT,
      taskTitle TEXT NOT NULL,
      eventType TEXT NOT NULL CHECK (eventType IN ('created', 'completed')),
      userId TEXT NOT NULL,
      workspaceId TEXT,
      projectId TEXT,
      occurredAt TEXT NOT NULL,
      createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE INDEX IF NOT EXISTS idx_task_activity_scope_time
      ON task_activity_events(workspaceId, userId, occurredAt DESC);
    CREATE INDEX IF NOT EXISTS idx_task_activity_task_type
      ON task_activity_events(taskId, eventType, occurredAt DESC);
    CREATE INDEX IF NOT EXISTS idx_task_activity_type_time
      ON task_activity_events(eventType, occurredAt DESC);

    DROP TRIGGER IF EXISTS tasks_activity_after_insert_created;
    CREATE TRIGGER tasks_activity_after_insert_created
    AFTER INSERT ON tasks
    BEGIN
      INSERT INTO task_activity_events (
        id, taskId, taskTitle, eventType, userId, workspaceId, projectId, occurredAt
      ) VALUES (
        lower(hex(randomblob(16))),
        NEW.id,
        NEW.title,
        'created',
        NEW.userId,
        NEW.workspaceId,
        NEW.projectId,
        CASE
          WHEN NEW.createdAt IS NULL OR trim(NEW.createdAt) = ''
            THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHEN NEW.createdAt GLOB '*Z' OR NEW.createdAt GLOB '*+??:??' OR NEW.createdAt GLOB '*-??:??'
            THEN replace(NEW.createdAt, ' ', 'T')
          ELSE replace(NEW.createdAt, ' ', 'T') || 'Z'
        END
      );
    END;

    DROP TRIGGER IF EXISTS tasks_activity_after_insert_completed;
    CREATE TRIGGER tasks_activity_after_insert_completed
    AFTER INSERT ON tasks
    WHEN NEW.isCompleted = 1
    BEGIN
      INSERT INTO task_activity_events (
        id, taskId, taskTitle, eventType, userId, workspaceId, projectId, occurredAt
      ) VALUES (
        lower(hex(randomblob(16))),
        NEW.id,
        NEW.title,
        'completed',
        NEW.userId,
        NEW.workspaceId,
        NEW.projectId,
        COALESCE(NULLIF(NEW.completedAt, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    END;

    DROP TRIGGER IF EXISTS tasks_activity_after_update_completed;
    CREATE TRIGGER tasks_activity_after_update_completed
    AFTER UPDATE OF isCompleted ON tasks
    WHEN OLD.isCompleted = 0 AND NEW.isCompleted = 1
    BEGIN
      INSERT INTO task_activity_events (
        id, taskId, taskTitle, eventType, userId, workspaceId, projectId, occurredAt
      ) VALUES (
        lower(hex(randomblob(16))),
        NEW.id,
        NEW.title,
        'completed',
        NEW.userId,
        NEW.workspaceId,
        NEW.projectId,
        COALESCE(NULLIF(NEW.completedAt, ''), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    END;
  `);
}

const patchedV44: Migration = {
  version: 44,
  name: "tasks-completed-at",
  up: (db) => {
    const cols = db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
    if (!cols.some((column) => column.name === "completedAt")) {
      db.prepare("ALTER TABLE tasks ADD COLUMN completedAt TEXT").run();
    }
    // updatedAt is not a trustworthy historical completion timestamp. Unknown
    // historical completion times stay NULL instead of polluting heatmaps.
    db.prepare(
      "UPDATE tasks SET completedAt = NULL WHERE isCompleted = 0 AND completedAt IS NOT NULL",
    ).run();
  },
};

const activityMigration: Migration = {
  version: 45,
  name: "task-activity-events",
  up: ensureTaskActivitySchema,
};

const repairNotesFtsMigration: Migration = {
  version: 46,
  name: "repair-notes-fts-index",
  up: (db) => {
    // External-content FTS tables can drift after interrupted historical imports
    // or old trigger versions. Rebuild from notes once during upgrade; the live
    // insert/update/delete triggers keep it synchronized afterwards.
    db.prepare("INSERT INTO notes_fts(notes_fts) VALUES('rebuild')").run();
  },
};

const LEGACY_AI_SETTING_KEYS = [
  "ai_provider",
  "ai_api_url",
  "ai_api_key",
  "ai_model",
  "ai_embedding_url",
  "ai_embedding_key",
  "ai_embedding_model",
  "ai_profiles_v1",
  "ai_active_profile_id",
  "ai_manual_enabled",
] as const;
const LEGACY_AI_BACKUP_PREFIX = "ai_disabled_backup_";

const userAISettingsMigration: Migration = {
  version: 47,
  name: "user-ai-settings",
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS user_ai_settings (
        userId TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL DEFAULT '',
        updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (userId, key),
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_user_ai_settings_user
        ON user_ai_settings(userId);
    `);

    const placeholders = LEGACY_AI_SETTING_KEYS.map(() => "?").join(",");
    const legacySettings = db.prepare(`
      SELECT key, value
      FROM system_settings
      WHERE key IN (${placeholders}) OR substr(key, 1, ?) = ?
    `).all(
      ...LEGACY_AI_SETTING_KEYS,
      LEGACY_AI_BACKUP_PREFIX.length,
      LEGACY_AI_BACKUP_PREFIX,
    ) as Array<{ key: string; value: string }>;
    const admins = db.prepare("SELECT id FROM users WHERE role = 'admin'").all() as Array<{ id: string }>;
    const upsert = db.prepare(`
      INSERT INTO user_ai_settings (userId, key, value, updatedAt)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(userId, key) DO UPDATE SET
        value = excluded.value,
        updatedAt = datetime('now')
    `);

    for (const admin of admins) {
      for (const setting of legacySettings) {
        upsert.run(admin.id, setting.key, setting.value);
      }
    }

    db.prepare(`
      DELETE FROM system_settings
      WHERE key IN (${placeholders}) OR substr(key, 1, ?) = ?
    `).run(
      ...LEGACY_AI_SETTING_KEYS,
      LEGACY_AI_BACKUP_PREFIX.length,
      LEGACY_AI_BACKUP_PREFIX,
    );
    db.exec(`
      DROP TRIGGER IF EXISTS ai_manual_config_guard_insert;
      DROP TRIGGER IF EXISTS ai_manual_config_guard_update;
    `);
  },
};

const noteImportOriginsMigration: Migration = {
  version: 49,
  name: "note-import-origins",
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS note_import_origins (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL,
        workspaceId TEXT,
        workspaceScope TEXT NOT NULL,
        noteId TEXT NOT NULL,
        sourceType TEXT NOT NULL,
        externalId TEXT NOT NULL,
        contentHash TEXT,
        batchId TEXT,
        importedAt TEXT NOT NULL DEFAULT (datetime('now')),
        updatedAt TEXT,
        metadata TEXT,
        FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (noteId) REFERENCES notes(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_note_import_origins_scope_external
        ON note_import_origins(userId, workspaceScope, sourceType, externalId);
      CREATE INDEX IF NOT EXISTS idx_note_import_origins_note
        ON note_import_origins(noteId);
      CREATE INDEX IF NOT EXISTS idx_note_import_origins_batch
        ON note_import_origins(batchId);
    `);
  },
};

const repairSearchContentTextMigration: Migration = {
  version: 52,
  name: "repair-search-content-text",
  up: (db) => {
    repairSearchContentText(db);
    db.prepare("INSERT INTO notes_fts(notes_fts) VALUES('rebuild')").run();
    rebuildNormalizedSearchFts(db);
    markSearchIndexRebuilt(db);
  },
};

// 任务功能曾在独立 bootstrap 中占用 v71-v73，导致 v71 与 Yjs 回执迁移冲突。
// 保留历史版本含义，并用新版本把所有 schema 纳入同一条正式迁移链。
const yjsOperationReceiptsRepairMigration: Migration = {
  ...yjsOperationReceiptsMigration,
  version: 74,
  name: "yjs-operation-receipts-version-collision-repair",
};
const taskMetadataCanonicalMigration: Migration = {
  ...taskMetadataMigration,
  version: 75,
  name: "task-labels-and-saved-views-canonical",
};
const taskTimePlanningCanonicalMigration: Migration = {
  ...taskTimePlanningMigration,
  version: 76,
  name: "task-estimates-and-time-blocks-canonical",
};
const taskInboxCanonicalMigration: Migration = {
  ...taskInboxMigration,
  version: 77,
  name: "personal-task-inbox-and-capture-source-canonical",
};

export const MIGRATIONS: Migration[] = [
  migrationHubMigration,
  migrationHubRecoveryLedgerMigration,
  migrationDecisionsMigration,
  migrationStableSourcesMigration,
  migrationUploadSessionsMigration,
  ...BASE_MIGRATIONS.filter((migration) => migration.version !== 44),
  patchedV44,
  activityMigration,
  repairNotesFtsMigration,
  userAISettingsMigration,
  noteImportOriginsMigration,
  repairSearchContentTextMigration,
  roundTripImportLinksMigration,
  roundTripImportBatchesMigration,
  blockAuthorityMigration,
  yjsSubdocumentsMigration,
  blockAuthorityStaleGuardMigration,
  yjsSubdocumentGenerationMigration,
  tagScopeUniquenessMigration,
  knowledgeTreeMigration,
  knowledgeTreeResourceMigration,
  knowledgeTreeParentPreservationMigration,
  knowledgeTreeLegacySyncMigration,
  knowledgeTreeStructuralGuardMigration,
  knowledgeTreePasswordMigration,
  offlineSyncMigration,
  newUserOnboardingMigration,
  newUserOnboardingFirstLoginMigration,
  blockSchemaRepairMigration,
  taskDayPlansMigration,
  yjsOperationReceiptsMigration,
  yjsOperationReceiptsRepairMigration,
  taskMetadataCanonicalMigration,
  taskTimePlanningCanonicalMigration,
  taskInboxCanonicalMigration,
  workspaceJournalsMigration,
  noteTemplatesMigration,
  taskReminderTimezoneMigration,
  syncV2LocalStateMigration,
  syncChangesV2Migration,
  attachmentSyncStateMigration,
  attachmentSyncAutoRegisterMigration,
  syncOutboxCaptureMigration,
  syncIdentityAndOutboxMigration,
  syncBootstrapMigration,
  syncPersonalEntitiesMigration,
  syncWorkspaceScopeMigration,
  knowledgeTreeScopeTriggerRepairMigration,
  apiTokenUsageMigration,
  knowledgeTreeRuntimeTriggerRepairMigration,
  pluginPlatformMigration,
  pluginPlatformV11Migration,
  automationPlatformMigration,
  extensionEcosystemMigration,
  extensionEcosystemRc1Migration,
  pluginUpdateLifecycleMigration,
  extensionAdvisoryFreshnessMigration,
  extensionAdvisorySchemaRepairMigration,
  searchNotebookExclusionsMigration,
  noteThemeContributionMigration,
  pluginStudioMigration,
  knowledgeTreeMindmapMigration,
  knowledgeTreeMindmapFolderMigration,
  syncV2EntitySubscriptionMigration,
  syncV2KnowledgeTreeFeedMigration,
  syncV2KnowledgeTreeOutboxMigration,
  syncV2KnowledgeTreeReadinessMigration,
  syncV2KnowledgeTreeConflictMigration,
  syncV2KnowledgeTreeScopeReadinessMigration,
  lightweightSheetsMigration,
  attachmentMediaVariantsMigration,
  workspaceIssuesMigration,
  noteColorMarkMigration,
  noteCommentNotificationsMigration,
  encryptedNotesMigration,
  encryptedBlocksMigration,
  encryptedNoteConversionMigration,
  pluginInboundMigration,
  wechatAssistantMigration,
  wechatAssistantQueueColumnsMigration,
  encryptedContentV2Migration,
  taskLifecycleMigration,
  taskComposerMigration,
  taskRecurrenceDeletionMigration,
  assetOrganizationMigration,
  attachmentTrashMigration,
  assetSyncMigration,
  assetAIMigration,
  noteDeletionLifecycleMigration,
  pluginRetainedStorageMigration,
  nowenStudioMigration,
  nowenStudioHistoryMigration,
  encryptedNoteDecryptionMigration,
  agentMigration,
  agentWorkflowMigration,
  agentP2Migration,
  encryptedJsonEvaluationMigration,
  sharedAIProfilesMigration,
  aiMemoryMigration,
  diaryFileAttachmentsMigration,
  excelWorkbookDocumentsMigration,
  excelSyncOutboxMigration,
  taskAssigneeMigration,
  workspaceGroupsMigration,
  syncAttachmentUpdateTriggerMigration,
  financeMigration,
  syncV2SnapshotRepeatPageMigration,
  syncConflictOneOpenPerEntityMigration,
  financeSubscriptionsMigration,
  financeBillImportsMigration,
  financeStatementImportsMigration,
  novelStudioMigration,
  wechatBrowserCaptureMigration,
  financeCategoryParentMigration,
  syncAttachmentGapsMigration,
  copiedAttachmentRepairMigration,
  diaryAttachmentSyncMigration,
  taskAttachmentSyncMigration,
  financeSubscriptionEndMigration,
  pluginInstallRequestsMigration,
  attachmentReferenceBackfillMigration,
  taskSchedulePlansMigration,
  syncedNoteTypeRepairMigration,
  collabSavedTextMigration,
  misfiledRichTextRepairMigration,
  syncOutboxAccountGuardMigration,
  queryIndexMigration,
  transferTagRepairMigration,
  transferTagQueueMigration,
  workspaceArchiveMigration,
  workspaceIssueWorkflowMigration,
  workspaceGroupAclMigration,
  workspaceAuditMigration,
  workspaceNotificationPreferencesMigration,
  attachmentCleanupMigration,
  sharedOllamaOptionsMigration,
].sort((a, b) => a.version - b.version);

export const CURRENT_SCHEMA_VERSION: number = MIGRATIONS.reduce(
  (highest, migration) => Math.max(highest, migration.version),
  0,
);

function ensureMigrationsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      appliedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function validateMigrationRegistry(): void {
  const seen = new Map<number, string>();
  for (const migration of MIGRATIONS) {
    const existing = seen.get(migration.version);
    if (existing) {
      throw new Error(
        `[migrations] 重复版本号 v${migration.version}: ${existing}, ${migration.name}`,
      );
    }
    seen.set(migration.version, migration.name);
  }
}

function getAppliedMigrationVersions(db: Database.Database): Set<number> {
  ensureMigrationsTable(db);
  const rows = db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>;
  return new Set(rows.map((row) => row.version));
}

export function getPendingMigrations(db: Database.Database): Migration[] {
  validateMigrationRegistry();
  const applied = getAppliedMigrationVersions(db);
  return MIGRATIONS
    .filter((migration) => !applied.has(migration.version))
    .sort((a, b) => a.version - b.version);
}

export function getCurrentSchemaVersion(db: Database.Database): number {
  ensureMigrationsTable(db);
  const row = db
    .prepare("SELECT MAX(version) AS version FROM schema_migrations")
    .get() as { version: number | null } | undefined;
  return row?.version ?? 0;
}

export function runMigrations(db: Database.Database): number {
  assertSchemaCompatibility(db, CURRENT_SCHEMA_VERSION);
  ensureMigrationsTable(db);
  validateMigrationRegistry();

  // schema_migrations is an applied-migration ledger, not a single cursor.
  // Looking only at MAX(version) permanently skips a migration added later with
  // a lower historical version (the v48 block schema was affected by this).
  const pending = getPendingMigrations(db);
  if (pending.length === 0) return 0;

  const insert = db.prepare(
    "INSERT INTO schema_migrations (version, name) VALUES (?, ?)",
  );
  let applied = 0;
  for (const migration of pending) {
    const transaction = db.transaction(() => {
      migration.up(db);
      insert.run(migration.version, migration.name);
    });
    try {
      transaction();
      applied += 1;
      console.log(`[migrations] applied v${migration.version} (${migration.name})`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `[migrations] v${migration.version} (${migration.name}) failed: ${message}`,
      );
    }
  }
  return applied;
}
