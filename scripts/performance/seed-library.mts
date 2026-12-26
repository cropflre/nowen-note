/**
 * 生成合成笔记库。同样的参数每次得到同样的内容，不含任何真实数据。
 *
 *   node --import tsx scripts/performance/seed-library.mts --root <代码目录> --out <数据目录> --notes 10000 --folders 1000
 *
 * 先用生产后端建库和注册账号，再用同一份代码的数据库连接写入，触发器、全文索引和目录树都由产品自己维护。
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { options, random, signIn, startServer } from "./lib.mjs";

const args = options({ root: process.cwd(), out: "", notes: "10000", folders: "1000", tags: "2000", files: "300" }) as Record<string, string>;
const root = path.resolve(args.root), out = path.resolve(args.out);
const [notes, folders, tags, files] = [args.notes, args.folders, args.tags, args.files].map(Number);
if (!args.out || (fs.existsSync(out) && fs.readdirSync(out).length)) throw new Error("--out 必须是空目录");
fs.mkdirSync(out, { recursive: true });

const pick = random(20261223);
const id = () => [8, 4, 4, 4, 12].map((size, part) => Array.from({ length: size }, (_, index) => part === 2 && index === 0 ? "4" : part === 3 && index === 0 ? "89ab"[Math.floor(pick() * 4)] : Math.floor(pick() * 16).toString(16)).join("")).join("-");
const WORDS = "同步 笔记 附件 目录 收藏 标签 编辑器 服务器 本地 数据库 版本 冲突 备份 恢复 搜索 列表 分享 权限 团队 日程 任务 财务 图片 视频 表格 公式 代码 网络 断网 重连 队列 缓存 迁移 索引 加密 密码 登录 设备 手机 桌面 浏览器 插件 主题 语言 项目 计划 总结 会议 记录 学习 旅行 阅读 设计 测试 发布 回归 性能 基线 样本 结果 问题 原因 方案 步骤 sync offline release editor backup search index queue retry note".split(" ");
const sentence = (length: number) => { let text = ""; while (text.length < length) text += WORDS[Math.floor(pick() * WORDS.length)] + (pick() < 0.12 ? "，" : ""); return `${text.slice(0, length - 1)}。`; };
const paragraphs = (count: number, length: number) => Array.from({ length: count }, () => sentence(length));
const markdown = (lines: string[]) => lines.map((line, index) => index % 8 === 0 ? `## 第 ${index / 8 + 1} 节\n\n${line}` : line).join("\n\n");
const richText = (lines: string[]) => JSON.stringify({ type: "doc", content: lines.flatMap((line, index) => [
  ...(index % 8 === 0 ? [{ type: "heading", attrs: { level: 2, blockId: `blk_h${index}` }, content: [{ type: "text", text: `第 ${index / 8 + 1} 节` }] }] : []),
  { type: "paragraph", attrs: { blockId: `blk_p${index}` }, content: [{ type: "text", text: line }] },
]) });
/** 图文混排：标题、段落、任务、表格、引用、代码、图片。 */
const complex = (blocks: number, images: string[]) => JSON.stringify({ type: "doc", content: Array.from({ length: blocks }, (_, index) => {
  const text = (value: string) => [{ type: "text", text: value }], block = { blockId: `blk_c${index}` };
  const cell = (type: string) => ({ type, content: [{ type: "paragraph", content: text(sentence(12)) }] });
  switch (index % 8) {
    case 0: return { type: "heading", attrs: { level: 2, ...block }, content: text(`混排 ${index / 8 + 1}`) };
    case 1: return { type: "taskList", content: [false, true, false].map((checked) => ({ type: "taskItem", attrs: { checked }, content: [{ type: "paragraph", content: text(sentence(20)) }] })) };
    case 2: return { type: "table", content: [0, 1, 2, 3].map((row) => ({ type: "tableRow", content: [0, 1, 2, 3].map(() => cell(row ? "tableCell" : "tableHeader")) })) };
    case 3: return { type: "blockquote", attrs: block, content: [{ type: "paragraph", content: text(sentence(60)) }] };
    case 4: return { type: "codeBlock", attrs: { language: "typescript", ...block }, content: text(`const value${index} = await load(${index});\nif (!value${index}) throw new Error("missing");`) };
    case 5: return { type: "image", attrs: { src: `/api/attachments/${images[index % images.length]}`, alt: `图 ${index}`, ...block } };
    default: return { type: "paragraph", attrs: block, content: text(sentence(100)) };
  }
}) });

function png(size: number) {
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE(crc32(body)); return Buffer.concat([head, body, tail]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 2, 0, 0, 0], 8);
  const base = [pick() * 200, pick() * 200, pick() * 200], pixels = Buffer.alloc((size * 3 + 1) * size);
  for (let index = 0; index < pixels.length; index += 1) pixels[index] = index % (size * 3 + 1) ? base[index % 3] + pick() * 55 : 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

const account = { username: "perf_synthetic", password: randomBytes(12).toString("hex") };
const server = await startServer({ root, data: out });
let userId = "";
try {
  const registered = await fetch(`${server.url}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(account) });
  if (!registered.ok) throw new Error(`注册失败：${registered.status} ${await registered.text()}`);
  const { session, call } = await signIn(server.url, account);
  userId = session.user.id;
  await call("/onboarding/welcome", { method: "POST", body: {} }); // 欢迎指南只发一次，先领掉，页面测试才稳定
} finally { await server.stop(); }

process.env.DB_PATH = path.join(out, "nowen-note.db"); process.chdir(out);
const load = (file: string) => import(pathToFileURL(path.join(root, "backend/src", file)).href);
for (const name of ["knowledge-tree", "task-metadata", "task-time-planning", "task-inbox"]) await load(`runtime/${name}-migration-bootstrap.ts`);
const { getDb, closeDb } = await load("db/schema.ts");
const db = getDb();
const time = (minutes: number) => new Date(Date.UTC(2026, 11, 1) - minutes * 60_000).toISOString().slice(0, 19).replace("T", " ");
const chosen: Record<string, unknown> = { account, userId, notes, folders, tags, files };

const folderIds: string[] = [], depth: number[] = [], tagIds: string[] = [], imageIds: string[] = [], noteIds: string[] = [];
db.transaction(() => {
  const insert = db.prepare("INSERT INTO notebooks(id,userId,parentId,name,sortOrder,isExpanded,createdAt,updatedAt) VALUES (?,?,?,?,?,0,?,?)");
  for (let index = 0; index < folders; index += 1) {
    let parent = index < 20 ? -1 : Math.floor(pick() * index); // 最多 6 层
    while (parent >= 0 && depth[parent] >= 5) parent = Math.floor(pick() * index);
    folderIds.push(id()); depth.push(parent < 0 ? 0 : depth[parent] + 1);
    insert.run(folderIds[index], userId, parent < 0 ? null : folderIds[parent], `目录 ${index}`, index, time(index), time(index));
  }
  const tag = db.prepare("INSERT INTO tags(id,userId,name,createdAt) VALUES (?,?,?,?)");
  for (let index = 0; index < tags; index += 1) { tagIds.push(id()); tag.run(tagIds[index], userId, `标签${index}`, time(index)); }
})();

const insertNote = db.prepare(`INSERT INTO notes(id,userId,notebookId,title,content,contentText,contentFormat,isPinned,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)`);
const insertTag = db.prepare("INSERT OR IGNORE INTO note_tags(noteId,tagId) VALUES (?,?)");
const insertFavorite = db.prepare("INSERT INTO favorites(userId,noteId,createdAt) VALUES (?,?,?)");
const insertVersion = db.prepare("INSERT INTO note_versions(id,noteId,userId,title,content,contentText,contentFormat,version,createdAt) VALUES (?,?,?,?,?,?,?,?,?)");
const insertFile = db.prepare("INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path,createdAt,uploadSource) VALUES (?,?,?,?,'image/png',?,?,?,'editor')");
const insertReference = db.prepare("INSERT OR IGNORE INTO attachment_references(attachmentId,noteId) VALUES (?,?)");
const attach = (noteId: string, minutes: number) => {
  const fileId = id(), relative = `2026/11/${fileId}.png`, bytes = png(160 + Math.floor(pick() * 120));
  // 后端以数据目录为工作目录启动，附件固定放在其中的 data/attachments。
  const file = path.join(out, "data/attachments", relative);
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes);
  insertFile.run(fileId, noteId, userId, `图片 ${imageIds.length}.png`, bytes.length, relative, time(minutes)); insertReference.run(fileId, noteId); imageIds.push(fileId);
  return fileId;
};
for (let start = 0; start < notes; start += 500) db.transaction(() => {
  for (let index = start; index < Math.min(notes, start + 500); index += 1) {
    const noteId = id(), lines = paragraphs(16, 107), minutes = Math.floor(index / 10) * 10 + 60, rich = index % 2 === 0;
    noteIds.push(noteId);
    // 每 10 篇共用时间戳，每 333 篇置顶一篇，每 50 篇收藏一篇，每 10 篇有 3 个历史版本。
    insertNote.run(noteId, userId, folderIds[Math.floor(pick() * folders)], `合成笔记 ${index} ${sentence(10)}`, rich ? richText(lines) : markdown(lines), lines.join("\n"), rich ? "tiptap-json" : "markdown", index % 333 === 0 ? 1 : 0, time(minutes + 1000), time(minutes));
    if (index < files) { const fileId = attach(noteId, minutes); if (!rich) db.prepare("UPDATE notes SET content = content || ? WHERE id = ?").run(`\n\n![图](/api/attachments/${fileId})`, noteId); }
    for (let count = index % 4; count > 0; count -= 1) insertTag.run(noteId, tagIds[Math.floor(pick() * tags)]);
    if (index % 50 === 0) insertFavorite.run(userId, noteId, time(minutes));
    if (index % 10 === 0) for (let version = 1; version <= 3; version += 1) insertVersion.run(id(), noteId, userId, `旧标题 ${version}`, rich ? richText(lines) : markdown(lines), lines.join("\n"), rich ? "tiptap-json" : "markdown", version, time(minutes + 500 - version));
  }
})();

// 页面测试专用的长文和混排，置于列表最前。
db.transaction(() => {
  const book = folderIds[0]; let minutes = 0;
  const special = (key: string, title: string, format: string, content: string, text: string) => { const noteId = id(); insertNote.run(noteId, userId, book, title, content, text, format, 0, time(2000), time(minutes += 1)); chosen[key] = noteId; };
  for (const [key, size] of [["rich10k", 10_000], ["rich100k", 100_000]] as const) { const lines = paragraphs(size / 100, 100); special(key, `富文本 ${size} 字`, "tiptap-json", richText(lines), lines.join("\n")); }
  const lines = paragraphs(1000, 100); special("markdown100k", "Markdown 100000 字", "markdown", markdown(lines), lines.join("\n"));
  special("complexRich", "图文混排", "tiptap-json", complex(400, imageIds.length ? imageIds : ["missing"]), "图文混排");
  for (const key of ["plainA", "plainB", "plainC"]) { const body = paragraphs(5, 100); special(key, `普通笔记 ${key}`, "tiptap-json", richText(body), body.join("\n")); }
})();
db.prepare("INSERT OR IGNORE INTO attachment_references(attachmentId,noteId) SELECT id, ? FROM attachments WHERE userId = ?").run(chosen.complexRich, userId);
// 不跑 ANALYZE：用户的数据库从来没有统计信息，带着统计信息测会把慢查询藏起来。
db.pragma("wal_checkpoint(TRUNCATE)");
const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const totals = Object.fromEntries(["notes", "notebooks", "knowledge_tree_nodes", "tags", "note_tags", "favorites", "note_versions", "attachments"].map((table) => [table, count(table)]));
const summary = {
  ...chosen, folder: folderIds[0], tagSample: tagIds.slice(0, 20),
  ownNotes: (db.prepare("SELECT COUNT(*) AS n FROM notes WHERE userId = ? AND isTrashed = 0").get(userId) as { n: number }).n,
  sampleNotes: noteIds.filter((_, index) => index % Math.ceil(notes / 400) === (notes > 400 ? 1 : 0)), totals,
};
closeDb();
fs.writeFileSync(path.join(out, "library.json"), JSON.stringify({ ...summary, bytes: fs.statSync(path.join(out, "nowen-note.db")).size }, null, 2));
console.log(JSON.stringify({ totals, databaseMB: Math.round(fs.statSync(path.join(out, "nowen-note.db")).size / 2 ** 20) }));
process.exit(0);
