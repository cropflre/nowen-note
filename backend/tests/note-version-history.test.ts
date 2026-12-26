/**
 * 版本历史：不管从哪里保存，修改前的内容都要留一份，五分钟内的连续修改只留第一份。
 *
 * 手机和电脑客户端的修改经 Sync V2 推送。此前这条路不写版本历史，手机上改坏的笔记找不回来。
 * 实时协同的笔记把库里的 UTC 时间当成本地时间，东八区的服务器打字时每两秒就存一整份。
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type Database from "better-sqlite3";
import * as Y from "yjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-version-history-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;
process.env.NOWEN_LOCAL_FIRST_SYNC_V2 = "1";

const USER = "history-user";
const NOTEBOOK = "history-notebook";

let db: Database.Database;
let schema: typeof import("../src/db/schema.js");
let applyMutation: typeof import("../src/sync/apply").applyMutation;
let yjs: typeof import("../src/services/yjs");
let durability: typeof import("../src/services/yjsDurability");

before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  schema = await import("../src/db/schema.js");
  ({ applyMutation } = await import("../src/sync/apply"));
  yjs = await import("../src/services/yjs");
  durability = await import("../src/services/yjsDurability");
  db = schema.getDb();
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(USER, USER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, '历史')").run(NOTEBOOK, USER);
});

after(() => {
  schema?.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const push = (id: string, patch: Record<string, unknown>, baseVersion?: number) => applyMutation(db, {
  mutationId: randomUUID(), deviceId: "phone", userId: USER, entityType: "note", entityId: id, operation: "upsert", baseVersion,
  payload: { id, notebookId: NOTEBOOK, title: "标题", content: "正文一", contentText: "正文一", contentFormat: "markdown", ...patch },
} as Parameters<typeof applyMutation>[1]);
const history = (id: string) => db.prepare("SELECT title, content, contentText, contentFormat, version, userId, changeType FROM note_versions WHERE noteId = ? ORDER BY version")
  .all(id) as Array<{ title: string; content: string; contentText: string; contentFormat: string; version: number; userId: string; changeType: string }>;
const age = (id: string, minutes: number) => db.prepare("UPDATE note_versions SET createdAt = datetime('now', ?) WHERE noteId = ?").run(`-${minutes} minutes`, id);

test("DCC-004: 手机和电脑客户端推送的修改，会把修改前的内容留进版本历史", () => {
  const id = randomUUID();
  push(id, {});
  assert.deepEqual(history(id), [], "新建时没有更早的内容");
  push(id, { title: "新标题", content: "正文二", contentText: "正文二" }, 1);
  assert.deepEqual(history(id), [{ title: "标题", content: "正文一", contentText: "正文一", contentFormat: "markdown", version: 1, userId: USER, changeType: "edit" }]);

  push(id, { title: "新标题", content: "正文三", contentText: "正文三" }, 2);
  assert.equal(history(id).length, 1, "五分钟内的连续保存只留第一份");
  age(id, 6);
  push(id, { title: "新标题", content: "正文四", contentText: "正文四" }, 3);
  assert.deepEqual(history(id).map((row) => row.content), ["正文一", "正文三"]);
});

test("DCC-004: 推送只改置顶、位置，或者被判为冲突时，不往版本历史里添内容", () => {
  const id = randomUUID();
  push(id, {});
  push(id, { isPinned: 1 }, 1);
  assert.throws(() => push(id, { content: "旧设备的正文", contentText: "旧设备的正文" }, 1), /服务端版本/);
  assert.deepEqual(history(id), []);
});

test("DCC-004: 推送里转换了格式时，五分钟内也单独留一份转换前的内容", () => {
  const id = randomUUID();
  push(id, {});
  push(id, { content: "正文二", contentText: "正文二" }, 1);
  push(id, { content: "<p>正文二</p>", contentText: "正文二", contentFormat: "html" }, 2);
  assert.deepEqual(history(id).map((row) => [row.content, row.contentFormat]), [["正文一", "markdown"], ["正文二", "markdown"]]);
});

for (const zone of ["Asia/Shanghai", "America/Los_Angeles"]) {
  test(`实时协同的版本快照按五分钟合并，不受服务器时区影响（${zone}）`, async () => {
    const previous = process.env.TZ;
    process.env.TZ = zone;
    try {
      const id = randomUUID();
      push(id, {});
      const type = async (text: string) => {
        const client = new Y.Doc();
        Y.applyUpdate(client, new Uint8Array(Buffer.from(yjs.yJoin(id, USER).stateBase64, "base64")));
        const before = Y.encodeStateVector(client);
        client.getText("content").insert(0, text);
        const update = Buffer.from(Y.encodeStateAsUpdate(client, before)).toString("base64");
        client.destroy();
        assert.equal(durability.yApplyUpdateDurably(id, update, USER, randomUUID()).ok, true);
        await new Promise((resolve) => setTimeout(resolve, 2_200)); // 快照在停两秒后写入
      };
      await type("甲");
      await type("乙");
      assert.equal(history(id).length, 1, "接着打字不再存第二份");
      age(id, 6);
      await type("丙");
      assert.equal(history(id).length, 2, "隔了五分钟再存一份");
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
}
