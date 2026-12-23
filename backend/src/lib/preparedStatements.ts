import type Database from "better-sqlite3";

const statements = new WeakMap<Database.Database, Map<string, Database.Statement<unknown[]>>>();

/**
 * 同一个连接上，同一条 SQL 只编译一次。
 *
 * notes 等表挂着多个触发器，编译一次写入语句要连同触发器一起处理，比执行本身还慢；
 * 逐行重新编译还会让大量原生语句对象等垃圾回收。只用于固定文本的 SQL：
 * 把编号等数据拼进文本会让这里一直增长。
 */
export function prepareCached(db: Database.Database, sql: string): Database.Statement<unknown[]> {
  let cached = statements.get(db);
  if (!cached) statements.set(db, cached = new Map());
  let statement = cached.get(sql);
  if (!statement) cached.set(sql, statement = db.prepare<unknown[]>(sql));
  return statement;
}
