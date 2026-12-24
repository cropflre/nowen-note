import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-search-experience-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

const OWNER_ID = "search-owner";
const OTHER_ID = "search-other";
const NOTEBOOK_ID = "search-notebook";
const ENGLISH_NOTE_ID = "search-english";
const CHINESE_NOTE_ID = "search-chinese";
const FULLWIDTH_NOTE_ID = "search-fullwidth";
const CPP_NOTE_ID = "search-cpp";
const C_NOTE_ID = "search-c";
const META_NOTE_ID = "search-meta";
const MUTABLE_NOTE_ID = "search-mutable";
const STALE_NOTE_ID = "search-stale-content";
const MINDMAP_ID = "11111111-2222-4333-8444-555555555555";
const FLOWCHART_ID = "11111111-2222-4333-8444-666666666666";
const SHEET_ID = "search-sheet";

let app: Hono;
let getDb: () => Database.Database;
let closeDb: () => void;

function db() {
  return getDb();
}

async function search(userId: string, query: string) {
  const response = await app.request(`/search?q=${encodeURIComponent(query)}`, {
    headers: { "X-User-Id": userId },
  });
  return { status: response.status, headers: response.headers, json: await response.json() as any[] };
}

function insertNote(
  id: string,
  title: string,
  contentText: string,
  contentFormat = "markdown",
  content?: string,
) {
  const storedContent = content ?? (contentFormat === "tiptap-json"
    ? JSON.stringify({
        type: "doc",
        content: [{
          type: "paragraph",
          content: [{ type: "text", text: contentText }],
        }],
      })
    : contentText);
  db().prepare(`
    INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, OWNER_ID, NOTEBOOK_ID, title, storedContent, contentText, contentFormat);
}

test.before(async () => {
  const [routeModule, schemaModule] = await Promise.all([
    import("../src/routes/search"),
    import("../src/db/schema"),
  ]);

  app = new Hono();
  app.route("/search", routeModule.default);
  getDb = schemaModule.getDb;
  closeDb = schemaModule.closeDb;

  db().prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)")
    .run(OWNER_ID, OWNER_ID, "hash");
  db().prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(OWNER_ID);
  db().prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, ?)")
    .run(OTHER_ID, OTHER_ID, "hash");
  db().prepare("INSERT INTO notebooks (id, userId, name, icon) VALUES (?, ?, ?, ?)")
    .run(NOTEBOOK_ID, OWNER_ID, "Search notes", "🔎");

  insertNote(
    ENGLISH_NOTE_ID,
    "Alpha alpha guide",
    "An alpha example with another ALPHA occurrence.",
  );
  insertNote(
    CHINESE_NOTE_ID,
    "中文全文检索",
    "搜索体验需要突出搜索关键词，并展示搜索结果。",
    "tiptap-json",
  );
  insertNote(FULLWIDTH_NOTE_ID, "兼容字符", "发布编号是ＡＢＣ１２３。", "tiptap-json");
  insertNote(CPP_NOTE_ID, "Modern C++ handbook", "RAII and templates");
  insertNote(C_NOTE_ID, "C language handbook", "Pointers and memory");
  insertNote(META_NOTE_ID, "Release planning", "This note deliberately has no metadata keywords.");
  insertNote(MUTABLE_NOTE_ID, "Mutable note", "before unique-old-keyword");
  insertNote(
    STALE_NOTE_ID,
    "Historical stale note",
    "",
    "markdown",
    "# Historical note\n\nhistoricalrepairkeyword",
  );
  db().prepare("INSERT INTO mindmaps (id, userId, title, data) VALUES (?, ?, ?, ?)")
    .run(
      MINDMAP_ID,
      OWNER_ID,
      "知识星图 唯一脑图检索词",
      JSON.stringify({
        root: {
          id: "root",
          text: "知识星图",
          children: [
            { id: "node-1", text: "Agent 编排中的唯一脑图节点词", children: [] },
          ],
        },
      }),
    );

  db().prepare("INSERT INTO mindmaps (id, userId, title, data) VALUES (?, ?, ?, ?)")
    .run(
      FLOWCHART_ID,
      OWNER_ID,
      "原料药生产",
      JSON.stringify({
        kind: "flowchart",
        root: { id: "root", text: "占位标题检索词", children: [{ id: "flow-upgrade-hint", text: "这是一张流程图，请升级到最新版本查看", children: [] }] },
        flow: {
          version: 1,
          nodes: [
            { id: "a", shape: "process", x: 0, y: 0, width: 140, height: 56, text: "结晶釜降温检索词" },
            { id: "b", shape: "process", x: 200, y: 0, width: 140, height: 56, text: 7 },
            null,
          ],
          edges: [{ id: "e", from: { nodeId: "a", side: "right" }, to: { nodeId: "b", side: "left" }, label: "溢流管线检索词" }],
        },
      }),
    );

  insertNote(SHEET_ID, "服务器清单", "", "tiptap-json", "{}");
  db().prepare("UPDATE notes SET note_type = 'sheet' WHERE id = ?").run(SHEET_ID);
  db().prepare("INSERT INTO sheets (noteId, userId, data) VALUES (?, ?, ?)")
    .run(
      SHEET_ID,
      OWNER_ID,
      JSON.stringify({
        version: 1,
        rows: [{ id: "r1", height: 32 }, { id: "r2", height: 32 }],
        columns: [
          { id: "c1", title: "机房", width: 120, type: "text", align: "left" },
          { id: "c2", title: "地址", width: 140, type: "text", align: "left" },
        ],
        cells: {
          "r1:c1": "深圳机房A",
          "r1:c2": "10.24.8.19",
          "r2:c1": "上海机房B",
          "r2:c2": "10.24.9.20",
        },
      }),
    );

  db().prepare("INSERT INTO tags (id, userId, name, color) VALUES (?, ?, ?, ?)")
    .run("search-tag", OWNER_ID, "项目代号X9", "#58a6ff");
  db().prepare("INSERT INTO note_tags (noteId, tagId) VALUES (?, ?)")
    .run(META_NOTE_ID, "search-tag");

  db().prepare(`
    INSERT INTO attachments (id, noteId, userId, filename, mimeType, size, path)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    "search-attachment",
    META_NOTE_ID,
    OWNER_ID,
    "roadmap-2026.pdf",
    "application/pdf",
    128,
    "search/roadmap-2026.pdf",
  );
  db().prepare(`
    INSERT INTO attachment_chunks (attachmentId, chunkIndex, chunkText)
    VALUES (?, ?, ?)
  `).run("search-attachment", 1, "附件正文包含唯一召回词火星计划。 ");
});

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("search results include accurate match counts and notebook metadata", async () => {
  const response = await search(OWNER_ID, "alpha");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-search-literal-fallback"), "0");
  assert.equal(response.json.length, 1);

  const result = response.json[0];
  assert.equal(result.id, ENGLISH_NOTE_ID);
  assert.equal(result.matchCount, 4);
  assert.equal(result.matchedField, "title+content");
  assert.deepEqual(result.matchedFields, ["title", "content"]);
  assert.equal(result.notebookName, "Search notes");
  assert.equal(result.contentFormat, "markdown");
  assert.equal("contentText" in result, false, "full contentText must not leak into search payloads");
  assert.match(result.titleHtml, /<mark>/i);
  assert.match(result.snippetHtml, /<mark>/i);
});

test("Chinese search returns highlighted context and content-only metadata", async () => {
  const response = await search(OWNER_ID, "搜索");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-search-literal-fallback"), "0", "两个字的词也由索引给出，不逐篇扫描");
  const result = response.json.find((item) => item.id === CHINESE_NOTE_ID);
  assert.ok(result);
  assert.equal(result.matchCount, 3);
  assert.equal(result.matchedField, "content");
  assert.equal(result.matchReason, "content");
  assert.match(result.snippetHtml, /<mark>搜索<\/mark>/i);
});

test("full-width text is searchable with half-width input", async () => {
  const response = await search(OWNER_ID, "abc123");
  assert.equal(response.status, 200);
  assert.deepEqual(response.json.map((item) => item.id), [FULLWIDTH_NOTE_ID]);
  assert.match(response.json[0].snippetHtml, /<mark>ＡＢＣ１２３<\/mark>/i);
});

test("punctuation stays literal and does not admit tokenizer-only false positives", async () => {
  const response = await search(OWNER_ID, "C++");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-search-literal-fallback"), "0");
  assert.deepEqual(response.json.map((item) => item.id), [CPP_NOTE_ID]);
  assert.equal(response.json.some((item) => item.id === C_NOTE_ID), false);
});

test("tag, attachment filename and extracted attachment text expose their hit reason", async () => {
  const tagResult = (await search(OWNER_ID, "项目代号X9")).json[0];
  assert.equal(tagResult.id, META_NOTE_ID);
  assert.deepEqual(tagResult.matchedFields, ["tag"]);
  assert.equal(tagResult.matchReason, "tag");
  assert.match(tagResult.snippetHtml, /标签：/);
  assert.match(tagResult.snippetHtml, /<mark>项目代号X9<\/mark>/);

  const filenameResult = (await search(OWNER_ID, "roadmap-2026.pdf")).json[0];
  assert.equal(filenameResult.id, META_NOTE_ID);
  assert.deepEqual(filenameResult.matchedFields, ["attachment"]);
  assert.equal(filenameResult.matchReason, "attachment");
  assert.match(filenameResult.snippetHtml, /附件：/);

  const contentResult = (await search(OWNER_ID, "火星计划")).json[0];
  assert.equal(contentResult.id, META_NOTE_ID);
  assert.equal(contentResult.matchReason, "attachment");
  assert.match(contentResult.snippetHtml, /<mark>火星计划<\/mark>/);
});

test("mindmap titles participate in global search without leaking inaccessible maps", async () => {
  const owner = await search(OWNER_ID, "唯一脑图检索词");
  assert.equal(owner.status, 200);
  const result = owner.json.find((item) => item.id === MINDMAP_ID);
  assert.ok(result);
  assert.equal(result.resourceType, "mindmap");
  assert.equal(result.contentFormat, "mindmap");
  assert.equal(result.matchedField, "title");
  assert.equal(result.notebookId, "");
  assert.match(result.titleHtml, /<mark>唯一脑图检索词<\/mark>/);

  const other = await search(OTHER_ID, "唯一脑图检索词");
  assert.equal(other.status, 200);
  assert.equal(other.json.some((item) => item.id === MINDMAP_ID), false);
});

test("mindmap topic text participates in global search without leaking inaccessible maps", async () => {
  const owner = await search(OWNER_ID, "唯一脑图节点词");
  assert.equal(owner.status, 200);
  const result = owner.json.find((item) => item.id === MINDMAP_ID);
  assert.ok(result);
  assert.equal(result.resourceType, "mindmap");
  assert.equal(result.matchedField, "content");
  assert.equal(result.matchReason, "content");
  assert.match(result.snippetHtml, /<mark>唯一脑图节点词<\/mark>/);

  const splitSource = await search(OWNER_ID, "知识星图 Agent");
  const combined = splitSource.json.find((item) => item.id === MINDMAP_ID);
  assert.ok(combined);
  assert.equal(combined.matchedField, "title+content");

  const other = await search(OTHER_ID, "唯一脑图节点词");
  assert.equal(other.status, 200);
  assert.equal(other.json.some((item) => item.id === MINDMAP_ID), false);
});

test("flowchart node and connector text is searchable, its upgrade placeholder is not", async () => {
  for (const query of ["结晶釜降温检索词", "溢流管线检索词"]) {
    const owner = await search(OWNER_ID, query);
    assert.equal(owner.status, 200);
    const result = owner.json.find((item) => item.id === FLOWCHART_ID);
    assert.ok(result, query);
    assert.equal(result.resourceType, "mindmap");
    assert.equal(result.matchedField, "content");
    assert.match(result.snippetHtml, new RegExp(`<mark>${query}</mark>`));

    const other = await search(OTHER_ID, query);
    assert.equal(other.json.some((item) => item.id === FLOWCHART_ID), false);
  }
  for (const query of ["占位标题检索词", "请升级到最新版本"]) {
    const owner = await search(OWNER_ID, query);
    assert.equal(owner.json.some((item) => item.id === FLOWCHART_ID), false, query);
  }
});

test("sheet titles and cell values participate in global search without permission leaks", async () => {
  const cellOnly = await search(OWNER_ID, "10.24.8.19");
  assert.equal(cellOnly.status, 200);
  const cellResult = cellOnly.json.find((item) => item.id === SHEET_ID);
  assert.ok(cellResult);
  assert.equal(cellResult.resourceType, "sheet");
  assert.equal(cellResult.contentFormat, "sheet");
  assert.equal(cellResult.matchedField, "content");
  assert.equal(cellResult.matchReason, "content");
  assert.match(cellResult.snippetHtml, /<mark>10\.24\.8\.19<\/mark>/);

  const splitSource = await search(OWNER_ID, "服务器 深圳机房A");
  const combined = splitSource.json.find((item) => item.id === SHEET_ID);
  assert.ok(combined);
  assert.equal(combined.matchedField, "title+content");
  assert.deepEqual(combined.matchedFields, ["title", "content"]);

  const other = await search(OTHER_ID, "10.24.8.19");
  assert.equal(other.status, 200);
  assert.equal(other.json.some((item) => item.id === SHEET_ID), false);
});

test("editing, trashing, restoring and deleting a note never leaves ghost results", async () => {
  assert.equal((await search(OWNER_ID, "unique-old-keyword")).json[0]?.id, MUTABLE_NOTE_ID);

  db().prepare("UPDATE notes SET contentText = ?, updatedAt = datetime('now') WHERE id = ?")
    .run("after unique-new-keyword", MUTABLE_NOTE_ID);
  assert.deepEqual((await search(OWNER_ID, "unique-old-keyword")).json, []);
  assert.equal((await search(OWNER_ID, "unique-new-keyword")).json[0]?.id, MUTABLE_NOTE_ID);

  db().prepare("UPDATE notes SET isTrashed = 1 WHERE id = ?").run(MUTABLE_NOTE_ID);
  assert.deepEqual((await search(OWNER_ID, "unique-new-keyword")).json, []);

  db().prepare("UPDATE notes SET isTrashed = 0 WHERE id = ?").run(MUTABLE_NOTE_ID);
  assert.equal((await search(OWNER_ID, "unique-new-keyword")).json[0]?.id, MUTABLE_NOTE_ID);

  db().prepare("DELETE FROM notes WHERE id = ?").run(MUTABLE_NOTE_ID);
  assert.deepEqual((await search(OWNER_ID, "unique-new-keyword")).json, []);
});

test("search index health is observable and admins can rebuild source text safely", async () => {
  assert.deepEqual((await search(OWNER_ID, "historicalrepairkeyword")).json, []);

  const healthResponse = await app.request("/search/health", {
    headers: { "X-User-Id": OWNER_ID },
  });
  const health = await healthResponse.json() as any;
  assert.equal(healthResponse.status, 200);
  assert.equal(health.healthy, true);
  assert.equal(health.canRebuild, true);
  assert.equal(health.emptyContentTextCount, 1);
  assert.equal(health.staleContentTextCount, 1);

  const rebuildResponse = await app.request("/search/rebuild", {
    method: "POST",
    headers: { "X-User-Id": OWNER_ID },
  });
  const rebuilt = await rebuildResponse.json() as any;
  assert.equal(rebuildResponse.status, 200);
  assert.equal(rebuilt.success, true);
  assert.equal(rebuilt.healthy, true);
  assert.equal(rebuilt.repairedCount, 1);
  assert.equal(rebuilt.emptyContentTextCount, 0);
  assert.equal(rebuilt.staleContentTextCount, 0);
  assert.equal((await search(OWNER_ID, "alpha")).json[0]?.id, ENGLISH_NOTE_ID);
  assert.equal((await search(OWNER_ID, "historicalrepairkeyword")).json[0]?.id, STALE_NOTE_ID);

  const forbiddenResponse = await app.request("/search/rebuild", {
    method: "POST",
    headers: { "X-User-Id": OTHER_ID },
  });
  assert.equal(forbiddenResponse.status, 403);
});

test("long tokenizer-safe misses do not trigger a full-body literal fallback", async () => {
  const response = await search(OWNER_ID, "definitelymissinglongtoken");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-search-literal-fallback"), "0");
  assert.equal(response.headers.get("x-search-candidate-count"), "0");
  assert.deepEqual(response.json, []);
});

test("indexed candidate retrieval stays bounded with 160 long notes", async () => {
  const filler = "lorem ipsum dolor sit amet ".repeat(400);
  const insertBulk = db().transaction(() => {
    for (let index = 0; index < 160; index += 1) {
      const token = index === 137 ? "boundedcandidatetoken" : `bulksearchtoken${index}`;
      insertNote(
        `search-bulk-${index}`,
        `Bulk note ${index}`,
        `${filler} ${token}`,
      );
    }
  });
  insertBulk();

  const started = performance.now();
  const response = await search(OWNER_ID, "boundedcandidatetoken");
  const elapsed = performance.now() - started;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-search-literal-fallback"), "0");
  assert.ok(Number(response.headers.get("x-search-candidate-count")) <= 5);
  assert.match(response.headers.get("server-timing") || "", /candidate;dur=/);
  assert.equal(response.json[0]?.id, "search-bulk-137");
  assert.ok(elapsed < 1500, `indexed search took ${elapsed.toFixed(1)}ms`);
});

test("personal-space search does not expose another user's notes", async () => {
  const response = await search(OTHER_ID, "alpha");
  assert.equal(response.status, 200);
  assert.deepEqual(response.json, []);
});

test("root-level imported sheets and Excel workbooks remain searchable before and after index rebuild", async () => {
  const { createKnowledgeChild } = await import("../src/services/knowledgeTreeRootDocuments");
  const { serializeExcelText } = await import("../src/services/excelData");

  // 1) 在知识树根目录导入一张轻量表格（挂在隐藏根容器 __nowen_root_documents__:* 下，其 notebooks.isDeleted = 1）
  const rootSheet = createKnowledgeChild({
    actorUserId: OWNER_ID,
    workspaceId: null,
    parentId: null,
    nodeType: "sheet",
    title: "根目录导入的客户台账",
    sheetData: {
      version: 1,
      rows: [{ id: "r1", height: 32 }],
      columns: [
        { id: "c1", title: "编号", width: 120, type: "text", align: "left" },
        { id: "c2", title: "联系人", width: 120, type: "text", align: "left" },
      ],
      cells: { "r1:c1": "CUST-9001", "r1:c2": "杭州华东研发中心" },
    },
    db: db(),
  });

  const sheetHit = await search(OWNER_ID, "杭州华东研发中心");
  assert.equal(sheetHit.status, 200);
  const foundSheet = sheetHit.json.find((item) => item.id === rootSheet.resourceId);
  assert.ok(foundSheet, "根目录导入的轻量表格单元格内容必须可被全局搜索命中");
  assert.equal(foundSheet.resourceType, "sheet");
  assert.equal(foundSheet.notebookName, null, "隐藏根容器名称不应暴露在搜索结果里");

  // 权限隔离：其他用户不可检索到根目录表格
  const otherSheetHit = await search(OTHER_ID, "杭州华东研发中心");
  assert.equal(otherSheetHit.status, 200);
  assert.equal(otherSheetHit.json.some((item) => item.id === rootSheet.resourceId), false);

  // 2) 在知识树根目录创建一个 Excel 工作簿，并在重建索引后确认 contentText 不会被清零
  const rootExcel = createKnowledgeChild({
    actorUserId: OWNER_ID,
    workspaceId: null,
    parentId: null,
    nodeType: "excel",
    title: "根目录年度预算表",
    db: db(),
  });
  const excelWorkbook = {
    id: "wb-root-search",
    name: "根目录年度预算表",
    sheetOrder: ["s1"],
    sheets: {
      s1: {
        id: "s1",
        name: "预算明细",
        cellData: {
          "0": { "0": { v: "项目" }, "1": { v: "成都数据中心扩容预算" } },
        },
      },
    },
  };
  db().prepare("UPDATE excel_documents SET data = ? WHERE noteId = ?")
    .run(JSON.stringify(excelWorkbook), rootExcel.resourceId);
  db().prepare("UPDATE notes SET contentText = ? WHERE id = ?")
    .run(serializeExcelText(excelWorkbook), rootExcel.resourceId);

  const excelHitBefore = await search(OWNER_ID, "成都数据中心扩容预算");
  assert.equal(excelHitBefore.status, 200);
  assert.ok(
    excelHitBefore.json.some((item) => item.id === rootExcel.resourceId && item.resourceType === "excel"),
    "根目录 Excel 工作簿内容必须可被全局搜索命中",
  );

  // 管理员重建全文搜索索引后，Excel 检索文本不得被 repairSearchContentText 误清零
  const rebuildResponse = await app.request("/search/rebuild", {
    method: "POST",
    headers: { "X-User-Id": OWNER_ID },
  });
  assert.equal(rebuildResponse.status, 200);
  const excelHitAfter = await search(OWNER_ID, "成都数据中心扩容预算");
  assert.equal(excelHitAfter.status, 200);
  assert.ok(
    excelHitAfter.json.some((item) => item.id === rootExcel.resourceId && item.resourceType === "excel"),
    "重建全文搜索索引后 Excel 工作簿内容仍必须可搜索",
  );
  const otherExcelHit = await search(OTHER_ID, "成都数据中心扩容预算");
  assert.equal(otherExcelHit.json.some((item) => item.id === rootExcel.resourceId), false);
});
