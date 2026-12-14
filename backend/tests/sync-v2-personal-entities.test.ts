import "./setup-db-isolation";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { getDb } from "../src/db/schema";
import { ensureKnowledgeTreeTables } from "../src/db/knowledgeTreeMigration";
import { applyMutation } from "../src/sync/apply";
import { applyRemoteChanges } from "../src/sync/applyLocal";
import { createProfile, switchActiveProfile } from "../src/sync/profile";
import { ensureDevice } from "../src/sync/device";
import { countPendingMutations, listPendingMutations } from "../src/sync/outbox";
import { SyncError } from "../src/sync/errors";
import { SYNC_ENTITY_TYPES } from "../src/sync/types";
import { runChangeFeedSuppressed } from "../src/sync/suppression";
import { runWithOutboxSuppressed } from "../src/sync/context";
import { readLocalState } from "../src/sync/bootstrap";
import { diaryAttachmentsRepository } from "../src/repositories";
import { generateNextRepeatedTask } from "../src/lib/taskRecurrence";

/**
 * 阶段 J：task / task_reminder / diary / mindmap 完整 Local-first 链路
 * （migration v90）。
 *
 * 每类实体必须走通七个环节，缺一即"只做了上传"：
 *   Local CRUD → Outbox → Push(Server Apply) → Change Feed
 *   → Pull(Local Apply) → Delete → Conflict
 */

const USER_ID = "personal-sync-user";

function db() {
  return getDb();
}

function resetAll(): void {
  // 顺序很重要：先清业务表（这些 DELETE 本身会触发 feed/outbox 触发器，
  // 把上一个测试的实体记成 delete 变更），再清同步表把这些副作用一并抹掉。
  // 反过来会让每个测试起始就带着上一个测试的残留变更。
  db().exec(`
    DELETE FROM task_reminders;
    DELETE FROM tasks;
    DELETE FROM diaries;
    DELETE FROM mindmaps;
    DELETE FROM notes;
    DELETE FROM notebooks;

    DELETE FROM sync_conflicts;
    DELETE FROM sync_outbox;
    DELETE FROM sync_applied_mutations;
    DELETE FROM sync_changes_v2;
    DELETE FROM sync_state;
    DELETE FROM sync_profile_devices;
    DELETE FROM sync_device_identity;
    DELETE FROM sync_devices;
    DELETE FROM sync_profiles;
  `);
  db().prepare(`
    INSERT OR IGNORE INTO users (id, username, passwordHash, createdAt, updatedAt)
    VALUES (?, ?, 'x', datetime('now'), datetime('now'))
  `).run(USER_ID, USER_ID);
}

/** 建立"已开启同步且基线就绪"状态，触发器才会写 Outbox。 */
function enableSync(): { profileId: string; deviceId: string } {
  const d = db();
  const profile = createProfile(d, { name: "srv", serverUrl: "http://p.test" });
  switchActiveProfile(d, profile.id);
  d.prepare(`
    UPDATE sync_profiles
       SET bootstrapStatus = 'ready', bootstrapReadyAt = datetime('now')
     WHERE id = ?
  `).run(profile.id);
  const device = ensureDevice(d, { profileId: profile.id, platform: "win32" });
  return { profileId: profile.id, deviceId: device.id };
}

function createTask(title = "写周报"): string {
  const id = randomUUID();
  db().prepare(`
    INSERT INTO tasks (id, userId, title, priority, createdAt, updatedAt)
    VALUES (?, ?, ?, 2, datetime('now'), datetime('now'))
  `).run(id, USER_ID, title);
  return id;
}

function createMindmap(title = "架构图"): string {
  const id = randomUUID();
  db().prepare(`
    INSERT INTO mindmaps (id, userId, title, data, createdAt, updatedAt)
    VALUES (?, ?, ?, '{"root":1}', datetime('now'), datetime('now'))
  `).run(id, USER_ID, title);
  return id;
}

function outboxFor(entityType: string): Array<{ entityId: string; operation: string; payload: string | null }> {
  return db().prepare(`
    SELECT entityId, operation, payload FROM sync_outbox
     WHERE entityType = ? ORDER BY createdAt ASC, rowid ASC
  `).all(entityType) as Array<{ entityId: string; operation: string; payload: string | null }>;
}

function feedFor(entityType: string): Array<{ entityId: string; operation: string }> {
  return db().prepare(`
    SELECT entityId, operation FROM sync_changes_v2
     WHERE entityType = ? ORDER BY sequence ASC
  `).all(entityType) as Array<{ entityId: string; operation: string }>;
}

// ===========================================================================
// 契约：实体类型已扩展
// ===========================================================================

test("四类个人实体已纳入同步实体范围", () => {
  for (const t of ["task", "task_reminder", "diary", "mindmap"]) {
    assert.ok(
      (SYNC_ENTITY_TYPES as readonly string[]).includes(t),
      `${t} 未纳入 SYNC_ENTITY_TYPES`,
    );
  }
});

test("首次同步可写入已删除根容器下的笔记和子目录", () => {
  resetAll();
  const d = db();
  // 复现运行期首次访问知识树：历史 base helper 会重建触发器，最终必须仍由
  // scope-aware 版本接管，不能覆盖 v85/v92 的修复。
  ensureKnowledgeTreeTables(d);
  const rootId = "__nowen_root_documents__:personal:remote-user";
  d.prepare(`
    INSERT INTO notebooks (id, userId, name, isDeleted, deletedAt, createdAt, updatedAt)
    VALUES (?, ?, '__NOWEN_ROOT_DOCUMENTS__', 1, datetime('now'), datetime('now'), datetime('now'))
  `).run(rootId, USER_ID);

  const noteId = randomUUID();
  const childId = randomUUID();
  assert.doesNotThrow(() => applyRemoteChanges(d, [
    {
      entityType: "note",
      entityId: noteId,
      operation: "upsert",
      payload: { notebookId: rootId, title: "远端根文档", content: "{}" },
    },
    {
      entityType: "notebook",
      entityId: childId,
      operation: "upsert",
      payload: { parentId: rootId, name: "远端回收站目录", isDeleted: true },
    },
  ], { userId: USER_ID }));

  const note = d.prepare("SELECT notebookId FROM notes WHERE id = ?").get(noteId) as { notebookId: string };
  const child = d.prepare("SELECT parentId FROM notebooks WHERE id = ?").get(childId) as { parentId: string };
  assert.equal(note.notebookId, rootId, "业务表仍保留根文档容器关系");
  assert.equal(child.parentId, rootId, "业务表仍保留已删除父子关系");

  const projected = d.prepare(`
    SELECT resourceType, parentId FROM knowledge_tree_nodes
    WHERE resourceId IN (?, ?) ORDER BY resourceType
  `).all(childId, noteId) as Array<{ resourceType: string; parentId: string | null }>;
  assert.deepEqual(projected, [
    { resourceType: "note", parentId: null },
    { resourceType: "notebook", parentId: null },
  ]);
});

test("note themeId 双向同步，并兼容不携带 themeId 的旧客户端", () => {
  resetAll();
  const d = db();
  const notebookId = randomUUID();
  const noteId = randomUUID();
  d.prepare(`
    INSERT INTO notebooks (id, userId, name, createdAt, updatedAt)
    VALUES (?, ?, '主题同步', datetime('now'), datetime('now'))
  `).run(notebookId, USER_ID);
  d.prepare(`
    INSERT INTO notes (
      id, userId, notebookId, title, content, contentText, contentFormat,
      themeId, version, createdAt, updatedAt
    ) VALUES (?, ?, ?, '主题笔记', '{}', '', 'tiptap-json',
              'nowen.theme-pack/sepia', 4, datetime('now'), datetime('now'))
  `).run(noteId, USER_ID, notebookId);

  const notePayload = {
    notebookId,
    title: "主题笔记",
    content: "{}",
    contentText: "",
    contentFormat: "tiptap-json",
  };
  applyMutation(d, {
    mutationId: randomUUID(),
    entityType: "note",
    entityId: noteId,
    operation: "upsert",
    userId: USER_ID,
    deviceId: "dev-theme",
    baseVersion: 4,
    payload: { ...notePayload, themeId: "acme.theme-pack/paper-v2" },
  });
  assert.equal(
    (d.prepare("SELECT themeId FROM notes WHERE id = ?").get(noteId) as { themeId: string }).themeId,
    "acme.theme-pack/paper-v2",
  );

  applyMutation(d, {
    mutationId: randomUUID(),
    entityType: "note",
    entityId: noteId,
    operation: "upsert",
    userId: USER_ID,
    deviceId: "dev-old",
    baseVersion: 5,
    payload: notePayload,
  });
  assert.equal(
    (d.prepare("SELECT themeId FROM notes WHERE id = ?").get(noteId) as { themeId: string }).themeId,
    "acme.theme-pack/paper-v2",
    "旧客户端 payload 缺少 themeId 时不得清空现有选择",
  );

  applyRemoteChanges(d, [{
    entityType: "note",
    entityId: noteId,
    operation: "upsert",
    payload: { ...notePayload, version: 6 },
  }], { userId: USER_ID });
  assert.equal(
    (d.prepare("SELECT themeId FROM notes WHERE id = ?").get(noteId) as { themeId: string }).themeId,
    "acme.theme-pack/paper-v2",
    "旧服务端下行 payload 缺少 themeId 时不得清空本地选择",
  );

  applyRemoteChanges(d, [{
    entityType: "note",
    entityId: noteId,
    operation: "upsert",
    payload: { ...notePayload, themeId: "nowen.theme-pack/midnight", version: 7 },
  }], { userId: USER_ID });
  assert.equal(
    (d.prepare("SELECT themeId FROM notes WHERE id = ?").get(noteId) as { themeId: string }).themeId,
    "nowen.theme-pack/midnight",
  );
});

// ===========================================================================
// task：Local CRUD → Outbox → Change Feed → Push → Pull → Delete → Conflict
// ===========================================================================

test("task 本地新增同时进入 Outbox 与 Change Feed", () => {
  resetAll();
  enableSync();
  const id = createTask("买牛奶");

  const out = outboxFor("task");
  assert.equal(out.length, 1, "本地新增必须进 Outbox（上行）");
  assert.equal(out[0].entityId, id);
  assert.equal(out[0].operation, "upsert");

  const feed = feedFor("task");
  assert.equal(feed.length, 1, "本地新增必须进 Change Feed（供其他设备下行）");
  assert.equal(feed[0].entityId, id);
});

test("task payload 完整携带业务字段，不丢截止日期与优先级", () => {
  resetAll();
  enableSync();
  const id = createTask("交报告");
  db().prepare(`
    UPDATE tasks SET dueDate = '2026-09-01', priority = 1, sortOrder = 7
     WHERE id = ?
  `).run(id);

  const out = outboxFor("task");
  const last = JSON.parse(out[out.length - 1].payload as string);
  assert.equal(last.dueDate, "2026-09-01");
  assert.equal(last.priority, 1);
  assert.equal(last.sortOrder, 7);
  // baseUpdatedAt 必须存在：它是冲突检测的唯一依据
  assert.ok(last.baseUpdatedAt, "UPDATE 必须携带 baseUpdatedAt");
});

test("task archive and details survive old-client upserts and local pull", () => {
  resetAll(); enableSync(); const id = createTask(); const archivedAt = new Date().toISOString();
  db().prepare("UPDATE tasks SET isCompleted=1,status='done',repeatRule='daily',repeatInterval=2,repeatEndCount=7,description='Keep details',dueAt='2026-10-13T18:00',archivedAt=? WHERE id=?").run(archivedAt,id);
  const out = outboxFor("task");const captured = JSON.parse(out[out.length-1].payload as string);
  assert.equal(captured.archivedAt,archivedAt);assert.equal(captured.description,"Keep details");assert.equal(captured.repeatRule,"daily");assert.equal(captured.repeatEndCount,7);
  applyMutation(db(),{mutationId:randomUUID(),entityType:"task",entityId:id,operation:"upsert",userId:USER_ID,deviceId:"old-client",payload:{title:"Old client rename",isCompleted:1}});
  const row = db().prepare("SELECT * FROM tasks WHERE id=?").get(id) as any;
  assert.equal(row.archivedAt,archivedAt);assert.equal(row.description,"Keep details");assert.equal(row.repeatInterval,2);assert.equal(row.repeatEndCount,7);assert.equal(row.dueAt,"2026-10-13T18:00");
  runWithOutboxSuppressed(() => runChangeFeedSuppressed(db(),() => applyRemoteChanges(db(),[{entityType:"task",entityId:id,operation:"upsert",payload:{title:"Old pull",isCompleted:1}}],{userId:USER_ID})));
  const pulled = db().prepare("SELECT * FROM tasks WHERE id=?").get(id) as any;
  assert.equal(pulled.archivedAt,archivedAt);assert.equal(pulled.description,"Keep details");assert.equal(pulled.repeatRule,"daily");assert.equal(pulled.repeatEndCount,7);
});

test("task 删除进入 Outbox，删除操作能同步到其他设备", () => {
  resetAll();
  enableSync();
  const id = createTask("临时任务");
  db().prepare("DELETE FROM tasks WHERE id = ?").run(id);

  const deletes = outboxFor("task").filter((r) => r.operation === "delete");
  assert.equal(deletes.length, 1, "删除必须进 Outbox，否则其他设备上永远删不掉");
  assert.equal(deletes[0].entityId, id);
});

test("task 服务端 apply 支持 upsert 与 delete", () => {
  resetAll();
  const id = randomUUID();
  applyMutation(db(), {
    mutationId: randomUUID(),
    entityType: "task",
    entityId: id,
    operation: "upsert",
    userId: USER_ID,
    deviceId: "dev-1",
    payload: { title: "远端任务", priority: 3, dueDate: "2026-10-01" },
  });
  const row = db().prepare("SELECT title, priority, dueDate FROM tasks WHERE id = ?")
    .get(id) as { title: string; priority: number; dueDate: string };
  assert.equal(row.title, "远端任务");
  assert.equal(row.priority, 3);
  assert.equal(row.dueDate, "2026-10-01");

  applyMutation(db(), {
    mutationId: randomUUID(),
    entityType: "task",
    entityId: id,
    operation: "delete",
    userId: USER_ID,
    deviceId: "dev-1",
  });
  assert.equal(db().prepare("SELECT 1 FROM tasks WHERE id = ?").get(id), undefined);
});

test("task 服务端在 baseUpdatedAt 不匹配时判冲突，绝不静默覆盖", () => {
  resetAll();
  const id = createTask("被两端同时改的任务");

  assert.throws(
    () => applyMutation(db(), {
      mutationId: randomUUID(),
      entityType: "task",
      entityId: id,
      operation: "upsert",
      userId: USER_ID,
      // 谎报一个过期的 base
      payload: { title: "客户端版本", baseUpdatedAt: "1970-01-01 00:00:00" },
    }),
    (err: unknown) => err instanceof SyncError && err.code === "VERSION_CONFLICT",
  );
  // 服务端内容必须保持原样
  const row = db().prepare("SELECT title FROM tasks WHERE id = ?").get(id) as { title: string };
  assert.equal(row.title, "被两端同时改的任务");
});

test("task 本地 apply（下行）保留远端 updatedAt 供下次冲突判定", () => {
  resetAll();
  const id = randomUUID();
  runWithOutboxSuppressed(() => {
    runChangeFeedSuppressed(db(), () => {
      applyRemoteChanges(db(), [{
        entityType: "task",
        entityId: id,
        operation: "upsert",
        payload: { title: "他机任务", updatedAt: "2026-08-01 10:00:00", priority: 1 },
      }], { userId: USER_ID });
    });
  });
  const row = db().prepare("SELECT title, updatedAt FROM tasks WHERE id = ?")
    .get(id) as { title: string; updatedAt: string };
  assert.equal(row.title, "他机任务");
  // 改写成 now() 会让下次 Push 的 base 与服务端不符，误判冲突
  assert.equal(row.updatedAt, "2026-08-01 10:00:00");
});

test("task schedule and recurrence survive Outbox, server apply and local apply, including older peers", () => {
  resetAll(); enableSync();
  const d = db(), id = createTask("Repeat study");
  d.prepare("UPDATE tasks SET description='Practice',dueDate='2026-12-31',dueAt='2026-12-31T09:00',startDate='2026-12-31T08:00',repeatRule='daily',repeatInterval=1,repeatEndCount=7,repeatSequenceIndex=1 WHERE id=?").run(id);
  const out = outboxFor("task");
  const payload = JSON.parse(out.at(-1)!.payload as string);
  assert.equal(payload.dueAt, "2026-12-31T09:00"); assert.equal(payload.repeatEndCount, 7);
  const remoteId = randomUUID();
  applyMutation(d, { mutationId: randomUUID(), entityType: "task", entityId: remoteId, operation: "upsert", userId: USER_ID, deviceId: "composer-peer", payload });
  let row = d.prepare("SELECT * FROM tasks WHERE id=?").get(remoteId) as any;
  assert.equal(row.description, "Practice"); assert.equal(row.repeatRule, "daily"); assert.equal(row.dueAt, payload.dueAt);
  applyMutation(d, { mutationId: randomUUID(), entityType: "task", entityId: remoteId, operation: "upsert", userId: USER_ID, deviceId: "legacy-peer", payload: { title: "Older peer", dueDate: "2026-12-31" } });
  row = d.prepare("SELECT * FROM tasks WHERE id=?").get(remoteId) as any;
  assert.equal(row.repeatEndCount, 7); assert.equal(row.dueAt, payload.dueAt);
  const localId = randomUUID();
  applyRemoteChanges(d, [{ entityType: "task", entityId: localId, operation: "upsert", payload }], { userId: USER_ID });
  applyRemoteChanges(d, [{ entityType: "task", entityId: localId, operation: "upsert", payload: { title: "Legacy pull", dueDate: "2026-12-31" } }], { userId: USER_ID });
  const local = d.prepare("SELECT * FROM tasks WHERE id=?").get(localId) as any;
  assert.equal(local.description, "Practice"); assert.equal(local.repeatRule, "daily"); assert.equal(local.dueAt, payload.dueAt);
});

test("lunar recurrence retains the original leap month through Outbox and on both receiving devices", () => {
  resetAll(); enableSync();
  const d = db();
  const id = createTask("Lunar birthday");
  const repeatRuleJson = JSON.stringify({ calendar: "lunar", frequency: "year", interval: 1, lunarMonth: 6, lunarDay: 30, leap: true });
  d.prepare("UPDATE tasks SET dueDate='2025-08-22', repeatRule='custom', repeatRuleJson=?, repeatSequenceIndex=1 WHERE id=?").run(repeatRuleJson, id);
  const generated = generateNextRepeatedTask(d, d.prepare("SELECT * FROM tasks WHERE id=?").get(id));
  const pending = outboxFor("task").find(item => item.entityId === generated.id);
  assert.ok(pending?.payload);
  const payload = JSON.parse(pending.payload);
  assert.equal(payload.dueDate, "2026-08-12");
  assert.equal(payload.repeatRuleJson, repeatRuleJson);

  const remoteId = randomUUID();
  applyMutation(d, { mutationId: randomUUID(), entityType: "task", entityId: remoteId, operation: "upsert", userId: USER_ID, deviceId: "lunar-peer", payload });
  applyMutation(d, { mutationId: randomUUID(), entityType: "task", entityId: remoteId, operation: "upsert", userId: USER_ID, deviceId: "legacy-peer", payload: { title: "Older peer", dueDate: payload.dueDate } });
  const localId = randomUUID();
  applyRemoteChanges(d, [{ entityType: "task", entityId: localId, operation: "upsert", payload }], { userId: USER_ID });
  for (const receivedId of [remoteId, localId]) {
    const received = d.prepare("SELECT * FROM tasks WHERE id=?").get(receivedId) as { dueDate: string; repeatRuleJson: string };
    assert.equal(received.dueDate, "2026-08-12");
    assert.equal(received.repeatRuleJson, repeatRuleJson);
  }
});

test("task 下行时孤儿引用置空而非拒绝写入", () => {
  resetAll();
  const id = randomUUID();
  runWithOutboxSuppressed(() => {
    runChangeFeedSuppressed(db(), () => {
      applyRemoteChanges(db(), [{
        entityType: "task",
        entityId: id,
        operation: "upsert",
        // 指向本地不存在的笔记与父任务
        payload: { title: "带孤儿引用", noteId: randomUUID(), parentId: randomUUID() },
      }], { userId: USER_ID });
    });
  });
  const row = db().prepare("SELECT noteId, parentId FROM tasks WHERE id = ?")
    .get(id) as { noteId: string | null; parentId: string | null };
  assert.equal(row.noteId, null, "孤儿引用必须置空，否则外键会让整条任务同步不下来");
  assert.equal(row.parentId, null);
});

// ===========================================================================
// task_reminder
// ===========================================================================

test("task_reminder 双向同步且不携带 lastNotifiedAt", () => {
  resetAll();
  enableSync();
  const taskId = createTask("带提醒的任务");
  const reminderId = randomUUID();
  db().prepare(`
    INSERT INTO task_reminders (id, taskId, userId, offsetMinutes, enabled, lastNotifiedAt, createdAt)
    VALUES (?, ?, ?, 15, 1, '2026-08-01 09:00:00', datetime('now'))
  `).run(reminderId, taskId, USER_ID);

  const out = outboxFor("task_reminder");
  assert.equal(out.length, 1);
  const payload = JSON.parse(out[0].payload as string);
  assert.equal(payload.offsetMinutes, 15);
  assert.equal(payload.taskId, taskId);
  // 本机通知状态不该同步，否则另一台设备会以为已提醒过而漏掉
  assert.equal("lastNotifiedAt" in payload, false, "lastNotifiedAt 不得同步");
});

test("task_reminder 缺少所属任务时报缺依赖，供客户端稍后重试", () => {
  resetAll();
  assert.throws(
    () => applyMutation(db(), {
      mutationId: randomUUID(),
      entityType: "task_reminder",
      entityId: randomUUID(),
      operation: "upsert",
      userId: USER_ID,
      payload: { taskId: randomUUID(), offsetMinutes: 10 },
    }),
    (err: unknown) => err instanceof SyncError && err.code === "MISSING_DEPENDENCY",
  );
});

test("task_reminder 下行时任务未到达则跳过，下轮 Pull 会补上", () => {
  resetAll();
  const id = randomUUID();
  // 不抛错：Change Feed 幂等，下一轮任务已存在时会重新带上这条提醒
  assert.doesNotThrow(() => {
    runWithOutboxSuppressed(() => {
      runChangeFeedSuppressed(db(), () => {
        applyRemoteChanges(db(), [{
          entityType: "task_reminder",
          entityId: id,
          operation: "upsert",
          payload: { taskId: randomUUID(), offsetMinutes: 5 },
        }], { userId: USER_ID });
      });
    });
  });
  assert.equal(db().prepare("SELECT 1 FROM task_reminders WHERE id = ?").get(id), undefined);
});

// ===========================================================================
// diary
// ===========================================================================

test("diary 双向同步且 images/media 保持合法 JSON", () => {
  resetAll();
  enableSync();
  const id = randomUUID();
  db().prepare(`
    INSERT INTO diaries (id, userId, contentText, mood, images, media, createdAt)
    VALUES (?, ?, '今天很好', 'happy', '["a","b"]', '[{"id":"a","type":"image"}]', datetime('now'))
  `).run(id, USER_ID);

  const out = outboxFor("diary");
  assert.equal(out.length, 1);
  const payload = JSON.parse(out[0].payload as string);
  assert.equal(payload.contentText, "今天很好");
  assert.deepEqual(JSON.parse(payload.images), ["a", "b"]);
});

test("diary 收到损坏的 JSON 时退化为空数组，不让前端解析崩溃", () => {
  resetAll();
  const id = randomUUID();
  applyMutation(db(), {
    mutationId: randomUUID(),
    entityType: "diary",
    entityId: id,
    operation: "upsert",
    userId: USER_ID,
    deviceId: "dev-1",
    payload: { contentText: "x", images: "这不是JSON", media: "{也不是数组}" },
  });
  const row = db().prepare("SELECT images, media FROM diaries WHERE id = ?")
    .get(id) as { images: string; media: string };
  assert.deepEqual(JSON.parse(row.images), []);
  assert.deepEqual(JSON.parse(row.media), []);
});

test("diary 同 ID 幂等 upsert，不产生冲突", () => {
  resetAll();
  const id = randomUUID();
  const apply = (text: string) => applyMutation(db(), {
    mutationId: randomUUID(),
    entityType: "diary",
    entityId: id,
    operation: "upsert",
    userId: USER_ID,
    deviceId: "dev-1",
    payload: { contentText: text },
  });
  apply("第一版");
  // 追加型记录不做版本冲突：同 ID 就是同一条
  assert.doesNotThrow(() => apply("第二版"));
  const row = db().prepare("SELECT contentText FROM diaries WHERE id = ?")
    .get(id) as { contentText: string };
  assert.equal(row.contentText, "第二版");
});

test("diary Outbox and first-sync upload carry file attachments (DCC-002)", () => {
  resetAll();
  enableSync();
  const id = randomUUID();
  const attachments = [{ id: "outbox-file", filename: "合同.pdf", mimeType: "application/pdf", size: 12 }];
  db().prepare(`
    INSERT INTO diaries (id, userId, contentText, attachments, createdAt)
    VALUES (?, ?, '附件说说', ?, datetime('now'))
  `).run(id, USER_ID, JSON.stringify(attachments));

  const payload = JSON.parse(outboxFor("diary")[0].payload as string);
  assert.deepEqual(JSON.parse(payload.attachments), attachments);
  const local = readLocalState(db(), USER_ID, "diary").find((item) => item.entityId === id);
  assert.deepEqual(JSON.parse(String(local?.payload.attachments)), attachments);
});

test("diary pushed by sync binds its uploaded media and files so orphan cleanup keeps them (DCC-007)", () => {
  resetAll();
  db().exec("DELETE FROM diary_attachments");
  db().prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES ('diary-sync-other', 'diary-sync-other', 'x')").run();
  const insert = db().prepare(`
    INSERT INTO diary_attachments (id, diaryId, userId, mimeType, size, path, kind, filename, createdAt)
    VALUES (?, NULL, ?, ?, 1, ?, ?, ?, datetime('now', '-2 days'))
  `);
  insert.run("sync-media", USER_ID, "image/png", "sync-media.png", "media", null);
  insert.run("sync-file", USER_ID, "application/pdf", "sync-file.pdf", "file", "合同.pdf");
  insert.run("sync-foreign", "diary-sync-other", "application/pdf", "sync-foreign.pdf", "file", "别人的.pdf");

  const id = randomUUID();
  applyMutation(db(), {
    mutationId: randomUUID(),
    entityType: "diary",
    entityId: id,
    operation: "upsert",
    userId: USER_ID,
    deviceId: "android-1",
    payload: {
      contentText: "手机上发的说说",
      images: ["sync-media"],
      media: [{ id: "sync-media", type: "image" }],
      attachments: [
        { id: "sync-file", filename: "合同.pdf", mimeType: "application/pdf", size: 1 },
        { id: "sync-foreign", filename: "别人的.pdf", mimeType: "application/pdf", size: 1 },
      ],
    },
  });

  const boundTo = (attachmentId: string) => (db()
    .prepare("SELECT diaryId FROM diary_attachments WHERE id = ?")
    .get(attachmentId) as { diaryId: string | null }).diaryId;
  assert.equal(boundTo("sync-media"), id);
  assert.equal(boundTo("sync-file"), id);
  assert.equal(boundTo("sync-foreign"), null, "不得绑定其他用户上传的附件");
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");
  assert.deepEqual(diaryAttachmentsRepository.listExpiredOrphans(cutoff), ["sync-foreign"]);
});

test("diary upserts without an attachments field keep existing attachments on server and local apply (DCC-007)", () => {
  resetAll();
  const id = randomUUID();
  const attachments = [{ id: "keep-file", filename: "周记.pdf", mimeType: "application/pdf", size: 9 }];
  const push = (payload: Record<string, unknown>) => applyMutation(db(), {
    mutationId: randomUUID(),
    entityType: "diary",
    entityId: id,
    operation: "upsert",
    userId: USER_ID,
    deviceId: "dev-1",
    payload,
  });
  const read = (diaryId: string) => db()
    .prepare("SELECT contentText, attachments FROM diaries WHERE id = ?")
    .get(diaryId) as { contentText: string; attachments: string };

  push({ contentText: "第一版", attachments });
  push({ contentText: "旧客户端只改了文字" });
  assert.equal(read(id).contentText, "旧客户端只改了文字");
  assert.deepEqual(JSON.parse(read(id).attachments), attachments);
  push({ contentText: "用户删掉了附件", attachments: [] });
  assert.deepEqual(JSON.parse(read(id).attachments), []);

  const localId = randomUUID();
  const pull = (payload: Record<string, unknown>) => runWithOutboxSuppressed(() => {
    runChangeFeedSuppressed(db(), () => {
      applyRemoteChanges(db(), [
        { entityType: "diary", entityId: localId, operation: "upsert", payload },
      ], { userId: USER_ID });
    });
  });
  pull({ contentText: "远端第一版", attachments: JSON.stringify(attachments) });
  pull({ contentText: "旧服务端没有附件字段" });
  assert.equal(read(localId).contentText, "旧服务端没有附件字段");
  assert.deepEqual(JSON.parse(read(localId).attachments), attachments);
});

// ===========================================================================
// mindmap
// ===========================================================================

test("mindmap 双向同步且携带完整 data", () => {
  resetAll();
  enableSync();
  const id = createMindmap("产品规划");

  const out = outboxFor("mindmap");
  assert.equal(out.length, 1);
  const payload = JSON.parse(out[0].payload as string);
  assert.equal(payload.title, "产品规划");
  assert.equal(payload.data, '{"root":1}');
});

test("mindmap 缺少 baseUpdatedAt 也判冲突，绝不盲目覆盖整份导图", () => {
  resetAll();
  const id = createMindmap("重要导图");

  assert.throws(
    () => applyMutation(db(), {
      mutationId: randomUUID(),
      entityType: "mindmap",
      entityId: id,
      operation: "upsert",
      userId: USER_ID,
      // 不带 base：客户端不知道自己在覆盖什么
      payload: { title: "覆盖版", data: "{}" },
    }),
    (err: unknown) => err instanceof SyncError && err.code === "VERSION_CONFLICT",
  );
  const row = db().prepare("SELECT data FROM mindmaps WHERE id = ?").get(id) as { data: string };
  assert.equal(row.data, '{"root":1}', "整份导图不得被覆盖");
});

test("mindmap base 匹配时正常写入", () => {
  resetAll();
  const id = createMindmap("可更新导图");
  const current = db().prepare("SELECT updatedAt FROM mindmaps WHERE id = ?")
    .get(id) as { updatedAt: string };

  applyMutation(db(), {
    mutationId: randomUUID(),
    entityType: "mindmap",
    entityId: id,
    operation: "upsert",
    userId: USER_ID,
    deviceId: "dev-1",
    payload: { title: "新标题", data: '{"root":2}', baseUpdatedAt: current.updatedAt },
  });
  const row = db().prepare("SELECT title, data FROM mindmaps WHERE id = ?")
    .get(id) as { title: string; data: string };
  assert.equal(row.title, "新标题");
  assert.equal(row.data, '{"root":2}');
});

const nodeAttachments = [{ id: "11111111-1111-4111-8111-111111111111", name: "检验 \"报告\".pdf", mimeType: "application/pdf", size: 2048 }];

/** 同一张图依次经过设备 A 的 Outbox、服务端新建和更新、设备 B 拉取，每一步都要原样保留。 */
function assertMindmapRoundTrip(document: (text: string) => string) {
  const read = (id: string) => (db().prepare("SELECT data FROM mindmaps WHERE id = ?").get(id) as { data: string }).data;

  // 设备 A 本地编辑，从 Outbox 取出要推送的载荷。
  resetAll();
  enableSync();
  const id = createMindmap("工艺流程");
  db().prepare("UPDATE mindmaps SET data = ?, updatedAt = datetime('now', '+1 second') WHERE id = ?").run(document("投料"), id);
  const pushed = JSON.parse(outboxFor("mindmap").at(-1)!.payload as string);
  assert.equal(pushed.data, document("投料"));

  // 服务端收到：先是新建，再是带 base 的更新。
  resetAll();
  applyMutation(db(), {
    mutationId: randomUUID(), entityType: "mindmap", entityId: id, operation: "upsert", userId: USER_ID, deviceId: "dev-a",
    payload: pushed,
  });
  assert.equal(read(id), document("投料"));
  const base = (db().prepare("SELECT updatedAt FROM mindmaps WHERE id = ?").get(id) as { updatedAt: string }).updatedAt;
  applyMutation(db(), {
    mutationId: randomUUID(), entityType: "mindmap", entityId: id, operation: "upsert", userId: USER_ID, deviceId: "dev-a",
    payload: { title: "工艺流程", data: document("改后"), baseUpdatedAt: base },
  });
  assert.equal(read(id), document("改后"));
  const row = db().prepare("SELECT title, data, updatedAt FROM mindmaps WHERE id = ?").get(id) as Record<string, string>;

  // 设备 B 拉取。
  resetAll();
  applyRemoteChanges(db(), [{ entityType: "mindmap", entityId: id, operation: "upsert", payload: row }], { userId: USER_ID });
  assert.equal(read(id), document("改后"));
}

test("DCC-004: 流程图经 Outbox → 服务端 → 第二设备往返后 kind 和 flow 原样保留", () => {
  assertMindmapRoundTrip((text) => JSON.stringify({
    kind: "flowchart",
    root: { id: "root", text: "工艺流程", children: [{ id: "flow-upgrade-hint", text: "请升级到最新版本查看", children: [] }] },
    flow: {
      version: 1,
      nodes: [
        { id: "a", shape: "process", x: -40.5, y: 0, width: 140, height: 56, text, markers: ["priority:1"], style: { bg: "#fee2e2" }, attachments: nodeAttachments },
        { id: "b", shape: "decision", x: 240, y: 10, width: 160, height: 88, text: "合格？\n\"复检\" & 放行" },
      ],
      edges: [{ id: "e", from: { nodeId: "a", side: "right" }, to: { nodeId: "b", side: "left" }, label: "是", line: "dashed", bend: 12 }],
    },
  }));
});

test("DCC-007: 节点的附件和关联笔记经 Outbox → 服务端 → 第二设备往返后原样保留", () => {
  assertMindmapRoundTrip((text) => JSON.stringify({
    root: {
      id: "root", text, link: "/notes/22222222-2222-4222-8222-222222222222",
      children: [{ id: "a", text: "分支", attachments: nodeAttachments, children: [] }],
    },
  }));
});

test("mindmap 工作区导图进入独立 workspace Scope", () => {
  resetAll();
  enableSync();
  const id = randomUUID();
  db().prepare(`
    INSERT INTO mindmaps (id, userId, workspaceId, title, data, createdAt, updatedAt)
    VALUES (?, ?, 'ws-1', '团队导图', '{}', datetime('now'), datetime('now'))
  `).run(id, USER_ID);

  const outbox = db().prepare(`
    SELECT scopeKey FROM sync_outbox WHERE entityType = 'mindmap' AND entityId = ?
  `).all(id) as Array<{ scopeKey: string }>;
  const feed = db().prepare(`
    SELECT workspaceId FROM sync_changes_v2 WHERE entityType = 'mindmap' AND entityId = ?
  `).all(id) as Array<{ workspaceId: string | null }>;
  assert.deepEqual(outbox, [{ scopeKey: "workspace:ws-1" }]);
  assert.deepEqual(feed, [{ workspaceId: "ws-1" }]);
});

// ===========================================================================
// 通用约束
// ===========================================================================

test("仅此设备（无 active profile）时四类实体都不产生 Outbox", () => {
  resetAll();
  // 刻意不调用 enableSync()
  createTask("本机任务");
  createMindmap("本机导图");
  db().prepare(`
    INSERT INTO diaries (id, userId, contentText, createdAt)
    VALUES (?, ?, '本机日记', datetime('now'))
  `).run(randomUUID(), USER_ID);

  assert.equal(countPendingMutations(db()), 0, "仅此设备不得产生任何上行 mutation");
});

test("Pull 应用远端变更不回流 Outbox，避免同步死循环", () => {
  resetAll();
  const { profileId } = enableSync();
  const before = countPendingMutations(db());

  runWithOutboxSuppressed(() => {
    runChangeFeedSuppressed(db(), () => {
      applyRemoteChanges(db(), [
        { entityType: "task", entityId: randomUUID(), operation: "upsert", payload: { title: "远端任务" } },
        { entityType: "mindmap", entityId: randomUUID(), operation: "upsert", payload: { title: "远端导图", data: "{}" } },
        { entityType: "diary", entityId: randomUUID(), operation: "upsert", payload: { contentText: "远端日记" } },
      ], { userId: USER_ID });
    });
  });

  assert.equal(
    countPendingMutations(db()),
    before,
    "远端变更回流 Outbox 会形成 Pull→Apply→Push 无限循环",
  );
  assert.equal(listPendingMutations(db(), 50, profileId).length, before);
});

test("Change Feed 的 sequence 单调递增，保证游标可靠", () => {
  resetAll();
  enableSync();
  createTask("t1");
  createTask("t2");
  createMindmap("m1");

  const rows = db().prepare(`
    SELECT sequence FROM sync_changes_v2 ORDER BY sequence ASC
  `).all() as Array<{ sequence: number }>;
  assert.ok(rows.length >= 3);
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(rows[i].sequence > rows[i - 1].sequence, "sequence 必须严格递增");
  }
});
