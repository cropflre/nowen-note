import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import type { Hono } from "hono";
import type Database from "better-sqlite3";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-share-guest-edit-"));
Object.assign(process.env, { DB_PATH: path.join(directory, "test.db"), ELECTRON_USER_DATA: directory, JWT_SECRET: "share-guest-edit-fixture-secret" });

const OWNER = "owner";
const HOST = "https://notes.example.com";
const IMAGE = "11111111-1111-4111-8111-111111111111";
const text = (value: string) => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const doc = (...content: unknown[]) => JSON.stringify({ type: "doc", content });
const deck = JSON.stringify({ version: 1, slides: [{ id: "s1", title: "季度汇报", bullets: ["收入"], notes: "别说漏嘴：下周裁员" }] });
const page = "<!DOCTYPE html><html><head><style>p{color:red}</style></head><body><p>网页正文</p></body></html>";
const sheet = JSON.stringify({ cells: { A1: { value: "单价" } } });

let db: Database.Database;
let owner: Hono;
let guest: Hono;
let closeDb: () => void;
let sequence = 0;

before(async () => {
  const [schema, shares, { ensureMindmapSchema }] = await Promise.all([
    import("../src/db/schema"), import("../src/routes/shares"), import("../src/lib/mindmap-schema"),
  ]);
  closeDb = schema.closeDb;
  db = schema.getDb();
  ensureMindmapSchema(db);
  owner = shares.sharesRouter;
  guest = shares.sharedRouter;
  db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(OWNER, OWNER);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('nb', ?, '目录')").run(OWNER);
});

after(() => {
  closeDb?.();
  fs.rmSync(directory, { recursive: true, force: true });
});

interface NoteFields { content: string; contentFormat?: string; noteType?: string; contentText?: string; title?: string }
function addNote({ content, contentFormat = "tiptap-json", noteType = "normal", contentText = "", title = "分享的笔记" }: NoteFields) {
  const id = `note-${sequence += 1}`;
  db.prepare(`INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type, version)
    VALUES (?, ?, 'nb', ?, ?, ?, ?, ?, 1)`).run(id, OWNER, title, content, contentText, contentFormat, noteType);
  return id;
}
const noteOf = (id: string) => db.prepare("SELECT title, content, contentText, contentFormat, version FROM notes WHERE id = ?")
  .get(id) as { title: string; content: string; contentText: string; contentFormat: string; version: number };

async function call(router: Hono, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await router.request(url, {
    method,
    headers: { "Content-Type": "application/json", "X-User-Id": OWNER, "X-Forwarded-Host": "notes.example.com", "X-Forwarded-Proto": "https", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() as Record<string, any> };
}
const createShare = (noteId: string, permission: string) => call(owner, "POST", "/", { noteId, permission });
/** 旧版本允许给任何笔记开放编辑，库里可能已经有这样的分享。 */
function addShare(noteId: string, permission = "edit") {
  const token = `share-token-${sequence += 1}`;
  db.prepare("INSERT INTO shares (id, noteId, ownerId, shareToken, permission) VALUES (?, ?, ?, ?, ?)").run(token, noteId, OWNER, token, permission);
  return token;
}
const read = async (token: string) => (await call(guest, "GET", `/${token}/content`)).data;
const save = (token: string, body: Record<string, unknown>) => call(guest, "PUT", `/${token}/content`, { guestName: "访客甲", ...body });

const READ_ONLY: Record<string, NoteFields> = {
  演示文稿: { content: deck, contentFormat: "ppt-json", noteType: "ppt" },
  旧服务端同步来的演示文稿: { content: deck, contentFormat: "ppt-json" },
  轻量表格: { content: "", noteType: "sheet" },
  "Excel 表格": { content: "", noteType: "excel" },
  网页: { content: page, contentFormat: "html" },
  网页片段: { content: "<p>剪藏</p>", contentFormat: "html" },
  按富文本存下的整页网页: { content: `<!-- clipper -->\n${page}` },
};

test("演示文稿、表格和网页不能开放访客编辑，新建和修改分享都拒绝", async () => {
  for (const [name, fields] of Object.entries(READ_ONLY)) {
    const id = addNote(fields);
    for (const permission of ["edit", "edit_auth"]) {
      const created = await createShare(id, permission);
      assert.equal(created.status, 400, `${name} ${permission}`);
      assert.match(created.data.code, /SHARE_EDIT_UNSUPPORTED$/, name);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shares WHERE noteId = ?").pluck().get(id), 0, name);
    const shared = await createShare(id, "comment");
    assert.equal(shared.status, 201, name);
    const updated = await call(owner, "PUT", `/${shared.data.id}`, { permission: "edit", isActive: 0 });
    assert.equal(updated.status, 400, name);
    assert.deepEqual(db.prepare("SELECT permission, isActive FROM shares WHERE id = ?").get(shared.data.id), { permission: "comment", isActive: 1 }, name);
    assert.equal((await call(owner, "PUT", `/${shared.data.id}`, { permission: "view" })).status, 200, name);
  }
  for (const fields of [{ content: doc(text("正文")) }, { content: "# 正文", contentFormat: "markdown" }, { content: "正文", contentFormat: "plaintext" }, { content: doc(text("正文")), noteType: "word" }]) {
    assert.equal((await createShare(addNote(fields), "edit")).status, 201, JSON.stringify(fields));
  }
});

test("以前开放过编辑的演示文稿、表格和网页，访客只能看和评论，存回来的内容不会写进去", async () => {
  for (const [name, fields] of Object.entries(READ_ONLY)) {
    if (fields.noteType === "excel") continue;
    const id = addNote(fields);
    const token = addShare(id);
    assert.equal((await call(guest, "GET", `/${token}`)).data.permission, "comment", name);
    assert.equal((await read(token)).permission, "comment", name);
    assert.equal((await call(owner, "GET", `/note/${id}`)).data[0].permission, "comment", `${name}：主人看到的权限和访客实际的一致`);
    if (!fields.content.includes("clipper")) {
      const managed = (await call(owner, "GET", "/?management=1&pageSize=100")).data.items as { noteId: string; permission: string }[];
      assert.equal(managed.find((item) => item.noteId === id)?.permission, "comment", name);
    }
    const saved = await save(token, { title: "改过", content: doc(text("覆盖")), contentText: "覆盖", contentFormat: fields.contentFormat ?? "tiptap-json", version: 1 });
    assert.equal(saved.status, 400, name);
    assert.equal(saved.data.code, "SHARE_EDIT_UNSUPPORTED", name);
    assert.equal(noteOf(id).content, fields.content, name);
    assert.equal(noteOf(id).version, 1, name);
    assert.equal((await call(guest, "POST", `/${token}/comments`, { content: "看过了", guestName: "访客甲" })).status, 201, name);
  }
});

test("访客存的正文和笔记格式对不上就拒绝，原文不变", async () => {
  const cases: [NoteFields, Record<string, unknown>][] = [
    [{ content: "# 标题\n\n正文", contentFormat: "markdown" }, { content: doc(text("正文")), contentFormat: "markdown" }],
    [{ content: "# 标题\n\n正文", contentFormat: "markdown" }, { content: doc(text("正文")), contentFormat: "tiptap-json" }],
    [{ content: doc(text("正文")) }, { content: "# 正文", contentFormat: "tiptap-json" }],
    [{ content: doc(text("正文")) }, { content: "# 正文", contentFormat: "markdown" }],
    [{ content: "正文", contentFormat: "plaintext" }, { content: "正文", contentFormat: "html" }],
    [{ content: doc(text("正文")) }, { contentFormat: "ppt-json" }],
  ];
  for (const [fields, body] of cases) {
    const id = addNote(fields);
    const saved = await save(addShare(id), { ...body, version: 1 });
    assert.equal(saved.status, 409, JSON.stringify(body));
    assert.equal(saved.data.code, "SHARE_PAGE_OUTDATED");
    assert.deepEqual([noteOf(id).content, noteOf(id).contentFormat, noteOf(id).version], [fields.content, fields.contentFormat ?? "tiptap-json", 1]);
  }
  const plain = addNote({ content: "正文", contentFormat: "plaintext" });
  assert.equal((await save(addShare(plain), { content: doc(text("示例")), version: 1 })).status, 200, "纯文本里写一段 JSON 也是正文");
});

test("访客保存后附件地址仍是相对路径，主人原来写的完整地址不变", async () => {
  const own = `${HOST}/api/attachments/${IMAGE}/image.png`;
  const markdown = `![图](/api/attachments/${IMAGE})\n\n[文件](/api/attachments/${IMAGE}?download=1)\n\n![外链](${own})\n`;
  const rich = doc({ type: "image", attrs: { src: `/api/attachments/${IMAGE}` } }, { type: "video", attrs: { src: `/api/attachments/${IMAGE}?inline=1` } },
    { type: "paragraph", content: [{ type: "text", text: "文件", marks: [{ type: "link", attrs: { href: `/api/attachments/${IMAGE}` } }] }] });
  for (const [fields, append] of [
    [{ content: markdown, contentFormat: "markdown" }, (value: string) => `${value}\n访客写的\n`],
    [{ content: rich }, (value: string) => { const parsed = JSON.parse(value); return JSON.stringify({ ...parsed, content: [...parsed.content, text("访客写的")] }); }],
  ] as [NoteFields, (value: string) => string][]) {
    const id = addNote(fields);
    const token = addShare(id);
    const shown = await read(token);
    assert.ok(shown.content.includes(`"${HOST}/api/attachments/`) || shown.content.includes(`(${HOST}/api/attachments/`));
    const saved = await save(token, { content: append(shown.content), contentText: "正文", contentFormat: fields.contentFormat, version: shown.version });
    assert.equal(saved.status, 200);
    assert.equal(noteOf(id).content, append(fields.content));
  }
  const blob = addNote({ content: doc(text("正文")) });
  const refused = await save(addShare(blob), { content: doc({ type: "image", attrs: { src: "blob:https://other.example/1" } }), version: 1 });
  assert.equal(refused.status, 400);
  assert.equal(refused.data.code, "TRANSIENT_IMAGE_SOURCE");
  assert.equal(noteOf(blob).content, doc(text("正文")));
});

test("主人只置顶、移动或改了标题时访客接着存得上，正文真被改过才算冲突", async () => {
  for (const fields of [{ content: "第一段\n\n第二段 ^blk_0b7a2ff4-a312-4bec-9e84-590060cb4193", contentFormat: "markdown" }, { content: doc(text("第一段")) }]) {
    const id = addNote(fields);
    const token = addShare(id);
    const shown = await read(token);
    assert.equal(typeof shown.contentRevision, "string");
    const edited = fields.contentFormat ? "第一段\n\n第二段，访客写的 ^blk_0b7a2ff4-a312-4bec-9e84-590060cb4193" : doc(text("第一段，访客写的"));
    const body = { content: edited, contentText: "访客写的", contentFormat: fields.contentFormat ?? "tiptap-json", version: shown.version };

    db.prepare("UPDATE notes SET isPinned = 1, title = '主人改的标题', version = version + 2 WHERE id = ?").run(id);
    const withoutRevision = await save(token, body);
    assert.equal(withoutRevision.status, 409, "旧页面不带正文编号，照旧提示冲突");
    const saved = await save(token, { ...body, contentRevision: shown.contentRevision });
    assert.equal(saved.status, 200);
    assert.deepEqual([noteOf(id).content, noteOf(id).title, noteOf(id).version], [edited, "主人改的标题", 4]);
    assert.equal(saved.data.version, 4);
    assert.equal(saved.data.contentRevision, (await read(token)).contentRevision);

    const ownerText = fields.contentFormat ? "主人重写" : doc(text("主人重写"));
    db.prepare("UPDATE notes SET content = ?, version = version + 1 WHERE id = ?").run(ownerText, id);
    const conflicted = await save(token, { ...body, version: saved.data.version, contentRevision: saved.data.contentRevision });
    assert.equal(conflicted.status, 409);
    assert.equal(conflicted.data.code, "VERSION_CONFLICT");
    const newestVersion = await save(token, { ...body, version: noteOf(id).version, contentRevision: saved.data.contentRevision });
    assert.equal(newestVersion.status, 409, "版本号是最新的，动手改时的正文却是旧的，也不能盖掉主人写的");
    assert.equal(noteOf(id).content, ownerText);
  }
});

test("上一次保存的回应丢了，重发同样的内容算保存成功，不会报冲突也不多存一份", async () => {
  const id = addNote({ content: "正文", contentFormat: "markdown", contentText: "正文", title: "标题" });
  const token = addShare(id);
  const shown = await read(token);
  const body = { title: "访客改的", baseTitle: "标题", content: "正文，访客写的", contentText: "正文，访客写的", contentFormat: "markdown", version: shown.version, contentRevision: shown.contentRevision };
  assert.equal((await save(token, body)).status, 200);
  const again = await save(token, body);
  assert.equal(again.status, 200);
  assert.equal(again.data.version, 2);
  assert.equal(again.data.contentRevision, (await read(token)).contentRevision);
  assert.deepEqual([noteOf(id).title, noteOf(id).content, noteOf(id).version], ["访客改的", "正文，访客写的", 2]);
  assert.equal(db.prepare("SELECT COUNT(*) FROM note_versions WHERE noteId = ?").pluck().get(id), 1);
});

test("访客改标题时主人也改了标题，保留主人的并提示冲突；只改标题不动正文", async () => {
  const id = addNote({ content: "正文", contentFormat: "markdown", title: "旧标题" });
  const token = addShare(id);
  const shown = await read(token);
  db.prepare("UPDATE notes SET title = '主人改的', version = version + 1 WHERE id = ?").run(id);
  const refused = await save(token, { title: "访客改的", baseTitle: "旧标题", version: shown.version, contentRevision: shown.contentRevision });
  assert.equal(refused.status, 409);
  assert.equal(noteOf(id).title, "主人改的");
  db.prepare("UPDATE notes SET isPinned = 1, version = version + 1 WHERE id = ?").run(id);
  const saved = await save(token, { title: "访客改的", baseTitle: "主人改的", version: 2, contentRevision: shown.contentRevision });
  assert.equal(saved.status, 200);
  assert.deepEqual([noteOf(id).title, noteOf(id).content, noteOf(id).contentFormat], ["访客改的", "正文", "markdown"]);
});

test("HTML 公开分享只下发静态正文，访客不能读取交互源码或覆盖原笔记", async () => {
  const page = "<html><body>三角形</body></html>";
  const stored = page + "<!--nowen-interactive-v1:QUJDRA==-->";
  const id = addNote({ content: stored, contentFormat: "html", contentText: "三角形" });
  const token = addShare(id, "edit");
  const shown = await read(token);
  assert.equal(shown.content, page);
  assert.equal(shown.contentText, "三角形");
  assert.equal(JSON.stringify(shown).includes("QUJDRA=="), false);
  assert.equal((await save(token, { content: "x", version: shown.version })).status, 400);
  assert.equal(noteOf(id).content, stored);
});

test("分享出去的演示文稿不带演讲备注，轻量表格带上表格数据", async () => {
  const id = addNote({ content: deck, contentFormat: "ppt-json", noteType: "ppt", contentText: "季度汇报\n收入\n别说漏嘴：下周裁员" });
  const shown = await read(addShare(id, "view"));
  assert.equal(JSON.stringify(shown).includes("裁员"), false);
  assert.equal(JSON.parse(shown.content).slides[0].title, "季度汇报");
  assert.match(shown.contentText, /季度汇报/);
  assert.match(noteOf(id).content, /裁员/, "主人自己的笔记不变");
  const broken = await read(addShare(addNote({ content: "别说漏嘴", contentFormat: "ppt-json", noteType: "ppt", contentText: "别说漏嘴" }), "view"));
  assert.equal(JSON.stringify(broken).includes("漏嘴"), false, "读不懂的演示文稿不原样给出");

  const table = addNote({ content: "", noteType: "sheet" });
  db.prepare("INSERT INTO sheets (noteId, userId, data) VALUES (?, ?, ?)").run(table, OWNER, sheet);
  const shared = await read(addShare(table, "view"));
  assert.equal(shared.sheetData, sheet);
  assert.equal(shared.noteType, "sheet");
});

test("笔记移到回收站后分享链接打不开也存不进去，恢复后照常", async () => {
  const id = addNote({ content: "已删除的正文", contentFormat: "markdown" });
  const token = addShare(id);
  db.prepare("UPDATE notes SET isTrashed = 1 WHERE id = ?").run(id);
  for (const url of [`/${token}`, `/${token}/content`, `/${token}/poll`, `/${token}/comments`]) {
    const response = await call(guest, "GET", url);
    assert.equal(response.status, 404, url);
    assert.equal(JSON.stringify(response.data).includes("正文"), false, url);
  }
  assert.equal((await save(token, { content: "访客写的", version: 1 })).status, 404);
  assert.equal(noteOf(id).content, "已删除的正文");
  db.prepare("UPDATE notes SET isTrashed = 0 WHERE id = ?").run(id);
  assert.equal((await read(token)).content, "已删除的正文");
});

test("访客改导图不会弄丢节点上的附件和任务，也不能把别的文件挂进来", async () => {
  const attachments = [
    { id: IMAGE, name: "合同.pdf", mimeType: "application/pdf", size: 12 },
    { id: "picture-1", name: "题图.png", mimeType: "image/png", size: 24, previewWidth: 240, noteKey: "example" },
  ];
  const node = (id: string, label: string, extra: object = {}) => ({ id, text: label, children: [], ...extra });
  const stored = { root: node("root", "计划", { children: [node("c1", "签约", { attachments, taskId: "task-1", note: "![题图](#example)" }), node("c2", "付款", { attachments })] }) };
  db.prepare("INSERT INTO mindmaps (id, userId, title, data, updatedAt) VALUES ('map', ?, '导图', ?, '2026-12-14 00:00:00.000')").run(OWNER, JSON.stringify(stored));
  const mapOf = () => {
    const row = db.prepare("SELECT data, updatedAt FROM mindmaps WHERE id = 'map'").get() as { data: string; updatedAt: string };
    return { ...row, nodes: JSON.parse(row.data).root.children as Array<Record<string, unknown>> };
  };
  const share = await call(owner, "POST", "/", { mindmapId: "map", permission: "edit" });
  assert.equal(share.status, 201);
  const token = share.data.shareToken as string;

  const shown = await read(token);
  for (const secret of [IMAGE, "picture-1", "task-1", "previewWidth"]) assert.ok(!shown.mindmapData.includes(secret), `公开页面看不到 ${secret}`);
  const edited = JSON.parse(shown.mindmapData);
  edited.root.children = [
    { ...edited.root.children[0], text: "已签约" },
    node("c3", "访客加的", { attachments: [{ id: "somebody-elses-file", name: "x" }], taskId: "somebody-elses-task" }),
  ];
  const body = { mindmapData: JSON.stringify(edited), expectedUpdatedAt: shown.updatedAt };
  const saved = await save(token, body);
  assert.equal(saved.status, 200);
  assert.ok(!saved.data.mindmapData.includes(IMAGE));
  assert.deepEqual(mapOf().nodes, [node("c1", "已签约", { attachments, taskId: "task-1", note: "![题图](#example)" }), node("c3", "访客加的")]);

  // 回应丢了，页面原样重发：已经存着同样的内容，不能当成和别人冲突。
  const { updatedAt } = mapOf();
  const again = await save(token, body);
  assert.deepEqual([again.status, again.data.updatedAt, mapOf().updatedAt], [200, updatedAt, updatedAt]);

  const late = await save(token, { ...body, title: "晚到的标题" });
  assert.deepEqual([late.status, late.data.code], [409, "VERSION_CONFLICT"]);
});
