// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type { SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let DatabaseSync: typeof import("node:sqlite").DatabaseSync | undefined;
try { ({ DatabaseSync } = createRequire(import.meta.url)("node:sqlite")); } catch { /* Run on Node >=22.13. */ }

const mocks = vi.hoisted(() => ({ plugin: null as Record<string, unknown> | null, token: "" }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "android", isPluginAvailable: () => mocks.plugin !== null },
  registerPlugin: () => new Proxy({}, { get: (_target, name: string) => mocks.plugin?.[name] }),
}));
vi.mock("../authSession", () => ({
  getAccessToken: () => mocks.token,
  fetchWithAuthRefresh: (input: string, init: RequestInit, _base: string, transport: typeof fetch) => transport(input, init),
}));

import { getAttachmentTransferPlugin } from "../attachmentTransferPlugin";
import { createAttachmentTransferQueue, resetAttachmentTransferStateForTests, type AttachmentTransferQueue } from "../mobileAttachmentTransfer";
import { MobileSyncEngine } from "../mobileSyncEngine";
import { readMobileOfflineReadiness } from "../mobileOfflineReadiness";
import type { NativeDatabase } from "../nativeDatabase";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const jwt = (userId: string, tail = "s") => `h.${btoa(JSON.stringify({ userId }))}.${tail}`;
const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
const stored = (id: string) => json(200, { attachmentId: id, stored: true });
const flush = async () => { for (let index = 0; index < 60; index += 1) await Promise.resolve(); };

let sqlite: import("node:sqlite").DatabaseSync;
let db: NativeDatabase;
let queues: AttachmentTransferQueue[];
let files: Map<string, string>;
let requests: Array<{ method: string; id: string; body?: unknown }>;
let server: (method: string, id: string) => Response | Promise<Response>;
const attachments = {
  read: vi.fn(async (id: string) => { if (!files.has(id)) throw new Error("missing"); return new Blob([files.get(id)!]); }),
  exists: vi.fn(async (id: string) => files.has(id)),
  stat: vi.fn(async (id: string) => files.has(id) ? { attachmentId: id, path: `attachments/hash/${id}`, size: files.get(id)!.length, sha256: sha(files.get(id)!) } : null),
  save: vi.fn(async ({ attachmentId }: { attachmentId: string }) => { files.set(attachmentId, "data"); return { path: `attachments/hash/${attachmentId}`, size: 4, sha256: sha("data") }; }),
  pathFor: (id: string) => `attachments/hash/${id}`,
  temporaryPathFor: (id: string) => `attachments/hash/.${id}.tmp-1`,
  adopt: vi.fn(async ({ attachmentId, size, sha256 }: { attachmentId: string; size: number; sha256: string }) => ({ path: `attachments/hash/${attachmentId}`, size, sha256 })),
};

function add(id: string, status = "pending_upload", extra: { available?: number; error?: string | null; order?: number; size?: number } = {}) {
  sqlite.prepare(`INSERT INTO attachments(id,scopeKey,noteId,userId,mimeType,size,hash,localPath,available,transferStatus,transferError,updatedAt)
    VALUES(?,'personal','n','u','video/mp4',?,?,?,?,?,?,?)`).run(id, extra.size ?? 4, sha("data"), `attachments/hash/${id}`,
    extra.available ?? 1, status, extra.error ?? null, String(extra.order ?? 0).padStart(6, "0"));
  if (extra.available !== 0) files.set(id, "data");
}
const row = (id: string) => ({ ...sqlite.prepare("SELECT transferStatus AS status,transferError AS error,available FROM attachments WHERE id=?").get(id) });
const puts = () => requests.filter((item) => item.method === "PUT").map((item) => item.id);
function open(overrides: Record<string, unknown> = {}) {
  const queue = createAttachmentTransferQueue({ db, attachments: attachments as never, serverUrl: "https://nas.test", token: jwt("u"), userId: "u", profileId: "p", transferPlugin: getAttachmentTransferPlugin, ...overrides });
  queues.push(queue);
  return queue;
}
async function round(queue = open()) { queue.wake("personal"); await flush(); return queue; }

beforeEach(() => {
  vi.useFakeTimers();
  mocks.plugin = null; mocks.token = jwt("u");
  resetAttachmentTransferStateForTests();
  sqlite = new DatabaseSync!(":memory:");
  sqlite.exec(`CREATE TABLE attachments(id TEXT,scopeKey TEXT,noteId TEXT,userId TEXT,mimeType TEXT,size INTEGER,hash TEXT,localPath TEXT,available INTEGER,transferStatus TEXT,transferError TEXT,updatedAt TEXT);
    CREATE TABLE sync_outbox(profileId TEXT,scopeKey TEXT,entityType TEXT,entityId TEXT,operation TEXT,status TEXT);
    CREATE TABLE notes(id TEXT,scopeKey TEXT,isTrashed INTEGER);INSERT INTO notes VALUES('n','personal',0);
    CREATE TABLE native_runtime_meta(key TEXT,value TEXT);CREATE TABLE sync_state(profileId TEXT,scopeKey TEXT,lastSequence INTEGER,lastSyncAt TEXT);`);
  db = {
    query: async (sql: string, values: SQLInputValue[] = []) => sqlite.prepare(sql).all(...values).map((item) => ({ ...item })),
    run: vi.fn(async (sql: string, values: SQLInputValue[] = []) => ({ changes: Number(sqlite.prepare(sql).run(...values).changes) })),
  } as unknown as NativeDatabase;
  queues = []; files = new Map(); requests = [];
  server = (_method, id) => stored(id);
  vi.stubGlobal("fetch", vi.fn((input: string, init: RequestInit = {}) => {
    const id = new URL(input).pathname.split("/").pop()!, method = init.method || "GET";
    requests.push({ method, id, body: init.body });
    return Promise.resolve(server(method, id));
  }));
  for (const mock of [attachments.read, attachments.exists, attachments.stat, attachments.save, attachments.adopt]) mock.mockClear();
});
afterEach(() => { for (const queue of queues) queue.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); sqlite.close(); });

describe.skipIf(!DatabaseSync)("手机附件传输队列", () => {
  it("DCC-003: 前面 60 个附件都在等待时，后面能传的仍会传", async () => {
    for (let index = 0; index < 60; index += 1) add(`busy-${index}`, "pending_download", { available: 0, order: index });
    add("later", "pending_download", { available: 0, order: 99 });
    add("mine", "pending_upload", { order: 100 });
    server = (method, id) => id.startsWith("busy") ? json(409, { code: "BLOB_NOT_READY" }) : method === "GET" ? new Response("data") : stored(id);
    await round(); await flush(); await flush(); await flush(); await vi.waitFor(() => expect(row("later").status).toBe("ready"));
    expect(row("mine")).toEqual({ status: "uploaded", error: null, available: 1 });
    expect(row("busy-0")).toEqual({ status: "pending_download", error: "BLOB_NOT_READY", available: 0 });
  });

  it("DCC-003: 慢速上传期间不占用下载，也不占用同步主循环", async () => {
    add("slow"); add("remote", "pending_download", { available: 0 });
    server = (method) => method === "PUT" ? new Promise(() => undefined) : new Response("data");
    const engine = new MobileSyncEngine({ db, attachments: attachments as never, serverUrl: "https://nas.test", token: jwt("u"), userId: "u", profileId: "p", deviceId: "d" });
    const internal = engine as unknown as Record<string, unknown>;
    const pushed: string[] = [];
    Object.assign(internal, {
      stopped: false, fetchScopes: async () => [{ scopeKey: "personal", workspaceId: null, canWrite: true, accessFingerprint: "f" }],
      refreshScopes: async () => undefined, negotiateTree: async () => undefined, bootstrap: async () => undefined, pull: async () => undefined, syncTaskProjects: async () => undefined, settleAttachmentEchoes: async () => undefined,
      push: async () => { pushed.push("text"); },
    });
    sqlite.exec("ALTER TABLE sync_state ADD COLUMN accessStatus TEXT; ALTER TABLE sync_state ADD COLUMN lastError TEXT; INSERT INTO sync_state(profileId,scopeKey,lastSequence,accessStatus) VALUES('p','personal',1,'active')");
    await engine.syncOnce(); await flush();
    await engine.syncOnce(); await flush();
    expect(pushed).toHaveLength(2);
    expect(row("remote").status).toBe("ready");
    expect(puts()).toEqual(["slow"]);
    engine.stop();
  });

  it("DCC-009: 超时后原请求还没结束就不发第二次，引擎重建后也一样；原请求成功即记为已上传", async () => {
    add("big");
    let finish!: (response: Response) => void;
    server = () => new Promise((resolve) => { finish = resolve; });
    const first = await round();
    await vi.advanceTimersByTimeAsync(91_000); await flush();
    expect(row("big")).toEqual({ status: "pending_upload", error: "TRANSFER_TIMEOUT", available: 1 });
    first.retryNow(); await flush();
    first.stop();
    await round();
    await vi.advanceTimersByTimeAsync(6 * 60_000); await flush();
    expect(requests).toHaveLength(1);
    finish(stored("big")); await flush();
    expect(row("big")).toEqual({ status: "uploaded", error: null, available: 1 });
    expect(requests).toHaveLength(1);
  });

  it("DCC-003: 登录页和错配的上传回执不确认本地附件，重试仍需服务端证明", async () => {
    add("a");
    server = () => new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } });
    const queue = await round();
    expect(row("a")).toMatchObject({ status: "pending_upload", available: 1 });
    for (const invalid of [{ stored: false }, { attachmentId: "b" }, { size: 5 }, { hash: sha("wrong") }]) {
      server = (method) => method === "HEAD" ? new Response(null, { status: 200 })
        : json(200, { stored: true, attachmentId: "a", size: 4, hash: sha("data"), ...invalid });
      queue.retryNow(); await flush();
      expect(row("a")).toMatchObject({ status: "pending_upload", available: 1 });
    }
    expect(puts()).toHaveLength(5);
    server = (method) => method === "HEAD" ? new Response(null, { headers: { "X-Blob-Size": "4", "X-Blob-Hash": sha("wrong") } }) : stored("a");
    queue.retryNow(); await flush();
    expect(puts()).toHaveLength(6);
    expect(row("a").status).toBe("uploaded");
  });

  it("DCC-003: 同编号附件换内容后不能沿用上一版的成功回执", async () => {
    add("a");
    const queue = await round();
    expect(row("a").status).toBe("uploaded");
    files.set("a", "next");
    sqlite.prepare("UPDATE attachments SET hash=?,transferStatus='pending_upload' WHERE id='a'").run(sha("next"));
    server = () => json(200, { stored: true, attachmentId: "a", size: 4, hash: sha("data") });
    queue.retryNow(); await flush();
    expect(puts()).toHaveLength(2);
    expect(row("a")).toMatchObject({ status: "pending_upload", available: 1 });
  });

  it("DCC-003: 旧文件的迟到拒绝不能把替换后的文件标记为永久失败", async () => {
    add("a");
    let finish!: (response: Response) => void;
    server = () => new Promise((resolve) => { finish = resolve; });
    const queue = await round();
    expect(row("a").status).toBe("uploading");
    files.set("a", "next");
    sqlite.prepare("UPDATE attachments SET hash=?,transferStatus='pending_upload' WHERE id='a'").run(sha("next"));
    finish(json(413, { code: "PAYLOAD_TOO_LARGE" }));
    await queue.idle();
    expect(row("a")).toEqual({ status: "pending_upload", error: null, available: 1 });
    server = () => json(200, { stored: true, attachmentId: "a", size: 4, hash: sha("next") });
    queue.wake("personal");
    await queue.idle();
    expect(row("a").status).toBe("uploaded");
  });

  /** 传到一半应用被系统关掉：内存里的登记都没了，也来不及写错误。重新打开后服务器先回答有没有收到。 */
  async function reopenDuringUpload(probe: number) {
    add("big");
    server = () => new Promise(() => undefined);
    const killed = await round();
    expect(puts()).toEqual(["big"]);
    killed.stop(); resetAttachmentTransferStateForTests();
    server = (method, id) => method === "HEAD" ? new Response(null, { status: probe, headers: { "X-Blob-Hash": sha("data"), "X-Blob-Size": "4" } }) : stored(id);
    await round();
    expect(requests[1].method).toBe("HEAD");
    expect(row("big")).toEqual({ status: "uploaded", error: null, available: 1 });
  }

  it("DCC-003: 传到一半应用被关掉，服务器其实已经收到时不再重传", async () => {
    await reopenDuringUpload(200);
    expect(puts()).toEqual(["big"]);
  });

  it("DCC-003: 传到一半应用被关掉，服务器没有收到时重新传完", async () => {
    await reopenDuringUpload(404);
    expect(puts()).toEqual(["big", "big"]);
  });

  it("DCC-003: 413 只读一次文件、只传一次并留下错误码，应用重启后再试一次", async () => {
    add("huge");
    server = () => json(413, { code: "PAYLOAD_TOO_LARGE", maxSizeBytes: 1024 });
    const queue = await round();
    for (let index = 0; index < 5; index += 1) { queue.retryNow(true); await vi.advanceTimersByTimeAsync(5 * 60_000); }
    await round();
    expect(row("huge")).toEqual({ status: "failed", error: "PAYLOAD_TOO_LARGE", available: 1 });
    expect(attachments.read).toHaveBeenCalledTimes(1);
    expect(puts()).toEqual(["huge"]);
    queue.stop(); resetAttachmentTransferStateForTests(); // 应用重启
    server = (method, id) => method === "HEAD" ? json(404, {}) : stored(id);
    await round();
    expect(row("huge").status).toBe("uploaded");
  });

  it.each([[404, "NOT_FOUND"], [409, "CHECKSUM_MISMATCH"], [403, "SCOPE_FORBIDDEN"]])(
    "DCC-003: 上传返回 %s %s 不再反复重试", async (status, code) => {
      add("a"); server = () => json(status, { code });
      const queue = await round();
      await vi.advanceTimersByTimeAsync(10 * 60_000); queue.retryNow(); await flush();
      expect(row("a")).toMatchObject({ status: "failed", error: code });
      expect(puts()).toEqual(["a"]);
    });

  it("DCC-003: 临时故障按 5 秒起翻倍退避重试，网络恢复立即再试", async () => {
    add("a"); server = (method) => method === "HEAD" ? json(404, {}) : json(403, { code: "FEATURE_DISABLED" });
    const queue = await round();
    expect(row("a")).toMatchObject({ status: "pending_upload", error: "FEATURE_DISABLED" });
    await vi.advanceTimersByTimeAsync(4_900); expect(puts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200); await flush(); expect(puts()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5_000); expect(puts()).toHaveLength(2);
    server = (method, id) => method === "HEAD" ? json(404, {}) : stored(id);
    queue.retryNow(); await flush();
    expect(row("a").status).toBe("uploaded");
  });

  it("DCC-009: 停止之后迟到的结果不写数据库", async () => {
    add("a"); add("b", "pending_download", { available: 0 });
    const finish: Array<(response: Response) => void> = [];
    server = () => new Promise((resolve) => { finish.push(resolve); });
    const queue = await round();
    expect(finish).toHaveLength(2);
    queue.stop(); vi.mocked(db.run).mockClear();
    finish[0](stored("a")); finish[1](new Response("data")); await flush();
    expect(db.run).not.toHaveBeenCalled();
    expect(attachments.save).not.toHaveBeenCalled();
  });

  it("DCC-006: 当前令牌属于另一个用户时一个请求都不发；同一账号续期后用新令牌继续", async () => {
    add("a"); mocks.token = jwt("other");
    const queue = await round();
    expect(requests).toHaveLength(0);
    mocks.token = jwt("u", "renewed"); queue.retryNow(); await flush();
    expect(new Headers((vi.mocked(fetch).mock.lastCall![1])!.headers).get("Authorization")).toBe(`Bearer ${mocks.token}`);
  });

  it("DCC-003: 附件自己的元数据还没推上去时不传文件", async () => {
    add("a"); sqlite.exec("INSERT INTO sync_outbox VALUES('p','personal','attachment','a','upsert','pending')");
    const queue = await round();
    expect(requests).toHaveLength(0);
    sqlite.exec("DELETE FROM sync_outbox"); queue.wake("personal"); await flush();
    expect(row("a").status).toBe("uploaded");
  });

  it("DCC-003: 本机文件确认丢失且从未上传成功时如实记录，不改成待下载", async () => {
    add("a"); files.clear();
    const queue = await round();
    expect(row("a")).toEqual({ status: "failed", error: "LOCAL_FILE_MISSING", available: 0 });
    queue.stop(); resetAttachmentTransferStateForTests(); await round();
    expect(requests).toHaveLength(0);
  });

  it("DCC-003: 被旧版本误改成待下载的附件，本机文件完好时改回上传而不是下载", async () => {
    add("lost"); sqlite.exec("UPDATE attachments SET transferStatus='pending_download',available=0,transferError='LOCAL_FILE_MISSING'");
    server = (method, id) => method === "HEAD" ? json(404, {}) : stored(id);
    await round(); await flush();
    expect(row("lost")).toEqual({ status: "uploaded", error: null, available: 1 });
    expect(requests.map((item) => item.method)).toEqual(["HEAD", "PUT"]);
  });

  it("DCC-003: 有原生传输插件时不读文件内容，上传和下载都走流式接口", async () => {
    add("up"); add("down", "pending_download", { available: 0 });
    const upload = vi.fn(async () => ({ status: 200, body: '{"stored":true,"attachmentId":"up"}' }));
    const download = vi.fn(async () => ({ status: 200, body: "", size: 4, sha256: sha("data") }));
    mocks.plugin = { upload, download, cancel: vi.fn(async () => undefined) };
    await round();
    expect(row("up").status).toBe("uploaded"); expect(row("down").status).toBe("ready");
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ path: "attachments/hash/up", token: jwt("u"), url: expect.stringMatching(/^https:\/\/nas\.test\/api\/sync\/v2\/blob\/up\?scopeKey=personal$/) }));
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ path: "attachments/hash/.down.tmp-1", expectedSize: 4 }));
    expect(attachments.read).not.toHaveBeenCalled(); expect(attachments.save).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });

  it("DCC-003: 手机空间不足或内容对不上时，原生下载试 3 次就停，点“立即同步”再试", async () => {
    for (const code of ["STORAGE_WRITE_FAILED", "DOWNLOAD_INVALID"]) {
      add(code, "pending_download", { available: 0 });
      const download = vi.fn(async (): Promise<unknown> => { throw Object.assign(new Error("Attachment transfer failed"), { code }); });
      mocks.plugin = { download, cancel: vi.fn(async () => undefined) };
      const queue = await round();
      await vi.advanceTimersByTimeAsync(60 * 60_000); await flush();
      expect(download).toHaveBeenCalledTimes(3);
      expect(row(code)).toEqual({ status: "failed", error: code, available: 0 });
      queue.retryNow(); await flush();
      expect(download).toHaveBeenCalledTimes(3);
      download.mockImplementation(async () => ({ status: 200, body: "", size: 4, sha256: sha("data") }));
      queue.retryNow(true); await flush();
      expect(row(code)).toEqual({ status: "ready", error: null, available: 1 });
      queue.stop();
    }
  });

  it("DCC-003: 原生下载只是网络中断时一直按退避重试，恢复后下载完成", async () => {
    add("down", "pending_download", { available: 0 });
    const download = vi.fn(async (): Promise<unknown> => { throw new Error("Attachment transfer failed: SocketTimeoutException"); });
    mocks.plugin = { download, cancel: vi.fn(async () => undefined) };
    await round();
    await vi.advanceTimersByTimeAsync(60 * 60_000); await flush();
    expect(download.mock.calls.length).toBeGreaterThan(10);
    expect(row("down")).toEqual({ status: "pending_download", error: "TRANSFER_FAILED", available: 0 });
    download.mockImplementation(async () => ({ status: 200, body: "", size: 4, sha256: sha("data") }));
    await vi.advanceTimersByTimeAsync(5 * 60_000); await flush();
    expect(row("down").status).toBe("ready");
  });

  it("DCC-009: 停止队列时真正取消原生传输", async () => {
    add("up");
    const cancel = vi.fn(async () => undefined);
    mocks.plugin = { upload: () => new Promise(() => undefined), cancel };
    (await round()).stop();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("DCC-003: 没有原生插件时连续失败 3 次停止自动重试，服务器恢复后可以再试", async () => {
    add("big");
    server = (method) => { if (method === "HEAD") return json(404, {}); throw new Error("OutOfMemoryError"); };
    const queue = await round();
    await vi.advanceTimersByTimeAsync(30 * 60_000); await flush();
    expect(puts()).toHaveLength(3);
    expect(row("big")).toEqual({ status: "failed", error: "APP_UPDATE_REQUIRED", available: 1 });
    server = (method, id) => method === "HEAD" ? json(404, {}) : stored(id);
    queue.retryNow(true); await flush();
    expect(row("big").status).toBe("uploaded");
  });
});

describe.skipIf(!DatabaseSync)("离线可用校验", () => {
  const read = () => readMobileOfflineReadiness(db, attachments as never, "p", "u");
  beforeEach(() => { sqlite.exec("INSERT INTO native_runtime_meta VALUES('offlineBaseline:p:personal','1')"); });

  it("DCC-003: 文件丢失时，待上传和上传失败的不会变成待下载", async () => {
    add("pending"); add("failed", "failed", { error: "HTTP_500" }); add("done", "uploaded"); add("ready", "ready");
    files.clear();
    await read();
    expect(row("pending")).toEqual({ status: "failed", error: "LOCAL_FILE_MISSING", available: 0 });
    expect(row("failed")).toEqual({ status: "failed", error: "LOCAL_FILE_MISSING", available: 0 });
    expect(row("done")).toEqual({ status: "pending_download", error: null, available: 0 });
    expect(row("ready")).toEqual({ status: "pending_download", error: null, available: 0 });
    expect((await read()).attachments).toMatchObject({ missingFiles: 2, pendingDownloads: 2, failedDownloads: 0 });
  });

  it("DCC-003: 读文件抛异常时数据库不变，也不算校验通过", async () => {
    add("a"); attachments.stat.mockRejectedValueOnce(new Error("io"));
    const result = await read();
    expect(db.run).not.toHaveBeenCalled();
    expect(result).toMatchObject({ fullyAvailable: false, verificationPending: true, attachments: { available: 0 } });
    expect((await read()).attachments.available).toBe(1);
  });

  it("300 个附件在 19 次调用内跑完，之后不再读文件", async () => {
    for (let index = 0; index < 300; index += 1) add(`f${index}`, "uploaded");
    let result = await read();
    for (let calls = 1; calls < 19; calls += 1) result = await read();
    expect(result).toMatchObject({ verificationPending: false, attachments: { available: 300 } });
    vi.advanceTimersByTime(10 * 60_000);
    // 状态变化不改变文件本身，不需要重读。
    sqlite.exec("UPDATE attachments SET transferStatus='ready'"); await read();
    expect(attachments.stat).toHaveBeenCalledTimes(300);
  });
});
