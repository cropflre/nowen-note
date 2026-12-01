import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const here = fileURLToPath(new URL(".", import.meta.url));

test("DCC-003/006/007 Cloudflare 附件写入、权限、重启恢复及永久删除", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nowen-attachment-do-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = join(dir, "worker.mjs");
  execFileSync(join(here, "build-fixture.sh"), ["api-fixture.ts", bundle]);
  const contents = await readFile(bundle, "utf8");
  const create = () => new Miniflare({
    modules: [{ type: "ESModule", path: "worker.mjs", contents }],
    compatibilityDate: "2026-07-30", compatibilityFlags: ["nodejs_compat"],
    bindings: { JWT_SECRET: "test-only-secret-at-least-16-chars" },
    durableObjects: {
      A: { className: "ApiFixture", useSQLite: true },
      ATTACHMENTS: { className: "AttachmentFixture", useSQLite: true },
    },
    durableObjectsPersist: join(dir, "do"),
  });
  const stubOf = async mf => { const ns = await mf.getDurableObjectNamespace("A"); return ns.get(ns.idFromName("main")); };
  const storageOf = async mf => {
    const ns = await mf.getDurableObjectNamespace("ATTACHMENTS");
    return ns.get(ns.idFromName("main"));
  };
  const json = (headers, body) => ({ method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });

  let mf = create();
  try {
    let s = await stubOf(mf);
    const login = await (await s.fetch("http://x/api/auth/login", json({}, { username: "admin", password: "admin123" }))).json();
    const auth = { authorization: `Bearer ${login.token}` };
    const notebookId = (await (await s.fetch("http://x/api/notebooks", { headers: auth })).json())[0].id;
    const note = await (await s.fetch("http://x/api/notes", json(auth, {
      notebookId, title: "带附件", content: "{\"type\":\"doc\",\"content\":[]}", contentText: "",
    }))).json();

    const chunkBytes = 512 * 1024;
    const payload = Buffer.from("ASCII attachment across chunks-0123456789".repeat(15_000));
    assert.ok(payload.length > chunkBytes);
    const uploadId = randomUUID();
    const upload = async (headers, bytes = payload) => {
      const form = new FormData();
      form.set("noteId", note.id);
      form.set("uploadId", uploadId);
      form.set("file", new File([bytes], "hello.txt", { type: "text/plain" }));
      const encoded = new Response(form);
      return s.fetch("http://x/api/attachments", {
        method: "POST",
        headers: { ...headers, "content-type": encoded.headers.get("content-type") },
        body: Buffer.from(await encoded.arrayBuffer()),
      });
    };
    const storage = await storageOf(mf);
    const receiptUrl = `http://x/api/attachments/upload-result/${uploadId}?noteId=${note.id}`;
    const oversizedForm = new FormData();
    oversizedForm.set("file", new File([new Uint8Array(8 * 1024 * 1024)], "oversized.txt"));
    const oversizedBody = new Response(oversizedForm);
    const oversized = await s.fetch("http://x/api/attachments", {
      method: "POST", headers: { ...auth, "content-type": oversizedBody.headers.get("content-type") },
      body: oversizedBody.body, duplex: "half",
    });
    assert.equal(oversized.status, 413);
    const failed = await upload(auth, Buffer.alloc(3 * 1024 * 1024, 33));
    assert.equal(failed.status, 500, await failed.clone().text());
    assert.equal((await failed.json()).code, "ATTACHMENT_STORAGE_NO_SPACE");
    assert.equal((await s.fetch(receiptUrl, { headers: auth })).status, 404);
    assert.deepEqual(JSON.parse(await storage.keys()), []);

    const registration = await s.fetch("http://x/api/auth/register/config", {
      ...json(auth, { allowRegistration: true }), method: "PUT",
    });
    assert.equal(registration.status, 200);
    const registered = await s.fetch("http://x/api/auth/register", json({}, {
      username: "unrelated-user", password: "synthetic-password",
    }));
    assert.equal(registered.status, 201, await registered.clone().text());
    const other = { authorization: `Bearer ${(await registered.json()).token}` };
    assert.equal((await upload(other)).status, 403);

    const up = await upload(auth);
    assert.equal(up.status, 201, await up.clone().text());
    const meta = await up.json();

    const keys = JSON.parse(await storage.keys());
    assert.equal(keys.length, 1);
    assert.match(keys[0], /^\d{4}\/\d{2}\/.+\.txt$/);
    const internalUrl = "https://attachments.internal/?key=" + encodeURIComponent(keys[0]);
    const head = await storage.fetch(internalUrl, { method: "HEAD" });
    assert.equal(Number(head.headers.get("content-length")), payload.length);
    const rangeStart = chunkBytes - 15;
    const rangeEnd = chunkBytes + 20;
    const range = await storage.fetch(internalUrl, { headers: { range: `bytes=${rangeStart}-${rangeEnd}` } });
    assert.equal(range.status, 206);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), payload.subarray(rangeStart, rangeEnd + 1));
    const failedReplace = await storage.fetch(internalUrl, { method: "PUT", body: Buffer.alloc(3 * 1024 * 1024, 34) });
    assert.equal(failedReplace.status, 507);
    const preserved = await storage.fetch(internalUrl);
    assert.deepEqual(Buffer.from(await preserved.arrayBuffer()), payload);
    const stats = await s.fetch("http://x/api/files/stats", { headers: auth });
    assert.equal(stats.status, 200, await stats.clone().text());
    assert.equal((await stats.json()).storage.driver, "do-sqlite");
    const checked = await s.fetch("http://x/api/attachments/_storage/remote-check", { headers: auth });
    assert.equal(checked.status, 200, await checked.clone().text());
    assert.equal((await checked.json()).exists, 1);

    assert.equal((await s.fetch(receiptUrl, { headers: other })).status, 403);
    assert.equal((await s.fetch(`http://x${meta.url}`)).status, 404);
    assert.equal((await s.fetch(`http://x${meta.url}`, { headers: { "X-User-Id": login.user.id } })).status, 404);
    assert.equal((await s.fetch(`http://x${meta.url}`, { headers: other })).status, 403);
    const signed = await s.fetch(`http://x${meta.accessUrls[meta.id]}`);
    assert.equal(signed.status, 200, await signed.clone().text());
    assert.deepEqual(Buffer.from(await signed.arrayBuffer()), payload);

    await mf.dispose();
    mf = create();
    s = await stubOf(mf);
    const receipt = await s.fetch(receiptUrl, { headers: auth });
    assert.equal(receipt.status, 200);
    assert.equal((await receipt.json()).id, uploadId);
    const again = await s.fetch(`http://x${meta.url}`, { headers: auth });
    assert.equal(again.status, 200);
    assert.deepEqual(Buffer.from(await again.arrayBuffer()), payload);

    const del = await s.fetch(`http://x/api/attachments/${meta.id}`, { method: "DELETE", headers: auth });
    assert.ok(del.status < 300, `delete ${del.status}`);
    // 删除先进回收站；永久清理才会删除 SQLite 附件分块。
    const reopenedStorage = await storageOf(mf);
    assert.deepEqual(JSON.parse(await reopenedStorage.keys()), keys);
    const purgeBody = { ids: [meta.id], confirmation: "PERMANENTLY_DELETE" };
    assert.equal((await s.fetch("http://x/api/files/trash/purge", json(other, purgeBody))).status, 403);
    assert.equal((await s.fetch("http://x/api/files/trash/restore", json(auth, { ids: [meta.id] }))).status, 200);
    const restored = await s.fetch(`http://x${meta.url}`, { headers: auth });
    assert.equal(restored.status, 200);
    assert.deepEqual(Buffer.from(await restored.arrayBuffer()), payload);
    assert.ok((await s.fetch(`http://x/api/attachments/${meta.id}`, { method: "DELETE", headers: auth })).ok);
    const purge = await s.fetch("http://x/api/files/trash/purge", json(auth, purgeBody));
    assert.equal(purge.status, 200, await purge.clone().text());
    assert.deepEqual((await purge.json()).cleanupPending, []);
    assert.deepEqual(JSON.parse(await reopenedStorage.keys()), []);
    assert.equal((await reopenedStorage.fetch(internalUrl, { method: "HEAD" })).status, 404);
  } finally { await mf.dispose(); }
});
