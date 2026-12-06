import { Hono } from "hono";
import type { Context } from "hono";
import { getDb } from "../db/schema";
import { isDateKey, localDateKey } from "../lib/financeMath";
import { FinanceError, FinanceService } from "../services/financeService";
import { FinanceImportService, type ImportRequestInput } from "../services/financeImportService";
import { FinanceSubscriptionService } from "../services/financeSubscriptionService";

/**
 * 财务与资产中心：/api/finance/*
 *
 * 仅个人空间：所有数据按登录用户隔离，跨用户访问一律 404。
 * 不在本路由内写任何日志（金额、备注、物品名称均为隐私数据）。
 */
const finance = new Hono();

finance.use("*", async (c, next) => {
    if (!c.req.header("X-User-Id")) return c.json({ error: "Unauthorized", code: "UNAUTHORIZED" }, 401);
    await next();
});

function service(c: Context): FinanceService {
    return new FinanceService(getDb(), c.req.header("X-User-Id")!);
}

function subscriptionService(c: Context): FinanceSubscriptionService {
    return new FinanceSubscriptionService(getDb(), c.req.header("X-User-Id")!);
}

function importService(c: Context): FinanceImportService {
    return new FinanceImportService(getDb(), c.req.header("X-User-Id")!);
}

async function readImportInput(c: Context): Promise<ImportRequestInput> {
    const contentType = c.req.header("content-type") ?? "";
    if (contentType.toLowerCase().includes("multipart/form-data")) {
        const form = await c.req.formData().catch(() => null);
        if (!form) throw new FinanceError(400, "BAD_REQUEST", "Invalid multipart form data");
        const file = form.get("file");
        if (!file || typeof file === "string") {
            throw new FinanceError(400, "BAD_REQUEST", "file field is required");
        }
        const ab = await file.arrayBuffer();
        const str = (key: string): string | undefined => {
            const v = form.get(key);
            return typeof v === "string" && v.trim() ? v.trim() : undefined;
        };
        const autoCreateRaw = str("autoCreateAccount");
        const applyInitRaw = str("applyInitialBalance");
        return {
            filename: str("filename") ?? file.name ?? "bill.csv",
            buffer: Buffer.from(ab),
            source: str("source"),
            accountId: str("accountId") ?? null,
            accountRef: str("accountRef"),
            autoCreateAccount: autoCreateRaw === "true" || autoCreateRaw === "1",
            accountName: str("accountName"),
            applyInitialBalance: applyInitRaw === undefined ? undefined : applyInitRaw === "true" || applyInitRaw === "1",
        };
    }

    const body = await readBody(c);
    const filename = typeof body.filename === "string" && body.filename.trim() ? body.filename.trim() : "bill.csv";
    let buffer: Buffer;
    if (typeof body.contentBase64 === "string" && body.contentBase64.length > 0) {
        buffer = Buffer.from(body.contentBase64, "base64");
    } else if (typeof body.content === "string" && body.content.length > 0) {
        buffer = Buffer.from(body.content, "utf-8");
    } else {
        throw new FinanceError(400, "BAD_REQUEST", "file (multipart) or contentBase64/content (JSON) is required");
    }
    return {
        filename,
        buffer,
        source: typeof body.source === "string" ? body.source : undefined,
        accountId: typeof body.accountId === "string" ? body.accountId : null,
        accountRef: typeof body.accountRef === "string" ? body.accountRef : undefined,
        autoCreateAccount: body.autoCreateAccount === true,
        accountName: typeof body.accountName === "string" ? body.accountName : undefined,
        applyInitialBalance: typeof body.applyInitialBalance === "boolean" ? body.applyInitialBalance : undefined,
    };
}

async function readBody(c: Context): Promise<Record<string, unknown>> {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new FinanceError(400, "BAD_REQUEST", "JSON object body is required");
    }
    return body as Record<string, unknown>;
}

/** 客户端可传入本地日期，使持有天数/折旧按用户所在时区计算。 */
function today(c: Context): string {
    const raw = c.req.query("today");
    if (raw === undefined) return localDateKey();
    if (!isDateKey(raw)) throw new FinanceError(400, "INVALID_DATE", "today must be YYYY-MM-DD");
    return raw;
}

function run(handler: (c: Context) => unknown | Promise<unknown>, status: 200 | 201 = 200) {
    return async (c: Context) => {
        try {
            const result = await handler(c);
            if (result instanceof Response) return result;
            return c.json(result, status);
        } catch (error) {
            if (error instanceof FinanceError) return c.json({ error: error.message, code: error.code }, error.status);
            throw error;
        }
    };
}

finance.get("/overview", run((c) => {
    const month = c.req.query("month") ?? today(c).slice(0, 7);
    return service(c).overview(month, c.req.query("includeAssets") !== "false", today(c));
}));

// ----- Accounts -----
finance.get("/accounts", run((c) => service(c).listAccounts(c.req.query("includeArchived") !== "false")));
finance.post("/accounts", run(async (c) => service(c).createAccount(await readBody(c)), 201));
finance.patch("/accounts/:id", run(async (c) => service(c).updateAccount(c.req.param("id"), await readBody(c))));
finance.delete("/accounts/:id", run((c) => service(c).deleteAccount(c.req.param("id"))));
finance.post("/accounts/:id/adjust", run(async (c) => service(c).adjustAccount(c.req.param("id"), await readBody(c))));

// ----- Categories -----
finance.get("/categories", run((c) => service(c).listCategories(c.req.query("kind"))));
finance.post("/categories", run(async (c) => service(c).createCategory(await readBody(c)), 201));
finance.patch("/categories/:id", run(async (c) => service(c).updateCategory(c.req.param("id"), await readBody(c))));
finance.delete("/categories/:id", run((c) => service(c).deleteCategory(c.req.param("id"))));

// ----- Transactions -----
finance.get("/transactions", run((c) => {
    const page = service(c).listTransactionsPage(c.req.query());
    return c.json(page.items, 200, {
        "X-Total-Count": String(page.total),
        "X-Limit": String(page.limit),
        "X-Offset": String(page.offset),
        "X-Has-More": page.hasMore ? "true" : "false",
    });
}));
finance.post("/transactions", run(async (c) => {
    const result = service(c).createTransaction(await readBody(c));
    return c.json({ transaction: result.transaction, item: result.item ?? null }, result.created ? 201 : 200);
}));
finance.patch("/transactions/:id", run(async (c) => service(c).updateTransaction(c.req.param("id"), await readBody(c))));
finance.delete("/transactions/:id", run((c) => service(c).deleteTransaction(c.req.param("id"))));

// ----- Subscriptions -----
finance.get("/subscriptions", run((c) => subscriptionService(c).listSubscriptions(c.req.query(), today(c))));
finance.post("/subscriptions", run(async (c) => subscriptionService(c).createSubscription(await readBody(c), today(c)), 201));
finance.get("/subscriptions/candidates", run((c) => subscriptionService(c).discoverCandidates(c.req.query(), today(c))));
finance.post("/subscriptions/candidates/import", run(async (c) => subscriptionService(c).importCandidates(await readBody(c), today(c)), 201));
finance.get("/subscriptions/:id", run((c) => subscriptionService(c).getSubscriptionDetail(c.req.param("id"), today(c))));
finance.patch("/subscriptions/:id", run(async (c) => subscriptionService(c).updateSubscription(c.req.param("id"), await readBody(c), today(c))));
finance.delete("/subscriptions/:id", run((c) => subscriptionService(c).deleteSubscription(c.req.param("id"))));
finance.post("/subscriptions/:id/renew", run(async (c) => {
    const raw = await c.req.text();
    let body: unknown = {};
    if (raw.trim()) {
        try { body = JSON.parse(raw); } catch {
            throw new FinanceError(400, "BAD_REQUEST", "JSON object body is required");
        }
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new FinanceError(400, "BAD_REQUEST", "JSON object body is required");
    }
    return subscriptionService(c).renewSubscription(c.req.param("id"), body as Record<string, unknown>, today(c));
}));
finance.get("/subscriptions/:id/payments", run((c) => subscriptionService(c).listPayments(c.req.param("id"))));
finance.get("/subscriptions/:id/matches", run((c) => subscriptionService(c).listMatches(c.req.param("id"))));

// ----- Assets -----
finance.get("/assets", run((c) => service(c).listAssets(c.req.query(), today(c))));
finance.post("/assets", run(async (c) => {
    const result = service(c).createAsset(await readBody(c));
    return c.json(result.item, result.created ? 201 : 200);
}));
finance.get("/assets/:id", run((c) => service(c).getAssetDetail(c.req.param("id"), today(c))));
finance.patch("/assets/:id", run(async (c) => service(c).updateAsset(c.req.param("id"), await readBody(c))));
finance.delete("/assets/:id", run((c) => service(c).deleteAsset(c.req.param("id"))));
finance.post("/assets/:id/sell", run(async (c) => service(c).sellAsset(c.req.param("id"), await readBody(c))));

// ----- Bill Imports -----
finance.post("/import/preview", run(async (c) => importService(c).previewImport(await readImportInput(c))));
finance.post("/import/commit", run(async (c) => importService(c).commitImport(await readImportInput(c)), 201));
finance.get("/imports", run((c) => importService(c).listBatches()));
finance.get("/imports/statements", run((c) => importService(c).listStatementSummaries(c.req.query("accountId"))));
finance.get("/imports/:id/raw", run((c) => {
    const raw = importService(c).getBatchRawFile(c.req.param("id"));
    const encodedName = encodeURIComponent(raw.filename);
    return new Response(new Uint8Array(raw.buffer), {
        status: 200,
        headers: {
            "Content-Type": raw.contentType,
            "Content-Disposition": `attachment; filename="bill-raw"; filename*=UTF-8''${encodedName}`,
            "Cache-Control": "no-store",
        },
    });
}));
finance.post("/imports/:id/revert", run((c) => importService(c).revertBatch(c.req.param("id"))));

// ----- Export -----
finance.get("/export/csv", run((c) => {
    const kind = c.req.query("type") ?? "transactions";
    const query = c.req.query();
    // type 已被导出种类占用，流水类型筛选走 txType。
    const filters = { ...query, type: query.txType };
    const lang = c.req.query("lang") === "en" ? "en" : "zh-CN";
    const csv = service(c).exportCsv(kind, filters, lang, today(c));
    const filename = `nowen-finance-${kind}-${localDateKey()}.csv`;
    return c.body(csv, 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
    });
}));

export default finance;
