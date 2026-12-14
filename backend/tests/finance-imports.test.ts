import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import JSZip from "jszip";
import { getDb } from "../src/db/schema";
import financeRoutes from "../src/routes/finance";
import { parseBillBuffer } from "../src/lib/financeBillImporter";

getDb();

const app = new Hono();
app.route("/finance", financeRoutes);

const ALICE = "finance-import-alice";
const BOB = "finance-import-bob";

async function req(
  userId: string | null,
  method: string,
  path: string,
  body?: unknown,
) {
  const headers: Record<string, string> = {};
  if (userId) headers["X-User-Id"] = userId;
  let requestBody: BodyInit | undefined;
  if (body instanceof FormData) {
    requestBody = body;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    requestBody = JSON.stringify(body);
  }
  const res = await app.request(path, { method, headers, body: requestBody });
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return { status: res.status, json: await res.json(), raw: Buffer.alloc(0), headers: res.headers };
  }
  const raw = Buffer.from(await res.arrayBuffer());
  return { status: res.status, json: null, raw, headers: res.headers };
}

const alice = (method: string, path: string, body?: unknown) => req(ALICE, method, path, body);
const bob = (method: string, path: string, body?: unknown) => req(BOB, method, path, body);

function seedUser(id: string) {
  getDb()
    .prepare("INSERT OR IGNORE INTO users (id, username, passwordHash, role) VALUES (?, ?, 'hash', 'user')")
    .run(id, id);
}

async function buildXlsxBuffer(rows: Array<Array<string | number>>): Promise<Buffer> {
  const strings: string[] = [];
  const strIndex = new Map<string, number>();
  const intern = (s: string) => {
    const existing = strIndex.get(s);
    if (existing !== undefined) return existing;
    const idx = strings.length;
    strings.push(s);
    strIndex.set(s, idx);
    return idx;
  };

  const colName = (idx: number) => {
    let n = idx + 1;
    let out = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  };

  const escapeXml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const rowXml = rows.map((row, rIdx) => {
    const cells = row.map((val, cIdx) => {
      const ref = `${colName(cIdx)}${rIdx + 1}`;
      if (typeof val === "number") {
        return `<c r="${ref}"><v>${val}</v></c>`;
      }
      return `<c r="${ref}" t="s"><v>${intern(val)}</v></c>`;
    }).join("");
    return `<row r="${rIdx + 1}">${cells}</row>`;
  }).join("");

  const sstXml = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join("")}</sst>`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`;

  const zip = new JSZip();
  zip.file("xl/sharedStrings.xml", sstXml);
  zip.file("xl/worksheets/sheet1.xml", sheetXml);
  return zip.generateAsync({ type: "nodebuffer" });
}

/** 构造真实 GBK 字节流（包含中文表头与商户），用于测试 GBK 自动解码。 */
function encodeSampleAlipayGbk(): Buffer {
  // GBK 编码表常用字段：直接用精确 GBK 字节构造表头和前导行，确保不是合法 UTF-8
  // "支付宝": D6 A7 B8 B6 B1 A6
  // "账号": D5 CB BA C5
  // "交易时间": BD BB D2 D7 CA B1 BC E4
  // "交易对方": BD BB D2 D7 B6 D4 B7 BD
  // "商品说明": C9 CC C6 B7 CB B5 C3 F7
  // "收/支": CA D5 2F D6 A7
  // "金额": BD F0 B6 EE
  // "交易订单号": BD BB D2 D7 B6 A9 B5 A5 BA C5
  // "支出": D6 A7 B3 F6
  // "收入": CA D5 C8 EB
  // "不计收支": B2 BB BC C6 CA D5 D6 A7
  // "星巴克": D0 C7 B0 CD BF CB
  const hex = (...chunks: Array<string | Buffer>) =>
    Buffer.concat(chunks.map((c) => (typeof c === "string" ? Buffer.from(c, "ascii") : c)));
  const g = (h: string) => Buffer.from(h.replace(/\s+/g, ""), "hex");

  const alipay = g("D6A7 B8B6 B1A6");
  const account = g("D5CB BAC5");
  const txTime = g("BDBB D2D7 CAB1 BCE4");
  const payee = g("BDBB D2D7 B6D4 B7BD");
  const item = g("C9CC C6B7 CBB5 C3F7");
  const dir = hex(g("CAD5"), "/", g("D6A7"));
  const amount = g("BDF0 B6EE");
  const orderNo = g("BDBB D2D7 B6A9 B5A5 BAC5");
  const expense = g("D6A7 B3F6");
  const income = g("CAD5 C8EB");
  const neutral = g("B2BB BCC6 CAD5 D6A7");
  const starbucks = g("D0C7 B0CD BFCB");

  return hex(
    "--------------------------------------------\r\n",
    alipay, " CSV\r\n",
    account, ":[138****1234]\r\n",
    "--------------------------------------------\r\n",
    txTime, ",", payee, ",", item, ",", dir, ",", amount, ",", orderNo, "\r\n",
    "2026-03-01 09:15:00,", starbucks, ",Latte,", expense, ",35.50,202603010001\r\n",
    "2026-03-02 10:00:00,Yuebao,Transfer,", neutral, ",500.00,202603020002\r\n",
    "2026-03-03 18:00:00,Bonus,Refund,", income, ",12.00,202603030003\r\n",
    "--------------------------------------------\r\n",
  );
}

beforeEach(() => {
  const db = getDb();
  for (const table of [
    "finance_import_account_bindings",
    "finance_import_batches",
    "finance_subscription_payments",
    "finance_subscriptions",
    "finance_transactions",
    "finance_asset_items",
    "finance_accounts",
    "finance_categories",
  ]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  seedUser(ALICE);
  seedUser(BOB);
});

test("decodes GBK Alipay CSV, detects accountRef, auto-binds account, and dedupes re-import", async () => {
  const gbkBuf = encodeSampleAlipayGbk();

  // 1) Preview
  const previewRes = await alice("POST", "/finance/import/preview", {
    filename: "alipay_record_202603.csv",
    contentBase64: gbkBuf.toString("base64"),
  });
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.json.source, "alipay");
  assert.equal(previewRes.json.encoding, "gbk");
  assert.equal(previewRes.json.accountRef, "138****1234");
  assert.equal(previewRes.json.summary.totalRows, 3);
  assert.equal(previewRes.json.summary.importCount, 2);
  assert.equal(previewRes.json.summary.neutralCount, 1);
  assert.equal(previewRes.json.summary.expenseCents, 3550);
  assert.equal(previewRes.json.summary.incomeCents, 1200);
  assert.equal(previewRes.json.rows[0].payee, "星巴克");

  // 2) Commit with autoCreateAccount
  const commitRes = await alice("POST", "/finance/import/commit", {
    filename: "alipay_record_202603.csv",
    contentBase64: gbkBuf.toString("base64"),
    autoCreateAccount: true,
  });
  assert.equal(commitRes.status, 201);
  assert.equal(commitRes.json.account.created, true);
  assert.equal(commitRes.json.account.name, "支付宝 (138****1234)");
  assert.equal(commitRes.json.batch.importedCount, 2);
  assert.equal(commitRes.json.batch.skippedNeutralCount, 1);

  const accountId = commitRes.json.account.id as string;
  const batchId = commitRes.json.batch.id as string;

  // Verify account balance = +1200 - 3550 = -2350
  const accounts = await alice("GET", "/finance/accounts");
  const createdAcc = accounts.json.find((a: { id: string }) => a.id === accountId);
  assert.equal(createdAcc.balanceCents, -2350);

  // 3) Re-preview same file: suggests bound account & flags both rows as externalId duplicate
  const previewAgain = await alice("POST", "/finance/import/preview", {
    filename: "alipay_record_202603.csv",
    contentBase64: gbkBuf.toString("base64"),
  });
  assert.equal(previewAgain.status, 200);
  assert.equal(previewAgain.json.suggestedAccountId, accountId);
  assert.equal(previewAgain.json.duplicateFileBatchId, batchId);
  assert.equal(previewAgain.json.summary.importCount, 0);
  assert.equal(previewAgain.json.summary.duplicateCount, 2);
  assert.equal(previewAgain.json.rows[0].duplicateLayer, "externalId");

  // 4) Download raw file matches exact original GBK bytes
  const rawRes = await alice("GET", `/finance/imports/${batchId}/raw`);
  assert.equal(rawRes.status, 200);
  assert.equal(Buffer.compare(rawRes.raw, gbkBuf), 0);

  // 5) Revert batch rolls back transactions & balance and allows clean re-import
  const revertRes = await alice("POST", `/finance/imports/${batchId}/revert`);
  assert.equal(revertRes.status, 200);
  assert.equal(revertRes.json.revertedTransactionCount, 2);
  assert.equal(revertRes.json.batch.status, "reverted");

  const revertAgain = await alice("POST", `/finance/imports/${batchId}/revert`);
  assert.equal(revertAgain.status, 409);
  assert.equal(revertAgain.json.code, "ALREADY_REVERTED");

  const accountsAfterRevert = await alice("GET", "/finance/accounts");
  const accAfterRevert = accountsAfterRevert.json.find((a: { id: string }) => a.id === accountId);
  assert.equal(accAfterRevert.balanceCents, 0);

  // Partial unique index released -> re-commit succeeds!
  const reCommit = await alice("POST", "/finance/import/commit", {
    filename: "alipay_record_202603.csv",
    contentBase64: gbkBuf.toString("base64"),
  });
  assert.equal(reCommit.status, 201);
  assert.equal(reCommit.json.account.id, accountId);
  assert.equal(reCommit.json.batch.importedCount, 2);
});

test("parses WeChat XLSX with Excel serial date and skips '/' neutral & refunded rows", async () => {
  // 46095.5 -> 2026-03-14 12:00:00
  const xlsx = await buildXlsxBuffer([
    ["微信支付账单明细"],
    ["微信昵称：[张三]"],
    ["----------------------"],
    ["交易时间", "交易类型", "交易对方", "商品", "收/支", "金额(元)", "支付方式", "当前状态", "交易单号"],
    [46095.5, "商户消费", "瑞幸咖啡", "生椰拿铁", "支出", "¥19.90", "零钱", "支付成功", "4200001001"],
    ["2026-03-15 08:00:00", "零钱提现", "招商银行", "/", "/", "¥1000.00", "零钱", "已到账", "4200001002"],
    ["2026-03-16 09:00:00", "商户消费", "某网店", "键盘", "支出", "¥299.00", "零钱", "已全额退款", "4200001003"],
    ["共3笔记录"],
  ]);

  const parsed = await parseBillBuffer(xlsx, { filename: "微信支付账单(202603).xlsx" });
  assert.equal(parsed.source, "wechat");
  assert.equal(parsed.encoding, "xlsx");
  assert.equal(parsed.accountRef, "张三");
  assert.equal(parsed.rows.length, 3);

  assert.equal(parsed.rows[0].status, "import");
  assert.equal(parsed.rows[0].occurredOn, "2026-03-14");
  assert.equal(parsed.rows[0].paidAt, "2026-03-14 12:00:00");
  assert.equal(parsed.rows[0].amountCents, 1990);
  assert.equal(parsed.rows[0].payee, "瑞幸咖啡");

  assert.equal(parsed.rows[1].status, "neutral");
  assert.equal(parsed.rows[2].status, "neutral");

  // Also verify multipart upload works via FormData
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(xlsx)]), "wechat.xlsx");
  form.append("autoCreateAccount", "true");
  const commit = await alice("POST", "/finance/import/commit", form);
  assert.equal(commit.status, 201);
  assert.equal(commit.json.batch.importedCount, 1);
  assert.equal(commit.json.batch.skippedNeutralCount, 2);
});

test("parses JD partial/full refunds and disambiguates duplicate orderNo within one batch", async () => {
  const jdCsv = [
    "京东交易流水明细",
    "交易时间,商户名称,交易说明,金额,收/付款方式,交易状态,收/支,交易分类,交易订单号",
    "2026-04-01 12:00:00,京东自营,显示器,100.00(已退款50.00),京东白条,交易成功,支出,数码电器,JD10001",
    "2026-04-01 12:05:00,京东自营,耳机,199.00(已全额退款),京东白条,交易成功,支出,数码电器,JD10002",
    "2026-04-02 10:00:00,京东超市,商品A,20.00,微信支付,交易成功,支出,日用百货,JD10003",
    "2026-04-02 10:00:00,京东超市,商品B,30.00,微信支付,交易成功,支出,日用百货,JD10003",
  ].join("\n");

  const acc = await alice("POST", "/finance/accounts", { name: "JD", type: "ewallet" });
  const res = await alice("POST", "/finance/import/commit", {
    filename: "jd_202604.csv",
    content: jdCsv,
    accountId: acc.json.id,
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.batch.importedCount, 3);
  assert.equal(res.json.batch.skippedNeutralCount, 1);

  const txList = await alice("GET", `/finance/transactions?importBatchId=${res.json.batch.id}`);
  assert.equal(txList.status, 200);
  const monitor = txList.json.find((t: { note: string }) => t.note.includes("显示器"));
  assert.equal(monitor.amountCents, 5000);
  assert.equal(monitor.amountGrossCents, 10000);
  assert.equal(monitor.refundCents, 5000);

  const order3Rows = txList.json.filter((t: { externalId: string }) => t.externalId?.includes("JD10003"));
  assert.equal(order3Rows.length, 2);
  const extIds = order3Rows.map((t: { externalId: string }) => t.externalId).sort();
  assert.deepEqual(extIds, ["jd:-:JD10003", "jd:-:JD10003#2"]);
});

test("Pitfall A & Pitfall B: cross-account orderNo isolation and same-second no-orderNo rows both succeed", async () => {
  const accA = await alice("POST", "/finance/accounts", { name: "Alipay A", type: "ewallet" });
  const accB = await alice("POST", "/finance/accounts", { name: "Alipay B", type: "ewallet" });

  // Pitfall A: same orderNo exported from Account A and Account B (transfer pair)
  const csvA = [
    "支付宝账户:[138****1111]",
    "交易时间,交易对方,商品说明,收/支,金额,交易订单号",
    "2026-05-01 10:00:00,Bob,转账,支出,100.00,SHARED_ORDER_999",
  ].join("\n");
  const csvB = [
    "支付宝账户:[139****2222]",
    "交易时间,交易对方,商品说明,收/支,金额,交易订单号",
    "2026-05-01 10:00:00,Alice,转账,收入,100.00,SHARED_ORDER_999",
  ].join("\n");

  const rA = await alice("POST", "/finance/import/commit", {
    filename: "a.csv",
    content: csvA,
    accountId: accA.json.id,
  });
  const rB = await alice("POST", "/finance/import/commit", {
    filename: "b.csv",
    content: csvB,
    accountId: accB.json.id,
  });
  assert.equal(rA.status, 201);
  assert.equal(rA.json.batch.importedCount, 1);
  assert.equal(rB.status, 201);
  assert.equal(rB.json.batch.importedCount, 1);

  // Pitfall B: bank statement with no orderNo and two identical-second identical-amount rows
  const bankAcc = await alice("POST", "/finance/accounts", { name: "Bank", type: "bank" });
  const bankCsv = [
    "记账日期,交易摘要,对方户名,交易金额",
    "2026-05-02 08:30:00,地铁扣款,北京地铁,-5.00",
    "2026-05-02 08:30:00,地铁扣款,北京地铁,-5.00",
  ].join("\n");

  const rBank = await alice("POST", "/finance/import/commit", {
    filename: "bank.csv",
    content: bankCsv,
    accountId: bankAcc.json.id,
  });
  assert.equal(rBank.status, 201);
  assert.equal(rBank.json.batch.importedCount, 2);

  // Re-importing the same bank CSV skips them via timeAmountHash/importHash
  const rBankDup = await alice("POST", "/finance/import/preview", {
    filename: "bank.csv",
    content: bankCsv,
    accountId: bankAcc.json.id,
  });
  assert.equal(rBankDup.status, 200);
  assert.equal(rBankDup.json.summary.importCount, 0);
  assert.equal(rBankDup.json.summary.duplicateCount, 2);
});

test("provenance fields work in manual transactions, keyword search, subscription strong match, and sold asset migration", async () => {
  const wallet = await alice("POST", "/finance/accounts", { name: "Wallet", type: "ewallet" });

  // Manual transaction with externalId/payee/source
  const tx1 = await alice("POST", "/finance/transactions", {
    type: "expense",
    amountCents: 6800,
    accountId: wallet.json.id,
    occurredOn: "2026-06-01",
    note: "月度扣款",
    payee: "Apple Services",
    source: "alipay",
    externalId: "alipay:manual:001",
  });
  assert.equal(tx1.status, 201);
  assert.equal(tx1.json.transaction.payee, "Apple Services");
  assert.equal(tx1.json.transaction.source, "alipay");
  assert.equal(tx1.json.transaction.externalId, "alipay:manual:001");

  // Duplicate externalId rejected with 409
  const txDup = await alice("POST", "/finance/transactions", {
    type: "expense",
    amountCents: 6800,
    accountId: wallet.json.id,
    occurredOn: "2026-06-01",
    externalId: "alipay:manual:001",
  });
  assert.equal(txDup.status, 409);
  assert.equal(txDup.json.code, "EXTERNAL_ID_CONFLICT");

  // Keyword search matches payee
  const search = await alice("GET", "/finance/transactions?keyword=Apple");
  assert.equal(search.status, 200);
  assert.equal(search.json.length, 1);
  assert.equal(search.json[0].id, tx1.json.transaction.id);

  // Subscription strong match via payee even when note does not contain keyword
  const sub = await alice("POST", "/finance/subscriptions", {
    name: "iCloud+",
    amountCents: 6800,
    cycle: "monthly",
    matchKeywords: "Apple Services",
  });
  assert.equal(sub.status, 201);
  assert.equal(sub.json.stats.count, 1);
  assert.equal(sub.json.stats.totalCents, 6800);
  assert.equal(sub.json.matches[0].strength, "strong");

  // Historical sold asset migration via POST & PATCH without synthetic sale transaction
  const createdSold = await alice("POST", "/finance/assets", {
    name: "Old Phone",
    purchasePriceCents: 400_000,
    purchasedOn: "2024-01-01",
    status: "sold",
    soldPriceCents: 180_000,
    endedOn: "2025-12-01",
  });
  assert.equal(createdSold.status, 201);
  assert.equal(createdSold.json.status, "sold");
  assert.equal(createdSold.json.soldPriceCents, 180_000);
  assert.equal(createdSold.json.endedOn, "2025-12-01");
  assert.equal(createdSold.json.saleTransactionId, null);

  const activeAsset = await alice("POST", "/finance/assets", {
    name: "Old Tablet",
    purchasePriceCents: 300_000,
    purchasedOn: "2024-06-01",
  });
  const patchedSold = await alice("PATCH", `/finance/assets/${activeAsset.json.id}`, {
    status: "sold",
    soldPriceCents: 120_000,
    endedOn: "2026-01-15",
  });
  assert.equal(patchedSold.status, 200);
  assert.equal(patchedSold.json.status, "sold");
  assert.equal(patchedSold.json.soldPriceCents, 120_000);
  assert.equal(patchedSold.json.endedOn, "2026-01-15");
});

test("enforces authentication (401) and cross-user isolation (404) on import endpoints", async () => {
  const unauthPreview = await req(null, "POST", "/finance/import/preview", { filename: "a.csv", content: "x" });
  assert.equal(unauthPreview.status, 401);
  const unauthList = await req(null, "GET", "/finance/imports");
  assert.equal(unauthList.status, 401);

  const aliceAcc = await alice("POST", "/finance/accounts", { name: "Alice Acc", type: "ewallet" });
  const csv = [
    "交易时间,交易对方,商品说明,收/支,金额,交易订单号",
    "2026-06-10 12:00:00,商家,午餐,支出,25.00,ORD_ISO_1",
  ].join("\n");

  const committed = await alice("POST", "/finance/import/commit", {
    filename: "iso.csv",
    content: csv,
    accountId: aliceAcc.json.id,
  });
  assert.equal(committed.status, 201);
  const batchId = committed.json.batch.id as string;

  // Bob cannot see Alice's batches, download raw, revert, or import into Alice's account
  assert.equal((await bob("GET", "/finance/imports")).json.length, 0);
  assert.equal((await bob("GET", `/finance/imports/${batchId}/raw`)).status, 404);
  assert.equal((await bob("POST", `/finance/imports/${batchId}/revert`)).status, 404);
  const bobStealAcc = await bob("POST", "/finance/import/commit", {
    filename: "iso.csv",
    content: csv,
    accountId: aliceAcc.json.id,
  });
  assert.equal(bobStealAcc.status, 404);
});

test("Issue #962: POST/PATCH transactions persist full provenance fields and reject read-only or unknown fields explicitly", async () => {
  const wallet = await alice("POST", "/finance/accounts", { name: "CMB", type: "bank" });
  const accountId = wallet.json.id as string;

  // POST persists externalId, payee, source, importHash, timeAmountHash, amountGrossCents, refundCents
  const created = await alice("POST", "/finance/transactions", {
    type: "expense",
    amountCents: 1850,
    accountId,
    occurredOn: "2026-12-07",
    note: "probe",
    payee: "某商户",
    source: "cmb-daily",
    externalId: "probe:xyz",
    importHash: "imphash-001",
    timeAmountHash: "probehash1",
    amountGrossCents: 2000,
    refundCents: 150,
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.transaction.payee, "某商户");
  assert.equal(created.json.transaction.source, "cmb-daily");
  assert.equal(created.json.transaction.externalId, "probe:xyz");
  assert.equal(created.json.transaction.importHash, "imphash-001");
  assert.equal(created.json.transaction.timeAmountHash, "probehash1");
  assert.equal(created.json.transaction.amountGrossCents, 2000);
  assert.equal(created.json.transaction.refundCents, 150);
  assert.equal(created.json.transaction.importBatchId, null);

  // GET returns the exact persisted provenance fields
  const listed = await alice("GET", "/finance/transactions?source=cmb-daily");
  assert.equal(listed.status, 200);
  assert.equal(listed.json.length, 1);
  assert.equal(listed.json[0].payee, "某商户");
  assert.equal(listed.json[0].source, "cmb-daily");
  assert.equal(listed.json[0].externalId, "probe:xyz");
  assert.equal(listed.json[0].importHash, "imphash-001");
  assert.equal(listed.json[0].timeAmountHash, "probehash1");
  assert.equal(listed.json[0].amountGrossCents, 2000);
  assert.equal(listed.json[0].refundCents, 150);

  // PATCH updates provenance fields without clearing omitted ones
  const txId = created.json.transaction.id as string;
  const patched = await alice("PATCH", `/finance/transactions/${txId}`, {
    payee: "更新商户",
    source: "cmb-merged",
    timeAmountHash: "probehash2",
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.payee, "更新商户");
  assert.equal(patched.json.source, "cmb-merged");
  assert.equal(patched.json.externalId, "probe:xyz");
  assert.equal(patched.json.importHash, "imphash-001");
  assert.equal(patched.json.timeAmountHash, "probehash2");
  assert.equal(patched.json.amountGrossCents, 2000);
  assert.equal(patched.json.refundCents, 150);

  // Read-only internal field (importBatchId) and unknown fields are rejected with 400 UNSUPPORTED_FIELD, never silently dropped
  const postBatch = await alice("POST", "/finance/transactions", {
    type: "expense",
    amountCents: 100,
    accountId,
    occurredOn: "2026-12-07",
    importBatchId: "fake-batch-id",
  });
  assert.equal(postBatch.status, 400);
  assert.equal(postBatch.json.code, "UNSUPPORTED_FIELD");
  assert.match(postBatch.json.error, /importBatchId/);

  const postUnknown = await alice("POST", "/finance/transactions", {
    type: "expense",
    amountCents: 100,
    accountId,
    occurredOn: "2026-12-07",
    paye: "typo",
  });
  assert.equal(postUnknown.status, 400);
  assert.equal(postUnknown.json.code, "UNSUPPORTED_FIELD");
  assert.match(postUnknown.json.error, /paye/);

  const patchReadOnly = await alice("PATCH", `/finance/transactions/${txId}`, {
    importBatchId: "fake-batch-id",
  });
  assert.equal(patchReadOnly.status, 400);
  assert.equal(patchReadOnly.json.code, "UNSUPPORTED_FIELD");

  const patchUnknown = await alice("PATCH", `/finance/transactions/${txId}`, {
    unknownField: "nope",
  });
  assert.equal(patchUnknown.status, 400);
  assert.equal(patchUnknown.json.code, "UNSUPPORTED_FIELD");

  // PATCH rejects duplicate externalId with 409
  const second = await alice("POST", "/finance/transactions", {
    type: "expense",
    amountCents: 500,
    accountId,
    occurredOn: "2026-12-07",
    externalId: "probe:second",
  });
  assert.equal(second.status, 201);
  const patchDup = await alice("PATCH", `/finance/transactions/${second.json.transaction.id}`, {
    externalId: "probe:xyz",
  });
  assert.equal(patchDup.status, 409);
  assert.equal(patchDup.json.code, "EXTERNAL_ID_CONFLICT");

  // Cross-user isolation: Bob cannot PATCH Alice's transaction provenance
  const bobPatch = await bob("PATCH", `/finance/transactions/${txId}`, { payee: "hacked" });
  assert.equal(bobPatch.status, 404);
});
