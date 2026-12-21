import crypto from "node:crypto";
import type Database from "better-sqlite3";
import {
  advanceSubscriptionDate,
  daysBetween,
  isAmountCents,
  isDateKey,
  localDateKey,
  matchSubscriptionTransaction,
  monthlyEquivalentCents,
  parseMatchKeywords,
  shiftMonth,
  yearlyEquivalentCents,
  type SubscriptionCycle,
  type SubscriptionKind,
  type SubscriptionMatchStrength,
  type SubscriptionStatus,
} from "../lib/financeMath.js";
import { FinanceError, FinanceService } from "./financeService.js";
import {
  discoverSubscriptionCandidates,
  type DiscoverCandidatesResult,
} from "../lib/financeSubscriptionCandidates.js";

const SUBSCRIPTION_KINDS = new Set<SubscriptionKind>(["membership", "utility"]);
const SUBSCRIPTION_CYCLES = new Set<SubscriptionCycle>(["weekly", "monthly", "quarterly", "yearly", "custom"]);
const SUBSCRIPTION_STATUSES = new Set<SubscriptionStatus>(["active", "paused", "cancelled", "ended"]);
const STOPPED_STATUSES: readonly SubscriptionStatus[] = ["paused", "cancelled", "ended"];

interface SubscriptionRow {
  id: string;
  userId: string;
  name: string;
  kind: SubscriptionKind;
  amountCents: number;
  cycle: SubscriptionCycle;
  cycleDays: number | null;
  startedOn: string | null;
  endedOn: string | null;
  totalCount: number | null;
  nextDueOn: string | null;
  autoRenew: number;
  accountId: string | null;
  accountName?: string | null;
  categoryId: string | null;
  categoryName?: string | null;
  categorySystemKey?: string | null;
  categoryColor?: string | null;
  matchKeywords: string;
  remindDaysBefore: number | null;
  status: SubscriptionStatus;
  note: string;
  tagsJson: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

interface PaymentRow {
  id: string;
  userId: string;
  subscriptionId: string;
  transactionId: string | null;
  paidOn: string;
  amountCents: number;
  note: string;
  createdAt: string;
  deletedAt: string | null;
}

interface ExpenseTxLite {
  id: string;
  amountCents: number;
  occurredOn: string;
  note: string;
  payee: string;
  tagsJson: string;
  accountId: string;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
}

export interface SubscriptionStats {
  totalCents: number;
  count: number;
  since: string | null;
  thisMonthCents: number;
  lastMonthCents: number;
  lastOn: string | null;
  lastAmountCents: number | null;
}

export interface SubscriptionMatchItem {
  transactionId: string;
  occurredOn: string;
  amountCents: number;
  note: string;
  accountId: string;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  strength: SubscriptionMatchStrength;
  keyword: string;
  linked: boolean;
}

export interface SubscriptionPaymentPublic {
  id: string;
  subscriptionId: string;
  transactionId: string | null;
  paidOn: string;
  amountCents: number;
  note: string;
  createdAt: string;
}

export interface SubscriptionPublic {
  id: string;
  name: string;
  kind: SubscriptionKind;
  amountCents: number;
  monthlyEquivalentCents: number;
  yearlyEquivalentCents: number;
  cycle: SubscriptionCycle;
  cycleDays: number | null;
  startedOn: string | null;
  endedOn: string | null;
  totalCount: number | null;
  nextDueOn: string | null;
  daysUntilDue: number | null;
  autoRenew: boolean;
  accountId: string | null;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  categorySystemKey: string | null;
  categoryColor: string | null;
  matchKeywords: string;
  keywords: string[];
  remindDaysBefore: number | null;
  status: SubscriptionStatus;
  note: string;
  tags: string[];
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  stats?: SubscriptionStats;
}

function bad(code: string, message: string): FinanceError {
  return new FinanceError(400, code, message);
}

function notFound(entity = "Subscription"): FinanceError {
  return new FinanceError(404, "NOT_FOUND", `${entity} not found`);
}

function text(value: unknown, field: string, max: number, required = false): string {
  if (value === undefined || value === null) {
    if (required) throw bad("BAD_REQUEST", `${field} is required`);
    return "";
  }
  if (typeof value !== "string") throw bad("BAD_REQUEST", `${field} must be a string`);
  const trimmed = value.trim();
  if (required && !trimmed) throw bad("BAD_REQUEST", `${field} is required`);
  if (trimmed.length > max) throw bad("BAD_REQUEST", `${field} exceeds ${max} characters`);
  return trimmed;
}

function optionalDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isDateKey(value)) throw bad("INVALID_DATE", `${field} must be YYYY-MM-DD`);
  return value;
}

function parseTags(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw bad("BAD_REQUEST", "tags must be an array");
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") throw bad("BAD_REQUEST", "each tag must be a string");
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed.length > 32) throw bad("BAD_REQUEST", "tag exceeds 32 characters");
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length > 20) throw bad("BAD_REQUEST", "at most 20 tags are allowed");
  }
  return out;
}

function safeParseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function parseCycleDays(cycle: SubscriptionCycle, raw: unknown): number | null {
  if (cycle !== "custom") return null;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > 3650) {
    throw bad("BAD_REQUEST", "cycleDays must be an integer between 1 and 3650 when cycle is custom");
  }
  return raw;
}

function parseRemindDays(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0 || raw > 365) {
    throw bad("BAD_REQUEST", "remindDaysBefore must be an integer between 0 and 365");
  }
  return raw;
}

function parseTotalCount(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > 999) {
    throw bad("BAD_REQUEST", "totalCount must be an integer between 1 and 999");
  }
  return raw;
}

function assertValidDateRange(startedOn: string | null, endedOn: string | null): void {
  if (startedOn && endedOn && endedOn < startedOn) {
    throw bad("INVALID_DATE", "endedOn cannot be earlier than startedOn");
  }
}

function publicPayment(row: PaymentRow): SubscriptionPaymentPublic {
  return {
    id: row.id,
    subscriptionId: row.subscriptionId,
    transactionId: row.transactionId ?? null,
    paidOn: row.paidOn,
    amountCents: row.amountCents,
    note: row.note ?? "",
    createdAt: row.createdAt,
  };
}

function publicSubscription(row: SubscriptionRow, today: string, stats?: SubscriptionStats): SubscriptionPublic {
  const daysUntilDue = row.nextDueOn && isDateKey(row.nextDueOn) ? daysBetween(today, row.nextDueOn) : null;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    amountCents: row.amountCents,
    monthlyEquivalentCents: monthlyEquivalentCents(row.amountCents, row.cycle, row.cycleDays),
    yearlyEquivalentCents: yearlyEquivalentCents(row.amountCents, row.cycle, row.cycleDays),
    cycle: row.cycle,
    cycleDays: row.cycleDays ?? null,
    startedOn: row.startedOn ?? null,
    endedOn: row.endedOn ?? null,
    totalCount: row.totalCount ?? null,
    nextDueOn: row.nextDueOn ?? null,
    daysUntilDue,
    autoRenew: Boolean(row.autoRenew),
    accountId: row.accountId ?? null,
    accountName: row.accountName ?? null,
    categoryId: row.categoryId ?? null,
    categoryName: row.categoryName ?? null,
    categorySystemKey: row.categorySystemKey ?? null,
    categoryColor: row.categoryColor ?? null,
    matchKeywords: row.matchKeywords ?? "",
    keywords: parseMatchKeywords(row.matchKeywords),
    remindDaysBefore: row.remindDaysBefore ?? null,
    status: row.status,
    note: row.note ?? "",
    tags: safeParseTagsJson(row.tagsJson),
    sortOrder: row.sortOrder ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(stats ? { stats } : {}),
  };
}

export class FinanceSubscriptionService {
  constructor(private readonly db: Database.Database, private readonly userId: string) {}

  private subscriptionSelect(whereSql: string): string {
    return `
      SELECT s.*,
             a.name AS accountName,
             c.name AS categoryName,
             c.systemKey AS categorySystemKey,
             c.color AS categoryColor
      FROM finance_subscriptions s
      LEFT JOIN finance_accounts a ON a.id = s.accountId AND a.userId = s.userId
      LEFT JOIN finance_categories c ON c.id = s.categoryId AND c.userId = s.userId
      WHERE ${whereSql}
    `;
  }

  private assertOwnedAccount(accountId: string | null): string | null {
    if (!accountId) return null;
    const row = this.db.prepare(
      "SELECT 1 FROM finance_accounts WHERE id = ? AND userId = ? AND deletedAt IS NULL",
    ).get(accountId, this.userId);
    if (!row) throw notFound("Account");
    return accountId;
  }

  private assertOwnedExpenseCategory(categoryId: string | null): string | null {
    if (!categoryId) return null;
    const row = this.db.prepare(
      "SELECT kind FROM finance_categories WHERE id = ? AND userId = ? AND deletedAt IS NULL",
    ).get(categoryId, this.userId) as { kind: string } | undefined;
    if (!row) throw notFound("Category");
    if (row.kind !== "expense") throw bad("CATEGORY_KIND_MISMATCH", "Category must be an expense category");
    return categoryId;
  }

  private getRow(id: string): SubscriptionRow {
    const row = this.db.prepare(
      this.subscriptionSelect("s.id = ? AND s.userId = ? AND s.deletedAt IS NULL"),
    ).get(id, this.userId) as SubscriptionRow | undefined;
    if (!row) throw notFound("Subscription");
    return row;
  }

  private listExpenseTransactions(): ExpenseTxLite[] {
    return this.db.prepare(`
      SELECT t.id, t.amountCents, t.occurredOn, t.note, t.payee, t.tagsJson,
             t.accountId, a.name AS accountName,
             t.categoryId, c.name AS categoryName
      FROM finance_transactions t
      LEFT JOIN finance_accounts a ON a.id = t.accountId AND a.userId = t.userId
      LEFT JOIN finance_categories c ON c.id = t.categoryId AND c.userId = t.userId
      WHERE t.userId = ? AND t.deletedAt IS NULL AND t.type = 'expense'
      ORDER BY t.occurredOn DESC, t.createdAt DESC, t.id DESC
    `).all(this.userId) as ExpenseTxLite[];
  }

  private listPaymentsBySubIds(subIds?: string[]): Map<string, PaymentRow[]> {
    const map = new Map<string, PaymentRow[]>();
    if (subIds && subIds.length === 0) return map;
    const rows = subIds
      ? (this.db.prepare(
          `SELECT * FROM finance_subscription_payments
           WHERE userId = ? AND deletedAt IS NULL AND subscriptionId IN (${subIds.map(() => "?").join(",")})
           ORDER BY paidOn DESC, createdAt DESC, id DESC`,
        ).all(this.userId, ...subIds) as PaymentRow[])
      : (this.db.prepare(
          `SELECT * FROM finance_subscription_payments
           WHERE userId = ? AND deletedAt IS NULL
           ORDER BY paidOn DESC, createdAt DESC, id DESC`,
        ).all(this.userId) as PaymentRow[]);
    for (const row of rows) {
      const bucket = map.get(row.subscriptionId) ?? [];
      bucket.push(row);
      map.set(row.subscriptionId, bucket);
    }
    return map;
  }

  private computeMatches(
    row: SubscriptionRow,
    expenses: ExpenseTxLite[],
    linkedTxIds: Set<string>,
  ): SubscriptionMatchItem[] {
    const keywords = parseMatchKeywords(row.matchKeywords);
    if (keywords.length === 0) return [];
    const matches: SubscriptionMatchItem[] = [];
    for (const tx of expenses) {
      const hit = matchSubscriptionTransaction(tx.note, keywords, safeParseTagsJson(tx.tagsJson), tx.payee);
      if (!hit) continue;
      matches.push({
        transactionId: tx.id,
        occurredOn: tx.occurredOn,
        amountCents: tx.amountCents,
        note: tx.note,
        accountId: tx.accountId,
        accountName: tx.accountName ?? null,
        categoryId: tx.categoryId ?? null,
        categoryName: tx.categoryName ?? null,
        strength: hit.strength,
        keyword: hit.keyword,
        linked: linkedTxIds.has(tx.id),
      });
    }
    return matches;
  }

  /**
   * 汇总单条订阅的历史统计与近 12 个月序列：
   * - 合并「手工缴费记录（payments）」+「自动强匹配支出流水（strong matches）」；
   * - 已通过 payment.transactionId 绑定的流水去重不重复统计；
   * - 弱匹配流水不计入统计，仅在详情流水清单中淡化展示供用户核对。
   */
  private summarizeSubscription(
    payments: PaymentRow[],
    matches: SubscriptionMatchItem[],
    today: string,
  ): { stats: SubscriptionStats; monthlySeries: Array<{ month: string; amountCents: number }> } {
    const thisMonth = today.slice(0, 7);
    const lastMonth = shiftMonth(thisMonth, -1);

    const linkedTxIds = new Set<string>();
    const ledger: Array<{ date: string; amountCents: number }> = [];

    for (const payment of payments) {
      if (payment.transactionId) linkedTxIds.add(payment.transactionId);
      ledger.push({ date: payment.paidOn, amountCents: payment.amountCents });
    }
    for (const match of matches) {
      if (match.strength !== "strong") continue;
      if (linkedTxIds.has(match.transactionId)) continue;
      ledger.push({ date: match.occurredOn, amountCents: match.amountCents });
    }

    let totalCents = 0;
    let thisMonthCents = 0;
    let lastMonthCents = 0;
    let since: string | null = null;
    let lastOn: string | null = null;
    let lastAmountCents: number | null = null;

    const monthTotals = new Map<string, number>();
    for (const entry of ledger) {
      totalCents += entry.amountCents;
      const month = entry.date.slice(0, 7);
      monthTotals.set(month, (monthTotals.get(month) ?? 0) + entry.amountCents);
      if (month === thisMonth) thisMonthCents += entry.amountCents;
      if (month === lastMonth) lastMonthCents += entry.amountCents;
      if (!since || entry.date < since) since = entry.date;
      if (!lastOn || entry.date > lastOn) {
        lastOn = entry.date;
        lastAmountCents = entry.amountCents;
      }
    }

    const monthlySeries: Array<{ month: string; amountCents: number }> = [];
    for (let i = -11; i <= 0; i += 1) {
      const m = shiftMonth(thisMonth, i);
      monthlySeries.push({ month: m, amountCents: monthTotals.get(m) ?? 0 });
    }

    return {
      stats: {
        totalCents,
        count: ledger.length,
        since,
        thisMonthCents,
        lastMonthCents,
        lastOn,
        lastAmountCents,
      },
      monthlySeries,
    };
  }

  listSubscriptions(query: Record<string, string | undefined>, today = localDateKey()): SubscriptionPublic[] {
    const where = ["s.userId = ?", "s.deletedAt IS NULL"];
    const params: unknown[] = [this.userId];

    if (query.kind) {
      if (!SUBSCRIPTION_KINDS.has(query.kind as SubscriptionKind)) {
        throw bad("BAD_REQUEST", "kind must be membership or utility");
      }
      where.push("s.kind = ?");
      params.push(query.kind);
    }

    if (query.status) {
      if (query.status === "ended" || query.status === "stopped") {
        // 按 Issue #949 规范：status=ended 作为分组查询，涵盖 paused / cancelled / ended
        where.push(`s.status IN (${STOPPED_STATUSES.map(() => "?").join(",")})`);
        params.push(...STOPPED_STATUSES);
      } else if (SUBSCRIPTION_STATUSES.has(query.status as SubscriptionStatus)) {
        where.push("s.status = ?");
        params.push(query.status);
      } else {
        throw bad("BAD_REQUEST", "status must be active, paused, cancelled, or ended");
      }
    }

    const keyword = query.keyword?.trim();
    if (keyword) {
      where.push("(s.name LIKE ? ESCAPE '\\' OR s.matchKeywords LIKE ? ESCAPE '\\' OR s.note LIKE ? ESCAPE '\\')");
      const like = `%${keyword.slice(0, 100).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      params.push(like, like, like);
    }

    const rows = this.db.prepare(
      `${this.subscriptionSelect(where.join(" AND "))}
       ORDER BY
         CASE WHEN s.status = 'active' THEN 0 ELSE 1 END ASC,
         CASE WHEN s.nextDueOn IS NULL THEN 1 ELSE 0 END ASC,
         s.nextDueOn ASC,
         s.sortOrder ASC,
         s.createdAt DESC`,
    ).all(...params) as SubscriptionRow[];

    const withStats = query.withStats === "1" || query.withStats === "true";
    if (!withStats || rows.length === 0) {
      return rows.map((row) => publicSubscription(row, today));
    }

    const paymentsBySub = this.listPaymentsBySubIds(rows.map((r) => r.id));
    const hasAnyKeywords = rows.some((r) => parseMatchKeywords(r.matchKeywords).length > 0);
    const expenses = hasAnyKeywords ? this.listExpenseTransactions() : [];

    return rows.map((row) => {
      const payments = paymentsBySub.get(row.id) ?? [];
      const linkedTxIds = new Set(payments.map((p) => p.transactionId).filter((v): v is string => Boolean(v)));
      const matches = this.computeMatches(row, expenses, linkedTxIds);
      const { stats } = this.summarizeSubscription(payments, matches, today);
      return publicSubscription(row, today, stats);
    });
  }

  getSubscriptionDetail(id: string, today = localDateKey()) {
    const row = this.getRow(id);
    const payments = this.listPaymentsBySubIds([row.id]).get(row.id) ?? [];
    const linkedTxIds = new Set(payments.map((p) => p.transactionId).filter((v): v is string => Boolean(v)));
    const expenses = parseMatchKeywords(row.matchKeywords).length > 0 ? this.listExpenseTransactions() : [];
    const matches = this.computeMatches(row, expenses, linkedTxIds);
    const { stats, monthlySeries } = this.summarizeSubscription(payments, matches, today);
    return {
      ...publicSubscription(row, today, stats),
      monthlySeries,
      payments: payments.map(publicPayment),
      matches,
    };
  }

  listPayments(id: string): SubscriptionPaymentPublic[] {
    this.getRow(id);
    const payments = this.listPaymentsBySubIds([id]).get(id) ?? [];
    return payments.map(publicPayment);
  }

  listMatches(id: string): SubscriptionMatchItem[] {
    const row = this.getRow(id);
    const payments = this.listPaymentsBySubIds([row.id]).get(row.id) ?? [];
    const linkedTxIds = new Set(payments.map((p) => p.transactionId).filter((v): v is string => Boolean(v)));
    const expenses = this.listExpenseTransactions();
    return this.computeMatches(row, expenses, linkedTxIds);
  }

  createSubscription(body: Record<string, unknown>, today = localDateKey()): SubscriptionPublic {
    const name = text(body.name, "name", 80, true);
    const kind = (body.kind ?? "membership") as SubscriptionKind;
    if (!SUBSCRIPTION_KINDS.has(kind)) throw bad("BAD_REQUEST", "kind must be membership or utility");

    const amountCents = body.amountCents ?? 0;
    if (!isAmountCents(amountCents, { allowZero: true })) {
      throw bad("INVALID_AMOUNT", "amountCents must be a non-negative integer");
    }

    const cycle = (body.cycle ?? "monthly") as SubscriptionCycle;
    if (!SUBSCRIPTION_CYCLES.has(cycle)) {
      throw bad("BAD_REQUEST", "cycle must be weekly, monthly, quarterly, yearly, or custom");
    }
    const cycleDays = parseCycleDays(cycle, body.cycleDays);

    const startedOn = optionalDate(body.startedOn, "startedOn");
    const endedOn = optionalDate(body.endedOn, "endedOn");
    assertValidDateRange(startedOn, endedOn);
    const totalCount = parseTotalCount(body.totalCount);
    const nextDueOn = optionalDate(body.nextDueOn, "nextDueOn");
    const autoRenew = body.autoRenew ? 1 : 0;
    const accountId = this.assertOwnedAccount(typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : null);
    const categoryId = this.assertOwnedExpenseCategory(typeof body.categoryId === "string" && body.categoryId.trim() ? body.categoryId.trim() : null);
    const matchKeywords = text(body.matchKeywords, "matchKeywords", 400);
    const remindDaysBefore = parseRemindDays(body.remindDaysBefore);
    const status = (body.status ?? "active") as SubscriptionStatus;
    if (!SUBSCRIPTION_STATUSES.has(status)) {
      throw bad("BAD_REQUEST", "status must be active, paused, cancelled, or ended");
    }
    const note = text(body.note, "note", 500);
    const tags = parseTags(body.tags);
    const sortOrder = typeof body.sortOrder === "number" && Number.isSafeInteger(body.sortOrder) ? body.sortOrder : 0;

    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO finance_subscriptions (
        id, userId, name, kind, amountCents, cycle, cycleDays,
        startedOn, endedOn, totalCount, nextDueOn, autoRenew, accountId, categoryId,
        matchKeywords, remindDaysBefore, status, note, tagsJson, sortOrder
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.userId, name, kind, amountCents, cycle, cycleDays,
      startedOn, endedOn, totalCount, nextDueOn, autoRenew, accountId, categoryId,
      matchKeywords, remindDaysBefore, status, note, JSON.stringify(tags), sortOrder,
    );

    return this.getSubscriptionDetail(id, today);
  }

  updateSubscription(id: string, body: Record<string, unknown>, today = localDateKey()): SubscriptionPublic {
    const existing = this.getRow(id);
    const name = body.name !== undefined ? text(body.name, "name", 80, true) : existing.name;
    const kind = (body.kind !== undefined ? body.kind : existing.kind) as SubscriptionKind;
    if (!SUBSCRIPTION_KINDS.has(kind)) throw bad("BAD_REQUEST", "kind must be membership or utility");

    const amountCents = body.amountCents !== undefined ? body.amountCents : existing.amountCents;
    if (!isAmountCents(amountCents, { allowZero: true })) {
      throw bad("INVALID_AMOUNT", "amountCents must be a non-negative integer");
    }

    const cycle = (body.cycle !== undefined ? body.cycle : existing.cycle) as SubscriptionCycle;
    if (!SUBSCRIPTION_CYCLES.has(cycle)) {
      throw bad("BAD_REQUEST", "cycle must be weekly, monthly, quarterly, yearly, or custom");
    }
    const cycleDays = cycle === "custom"
      ? parseCycleDays(cycle, body.cycleDays !== undefined ? body.cycleDays : existing.cycleDays)
      : null;

    const startedOn = body.startedOn !== undefined ? optionalDate(body.startedOn, "startedOn") : existing.startedOn;
    const endedOn = body.endedOn !== undefined ? optionalDate(body.endedOn, "endedOn") : existing.endedOn;
    assertValidDateRange(startedOn, endedOn);
    const totalCount = body.totalCount !== undefined ? parseTotalCount(body.totalCount) : existing.totalCount;
    const nextDueOn = body.nextDueOn !== undefined ? optionalDate(body.nextDueOn, "nextDueOn") : existing.nextDueOn;
    const autoRenew = body.autoRenew !== undefined ? (body.autoRenew ? 1 : 0) : existing.autoRenew;
    const accountId = body.accountId !== undefined
      ? this.assertOwnedAccount(typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : null)
      : existing.accountId;
    const categoryId = body.categoryId !== undefined
      ? this.assertOwnedExpenseCategory(typeof body.categoryId === "string" && body.categoryId.trim() ? body.categoryId.trim() : null)
      : existing.categoryId;
    const matchKeywords = body.matchKeywords !== undefined ? text(body.matchKeywords, "matchKeywords", 400) : existing.matchKeywords;
    const remindDaysBefore = body.remindDaysBefore !== undefined ? parseRemindDays(body.remindDaysBefore) : existing.remindDaysBefore;
    const status = (body.status !== undefined ? body.status : existing.status) as SubscriptionStatus;
    if (!SUBSCRIPTION_STATUSES.has(status)) {
      throw bad("BAD_REQUEST", "status must be active, paused, cancelled, or ended");
    }
    const note = body.note !== undefined ? text(body.note, "note", 500) : existing.note;
    const tagsJson = body.tags !== undefined ? JSON.stringify(parseTags(body.tags)) : existing.tagsJson;
    const sortOrder = body.sortOrder !== undefined
      ? (typeof body.sortOrder === "number" && Number.isSafeInteger(body.sortOrder) ? body.sortOrder : existing.sortOrder)
      : existing.sortOrder;

    this.db.prepare(`
      UPDATE finance_subscriptions
      SET name = ?, kind = ?, amountCents = ?, cycle = ?, cycleDays = ?,
          startedOn = ?, endedOn = ?, totalCount = ?, nextDueOn = ?, autoRenew = ?, accountId = ?, categoryId = ?,
          matchKeywords = ?, remindDaysBefore = ?, status = ?, note = ?, tagsJson = ?,
          sortOrder = ?, updatedAt = datetime('now')
      WHERE id = ? AND userId = ? AND deletedAt IS NULL
    `).run(
      name, kind, amountCents, cycle, cycleDays,
      startedOn, endedOn, totalCount, nextDueOn, autoRenew, accountId, categoryId,
      matchKeywords, remindDaysBefore, status, note, tagsJson,
      sortOrder, id, this.userId,
    );

    return this.getSubscriptionDetail(id, today);
  }

  deleteSubscription(id: string): { success: true } {
    this.getRow(id);
    const tx = this.db.transaction(() => {
      this.db.prepare(
        "UPDATE finance_subscription_payments SET deletedAt = datetime('now') WHERE subscriptionId = ? AND userId = ? AND deletedAt IS NULL",
      ).run(id, this.userId);
      this.db.prepare(
        "UPDATE finance_subscriptions SET deletedAt = datetime('now'), updatedAt = datetime('now') WHERE id = ? AND userId = ? AND deletedAt IS NULL",
      ).run(id, this.userId);
    });
    tx();
    return { success: true };
  }

  /**
   * 标记已续费：
   * 1. 写入一条 finance_subscription_payments 缴费记录；
   * 2. 可选同步生成一条支出流水（createTransaction=true）或绑定已有 transactionId；
   * 3. 将 nextDueOn 按月末封顶算法向后推一个周期（或采用显式传入的 nextDueOn）。
   */
  renewSubscription(id: string, body: Record<string, unknown>, today = localDateKey()) {
    const existing = this.getRow(id);
    const paidOn = body.paidOn !== undefined && body.paidOn !== ""
      ? optionalDate(body.paidOn, "paidOn")!
      : today;
    const amountCents = body.amountCents !== undefined ? body.amountCents : existing.amountCents;
    if (!isAmountCents(amountCents, { allowZero: true })) {
      throw bad("INVALID_AMOUNT", "amountCents must be a non-negative integer");
    }
    const note = body.note !== undefined ? text(body.note, "note", 500) : existing.name;
    const explicitNextDueOn = body.nextDueOn !== undefined ? optionalDate(body.nextDueOn, "nextDueOn") : undefined;

    let linkedTransactionId: string | null = null;
    if (typeof body.transactionId === "string" && body.transactionId.trim()) {
      const txRow = this.db.prepare(
        "SELECT id FROM finance_transactions WHERE id = ? AND userId = ? AND deletedAt IS NULL",
      ).get(body.transactionId.trim(), this.userId) as { id: string } | undefined;
      if (!txRow) throw notFound("Transaction");
      linkedTransactionId = txRow.id;
    }

    const createTransaction = body.createTransaction === true;
    const accountId = typeof body.accountId === "string" && body.accountId.trim()
      ? this.assertOwnedAccount(body.accountId.trim())
      : existing.accountId;

    if (createTransaction && !linkedTransactionId) {
      if (!accountId) throw bad("BAD_REQUEST", "accountId is required to create an expense transaction");
      if (amountCents <= 0) throw bad("INVALID_AMOUNT", "amountCents must be > 0 to create an expense transaction");
    }

    const baseDate = existing.nextDueOn && isDateKey(existing.nextDueOn) ? existing.nextDueOn : paidOn;
    let nextDueOn: string | null = explicitNextDueOn !== undefined
      ? explicitNextDueOn
      : advanceSubscriptionDate(baseDate, existing.cycle, existing.cycleDays);
    let nextStatus: SubscriptionStatus = existing.status;

    const existingPaymentCount = (this.db.prepare(
      "SELECT COUNT(*) AS count FROM finance_subscription_payments WHERE subscriptionId = ? AND userId = ? AND deletedAt IS NULL",
    ).get(id, this.userId) as { count: number }).count;

    if (explicitNextDueOn === undefined) {
      const reachedCount = existing.totalCount !== null && existingPaymentCount + 1 >= existing.totalCount;
      const passedEnd = existing.endedOn !== null && nextDueOn !== null && nextDueOn > existing.endedOn;
      if (reachedCount || passedEnd) {
        nextStatus = "ended";
        nextDueOn = null;
      }
    }

    const paymentId = crypto.randomUUID();
    let createdTx: unknown = null;

    const runTx = this.db.transaction(() => {
      if (createTransaction && !linkedTransactionId && accountId) {
        const financeService = new FinanceService(this.db, this.userId);
        const created = financeService.createTransaction({
          type: "expense",
          amountCents,
          accountId,
          categoryId: existing.categoryId,
          occurredOn: paidOn,
          note: note || existing.name,
          tags: safeParseTagsJson(existing.tagsJson),
        });
        linkedTransactionId = created.transaction.id;
        createdTx = created.transaction;
      }

      this.db.prepare(`
        INSERT INTO finance_subscription_payments (
          id, userId, subscriptionId, transactionId, paidOn, amountCents, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(paymentId, this.userId, id, linkedTransactionId, paidOn, amountCents, note);

      this.db.prepare(`
        UPDATE finance_subscriptions
        SET nextDueOn = ?, status = ?, updatedAt = datetime('now')
        WHERE id = ? AND userId = ? AND deletedAt IS NULL
      `).run(nextDueOn, nextStatus, id, this.userId);
    });
    runTx();

    const paymentRow = this.db.prepare(
      "SELECT * FROM finance_subscription_payments WHERE id = ? AND userId = ?",
    ).get(paymentId, this.userId) as PaymentRow;

    return {
      subscription: this.getSubscriptionDetail(id, today),
      payment: publicPayment(paymentRow),
      transaction: createdTx,
    };
  }

  /**
   * 从历史支出流水自动识别周期性订阅候选，并反向发现已有订阅可补全的匹配关键词（Issue #957）。
   */
  discoverCandidates(
    query: Record<string, string | undefined> = {},
    today = localDateKey(),
  ): DiscoverCandidatesResult {
    const rawMinCount = query.minCount !== undefined ? Number.parseInt(query.minCount, 10) : 2;
    const minCount = Number.isFinite(rawMinCount) && rawMinCount >= 2 ? Math.min(rawMinCount, 20) : 2;
    const includeStopped = query.includeStopped !== "0" && query.includeStopped !== "false";

    const expenses = this.listExpenseTransactions().map((tx) => ({
      id: tx.id,
      amountCents: tx.amountCents,
      occurredOn: tx.occurredOn,
      note: tx.note ?? "",
      payee: tx.payee ?? "",
      tags: safeParseTagsJson(tx.tagsJson),
      accountId: tx.accountId,
      accountName: tx.accountName ?? null,
      categoryId: tx.categoryId ?? null,
      categoryName: tx.categoryName ?? null,
    }));

    const existingRows = this.db.prepare(`
      SELECT id, name, kind, status, matchKeywords
      FROM finance_subscriptions
      WHERE userId = ? AND deletedAt IS NULL
    `).all(this.userId) as Array<{
      id: string;
      name: string;
      kind: SubscriptionKind;
      status: SubscriptionStatus;
      matchKeywords: string;
    }>;

    const existingSubs = existingRows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      status: row.status,
      matchKeywords: row.matchKeywords ?? "",
      keywords: parseMatchKeywords(row.matchKeywords),
    }));

    return discoverSubscriptionCandidates(expenses, existingSubs, {
      today,
      minCount,
      includeStopped,
    });
  }

  /**
   * 批量从确认后的候选项创建订阅（整批原子事务写入，全部校验通过后才入库）。
   */
  importCandidates(
    body: Record<string, unknown>,
    today = localDateKey(),
  ): { created: SubscriptionPublic[]; createdCount: number } {
    const rawItems = body.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw bad("BAD_REQUEST", "items must be a non-empty array");
    }
    if (rawItems.length > 100) {
      throw bad("BAD_REQUEST", "at most 100 subscription candidates can be imported at once");
    }

    const prepared: Array<{
      name: string;
      kind: SubscriptionKind;
      amountCents: number;
      cycle: SubscriptionCycle;
      cycleDays: number | null;
      startedOn: string | null;
      nextDueOn: string | null;
      autoRenew: number;
      accountId: string | null;
      categoryId: string | null;
      matchKeywords: string;
      remindDaysBefore: number | null;
      status: SubscriptionStatus;
      note: string;
      tagsJson: string;
      sortOrder: number;
    }> = [];

    for (const raw of rawItems) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw bad("BAD_REQUEST", "each item must be an object");
      }
      const item = raw as Record<string, unknown>;
      const name = text(item.name, "name", 80, true);
      const kind = (item.kind ?? "membership") as SubscriptionKind;
      if (!SUBSCRIPTION_KINDS.has(kind)) throw bad("BAD_REQUEST", "kind must be membership or utility");

      const amountCents = item.amountCents ?? 0;
      if (!isAmountCents(amountCents, { allowZero: true })) {
        throw bad("INVALID_AMOUNT", "amountCents must be a non-negative integer");
      }

      const cycle = (item.cycle ?? "monthly") as SubscriptionCycle;
      if (!SUBSCRIPTION_CYCLES.has(cycle)) {
        throw bad("BAD_REQUEST", "cycle must be weekly, monthly, quarterly, yearly, or custom");
      }
      const cycleDays = parseCycleDays(cycle, item.cycleDays);
      const startedOn = optionalDate(item.startedOn, "startedOn");
      const nextDueOn = optionalDate(item.nextDueOn, "nextDueOn");
      const autoRenew = item.autoRenew === false ? 0 : 1;
      const accountId = this.assertOwnedAccount(
        typeof item.accountId === "string" && item.accountId.trim() ? item.accountId.trim() : null,
      );
      const categoryId = this.assertOwnedExpenseCategory(
        typeof item.categoryId === "string" && item.categoryId.trim() ? item.categoryId.trim() : null,
      );

      let matchKeywordsStr = "";
      if (Array.isArray(item.matchKeywords)) {
        matchKeywordsStr = item.matchKeywords
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim())
          .filter(Boolean)
          .join(", ");
      } else if (item.matchKeywords !== undefined && item.matchKeywords !== null) {
        matchKeywordsStr = text(item.matchKeywords, "matchKeywords", 400);
      }
      if (matchKeywordsStr.length > 400) {
        matchKeywordsStr = matchKeywordsStr.slice(0, 400);
      }

      const remindDaysBefore = parseRemindDays(item.remindDaysBefore);
      const status = (item.status ?? "active") as SubscriptionStatus;
      if (!SUBSCRIPTION_STATUSES.has(status)) {
        throw bad("BAD_REQUEST", "status must be active, paused, cancelled, or ended");
      }
      const note = text(item.note, "note", 500);
      const tags = parseTags(item.tags);
      const sortOrder = typeof item.sortOrder === "number" && Number.isSafeInteger(item.sortOrder) ? item.sortOrder : 0;

      prepared.push({
        name,
        kind,
        amountCents,
        cycle,
        cycleDays,
        startedOn,
        nextDueOn,
        autoRenew,
        accountId,
        categoryId,
        matchKeywords: matchKeywordsStr,
        remindDaysBefore,
        status,
        note,
        tagsJson: JSON.stringify(tags),
        sortOrder,
      });
    }

    const insertStmt = this.db.prepare(`
      INSERT INTO finance_subscriptions (
        id, userId, name, kind, amountCents, cycle, cycleDays,
        startedOn, nextDueOn, autoRenew, accountId, categoryId,
        matchKeywords, remindDaysBefore, status, note, tagsJson, sortOrder
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const createdIds: string[] = [];
    const runTx = this.db.transaction(() => {
      for (const item of prepared) {
        const id = crypto.randomUUID();
        insertStmt.run(
          id,
          this.userId,
          item.name,
          item.kind,
          item.amountCents,
          item.cycle,
          item.cycleDays,
          item.startedOn,
          item.nextDueOn,
          item.autoRenew,
          item.accountId,
          item.categoryId,
          item.matchKeywords,
          item.remindDaysBefore,
          item.status,
          item.note,
          item.tagsJson,
          item.sortOrder,
        );
        createdIds.push(id);
      }
    });
    runTx();

    const created = createdIds.map((id) => this.getSubscriptionDetail(id, today));
    return { created, createdCount: created.length };
  }
}
