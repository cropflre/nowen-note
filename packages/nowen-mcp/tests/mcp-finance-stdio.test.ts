import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const text = (result: any) => result.content?.map((item: any) => item.text || "").join("\n") || "";

test("finance tools are read-only, month-scoped and paginated", async () => {
  const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/scoped-entry.js");
  const requests: Array<{ method: string; path: string; query: Record<string, string> }> = [];
  const transactions = Array.from({ length: 120 }, (_, index) => ({ id: `t-${index}`, amountCents: 100 + index }));
  const backend = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    requests.push({ method: req.method || "", path: url.pathname, query: Object.fromEntries(url.searchParams) });
    res.setHeader("Content-Type", "application/json");
    const reply = (status: number, value: unknown) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    if (req.headers.authorization !== "Bearer nkn_test_finance") return reply(401, { error: "bad PAT" });
    if (url.pathname === "/api/finance/overview") return reply(200, { month: url.searchParams.get("month"), netWorthCents: 1 });
    if (url.pathname === "/api/finance/accounts") return reply(200, [{ id: "a-1", balanceCents: 500 }]);
    if (url.pathname === "/api/finance/transactions") return reply(200, transactions);
    if (url.pathname === "/api/finance/assets") return reply(200, [{ id: "i-1" }, { id: "i-2" }, { id: "i-3" }]);
    if (url.pathname === "/api/finance/assets/i-1") return reply(200, { id: "i-1", transactions: [] });
    if (url.pathname === "/api/finance/assets/denied") {
      return reply(403, { error: "当前 API Token 缺少 scope: finance:read", code: "API_TOKEN_SCOPE_REQUIRED" });
    }
    return reply(404, { error: "unsupported" });
  });
  backend.listen(0, "127.0.0.1");
  await once(backend, "listening");
  const addr = backend.address();
  assert.ok(addr && typeof addr !== "string");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: {
      ...process.env,
      NOWEN_URL: `http://127.0.0.1:${addr.port}`,
      NOWEN_API_TOKEN: "nkn_test_finance",
      MCP_ACCESS_MODE: "read-only",
    } as Record<string, string>,
  });
  const client = new Client({ name: "finance-stdio-integration", version: "1.0" }, { capabilities: {} });
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    for (const name of ["nowen_finance_overview", "nowen_list_finance_accounts", "nowen_list_finance_transactions",
      "nowen_list_finance_assets", "nowen_get_finance_asset"]) {
      assert.ok(tools.tools.some((item) => item.name === name), name);
    }

    const overview = await call("nowen_finance_overview", { month: "2026-11", includeAssets: false });
    assert.ok(!overview.isError, text(overview));
    assert.deepEqual(requests.at(-1)?.query, { month: "2026-11", includeAssets: "false" });

    const accounts = await call("nowen_list_finance_accounts");
    assert.ok(!accounts.isError, text(accounts));
    assert.equal(JSON.parse(text(accounts))[0].id, "a-1");

    const before = requests.length;
    const noMonth = await call("nowen_list_finance_transactions", {});
    assert.equal(noMonth.isError, true);
    const badMonth = await call("nowen_list_finance_transactions", { month: "2026-13" });
    assert.equal(badMonth.isError, true);
    const hugePage = await call("nowen_list_finance_transactions", { month: "2026-11", limit: 1000 });
    assert.equal(hugePage.isError, true);
    assert.equal(requests.length, before, "invalid arguments must not reach the backend");

    const first = JSON.parse(text(await call("nowen_list_finance_transactions", { month: "2026-11", type: "expense" })));
    assert.deepEqual(requests.at(-1)?.query, { month: "2026-11", type: "expense" });
    assert.equal(first.total, 120);
    assert.equal(first.items.length, 50);
    assert.equal(first.hasMore, true);
    const last = JSON.parse(text(await call("nowen_list_finance_transactions", { month: "2026-11", limit: 50, offset: 100 })));
    assert.equal(last.items.length, 20);
    assert.equal(last.items[0].id, "t-100");
    assert.equal(last.hasMore, false);

    const assets = JSON.parse(text(await call("nowen_list_finance_assets", { status: "active", limit: 2 })));
    assert.deepEqual(requests.at(-1)?.query, { status: "active" });
    assert.deepEqual(assets.items.map((item: any) => item.id), ["i-1", "i-2"]);
    assert.equal(assets.hasMore, true);

    const asset = await call("nowen_get_finance_asset", { assetId: "i-1" });
    assert.ok(!asset.isError, text(asset));
    const denied = await call("nowen_get_finance_asset", { assetId: "denied" });
    assert.equal(denied.isError, true);
    assert.match(text(denied), /finance:read/);

    assert.ok(requests.every((request) => request.method === "GET"), "finance tools must never write");
  } finally {
    await client.close();
    await new Promise<void>((resolve) => backend.close(() => resolve()));
  }
});
