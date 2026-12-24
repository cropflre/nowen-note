/**
 * 同步性能基线：一端是生产构建的服务端，另一端是同一份代码的桌面同步引擎和本机 SQLite，两者走真实的本机 HTTP。
 *
 *   cd <代码目录>/backend && node --import tsx <仓库>/scripts/performance/sync-baseline.mts --root <代码目录> --library <seed-library 的输出> --out result.json
 *
 * 依次测：首次下载整库（含附件原件）、没有变化时的一轮同步、上传本机修改、拉取另一端的修改。
 * 最后逐篇核对两端正文，逐个核对附件的哈希。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { cloneLibrary, environment, options, signIn, startServer, stats } from "./lib.mjs";

const args = options({ root: process.cwd(), library: "", out: "", edits: "100" }) as Record<string, string>;
const root = path.resolve(args.root), edits = Number(args.edits);
const library = JSON.parse(fs.readFileSync(path.join(args.library, "library.json"), "utf8"));
const data = cloneLibrary(path.resolve(args.library)), local = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-perf-client-"));
const server = await startServer({ root, data });
const result: Record<string, unknown> = { kind: "sync", environment: environment(root), library: library.totals };

Object.assign(process.env, { DB_PATH: path.join(local, "client.db"), ELECTRON_USER_DATA: local }); process.chdir(local);
const load = (file: string) => import(pathToFileURL(path.join(root, "backend/src", file)).href);
for (const name of ["knowledge-tree", "task-metadata", "task-time-planning", "task-inbox"]) await load(`runtime/${name}-migration-bootstrap.ts`);
const { getDb, closeDb } = await load("db/schema.ts"), Database = createRequire(path.join(root, "backend/package.json"))("better-sqlite3");
const { SyncRemoteClient } = await load("sync/remote.ts"), { runLiteMigration } = await load("sync/liteMigration.ts");
const { SyncBlobClient } = await load("sync/blob.ts");
const { SyncEngine } = await load("sync/engine.ts"), { ensureDevice } = await load("sync/device.ts"), { countPendingMutations } = await load("sync/outbox.ts"), { listUnresolvedConflicts } = await load("sync/conflict.ts");

const USER = "performance-local-user";
const traffic = { requests: 0, sentBytes: 0, receivedBytes: 0 };
/** 记下请求数和字节数；内容原样交给同步客户端。 */
const counted = async (url: string, init?: RequestInit) => {
  traffic.requests += 1; traffic.sentBytes += typeof init?.body === "string" ? Buffer.byteLength(init.body) : 0;
  const response = await fetch(url, init), body = await response.arrayBuffer();
  traffic.receivedBytes += body.byteLength;
  return new Response(body, { status: response.status, headers: response.headers });
};
let peakRss = 0; const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 50);
const measure = async (name: string, work: () => Promise<unknown>) => {
  Object.assign(traffic, { requests: 0, sentBytes: 0, receivedBytes: 0 }); peakRss = 0; await server.probe();
  const delay = monitorEventLoopDelay({ resolution: 5 }); delay.enable(); const cpu = process.cpuUsage(), started = performance.now();
  await work();
  const elapsed = performance.now() - started, used = process.cpuUsage(cpu); delay.disable();
  const remote = await server.probe();
  const measured = {
    ms: Math.round(elapsed), requests: traffic.requests, sentKB: Math.round(traffic.sentBytes / 1024), receivedKB: Math.round(traffic.receivedBytes / 1024),
    client: { cpuMs: Math.round((used.user + used.system) / 1000), longestBlockMs: Math.round(delay.max / 1e6), peakRssMB: Math.round(peakRss / 2 ** 20) },
    server: { cpuMs: Math.round(remote.cpuMs), longestBlockMs: remote.eventLoopDelayMs.max, peakRssMB: remote.peakRssMB },
  };
  result[name] = measured; console.log(name.padEnd(16), JSON.stringify(measured));
};

try {
  const { session, call } = await signIn(server.url, library.account), remoteUser = session.user.id;
  const db = getDb();
  db.prepare("INSERT INTO users(id,username,passwordHash,createdAt,updatedAt) VALUES (?,?,'x',datetime('now'),datetime('now'))").run(USER, USER);
  const client = new SyncRemoteClient({ serverUrl: server.url, token: session.token }, { fetchImpl: counted });
  const blobClient = new SyncBlobClient({ serverUrl: server.url, credential: { serverUrl: server.url, token: session.token }, getToken: () => session.token, fetchImpl: counted });

  let progress: { stage: string; error: string | null; profileId: string | null };
  await measure("firstDownload", async () => { progress = await runLiteMigration({ db, remoteUrl: server.url, userId: USER, remoteUserId: remoteUser, client, blobClient }); });
  assert.equal(progress!.stage, "complete", `首次下载没有完成：${progress!.error}`);
  const profileId = progress!.profileId!, device = ensureDevice(db, { profileId, platform: process.platform });
  const engine = new SyncEngine({ db, profileId, deviceId: device.id, userId: USER, client, blobClient, intervalMs: 0, scheduler: { setTimeout: () => 0, clearTimeout: () => undefined } });
  const round = async () => { const status = await engine.syncOnce(); assert.equal(status.lastError ?? null, null, `同步失败：${status.lastError}`); };
  await measure("settle", async () => { await round(); await round(); });

  const idle: number[] = [];
  await measure("idle", async () => { for (let index = 0; index < 20; index += 1) { const started = performance.now(); await round(); idle.push(performance.now() - started); } });
  (result.idle as Record<string, unknown>).each = stats(idle);

  const picked = db.prepare("SELECT id, version FROM notes WHERE userId=? AND workspaceId IS NULL AND isTrashed=0 AND contentFormat='markdown' AND length(content) < 20000 ORDER BY id LIMIT ?").all(USER, edits * 2) as Array<{ id: string; version: number }>;
  assert.equal(picked.length, edits * 2);
  const [mine, theirs] = [picked.slice(0, edits), picked.slice(edits)];
  const edit = db.prepare("UPDATE notes SET content = content || ?, contentText = contentText || ?, version = version + 1, updatedAt = datetime('now') WHERE id = ?");
  for (const { id } of mine) edit.run("\n\n本机新增一段。", "\n\n本机新增一段。", id);
  assert.ok(countPendingMutations(db) >= edits);
  await measure("push", round);
  assert.equal(countPendingMutations(db), 0, "本机修改没有全部上传");

  for (const { id } of theirs) {
    const note = (await call(`/notes/${id}`)).data;
    await call(`/notes/${id}`, { method: "PUT", body: { title: note.title, content: `${note.content}\n\n另一端新增一段。`, contentText: `${note.contentText}\n\n另一端新增一段。`, contentFormat: note.contentFormat, version: note.version } });
  }
  await measure("pull", round);

  // 直接比两端数据库里的原文；读取接口会补全区块编号，不能拿来比。
  const remoteDb = new Database(path.join(data, "nowen-note.db"), { readonly: true }), mismatched: string[] = [];
  const remoteNotes = remoteDb.prepare("SELECT id, title, content, isTrashed FROM notes WHERE userId = ? AND workspaceId IS NULL").all(remoteUser) as Array<{ id: string; title: string; content: string; isTrashed: number }>;
  const localNote = db.prepare("SELECT title, content, isTrashed FROM notes WHERE id = ? AND userId = ?");
  for (const note of remoteNotes) {
    const here = localNote.get(note.id, USER) as typeof note | undefined;
    if (!here || here.title !== note.title || here.content !== note.content || here.isTrashed !== note.isTrashed) mismatched.push(note.id);
  }
  const remoteFiles = remoteDb.prepare("SELECT id, path FROM attachments WHERE userId = ?").all(remoteUser) as Array<{ id: string; path: string }>;
  remoteDb.close();
  assert.deepEqual(mismatched.slice(0, 5), [], `两端有 ${mismatched.length} 篇内容不一致`);
  const digest = (file: string) => fs.existsSync(file) ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : "missing";
  const localFile = db.prepare("SELECT path FROM attachments WHERE id = ?");
  const broken = remoteFiles.filter((file) => {
    const original = digest(path.join(data, "data/attachments", file.path)), here = localFile.get(file.id) as { path: string } | undefined;
    return original === "missing" || !here || digest(path.join(local, "attachments", here.path)) !== original;
  });
  assert.equal(broken.length, 0, `${broken.length} 个附件的原件没有完整下载`);
  const count = db.prepare("SELECT COUNT(*) n FROM notes WHERE userId=?").get(USER) as { n: number };
  result.verified = { notesCompared: remoteNotes.length, localNotes: count.n, attachmentsCompared: remoteFiles.length, conflicts: listUnresolvedConflicts(db, profileId).length };
  console.log("verified".padEnd(16), JSON.stringify(result.verified));
} finally {
  clearInterval(sampler); closeDb(); await server.stop();
  for (const directory of [data, local]) fs.rmSync(directory, { recursive: true, force: true });
}
if (args.out) fs.writeFileSync(args.out, `${JSON.stringify(result, null, 2)}\n`);
