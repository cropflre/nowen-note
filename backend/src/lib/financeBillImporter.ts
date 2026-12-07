/**
 * 财务中心 · 多平台账单解析与标准化引擎（Issue #950）。
 *
 * 覆盖支付宝 / 微信 / 京东 / 银行 / 通用 CSV 与 XLSX 账单，吸收真实大账本验证结论：
 * - 自动编码识别：UTF-8 BOM → 严格 UTF-8 → GBK 回退（Node 内置 ICU TextDecoder）；
 * - 动态表头探测（扫描前 60 行）+ 两阶段列名映射（精确优先 + 子串兜底）；
 * - 页尾汇总与分隔线自动剔除；
 * - 方向标准化：先判中性（不计收支 / `/` / 提现充值理财还款），再判支出/收入；
 * - 金额与京东退款标注解析（`100.00(已退款50.00)` / `199.00(已全额退款)`）；
 * - Excel 序列日期换算；
 * - 三层去重指纹（含 accountRef 隔离的 externalId + 批内同单号 #2/#3 拆解 + timeAmountHash + importHash）。
 *
 * 本模块不写任何日志，避免账单隐私泄露。
 */
import crypto from "node:crypto";
import JSZip from "jszip";
import {
  isPdfBuffer,
  isZipArchiveFilename,
  parsePdfStatementBundle,
  type ParsedBankStatement,
  type StatementSection,
  type StatementTransactionKind,
} from "./financePdfStatementImporter.js";

export type BillSource = "alipay" | "wechat" | "jd" | "cmb" | "bank" | "generic";
export type BillEncoding = "utf-8" | "utf-8-bom" | "gbk" | "xlsx" | "pdf" | "zip-pdf";

export type MappingField =
  | "orderNo"
  | "date"
  | "dateAlt"
  | "name"
  | "amount"
  | "payee"
  | "status"
  | "direction"
  | "tradeType"
  | "paymentMethod"
  | "category"
  | "remark";

export type ColumnMapping = Partial<Record<MappingField, number>>;

export interface ParsedBillRow {
  rowIndex: number;
  status: "import" | "neutral" | "invalid";
  reason: string | null;
  type: "expense" | "income" | "adjustment" | null;
  amountCents: number;
  amountGrossCents: number | null;
  refundCents: number;
  occurredOn: string | null;
  paidAt: string | null;
  payee: string;
  note: string;
  orderNo: string | null;
  externalId: string | null;
  timeAmountHash: string | null;
  importHash: string | null;
  rawDirection: string;
  rawStatus: string;
  tradeType: string;
  paymentMethod: string;
  categoryHint: string;
  statementKind?: StatementTransactionKind;
  statementSection?: StatementSection;
  statementMonth?: string;
}

export interface ParsedBillDocument {
  source: BillSource;
  encoding: BillEncoding;
  accountRef: string;
  accountLabel: string;
  headerRowIndex: number;
  headers: string[];
  mapping: ColumnMapping;
  totalDataRows: number;
  rows: ParsedBillRow[];
  isCreditCardStatement?: boolean;
  pdfStatements?: ParsedBankStatement[];
  parseWarnings?: string[];
}

export interface ParseBillOptions {
  filename: string;
  sourceHint?: BillSource | "auto" | "";
  accountRefOverride?: string;
}

const MAX_HEADER_SCAN_ROWS = 60;

const HEADER_TOKENS = [
  "交易时间", "交易创建时间", "付款时间", "下单时间", "记账日期", "交易日期", "日期",
  "金额", "金额(元)", "金额（元）", "交易金额", "实付金额", "支出", "收入",
  "交易对方", "商户名称", "对方户名", "对方名称", "收款方", "商家名称",
  "商品", "商品说明", "商品名称", "摘要", "交易摘要", "交易说明",
  "收/支", "收支", "收支类型", "借贷标志", "交易类型",
  "交易单号", "交易订单号", "订单号", "商户单号", "流水号", "交易号",
  "当前状态", "交易状态", "订单状态", "支付方式", "收/付款方式", "支付渠道",
  "date", "amount", "payee", "merchant", "description", "type", "status", "order",
];

const SYNONYMS: Record<MappingField, string[]> = {
  orderNo: [
    "交易订单号", "交易单号", "订单号", "交易号", "主订单号", "商户订单号", "商户单号",
    "银行流水号", "交易流水号", "流水号", "externalid", "orderno", "orderid", "transactionid",
  ],
  date: [
    "交易时间", "交易创建时间", "付款时间", "支付时间", "下单时间", "记账日期", "交易日期",
    "发生日期", "日期", "时间", "occurredon", "date", "time", "datetime",
  ],
  dateAlt: [
    "最近修改时间", "完成时间", "入账日期", "结算日期", "创建时间",
  ],
  payee: [
    "交易对方", "对方户名", "对方账户", "对方名称", "商户名称", "商家名称", "收款方", "商户",
    "payee", "counterparty", "merchant",
  ],
  name: [
    "商品说明", "商品名称", "商品", "交易说明", "交易摘要", "摘要", "账单名称", "标题", "内容",
    "description", "item", "title", "subject",
  ],
  amount: [
    "金额(元)", "金额（元）", "金额", "交易金额", "交易金额(元)", "交易金额（元）",
    "实付金额", "订单金额", "发生额", "人民币金额", "amount",
  ],
  direction: [
    "收/支", "收支", "收支类型", "借贷标志", "方向", "资金方向", "direction", "inout",
  ],
  status: [
    "当前状态", "交易状态", "订单状态", "状态", "status",
  ],
  tradeType: [
    "交易类型", "交易分类", "类型", "业务类型", "tradetype", "type",
  ],
  paymentMethod: [
    "收/付款方式", "支付方式", "付款方式", "支付渠道", "支付账户", "账户", "paymentmethod", "account",
  ],
  category: [
    "交易分类", "商品分类", "分类", "类别", "category",
  ],
  remark: [
    "备注", "附言", "用户备注", "说明", "note", "memo", "remark",
  ],
};

const NEUTRAL_DIRECTION_RE = /不计|中性|其他|非收支|划转|内部/;
const NEUTRAL_TRADE_TYPE_RE = /零钱提现|提现|零钱充值|充值|理财通|零钱通|余额宝|信用卡还款|花呗还款|白条还款|基金|转入|转出|理财|定期|活期|还款|转账到本人|本人银行卡/;
const CLOSED_STATUS_RE = /交易关闭|已关闭|已取消|取消订单|付款失败|支付失败|失败|未支付|待支付|已撤销/;
const FULL_REFUND_STATUS_RE = /已全额退款|全额退款|全部退款|退款完成|已退款/;
const EXPENSE_DIRECTION_RE = /支出|付款|消费|借|扣款|转出|out|expense|debit/i;
const INCOME_DIRECTION_RE = /收入|收款|退款|贷|入账|转入|in|income|credit/i;

const FOOTER_PREFIX_RE = /^(共\s*\d+\s*笔|总计|合计|小计|已收入|已支出|收入合计|支出合计|导出时间|账单起始|起始时间|终止时间|特别提示|说明[:：]|注[:：]|用户[:：]|温馨提示)/;
const SEPARATOR_ROW_RE = /^[-=*_—─━·\s]+$/;

// ---------------------------------------------------------------------------
// Buffer decoding & CSV / XLSX parsing
// ---------------------------------------------------------------------------

export function isXlsxBuffer(buffer: Buffer, filename: string): boolean {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".xlsx")) return true;
  if (lower.endsWith(".zip") || lower.endsWith(".pdf")) return false;
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
}

export function decodeTextBuffer(buffer: Buffer): { text: string; encoding: Exclude<BillEncoding, "xlsx"> } {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    const text = new TextDecoder("utf-8").decode(buffer.subarray(3));
    return { text, encoding: "utf-8-bom" };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return { text, encoding: "utf-8" };
  } catch {
    const text = new TextDecoder("gbk").decode(buffer);
    return { text, encoding: "gbk" };
  }
}

export function parseCsvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === "\"") {
        if (normalized[i + 1] === "\"") {
          field += "\"";
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === "\"" && field.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cleanCell(field));
      field = "";
    } else if (ch === "\n") {
      row.push(cleanCell(field));
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(cleanCell(field));
    rows.push(row);
  }
  return rows;
}

function cleanCell(raw: string): string {
  return raw.replace(/[\uFEFF\u200B\t]+/g, " ").trim();
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, index - 1);
}

function extractTextTags(xml: string): string {
  const parts: string[] = [];
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(m[1] ?? ""));
  }
  return parts.join("");
}

export async function parseXlsxMatrix(buffer: Buffer): Promise<string[][]> {
  const zip = await JSZip.loadAsync(buffer);

  const sharedStrings: string[] = [];
  const sharedFile = zip.file("xl/sharedStrings.xml");
  if (sharedFile) {
    const sharedXml = await sharedFile.async("string");
    const siRe = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/gi;
    let siMatch: RegExpExecArray | null;
    while ((siMatch = siRe.exec(sharedXml)) !== null) {
      sharedStrings.push(cleanCell(extractTextTags(siMatch[1] ?? "")));
    }
  }

  const sheetFile =
    zip.file("xl/worksheets/sheet1.xml")
    ?? Object.values(zip.files).find((f) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(f.name) && !f.dir);
  if (!sheetFile) {
    throw new Error("XLSX worksheet not found");
  }
  const sheetXml = await sheetFile.async("string");

  const rows: string[][] = [];
  const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(sheetXml)) !== null) {
    const rowXml = rowMatch[1] ?? "";
    const cells: string[] = [];
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/gi;
    let cellMatch: RegExpExecArray | null;
    let fallbackCol = 0;
    while ((cellMatch = cellRe.exec(rowXml)) !== null) {
      const attrs = cellMatch[1] ?? cellMatch[3] ?? "";
      const body = cellMatch[2] ?? "";
      const refMatch = /\br="([A-Z]+\d+)"/i.exec(attrs);
      const colIdx = refMatch ? colRefToIndex(refMatch[1]) : fallbackCol;
      fallbackCol = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/i.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : "";

      let val = "";
      if (cellType === "s") {
        const vMatch = /<v>([\s\S]*?)<\/v>/i.exec(body);
        const idx = vMatch ? Number(vMatch[1]) : -1;
        val = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : "";
      } else if (cellType === "inlineStr") {
        val = extractTextTags(body);
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/i.exec(body);
        val = vMatch ? decodeXmlEntities(vMatch[1] ?? "") : "";
      }
      while (cells.length < colIdx) cells.push("");
      cells[colIdx] = cleanCell(val);
    }
    rows.push(cells);
  }

  return rows;
}

// ---------------------------------------------------------------------------
// Source / AccountRef / Header detection
// ---------------------------------------------------------------------------

export function detectSource(preamble: string[], headers: string[], filename: string): BillSource {
  const joined = `${filename}\n${preamble.join("\n")}\n${headers.join(",")}`.toLowerCase();
  if (/支付宝|alipay/.test(joined)) return "alipay";
  if (/微信支付|微信账单|微信昵称|wechat|零钱通/.test(joined)) return "wechat";
  if (/京东|jd\.com|白条|京东金融/.test(joined) || (headers.includes("订单号") && headers.some((h) => h.includes("收/付款方式")))) {
    return "jd";
  }
  if (/招商银行|cmb|一卡通/.test(joined)) return "cmb";
  if (/工商银行|建设银行|农业银行|中国银行|交通银行|邮储银行|银行|信用卡|借贷标志|记账日期/.test(joined)) {
    return "bank";
  }
  return "generic";
}

export function extractAccountRef(preamble: string[], source: BillSource): { accountRef: string; accountLabel: string } {
  const text = preamble.join("\n");
  const patterns: RegExp[] = [
    /支付宝账户[:：\s]*\[?([^\]\n,，]+)\]?/,
    /账号[:：\s]*\[([^\]]+)\]/,
    /微信昵称[:：\s]*\[([^\]]+)\]/,
    /微信昵称[:：\s]*([^\s,，\n]+)/,
    /账号[:：\s]*([^\s,，\n]+)/,
    /卡号[:：\s]*\[?([0-9*]{4,})\]?/,
    /账户名?[:：\s]*\[?([^\]\n,，]{2,40})\]?/,
  ];

  let ref = "";
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && m[1]) {
      const candidate = m[1].trim().replace(/^\[|\]$/g, "").trim();
      if (candidate && candidate !== "-" && candidate !== "/") {
        ref = candidate.slice(0, 64);
        break;
      }
    }
  }

  const sourceNames: Record<BillSource, string> = {
    alipay: "支付宝",
    wechat: "微信",
    jd: "京东",
    cmb: "招商银行",
    bank: "银行卡",
    generic: "导入账户",
  };
  const baseName = sourceNames[source];
  return {
    accountRef: ref,
    accountLabel: ref ? `${baseName} (${ref})` : baseName,
  };
}

function normalizeHeaderToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/\s+/g, "");
}

export function detectHeaderRow(matrix: string[][]): number {
  const limit = Math.min(matrix.length, MAX_HEADER_SCAN_ROWS);
  let bestIdx = -1;
  let bestScore = 0;

  for (let r = 0; r < limit; r += 1) {
    const row = matrix[r];
    if (!row || row.length < 2) continue;
    const nonEmpty = row.filter((cell) => cell.length > 0);
    if (nonEmpty.length < 2) continue;

    let score = 0;
    const matched = new Set<string>();
    for (const cell of nonEmpty) {
      const norm = normalizeHeaderToken(cell);
      if (!norm || norm.length > 40) continue;
      for (const token of HEADER_TOKENS) {
        const normToken = normalizeHeaderToken(token);
        if (norm === normToken) {
          score += 4;
          matched.add(normToken);
          break;
        }
        if (norm.includes(normToken) && norm.length <= normToken.length + 6) {
          score += 2;
          matched.add(normToken);
          break;
        }
      }
    }
    if (matched.size >= 2 && score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }
  return bestIdx;
}

/**
 * 两阶段列名自动映射：
 * 1) Pass 1：按同义词优先级精确匹配；
 * 2) Pass 2：仅对仍未命中的字段做子串兜底，避免如「商户单号」误抢占「交易对方」。
 */
export function autoDetectMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const usedCols = new Set<number>();
  const normalizedHeaders = headers.map((h) => normalizeHeaderToken(h));
  const fieldOrder: MappingField[] = [
    "orderNo",
    "date",
    "amount",
    "direction",
    "payee",
    "name",
    "status",
    "tradeType",
    "paymentMethod",
    "category",
    "remark",
    "dateAlt",
  ];

  // Pass 1: exact normalized match
  for (const field of fieldOrder) {
    const synonyms = SYNONYMS[field].map(normalizeHeaderToken);
    for (const syn of synonyms) {
      const idx = normalizedHeaders.findIndex((h, i) => !usedCols.has(i) && h === syn);
      if (idx !== -1) {
        mapping[field] = idx;
        usedCols.add(idx);
        break;
      }
    }
  }

  // Pass 2: substring fallback for still-unmapped fields
  for (const field of fieldOrder) {
    if (mapping[field] !== undefined) continue;
    const synonyms = SYNONYMS[field].map(normalizeHeaderToken);
    for (const syn of synonyms) {
      if (syn.length < 2) continue;
      const idx = normalizedHeaders.findIndex((h, i) => !usedCols.has(i) && h.includes(syn));
      if (idx !== -1) {
        mapping[field] = idx;
        usedCols.add(idx);
        break;
      }
    }
  }

  return mapping;
}

export function isFooterRow(row: string[]): boolean {
  const nonEmpty = row.filter((c) => c.length > 0);
  if (nonEmpty.length === 0) return true;
  if (nonEmpty.every((c) => SEPARATOR_ROW_RE.test(c))) return true;
  if (nonEmpty.length <= 2 && FOOTER_PREFIX_RE.test(nonEmpty[0])) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Timestamp, Amount/Refund, Direction normalization
// ---------------------------------------------------------------------------

/** Excel 序列日期转 YYYY-MM-DD[ HH:mm:ss]（以 1899-12-30 UTC 为纪元）。 */
export function excelSerialToTimestamp(serial: number): { occurredOn: string; paidAt: string } | null {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return null;
  const epochMs = Date.UTC(1899, 11, 30);
  const ms = Math.round(serial * 86_400_000);
  const dt = new Date(epochMs + ms);
  if (Number.isNaN(dt.getTime())) return null;
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  const occurredOn = `${y}-${m}-${d}`;
  const hasTime = Math.abs(serial - Math.floor(serial)) > 1e-6;
  if (!hasTime) return { occurredOn, paidAt: occurredOn };
  const hh = String(dt.getUTCHours()).padStart(2, "0");
  const mm = String(dt.getUTCMinutes()).padStart(2, "0");
  const ss = String(dt.getUTCSeconds()).padStart(2, "0");
  return { occurredOn, paidAt: `${occurredOn} ${hh}:${mm}:${ss}` };
}

export function normalizeTimestamp(raw: string): { occurredOn: string; paidAt: string } | null {
  const trimmed = raw.trim().replace(/^'+/, "");
  if (!trimmed) return null;

  // Excel serial number
  if (/^\d{5}(\.\d+)?$/.test(trimmed)) {
    return excelSerialToTimestamp(Number(trimmed));
  }

  // YYYY-MM-DD / YYYY/M/D / YYYY.M.D / YYYY年M月D日 with optional HH:mm[:ss]
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/.exec(trimmed);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (!isValidYmd(year, month, day)) return null;
    const occurredOn = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (m[4] !== undefined && m[5] !== undefined) {
      const hh = String(Number(m[4])).padStart(2, "0");
      const mm = String(Number(m[5])).padStart(2, "0");
      const ss = String(Number(m[6] ?? "0")).padStart(2, "0");
      return { occurredOn, paidAt: `${occurredOn} ${hh}:${mm}:${ss}` };
    }
    return { occurredOn, paidAt: occurredOn };
  }

  // Compact YYYYMMDD
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (compact) {
    const year = Number(compact[1]);
    const month = Number(compact[2]);
    const day = Number(compact[3]);
    if (!isValidYmd(year, month, day)) return null;
    const occurredOn = `${compact[1]}-${compact[2]}-${compact[3]}`;
    return { occurredOn, paidAt: occurredOn };
  }

  return null;
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() + 1 === month && dt.getUTCDate() === day;
}

export interface ParsedAmount {
  grossCents: number;
  refundCents: number;
  netCents: number;
  rawSign: -1 | 0 | 1;
  fullyRefunded: boolean;
}

function yuanToCents(numStr: string): number | null {
  const cleaned = numStr.replace(/[,，\s¥￥$]/g, "").replace(/^(RMB|CNY)/i, "");
  if (!/^[+-]?\d+(?:\.\d{1,4})?$/.test(cleaned)) return null;
  const val = Number(cleaned);
  if (!Number.isFinite(val)) return null;
  return Math.round(Math.abs(val) * 100);
}

/**
 * 解析金额并处理京东等平台的退款括号标注：
 * - `100.00(已退款50.00)` → gross=10000, refund=5000, net=5000
 * - `199.00(已全额退款)` → gross=19900, refund=19900, net=0, fullyRefunded=true
 */
export function parseAmountWithRefund(raw: string): ParsedAmount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let mainPart = trimmed;
  let refundCents = 0;
  let fullyRefunded = false;

  const parenMatch = /[（(]([^）)]+)[）)]/.exec(trimmed);
  if (parenMatch) {
    const inner = parenMatch[1];
    mainPart = trimmed.slice(0, parenMatch.index).trim();
    if (/全额退款|全部退款/.test(inner)) {
      fullyRefunded = true;
    } else if (/退款/.test(inner)) {
      const refNum = /([0-9][0-9,]*(?:\.\d{1,4})?)/.exec(inner);
      if (refNum) {
        const parsedRef = yuanToCents(refNum[1]);
        if (parsedRef !== null) refundCents = parsedRef;
      }
    }
  }

  const signCleaned = mainPart.replace(/[¥￥$,，\s]/g, "").replace(/^(RMB|CNY)/i, "");
  const rawSign: -1 | 0 | 1 = signCleaned.startsWith("-") ? -1 : signCleaned.startsWith("+") ? 1 : 0;
  const grossCents = yuanToCents(mainPart);
  if (grossCents === null) return null;

  if (fullyRefunded) {
    refundCents = grossCents;
  }
  const netCents = Math.max(0, grossCents - refundCents);
  if (grossCents > 0 && netCents === 0 && refundCents >= grossCents) {
    fullyRefunded = true;
  }

  return { grossCents, refundCents, netCents, rawSign, fullyRefunded };
}

export function normalizeDirection(input: {
  rawDirection: string;
  rawStatus: string;
  tradeType: string;
  rawSign: -1 | 0 | 1;
}): { kind: "expense" | "income" | "neutral"; reason: string | null } {
  const dir = input.rawDirection.trim();
  const status = input.rawStatus.trim();
  const tradeType = input.tradeType.trim();

  if (status && CLOSED_STATUS_RE.test(status)) {
    return { kind: "neutral", reason: `closed_status:${status}` };
  }

  // 1) 必须先判中性，避免微信 `/` 或支付宝「不计收支」被误判成支出
  if (dir === "/" || dir === "-" || dir === "—" || dir === "--" || NEUTRAL_DIRECTION_RE.test(dir)) {
    return { kind: "neutral", reason: `neutral_direction:${dir || "/"}` };
  }

  // 2) 全额退款状态且非明确收入入账时，不重复计入支出
  if (status && FULL_REFUND_STATUS_RE.test(status) && !INCOME_DIRECTION_RE.test(dir)) {
    return { kind: "neutral", reason: `refunded_status:${status}` };
  }

  // 3) 方向列为空或模糊时，若交易类型属于内部划转/理财/提现/充值/还款，归为中性
  if (!dir && tradeType && NEUTRAL_TRADE_TYPE_RE.test(tradeType)) {
    return { kind: "neutral", reason: `neutral_trade_type:${tradeType}` };
  }

  // 4) 明确支出 / 收入
  if (dir) {
    if (EXPENSE_DIRECTION_RE.test(dir)) return { kind: "expense", reason: null };
    if (INCOME_DIRECTION_RE.test(dir)) return { kind: "income", reason: null };
  }

  if (tradeType) {
    if (NEUTRAL_TRADE_TYPE_RE.test(tradeType)) {
      return { kind: "neutral", reason: `neutral_trade_type:${tradeType}` };
    }
    if (EXPENSE_DIRECTION_RE.test(tradeType)) return { kind: "expense", reason: null };
    if (INCOME_DIRECTION_RE.test(tradeType)) return { kind: "income", reason: null };
  }

  // 5) 银行等无方向列账单：按金额正负号判断
  if (input.rawSign < 0) return { kind: "expense", reason: null };
  if (input.rawSign > 0) return { kind: "income", reason: null };

  return { kind: "neutral", reason: "unknown_direction" };
}

function sha1Hex(value: string): string {
  return crypto.createHash("sha1").update(value).digest("hex");
}

function cleanOrderNo(raw: string): string | null {
  const cleaned = raw.trim().replace(/^'+/, "").replace(/\s+/g, "");
  if (!cleaned || cleaned === "/" || cleaned === "-" || cleaned === "--") return null;
  return cleaned.slice(0, 96);
}

function normalizeHashPart(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function buildNote(name: string, remark: string, payee: string, paymentMethod: string, refundCents: number): string {
  const parts: string[] = [];
  if (name && name !== "/") parts.push(name);
  if (remark && remark !== "/" && remark !== name) parts.push(remark);
  if (parts.length === 0 && payee && payee !== "/") parts.push(payee);
  let note = parts.join(" · ");
  if (paymentMethod && paymentMethod !== "/" && !note.includes(paymentMethod)) {
    note = note ? `${note} [${paymentMethod}]` : `[${paymentMethod}]`;
  }
  if (refundCents > 0) {
    const refundYuan = (refundCents / 100).toFixed(2);
    note = note ? `${note} (已退¥${refundYuan})` : `(已退¥${refundYuan})`;
  }
  return note.slice(0, 2000);
}

// ---------------------------------------------------------------------------
// Main parser entry
// ---------------------------------------------------------------------------

export async function parseBillBuffer(buffer: Buffer, options: ParseBillOptions): Promise<ParsedBillDocument> {
  // 银行 PDF 对账单与 ZIP 批量 PDF 对账单（Issue #956）
  if (isPdfBuffer(buffer, options.filename) || isZipArchiveFilename(options.filename)) {
    const bundle = await parsePdfStatementBundle(buffer, {
      filename: options.filename,
      accountRefOverride: options.accountRefOverride,
    });
    const source: BillSource =
      options.sourceHint && options.sourceHint !== "auto" ? options.sourceHint : bundle.source;

    const rows: ParsedBillRow[] = [];
    let seq = 0;
    for (const stmt of bundle.statements) {
      for (const row of stmt.rows) {
        seq += 1;
        const type: "expense" | "adjustment" =
          row.kind === "repayment" || row.kind === "refund" ? "adjustment" : "expense";
        const suffix =
          row.currency && row.currency !== "CN" && row.originalAmountRaw
            ? ` [${row.originalAmountRaw} ${row.currency}]`
            : "";
        const kindTag =
          row.kind === "repayment"
            ? "[信用卡还款] "
            : row.kind === "refund"
              ? "[账单退款] "
              : row.kind === "installment"
                ? "[分期] "
                : row.kind === "fee"
                  ? "[费用/利息] "
                  : "";
        rows.push({
          rowIndex: seq,
          status: "import",
          reason: null,
          type,
          amountCents: row.amountCents,
          amountGrossCents: null,
          refundCents: 0,
          occurredOn: row.occurredOn,
          paidAt: row.occurredOn,
          payee: row.payee,
          note: `${kindTag}${row.description}${suffix}`.slice(0, 2000),
          orderNo: null,
          externalId: row.externalId,
          timeAmountHash: row.timeAmountHash,
          importHash: row.importHash,
          rawDirection: row.section,
          rawStatus: row.kind,
          tradeType: row.section,
          paymentMethod: stmt.accountLabel,
          categoryHint: "",
          statementKind: row.kind,
          statementSection: row.section,
          statementMonth: row.statementMonth,
        });
      }
    }

    return {
      source,
      encoding: bundle.encoding,
      accountRef: bundle.accountRef,
      accountLabel: bundle.accountLabel,
      headerRowIndex: 0,
      headers: ["交易日", "记账日", "交易摘要", "人民币金额", "卡号末四位", "交易地金额"],
      mapping: { date: 0, dateAlt: 1, name: 2, amount: 3 },
      totalDataRows: rows.length,
      rows,
      isCreditCardStatement: true,
      pdfStatements: bundle.statements,
      parseWarnings: bundle.warnings,
    };
  }

  let matrix: string[][];
  let encoding: BillEncoding;

  if (isXlsxBuffer(buffer, options.filename)) {
    matrix = await parseXlsxMatrix(buffer);
    encoding = "xlsx";
  } else {
    const decoded = decodeTextBuffer(buffer);
    encoding = decoded.encoding;
    matrix = parseCsvMatrix(decoded.text);
  }

  const headerRowIndex = detectHeaderRow(matrix);
  if (headerRowIndex < 0) {
    throw new Error("Could not detect bill header row");
  }

  const preamble = matrix
    .slice(0, headerRowIndex)
    .map((r) => r.filter(Boolean).join(" "))
    .filter(Boolean);
  const headers = matrix[headerRowIndex] ?? [];
  const mapping = autoDetectMapping(headers);

  const detectedSource = detectSource(preamble, headers, options.filename);
  const source: BillSource =
    options.sourceHint && options.sourceHint !== "auto" ? options.sourceHint : detectedSource;

  const extracted = extractAccountRef(preamble, source);
  const accountRef = (options.accountRefOverride?.trim() || extracted.accountRef).slice(0, 64);
  const accountLabel = accountRef && options.accountRefOverride?.trim()
    ? `${extracted.accountLabel.split(" (")[0]} (${accountRef})`
    : extracted.accountLabel;

  const dataRows = matrix.slice(headerRowIndex + 1);
  const seenExternalIds = new Map<string, number>();
  const rows: ParsedBillRow[] = [];

  for (let i = 0; i < dataRows.length; i += 1) {
    const rawRow = dataRows[i];
    if (!rawRow || isFooterRow(rawRow)) continue;

    const pick = (field: MappingField): string => {
      const idx = mapping[field];
      return idx !== undefined && idx < rawRow.length ? (rawRow[idx] ?? "").trim() : "";
    };

    const rawDate = pick("date") || pick("dateAlt");
    const rawAmount = pick("amount");
    const rawDirection = pick("direction");
    const rawStatus = pick("status");
    const tradeType = pick("tradeType");
    const payee = pick("payee") === "/" ? "" : pick("payee").slice(0, 200);
    const name = pick("name");
    const remark = pick("remark");
    const paymentMethod = pick("paymentMethod");
    const categoryHint = pick("category");
    const orderNo = cleanOrderNo(pick("orderNo"));

    const ts = normalizeTimestamp(rawDate);
    const amt = parseAmountWithRefund(rawAmount);

    if (!ts || !amt) {
      rows.push({
        rowIndex: headerRowIndex + 2 + i,
        status: "invalid",
        reason: !ts ? "invalid_date" : "invalid_amount",
        type: null,
        amountCents: 0,
        amountGrossCents: amt ? amt.grossCents : null,
        refundCents: amt ? amt.refundCents : 0,
        occurredOn: ts?.occurredOn ?? null,
        paidAt: ts?.paidAt ?? null,
        payee,
        note: buildNote(name, remark, payee, paymentMethod, 0),
        orderNo,
        externalId: null,
        timeAmountHash: null,
        importHash: null,
        rawDirection,
        rawStatus,
        tradeType,
        paymentMethod,
        categoryHint,
      });
      continue;
    }

    if (amt.fullyRefunded || amt.netCents === 0) {
      rows.push({
        rowIndex: headerRowIndex + 2 + i,
        status: "neutral",
        reason: amt.fullyRefunded ? "fully_refunded" : "zero_amount",
        type: null,
        amountCents: 0,
        amountGrossCents: amt.grossCents,
        refundCents: amt.refundCents,
        occurredOn: ts.occurredOn,
        paidAt: ts.paidAt,
        payee,
        note: buildNote(name, remark, payee, paymentMethod, amt.refundCents),
        orderNo,
        externalId: null,
        timeAmountHash: null,
        importHash: null,
        rawDirection,
        rawStatus,
        tradeType,
        paymentMethod,
        categoryHint,
      });
      continue;
    }

    const dir = normalizeDirection({
      rawDirection,
      rawStatus,
      tradeType,
      rawSign: amt.rawSign,
    });

    const note = buildNote(name, remark, payee, paymentMethod, amt.refundCents);

    if (dir.kind === "neutral") {
      rows.push({
        rowIndex: headerRowIndex + 2 + i,
        status: "neutral",
        reason: dir.reason,
        type: null,
        amountCents: amt.netCents,
        amountGrossCents: amt.refundCents > 0 ? amt.grossCents : null,
        refundCents: amt.refundCents,
        occurredOn: ts.occurredOn,
        paidAt: ts.paidAt,
        payee,
        note,
        orderNo,
        externalId: null,
        timeAmountHash: null,
        importHash: null,
        rawDirection,
        rawStatus,
        tradeType,
        paymentMethod,
        categoryHint,
      });
      continue;
    }

    // 三层去重指纹（均带入 accountRef 隔离多账号转账，防止 Pitfall A）
    const scopeRef = accountRef || "-";
    const isRefundLine = dir.kind === "income" && (/退款/.test(rawStatus) || /退款/.test(tradeType) || /退款/.test(name));
    let externalId: string | null = null;
    if (orderNo) {
      const baseExt = `${source}:${scopeRef}:${orderNo}${isRefundLine ? ":refund" : ""}`;
      const count = (seenExternalIds.get(baseExt) ?? 0) + 1;
      seenExternalIds.set(baseExt, count);
      externalId = count === 1 ? baseExt : `${baseExt}#${count}`;
    }

    const timeAmountHash = sha1Hex(`t1|${scopeRef}|${ts.paidAt}|${amt.netCents}`);
    const importHash = sha1Hex(
      `h1|${source}|${scopeRef}|${ts.paidAt}|${amt.netCents}|${normalizeHashPart(payee || name)}`,
    );

    rows.push({
      rowIndex: headerRowIndex + 2 + i,
      status: "import",
      reason: null,
      type: dir.kind,
      amountCents: amt.netCents,
      amountGrossCents: amt.refundCents > 0 ? amt.grossCents : null,
      refundCents: amt.refundCents,
      occurredOn: ts.occurredOn,
      paidAt: ts.paidAt,
      payee,
      note,
      orderNo,
      externalId,
      timeAmountHash,
      importHash,
      rawDirection,
      rawStatus,
      tradeType,
      paymentMethod,
      categoryHint,
    });
  }

  return {
    source,
    encoding,
    accountRef,
    accountLabel,
    headerRowIndex,
    headers,
    mapping,
    totalDataRows: rows.length,
    rows,
  };
}
