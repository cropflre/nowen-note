// Run each sample in its own process: node --import tsx tests/sync-lab.ts 10000
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { execFileSync } from "node:child_process";

const size = Number(process.argv[2] || 1000);
assert([1000, 10000, 50000].includes(size));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-lab-"));
Object.assign(process.env, {
  DB_PATH: path.join(dir, "lab.db"),
  ELECTRON_USER_DATA: dir,
  NOWEN_LOCAL_FIRST_SYNC_V2: "1",
});
async function run() {
  const { getDb, closeDb } = await import("../src/db/schema");
  const { SyncRemoteClient } = await import("../src/sync/remote");
  const { SyncEngine } = await import("../src/sync/engine");
  const { ensureDevice } = await import("../src/sync/device");
  const { runLiteMigration } = await import("../src/sync/liteMigration");
  const server = getDb();
  const file = path.join(dir, "A.db");
  await server.backup(file);
  const siblings: InstanceType<typeof Database>[] = [];
  if (process.argv.includes("--three")) {
    assert.equal(size, 1000);
    for (const name of ["B", "C"]) {
      const target = path.join(dir, name + ".db");
      fs.copyFileSync(file, target);
      const db = new Database(target);
      db.pragma("foreign_keys = ON");
      (await import("../src/lib/searchIndex")).ensureNormalizedSearchFts(db);
      siblings.push(db);
    }
  }
  const local = new Database(file);
  local.pragma("foreign_keys = ON");
  (await import("../src/lib/searchIndex")).ensureNormalizedSearchFts(local);
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.req.raw.headers.set("X-User-Id", "lab");
    await next();
  });
  app.route("/api/sync/v2", (await import("../src/routes/sync-v2")).default);
  app.get("/api/task-projects", (c) => c.json([]));
  const http = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  try {
    for (const db of [server, local, ...siblings])
      db.exec(
        "INSERT INTO users(id,username,passwordHash) VALUES('lab','lab','x')",
      );
    const seed = 170;
    const add = server.prepare(
      "INSERT INTO notes(id,userId,notebookId,title,content,contentText,contentFormat,version) VALUES(?,'lab','b3',?,?,?,?,1)",
    );
    const id = (i: number) => String(i).padStart(6, "0");
    server.transaction(() => {
      for (let i = 0; i < 4; i++)
        server
          .prepare(
            "INSERT INTO notebooks(id,userId,parentId,name) VALUES(?,'lab',?,'Book')",
          )
          .run("b" + i, i ? "b" + (i - 1) : null);
      server.exec("INSERT INTO tags(id,userId,name) VALUES('tag','lab','Lab')");
      for (let i = 0; i < size; i++) {
        const value = (seed * i + 1).toString().repeat(i % 500 ? 12 : 5000);
        const rich = i % 7 === 0;
        add.run(
          id(i),
          id(i),
          rich
            ? JSON.stringify({
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: value }],
                  },
                ],
              })
            : "# " + value,
          value,
          rich ? "tiptap-json" : "markdown",
        );
        if (i % 10 === 0)
          server
            .prepare("INSERT INTO note_tags(noteId,tagId) VALUES(?,'tag')")
            .run(id(i));
      }
    })();
    await new Promise((resolve) => http.once("listening", resolve));
    const url = "http://127.0.0.1:" + (http.address() as { port: number }).port;
    let calls = 0,
      bytes = 0;
    const client = new SyncRemoteClient(
      { serverUrl: url, token: "fixture" },
      {
        fetchImpl: async (u, init) => {
          const res = await fetch(u, init as RequestInit);
          calls++;
          bytes +=
            Number(
              res.headers.get("content-length") ??
                (await res.clone().arrayBuffer()).byteLength,
            ) + Buffer.byteLength(init?.body ?? "");
          return res as never;
        },
      },
    );
    if (siblings.length) {
      const peers = await Promise.all(
        [local, ...siblings].map(async (db, index) => {
          const transport = new SyncRemoteClient({
            serverUrl: url,
            token: "fixture",
          });
          const migration = await runLiteMigration({
            db,
            userId: "lab",
            remoteUrl: url,
            remoteUserId: "lab",
            client: transport,
          });
          assert.equal(migration.stage, "complete", String(migration.error));
          const profileId = migration.profileId!;
          const deviceId = ensureDevice(db, { profileId }).id;
          const engine = new SyncEngine({
            db,
            userId: "lab",
            profileId,
            deviceId,
            client: transport,
            intervalMs: 0,
            scheduler: { setTimeout: () => 0, clearTimeout: () => {} },
          });
          return { db, deviceId, engine, index };
        }),
      );
      assert.equal(new Set(peers.map((p) => p.deviceId)).size, 3);
      const drain = async () =>
        Promise.all(
          peers.map(async ({ engine }) => {
            const state = await engine.syncOnce();
            assert.equal(state.lastError, null, JSON.stringify(state));
          }),
        );
      await drain();
      const { monitorEventLoopDelay } = await import("node:perf_hooks");
      const delays = monitorEventLoopDelay({ resolution: 1 });
      delays.enable();
      const begin = performance.now(),
        cpu = process.cpuUsage();
      for (const { db, index } of peers) {
        const query = db.prepare(
          "UPDATE notes SET content=?,contentText=?,version=version+1 WHERE id=?",
        );
        db.transaction(() => {
          for (let i = 0; i < 20; i++) {
            const n = index * 20 + i + 1;
            query.run("edit" + n, "edit" + n, id(n));
          }
        })();
      }
      await drain();
      await drain();
      const elapsed = performance.now() - begin,
        usage = process.cpuUsage(cpu);
      delays.disable();
      for (const db of [server, local, ...siblings])
        for (let n = 1; n <= 60; n++) {
          assert.equal(
            db
              .prepare("SELECT content FROM notes WHERE id=?")
              .pluck()
              .get(id(n)),
            "edit" + n,
          );
        }
      for (const { db, engine } of peers) {
        assert.equal(
          db.prepare("SELECT count(*) FROM sync_outbox").pluck().get(),
          0,
        );
        assert.equal(
          db
            .prepare(
              "SELECT count(*) FROM sync_conflicts WHERE status='unresolved'",
            )
            .pluck()
            .get(),
          0,
        );
        engine.stop();
      }
      console.log(
        "THREE",
        JSON.stringify({
          commit: execFileSync("git", ["rev-parse", "HEAD"], {
            encoding: "utf8",
          }).trim(),
          seed,
          size,
          elapsed,
          cpuUs: usage.user + usage.system,
          eventLoopP95Ms: delays.percentile(95) / 1e6,
          maxRSS: process.resourceUsage().maxRSS,
          confirmed: 60,
          unresolved: 0,
        }),
      );
      return;
    }
    const start = performance.now();
    const progress = await runLiteMigration({
      db: local,
      userId: "lab",
      remoteUrl: url,
      remoteUserId: "lab",
      client,
    });
    assert.equal(progress.stage, "complete", String(progress.error));
    const profileId = progress.profileId!;
    const engine = new SyncEngine({
      db: local,
      userId: "lab",
      profileId,
      deviceId: ensureDevice(local, { profileId }).id,
      client,
      intervalMs: 0,
      scheduler: { setTimeout: () => 0, clearTimeout: () => {} },
    });
    const sync = async () => {
      const s = await engine.syncOnce();
      assert.equal(s.lastError, null, JSON.stringify(s));
    };
    await sync();
    const firstMs = performance.now() - start,
      firstCalls = calls,
      firstBytes = bytes;
    assert.equal(
      local.prepare("SELECT count(*) FROM notes").pluck().get(),
      size,
    );
    calls = bytes = 0;
    const cpu = process.cpuUsage();
    for (let i = 0; i < 5; i++) await sync();
    const usage = process.cpuUsage(cpu);
    const idle = { calls, bytes, cpuUs: usage.user + usage.system };
    const t = performance.now();
    server
      .prepare(
        "UPDATE notes SET content='edited',contentText='edited',version=version+1 WHERE id=?",
      )
      .run(id(1));
    await sync();
    assert.equal(
      local.prepare("SELECT content FROM notes WHERE id=?").pluck().get(id(1)),
      "edited",
    );
    const visibleMs = performance.now() - t;
    const backlog: number[] = [];
    if (size === 1000) {
      const { enqueueMutation } = await import("../src/sync/outbox");
      for (const n of [100, 1000]) {
        local.transaction(() => {
          for (let i = 0; i < n; i++) {
            const entityId = "pending-" + n + "-" + id(i);
            const payload = {
              id: entityId,
              title: entityId,
              content: entityId,
              contentText: entityId,
              contentFormat: "markdown",
              notebookId: "b3",
              version: 1,
            };
            local
              .prepare(
                "INSERT INTO notes(id,userId,title,content,contentText,contentFormat,notebookId,version) VALUES(@id,'lab',@title,@content,@contentText,@contentFormat,@notebookId,@version)",
              )
              .run(payload);
            enqueueMutation(local, {
              profileId,
              deviceId: ensureDevice(local, { profileId }).id,
              entityType: "note",
              entityId,
              operation: "upsert",
              baseVersion: 0,
              payload,
            });
          }
        })();
        const begin = performance.now();
        for (
          let i = 0;
          i < 20 && local.prepare("SELECT 1 FROM sync_outbox").get();
          i++
        )
          await sync();
        backlog.push(performance.now() - begin);
        assert.equal(
          server
            .prepare(
              "SELECT count(*) FROM notes WHERE id LIKE ? AND content=id",
            )
            .pluck()
            .get("pending-" + n + "-%"),
          n,
        );
        assert.equal(
          local.prepare("SELECT count(*) FROM sync_outbox").pluck().get(),
          0,
        );
      }
    }
    engine.stop();
    console.log(
      "LAB",
      JSON.stringify({
        commit: execFileSync("git", ["rev-parse", "HEAD"], {
          encoding: "utf8",
        }).trim(),
        node: process.version,
        cpu: os.cpus()[0].model,
        seed,
        size,
        firstMs,
        firstCalls,
        firstBytes,
        idle,
        backlog,
        visibleMs,
        maxRSS: process.resourceUsage().maxRSS,
      }),
    );
  } finally {
    http.close();
    local.close();
    for (const db of siblings) db.close();
    closeDb();
  }
}
run().finally(() => fs.rmSync(dir, { recursive: true, force: true }));
