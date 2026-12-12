import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { Hono } from "hono";
import Database from "better-sqlite3";
import { financeMigration } from "../src/db/financeMigration";
import { financeCategoryParentMigration } from "../src/db/financeCategoryParentMigration";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-finance-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

let app: Hono;
let getDb: () => Database.Database;
let closeDb: () => void;

const ALICE = "user-finance-alice";
const BOB = "user-finance-bob";
const TODAY = "2026-11-29";

function db() {
    return getDb();
}

async function call(userId: string | null, method: string, url: string, body?: unknown) {
    const res = await app.request(url, {
        method,
        headers: {
            ...(userId ? { "X-User-Id": userId } : {}),
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const raw = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    let json: any = null;
    try { json = JSON.parse(raw); } catch { /* CSV */ }
    return { status: res.status, json, raw, headers: res.headers };
}

const alice = (method: string, url: string, body?: unknown) => call(ALICE, method, url, body);
const bob = (method: string, url: string, body?: unknown) => call(BOB, method, url, body);

async function createAccount(user: string, body: Record<string, unknown> = {}) {
    const res = await call(user, "POST", "/finance/accounts", { name: "Wallet", type: "cash", initialBalanceCents: 10_000, ...body });
    assert.equal(res.status, 201);
    return res.json as { id: string; balanceCents: number };
}

async function balance(user: string, accountId: string): Promise<number> {
    const res = await call(user, "GET", "/finance/accounts");
    const account = (res.json as Array<{ id: string; balanceCents: number }>).find((a) => a.id === accountId);
    assert.ok(account, "account should be listed");
    return account.balanceCents;
}

async function category(user: string, kind: string, systemKey: string): Promise<string> {
    const res = await call(user, "GET", `/finance/categories?kind=${kind}`);
    const found = (res.json as Array<{ id: string; systemKey: string }>).find((c) => c.systemKey === systemKey);
    assert.ok(found);
    return found.id;
}

function count(table: string, where = "1 = 1", ...params: unknown[]): number {
    return (db().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...params) as { n: number }).n;
}

test.before(async () => {
    const [financeModule, schemaModule] = await Promise.all([
        import("../src/routes/finance"),
        import("../src/db/schema"),
    ]);
    app = new Hono();
    app.route("/finance", financeModule.default);
    getDb = schemaModule.getDb;
    closeDb = schemaModule.closeDb;
    const insertUser = db().prepare("INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES (?, ?, ?)");
    insertUser.run(ALICE, ALICE, "hash");
    insertUser.run(BOB, BOB, "hash");
});

test.beforeEach(() => {
    db().prepare("DELETE FROM finance_transactions").run();
    db().prepare("DELETE FROM finance_asset_items").run();
    db().prepare("DELETE FROM finance_accounts").run();
    db().prepare("DELETE FROM finance_categories").run();
});

test.after(async () => {
    closeDb();
    for (let i = 0; i < 5; i++) {
        try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            return;
        } catch (err: any) {
            if (err?.code !== "EBUSY") throw err;
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }
});

test("unauthenticated finance requests are rejected with 401", async () => {
    for (const [method, url] of [["GET", "/finance/accounts"], ["GET", "/finance/overview"], ["POST", "/finance/transactions"], ["DELETE", "/finance/assets/x"]]) {
        const res = await call(null, method, url, method === "POST" ? {} : undefined);
        assert.equal(res.status, 401, `${method} ${url}`);
    }
});

test("DCC-007: account balance follows expense, income, transfer, edit and soft delete", async () => {
    const wallet = await createAccount(ALICE);
    const bank = await createAccount(ALICE, { name: "Bank", type: "bank", initialBalanceCents: 0 });
    const food = await category(ALICE, "expense", "food");

    const expense = await alice("POST", "/finance/transactions", { type: "expense", amountCents: 1_234, accountId: wallet.id, categoryId: food, occurredOn: TODAY });
    assert.equal(expense.status, 201);
    assert.equal(await balance(ALICE, wallet.id), 8_766);

    await alice("POST", "/finance/transactions", { type: "income", amountCents: 500, accountId: wallet.id, occurredOn: TODAY });
    assert.equal(await balance(ALICE, wallet.id), 9_266);

    const transfer = await alice("POST", "/finance/transactions", { type: "transfer", amountCents: 2_000, accountId: wallet.id, targetAccountId: bank.id, occurredOn: TODAY });
    assert.equal(transfer.status, 201);
    assert.equal(await balance(ALICE, wallet.id), 7_266);
    assert.equal(await balance(ALICE, bank.id), 2_000);

    const edited = await alice("PATCH", `/finance/transactions/${expense.json.transaction.id}`, { amountCents: 234 });
    assert.equal(edited.status, 200);
    assert.equal(await balance(ALICE, wallet.id), 8_266);

    const removed = await alice("DELETE", `/finance/transactions/${transfer.json.transaction.id}`);
    assert.equal(removed.status, 200);
    assert.equal(await balance(ALICE, wallet.id), 10_266);
    assert.equal(await balance(ALICE, bank.id), 0);
    // Soft delete keeps the ledger row for audit.
    assert.equal(count("finance_transactions", "id = ? AND deletedAt IS NOT NULL", transfer.json.transaction.id), 1);
});

test("invalid amounts, same-account transfers and mismatched categories are rejected", async () => {
    const wallet = await createAccount(ALICE);
    const salary = await category(ALICE, "income", "salary");
    assert.equal((await alice("POST", "/finance/transactions", { type: "expense", amountCents: 12.34, accountId: wallet.id })).status, 400);
    assert.equal((await alice("POST", "/finance/transactions", { type: "expense", amountCents: 0, accountId: wallet.id })).status, 400);
    assert.equal((await alice("POST", "/finance/transactions", { type: "transfer", amountCents: 1, accountId: wallet.id, targetAccountId: wallet.id })).status, 400);
    const mismatch = await alice("POST", "/finance/transactions", { type: "expense", amountCents: 1, accountId: wallet.id, categoryId: salary });
    assert.equal(mismatch.json.code, "CATEGORY_KIND_MISMATCH");
    assert.equal(count("finance_transactions"), 0);
});

test("balance adjustment writes a difference transaction instead of rewriting history", async () => {
    const wallet = await createAccount(ALICE);
    const adjusted = await alice("POST", `/finance/accounts/${wallet.id}/adjust`, { actualBalanceCents: 9_000, occurredOn: TODAY });
    assert.equal(adjusted.status, 200);
    assert.equal(adjusted.json.transaction.type, "adjustment");
    assert.equal(adjusted.json.transaction.amountCents, -1_000);
    assert.equal(adjusted.json.account.balanceCents, 9_000);
    assert.equal(adjusted.json.account.initialBalanceCents, 10_000);

    const noop = await alice("POST", `/finance/accounts/${wallet.id}/adjust`, { actualBalanceCents: 9_000 });
    assert.equal(noop.json.transaction, null);
    assert.equal(count("finance_transactions"), 1);

    const rewrite = await alice("PATCH", `/finance/accounts/${wallet.id}`, { initialBalanceCents: 1 });
    assert.equal(rewrite.status, 409);
    assert.equal(rewrite.json.code, "USE_ADJUSTMENT");

    const locked = await alice("PATCH", `/finance/transactions/${adjusted.json.transaction.id}`, { amountCents: 5 });
    assert.equal(locked.status, 409);
});

test("accounts with transactions cannot be deleted but can be archived", async () => {
    const wallet = await createAccount(ALICE);
    await alice("POST", "/finance/transactions", { type: "expense", amountCents: 100, accountId: wallet.id });
    const deleted = await alice("DELETE", `/finance/accounts/${wallet.id}`);
    assert.equal(deleted.status, 409);
    const archived = await alice("PATCH", `/finance/accounts/${wallet.id}`, { archived: true });
    assert.equal(archived.json.archived, true);
    assert.equal(archived.json.balanceCents, 9_900);
});

test("an expense can create its asset item atomically with links both ways", async () => {
    const wallet = await createAccount(ALICE, { initialBalanceCents: 1_000_000 });
    const electronics = await category(ALICE, "asset", "electronics");
    const res = await alice("POST", "/finance/transactions", {
        type: "expense", amountCents: 699_900, accountId: wallet.id, occurredOn: "2026-11-01",
        createAssetItem: { name: "Laptop", categoryId: electronics, targetDays: 1000 },
    });
    assert.equal(res.status, 201);
    const { transaction, item } = res.json;
    assert.equal(transaction.linkedItemId, item.id);
    assert.equal(item.purchaseTransactionId, transaction.id);
    assert.equal(item.purchasePriceCents, 699_900);
    assert.equal(item.purchasedOn, "2026-11-01");
    assert.equal(item.status, "active");
    assert.equal(await balance(ALICE, wallet.id), 300_100);

    // A failing item insert rolls back the expense too.
    const failed = await alice("POST", "/finance/transactions", {
        type: "expense", amountCents: 100, accountId: wallet.id, createAssetItem: { name: "" },
    });
    assert.equal(failed.status, 400);
    assert.equal(count("finance_transactions"), 1);
    assert.equal(count("finance_asset_items"), 1);

    const notExpense = await alice("POST", "/finance/transactions", {
        type: "income", amountCents: 100, accountId: wallet.id, createAssetItem: { name: "x" },
    });
    assert.equal(notExpense.status, 400);

    // Deleting the purchase keeps the item but unlinks it.
    await alice("DELETE", `/finance/transactions/${transaction.id}`);
    const detail = await alice("GET", `/finance/assets/${item.id}?today=${TODAY}`);
    assert.equal(detail.json.purchaseTransactionId, null);
});

test("selling an item marks it sold and books income in one transaction", async () => {
    const wallet = await createAccount(ALICE, { initialBalanceCents: 0 });
    const created = await alice("POST", "/finance/assets", { name: "Camera", purchasePriceCents: 500_000, purchasedOn: "2026-01-01" });
    assert.equal(created.status, 201);

    const sold = await alice("POST", `/finance/assets/${created.json.id}/sell`, { soldPriceCents: 300_000, soldOn: "2026-11-01", accountId: wallet.id });
    assert.equal(sold.status, 200);
    assert.equal(sold.json.item.status, "sold");
    assert.equal(sold.json.item.soldPriceCents, 300_000);
    assert.equal(sold.json.item.endedOn, "2026-11-01");
    assert.equal(sold.json.item.saleTransactionId, sold.json.transaction.id);
    assert.equal(sold.json.item.metrics.currentValueCents, 0);
    assert.equal(sold.json.item.metrics.netCostCents, 200_000);
    assert.equal(sold.json.transaction.type, "income");
    assert.equal(sold.json.transaction.categorySystemKey, "resale");
    assert.equal(sold.json.transaction.linkedItemId, created.json.id);
    assert.equal(await balance(ALICE, wallet.id), 300_000);

    const again = await alice("POST", `/finance/assets/${created.json.id}/sell`, { soldPriceCents: 1, accountId: wallet.id });
    assert.equal(again.status, 409);
    assert.equal(count("finance_transactions"), 1);

    const lockedAmount = await alice("PATCH", `/finance/transactions/${sold.json.transaction.id}`, { amountCents: 1 });
    assert.equal(lockedAmount.status, 409);

    // Deleting the sale income undoes the sale and rolls back the balance.
    await alice("DELETE", `/finance/transactions/${sold.json.transaction.id}`);
    const reverted = await alice("GET", `/finance/assets/${created.json.id}`);
    assert.equal(reverted.json.status, "active");
    assert.equal(reverted.json.soldPriceCents, null);
    assert.equal(reverted.json.saleTransactionId, null);
    assert.equal(await balance(ALICE, wallet.id), 0);
});

test("a failed sale leaves the item and ledger untouched", async () => {
    const bobWallet = await createAccount(BOB);
    const created = await alice("POST", "/finance/assets", { name: "Bike", purchasePriceCents: 100_000 });
    const res = await alice("POST", `/finance/assets/${created.json.id}/sell`, { soldPriceCents: 50_000, accountId: bobWallet.id });
    assert.equal(res.status, 404);
    const item = await alice("GET", `/finance/assets/${created.json.id}`);
    assert.equal(item.json.status, "active");
    assert.equal(count("finance_transactions"), 0);
});

test("users cannot read, modify, delete or reference another user's finance data", async () => {
    const aliceWallet = await createAccount(ALICE);
    const tx = await alice("POST", "/finance/transactions", { type: "expense", amountCents: 100, accountId: aliceWallet.id, note: "secret" });
    const asset = await alice("POST", "/finance/assets", { name: "Watch", purchasePriceCents: 1_000 });
    const aliceCategory = await category(ALICE, "expense", "food");

    const attempts: Array<[string, string, unknown?]> = [
        ["PATCH", `/finance/accounts/${aliceWallet.id}`, { name: "pwned" }],
        ["DELETE", `/finance/accounts/${aliceWallet.id}`],
        ["POST", `/finance/accounts/${aliceWallet.id}/adjust`, { actualBalanceCents: 0 }],
        ["PATCH", `/finance/transactions/${tx.json.transaction.id}`, { amountCents: 1 }],
        ["DELETE", `/finance/transactions/${tx.json.transaction.id}`],
        ["GET", `/finance/assets/${asset.json.id}`],
        ["PATCH", `/finance/assets/${asset.json.id}`, { name: "pwned" }],
        ["DELETE", `/finance/assets/${asset.json.id}`],
        ["POST", `/finance/assets/${asset.json.id}/sell`, { soldPriceCents: 0 }],
        ["PATCH", `/finance/categories/${aliceCategory}`, { name: "pwned" }],
        ["DELETE", `/finance/categories/${aliceCategory}`],
        ["POST", "/finance/transactions", { type: "expense", amountCents: 1, accountId: aliceWallet.id }],
    ];
    for (const [method, url, body] of attempts) {
        const res = await bob(method, url, body);
        assert.equal(res.status, 404, `${method} ${url} should be 404 for another user`);
    }

    const bobWallet = await createAccount(BOB);
    const linkForeignItem = await bob("POST", "/finance/transactions", { type: "expense", amountCents: 1, accountId: bobWallet.id, linkedItemId: asset.json.id });
    assert.equal(linkForeignItem.status, 404);
    const foreignCategory = await bob("POST", "/finance/transactions", { type: "expense", amountCents: 1, accountId: bobWallet.id, categoryId: aliceCategory });
    assert.equal(foreignCategory.status, 404);
    const foreignTarget = await bob("POST", "/finance/transactions", { type: "transfer", amountCents: 1, accountId: bobWallet.id, targetAccountId: aliceWallet.id });
    assert.equal(foreignTarget.status, 404);

    assert.deepEqual((await bob("GET", "/finance/accounts")).json.map((a: { id: string }) => a.id), [bobWallet.id]);
    assert.equal((await bob("GET", "/finance/transactions")).json.length, 0);
    assert.equal((await bob("GET", "/finance/assets")).json.length, 0);
    const csv = await bob("GET", "/finance/export/csv?type=transactions");
    assert.ok(!csv.raw.includes("secret"));

    // Alice's data is unchanged.
    assert.equal(await balance(ALICE, aliceWallet.id), 9_900);
    assert.equal((await alice("GET", `/finance/assets/${asset.json.id}`)).json.name, "Watch");
});

test("client ids make creation idempotent and cannot collide across users", async () => {
    const wallet = await createAccount(ALICE);
    const id = crypto.randomUUID();
    const first = await alice("POST", "/finance/transactions", { id, type: "expense", amountCents: 300, accountId: wallet.id });
    const retry = await alice("POST", "/finance/transactions", { id, type: "expense", amountCents: 300, accountId: wallet.id });
    assert.equal(first.status, 201);
    assert.equal(retry.status, 200);
    assert.equal(retry.json.transaction.id, id);
    assert.equal(await balance(ALICE, wallet.id), 9_700);

    const bobWallet = await createAccount(BOB);
    const collide = await bob("POST", "/finance/transactions", { id, type: "expense", amountCents: 1, accountId: bobWallet.id });
    assert.equal(collide.status, 409);
});

test("upgrading flat finance categories keeps existing entries attached to root categories", () => {
    const legacy = new Database(":memory:");
    try {
        legacy.exec("CREATE TABLE users (id TEXT PRIMARY KEY); INSERT INTO users VALUES ('u')");
        financeMigration.up(legacy);
        legacy.exec(`
            INSERT INTO finance_categories (id, userId, kind, name) VALUES ('c', 'u', 'expense', '旧分类');
            INSERT INTO finance_accounts (id, userId, type, name) VALUES ('a', 'u', 'cash', '现金');
            INSERT INTO finance_transactions (id, userId, type, amountCents, categoryId, accountId, occurredOn)
                VALUES ('t', 'u', 'expense', 300, 'c', 'a', '2026-11-29');
        `);
        financeCategoryParentMigration.up(legacy);
        const row = legacy.prepare(`
            SELECT t.categoryId, t.amountCents, c.name, c.parentId
            FROM finance_transactions t JOIN finance_categories c ON c.id = t.categoryId
        `).get();
        assert.deepEqual(row, { categoryId: "c", amountCents: 300, name: "旧分类", parentId: null });
        assert.deepEqual(legacy.pragma("foreign_key_check"), []);
    } finally {
        legacy.close();
    }
});

test("DCC-006: subcategories reject foreign, deleted, wrong-kind and second-level parents", async () => {
    const parentId = await category(ALICE, "expense", "food");
    const data = { name: "早餐", kind: "expense", parentId };
    assert.equal((await bob("POST", "/finance/categories", data)).status, 404);
    assert.equal((await alice("POST", "/finance/categories", { ...data, kind: "income" })).status, 400);
    const child = await alice("POST", "/finance/categories", data);
    assert.equal(child.status, 201);
    assert.equal(child.json.parentId, parentId);
    assert.equal((await alice("POST", "/finance/categories", { ...data, parentId: child.json.id })).status, 400);
    assert.equal((await alice("PATCH", `/finance/categories/${parentId}`, { parentId: child.json.id })).status, 400);
    assert.equal((await bob("DELETE", `/finance/categories/${child.json.id}`)).status, 404);
    await alice("DELETE", `/finance/categories/${child.json.id}`);
    await alice("DELETE", `/finance/categories/${parentId}`);
    assert.equal((await alice("POST", "/finance/categories", data)).status, 404);
    assert.equal(count("finance_categories", "parentId IS NOT NULL"), 1);
});

test("DCC-007: parent filters and totals retain history without cascading category deletion", async () => {
    const wallet = await createAccount(ALICE);
    const parentId = await category(ALICE, "expense", "food");
    const child = (await alice("POST", "/finance/categories", { name: "早餐", kind: "expense", parentId })).json;
    const list = await alice("GET", "/finance/categories?kind=expense");
    assert.equal(list.json.find((c: { id: string }) => c.id === child.id).parentId, parentId);
    for (const categoryId of [parentId, child.id, null]) {
        const res = await alice("POST", "/finance/transactions", { type: "expense", accountId: wallet.id, amountCents: 500, categoryId, occurredOn: TODAY });
        assert.equal(res.status, 201);
    }
    const remove = await alice("DELETE", `/finance/categories/${parentId}`);
    assert.equal(remove.status, 409);
    assert.equal(remove.json.code, "CATEGORY_HAS_CHILDREN");
    assert.equal((await alice("GET", `/finance/transactions?categoryId=${child.id}`)).json.length, 1);
    assert.equal((await alice("DELETE", `/finance/categories/${child.id}`)).status, 200);
    const filtered = await alice("GET", `/finance/transactions?categoryId=${parentId}&limit=1`);
    assert.equal(filtered.headers.get("X-Total-Count"), "2");
    assert.equal((await bob("GET", `/finance/transactions?categoryId=${parentId}`)).json.length, 0);
    assert.equal((await alice("DELETE", `/finance/categories/${parentId}`)).status, 200);
    const csv = await alice("GET", `/finance/export/csv?type=transactions&categoryId=${parentId}`);
    assert.ok(csv.raw.includes("餐饮 / 早餐"));
    const report = (await alice("GET", "/finance/overview?month=2026-11")).json;
    assert.equal(report.expenseByCategory.length, 2);
    assert.equal(report.expenseByCategory[0].categoryId, parentId);
    assert.equal(report.expenseByCategory[0].amountCents, 1000);
    assert.equal(report.monthSummary.expenseCents, 1500);
});

test("asset subcategories keep their path and roll up to their parent", async () => {
    const parentId = await category(ALICE, "asset", "electronics");
    const child = (await alice("POST", "/finance/categories", { name: "手机", kind: "asset", parentId })).json;
    await alice("POST", "/finance/assets", { name: "Phone", categoryId: child.id, purchasePriceCents: 500, manualValueCents: 400, purchasedOn: TODAY });
    const items = (await alice("GET", `/finance/assets?categoryId=${parentId}`)).json;
    assert.equal(items.length, 1);
    assert.equal(items[0].categoryParent.name, "数码电子");
    const report = (await alice("GET", `/finance/overview?today=${TODAY}`)).json;
    assert.equal(report.assetValueByCategory[0].categoryId, parentId);
    assert.equal(report.assetValueByCategory[0].valueCents, 400);
});

test("overview aggregates funds, assets and month totals", async () => {
    const wallet = await createAccount(ALICE, { initialBalanceCents: 100_000 });
    await createAccount(ALICE, { name: "Card", type: "credit", initialBalanceCents: -30_000 });
    await createAccount(ALICE, { name: "Hidden", initialBalanceCents: 999_999, includeInNetWorth: false });
    await alice("POST", "/finance/transactions", { type: "income", amountCents: 50_000, accountId: wallet.id, occurredOn: "2026-11-05" });
    await alice("POST", "/finance/transactions", { type: "expense", amountCents: 20_000, accountId: wallet.id, occurredOn: "2026-11-06" });
    await alice("POST", "/finance/transactions", { type: "expense", amountCents: 7_000, accountId: wallet.id, occurredOn: "2026-10-06" });
    await alice("POST", "/finance/assets", { name: "Phone", purchasePriceCents: 36_500, manualValueCents: 20_000, purchasedOn: "2026-11-20" });
    await alice("POST", "/finance/assets", { name: "Old", purchasePriceCents: 1_000, status: "retired", endedOn: "2026-01-01", purchasedOn: "2025-01-01" });

    const res = await alice("GET", `/finance/overview?month=2026-11&today=${TODAY}`);
    assert.equal(res.status, 200);
    const o = res.json;
    assert.deepEqual(o.funds, { assetsCents: 123_000, liabilitiesCents: 30_000, netCents: 93_000 });
    assert.equal(o.assets.currentValueCents, 20_000);
    assert.equal(o.assets.activeCount, 1);
    assert.equal(o.assets.dailyCostCents, 3_650);
    assert.equal(o.netWorthCents, 113_000);
    assert.deepEqual(o.monthSummary, { incomeCents: 50_000, expenseCents: 20_000, balanceCents: 30_000 });
    assert.equal(o.trend.length, 6);
    assert.deepEqual(o.trend[4], { month: "2026-10", incomeCents: 0, expenseCents: 7_000 });
    assert.equal(o.topDailyCost[0].name, "Phone");

    const withoutAssets = await alice("GET", `/finance/overview?month=2026-11&includeAssets=false&today=${TODAY}`);
    assert.equal(withoutAssets.json.netWorthCents, 93_000);
});

test("csv export uses a UTF-8 BOM, yuan amounts and neutralizes formulas", async () => {
    const wallet = await createAccount(ALICE);
    await alice("POST", "/finance/transactions", { type: "expense", amountCents: 1_234, accountId: wallet.id, note: "=HYPERLINK(\"x\")", occurredOn: TODAY });
    const res = await alice("GET", "/finance/export/csv?type=transactions");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("Content-Type") ?? "", /text\/csv/);
    assert.ok(res.raw.startsWith("﻿日期,类型,金额(元)"));
    assert.ok(res.raw.includes(",12.34,"));
    assert.ok(res.raw.includes("\"'=HYPERLINK(\"\"x\"\")\""));

    await alice("POST", "/finance/assets", { name: "Desk", purchasePriceCents: 50_000 });
    const assets = await alice("GET", "/finance/export/csv?type=assets&lang=en");
    assert.ok(assets.raw.startsWith("﻿Name,Category,Status"));
    assert.ok(assets.raw.includes("Desk"));
    assert.equal((await alice("GET", "/finance/export/csv?type=nope")).status, 400);
});

test("default categories are seeded once and renamed defaults lose their system key", async () => {
    const first = await alice("GET", "/finance/categories");
    const second = await alice("GET", "/finance/categories");
    assert.equal(first.json.length, second.json.length);
    assert.ok(first.json.length >= 20);
    const food = first.json.find((c: { systemKey: string }) => c.systemKey === "food");
    const renamed = await alice("PATCH", `/finance/categories/${food.id}`, { name: "Dining" });
    assert.equal(renamed.json.systemKey, null);
    assert.equal(renamed.json.name, "Dining");
});

test("transactions pagination supports limit, offset, page, response headers and isolates users (#948)", async () => {
    const aliceWallet = await createAccount(ALICE);
    const bobWallet = await createAccount(BOB);

    const createdIds: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
        const res = await alice("POST", "/finance/transactions", {
            type: i % 2 === 0 ? "income" : "expense",
            amountCents: i * 100,
            accountId: aliceWallet.id,
            occurredOn: `2026-11-0${i}`,
            note: `tx-${i}`,
        });
        assert.equal(res.status, 201);
        createdIds.push(res.json.transaction.id);
    }
    // Bob 的流水不得混入 Alice 的分页结果或 X-Total-Count
    await bob("POST", "/finance/transactions", {
        type: "expense",
        amountCents: 999,
        accountId: bobWallet.id,
        occurredOn: "2026-11-09",
        note: "bob-tx",
    });

    // 默认未传分页参数：保持向后兼容裸数组并返回总数头
    const allRes = await alice("GET", "/finance/transactions");
    assert.equal(allRes.status, 200);
    assert.equal(allRes.json.length, 5);
    assert.equal(allRes.headers.get("X-Total-Count"), "5");
    assert.equal(allRes.headers.get("X-Limit"), "5000");
    assert.equal(allRes.headers.get("X-Offset"), "0");
    assert.equal(allRes.headers.get("X-Has-More"), "false");

    // limit=1 生效
    const single = await alice("GET", "/finance/transactions?limit=1");
    assert.equal(single.status, 200);
    assert.equal(single.json.length, 1);
    assert.equal(single.json[0].note, "tx-5");
    assert.equal(single.headers.get("X-Total-Count"), "5");
    assert.equal(single.headers.get("X-Limit"), "1");
    assert.equal(single.headers.get("X-Offset"), "0");
    assert.equal(single.headers.get("X-Has-More"), "true");

    // limit + offset 完整翻页不重不漏
    const p1 = await alice("GET", "/finance/transactions?limit=2&offset=0");
    const p2 = await alice("GET", "/finance/transactions?limit=2&offset=2");
    const p3 = await alice("GET", "/finance/transactions?limit=2&offset=4");
    assert.deepEqual(
        [...p1.json, ...p2.json, ...p3.json].map((row: { note: string }) => row.note),
        ["tx-5", "tx-4", "tx-3", "tx-2", "tx-1"],
    );
    assert.equal(p1.headers.get("X-Has-More"), "true");
    assert.equal(p2.headers.get("X-Has-More"), "true");
    assert.equal(p3.headers.get("X-Has-More"), "false");
    assert.equal(p3.headers.get("X-Offset"), "4");

    // page 参数兼容（未传 offset 时按 (page - 1) * limit）
    const byPage = await alice("GET", "/finance/transactions?limit=2&page=2");
    assert.equal(byPage.status, 200);
    assert.deepEqual(byPage.json.map((row: { note: string }) => row.note), ["tx-3", "tx-2"]);
    assert.equal(byPage.headers.get("X-Offset"), "2");
    assert.equal(byPage.headers.get("X-Has-More"), "true");

    // 搭配筛选条件时 X-Total-Count 为筛选后的总数
    const filtered = await alice("GET", "/finance/transactions?type=income&limit=1&offset=0");
    assert.equal(filtered.status, 200);
    assert.equal(filtered.json.length, 1);
    assert.equal(filtered.headers.get("X-Total-Count"), "2");
    assert.equal(filtered.headers.get("X-Has-More"), "true");

    // 非法分页参数拒绝
    for (const badUrl of [
        "/finance/transactions?limit=0",
        "/finance/transactions?limit=5001",
        "/finance/transactions?limit=-1",
        "/finance/transactions?limit=abc",
        "/finance/transactions?offset=-1",
        "/finance/transactions?offset=1.5",
        "/finance/transactions?page=0",
        "/finance/transactions?page=abc",
    ]) {
        const res = await alice("GET", badUrl);
        assert.equal(res.status, 400, badUrl);
        assert.equal(res.json.code, "INVALID_PAGINATION", badUrl);
    }

    // 未登录访问分页端点拒绝 401
    const unauth = await call(null, "GET", "/finance/transactions?limit=2&offset=0");
    assert.equal(unauth.status, 401);
});
