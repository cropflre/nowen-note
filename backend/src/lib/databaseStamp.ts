import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import { prepareCached } from "./preparedStatements.js";

const connectionIds = new WeakMap<Database.Database, string>();

/**
 * 数据库内容的便宜凭据：本连接累计改过的行数，加上其他连接有没有提交过改动。
 *
 * 两次拿到的值相同，说明期间没有任何写入，同样的读取一定得到同样的结果。反过来不成立：
 * 无关的写入也会让它变化，所以只能用来省掉重复读取，不能用来判断“变了什么”。
 * 必须在读取之前取：读取之后才取，会把别的进程刚提交、这次没读到的改动也算进去。
 *
 * context 是决定读取结果的其余输入（用户、空间、参数）。事务还没提交时内容可能回滚，
 * 平台拿不到这两个计数时也无从判断，都返回 null，由调用方照常完整读取。
 */
export function databaseStamp(db: Database.Database, ...context: unknown[]): string | null {
  if (db.inTransaction) return null;
  const counters = readCounters(db);
  if (!counters) return null;
  let connectionId = connectionIds.get(db);
  if (!connectionId) connectionIds.set(db, connectionId = randomUUID());
  return createHash("sha256").update(JSON.stringify([connectionId, ...counters, ...context])).digest("base64url").slice(0, 22);
}

/** Workers 的 Durable Object 数据库不一定开放这两个计数，取不到时不做这项优化。 */
function readCounters(db: Database.Database): [number, number] | null {
  try {
    const version = db.pragma("data_version", { simple: true });
    const { changes } = prepareCached(db, "SELECT total_changes() AS changes").get() as { changes: number };
    return typeof version === "number" && typeof changes === "number" ? [version, changes] : null;
  } catch {
    return null;
  }
}
