import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { getDb } from "../src/db/schema";
import financeRoutes from "../src/routes/finance";
import {
  classifyTransactionGroup,
  inferCycleFromDates,
  isTelcoRechargeText,
  normalizeMerchantName,
} from "../src/lib/financeSubscriptionCandidates";

getDb();

const app = new Hono();
app.route("/finance", financeRoutes);

const ALICE = "finance-sub-cand-alice";
const BOB = "finance-sub-cand-bob";

async function req(
  userId: string | null,
  method: string,
  path: string,
  body?: unknown,
) {
  const headers: Record<string, string> = {};
  if (userId) headers["X-User-Id"] = userId;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await app.request(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

const alice = (method: string, path: string, body?: unknown) => req(ALICE, method, path, body);
const bob = (method: string, path: string, body?: unknown) => req(BOB, method, path, body);

function seedUser(id: string) {
  getDb()
    .prepare("INSERT OR IGNORE INTO users (id, username, passwordHash, role) VALUES (?, ?, 'hash', 'user')")
    .run(id, id);
}

function seedAccount(userId: string, name: string, type = "bank"): string {
  const id = `${userId}-acc-${name}`;
  getDb()
    .prepare(
      "INSERT OR IGNORE INTO finance_accounts (id, userId, name, type, initialBalanceCents) VALUES (?, ?, ?, ?, 0)",
    )
    .run(id, userId, name, type);
  return id;
}

function seedExpense(
  userId: string,
  accountId: string,
  occurredOn: string,
  amountCents: number,
  note: string,
  payee = "",
) {
  const id = `tx-${userId}-${occurredOn}-${Math.random().toString(36).slice(2, 10)}`;
  getDb()
    .prepare(`
      INSERT INTO finance_transactions (id, userId, type, amountCents, accountId, occurredOn, note, payee, tagsJson)
      VALUES (?, ?, 'expense', ?, ?, ?, ?, ?, '[]')
    `)
    .run(id, userId, amountCents, accountId, occurredOn, note, payee);
  return id;
}

beforeEach(() => {
  const db = getDb();
  for (const userId of [ALICE, BOB]) {
    seedUser(userId);
    db.prepare("DELETE FROM finance_subscription_payments WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM finance_subscriptions WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM finance_transactions WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM finance_accounts WHERE userId = ?").run(userId);
  }
});

test("归一化与两个踩实判据坑：话费运营商精确识别、排除移动互联/支付/硬盘/石化/e充电误伤", () => {
  assert.equal(normalizeMerchantName("某分摊-12月第1期-*小某"), "某分摊");
  assert.equal(normalizeMerchantName("18X****XXXX 话费充值 10.0元"), "话费充值");

  // 坑 1 + 坑 2 正例
  assert.equal(isTelcoRechargeText("中广电移动网络有限公司 充值"), true);
  assert.equal(isTelcoRechargeText("安徽移动 手机 话费充值"), true);
  assert.equal(isTelcoRechargeText("中国电信 为18X****XXXX充值10.0元，谨防诈骗"), true);
  assert.equal(isTelcoRechargeText("中国联通 流量套餐缴费"), true);

  // 坑 2 反例：严禁误判为话费
  assert.equal(isTelcoRechargeText("上汽大众移动互联服务续费"), false);
  assert.equal(isTelcoRechargeText("移动支付（某汽车服务站）"), false);
  assert.equal(isTelcoRechargeText("移动硬盘 1TB"), false);
  assert.equal(isTelcoRechargeText("移动电源 20000mAh"), false);
  assert.equal(isTelcoRechargeText("石化钱包充值"), false);
  assert.equal(isTelcoRechargeText("e充电app充值"), false);

  // 验证「上汽大众移动互联服务续费」独立成组，不混入话费
  const carSub = classifyTransactionGroup({
    id: "1",
    amountCents: 29900,
    occurredOn: "2026-01-10",
    note: "上汽大众移动互联服务续费",
    payee: "上汽大众",
    tags: [],
    accountId: "a1",
    accountName: null,
    categoryId: null,
    categoryName: null,
  });
  assert.ok(carSub);
  assert.notEqual(carSub.groupKey, "telco:话费");
  assert.equal(carSub.kind, "membership");
});

test("周期推断：基于相邻间隔中位数精准区分 weekly / monthly / quarterly / yearly / 不确定，且抗异常漏扣", () => {
  const weekly = inferCycleFromDates(
    ["2026-09-01", "2026-09-08", "2026-09-15", "2026-09-22"],
    [1500, 1500, 1500, 1500],
    { isCatalogGroup: true, hasRecurringCue: false, totalTxCount: 4 },
  );
  assert.equal(weekly.cycle, "weekly");
  assert.equal(weekly.cycleUncertain, false);
  assert.equal(weekly.medianIntervalDays, 7);

  // 中间故意漏扣 1 个月（出现 62 天间隔），中位数仍稳定落在 30/31 天 -> monthly
  const monthlyWithGap = inferCycleFromDates(
    ["2026-05-05", "2026-06-05", "2026-08-06", "2026-09-05", "2026-10-05", "2026-11-05"],
    [2820, 2950, 2780, 2820, 2800, 2820],
    { isCatalogGroup: true, hasRecurringCue: false, totalTxCount: 6 },
  );
  assert.equal(monthlyWithGap.cycle, "monthly");
  assert.equal(monthlyWithGap.cycleUncertain, false);
  assert.ok(monthlyWithGap.cycleConfidence >= 80);

  const quarterly = inferCycleFromDates(
    ["2026-01-10", "2026-04-10", "2026-07-10", "2026-10-10"],
    [4500, 4500, 4500, 4500],
    { isCatalogGroup: true, hasRecurringCue: false, totalTxCount: 4 },
  );
  assert.equal(quarterly.cycle, "quarterly");
  assert.equal(quarterly.cycleUncertain, false);

  const yearly = inferCycleFromDates(
    ["2024-11-11", "2025-11-11", "2026-11-11"],
    [9900, 9900, 9900],
    { isCatalogGroup: true, hasRecurringCue: false, totalTxCount: 3 },
  );
  assert.equal(yearly.cycle, "yearly");
  assert.equal(yearly.cycleUncertain, false);

  const uncertain = inferCycleFromDates(
    ["2026-01-01", "2026-01-16", "2026-02-02", "2026-02-17"],
    [1000, 2000, 1500, 1200],
    { isCatalogGroup: true, hasRecurringCue: false, totalTxCount: 4 },
  );
  assert.equal(uncertain.cycleUncertain, true);
  assert.equal(uncertain.medianIntervalDays, 15);
});

test("跨账户跨写法聚合 + 可能已停用标记 + 批量导入后自动排除", async () => {
  const alipay = seedAccount(ALICE, "alipay", "ewallet");
  const wechat = seedAccount(ALICE, "wechat", "ewallet");
  const card = seedAccount(ALICE, "cmb", "credit");

  // 1. 水费：3 种不同写法 + 跨账户 -> 应全部聚到「水费」
  seedExpense(ALICE, alipay, "2026-08-05", 2820, "水费-我家");
  seedExpense(ALICE, wechat, "2026-09-05", 2900, "水费-88****志亮");
  seedExpense(ALICE, card, "2026-10-05", 2750, "水费（某水务公司）", "某水务公司");
  seedExpense(ALICE, alipay, "2026-11-05", 2820, "水费（某水务公司）", "某水务公司");

  // 2. 话费：四家运营商 + 无「话费」字样的「充值」 -> 全部合并到单一「话费」
  seedExpense(ALICE, alipay, "2026-08-10", 5000, "安徽移动 手机 话费充值 50元", "安徽移动");
  seedExpense(ALICE, wechat, "2026-09-10", 3000, "充值（中广电移动网络有限公司）", "中广电移动网络有限公司");
  seedExpense(ALICE, alipay, "2026-10-10", 1000, "为18X****XXXX充值10.0元，谨防诈骗（中国电信）", "中国电信");
  seedExpense(ALICE, card, "2026-11-10", 5000, "中国联通 话费充值", "中国联通");

  // 3. 某分摊：含月份、期数、姓名掩码 -> 归一化为「某分摊」
  seedExpense(ALICE, wechat, "2026-09-01", 3500, "某分摊-9月第1期-*小某");
  seedExpense(ALICE, wechat, "2026-10-01", 3500, "某分摊-10月第2期-*小某");
  seedExpense(ALICE, wechat, "2026-11-01", 3500, "某分摊-11月第3期-*小某");

  // 4. 误伤干扰项（不应进入话费；出现 2 次的移动互联续费应作为独立会员候选）
  seedExpense(ALICE, card, "2025-10-15", 29900, "上汽大众移动互联服务续费", "上汽大众");
  seedExpense(ALICE, card, "2026-10-15", 29900, "上汽大众移动互联服务续费", "上汽大众");
  seedExpense(ALICE, alipay, "2026-09-12", 45000, "移动硬盘 1TB", "京东自营");
  seedExpense(ALICE, alipay, "2026-10-12", 20000, "石化钱包充值", "中国石化");
  seedExpense(ALICE, wechat, "2026-11-12", 8000, "e充电app充值", "国网e充电");

  // 5. 超过 100 天未扣费的历史会员 -> 应标 possiblyStopped=true
  seedExpense(ALICE, alipay, "2026-05-01", 1500, "网易云音乐黑胶VIP", "网易云音乐");
  seedExpense(ALICE, alipay, "2026-06-01", 1500, "网易云音乐黑胶VIP", "网易云音乐");

  const res = await alice("GET", "/finance/subscriptions/candidates?today=2026-11-20");
  assert.equal(res.status, 200);
  assert.equal(res.json.analyzedTransactionCount, 18);

  const candidates = res.json.candidates as Array<Record<string, unknown>>;

  const water = candidates.find((c) => c.groupKey === "utility:水费");
  assert.ok(water, "应识别出水费候选");
  assert.equal(water.kind, "utility");
  assert.equal(water.count, 4);
  assert.equal(water.cycle, "monthly");
  assert.equal(water.nextDueOn, "2026-12-05");
  assert.equal(water.possiblyStopped, false);

  const telco = candidates.find((c) => c.groupKey === "telco:话费");
  assert.ok(telco, "四家运营商应合并为单一话费候选");
  assert.equal(telco.kind, "utility");
  assert.equal(telco.count, 4, "不得把移动硬盘/石化/e充电/上汽大众混进话费");
  assert.equal(telco.cycle, "monthly");
  assert.ok((telco.matchKeywords as string[]).some((k) => k.includes("中广电")));
  assert.ok((telco.matchKeywords as string[]).some((k) => k.includes("中国电信")));

  const share = candidates.find((c) => c.name === "某分摊");
  assert.ok(share, "去掉月份期数姓名掩码后应聚出「某分摊」候选");
  assert.equal(share.count, 3);
  assert.equal(share.cycle, "monthly");
  assert.equal(share.amountCents, 3500);

  const car = candidates.find((c) => String(c.name).includes("上汽大众移动互联服务"));
  assert.ok(car, "上汽大众移动互联服务续费应独立成会员候选");
  assert.equal(car.cycle, "yearly");
  assert.equal(car.kind, "membership");

  const music = candidates.find((c) => c.groupKey === "member:网易云音乐");
  assert.ok(music, "应识别出网易云音乐历史订阅");
  assert.equal(music.possiblyStopped, true, "距最近扣费超过 100 天应标记可能已停用");

  // 批量导入水费 + 话费
  const importRes = await alice("POST", "/finance/subscriptions/candidates/import?today=2026-11-20", {
    items: [
      {
        name: water.name,
        kind: water.kind,
        amountCents: water.amountCents,
        cycle: water.cycle,
        startedOn: water.firstOn,
        nextDueOn: water.nextDueOn,
        matchKeywords: (water.matchKeywords as string[]).join(", "),
      },
      {
        name: telco.name,
        kind: telco.kind,
        amountCents: telco.amountCents,
        cycle: telco.cycle,
        startedOn: telco.firstOn,
        nextDueOn: telco.nextDueOn,
        matchKeywords: (telco.matchKeywords as string[]).join(", "),
      },
    ],
  });
  assert.equal(importRes.status, 201);
  assert.equal(importRes.json.createdCount, 2);

  // 再次识别：已建订阅的水费和话费必须自动排除
  const resAfter = await alice("GET", "/finance/subscriptions/candidates?today=2026-11-20");
  assert.equal(resAfter.status, 200);
  const afterKeys = (resAfter.json.candidates as Array<{ groupKey: string }>).map((c) => c.groupKey);
  assert.ok(!afterKeys.includes("utility:水费"), "已建水费订阅应自动排除");
  assert.ok(!afterKeys.includes("telco:话费"), "已建话费订阅应自动排除");
});

test("附加价值：反向发现已有订阅匹配词不全，补齐后可补回漏匹配历史流水", async () => {
  const alipay = seedAccount(ALICE, "alipay", "ewallet");

  // 用户已有「话费」订阅，但匹配词只写了「中国移动」
  const createdSub = await alice("POST", "/finance/subscriptions?today=2026-11-20", {
    name: "话费",
    kind: "utility",
    amountCents: 5000,
    cycle: "monthly",
    matchKeywords: "中国移动",
  });
  assert.equal(createdSub.status, 201);
  const subId = createdSub.json.id as string;

  // 流水里除了中国移动，还有中国电信和中广电的充值记录
  seedExpense(ALICE, alipay, "2026-08-10", 5000, "手机充值", "中国移动");
  seedExpense(ALICE, alipay, "2026-09-10", 5000, "手机充值", "中国移动");
  seedExpense(ALICE, alipay, "2026-10-10", 3000, "为18X****XXXX充值30.0元，谨防诈骗（中国电信）", "中国电信");
  seedExpense(ALICE, alipay, "2026-11-10", 2000, "充值（中广电移动网络有限公司）", "中广电移动网络有限公司");

  // 补词前，原订阅只匹配到 2 笔
  const detailBefore = await alice("GET", `/finance/subscriptions/${subId}?today=2026-11-20`);
  assert.equal(detailBefore.json.stats.count, 2);

  // 调用候选识别接口：话费不在新建 candidates 里，而是出现在 keywordSuggestions 里！
  const res = await alice("GET", "/finance/subscriptions/candidates?today=2026-11-20");
  assert.equal(res.status, 200);
  assert.equal(
    (res.json.candidates as Array<{ groupKey: string }>).some((c) => c.groupKey === "telco:话费"),
    false,
  );
  assert.equal(res.json.keywordSuggestions.length, 1);

  const suggestion = res.json.keywordSuggestions[0];
  assert.equal(suggestion.subscriptionId, subId);
  assert.equal(suggestion.currentMatchedCount, 2);
  assert.equal(suggestion.additionalCount, 2);
  assert.equal(suggestion.additionalAmountCents, 5000);
  assert.ok(suggestion.suggestedKeywords.some((k: string) => k.includes("中国电信")));
  assert.ok(suggestion.suggestedKeywords.some((k: string) => k.includes("中广电")));

  // 一键补齐匹配词后，原订阅立即补回那 2 笔流水（合计 4 笔），且不再重复提示
  const patchRes = await alice("PATCH", `/finance/subscriptions/${subId}?today=2026-11-20`, {
    matchKeywords: suggestion.mergedMatchKeywords,
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.json.stats.count, 4);
  assert.equal(patchRes.json.stats.totalCents, 15000);

  const resAfterPatch = await alice("GET", "/finance/subscriptions/candidates?today=2026-11-20");
  assert.equal(resAfterPatch.json.keywordSuggestions.length, 0);
});

test("鉴权（401）、输入校验（400）与跨用户隔离", async () => {
  const unauthGet = await req(null, "GET", "/finance/subscriptions/candidates");
  assert.equal(unauthGet.status, 401);

  const unauthPost = await req(null, "POST", "/finance/subscriptions/candidates/import", { items: [] });
  assert.equal(unauthPost.status, 401);

  const badImport = await alice("POST", "/finance/subscriptions/candidates/import", { items: [] });
  assert.equal(badImport.status, 400);

  const aliceAcc = seedAccount(ALICE, "alipay", "ewallet");
  seedExpense(ALICE, aliceAcc, "2026-09-05", 2820, "水费-我家");
  seedExpense(ALICE, aliceAcc, "2026-10-05", 2820, "水费-我家");
  seedExpense(ALICE, aliceAcc, "2026-11-05", 2820, "水费-我家");

  // Bob 看不到 Alice 的任何候选
  const bobCand = await bob("GET", "/finance/subscriptions/candidates?today=2026-11-20");
  assert.equal(bobCand.status, 200);
  assert.equal(bobCand.json.analyzedTransactionCount, 0);
  assert.equal(bobCand.json.candidates.length, 0);

  // Bob 试图用 Alice 的 accountId 批量导入 -> 404 且整批零写入
  const bobImport = await bob("POST", "/finance/subscriptions/candidates/import", {
    items: [
      { name: "合法项", kind: "utility", amountCents: 1000, cycle: "monthly" },
      { name: "越权项", kind: "utility", amountCents: 1000, cycle: "monthly", accountId: aliceAcc },
    ],
  });
  assert.equal(bobImport.status, 404);

  const bobSubs = await bob("GET", "/finance/subscriptions");
  assert.equal(bobSubs.json.length, 0, "批量导入失败时必须整批回滚零写入");
});
