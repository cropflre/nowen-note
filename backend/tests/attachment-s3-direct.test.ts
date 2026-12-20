import "./setup-db-isolation";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { closeDb, getDb } from "../src/db/schema";
import { createAttachmentSignedUrl, createDiaryAttachmentScope, createUserAttachmentScope } from "../src/lib/attachment-signed-url";
import { signLoginToken, signSudoToken } from "../src/lib/auth-security";
import attachments, { handleDownloadAttachment, handleShortFileShareAttachment } from "../src/routes/attachments";
import { handleDownloadTaskAttachment } from "../src/routes/task-attachments";
import { handleDownloadDiaryImage } from "../src/routes/diary";
import { getLocalAttachmentPath, readObjectStorageConfigPublic, writeObjectStorageConfig } from "../src/services/attachment-storage";

const app = new Hono();
app.get("/attachments/:id", handleDownloadAttachment);
app.get("/api/f/:key", handleShortFileShareAttachment);
app.get("/task-attachments/:id", handleDownloadTaskAttachment);
app.get("/diary/attachments/:id", handleDownloadDiaryImage);
app.route("/attachments", attachments);

const config = {
  enabled: true, endpoint: "https://storage.example:9443", bucket: "test-bucket",
  region: "us-east-1", prefix: "资料 + files", accessKeyId: "TESTKEY", secretAccessKey: "test-secret",
};
const key = "2026/01/a+b (1).bin";
const methods: string[] = [];
let missing = false;
function signed(user = "owner", allow = true) {
  return createAttachmentSignedUrl("/attachments/asset", "asset", createUserAttachmentScope(user, "note", allow));
}

test.before(() => {
  process.env.ATTACHMENT_SIGNING_SECRET = "synthetic-test-attachment-secret";
  getDb().exec(`
    INSERT INTO users(id, username, passwordHash, role) VALUES ('owner','owner','x','admin'),('other','other','x','user');
    INSERT INTO notebooks(id, userId, name) VALUES ('book','owner','test');
    INSERT INTO notes(id, userId, notebookId, title, content, contentText) VALUES ('note','owner','book','test','{}','test');
    INSERT INTO attachments(id, userId, noteId, filename, mimeType, size, path)
      VALUES ('asset','owner','note','合同 1.bin','application/octet-stream',5,'${key}');
    INSERT INTO task_attachments(id, userId, filename, mimeType, size, path)
      VALUES ('task-file','owner','task.pdf','application/pdf',5,'task.pdf');
    INSERT INTO diary_attachments(id, userId, kind, filename, mimeType, size, path)
      VALUES ('diary-file','owner','file','diary.pdf','application/pdf',5,'diary.pdf');
  `);
});
test.after(() => closeDb());
test.beforeEach((t) => {
  missing = false;
  methods.length = 0;
  getDb().prepare("DELETE FROM system_settings WHERE key = 'attachmentStorage:config'").run();
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    methods.push(init.method!);
    return new Response(missing || init.method === "HEAD" ? null : "bytes", { status: missing ? 404 : 200 });
  });
});

test("DCC-006: S3 direct downloads require admin opt-in and current download permission", async () => {
  const request = (user: string, sudo: boolean) => app.request("/attachments/_storage/config", {
    method: "PUT", headers: { "X-User-Id": user, ...(sudo ? { "X-Sudo-Token": signSudoToken(user, 0) } : {}) },
    body: JSON.stringify({ ...config, directDownload: true, directPreview: true }),
  });
  assert.equal((await request("other", true)).status, 403);
  assert.equal((await request("owner", false)).status, 403);
  const saved = await request("owner", true);
  assert.equal(saved.status, 200);
  const result = await saved.json() as Record<string, unknown>;
  assert.equal(result.directDownload, true);
  assert.equal(result.directPreview, true);
  assert.equal(result.secretAccessKey, undefined);
  for (const url of [signed("other"), signed("owner", false), signed() + "tampered", "/attachments/asset?fake=1"]) {
    const denied = await app.request(url + "&download=1", { headers: { "X-User-Id": "owner" } });
    assert.ok([403, 404].includes(denied.status));
    assert.equal(denied.headers.get("location"), null);
  }
  assert.deepEqual(methods, []);
});

test("a viewer without download permission cannot exchange a bearer token for an S3 link", async (t) => {
  writeObjectStorageConfig({ ...config, directDownload: true });
  getDb().exec(`INSERT INTO notebook_members (id, notebookId, userId, role, status, invitedBy, allowDownload)
    VALUES ('member', 'book', 'other', 'viewer', 'active', 'owner', 0)`);
  t.after(() => { getDb().exec("DELETE FROM notebook_members WHERE id='member'"); });
  const headers = { Authorization: "Bearer " + signLoginToken({ userId: "other", username: "other", tokenVersion: 0 }) };
  const denied = await app.request("/attachments/asset?download=1", { headers });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("location"), null);
  assert.deepEqual(methods, []);
  assert.equal((await app.request("/attachments/asset?inline=1", { headers })).status, 200);
});

test("switching on direct downloads for an environment setup keeps its key out of SQLite", async (t) => {
  const env = {
    ATTACHMENT_STORAGE: "s3", S3_ENDPOINT: config.endpoint, S3_BUCKET: config.bucket,
    S3_ACCESS_KEY_ID: config.accessKeyId, S3_SECRET_ACCESS_KEY: config.secretAccessKey, S3_DIRECT_DOWNLOAD: "false", S3_DIRECT_PREVIEW: "true",
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  const current = readObjectStorageConfigPublic();
  assert.equal(current.directDownload, false);
  assert.equal(current.directPreview, true);
  assert.equal(writeObjectStorageConfig({ ...current, directDownload: true }).secretAccessKeySet, true);
  const row = getDb().prepare("SELECT value FROM system_settings WHERE key='attachmentStorage:config'").get() as { value: string };
  assert.equal(JSON.parse(row.value).secretAccessKeyEnc, "");
  assert.equal(writeObjectStorageConfig({ ...current, directDownload: true, directPreview: undefined }).directPreview, true);
  assert.ok(!row.value.includes(config.secretAccessKey));
  assert.equal((await app.request(signed() + "&download=1")).status, 302);
  assert.equal(writeObjectStorageConfig({ ...current, endpoint: "https://different.example" }).secretAccessKeySet, false);
});

test("environment public base URL is preserved when saving direct options", async (t) => {
  const env = {
    ATTACHMENT_STORAGE: "s3", S3_ENDPOINT: config.endpoint, S3_BUCKET: config.bucket,
    S3_ACCESS_KEY_ID: config.accessKeyId, S3_SECRET_ACCESS_KEY: config.secretAccessKey,
    S3_PREFIX: config.prefix,
    S3_DIRECT_DOWNLOAD: "false", S3_PUBLIC_BASE_URL: "https://cdn.example.com/root/",
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  const current = readObjectStorageConfigPublic();
  assert.equal(current.publicBaseUrl, "https://cdn.example.com/root");
  const saved = writeObjectStorageConfig({ ...current, directDownload: true });
  assert.equal(saved.publicBaseUrl, "https://cdn.example.com/root");
  const row = getDb().prepare("SELECT value FROM system_settings WHERE key='attachmentStorage:config'").get() as { value: string };
  assert.ok(!row.value.includes(config.secretAccessKey));
  const res = await app.request(signed() + "&download=1");
  assert.equal(res.status, 302);
  const url = new URL(res.headers.get("location")!);
  assert.equal(url.origin, "https://cdn.example.com");
  assert.equal(decodeURIComponent(url.pathname), `/root/${config.prefix}/${key}`);
  assert.equal(url.searchParams.has("X-Amz-Signature"), false);
});

test("rejects invalid public base URLs and normalizes saved custom domains", async () => {
  const put = (publicBaseUrl: string) => app.request("/attachments/_storage/config", {
    method: "PUT",
    headers: { "X-User-Id": "owner", "X-Sudo-Token": signSudoToken("owner", 0) },
    body: JSON.stringify({ ...config, directDownload: true, publicBaseUrl }),
  });
  for (const invalid of ["ftp://cdn.example.com", "https://cdn.example.com/?x=1", "https://user:pass@cdn.example.com"]) {
    assert.equal((await put(invalid)).status, 400);
  }
  const saved = await put(" https://cdn.example.com/root/// ");
  assert.equal(saved.status, 200);
  assert.equal((await saved.json() as { publicBaseUrl: string }).publicBaseUrl, "https://cdn.example.com/root");
});

test("redirects an original without reading its bytes and signs the encoded path and filename", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-02T03:04:05Z") });
  writeObjectStorageConfig({ ...config, directDownload: true });
  const res = await app.request(signed() + "&download=1");
  assert.equal(res.status, 302);
  assert.match(res.headers.get("cache-control")!, /no-store/);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const url = new URL(res.headers.get("location")!);
  assert.equal(url.origin, config.endpoint);
  assert.equal(decodeURIComponent(url.pathname), `/test-bucket/${config.prefix}/${key}`);
  assert.equal(url.searchParams.get("X-Amz-Expires"), "60");
  assert.equal(url.searchParams.get("response-content-disposition"), "attachment; filename*=UTF-8''%E5%90%88%E5%90%8C%201.bin");
  assert.equal(url.searchParams.get("response-content-type"), "application/octet-stream");
  assert.equal(url.searchParams.has("sig"), false);
  assert.ok(!url.href.includes(config.secretAccessKey));
  // Reference signature generated with botocore S3SigV4QueryAuth.
  assert.equal(url.searchParams.get("X-Amz-Signature"), "01177a2f0e134a20a77033a3cced4b131595e9c593372a6a83768336ab556785");
  assert.deepEqual(methods, []);
});

test("keeps preview, explicit proxy, HEAD and old configurations on the original path", async () => {
  writeObjectStorageConfig(config);
  const url = signed();
  assert.equal(await (await app.request(url + "&download=1")).text(), "bytes");
  writeObjectStorageConfig({ ...config, directDownload: true });
  assert.equal(await (await app.request(url + "&inline=1")).text(), "bytes");
  assert.equal(await (await app.request(url + "&download=1&proxy=1")).text(), "bytes");
  assert.equal((await app.request(url + "&download=1", { method: "HEAD" })).status, 200);
  assert.deepEqual(methods, ["GET", "GET", "GET", "GET"]);
});

test("task and diary file downloads use the same direct option without redirecting previews", async () => {
  writeObjectStorageConfig({ ...config, directDownload: true });
  const diarySigned = createAttachmentSignedUrl(
    "/diary/attachments/diary-file",
    "diary-file",
    createDiaryAttachmentScope("owner", "diary-file"),
  );
  assert.equal((await app.request("/task-attachments/task-file?download=1")).status, 302);
  assert.equal(await (await app.request("/task-attachments/task-file")).text(), "bytes");
  assert.equal((await app.request(diarySigned + "&download=1")).status, 302);
  assert.equal(await (await app.request(diarySigned)).text(), "bytes");
  assert.deepEqual(methods, ["GET", "GET"]);
});

test("DCC-002: S3 direct download preserves unmigrated local attachments", async (t) => {
  writeObjectStorageConfig({ ...config, directDownload: true });
  const file = getLocalAttachmentPath(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "local");
  t.after(() => fs.unlinkSync(file));
  missing = true;
  const url = signed() + "&download=1";
  assert.equal(await (await app.request(url)).text(), "local");
  missing = false;
  assert.equal((await app.request(url)).status, 302);
  assert.deepEqual(methods, ["HEAD", "GET", "HEAD"]);
});

test("DCC-006: non-image public links use the configured prefix and redirect only authorized original downloads to S3", async (t) => {
  writeObjectStorageConfig({ ...config, directDownload: true });
  const db = getDb();
  db.exec(`
    INSERT INTO attachments(id, userId, noteId, filename, mimeType, size, path)
      VALUES ('doc','owner','note','说明.md','text/markdown',5,'doc.md');
    INSERT INTO system_settings(key, value) VALUES
      ('site_file_public_origin','https://files.example/nowen/'),
      ('site_file_public_origin_source','settings'),
      ('site_public_web_origin','https://web.example/app'),
      ('site_public_web_origin_source','settings');
  `);
  t.after(() => {
    db.exec(`DELETE FROM system_settings WHERE key IN (
      'site_file_public_origin','site_file_public_origin_source','site_public_web_origin','site_public_web_origin_source'
    )`);
  });
  const copy = async (allowDownload: boolean) => {
    const res = await app.request("/attachments/file-share", {
      method: "POST", headers: { "X-User-Id": "owner", Host: "server.example" },
      body: JSON.stringify({ attachmentId: "doc", allowDownload }),
    });
    assert.equal(res.status, 200);
    return (await res.json() as { url: string }).url;
  };
  const url = await copy(true);
  assert.match(url, /^https:\/\/files\.example\/nowen\/api\/f\/[A-Za-z0-9_-]{32}$/);
  const route = url.slice("https://files.example/nowen".length);
  assert.equal(await (await app.request(route)).text(), "bytes");
  const download = await app.request(route + "?download=1");
  assert.equal(download.status, 302);
  const target = new URL(download.headers.get("location")!);
  assert.equal(target.origin, config.endpoint);
  assert.equal(target.searchParams.get("X-Amz-Expires"), "60");

  for (const name of ["FILE_PUBLIC_ORIGIN", "NOWEN_FILE_PUBLIC_ORIGIN"]) {
    const previous = process.env[name];
    if (previous !== undefined) t.after(() => { process.env[name] = previous; });
    delete process.env[name];
  }
  db.exec("DELETE FROM system_settings WHERE key = 'site_file_public_origin'");
  assert.equal(await copy(false), "https://web.example/app" + route);
  const denied = await app.request(route + "?download=1");
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("location"), null);
  assert.deepEqual(methods, ["GET"]);
});
