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
  isTimeKey,
  localDateKey,
  monthRange,
  shiftMonth,
  summarizeBalances,
} from "../lib/financeMath";
import { hasPermission, resolveNotePermission, resolveTrashedNotePermission } from "../middleware/acl.js";

export class FinanceError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409, readonly code: string, message: string) {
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

/** 记账时分：空值表示只记日期。 */
function optionalTime(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isTimeKey(value)) throw bad("INVALID_TIME", `${field} must be a valid HH:mm time`);
  return value;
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

export const MAX_CATEGORY_DEPTH = 3;
export const MAX_LINKED_NOTES = 20;

/** 关联笔记 ID 列表：去重保序，最多 MAX_LINKED_NOTES 条。 */
function noteIdList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw bad("BAD_REQUEST", `${field} must be an array`);
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item || item.length > 64) throw bad("BAD_REQUEST", `Invalid ${field}`);
    if (!result.includes(item)) result.push(item);
  }
  if (result.length > MAX_LINKED_NOTES) {
    throw bad("TOO_MANY_LINKED_NOTES", `${field} must contain at most ${MAX_LINKED_NOTES} notes`);
  }
  return result;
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
  id: string;
  userId: string;
  kind: CategoryKind;
  parentId: string | null;
  name: string;
  systemKey: string | null;
  icon: string;
  color: string;
  sortOrder: number;
  deletedAt: string | null;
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
  occurredTime: string | null;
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
  location: string;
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

/** 同一天内按时分倒序；只有日期的旧流水排在有时分的之后。 */
const TRANSACTION_ORDER = "t.occurredOn DESC, COALESCE(t.occurredTime, '') DESC, t.createdAt DESC, t.id DESC";

type CategoryIndex = Map<string, CategoryRow>;

/** 自根到该分类（含自身）的链；父节点缺失或数据成环时就此截断。 */
function categoryChain(index: CategoryIndex, id: string | null | undefined): CategoryRow[] {
  const chain: CategoryRow[] = [];
  const seen = new Set<string>();
  let cursor = id ? index.get(id) : undefined;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    chain.unshift(cursor);
    cursor = cursor.parentId ? index.get(cursor.parentId) : undefined;
  }
  return chain;
}

function categoryPath(index: CategoryIndex, id: string | null | undefined) {
  return categoryChain(index, id).map((row) => ({ id: row.id, name: row.name, systemKey: row.systemKey }));
}

/** 分类自身及全部后代 ID；含已软删的后代，使按父分类筛选与报表汇总口径一致。 */
function categorySubtreeIds(index: CategoryIndex, rootId: string): string[] {
  const ids = [rootId];
  const seen = new Set(ids);
  for (let i = 0; i < ids.length; i += 1) {
    for (const row of index.values()) {
      if (row.parentId === ids[i] && !seen.has(row.id)) {
        seen.add(row.id);
        ids.push(row.id);
      }
    }
  }
  return ids;
}

/** 以该分类为根的在用子树层数（叶子为 1），用于移动分类时的深度校验。 */
function liveSubtreeHeight(index: CategoryIndex, rootId: string, seen = new Set<string>()): number {
  seen.add(rootId);
  let height = 1;
  for (const row of index.values()) {
    if (row.parentId === rootId && !row.deletedAt && !seen.has(row.id)) {
      height = Math.max(height, 1 + liveSubtreeHeight(index, row.id, seen));
    }
  }
  return height;
}

export interface CategoryAmountNode {
  categoryId: string | null;
  parentId: string | null;
  depth: number;
  name: string | null;
  systemKey: string | null;
  color: string | null;
  /** 自身 + 全部后代的金额。 */
  amountCents: number;
  /** 直接记在该分类上的金额。 */
  selfAmountCents: number;
}

/**
 * 把按分类求和的金额汇总成最多三级的树（扁平返回，按层级、金额倒序）。
 * 每笔流水只计入自身分类一次：节点 amountCents = selfAmountCents + 子节点 amountCents，
 * 一级节点之和等于总额；未分类流水归入 categoryId 为 null 的一级节点。
 */
function rollupCategoryAmounts(
  rows: Array<{ categoryId: string | null; amountCents: number }>,
  index: CategoryIndex,
): CategoryAmountNode[] {
  const nodes = new Map<string, CategoryAmountNode>();
  for (const row of rows) {
    // 超过三级的历史数据（理论上不会出现）并入第三级祖先。
    const chain = categoryChain(index, row.categoryId).slice(0, MAX_CATEGORY_DEPTH);
    if (chain.length === 0) {
      const node = nodes.get("") ?? {
        categoryId: null, parentId: null, depth: 1, name: null, systemKey: null, color: null, amountCents: 0, selfAmountCents: 0,
      };
      node.amountCents += row.amountCents;
      node.selfAmountCents += row.amountCents;
      nodes.set("", node);
      continue;
    }
    chain.forEach((category, position) => {
      const node = nodes.get(category.id) ?? {
        categoryId: category.id,
        parentId: position === 0 ? null : chain[position - 1].id,
        depth: position + 1,
        name: category.name,
        systemKey: category.systemKey,
        color: category.color,
        amountCents: 0,
        selfAmountCents: 0,
      };
      node.amountCents += row.amountCents;
      if (position === chain.length - 1) node.selfAmountCents += row.amountCents;
      nodes.set(category.id, node);
    });
  }
  return [...nodes.values()].sort((a, b) => a.depth - b.depth || b.amountCents - a.amountCents);
}

/** 请求里的关联笔记；未提供时返回 undefined（编辑时保持原关联）。旧字段 linkedNoteId 视为只含一条的列表。 */
function requestedNoteIds(body: Body): string[] | undefined {
  if (has(body, "linkedNoteIds")) return noteIdList(body.linkedNoteIds, "linkedNoteIds");
  if (has(body, "linkedNoteId")) {
    const single = optionalId(body.linkedNoteId, "linkedNoteId");
    return single ? [single] : [];
  }
  return undefined;
}

export interface FinanceServiceOptions {
  /**
   * 能否读取笔记（标题、关联新笔记）。浏览器会话为 true；API Token 需要 notes:read 且不受资源范围限制，
   * 否则只有 finance:* 权限的 Token 就能借物品关联读到笔记标题。
   */
  canReadNotes?: boolean;
}

export type LinkedNoteSummary = {
  id: string;
  title: string | null;
  updatedAt: string | null;
  isTrashed: boolean;
  status: "active" | "trashed" | "unavailable";
};

export class FinanceService {
  private readonly canReadNotes: boolean;

  constructor(private readonly db: Database.Database, private readonly userId: string, options: FinanceServiceOptions = {}) {
    this.canReadNotes = options.canReadNotes ?? true;
  }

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
    const index = this.categoryIndex();
    return (this.db.prepare(sql).all(...params) as CategoryRow[]).map((row) => publicCategory(row, index));
  }

  /** 当前用户全部分类（含已软删，供历史流水显示路径与汇总）。 */
  private categoryIndex(): CategoryIndex {
    const rows = this.db.prepare("SELECT * FROM finance_categories WHERE userId = ?").all(this.userId) as CategoryRow[];
    return new Map(rows.map((row) => [row.id, row]));
  }

  /** 校验父分类：同用户、在用、同 kind、不成环，且挂上去后整棵子树不超过三级。 */
  private resolveParent(kind: CategoryKind, value: unknown, selfId?: string): string | null {
    const parentId = optionalId(value, "parentId");
    if (!parentId) return null;
    const index = this.categoryIndex();
    const parent = index.get(parentId);
    if (!parent || parent.deletedAt) throw notFound("Parent category");
    if (parent.kind !== kind) throw bad("CATEGORY_KIND_MISMATCH", `Parent category must be a ${kind} category`);
    const chain = categoryChain(index, parentId);
    if (selfId && chain.some((row) => row.id === selfId)) {
      throw bad("CATEGORY_CYCLE", "A category cannot be moved under itself or its subcategories");
    }
    const height = selfId ? liveSubtreeHeight(index, selfId) : 1;
    if (chain.length + height > MAX_CATEGORY_DEPTH) {
      throw bad("CATEGORY_DEPTH_EXCEEDED", `Categories support at most ${MAX_CATEGORY_DEPTH} levels`);
    }
    return parentId;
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
    const name = text(body.name, "name", 40, { required: true });
    const parentId = this.resolveParent(kind, body.parentId);
    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO finance_categories (id, userId, kind, parentId, name, icon, color, sortOrder)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.userId, kind, parentId, name,
      text(body.icon, "icon", 40),
      text(body.color, "color", 20),
      sortOrder(body.sortOrder),
    );
    return publicCategory(this.getCategory(id), this.categoryIndex());
  }

  updateCategory(id: string, body: Body) {
    const current = this.getCategory(id);
    const name = has(body, "name") ? text(body.name, "name", 40, { required: true }) : current.name;
    // 用户改名后不再按系统键翻译默认分类名。
    const systemKey = name !== current.name ? null : current.systemKey;
    const parentId = has(body, "parentId") ? this.resolveParent(current.kind, body.parentId, id) : current.parentId;
    this.db.prepare(`
      UPDATE finance_categories
      SET name = ?, systemKey = ?, parentId = ?, icon = ?, color = ?, sortOrder = ?, updatedAt = datetime('now')
      WHERE id = ? AND userId = ?
    `).run(
      name, systemKey, parentId,
      has(body, "icon") ? text(body.icon, "icon", 40) : current.icon,
      has(body, "color") ? text(body.color, "color", 20) : current.color,
      has(body, "sortOrder") ? sortOrder(body.sortOrder, current.sortOrder) : current.sortOrder,
      id, this.userId,
    );
    return publicCategory(this.getCategory(id), this.categoryIndex());
  }

  deleteCategory(id: string) {
    this.getCategory(id);
    const child = this.db.prepare(
      "SELECT 1 FROM finance_categories WHERE userId = ? AND parentId = ? AND deletedAt IS NULL LIMIT 1",
    ).get(this.userId, id);
    if (child) throw new FinanceError(409, "CATEGORY_HAS_CHILDREN", "Delete or move its subcategories first");
    // 历史流水保留 categoryId，列表按 JOIN 仍能显示原分类名。
    this.db.prepare("UPDATE finance_categories SET deletedAt = ?, updatedAt = datetime('now') WHERE id = ? AND userId = ?")
      .run(now(), id, this.userId);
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
        a.name AS accountName, ta.name AS targetAccountName, i.name AS linkedItemName
      FROM finance_transactions t
      LEFT JOIN finance_categories c ON c.id = t.categoryId AND c.userId = t.userId
      LEFT JOIN finance_accounts a ON a.id = t.accountId AND a.userId = t.userId
      LEFT JOIN finance_accounts ta ON ta.id = t.targetAccountId AND ta.userId = t.userId
      LEFT JOIN finance_asset_items i ON i.id = t.linkedItemId AND i.userId = t.userId AND i.deletedAt IS NULL
      WHERE ${where}`;
  }

  getTransaction(id: string) {
    const row = this.db.prepare(this.transactionSelect("t.id = ? AND t.userId = ? AND t.deletedAt IS NULL"))
      .get(id, this.userId) as (TransactionRow & Record<string, unknown>) | undefined;
    if (!row) throw notFound("Transaction");
    return publicTransaction(row, this.categoryIndex());
  }

  private buildTransactionFilter(
    query: Record<string, string | undefined>,
    index: CategoryIndex,
  ): { whereSql: string; params: unknown[] } {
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
      // 按一级/二级分类筛选时包含全部后代分类的流水。
      const ids = categorySubtreeIds(index, query.categoryId);
      where.push(`t.categoryId IN (${ids.map(() => "?").join(", ")})`);
      params.push(...ids);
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
    const index = this.categoryIndex();
    const { whereSql, params } = this.buildTransactionFilter(query, index);
    const { limit, offset } = this.parseTransactionPagination(query);
    const totalRow = this.db.prepare(
      `SELECT COUNT(*) AS total FROM finance_transactions t WHERE ${whereSql}`,
    ).get(...params) as { total: number } | undefined;
    const total = Number(totalRow?.total ?? 0);
    const rows = this.db.prepare(
      `${this.transactionSelect(whereSql)} ORDER BY ${TRANSACTION_ORDER} LIMIT ? OFFSET ?`,
    ).all(...params, limit, offset) as Array<TransactionRow & Record<string, unknown>>;
    const items = rows.map((row) => publicTransaction(row, index));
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
    const index = this.categoryIndex();
    const { whereSql, params } = this.buildTransactionFilter(query, index);
    const rows = this.db.prepare(
      `${this.transactionSelect(whereSql)} ORDER BY ${TRANSACTION_ORDER}`,
    ).all(...params) as Array<TransactionRow & Record<string, unknown>>;
    return rows.map((row) => publicTransaction(row, index));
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
    const rawExternalId = pick("externalId");
    const externalId = rawExternalId === undefined || rawExternalId === null || rawExternalId === ""
      ? null
      : text(rawExternalId, "externalId", 160);
    const payee = text(pick("payee"), "payee", 200);
    const source = text(pick("source"), "source", 40);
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
      occurredTime: optionalTime(pick("occurredTime"), "occurredTime"),
      note: text(pick("note"), "note", 2000),
      tagsJson: JSON.stringify(tags(tagValue)),
      linkedItemId: this.assertOwnedItem(optionalId(pick("linkedItemId"), "linkedItemId")),
      linkedNoteId: this.assertOwnedNote(optionalId(pick("linkedNoteId"), "linkedNoteId")),
      externalId,
      payee,
      source,
      amountGrossCents,
      refundCents,
    };
  }

  /** 创建流水；expense 可附带 createAssetItem，在同一事务内建物品并双向关联。 */
  createTransaction(body: Body): { created: boolean; transaction: ReturnType<FinanceService["getTransaction"]>; item?: ReturnType<FinanceService["getAsset"]> } {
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
          id, userId, type, amountCents, categoryId, accountId, targetAccountId, occurredOn, occurredTime,
          note, tagsJson, linkedItemId, linkedNoteId,
          externalId, payee, source, amountGrossCents, refundCents
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, this.userId, tx.type, tx.amountCents, tx.categoryId, tx.accountId, tx.targetAccountId, tx.occurredOn, tx.occurredTime,
        tx.note, tx.tagsJson, tx.linkedItemId, tx.linkedNoteId,
        tx.externalId, tx.payee, tx.source, tx.amountGrossCents, tx.refundCents,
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
          SET type = ?, amountCents = ?, categoryId = ?, accountId = ?, targetAccountId = ?, occurredOn = ?, occurredTime = ?,
              note = ?, tagsJson = ?, linkedItemId = ?, linkedNoteId = ?,
              externalId = ?, payee = ?, source = ?, amountGrossCents = ?, refundCents = ?,
              updatedAt = datetime('now')
          WHERE id = ? AND userId = ?
        `).run(
          tx.type, tx.amountCents, tx.categoryId, tx.accountId, tx.targetAccountId, tx.occurredOn, tx.occurredTime,
          tx.note, tx.tagsJson, tx.linkedItemId, tx.linkedNoteId,
          tx.externalId, tx.payee, tx.source, tx.amountGrossCents, tx.refundCents,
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
      SELECT i.*, c.name AS categoryName, c.systemKey AS categorySystemKey, c.color AS categoryColor
      FROM finance_asset_items i
      LEFT JOIN finance_categories c ON c.id = i.categoryId AND c.userId = i.userId
      WHERE ${where}`;
  }

  getAsset(id: string, today = localDateKey()) {
    const row = this.db.prepare(this.assetSelect("i.id = ? AND i.userId = ? AND i.deletedAt IS NULL"))
      .get(id, this.userId) as (AssetRow & Record<string, unknown>) | undefined;
    if (!row) throw notFound("Asset item");
    return publicAsset(row, today, this.categoryIndex(), this.linkedNoteIdsByAsset(id).get(id) ?? []);
  }

  getAssetDetail(id: string, today = localDateKey()) {
    const item = this.getAsset(id, today);
    const index = this.categoryIndex();
    const transactions = this.db.prepare(
      `${this.transactionSelect("t.userId = ? AND t.deletedAt IS NULL AND (t.linkedItemId = ? OR t.id IN (?, ?))")}
       ORDER BY ${TRANSACTION_ORDER}`,
    ).all(this.userId, id, item.purchaseTransactionId ?? "", item.saleTransactionId ?? "") as Array<TransactionRow & Record<string, unknown>>;
    return {
      ...item,
      linkedNotes: this.linkedNoteSummaries(item.linkedNoteIds),
      transactions: transactions.map((row) => publicTransaction(row, index)),
    };
  }

  /** 物品 → 关联笔记 ID（按 sortOrder）；不传 assetId 时取当前用户全部物品。 */
  private linkedNoteIdsByAsset(assetId?: string): Map<string, string[]> {
    const rows = this.db.prepare(`
      SELECT an.assetId AS assetId, an.noteId AS noteId
      FROM finance_asset_notes an
      JOIN finance_asset_items i ON i.id = an.assetId
      WHERE i.userId = ? ${assetId ? "AND an.assetId = ?" : ""}
      ORDER BY an.sortOrder ASC, an.createdAt ASC
    `).all(...(assetId ? [this.userId, assetId] : [this.userId])) as Array<{ assetId: string; noteId: string }>;
    const map = new Map<string, string[]>();
    for (const row of rows) map.set(row.assetId, [...(map.get(row.assetId) ?? []), row.noteId]);
    return map;
  }

  /** 新关联的笔记必须存在、不在回收站，且当前用户至少可读；无权与不存在一律 404，不泄露存在性。 */
  private assertLinkableNote(noteId: string): void {
    if (!this.canReadNotes) {
      throw new FinanceError(403, "API_TOKEN_SCOPE_REQUIRED", "Linking notes requires the notes:read scope");
    }
    const note = this.db.prepare("SELECT isTrashed FROM notes WHERE id = ?").get(noteId) as { isTrashed: number | null } | undefined;
    if (!note || note.isTrashed || !hasPermission(resolveNotePermission(noteId, this.userId).permission, "read")) {
      throw new FinanceError(404, "NOTE_NOT_FOUND", "Note not found");
    }
  }

  /**
   * 整体替换物品的关联笔记并保持顺序。只校验新加入的笔记；已关联的笔记即使后来进了回收站或
   * 失去权限也原样保留，由详情接口标记状态，避免编辑物品时因旧关联报错。
   */
  private replaceAssetNotes(assetId: string, noteIds: string[]): void {
    const current = new Set(this.linkedNoteIdsByAsset(assetId).get(assetId) ?? []);
    for (const noteId of noteIds) {
      if (!current.has(noteId)) this.assertLinkableNote(noteId);
    }
    this.db.prepare("DELETE FROM finance_asset_notes WHERE assetId = ?").run(assetId);
    const insert = this.db.prepare("INSERT INTO finance_asset_notes (assetId, noteId, sortOrder) VALUES (?, ?, ?)");
    noteIds.forEach((noteId, position) => insert.run(assetId, noteId, position));
    // 旧列保留第一条关联，兼容只认 linkedNoteId 的老客户端。
    this.db.prepare("UPDATE finance_asset_items SET linkedNoteId = ? WHERE id = ? AND userId = ?")
      .run(noteIds[0] ?? null, assetId, this.userId);
  }

  /** 详情里的关联笔记摘要：已删除或无权访问的只回传 ID 并标记 unavailable，详情本身不失败。 */
  private linkedNoteSummaries(noteIds: string[]): LinkedNoteSummary[] {
    const select = this.db.prepare("SELECT title, updatedAt, isTrashed FROM notes WHERE id = ?");
    return noteIds.map((id) => {
      const hidden: LinkedNoteSummary = { id, title: null, updatedAt: null, isTrashed: false, status: "unavailable" };
      if (!this.canReadNotes) return hidden;
      const note = select.get(id) as { title: string; updatedAt: string; isTrashed: number | null } | undefined;
      if (!note) return hidden;
      const trashed = !!note.isTrashed;
      const access = trashed ? resolveTrashedNotePermission(id, this.userId) : resolveNotePermission(id, this.userId);
      if (!hasPermission(access.permission, "read")) return hidden;
      return { id, title: note.title, updatedAt: note.updatedAt, isTrashed: trashed, status: trashed ? "trashed" : "active" };
    });
  }

  /** 历史使用/存放地点，最近使用的在前，供输入建议与列表筛选。 */
  listAssetLocations(): string[] {
    const rows = this.db.prepare(`
      SELECT location, MAX(updatedAt) AS lastUsedAt
      FROM finance_asset_items
      WHERE userId = ? AND deletedAt IS NULL AND location <> ''
      GROUP BY location
      ORDER BY lastUsedAt DESC, location ASC
      LIMIT 50
    `).all(this.userId) as Array<{ location: string }>;
    return rows.map((row) => row.location);
  }

  listAssets(query: Record<string, string | undefined>, today = localDateKey()) {
    const where = ["i.userId = ?", "i.deletedAt IS NULL"];
    const params: unknown[] = [this.userId];
    if (query.status) {
      where.push("i.status = ?");
      params.push(oneOf(query.status, ASSET_STATUSES, "status"));
    }
    const index = this.categoryIndex();
    if (query.categoryId) {
      const ids = categorySubtreeIds(index, query.categoryId);
      where.push(`i.categoryId IN (${ids.map(() => "?").join(", ")})`);
      params.push(...ids);
    }
    const location = query.location?.trim();
    if (location) {
      where.push("i.location = ?");
      params.push(location.slice(0, 60));
    }
    const keyword = query.keyword?.trim();
    if (keyword) {
      where.push("(i.name LIKE ? ESCAPE '\\' OR i.note LIKE ? ESCAPE '\\')");
      const like = `%${keyword.slice(0, 100).replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      params.push(like, like);
    }
    const rows = this.db.prepare(`${this.assetSelect(where.join(" AND "))} ORDER BY i.purchasedOn DESC, i.createdAt DESC`)
      .all(...params) as Array<AssetRow & Record<string, unknown>>;
    const links = this.linkedNoteIdsByAsset();
    return rows.map((row) => publicAsset(row, today, index, links.get(row.id) ?? []));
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
      location: text(pick("location"), "location", 60),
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
        soldPriceCents, warrantyUntil, targetDays, note, location, purchaseTransactionId
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.userId, item.name, item.categoryId, status, item.purchasePriceCents, item.extraCostCents, item.valuationMode,
      item.manualValueCents, item.annualDepreciationBp, item.salvageValueCents, item.purchasedOn, item.startedOn, endedOn,
      soldPriceCents, item.warrantyUntil, item.targetDays, item.note, item.location, links.purchaseTransactionId ?? null,
    );
    const noteIds = requestedNoteIds(body);
    if (noteIds?.length) this.replaceAssetNotes(id, noteIds);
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
            endedOn = ?, soldPriceCents = ?, warrantyUntil = ?, targetDays = ?, note = ?, location = ?, updatedAt = datetime('now')
        WHERE id = ? AND userId = ?
      `).run(
        item.name, item.categoryId, status, item.purchasePriceCents, item.extraCostCents, item.valuationMode,
        item.manualValueCents, item.annualDepreciationBp, item.salvageValueCents, item.purchasedOn, item.startedOn,
        endedOn, soldPriceCents, item.warrantyUntil, item.targetDays, item.note, item.location, id, this.userId,
      );
      const noteIds = requestedNoteIds(body);
      if (noteIds) this.replaceAssetNotes(id, noteIds);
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
    const expenseRows = this.db.prepare(`
      SELECT t.categoryId AS categoryId, SUM(t.amountCents) AS amountCents
      FROM finance_transactions t
      WHERE t.userId = ? AND t.deletedAt IS NULL AND t.type = 'expense' AND t.occurredOn >= ? AND t.occurredOn <= ?
      GROUP BY t.categoryId
    `).all(this.userId, from, to) as Array<{ categoryId: string | null; amountCents: number }>;
    // 扁平的三级汇总树供前端下钻；expenseByCategory 保持旧结构，只给一级汇总，兼容旧客户端。
    const expenseCategoryTree = rollupCategoryAmounts(expenseRows, this.categoryIndex());
    const expenseByCategory = expenseCategoryTree
      .filter((node) => node.depth === 1)
      .map(({ categoryId, name, systemKey, color, amountCents }) => ({ categoryId, name, systemKey, color, amountCents }));

    const byCategory = new Map<string, { categoryId: string | null; name: string | null; systemKey: string | null; color: string | null; valueCents: number }>();
    for (const item of heldItems) {
      const key = item.categoryId ?? "";
      const entry = byCategory.get(key) ?? {
        categoryId: item.categoryId, name: item.categoryName, systemKey: item.categorySystemKey, color: item.categoryColor, valueCents: 0,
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
      expenseCategoryTree,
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
          csvCell(csvCategory(tx.categoryPath, tx.categoryName), { text: true }),
          csvCell(tx.accountName, { text: true }),
          csvCell(tx.targetAccountName, { text: true }),
          csvCell(tx.note, { text: true }),
          csvCell(tx.tags.join(" "), { text: true }),
          csvCell(tx.linkedItemName, { text: true }),
          csvCell(tx.payee, { text: true }),
          csvCell(tx.source, { text: true }),
          csvCell(tx.externalId, { text: true }),
          csvCell(tx.occurredTime),
        ].join(","));
      }
    } else if (type === "assets") {
      lines.push(labels.assetHeader.join(","));
      for (const item of this.listAssets(query, today)) {
        lines.push([
          csvCell(item.name, { text: true }),
          csvCell(csvCategory(item.categoryPath, item.categoryName), { text: true }),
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
          csvCell(item.location, { text: true }),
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
    // 新列只追加在末尾，保持既有列位置不变。
    transactionHeader: ["日期", "类型", "金额(元)", "分类", "账户", "目标账户", "备注", "标签", "关联物品", "交易对方", "来源", "外部单号", "时间"],
    assetHeader: ["名称", "分类", "状态", "购入价(元)", "附加成本(元)", "当前价值(元)", "售出价(元)", "购入日期", "结束日期", "持有天数", "日均成本(元)", "备注", "地点"],
    type: { expense: "支出", income: "收入", transfer: "转账", adjustment: "余额校准" },
    status: { active: "在役", idle: "闲置", sold: "已售出", retired: "已退役" },
  },
  en: {
    transactionHeader: ["Date", "Type", "Amount", "Category", "Account", "Target account", "Note", "Tags", "Linked item", "Payee", "Source", "External ID", "Time"],
    assetHeader: ["Name", "Category", "Status", "Purchase price", "Extra cost", "Current value", "Sold price", "Purchased on", "Ended on", "Holding days", "Daily cost", "Note", "Location"],
    type: { expense: "Expense", income: "Income", transfer: "Transfer", adjustment: "Adjustment" },
    status: { active: "Active", idle: "Idle", sold: "Sold", retired: "Retired" },
  },
} as const;

/** CSV 分类列写完整路径（交通 / 私家车 / 油费）；路径缺失时退回末级名称。 */
function csvCategory(path: Array<{ name: string }>, fallback: string | null): string | null {
  return path.length > 0 ? path.map((node) => node.name).join(" / ") : fallback;
}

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

function publicCategory(row: CategoryRow, index: CategoryIndex) {
  return {
    id: row.id, kind: row.kind, parentId: row.parentId ?? null, depth: Math.max(1, categoryChain(index, row.id).length),
    name: row.name, systemKey: row.systemKey, icon: row.icon, color: row.color,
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

function publicTransaction(row: TransactionRow & Record<string, unknown>, index: CategoryIndex) {
  return {
    id: row.id, type: row.type, amountCents: row.amountCents, categoryId: row.categoryId,
    categoryName: (row.categoryName as string | null) ?? null,
    categorySystemKey: (row.categorySystemKey as string | null) ?? null,
    categoryColor: (row.categoryColor as string | null) ?? null,
    categoryPath: categoryPath(index, row.categoryId),
    accountId: row.accountId, accountName: (row.accountName as string | null) ?? null,
    targetAccountId: row.targetAccountId, targetAccountName: (row.targetAccountName as string | null) ?? null,
    occurredOn: row.occurredOn, occurredTime: row.occurredTime ?? null,
    note: row.note, tags: JSON.parse(row.tagsJson) as string[],
    linkedItemId: row.linkedItemId, linkedItemName: (row.linkedItemName as string | null) ?? null,
    linkedNoteId: row.linkedNoteId,
    externalId: row.externalId ?? null,
    payee: row.payee ?? "",
    source: row.source ?? "",
    importBatchId: row.importBatchId ?? null,
    amountGrossCents: row.amountGrossCents ?? null,
    refundCents: row.refundCents ?? 0,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

function publicAsset(row: AssetRow & Record<string, unknown>, today: string, index: CategoryIndex, noteIds: string[]) {
  const metrics: AssetMetrics = computeAssetMetrics(row, today);
  return {
    id: row.id, name: row.name, categoryId: row.categoryId,
    categoryName: (row.categoryName as string | null) ?? null,
    categorySystemKey: (row.categorySystemKey as string | null) ?? null,
    categoryColor: (row.categoryColor as string | null) ?? null,
    categoryPath: categoryPath(index, row.categoryId),
    status: row.status, purchasePriceCents: row.purchasePriceCents, extraCostCents: row.extraCostCents,
    valuationMode: row.valuationMode, manualValueCents: row.manualValueCents, annualDepreciationBp: row.annualDepreciationBp,
    salvageValueCents: row.salvageValueCents, purchasedOn: row.purchasedOn, startedOn: row.startedOn, endedOn: row.endedOn,
    soldPriceCents: row.soldPriceCents, warrantyUntil: row.warrantyUntil, targetDays: row.targetDays, note: row.note,
    location: row.location ?? "",
    linkedNoteId: noteIds[0] ?? null, linkedNoteIds: noteIds,
    purchaseTransactionId: row.purchaseTransactionId, saleTransactionId: row.saleTransactionId,
    createdAt: row.createdAt, updatedAt: row.updatedAt, metrics,
  };
}
