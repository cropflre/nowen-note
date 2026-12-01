/**
 * Nowen 数据包分片暂存导入：几百 MB 的包走 NAS 远程访问中继时，
 * 只按分片上传一次，预演、切换策略与正式导入都以异步任务读取这份暂存。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-package-chunked-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;
process.env.NOWEN_INSTANCE_ID = "nowen-package-chunked-test";

let closeDb: (() => void) | undefined;

test.after(() => {
  closeDb?.();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const OWNER = "chunk-owner";
const OTHER = "chunk-other";
const BASE = "/api/settings/import-batches/package";

let fixture: Promise<{ app: Hono; pkg: Buffer; db: any }> | null = null;

function setup() {
  fixture ??= (async () => {
    const schema = await import("../src/db/schema");
    closeDb = schema.closeDb;
    const db = schema.getDb();
    for (const user of [OWNER, OTHER]) {
      db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(user, user);
    }
    db.prepare(`
      INSERT INTO notebooks (id, userId, name, parentId, sortOrder, isExpanded, createdAt, updatedAt)
      VALUES ('chunk-root', ?, '分片导入', NULL, 0, 1, '2026-11-01 10:00:00', '2026-11-01 10:00:00')
    `).run(OWNER);
    db.prepare(`
      INSERT INTO notes (id, userId, notebookId, title, content, contentText, contentFormat, createdAt, updatedAt, version)
      VALUES ('chunk-note', ?, 'chunk-root', '大包里的笔记', '正文', '正文', 'markdown', '2026-11-01 10:00:00', '2026-11-01 10:00:00', 1)
    `).run(OWNER);
    const { createNowenPackageExport } = await import("../src/services/nowenPackageExport");
    const exported = await createNowenPackageExport({ userId: OWNER, workspaceId: null, packageKind: "nowen" });

    const { default: importBatches } = await import("../src/routes/import-batches");
    const app = new Hono();
    app.use("*", async (c, next) => {
      const user = c.req.header("X-Test-User");
      if (user) c.req.raw.headers.set("X-User-Id", user);
      await next();
    });
    app.route("/api/settings/import-batches", importBatches);
    return { app, pkg: exported.buffer as Buffer, db };
  })();
  return fixture;
}

async function call(app: Hono, user: string, method: string, url: string, body?: unknown) {
  const init: RequestInit = { method, headers: { "X-Test-User": user } };
  if (body instanceof Uint8Array) {
    init.body = body;
    (init.headers as Record<string, string>)["Content-Type"] = "application/octet-stream";
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  const response = await app.request(url, init);
  return { status: response.status, body: await response.json().catch(() => ({})) as any };
}

async function waitJob(app: Hono, user: string, jobId: string) {
  for (let i = 0; i < 400; i++) {
    const job = await call(app, user, "GET", `${BASE}/jobs/${jobId}`);
    assert.equal(job.status, 200, JSON.stringify(job.body));
    if (job.body.phase === "done" || job.body.phase === "error") return job.body;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("导入任务没有结束");
}

async function stagePackage(app: Hono, user: string, pkg: Buffer): Promise<string> {
  const created = await call(app, user, "POST", `${BASE}/uploads`, { filename: "nowen-package.nowen.zip", size: pkg.length });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const uploadId = created.body.uploadId as string;
  const half = Math.ceil(pkg.length / 2);
  for (const [offset, end] of [[0, half], [half, pkg.length]]) {
    const put = await call(app, user, "PUT", `${BASE}/uploads/${uploadId}/chunks?offset=${offset}`, new Uint8Array(pkg.subarray(offset, end)));
    assert.equal(put.status, 200, JSON.stringify(put.body));
  }
  return uploadId;
}

test("DCC-003: 数据包分片上传一次后，预演、切换策略与正式导入都读同一份暂存，断线重发按服务端偏移续传", async () => {
  const { app, pkg, db } = await setup();
  const created = await call(app, OWNER, "POST", `${BASE}/uploads`, { filename: "nowen-package.nowen.zip", size: pkg.length, workspaceId: "personal" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.offset, 0);
  assert.equal(created.body.chunkBytes, 4 * 1024 * 1024);
  const uploadId = created.body.uploadId as string;

  const third = Math.ceil(pkg.length / 3);
  const first = await call(app, OWNER, "PUT", `${BASE}/uploads/${uploadId}/chunks?offset=0`, new Uint8Array(pkg.subarray(0, third)));
  assert.equal(first.status, 200);
  assert.equal(first.body.offset, third);
  // 第一片已写入但响应丢了，客户端重发同一片：服务端拒绝重复追加，并告诉客户端已确认到哪里。
  const resent = await call(app, OWNER, "PUT", `${BASE}/uploads/${uploadId}/chunks?offset=0`, new Uint8Array(pkg.subarray(0, third)));
  assert.equal(resent.status, 409);
  assert.equal(resent.body.code, "NOWEN_PACKAGE_UPLOAD_OFFSET");
  assert.equal(resent.body.offset, third);
  const notReady = await call(app, OWNER, "POST", `${BASE}/jobs`, { uploadId, dryRun: true });
  assert.equal(notReady.status, 409, "没传完不能导入");
  assert.equal(notReady.body.code, "NOWEN_PACKAGE_UPLOAD_INCOMPLETE");
  for (const [offset, end] of [[third, 2 * third], [2 * third, pkg.length]]) {
    const put = await call(app, OWNER, "PUT", `${BASE}/uploads/${uploadId}/chunks?offset=${offset}`, new Uint8Array(pkg.subarray(offset, end)));
    assert.equal(put.status, 200, JSON.stringify(put.body));
  }
  const status = await call(app, OWNER, "GET", `${BASE}/uploads/${uploadId}`);
  assert.deepEqual([status.body.offset, status.body.complete], [pkg.length, true]);

  const preview = await call(app, OWNER, "POST", `${BASE}/jobs`, { uploadId, dryRun: true, workspaceId: "personal" });
  assert.equal(preview.status, 202, JSON.stringify(preview.body));
  const previewed = await waitJob(app, OWNER, preview.body.jobId);
  assert.equal(previewed.phase, "done", JSON.stringify(previewed));
  assert.equal(previewed.result?.success, true);
  assert.ok(Number(previewed.result?.package?.counts?.notes) >= 1, JSON.stringify(previewed.result?.package));

  // 在预览里切换策略：再预演一次，不需要重新上传。
  const merged = await call(app, OWNER, "POST", `${BASE}/jobs`, { uploadId, dryRun: true, importMode: "merge" });
  assert.equal(merged.status, 202);
  assert.equal((await waitJob(app, OWNER, merged.body.jobId)).result?.success, true);

  const notesBefore = (db.prepare("SELECT COUNT(*) AS n FROM notes WHERE userId = ?").get(OWNER) as { n: number }).n;
  const started = await call(app, OWNER, "POST", `${BASE}/jobs`, { uploadId, dryRun: false });
  assert.equal(started.status, 202);
  const imported = await waitJob(app, OWNER, started.body.jobId);
  assert.equal(imported.phase, "done", JSON.stringify(imported));
  assert.equal(imported.result?.success, true);
  const notesAfter = (db.prepare("SELECT COUNT(*) AS n FROM notes WHERE userId = ?").get(OWNER) as { n: number }).n;
  assert.equal(notesAfter, notesBefore + 1, "作为副本导入了包里的笔记");
  assert.equal((await call(app, OWNER, "GET", `${BASE}/uploads/${uploadId}`)).status, 404, "正式导入成功后暂存立即删除");
  assert.equal(fs.existsSync(path.join(tmpDir, "nowen-package-uploads", uploadId)), false);
});

test("DCC-006: 暂存的数据包只属于上传者，其他账号看不到、写不进、也不能拿来导入", async () => {
  const { app, pkg } = await setup();
  const uploadId = await stagePackage(app, OWNER, pkg);
  for (const [method, url, body] of [
    ["GET", `${BASE}/uploads/${uploadId}`, undefined],
    ["PUT", `${BASE}/uploads/${uploadId}/chunks?offset=${pkg.length}`, new Uint8Array([1])],
    ["POST", `${BASE}/jobs`, { uploadId, dryRun: true }],
    ["DELETE", `${BASE}/uploads/${uploadId}`, undefined],
  ] as const) {
    const response = await call(app, OTHER, method, url, body);
    assert.equal(response.status, 404, `${method} ${url}`);
    assert.equal(response.body.code, "NOWEN_PACKAGE_UPLOAD_NOT_FOUND");
  }
  const own = await call(app, OWNER, "GET", `${BASE}/uploads/${uploadId}`);
  assert.equal(own.body.complete, true, "其他账号的尝试不影响上传者的暂存");
  assert.equal((await call(app, OWNER, "DELETE", `${BASE}/uploads/${uploadId}`)).status, 200);
  assert.equal((await call(app, OWNER, "GET", `${BASE}/uploads/${uploadId}`)).status, 404);
});

test("数据包暂存拒绝越界分片、超大文件、超出配额、权限不足的恢复，以及个人导入已被禁用的账号", async () => {
  const { app, pkg, db } = await setup();
  const created = await call(app, OWNER, "POST", `${BASE}/uploads`, { filename: "a.nowen.zip", size: 4 });
  const overflow = await call(app, OWNER, "PUT", `${BASE}/uploads/${created.body.uploadId}/chunks?offset=0`, new Uint8Array(5));
  assert.equal(overflow.status, 400);
  assert.equal((await call(app, OWNER, "PUT", `${BASE}/uploads/${created.body.uploadId}/chunks?offset=abc`, new Uint8Array(1))).status, 400);
  assert.equal((await call(app, OWNER, "DELETE", `${BASE}/uploads/${created.body.uploadId}`)).status, 200);

  const tooLarge = await call(app, OWNER, "POST", `${BASE}/uploads`, { filename: "huge.nowen.zip", size: 3 * 1024 * 1024 * 1024 });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.body.code, "NOWEN_PACKAGE_UPLOAD_TOO_LARGE");

  const big = 2 * 1024 * 1024 * 1024 - 1;
  const a = await call(app, OWNER, "POST", `${BASE}/uploads`, { filename: "a.nowen.zip", size: big });
  const b = await call(app, OWNER, "POST", `${BASE}/uploads`, { filename: "b.nowen.zip", size: big });
  assert.deepEqual([a.status, b.status], [201, 201]);
  const quota = await call(app, OWNER, "POST", `${BASE}/uploads`, { filename: "c.nowen.zip", size: 1024 });
  assert.equal(quota.status, 413);
  assert.equal(quota.body.code, "NOWEN_PACKAGE_UPLOAD_QUOTA");
  await call(app, OWNER, "DELETE", `${BASE}/uploads/${a.body.uploadId}`);
  await call(app, OWNER, "DELETE", `${BASE}/uploads/${b.body.uploadId}`);

  const uploadId = await stagePackage(app, OWNER, pkg);
  const personalPermissions = await call(app, OWNER, "POST", `${BASE}/jobs`, { uploadId, dryRun: false, applyPermissions: true });
  assert.equal(personalPermissions.status, 400);
  assert.equal(personalPermissions.body.code, "PERMISSION_IMPORT_REQUIRES_WORKSPACE");
  const badMappings = await call(app, OWNER, "POST", `${BASE}/jobs`, { uploadId, dryRun: true, permissionMappings: "{oops" });
  assert.equal(badMappings.body.code, "INVALID_PERMISSION_MAPPINGS");
  assert.equal((await call(app, OWNER, "GET", `${BASE}/uploads/${uploadId}`)).body.complete, true, "被拒绝的请求不消耗暂存");

  db.prepare("UPDATE users SET personalImportEnabled = 0 WHERE id = ?").run(OTHER);
  const disabled = await call(app, OTHER, "POST", `${BASE}/uploads`, { filename: "x.nowen.zip", size: 10 });
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.code, "FEATURE_DISABLED");
  db.prepare("UPDATE users SET personalImportEnabled = 1 WHERE id = ?").run(OTHER);
  await call(app, OWNER, "DELETE", `${BASE}/uploads/${uploadId}`);
});

test("闲置超过 12 小时的暂存数据包会被清理", async () => {
  const { app, pkg } = await setup();
  const { pruneExpiredNowenPackageUploads } = await import("../src/services/nowenPackageUploads");
  const uploadId = await stagePackage(app, OWNER, pkg);
  pruneExpiredNowenPackageUploads(Date.now() + 11 * 60 * 60 * 1000);
  assert.equal((await call(app, OWNER, "GET", `${BASE}/uploads/${uploadId}`)).status, 200, "还没到期不清理");
  pruneExpiredNowenPackageUploads(Date.now() + 13 * 60 * 60 * 1000);
  assert.equal(fs.existsSync(path.join(tmpDir, "nowen-package-uploads", uploadId)), false);
  assert.equal((await call(app, OWNER, "GET", `${BASE}/uploads/${uploadId}`)).status, 404);
});
