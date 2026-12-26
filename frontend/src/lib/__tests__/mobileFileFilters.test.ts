import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it } from "vitest";
import { api } from "../api";
import { installMobileLocalModuleBridge } from "../mobileLocalModuleBridge";
import type { NativeDatabase } from "../nativeDatabase";
import type { NativeLocalRepository } from "../nativeLocalRepository";

interface SqliteDatabase {
  run(sql: string, values?: unknown[]): void;
  prepare(sql: string): { bind(values: unknown[]): void; step(): boolean; getAsObject(): Record<string, unknown>; free(): void };
  close(): void;
}
const require = createRequire(import.meta.url);
const initSqlJs = require("sql.js") as (options: { wasmBinary: Uint8Array }) => Promise<{ Database: new () => SqliteDatabase }>;

const old = "2026-12-01 08:00:00", id = (digit: number) => `${String(digit).repeat(8)}-2222-4333-8444-555555555555`;
let sqlite: SqliteDatabase, restore = () => {};

beforeEach(async () => {
  localStorage.setItem("nowen-current-workspace", "personal");
  const SQLite = await initSqlJs({ wasmBinary: readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")) });
  sqlite = new SQLite.Database();
  sqlite.run("CREATE TABLE notebooks (id TEXT, scopeKey TEXT, name TEXT, icon TEXT)");
  sqlite.run("CREATE TABLE notes (id TEXT, scopeKey TEXT, notebookId TEXT, title TEXT, content TEXT, isArchived INTEGER, isTrashed INTEGER)");
  sqlite.run("CREATE TABLE mindmaps (id TEXT, scopeKey TEXT, data TEXT)");
  sqlite.run("CREATE TABLE attachments (id TEXT, scopeKey TEXT, noteId TEXT, filename TEXT, mimeType TEXT, size INTEGER, available INTEGER, assetTrashedAt TEXT, createdAt TEXT)");
  for (const book of [["book", "工作"], ["auto", "文件管理（自动）"]]) sqlite.run("INSERT INTO notebooks VALUES (?,'personal',?,NULL)", book);
  const native = `https://localhost/_capacitor_file_/data/user/0/com.nowen.note/files/attachments/0123456789abcdef/${id(3)}`;
  for (const [noteId, book, title, content, archived, trashed] of [
    ["mine", "book", "会议", `![](/api/attachments/${id(1)}) ![](${native})`, 0, 0], ["trashed", "book", "旧稿", `![](/api/attachments/${id(2)})`, 0, 1],
    ["server-holder", "auto", "未归档文件", "{}", 1, 0], ["phone-holder", "book", "本地文件", null, 1, 0], ["same-name", "book", "本地文件", "{}", 0, 0],
  ]) sqlite.run("INSERT INTO notes VALUES (?,'personal',?,?,?,?,?)", [noteId, book, title, content, archived, trashed]);
  sqlite.run("INSERT INTO mindmaps VALUES ('map','personal',?)", [JSON.stringify({ root: { attachments: [{ id: id(5) }] } })]);
  for (const [digit, noteId, createdAt] of [
    [1, "mine", old], [2, "mine", old], [3, "same-name", old], [4, "mine", old], [5, "server-holder", old],
    [6, "server-holder", old], [7, "phone-holder", old], [8, "phone-holder", new Date().toISOString()], [9, "same-name", old],
  ] as const) sqlite.run("INSERT INTO attachments VALUES (?,'personal',?,?,'image/png',1,1,NULL,?)", [id(digit), noteId, `${digit}.png`, createdAt]);
  const query = async (sql: string, values: unknown[] = []) => {
    const statement = sqlite.prepare(sql), rows: Record<string, unknown>[] = [];
    try { statement.bind(values); while (statement.step()) rows.push(statement.getAsObject()); } finally { statement.free(); }
    return rows;
  };
  restore = installMobileLocalModuleBridge({ attachments: { resolveUrl: async (value: string) => `local:${value}` } } as unknown as NativeLocalRepository,
    { query } as unknown as NativeDatabase, "owner");
});
afterEach(() => { restore(); sqlite.close(); localStorage.removeItem("nowen-current-workspace"); });

const listed = async (filter?: "myUploads" | "unreferenced") => (await api.files.list({ filter, sort: "name_asc" })).items.map((item) => item.filename);

it("DCC-007: 手机上选“未引用”时，只列正文、回收站和脑图都没用到的文件", async () => {
  // 刚上传不到一天的（8）不算；挂在别的笔记名下、却被正文用到的（2、3）也不算。
  expect(await listed("unreferenced")).toEqual(["4.png", "6.png", "7.png", "9.png"]);
});

it("手机上选“我上传的”时，只列从文件页上传的文件，数量与列表一致", async () => {
  expect(await listed("myUploads")).toEqual(["5.png", "6.png", "7.png", "8.png"]);
  expect((await api.files.stats()).myUploads?.total).toBe(4);
  expect(await listed()).toHaveLength(9);
});
