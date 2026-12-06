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
import {
  reconcileStatements,
  type PreviousStatementAnchor,
  type StatementReconciliationReport,
  type StatementTransactionKind,
} from "../lib/financePdfStatementImporter.js";
import { FinanceError, FinanceService } from "./financeService.js";

export const MAX_IMPORT_FILE_BYTES = 15 * 1024 * 1024;
const PREVIEW_ROW_LIMIT = 200;

export type DuplicateLayer = "externalId" | "timeAmountHash" | "importHash" | null;

export interface ImportPreviewRow {
  rowIndex: number;
  action: "import" | "refund_offset" | "duplicate" | "neutral" | "invalid";
  duplicateLayer: DuplicateLayer;
  reason: string | null;
  type: "expense" | "income" | "adjustment" | null;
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
  statementKind?: StatementTransactionKind;
  matchedExpenseDate?: string | null;
  matchedExpensePayee?: string | null;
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
    adjustmentCents: number;
    refundOffsetCount: number;
    repaymentCount: number;
  };
  statementReconciliation: StatementReconciliationReport | null;
  previewTruncated: boolean;
  rows: ImportPreviewRow[];
}

export interface StatementSummaryPublic {
  id: string;
  batchId: string;
  accountId: string;
  accountName: string | null;
  source: string;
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
  reconciledDiffCents: number;
  reconcileStatus: "passed" | "warn" | "failed";
  fileSha256: string;
  createdAt: string;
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
  applyInitialBalance?: boolean;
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

function defaultAccountTypeForSource(
  source: BillSource,
  isCreditCardStatement = false,
): "ewallet" | "bank" | "credit" | "other" {
  if (isCreditCardStatement) return "credit";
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
    if (!row.type || row.type === "adjustment") return { categoryId: null, categoryName: null };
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

    // 已被有效退款冲减的原消费与退款自身也视为已导入，防止重复上传同份 PDF 账单时重复写入或重复冲减
    const matchedRows = this.db.prepare(`
      SELECT m.refundExternalId, t.externalId AS targetExternalId
      FROM finance_import_refund_matches m
      LEFT JOIN finance_transactions t ON t.id = m.targetTransactionId AND t.userId = m.userId
      WHERE m.userId = ? AND m.revertedAt IS NULL
    `).all(this.userId) as Array<{ refundExternalId: string | null; targetExternalId: string | null }>;
    for (const r of matchedRows) {
      if (r.refundExternalId) externalIds.add(r.refundExternalId);
      if (r.targetExternalId) externalIds.add(r.targetExternalId);
    }

    return { externalIds, timeAmountHashes, importHashes };
  }

  private loadPreviousStatementAnchors(accountId: string | null): PreviousStatementAnchor[] {
    if (!accountId) return [];
    return this.db.prepare(`
      SELECT stmtMonth, newBalanceCents
      FROM finance_import_statement_summaries
      WHERE userId = ? AND accountId = ? AND deletedAt IS NULL
      ORDER BY stmtMonth ASC, createdAt ASC
    `).all(this.userId, accountId) as PreviousStatementAnchor[];
  }

  private loadOpenExpensesForAccount(accountId: string | null): Array<{
    id: string;
    occurredOn: string;
    amountCents: number;
    payee: string;
    note: string;
  }> {
    if (!accountId) return [];
    return this.db.prepare(`
      SELECT id, occurredOn, amountCents, payee, note
      FROM finance_transactions
      WHERE userId = ? AND accountId = ? AND type = 'expense' AND deletedAt IS NULL AND refundCents = 0
      ORDER BY occurredOn DESC, createdAt DESC
    `).all(this.userId, accountId) as Array<{
      id: string;
      occurredOn: string;
      amountCents: number;
      payee: string;
      note: string;
    }>;
  }

  private async parseAndEvaluate(input: ImportRequestInput): Promise<{
    filename: string;
    fileSha256: string;
    parsed: ParsedBillDocument;
    evaluated: Array<{
      parsed: ParsedBillRow;
      preview: ImportPreviewRow;
      /** 退款配对目标：正数表示批内 Pass 1 的 rowIndex，字符串表示已存在数据库流水 ID */
      matchedTarget?: { kind: "batch"; rowIndex: number } | { kind: "db"; txId: string };
    }>;
    summary: ImportPreviewResult["summary"];
    suggestedAccount: { id: string; name: string } | null;
    duplicateFileBatchId: string | null;
    statementReconciliation: StatementReconciliationReport | null;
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

    const suggestedAccount = this.lookupBoundAccount(parsed.source, parsed.accountRef);
    const effectiveAccountId = input.accountId?.trim() || suggestedAccount?.id || null;

    const evaluated: Array<{
      parsed: ParsedBillRow;
      preview: ImportPreviewRow;
      matchedTarget?: { kind: "batch"; rowIndex: number } | { kind: "db"; txId: string };
    }> = [];
    const summary: ImportPreviewResult["summary"] = {
      totalRows: parsed.rows.length,
      importCount: 0,
      duplicateCount: 0,
      neutralCount: 0,
      invalidCount: 0,
      expenseCents: 0,
      incomeCents: 0,
      adjustmentCents: 0,
      refundOffsetCount: 0,
      repaymentCount: 0,
    };

    if (parsed.isCreditCardStatement) {
      // 两遍处理（Issue #956 坑 4）：
      // 第一遍：先登记全部正数（消费 / 分期本金与利息 / 费用），建立本批可被退款冲减的候选池；
      // 第二遍：再处理负数（还款记 adjustment；退款优先按同金额+消费日<=退款日冲减原消费，未配对则记 adjustment）。
      interface RefundMatchCandidate {
        kind: "batch" | "db";
        refId: number | string;
        occurredOn: string;
        amountCents: number;
        payee: string;
        note: string;
        used: boolean;
      }

      const candidates: RefundMatchCandidate[] = this.loadOpenExpensesForAccount(effectiveAccountId).map((tx) => ({
        kind: "db",
        refId: tx.id,
        occurredOn: tx.occurredOn,
        amountCents: tx.amountCents,
        payee: tx.payee,
        note: tx.note,
        used: false,
      }));

      const evaluatedByRowIndex = new Map<
        number,
        {
          parsed: ParsedBillRow;
          preview: ImportPreviewRow;
          matchedTarget?: { kind: "batch"; rowIndex: number } | { kind: "db"; txId: string };
        }
      >();

      const positiveRows = parsed.rows.filter(
        (r) => r.statementKind !== "repayment" && r.statementKind !== "refund",
      );
      const negativeRows = parsed.rows.filter(
        (r) => r.statementKind === "repayment" || r.statementKind === "refund",
      );

      // Pass 1: 正数消费 / 分期 / 费用
      for (const row of positiveRows) {
        let duplicateLayer: DuplicateLayer = null;
        if (row.externalId) {
          if (existing.externalIds.has(row.externalId) || batchExternalIds.has(row.externalId)) {
            duplicateLayer = "externalId";
          }
        } else if (row.importHash && existing.importHashes.has(row.importHash)) {
          duplicateLayer = "importHash";
        }

        const cat = this.matchCategory(row, categories);
        if (duplicateLayer) {
          summary.duplicateCount += 1;
          evaluatedByRowIndex.set(row.rowIndex, {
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
              statementKind: row.statementKind,
            },
          });
          continue;
        }

        if (row.externalId) batchExternalIds.add(row.externalId);
        summary.importCount += 1;
        summary.expenseCents += row.amountCents;

        if (row.occurredOn) {
          candidates.push({
            kind: "batch",
            refId: row.rowIndex,
            occurredOn: row.occurredOn,
            amountCents: row.amountCents,
            payee: row.payee,
            note: row.note,
            used: false,
          });
        }

        evaluatedByRowIndex.set(row.rowIndex, {
          parsed: row,
          preview: {
            rowIndex: row.rowIndex,
            action: "import",
            duplicateLayer: null,
            reason: null,
            type: "expense",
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
            statementKind: row.statementKind,
          },
        });
      }

      // Pass 2: 负数还款与退款
      let matchedRefundCount = 0;
      let unmatchedRefundCount = 0;

      const pickRefundCandidate = (refundRow: ParsedBillRow): RefundMatchCandidate | null => {
        if (!refundRow.occurredOn) return null;
        const refundPayee = refundRow.payee.trim().toLowerCase();
        const eligible = candidates.filter(
          (c) => !c.used && c.amountCents === refundRow.amountCents && c.occurredOn <= refundRow.occurredOn!,
        );
        if (eligible.length === 0) return null;

        // 优先商户名吻合，其次距离退款日最近的消费
        eligible.sort((a, b) => {
          const aPayee = a.payee.trim().toLowerCase();
          const bPayee = b.payee.trim().toLowerCase();
          const aMatch =
            refundPayee && aPayee && (aPayee === refundPayee || aPayee.includes(refundPayee) || refundPayee.includes(aPayee))
              ? 1
              : 0;
          const bMatch =
            refundPayee && bPayee && (bPayee === refundPayee || bPayee.includes(refundPayee) || refundPayee.includes(bPayee))
              ? 1
              : 0;
          if (bMatch !== aMatch) return bMatch - aMatch;
          return b.occurredOn.localeCompare(a.occurredOn);
        });
        return eligible[0];
      };

      for (const row of negativeRows) {
        let duplicateLayer: DuplicateLayer = null;
        if (row.externalId) {
          if (existing.externalIds.has(row.externalId) || batchExternalIds.has(row.externalId)) {
            duplicateLayer = "externalId";
          }
        } else if (row.importHash && existing.importHashes.has(row.importHash)) {
          duplicateLayer = "importHash";
        }

        if (duplicateLayer) {
          summary.duplicateCount += 1;
          evaluatedByRowIndex.set(row.rowIndex, {
            parsed: row,
            preview: {
              rowIndex: row.rowIndex,
              action: "duplicate",
              duplicateLayer,
              reason: `duplicate:${duplicateLayer}`,
              type: "adjustment",
              amountCents: row.amountCents,
              amountGrossCents: null,
              refundCents: 0,
              occurredOn: row.occurredOn,
              paidAt: row.paidAt,
              payee: row.payee,
              note: row.note,
              externalId: row.externalId,
              categoryId: null,
              categoryName: null,
              categoryHint: row.categoryHint,
              statementKind: row.statementKind,
            },
          });
          continue;
        }

        if (row.externalId) batchExternalIds.add(row.externalId);

        if (row.statementKind === "refund") {
          const matched = pickRefundCandidate(row);
          if (matched) {
            matched.used = true;
            matchedRefundCount += 1;
            summary.refundOffsetCount += 1;
            summary.importCount += 1;
            if (matched.kind === "batch") {
              summary.expenseCents = Math.max(0, summary.expenseCents - row.amountCents);
            }
            evaluatedByRowIndex.set(row.rowIndex, {
              parsed: row,
              matchedTarget:
                matched.kind === "batch"
                  ? { kind: "batch", rowIndex: matched.refId as number }
                  : { kind: "db", txId: matched.refId as string },
              preview: {
                rowIndex: row.rowIndex,
                action: "refund_offset",
                duplicateLayer: null,
                reason: "matched_refund",
                type: "adjustment",
                amountCents: row.amountCents,
                amountGrossCents: null,
                refundCents: row.amountCents,
                occurredOn: row.occurredOn,
                paidAt: row.paidAt,
                payee: row.payee,
                note: row.note,
                externalId: row.externalId,
                categoryId: null,
                categoryName: null,
                categoryHint: row.categoryHint,
                statementKind: "refund",
                matchedExpenseDate: matched.occurredOn,
                matchedExpensePayee: matched.payee || matched.note,
              },
            });
            continue;
          }
          unmatchedRefundCount += 1;
        } else {
          summary.repaymentCount += 1;
        }

        // 还款与未配对退款均记为 adjustment（正数，冲减信用卡欠款且绝不计入收支统计）
        summary.importCount += 1;
        summary.adjustmentCents += row.amountCents;
        evaluatedByRowIndex.set(row.rowIndex, {
          parsed: row,
          preview: {
            rowIndex: row.rowIndex,
            action: "import",
            duplicateLayer: null,
            reason: row.statementKind === "repayment" ? "credit_repayment_adjustment" : "unmatched_refund_adjustment",
            type: "adjustment",
            amountCents: row.amountCents,
            amountGrossCents: null,
            refundCents: 0,
            occurredOn: row.occurredOn,
            paidAt: row.paidAt,
            payee: row.payee,
            note: row.note,
            externalId: row.externalId,
            categoryId: null,
            categoryName: null,
            categoryHint: row.categoryHint,
            statementKind: row.statementKind,
          },
        });
      }

      // 按原始行顺序输出预览
      for (const row of parsed.rows) {
        const entry = evaluatedByRowIndex.get(row.rowIndex);
        if (entry) evaluated.push(entry);
      }

      const prevAnchors = this.loadPreviousStatementAnchors(effectiveAccountId);
      const reconciliation = reconcileStatements(parsed.pdfStatements ?? [], prevAnchors);
      reconciliation.matchedRefundCount = matchedRefundCount;
      reconciliation.unmatchedRefundCount = unmatchedRefundCount;
      if (parsed.parseWarnings && parsed.parseWarnings.length > 0) {
        reconciliation.warnings.push(...parsed.parseWarnings);
      }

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
        statementReconciliation: reconciliation,
      };
    }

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
      if (row.type === "adjustment") summary.adjustmentCents += row.amountCents;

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
      statementReconciliation: null,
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
      statementReconciliation: result.statementReconciliation,
      previewTruncated: result.evaluated.length > PREVIEW_ROW_LIMIT,
      rows: result.evaluated.slice(0, PREVIEW_ROW_LIMIT).map((e) => e.preview),
    };
  }

  async commitImport(input: ImportRequestInput): Promise<{
    batch: ImportBatchPublic;
    account: { id: string; name: string; created: boolean };
    summary: ImportPreviewResult["summary"];
    statementReconciliation: StatementReconciliationReport | null;
  }> {
    const result = await this.parseAndEvaluate(input);

    // 导入前对账闸门（Issue #956）：银行 PDF/ZIP 对账单校验不通过则整份拒绝入库
    if (result.statementReconciliation && !result.statementReconciliation.passed) {
      throw new FinanceError(
        422,
        "RECONCILIATION_FAILED",
        `Statement reconciliation gate failed: ${result.statementReconciliation.errors.join("; ")}`,
      );
    }

    const rawFileGzip = zlib.gzipSync(input.buffer, { level: 6 });

    return this.db.transaction(() => {
      const finance = new FinanceService(this.db, this.userId);
      let accountId = input.accountId?.trim() || result.suggestedAccount?.id || "";
      let accountName = result.suggestedAccount?.name ?? "";
      let accountCreated = false;

      const firstStmt = result.parsed.pdfStatements?.[0] ?? null;
      const desiredInitCents =
        result.parsed.isCreditCardStatement && firstStmt ? -firstStmt.summary.balanceBfCents : 0;

      if (accountId) {
        const owned = this.db.prepare(
          "SELECT id, name, type, initialBalanceCents FROM finance_accounts WHERE id = ? AND userId = ? AND deletedAt IS NULL",
        ).get(accountId, this.userId) as
          | { id: string; name: string; type: string; initialBalanceCents: number }
          | undefined;
        if (!owned) {
          throw new FinanceError(404, "NOT_FOUND", "Account not found");
        }
        accountName = owned.name;

        // 首次导入信用卡对账单到全新的空白信用卡账户时，自动按首期 Balance B/F 初始化期初余额
        if (
          result.parsed.isCreditCardStatement &&
          firstStmt &&
          input.applyInitialBalance !== false &&
          owned.type === "credit" &&
          owned.initialBalanceCents === 0 &&
          desiredInitCents !== 0
        ) {
          const txCount = (
            this.db.prepare(
              "SELECT COUNT(*) AS cnt FROM finance_transactions WHERE userId = ? AND accountId = ? AND deletedAt IS NULL",
            ).get(this.userId, accountId) as { cnt: number }
          ).cnt;
          const stmtCount = (
            this.db.prepare(
              "SELECT COUNT(*) AS cnt FROM finance_import_statement_summaries WHERE userId = ? AND accountId = ? AND deletedAt IS NULL",
            ).get(this.userId, accountId) as { cnt: number }
          ).cnt;
          if (txCount === 0 && stmtCount === 0) {
            this.db.prepare(
              "UPDATE finance_accounts SET initialBalanceCents = ?, updatedAt = datetime('now') WHERE id = ? AND userId = ?",
            ).run(desiredInitCents, accountId, this.userId);
          }
        }
      } else if (input.autoCreateAccount) {
        const name = (input.accountName?.trim() || result.parsed.accountLabel).slice(0, 60);
        const created = finance.createAccount({
          name,
          type: defaultAccountTypeForSource(result.parsed.source, Boolean(result.parsed.isCreditCardStatement)),
          initialBalanceCents: input.applyInitialBalance === false ? 0 : desiredInitCents,
        });
        accountId = created.id;
        accountName = created.name;
        accountCreated = true;
      } else {
        throw new FinanceError(400, "ACCOUNT_REQUIRED", "accountId is required or set autoCreateAccount=true");
      }

      // 若用户指定了与 suggestedAccount 不同的已有账户，在入库前再跑一次该目标账户的对账闸门
      let finalReconciliation = result.statementReconciliation;
      if (result.parsed.isCreditCardStatement && result.parsed.pdfStatements && accountId !== result.suggestedAccount?.id) {
        const anchors = this.loadPreviousStatementAnchors(accountId);
        const rechecked = reconcileStatements(result.parsed.pdfStatements, anchors);
        rechecked.matchedRefundCount = result.statementReconciliation?.matchedRefundCount ?? 0;
        rechecked.unmatchedRefundCount = result.statementReconciliation?.unmatchedRefundCount ?? 0;
        if (!rechecked.passed) {
          throw new FinanceError(
            422,
            "RECONCILIATION_FAILED",
            `Statement reconciliation gate failed: ${rechecked.errors.join("; ")}`,
          );
        }
        finalReconciliation = rechecked;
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
          id, userId, type, amountCents, categoryId, accountId, occurredOn, note, tagsJson,
          externalId, payee, source, importBatchId, importHash, timeAmountHash,
          amountGrossCents, refundCents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      if (result.parsed.isCreditCardStatement) {
        // 两遍原子写入：Pass 1 先落库全部正数消费/分期/费用，Pass 2 再写入还款/未配对退款并冲减已配对原消费
        const insertedByRowIndex = new Map<number, string>();
        const pass1Items = result.evaluated.filter(
          (item) => item.preview.action === "import" && item.parsed.type === "expense",
        );
        const pass2Items = result.evaluated.filter(
          (item) =>
            (item.preview.action === "import" && item.parsed.type === "adjustment") ||
            item.preview.action === "refund_offset",
        );

        for (const item of pass1Items) {
          if (!item.parsed.occurredOn) continue;
          const txId = crypto.randomUUID();
          insertTx.run(
            txId,
            this.userId,
            "expense",
            item.parsed.amountCents,
            item.preview.categoryId,
            accountId,
            item.parsed.occurredOn,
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
          insertedByRowIndex.set(item.parsed.rowIndex, txId);
        }

        const insertRefundMatch = this.db.prepare(`
          INSERT INTO finance_import_refund_matches (
            id, userId, batchId, targetTransactionId, refundExternalId, refundAmountCents,
            refundOccurredOn, refundPayee, refundNote,
            prevAmountCents, prevAmountGrossCents, prevRefundCents, prevNote, prevDeletedAt
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const ts = nowIso();
        for (const item of pass2Items) {
          if (!item.parsed.occurredOn) continue;

          if (item.preview.action === "refund_offset" && item.matchedTarget) {
            const targetId =
              item.matchedTarget.kind === "batch"
                ? insertedByRowIndex.get(item.matchedTarget.rowIndex)
                : item.matchedTarget.txId;
            const targetRow = targetId
              ? (this.db.prepare(`
                  SELECT id, amountCents, amountGrossCents, refundCents, note, deletedAt
                  FROM finance_transactions
                  WHERE id = ? AND userId = ? AND accountId = ? AND deletedAt IS NULL
                `).get(targetId, this.userId, accountId) as
                  | {
                      id: string;
                      amountCents: number;
                      amountGrossCents: number | null;
                      refundCents: number;
                      note: string;
                      deletedAt: string | null;
                    }
                  | undefined)
              : undefined;

            if (targetRow) {
              insertRefundMatch.run(
                crypto.randomUUID(),
                this.userId,
                batchId,
                targetRow.id,
                item.parsed.externalId,
                item.parsed.amountCents,
                item.parsed.occurredOn,
                item.parsed.payee,
                item.parsed.note,
                targetRow.amountCents,
                targetRow.amountGrossCents,
                targetRow.refundCents,
                targetRow.note,
                targetRow.deletedAt,
              );
              const nextGross = targetRow.amountGrossCents ?? targetRow.amountCents;
              const nextRefund = targetRow.refundCents + item.parsed.amountCents;
              const nextNote = targetRow.note
                ? `${targetRow.note} (已退¥${(item.parsed.amountCents / 100).toFixed(2)})`
                : `(已退¥${(item.parsed.amountCents / 100).toFixed(2)})`;
              // 精确同额全额冲减：软删原消费，余额与月度支出同步精确回抵，且支持一键撤销无损恢复
              this.db.prepare(`
                UPDATE finance_transactions
                SET amountGrossCents = ?, refundCents = ?, note = ?, deletedAt = ?, updatedAt = datetime('now')
                WHERE id = ? AND userId = ?
              `).run(nextGross, nextRefund, nextNote.slice(0, 2000), ts, targetRow.id, this.userId);
              continue;
            }
          }

          // 还款 或 未配对退款：记为正数 adjustment（减少信用卡欠款，绝不计入收入统计）
          insertTx.run(
            crypto.randomUUID(),
            this.userId,
            "adjustment",
            item.parsed.amountCents,
            null,
            accountId,
            item.parsed.occurredOn,
            item.parsed.note,
            item.parsed.externalId,
            item.parsed.payee,
            result.parsed.source,
            batchId,
            item.parsed.importHash,
            item.parsed.timeAmountHash,
            null,
            0,
          );
        }

        // 留存每期结构化账单汇总，供后续月份递推对账与账单反查
        const insertSummary = this.db.prepare(`
          INSERT INTO finance_import_statement_summaries (
            id, userId, batchId, accountId, source, card, cardAccountType, stmtMonth, stmtDate, dueDate,
            creditLimitCents, minPaymentCents, newBalanceCents, balanceBfCents, paymentCents,
            newChargesCents, adjustmentCents, interestCents, reconciledDiffCents, reconcileStatus, fileSha256
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const reconByMonth = new Map(
          (finalReconciliation?.statements ?? []).map((e) => [e.stmtMonth, e]),
        );
        for (const stmt of result.parsed.pdfStatements ?? []) {
          const s = stmt.summary;
          const rec = reconByMonth.get(s.stmtMonth);
          const diff = rec?.recursiveDiffCents ?? rec?.intraDiffCents ?? 0;
          insertSummary.run(
            crypto.randomUUID(),
            this.userId,
            batchId,
            accountId,
            stmt.source,
            s.card,
            s.cardAccountType,
            s.stmtMonth,
            s.stmtDate,
            s.dueDate,
            s.creditLimitCents,
            s.minPaymentCents,
            s.newBalanceCents,
            s.balanceBfCents,
            s.paymentCents,
            s.newChargesCents,
            s.adjustmentCents,
            s.interestCents,
            diff,
            rec && !rec.passed ? "failed" : "passed",
            s.fileSha256,
          );
        }
      } else {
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
      }

      const batch = this.getBatch(batchId);
      return {
        batch,
        account: { id: accountId, name: accountName, created: accountCreated },
        summary: result.summary,
        statementReconciliation: finalReconciliation,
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
    const lower = row.filename.toLowerCase();
    const isPdf = lower.endsWith(".pdf") || row.encoding === "pdf";
    const isZip = lower.endsWith(".zip") || row.encoding === "zip-pdf";
    const isXlsx = lower.endsWith(".xlsx") || row.encoding === "xlsx";
    return {
      filename: row.filename,
      buffer,
      contentType: isPdf
        ? "application/pdf"
        : isZip
          ? "application/zip"
          : isXlsx
            ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            : "text/csv; charset=utf-8",
    };
  }

  listStatementSummaries(accountId?: string): StatementSummaryPublic[] {
    const trimmedAccount = accountId?.trim();
    const rows = trimmedAccount
      ? (this.db.prepare(`
          SELECT s.*, a.name AS accountName
          FROM finance_import_statement_summaries s
          LEFT JOIN finance_accounts a ON a.id = s.accountId AND a.userId = s.userId
          WHERE s.userId = ? AND s.accountId = ? AND s.deletedAt IS NULL
          ORDER BY s.stmtMonth DESC, s.createdAt DESC
          LIMIT 200
        `).all(this.userId, trimmedAccount) as StatementSummaryPublic[])
      : (this.db.prepare(`
          SELECT s.*, a.name AS accountName
          FROM finance_import_statement_summaries s
          LEFT JOIN finance_accounts a ON a.id = s.accountId AND a.userId = s.userId
          WHERE s.userId = ? AND s.deletedAt IS NULL
          ORDER BY s.stmtMonth DESC, s.createdAt DESC
          LIMIT 200
        `).all(this.userId) as StatementSummaryPublic[]);
    return rows.map((r) => ({ ...r, accountName: r.accountName ?? null }));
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

      // 无损恢复跨期被本批退款冲减的原消费流水（同批消费已由上方按 importBatchId 软删，不复活）
      const refundMatches = this.db.prepare(`
        SELECT m.id, m.targetTransactionId, m.prevAmountCents, m.prevAmountGrossCents,
               m.prevRefundCents, m.prevNote, m.prevDeletedAt, t.importBatchId AS targetBatchId
        FROM finance_import_refund_matches m
        LEFT JOIN finance_transactions t ON t.id = m.targetTransactionId AND t.userId = m.userId
        WHERE m.userId = ? AND m.batchId = ? AND m.revertedAt IS NULL
      `).all(this.userId, id) as Array<{
        id: string;
        targetTransactionId: string;
        prevAmountCents: number;
        prevAmountGrossCents: number | null;
        prevRefundCents: number;
        prevNote: string;
        prevDeletedAt: string | null;
        targetBatchId: string | null;
      }>;

      let restoredCrossBatchCount = 0;
      for (const m of refundMatches) {
        if (m.targetBatchId !== id) {
          this.db.prepare(`
            UPDATE finance_transactions
            SET amountCents = ?, amountGrossCents = ?, refundCents = ?, note = ?, deletedAt = ?, updatedAt = datetime('now')
            WHERE id = ? AND userId = ?
          `).run(
            m.prevAmountCents,
            m.prevAmountGrossCents,
            m.prevRefundCents,
            m.prevNote,
            m.prevDeletedAt,
            m.targetTransactionId,
            this.userId,
          );
          restoredCrossBatchCount += 1;
        }
        this.db.prepare(
          "UPDATE finance_import_refund_matches SET revertedAt = ? WHERE id = ? AND userId = ?",
        ).run(ts, m.id, this.userId);
      }

      this.db.prepare(`
        UPDATE finance_import_statement_summaries
        SET deletedAt = ?
        WHERE userId = ? AND batchId = ? AND deletedAt IS NULL
      `).run(ts, this.userId, id);

      this.db.prepare(`
        UPDATE finance_import_batches
        SET status = 'reverted', revertedAt = ?
        WHERE id = ? AND userId = ?
      `).run(ts, id, this.userId);

      return {
        batch: this.getBatch(id),
        revertedTransactionCount: info.changes + restoredCrossBatchCount,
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
