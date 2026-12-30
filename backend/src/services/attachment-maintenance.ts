import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Context } from "hono";
import { getDb } from "../db/schema";
import { isAutoCleanupProtectedSource } from "../lib/attachmentUploadSource";
import { extractAttachmentIdsFromContent } from "../lib/attachmentRefs";
import { attachmentsKeptFromCleanup } from "./attachment-deletion-safety";
import { getAttachmentsDir, maintenanceStorage } from "./attachment-storage";
import { deleteThumbnailsFor } from "./thumbnails";

type Storage = ReturnType<typeof maintenanceStorage>;
type Remote = Awaited<ReturnType<Storage["inspect"]>>;
type Options = {
  user: string;
  admin: boolean;
  graceHours: number;
  disk: boolean;
  content: boolean;
};
type Row = {
  id: string;
  userId: string;
  noteId: string;
  workspaceId: string | null;
  path: string;
  filename: string;
  mimeType: string;
  size: number;
  hash: string | null;
  noteTitle: string | null;
  createdAt: string;
  uploadSource: string | null;
  trashedAt: string | null;
  missingNote: number;
  remoteOnly: number | null;
  remoteConfirmed: number | null;
  status: string | null;
  createdMs: number | null;
};
type Local = { size: number; modified: number; identity: string };
type Group = { path: string; rows: Row[]; local?: Local; release: boolean; retry?: string };
class Changed extends Error {}
export function maintenanceError(c: Context, error: unknown) {
  if (error instanceof Changed)
    return c.json({ code: "CLEANUP_CHANGED", error: "清理清单已变化或缺少确认，请重新扫描并核对。" }, 409);
  return c.json(
    { code: "MAINTENANCE_INCOMPLETE", error: "附件检查或清理未完成，请检查存储权限和连接，重新扫描后重试。" },
    503,
  );
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const canonical = (p: string) => p.replaceAll("\\", "/").toLowerCase();
const managed = /^(?:\d{4}\/\d{2}\/)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[a-z0-9]+$/i;
const validPath = (p: string) =>
  !!p && !p.includes("\\") && !p.includes(":") && p.split("/").every((s) => s && s !== "." && s !== "..");
const pending = (r: Row) => !!r.remoteOnly || !r.path || r.path.startsWith("pending-sync:");
function localFile(p: string): Local | undefined {
  const target = path.join(getAttachmentsDir(), p);
  const info = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile()) throw new Error("Expected an ordinary attachment file");
  return {
    size: info.size,
    modified: info.mtimeMs,
    identity: [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":"),
  };
}

// Do not follow symlinks or assume an unreadable subtree is empty.
function inventory() {
  const files = new Map<string, Local>();
  const root = getAttachmentsDir();
  const stat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return files;
  if (!stat.isDirectory()) throw new Error("Invalid attachment directory");
  function visit(prefix: string) {
    for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const p = prefix + entry.name;
      if (entry.isDirectory()) visit(p + "/");
      else if (entry.isFile()) {
        const info = localFile(p);
        if (info) files.set(p, info);
      }
    }
  }
  visit("");
  return files;
}

function reservedPaths() {
  const db = getDb();
  const paths = new Set<string>();
  for (const row of db
    .prepare(
      "SELECT path FROM task_attachments UNION SELECT path FROM note_template_attachments UNION SELECT path FROM diary_attachments",
    )
    .all() as { path: string }[])
    if (row.path) paths.add(canonical(row.path));
  // Include archived queues and all sides of conflicts, even when recovery data
  // references a shared path whose basename differs from the attachment ID.
  const sources = [
    "SELECT payload FROM sync_outbox WHERE entityType='note' AND operation='delete'",
    "SELECT payload FROM sync_outbox_legacy_unbound WHERE entityType='note' AND operation='delete'",
    ...["localPayload", "remotePayload", "basePayload"].map(
      (col) => "SELECT " + col + " AS payload FROM sync_conflicts WHERE entityType='note'",
    ),
  ];
  for (const sql of sources) {
    for (const { payload } of db.prepare(sql).iterate() as Iterable<{ payload: string | null }>) {
      if (!payload) continue;
      const items = JSON.parse(payload)?._deletionRecovery?.attachments;
      if (items) for (const item of items) if (item.path) paths.add(canonical(item.path));
    }
  }
  for (const job of db.prepare("SELECT attachments FROM sync_note_deletion_cleanup").all() as {
    attachments: string;
  }[]) {
    for (const item of JSON.parse(job.attachments)) paths.add(canonical(item.path));
  }
  return paths;
}

function collect(opts: Options, storage: Storage) {
  const db = getDb();
  const me = db.prepare("SELECT role FROM users WHERE id=?").get(opts.user) as { role: string } | undefined;
  if (opts.user && (!me || (me.role === "admin") !== opts.admin)) throw new Changed();
  const rows = db
    .prepare(
      `SELECT a.id,a.userId,a.noteId,a.workspaceId,a.path,a.filename,a.mimeType,a.size,a.hash,
      a.createdAt,a.uploadSource,a.trashedAt,n.title AS noteTitle,n.id IS NULL AS missingNote,
      s.remoteOnly,s.remoteConfirmed,s.status,ROUND((julianday(a.createdAt)-2440587.5)*86400000) AS createdMs
    FROM attachments a LEFT JOIN notes n ON n.id=a.noteId LEFT JOIN attachment_sync_state s ON s.attachmentId=a.id ORDER BY a.id`,
    )
    .all() as Row[];
  const reserved = reservedPaths();
  const known = new Map<string, number>();
  const protectedIds = new Set<string>();
  for (const { id } of db
    .prepare(
      `SELECT entityId AS id FROM sync_outbox WHERE entityType='attachment'
    UNION SELECT entityId FROM sync_conflicts WHERE entityType='attachment'
    UNION SELECT entityId FROM sync_outbox_legacy_unbound WHERE entityType='attachment'`,
    )
    .all() as { id: string }[])
    protectedIds.add(id);
  const cutoff = opts.graceHours === 0 ? Infinity : Date.now() - opts.graceHours * 3600000;
  const candidates: Row[] = [];
  for (const r of rows) {
    const key = canonical(r.path);
    known.set(key, (known.get(key) || 0) + 1);
    if (
      !opts.content ||
      (!opts.admin && r.userId !== opts.user) ||
      r.trashedAt !== null ||
      isAutoCleanupProtectedSource(r.uploadSource) ||
      r.createdMs == null ||
      r.createdMs > cutoff ||
      pending(r) ||
      !validPath(r.path) ||
      protectedIds.has(r.id) ||
      reserved.has(key) ||
      (r.status === "synced" && !r.remoteConfirmed) ||
      (r.status && !["local", "synced"].includes(r.status))
    )
      continue;
    candidates.push(r);
  }
  const files = storage.runtime ? new Map<string, Local>() : inventory();
  const diskIds = new Map<string, string>();
  if (opts.disk && opts.admin) {
    const registered = new Set(rows.map((r) => r.id.toLowerCase()));
    for (const [p, local] of files) {
      if (!managed.test(p) || local.modified > cutoff || known.has(canonical(p)) || reserved.has(canonical(p)))
        continue;
      const id = path.basename(p).split(".")[0].toLowerCase();
      if (!registered.has(id) && !protectedIds.has(id)) diskIds.set(p, id);
    }
  }
  const keep = attachmentsKeptFromCleanup(db, [...candidates.map((r) => r.id), ...diskIds.values()]);
  const grouped = new Map<string, Group>();
  for (const r of candidates) {
    if (keep.has(r.id)) continue;
    const group = grouped.get(r.path) || { path: r.path, rows: [] as Row[], release: false };
    group.rows.push(r);
    grouped.set(r.path, group);
  }

  for (const group of grouped.values()) {
    group.local = files.get(group.path);
    group.release = known.get(canonical(group.path)) === group.rows.length;
  }
  const jobs = db
    .prepare(
      "SELECT path,identity,ownerId,adminOnly FROM attachment_cleanup_pending WHERE storage=? ORDER BY path",
    )
    .all(storage.key) as { path: string; identity: string; ownerId: string; adminOnly: number }[];
  for (const job of jobs) {
    const key = canonical(job.path);
    if (
      opts.content &&
      !known.has(key) &&
      !reserved.has(key) &&
      validPath(job.path) &&
      (opts.admin || (!job.adminOnly && job.ownerId === opts.user))
    ) {
      grouped.set(job.path, { path: job.path, rows: [], release: true, retry: job.identity });
    }
    reserved.add(key);
  }
  for (const [p, id] of diskIds) {
    if (!reserved.has(canonical(p)) && !keep.has(id))
      grouped.set(p, { path: p, local: files.get(p), rows: [], release: true });
  }
  const groups = [...grouped.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { rows, files, groups, version: digest([opts, storage.key, groups]) };
}

type Snapshot = ReturnType<typeof collect>;
async function inspect(snapshot: Snapshot, storage: Storage, all: boolean, verify: boolean) {
  const remote = new Map<string, Remote>();
  if (!storage.remote) return remote;
  const paths = new Set(snapshot.groups.filter((g) => g.release && (g.rows.length || g.retry)).map((g) => g.path));
  if (all) for (const r of snapshot.rows) if (!pending(r) && validPath(r.path)) paths.add(r.path);
  const iter = paths.values();
  await Promise.all(
    Array.from({ length: Math.min(6, paths.size) }, async () => {
      for (const p of iter) remote.set(p, await storage.inspect(p, verify));
    }),
  );
  // A new object at an old key is never covered by a failed deletion. Keep
  // the receipt separate without blocking health checks or unrelated cleanups.
  snapshot.groups = snapshot.groups.filter(
    (g) => !g.retry || !remote.get(g.path) || remote.get(g.path)?.identity === g.retry,
  );
  return remote;
}

// Size and modification time alone are ambiguous on coarse timestamp filesystems.
// Hash only local files that would actually be unlinked, outside the write lock.
async function revision(snapshot: Snapshot, remote: Map<string, Remote>) {
  const identities = [];
  for (const group of snapshot.groups) {
    let hash: string | undefined;
    if (group.release && group.local) {
      try {
        hash = await localHash(group.path);
      } catch (error: any) {
        if (error.code === "ENOENT") throw new Changed();
        throw error;
      }
      if (localFile(group.path)?.identity !== group.local.identity) throw new Changed();
    }
    identities.push([group.path, hash, remote.get(group.path)?.identity]);
  }
  return digest([snapshot.version, identities]);
}

function summary(groups: Group[], remote: Map<string, Remote>, opts: Options, dryRun: boolean) {
  const stats = {
    success: true,
    dryRun,
    graceHours: opts.graceHours,
    dbOrphansRemoved: 0,
    dbOrphanFilesRemoved: 0,
    dbOrphanBytes: 0,
    contentOrphansRemoved: 0,
    contentOrphanFilesRemoved: 0,
    contentOrphanBytes: 0,
    diskOrphansRemoved: 0,
    diskOrphanBytes: 0,
    diskScanSkipped: !opts.admin,
    totalFreedBytes: 0,
    totalRemovedItems: 0,
  };
  for (const g of groups) {
    const dbCount = g.rows.filter((r) => r.missingNote).length;
    const count = g.rows.length;
    stats.dbOrphansRemoved += dbCount;
    stats.contentOrphansRemoved += count - dbCount;
    if (!count) stats.diskOrphansRemoved++;
    stats.totalRemovedItems += count || 1;
    if (!g.release) continue;
    const object = remote.get(g.path);
    const size = (g.local?.size ?? 0) + (object?.size ?? 0);
    const physical = Number(!!g.local) + Number(!!object);
    stats.totalFreedBytes += size;
    if (!count) stats.diskOrphanBytes += size;
    else if (dbCount) {
      stats.dbOrphanBytes += size;
      stats.dbOrphanFilesRemoved += physical;
    } else {
      stats.contentOrphanBytes += size;
      stats.contentOrphanFilesRemoved += physical;
    }
  }
  return stats;
}

function report(snapshot: Snapshot, remote: Map<string, Remote>, opts: Options) {
  const dbOrphans = [],
    contentOrphans: { id: string; filename: string; bytes: number; noteId: string; createdAt: string }[] = [];
  for (const g of snapshot.groups) {
    const bytes = g.release ? (g.local?.size ?? 0) + (remote.get(g.path)?.size ?? 0) : 0;
    if (!g.rows.length) dbOrphans.push({ filename: g.path, bytes });
    g.rows.forEach((r, i) =>
      contentOrphans.push({
        id: r.id,
        filename: r.path,
        bytes: i ? 0 : bytes,
        noteId: r.noteId,
        createdAt: r.createdAt,
      }),
    );
  }
  const totalAttachmentBytes = [...snapshot.files.values(), ...remote.values()].reduce(
    (total, info) => total + (info?.size ?? 0),
    0,
  );
  return {
    dbOrphans,
    contentOrphans,
    reclaimableBytes: summary(snapshot.groups, remote, opts, true).totalFreedBytes,
    totalAttachmentBytes,
    graceHours: opts.graceHours,
  };
}

function fullScope(user: string, graceHours: number): Options {
  return { user, admin: true, graceHours, disk: true, content: true };
}

export async function scanOrphanAttachments(graceHours = 24, user = "") {
  const opts = fullScope(user, graceHours),
    storage = maintenanceStorage();
  const snapshot = collect(opts, storage);
  return report(snapshot, await inspect(snapshot, storage, true, false), opts);
}

async function localHash(p: string) {
  const hash = createHash("sha256");
  const handle = await fs.promises.open(
    path.join(getAttachmentsDir(), p),
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
  );
  for await (const part of handle.createReadStream()) hash.update(part);
  return hash.digest("hex");
}

export async function scanAttachmentHealth(graceHours: number, user: string) {
  const db = getDb(),
    opts = fullScope(user, graceHours),
    storage = maintenanceStorage();
  const snapshot = collect(opts, storage);
  const remote = await inspect(snapshot, storage, true, true);
  const orphans = report(snapshot, remote, opts);
  const ids = new Set(snapshot.rows.map((r) => r.id.toLowerCase()));
  const refs = new Map<string, number>();
  const danglingReferences = [];
  const notes = db
    .prepare("SELECT id,title,content,isTrashed FROM notes WHERE content<>''")
    .iterate() as Iterable<{ id: string; title: string; content: string; isTrashed: number }>;
  for (const n of notes) {
    for (const id of extractAttachmentIdsFromContent(n.content)) {
      refs.set(id, (refs.get(id) || 0) + 1);
      if (!ids.has(id))
        danglingReferences.push({ attachmentId: id, noteId: n.id, noteTitle: n.title, isTrashed: !!n.isTrashed });
    }
  }
  const missingPhysicalFiles = [],
    corruptFiles = [],
    pendingAttachments = [];
  const byPath = new Map<string, string[]>(),
    hashes = new Map<string, string>();
  for (const row of snapshot.rows) {
    const { id, noteId, noteTitle, path: p, filename, mimeType, size, createdAt } = row;
    const issue = {
      id,
      noteId,
      noteTitle,
      path: p,
      filename,
      mimeType,
      size,
      createdAt,
      referencedBy: refs.get(id.toLowerCase()) || 0,
    };
    if (pending(row)) {
      pendingAttachments.push(issue);
      continue;
    }
    const list = byPath.get(p) ?? [];
    list.push(id);
    byPath.set(p, list);
    const object = remote.get(p),
      local = snapshot.files.get(p);
    if (!object && !local) {
      missingPhysicalFiles.push(issue);
      continue;
    }
    const actual = object?.size ?? local!.size;
    let mismatch = actual !== size;
    if (!mismatch && row.hash && /^[a-f0-9]{64}$/i.test(row.hash)) {
      if (!hashes.has(p)) hashes.set(p, object?.hash || (await localHash(p)));
      mismatch = hashes.get(p) !== row.hash.toLowerCase();
    }
    if (mismatch) corruptFiles.push({ ...issue, actualSize: actual });
  }
  const sharedPhysicalFiles = [...byPath]
    .filter(([, ids]) => ids.length > 1)
    .map(([path, attachmentIds]) => ({
      path,
      attachmentIds,
      count: attachmentIds.length,
      bytes: remote.get(path)?.size ?? snapshot.files.get(path)?.size ?? 0,
    }));
  return {
    ok: !(
      missingPhysicalFiles.length ||
      corruptFiles.length ||
      pendingAttachments.length ||
      danglingReferences.length
    ),
    totalAttachments: snapshot.rows.length,
    totalPhysicalFiles: snapshot.files.size + [...remote.values()].filter(Boolean).length,
    totalAttachmentBytes: orphans.totalAttachmentBytes,
    missingPhysicalFiles,
    corruptFiles,
    pendingAttachments,
    danglingReferences,
    sharedPhysicalFiles,
    orphans,
    checkedAt: new Date().toISOString(),
  };
}

// Keep the original inode until SQLite commits, including deferred foreign key
// checks. A copy is only needed on filesystems without hard links. Never replace
// a file that appeared at the original path while rolling back.
function preserveFile(source: string, target: string) {
  try {
    fs.linkSync(source, target);
  } catch (err: any) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"].includes(err.code)) throw err;
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  }
}

// The database is authoritative for eligibility. No await between the final
// snapshot under the SQLite write lock and claiming the approved rows.
function claim(snapshot: Snapshot, storage: Storage, opts: Options, remote: Map<string, Remote>) {
  const db = getDb();
  const remove = db.prepare("DELETE FROM attachments WHERE id=? AND path=?");
  const enqueue = db.prepare(
    `INSERT INTO attachment_cleanup_pending(storage,path,ownerId,adminOnly,identity) VALUES(?,?,?,?,?)
     ON CONFLICT(storage,path) DO UPDATE SET ownerId=excluded.ownerId,adminOnly=excluded.adminOnly,identity=excluded.identity`,
  );

  const backups = new Map<string, string>();
  const apply = (g: Group) => {
    if (g.retry) return;
    for (const row of g.rows) {
      if (remove.run(row.id, row.path).changes !== 1) throw new Changed();
    }
    if (!g.release) return;
    if (db.prepare("SELECT 1 FROM attachments WHERE path=? LIMIT 1").get(g.path)) throw new Changed();
    const object = remote.get(g.path);
    if (object) enqueue.run(storage.key, g.path, opts.user, Number(opts.admin), object.identity);
    if (g.local) {
      if (localFile(g.path)?.identity !== g.local.identity) throw new Changed();
      const target = path.join(getAttachmentsDir(), g.path);
      const backup = path.join(
        path.dirname(target),
        ".nowen-cleanup-" + randomUUID() + "-" + path.basename(target),
      );
      preserveFile(target, backup);
      backups.set(target, backup);
      fs.unlinkSync(target);
    }
  };
  let committedAll = false;
  try {
    db.transaction(() => {
      if (maintenanceStorage().key !== storage.key || collect(opts, storage).version !== snapshot.version)
        throw new Changed();
      for (const g of snapshot.groups) {
        apply(g);
      }
    }).immediate();
    committedAll = true;
  } finally {
    let failed = false;
    for (const [target, backup] of backups) {
      try {
        if (!committedAll && !fs.existsSync(target)) preserveFile(backup, target);
        fs.unlinkSync(backup);
      } catch {
        failed = true;
      }
    }
    if (failed) throw new Error("Attachment rollback or staging cleanup incomplete");
  }
  for (const g of snapshot.groups) for (const row of g.rows) deleteThumbnailsFor(getAttachmentsDir(), row.id);
}

async function finishObjects(groups: Group[], storage: Storage, remote: Map<string, Remote>) {
  const db = getDb();
  for (const g of groups) {
    const identity = g.retry || remote.get(g.path)?.identity;
    if (!identity || !g.release) continue;
    const safe = () =>
      storage.key === maintenanceStorage().key &&
      !!db
        .prepare("SELECT 1 FROM attachment_cleanup_pending WHERE storage=? AND path=? AND identity=?")
        .get(storage.key, g.path, identity) &&
      !reservedPaths().has(canonical(g.path)) &&
      !db
        .prepare("SELECT 1 FROM attachments WHERE lower(replace(path,char(92),'/'))=? LIMIT 1")
        .get(canonical(g.path));
    if (!safe()) throw new Changed();
    if (!(await storage.remove(g.path, identity, safe))) remote.set(g.path, null);
    db.prepare("DELETE FROM attachment_cleanup_pending WHERE storage=? AND path=? AND identity=?").run(
      storage.key,
      g.path,
      identity,
    );
  }
}

export async function cleanupRequest(c: Context, legacy = false) {
  const user = c.req.header("X-User-Id") || "";
  const me = getDb().prepare("SELECT role FROM users WHERE id=?").get(user) as { role: string } | undefined;
  if (!me) return c.json({ error: "未授权" }, 401);
  const admin = me.role === "admin";
  if (legacy && !admin) return c.json({ error: "仅管理员可操作" }, 403);
  const body = await c.req.json().catch(() => null);
  const mode = c.req.query("dryRun");
  if (!legacy && mode !== undefined && mode !== "1" && mode !== "0")
    return c.json({ error: "无效的清理模式" }, 400);
  const dryRun = legacy ? body?.dryRun !== false : mode === "1";
  if (!dryRun && typeof body?.revision !== "string") return maintenanceError(c, new Changed());
  const kinds = legacy ? body?.kinds : undefined;
  if (
    kinds !== undefined &&
    (!Array.isArray(kinds) || !kinds.every((k) => k === "dbOrphans" || k === "contentOrphans"))
  )
    return c.json({ error: "无效的清理范围" }, 400);
  const grace = Number((legacy ? body?.graceHours : c.req.query("graceHours")) ?? 24);
  if (!Number.isFinite(grace) || grace < 0) return c.json({ error: "无效的保留时间" }, 400);
  const opts: Options = {
    user,
    admin,
    graceHours: grace,
    disk: admin && (!kinds || kinds.includes("dbOrphans")),
    content: !kinds || kinds.includes("contentOrphans"),
  };
  try {
    const storage = maintenanceStorage();
    const snapshot = collect(opts, storage);
    const remote = await inspect(snapshot, storage, legacy, false);
    const approved = await revision(snapshot, remote);
    if (!dryRun) {
      if (body.revision !== approved) throw new Changed();
      claim(snapshot, storage, opts, remote);
      await finishObjects(snapshot.groups, storage, remote);
    }
    const stats = summary(snapshot.groups, remote, opts, dryRun);
    if (!legacy) return c.json({ ...stats, revision: approved });
    return c.json({
      dryRun,
      revision: approved,
      scan: report(snapshot, remote, opts),
      removedFiles: dryRun
        ? 0
        : stats.dbOrphanFilesRemoved + stats.contentOrphanFilesRemoved + stats.diskOrphansRemoved,
      removedRows: dryRun ? 0 : stats.dbOrphansRemoved + stats.contentOrphansRemoved,
      freedBytes: dryRun ? 0 : stats.totalFreedBytes,
    });
  } catch (error) {
    return maintenanceError(c, error);
  }
}
