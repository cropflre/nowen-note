import type { Migration } from "./migrations.impl.js";

// 迁移自包含：与 src/lib/attachmentRefs.ts 同一条规则的副本，不随业务代码变化。
const PATTERNS = [
  /\/api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
  /(?:https?|capacitor):\/\/localhost(?::\d+)?\/_(?:capacitor_file|app_file)_\/[^\s"'<>()\\]*?\/attachments\/[0-9a-f]{16}\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![\w-])/gi,
];
const BATCH_SIZE = 200;

/** 手机和桌面端同步来的笔记以前没有登记附件引用。只补缺的行，不改正文，不删已有引用。 */
export const attachmentReferenceBackfillMigration: Migration = {
  version: 168,
  name: "attachment-reference-backfill",
  up(db) {
    // 按编号分批，避免把几 GB 的正文一次读进内存。
    const page = db.prepare(`SELECT id, CASE WHEN instr(content, '/attachments/') > 0 THEN content ELSE '' END AS content
      FROM notes WHERE id > ? ORDER BY id LIMIT ${BATCH_SIZE}`);
    const insert = db.prepare(`INSERT OR IGNORE INTO attachment_references (attachmentId, noteId)
      SELECT id, ? FROM attachments WHERE id = ?`);
    let after = "";
    for (;;) {
      const rows = page.all(after) as { id: string; content: string | null }[];
      for (const row of rows) {
        if (!row.content) continue;
        const ids = new Set(PATTERNS.flatMap((pattern) => [...row.content!.matchAll(pattern)].map((match) => match[1].toLowerCase())));
        for (const id of ids) insert.run(row.id, id);
      }
      if (rows.length < BATCH_SIZE) return;
      after = rows[rows.length - 1].id;
    }
  },
};
