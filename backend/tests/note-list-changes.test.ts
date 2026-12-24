import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import type Database from "better-sqlite3";
import { NOTE_LIST_BUCKETS, noteListBucket } from "../src/lib/noteListBuckets";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-note-list-changes-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.ELECTRON_USER_DATA = tmpDir;

let app: Hono;
let db: Database.Database;
let closeDb: () => void;

type Row = { id: string; title: string; contentText: string; isFavorite: number; treeParentId: string | null };
type Changes = { tags: string; items: Row[] };

test.before(async () => {
  const [notesModule, schemaModule] = await Promise.all([import("../src/routes/notes"), import("../src/db/schema")]);
  app = new Hono();
  app.route("/notes", notesModule.default);
  db = schemaModule.getDb();
  closeDb = schemaModule.closeDb;
  for (const id of ["owner", "other"]) db.prepare("INSERT INTO users (id, username, passwordHash) VALUES (?, ?, 'hash')").run(id, id);
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('nb', 'owner', 'Owner')").run();
  db.prepare("INSERT INTO notebooks (id, userId, name) VALUES ('nb-other', 'other', 'Other')").run();
  const insert = db.prepare("INSERT INTO notes (id, userId, notebookId, title, content, contentText) VALUES (?, ?, ?, ?, '{}', ?)");
  for (let index = 0; index < 300; index += 1) insert.run(`note-${index}`, "owner", "nb", `标题 ${index}`, `正文 ${index}`);
  insert.run("foreign", "other", "nb-other", "别人的笔记", "别人的正文");
});

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function read<T>(query: string, user = "owner", headers: Record<string, string> = {}): Promise<T> {
  const response = await app.request(`/notes${query}`, { headers: { "X-User-Id": user, ...headers } });
  assert.equal(response.status, 200);
  return await response.json() as T;
}
const changes = (tags: string, user?: string) => read<Changes>(`?listTags=${tags}`, user);
const byId = (rows: Row[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
const idsIn = (bucket: number) => Array.from({ length: 300 }, (_, index) => `note-${index}`).filter((id) => noteListBucket(id) === bucket).sort();

test("bucket numbers stay fixed so both ends agree on them", () => {
  assert.equal(NOTE_LIST_BUCKETS, 64);
  assert.deepEqual(
    ["", "a", "note-1", "0b336afc-0c9a-4c48-932c-9a4687393000", "local-笔记"].map(noteListBucket),
    [5, 44, 19, 56, 19],
  );
});

test("DCC-005: the first incremental read returns exactly the complete list, an unchanged one returns nothing", async () => {
  const complete = await read<Row[]>("");
  const first = await changes("");
  assert.equal(complete.length, 300);
  assert.equal(first.tags.length, NOTE_LIST_BUCKETS * 8);
  assert.deepEqual(byId(first.items), byId(complete));
  assert.deepEqual(await changes(first.tags), { tags: first.tags, items: [] });
  // 长度不对或乱写的标记只会多取，不会漏取。
  assert.equal((await changes("xxxx")).items.length, 300);
});

test("DCC-005: one edited, starred, moved or removed note resends only its own group", async () => {
  let { tags } = await changes("");
  const steps: Array<[string, () => void]> = [
    ["note-7", () => db.prepare("UPDATE notes SET contentText='改过的正文' WHERE id='note-7'").run()],
    ["note-8", () => db.prepare("INSERT INTO favorites(userId, noteId, createdAt) VALUES ('owner', 'note-8', '2026-01-01')").run()],
    ["note-9", () => db.prepare("UPDATE notes SET isPinned=1 WHERE id='note-9'").run()],
  ];
  for (const [id, change] of steps) {
    change();
    const next = await changes(tags);
    assert.deepEqual(next.items.map((row) => row.id).sort(), idsIn(noteListBucket(id)), id);
    tags = next.tags;
  }
  assert.equal((await changes("")).items.find((row) => row.id === "note-8")?.isFavorite, 1);
  // 别人的收藏不影响我的列表。
  db.prepare("INSERT INTO favorites(userId, noteId, createdAt) VALUES ('other', 'note-8', '2026-01-01')").run();
  assert.deepEqual((await changes(tags)).items, []);

  db.prepare("UPDATE notes SET isTrashed=1 WHERE id='note-7'").run();
  const removed = await changes(tags);
  assert.notEqual(removed.tags, tags);
  assert.deepEqual(removed.items.map((row) => row.id).sort(), idsIn(noteListBucket("note-7")).filter((id) => id !== "note-7"));
});

test("DCC-006: tags never reveal notes of another account and are ignored for restricted API tokens", async () => {
  const mine = await changes("");
  const theirs = await changes(mine.tags, "other");
  assert.deepEqual(theirs.items.map((row) => row.id), ["foreign"]);
  assert.equal(mine.items.some((row) => row.id === "foreign"), false);
  const { TOKEN_NOTEBOOK_SCOPE_HEADER } = await import("../src/services/apiTokenNotebookAccess");
  const scoped = await read<Row[]>("?listTags=", "owner", { [TOKEN_NOTEBOOK_SCOPE_HEADER]: "nb" });
  assert.equal(Array.isArray(scoped), true);
});
