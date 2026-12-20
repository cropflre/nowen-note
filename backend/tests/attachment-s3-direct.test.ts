import "./setup-db-isolation";
import assert from "node:assert/strict";
import crypto from "node:crypto";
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
const fetchUrls: string[] = [];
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
  fetchUrls.length = 0;
  getDb().prepare("DELETE FROM system_settings WHERE key = 'attachmentStorage:config'").run();
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    methods.push(init.method!);
    fetchUrls.push(String(url));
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

test("DCC-006: S3 custom domain supports signed and public direct downloads while validating input and keeping server API on endpoint", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-02T03:04:05Z") });
  const sudoHeaders = { "X-User-Id": "owner", "X-Sudo-Token": signSudoToken("owner", 0) };
  const putConfig = (body: Record<string, unknown>) => app.request("/attachments/_storage/config", {
    method: "PUT",
    headers: sudoHeaders,
    body: JSON.stringify(body),
  });

  // Invalid custom domains fail closed with 400 and structured error code.
  for (const bad of [
    "cdn.example.com",
    "ftp://cdn.example.com",
    "https://user:pass@cdn.example.com",
    "https://cdn.example.com?foo=1",
    "https://cdn.example.com/?",
    "https://cdn.example.com#hash",
    "https://cdn.example.com/#",
    "https://cdn.example.com/a b",
    "https://cdn.example.com/a/../b",
    "https://cdn.example.com//bucket",
  ]) {
    const res = await putConfig({ ...config, directDownload: true, customDomain: bad });
    assert.equal(res.status, 400, `expected 400 for customDomain=${bad}`);
    const errBody = await res.json() as { code?: string };
    assert.equal(errBody.code, "INVALID_CUSTOM_DOMAIN", `expected INVALID_CUSTOM_DOMAIN for customDomain=${bad}`);
  }

  // Save valid customDomain (trailing slash normalized) with default signed mode.
  const savedRes = await putConfig({
    ...config,
    directDownload: true,
    customDomain: "https://cdn.example.com/",
    customDomainPublic: false,
  });
  assert.equal(savedRes.status, 200);
  const saved = await savedRes.json() as Record<string, unknown>;
  assert.equal(saved.customDomain, "https://cdn.example.com");
  assert.equal(saved.customDomainPublic, false);

  const statusRes = await app.request("/attachments/_storage/status", { headers: { "X-User-Id": "owner" } });
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json() as { storage: { customDomain?: string } };
  assert.equal(statusJson.storage.customDomain, "https://cdn.example.com");

  // Signed custom domain direct download omits /<bucket>/ and signs against custom domain host.
  const signedRes = await app.request(signed() + "&download=1");
  assert.equal(signedRes.status, 302);
  const signedUrl = new URL(signedRes.headers.get("location")!);
  assert.equal(signedUrl.origin, "https://cdn.example.com");
  assert.equal(decodeURIComponent(signedUrl.pathname), `/${config.prefix}/${key}`);
  assert.equal(signedUrl.searchParams.get("X-Amz-Expires"), "60");
  assert.equal(signedUrl.searchParams.get("response-content-disposition"), "attachment; filename*=UTF-8''%E5%90%88%E5%90%8C%201.bin");
  // Independently verify SigV4 signature against cdn.example.com host and bucket-less pathname.
  const queryWithoutSig = signedUrl.search.slice(1).replace(/&X-Amz-Signature=[a-f0-9]+$/, "");
  const canonical = ["GET", signedUrl.pathname, queryWithoutSig, "host:cdn.example.com\n", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const scope = "20260102/us-east-1/s3/aws4_request";
  const toSign = ["AWS4-HMAC-SHA256", "20260102T030405Z", scope, crypto.createHash("sha256").update(canonical).digest("hex")].join("\n");
  const kDate = crypto.createHmac("sha256", `AWS4${config.secretAccessKey}`).update("20260102").digest();
  const kRegion = crypto.createHmac("sha256", kDate).update("us-east-1").digest();
  const kService = crypto.createHmac("sha256", kRegion).update("s3").digest();
  const kSigning = crypto.createHmac("sha256", kService).update("aws4_request").digest();
  const expectedSig = crypto.createHmac("sha256", kSigning).update(toSign).digest("hex");
  assert.equal(signedUrl.searchParams.get("X-Amz-Signature"), expectedSig);

  // Path-style reverse proxy custom domain (with explicit bucket path) preserves base path.
  writeObjectStorageConfig({ ...config, directDownload: true, customDomain: "https://s3-proxy.example.com/my-bucket/" });
  const proxyDomainRes = await app.request(signed() + "&download=1");
  assert.equal(proxyDomainRes.status, 302);
  const proxyDomainUrl = new URL(proxyDomainRes.headers.get("location")!);
  assert.equal(proxyDomainUrl.origin, "https://s3-proxy.example.com");
  assert.equal(decodeURIComponent(proxyDomainUrl.pathname), `/my-bucket/${config.prefix}/${key}`);

  // Public/CDN custom domain outputs clean unsigned URL while still enforcing authorization.
  assert.equal((await putConfig({
    ...config,
    directDownload: true,
    customDomain: "https://cdn.example.com",
    customDomainPublic: true,
  })).status, 200);
  const publicRes = await app.request(signed() + "&download=1");
  assert.equal(publicRes.status, 302);
  assert.match(publicRes.headers.get("cache-control")!, /no-store/);
  assert.equal(publicRes.headers.get("referrer-policy"), "no-referrer");
  const publicUrl = new URL(publicRes.headers.get("location")!);
  assert.equal(publicUrl.origin, "https://cdn.example.com");
  assert.equal(decodeURIComponent(publicUrl.pathname), `/${config.prefix}/${key}`);
  assert.equal(publicUrl.search, "");
  for (const deniedUrl of [signed("other"), signed("owner", false), signed() + "tampered"]) {
    const denied = await app.request(deniedUrl + "&download=1", { headers: { "X-User-Id": "owner" } });
    assert.ok([403, 404].includes(denied.status));
    assert.equal(denied.headers.get("location"), null);
  }

  // Server-side HEAD probe for unmigrated local copies still hits Endpoint, never customDomain.
  const localFile = getLocalAttachmentPath(key);
  fs.mkdirSync(path.dirname(localFile), { recursive: true });
  fs.writeFileSync(localFile, "local");
  t.after(() => fs.unlinkSync(localFile));
  fetchUrls.length = 0;
  methods.length = 0;
  const localCheckRes = await app.request(signed() + "&download=1");
  assert.equal(localCheckRes.status, 302);
  assert.deepEqual(methods, ["HEAD"]);
  assert.equal(new URL(fetchUrls[0]).origin, config.endpoint);

  // Legacy client omitting customDomain / customDomainPublic preserves existing values.
  const legacyRes = await putConfig({ ...config, directDownload: true });
  assert.equal(legacyRes.status, 200);
  const legacyJson = await legacyRes.json() as Record<string, unknown>;
  assert.equal(legacyJson.customDomain, "https://cdn.example.com");
  assert.equal(legacyJson.customDomainPublic, true);

  // Clearing customDomain falls back to signed Endpoint/<bucket>/<key> even if customDomainPublic remains true.
  assert.equal((await putConfig({ ...config, directDownload: true, customDomain: "", customDomainPublic: true })).status, 200);
  const fallbackRes = await app.request(signed() + "&download=1");
  assert.equal(fallbackRes.status, 302);
  const fallbackUrl = new URL(fallbackRes.headers.get("location")!);
  assert.equal(fallbackUrl.origin, config.endpoint);
  assert.equal(decodeURIComponent(fallbackUrl.pathname), `/test-bucket/${config.prefix}/${key}`);
  assert.match(fallbackUrl.searchParams.get("X-Amz-Signature")!, /^[a-f0-9]{64}$/);
});

test("environment variables S3_CUSTOM_DOMAIN and S3_CUSTOM_DOMAIN_PUBLIC load cleanly and keep env secret out of SQLite", async (t) => {
  const env = {
    ATTACHMENT_STORAGE: "s3",
    S3_ENDPOINT: config.endpoint,
    S3_BUCKET: config.bucket,
    S3_ACCESS_KEY_ID: config.accessKeyId,
    S3_SECRET_ACCESS_KEY: config.secretAccessKey,
    S3_DIRECT_DOWNLOAD: "true",
    S3_CUSTOM_DOMAIN: "https://env-cdn.example.com/",
    S3_CUSTOM_DOMAIN_PUBLIC: "true",
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  const current = readObjectStorageConfigPublic();
  assert.equal(current.customDomain, "https://env-cdn.example.com");
  assert.equal(current.customDomainPublic, true);
  const res = await app.request(signed() + "&download=1");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "https://env-cdn.example.com/2026/01/a%2Bb%20%281%29.bin");
  // Updating customDomain while keeping endpoint/bucket/accessKeyId preserves env secret without copying it to SQLite.
  const updated = writeObjectStorageConfig({ ...current, customDomain: "https://new-cdn.example.com", customDomainPublic: false });
  assert.equal(updated.secretAccessKeySet, true);
  assert.equal(updated.customDomain, "https://new-cdn.example.com");
  assert.equal(updated.customDomainPublic, false);
  const row = getDb().prepare("SELECT value FROM system_settings WHERE key='attachmentStorage:config'").get() as { value: string };
  assert.ok(!row.value.includes(config.secretAccessKey));

  // Clearing customDomain explicitly must not silently resurrect S3_CUSTOM_DOMAIN on subsequent partial saves.
  const cleared = writeObjectStorageConfig({ ...current, customDomain: "", customDomainPublic: false });
  assert.equal(cleared.customDomain, "");
  assert.equal(cleared.customDomainPublic, false);
  const partialAfterClear = writeObjectStorageConfig({
    enabled: true,
    endpoint: current.endpoint,
    region: current.region,
    bucket: current.bucket,
    accessKeyId: current.accessKeyId,
    prefix: current.prefix,
    directDownload: true,
  });
  assert.equal(partialAfterClear.customDomain, "");
  assert.equal(partialAfterClear.customDomainPublic, false);

  // Legacy persisted settings with useEnvSecret=true and missing customDomain fields inherit env defaults on read.
  const legacyValue = JSON.stringify({
    enabled: true,
    useEnvSecret: true,
    directDownload: true,
    directPreview: false,
    endpoint: config.endpoint,
    region: "auto",
    bucket: config.bucket,
    accessKeyId: config.accessKeyId,
    secretAccessKeyEnc: "",
    prefix: "",
  });
  getDb().prepare("UPDATE system_settings SET value = ? WHERE key = 'attachmentStorage:config'").run(legacyValue);
  const inherited = readObjectStorageConfigPublic();
  assert.equal(inherited.customDomain, "https://env-cdn.example.com");
  assert.equal(inherited.customDomainPublic, true);
});
