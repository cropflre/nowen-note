import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import Database from "better-sqlite3";
import { NativeLocalRepository } from "../../frontend/src/lib/nativeLocalRepository";
import { MobileSyncEngine } from "../../frontend/src/lib/mobileSyncEngine";
import { NATIVE_TASK_REPEAT_COLUMNS } from "../../frontend/src/lib/nativeTaskFields";
import type { NativeDatabase } from "../../frontend/src/lib/nativeDatabase";
import type { NativeAttachmentStore } from "../../frontend/src/lib/nativeAttachmentStore";
import { NATIVE_TASK_DELETION_STATEMENTS } from "../../frontend/src/lib/nativeTaskRecurrenceDeletion";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

// The real native schema, with independent on-disk SQLite databases. The adapter
// serializes transactions just like NativeDatabaseImpl; no shared client state.
function openClientDb(file: string): NativeDatabase {
  const raw = new Database(file);
  raw.pragma("foreign_keys = ON");
  const source = fs.readFileSync(path.resolve(__dirname, "../../frontend/src/lib/nativeDatabase.ts"), "utf8");
  const scopeCheck = source.match(/const SCOPE_CHECK = `([\s\S]*?)`;/)![1];
  const entityTypes = source.match(/const ENTITY_TYPE_CHECK = `([\s\S]*?)`;/)![1];
  for (const [, sql] of source.matchAll(/`(CREATE TABLE IF NOT EXISTS [\s\S]*?)`/g)) {
    raw.exec(sql.replaceAll("${SCOPE_CHECK}", scopeCheck).replaceAll("${ENTITY_TYPE_CHECK}", entityTypes));
  }
  const taskColumns = new Set((raw.prepare("PRAGMA table_info(tasks)").all() as Array<{ name: string }>).map(column => column.name));
  for (const [field, type] of Object.entries(NATIVE_TASK_REPEAT_COLUMNS)) {
    if (!taskColumns.has(field)) raw.exec(`ALTER TABLE tasks ADD COLUMN ${field} ${type}`);
  }
  for (const statement of NATIVE_TASK_DELETION_STATEMENTS) raw.exec(statement);
  let queue = Promise.resolve();
  const schedule = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };
  const tx: NativeDatabase = {
    async run(sql, values = []) { const result = raw.prepare(sql).run(...values); return { changes: result.changes }; },
    async query<T>(sql: string, values: unknown[] = []) { return raw.prepare(sql).all(...values) as T[]; },
    async transaction(work) { return work(tx); },
    async close() { raw.close(); },
  };
  return {
    run: (sql, values) => schedule(() => tx.run(sql, values)),
    query: <T>(sql: string, values?: unknown[]) => schedule(() => tx.query<T>(sql, values)),
    transaction: (work) => schedule(async () => {
      raw.exec("BEGIN IMMEDIATE");
      try { const result = await work(tx); raw.exec("COMMIT"); return result; }
      catch (error) { raw.exec("ROLLBACK"); throw error; }
    }),
    close: () => schedule(() => tx.close()),
  };
}

/** 引擎只在当前登录身份与本机数据所属账号一致时才发请求；每台设备在自己的请求里登录，互不影响。 */
const signedIn = new AsyncLocalStorage<string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => {
  const token = signedIn.getStore();
  return token === undefined ? undefined
    : { getItem: (key: string) => key === "nowen-token" ? token : null, setItem: () => undefined, removeItem: () => undefined };
} });

export interface Client {
  db: NativeDatabase;
  file: string;
  repository: NativeLocalRepository;
  engine: MobileSyncEngine;
  profileId: string;
  removedFiles: string[];
  sync(): Promise<void>;
}
let syncDiagnostics = 0;

/** 测试里自建的服务端直接拿用户编号当令牌；连真实服务端时传登录得到的令牌。 */
export async function openSyncClient(
  tmpDir: string, serverUrl: string, userId: string, name: string, attachmentStore?: NativeAttachmentStore, token = userId,
): Promise<Client> {
  const file = path.join(tmpDir, `${name}.db`);
  const db = openClientDb(file);
  const profileId = `profile-${name}`;
  await db.run(`INSERT OR IGNORE INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt)
    VALUES (?,?,?, ?,1,'now','now')`, [profileId, name, serverUrl, userId]);
  await db.run("INSERT OR IGNORE INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES (?,?,'android','now')", [profileId, name]);
  const repository = new NativeLocalRepository({ db, attachments: attachmentStore || {} as never, accountId: name, userId, getScopeKey: () => "personal" });
  const removedFiles: string[] = [];
  const engine = new MobileSyncEngine({ db, attachments: attachmentStore || { remove: async (id: string) => { removedFiles.push(id); } } as never, profileId, deviceId: name, serverUrl, token, userId });
  const requests = engine as unknown as Record<"request" | "fetchResponse", (...args: unknown[]) => Promise<unknown>>;
  for (const name of ["request", "fetchResponse"] as const) {
    const send = requests[name].bind(engine);
    requests[name] = (...args) => signedIn.run(token, () => send(...args));
  }
  const result = { db, file, repository, engine, profileId, removedFiles, async sync() {
    engine.start();
    try {
      await signedIn.run(token, async () => {
        await engine.syncOnce();
        // 附件由独立队列传输，不占用同步周期；这里等它做完，才能核对文件。
        await (engine as unknown as { transfers: { idle(): Promise<void> } | null }).transfers?.idle();
      });
      // The engine deliberately reports scope failures in durable lastError
      // instead of rejecting. Print bounded, credential-free diagnostics when
      // the test observes an unsuccessful sync, without changing test outcomes.
      const diagnostics = await db.query<{ scopeKey: string; lastError: string; lastSequence: number }>(
        "SELECT scopeKey,lastError,lastSequence FROM sync_state WHERE profileId=? AND lastError IS NOT NULL", [profileId],
      );
      if (diagnostics.length && syncDiagnostics < 12) {
        syncDiagnostics++;
        console.error("[multidevice-sync-diagnostic]", JSON.stringify({ client: name, diagnostics }));
      }
    } finally { engine.stop(); }
  } };
  return result;
}

export function diskAttachmentStore(tmpDir: string, name: string): NativeAttachmentStore {
  const directory = path.join(tmpDir, `migration-files-${name}`); fs.mkdirSync(directory, { recursive: true });
  const filename = (id: string) => { assert.match(id, /^[A-Za-z0-9_-]+$/); return path.join(directory, id); };
  const stat = async (id: string) => {
    const target = filename(id); if (!fs.existsSync(target)) return null;
    const hash = createHash("sha256"); for await (const chunk of fs.createReadStream(target)) hash.update(chunk);
    return { attachmentId: id, path: target, size: fs.statSync(target).size, sha256: hash.digest("hex"), mtime: 0, uri: `fixture:${id}` };
  };
  return {
    accountHash: createHash("sha256").update(name).digest("hex").slice(0, 16),
    async save(input) {
      const blob = input.data instanceof Blob ? input.data : new Blob([input.data as BlobPart]);
      const target = filename(input.attachmentId), hash = createHash("sha256"); let size = 0;
      const meter = new Transform({ transform(chunk, _encoding, callback) { size += chunk.length; hash.update(chunk); callback(null, chunk); } });
      await pipeline(Readable.fromWeb(blob.stream() as never), meter, fs.createWriteStream(target));
      const sha256 = hash.digest("hex");
      if (input.expectedSize !== undefined) assert.equal(size, input.expectedSize);
      if (input.expectedHash) assert.equal(sha256, input.expectedHash.replace(/^sha256:/, ""));
      return { attachmentId: input.attachmentId, path: target, size, sha256, mtime: 0, uri: `fixture:${input.attachmentId}` };
    },
    read: (id) => fs.openAsBlob(filename(id)),
    exists: async (id) => fs.existsSync(filename(id)), stat, resolveUrl: async () => null,
    remove: async (id) => { fs.rmSync(filename(id), { force: true }); },
  };
}
