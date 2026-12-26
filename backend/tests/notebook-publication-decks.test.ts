import "./setup-db-isolation";
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { closeDb, getDb } from "../src/db/schema";
import { sharedRouter } from "../src/routes/shares";
import { ensureNotebookPublicationTables } from "../src/runtime/notebook-publication";

// 演讲备注只给演讲的人看。公开目录的目录、搜索摘要和正文都不能带出来。
const app = new Hono();
app.route("/api/shared", sharedRouter);
const db = getDb();
const publicPath = "/api/shared/notebook-public/directory-token";
const SECRET = "讲稿：先别公布报价";

test.after(() => closeDb());

test("公开目录能看演示文稿，但任何接口都不带出演讲备注", async () => {
  ensureNotebookPublicationTables();
  db.exec(`
    INSERT INTO users (id, username, passwordHash) VALUES ('owner', 'owner', 'x');
    INSERT INTO notebooks (id, userId, name) VALUES ('root', 'owner', '公开目录');
    INSERT INTO notebook_publications (id, notebookId, ownerId, token, accessMode, permission, allowComment)
      VALUES ('publication', 'root', 'owner', 'directory-token', 'public', 'read', 0);
  `);
  const slides = [{ id: "s1", layout: "title-body", title: "季度汇报", bullets: ["收入增长"], notes: SECRET }];
  const insert = db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type)
    VALUES (?, 'owner', 'root', ?, ?, ?, ?, ?)`);
  insert.run("deck", "汇报", JSON.stringify({ version: 1, theme: "classic-light", slides }), `季度汇报\n收入增长\n${SECRET}`, "ppt-json", "ppt");
  // 经旧版服务器同步过的演示文稿没有笔记类型，只剩正文格式。
  insert.run("synced-deck", "旧汇报", JSON.stringify({ version: 1, theme: "classic-light", slides }), `季度汇报\n${SECRET}`, "ppt-json", "normal");
  insert.run("broken-deck", "坏掉的汇报", `{ "slides": "${SECRET}"`, SECRET, "ppt-json", "ppt");
  insert.run("plain", "说明", "第一行\n# 不是标题", "第一行", "plaintext", "plaintext");

  const read = async (path: string) => {
    const response = await app.request(`${publicPath}${path}`);
    const text = await response.text();
    assert.equal(response.status, 200, path);
    assert.ok(!text.includes(SECRET), `${path} 带出了演讲备注`);
    return JSON.parse(text);
  };

  const tree = await read("/tree");
  for (const list of [tree.notes, tree.resources.filter((item: { resourceType: string }) => item.resourceType === "note")]) {
    const byId = new Map(list.map((item: { id?: string; resourceId?: string }) => [item.id ?? item.resourceId, item]));
    assert.equal(byId.size, 4);
    assert.match((byId.get("deck") as { contentText: string }).contentText, /季度汇报[\s\S]*收入增长/, "访客仍能按幻灯片上的字搜到");
    assert.equal((byId.get("deck") as { noteType: string }).noteType, "ppt");
    assert.equal((byId.get("plain") as { contentText: string }).contentText, "第一行");
  }
  for (const id of ["deck", "synced-deck", "broken-deck"]) {
    for (const path of [`/resources/note:${id}`, `/notes/${id}`]) {
      const note = await read(path);
      assert.equal(note.contentFormat, "ppt-json");
      if (id === "broken-deck") assert.equal(note.content, "");
      else assert.deepEqual(JSON.parse(note.content).slides, [{ ...slides[0], notes: "" }]);
    }
  }
  assert.equal((await read("/resources/note:plain")).content, "第一行\n# 不是标题");
  assert.equal(JSON.parse((db.prepare("SELECT content FROM notes WHERE id = 'deck'").get() as { content: string }).content).slides[0].notes, SECRET);
});
