import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type Database from "better-sqlite3";
import { Hono } from "hono";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-html-attachment-notes-"));
process.env.DB_PATH = path.join(directory, "test.db");
process.env.ELECTRON_USER_DATA = directory;

let db: Database.Database;
let closeDb: () => void;
let app: Hono;
let tree: typeof import("../src/services/knowledgeTree.js");
let capabilities: typeof import("../src/services/knowledgeCapabilities.js");
let links: typeof import("../src/lib/htmlAttachmentNoteLinks.js");

const PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test.before(async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const schema = await import("../src/db/schema.js");
  db = schema.getDb();
  closeDb = schema.closeDb;
  tree = await import("../src/services/knowledgeTree.js");
  capabilities = await import("../src/services/knowledgeCapabilities.js");
  links = await import("../src/lib/htmlAttachmentNoteLinks.js");
  const { initAuditTables } = await import("../src/services/audit.js");
  initAuditTables();
  const { default: router } = await import("../src/routes/htmlAttachmentNotes.js");
  const { default: blocksRouter } = await import("../src/routes/blocks.js");
  app = new Hono();
  app.route("/html-attachment-notes", router);
  app.route("/blocks", blocksRouter);
  for (const user of ["owner", "editor", "readonly", "stranger"]) {
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(user, user);
  }
  db.prepare("INSERT INTO workspaces (id, name, ownerId) VALUES ('other', 'Other', 'stranger')").run();
  db.prepare("INSERT INTO workspace_members (workspaceId, userId, role) VALUES ('other', 'stranger', 'owner')").run();
});

test.after(() => {
  closeDb?.();
  fs.rmSync(directory, { recursive: true, force: true });
});

type NodeType = "note" | "markdown" | "folder";

function create(title: string, parentId: string | null = null, nodeType: NodeType = "note", actor = "owner", workspaceId: string | null = null) {
  return tree.createKnowledgeChild({ actorUserId: actor, title, parentId, workspaceId, nodeType, db });
}

function grant(nodeId: string, user: string, rolePreset: "editor" | "readonly") {
  capabilities.setKnowledgeNodeRole({ nodeId, targetUserId: user, rolePreset, actorUserId: "owner", db });
}

function addAttachment(noteId: string, filename: string, mimeType = "text/html", owner = "owner", workspaceId: string | null = null) {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path, workspaceId)
    VALUES (?, ?, ?, ?, ?, 2048, ?, ?)
  `).run(id, noteId, owner, filename, mimeType, `test/${id}.bin`, workspaceId);
  return id;
}

function setContent(noteId: string, content: string, contentFormat = "tiptap-json") {
  db.prepare("UPDATE notes SET content = ?, contentFormat = ? WHERE id = ?").run(content, contentFormat, noteId);
}

function note(noteId: string) {
  return db.prepare("SELECT id, title, content, contentText, contentFormat, version, isTrashed FROM notes WHERE id = ?").get(noteId) as any;
}

function attachmentOwner(attachmentId: string): string {
  return (db.prepare("SELECT noteId FROM attachments WHERE id = ?").get(attachmentId) as { noteId: string }).noteId;
}

function count(table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
}

function attachmentText(id: string, filename: string) {
  return { type: "text", text: `📎 ${filename} (2.0 KB)`, marks: [{ type: "link", attrs: { href: `/api/attachments/${id}`, target: "_blank", rel: "noopener noreferrer" } }] };
}

function paragraph(...content: unknown[]) {
  return { type: "paragraph", content };
}

function convertedDoc(text: string) {
  return JSON.stringify({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] },
      paragraph({ type: "text", text: `${text}正文` }),
      paragraph({ type: "image", attrs: { src: PNG_DATA_URI, alt: "图示" } }),
    ],
  });
}

async function convert(body: Record<string, unknown>, user = "owner") {
  const response = await app.request("/html-attachment-notes/convert", {
    method: "POST",
    headers: { "X-User-Id": user, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as any };
}

function item(attachmentId: string, title: string) {
  return { attachmentId, title, content: convertedDoc(title) };
}

function nodeParent(nodeId: string): string | null {
  return (db.prepare("SELECT parentId FROM knowledge_tree_nodes WHERE id = ?").get(nodeId) as { parentId: string | null }).parentId;
}

test("HTML 附件批量转笔记：目录笔记保留，独占链接换成摘要卡片，混排链接改为笔记链接 (DCC-002)", async () => {
  const folder = create("三国法", null, "folder");
  const source = create("三国法学习笔记", folder.id);
  const a = addAttachment(source.resourceId, "0001-国际法的渊源.html");
  const b = addAttachment(source.resourceId, "0002-国际习惯.html");
  const c = addAttachment(source.resourceId, "0003-条约法.htm");
  const pdf = addAttachment(source.resourceId, "讲义.pdf", "application/pdf");
  setContent(source.resourceId, JSON.stringify({
    type: "doc",
    content: [
      paragraph({ type: "text", text: "目录说明" }),
      paragraph(attachmentText(a, "0001-国际法的渊源.html"), { type: "text", text: "\u00a0" }),
      { type: "bulletList", content: [
        { type: "listItem", content: [paragraph(attachmentText(b, "0002-国际习惯.html"))] },
        { type: "listItem", content: [paragraph({ type: "text", text: "其他资料" })] },
      ] },
      paragraph({ type: "text", text: "参见 " }, attachmentText(c, "0003-条约法.htm")),
      paragraph(attachmentText(pdf, "讲义.pdf")),
    ],
  }));
  const before = note(source.resourceId);
  const attachmentsBefore = count("attachments");

  const result = await convert({
    sourceNoteId: source.resourceId,
    sourceVersion: before.version,
    placement: "child",
    replaceMode: "card",
    items: [item(a, "国际法的渊源"), item(b, "国际习惯"), item(c, "条约法")],
  });

  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.created.length, 3);
  const [na, nb, nc] = result.body.created.map((entry: any) => entry.noteId);
  for (const entry of result.body.created) {
    assert.equal(entry.treeParentId, source.id);
    const created = note(entry.noteId);
    assert.equal(created.contentFormat, "tiptap-json");
    assert.equal(created.title, entry.title);
    assert.match(created.contentText, new RegExp(`${entry.title}正文`));
    assert.ok(created.content.includes(`/api/attachments/${entry.attachmentId}`), "新笔记保留原 HTML 附件链接");
    assert.ok(!created.content.includes("data:image/"), "内联图片已落成新笔记的附件");
    const image = db.prepare("SELECT noteId FROM attachments WHERE noteId = ? AND mimeType = 'image/png'").get(entry.noteId);
    assert.ok(image, "data:image 存为目标笔记附件");
    assert.equal(attachmentOwner(entry.attachmentId), entry.noteId, "源笔记不再引用的附件转给新笔记");
  }
  assert.equal(count("attachments"), attachmentsBefore + 3, "原附件一个都没有删除，只新增了图片附件");

  const after = note(source.resourceId);
  assert.equal(after.isTrashed, 0);
  assert.equal(after.version, before.version + 1);
  assert.equal(result.body.source.version, after.version);
  const doc = JSON.parse(after.content);
  assert.deepEqual(doc.content.map((node: any) => node.type), ["paragraph", "blockEmbed", "blockEmbed", "bulletList", "paragraph", "paragraph"]);
  assert.equal(doc.content[1].attrs.href, `note:${na}`);
  assert.equal(doc.content[2].attrs.href, `note:${nb}`);
  assert.deepEqual(doc.content[3].content.map((itemNode: any) => itemNode.content[0].content[0].text), ["其他资料"]);
  const inline = doc.content[4].content[1];
  assert.equal(inline.text, "条约法");
  assert.equal(inline.marks[0].attrs.href, `note:${nc}`);
  assert.match(inline.marks[0].attrs.rel, /nowen-title-auto/);
  assert.equal(doc.content[5].content[0].marks[0].attrs.href, `/api/attachments/${pdf}`, "未选中的附件链接保持原样");
  assert.equal(attachmentOwner(pdf), source.resourceId);

  const history = db.prepare("SELECT content, version FROM note_versions WHERE noteId = ? ORDER BY createdAt DESC LIMIT 1").get(source.resourceId) as any;
  assert.equal(history.version, before.version);
  assert.equal(history.content, before.content, "改写前的目录正文进入版本历史");
});

test("HTML 附件转笔记：link 模式改为行内笔记链接，keep 模式不改源笔记也不迁移附件 (DCC-002)", async () => {
  const folder = create("链接模式", null, "folder");
  const source = create("链接目录", folder.id);
  const a = addAttachment(source.resourceId, "a.html");
  setContent(source.resourceId, JSON.stringify({ type: "doc", content: [paragraph(attachmentText(a, "a.html"))] }));
  const linked = await convert({
    sourceNoteId: source.resourceId,
    sourceVersion: note(source.resourceId).version,
    placement: "notebook-root",
    replaceMode: "link",
    items: [item(a, "链接笔记")],
  });
  assert.equal(linked.status, 201, JSON.stringify(linked.body));
  const doc = JSON.parse(note(source.resourceId).content);
  assert.equal(doc.content[0].type, "paragraph");
  assert.equal(doc.content[0].content[0].text, "链接笔记");
  assert.equal(doc.content[0].content[0].marks[0].attrs.href, `note:${linked.body.created[0].noteId}`);

  const keepSource = create("保留目录", folder.id);
  const b = addAttachment(keepSource.resourceId, "b.html");
  const content = JSON.stringify({ type: "doc", content: [paragraph(attachmentText(b, "b.html"))] });
  setContent(keepSource.resourceId, content);
  const before = note(keepSource.resourceId);
  const kept = await convert({ sourceNoteId: keepSource.resourceId, placement: "notebook-root", replaceMode: "keep", items: [item(b, "保留笔记")] });
  assert.equal(kept.status, 201, JSON.stringify(kept.body));
  assert.equal(kept.body.source.changed, false);
  assert.equal(note(keepSource.resourceId).content, content);
  assert.equal(note(keepSource.resourceId).version, before.version);
  assert.equal(attachmentOwner(b), keepSource.resourceId);
});

test("HTML 附件转笔记：Markdown 源笔记独占行换成 ![[note:id]]，行内换成 [[note:id]] (DCC-002)", async () => {
  const folder = create("Markdown 目录", null, "folder");
  const source = create("MD 目录", folder.id, "markdown");
  const a = addAttachment(source.resourceId, "a.html");
  const b = addAttachment(source.resourceId, "b.html");
  const c = addAttachment(source.resourceId, "c.html");
  setContent(source.resourceId, [
    "# 目录",
    "",
    `[📎 a.html (2.0 KB)](/api/attachments/${a})`,
    `- [📎 b.html (2.0 KB)](/api/attachments/${b})`,
    "- 其他",
    "",
    `参见 [📎 c.html](/api/attachments/${c}) 一文`,
    "```",
    `[📎 a.html](/api/attachments/${a})`,
    "```",
  ].join("\n"), "markdown");
  const result = await convert({
    sourceNoteId: source.resourceId,
    sourceVersion: note(source.resourceId).version,
    placement: "notebook-root",
    replaceMode: "card",
    items: [item(a, "A"), item(b, "B"), item(c, "C")],
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  const [na, nb, nc] = result.body.created.map((entry: any) => entry.noteId);
  for (const entry of result.body.created) assert.equal(entry.treeParentId, folder.id);
  const withoutBlockIds = String(note(source.resourceId).content)
    .replace(/ \^blk_[\w-]+$/gm, "")
    .replace(/\n\^blk_[\w-]+$/, "");
  assert.equal(withoutBlockIds, [
    "# 目录",
    "",
    `![[note:${na}]]`,
    "",
    `![[note:${nb}]]`,
    "",
    "- 其他",
    "",
    `参见 [[note:${nc}]] 一文`,
    "```",
    `[📎 a.html](/api/attachments/${a})`,
    "```",
  ].join("\n"));
  assert.equal(attachmentOwner(a), source.resourceId, "代码块里仍引用的附件不迁移");
  assert.equal(attachmentOwner(b), nb);
});

test("HTML 附件转笔记放置位置：笔记本根目录、子笔记、选择的目录与根级文档", async () => {
  const folder = create("放置", null, "folder");
  const parentNote = create("上级笔记", folder.id);
  const source = create("嵌套目录", parentNote.id);
  const target = create("目标目录", folder.id, "folder");
  const ids = [1, 2, 3].map((index) => addAttachment(source.resourceId, `${index}.html`));
  const base = { sourceNoteId: source.resourceId, replaceMode: "keep" };
  const root = await convert({ ...base, placement: "notebook-root", items: [item(ids[0], "根")] });
  assert.equal(root.status, 201, JSON.stringify(root.body));
  assert.equal(nodeParent(root.body.created[0].treeNodeId), folder.id);
  const child = await convert({ ...base, placement: "child", items: [item(ids[1], "子")] });
  assert.equal(nodeParent(child.body.created[0].treeNodeId), source.id);
  const chosen = await convert({ ...base, placement: "folder", targetParentId: target.id, items: [item(ids[2], "选")] });
  assert.equal(nodeParent(chosen.body.created[0].treeNodeId), target.id);

  const rootDocument = create("根级目录");
  const d = addAttachment(rootDocument.resourceId, "d.html");
  const atRoot = await convert({ sourceNoteId: rootDocument.resourceId, replaceMode: "keep", placement: "notebook-root", items: [item(d, "根级")] });
  assert.equal(atRoot.status, 201, JSON.stringify(atRoot.body));
  assert.equal(nodeParent(atRoot.body.created[0].treeNodeId), null);
});

test("HTML 附件转笔记权限拒绝：无权源笔记、只读源笔记、无权目录与他人附件均不写入 (DCC-006)", async () => {
  const folder = create("权限", null, "folder");
  const source = create("权限目录", folder.id);
  const a = addAttachment(source.resourceId, "a.html");
  const content = JSON.stringify({ type: "doc", content: [paragraph(attachmentText(a, "a.html"))] });
  setContent(source.resourceId, content);
  const version = note(source.resourceId).version;
  const strangerNote = create("别人的笔记", null, "note", "stranger", "other");
  const foreign = addAttachment(strangerNote.resourceId, "foreign.html", "text/html", "stranger", "other");
  const otherFolder = create("他人空间目录", null, "folder", "stranger", "other");
  const notesBefore = count("notes");
  const cardBody = { sourceNoteId: source.resourceId, sourceVersion: version, placement: "child", replaceMode: "card", items: [item(a, "A")] };

  const stranger = await convert(cardBody, "stranger");
  assert.equal(stranger.status, 403);
  assert.equal(stranger.body.code, "SOURCE_FORBIDDEN");

  grant(source.id, "readonly", "readonly");
  const readOnlyCard = await convert(cardBody, "readonly");
  assert.equal(readOnlyCard.status, 403);
  assert.equal(readOnlyCard.body.code, "SOURCE_READ_ONLY");
  const readOnlyChild = await convert({ ...cardBody, replaceMode: "keep" }, "readonly");
  assert.equal(readOnlyChild.status, 403);
  assert.equal(readOnlyChild.body.code, "TARGET_FORBIDDEN");

  grant(source.id, "editor", "editor");
  const restrictedTarget = create("编辑者无权目录", null, "folder");
  const noCreate = await convert({ ...cardBody, placement: "folder", targetParentId: restrictedTarget.id }, "editor");
  assert.equal(noCreate.status, 403);
  assert.equal(noCreate.body.code, "TARGET_FORBIDDEN");

  const foreignAttachment = await convert({ ...cardBody, items: [item(foreign, "外部")] });
  assert.equal(foreignAttachment.status, 403);
  assert.equal(foreignAttachment.body.code, "ATTACHMENT_FORBIDDEN");
  const crossScope = await convert({ ...cardBody, placement: "folder", targetParentId: otherFolder.id });
  assert.equal(crossScope.status, 400);
  assert.equal(crossScope.body.code, "TARGET_SCOPE_MISMATCH");
  const missing = await convert({ ...cardBody, items: [item(randomUUID(), "不存在")] });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, "ATTACHMENT_NOT_FOUND");
  const pdf = addAttachment(source.resourceId, "x.pdf", "application/pdf");
  const notHtml = await convert({ ...cardBody, items: [item(pdf, "PDF")] });
  assert.equal(notHtml.status, 400);
  assert.equal(notHtml.body.code, "ATTACHMENT_NOT_HTML");

  assert.equal(count("notes"), notesBefore, "被拒绝的请求一篇笔记都没有创建");
  assert.equal(note(source.resourceId).content, content);
  assert.equal(note(source.resourceId).version, version);
  assert.equal(attachmentOwner(a), source.resourceId);
});

test("HTML 附件转笔记版本冲突：源笔记已更新时 409 并返回服务端版本，不创建笔记 (DCC-004)", async () => {
  const folder = create("冲突", null, "folder");
  const source = create("冲突目录", folder.id);
  const a = addAttachment(source.resourceId, "a.html");
  setContent(source.resourceId, JSON.stringify({ type: "doc", content: [paragraph(attachmentText(a, "a.html"))] }));
  const current = note(source.resourceId).version;
  const notesBefore = count("notes");
  const result = await convert({ sourceNoteId: source.resourceId, sourceVersion: current - 1, placement: "child", replaceMode: "card", items: [item(a, "A")] });
  assert.equal(result.status, 409);
  assert.equal(result.body.code, "VERSION_CONFLICT");
  assert.equal(result.body.currentVersion, current);
  assert.equal(count("notes"), notesBefore);
});

test("摘要卡片改写只放进接受块节点的容器，有序列表拆分后续号", () => {
  const id = randomUUID();
  const targets = new Map([[id, { noteId: "n1", title: "标题" }]]);
  const link = attachmentText(id, "a.html");
  const doc = {
    type: "doc",
    content: [
      { type: "orderedList", attrs: { start: 3 }, content: [
        { type: "listItem", content: [paragraph({ type: "text", text: "甲" })] },
        { type: "listItem", content: [paragraph(link)] },
        { type: "listItem", content: [paragraph({ type: "text", text: "乙" })] },
      ] },
      { type: "callout", content: [paragraph(link)] },
    ],
  };
  const { value, replaced } = links.rewriteTiptapAttachmentLinks(doc, targets, "card") as any;
  assert.deepEqual(value.content.map((node: any) => node.type), ["orderedList", "blockEmbed", "orderedList", "callout"]);
  assert.equal(value.content[0].attrs.start, 3);
  assert.equal(value.content[2].attrs.start, 5);
  assert.equal(value.content[3].content[0].content[0].marks[0].attrs.href, "note:n1", "未知容器里降级为行内链接");
  assert.equal(replaced.get(id), 2);
});

test("摘要卡片数据：resolve 返回标题、目录、摘要与可访问的封面签名地址，无权用户拿不到", async () => {
  const folder = create("卡片目录", null, "folder");
  const source = create("卡片源", folder.id);
  const a = addAttachment(source.resourceId, "card.html");
  const converted = await convert({ sourceNoteId: source.resourceId, placement: "child", replaceMode: "keep", items: [item(a, "卡片笔记")] });
  assert.equal(converted.status, 201, JSON.stringify(converted.body));
  const noteId = converted.body.created[0].noteId;
  const image = db.prepare("SELECT id FROM attachments WHERE noteId = ? AND mimeType = 'image/png'").get(noteId) as { id: string };

  const response = await app.request(`/blocks/resolve?link=${encodeURIComponent(`note:${noteId}`)}`, { headers: { "X-User-Id": "owner" } });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.block, null);
  assert.equal(body.note.title, "卡片笔记");
  assert.equal(body.note.notebookName, "卡片目录");
  assert.match(body.note.excerpt, /卡片笔记正文/);
  assert.equal(body.note.coverImage, `/api/attachments/${image.id}`);
  assert.match(body.accessUrls[image.id], /sig=/);

  const denied = await app.request(`/blocks/resolve?link=${encodeURIComponent(`note:${noteId}`)}`, { headers: { "X-User-Id": "stranger" } });
  assert.equal(denied.status, 404);
});
