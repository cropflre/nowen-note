/**
 * 财务与资产中心服务层。
 *
 * - 所有查询都以 userId 作为作用域；跨用户资源一律按「不存在」处理（404），不泄露存在性。
 * - 账户余额 = 初始余额 + 未删除流水实时汇总，因此编辑/删除流水即自动回滚余额。
 * - 涉及多行写入的操作（购入建物品、卖出入账、校准、删除联动）都在单个 db.transaction 内执行。
 * - 本模块不写任何日志：金额、备注、物品名称都属于用户财务隐私。
 */
import crypto from "crypto";
import type Database from "better-sqlite3";
import {
  type AssetMetricInput,
  type AssetMetrics,
  type AssetStatus,
  type ValuationMode,
  centsToYuanString,
  computeAssetMetrics,
  csvCell,
  isAmountCents,
  isDateKey,
  isMonthKey,
  localDateKey,
  monthRange,
  shiftMonth,
  summarizeBalances,
} from "../lib/financeMath";

export class FinanceError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 422, readonly code: string, message: string) {
    super(message);
  }
}

const bad = (code: string, message: string) => new FinanceError(400, code, message);
const notFound = (what: string) => new FinanceError(404, "NOT_FOUND", `${what} not found`);

export const ACCOUNT_TYPES = ["cash", "bank", "ewallet", "credit", "investment", "other"] as const;
export const TRANSACTION_TYPES = ["expense", "income", "transfer", "adjustment"] as const;
export const CATEGORY_KINDS = ["expense", "income", "asset"] as const;
export const ASSET_STATUSES = ["active", "idle", "sold", "retired"] as const;
type AccountType = (typeof ACCOUNT_TYPES)[number];
type TransactionType = (typeof TRANSACTION_TYPES)[number];
type CategoryKind = (typeof CATEGORY_KINDS)[number];

const DEFAULT_CATEGORIES: Array<{ kind: CategoryKind; systemKey: string; name: string; color: string }> = [
  { kind: "expense", systemKey: "food", name: "餐饮", color: "#f97316" },
  { kind: "expense", systemKey: "transport", name: "交通", color: "#0ea5e9" },
  { kind: "expense", systemKey: "shopping", name: "购物", color: "#ec4899" },
  { kind: "expense", systemKey: "housing", name: "居住", color: "#8b5cf6" },
  { kind: "expense", systemKey: "entertainment", name: "娱乐", color: "#eab308" },
  { kind: "expense", systemKey: "medical", name: "医疗", color: "#ef4444" },
  { kind: "expense", systemKey: "education", name: "教育", color: "#14b8a6" },
  { kind: "expense", systemKey: "digital", name: "数码", color: "#6366f1" },
  { kind: "expense", systemKey: "other", name: "其他", color: "#94a3b8" },
  { kind: "income", systemKey: "salary", name: "工资", color: "#10b981" },
  { kind: "income", systemKey: "bonus", name: "奖金", color: "#22c55e" },
  { kind: "income", systemKey: "investment", name: "理财收益", color: "#06b6d4" },
  { kind: "income", systemKey: "resale", name: "闲置变现", color: "#f59e0b" },
  { kind: "income", systemKey: "other", name: "其他", color: "#94a3b8" },
  { kind: "asset", systemKey: "electronics", name: "数码电子", color: "#6366f1" },
  { kind: "asset", systemKey: "home", name: "家电家居", color: "#f97316" },
  { kind: "asset", systemKey: "apparel", name: "服饰鞋包", color: "#ec4899" },
  { kind: "asset", systemKey: "vehicle", name: "交通出行", color: "#0ea5e9" },
  { kind: "asset", systemKey: "outdoor", name: "运动户外", color: "#22c55e" },
  { kind: "asset", systemKey: "collection", name: "收藏", color: "#eab308" },
  { kind: "asset", systemKey: "other", name: "其他", color: "#94a3b8" },
];

// ---------------------------------------------------------------------------
// Input helpers
// ---------------------------------------------------------------------------

type Body = Record<string, unknown>;

function has(body: Body, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined;
}

function text(value: unknown, field: string, max: number, options: { required?: boolean } = {}): string {
  if (value === undefined || value === null) {
    if (options.required) throw bad("BAD_REQUEST", `${field} is required`);
    return "";
  }
  if (typeof value !== "string") throw bad("BAD_REQUEST", `${field} must be a string`);
  const trimmed = value.trim();
  if (options.required && !trimmed) throw bad("BAD_REQUEST", `${field} is required`);
  if (trimmed.length > max) throw bad("BAD_REQUEST", `${field} is too long`);
  return trimmed;
}

function amount(value: unknown, field: string, options: { allowZero?: boolean; allowNegative?: boolean } = {}): number {
  if (!isAmountCents(value, options)) throw bad("INVALID_AMOUNT", `${field} must be an integer amount in cents`);
  return value;
}

function optionalAmount(value: unknown, field: string): number | null {
  return value === null || value === undefined ? null : amount(value, field, { allowZero: true });
}

function date(value: unknown, field: string, fallback?: string): string {
  if ((value === undefined || value === null || value === "") && fallback) return fallback;
  if (!isDateKey(value)) throw bad("INVALID_DATE", `${field} must be a valid YYYY-MM-DD date`);
  return value;
}

function optionalDate(value: unknown, field: string): string | null {
  return value === undefined || value === null || value === "" ? null : date(value, field);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) throw bad("BAD_REQUEST", `Invalid ${field}`);
  return value as T;
}

function optionalId(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 64) throw bad("BAD_REQUEST", `Invalid ${field}`);
  return value;
}

function sortOrder(value: unknown, fallback = 0): number {
  return Number.isSafeInteger(value) ? (value as number) : fallback;
}

function tags(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) throw bad("BAD_REQUEST", "tags must be an array of at most 20 strings");
  const result = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") throw bad("BAD_REQUEST", "tags must be strings");
    const trimmed = item.trim();
    if (trimmed.length > 32) throw bad("BAD_REQUEST", "tag is too long");
    if (trimmed) result.add(trimmed);
  }
  return [...result];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 客户端可传入 UUID 作为幂等键，防止弱网重试重复记账。 */
function clientId(value: unknown): string {
  if (value === undefined || value === null || value === "") return crypto.randomUUID();
  if (typeof value !== "string" || !UUID_RE.test(value)) throw bad("BAD_REQUEST", "id must be a UUID");
  return value.toLowerCase();
}

const TRANSACTION_BASE_FIELDS = [
  "type",
  "amountCents",
  "accountId",
  "targetAccountId",
  "categoryId",
  "occurredOn",
  "note",
  "tags",
  "linkedItemId",
  "linkedNoteId",
  "externalId",
  "payee",
  "source",
  "importHash",
  "timeAmountHash",
  "amountGrossCents",
  "refundCents",
] as const;

const TRANSACTION_CREATE_FIELDS = new Set<string>([
  ...TRANSACTION_BASE_FIELDS,
  "id",
  "createAssetItem",
]);

const TRANSACTION_UPDATE_FIELDS = new Set<string>(TRANSACTION_BASE_FIELDS);

const TRANSACTION_READONLY_FIELDS = new Set<string>([
  "importBatchId",
  "userId",
  "createdAt",
  "updatedAt",
  "deletedAt",
]);

function assertSupportedFields(body: Body, allowed: ReadonlySet<string>): void {
  const unsupported: string[] = [];
  const readOnly: string[] = [];
  for (const key of Object.keys(body)) {
    if (body[key] === undefined) continue;
    if (allowed.has(key)) continue;
    if (TRANSACTION_READONLY_FIELDS.has(key)) readOnly.push(key);
    else unsupported.push(key);
  }
  if (readOnly.length > 0 || unsupported.length > 0) {
    const parts: string[] = [];
    if (readOnly.length > 0) parts.push(`read-only field(s): ${readOnly.join(", ")}`);
    if (unsupported.length > 0) parts.push(`unsupported field(s): ${unsupported.join(", ")}`);
    throw bad("UNSUPPORTED_FIELD", `Transaction request contains ${parts.join("; ")}`);
  }
}

function optionalShortText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null || value === "") return null;
  const normalized = text(value, field, max);
  return normalized || null;
}

function now(): string {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

interface AccountRow {
  id: string;
  userId: string;
  name: string;
  type: AccountType;
  initialBalanceCents: number;
  icon: string;
  color: string;
  includeInNetWorth: number;
  sortOrder: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  balanceCents: number;
}

interface CategoryRow {
  parentId: string | null;
  id: string;
  userId: string;
  kind: CategoryKind;
  name: string;
  systemKey: string | null;
  icon: string;
  color: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

interface TransactionRow {
  id: string;
  userId: string;
  type: TransactionType;
  amountCents: number;
  categoryId: string | null;
  accountId: string;
  targetAccountId: string | null;
  occurredOn: string;
  note: string;
  tagsJson: string;
  linkedItemId: string | null;
  linkedNoteId: string | null;
  externalId: string | null;
  payee: string;
  source: string;
  importBatchId: string | null;
  importHash: string | null;
  timeAmountHash: string | null;
  amountGrossCents: number | null;
  refundCents: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AssetRow extends AssetMetricInput {
  id: string;
  userId: string;
  name: string;
  categoryId: string | null;
  warrantyUntil: string | null;
  note: string;
  linkedNoteId: string | null;
  purchaseTransactionId: string | null;
  saleTransactionId: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

const BALANCE_SQL = `
  a.initialBalanceCents + COALESCE((
    SELECT SUM(CASE
      WHEN t.accountId = a.id AND t.type IN ('income', 'adjustment') THEN t.amountCents
      WHEN t.accountId = a.id AND t.type IN ('expense', 'transfer') THEN -t.amountCents
      WHEN t.targetAccountId = a.id AND t.type = 'transfer' THEN t.amountCents
      ELSE 0 END)
    FROM finance_transactions t
    WHERE t.deletedAt IS NULL AND t.userId = a.userId AND (t.accountId = a.id OR t.targetAccountId = a.id)
  ), 0)`;

export class FinanceService {
  constructor(private readonly db: Database.Database, private readonly userId: string) {}

  // ----- Categories -------------------------------------------------------

  ensureDefaultCategories(): void {
    const exists = this.db.prepare("SELECT 1 FROM finance_categories WHERE userId = ? LIMIT 1").get(this.userId);
    if (exists) return;
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO finance_categories (id, userId, kind, name, systemKey, color, sortOrder)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    this.db.transaction(() => {
      DEFAULT_CATEGORIES.forEach((category, index) => {
        insert.run(crypto.randomUUID(), this.userId, category.kind, category.name, category.systemKey, category.color, index);
      });
    })();
  }

  listCategories(kind?: string) {
    this.ensureDefaultCategories();
    const params: unknown[] = [this.userId];
    let sql = "SELECT * FROM finance_categories WHERE userId = ? AND deletedAt IS NULL";
    if (kind) {
      sql += " AND kind = ?";
      params.push(oneOf(kind, CATEGORY_KINDS, "kind"));
    }
    sql += " ORDER BY kind ASC, sortOrder ASC, createdAt ASC";
    return (this.db.prepare(sql).all(...params) as CategoryRow[]).map(publicCategory);
  }

  private getCategory(id: string): CategoryRow {
    const row = this.db.prepare(
      "SELECT * FROM finance_categories WHERE id = ? AND userId = ? AND deletedAt IS NULL",
    ).get(id, this.userId) as CategoryRow | undefined;
    if (!row) throw notFound("Category");
    return row;
  }

  createCategory(body: Body) {
    const kind = oneOf(body.kind, CATEGORY_KINDS, "kind");
    const parentId = optionalId(body.parentId, "parentId");
    const id = crypto.randomUUID();
    this.db.transaction(() => {
      if (parentId) {
        const parent = this.getCategory(parentId);
        if (parent.kind !== kind) throw bad("CATEGORY_KIND_MISMATCH", "上下级分类类型必须一致");
        if (parent.parentId) throw bad("CATEGORY_DEPTH_LIMIT", "最多支持二级分类");
      }
      this.db.prepare(`
        INSERT INTO finance_categories (id, userId, kind, parentId, name, icon, color, sortOrder)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, this.userId, kind, parentId,
        text(body.name, "name", 40, { required: true }),
        text(body.icon, "icon", 40),
        text(body.color, "color", 20),
        sortOrder(body.sortOrder),
      );
    }).immediate();
    return publicCategory(this.getCategory(id));
  }

  updateCategory(id: string, body: Body) {
    const current = this.getCategory(id);
    if (has(body, "parentId") && optionalId(body.parentId, "parentId") !== current.parentId) {
      throw bad("BAD_REQUEST", "不支持更改上级分类");
    }
    const name = has(body, "name") ? text(body.name, "name", 40, { required: true }) : current.name;
    // 用户改名后不再按系统键翻译默认分类名。
    const systemKey = name !== current.name ? null : current.systemKey;
    this.db.prepare(`
      UPDATE finance_categories
      SET name = ?, systemKey = ?, icon = ?, color = ?, sortOrder = ?, updatedAt = datetime('now')
      WHERE id = ? AND userId = ?
    `).run(
      name, systemKey,
      has(body, "icon") ? text(body.icon, "icon", 40) : current.icon,
      has(body, "color") ? text(body.color, "color", 20) : current.color,
      has(body, "sortOrder") ? sortOrder(body.sortOrder, current.sortOrder) : current.sortOrder,
      id, this.userId,
    );
    return publicCategory(this.getCategory(id));
  }

  deleteCategory(id: string) {
    this.db.transaction(() => {
      this.getCategory(id);
      const child = this.db.prepare("SELECT 1 FROM finance_categories WHERE userId = ? AND parentId = ? AND deletedAt IS NULL LIMIT 1")
        .get(this.userId, id);
      if (child) throw new FinanceError(409, "CATEGORY_HAS_CHILDREN", "请先删除该分类下的二级分类");
      // 只软删除当前分类，保留历史记录上的完整路径。
      this.db.prepare("UPDATE finance_categories SET deletedAt = ?, updatedAt = datetime('now') WHERE id = ? AND userId = ?")
        .run(now(), id, this.userId);
    }).immediate();
    return { success: true };
  }

  // ----- Accounts ---------------------------------------------------------

  listAccounts(includeArchived = true) {
    const rows = this.db.prepare(`
      SELECT a.*, ${BALANCE_SQL} AS balanceCents
      FROM finance_accounts a
      WHERE a.userId = ? AND a.deletedAt IS NULL ${includeArchived ? "" : "AND a.archivedAt IS NULL"}
      ORDER BY a.sortOrder ASC, a.createdAt ASC
    `).all(this.userId) as AccountRow[];
    return rows.map(publicAccount);
  }

  private getAccountRow(id: string): AccountRow {
    const row = this.db.prepare(`
      SELECT a.*, ${BALANCE_SQL} AS balanceCents
      FROM finance_accounts a
      WHERE a.id = ? AND a.userId = ? AND a.deletedAt IS NULL
    `).get(id, this.userId) as AccountRow | undefined;
    if (!row) throw notFound("Account");
    return row;
  }

  getAccount(id: string) {
    return publicAccount(this.getAccountRow(id));
  }

  private accountHasTransactions(id: string): boolean {
    return !!this.db.prepare(`
      SELECT 1 FROM finance_transactions
      WHERE userId = ? AND deletedAt IS NULL AND (accountId = ? OR targetAccountId = ?) LIMIT 1
    `).get(this.userId, id, id);
  }

  createAccount(body: Body) {
    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO finance_accounts (id, userId, name, type, initialBalanceCents, icon, color, includeInNetWorth, sortOrder)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.userId,
      text(body.name, "name", 60, { required: true }),
      oneOf(body.type, ACCOUNT_TYPES, "type"),
      has(body, "initialBalanceCents")
        ? amount(body.initialBalanceCents, "initialBalanceCents", { allowZero: true, allowNegative: true })
        : 0,
      text(body.icon, "icon", 40),
      text(body.color, "color", 20),
      body.includeInNetWorth === false ? 0 : 1,
      sortOrder(body.sortOrder),
    );
    return this.getAccount(id);
  }

  updateAccount(id: string, body: Body) {
    const current = this.getAccountRow(id);
    let initialBalanceCents = current.initialBalanceCents;
    if (has(body, "initialBalanceCents")) {
      const next = amount(body.initialBalanceCents, "initialBalanceCents", { allowZero: true, allowNegative: true });
      // 已有流水的账户只能通过「余额校准」生成调整流水，不直接改写期初余额。
      if (next !== current.initialBalanceCents && this.accountHasTransactions(id)) {
        throw new FinanceError(409, "USE_ADJUSTMENT", "Account has transactions; use balance adjustment instead");
      }
      initialBalanceCents = next;
    }
    const archivedAt = has(body, "archived")
      ? (body.archived === true ? current.archivedAt ?? now() : null)
      : current.archivedAt;
    this.db.prepare(`
      UPDATE finance_accounts
      SET name = ?, type = ?, initialBalanceCents = ?, icon = ?, color = ?, includeInNetWorth = ?,
          sortOrder = ?, archivedAt = ?, updatedAt = datetime('now')
      WHERE id = ? AND userId = ?
    `).run(
      has(body, "name") ? text(body.name, "name", 60, { required: true }) : current.name,
      has(body, "type") ? oneOf(body.type, ACCOUNT_TYPES, "type") : current.type,
      initialBalanceCents,
      has(body, "icon") ? text(body.icon, "icon", 40) : current.icon,
      has(body, "color") ? text(body.color, "color", 20) : current.color,
      has(body, "includeInNetWorth") ? (body.includeInNetWorth === false ? 0 : 1) : current.includeInNetWorth,
      has(body, "sortOrder") ? sortOrder(body.sortOrder, current.sortOrder) : current.sortOrder,
      archivedAt,
      id, this.userId,
    );
    return this.getAccount(id);
  }

  deleteAccount(id: string) {
    this.getAccountRow(id);
    if (this.accountHasTransactions(id)) {
      throw new FinanceError(409, "ACCOUNT_IN_USE", "Account has transactions; archive it instead");
    }
    this.db.prepare("UPDATE finance_accounts SET deletedAt = ?, updatedAt = datetime('now') WHERE id = ? AND userId = ?")
      .run(now(), id, this.userId);
    return { success: true };
  }

  /** 余额校准：读取当前余额并写入差额调整流水，读与写在同一事务内。 */
  adjustAccount(id: string, body: Body) {
    const actual = amount(body.actualBalanceCents, "actualBalanceCents", { allowZero: true, allowNegative: true });
    const occurredOn = date(body.occurredOn, "occurredOn", localDateKey());
    const note = text(body.note, "note", 2000);
    return this.db.transaction(() => {
      const account = this.getAccountRow(id);
      const diff = actual - account.balanceCents;
      if (diff === 0) return { transaction: null, account: publicAccount(account) };
      const txId = crypto.randomUUID();
      this.db.prepare(`
        INSERT INTO finance_transactions (id, userId, type, amountCents, accountId, occurredOn, note)
        VALUES (?, ?, 'adjustment', ?, ?, ?, ?)
      `).run(txId, this.userId, diff, id, occurredOn, note);
      return { transaction: this.getTransaction(txId), account: this.getAccount(id) };
    })();
  }

  // ----- Transactions -----------------------------------------------------

  private getTransactionRow(id: string): TransactionRow {
    const row = this.db.prepare(
      "SELECT * FROM finance_transactions WHERE id = ? AND userId = ? AND deletedAt IS NULL",
    ).get(id, this.userId) as TransactionRow | undefined;
    if (!row) throw notFound("Transaction");
    return row;
  }

  private transactionSelect(where: string): string {
    return `
      SELECT t.*,
        c.name AS categoryName, c.systemKey AS categorySystemKey, c.color AS categoryColor,
        p.id AS parentId, p.name AS parentName, p.systemKey AS parentSystemKey, p.color AS parentColor,
        a.name AS accountName, ta.name AS targetAccountName, i.name AS linkedItemName
      FROM finance_transactions t
      LEFT JOIN finance_categories c ON c.id = t.categoryId AND c.userId = t.userId
      LEFT JOIN finance_categories p ON p.id = c.parentId AND p.userId = c.userId
      LEFT JOIN finance_accounts a ON a.id = t.accountId AND a.userId = t.userId
      LEFT JOIN finance_accounts ta ON ta.id = t.targetAccountId AND ta.userId = t.userId
      LEFT JOIN finance_asset_items i ON i.id = t.linkedItemId AND i.userId = t.userId AND i.deletedAt IS NULL
      WHERE ${where}`;
  }

  getTransaction(id: string) {
    const row = this.db.prepare(this.transactionSelect("t.id = ? AND t.userId = ? AND t.deletedAt IS NULL"))
      .get(id, this.userId) as (TransactionRow & Record<string, unknown>) | undefined;
    if (!row) throw notFound("Transaction");
    return publicTransaction(row);
  }

  private buildTransactionFilter(query: Record<string, string | undefined>): { whereSql: string; params: unknown[] } {
    const where = ["t.userId = ?", "t.deletedAt IS NULL"];
    const params: unknown[] = [this.userId];
    if (query.month) {
      if (!isMonthKey(query.month)) throw bad("INVALID_DATE", "month must be YYYY-MM");
      const range = monthRange(query.month);
      where.push("t.occurredOn >= ?", "t.occurredOn <= ?");
      params.push(range.from, range.to);
    }
    if (query.type) {
      where.push("t.type = ?");
      params.push(oneOf(query.type, TRANSACTION_TYPES, "type"));
    }
    if (query.categoryId) {
      where.push("(t.categoryId = ? OR t.categoryId IN (SELECT id FROM finance_categories WHERE userId = ? AND parentId = ?))");
      params.push(query.categoryId, this.userId, query.categoryId);
    }
    if (query.accountId) {
      where.push("(t.accountId = ? OR t.targetAccountId = ?)");
      params.push(query.accountId, query.accountId);
    }
    if (query.itemId) {
      where.push("t.linkedItemId = ?");
      params.push(query.itemId);
    }
    if (query.importBatchId) {
      where.push("t.importBatchId = ?");
      params.push(query.importBatchId);
    }
    if (query.source) {
      where.push("t.source = ?");
      params.push(query.source.trim().slice(0, 40));
    }
    const keyword = query.keyword?.trim();
    if (keyword) {
      where.push("(t.note LIKE ? ESCAPE '\\' OR t.payee LIKE ? ESCAPE '\\' OR t.tagsJson LIKE ? ESCAPE '\\')");
      const like = `%${keyword.slice(0, 100).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      params.push(like, like, like);
    }
    return { whereSql: where.join(" AND "), params };
  }

  private parseTransactionPagination(query: Record<string, string | undefined>): { limit: number; offset: number } {
    const DEFAULT_LIMIT = 5000;
    const MAX_LIMIT = 5000;

    let limit = DEFAULT_LIMIT;
    const rawLimit = query.limit?.trim();
    if (rawLimit !== undefined && rawLimit !== "") {
      if (!/^\d+$/.test(rawLimit)) throw bad("INVALID_PAGINATION", "limit must be an integer between 1 and 5000");
      const parsed = Number(rawLimit);
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
        throw bad("INVALID_PAGINATION", "limit must be an integer between 1 and 5000");
      }
      limit = parsed;
    }

    const rawOffset = query.offset?.trim();
    const rawPage = query.page?.trim();
    let parsedPage: number | null = null;
    if (rawPage !== undefined && rawPage !== "") {
      if (!/^\d+$/.test(rawPage)) throw bad("INVALID_PAGINATION", "page must be an integer >= 1");
      const parsed = Number(rawPage);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        throw bad("INVALID_PAGINATION", "page must be an integer >= 1");
      }
      parsedPage = parsed;
    }

    let offset = 0;
    if (rawOffset !== undefined && rawOffset !== "") {
      if (!/^\d+$/.test(rawOffset)) throw bad("INVALID_PAGINATION", "offset must be a non-negative integer");
      const parsed = Number(rawOffset);
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        throw bad("INVALID_PAGINATION", "offset must be a non-negative integer");
      }
      offset = parsed;
    } else if (parsedPage !== null) {
      offset = (parsedPage - 1) * limit;
    }

    return { limit, offset };
  }

  listTransactionsPage(query: Record<string, string | undefined>): {
    items: ReturnType<typeof publicTransaction>[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  } {
    const { whereSql, params } = this.buildTransactionFilter(query);
    const { limit, offset } = this.parseTransactionPagination(query);
    const totalRow = this.db.prepare(
      `SELECT COUNT(*) AS total FROM finance_transactions t WHERE ${whereSql}`,
    ).get(...params) as { total: number } | undefined;
    const total = Number(totalRow?.total ?? 0);
    const rows = this.db.prepare(
      `${this.transactionSelect(whereSql)} ORDER BY t.occurredOn DESC, t.createdAt DESC, t.id DESC LIMIT ? OFFSET ?`,
    ).all(...params, limit, offset) as Array<TransactionRow & Record<string, unknown>>;
    const items = rows.map(publicTransaction);
    return {
      items,
      total,
      limit,
      offset,
      hasMore: offset + items.length < total,
    };
  }

  listTransactions(query: Record<string, string | undefined>) {
    return this.listTransactionsPage(query).items;
  }

  private listAllTransactionsForExport(query: Record<string, string | undefined>) {
    const hasExplicitPagination =
      (query.limit !== undefined && query.limit.trim() !== "")
      || (query.offset !== undefined && query.offset.trim() !== "")
      || (query.page !== undefined && query.page.trim() !== "");
    if (hasExplicitPagination) return this.listTransactions(query);
    const { whereSql, params } = this.buildTransactionFilter(query);
    const rows = this.db.prepare(
      `${this.transactionSelect(whereSql)} ORDER BY t.occurredOn DESC, t.createdAt DESC, t.id DESC`,
    ).all(...params) as Array<TransactionRow & Record<string, unknown>>;
    return rows.map(publicTransaction);
  }

  private assertOwnedAccount(id: string | null, field: string): string {
    if (!id) throw bad("BAD_REQUEST", `${field} is required`);
    const ok = this.db.prepare("SELECT 1 FROM finance_accounts WHERE id = ? AND userId = ? AND deletedAt IS NULL").get(id, this.userId);
    if (!ok) throw notFound("Account");
    return id;
  }

  private assertCategoryKind(id: string | null, kind: CategoryKind): string | null {
    if (!id) return null;
    const category = this.getCategory(id);
    if (category.kind !== kind) throw bad("CATEGORY_KIND_MISMATCH", `Category must be a ${kind} category`);
    return id;
  }

  private assertOwnedItem(id: string | null): string | null {
    if (!id) return null;
    const ok = this.db.prepare("SELECT 1 FROM finance_asset_items WHERE id = ? AND userId = ? AND deletedAt IS NULL").get(id, this.userId);
    if (!ok) throw notFound("Asset item");
    return id;
  }

  /** 只允许关联自己创建的笔记。 */
  private assertOwnedNote(id: string | null): string | null {
    if (!id) return null;
    const ok = this.db.prepare("SELECT 1 FROM notes WHERE id = ? AND userId = ?").get(id, this.userId);
    if (!ok) throw notFound("Note");
    return id;
  }

  /** 校验并规范化流水字段；base 为编辑时的原记录。 */
  private normalizeTransaction(body: Body, base?: TransactionRow) {
    const pick = (key: string) => (has(body, key) ? body[key] : base ? (base as unknown as Body)[key] : undefined);
    const type = oneOf(pick("type"), TRANSACTION_TYPES, "type");
    const amountCents = amount(pick("amountCents"), "amountCents", { allowNegative: type === "adjustment" });
    const accountId = this.assertOwnedAccount(optionalId(pick("accountId"), "accountId"), "accountId");
    let targetAccountId: string | null = null;
    if (type === "transfer") {
      targetAccountId = this.assertOwnedAccount(optionalId(pick("targetAccountId"), "targetAccountId"), "targetAccountId");
      if (targetAccountId === accountId) throw bad("SAME_ACCOUNT", "Transfer accounts must differ");
    }
    const categoryKind: CategoryKind | null = type === "expense" || type === "income" ? type : null;
    const categoryId = categoryKind ? this.assertCategoryKind(optionalId(pick("categoryId"), "categoryId"), categoryKind) : null;
    const tagValue = has(body, "tags") ? body.tags : base ? JSON.parse(base.tagsJson) : undefined;
    const externalId = optionalShortText(pick("externalId"), "externalId", 160);
    const payee = text(pick("payee"), "payee", 200);
    const source = text(pick("source"), "source", 40);
    const importHash = optionalShortText(pick("importHash"), "importHash", 128);
    const timeAmountHash = optionalShortText(pick("timeAmountHash"), "timeAmountHash", 128);
    const rawGross = pick("amountGrossCents");
    const amountGrossCents = rawGross === undefined || rawGross === null
      ? null
      : amount(rawGross, "amountGrossCents", { allowZero: true });
    const rawRefund = pick("refundCents");
    const refundCents = rawRefund === undefined || rawRefund === null
      ? 0
      : amount(rawRefund, "refundCents", { allowZero: true });
    return {
      type,
      amountCents,
      accountId,
      targetAccountId,
      categoryId,
      occurredOn: date(pick("occurredOn"), "occurredOn", localDateKey()),
      note: text(pick("note"), "note", 2000),
      tagsJson: JSON.stringify(tags(tagValue)),
      linkedItemId: this.assertOwnedItem(optionalId(pick("linkedItemId"), "linkedItemId")),
      linkedNoteId: this.assertOwnedNote(optionalId(pick("linkedNoteId"), "linkedNoteId")),
      externalId,
      payee,
      source,
      importHash,
      timeAmountHash,
      amountGrossCents,
      refundCents,
    };
  }

  /** 创建流水；expense 可附带 createAssetItem，在同一事务内建物品并双向关联。 */
  createTransaction(body: Body): { created: boolean; transaction: ReturnType<FinanceService["getTransaction"]>; item?: ReturnType<FinanceService["getAsset"]> } {
    assertSupportedFields(body, TRANSACTION_CREATE_FIELDS);
    const id = clientId(body.id);
    return this.db.transaction(() => {
      const existing = this.db.prepare("SELECT userId FROM finance_transactions WHERE id = ?").get(id) as { userId: string } | undefined;
      if (existing) {
        if (existing.userId !== this.userId) throw new FinanceError(409, "ID_CONFLICT", "Transaction id already exists");
        const row = this.db.prepare("SELECT * FROM finance_transactions WHERE id = ?").get(id) as TransactionRow;
        if (row.deletedAt) throw new FinanceError(409, "ID_CONFLICT", "Transaction id already exists");
        return { created: false, transaction: this.getTransaction(id) };
      }
      const tx = this.normalizeTransaction(body);
      const itemInput = body.createAssetItem;
      if (itemInput !== undefined && itemInput !== null && itemInput !== false && tx.type !== "expense") {
        throw bad("BAD_REQUEST", "createAssetItem is only supported for expense transactions");
      }
      this.insertTransaction(id, tx);
      if (itemInput && typeof itemInput === "object") {
        const itemBody: Body = {
          ...(itemInput as Body),
          purchasePriceCents: tx.amountCents,
          purchasedOn: tx.occurredOn,
          status: "active",
        };
        const itemId = this.insertAsset(crypto.randomUUID(), itemBody, { purchaseTransactionId: id });
        this.db.prepare("UPDATE finance_transactions SET linkedItemId = ? WHERE id = ? AND userId = ?").run(itemId, id, this.userId);
        return { created: true, transaction: this.getTransaction(id), item: this.getAsset(itemId) };
      }
      return { created: true, transaction: this.getTransaction(id) };
    })();
  }

  private insertTransaction(id: string, tx: ReturnType<FinanceService["normalizeTransaction"]>): void {
    try {
      this.db.prepare(`
        INSERT INTO finance_transactions (
          id, userId, type, amountCents, categoryId, accountId, targetAccountId, occurredOn,
          note, tagsJson, linkedItemId, linkedNoteId,
          externalId, payee, source, importHash, timeAmountHash, amountGrossCents, refundCents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, this.userId, tx.type, tx.amountCents, tx.categoryId, tx.accountId, tx.targetAccountId, tx.occurredOn,
        tx.note, tx.tagsJson, tx.linkedItemId, tx.linkedNoteId,
        tx.externalId, tx.payee, tx.source, tx.importHash, tx.timeAmountHash, tx.amountGrossCents, tx.refundCents,
      );
    } catch (error) {
      if (isUniqueExternalIdError(error)) {
        throw new FinanceError(409, "EXTERNAL_ID_CONFLICT", "Transaction externalId already exists");
      }
      throw error;
    }
  }

  private saleItemFor(transactionId: string): AssetRow | undefined {
    return this.db.prepare(
      "SELECT * FROM finance_asset_items WHERE saleTransactionId = ? AND userId = ? AND deletedAt IS NULL",
    ).get(transactionId, this.userId) as AssetRow | undefined;
  }

  updateTransaction(id: string, body: Body) {
    assertSupportedFields(body, TRANSACTION_UPDATE_FIELDS);
    return this.db.transaction(() => {
      const current = this.getTransactionRow(id);
      const locked = current.type === "adjustment"
        ? ["type", "amountCents", "accountId"]
        : this.saleItemFor(id) ? ["type", "amountCents", "accountId", "linkedItemId"] : [];
      for (const key of locked) {
        if (has(body, key) && body[key] !== (current as unknown as Body)[key]) {
          throw new FinanceError(409, "TRANSACTION_LOCKED", `${key} cannot be changed for this transaction`);
        }
      }
      const tx = this.normalizeTransaction(body, current);
      try {
        this.db.prepare(`
          UPDATE finance_transactions
          SET type = ?, amountCents = ?, categoryId = ?, accountId = ?, targetAccountId = ?, occurredOn = ?,
              note = ?, tagsJson = ?, linkedItemId = ?, linkedNoteId = ?,
              externalId = ?, payee = ?, source = ?, importHash = ?, timeAmountHash = ?, amountGrossCents = ?, refundCents = ?,
              updatedAt = datetime('now')
          WHERE id = ? AND userId = ?
        `).run(
          tx.type, tx.amountCents, tx.categoryId, tx.accountId, tx.targetAccountId, tx.occurredOn,
          tx.note, tx.tagsJson, tx.linkedItemId, tx.linkedNoteId,
          tx.externalId, tx.payee, tx.source, tx.importHash, tx.timeAmountHash, tx.amountGrossCents, tx.refundCents,
          id, this.userId,
        );
      } catch (error) {
        if (isUniqueExternalIdError(error)) {
          throw new FinanceError(409, "EXTERNAL_ID_CONFLICT", "Transaction externalId already exists");
        }
        throw error;
      }
      const saleItem = this.saleItemFor(id);
      if (saleItem && tx.occurredOn !== current.occurredOn) {
        this.db.prepare("UPDATE finance_asset_items SET endedOn = ?, updatedAt = datetime('now') WHERE id = ? AND userId = ?")
          .run(tx.occurredOn, saleItem.id, this.userId);
      }
      return this.getTransaction(id);
    })();
  }

  /** 软删除流水（余额自动回滚）；若为物品购入/售出流水，同事务内解除关联或撤销出售。 */
  deleteTransaction(id: string) {
    this.db.transaction(() => {
      this.getTransactionRow(id);
      this.db.prepare("UPDATE finance_transactions SET deletedAt = ?, updatedAt = datetime('now') WHERE id = ? AND userId = ?")
        .run(now(), id, this.userId);
      this.db.prepare(`
        UPDATE finance_asset_items SET purchaseTransactionId = NULL, updatedAt = datetime('now')
        WHERE purchaseTransactionId = ? AND userId = ?
      `).run(id, this.userId);
      this.db.prepare(`
        UPDATE finance_asset_items
        SET status = 'active', soldPriceCents = NULL, endedOn = NULL, saleTransactionId = NULL, updatedAt = datetime('now')
        WHERE saleTransactionId = ? AND userId = ?
      `).run(id, this.userId);
    })();
    return { success: true };
  }

  // ----- Assets -----------------------------------------------------------

  private getAssetRow(id: string): AssetRow {
    const row = this.db.prepare(
      "SELECT * FROM finance_asset_items WHERE id = ? AND userId = ? AND deletedAt IS NULL",
    ).get(id, this.userId) as AssetRow | undefined;
    if (!row) throw notFound("Asset item");
    return row;
  }

  private assetSelect(where: string): string {
    return `
      SELECT i.*, c.name AS categoryName, c.systemKey AS categorySystemKey, c.color AS categoryColor,
        p.id AS parentId, p.name AS parentName, p.systemKey AS parentSystemKey, p.color AS parentColor
      FROM finance_asset_items i
      LEFT JOIN finance_categories c ON c.id = i.categoryId AND c.userId = i.userId
      LEFT JOIN finance_categories p ON p.id = c.parentId AND p.userId = c.userId
      WHERE ${where}`;
  }

  getAsset(id: string, today = localDateKey()) {
    const row = this.db.prepare(this.assetSelect("i.id = ? AND i.userId = ? AND i.deletedAt IS NULL"))
      .get(id, this.userId) as (AssetRow & Record<string, unknown>) | undefined;
    if (!row) throw notFound("Asset item");
    return publicAsset(row, today);
  }

  getAssetDetail(id: string, today = localDateKey()) {
    const item = this.getAsset(id, today);
    const transactions = this.db.prepare(
      `${this.transactionSelect("t.userId = ? AND t.deletedAt IS NULL AND (t.linkedItemId = ? OR t.id IN (?, ?))")}
       ORDER BY t.occurredOn DESC, t.createdAt DESC`,
    ).all(this.userId, id, item.purchaseTransactionId ?? "", item.saleTransactionId ?? "") as Array<TransactionRow & Record<string, unknown>>;
    return { ...item, transactions: transactions.map(publicTransaction) };
  }

  listAssets(query: Record<string, string | undefined>, today = localDateKey()) {
    const where = ["i.userId = ?", "i.deletedAt IS NULL"];
    const params: unknown[] = [this.userId];
    if (query.status) {
      where.push("i.status = ?");
      params.push(oneOf(query.status, ASSET_STATUSES, "status"));
    }
    if (query.categoryId) {
      where.push("(i.categoryId = ? OR i.categoryId IN (SELECT id FROM finance_categories WHERE userId = ? AND parentId = ?))");
      params.push(query.categoryId, this.userId, query.categoryId);
    }
    const keyword = query.keyword?.trim();
    if (keyword) {
      where.push("(i.name LIKE ? ESCAPE '\\' OR i.note LIKE ? ESCAPE '\\')");
      const like = `%${keyword.slice(0, 100).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      params.push(like, like);
    }
    const rows = this.db.prepare(`${this.assetSelect(where.join(" AND "))} ORDER BY i.purchasedOn DESC, i.createdAt DESC`)
      .all(...params) as Array<AssetRow & Record<string, unknown>>;
    return rows.map((row) => publicAsset(row, today));
  }

  /** 校验并规范化物品字段；base 为编辑时的原记录。 */
  private normalizeAsset(body: Body, base?: AssetRow) {
    const pick = (key: string) => (has(body, key) ? body[key] : base ? (base as unknown as Body)[key] : undefined);
    const purchasePriceCents = amount(pick("purchasePriceCents") ?? 0, "purchasePriceCents", { allowZero: true });
    const valuationMode = oneOf<ValuationMode>(pick("valuationMode") ?? "manual", ["manual", "depreciation"], "valuationMode");
    const rate = pick("annualDepreciationBp");
    if (rate !== null && rate !== undefined && !(Number.isSafeInteger(rate) && (rate as number) >= 0 && (rate as number) <= 10_000)) {
      throw bad("BAD_REQUEST", "annualDepreciationBp must be an integer between 0 and 10000");
    }
    if (valuationMode === "depreciation" && (rate === null || rate === undefined)) {
      throw bad("BAD_REQUEST", "annualDepreciationBp is required for depreciation mode");
    }
    const target = pick("targetDays");
    if (target !== null && target !== undefined && !(Number.isSafeInteger(target) && (target as number) > 0 && (target as number) <= 36_500)) {
      throw bad("BAD_REQUEST", "targetDays must be a positive integer");
    }
    const manualValue = pick("manualValueCents");
    return {
      name: text(pick("name"), "name", 100, { required: true }),
      categoryId: this.assertCategoryKind(optionalId(pick("categoryId"), "categoryId"), "asset"),
      purchasePriceCents,
      extraCostCents: amount(pick("extraCostCents") ?? 0, "extraCostCents", { allowZero: true }),
      valuationMode,
      // 手动估值缺省时以购入价作为初始估值。
      manualValueCents: manualValue === undefined ? purchasePriceCents : optionalAmount(manualValue, "manualValueCents"),
      annualDepreciationBp: (rate ?? null) as number | null,
      salvageValueCents: amount(pick("salvageValueCents") ?? 0, "salvageValueCents", { allowZero: true }),
      purchasedOn: date(pick("purchasedOn"), "purchasedOn", localDateKey()),
      startedOn: optionalDate(pick("startedOn"), "startedOn"),
      warrantyUntil: optionalDate(pick("warrantyUntil"), "warrantyUntil"),
      targetDays: (target ?? null) as number | null,
      note: text(pick("note"), "note", 2000),
      linkedNoteId: this.assertOwnedNote(optionalId(pick("linkedNoteId"), "linkedNoteId")),
    };
  }

  private insertAsset(id: string, body: Body, links: { purchaseTransactionId?: string } = {}): string {
    const item = this.normalizeAsset(body);
    const status = oneOf<AssetStatus>(body.status ?? "active", ASSET_STATUSES, "status");
    const soldPriceCents = status === "sold"
      ? (has(body, "soldPriceCents") ? amount(body.soldPriceCents, "soldPriceCents", { allowZero: true }) : 0)
      : null;
    const endedOn = status === "retired" || status === "sold"
      ? date(body.endedOn ?? body.soldOn, "endedOn", localDateKey())
      : null;
    this.db.prepare(`
      INSERT INTO finance_asset_items (
        id, userId, name, categoryId, status, purchasePriceCents, extraCostCents, valuationMode,
        manualValueCents, annualDepreciationBp, salvageValueCents, purchasedOn, startedOn, endedOn,
        soldPriceCents, warrantyUntil, targetDays, note, linkedNoteId, purchaseTransactionId
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.userId, item.name, item.categoryId, status, item.purchasePriceCents, item.extraCostCents, item.valuationMode,
      item.manualValueCents, item.annualDepreciationBp, item.salvageValueCents, item.purchasedOn, item.startedOn, endedOn,
      soldPriceCents, item.warrantyUntil, item.targetDays, item.note, item.linkedNoteId, links.purchaseTransactionId ?? null,
    );
    return id;
  }

  createAsset(body: Body) {
    const id = clientId(body.id);
    return this.db.transaction(() => {
      const existing = this.db.prepare("SELECT userId, deletedAt FROM finance_asset_items WHERE id = ?").get(id) as { userId: string; deletedAt: string | null } | undefined;
      if (existing) {
        if (existing.userId !== this.userId || existing.deletedAt) throw new FinanceError(409, "ID_CONFLICT", "Asset id already exists");
        return { created: false, item: this.getAsset(id) };
      }
      this.insertAsset(id, body);
      return { created: true, item: this.getAsset(id) };
    })();
  }

  updateAsset(id: string, body: Body) {
    return this.db.transaction(() => {
      const current = this.getAssetRow(id);
      const item = this.normalizeAsset(body, current);
      let status = current.status;
      let endedOn = current.endedOn;
      let soldPriceCents = current.soldPriceCents;
      if (has(body, "status") && body.status !== current.status) {
        if (current.status === "sold" && current.saleTransactionId) {
          throw new FinanceError(409, "ASSET_SOLD", "Delete the sale transaction to undo a sale");
        }
        status = oneOf<AssetStatus>(body.status, ASSET_STATUSES, "status");
      }
      if (status === "sold") {
        if (has(body, "soldPriceCents")) {
          if (current.saleTransactionId && body.soldPriceCents !== current.soldPriceCents) {
            throw new FinanceError(409, "ASSET_SOLD", "Delete the sale transaction to change a linked sale price");
          }
          soldPriceCents = amount(body.soldPriceCents, "soldPriceCents", { allowZero: true });
        } else if (soldPriceCents === null) {
          soldPriceCents = 0;
        }
        endedOn = date(body.endedOn ?? body.soldOn, "endedOn", current.endedOn ?? localDateKey());
      } else if (status === "retired") {
        endedOn = date(body.endedOn, "endedOn", current.endedOn ?? localDateKey());
        soldPriceCents = null;
      } else {
        endedOn = null;
        soldPriceCents = null;
      }
      this.db.prepare(`
        UPDATE finance_asset_items
        SET name = ?, categoryId = ?, status = ?, purchasePriceCents = ?, extraCostCents = ?, valuationMode = ?,
            manualValueCents = ?, annualDepreciationBp = ?, salvageValueCents = ?, purchasedOn = ?, startedOn = ?,
            endedOn = ?, soldPriceCents = ?, warrantyUntil = ?, targetDays = ?, note = ?, linkedNoteId = ?, updatedAt = datetime('now')
        WHERE id = ? AND userId = ?
      `).run(
        item.name, item.categoryId, status, item.purchasePriceCents, item.extraCostCents, item.valuationMode,
        item.manualValueCents, item.annualDepreciationBp, item.salvageValueCents, item.purchasedOn, item.startedOn,
        endedOn, soldPriceCents, item.warrantyUntil, item.targetDays, item.note, item.linkedNoteId, id, this.userId,
      );
      return this.getAsset(id);
    })();
  }

  /** 软删除物品；流水作为账目历史保留，仅解除关联。 */
  deleteAsset(id: string) {
    this.db.transaction(() => {
      this.getAssetRow(id);
      this.db.prepare("UPDATE finance_asset_items SET deletedAt = ?, updatedAt = datetime('now') WHERE id = ? AND userId = ?")
        .run(now(), id, this.userId);
      this.db.prepare("UPDATE finance_transactions SET linkedItemId = NULL, updatedAt = datetime('now') WHERE linkedItemId = ? AND userId = ?")
        .run(id, this.userId);
    })();
    return { success: true };
  }

  /** 卖出回血：同一事务内标记已售出并生成收入流水（成交价为 0 时不生成流水）。 */
  sellAsset(id: string, body: Body) {
    const soldPriceCents = amount(body.soldPriceCents, "soldPriceCents", { allowZero: true });
    const soldOn = date(body.soldOn, "soldOn", localDateKey());
    const note = text(body.note, "note", 2000);
    return this.db.transaction(() => {
      const item = this.getAssetRow(id);
      if (item.status === "sold") throw new FinanceError(409, "ALREADY_SOLD", "Asset item is already sold");
      let saleTransactionId: string | null = null;
      if (soldPriceCents > 0) {
        this.ensureDefaultCategories();
        const accountId = this.assertOwnedAccount(optionalId(body.accountId, "accountId"), "accountId");
        const categoryId = optionalId(body.categoryId, "categoryId")
          ? this.assertCategoryKind(optionalId(body.categoryId, "categoryId"), "income")
          : (this.db.prepare(
            "SELECT id FROM finance_categories WHERE userId = ? AND kind = 'income' AND systemKey = 'resale' AND deletedAt IS NULL",
          ).get(this.userId) as { id: string } | undefined)?.id ?? null;
        saleTransactionId = crypto.randomUUID();
        this.db.prepare(`
          INSERT INTO finance_transactions (id, userId, type, amountCents, categoryId, accountId, occurredOn, note, linkedItemId)
          VALUES (?, ?, 'income', ?, ?, ?, ?, ?, ?)
        `).run(saleTransactionId, this.userId, soldPriceCents, categoryId, accountId, soldOn, note, id);
      }
      this.db.prepare(`
        UPDATE finance_asset_items
        SET status = 'sold', soldPriceCents = ?, endedOn = ?, saleTransactionId = ?, updatedAt = datetime('now')
        WHERE id = ? AND userId = ?
      `).run(soldPriceCents, soldOn, saleTransactionId, id, this.userId);
      return {
        item: this.getAsset(id),
        transaction: saleTransactionId ? this.getTransaction(saleTransactionId) : null,
      };
    })();
  }

  // ----- Overview ---------------------------------------------------------

  overview(month: string, includeAssets: boolean, today = localDateKey()) {
    if (!isMonthKey(month)) throw bad("INVALID_DATE", "month must be YYYY-MM");
    this.ensureDefaultCategories();
    const accounts = this.listAccounts(true).filter((account) => account.includeInNetWorth);
    const funds = summarizeBalances(accounts.map((account) => account.balanceCents));

    const heldItems = this.listAssets({}, today).filter((item) => item.status === "active" || item.status === "idle");
    const assets = {
      currentValueCents: heldItems.reduce((sum, item) => sum + item.metrics.currentValueCents, 0),
      totalCostCents: heldItems.reduce((sum, item) => sum + item.metrics.totalCostCents, 0),
      activeCount: heldItems.filter((item) => item.status === "active").length,
      idleCount: heldItems.filter((item) => item.status === "idle").length,
      dailyCostCents: heldItems.reduce((sum, item) => sum + item.metrics.dailyCostCents, 0),
    };

    const firstMonth = shiftMonth(month, -5);
    const trendRows = this.db.prepare(`
      SELECT substr(occurredOn, 1, 7) AS month, type, SUM(amountCents) AS total
      FROM finance_transactions
      WHERE userId = ? AND deletedAt IS NULL AND type IN ('income', 'expense') AND occurredOn >= ? AND occurredOn <= ?
      GROUP BY substr(occurredOn, 1, 7), type
    `).all(this.userId, `${firstMonth}-01`, monthRange(month).to) as Array<{ month: string; type: "income" | "expense"; total: number }>;
    const trend = Array.from({ length: 6 }, (_, index) => {
      const key = shiftMonth(firstMonth, index);
      const pick = (type: string) => trendRows.find((row) => row.month === key && row.type === type)?.total ?? 0;
      return { month: key, incomeCents: pick("income"), expenseCents: pick("expense") };
    });
    const current = trend[trend.length - 1];

    const { from, to } = monthRange(month);
    const expenseByCategory = this.db.prepare(`
      SELECT COALESCE(p.id, t.categoryId) AS categoryId, COALESCE(p.name, c.name) AS name,
        CASE WHEN p.id IS NULL THEN c.systemKey ELSE p.systemKey END AS systemKey,
        COALESCE(p.color, c.color) AS color, SUM(t.amountCents) AS amountCents
      FROM finance_transactions t
      LEFT JOIN finance_categories c ON c.id = t.categoryId AND c.userId = t.userId
      LEFT JOIN finance_categories p ON p.id = c.parentId AND p.userId = c.userId
      WHERE t.userId = ? AND t.deletedAt IS NULL AND t.type = 'expense' AND t.occurredOn >= ? AND t.occurredOn <= ?
      GROUP BY COALESCE(p.id, t.categoryId)
      ORDER BY amountCents DESC
    `).all(this.userId, from, to);

    const byCategory = new Map<string, { categoryId: string | null; name: string | null; systemKey: string | null; color: string | null; valueCents: number }>();
    for (const item of heldItems) {
      const root = item.categoryParent ?? {
        id: item.categoryId, name: item.categoryName, systemKey: item.categorySystemKey, color: item.categoryColor,
      };
      const key = root.id ?? "";
      const entry = byCategory.get(key) ?? {
        categoryId: root.id, name: root.name, systemKey: root.systemKey, color: root.color, valueCents: 0,
      };
      entry.valueCents += item.metrics.currentValueCents;
      byCategory.set(key, entry);
    }

    return {
      month,
      includeAssets,
      netWorthCents: funds.netCents + (includeAssets ? assets.currentValueCents : 0),
      funds,
      assets,
      monthSummary: {
        incomeCents: current.incomeCents,
        expenseCents: current.expenseCents,
        balanceCents: current.incomeCents - current.expenseCents,
      },
      trend,
      expenseByCategory,
      assetValueByCategory: [...byCategory.values()].sort((a, b) => b.valueCents - a.valueCents),
      topDailyCost: [...heldItems]
        .sort((a, b) => b.metrics.dailyCostCents - a.metrics.dailyCostCents)
        .slice(0, 5)
        .map((item) => ({ id: item.id, name: item.name, dailyCostCents: item.metrics.dailyCostCents, holdingDays: item.metrics.holdingDays })),
    };
  }

  // ----- CSV --------------------------------------------------------------

  exportCsv(type: string, query: Record<string, string | undefined>, lang: "zh-CN" | "en", today = localDateKey()): string {
    const labels = CSV_LABELS[lang];
    const lines: string[] = [];
    if (type === "transactions") {
      lines.push(labels.transactionHeader.join(","));
      for (const tx of this.listAllTransactionsForExport(query)) {
        lines.push([
          csvCell(tx.occurredOn),
          csvCell(labels.type[tx.type]),
          csvCell(centsToYuanString(tx.amountCents)),
          csvCell([tx.categoryParent?.name, tx.categoryName].filter(Boolean).join(" / "), { text: true }),
          csvCell(tx.accountName, { text: true }),
          csvCell(tx.targetAccountName, { text: true }),
          csvCell(tx.note, { text: true }),
          csvCell(tx.tags.join(" "), { text: true }),
          csvCell(tx.linkedItemName, { text: true }),
          csvCell(tx.payee, { text: true }),
          csvCell(tx.source, { text: true }),
          csvCell(tx.externalId, { text: true }),
        ].join(","));
      }
    } else if (type === "assets") {
      lines.push(labels.assetHeader.join(","));
      for (const item of this.listAssets(query, today)) {
        lines.push([
          csvCell(item.name, { text: true }),
          csvCell([item.categoryParent?.name, item.categoryName].filter(Boolean).join(" / "), { text: true }),
          csvCell(labels.status[item.status]),
          csvCell(centsToYuanString(item.purchasePriceCents)),
          csvCell(centsToYuanString(item.extraCostCents)),
          csvCell(centsToYuanString(item.metrics.currentValueCents)),
          csvCell(item.soldPriceCents === null ? "" : centsToYuanString(item.soldPriceCents)),
          csvCell(item.purchasedOn),
          csvCell(item.endedOn),
          csvCell(item.metrics.holdingDays),
          csvCell(centsToYuanString(item.metrics.dailyCostCents)),
          csvCell(item.note, { text: true }),
        ].join(","));
      }
    } else {
      throw bad("BAD_REQUEST", "type must be transactions or assets");
    }
    // UTF-8 BOM：Excel 打开中文不乱码。
    return `﻿${lines.join("\r\n")}\r\n`;
  }
}

const CSV_LABELS = {
  "zh-CN": {
    transactionHeader: ["日期", "类型", "金额(元)", "分类", "账户", "目标账户", "备注", "标签", "关联物品", "交易对方", "来源", "外部单号"],
    assetHeader: ["名称", "分类", "状态", "购入价(元)", "附加成本(元)", "当前价值(元)", "售出价(元)", "购入日期", "结束日期", "持有天数", "日均成本(元)", "备注"],
    type: { expense: "支出", income: "收入", transfer: "转账", adjustment: "余额校准" },
    status: { active: "在役", idle: "闲置", sold: "已售出", retired: "已退役" },
  },
  en: {
    transactionHeader: ["Date", "Type", "Amount", "Category", "Account", "Target account", "Note", "Tags", "Linked item", "Payee", "Source", "External ID"],
    assetHeader: ["Name", "Category", "Status", "Purchase price", "Extra cost", "Current value", "Sold price", "Purchased on", "Ended on", "Holding days", "Daily cost", "Note"],
    type: { expense: "Expense", income: "Income", transfer: "Transfer", adjustment: "Adjustment" },
    status: { active: "Active", idle: "Idle", sold: "Sold", retired: "Retired" },
  },
} as const;

function isUniqueExternalIdError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; message?: string };
  return (
    (err.code === "SQLITE_CONSTRAINT_UNIQUE" || err.code === "SQLITE_CONSTRAINT")
    && typeof err.message === "string"
    && err.message.includes("externalId")
  );
}

// ---------------------------------------------------------------------------
// Response mappers（去掉 userId / deletedAt 等内部字段）
// ---------------------------------------------------------------------------

function publicCategory(row: CategoryRow) {
  return {
    id: row.id, kind: row.kind, parentId: row.parentId, name: row.name, systemKey: row.systemKey, icon: row.icon, color: row.color,
    sortOrder: row.sortOrder, createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

function publicAccount(row: AccountRow) {
  return {
    id: row.id, name: row.name, type: row.type, initialBalanceCents: row.initialBalanceCents, balanceCents: row.balanceCents,
    icon: row.icon, color: row.color, includeInNetWorth: row.includeInNetWorth === 1, sortOrder: row.sortOrder,
    archived: !!row.archivedAt, createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

function categoryParent(row: Record<string, unknown>) {
  return row.parentId ? {
    id: row.parentId as string, name: row.parentName as string,
    systemKey: row.parentSystemKey as string | null, color: row.parentColor as string,
  } : null;
}

function publicTransaction(row: TransactionRow & Record<string, unknown>) {
  return {
    id: row.id, type: row.type, amountCents: row.amountCents, categoryId: row.categoryId,
    categoryParent: categoryParent(row),
    categoryName: (row.categoryName as string | null) ?? null,
    categorySystemKey: (row.categorySystemKey as string | null) ?? null,
    categoryColor: (row.categoryColor as string | null) ?? null,
    accountId: row.accountId, accountName: (row.accountName as string | null) ?? null,
    targetAccountId: row.targetAccountId, targetAccountName: (row.targetAccountName as string | null) ?? null,
    occurredOn: row.occurredOn, note: row.note, tags: JSON.parse(row.tagsJson) as string[],
    linkedItemId: row.linkedItemId, linkedItemName: (row.linkedItemName as string | null) ?? null,
    linkedNoteId: row.linkedNoteId,
    externalId: row.externalId ?? null,
    payee: row.payee ?? "",
    source: row.source ?? "",
    importBatchId: row.importBatchId ?? null,
    importHash: row.importHash ?? null,
    timeAmountHash: row.timeAmountHash ?? null,
    amountGrossCents: row.amountGrossCents ?? null,
    refundCents: row.refundCents ?? 0,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

function publicAsset(row: AssetRow & Record<string, unknown>, today: string) {
  const metrics: AssetMetrics = computeAssetMetrics(row, today);
  return {
    id: row.id, name: row.name, categoryId: row.categoryId,
    categoryParent: categoryParent(row),
    categoryName: (row.categoryName as string | null) ?? null,
    categorySystemKey: (row.categorySystemKey as string | null) ?? null,
    categoryColor: (row.categoryColor as string | null) ?? null,
    status: row.status, purchasePriceCents: row.purchasePriceCents, extraCostCents: row.extraCostCents,
    valuationMode: row.valuationMode, manualValueCents: row.manualValueCents, annualDepreciationBp: row.annualDepreciationBp,
    salvageValueCents: row.salvageValueCents, purchasedOn: row.purchasedOn, startedOn: row.startedOn, endedOn: row.endedOn,
    soldPriceCents: row.soldPriceCents, warrantyUntil: row.warrantyUntil, targetDays: row.targetDays, note: row.note,
    linkedNoteId: row.linkedNoteId, purchaseTransactionId: row.purchaseTransactionId, saleTransactionId: row.saleTransactionId,
    createdAt: row.createdAt, updatedAt: row.updatedAt, metrics,
  };
}
