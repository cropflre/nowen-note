import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { getDb } from "../src/db/schema";
import financeRoutes from "../src/routes/finance";
import {
  extractPdfLayoutLines,
  parseBankStatementText,
  parsePdfStatementBundle,
  reconcileStatements,
} from "../src/lib/financePdfStatementImporter";

getDb();

const app = new Hono();
app.route("/finance", financeRoutes);

const ALICE = "finance-pdf-alice";
const BOB = "finance-pdf-bob";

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

/**
 * 构建真实可被 unpdf / pdfjs-dist 解析的 Unicode(含中文) PDF 二进制。
 * 使用 Type0 /Identity-H + ToUnicode 恒等映射 CMap，每个文本行落在独立 y 坐标。
 */
function buildUnicodePdfBuffer(lines: string[]): Buffer {
  const toUtf16BeHex = (text: string): string => {
    let hex = "";
    for (let i = 0; i < text.length; i++) {
      hex += text.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
    }
    return `<${hex}>`;
  };

  const distinctCodes = Array.from(
    new Set(
      lines
        .join("")
        .split("")
        .map((ch) => ch.charCodeAt(0)),
    ),
  ).sort((a, b) => a - b);

  const bfCharBlocks: string[] = [];
  for (let i = 0; i < distinctCodes.length; i += 100) {
    const slice = distinctCodes.slice(i, i + 100);
    bfCharBlocks.push(
      `${slice.length} beginbfchar`,
      ...slice.map((code) => {
        const hex = code.toString(16).padStart(4, "0").toUpperCase();
        return `<${hex}> <${hex}>`;
      }),
      "endbfchar",
    );
  }

  const toUnicodeCMap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    ...bfCharBlocks,
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");

  const contentOps: string[] = ["BT", "/F1 10 Tf"];
  let y = 780;
  for (const line of lines) {
    if (line.length > 0) {
      contentOps.push(`1 0 0 1 36 ${y} Tm`);
      contentOps.push(`${toUtf16BeHex(line)} Tj`);
    }
    y -= 14;
  }
  contentOps.push("ET");
  const contentStream = contentOps.join("\n");

  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1200 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /SimSun /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SimSun /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /DW 1000 >>\nendobj\n",
    `6 0 obj\n<< /Length ${Buffer.byteLength(toUnicodeCMap, "utf8")} >>\nstream\n${toUnicodeCMap}\nendstream\nendobj\n`,
    `7 0 obj\n<< /Length ${Buffer.byteLength(contentStream, "utf8")} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
    "8 0 obj\n<< /Type /FontDescriptor /FontName /SimSun /Flags 4 /FontBBox [0 -140 1000 860] /ItalicAngle 0 /Ascent 860 /Descent -140 /CapHeight 700 /StemV 80 >>\nendobj\n",
  ];

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "ascii")];
  const offsets: number[] = [0];
  let cursor = chunks[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(obj, "ascii");
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefOffset = cursor;
  const xrefLines = [`xref`, `0 ${objects.length + 1}`, "0000000000 65535 f "];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, "0")} 00000 n `);
  }
  xrefLines.push(
    "trailer",
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  chunks.push(Buffer.from(xrefLines.join("\n"), "ascii"));

  return Buffer.concat(chunks);
}

/** 计算标准 ZIP CRC-32 */
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 构建真实无压缩（STORE）ZIP 文件，支持传入原始 GBK 编码的文件名字节（Bit 11 UTF-8 标志置 0）。
 */
function buildRawZipBuffer(entries: Array<{ nameBytes: Buffer; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const crc = crc32(entry.data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // general purpose bit flag (UTF-8 bit 11 = 0 -> GBK/legacy)
    localHeader.writeUInt16LE(0, 8); // compression method = 0 (STORE)
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(entry.data.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(entry.nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, entry.nameBytes, entry.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags (non-UTF-8)
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(entry.data.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(entry.nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, entry.nameBytes);
    offset += localHeader.length + entry.nameBytes.length + entry.data.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function makeForm(fileName: string, content: Buffer, fields: Record<string, string> = {}): FormData {
  const form = new FormData();
  const mime = fileName.endsWith(".zip")
    ? "application/zip"
    : fileName.endsWith(".pdf")
      ? "application/pdf"
      : "application/octet-stream";
  const bytes = new Uint8Array(content);
  form.append("file", new Blob([bytes], { type: mime }), fileName);
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, v);
  }
  return form;
}

/**
 * 2025年12月招行个人消费卡对账单（覆盖四类交易 + 全部三个静默丢行陷阱）：
 * - 上期账单金额: 1,000.00
 * - 还款: -1,000.00 (无交易日)
 * - 退款区在消费区之前（验证两遍处理）:
 *   - 12/15 淘宝退货 -88.50 (同日同金额匹配下方消费)
 *   - 12/20 航司历史退款 -120.00 (未匹配到原消费 -> 记 adjustment，不计收入)
 * - 消费区（含外币 (US)/(HK) 后缀，不硬编码 (CN)）:
 *   - 12/15 淘宝服饰 88.50 (CN) -> 被上方同日退款冲减
 *   - 12/16 OPENAI *CHATGPT 145.00 (US) -> 正常消费
 *   - 12/18 APPLE STORE HK 255.00 (HK) -> 正常消费
 * - 分期区（本金 + 利息拆成两条 expense）:
 *   - 12/19 账单分期本金 300.00 (CN)
 *   - 12/19 账单分期手续费 15.00 (CN)
 * - 费用区（5列无卡号末四位）:
 *   - 12/25 违约金 116.37
 *
 * 账单恒等式验算（单位分）：
 *   Balance B/F = 100000
 *   Payment     = 100000
 *   Charges     = 8850 + 14500 + 25500 + 30000 + 1500 + 11637 = 91987
 *   Refunds     = 8850 + 12000 = 20850
 *   New Balance = 100000 - 100000 + 91987 - 20850 = 71137 (¥711.37)
 */
const CMB_2025_12_LINES = [
  "招商银行信用卡对账单",
  "个人消费卡账户",
  "账单日 2025年12月25日",
  "本期应还金额 ¥711.37",
  "上期账单金额 1,000.00 - 上期还款金额 1,000.00 + 本期账单金额 919.87 - 本期调整金额 208.50 = 本期应还金额 711.37",
  "交易日 记账日 交易摘要 人民币金额 卡号末四位 交易地金额",
  "还款",
  "12/05 掌上生活还款 -1,000.00 **** -1,000.00(CN)",
  "退款",
  "12/15 12/15 淘宝服饰 -88.50 8899 -88.50(CN)",
  "12/20 12/21 东方航空历史退票 -120.00 8899 -120.00(CN)",
  "消费",
  "12/15 12/15 淘宝服饰 88.50 8899 88.50(CN)",
  "12/16 12/17 OPENAI *CHATGPT 145.00 8899 20.00(US)",
  "12/18 12/19 APPLE STORE HK 255.00 8899 275.00(HK)",
  "分期",
  "12/19 12/19 账单分期第3期本金 300.00 8899 300.00(CN)",
  "12/19 12/19 账单分期第3期利息 15.00 8899 15.00(CN)",
  "费用",
  "12/25 12/25 违约金 116.37 0.00",
];

/**
 * 2026年01月招行个人消费卡对账单（验证跨年日期推断 + 跨月递推校验 + 跨期退款冲减）：
 * - 上期账单金额: 711.37 (无缝承接 2025-12 的 New Balance)
 * - 还款: 01/08 掌上生活自动还款 -711.37
 * - 消费: 12/28（跨年！在 2026-01 账单中应推断为 2025-12-28）星巴克咖啡 42.00
 * - 退款: 01/10 OPENAI *CHATGPT -145.00（跨期冲减 2025-12-16 的 145.00 消费！）
 * - 消费: 01/15 京东商城电子产品 500.00
 *
 * 账单恒等式验算（单位分）：
 *   Balance B/F = 71137
 *   Payment     = 71137
 *   Charges     = 4200 + 50000 = 54200
 *   Refunds     = 14500
 *   New Balance = 71137 - 71137 + 54200 - 14500 = 39700 (¥397.00)
 */
const CMB_2026_01_LINES = [
  "招商银行信用卡对账单",
  "个人消费卡账户",
  "账单日 2026年01月25日",
  "本期应还金额 ¥397.00",
  "上期账单金额 711.37 - 上期还款金额 711.37 + 本期账单金额 542.00 - 本期调整金额 145.00 = 本期应还金额 397.00",
  "交易日 记账日 交易摘要 人民币金额 卡号末四位 交易地金额",
  "还款",
  "01/08 掌上生活自动还款 -711.37 **** -711.37(CN)",
  "退款",
  "01/10 01/11 OPENAI *CHATGPT -145.00 8899 -20.00(US)",
  "消费",
  "12/28 12/29 星巴克咖啡 42.00 8899 42.00(CN)",
  "01/15 01/16 京东商城电子产品 500.00 8899 500.00(CN)",
];

/**
 * 分期卡账户（卡号末四位 5566），用于验证双卡独立 accountRef 与混卡 ZIP 拒绝。
 */
const CMB_INSTALLMENT_CARD_LINES = [
  "招商银行信用卡对账单",
  "分期卡账户",
  "账单日 2025年12月25日",
  "上期账单金额 0.00 - 上期还款金额 0.00 + 本期账单金额 620.00 - 本期调整金额 0.00 = 本期应还金额 620.00",
  "交易日 记账日 交易摘要 人民币金额 卡号末四位 交易地金额",
  "分期",
  "12/10 12/10 e招贷分期本金 600.00 5566 600.00(CN)",
  "12/10 12/10 e招贷分期利息 20.00 5566 20.00(CN)",
];

beforeEach(() => {
  const db = getDb();
  for (const userId of [ALICE, BOB]) {
    seedUser(userId);
    db.prepare("DELETE FROM finance_import_refund_matches WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM finance_import_statement_summaries WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM finance_transactions WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM finance_import_batches WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM finance_import_account_bindings WHERE userId = ?").run(userId);
    db.prepare("DELETE FROM finance_accounts WHERE userId = ?").run(userId);
  }
});

test("extractPdfLayoutLines + parseBankStatementText 解析真实中文 PDF：覆盖外币后缀、5列费用行、无交易日还款、跨年日期", async () => {
  const pdf12 = buildUnicodePdfBuffer(CMB_2025_12_LINES);
  const lines12 = await extractPdfLayoutLines(pdf12);
  assert.ok(lines12.some((l) => l.includes("招商银行信用卡对账单")), "应正确提取中文标题");

  const stmt12 = parseBankStatementText(lines12.join("\n"), { filename: "2025-12.pdf" });
  assert.equal(stmt12.source, "cmb");
  assert.equal(stmt12.summary.cardAccountType, "个人消费卡账户");
  assert.equal(stmt12.summary.stmtMonth, "2025-12");
  assert.equal(stmt12.accountRef, "个人消费卡账户:8899");
  assert.equal(stmt12.summary.balanceBfCents, 100000);
  assert.equal(stmt12.summary.newBalanceCents, 71137);
  assert.equal(stmt12.rows.length, 9, "9条明细（1还款+2退款+3消费+2分期+1无卡号费用）不得静默丢行");

  // 验证外币 (US)/(HK) 与 5 列无卡号费用行均被完整保留
  assert.ok(stmt12.rows.some((r) => r.payee.includes("OPENAI") && r.amountCents === 14500 && r.kind === "expense"));
  assert.ok(stmt12.rows.some((r) => r.payee.includes("APPLE STORE HK") && r.amountCents === 25500));
  assert.ok(stmt12.rows.some((r) => r.payee.includes("违约金") && r.amountCents === 11637 && r.kind === "fee"));
  assert.ok(stmt12.rows.some((r) => r.payee.includes("掌上生活还款") && r.kind === "repayment" && r.occurredOn === "2025-12-05"));
  assert.ok(stmt12.rows.some((r) => r.payee.includes("账单分期第3期本金") && r.kind === "installment"));
  assert.ok(stmt12.rows.some((r) => r.payee.includes("账单分期第3期利息") && r.kind === "installment"));

  // 验证跨年日期推断：2026-01 账单中的 12/28 -> 2025-12-28
  const pdf01 = buildUnicodePdfBuffer(CMB_2026_01_LINES);
  const stmt01 = parseBankStatementText((await extractPdfLayoutLines(pdf01)).join("\n"), { filename: "2026-01.pdf" });
  const starbucks = stmt01.rows.find((r) => r.payee.includes("星巴克"));
  assert.ok(starbucks, "应解析出跨年消费行");
  assert.equal(starbucks.occurredOn, "2025-12-28");
});

test("GBK 文件名 ZIP 打包多月对账单：端到端导入、四类口径、期初结余初始化、账户余额精确到分且还款不计收入", async () => {
  const pdf12 = buildUnicodePdfBuffer(CMB_2025_12_LINES);
  const pdf01 = buildUnicodePdfBuffer(CMB_2026_01_LINES);

  // GBK 编码中文文件名：
  // "2025年12月账单.pdf" = 32 30 32 35 c4 ea 31 32 d4 c2 d5 cb b5 a5 2e 70 64 66
  // "2026年01月账单.pdf" = 32 30 32 36 c4 ea 30 31 d4 c2 d5 cb b5 a5 2e 70 64 66
  const gbkName12 = Buffer.from("32303235c4ea3132d4c2d5cbb5a52e706466", "hex");
  const gbkName01 = Buffer.from("32303236c4ea3031d4c2d5cbb5a52e706466", "hex");

  // 故意乱序打包（先 2026-01 再 2025-12），验证解析器自动按 stmtMonth 升序排序
  const zipBuf = buildRawZipBuffer([
    { nameBytes: gbkName01, data: pdf01 },
    { nameBytes: gbkName12, data: pdf12 },
  ]);

  // 先直接验证 bundle 解码 GBK 文件名
  const bundle = await parsePdfStatementBundle(zipBuf, { filename: "cmb_statements.zip" });
  assert.equal(bundle.encoding, "zip-pdf");
  assert.equal(bundle.statements.length, 2);
  assert.equal(bundle.statements[0].summary.stmtMonth, "2025-12");
  assert.equal(bundle.statements[0].summary.sourceFilename, "2025年12月账单.pdf");
  assert.equal(bundle.statements[1].summary.stmtMonth, "2026-01");
  assert.equal(bundle.statements[1].summary.sourceFilename, "2026年01月账单.pdf");

  // 1. Preview 接口
  const previewRes = await alice(
    "POST",
    "/finance/import/preview",
    makeForm("cmb_statements.zip", zipBuf),
  );
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.json.source, "cmb");
  assert.equal(previewRes.json.encoding, "zip-pdf");
  assert.equal(previewRes.json.accountRef, "个人消费卡账户:8899");
  assert.equal(previewRes.json.statementReconciliation.passed, true);
  assert.equal(previewRes.json.statementReconciliation.statementCount, 2);
  assert.equal(previewRes.json.statementReconciliation.suggestedInitialBalanceCents, -100000);
  // 2 笔退款被精确冲抵（12/15 淘宝 88.50 同日冲抵 + 01/10 OPENAI 145.00 跨月冲抵），1 笔历史退票 120.00 未匹配转 adjustment
  assert.equal(previewRes.json.statementReconciliation.matchedRefundCount, 2);
  assert.equal(previewRes.json.statementReconciliation.unmatchedRefundCount, 1);
  assert.equal(previewRes.json.statementReconciliation.repaymentCount, 2);

  // 2. Commit 接口（自动创建 credit 类型账户 + 初始化 initialBalanceCents = -100000）
  const commitRes = await alice(
    "POST",
    "/finance/import/commit",
    makeForm("cmb_statements.zip", zipBuf, {
      autoCreateAccount: "true",
      accountName: "招行个人消费卡8899",
    }),
  );
  assert.equal(commitRes.status, 201);
  assert.equal(commitRes.json.account.created, true);
  const accountId = commitRes.json.account.id as string;
  const batchId = commitRes.json.batch.id as string;

  // 3. 验证账户余额严格等于最后一期账单 -newBalanceCents (-39700)
  const accountsRes = await alice("GET", "/finance/accounts");
  assert.equal(accountsRes.status, 200);
  const cardAccount = accountsRes.json.find((a: { id: string }) => a.id === accountId);
  assert.ok(cardAccount);
  assert.equal(cardAccount.type, "credit");
  assert.equal(cardAccount.initialBalanceCents, -100000);
  assert.equal(cardAccount.balanceCents, -39700, "两期对账单导入后账户余额必须精确等于 -397.00 元");

  // 4. 验证四类交易口径：还款与未匹配退款绝不污染月度 overview 收入，被冲抵原消费绝不计入月度支出
  const overviewDec = await alice("GET", "/finance/overview?month=2025-12");
  assert.equal(overviewDec.status, 200);
  assert.equal(overviewDec.json.monthSummary.incomeCents, 0, "还款和退款绝不能计入收入");
  // 2025-12 实际净支出 = APPLE(25500) + 分期本金(30000) + 分期利息(1500) + 违约金(11637) + 跨年星巴克(4200) = 72837
  // （淘宝 8850 与 OPENAI 14500 均已被退款冲抵软删除）
  assert.equal(overviewDec.json.monthSummary.expenseCents, 72837);

  const overviewJan = await alice("GET", "/finance/overview?month=2026-01");
  assert.equal(overviewJan.status, 200);
  assert.equal(overviewJan.json.monthSummary.incomeCents, 0, "2026-01 还款绝不能计入收入");
  assert.equal(overviewJan.json.monthSummary.expenseCents, 50000, "2026-01 净支出应只有京东 500.00");

  // 5. 验证对账单结构化摘要落库 & 接口查询
  const stmtsRes = await alice("GET", `/finance/imports/statements?accountId=${accountId}`);
  assert.equal(stmtsRes.status, 200);
  assert.equal(stmtsRes.json.length, 2);
  assert.equal(stmtsRes.json[0].stmtMonth, "2026-01");
  assert.equal(stmtsRes.json[0].newBalanceCents, 39700);
  assert.equal(stmtsRes.json[1].stmtMonth, "2025-12");
  assert.equal(stmtsRes.json[1].newBalanceCents, 71137);

  // 6. 验证原文件下载 Content-Type 为 application/zip 且字节完全一致
  const rawRes = await alice("GET", `/finance/imports/${batchId}/raw`);
  assert.equal(rawRes.status, 200);
  assert.equal(rawRes.headers.get("content-type"), "application/zip");
  assert.deepEqual(rawRes.raw, zipBuf);

  // 7. 重复上传同一 ZIP，全部记录（含已被退款冲减的原消费与退款）均应识别为 duplicate
  const dupPreview = await alice(
    "POST",
    "/finance/import/preview",
    makeForm("cmb_statements.zip", zipBuf),
  );
  assert.equal(dupPreview.status, 200);
  assert.equal(dupPreview.json.duplicateFileBatchId, batchId);
  assert.equal(dupPreview.json.summary.importCount, 0);
  assert.equal(dupPreview.json.summary.duplicateCount, 13);
});

test("分批按月导入 + 跨期退款冲减 + 撤销后无损恢复原消费与余额", async () => {
  const pdf12 = buildUnicodePdfBuffer(CMB_2025_12_LINES);
  const pdf01 = buildUnicodePdfBuffer(CMB_2026_01_LINES);

  // 先导入 2025-12 单月 PDF
  const c1 = await alice(
    "POST",
    "/finance/import/commit",
    makeForm("cmb_2025_12.pdf", pdf12, { autoCreateAccount: "true" }),
  );
  assert.equal(c1.status, 201);
  const accountId = c1.json.account.id as string;

  // 验证 2025-12 单月导入后：余额 = -71137，且 OPENAI 14500 仍在有效消费中
  let accs = await alice("GET", "/finance/accounts");
  assert.equal(accs.json.find((a: { id: string }) => a.id === accountId).balanceCents, -71137);
  let decOverview = await alice("GET", "/finance/overview?month=2025-12");
  assert.equal(decOverview.json.monthSummary.expenseCents, 83137); // 25500 + 30000 + 1500 + 11637 + 14500

  // 再导入 2026-01 单月 PDF（基于数据库中的 2025-12 摘要做跨月递推校验 + 跨期冲减 OPENAI 14500）
  const c2 = await alice(
    "POST",
    "/finance/import/commit",
    makeForm("cmb_2026_01.pdf", pdf01, { accountId }),
  );
  assert.equal(c2.status, 201);
  assert.equal(c2.json.statementReconciliation.passed, true);
  assert.equal(c2.json.statementReconciliation.matchedRefundCount, 1);
  assert.equal(c2.json.statementReconciliation.statements[0].recursiveDiffCents, 0);
  const batch2Id = c2.json.batch.id as string;

  // 验证跨期冲减生效：账户余额 = -39700，2025-12 支出下降 14500（加上 12/28 星巴克 4200）
  accs = await alice("GET", "/finance/accounts");
  assert.equal(accs.json.find((a: { id: string }) => a.id === accountId).balanceCents, -39700);
  decOverview = await alice("GET", "/finance/overview?month=2025-12");
  assert.equal(decOverview.json.monthSummary.expenseCents, 72837);

  // 下载单月 PDF 原文件应返回 application/pdf
  const rawPdf = await alice("GET", `/finance/imports/${batch2Id}/raw`);
  assert.equal(rawPdf.status, 200);
  assert.equal(rawPdf.headers.get("content-type"), "application/pdf");
  assert.deepEqual(rawPdf.raw, pdf01);

  // 撤销 2026-01 批次：跨期被冲抵的 OPENAI 14500 原消费必须无损恢复，余额精确回滚到 -71137
  const rev = await alice("POST", `/finance/imports/${batch2Id}/revert`);
  assert.equal(rev.status, 200);
  assert.equal(rev.json.batch.status, "reverted");

  accs = await alice("GET", "/finance/accounts");
  assert.equal(accs.json.find((a: { id: string }) => a.id === accountId).balanceCents, -71137);
  decOverview = await alice("GET", "/finance/overview?month=2025-12");
  assert.equal(decOverview.json.monthSummary.expenseCents, 83137, "撤销次月批次后被跨期冲抵的 2025-12 消费应完整恢复");

  const stmtsAfterRevert = await alice("GET", `/finance/imports/statements?accountId=${accountId}`);
  assert.equal(stmtsAfterRevert.json.length, 1);
  assert.equal(stmtsAfterRevert.json[0].stmtMonth, "2025-12");
});

test("导入前对账闸门：差额 > ¥1.00 严格拒绝入库（HTTP 422）且零写入；差额 <= ¥1.00 允许通过", async () => {
  // 模拟真实漏行场景：删掉违约金 116.37 元这一行 -> 差额 11637 分 > 100 分
  const tamperedLines = CMB_2025_12_LINES.filter((line) => !line.includes("违约金"));
  const tamperedPdf = buildUnicodePdfBuffer(tamperedLines);

  const previewFail = await alice("POST", "/finance/import/preview", makeForm("bad.pdf", tamperedPdf));
  assert.equal(previewFail.status, 200);
  assert.equal(previewFail.json.statementReconciliation.passed, false);
  assert.ok(previewFail.json.statementReconciliation.errors.length > 0);

  const commitFail = await alice(
    "POST",
    "/finance/import/commit",
    makeForm("bad.pdf", tamperedPdf, { autoCreateAccount: "true" }),
  );
  assert.equal(commitFail.status, 422);
  assert.equal(commitFail.json.code, "RECONCILIATION_FAILED");

  // 验证零写入（未创建账户、未写批次、未写摘要）
  const accs = await alice("GET", "/finance/accounts");
  assert.equal(accs.json.length, 0);
  const batches = await alice("GET", "/finance/imports");
  assert.equal(batches.json.length, 0);
  const stmts = await alice("GET", "/finance/imports/statements");
  assert.equal(stmts.json.length, 0);

  // 差额 = -50 分 (¥0.50 <= ¥1.00) 应放行
  const tinyDiffLines = CMB_2025_12_LINES.map((line) =>
    line.replace("711.37", "711.87"),
  );
  const tinyDiffStmt = parseBankStatementText(tinyDiffLines.join("\n"), { filename: "tiny.pdf" });
  const tinyReport = reconcileStatements([tinyDiffStmt], []);
  assert.equal(tinyReport.passed, true);
  assert.equal(tinyReport.statements[0].intraDiffCents, -50);
});

test("双卡分账（个人消费卡 vs 分期卡）与混卡 ZIP 拒绝", async () => {
  const pdfConsume = buildUnicodePdfBuffer(CMB_2025_12_LINES);
  const pdfInstallment = buildUnicodePdfBuffer(CMB_INSTALLMENT_CARD_LINES);

  // 1. 混装消费卡与分期卡的 ZIP 必须被对账闸门拦截
  const mixedZip = buildRawZipBuffer([
    { nameBytes: Buffer.from("consume.pdf", "ascii"), data: pdfConsume },
    { nameBytes: Buffer.from("installment.pdf", "ascii"), data: pdfInstallment },
  ]);
  const mixedCommit = await alice(
    "POST",
    "/finance/import/commit",
    makeForm("mixed.zip", mixedZip, { autoCreateAccount: "true" }),
  );
  assert.equal(mixedCommit.status, 422, `expected 422 got ${mixedCommit.status}: ${JSON.stringify(mixedCommit.json)}`);
  assert.equal(mixedCommit.json.code, "RECONCILIATION_FAILED");

  // 2. 分开导入两张卡 -> 自动识别为两个不同 accountRef，分别建独立信用卡账户
  const res1 = await alice(
    "POST",
    "/finance/import/commit",
    makeForm("consume.pdf", pdfConsume, { autoCreateAccount: "true" }),
  );
  const res2 = await alice(
    "POST",
    "/finance/import/commit",
    makeForm("installment.pdf", pdfInstallment, { autoCreateAccount: "true" }),
  );
  assert.equal(res1.status, 201);
  assert.equal(res2.status, 201);
  assert.notEqual(res1.json.account.id, res2.json.account.id);
  assert.equal(res1.json.batch.accountRef, "个人消费卡账户:8899");
  assert.equal(res2.json.batch.accountRef, "分期卡账户:5566");
});

test("GET /finance/imports/statements 鉴权（401）与跨用户隔离", async () => {
  const unauth = await req(null, "GET", "/finance/imports/statements");
  assert.equal(unauth.status, 401);

  const pdf12 = buildUnicodePdfBuffer(CMB_2025_12_LINES);
  const committed = await alice(
    "POST",
    "/finance/import/commit",
    makeForm("alice.pdf", pdf12, { autoCreateAccount: "true" }),
  );
  assert.equal(committed.status, 201);

  const aliceList = await alice("GET", "/finance/imports/statements");
  assert.equal(aliceList.status, 200);
  assert.equal(aliceList.json.length, 1);

  // Bob 既不能看到 Alice 的摘要，也不能用 Alice 的 accountId 查出数据
  const bobList = await bob("GET", "/finance/imports/statements");
  assert.equal(bobList.status, 200);
  assert.equal(bobList.json.length, 0);

  const bobProbe = await bob("GET", `/finance/imports/statements?accountId=${committed.json.account.id}`);
  assert.equal(bobProbe.status, 200);
  assert.equal(bobProbe.json.length, 0);
});
