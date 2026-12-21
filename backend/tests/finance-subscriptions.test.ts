import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { Hono } from "hono";
import type Database from "better-sqlite3";
import {
  advanceSubscriptionDate,
  matchSubscriptionTransaction,
  monthlyEquivalentCents,
  parseMatchKeywords,
  yearlyEquivalentCents,
} from "../src/lib/financeMath";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-finance-sub-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

let app: Hono;
let getDb: () => Database.Database;
let closeDb: () => void;

const ALICE = "user-sub-alice";
const BOB = "user-sub-bob";
const TODAY = "2026-12-03";

async function call(userId: string | null, method: string, url: string, body?: unknown) {
  const res = await app.request(url, {
    method,
    headers: {
      ...(userId ? { "X-User-Id": userId } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let json: any = null;
  try { json = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, json, raw, headers: res.headers };
}

const alice = (method: string, url: string, body?: unknown) => call(ALICE, method, url, body);
const bob = (method: string, url: string, body?: unknown) => call(BOB, method, url, body);

test.before(async () => {
  const [financeModule, schemaModule] = await Promise.all([
    import("../src/routes/finance"),
    import("../src/db/schema"),
  ]);
  app = new Hono();
  app.route("/finance", financeModule.default);
  getDb = schemaModule.getDb;
  closeDb = schemaModule.closeDb;
  const insertUser = getDb().prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)");
  insertUser.run(ALICE, ALICE, "hash");
  insertUser.run(BOB, BOB, "hash");
});

test.beforeEach(() => {
  const db = getDb();
  db.prepare("DELETE FROM finance_subscription_payments").run();
  db.prepare("DELETE FROM finance_subscriptions").run();
  db.prepare("DELETE FROM finance_transactions").run();
  db.prepare("DELETE FROM finance_asset_items").run();
  db.prepare("DELETE FROM finance_accounts").run();
  db.prepare("DELETE FROM finance_categories").run();
});

test.after(async () => {
  closeDb();
  for (let i = 0; i < 5; i += 1) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      return;
    } catch (err: any) {
      if (err?.code !== "EBUSY") throw err;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
});

test("advanceSubscriptionDate clamps month-end and leap-day dates cleanly", () => {
  assert.equal(advanceSubscriptionDate("2026-01-31", "monthly"), "2026-02-28");
  assert.equal(advanceSubscriptionDate("2026-03-31", "monthly"), "2026-04-30");
  assert.equal(advanceSubscriptionDate("2024-02-29", "yearly"), "2025-02-28");
  assert.equal(advanceSubscriptionDate("2025-11-30", "quarterly"), "2026-02-28");
  assert.equal(advanceSubscriptionDate("2026-12-01", "weekly"), "2026-12-08");
  assert.equal(advanceSubscriptionDate("2026-12-01", "custom", 45), "2027-01-15");

  assert.equal(monthlyEquivalentCents(12_000, "yearly"), 1_000);
  assert.equal(yearlyEquivalentCents(10_000, "monthly"), 120_000);
  assert.equal(yearlyEquivalentCents(3_000, "quarterly"), 12_000);
});

test("matchSubscriptionTransaction classifies strength by position rather than keyword length", () => {
  const keywords = parseMatchKeywords("电费, 某供电公司，水费");
  assert.deepEqual(keywords, ["电费", "某供电公司", "水费"]);

  assert.deepEqual(
    matchSubscriptionTransaction("电费自动缴费-国网", keywords),
    { strength: "strong", keyword: "电费" },
  );
  assert.deepEqual(
    matchSubscriptionTransaction("生活缴费（某供电公司）", keywords),
    { strength: "strong", keyword: "某供电公司" },
  );
  assert.deepEqual(
    matchSubscriptionTransaction("充电费用（某新能源公司）", keywords),
    { strength: "weak", keyword: "电费" },
  );
  assert.deepEqual(
    matchSubscriptionTransaction("10月账单", keywords, ["水费"]),
    { strength: "strong", keyword: "水费" },
  );
  assert.equal(matchSubscriptionTransaction("超市日用品采购", keywords), null);
});

test("subscription CRUD, grouped ended status, withStats reconciliation, renew and user isolation (#949)", async () => {
  const aliceAccount = (await alice("POST", "/finance/accounts", { name: "银行卡", type: "bank", initialBalanceCents: 100_000 })).json;
  const bobAccount = (await bob("POST", "/finance/accounts", { name: "Bob卡", type: "bank", initialBalanceCents: 50_000 })).json;

  // 创建 3 条 Alice 支出流水（2 条强匹配、1 条弱匹配）和 1 条 Bob 支出流水
  await alice("POST", "/finance/transactions", {
    type: "expense", amountCents: 10_000, accountId: aliceAccount.id, occurredOn: "2026-11-16", note: "电费自动缴费-11月",
  });
  await alice("POST", "/finance/transactions", {
    type: "expense", amountCents: 12_000, accountId: aliceAccount.id, occurredOn: "2026-10-16", note: "公共事业（国家电网）",
  });
  await alice("POST", "/finance/transactions", {
    type: "expense", amountCents: 3_500, accountId: aliceAccount.id, occurredOn: "2026-11-20", note: "充电费用（某新能源公司）",
  });
  await bob("POST", "/finance/transactions", {
    type: "expense", amountCents: 9_900, accountId: bobAccount.id, occurredOn: "2026-11-18", note: "电费自动缴费-Bob",
  });

  // 新建订阅：电费（utility，月末 1/31 测试封顶）
  const createRes = await alice("POST", `/finance/subscriptions?today=${TODAY}`, {
    name: "电费",
    kind: "utility",
    amountCents: 10_000,
    cycle: "monthly",
    startedOn: "2026-01-31",
    nextDueOn: "2026-01-31",
    autoRenew: true,
    accountId: aliceAccount.id,
    matchKeywords: "电费, 国家电网",
  });
  assert.equal(createRes.status, 201);
  const subId = createRes.json.id as string;

  // 额外建一个 paused 和一个 cancelled，用于验证 status=ended 分组查询
  await alice("POST", "/finance/subscriptions", { name: "暂停会员", kind: "membership", amountCents: 1_500, status: "paused" });
  await alice("POST", "/finance/subscriptions", { name: "已取消会员", kind: "membership", amountCents: 2_000, status: "cancelled" });

  // withStats=1 列表直接返回准确历史消费（只计入强匹配 10000 + 12000 = 22000，不计入弱匹配 3500 及 Bob 的 9900）
  const listRes = await alice("GET", `/finance/subscriptions?withStats=1&today=${TODAY}`);
  assert.equal(listRes.status, 200);
  const elec = listRes.json.find((row: { id: string }) => row.id === subId);
  assert.equal(elec.stats.totalCents, 22_000);
  assert.equal(elec.stats.count, 2);
  assert.equal(elec.stats.since, "2026-10-16");
  assert.equal(elec.stats.lastOn, "2026-11-16");
  assert.equal(elec.stats.lastAmountCents, 10_000);
  assert.equal(elec.stats.lastMonthCents, 10_000);
  assert.equal(elec.stats.thisMonthCents, 0);

  // status=ended 分组查询应涵盖 paused + cancelled + ended
  const stoppedRes = await alice("GET", "/finance/subscriptions?status=ended");
  assert.equal(stoppedRes.status, 200);
  assert.equal(stoppedRes.json.length, 2);

  // GET /matches 区分强弱匹配
  const matchesRes = await alice("GET", `/finance/subscriptions/${subId}/matches`);
  assert.equal(matchesRes.status, 200);
  assert.equal(matchesRes.json.length, 3);
  assert.equal(matchesRes.json.filter((m: { strength: string }) => m.strength === "strong").length, 2);
  assert.equal(matchesRes.json.filter((m: { strength: string }) => m.strength === "weak").length, 1);

  // POST /renew：创建 payment + 同步记账流水 + 月末封顶推进到期日（2026-01-31 -> 2026-02-28）
  const renewRes = await alice("POST", `/finance/subscriptions/${subId}/renew?today=${TODAY}`, {
    paidOn: "2026-12-03",
    amountCents: 10_500,
    note: "电费-12月续费",
    createTransaction: true,
    accountId: aliceAccount.id,
  });
  assert.equal(renewRes.status, 200);
  assert.equal(renewRes.json.subscription.nextDueOn, "2026-02-28");
  assert.ok(renewRes.json.payment.transactionId);
  assert.ok(renewRes.json.transaction);
  // 去重校验：新记的流水同时命中了关键词「电费」并被 payment.transactionId 关联，合计应是 22000 + 10500 = 32500（3 笔，绝不重复算成 4 笔）
  assert.equal(renewRes.json.subscription.stats.totalCents, 32_500);
  assert.equal(renewRes.json.subscription.stats.count, 3);
  assert.equal(renewRes.json.subscription.stats.thisMonthCents, 10_500);
  assert.equal(renewRes.json.subscription.monthlySeries.length, 12);

  // GET /payments
  const paymentsRes = await alice("GET", `/finance/subscriptions/${subId}/payments`);
  assert.equal(paymentsRes.status, 200);
  assert.equal(paymentsRes.json.length, 1);

  // 权限与跨用户隔离拒绝
  assert.equal((await call(null, "GET", "/finance/subscriptions")).status, 401);
  assert.equal((await bob("GET", `/finance/subscriptions/${subId}`)).status, 404);
  assert.equal((await bob("PATCH", `/finance/subscriptions/${subId}`, { name: "hijack" })).status, 404);
  assert.equal((await bob("POST", `/finance/subscriptions/${subId}/renew`, {})).status, 404);
  assert.equal((await bob("DELETE", `/finance/subscriptions/${subId}`)).status, 404);
  assert.equal((await alice("POST", "/finance/subscriptions", { name: "跨账户", accountId: bobAccount.id })).status, 404);

  // 软删后不再可见
  const delRes = await alice("DELETE", `/finance/subscriptions/${subId}`);
  assert.equal(delRes.status, 200);
  assert.equal((await alice("GET", `/finance/subscriptions/${subId}`)).status, 404);
});

test("subscription endedOn and totalCount validation and auto-ending on renewal", async () => {
  // 结束日期早于开始日期时拒绝
  const badRange = await alice("POST", "/finance/subscriptions", {
    name: "非法范围",
    startedOn: "2026-12-21",
    endedOn: "2026-12-01",
  });
  assert.equal(badRange.status, 400);

  // 非法次数拒绝
  const badCount = await alice("POST", "/finance/subscriptions", {
    name: "非法次数",
    totalCount: 0,
  });
  assert.equal(badCount.status, 400);

  // 按次数订阅：共 2 次，第 2 次续费后自动结束
  const countSubRes = await alice("POST", `/finance/subscriptions?today=${TODAY}`, {
    name: "限时连包",
    amountCents: 1500,
    cycle: "monthly",
    startedOn: "2026-12-01",
    endedOn: "2027-02-01",
    totalCount: 2,
    nextDueOn: "2027-01-01",
  });
  assert.equal(countSubRes.status, 201);
  assert.equal(countSubRes.json.endedOn, "2027-02-01");
  assert.equal(countSubRes.json.totalCount, 2);

  const firstRenew = await alice("POST", `/finance/subscriptions/${countSubRes.json.id}/renew?today=${TODAY}`, {
    paidOn: "2027-01-01",
  });
  assert.equal(firstRenew.status, 200);
  assert.equal(firstRenew.json.subscription.status, "active");
  assert.equal(firstRenew.json.subscription.nextDueOn, "2027-02-01");

  const secondRenew = await alice("POST", `/finance/subscriptions/${countSubRes.json.id}/renew?today=${TODAY}`, {
    paidOn: "2027-02-01",
  });
  assert.equal(secondRenew.status, 200);
  assert.equal(secondRenew.json.subscription.status, "ended");
  assert.equal(secondRenew.json.subscription.nextDueOn, null);

  // 按结束日期订阅：推进后超出 endedOn 时自动结束
  const endDateSubRes = await alice("POST", `/finance/subscriptions?today=${TODAY}`, {
    name: "季卡会员",
    amountCents: 3000,
    cycle: "monthly",
    startedOn: "2026-12-01",
    endedOn: "2027-01-15",
    nextDueOn: "2027-01-01",
  });
  assert.equal(endDateSubRes.status, 201);
  const finalRenew = await alice("POST", `/finance/subscriptions/${endDateSubRes.json.id}/renew?today=${TODAY}`, {
    paidOn: "2027-01-01",
  });
  assert.equal(finalRenew.status, 200);
  assert.equal(finalRenew.json.subscription.status, "ended");
  assert.equal(finalRenew.json.subscription.nextDueOn, null);
});
