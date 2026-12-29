/**
 * Database Adapters 入口
 *
 * Phase 1：只导出类型定义和 SQLite adapter。
 * 保留统一适配器入口，当前仅 SQLite。
 */

export type { DbAdapter, DbRunResult } from "./types";
export { SqliteAdapter } from "./sqliteAdapter";
