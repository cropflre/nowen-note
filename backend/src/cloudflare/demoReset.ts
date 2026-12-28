import { createHash } from "node:crypto";
import { v4 as uuid } from "uuid";
import { getDb } from "../db/schema";
import { invalidateUserAuthCache } from "../lib/auth-security";
import type { DoStorageLike } from "./doSqlite";

// Guard the same dedicated public identity that /api/auth/demo-login creates.
const MARKER = "nowen_demo_reset_day_v1";
const ownershipNames = new Set(["userid", "ownerid", "createdby", "creatorid", "user_id", "owner_id", "created_by", "creator_id"]);
const ident = (value: string) => '"' + value.replaceAll('"', '""') + '"';

/** Reset demo to a fresh identity. HTTP never exposes this operation.
 * The transaction aborts if removing demo would cascade to another owner's rows.
 * Attachment object bytes are retained; do not risk deleting data shared across accounts.
 */
export function resetDemoAccount(storage: DoStorageLike, day: string) {
  const kv = storage.kv;
  if (process.env.NOWEN_CLOUDFLARE_DEMO !== "1" || !kv) throw new Error("Demo reset disabled");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Invalid demo reset day");
  const last = kv.get<string>(MARKER);
  if (last && last >= day) return { status: "already-reset", day };
  const db = getDb();
  const result = db.transaction(() => {
    const user = db.prepare("SELECT id, role, isDemo, isDisabled FROM users WHERE username = 'demo'").get() as { id:string; role:string; isDemo:number; isDisabled:number } | undefined;
    if (!user) { kv.put(MARKER, day); return { status: "not-created", day }; }
    if (user.role !== "user" || user.isDemo !== 1 || user.isDisabled) throw new Error("Unsafe demo identity; reset refused");
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND substr(name,1,4) <> '_cf_'").all() as {name:string}[];
    const checks: {table:string; col:string; before:number}[] = [];
    // For every user ownership column or FK to users, count other-account records before/after.
    // No note contents are read. If cascade removed anyone else's row, rollback the entire reset.
    for (const {name} of tables) {
      const fk = db.prepare(`PRAGMA foreign_key_list(${ident(name)})`).all() as {table:string;from:string}[];
      const cols = db.prepare(`PRAGMA table_info(${ident(name)})`).all() as {name:string}[];
      for (const col of cols.map(c=>c.name).filter(c=>ownershipNames.has(c.toLowerCase()) || fk.some(f=>f.table === "users" && f.from === c))) {
        const before = Number((db.prepare(`SELECT COUNT(*) AS c FROM ${ident(name)} WHERE ${ident(col)} IS NOT NULL AND ${ident(col)} <> ?`).get(user.id) as {c:number}).c);
        if (before > 0) checks.push({table:name,col,before});
      }
    }
    // Never reset attachment metadata which belongs to a shared workspace or another
    // account's note. Binary objects are intentionally untouched (even when deduplicated).
    const unsafeAttachment = db.prepare(`SELECT 1 FROM attachments a
      LEFT JOIN notes n ON n.id = a.noteId
      WHERE a.userId = ? AND (a.workspaceId IS NOT NULL OR n.id IS NULL OR n.userId IS NOT ? OR n.workspaceId IS NOT NULL)
      LIMIT 1`).get(user.id, user.id);
    if (unsafeAttachment) throw new Error("Cross-account attachment scope; reset refused");
    // Reference rows have no owner column of their own. Protect references and
    // media variants in another account before cascades can erase or detach them.
    const unsafeReference = db.prepare(`SELECT 1 FROM attachments a
      WHERE a.userId = ? AND (
        EXISTS (SELECT 1 FROM attachment_references r JOIN notes n ON n.id = r.noteId
          WHERE r.attachmentId = a.id AND (n.userId IS NOT a.userId OR n.workspaceId IS NOT NULL))
        OR EXISTS (SELECT 1 FROM notes n WHERE (n.userId IS NOT a.userId OR n.workspaceId IS NOT NULL)
          AND instr(lower(n.content), lower('/api/attachments/' || a.id)) > 0)
        OR EXISTS (SELECT 1 FROM mindmaps m WHERE (m.userId IS NOT a.userId OR m.workspaceId IS NOT NULL)
          AND instr(m.data, a.id) > 0)
        OR EXISTS (SELECT 1 FROM attachment_media_variants v JOIN attachments other
          ON (v.sourceAttachmentId = a.id AND other.id = v.variantAttachmentId)
          OR (v.variantAttachmentId = a.id AND other.id = v.sourceAttachmentId)
          WHERE other.userId IS NOT a.userId OR other.workspaceId IS NOT NULL)
      ) LIMIT 1`).get(user.id);
    if (unsafeReference) throw new Error("Cross-account attachment reference; reset refused");

    // Only the scheduled, guarded demo reset may release its own retention marker.
    // This is part of the same transaction as the identity deletion and rollback guard.
    // Do not drop/disable the global retention trigger or touch any other owner.
    db.prepare(`UPDATE attachments SET trashedAt = NULL
      WHERE userId = ? AND workspaceId IS NULL AND trashedAt IS NOT NULL
        AND noteId IN (SELECT id FROM notes WHERE userId = ? AND workspaceId IS NULL)`)
      .run(user.id, user.id);
    const removed = db.prepare("DELETE FROM users WHERE id = ? AND username = 'demo' AND role = 'user' AND isDemo = 1 AND isDisabled = 0").run(user.id);
    if (removed.changes !== 1) throw new Error("Demo identity changed; reset refused");
    for (const {table,col,before} of checks) {
      const after = Number((db.prepare(`SELECT COUNT(*) AS c FROM ${ident(table)} WHERE ${ident(col)} IS NOT NULL AND ${ident(col)} <> ?`).get(user.id) as {c:number}).c);
      if (after !== before) throw new Error(`Cross-account cascade detected: ${table}.${col}`);
    }
    db.prepare(`INSERT INTO users (id,username,passwordHash,role,displayName,isDemo,mustChangePassword) VALUES (?, 'demo', ?, 'user', 'Demo', 1, 0)`)
      .run(uuid(), createHash("sha256").update("demo123456").digest("hex"));
    kv.put(MARKER, day);
    invalidateUserAuthCache(user.id);
    return { status: "reset", day };
  })();
  return result;
}
