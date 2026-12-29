import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { before, test } from "node:test";
import Database from "better-sqlite3";

// The Worker edition boots the shared routes on its own SQLite adapter. Nothing else runs that adapter,
// so a statement feature it lacks only shows up as a 500 in the deployed Worker.
(globalThis as Record<symbol, unknown>)[Symbol.for("nowen-note.deferred-runtime-db")] = true;
process.env.JWT_SECRET ||= "cloudflare-worker-runtime-test-secret";
process.env.ADMIN_PASSWORD = "worker-test-password";

type DoSqlite = typeof import("../src/cloudflare/doSqlite");
let doSqlite: DoSqlite;
let request: (url: string, init?: { method?: string; body?: unknown; token?: string; unlock?: string }) => Promise<Response>;

/** Durable Object storage on a private in-memory database: no custom functions, scripts or one bound statement. */
function durableObjectStorage(db = new Database(":memory:")) {
  const read = (sql: string, bindings: unknown[], raw: boolean) => {
    let statement: Database.Statement<unknown[]>;
    try {
      statement = db.prepare(sql);
    } catch (error) {
      if (!/more than one statement/.test(String(error))) throw error;
      db.exec(sql);
      return [];
    }
    if (!statement.reader) { statement.run(...bindings); return []; }
    return statement.raw(raw).all(...bindings);
  };
  return {
    sql: {
      exec: (sql: string, ...bindings: unknown[]) => {
        let rows: unknown[] | undefined;
        const once = (raw: boolean) => (rows ??= read(sql, bindings, raw));
        if (!/^\s*(select|with|pragma)\b/i.test(sql)) once(false);
        return { toArray: () => once(false) as Array<Record<string, unknown>>, raw: () => once(true) as unknown[][] };
      },
    },
    transactionSync: <T>(fn: () => T): T => db.transaction(fn)(),
  };
}

before(async () => {
  doSqlite = await import("../src/cloudflare/doSqlite");
  const { bootWorkerRuntime, fetchApp } = await import("../src/cloudflare/app");
  const app = bootWorkerRuntime(durableObjectStorage() as never);
  request = async (url, { method = "GET", body, token, unlock } = {}) => fetchApp(app, new Request(`https://worker.test${url}`, {
    method,
    headers: {
      "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(unlock ? { "X-Folder-Unlock-Tokens": unlock } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
});

test("the Worker adapter returns what better-sqlite3 returns for plucked, raw and object rows", () => {
  const real = new Database(":memory:");
  const adapter = new doSqlite.DoDatabase(durableObjectStorage(real) as never);
  adapter.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES (1, 'a'), (2, 'b'), (3, NULL);");
  const list = "SELECT name, id, id AS name FROM items WHERE id <= ? ORDER BY id";
  const shapes: Array<(statement: any) => any> = [
    (statement) => statement,
    (statement) => statement.pluck(),
    (statement) => statement.raw(),
    (statement) => statement.pluck().raw(),
    (statement) => statement.raw().pluck(),
    (statement) => statement.pluck().pluck(false),
    (statement) => statement.raw().raw(false),
    (statement) => statement.raw().pluck(false),
  ];
  for (const shape of shapes) {
    const expected = shape(real.prepare(list)), actual = shape(adapter.prepare(list));
    assert.deepEqual(actual.all(3), expected.all(3), String(shape));
    assert.deepEqual([...actual.iterate(2)], [...expected.iterate(2)], String(shape));
    assert.deepEqual(actual.get(1), expected.get(1), String(shape));
    assert.deepEqual(actual.get(0), expected.get(0), String(shape));
  }
});

test("every statement method the shared server code uses exists in the Worker adapter", () => {
  const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
  const used = new Set<string>();
  for (const name of fs.readdirSync(source, { recursive: true }) as string[]) {
    if (!name.endsWith(".ts") || name.startsWith("cloudflare")) continue;
    const text = fs.readFileSync(path.join(source, name), "utf8");
    if (!/\bprepare(Cached)?\(/.test(text)) continue;
    for (const [, method] of text.matchAll(/\.(pluck|raw|expand|iterate|safeIntegers|columns)\(/g)) used.add(method);
  }
  assert.ok(used.has("pluck") && used.has("iterate"));
  const missing = [...used].filter((method) => typeof (doSqlite.DoStatement.prototype as any)[method] !== "function");
  assert.deepEqual(missing, []);
});

test("the Worker serves the features it promises with real data", async () => {
  const login = await request("/api/auth/login", { method: "POST", body: { username: "admin", password: "worker-test-password" } });
  assert.equal(login.status, 200);
  const { token } = await login.json() as { token: string };
  const create = async (url: string, body: unknown) => {
    const response = await request(url, { method: "POST", body, token });
    assert.ok(response.status < 300, `${url} ${response.status} ${await response.clone().text()}`);
    return response.json() as Promise<any>;
  };
  const notebook = await create("/api/notebooks", { name: "Worker folder" });
  const text = "worker searchword body";
  const note = await create("/api/notes", {
    notebookId: notebook.id, title: "Worker note", contentText: text,
    content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }),
  });
  await create("/api/tags", { name: "worker-tag" });
  await create("/api/tasks", { title: "Worker task" });

  const tree = await request("/api/knowledge-tree", { token });
  assert.equal(tree.status, 200, await tree.clone().text());
  const { nodes, passwordAuthorizedNotes } = await tree.json() as { nodes: Array<{ resourceId: string }>; passwordAuthorizedNotes: Array<{ noteId: string }> };
  assert.ok(nodes.some((node) => node.resourceId === note.id));
  assert.ok(passwordAuthorizedNotes.some((entry) => entry.noteId === note.id));

  for (const url of [
    "/api/me", "/api/settings", "/api/version", "/api/notebooks", `/api/notes?notebookId=${notebook.id}`, `/api/notes/${note.id}`,
    "/api/notes?isFavorite=1", "/api/notes?isTrashed=1", "/api/search?q=searchword", "/api/tags", "/api/files", "/api/tasks",
    "/api/tasks/stats/summary", "/api/task-projects", "/api/habits", "/api/diary/timeline", "/api/mindmaps", "/api/workspaces",
    "/api/note-templates", "/api/notifications", "/api/shares", `/api/shares/note/${note.id}/comments`,
  ]) {
    const response = await request(url, { token });
    assert.equal(response.status, 200, `${url} ${await response.clone().text()}`);
    if (/searchword|notebookId/.test(url)) assert.match(await response.text(), new RegExp(note.id), url);
  }
  assert.equal((await request("/api/knowledge-tree")).status, 401);
});

test("the Worker keeps a password-protected folder closed until it is unlocked", async () => {
  const { token } = await (await request("/api/auth/login", { method: "POST", body: { username: "admin", password: "worker-test-password" } })).json() as { token: string };
  const call = async (method: string, url: string, body?: unknown, unlock?: string) => {
    const response = await request(url, { method, body, token, unlock });
    return { status: response.status, text: await response.text() };
  };
  const ok = async (...args: Parameters<typeof call>) => { const result = await call(...args); assert.ok(result.status < 300, `${args[1]} ${result.status} ${result.text}`); return JSON.parse(result.text); };
  const folder = await ok("POST", "/api/notebooks", { name: "Private folder" });
  const secret = "topsecretword";
  const note = await ok("POST", "/api/notes", {
    notebookId: folder.id, title: `${secret} title`, contentText: secret,
    content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: secret }] }] }),
  });
  const { nodes } = await ok("GET", "/api/knowledge-tree") as { nodes: Array<{ id: string; resourceId: string }> };
  const node = nodes.find((entry) => entry.resourceId === folder.id)!;
  await ok("PUT", `/api/knowledge-tree/nodes/${node.id}/password`, { newPassword: "folder-pass" });
  const unlock = (await ok("POST", `/api/knowledge-tree/nodes/${node.id}/unlock`, { password: "folder-pass" })).unlockToken as string;
  assert.ok(unlock);

  // The tree still names what is inside (clients hide it); everything else must not reveal the note.
  const reads = ["/api/notes", `/api/notes?notebookId=${folder.id}`, `/api/notes/${note.id}`, `/api/search?q=${secret}`, `/api/blocks/note/${note.id}`, "/api/files"];
  for (const [url, allowed] of reads.map((entry, index) => [entry, index < 5] as const)) {
    assert.ok(!(await call("GET", url)).text.includes(secret), `${url} without unlocking`);
    if (allowed) assert.ok((await call("GET", url, undefined, unlock)).text.includes(secret), `${url} after unlocking`);
  }
  assert.equal((await call("POST", `/api/notes/${note.id}/duplicate`, {})).status, 403);
});

test("DCC-006: Worker previews bind both local Durable Object classes without production references", () => {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../deploy/cloudflare/wrangler.jsonc");
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  const localObjects = [
    { name: "NOWEN", class_name: "NowenDO" },
    { name: "ATTACHMENTS", class_name: "AttachmentDO" },
  ];
  assert.deepEqual(config.previews?.durable_objects?.bindings, localObjects);
  assert.equal(config.previews?.vars?.ADMIN_PASSWORD, undefined);
  assert.deepEqual(config.secrets.required, ["ADMIN_PASSWORD"]);
});
