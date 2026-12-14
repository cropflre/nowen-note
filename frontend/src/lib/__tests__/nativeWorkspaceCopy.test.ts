import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NativeLocalRepository } from "../nativeLocalRepository";
import type { NativeDatabase } from "../nativeDatabase";

interface SqliteDatabase {
  run(sql: string, values?: unknown[]): void;
  getRowsModified(): number;
  prepare(sql: string): { bind(values: unknown[]): void; step(): boolean; getAsObject(): Record<string, unknown>; free(): void };
  close(): void;
}
const require = createRequire(import.meta.url);
const initSqlJs = require("sql.js") as (options: { wasmBinary: Uint8Array }) => Promise<{ Database: new () => SqliteDatabase }>;
let SQLite: Awaited<ReturnType<typeof initSqlJs>>;
let sqlite: SqliteDatabase;
let db: NativeDatabase;
let repository: NativeLocalRepository;

const ORIGINAL = "11111111-1111-4111-8111-111111111111";
const MISSING = "22222222-2222-4222-8222-222222222222";
const SCOPE = "workspace:team";
const body = (...ids: string[]) =>
  JSON.stringify({ type: "doc", content: ids.map((id) => ({ type: "image", attrs: { src: `/api/attachments/${id}` } })) });

beforeAll(async () => { SQLite = await initSqlJs({ wasmBinary: readFileSync(require.resolve("sql.js/dist/sql-wasm.wasm")) }); });
beforeEach(async () => {
  sqlite = new SQLite.Database();
  db = {
    async run(sql, values = []) { sqlite.run(sql, values); return { changes: sqlite.getRowsModified() }; },
    async query<T>(sql: string, values: unknown[] = []) {
      const statement = sqlite.prepare(sql);
      try {
        statement.bind(values);
        const rows: T[] = [];
        while (statement.step()) rows.push(statement.getAsObject() as T);
        return rows;
      } finally { statement.free(); }
    },
    async transaction(work) { return work(db); },
    async close() { sqlite.close(); },
  };
  const source = readFileSync(require.resolve("../nativeDatabase.ts"), "utf8");
  const scopeCheck = source.match(/const SCOPE_CHECK = `([\s\S]*?)`;/)![1];
  const entityTypes = source.match(/const ENTITY_TYPE_CHECK = `([\s\S]*?)`;/)![1];
  for (const [, sql] of source.matchAll(/`(CREATE TABLE IF NOT EXISTS [\s\S]*?)`/g)) {
    sqlite.run(sql.replaceAll("${SCOPE_CHECK}", scopeCheck).replaceAll("${ENTITY_TYPE_CHECK}", entityTypes));
  }
  await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','A','https://example.com','user',1,'now','now')");
  await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','now')");
  await db.run("INSERT INTO notebooks (id,scopeKey,workspaceId,userId,name,createdAt,updatedAt) VALUES ('book',?,'team','user','团队本','now','now')", [SCOPE]);
  await db.run(`INSERT INTO notes (id,scopeKey,workspaceId,userId,notebookId,title,content,contentText,contentFormat,version,sortOrder,createdAt,updatedAt)
    VALUES ('note',?,'team','user','book','甲',?,?,'tiptap-json',3,0,'now','now')`,
    [SCOPE, body(ORIGINAL, MISSING), `图 /api/attachments/${ORIGINAL}`]);
  for (const [id, available] of [[ORIGINAL, 1], [MISSING, 0]] as const) {
    await db.run(`INSERT INTO attachments (id,scopeKey,workspaceId,noteId,userId,filename,mimeType,size,localPath,hash,available,transferStatus,createdAt,updatedAt)
      VALUES (?,?,'team','note','user','a.png','image/png',3,?,'hash',?,'ready','now','now')`, [id, SCOPE, `files/${id}`, available]);
  }
  const attachments = {
    async read() { return new Blob(["png"], { type: "image/png" }); },
    async save({ attachmentId }: { attachmentId: string }) { return { path: `files/${attachmentId}`, sha256: "hash", size: 3 }; },
  };
  repository = new NativeLocalRepository({ db, attachments: attachments as never, accountId: "account", userId: "user", getScopeKey: () => "personal" });
});
afterEach(async () => { await db.close(); });

describe("手机端撤权团队空间复制到个人空间", () => {
  it("副本笔记改指向复制出的附件，推送的正文一致", async () => {
    await expect(repository.copyWorkspaceScopeToPersonal(SCOPE)).resolves.toMatchObject({ notes: 1, attachments: 1 });

    const [copy] = await db.query<{ id: string; content: string; contentText: string }>("SELECT * FROM notes WHERE scopeKey='personal'");
    const [file] = await db.query<{ id: string; noteId: string; workspaceId: string | null; transferStatus: string }>(
      "SELECT * FROM attachments WHERE scopeKey='personal'");
    expect(file).toMatchObject({ noteId: copy.id, workspaceId: null, transferStatus: "pending_upload" });
    expect(file.id).not.toBe(ORIGINAL);
    // 没下载到本机的附件没有复制，链接保持原样。
    expect(copy.content).toBe(body(file.id, MISSING));
    expect(copy.contentText).toBe(`图 /api/attachments/${file.id}`);
    const [pushed] = await db.query<{ payload: string }>("SELECT payload FROM sync_outbox WHERE entityType='note' AND entityId=?", [copy.id]);
    expect(JSON.parse(pushed.payload)).toMatchObject({ content: copy.content, contentText: copy.contentText });

    const [original] = await db.query<{ content: string }>("SELECT content FROM notes WHERE id='note'");
    expect(original.content).toBe(body(ORIGINAL, MISSING));
  });
});
