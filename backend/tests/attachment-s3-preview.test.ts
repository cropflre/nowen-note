import "./setup-db-isolation";
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { closeDb, getDb } from "../src/db/schema";
import { createAttachmentSignedUrl, createUserAttachmentScope } from "../src/lib/attachment-signed-url";
import { signLoginToken } from "../src/lib/auth-security";
import attachments, { handleDownloadAttachment, handleShortFileShareAttachment } from "../src/routes/attachments";
import { sharedRouter } from "../src/routes/shares";
import { ensureNotebookPublicationTables } from "../src/runtime/notebook-publication";
import { directAttachmentConnectOrigin, writeObjectStorageConfig } from "../src/services/attachment-storage";
import { setAttachmentExternalAccessEnabled } from "../src/services/attachment-link-policy";

const app = new Hono();
app.get("/api/attachments/:id", handleDownloadAttachment);
app.get("/api/f/:key", handleShortFileShareAttachment);
app.route("/api/attachments", attachments);
app.route("/api/shared", sharedRouter);
const config = {
  enabled: true, endpoint: "https://storage.example:9443", bucket: "private", region: "auto",
  prefix: "notes", accessKeyId: "TESTKEY", secretAccessKey: "test-secret", directPreview: true, directDownload: false,
};
const methods: string[] = [];
function signed(id: string, user = "owner", allow = true) {
  return createAttachmentSignedUrl("/api/attachments/" + id, id, createUserAttachmentScope(user, "note", allow));
}
function target(res: Response, mime: string, path: string) {
  assert.equal(res.status, 302);
  assert.match(res.headers.get("cache-control")!, /no-store/);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const url = new URL(res.headers.get("location")!);
  assert.equal(url.origin, config.endpoint);
  assert.equal(url.pathname, "/private/notes/" + path);
  assert.equal(url.searchParams.get("X-Amz-Expires"), "60");
  assert.equal(url.searchParams.get("response-content-type"), mime);
  assert.equal(url.searchParams.get("response-content-disposition"), "inline");
  assert.match(url.searchParams.get("X-Amz-Signature")!, /^[a-f0-9]{64}$/);
  for (const key of ["scope", "exp", "sig", "share", "token"]) assert.equal(url.searchParams.has(key), false);
}
test.before(() => {
  process.env.ATTACHMENT_SIGNING_SECRET = "synthetic-test-attachment-secret";
  ensureNotebookPublicationTables();
  getDb().exec(`
    INSERT INTO users(id, username, passwordHash) VALUES ('owner','owner','x'),('other','other','x');
    INSERT INTO notebooks(id, userId, name) VALUES ('book','owner','test');
    INSERT INTO notes(id, userId, notebookId, title, content, contentText) VALUES ('note','owner','book','test','{}','test');
    INSERT INTO shares(id, noteId, ownerId, shareToken, shareType, permission) VALUES ('shared','note','owner','single','link','view');
    INSERT INTO notebook_publications(id, notebookId, ownerId, token) VALUES ('pub','book','owner','published');
  `);
  const insert = getDb().prepare("INSERT INTO attachments(id, userId, noteId, filename, mimeType, size, path) VALUES (?,'owner','note',?,?,5,?)");
  for (const [id, mime] of Object.entries({ png: "image/png", mp4: "video/mp4", mp3: "audio/mpeg", pdf: "application/pdf",
    svg: "image/svg+xml", html: "text/html", zip: "application/zip", heic: "image/heic" })) {
    insert.run(id, "file." + id, mime, "file." + id);
  }
});
test.after(() => closeDb());
test.beforeEach((t) => {
  methods.length = 0;
  writeObjectStorageConfig(config);
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    methods.push(init.method!);
    return new Response(init.method === "HEAD" ? null : "bytes", { headers: { "Content-Length": "5" } });
  });
});

test("direct previews bypass thumbnail generation, media Range reads and PDF buffering", async () => {
  target(await app.request(signed("png") + "&w=320"), "image/png", "file.png");
  target(await app.request(signed("mp4") + "&inline=1", { headers: { Range: "bytes=0-4" } }), "video/mp4", "file.mp4");
  target(await app.request(signed("mp3")), "audio/mpeg", "file.mp3");
  target(await app.request(signed("pdf") + "&inline=1"), "application/pdf", "file.pdf");
  assert.deepEqual(methods, []);
});

test("DCC-006: S3 previews recheck single share, notebook publication and public file permissions", async () => {
  const db = getDb();
  db.exec("UPDATE shares SET password='protected' WHERE id='shared'");
  assert.equal((await app.request("/api/attachments/share-access?token=single")).status, 401);
  db.exec("UPDATE shares SET password=NULL WHERE id='shared'");
  const share = await app.request("/api/attachments/share-access?token=single");
  const { urls } = await share.json() as { urls: Record<string, string> };
  target(await app.request(urls.png), "image/png", "file.png");
  db.exec("UPDATE shares SET isActive=0 WHERE id='shared'");
  assert.equal((await app.request(urls.png)).status, 403);
  db.exec("UPDATE notebook_publications SET accessMode='password'");
  assert.equal((await app.request("/api/shared/notebook-public/published/notes/note")).status, 401);
  db.exec("UPDATE notebook_publications SET accessMode='link'");
  const publication = await app.request("/api/shared/notebook-public/published/notes/note");
  assert.equal(publication.status, 200);
  const { attachmentUrls } = await publication.json() as { attachmentUrls: Record<string, string> };
  const stream = () => app.request(attachmentUrls.mp4, { headers: { Range: "bytes=0-4" } });
  target(await stream(), "video/mp4", "file.mp4");
  const file = await app.request("/api/attachments/file-share", {
    method: "POST", headers: { "X-User-Id": "owner" }, body: JSON.stringify({ attachmentId: "png" }),
  });
  const { url } = await file.json() as { url: string };
  target(await app.request(url), "image/png", "file.png");
  setAttachmentExternalAccessEnabled("png", false);
  assert.equal((await app.request(url)).status, 403);
  setAttachmentExternalAccessEnabled("png", true);
  assert.deepEqual(methods, []);
  db.exec("UPDATE notebook_publications SET allowDownload=0");
  assert.equal((await stream()).status, 206);
  assert.equal((await app.request(attachmentUrls.png + "&download=1")).status, 403);
  db.exec("UPDATE notebook_publications SET isActive=0");
  assert.equal((await stream()).status, 403);
});

test("DCC-006: S3 previews reject unauthorized requests and keep restricted previews on the server", async () => {
  for (const url of [signed("png", "other"), signed("png") + "bad", "/api/attachments/png"]) {
    const res = await app.request(url, { headers: { "X-User-Id": "owner" } });
    assert.ok([403, 404].includes(res.status));
    assert.equal(res.headers.get("location"), null);
  }
  assert.deepEqual(methods, []);
  assert.equal((await app.request(signed("png", "owner", false))).status, 200);
  getDb().exec(`INSERT INTO notebook_members (id, notebookId, userId, role, status, invitedBy, allowDownload)
    VALUES ('member', 'book', 'other', 'viewer', 'active', 'owner', 0)`);
  const auth = (userId: string) => ({ Authorization: "Bearer " + signLoginToken({ userId, username: userId, tokenVersion: 0 }) });
  assert.equal((await app.request("/api/attachments/mp4", { headers: auth("other") })).status, 200);
  target(await app.request("/api/attachments/mp4", { headers: auth("owner") }), "video/mp4", "file.mp4");
});

test("direct preview keeps proxy, HEAD, active content and explicit download separate", async () => {
  for (const url of [signed("png") + "&proxy=1", signed("svg"), signed("html") + "&inline=1", signed("zip"), signed("png") + "&download=1"]) {
    assert.equal((await app.request(url)).status, 200);
  }
  assert.equal((await app.request(signed("png"), { method: "HEAD" })).status, 200);
  writeObjectStorageConfig({ ...config, directDownload: true });
  const zip = await app.request(signed("zip"));
  assert.equal(zip.status, 302);
  assert.match(new URL(zip.headers.get("location")!).searchParams.get("response-content-disposition")!, /^attachment;/);
  writeObjectStorageConfig({ ...config, directPreview: false });
  assert.equal((await app.request(signed("png"))).status, 200);
});

test("the connection policy exposes only the configured origin and only with opt-in", () => {
  assert.equal(directAttachmentConnectOrigin(), config.endpoint);
  writeObjectStorageConfig({ ...config, customDomain: "https://cdn.example.com/bucket-path" });
  assert.equal(directAttachmentConnectOrigin(), "https://cdn.example.com");
  writeObjectStorageConfig({ ...config, customDomain: "https://user:password@cdn.example.com" });
  assert.equal(directAttachmentConnectOrigin(), "");
  writeObjectStorageConfig({ ...config, customDomain: "" });
  assert.equal(directAttachmentConnectOrigin(), config.endpoint);
  writeObjectStorageConfig({ ...config, directPreview: false });
  assert.equal(directAttachmentConnectOrigin(), "");
  writeObjectStorageConfig({ ...config, endpoint: "https://user:password@storage.example" });
  assert.equal(directAttachmentConnectOrigin(), "");
  writeObjectStorageConfig({ ...config, endpoint: "https://storage.example/path" });
  assert.equal(directAttachmentConnectOrigin(), "https://storage.example");
});

test("DCC-006: S3 custom domain redirects direct previews in signed and public CDN modes while keeping restricted previews on the server", async () => {
  writeObjectStorageConfig({ ...config, directDownload: true, customDomain: "https://cdn.example.com/file-root///", customDomainPublic: false });
  assert.equal(directAttachmentConnectOrigin(), "https://cdn.example.com");
  const signedImg = await app.request(signed("png") + "&w=320");
  assert.equal(signedImg.status, 302);
  const signedImgUrl = new URL(signedImg.headers.get("location")!);
  assert.equal(signedImgUrl.origin, "https://cdn.example.com");
  assert.equal(signedImgUrl.pathname, "/file-root/notes/file.png");
  assert.equal(signedImgUrl.searchParams.get("response-content-disposition"), "inline");
  assert.equal(signedImgUrl.searchParams.get("response-content-type"), "image/png");
  assert.match(signedImgUrl.searchParams.get("X-Amz-Signature")!, /^[a-f0-9]{64}$/);

  const signedFileLink = await app.request(signed("zip"));
  assert.equal(signedFileLink.status, 302);
  const signedFileLinkUrl = new URL(signedFileLink.headers.get("location")!);
  assert.equal(signedFileLinkUrl.origin, "https://cdn.example.com");
  assert.equal(signedFileLinkUrl.pathname, "/file-root/notes/file.zip");
  assert.match(signedFileLinkUrl.searchParams.get("response-content-disposition")!, /^attachment;/);
  assert.match(signedFileLinkUrl.searchParams.get("X-Amz-Signature")!, /^[a-f0-9]{64}$/);

  writeObjectStorageConfig({ ...config, directDownload: true, customDomain: "https://cdn.example.com", customDomainPublic: true });
  for (const [reqUrl, expectedPath] of [
    [signed("png") + "&w=320", "/notes/file.png"],
    [signed("mp4") + "&inline=1", "/notes/file.mp4"],
    [signed("pdf") + "&inline=1", "/notes/file.pdf"],
    [signed("zip"), "/notes/file.zip"],
  ]) {
    const res = await app.request(reqUrl);
    assert.equal(res.status, 302);
    assert.match(res.headers.get("cache-control")!, /no-store/);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    const url = new URL(res.headers.get("location")!);
    assert.equal(url.origin, "https://cdn.example.com");
    assert.equal(url.pathname, expectedPath);
    assert.equal(url.search, "");
  }
  assert.deepEqual(methods, []);

  // Restricted previews and explicit proxy still stay on server even when customDomainPublic is enabled.
  for (const reqUrl of [signed("png", "owner", false), signed("png") + "&proxy=1", signed("svg"), signed("html") + "&inline=1"]) {
    const res = await app.request(reqUrl);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("location"), null);
  }
  assert.equal((await app.request(signed("png"), { method: "HEAD" })).status, 200);
});
