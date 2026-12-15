import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { Hono } from "hono";
import type Database from "better-sqlite3";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-finance-tree-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");

let app: Hono;
let getDb: () => Database.Database;
let closeDb: () => void;
let runHierarchyMigration: (db: Database.Database) => void;

const ALICE = "user-fin-tree-alice";
const BOB = "user-fin-tree-bob";
const TODAY = "2026-11-29";

function db() {
    return getDb();
}

async function call(userId: string, method: string, url: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const res = await app.request(url, {
        method,
        headers: {
            "X-User-Id": userId,
            ...extraHeaders,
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

async function createAccount(user: string) {
    const res = await call(user, "POST", "/finance/accounts", { name: "Wallet", type: "cash", initialBalanceCents: 0 });
    assert.equal(res.status, 201);
    return res.json.id as string;
}

async function createCategory(user: string, body: Record<string, unknown>) {
    const res = await call(user, "POST", "/finance/categories", body);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json as { id: string; parentId: string | null; depth: number };
}

/** 交通 → 私家车 → 油费，外加一级「餐饮」。 */
async function expenseTree(user = ALICE) {
    const transport = await createCategory(user, { kind: "expense", name: "交通" });
    const car = await createCategory(user, { kind: "expense", name: "私家车", parentId: transport.id });
    const fuel = await createCategory(user, { kind: "expense", name: "油费", parentId: car.id });
    const food = await createCategory(user, { kind: "expense", name: "餐饮" });
    return { transport, car, fuel, food };
}

async function expense(accountId: string, categoryId: string | null, amountCents: number, occurredOn = "2026-11-10", extra: Record<string, unknown> = {}) {
    const res = await alice("POST", "/finance/transactions", { type: "expense", amountCents, accountId, categoryId, occurredOn, ...extra });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    return res.json.transaction as { id: string; occurredTime: string | null; categoryPath: Array<{ name: string }> };
}

function insertNote(owner: string, notebookId: string, title: string, options: { workspaceId?: string; trashed?: boolean } = {}) {
    const id = crypto.randomUUID();
    db().prepare(`
        INSERT INTO notes (id, userId, notebookId, workspaceId, title, content, contentText, isTrashed)
        VALUES (?, ?, ?, ?, ?, '{}', '', ?)
    `).run(id, owner, notebookId, options.workspaceId ?? null, title, options.trashed ? 1 : 0);
    return id;
}

async function createAsset(body: Record<string, unknown>, user = ALICE) {
    return call(user, "POST", "/finance/assets", { name: "物品", purchasePriceCents: 1000, purchasedOn: "2026-11-01", ...body });
}

test.before(async () => {
    const [financeModule, schemaModule, migrationModule] = await Promise.all([
        import("../src/routes/finance"),
        import("../src/db/schema"),
        import("../src/db/financeHierarchyMigration"),
    ]);
    app = new Hono();
    app.route("/finance", financeModule.default);
    getDb = schemaModule.getDb;
    closeDb = schemaModule.closeDb;
    runHierarchyMigration = (database) => migrationModule.financeHierarchyMigration.up(database);
    db().exec(`
        INSERT OR IGNORE INTO users (id, username, passwordHash) VALUES
            ('${ALICE}', '${ALICE}', 'hash'),
            ('${BOB}', '${BOB}', 'hash');
        INSERT OR IGNORE INTO workspaces (id, name, ownerId) VALUES
            ('ws-fin-shared', 'Shared', '${BOB}'),
            ('ws-fin-private', 'Private', '${BOB}');
        INSERT OR IGNORE INTO workspace_members (workspaceId, userId, role) VALUES
            ('ws-fin-shared', '${BOB}', 'owner'),
            ('ws-fin-shared', '${ALICE}', 'viewer'),
            ('ws-fin-private', '${BOB}', 'owner');
        INSERT OR IGNORE INTO notebooks (id, userId, name) VALUES
            ('nb-fin-alice', '${ALICE}', 'Alice'),
            ('nb-fin-bob', '${BOB}', 'Bob');
        INSERT OR IGNORE INTO notebooks (id, userId, workspaceId, name) VALUES
            ('nb-fin-shared', '${BOB}', 'ws-fin-shared', 'Shared'),
            ('nb-fin-private', '${BOB}', 'ws-fin-private', 'Private');
    `);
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

test("categories nest up to three levels and reject a fourth level with a clear 400", async () => {
    const { transport, car, fuel } = await expenseTree();
    assert.deepEqual([transport.depth, car.depth, fuel.depth], [1, 2, 3]);
    assert.equal(car.parentId, transport.id);
    assert.equal(fuel.parentId, car.id);

    const tooDeep = await alice("POST", "/finance/categories", { kind: "expense", name: "92号", parentId: fuel.id });
    assert.equal(tooDeep.status, 400);
    assert.equal(tooDeep.json.code, "CATEGORY_DEPTH_EXCEEDED");

    const listed = await alice("GET", "/finance/categories?kind=expense");
    const byId = new Map((listed.json as Array<{ id: string; parentId: string | null; depth: number }>).map((c) => [c.id, c]));
    assert.equal(byId.get(fuel.id)?.depth, 3);
    assert.equal(byId.get(fuel.id)?.parentId, car.id);
    assert.equal(byId.get(transport.id)?.parentId, null);

    // 移动整棵子树时把子树高度算进去：两级的「私家车」挂到另一个二级分类下会变成四级。
    const other = await createCategory(ALICE, { kind: "expense", name: "出行" });
    const otherChild = await createCategory(ALICE, { kind: "expense", name: "租车", parentId: other.id });
    const moveTooDeep = await alice("PATCH", `/finance/categories/${car.id}`, { parentId: otherChild.id });
    assert.equal(moveTooDeep.status, 400);
    assert.equal(moveTooDeep.json.code, "CATEGORY_DEPTH_EXCEEDED");
    const moveOk = await alice("PATCH", `/finance/categories/${car.id}`, { parentId: other.id });
    assert.equal(moveOk.status, 200);
    assert.equal(moveOk.json.depth, 2);
    const toRoot = await alice("PATCH", `/finance/categories/${car.id}`, { parentId: null });
    assert.equal(toRoot.status, 200);
    assert.equal(toRoot.json.parentId, null);
    assert.equal(toRoot.json.depth, 1);
});

test("category parents reject cycles, other kinds, deleted parents and other users", async () => {
    const { transport, car, fuel } = await expenseTree();
    const self = await alice("PATCH", `/finance/categories/${transport.id}`, { parentId: transport.id });
    assert.equal(self.status, 400);
    assert.equal(self.json.code, "CATEGORY_CYCLE");
    const descendant = await alice("PATCH", `/finance/categories/${car.id}`, { parentId: fuel.id });
    assert.equal(descendant.status, 400);
    assert.equal(descendant.json.code, "CATEGORY_CYCLE");

    const salary = await createCategory(ALICE, { kind: "income", name: "副业" });
    const wrongKind = await alice("POST", "/finance/categories", { kind: "expense", name: "混搭", parentId: salary.id });
    assert.equal(wrongKind.status, 400);
    assert.equal(wrongKind.json.code, "CATEGORY_KIND_MISMATCH");

    const gone = await createCategory(ALICE, { kind: "expense", name: "旧分类" });
    assert.equal((await alice("DELETE", `/finance/categories/${gone.id}`)).status, 200);
    const deletedParent = await alice("POST", "/finance/categories", { kind: "expense", name: "子", parentId: gone.id });
    assert.equal(deletedParent.status, 404);

    // 跨用户：不能挂到别人的分类下，也不能修改、删除别人的分类，一律按不存在处理。
    const foreignParent = await bob("POST", "/finance/categories", { kind: "expense", name: "蹭", parentId: transport.id });
    assert.equal(foreignParent.status, 404);
    assert.equal((await bob("PATCH", `/finance/categories/${car.id}`, { parentId: null })).status, 404);
    assert.equal((await bob("PATCH", `/finance/categories/${car.id}`, { name: "改名" })).status, 404);
    assert.equal((await bob("DELETE", `/finance/categories/${car.id}`)).status, 404);
    const bobRoot = await createCategory(BOB, { kind: "expense", name: "Bob 的分类" });
    const moveUnderForeign = await alice("PATCH", `/finance/categories/${car.id}`, { parentId: bobRoot.id });
    assert.equal(moveUnderForeign.status, 404);
    const after = await alice("GET", "/finance/categories?kind=expense");
    assert.equal((after.json as Array<{ id: string; parentId: string | null }>).find((c) => c.id === car.id)?.parentId, transport.id);
});

test("DCC-007: deleting a category with live subcategories is refused; leaf soft delete keeps history in the parent", async () => {
    const accountId = await createAccount(ALICE);
    const { transport, car, fuel } = await expenseTree();
    await expense(accountId, fuel.id, 300);

    const refused = await alice("DELETE", `/finance/categories/${car.id}`);
    assert.equal(refused.status, 409);
    assert.equal(refused.json.code, "CATEGORY_HAS_CHILDREN");
    assert.equal((await alice("DELETE", `/finance/categories/${transport.id}`)).status, 409);

    assert.equal((await alice("DELETE", `/finance/categories/${fuel.id}`)).status, 200);
    const deletedRow = db().prepare("SELECT deletedAt FROM finance_categories WHERE id = ?").get(fuel.id) as { deletedAt: string | null };
    assert.ok(deletedRow.deletedAt, "leaf category is soft deleted, not removed");
    assert.equal((await alice("DELETE", `/finance/categories/${car.id}`)).status, 200);

    // 软删后的流水仍保留完整路径，并继续计入一级分类。
    const listed = await alice("GET", "/finance/transactions?month=2026-11");
    assert.deepEqual(listed.json[0].categoryPath.map((node: { name: string }) => node.name), ["交通", "私家车", "油费"]);
    const filtered = await alice("GET", `/finance/transactions?categoryId=${transport.id}`);
    assert.equal(filtered.json.length, 1);
    const overview = await alice("GET", `/finance/overview?month=2026-11&today=${TODAY}`);
    assert.deepEqual(overview.json.expenseByCategory.map((row: { name: string; amountCents: number }) => [row.name, row.amountCents]), [["交通", 300]]);
});

test("filtering by a level-1 or level-2 category includes every descendant transaction and asset", async () => {
    const accountId = await createAccount(ALICE);
    const { transport, car, fuel, food } = await expenseTree();
    await expense(accountId, transport.id, 100);
    await expense(accountId, car.id, 200);
    await expense(accountId, fuel.id, 400);
    await expense(accountId, food.id, 800);

    const byRoot = await alice("GET", `/finance/transactions?categoryId=${transport.id}&limit=2`);
    assert.equal(byRoot.headers.get("X-Total-Count"), "3");
    const allRoot = await alice("GET", `/finance/transactions?categoryId=${transport.id}`);
    assert.deepEqual(allRoot.json.map((tx: { amountCents: number }) => tx.amountCents).sort((a: number, b: number) => a - b), [100, 200, 400]);
    const byMiddle = await alice("GET", `/finance/transactions?categoryId=${car.id}`);
    assert.deepEqual(byMiddle.json.map((tx: { amountCents: number }) => tx.amountCents).sort((a: number, b: number) => a - b), [200, 400]);
    const byLeaf = await alice("GET", `/finance/transactions?categoryId=${fuel.id}`);
    assert.deepEqual(byLeaf.json.map((tx: { amountCents: number }) => tx.amountCents), [400]);
    assert.deepEqual(byLeaf.json[0].categoryPath.map((node: { name: string }) => node.name), ["交通", "私家车", "油费"]);

    const csv = await alice("GET", `/finance/export/csv?type=transactions&categoryId=${car.id}`);
    assert.equal(csv.status, 200);
    assert.equal(csv.raw.trim().split("\r\n").length, 3, "header + two descendant rows");
    assert.ok(csv.raw.includes("交通 / 私家车 / 油费"));

    // Bob 用 Alice 的分类 ID 筛选也拿不到任何数据。
    const foreign = await bob("GET", `/finance/transactions?categoryId=${transport.id}`);
    assert.equal(foreign.json.length, 0);

    const electronics = await createCategory(ALICE, { kind: "asset", name: "数码" });
    const phone = await createCategory(ALICE, { kind: "asset", name: "手机", parentId: electronics.id });
    assert.equal((await createAsset({ name: "备用机", categoryId: phone.id })).status, 201);
    assert.equal((await createAsset({ name: "台灯" })).status, 201);
    const assets = await alice("GET", `/finance/assets?categoryId=${electronics.id}&today=${TODAY}`);
    assert.deepEqual(assets.json.map((item: { name: string }) => item.name), ["备用机"]);
    assert.deepEqual(assets.json[0].categoryPath.map((node: { name: string }) => node.name), ["数码", "手机"]);
});

test("overview rolls expenses up to level 1 and drills down to levels 2 and 3 without double counting", async () => {
    const accountId = await createAccount(ALICE);
    const { transport, car, fuel, food } = await expenseTree();
    await expense(accountId, transport.id, 100);
    await expense(accountId, car.id, 200);
    await expense(accountId, fuel.id, 400);
    await expense(accountId, fuel.id, 50, "2026-11-30");
    await expense(accountId, food.id, 800);
    await expense(accountId, null, 30);
    await expense(accountId, fuel.id, 9_999, "2026-12-01");

    const res = await alice("GET", `/finance/overview?month=2026-11&today=${TODAY}`);
    assert.equal(res.status, 200);
    const { expenseByCategory, expenseCategoryTree, monthSummary } = res.json;
    assert.deepEqual(
        expenseByCategory.map((row: { categoryId: string | null; amountCents: number }) => [row.categoryId, row.amountCents]),
        [[food.id, 800], [transport.id, 750], [null, 30]],
    );
    const levelOneTotal = expenseByCategory.reduce((sum: number, row: { amountCents: number }) => sum + row.amountCents, 0);
    assert.equal(levelOneTotal, monthSummary.expenseCents);
    assert.equal(monthSummary.expenseCents, 1_580);

    const node = (id: string) => expenseCategoryTree.find((row: { categoryId: string }) => row.categoryId === id);
    assert.deepEqual(
        [node(transport.id), node(car.id), node(fuel.id)].map((row) => [row.depth, row.parentId, row.amountCents, row.selfAmountCents]),
        [[1, null, 750, 100], [2, transport.id, 650, 200], [3, car.id, 450, 450]],
    );
    // 每个节点：合计 = 自身 + 子节点合计。
    for (const row of expenseCategoryTree as Array<{ categoryId: string | null; amountCents: number; selfAmountCents: number }>) {
        const children = (expenseCategoryTree as Array<{ parentId: string | null; amountCents: number }>)
            .filter((child) => row.categoryId && child.parentId === row.categoryId);
        assert.equal(row.amountCents, row.selfAmountCents + children.reduce((sum, child) => sum + child.amountCents, 0));
    }
});

test("occurredTime accepts HH:mm or empty and rejects anything else with INVALID_TIME", async () => {
    const accountId = await createAccount(ALICE);
    for (const occurredTime of ["24:00", "9:30", "12:60", "12:3", "12:30:00", "abc", 930]) {
        const res = await alice("POST", "/finance/transactions", { type: "expense", amountCents: 100, accountId, occurredOn: "2026-11-10", occurredTime });
        assert.equal(res.status, 400, `occurredTime ${String(occurredTime)}`);
        assert.equal(res.json.code, "INVALID_TIME");
    }
    const withTime = await expense(accountId, null, 100, "2026-11-10", { occurredTime: "23:59" });
    assert.equal(withTime.occurredTime, "23:59");
    const dateOnly = await expense(accountId, null, 100, "2026-11-10", { occurredTime: "" });
    assert.equal(dateOnly.occurredTime, null);

    const keep = await alice("PATCH", `/finance/transactions/${withTime.id}`, { note: "只改备注" });
    assert.equal(keep.json.occurredTime, "23:59");
    const invalidPatch = await alice("PATCH", `/finance/transactions/${withTime.id}`, { occurredTime: "7:5" });
    assert.equal(invalidPatch.status, 400);
    const cleared = await alice("PATCH", `/finance/transactions/${withTime.id}`, { occurredTime: null });
    assert.equal(cleared.json.occurredTime, null);
    const stored = db().prepare("SELECT occurredOn, occurredTime FROM finance_transactions WHERE id = ?").get(withTime.id) as { occurredOn: string; occurredTime: string | null };
    assert.deepEqual(stored, { occurredOn: "2026-11-10", occurredTime: null });
});

test("same-day transactions sort by time, date-only rows last, and the CSV appends a time column", async () => {
    const accountId = await createAccount(ALICE);
    const morning = await expense(accountId, null, 1, "2026-11-20", { occurredTime: "09:15", note: "morning" });
    const legacyOld = await expense(accountId, null, 2, "2026-11-20", { note: "legacy-old" });
    const night = await expense(accountId, null, 3, "2026-11-20", { occurredTime: "21:40", note: "night" });
    const legacyNew = await expense(accountId, null, 4, "2026-11-20", { note: "legacy-new" });
    await expense(accountId, null, 5, "2026-11-21", { occurredTime: "00:05", note: "next-day" });
    // 固定 createdAt，让无时分的两条按创建时间倒序。
    db().prepare("UPDATE finance_transactions SET createdAt = ? WHERE id = ?").run("2026-11-20 08:00:00", legacyOld.id);
    db().prepare("UPDATE finance_transactions SET createdAt = ? WHERE id = ?").run("2026-11-20 10:00:00", legacyNew.id);
    db().prepare("UPDATE finance_transactions SET createdAt = ? WHERE id IN (?, ?)").run("2026-11-20 07:00:00", morning.id, night.id);

    const expected = ["next-day", "night", "morning", "legacy-new", "legacy-old"];
    const listed = await alice("GET", "/finance/transactions?month=2026-11");
    assert.deepEqual(listed.json.map((tx: { note: string }) => tx.note), expected);
    const paged = await alice("GET", "/finance/transactions?month=2026-11&limit=2&offset=1");
    assert.deepEqual(paged.json.map((tx: { note: string }) => tx.note), ["night", "morning"]);

    const csv = await alice("GET", "/finance/export/csv?type=transactions&month=2026-11");
    const lines = csv.raw.replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.ok(lines[0].startsWith("日期,类型,金额(元)"), "existing columns keep their positions");
    assert.ok(lines[0].endsWith(",外部单号,时间"));
    assert.ok(lines[1].endsWith(",00:05"));
    assert.ok(lines[2].endsWith(",21:40"));
    assert.ok(lines[4].endsWith(","), "date-only rows leave the time column empty");
    const en = await alice("GET", "/finance/export/csv?type=transactions&month=2026-11&lang=en");
    assert.ok(en.raw.replace(/^\uFEFF/, "").split("\r\n")[0].endsWith(",External ID,Time"));
});

test("month boundaries use occurredOn only: 23:59 on the last day stays in that month", async () => {
    const accountId = await createAccount(ALICE);
    await expense(accountId, null, 111, "2026-11-30", { occurredTime: "23:59", note: "last-minute" });
    await expense(accountId, null, 222, "2026-12-01", { occurredTime: "00:00", note: "first-minute" });
    await expense(accountId, null, 333, "2026-11-01", { occurredTime: "00:00", note: "november-start" });

    const november = await alice("GET", "/finance/transactions?month=2026-11");
    assert.deepEqual(november.json.map((tx: { note: string }) => tx.note), ["last-minute", "november-start"]);
    const december = await alice("GET", "/finance/transactions?month=2026-12");
    assert.deepEqual(december.json.map((tx: { note: string }) => tx.note), ["first-minute"]);
    const overview = await alice("GET", `/finance/overview?month=2026-11&today=${TODAY}`);
    assert.equal(overview.json.monthSummary.expenseCents, 444);
});

test("asset location is trimmed, filterable, suggested from history and exported", async () => {
    assert.equal((await createAsset({ name: "台灯", location: "  书房 " })).status, 201);
    assert.equal((await createAsset({ name: "显示器", location: "书房" })).status, 201);
    assert.equal((await createAsset({ name: "打气筒", location: "车库" })).status, 201);
    assert.equal((await createAsset({ name: "雨伞" })).status, 201);
    assert.equal((await createAsset({ name: "Bob 的书", location: "书房" }, BOB)).status, 201);
    const tooLong = await createAsset({ name: "长", location: "地".repeat(61) });
    assert.equal(tooLong.status, 400);

    const study = await alice("GET", `/finance/assets?location=${encodeURIComponent("书房")}&today=${TODAY}`);
    assert.deepEqual(study.json.map((item: { name: string }) => item.name).sort(), ["台灯", "显示器"]);
    assert.ok(study.json.every((item: { location: string }) => item.location === "书房"));
    const all = await alice("GET", `/finance/assets?today=${TODAY}`);
    assert.equal(all.json.find((item: { name: string }) => item.name === "雨伞").location, "");

    const locations = await alice("GET", "/finance/assets/locations");
    assert.equal(locations.status, 200);
    assert.deepEqual([...locations.json].sort(), ["书房", "车库"]);

    const lamp = all.json.find((item: { name: string }) => item.name === "台灯");
    const moved = await alice("PATCH", `/finance/assets/${lamp.id}`, { location: "卧室" });
    assert.equal(moved.json.location, "卧室");
    const untouched = await alice("PATCH", `/finance/assets/${lamp.id}`, { note: "换了灯泡" });
    assert.equal(untouched.json.location, "卧室");
    assert.equal((await bob("PATCH", `/finance/assets/${lamp.id}`, { location: "Bob 家" })).status, 404);

    const csv = await alice("GET", "/finance/export/csv?type=assets");
    const lines = csv.raw.replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.ok(lines[0].startsWith("名称,分类,状态"));
    assert.ok(lines[0].endsWith(",备注,地点"));
    assert.ok(lines.some((line) => line.startsWith("台灯,") && line.endsWith(",卧室")));
});

test("assets link multiple readable notes; other users' or inaccessible notes are rejected", async () => {
    const own = insertNote(ALICE, "nb-fin-alice", "保修卡");
    const second = insertNote(ALICE, "nb-fin-alice", "使用说明");
    const shared = insertNote(BOB, "nb-fin-shared", "团队采购记录", { workspaceId: "ws-fin-shared" });
    const bobPersonal = insertNote(BOB, "nb-fin-bob", "Bob 的私人笔记");
    const bobWorkspace = insertNote(BOB, "nb-fin-private", "Bob 的团队笔记", { workspaceId: "ws-fin-private" });
    const trashed = insertNote(ALICE, "nb-fin-alice", "回收站里的", { trashed: true });

    const created = await createAsset({ name: "相机", linkedNoteIds: [second, own, second, shared] });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.deepEqual(created.json.linkedNoteIds, [second, own, shared], "deduped, order kept");
    assert.equal(created.json.linkedNoteId, second);

    for (const forbidden of [bobPersonal, bobWorkspace, trashed, crypto.randomUUID()]) {
        const res = await alice("PATCH", `/finance/assets/${created.json.id}`, { linkedNoteIds: [own, forbidden] });
        assert.equal(res.status, 404, forbidden);
        assert.equal(res.json.code, "NOTE_NOT_FOUND");
        const rejectedCreate = await createAsset({ name: "越权", linkedNoteIds: [forbidden] });
        assert.equal(rejectedCreate.status, 404);
    }
    const unchanged = await alice("GET", `/finance/assets/${created.json.id}?today=${TODAY}`);
    assert.deepEqual(unchanged.json.linkedNoteIds, [second, own, shared], "rejected updates do not touch existing links");
    assert.equal((db().prepare("SELECT COUNT(*) AS n FROM finance_asset_items WHERE name = '越权'").get() as { n: number }).n, 0);

    // 跨用户修改物品或替它关联笔记都按不存在处理。
    const bobEdit = await bob("PATCH", `/finance/assets/${created.json.id}`, { linkedNoteIds: [bobPersonal] });
    assert.equal(bobEdit.status, 404);
    assert.equal((await bob("GET", `/finance/assets/${created.json.id}?today=${TODAY}`)).status, 404);

    const tooMany = await alice("PATCH", `/finance/assets/${created.json.id}`, {
        linkedNoteIds: Array.from({ length: 21 }, () => crypto.randomUUID()),
    });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.json.code, "TOO_MANY_LINKED_NOTES");

    // 旧字段 linkedNoteId 仍可用，视为只含一条的列表；空值清空关联。
    const legacy = await alice("PATCH", `/finance/assets/${created.json.id}`, { linkedNoteId: own });
    assert.deepEqual(legacy.json.linkedNoteIds, [own]);
    const cleared = await alice("PATCH", `/finance/assets/${created.json.id}`, { linkedNoteIds: [] });
    assert.deepEqual(cleared.json.linkedNoteIds, []);
    assert.equal(cleared.json.linkedNoteId, null);
});

test("API tokens need notes:read and unrestricted mode to link notes or read their titles", async () => {
    const own = insertNote(ALICE, "nb-fin-alice", "发票");
    const asset = await createAsset({ name: "耳机", linkedNoteIds: [own] });
    assert.equal(asset.status, 201);
    const extra = insertNote(ALICE, "nb-fin-alice", "评测");
    const token = (scopes: string, resourceMode = "unrestricted") => ({
        "X-Auth-Mode": "api-token",
        "X-Api-Token-Id": "tok-fin",
        "X-Api-Scopes": scopes,
        "X-Api-Resource-Mode": resourceMode,
    });

    const financeOnly = token("finance:read,finance:write");
    const denied = await call(ALICE, "PATCH", `/finance/assets/${asset.json.id}`, { linkedNoteIds: [own, extra] }, financeOnly);
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, "API_TOKEN_SCOPE_REQUIRED");
    const hidden = await call(ALICE, "GET", `/finance/assets/${asset.json.id}?today=${TODAY}`, undefined, financeOnly);
    assert.equal(hidden.status, 200);
    assert.deepEqual(hidden.json.linkedNotes, [{ id: own, title: null, updatedAt: null, isTrashed: false, status: "unavailable" }]);
    // 不新增关联时（例如只改地点）不需要笔记权限。
    const locationOnly = await call(ALICE, "PATCH", `/finance/assets/${asset.json.id}`, { location: "抽屉", linkedNoteIds: [own] }, financeOnly);
    assert.equal(locationOnly.status, 200);

    const restricted = await call(ALICE, "PATCH", `/finance/assets/${asset.json.id}`, { linkedNoteIds: [own, extra] }, token("finance:write,notes:read", "restricted"));
    assert.equal(restricted.status, 403);

    const allowed = await call(ALICE, "PATCH", `/finance/assets/${asset.json.id}`, { linkedNoteIds: [own, extra] }, token("finance:write,notes:read"));
    assert.equal(allowed.status, 200);
    assert.deepEqual(allowed.json.linkedNoteIds, [own, extra]);
    const visible = await call(ALICE, "GET", `/finance/assets/${asset.json.id}?today=${TODAY}`, undefined, token("finance:read,notes:read"));
    assert.deepEqual(visible.json.linkedNotes.map((note: { title: string }) => note.title), ["发票", "评测"]);
});

test("asset detail tolerates trashed, deleted and no-longer-accessible linked notes", async () => {
    const kept = insertNote(ALICE, "nb-fin-alice", "仍然可用");
    const willTrash = insertNote(ALICE, "nb-fin-alice", "将进回收站");
    const willDelete = insertNote(ALICE, "nb-fin-alice", "将被彻底删除");
    const shared = insertNote(BOB, "nb-fin-shared", "共享笔记", { workspaceId: "ws-fin-shared" });
    const asset = await createAsset({ name: "咖啡机", linkedNoteIds: [kept, willTrash, willDelete, shared] });
    assert.equal(asset.status, 201, JSON.stringify(asset.json));

    db().prepare("UPDATE notes SET isTrashed = 1, trashedAt = datetime('now') WHERE id = ?").run(willTrash);
    db().prepare("DELETE FROM notes WHERE id = ?").run(willDelete);
    db().prepare("DELETE FROM workspace_members WHERE workspaceId = 'ws-fin-shared' AND userId = ?").run(ALICE);
    try {
        const detail = await alice("GET", `/finance/assets/${asset.json.id}?today=${TODAY}`);
        assert.equal(detail.status, 200);
        assert.deepEqual(detail.json.linkedNoteIds, [kept, willTrash, shared], "hard-deleted notes drop out through the cascade");
        const byId = new Map(detail.json.linkedNotes.map((note: { id: string }) => [note.id, note]));
        assert.deepEqual(byId.get(kept), { ...(byId.get(kept) as object), title: "仍然可用", status: "active", isTrashed: false });
        assert.equal((byId.get(willTrash) as { status: string }).status, "trashed");
        assert.equal((byId.get(willTrash) as { title: string }).title, "将进回收站");
        assert.deepEqual(byId.get(shared), { id: shared, title: null, updatedAt: null, isTrashed: false, status: "unavailable" });

        // 原样保存（包括已失效的关联）不报错，也不会因此丢掉其它关联。
        const resaved = await alice("PATCH", `/finance/assets/${asset.json.id}`, { name: "咖啡机 Pro", linkedNoteIds: detail.json.linkedNoteIds });
        assert.equal(resaved.status, 200, JSON.stringify(resaved.json));
        assert.deepEqual(resaved.json.linkedNoteIds, [kept, willTrash, shared]);
        const listed = await alice("GET", `/finance/assets?today=${TODAY}`);
        assert.deepEqual(listed.json[0].linkedNoteIds, [kept, willTrash, shared]);
    } finally {
        db().prepare("INSERT OR IGNORE INTO workspace_members (workspaceId, userId, role) VALUES ('ws-fin-shared', ?, 'viewer')").run(ALICE);
    }
});

test("migration v158 is idempotent and only migrates legacy links to notes that still exist", async () => {
    const note = insertNote(ALICE, "nb-fin-alice", "旧版关联");
    const legacy = await createAsset({ name: "旧物品" });
    const dangling = await createAsset({ name: "悬空关联" });
    db().prepare("UPDATE finance_asset_items SET linkedNoteId = ? WHERE id = ?").run(note, legacy.json.id);
    db().pragma("foreign_keys = OFF");
    db().prepare("UPDATE finance_asset_items SET linkedNoteId = ? WHERE id = ?").run("missing-note", dangling.json.id);
    db().pragma("foreign_keys = ON");

    runHierarchyMigration(db());
    runHierarchyMigration(db());

    const links = db().prepare("SELECT assetId, noteId FROM finance_asset_notes WHERE assetId IN (?, ?)").all(legacy.json.id, dangling.json.id);
    assert.deepEqual(links, [{ assetId: legacy.json.id, noteId: note }]);
    const detail = await alice("GET", `/finance/assets/${legacy.json.id}?today=${TODAY}`);
    assert.deepEqual(detail.json.linkedNoteIds, [note]);
    assert.equal(detail.json.linkedNotes[0].title, "旧版关联");
    for (const [table, column] of [["finance_categories", "parentId"], ["finance_transactions", "occurredTime"], ["finance_asset_items", "location"]]) {
        const columns = db().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        assert.equal(columns.filter((col) => col.name === column).length, 1, `${table}.${column}`);
    }
});
