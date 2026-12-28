/**
 * Durable Object SQLite 的 better-sqlite3 兼容垫片。
 *
 * 只覆盖后端实际使用的子集：prepare().get/all/run/iterate（含 pluck/raw）、exec、pragma、
 * transaction(.immediate/.deferred/.exclusive)。不依赖任何 Node 模块。
 * 不支持的能力（自定义函数、backup、手写 BEGIN/COMMIT）显式抛错，不静默降级。
 */

// 仅声明用到的 DO API，避免本文件依赖 @cloudflare/workers-types。
interface DoSqlCursor {
  toArray(): Array<Record<string, unknown>>;
  raw(): Iterable<unknown[]>;
}
interface DoSqlStorage {
  exec(query: string, ...bindings: unknown[]): DoSqlCursor;
}
export interface DoStorageLike {
  sql: DoSqlStorage;
  kv?: { get<T>(key: string): T | undefined; put(key: string, value: unknown): void };
  transactionSync<T>(fn: () => T): T;
}

export interface RunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

type Params = unknown[];

function normalizeParams(params: Params): Params {
  if (params.length === 1 && Array.isArray(params[0])) return params[0] as Params;
  for (const p of params) {
    if (p !== null && typeof p === "object" && !(p instanceof ArrayBuffer) && !ArrayBuffer.isView(p)) {
      throw new Error("DoDatabase 不支持命名参数，请改用位置参数");
    }
  }
  // better-sqlite3 接受 boolean 以外的原样值；DO 不接受 boolean。
  return params.map(p => (typeof p === "boolean" ? (p ? 1 : 0) : p));
}

const objectRows = (cursor: DoSqlCursor) => cursor.toArray();
/** 按列的顺序取值：重名的列不会互相覆盖。 */
const valueRows = (cursor: DoSqlCursor) => [...cursor.raw()];

/** 执行并在失败时附带 SQL 片段，便于定位迁移中的不兼容语句。 */
function execSql<T>(storage: DoStorageLike, sql: string, params: Params, read: (cursor: DoSqlCursor) => T): T {
  try {
    // 查询侧无法调用 JS 规范化函数，降级为 SQLite 内置 lower()（仅折叠 ASCII 大小写）。
    const text = sql.includes("nowen_search_normalize(") ? sql.replace(/nowen_search_normalize\(/g, "lower(") : sql;
    return read(storage.sql.exec(text, ...params));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const wrapped = new Error(`${message} [SQL: ${sql.trim().replace(/\s+/g, " ").slice(0, 160)}]`);
    (wrapped as Error & { cause?: unknown }).cause = error;
    throw wrapped;
  }
}

/** 去掉脚本注释（不改动引号内文本）。DO 会拒绝以注释结尾的多语句脚本。 */
export function stripSqlComments(sql: string): string {
  let out = "";
  for (let i = 0; i < sql.length; ) {
    const c = sql[i];
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === c) {
          if (sql[j + 1] === c) { j += 2; continue; }
          break;
        }
        j += 1;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
    } else if (c === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      out += " ";
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

const TXN_CONTROL = /^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

export class DoStatement {
  private mode: "object" | "pluck" | "raw" = "object";

  constructor(private readonly db: DoDatabase, private readonly source: string) {
    db.assertNoTxnControl(source);
  }

  /** 只取第一列；与 raw() 互斥，后调用的生效。 */
  pluck(toggle = true): this {
    return this.toggleMode("pluck", toggle);
  }

  /** 每行是按列排列的数组。 */
  raw(toggle = true): this {
    return this.toggleMode("raw", toggle);
  }

  get(...params: Params): unknown {
    return this.all(...params)[0];
  }

  all(...params: Params): unknown[] {
    const bound = normalizeParams(params);
    if (this.mode === "object") return this.db.rows(this.source, bound);
    const rows = this.db.valueRows(this.source, bound);
    return this.mode === "pluck" ? rows.map((row) => row[0]) : rows;
  }

  *iterate(...params: Params): IterableIterator<unknown> {
    yield* this.all(...params);
  }

  run(...params: Params): RunResult {
    return this.db.runWithInfo(this.source, normalizeParams(params));
  }

  private toggleMode(mode: "pluck" | "raw", on: boolean): this {
    if (on) this.mode = mode;
    else if (this.mode === mode) this.mode = "object";
    return this;
  }
}

export class DoDatabase {
  constructor(
    private readonly storage: DoStorageLike,
    private readonly options: { afterWrite?: (db: DoDatabase) => void } = {},
  ) {}

  /** 应用据此选择无自定义函数的实现（队列式搜索投影等）。 */
  readonly supportsCustomFunctions = false;

  /** 兼容 better-sqlite3 的 db.inTransaction（DO 无法探测，仅在 transaction 回调内为 true）。 */
  inTransaction = false;
  /** 兼容 better-sqlite3 的 db.open。 */
  open = true;
  readonly name = "durable-object";
  readonly memory = false;
  private txnDepth = 0;

  assertNoTxnControl(sql: string): void {
    if (TXN_CONTROL.test(sql)) {
      throw new Error(
        "Durable Object 不允许手写 BEGIN/COMMIT/SAVEPOINT，请改用 db.transaction(fn)：" + sql.trim().slice(0, 40),
      );
    }
  }

  rows(sql: string, params: Params): Array<Record<string, unknown>> {
    return execSql(this.storage, sql, params, objectRows);
  }

  valueRows(sql: string, params: Params): unknown[][] {
    return execSql(this.storage, sql, params, valueRows);
  }

  runWithInfo(sql: string, params: Params): RunResult {
    execSql(this.storage, sql, params, objectRows);
    // 搜索投影也会写 SQLite，先读取本条语句的结果。
    const info = this.storage.sql.exec("SELECT changes() AS c, last_insert_rowid() AS r").toArray()[0];
    this.notifyWrite(sql);
    return { changes: Number(info.c), lastInsertRowid: info.r as number | bigint };
  }

  private notifyWrite(sql: string): void {
    if (this.options.afterWrite && /\bnotes\b/i.test(sql)) this.options.afterWrite(this);
  }

  prepare(sql: string): DoStatement {
    return new DoStatement(this, sql);
  }

  exec(sql: string): this {
    this.assertNoTxnControl(sql);
    // better-sqlite3 允许空脚本；DO 对没有语句的 SQL 会抛错。
    const script = stripSqlComments(sql).trim();
    if (script.replace(/[\s;]/g, "") === "") return this;
    execSql(this.storage, script, [], objectRows);
    this.notifyWrite(script);
    return this;
  }

  pragma(source: string, options?: { simple?: boolean }): unknown {
    const text = source.trim();
    // 这些在 DO 中由平台管理，写入没有意义。
    if (/^(journal_mode|synchronous|cache_size|temp_store|wal_checkpoint|auto_vacuum|busy_timeout|mmap_size)\b/i.test(text)) {
      return options?.simple ? undefined : [];
    }
    const rows = execSql(this.storage, `PRAGMA ${text}`, [], objectRows);
    if (options?.simple) {
      const first = rows[0];
      return first ? Object.values(first)[0] : undefined;
    }
    return rows;
  }

  transaction<A extends unknown[], R>(fn: (...args: A) => R) {
    const run = (...args: A): R => {
      const outer = this.txnDepth === 0;
      this.txnDepth += 1;
      this.inTransaction = true;
      try {
        return this.storage.transactionSync(() => fn(...args));
      } finally {
        this.txnDepth -= 1;
        if (outer) this.inTransaction = false;
      }
    };
    const wrapped = run as typeof run & { immediate: typeof run; deferred: typeof run; exclusive: typeof run };
    wrapped.immediate = run;
    wrapped.deferred = run;
    wrapped.exclusive = run;
    return wrapped;
  }

  function(): never {
    throw new Error("DoDatabase 不支持自定义 SQLite 函数，请在应用层计算后写入");
  }

  backup(): never {
    throw new Error("DoDatabase 不支持 backup()，请使用 DO 的 PITR 或导出到本地");
  }

  close(): void {}
}
