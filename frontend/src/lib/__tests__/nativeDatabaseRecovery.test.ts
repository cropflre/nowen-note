import { createRequire } from "node:module";
import type { SQLInputValue } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";

let DatabaseSync: typeof import("node:sqlite").DatabaseSync | undefined;
try { ({ DatabaseSync } = createRequire(import.meta.url)("node:sqlite")); } catch { /* Run on Node >=22.13. */ }

// 原生连接按库名保存在页面之外：重载页面只丢掉网页这一侧，事务和连接都还在。
const native = vi.hoisted(() => ({ databases: new Map<string, import("node:sqlite").DatabaseSync>(), calls: [] as string[], rollbackFails: false }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
vi.mock("@capacitor-community/sqlite", () => ({
  CapacitorSQLite: {
    rollbackTransaction: async ({ database }: { database: string }) => {
      native.calls.push(`rollback ${database}`);
      if (native.rollbackFails) throw new Error("No available connection for database");
      native.databases.get(database)!.exec("ROLLBACK");
    },
  },
  SQLiteConnection: class {
    connections = new Map<string, unknown>();
    async getDatabaseList() { return { values: [...native.databases.keys(), "other_app"].map((name) => `${name}SQLite.db`) }; }
    async checkConnectionsConsistency() { native.calls.push("check"); return { result: true }; }
    async isConnection(name: string) { return { result: this.connections.has(name) }; }
    async retrieveConnection(name: string) { return this.connections.get(name); }
    async closeConnection(name: string) { this.connections.delete(name); }
    async createConnection(name: string) {
      const sqlite = native.databases.get(name) ?? new DatabaseSync!(":memory:");
      native.databases.set(name, sqlite);
      const raw = {
        isDBOpen: async () => ({ result: true }),
        execute: async (sql: string) => { sqlite.exec(sql); },
        query: async (sql: string, values: SQLInputValue[] = []) => ({ values: sqlite.prepare(sql).all(...values) }),
        run: async (sql: string, values: SQLInputValue[] = []) => ({ changes: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
        close: async () => undefined,
      };
      this.connections.set(name, raw);
      return raw;
    }
  },
}));

/** 模拟页面重载：网页侧的模块和全局状态全部重来，原生侧保持原样。 */
async function loadPage() {
  vi.resetModules();
  for (const key of Object.getOwnPropertyNames(globalThis)) if (/nowen.*database/i.test(key)) Reflect.deleteProperty(globalThis, key);
  for (const key of Object.getOwnPropertySymbols(globalThis)) if (/nowen/i.test(String(key))) Reflect.deleteProperty(globalThis, key);
  return import("../nativeDatabase");
}
const insert = "INSERT INTO native_runtime_meta (key,value,updatedAt) VALUES (?,?,'now')";

describe.skipIf(!DatabaseSync)("重载后残留事务的恢复", () => {
  beforeEach(() => { native.databases.clear(); native.calls.length = 0; native.rollbackFails = false; });

  it("每个本机库残留的事务都先回滚再检查一致性，已提交的数据还在", async () => {
    let page = await loadPage();
    for (const account of ["account-a", "account-b"]) {
      const db = await page.openNativeDatabase(account);
      await db.run(insert, ["committed", account]);
    }
    const names = [...native.databases.keys()];
    for (const raw of native.databases.values()) {
      raw.exec("BEGIN IMMEDIATE");
      raw.prepare(insert).run("half-written", "lost");
    }
    native.calls.length = 0;

    page = await loadPage();
    const db = await page.openNativeDatabase("account-a");
    expect(native.calls.slice(0, 3)).toEqual([...names.map((name) => `rollback ${name}`), "check"]);
    expect(await db.query("SELECT key,value FROM native_runtime_meta WHERE key IN ('committed','half-written')")).toEqual([{ key: "committed", value: "account-a" }]);
    await db.transaction(async (tx) => { await tx.run(insert, ["after-reload", "ok"]); });

    await page.openNativeDatabase("account-b");
    expect(native.calls.filter((call) => call.startsWith("rollback"))).toHaveLength(names.length);
    expect(native.calls.some((call) => call.includes("other_app"))).toBe(false);
  });

  it("没有残留事务时回滚报错，不影响打开本机库", async () => {
    let page = await loadPage();
    await (await page.openNativeDatabase("account-a")).run(insert, ["committed", "yes"]);
    native.rollbackFails = true;
    page = await loadPage();
    const db = await page.openNativeDatabase("account-a");
    expect(await db.query("SELECT value FROM native_runtime_meta WHERE key='committed'")).toEqual([{ value: "yes" }]);
  });
});
