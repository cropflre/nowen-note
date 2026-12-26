import type { Migration } from "./migrations.impl.js";
import { installSyncOutboxCaptureTriggers } from "./syncOutboxCaptureMigration.js";
import { installSyncPersonalEntitiesTriggers } from "./syncPersonalEntitiesMigration.js";
import { installKnowledgeTreeOutboxTriggers } from "./syncV2KnowledgeTreeOutboxMigration.js";

const ownerOf = (table: string, id: string) => `(SELECT userId FROM ${table} WHERE id = ${id})`;

/**
 * 判断一条待上传修改是不是不该由它所属的 Profile 上传（`row` 是 sync_outbox 的行别名）。
 *
 * - Profile 绑定的本机账号已被删除：随账号级联删除的本机数据不是用户要删云端的数据；
 * - 个人空间：实体属于另一个本机账号；
 * - 收藏：不是绑定账号自己的（工作区里的收藏也按人算）。合法编号以本机账号或它的云端账号开头。
 *
 * 工作区内容归工作区，不看作者。Profile 还没绑定账号、实体已不存在时查不到归属，照常放行。
 */
export const foreignMutationSql = (row: string): string => {
  const id = `${row}.entityId`;
  const firstPart = `substr(${id}, 1, instr(${id}, ':') - 1)`;
  return `EXISTS (
    SELECT 1 FROM sync_profiles p
    WHERE p.id = ${row}.profileId AND p.localUserId IS NOT NULL AND (
      NOT EXISTS (SELECT 1 FROM users WHERE id = p.localUserId)
      OR (${row}.entityType = 'favorite' AND ${firstPart} NOT IN (p.localUserId, COALESCE(p.remoteUserId, p.localUserId)))
      OR (${row}.scopeKey = 'personal' AND p.localUserId <> CASE ${row}.entityType
        WHEN 'notebook' THEN ${ownerOf("notebooks", id)}
        WHEN 'note' THEN ${ownerOf("notes", id)}
        WHEN 'note_tag' THEN ${ownerOf("notes", firstPart)}
        WHEN 'tag' THEN ${ownerOf("tags", id)}
        WHEN 'attachment' THEN ${ownerOf("notes", `(SELECT noteId FROM attachments WHERE id = ${id})`)}
        WHEN 'task' THEN ${ownerOf("tasks", id)}
        WHEN 'task_reminder' THEN ${ownerOf("tasks", `(SELECT taskId FROM task_reminders WHERE id = ${id})`)}
        WHEN 'diary' THEN ${ownerOf("diaries", id)}
        WHEN 'mindmap' THEN ${ownerOf("mindmaps", id)}
        WHEN 'knowledge_tree_node' THEN ${ownerOf("knowledge_tree_nodes", id)}
      END)
    )
  )`;
};

/**
 * 一台电脑可以有多个本机账号，而写队列的触发器只认"当前启用的 Profile"，
 * 别的账号的笔记、任务、说说会混进这个账号的队列并传到它的云端。
 *
 * 在队列入口统一拦下：以后新增触发器或入队代码也绕不过去。
 * 重建 sync_outbox 会连同本触发器一起删掉，之后的迁移若要重建，必须重新安装；
 * 重建它查询的业务表（notes、tasks 等）时，也要先删掉它，重建完再装回来，否则改表名会报缺表。
 */
export const syncOutboxAccountGuardMigration: Migration = {
  version: 173,
  name: "sync-v2-outbox-account-guard",
  up(db) {
    // 绑定账号这一列以前由运行时按需补上，触发器引用它之前必须存在。
    const columns = db.prepare("PRAGMA table_info(sync_profiles)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "localUserId")) db.exec("ALTER TABLE sync_profiles ADD COLUMN localUserId TEXT");
    // 归属要在行还在的时候查：任务、说说、脑图和知识树节点的删除改为在删除前入队。
    installSyncOutboxCaptureTriggers(db);
    installSyncPersonalEntitiesTriggers(db);
    installKnowledgeTreeOutboxTriggers(db);
    db.exec(`
      DROP TRIGGER IF EXISTS sync_outbox_account_guard;
      CREATE TRIGGER sync_outbox_account_guard
      BEFORE INSERT ON sync_outbox
      WHEN ${foreignMutationSql("NEW")}
      BEGIN
        SELECT RAISE(IGNORE);
      END;
    `);
  },
};
