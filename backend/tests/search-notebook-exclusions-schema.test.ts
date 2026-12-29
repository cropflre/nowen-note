import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationsSource = fs.readFileSync(path.join(testDir, "../src/db/migrations.ts"), "utf8");
const sqliteMigration = fs.readFileSync(
  path.join(testDir, "../src/db/searchNotebookExclusionsMigration.ts"),
  "utf8",
);

test("search notebook exclusions are registered as a per-user sqlite migration", () => {
  assert.match(migrationsSource, /searchNotebookExclusionsMigration/);
  assert.match(sqliteMigration, /version:\s*101/);
  assert.match(sqliteMigration, /PRIMARY KEY \(userId, notebookId\)/);
  assert.match(sqliteMigration, /includeDescendants INTEGER NOT NULL DEFAULT 1/);
  assert.match(sqliteMigration, /FOREIGN KEY \(notebookId\) REFERENCES notebooks\(id\) ON DELETE CASCADE/);
});
