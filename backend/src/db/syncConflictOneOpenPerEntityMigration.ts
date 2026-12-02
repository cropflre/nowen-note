import type Database from "better-sqlite3";
import type { Migration } from "./migrations.impl.js";

interface ConflictRow {
  id: string;
  createdAt: string;
  localVersion: number | null;
  remoteVersion: number | null;
  basePayload: string | null;
  localPayload: string | null;
  remotePayload: string | null;
}

/**
 * 把同一实体堆积的多条待处理冲突合并成一条。
 *
 * 旧版本的冲突台账不去重：1.6.0–1.6.3 首次同步每重试一轮，就把被服务端拒收的实体
 * （mutationId 超长的使用指南、标签关联、收藏）全部再记一遍，用户机器上可以堆到上万条，
 * 冲突中心卡顿、批量处理也处理不完。现在 recordConflict 对同一实体只保留一条，这里清理存量：
 *
 * - 内容完全相同的重复记录直接删除，不丢任何信息；
 * - 留下最新的一条作为待处理项，缺的一侧（本机/云端/基线）用更早记录里最近的内容补上，
 *   发生时间取最早一条；
 * - 内容不同、又没被留下那条涵盖的旧记录，每种内容保留一条并标为已解决，仍可在历史里查看。
 */
export const syncConflictOneOpenPerEntityMigration: Migration = {
  version: 155,
  name: "sync-conflicts-one-open-per-entity",
  up: (db: Database.Database) => {
    const groups = db.prepare(`
      SELECT profileId, scopeKey, entityType, entityId
      FROM sync_conflicts
      WHERE status = 'unresolved'
      GROUP BY profileId, scopeKey, entityType, entityId
      HAVING COUNT(*) > 1
    `).all() as Array<{ profileId: string; scopeKey: string; entityType: string; entityId: string }>;
    if (groups.length === 0) return;

    const rowsOf = db.prepare(`
      SELECT id, createdAt, localVersion, remoteVersion, basePayload, localPayload, remotePayload
      FROM sync_conflicts
      WHERE profileId = ? AND scopeKey = ? AND entityType = ? AND entityId = ? AND status = 'unresolved'
      ORDER BY createdAt ASC, rowid ASC
    `);
    const keep = db.prepare(`
      UPDATE sync_conflicts
      SET localPayload = ?, localVersion = ?, remotePayload = ?, remoteVersion = ?, basePayload = ?, createdAt = ?
      WHERE id = ?
    `);
    const retire = db.prepare("UPDATE sync_conflicts SET status = 'resolved', resolvedAt = datetime('now') WHERE id = ?");
    const drop = db.prepare("DELETE FROM sync_conflicts WHERE id = ?");
    const signature = (row: ConflictRow) => JSON.stringify([
      row.localPayload, row.localVersion, row.remotePayload, row.remoteVersion, row.basePayload,
    ]);

    for (const group of groups) {
      const rows = rowsOf.all(group.profileId, group.scopeKey, group.entityType, group.entityId) as ConflictRow[];
      const distinct = new Map<string, ConflictRow>();
      for (const row of rows) {
        const key = signature(row);
        if (distinct.has(key)) drop.run(row.id);
        else distinct.set(key, row);
      }

      const variants = [...distinct.values()];
      const open = { ...variants[variants.length - 1] };
      for (const older of variants.slice(0, -1).reverse()) {
        if (open.localPayload == null && older.localPayload != null) {
          open.localPayload = older.localPayload;
          open.localVersion = older.localVersion;
        }
        if (open.remotePayload == null && older.remotePayload != null) {
          open.remotePayload = older.remotePayload;
          open.remoteVersion = older.remoteVersion;
        }
        if (open.basePayload == null && older.basePayload != null) open.basePayload = older.basePayload;
      }
      keep.run(open.localPayload, open.localVersion, open.remotePayload, open.remoteVersion,
        open.basePayload, rows[0].createdAt, open.id);

      for (const older of variants.slice(0, -1)) {
        const covered = (older.localPayload == null || older.localPayload === open.localPayload)
          && (older.remotePayload == null || older.remotePayload === open.remotePayload)
          && (older.basePayload == null || older.basePayload === open.basePayload);
        if (covered) drop.run(older.id);
        else retire.run(older.id);
      }
    }
  },
};
