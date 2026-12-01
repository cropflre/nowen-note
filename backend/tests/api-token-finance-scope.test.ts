import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-finance-scope-"));
process.env.DB_PATH = path.join(dir, "finance-scope.db");

let app: Hono;
let closeDb: () => void;
const OWNER = "finance-scope-owner";

type Mode = "restricted" | "unrestricted";
async function call(mode: Mode, scopes: string[], method: string, url: string, body?: unknown) {
    return app.request(url, {
        method,
        headers: {
            "X-Auth-Mode": "api-token",
            "X-Api-Token-Id": "finance-scope-token",
            "X-Api-Resource-Mode": mode,
            "X-Api-Scopes": scopes.join(","),
            "X-User-Id": OWNER,
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

test.before(async () => {
    await import("../src/runtime/knowledge-tree-migration-bootstrap.js");
    const schema = await import("../src/db/schema.js");
    const { initApiTokensTable } = await import("../src/lib/api-tokens.js");
    const { enforceApiTokenAccess } = await import("../src/middleware/api-token-resource-scope.js");
    const { default: finance } = await import("../src/routes/finance.js");
    closeDb = schema.closeDb;
    const db = schema.getDb();
    initApiTokensTable(db);
    db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'x')").run(OWNER, OWNER);
    app = new Hono();
    app.use("/api/*", enforceApiTokenAccess);
    app.route("/api/finance", finance);
});

test.after(() => {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.DB_PATH;
});

const READS = [
    "/api/finance/overview?month=2026-11",
    "/api/finance/accounts",
    "/api/finance/transactions?month=2026-11",
    "/api/finance/assets",
    "/api/finance/export/csv",
];

for (const mode of ["restricted", "unrestricted"] as const) {
    test(`${mode} Token without finance scopes cannot read or write finance data`, async () => {
        for (const url of READS) {
            const res = await call(mode, ["notes:read", "notebooks:read", "notes:write"], "GET", url);
            assert.equal(res.status, 403, url);
            assert.equal(((await res.json()) as any).code, "API_TOKEN_SCOPE_REQUIRED", url);
        }
        const write = await call(mode, ["notes:write"], "POST", "/api/finance/accounts", { name: "Wallet", type: "cash" });
        assert.equal(write.status, 403);
        assert.equal(((await write.json()) as any).code, "API_TOKEN_SCOPE_REQUIRED");
        const remove = await call(mode, ["notes:write"], "DELETE", "/api/finance/accounts/any");
        assert.equal(remove.status, 403);
    });

    test(`${mode} Token with finance:read reads but cannot write`, async () => {
        for (const url of READS) {
            const res = await call(mode, ["finance:read"], "GET", url);
            assert.equal(res.status, 200, `${url}: ${await res.clone().text()}`);
        }
        const write = await call(mode, ["finance:read"], "POST", "/api/finance/accounts", { name: "Wallet", type: "cash" });
        assert.equal(write.status, 403);
        assert.match(((await write.json()) as any).error, /finance:write/);
    });

    test(`${mode} Token with finance:write writes, and finance:write alone does not grant reads`, async () => {
        const created = await call(mode, ["finance:write"], "POST", "/api/finance/accounts", { name: `Wallet ${mode}`, type: "cash" });
        assert.equal(created.status, 201, await created.clone().text());
        const read = await call(mode, ["finance:write"], "GET", "/api/finance/accounts");
        assert.equal(read.status, 403);
        const both = await call(mode, ["finance:read", "finance:write"], "GET", "/api/finance/accounts");
        assert.equal(both.status, 200);
        assert.ok(((await both.json()) as any[]).some((account) => account.name === `Wallet ${mode}`));
    });
}
