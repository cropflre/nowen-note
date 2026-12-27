import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const text = (result: any) => result.content?.map((item: any) => item.text || "").join("\n") || "";
const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/scoped-entry.js");

function createMockBackend() {
  const requests: Array<{ method: string; path: string; query: Record<string, string>; body: any }> = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsedBody: any = null;
      if (rawBody) {
        try { parsedBody = JSON.parse(rawBody); } catch { parsedBody = rawBody; }
      }
      requests.push({
        method: req.method || "",
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body: parsedBody,
      });
      res.setHeader("Content-Type", "application/json");
      const reply = (status: number, value: unknown) => {
        res.statusCode = status;
        res.end(JSON.stringify(value));
      };
      if (req.headers.authorization !== "Bearer nkn_test_batches") return reply(401, { error: "bad PAT" });

      // Finance
      if (url.pathname === "/api/finance/overview") return reply(200, { month: "2026-12", netWorthCents: 120000 });
      if (url.pathname === "/api/finance/categories") return reply(200, [{ id: "cat-food", kind: "expense", name: "餐饮" }]);
      if (url.pathname === "/api/finance/transactions" && req.method === "POST") {
        return reply(201, { transaction: { id: "tx-1", ...parsedBody }, item: null });
      }
      if (url.pathname === "/api/finance/accounts/acc-1/adjust" && req.method === "POST") {
        return reply(200, { account: { id: "acc-1", balanceCents: parsedBody.actualBalanceCents }, transaction: { id: "adj-1" } });
      }
      if (url.pathname === "/api/finance/subscriptions" && req.method === "GET") {
        return reply(200, [{ id: "sub-1", name: "水费", cycle: "monthly", amountCents: 2820 }]);
      }
      if (url.pathname === "/api/finance/subscriptions/candidates" && req.method === "GET") {
        return reply(200, {
          analyzedTransactionCount: 150,
          candidates: [{ groupKey: "telco:话费", name: "话费", kind: "utility", cycle: "monthly", amountCents: 5000 }],
          keywordSuggestions: [],
        });
      }
      if (url.pathname === "/api/finance/subscriptions/candidates/import" && req.method === "POST") {
        return reply(201, { created: [{ id: "sub-2", name: parsedBody.items[0].name }], createdCount: parsedBody.items.length });
      }
      if (url.pathname === "/api/finance/imports/statements" && req.method === "GET") {
        return reply(200, [{ id: "stmt-1", stmtMonth: "2026-11", newBalanceCents: 39700 }]);
      }

      // Diary
      if (url.pathname === "/api/diary/limits") {
        return reply(200, { maxImages: 18, maxVideos: 1, maxImageBytes: 10485760, maxVideoBytes: 104857600, allowMixedImageVideo: false });
      }
      if (url.pathname === "/api/diary" && req.method === "POST") {
        return reply(201, { id: "diary-1", contentText: parsedBody.contentText, mood: parsedBody.mood || "" });
      }
      if (url.pathname === "/api/diary/timeline") {
        return reply(200, { items: [{ id: "diary-1", contentText: "今日打卡", createdAt: "2026-12-06 08:00:00" }], hasMore: false });
      }
      if (url.pathname === "/api/diary/stats") return reply(200, { totalCount: 10, todayCount: 1 });
      if (url.pathname === "/api/diary/diary-1" && req.method === "PUT") {
        return reply(200, { id: "diary-1", contentText: parsedBody.contentText });
      }
      if (url.pathname === "/api/diary/diary-1" && req.method === "DELETE") {
        return reply(200, { success: true });
      }

      // Habits
      if (url.pathname === "/api/habits" && req.method === "GET") {
        return reply(200, [{ id: "hab-1", title: "每日阅读", todayStatus: null }]);
      }
      if (url.pathname === "/api/habits/stats" && req.method === "GET") {
        return reply(200, { totalCheckins: 1, currentStreak: 2 });
      }
      if (url.pathname === "/api/habits" && req.method === "POST") {
        return reply(201, { id: "hab-2", title: parsedBody.title });
      }
      if (url.pathname === "/api/habits/hab-1/checkins" && req.method === "POST") {
        return reply(201, { id: "chk-1", habitId: "hab-1", status: parsedBody.status });
      }

      // URL Import
      if (url.pathname === "/api/url-import" && req.method === "POST") {
        return reply(201, { noteId: "note-clip-1", title: "公众号好文" });
      }

      // Journals
      if (url.pathname === "/api/journals/today" && req.method === "POST") {
        return reply(200, { created: true, note: { id: "j-1", title: "2026-12-06", contentFormat: "markdown", contentText: "今天" } });
      }
      if (url.pathname === "/api/journals/archive") {
        return reply(200, { years: [{ year: "2026", count: 12, months: [] }] });
      }

      // Task enhancements
      if (url.pathname === "/api/tasks/stats/summary") return reply(200, { total: 5, completed: 2, overdue: 1 });
      if (url.pathname === "/api/user-preferences/task-day-plans" && req.method === "GET") {
        return reply(200, { date: url.searchParams.get("date"), taskIds: ["t-1"], focusTaskIds: ["t-1"] });
      }
      if (url.pathname === "/api/user-preferences/task-day-plans" && req.method === "PUT") {
        return reply(200, { date: parsedBody.date, taskIds: parsedBody.taskIds, focusTaskIds: parsedBody.focusTaskIds });
      }
      if (url.pathname === "/api/user-preferences/task-time-blocks" && req.method === "POST") {
        return reply(201, { block: { id: "tb-1", ...parsedBody } });
      }
      if (url.pathname === "/api/user-preferences/task-time-blocks/tasks/t-1/estimate" && req.method === "PUT") {
        return reply(200, { taskId: "t-1", estimatedMinutes: parsedBody.estimatedMinutes });
      }
      if (url.pathname === "/api/user-preferences/task-metadata" && req.method === "GET") {
        return reply(200, { labels: [{ id: "lbl-1", name: "重要" }], views: [] });
      }
      if (url.pathname === "/api/task-reminders/rem-1" && req.method === "PUT") {
        return reply(200, { id: "rem-1", offsetMinutes: parsedBody.offsetMinutes ?? 30, enabled: parsedBody.enabled ?? true });
      }

      // Notes: trash, templates, versions, resource read
      if (url.pathname === "/api/notes" && url.searchParams.get("isTrashed") === "1") {
        return reply(200, [{ id: "n-trash", title: "误删笔记", notebookId: "nb-1", trashedAt: "2026-12-05" }]);
      }
      if (url.pathname === "/api/notes/trash/summary") return reply(200, { count: 1, lockedCount: 0 });
      if (url.pathname === "/api/notes/n-trash" && req.method === "PUT") {
        return reply(200, { id: "n-trash", isTrashed: 0 });
      }
      if (url.pathname === "/api/notes/n-md" && req.method === "GET") {
        return reply(200, { id: "n-md", notebookId: "nb-1", title: "设计文档", contentFormat: "markdown", content: "## 正文" });
      }
      if (url.pathname === "/api/notes/n-enc" && req.method === "GET") {
        return reply(200, { id: "n-enc", notebookId: "nb-1", title: "私密", contentFormat: "encrypted-note-v2", content: "{}" });
      }
      if (url.pathname === "/api/note-templates" && req.method === "GET") {
        return reply(200, { templates: [{ id: "tpl-1", name: "周报模板" }] });
      }
      if (url.pathname === "/api/note-templates/tpl-1/create-note" && req.method === "POST") {
        return reply(201, { note: { id: "n-from-tpl", title: "周报" } });
      }
      if (url.pathname === "/api/shares/note/n-md/versions" && req.method === "GET") {
        return reply(200, { versions: [{ id: "v-1", version: 1 }], total: 1 });
      }
      if (url.pathname === "/api/shares/note/n-md/versions/v-1" && req.method === "GET") {
        return reply(200, { id: "v-1", contentFormat: "markdown", content: "旧版正文" });
      }
      if (url.pathname === "/api/shares/note/n-md/versions/v-1/restore" && req.method === "POST") {
        return reply(200, { id: "n-md", version: 3 });
      }

      return reply(404, { error: `unhandled ${req.method} ${url.pathname}` });
    });
  });

  return { server, requests };
}

test("Batch 1, 2 & 3: finance write/subscriptions, diary, habits, URL clip, journals, task extras, trash/templates/versions, resources & prompts", async () => {
  const { server, requests } = createMockBackend();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: {
      ...process.env,
      NOWEN_URL: `http://127.0.0.1:${addr.port}`,
      NOWEN_API_TOKEN: "nkn_test_batches",
      MCP_ACCESS_MODE: "read-write",
    } as Record<string, string>,
  });
  const client = new Client({ name: "batches-123-integration", version: "1.0" }, { capabilities: {} });
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });

  try {
    await client.connect(transport);

    // Batch 1: Finance write + subscriptions + candidates + statement summaries
    const cats = await call("nowen_list_finance_categories", { kind: "expense" });
    assert.ok(!cats.isError, text(cats));
    assert.equal(JSON.parse(text(cats))[0].id, "cat-food");

    const createdTx = await call("nowen_create_finance_transaction", {
      type: "expense",
      amountCents: 3550,
      accountId: "acc-1",
      categoryId: "cat-food",
      occurredOn: "2026-12-06",
      note: "牛肉面",
    });
    assert.ok(!createdTx.isError, text(createdTx));
    assert.equal(JSON.parse(text(createdTx)).transaction.amountCents, 3550);

    const cands = await call("nowen_discover_finance_subscription_candidates", { today: "2026-12-06" });
    assert.ok(!cands.isError, text(cands));
    assert.equal(JSON.parse(text(cands)).candidates[0].groupKey, "telco:话费");

    const importedSubs = await call("nowen_import_finance_subscription_candidates", {
      items: [{ name: "话费", kind: "utility", amountCents: 5000, cycle: "monthly" }],
    });
    assert.ok(!importedSubs.isError, text(importedSubs));
    assert.equal(JSON.parse(text(importedSubs)).createdCount, 1);

    const stmts = await call("nowen_list_finance_statement_summaries", { accountId: "acc-1" });
    assert.ok(!stmts.isError, text(stmts));
    assert.equal(JSON.parse(text(stmts))[0].stmtMonth, "2026-11");

    // Batch 1: Diary + Habits + URL Import
    const limits = await call("nowen_get_diary_limits");
    assert.equal(JSON.parse(text(limits)).maxImages, 18);

    const postedDiary = await call("nowen_publish_diary", { contentText: "MCP 发说说", mood: "happy" });
    assert.ok(!postedDiary.isError, text(postedDiary));
    assert.equal(JSON.parse(text(postedDiary)).id, "diary-1");

    const checkin = await call("nowen_checkin_habit", { habitId: "hab-1", status: "success", note: "完成" });
    assert.ok(!checkin.isError, text(checkin));
    assert.equal(JSON.parse(text(checkin)).status, "success");

    const habits = await call("nowen_list_habits", { date: "2027-01-01" });
    assert.ok(!habits.isError, text(habits));
    assert.deepEqual(requests.findLast((item) => item.path === "/api/habits")?.query, { checkinDate: "2027-01-01" });

    const habitStats = await call("nowen_get_habit_stats", { from: "2026-12-01", to: "2026-12-31", date: "2027-01-01" });
    assert.ok(!habitStats.isError, text(habitStats));
    assert.deepEqual(requests.findLast((item) => item.path === "/api/habits/stats")?.query, {
      from: "2026-12-01", to: "2026-12-31", checkinDate: "2027-01-01",
    });

    const clip = await call("nowen_import_url_article", { url: "https://mp.weixin.qq.com/s/demo", notebookId: "nb-1" });
    assert.ok(!clip.isError, text(clip));
    assert.equal(JSON.parse(text(clip)).noteId, "note-clip-1");

    // Batch 2: Journals + Task extras + Trash/Templates/Versions
    const journal = await call("nowen_open_today_journal", { localDate: "2026-12-06" });
    assert.ok(!journal.isError, text(journal));
    assert.equal(JSON.parse(text(journal)).note.id, "j-1");

    const plan = await call("nowen_set_task_day_plan", { date: "2026-12-06", taskIds: ["t-1"], focusTaskIds: ["t-1"] });
    assert.ok(!plan.isError, text(plan));
    assert.deepEqual(JSON.parse(text(plan)).focusTaskIds, ["t-1"]);

    const block = await call("nowen_create_task_time_block", {
      taskId: "t-1",
      startAt: "2026-12-06T09:00:00Z",
      endAt: "2026-12-06T10:00:00Z",
    });
    assert.ok(!block.isError, text(block));
    assert.equal(JSON.parse(text(block)).block.id, "tb-1");

    const rem = await call("nowen_update_task_reminder", { reminderId: "rem-1", offsetMinutes: 15, enabled: true });
    assert.ok(!rem.isError, text(rem));
    assert.equal(JSON.parse(text(rem)).offsetMinutes, 15);

    const trashed = await call("nowen_list_trashed_notes");
    assert.ok(!trashed.isError, text(trashed));
    assert.equal(JSON.parse(text(trashed)).items[0].id, "n-trash");

    const restored = await call("nowen_restore_trashed_note", { noteId: "n-trash" });
    assert.ok(!restored.isError, text(restored));
    assert.equal(JSON.parse(text(restored)).isTrashed, 0);

    const fromTpl = await call("nowen_create_note_from_template", { templateId: "tpl-1" });
    assert.ok(!fromTpl.isError, text(fromTpl));
    assert.equal(JSON.parse(text(fromTpl)).note.id, "n-from-tpl");

    const vers = await call("nowen_list_note_versions", { noteId: "n-md" });
    assert.ok(!vers.isError, text(vers));
    assert.equal(JSON.parse(text(vers)).versions[0].id, "v-1");

    const restoredVer = await call("nowen_restore_note_version", { noteId: "n-md", versionId: "v-1" });
    assert.ok(!restoredVer.isError, text(restoredVer));
    assert.equal(JSON.parse(text(restoredVer)).version, 3);

    // Batch 3: Resources & ResourceTemplates
    const resList = await client.listResources();
    for (const uri of ["nowen://notebooks", "nowen://tasks/summary", "nowen://finance/overview", "nowen://diary/recent", "nowen://habits/today"]) {
      assert.ok(resList.resources.some((r) => r.uri === uri), `missing resource ${uri}`);
    }
    const tplList = await client.listResourceTemplates();
    assert.ok(tplList.resourceTemplates.some((t) => t.uriTemplate === "nowen://notes/{noteId}"));

    const noteRes = await client.readResource({ uri: "nowen://notes/n-md" });
    assert.match(String((noteRes.contents[0] as any).text), /设计文档[\s\S]*## 正文/);

    // 加密笔记 Resource 读取必须被拒绝
    await assert.rejects(() => client.readResource({ uri: "nowen://notes/n-enc" }), /加密笔记/);

    const finRes = await client.readResource({ uri: "nowen://finance/overview" });
    assert.equal(JSON.parse(String((finRes.contents[0] as any).text)).netWorthCents, 120000);

    // Batch 3: Prompts
    const prompts = await client.listPrompts();
    for (const name of ["daily_review", "monthly_finance_audit", "quick_expense_log", "inbox_note_triage"]) {
      assert.ok(prompts.prompts.some((p) => p.name === name), `missing prompt ${name}`);
    }
    const auditPrompt = await client.getPrompt({ name: "monthly_finance_audit", arguments: { month: "2026-12" } });
    assert.match(String((auditPrompt.messages[0].content as any).text), /2026-12/);
    assert.match(String((auditPrompt.messages[0].content as any).text), /nowen_discover_finance_subscription_candidates/);

    assert.ok(requests.length >= 15);
  } finally {
    await client.close();
    server.close();
  }
});

test("read-only MCP mode blocks all new write tools while keeping reads & resources available", async () => {
  const { server } = createMockBackend();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: {
      ...process.env,
      NOWEN_URL: `http://127.0.0.1:${addr.port}`,
      NOWEN_API_TOKEN: "nkn_test_batches",
      MCP_ACCESS_MODE: "read-only",
    } as Record<string, string>,
  });
  const client = new Client({ name: "batches-readonly", version: "1.0" }, { capabilities: {} });
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });

  try {
    await client.connect(transport);

    // 只读工具与 Resource 仍可用
    const limits = await call("nowen_get_diary_limits");
    assert.ok(!limits.isError, text(limits));
    const tasksRes = await client.readResource({ uri: "nowen://tasks/summary" });
    assert.equal(JSON.parse(String((tasksRes.contents[0] as any).text)).total, 5);

    // 所有写入工具都被 read-only 拦截
    const deniedTx = await call("nowen_create_finance_transaction", {
      type: "expense",
      amountCents: 1000,
      accountId: "acc-1",
      occurredOn: "2026-12-06",
    });
    assert.equal(deniedTx.isError, true);
    assert.match(text(deniedTx), /read-only/);

    const deniedDiary = await call("nowen_publish_diary", { contentText: "should fail" });
    assert.equal(deniedDiary.isError, true);
    assert.match(text(deniedDiary), /read-only/);

    const deniedHabit = await call("nowen_checkin_habit", { habitId: "hab-1", status: "success" });
    assert.equal(deniedHabit.isError, true);
    assert.match(text(deniedHabit), /read-only/);

    const deniedRestore = await call("nowen_restore_note_version", { noteId: "n-md", versionId: "v-1" });
    assert.equal(deniedRestore.isError, true);
    assert.match(text(deniedRestore), /read-only/);
  } finally {
    await client.close();
    server.close();
  }
});
