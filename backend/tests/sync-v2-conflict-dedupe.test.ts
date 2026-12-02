import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import Database from "better-sqlite3";
import { Hono } from "hono";

import { getDb, getDbPath } from "../src/db/schema";
import { syncConflictOneOpenPerEntityMigration } from "../src/db/syncConflictOneOpenPerEntityMigration";
import { ensureNormalizedSearchFts } from "../src/lib/searchIndex";
import { installNotebookTreeIntegrityGuards } from "../src/runtime/notebook-tree-hardening";
import syncV2Routes from "../src/routes/sync-v2";
import { runBootstrap } from "../src/sync/bootstrap";
import { recordConflict, resolveConflict } from "../src/sync/conflict";
import { ensureDevice } from "../src/sync/device";
import { SyncEngine } from "../src/sync/engine";
import { enqueueMutation } from "../src/sync/outbox";
import { createProfile, switchActiveProfile } from "../src/sync/profile";
import { SyncRemoteClient, type FetchLike } from "../src/sync/remote";

const NAS_USER = `nas-${randomUUID()}`;
const WIN_USER = `win-${randomUUID()}`;
const SERVER_URL = "http://nas-conflict-dedupe.test";
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-conflict-dedupe-"));
let templatePath = "";
let nas: Database.Database;
let nasApp: Hono;
const opened: Database.Database[] = [];

before(() => {
  process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";
  nas = getDb();
  installNotebookTreeIntegrityGuards(nas);
  nas.pragma("wal_checkpoint(TRUNCATE)");
  templatePath = path.join(tmpDir, "template.db");
  fs.copyFileSync(getDbPath(), templatePath);
  nas.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(NAS_USER, NAS_USER);
  nasApp = new Hono();
  nasApp.use("*", async (c, next) => {
    c.req.raw.headers.set("X-User-Id", NAS_USER);
    await next();
  });
  nasApp.route("/api/sync/v2", syncV2Routes);
});

after(() => {
  for (const db of opened) {
    try { db.close(); } catch { /* ignore */ }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const nasFetch: FetchLike = async (url, init) => {
  const target = new URL(url);
  return await nasApp.request(`${target.pathname}${target.search}`, {
    method: init?.method,
    headers: init?.headers,
    body: init?.body,
  }) as never;
};

function openWinDb(label: string): Database.Database {
  const file = path.join(tmpDir, `${label}-${randomUUID().slice(0, 8)}.db`);
  fs.copyFileSync(templatePath, file);
  const db = new Database(file);
  db.pragma("foreign_keys = ON");
  ensureNormalizedSearchFts(db);
  installNotebookTreeIntegrityGuards(db);
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(WIN_USER, WIN_USER);
  opened.push(db);
  return db;
}

function openConflicts(db: Database.Database, entityId?: string) {
  return db.prepare(`
    SELECT id, entityType, entityId, localPayload, remotePayload, localVersion, remoteVersion, basePayload, createdAt
    FROM sync_conflicts WHERE status = 'unresolved' ${entityId ? "AND entityId = ?" : ""}
    ORDER BY createdAt ASC, rowid ASC
  `).all(...(entityId ? [entityId] : [])) as Array<{
    id: string; entityType: string; entityId: string; localPayload: string | null; remotePayload: string | null;
    localVersion: number | null; remoteVersion: number | null; basePayload: string | null; createdAt: string;
  }>;
}

test("DCC-004: 本机修改卡在待上传队列时，云端反复改同一目录，冲突台账只保留一条并显示最新云端内容", async () => {
  const notebookId = randomUUID();
  nas.prepare(`INSERT INTO notebooks (id, userId, name, icon, sortOrder) VALUES (?, ?, '共享目录', '📒', 0)`)
    .run(notebookId, NAS_USER);

  const win = openWinDb("win-stuck-notebook");
  const profile = createProfile(win, { name: "NAS", serverUrl: SERVER_URL, remoteUserId: NAS_USER });
  switchActiveProfile(win, profile.id);
  const device = ensureDevice(win, { profileId: profile.id, platform: "win32" });
  const client = () => new SyncRemoteClient({ serverUrl: SERVER_URL, token: "t" }, { fetchImpl: nasFetch });
  const boot = await runBootstrap({ db: win, profileId: profile.id, deviceId: device.id, userId: WIN_USER, client: client() });
  assert.equal(boot.status, "ready");

  const engine = new SyncEngine({
    db: win, profileId: profile.id, deviceId: device.id, userId: WIN_USER, client: client(), intervalMs: 0,
  });
  try {
    assert.equal((await engine.syncOnce()).lastError, null);

    // 本机改了目录，但父目录在服务器上不存在：服务器每轮都拒收，这条修改一直留在待上传队列。
    enqueueMutation(win, {
      profileId: profile.id, deviceId: device.id, entityType: "notebook", entityId: notebookId,
      operation: "upsert", payload: { id: notebookId, parentId: randomUUID(), name: "本机改名", icon: "📒", sortOrder: 0 },
    });

    for (const name of ["云端改名 1", "云端改名 2", "云端改名 3"]) {
      nas.prepare("UPDATE notebooks SET name = ?, updatedAt = datetime('now') WHERE id = ?").run(name, notebookId);
      await engine.syncOnce();
    }

    const rows = openConflicts(win, notebookId);
    assert.equal(rows.length, 1, `同一目录不应重复登记冲突，实际 ${rows.length} 条`);
    assert.equal(JSON.parse(rows[0].remotePayload!).name, "云端改名 3", "待处理冲突应显示最新的云端内容");
    assert.equal(
      (win.prepare(`SELECT COUNT(*) AS n FROM sync_outbox WHERE entityId = ? AND status IN ('pending','failed')`)
        .get(notebookId) as { n: number }).n,
      1,
      "本机修改仍保留在待上传队列",
    );
  } finally {
    engine.stop();
  }
});

test("DCC-004: recordConflict 对同一实体复用待处理记录，只替换带来内容的一侧；已解决后再冲突另起一条", () => {
  const win = openWinDb("win-record");
  const profile = createProfile(win, { name: "NAS", serverUrl: SERVER_URL, remoteUserId: NAS_USER });
  const entityId = randomUUID();

  const first = recordConflict(win, {
    profileId: profile.id, entityType: "note", entityId, localVersion: 3,
    localPayload: { title: "本机 1" }, remotePayload: { title: "云端 1" }, remoteVersion: 4,
    basePayload: { title: "基线" },
  });
  const second = recordConflict(win, {
    profileId: profile.id, entityType: "note", entityId, remotePayload: { title: "云端 2" }, remoteVersion: 5,
  });
  const third = recordConflict(win, {
    profileId: profile.id, entityType: "note", entityId, localVersion: 6, localPayload: { title: "本机 2" },
    basePayload: { title: "更晚的基线" },
  });
  assert.equal(second, first);
  assert.equal(third, first);
  const [row] = openConflicts(win, entityId);
  assert.deepEqual(
    [JSON.parse(row.localPayload!).title, row.localVersion, JSON.parse(row.remotePayload!).title, row.remoteVersion,
      JSON.parse(row.basePayload!).title],
    ["本机 2", 6, "云端 2", 5, "基线"],
  );

  const otherScope = recordConflict(win, {
    profileId: profile.id, scopeKey: "workspace:w1", entityType: "note", entityId, localPayload: { title: "工作区" },
  });
  assert.notEqual(otherScope, first, "不同 Scope 的同一 ID 是不同实体");

  resolveConflict(win, first);
  const reopened = recordConflict(win, {
    profileId: profile.id, entityType: "note", entityId, remotePayload: { title: "云端 3" },
  });
  assert.notEqual(reopened, first, "已解决的冲突不再复用，新冲突另起一条");
});

test("DCC-004: v155 迁移把同一实体堆积的待处理冲突合并成一条，不同内容的旧记录留在已解决历史", () => {
  const win = openWinDb("win-migration");
  const profile = createProfile(win, { name: "NAS", serverUrl: SERVER_URL, remoteUserId: NAS_USER });
  const insert = win.prepare(`
    INSERT INTO sync_conflicts (id, profileId, scopeKey, entityType, entityId, localVersion, remoteVersion,
      basePayload, localPayload, remotePayload, status, createdAt, resolvedAt)
    VALUES (?, ?, 'personal', ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, NULL)
  `);
  const guide = "onboarding-v1-ffe74cfb-050f-4b49-9a1a-52935cef9822-root";
  const local1 = JSON.stringify({ id: guide, name: "Nowen Note 使用指南 / Guide", isExpanded: 1 });
  const local2 = JSON.stringify({ id: guide, name: "Nowen Note 使用指南 / Guide", isExpanded: 0 });
  const remote = JSON.stringify({ id: guide, name: "云端指南" });
  // 1.6.3 首次同步每重试一轮记一遍：内容相同的一大串，中间用户折叠过一次目录，最后一次拉到了云端内容。
  for (let i = 0; i < 40; i += 1) {
    insert.run(randomUUID(), profile.id, "notebook", guide, local1, null, "unresolved", `2026-12-01 10:00:${String(i).padStart(2, "0")}`);
  }
  insert.run(randomUUID(), profile.id, "notebook", guide, local2, null, "unresolved", "2026-12-01 10:01:00");
  insert.run(randomUUID(), profile.id, "notebook", guide, null, remote, "unresolved", "2026-12-01 10:02:00");
  const resolvedId = randomUUID();
  insert.run(resolvedId, profile.id, "notebook", guide, local1, null, "resolved", "2026-11-30 09:00:00");
  for (let i = 0; i < 3; i += 1) {
    insert.run(randomUUID(), profile.id, "note_tag", "n1:t1", JSON.stringify({ noteId: "n1", tagId: "t1" }), null, "unresolved", "2026-12-01 11:00:00");
  }
  const single = randomUUID();
  insert.run(single, profile.id, "tag", "tag-1", JSON.stringify({ name: "标签" }), null, "unresolved", "2026-12-01 12:00:00");

  win.transaction(() => syncConflictOneOpenPerEntityMigration.up(win))();

  const guideOpen = openConflicts(win, guide);
  assert.equal(guideOpen.length, 1);
  assert.equal(guideOpen[0].localPayload, local2, "本机一侧取最近一次的内容");
  assert.equal(guideOpen[0].remotePayload, remote, "云端一侧沿用拉到的内容");
  assert.equal(guideOpen[0].createdAt, "2026-12-01 10:00:00", "发生时间取最早一条");
  const history = win.prepare(`SELECT id, localPayload FROM sync_conflicts WHERE entityId = ? AND status = 'resolved'`)
    .all(guide) as Array<{ id: string; localPayload: string }>;
  assert.deepEqual(
    history.map((row) => row.id === resolvedId ? "原有已解决" : row.localPayload).sort(),
    ["原有已解决", local1].sort(),
    "内容不同的旧记录只保留一条到已解决历史，原有历史不动",
  );
  assert.equal(openConflicts(win, "n1:t1").length, 1);
  assert.equal(openConflicts(win, "tag-1")[0]?.id, single, "只有一条的冲突原样保留");
  assert.equal(
    (win.prepare("SELECT COUNT(*) AS n FROM sync_conflicts").get() as { n: number }).n,
    1 + 2 + 1 + 1,
  );
});
