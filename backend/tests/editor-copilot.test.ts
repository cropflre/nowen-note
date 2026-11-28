import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-editor-copilot-"));
process.env.DB_PATH = path.join(dir, "copilot.db");
process.env.ELECTRON_USER_DATA = dir;

test("editor copilot enforces session auth, ACL, encrypted-note protection and builds scoped multi-turn prompts", async () => {
  await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
  const { getDb, closeDb } = await import("../src/db/schema.js");
  const { buildEditorCopilotMessages, EditorCopilotError, editorCopilotInputSchema } = await import("../src/services/editor-copilot.js");
  const { default: aiRouter } = await import("../src/routes/ai.js");
  const db = getDb();

  try {
    db.exec(`
      INSERT INTO users (id, username, passwordHash) VALUES
        ('u-owner', 'u-owner', 'hash'),
        ('u-other', 'u-other', 'hash');
      INSERT INTO notebooks (id, userId, name, isDeleted) VALUES
        ('nb-own', 'u-owner', 'Mine', 0),
        ('nb-other', 'u-other', 'Other', 0);
      INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type) VALUES
        ('n-own', 'u-owner', 'nb-own', '架构笔记', '# 架构', '架构正文', 'markdown', 'normal'),
        ('n-ref', 'u-owner', 'nb-own', '参考资料', '参考详情内容', '参考详情内容', 'markdown', 'normal'),
        ('n-txt', 'u-owner', 'nb-own', '纯文本', 'hello', 'hello', 'plaintext', 'normal'),
        ('n-other', 'u-other', 'nb-other', '他人私密', 'secret', 'secret', 'markdown', 'normal');
      INSERT INTO ai_custom_prompts (id, userId, name, prompt) VALUES
        ('skill-own', 'u-owner', '简洁风', '用简短句子表达'),
        ('skill-other', 'u-other', '他人风格', '不应被借用');
    `);

    const { envelope } = JSON.parse(
      fs.readFileSync(path.resolve("..", "frontend/src/lib/encryptedNotes/__tests__/fixtures/envelope-v1.json"), "utf8"),
    );
    db.prepare(`
      INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, note_type)
      VALUES ('n-enc', 'u-owner', 'nb-own', '加密日记', ?, '', 'encrypted-note-v1', 'normal')
    `).run(JSON.stringify(envelope));

    // 1. 合法笔记 + @引用参考笔记 + Skill + 选区上下文
    const built = buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
      noteId: "n-own",
      noteTitle: "架构笔记",
      contentFormat: "markdown",
      scope: "selection",
      selectedText: "需要润色的一段话",
      documentExcerpt: "架构正文",
      skillId: "skill-own",
      referenceNoteIds: ["n-ref"],
      quickAction: "polish",
      messages: [{ role: "user", content: "帮我润色一下" }],
    }));
    const joined = built.messages.map((m) => m.content).join("\n");
    assert.match(joined, /需要润色的一段话/);
    assert.match(joined, /参考资料/);
    assert.match(joined, /参考详情内容/);
    assert.match(joined, /简洁风/);

    // 2. 纯文本模式要求不输出 Markdown 符号
    const txtBuilt = buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
      noteId: "n-txt",
      contentFormat: "plaintext",
      scope: "note",
      documentExcerpt: "hello",
      quickAction: "polish",
      messages: [],
    }));
    assert.match(txtBuilt.messages[0].content, /不要使用 Markdown 语法符号/);

    // 2.5 结构化文档（Excel / MindMap / PPT）专项动作与格式约束
    const excelBuilt = buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
      noteType: "excel",
      contentFormat: "excel",
      scope: "note",
      documentExcerpt: "工作表1:\n| 项目 | 金额 |\n| --- | --- |\n| 研发 | 100 |",
      quickAction: "excel_table",
      messages: [],
    }));
    assert.match(excelBuilt.messages[0].content, /Markdown 表格/);
    assert.match(excelBuilt.messages.map((m) => m.content).join("\n"), /公式/);

    const mindmapBuilt = buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
      noteTitle: "产品路线图",
      noteType: "mindmap",
      contentFormat: "mindmap",
      scope: "selection",
      selectedText: "Q3 目标",
      documentExcerpt: "- 产品路线图\n  - Q3 目标 [当前选中]",
      quickAction: "mindmap_expand",
      messages: [],
    }));
    assert.match(mindmapBuilt.messages[0].content, /多级缩进 Markdown 列表/);
    assert.match(mindmapBuilt.messages.map((m) => m.content).join("\n"), /Q3 目标/);

    const pptBuilt = buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
      noteTitle: "季度汇报",
      contentFormat: "ppt-json",
      scope: "note",
      documentExcerpt: "# 季度汇报",
      quickAction: "outline",
      messages: [],
    }));
    assert.match(pptBuilt.messages[0].content, /## 页面标题/);

    // 3. 越权与受保护内容拒绝用例
    assert.throws(
      () => buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
        noteId: "n-other", scope: "note", quickAction: "polish", messages: [],
      })),
      (err: unknown) => err instanceof EditorCopilotError && err.code === "NOTE_ACCESS_DENIED",
    );
    assert.throws(
      () => buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
        noteId: "n-enc", scope: "note", quickAction: "polish", messages: [],
      })),
      (err: unknown) => err instanceof EditorCopilotError && err.code === "PROTECTED_DOCUMENT",
    );
    assert.throws(
      () => buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
        noteId: "n-own", referenceNoteIds: ["n-other"], scope: "note", quickAction: "polish", messages: [],
      })),
      (err: unknown) => err instanceof EditorCopilotError && err.code === "NOTE_ACCESS_DENIED",
    );
    assert.throws(
      () => buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
        noteId: "n-own", referenceNoteIds: ["n-enc"], scope: "note", quickAction: "polish", messages: [],
      })),
      (err: unknown) => err instanceof EditorCopilotError && err.code === "PROTECTED_DOCUMENT",
    );
    assert.throws(
      () => buildEditorCopilotMessages("u-owner", editorCopilotInputSchema.parse({
        noteId: "n-own", skillId: "skill-other", scope: "note", quickAction: "polish", messages: [],
      })),
      (err: unknown) => err instanceof EditorCopilotError && err.code === "SKILL_UNAVAILABLE",
    );

    // 4. 路由层 PAT 拒绝
    const app = new Hono();
    app.route("/api/ai", aiRouter);
    const patDenied = await app.request("/api/ai/editor-copilot", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-User-Id": "u-owner",
        "X-Auth-Mode": "api-token",
      },
      body: JSON.stringify({ noteId: "n-own", quickAction: "polish", messages: [] }),
    });
    assert.equal(patDenied.status, 403);
    assert.equal(((await patDenied.json()) as any).code, "AGENT_SESSION_REQUIRED");
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
