import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";

test("DCC-008: resumable blob HTTP validates bytes, retains offsets across restarts and denies another account", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parts-"));
  Object.assign(process.env, {
    ELECTRON_USER_DATA: dir,
    DB_PATH: path.join(dir, "db"),
    NOWEN_LOCAL_FIRST_SYNC_V2: "1",
    MAX_ATTACHMENT_SIZE_MB: "140",
  });
  const { getDb, closeDb } = await import("../src/db/schema");
  const storage = await import("../src/services/attachment-storage");
  const { fileHash, PART } = await import("../src/sync/blobParts");
  const { SyncBlobClient } = await import("../src/sync/blob");
  const db = getDb();
  db.exec(
    "INSERT INTO users(id,username,passwordHash) VALUES('u','u','fixture');INSERT INTO notebooks(id,userId,name) VALUES('b','u','b');INSERT INTO notes(id,userId,notebookId,title) VALUES('n','u','b','note')",
  );
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.req.raw.headers.set(
      "X-User-Id",
      c.req.header("Authorization") === "Bearer u" ? "u" : "x",
    );
    await next();
  });
  app.route(
    "/api/sync/v2/blob",
    (await import("../src/routes/sync-v2-blob")).default,
  );
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const serverUrl =
    "http://127.0.0.1:" + (server.address() as { port: number }).port;
  try {
    storage.ensureAttachmentsDir();
    for (const mb of [1, 20, 100, 128]) {
      const id = "file" + mb,
        src = storage.getLocalAttachmentPath(id);
      for (let i = 0; i < mb; i++)
        fs.appendFileSync(src, Buffer.alloc(1024 * 1024, i + 1));
      const size = mb * 1024 * 1024,
        hash = await fileHash(src),
        m = { id, size, hash };
      db.prepare(
        "INSERT INTO attachments(id,noteId,userId,filename,mimeType,size,path,hash) VALUES(?,'n','u','asset.pdf','application/pdf',?,'',?)",
      ).run(id, size, hash);
      let uploads = 0,
        downloads = 0,
        cut = true;
      const client = () =>
        new SyncBlobClient({
          serverUrl,
          credential: { serverUrl, token: "u" },
          fetchImpl: async (url, init) => {
            const offset = Number(
              new Headers(init?.headers).get("X-Part-Offset"),
            );
            if (init?.method === "GET" && offset === PART && cut) {
              cut = false;
              throw new Error("disconnected");
            }
            const res = await fetch(url, init);
            if (init?.method === "PUT") {
              uploads += Number((init.body as Uint8Array).byteLength);
              if (cut) {
                cut = false;
                await res.arrayBuffer();
                throw new Error("lost ACK");
              }
            }
            if (res.status === 206) downloads += PART;
            return res;
          },
        });
      if (mb === 1) {
        cut = false;
        await client().upload(id, fs.readFileSync(src));
        assert.deepEqual(
          (await client().download(id)).buffer,
          fs.readFileSync(src),
        );
        continue;
      }
      const url =
        serverUrl + "/api/sync/v2/blob/" + id + "/parts?scopeKey=personal";
      const headers = { Authorization: "Bearer u", "X-Blob-Hash": hash };
      assert.equal(
        (await fetch(url, { method: "POST", headers: { "X-Blob-Hash": hash } }))
          .status,
        403,
      );
      const session = (await (
        await fetch(url, { method: "POST", headers })
      ).json()) as any;
      assert.equal(session.offset, 0);
      assert.equal(
        (
          await fetch(url, {
            method: "PUT",
            headers: {
              ...headers,
              "X-Part-Offset": "0",
              "X-Part-Session": session.session,
              "X-Part-Hash": "wrong",
            },
            body: new Uint8Array(PART),
          })
        ).status,
        409,
      );
      await assert.rejects(client().uploadParts(m, id));
      const state = (await (
        await fetch(url, { method: "POST", headers })
      ).json()) as any;
      assert.equal(state.offset, PART);
      assert.equal(await client().exists(id), false);
      assert.equal(await client().uploadParts(m, id), true);
      assert.equal(await client().uploadParts(m, id), true);
      assert.equal(uploads, size);
      assert.equal(await client().exists(id), true);
      cut = true;
      const get = () =>
        client().downloadParts(
          m,
          "personal",
          "profile",
          "application/pdf",
          "asset.pdf",
        );
      await assert.rejects(get());
      const key = await get();
      assert.ok(key);
      assert.equal(await fileHash(storage.getLocalAttachmentPath(key)), hash);
      assert.equal(downloads, size);
      assert.equal(await fileHash(src), hash);
      console.log(
        "PARTS",
        JSON.stringify({
          mb,
          uploads,
          downloads,
          offset: state.offset,
          maxRSS: process.resourceUsage().maxRSS,
        }),
      );
    }
  } finally {
    server.close();
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
