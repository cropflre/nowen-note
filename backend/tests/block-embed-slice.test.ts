import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-block-embed-slice-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;

const owner = "embed-slice-owner";
const stranger = "embed-slice-stranger";
const notebookId = "embed-slice-notebook";
const mdNoteId = "11111111-1111-4111-8111-111111111111";
const tiptapNoteId = "22222222-2222-4222-8222-222222222222";
const encryptedNoteId = "33333333-3333-4333-8333-333333333333";

const fixture = JSON.parse(
  fs.readFileSync(new URL("../../frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json", import.meta.url), "utf8"),
);
const encryptedBlockPayload = JSON.stringify({ ...fixture.envelope, kind: "block" });
const encryptedNotePayload = JSON.stringify(fixture.envelope);

let db: Database.Database;
let closeDb: () => void;
let app: Hono;
let syncNoteBlocks: typeof import("../src/lib/noteBlocks").syncNoteBlocks;

test.before(async () => {
  const [schema, noteBlocks, blockRoute] = await Promise.all([
    import("../src/db/schema"),
    import("../src/lib/noteBlocks"),
    import("../src/routes/blocks"),
  ]);
  db = schema.getDb();
  closeDb = schema.closeDb;
  syncNoteBlocks = noteBlocks.syncNoteBlocks;

  app = new Hono();
  app.route("/api/blocks", blockRoute.default);

  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(owner, owner, "hash");
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)").run(stranger, stranger, "hash");
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES (?, ?, ?)").run(notebookId, owner, "Embeds");

  const markdownContent = [
    "## 第一章 架构设计 ^blk_md_h2_arch",
    "",
    "这是**核心段落**，带有 `inline` 代码。 ^blk_md_p_core",
    "",
    "### 1.1 子章节 ^blk_md_h3_sub",
    "",
    "```bash",
    "# 这不是 Markdown 标题，是代码注释",
    "echo hello",
    "```",
    "^blk_md_code_1",
    "",
    "```nowen-encrypted-v1",
    encryptedBlockPayload,
    "```",
    "^blk_md_enc_1",
    "",
    "## 第二章 后续计划 ^blk_md_h2_next",
    "",
    "不应该出现在第一章切片里。 ^blk_md_p_next",
  ].join("\n");

  const tiptapContent = JSON.stringify({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2, blockId: "blk_tt_h2_intro" }, content: [{ type: "text", text: "富文本章节" }] },
      {
        type: "paragraph",
        attrs: { blockId: "blk_tt_p_body" },
        content: [
          { type: "text", text: "支持 " },
          { type: "text", text: "加粗", marks: [{ type: "bold" }] },
          { type: "text", text: " 渲染" },
        ],
      },
      { type: "heading", attrs: { level: 2, blockId: "blk_tt_h2_after" }, content: [{ type: "text", text: "下一节" }] },
      { type: "paragraph", attrs: { blockId: "blk_tt_p_after" }, content: [{ type: "text", text: "无关正文" }] },
    ],
  });

  const insertNote = db.prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);
  insertNote.run(mdNoteId, owner, notebookId, "Markdown 笔记", markdownContent, "Markdown 笔记", "markdown");
  insertNote.run(tiptapNoteId, owner, notebookId, "富文本笔记", tiptapContent, "富文本笔记", "tiptap-json");
  insertNote.run(encryptedNoteId, owner, notebookId, "加密笔记", encryptedNotePayload, "", "encrypted-note-v1");

  syncNoteBlocks(db, mdNoteId, markdownContent, "markdown");
  syncNoteBlocks(db, tiptapNoteId, tiptapContent, "tiptap-json");
});

test.after(() => {
  closeDb?.();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function resolve(link: string, userId = owner, extraQuery = "") {
  return app.request(
    `/api/blocks/resolve?link=${encodeURIComponent(link)}${extraQuery}`,
    { headers: { "X-User-Id": userId } },
  );
}

test("resolves Markdown heading block as full section, respecting code fences and redacting encrypted blocks", async () => {
  const res = await resolve(`note:${mdNoteId}#blk:blk_md_h2_arch`);
  assert.equal(res.status, 200);
  const payload = await res.json() as any;

  assert.equal(payload.embed.scope, "section");
  assert.equal(payload.embed.headingLevel, 2);
  assert.equal(payload.embed.isEncrypted, undefined);
  assert.match(payload.embed.markdown, /## 第一章 架构设计/);
  assert.match(payload.embed.markdown, /这是\*\*核心段落\*\*/);
  assert.match(payload.embed.markdown, /### 1\.1 子章节/);
  assert.match(payload.embed.markdown, /# 这不是 Markdown 标题，是代码注释/);
  assert.doesNotMatch(payload.embed.markdown, /\^blk_/);
  assert.doesNotMatch(payload.embed.markdown, /第二章 后续计划/);
  assert.doesNotMatch(payload.embed.markdown, new RegExp(fixture.envelope.payload.ciphertext.slice(0, 12)));
  assert.match(payload.embed.markdown, /加密内容/);
});

test("supports explicit scope=block on heading and single paragraph slicing", async () => {
  const headingOnly = await resolve(`note:${mdNoteId}#blk:blk_md_h2_arch`, owner, "&scope=block");
  assert.equal(headingOnly.status, 200);
  const headingPayload = await headingOnly.json() as any;
  assert.equal(headingPayload.embed.scope, "block");
  assert.equal(headingPayload.embed.markdown, "## 第一章 架构设计");

  const paraRes = await resolve(`note:${mdNoteId}#blk:blk_md_p_core`);
  assert.equal(paraRes.status, 200);
  const paraPayload = await paraRes.json() as any;
  assert.equal(paraPayload.embed.scope, "block");
  assert.equal(paraPayload.embed.markdown, "这是**核心段落**，带有 `inline` 代码。");
});

test("flags standalone encrypted block without leaking ciphertext", async () => {
  const res = await resolve(`note:${mdNoteId}#blk:blk_md_enc_1`);
  assert.equal(res.status, 200);
  const payload = await res.json() as any;
  assert.equal(payload.embed.isEncrypted, true);
  assert.equal(payload.embed.markdown, "");
});

test("resolves Tiptap heading section into Markdown without trailing sections", async () => {
  const res = await resolve(`note:${tiptapNoteId}#blk:blk_tt_h2_intro`);
  assert.equal(res.status, 200);
  const payload = await res.json() as any;
  assert.equal(payload.embed.scope, "section");
  assert.match(payload.embed.markdown, /## 富文本章节/);
  assert.match(payload.embed.markdown, /支持 \*\*加粗\*\* 渲染/);
  assert.doesNotMatch(payload.embed.markdown, /下一节/);
});

test("denies unauthorized user from resolving block embed content", async () => {
  const res = await resolve(`note:${mdNoteId}#blk:blk_md_h2_arch`, stranger);
  assert.equal(res.status, 404);
});
