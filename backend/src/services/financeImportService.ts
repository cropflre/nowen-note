/**
 * 财务中心 · 账单导入服务层（Issue #950）。
 *
 * - 预览不落库；提交在单事务内原子写入批次 + 流水 + 账号绑定；
 * - 原始账单 gzip 压缩留底，支持原样下载；
 * - 支持按批次一键撤销（软删该批次流水、余额自动回滚、externalId 部分唯一索引自动释放以便重导）；
 * - 严格按 userId 隔离，跨用户访问一律 404；不写任何账单内容日志。
 */
import crypto from "node:crypto";
import zlib from "node:zlib";
import type Database from "better-sqlite3";
import {
  parseBillBuffer,
  type BillEncoding,
  type BillSource,
  type ColumnMapping,
  type ParsedBillDocument,
  type ParsedBillRow,
} from "../lib/financeBillImporter.js";
import { timeKeyFromTimestamp } from "../lib/financeMath.js";
import { FinanceError, FinanceService } from "./financeService.js";

export const MAX_IMPORT_FILE_BYTES = 15 * 1024 * 1024;
const PREVIEW_ROW_LIMIT = 200;

export type DuplicateLayer = "externalId" | "timeAmountHash" | "importHash" | null;

export interface ImportPreviewRow {
  rowIndex: number;
  action: "import" | "duplicate" | "neutral" | "invalid";
  duplicateLayer: DuplicateLayer;
  reason: string | null;
  type: "expense" | "income" | null;
  amountCents: number;
  amountGrossCents: number | null;
  refundCents: number;
  occurredOn: string | null;
  paidAt: string | null;
  payee: string;
  note: string;
  externalId: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categoryHint: string;
}

export interface ImportPreviewResult {
  filename: string;
  fileSha256: string;
  fileSize: number;
  source: BillSource;
  encoding: BillEncoding;
  accountRef: string;
  accountLabel: string;
  suggestedAccountId: string | null;
  suggestedAccountName: string | null;
  duplicateFileBatchId: string | null;
  headers: string[];
  mapping: ColumnMapping;
  summary: {
    totalRows: number;
    importCount: number;
    duplicateCount: number;
    neutralCount: number;
    invalidCount: number;
    expenseCents: number;
    incomeCents: number;
  };
  previewTruncated: boolean;
  rows: ImportPreviewRow[];
}

export interface ImportBatchPublic {
  id: string;
  source: string;
  filename: string;
  encoding: string;
  fileSha256: string;
  rawFileSize: number;
  hasRawFile: boolean;
  accountId: string | null;
  accountName: string | null;
  accountRef: string;
  totalRows: number;
  importedCount: number;
  skippedDuplicateCount: number;
  skippedNeutralCount: number;
  skippedInvalidCount: number;
  status: "committed" | "reverted";
  createdAt: string;
  revertedAt: string | null;
}

export interface ImportRequestInput {
  filename: string;
  buffer: Buffer;
  source?: string;
  accountId?: string | null;
  accountRef?: string;
  autoCreateAccount?: boolean;
  accountName?: string;
}

interface BatchDbRow {
  id: string;
  userId: string;
  source: string;
  filename: string;
  encoding: string;
  fileSha256: string;
  rawFileGzip: Buffer | null;
  rawFileSize: number;
  accountId: string | null;
  accountName: string | null;
  accountRef: string;
  totalRows: number;
  importedCount: number;
  skippedDuplicateCount: number;
  skippedNeutralCount: number;
  skippedInvalidCount: number;
  status: "committed" | "reverted";
  createdAt: string;
  revertedAt: string | null;
}

interface CategoryLite {
  id: string;
  kind: "expense" | "income" | "asset";
  name: string;
  systemKey: string | null;
}

const VALID_SOURCES = new Set<string>(["auto", "alipay", "wechat", "jd", "cmb", "bank", "generic"]);

const EXPENSE_CATEGORY_HINTS: Array<{ systemKey: string; pattern: RegExp }> = [
  { systemKey: "food", pattern: /餐饮|美食|外卖|食品|买菜|生鲜|零食|奶茶|咖啡|美团|饿了么|肯德基|麦当劳|星巴克|瑞幸/i },
  { systemKey: "transport", pattern: /交通|出行|打车|滴滴|地铁|公交|高铁|铁路|12306|航空|机票|停车|加油|充电|高速|etc/i },
  { systemKey: "shopping", pattern: /购物|百货|服饰|装扮|日用|商超|超市|京东|淘宝|天猫|拼多多|盒马|山姆/i },
  { systemKey: "housing", pattern: /居住|房租|物业|水电|燃气|电费|水费|宽带|话费|通讯|充值缴费|家政/i },
  { systemKey: "entertainment", pattern: /娱乐|休闲|电影|演出|游戏|会员|视频|音乐|旅游|酒店|运动|健身/i },
  { systemKey: "medical", pattern: /医疗|健康|医院|药房|买药|体检|挂号/i },
  { systemKey: "education", pattern: /教育|培训|书籍|图书|课程|考试|学习/i },
  { systemKey: "digital", pattern: /数码|电器|电子|手机|电脑|苹果|apple|cloud|云服务|软件|域名|服务器/i },
];

const INCOME_CATEGORY_HINTS: Array<{ systemKey: string; pattern: RegExp }> = [
  { systemKey: "salary", pattern: /工资|薪资|薪酬|代发/i },
  { systemKey: "bonus", pattern: /奖金|年终|补贴|红包|报销/i },
  { systemKey: "investment", pattern: /理财|收益|利息|分红|基金/i },
  { systemKey: "resale", pattern: /闲鱼|转转|二手|变现|退款/i },
];

function sanitizeFilename(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "bill.csv";
  const cleaned = base.replace(/[\x00-\x1f\x7f"<>|:*?]/g, "_").trim();
  return (cleaned || "bill.csv").slice(0, 180);
}

function normalizeSourceHint(raw: string | undefined): BillSource | "auto" {
  if (!raw || !raw.trim()) return "auto";
  const lowered = raw.trim().toLowerCase();
  if (!VALID_SOURCES.has(lowered)) {
    throw new FinanceError(400, "BAD_REQUEST", `Unsupported bill source: ${raw}`);
  }
  return lowered as BillSource | "auto";
}

function defaultAccountTypeForSource(source: BillSource): "ewallet" | "bank" | "other" {
  if (source === "alipay" || source === "wechat" || source === "jd") return "ewallet";
  if (source === "cmb" || source === "bank") return "bank";
  return "other";
}

function nowIso(): string {
  return new Date().toISOString();
}

export class FinanceImportService {
  constructor(private readonly db: Database.Database, private readonly userId: string) {}

  private loadCategories(): CategoryLite[] {
    const finance = new FinanceService(this.db, this.userId);
    finance.ensureDefaultCategories();
    return this.db.prepare(
      "SELECT id, kind, name, systemKey FROM finance_categories WHERE userId = ? AND deletedAt IS NULL",
    ).all(this.userId) as CategoryLite[];
  }

  private matchCategory(
    row: ParsedBillRow,
    categories: CategoryLite[],
  ): { categoryId: string | null; categoryName: string | null } {
    if (!row.type) return { categoryId: null, categoryName: null };
    const candidates = categories.filter((c) => c.kind === row.type);
    if (candidates.length === 0) return { categoryId: null, categoryName: null };

    const hint = row.categoryHint.trim();
    if (hint) {
      const exact = candidates.find((c) => c.name === hint || hint.includes(c.name) || c.name.includes(hint));
      if (exact) return { categoryId: exact.id, categoryName: exact.name };
    }

    const haystack = `${hint} ${row.payee} ${row.note} ${row.tradeType}`;
    const rules = row.type === "expense" ? EXPENSE_CATEGORY_HINTS : INCOME_CATEGORY_HINTS;
    for (const rule of rules) {
      if (rule.pattern.test(haystack)) {
        const matched = candidates.find((c) => c.systemKey === rule.systemKey);
        if (matched) return { categoryId: matched.id, categoryName: matched.name };
      }
    }
    return { categoryId: null, categoryName: null };
  }

  private lookupBoundAccount(source: BillSource, accountRef: string): { id: string; name: string } | null {
    if (!accountRef) return null;
    const row = this.db.prepare(`
      SELECT a.id, a.name
      FROM finance_import_account_bindings b
      JOIN finance_accounts a ON a.id = b.accountId AND a.userId = b.userId AND a.deletedAt IS NULL
      WHERE b.userId = ? AND b.source = ? AND b.accountRef = ?
    `).get(this.userId, source, accountRef) as { id: string; name: string } | undefined;
    return row ?? null;
  }

  private loadExistingHashes(): {
    externalIds: Set<string>;
    timeAmountHashes: Set<string>;
    importHashes: Set<string>;
  } {
    const rows = this.db.prepare(`
      SELECT externalId, timeAmountHash, importHash
      FROM finance_transactions
      WHERE userId = ? AND deletedAt IS NULL
        AND (externalId IS NOT NULL OR timeAmountHash IS NOT NULL OR importHash IS NOT NULL)
    `).all(this.userId) as Array<{
      externalId: string | null;
      timeAmountHash: string | null;
      importHash: string | null;
    }>;

    const externalIds = new Set<string>();
    const timeAmountHashes = new Set<string>();
    const importHashes = new Set<string>();
    for (const r of rows) {
      if (r.externalId) externalIds.add(r.externalId);
      if (r.timeAmountHash) timeAmountHashes.add(r.timeAmountHash);
      if (r.importHash) importHashes.add(r.importHash);
    }
    return { externalIds, timeAmountHashes, importHashes };
  }

  private async parseAndEvaluate(input: ImportRequestInput): Promise<{
    filename: string;
    fileSha256: string;
    parsed: ParsedBillDocument;
    evaluated: Array<{ parsed: ParsedBillRow; preview: ImportPreviewRow }>;
    summary: ImportPreviewResult["summary"];
    suggestedAccount: { id: string; name: string } | null;
    duplicateFileBatchId: string | null;
  }> {
    if (!input.buffer || input.buffer.length === 0) {
      throw new FinanceError(400, "EMPTY_FILE", "Uploaded bill file is empty");
    }
    if (input.buffer.length > MAX_IMPORT_FILE_BYTES) {
      throw new FinanceError(400, "FILE_TOO_LARGE", "Bill file exceeds 15MB limit");
    }

    const filename = sanitizeFilename(input.filename);
    const sourceHint = normalizeSourceHint(input.source);
    const fileSha256 = crypto.createHash("sha256").update(input.buffer).digest("hex");

    let parsed: ParsedBillDocument;
    try {
      parsed = await parseBillBuffer(input.buffer, {
        filename,
        sourceHint,
        accountRefOverride: input.accountRef,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to parse bill file";
      throw new FinanceError(400, "PARSE_ERROR", msg);
    }

    const categories = this.loadCategories();
    const existing = this.loadExistingHashes();
    const batchExternalIds = new Set<string>();

    const evaluated: Array<{ parsed: ParsedBillRow; preview: ImportPreviewRow }> = [];
    const summary: ImportPreviewResult["summary"] = {
      totalRows: parsed.rows.length,
      importCount: 0,
      duplicateCount: 0,
      neutralCount: 0,
      invalidCount: 0,
      expenseCents: 0,
      incomeCents: 0,
    };

    for (const row of parsed.rows) {
      if (row.status === "invalid") {
        summary.invalidCount += 1;
        evaluated.push({
          parsed: row,
          preview: {
            rowIndex: row.rowIndex,
            action: "invalid",
            duplicateLayer: null,
            reason: row.reason,
            type: null,
            amountCents: 0,
            amountGrossCents: row.amountGrossCents,
            refundCents: row.refundCents,
            occurredOn: row.occurredOn,
            paidAt: row.paidAt,
            payee: row.payee,
            note: row.note,
            externalId: null,
            categoryId: null,
            categoryName: null,
            categoryHint: row.categoryHint,
          },
        });
        continue;
      }

      if (row.status === "neutral") {
        summary.neutralCount += 1;
        evaluated.push({
          parsed: row,
          preview: {
            rowIndex: row.rowIndex,
            action: "neutral",
            duplicateLayer: null,
            reason: row.reason,
            type: null,
            amountCents: row.amountCents,
            amountGrossCents: row.amountGrossCents,
            refundCents: row.refundCents,
            occurredOn: row.occurredOn,
            paidAt: row.paidAt,
            payee: row.payee,
            note: row.note,
            externalId: null,
            categoryId: null,
            categoryName: null,
            categoryHint: row.categoryHint,
          },
        });
        continue;
      }

      // 三层去重检查（只与历史库查重，不误杀同批次同秒无单号多笔消费）
      let duplicateLayer: DuplicateLayer = null;
      if (row.externalId) {
        if (existing.externalIds.has(row.externalId) || batchExternalIds.has(row.externalId)) {
          duplicateLayer = "externalId";
        }
      } else {
        const hasPreciseTime = Boolean(row.paidAt && row.paidAt.includes(":"));
        if (hasPreciseTime && row.timeAmountHash && existing.timeAmountHashes.has(row.timeAmountHash)) {
          duplicateLayer = "timeAmountHash";
        } else if (row.importHash && existing.importHashes.has(row.importHash)) {
          duplicateLayer = "importHash";
        }
      }

      const cat = this.matchCategory(row, categories);

      if (duplicateLayer) {
        summary.duplicateCount += 1;
        evaluated.push({
          parsed: row,
          preview: {
            rowIndex: row.rowIndex,
            action: "duplicate",
            duplicateLayer,
            reason: `duplicate:${duplicateLayer}`,
            type: row.type,
            amountCents: row.amountCents,
            amountGrossCents: row.amountGrossCents,
            refundCents: row.refundCents,
            occurredOn: row.occurredOn,
            paidAt: row.paidAt,
            payee: row.payee,
            note: row.note,
            externalId: row.externalId,
            categoryId: cat.categoryId,
            categoryName: cat.categoryName,
            categoryHint: row.categoryHint,
          },
        });
        continue;
      }

      if (row.externalId) batchExternalIds.add(row.externalId);
      summary.importCount += 1;
      if (row.type === "expense") summary.expenseCents += row.amountCents;
      if (row.type === "income") summary.incomeCents += row.amountCents;

      evaluated.push({
        parsed: row,
        preview: {
          rowIndex: row.rowIndex,
          action: "import",
          duplicateLayer: null,
          reason: null,
          type: row.type,
          amountCents: row.amountCents,
          amountGrossCents: row.amountGrossCents,
          refundCents: row.refundCents,
          occurredOn: row.occurredOn,
          paidAt: row.paidAt,
          payee: row.payee,
          note: row.note,
          externalId: row.externalId,
          categoryId: cat.categoryId,
          categoryName: cat.categoryName,
          categoryHint: row.categoryHint,
        },
      });
    }

    const suggestedAccount = this.lookupBoundAccount(parsed.source, parsed.accountRef);
    const dupFile = this.db.prepare(
      "SELECT id FROM finance_import_batches WHERE userId = ? AND fileSha256 = ? AND status = 'committed' ORDER BY createdAt DESC LIMIT 1",
    ).get(this.userId, fileSha256) as { id: string } | undefined;

    return {
      filename,
      fileSha256,
      parsed,
      evaluated,
      summary,
      suggestedAccount,
      duplicateFileBatchId: dupFile?.id ?? null,
    };
  }

  async previewImport(input: ImportRequestInput): Promise<ImportPreviewResult> {
    const result = await this.parseAndEvaluate(input);
    return {
      filename: result.filename,
      fileSha256: result.fileSha256,
      fileSize: input.buffer.length,
      source: result.parsed.source,
      encoding: result.parsed.encoding,
      accountRef: result.parsed.accountRef,
      accountLabel: result.parsed.accountLabel,
      suggestedAccountId: result.suggestedAccount?.id ?? null,
      suggestedAccountName: result.suggestedAccount?.name ?? null,
      duplicateFileBatchId: result.duplicateFileBatchId,
      headers: result.parsed.headers,
      mapping: result.parsed.mapping,
      summary: result.summary,
      previewTruncated: result.evaluated.length > PREVIEW_ROW_LIMIT,
      rows: result.evaluated.slice(0, PREVIEW_ROW_LIMIT).map((e) => e.preview),
    };
  }

  async commitImport(input: ImportRequestInput): Promise<{
    batch: ImportBatchPublic;
    account: { id: string; name: string; created: boolean };
    summary: ImportPreviewResult["summary"];
  }> {
    const result = await this.parseAndEvaluate(input);
    const rawFileGzip = zlib.gzipSync(input.buffer, { level: 6 });

    return this.db.transaction(() => {
      const finance = new FinanceService(this.db, this.userId);
      let accountId = input.accountId?.trim() || result.suggestedAccount?.id || "";
      let accountName = result.suggestedAccount?.name ?? "";
      let accountCreated = false;

      if (accountId) {
        const owned = this.db.prepare(
          "SELECT id, name FROM finance_accounts WHERE id = ? AND userId = ? AND deletedAt IS NULL",
        ).get(accountId, this.userId) as { id: string; name: string } | undefined;
        if (!owned) {
          throw new FinanceError(404, "NOT_FOUND", "Account not found");
        }
        accountName = owned.name;
      } else if (input.autoCreateAccount) {
        const name = (input.accountName?.trim() || result.parsed.accountLabel).slice(0, 60);
        const created = finance.createAccount({
          name,
          type: defaultAccountTypeForSource(result.parsed.source),
          initialBalanceCents: 0,
        });
        accountId = created.id;
        accountName = created.name;
        accountCreated = true;
      } else {
        throw new FinanceError(400, "ACCOUNT_REQUIRED", "accountId is required or set autoCreateAccount=true");
      }

      if (result.parsed.accountRef) {
        this.db.prepare(`
          INSERT INTO finance_import_account_bindings (userId, source, accountRef, accountId, updatedAt)
          VALUES (?, ?, ?, ?, datetime('now'))
          ON CONFLICT(userId, source, accountRef) DO UPDATE SET
            accountId = excluded.accountId,
            updatedAt = datetime('now')
        `).run(this.userId, result.parsed.source, result.parsed.accountRef, accountId);
      }

      const batchId = crypto.randomUUID();
      this.db.prepare(`
        INSERT INTO finance_import_batches (
          id, userId, source, filename, encoding, fileSha256, rawFileGzip, rawFileSize,
          accountId, accountRef, totalRows, importedCount, skippedDuplicateCount,
          skippedNeutralCount, skippedInvalidCount, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'committed')
      `).run(
        batchId,
        this.userId,
        result.parsed.source,
        result.filename,
        result.parsed.encoding,
        result.fileSha256,
        rawFileGzip,
        input.buffer.length,
        accountId,
        result.parsed.accountRef,
        result.summary.totalRows,
        result.summary.importCount,
        result.summary.duplicateCount,
        result.summary.neutralCount,
        result.summary.invalidCount,
      );

      const insertTx = this.db.prepare(`
        INSERT INTO finance_transactions (
          id, userId, type, amountCents, categoryId, accountId, occurredOn, occurredTime, note, tagsJson,
          externalId, payee, source, importBatchId, importHash, timeAmountHash,
          amountGrossCents, refundCents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const item of result.evaluated) {
        if (item.preview.action !== "import" || !item.parsed.type || !item.parsed.occurredOn) continue;
        insertTx.run(
          crypto.randomUUID(),
          this.userId,
          item.parsed.type,
          item.parsed.amountCents,
          item.preview.categoryId,
          accountId,
          item.parsed.occurredOn,
          timeKeyFromTimestamp(item.parsed.paidAt),
          item.parsed.note,
          item.parsed.externalId,
          item.parsed.payee,
          result.parsed.source,
          batchId,
          item.parsed.importHash,
          item.parsed.timeAmountHash,
          item.parsed.amountGrossCents,
          item.parsed.refundCents,
        );
      }

      const batch = this.getBatch(batchId);
      return {
        batch,
        account: { id: accountId, name: accountName, created: accountCreated },
        summary: result.summary,
      };
    })();
  }

  private getBatchRow(id: string): BatchDbRow {
    const row = this.db.prepare(`
      SELECT b.*, a.name AS accountName
      FROM finance_import_batches b
      LEFT JOIN finance_accounts a ON a.id = b.accountId AND a.userId = b.userId
      WHERE b.id = ? AND b.userId = ?
    `).get(id, this.userId) as BatchDbRow | undefined;
    if (!row) throw new FinanceError(404, "NOT_FOUND", "Import batch not found");
    return row;
  }

  getBatch(id: string): ImportBatchPublic {
    return publicBatch(this.getBatchRow(id));
  }

  listBatches(): ImportBatchPublic[] {
    const rows = this.db.prepare(`
      SELECT b.id, b.userId, b.source, b.filename, b.encoding, b.fileSha256,
             CASE WHEN b.rawFileGzip IS NOT NULL THEN 1 ELSE 0 END AS hasRawFlag,
             b.rawFileSize, b.accountId, a.name AS accountName, b.accountRef,
             b.totalRows, b.importedCount, b.skippedDuplicateCount, b.skippedNeutralCount,
             b.skippedInvalidCount, b.status, b.createdAt, b.revertedAt
      FROM finance_import_batches b
      LEFT JOIN finance_accounts a ON a.id = b.accountId AND a.userId = b.userId
      WHERE b.userId = ?
      ORDER BY b.createdAt DESC, b.id DESC
      LIMIT 200
    `).all(this.userId) as Array<Omit<BatchDbRow, "rawFileGzip"> & { hasRawFlag: number }>;

    return rows.map((r) => ({
      id: r.id,
      source: r.source,
      filename: r.filename,
      encoding: r.encoding,
      fileSha256: r.fileSha256,
      rawFileSize: r.rawFileSize,
      hasRawFile: r.hasRawFlag === 1,
      accountId: r.accountId,
      accountName: r.accountName ?? null,
      accountRef: r.accountRef,
      totalRows: r.totalRows,
      importedCount: r.importedCount,
      skippedDuplicateCount: r.skippedDuplicateCount,
      skippedNeutralCount: r.skippedNeutralCount,
      skippedInvalidCount: r.skippedInvalidCount,
      status: r.status,
      createdAt: r.createdAt,
      revertedAt: r.revertedAt,
    }));
  }

  getBatchRawFile(id: string): { filename: string; buffer: Buffer; contentType: string } {
    const row = this.getBatchRow(id);
    if (!row.rawFileGzip) {
      throw new FinanceError(404, "RAW_FILE_NOT_FOUND", "Original file is not stored for this batch");
    }
    const buffer = zlib.gunzipSync(row.rawFileGzip);
    const isXlsx = row.filename.toLowerCase().endsWith(".xlsx") || row.encoding === "xlsx";
    return {
      filename: row.filename,
      buffer,
      contentType: isXlsx
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "text/csv; charset=utf-8",
    };
  }

  revertBatch(id: string): { batch: ImportBatchPublic; revertedTransactionCount: number } {
    return this.db.transaction(() => {
      const row = this.getBatchRow(id);
      if (row.status === "reverted") {
        throw new FinanceError(409, "ALREADY_REVERTED", "Import batch has already been reverted");
      }
      const ts = nowIso();
      const info = this.db.prepare(`
        UPDATE finance_transactions
        SET deletedAt = ?, updatedAt = datetime('now')
        WHERE userId = ? AND importBatchId = ? AND deletedAt IS NULL
      `).run(ts, this.userId, id);

      this.db.prepare(`
        UPDATE finance_import_batches
        SET status = 'reverted', revertedAt = ?
        WHERE id = ? AND userId = ?
      `).run(ts, id, this.userId);

      return {
        batch: this.getBatch(id),
        revertedTransactionCount: info.changes,
      };
    })();
  }
}

function publicBatch(row: BatchDbRow): ImportBatchPublic {
  return {
    id: row.id,
    source: row.source,
    filename: row.filename,
    encoding: row.encoding,
    fileSha256: row.fileSha256,
    rawFileSize: row.rawFileSize,
    hasRawFile: Boolean(row.rawFileGzip),
    accountId: row.accountId,
    accountName: row.accountName ?? null,
    accountRef: row.accountRef,
    totalRows: row.totalRows,
    importedCount: row.importedCount,
    skippedDuplicateCount: row.skippedDuplicateCount,
    skippedNeutralCount: row.skippedNeutralCount,
    skippedInvalidCount: row.skippedInvalidCount,
    status: row.status,
    createdAt: row.createdAt,
    revertedAt: row.revertedAt,
  };
}
