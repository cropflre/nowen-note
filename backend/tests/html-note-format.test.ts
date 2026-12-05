import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type Database from "better-sqlite3";
import { Hono } from "hono";

// 富文本 / Markdown 与 HTML（纯展示）互转都走普通的 PUT /api/notes/:id；
// 这里用进程内真实路由与 SQLite 验证权限、乐观锁、版本历史与块索引/块权威。
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-html-note-format-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;

let db: Database.Database;
let closeDb: () => void;
let app: Hono;
let tree: typeof import("../src/services/knowledgeTree.js");
let capabilities: typeof import("../src/services/knowledgeCapabilities.js");

const RICH = JSON.stringify({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "周报" }] },
    { type: "paragraph", content: [{ type: "text", text: "本周完成导入" }] },
    { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: "const a = 1;" }] },
  ],
});

// 与前端 wrapNoteHtmlDocument 的输出同构：完整文档、UTF-8、标题与内联样式。
const HTML_DOC = [
  "<!DOCTYPE html>",
  "<html>",
  "<head>",
  '<meta charset="utf-8">',
  "<title>周报</title>",
  "<style>table{border-collapse:collapse}</style>",
  "</head>",
  "<body>",
  '<h2>周报</h2><p>本周完成导入</p><pre><code class="language-ts">const a = 1;</code></pre>',
  "</body>",
  "</html>",
  "",
].join("\n");

const BACK_TO_RICH = JSON.stringify({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "周报" }] },
    { type: "paragraph", content: [{ type: "text", text: "本周完成导入，已转回富文本" }] },
  ],
});

const fixture = JSON.parse(fs.readFileSync(
  new URL("../../frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json", import.meta.url),
  "utf8",
));
const ENCRYPTED_RICH = JSON.stringify({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "公开内容" }] },
    { type: "codeBlock", attrs: { language: "nowen-encrypted-v1" }, content: [{ type: "text", text: JSON.stringify({ ...fixture.envelope, kind: "block" }) }] },
  ],
});

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  await import("../src/runtime/knowledge-tree.js");
  await import("../src/runtime/block-patch.js");
  const schema = await import("../src/db/schema.js");
  db = schema.getDb();
  closeDb = schema.closeDb;
  tree = await import("../src/services/knowledgeTree.js");
  capabilities = await import("../src/services/knowledgeCapabilities.js");
  const { initAuditTables } = await import("../src/services/audit.js");
  initAuditTables();
  app = new Hono();
  app.route("/notes", (await import("../src/routes/notes.js")).default);
  for (const user of ["owner", "editor", "readonly", "stranger"]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(user, user);
  }
});

test.after(() => {
  closeDb?.();
  fs.rmSync(directory, { recursive: true, force: true });
});

function createNote(title: string) {
  return tree.createKnowledgeChild({ actorUserId: "owner", title, parentId: null, workspaceId: null, nodeType: "note", db });
}

function row(noteId: string) {
  return db.prepare("SELECT content, contentText, contentFormat, version FROM notes WHERE id = ?").get(noteId) as {
    content: string; contentText: string; contentFormat: string; version: number;
  };
}

function blockCount(noteId: string): number {
  return (db.prepare("SELECT COUNT(*) AS count FROM note_blocks_index WHERE noteId = ?").get(noteId) as { count: number }).count;
}

function authorityStatus(noteId: string): string | undefined {
  return (db.prepare("SELECT status FROM note_block_documents WHERE noteId = ?").get(noteId) as { status: string } | undefined)?.status;
}

function versions(noteId: string) {
  return db.prepare("SELECT content, contentFormat FROM note_versions WHERE noteId = ? ORDER BY createdAt, rowid").all(noteId) as {
    content: string; contentFormat: string;
  }[];
}

async function put(noteId: string, body: Record<string, unknown>, user = "owner") {
  const response = await app.request(`/notes/${noteId}`, {
    method: "PUT",
    headers: { "X-User-Id": user, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as any };
}

async function getAsPrimaryAuthority(noteId: string, user = "owner") {
  const previous = process.env.NOWEN_BLOCK_AUTHORITY_MODE;
  process.env.NOWEN_BLOCK_AUTHORITY_MODE = "primary";
  try {
    const response = await app.request(`/notes/${noteId}`, { headers: { "X-User-Id": user } });
    return { status: response.status, body: await response.json() as any };
  } finally {
    if (previous === undefined) delete process.env.NOWEN_BLOCK_AUTHORITY_MODE;
    else process.env.NOWEN_BLOCK_AUTHORITY_MODE = previous;
  }
}

async function richNote(title: string) {
  const node = createNote(title);
  const saved = await put(node.resourceId, { content: RICH, contentText: "周报 本周完成导入 const a = 1;", version: row(node.resourceId).version, writeSource: "manual-save" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  return node;
}

test("富文本 ↔ HTML 格式转换：html 原样存取不被旧块快照顶替，转回富文本重建块权威并各留转换前版本 (DCC-002)", async () => {
  const node = await richNote("周报");
  const noteId = node.resourceId;
  const rich = row(noteId);
  assert.ok(blockCount(noteId) > 0);
  assert.equal(authorityStatus(noteId), "healthy");

  // 刚保存过（仍在 5 分钟合并窗口内）就转换：格式变化仍要先存一份转换前的富文本。
  const toHtml = await put(noteId, { content: HTML_DOC, contentText: "周报 本周完成导入 const a = 1;", contentFormat: "html", version: rich.version, writeSource: "manual-save" });
  assert.equal(toHtml.status, 200, JSON.stringify(toHtml.body));
  const html = row(noteId);
  assert.equal(html.contentFormat, "html");
  assert.equal(html.content, HTML_DOC);
  assert.match(html.contentText, /本周完成导入/);
  assert.doesNotMatch(html.contentText, /border-collapse/);
  assert.equal(blockCount(noteId), 0);
  assert.ok(versions(noteId).some((version) => version.contentFormat === "tiptap-json" && version.content === rich.content));

  // 块权威读取模式下也必须返回 HTML 正文，不能把转换前的块快照当正文。
  const read = await getAsPrimaryAuthority(noteId);
  assert.equal(read.status, 200);
  assert.equal(read.body.contentFormat, "html");
  assert.equal(read.body.content, HTML_DOC);
  assert.equal(read.body.blockAuthority.source, "notes");

  const back = await put(noteId, { content: BACK_TO_RICH, contentText: "周报 本周完成导入，已转回富文本", contentFormat: "tiptap-json", version: html.version, writeSource: "manual-save" });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  const restored = row(noteId);
  assert.equal(restored.contentFormat, "tiptap-json");
  assert.ok(blockCount(noteId) > 0);
  assert.equal(authorityStatus(noteId), "healthy");
  assert.ok(versions(noteId).some((version) => version.contentFormat === "html" && version.content === HTML_DOC));

  const reread = await getAsPrimaryAuthority(noteId);
  assert.equal(reread.body.contentFormat, "tiptap-json");
  assert.equal(reread.body.content, restored.content);
  assert.deepEqual(
    { source: reread.body.blockAuthority.source, status: reread.body.blockAuthority.status },
    { source: "blocks", status: "healthy" },
  );
  assert.match(JSON.parse(reread.body.content).content[1].content[0].text, /已转回富文本/);
});

test("富文本 ↔ HTML 转换权限：只读成员与无权用户 403 且正文不变，可编辑成员能转换 (DCC-006)", async () => {
  const node = await richNote("共享周报");
  const noteId = node.resourceId;
  capabilities.setKnowledgeNodeRole({ nodeId: node.id, targetUserId: "readonly", rolePreset: "readonly", actorUserId: "owner", db });
  capabilities.setKnowledgeNodeRole({ nodeId: node.id, targetUserId: "editor", rolePreset: "editor", actorUserId: "owner", db });
  const before = row(noteId);

  for (const user of ["readonly", "stranger"]) {
    const denied = await put(noteId, { content: HTML_DOC, contentFormat: "html", version: before.version, writeSource: "manual-save" }, user);
    assert.equal(denied.status, 403, `${user}: ${JSON.stringify(denied.body)}`);
    assert.equal(denied.body.code, "FORBIDDEN");
    assert.deepEqual(row(noteId), before);
  }

  const converted = await put(noteId, { content: HTML_DOC, contentFormat: "html", version: before.version, writeSource: "manual-save" }, "editor");
  assert.equal(converted.status, 200, JSON.stringify(converted.body));
  const html = row(noteId);
  assert.equal(html.contentFormat, "html");

  const deniedBack = await put(noteId, { content: BACK_TO_RICH, contentFormat: "tiptap-json", version: html.version, writeSource: "manual-save" }, "readonly");
  assert.equal(deniedBack.status, 403);
  assert.deepEqual(row(noteId), html);
});

test("富文本 ↔ HTML 转换遇到旧版本返回 409，正文与格式都不被覆盖 (DCC-004)", async () => {
  const node = await richNote("冲突周报");
  const noteId = node.resourceId;
  const stale = row(noteId).version;
  const edited = await put(noteId, { content: BACK_TO_RICH, version: stale, writeSource: "manual-save" });
  assert.equal(edited.status, 200);
  const current = row(noteId);

  const conflict = await put(noteId, { content: HTML_DOC, contentFormat: "html", version: stale, writeSource: "manual-save" });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "VERSION_CONFLICT");
  assert.equal(conflict.body.currentVersion, current.version);
  assert.deepEqual(row(noteId), current);

  await put(noteId, { content: HTML_DOC, contentFormat: "html", version: current.version, writeSource: "manual-save" });
  const html = row(noteId);
  const conflictBack = await put(noteId, { content: BACK_TO_RICH, contentFormat: "tiptap-json", version: stale, writeSource: "manual-save" });
  assert.equal(conflictBack.status, 409);
  assert.deepEqual(row(noteId), html);
});

test("锁定笔记与含加密块的笔记不能转为 HTML，正文与格式保持原样 (DCC-004)", async () => {
  const locked = await richNote("锁定周报");
  db.prepare("UPDATE notes SET isLocked = 1 WHERE id = ?").run(locked.resourceId);
  const lockedBefore = row(locked.resourceId);
  const lockedResult = await put(locked.resourceId, { content: HTML_DOC, contentFormat: "html", version: lockedBefore.version, writeSource: "manual-save" });
  assert.equal(lockedResult.status, 403);
  assert.equal(lockedResult.body.code, "NOTE_LOCKED");
  assert.deepEqual(row(locked.resourceId), lockedBefore);

  const encrypted = createNote("含加密块");
  const saved = await put(encrypted.resourceId, { content: ENCRYPTED_RICH, version: row(encrypted.resourceId).version, encryptedBlocksVersion: 1 });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const encryptedBefore = row(encrypted.resourceId);
  for (const extra of [{}, { encryptedBlocksVersion: 1 }]) {
    const refused = await put(encrypted.resourceId, { content: HTML_DOC, contentFormat: "html", version: encryptedBefore.version, writeSource: "manual-save", ...extra });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.deepEqual(row(encrypted.resourceId), encryptedBefore);
  }
});

// 1x1 PNG：模拟导出的独立 .html 里内联的附件图片。
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("HTML 笔记往返：再导入的内联图片落成附件，备份包导出再导入后仍是 html 完整文档且附件改指新副本 (DCC-008)", async () => {
  const { createNowenPackageExport } = await import("../src/services/nowenPackageExport.js");
  const { importNowenPackage } = await import("../src/services/nowenPackageImport.js");
  // 根目录文档没有可下载的知识树节点，备份按权限拒绝导出；放进文件夹再导出。
  const folder = tree.createKnowledgeChild({ actorUserId: "owner", title: "备份目录", parentId: null, workspaceId: null, nodeType: "folder", db });
  const node = tree.createKnowledgeChild({ actorUserId: "owner", title: "网页备份", parentId: folder.id, workspaceId: null, nodeType: "note", db });
  const page = HTML_DOC.replace("<h2>周报</h2>", `<h2>周报</h2><img src="data:image/png;base64,${PIXEL}" alt="配图">`);
  const saved = await put(node.resourceId, { content: page, contentFormat: "html", version: row(node.resourceId).version, writeSource: "manual-save" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const original = row(node.resourceId);
  const attachmentId = /\/api\/attachments\/([0-9a-f-]{36})/.exec(original.content)?.[1];
  assert.ok(attachmentId, "内联图片应落成附件引用");
  assert.equal(original.contentFormat, "html");
  assert.equal(original.content, page.replace(`data:image/png;base64,${PIXEL}`, `/api/attachments/${attachmentId}`));

  const exported = await createNowenPackageExport({ userId: "owner", workspaceId: null, noteIds: [node.resourceId], packageKind: "nowen" });
  const restored = await importNowenPackage(exported.buffer, { userId: "owner", workspaceId: null, importMode: "new-root" });
  assert.equal(restored.success, true, (restored.errors || []).join("; "));

  const copies = db.prepare("SELECT id, content, contentFormat FROM notes WHERE title = ? AND id <> ?").all("网页备份", node.resourceId) as {
    id: string; content: string; contentFormat: string;
  }[];
  assert.equal(copies.length, 1);
  const [copy] = copies;
  assert.equal(copy.contentFormat, "html");
  const copiedAttachmentId = /\/api\/attachments\/([0-9a-f-]{36})/.exec(copy.content)?.[1];
  assert.ok(copiedAttachmentId && copiedAttachmentId !== attachmentId, "导入副本应引用新附件");
  assert.equal(copy.content, original.content.split(attachmentId).join(copiedAttachmentId));
  const copiedAttachment = db.prepare("SELECT noteId, mimeType FROM attachments WHERE id = ?").get(copiedAttachmentId) as { noteId: string; mimeType: string } | undefined;
  assert.deepEqual(copiedAttachment, { noteId: copy.id, mimeType: "image/png" });
  assert.deepEqual(row(node.resourceId), original);
});
