/**
 * 财务中心 · 银行对账单（PDF / ZIP）解析与导入前对账闸门引擎（Issue #956）。
 *
 * - 使用已内置的 unpdf 按坐标重建接近 `pdftotext -layout` 的文本行，无外部二进制依赖；
 * - 支持单个 PDF 与批量 ZIP（自动识别 UTF-8 / GBK 编码的 ZIP 内文件名，解决中文乱码漏整月）；
 * - 按分区小标题（还款 / 分期 / 退款 / 消费 / 费用 / 预借现金 / 调整 / 利息）+ 正负号双重判定四类交易口径；
 * - 修复三大静默漏行：任意外币后缀 `(US)/(HK)/(JP)...`、无卡号列的 5 列费用/利息行、无交易日的还款行；
 * - 逐期 + 逐月递推对账闸门（差额 > 1 元即拒绝导入），并按卡账户类型与末四位严格隔离主卡与分期卡。
 *
 * 本模块不写任何日志，避免账单隐私泄露。
 */
import crypto from "node:crypto";
import JSZip from "jszip";

export type StatementSection =
  | "repayment"
  | "installment"
  | "refund"
  | "consumption"
  | "fee"
  | "cash_advance"
  | "adjustment"
  | "interest"
  | "unknown";

export type StatementTransactionKind = "expense" | "installment" | "fee" | "repayment" | "refund";

export interface ParsedStatementSummary {
  card: string;
  cardAccountType: string;
  stmtMonth: string;
  stmtDate: string | null;
  dueDate: string | null;
  creditLimitCents: number | null;
  minPaymentCents: number | null;
  newBalanceCents: number;
  balanceBfCents: number;
  paymentCents: number;
  newChargesCents: number;
  adjustmentCents: number;
  interestCents: number;
  fileSha256: string;
  sourceFilename: string;
}

export interface ParsedStatementRow {
  rowIndex: number;
  statementMonth: string;
  section: StatementSection;
  kind: StatementTransactionKind;
  /** 账单原始带符号人民币金额（正=消费/分期/费用，负=还款/退款） */
  signedAmountCents: number;
  /** 标准化后的正整数金额（分） */
  amountCents: number;
  /** 交易日（若缺省则回退记账日） */
  occurredOn: string;
  /** 记账日 */
  postedOn: string;
  payee: string;
  description: string;
  cardLast4: string;
  currency: string;
  originalAmountRaw: string;
  externalId: string;
  timeAmountHash: string;
  importHash: string;
}

export interface ParsedBankStatement {
  source: "cmb" | "bank";
  accountRef: string;
  accountLabel: string;
  summary: ParsedStatementSummary;
  rows: ParsedStatementRow[];
  /** 正数消费/分期/费用合计（分） */
  parsedChargesCents: number;
  /** 还款合计（分，正数） */
  parsedPaymentsCents: number;
  /** 退款/负调整合计（分，正数） */
  parsedRefundsCents: number;
}

export interface PreviousStatementAnchor {
  stmtMonth: string;
  newBalanceCents: number;
}

export interface StatementReconcileEntry {
  stmtMonth: string;
  sourceFilename: string;
  card: string;
  cardAccountType: string;
  balanceBfCents: number;
  paymentCents: number;
  newChargesCents: number;
  adjustmentCents: number;
  interestCents: number;
  newBalanceCents: number;
  parsedChargesCents: number;
  parsedPaymentsCents: number;
  parsedRefundsCents: number;
  computedNewBalanceCents: number;
  intraDiffCents: number;
  recursiveExpectedNewBalanceCents: number | null;
  recursiveDiffCents: number | null;
  prevAnchorMonth: string | null;
  prevAnchorNewBalanceCents: number | null;
  passed: boolean;
  reasons: string[];
}

export interface StatementReconciliationReport {
  passed: boolean;
  toleranceCents: number;
  cardAccountType: string;
  card: string;
  statementCount: number;
  suggestedInitialBalanceCents: number | null;
  matchedRefundCount: number;
  unmatchedRefundCount: number;
  repaymentCount: number;
  statements: StatementReconcileEntry[];
  errors: string[];
  warnings: string[];
}

export interface ParsedPdfStatementBundle {
  source: "cmb" | "bank";
  encoding: "pdf" | "zip-pdf";
  accountRef: string;
  accountLabel: string;
  statements: ParsedBankStatement[];
  warnings: string[];
}

export const RECONCILE_TOLERANCE_CENTS = 100; // 1.00 元

const PDF_MAGIC = Buffer.from("%PDF-", "ascii");

const SECTION_HEADINGS: Array<{ section: StatementSection; pattern: RegExp }> = [
  { section: "repayment", pattern: /^(?:还款|REPAYMENT|PAYMENTS?)$/i },
  { section: "installment", pattern: /^(?:分期|分期付款|INSTALLMENT|INSTALLMENTS)$/i },
  { section: "refund", pattern: /^(?:退款|退货|REFUND|REFUNDS)$/i },
  { section: "consumption", pattern: /^(?:消费|刷卡消费|PURCHASE|PURCHASES|CONSUMPTION)$/i },
  { section: "fee", pattern: /^(?:费用|手续费|年费|FEE|FEES)$/i },
  { section: "cash_advance", pattern: /^(?:预借现金|取现|CASH\s*ADVANCE)$/i },
  { section: "adjustment", pattern: /^(?:调整|账务调整|ADJUSTMENT|ADJUSTMENTS)$/i },
  { section: "interest", pattern: /^(?:利息|循环利息|INTEREST)$/i },
];

// 兼容 6 列标准行、无交易日的还款行、无卡号列的 5 列费用/利息行，以及任意 2-4 位外币代码 (US)/(HK)/(JP)/(EUR)...
const TX_ROW_RE =
  /^(?:((?:\d{4}[/-])?\d{2}[/-]\d{2})\s+)?((?:\d{4}[/-])?\d{2}[/-]\d{2})\s+(.+?)\s+[¥￥]?([+-]?(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})(?:\s+(\d{4}|\*{4}))?(?:\s+[¥￥]?([+-]?(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})(?:\(([A-Za-z]{2,4})\))?)?$/;

const FORMULA_VALUES_RE =
  /([+-]?\s*[¥￥]?\s*(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})\s*=\s*([+-]?\s*[¥￥]?\s*(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})\s*-\s*([+-]?\s*[¥￥]?\s*(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})\s*\+\s*([+-]?\s*[¥￥]?\s*(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})\s*-\s*([+-]?\s*[¥￥]?\s*(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})\s*\+\s*([+-]?\s*[¥￥]?\s*(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})/;

// ---------------------------------------------------------------------------
// File type detection & GBK ZIP filename decoding
// ---------------------------------------------------------------------------

export function isPdfBuffer(buffer: Buffer, filename: string): boolean {
  if (filename.toLowerCase().endsWith(".pdf")) return true;
  if (buffer.length >= 5 && buffer.subarray(0, 5).equals(PDF_MAGIC)) return true;
  return false;
}

export function isZipArchiveFilename(filename: string): boolean {
  return filename.toLowerCase().endsWith(".zip");
}

/**
 * 解码 ZIP 内的文件名：严格 UTF-8 优先，失败自动回退 GBK（解决国内银行/邮箱打包的中文 PDF 乱码漏整月）。
 */
export function decodeZipFilename(bytes: Uint8Array | Buffer | string[]): string {
  if (Array.isArray(bytes)) return bytes.join("");
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(u8);
  } catch {
    return new TextDecoder("gbk").decode(u8);
  }
}

// ---------------------------------------------------------------------------
// PDF layout text extraction via unpdf (pdftotext -layout equivalent)
// ---------------------------------------------------------------------------

interface PdfTextItem {
  str?: string;
  transform?: number[];
  width?: number;
}

export async function extractPdfLayoutLines(buffer: Buffer): Promise<string[]> {
  const { getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(buffer));
  const lines: string[] = [];

  try {
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      const rawItems = (content.items ?? []) as PdfTextItem[];

      const positioned: Array<{ x: number; y: number; width: number; text: string }> = [];
      for (const item of rawItems) {
        const text = typeof item.str === "string" ? item.str : "";
        if (!text.trim()) continue;
        const transform = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
        positioned.push({
          x: Number(transform[4] ?? 0),
          y: Number(transform[5] ?? 0),
          width: Number(item.width ?? text.length * 5),
          text,
        });
      }

      // 按视觉行聚类（y 从大到小，同 y 容差 3pt）
      positioned.sort((a, b) => {
        if (Math.abs(b.y - a.y) > 3) return b.y - a.y;
        return a.x - b.x;
      });

      const buckets: Array<{ y: number; items: typeof positioned }> = [];
      for (const item of positioned) {
        const current = buckets[buckets.length - 1];
        if (current && Math.abs(current.y - item.y) <= 3) {
          current.items.push(item);
        } else {
          buckets.push({ y: item.y, items: [item] });
        }
      }

      for (const bucket of buckets) {
        bucket.items.sort((a, b) => a.x - b.x);
        let line = "";
        let prevEnd = 0;
        for (let i = 0; i < bucket.items.length; i += 1) {
          const item = bucket.items[i];
          if (i > 0) {
            const gap = item.x - prevEnd;
            if (gap > 12) {
              line += "  ";
            } else if (gap > 2 && !line.endsWith(" ") && !item.text.startsWith(" ")) {
              line += " ";
            }
          }
          line += item.text;
          prevEnd = Math.max(prevEnd, item.x + Math.max(0, item.width));
        }
        const cleaned = line.replace(/\u00a0/g, " ").trim();
        if (cleaned) lines.push(cleaned);
      }
    }
  } finally {
    try {
      await doc.destroy();
    } catch {
      // ignore cleanup error
    }
  }

  return lines;
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

function parseSignedYuanToCents(raw: string): number | null {
  const cleaned = raw.replace(/[¥￥,\s]/g, "").trim();
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const yuan = Number.parseInt(match[2], 10);
  const fen = Number.parseInt((match[3] ?? "").padEnd(2, "0"), 10);
  if (!Number.isSafeInteger(yuan) || !Number.isSafeInteger(fen)) return null;
  return sign * (yuan * 100 + fen);
}

function normalizeIsoDate(raw: string): string | null {
  const m = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?$/.exec(raw.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * 将账单行内的 MM/DD（或 YYYY/MM/DD）结合账单月份推算为完整 YYYY-MM-DD。
 * 跨年处理：例如 2026-01 账单中的 12/20 归属 2025-12-20。
 */
export function resolveStatementDate(raw: string, stmtMonth: string): string | null {
  const full = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(raw.trim());
  if (full) {
    return normalizeIsoDate(`${full[1]}-${full[2]}-${full[3]}`);
  }
  const md = /^(\d{1,2})[/-](\d{1,2})$/.exec(raw.trim());
  if (!md) return null;
  const sm = /^(\d{4})-(\d{2})$/.exec(stmtMonth);
  if (!sm) return null;
  const stmtYear = Number(sm[1]);
  const stmtMon = Number(sm[2]);
  const txMon = Number(md[1]);
  const txDay = Number(md[2]);
  if (txMon < 1 || txMon > 12 || txDay < 1 || txDay > 31) return null;
  // 若交易月份比账单月大超过 1 个月（典型跨年：账单月 1-2 月，交易月 11-12 月），年份减 1
  const year = txMon > stmtMon + 1 ? stmtYear - 1 : stmtYear;
  return `${String(year).padStart(4, "0")}-${String(txMon).padStart(2, "0")}-${String(txDay).padStart(2, "0")}`;
}

function detectSectionHeading(line: string): StatementSection | null {
  const trimmed = line.trim();
  for (const entry of SECTION_HEADINGS) {
    if (entry.pattern.test(trimmed)) return entry.section;
  }
  return null;
}

function sha1Hex(value: string): string {
  return crypto.createHash("sha1").update(value).digest("hex");
}

function extractPayeeFromDescription(desc: string): string {
  const trimmed = desc.trim();
  if (!trimmed) return "";
  // 常见格式：「财付通-某商户」「拼多多支付-某商户」「消费分期-某商户 本金 第1/3期」
  const withoutInstallment = trimmed.replace(/\s+(?:本金|利息|手续费)\s+第\d+\/\d+期.*$/, "").trim();
  const dashIdx = withoutInstallment.indexOf("-");
  if (dashIdx > 0 && dashIdx < withoutInstallment.length - 1) {
    return withoutInstallment.slice(dashIdx + 1).trim().slice(0, 200);
  }
  return withoutInstallment.slice(0, 200);
}

function classifyStatementTransaction(
  section: StatementSection,
  signedAmountCents: number,
  description: string,
): StatementTransactionKind {
  if (signedAmountCents < 0) {
    if (section === "repayment") return "repayment";
    if (section === "unknown" && /还款|自动扣款还款/.test(description)) return "repayment";
    return "refund";
  }
  if (section === "installment") return "installment";
  if (section === "fee" || section === "interest") return "fee";
  return "expense";
}

function extractLabeledAmount(text: string, labelPattern: RegExp): number | null {
  const m = labelPattern.exec(text);
  if (!m?.[1]) return null;
  return parseSignedYuanToCents(m[1]);
}

function parseStmtMonthFromText(fullText: string, filename: string): string | null {
  const titleMatch = /(?:对账单|账单)[^\n]*?[（(][^）)]*?(\d{4})\s*年\s*(\d{1,2})\s*月/.exec(fullText);
  if (titleMatch) {
    return `${titleMatch[1]}-${titleMatch[2].padStart(2, "0")}`;
  }
  const billDateMatch = /账单日\s*[:：]?\s*(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/.exec(fullText);
  if (billDateMatch) {
    return `${billDateMatch[1]}-${billDateMatch[2].padStart(2, "0")}`;
  }
  const fileMatch = /(20\d{2})[-_年.]?(0[1-9]|1[0-2])/.exec(filename);
  if (fileMatch) {
    return `${fileMatch[1]}-${fileMatch[2]}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Single statement parser (CMB & compatible Chinese credit card PDFs)
// ---------------------------------------------------------------------------

export function parseBankStatementLines(
  lines: string[],
  options: { filename: string; fileSha256: string; accountRefOverride?: string },
): ParsedBankStatement {
  const fullText = lines.join("\n");
  const isCmb = /招商银行|掌上生活|CMB/i.test(fullText) || /招行|cmb/i.test(options.filename);
  const source: "cmb" | "bank" = isCmb ? "cmb" : "bank";

  const stmtMonth = parseStmtMonthFromText(fullText, options.filename);
  if (!stmtMonth) {
    throw new Error(`Could not detect statement month in PDF: ${options.filename}`);
  }

  // 卡账户类型：严格区分「个人消费卡账户」与「分期卡账户」（支持括号标题与独立行两种排版）
  const accountTypeMatch =
    /(?:信用卡对账单|对账单)\s*[（(]\s*([^\d）)\s]+?)(?:\s+\d{4}\s*年|\s*[）)])/.exec(fullText) ??
    /(个人消费卡账户|分期卡账户|消费卡账户|公务卡账户|商务卡账户|联名卡账户)/.exec(fullText);
  const cardAccountType = (accountTypeMatch?.[1] ?? "").trim() || "信用卡账户";

  const stmtDateMatch = /账单日\s*[:：]?\s*(\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?)/.exec(fullText);
  const stmtDate = stmtDateMatch ? normalizeIsoDate(stmtDateMatch[1]) : null;

  const dueDateMatch = /到期还款日\s*[:：]?\s*(\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?)/.exec(fullText);
  const dueDate = dueDateMatch ? normalizeIsoDate(dueDateMatch[1]) : null;

  const creditLimitCents = extractLabeledAmount(fullText, /信用额度\s*[:：]?\s*[¥￥]?\s*([+-]?[\d,]+\.\d{2})/);
  const minPaymentCents = extractLabeledAmount(fullText, /本期最低还款额\s*[:：]?\s*[¥￥]?\s*([+-]?[\d,]+\.\d{2})/);

  // 解析账单汇总公式：本期应还 = 上期账单 - 上期还款 + 本期账单 - 本期调整 + 循环利息
  let newBalanceCents: number | null = null;
  let balanceBfCents: number | null = null;
  let paymentCents = 0;
  let newChargesCents = 0;
  let adjustmentCents = 0;
  let interestCents = 0;

  const formulaMatch = FORMULA_VALUES_RE.exec(fullText);
  if (formulaMatch) {
    newBalanceCents = parseSignedYuanToCents(formulaMatch[1]);
    balanceBfCents = parseSignedYuanToCents(formulaMatch[2]);
    paymentCents = parseSignedYuanToCents(formulaMatch[3]) ?? 0;
    newChargesCents = parseSignedYuanToCents(formulaMatch[4]) ?? 0;
    adjustmentCents = parseSignedYuanToCents(formulaMatch[5]) ?? 0;
    interestCents = parseSignedYuanToCents(formulaMatch[6]) ?? 0;
  } else {
    newBalanceCents = extractLabeledAmount(fullText, /本期应还金额\s*[:：]?\s*[¥￥]?\s*([+-]?[\d,]+\.\d{2})/);
    balanceBfCents = extractLabeledAmount(fullText, /上期账单金额\s*[:：]?\s*[¥￥]?\s*([+-]?[\d,]+\.\d{2})/);
    paymentCents = extractLabeledAmount(fullText, /上期还款金额\s*[:：]?\s*[¥￥]?\s*([+-]?[\d,]+\.\d{2})/) ?? 0;
    newChargesCents = extractLabeledAmount(fullText, /本期账单金额\s*[:：]?\s*[¥￥]?\s*([+-]?[\d,]+\.\d{2})/) ?? 0;
    adjustmentCents = extractLabeledAmount(fullText, /本期调整金额\s*[:：]?\s*[¥￥]?\s*([+-]?[\d,]+\.\d{2})/) ?? 0;
    interestCents = extractLabeledAmount(fullText, /循环利息\s*[:：]?\s*[¥￥]?\s*([+-]?[\d,]+\.\d{2})/) ?? 0;
  }

  if (newBalanceCents === null || balanceBfCents === null) {
    throw new Error(`Could not detect statement summary amounts in PDF: ${options.filename}`);
  }

  // 提取明细行
  let inDetails = false;
  let currentSection: StatementSection = "unknown";
  const cardDigitsCount = new Map<string, number>();
  const rawParsed: Array<{
    rowIndex: number;
    section: StatementSection;
    kind: StatementTransactionKind;
    signedAmountCents: number;
    occurredOn: string;
    postedOn: string;
    description: string;
    payee: string;
    cardLast4: string;
    currency: string;
    originalAmountRaw: string;
  }> = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;

    if (/本期账务明细|Transaction\s+Details|交易日\s+记账日/i.test(line)) {
      inDetails = true;
      continue;
    }

    if (/本期应还金额\s*=|New\s+Balance\s*=/i.test(line)) {
      // 明细区后的公式行，停止明细扫描避免误把日期脚注当交易
      if (rawParsed.length > 0) inDetails = false;
      continue;
    }

    const heading = detectSectionHeading(line);
    if (heading) {
      inDetails = true;
      currentSection = heading;
      continue;
    }

    if (!inDetails) continue;
    if (/^(?:交易日|记账日|SOLD|POSTED|人民币金额|交易地金额)/i.test(line)) continue;

    const match = TX_ROW_RE.exec(line);
    if (!match) continue;

    const txDateRaw = match[1];
    const postDateRaw = match[2];
    const description = match[3].replace(/\s+/g, " ").trim();
    const signedAmountCents = parseSignedYuanToCents(match[4]);
    const cardLast4 = match[5] ?? "";
    const originalAmountRaw = match[6] ?? "";
    const currency = (match[7] ?? "CN").toUpperCase();

    if (signedAmountCents === null || signedAmountCents === 0) continue;

    const postedOn = resolveStatementDate(postDateRaw, stmtMonth);
    const occurredOn = txDateRaw ? (resolveStatementDate(txDateRaw, stmtMonth) ?? postedOn) : postedOn;
    if (!postedOn || !occurredOn) continue;

    if (cardLast4 && /^\d{4}$/.test(cardLast4)) {
      cardDigitsCount.set(cardLast4, (cardDigitsCount.get(cardLast4) ?? 0) + 1);
    }

    const kind = classifyStatementTransaction(currentSection, signedAmountCents, description);
    rawParsed.push({
      rowIndex: i + 1,
      section: currentSection,
      kind,
      signedAmountCents,
      occurredOn,
      postedOn,
      description,
      payee: extractPayeeFromDescription(description),
      cardLast4,
      currency,
      originalAmountRaw,
    });
  }

  // 识别该期账单主卡末四位（若 PDF 脱敏为 **** 则仅使用 cardAccountType）
  let dominantCard = "";
  let maxCardCount = 0;
  for (const [digits, count] of cardDigitsCount.entries()) {
    if (count > maxCardCount) {
      maxCardCount = count;
      dominantCard = digits;
    }
  }

  const cardKey = dominantCard ? `${cardAccountType}:${dominantCard}` : cardAccountType;
  const accountRef = (options.accountRefOverride?.trim() || cardKey).slice(0, 64);
  const bankPrefix = source === "cmb" ? "招行" : "银行";
  const accountLabel = dominantCard
    ? `${bankPrefix}${cardAccountType} (${dominantCard})`
    : `${bankPrefix}${cardAccountType}`;

  let parsedChargesCents = 0;
  let parsedPaymentsCents = 0;
  let parsedRefundsCents = 0;
  const seenRowKeys = new Map<string, number>();

  const rows: ParsedStatementRow[] = rawParsed.map((item) => {
    const amountCents = Math.abs(item.signedAmountCents);
    if (item.signedAmountCents > 0) {
      parsedChargesCents += amountCents;
    } else if (item.kind === "repayment") {
      parsedPaymentsCents += amountCents;
    } else {
      parsedRefundsCents += amountCents;
    }

    const normalizedDesc = item.description.toLowerCase().replace(/\s+/g, " ");
    const baseKey = `${source}:${accountRef}:${stmtMonth}:${item.postedOn}:${item.occurredOn}:${item.kind}:${item.signedAmountCents}:${normalizedDesc}`;
    const seq = (seenRowKeys.get(baseKey) ?? 0) + 1;
    seenRowKeys.set(baseKey, seq);

    const externalId = `${source}:stmt:${sha1Hex(`${baseKey}#${seq}`).slice(0, 24)}`;
    const timeAmountHash = sha1Hex(`t1|${accountRef}|${item.occurredOn}|${amountCents}`);
    const importHash = sha1Hex(
      `h1|${source}|${accountRef}|${item.occurredOn}|${item.kind}|${amountCents}|${normalizedDesc}#${seq}`,
    );

    return {
      rowIndex: item.rowIndex,
      statementMonth: stmtMonth,
      section: item.section,
      kind: item.kind,
      signedAmountCents: item.signedAmountCents,
      amountCents,
      occurredOn: item.occurredOn,
      postedOn: item.postedOn,
      payee: item.payee,
      description: item.description,
      cardLast4: item.cardLast4,
      currency: item.currency,
      originalAmountRaw: item.originalAmountRaw,
      externalId,
      timeAmountHash,
      importHash,
    };
  });

  return {
    source,
    accountRef,
    accountLabel,
    summary: {
      card: dominantCard || cardAccountType,
      cardAccountType,
      stmtMonth,
      stmtDate,
      dueDate,
      creditLimitCents,
      minPaymentCents,
      newBalanceCents,
      balanceBfCents,
      paymentCents,
      newChargesCents,
      adjustmentCents,
      interestCents,
      fileSha256: options.fileSha256,
      sourceFilename: options.filename,
    },
    rows,
    parsedChargesCents,
    parsedPaymentsCents,
    parsedRefundsCents,
  };
}

export function parseBankStatementText(
  text: string,
  options: { filename: string; fileSha256?: string; accountRefOverride?: string },
): ParsedBankStatement {
  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const fileSha256 = options.fileSha256 ?? crypto.createHash("sha256").update(text, "utf-8").digest("hex");
  return parseBankStatementLines(lines, {
    filename: options.filename,
    fileSha256,
    accountRefOverride: options.accountRefOverride,
  });
}

// ---------------------------------------------------------------------------
// Bundle parser: Single PDF or ZIP containing multiple PDFs (UTF-8 / GBK names)
// ---------------------------------------------------------------------------

export async function parsePdfStatementBundle(
  buffer: Buffer,
  options: { filename: string; accountRefOverride?: string },
): Promise<ParsedPdfStatementBundle> {
  if (isPdfBuffer(buffer, options.filename)) {
    const fileSha256 = crypto.createHash("sha256").update(buffer).digest("hex");
    const lines = await extractPdfLayoutLines(buffer);
    const stmt = parseBankStatementLines(lines, {
      filename: options.filename,
      fileSha256,
      accountRefOverride: options.accountRefOverride,
    });
    return {
      source: stmt.source,
      encoding: "pdf",
      accountRef: stmt.accountRef,
      accountLabel: stmt.accountLabel,
      statements: [stmt],
      warnings: [],
    };
  }

  // ZIP 打包的批量 PDF 对账单：用 UTF-8 -> GBK 回退解码每个文件名
  const zip = await JSZip.loadAsync(buffer, {
    decodeFileName: (bytes) => decodeZipFilename(bytes as Uint8Array),
  });

  const pdfEntries: Array<{ name: string; entry: JSZip.JSZipObject }> = [];
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const base = name.split("/").pop() ?? "";
    if (!base || base.startsWith("._") || name.includes("__MACOSX/")) continue;
    if (base.toLowerCase().endsWith(".pdf")) {
      pdfEntries.push({ name: base, entry });
    }
  }

  if (pdfEntries.length === 0) {
    throw new Error("ZIP archive does not contain any PDF bank statements");
  }

  const statements: ParsedBankStatement[] = [];
  const warnings: string[] = [];

  for (const item of pdfEntries) {
    const pdfBuf = await item.entry.async("nodebuffer");
    if (!isPdfBuffer(pdfBuf, item.name)) {
      warnings.push(`skipped_non_pdf:${item.name}`);
      continue;
    }
    const pdfSha256 = crypto.createHash("sha256").update(pdfBuf).digest("hex");
    const lines = await extractPdfLayoutLines(pdfBuf);
    const parsed = parseBankStatementLines(lines, {
      filename: item.name,
      fileSha256: pdfSha256,
      accountRefOverride: options.accountRefOverride,
    });
    statements.push(parsed);
  }

  if (statements.length === 0) {
    throw new Error("No valid PDF bank statements could be parsed from ZIP archive");
  }

  // 按账单月份升序排列，确保逐月递推对账与两遍退款配对按时间顺序执行
  statements.sort((a, b) => a.summary.stmtMonth.localeCompare(b.summary.stmtMonth));

  const first = statements[0];
  return {
    source: first.source,
    encoding: "zip-pdf",
    accountRef: first.accountRef,
    accountLabel: first.accountLabel,
    statements,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Pre-import reconciliation gate (导入前对账闸门)
// ---------------------------------------------------------------------------

function nextMonthKey(month: string): string {
  const [yStr, mStr] = month.split("-");
  let y = Number(yStr);
  let m = Number(mStr) + 1;
  if (m > 12) {
    y += 1;
    m = 1;
  }
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
}

export function reconcileStatements(
  statements: ParsedBankStatement[],
  previousSummaries: PreviousStatementAnchor[] = [],
  toleranceCents = RECONCILE_TOLERANCE_CENTS,
): StatementReconciliationReport {
  const sorted = [...statements].sort((a, b) => a.summary.stmtMonth.localeCompare(b.summary.stmtMonth));
  const errors: string[] = [];
  const warnings: string[] = [];

  // 检查是否混入了不同的卡账户（例如把主卡和分期卡混在同一个 ZIP）
  const distinctAccountRefs = new Set(sorted.map((s) => s.accountRef));
  if (distinctAccountRefs.size > 1) {
    errors.push(
      `mixed_card_accounts: detected ${distinctAccountRefs.size} card accounts (${[...distinctAccountRefs].join(", ")}); please import each card separately`,
    );
  }

  // 构建历史锚点索引（按 stmtMonth 查找上一期）
  const anchorByMonth = new Map<string, PreviousStatementAnchor>();
  for (const prev of previousSummaries) {
    anchorByMonth.set(prev.stmtMonth, prev);
  }

  const entries: StatementReconcileEntry[] = [];
  let prevInRun: ParsedBankStatement | null = null;

  for (const stmt of sorted) {
    const s = stmt.summary;
    const reasons: string[] = [];

    // 1) 单期等式验证：应还_i = 上期账单 + (本期消费/分期/费用 - 本期还款 - 本期退款)
    const computedNewBalanceCents =
      s.balanceBfCents + stmt.parsedChargesCents - stmt.parsedPaymentsCents - stmt.parsedRefundsCents;
    const intraDiffCents = computedNewBalanceCents - s.newBalanceCents;
    if (Math.abs(intraDiffCents) > toleranceCents) {
      reasons.push(
        `intra_balance_mismatch:${s.stmtMonth}:diff=${(intraDiffCents / 100).toFixed(2)}`,
      );
    }

    // 2) 逐月递推验证：找上一期（优先批内连续上一月，其次数据库中已存上一月）
    let prevAnchor: PreviousStatementAnchor | null = null;
    if (prevInRun && nextMonthKey(prevInRun.summary.stmtMonth) === s.stmtMonth) {
      prevAnchor = {
        stmtMonth: prevInRun.summary.stmtMonth,
        newBalanceCents: prevInRun.summary.newBalanceCents,
      };
    } else {
      // 查找数据库里早于当前月且紧邻上一月的已入库账单
      for (const anchor of anchorByMonth.values()) {
        if (nextMonthKey(anchor.stmtMonth) === s.stmtMonth) {
          prevAnchor = anchor;
          break;
        }
      }
    }

    let recursiveExpectedNewBalanceCents: number | null = null;
    let recursiveDiffCents: number | null = null;
    if (prevAnchor) {
      recursiveExpectedNewBalanceCents =
        prevAnchor.newBalanceCents + stmt.parsedChargesCents - stmt.parsedPaymentsCents - stmt.parsedRefundsCents;
      recursiveDiffCents = recursiveExpectedNewBalanceCents - s.newBalanceCents;
      if (Math.abs(recursiveDiffCents) > toleranceCents) {
        reasons.push(
          `recursive_balance_mismatch:${prevAnchor.stmtMonth}->${s.stmtMonth}:diff=${(recursiveDiffCents / 100).toFixed(2)}`,
        );
      }
    }

    const passed = reasons.length === 0 && distinctAccountRefs.size <= 1;
    if (!passed) {
      errors.push(...reasons);
    }

    entries.push({
      stmtMonth: s.stmtMonth,
      sourceFilename: s.sourceFilename,
      card: s.card,
      cardAccountType: s.cardAccountType,
      balanceBfCents: s.balanceBfCents,
      paymentCents: s.paymentCents,
      newChargesCents: s.newChargesCents,
      adjustmentCents: s.adjustmentCents,
      interestCents: s.interestCents,
      newBalanceCents: s.newBalanceCents,
      parsedChargesCents: stmt.parsedChargesCents,
      parsedPaymentsCents: stmt.parsedPaymentsCents,
      parsedRefundsCents: stmt.parsedRefundsCents,
      computedNewBalanceCents,
      intraDiffCents,
      recursiveExpectedNewBalanceCents,
      recursiveDiffCents,
      prevAnchorMonth: prevAnchor?.stmtMonth ?? null,
      prevAnchorNewBalanceCents: prevAnchor?.newBalanceCents ?? null,
      passed,
      reasons,
    });

    prevInRun = stmt;
  }

  const first = sorted[0];
  const suggestedInitialBalanceCents =
    first && previousSummaries.length === 0 ? -first.summary.balanceBfCents : null;

  return {
    passed: errors.length === 0 && entries.every((e) => e.passed),
    toleranceCents,
    cardAccountType: first?.summary.cardAccountType ?? "",
    card: first?.summary.card ?? "",
    statementCount: entries.length,
    suggestedInitialBalanceCents,
    matchedRefundCount: 0,
    unmatchedRefundCount: 0,
    repaymentCount: sorted.reduce(
      (sum, st) => sum + st.rows.filter((r) => r.kind === "repayment").length,
      0,
    ),
    statements: entries,
    errors,
    warnings,
  };
}
