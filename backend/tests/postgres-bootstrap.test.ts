import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Pool } from "pg";
import { hasPg, initPgSchema } from "./helpers/pg-test-db";

test("PostgreSQL bootstrap preserves notes and encryption guards on replay, including after v2", { skip: !hasPg }, async () => {
  const schema = "bootstrap_" + randomUUID().replaceAll("-", "");
  const pool = new Pool({ connectionString: process.env.TEST_PG_DATABASE_URL, options: `-c search_path=${schema}`, max: 1 });
  try {
    await pool.query(`CREATE SCHEMA "${schema}"`);
    await initPgSchema(pool);
    await pool.query(`
      INSERT INTO users (id, username, "passwordHash") VALUES ('owner', 'fixture', 'unused');
      INSERT INTO notebooks (id, "userId", name) VALUES ('book', 'owner', 'fixture');
      INSERT INTO notes (id, "userId", "notebookId", content, "contentFormat") VALUES ('n', 'owner', 'book', 'before', 'markdown');
    `);
    await initPgSchema(pool);
    await pool.query(readFileSync(new URL("../src/db/postgres/migrations/0123-encrypted-content-v2-storage.sql", import.meta.url), "utf8"));
    const guards = () => pool.query(`
      SELECT proname, prosrc FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
      AND proname LIKE 'nowen%encrypted%' ORDER BY proname
    `).then(result => result.rows);
    const before = await guards();
    assert.ok(before.length > 0);
    await initPgSchema(pool);
    assert.deepEqual(await guards(), before);
    await assert.rejects(pool.query(`UPDATE notes SET content = 'nowen-encrypted' WHERE id = 'n'`), /ENCRYPTED_BLOCK_WRITE_FORBIDDEN/);
    await assert.rejects(pool.query(`UPDATE notes SET "contentFormat" = 'encrypted-note-v2' WHERE id = 'n'`), /INVALID_ENCRYPTED_NOTE/);
    assert.deepEqual((await pool.query("SELECT content FROM notes WHERE id = 'n'")).rows, [{ content: "before" }]);
    await pool.query("ALTER TABLE notes DISABLE TRIGGER encrypted_notes_write");
    await assert.rejects(initPgSchema(pool), /Incomplete encrypted note guards/);
    await pool.query("ALTER TABLE notes ENABLE TRIGGER encrypted_notes_write");
    await pool.query("DROP TABLE encrypted_note_conversion_permits");
    await assert.rejects(initPgSchema(pool), /Incomplete encrypted note guards/);
    assert.deepEqual(await guards(), before);
  } finally {
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).finally(() => pool.end());
  }
});
