import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const backend = fileURLToPath(new URL("../../backend/", import.meta.url));

function exportSchema(directory) {
  const target = join(directory, "schema.json");
  execFileSync(
    process.env.NOWEN_STORAGE_CHECK_NODE || process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", `
      import { writeFileSync } from "node:fs";
      import schema from "./src/db/schema.ts";
      import search from "./src/lib/searchQuery.ts";
      try {
        const db = schema.getDb();
        const shadowTables = new Set(db.pragma("table_list").filter(row => row.type === "shadow").map(row => row.name));
        const objects = db.prepare(
          "SELECT name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid"
        ).all().filter(row => !row.name.startsWith("sqlite_") && !shadowTables.has(row.tbl_name));
        const title = "合成 Ｎｏｗｅｎ 笔记";
        const body = "测试正文";
        const projection = { title, body, searchableTitle: search.normalizeSearchText(title), searchableBody: search.normalizeSearchText(body) };
        writeFileSync(process.env.NOWEN_STORAGE_CHECK_SCHEMA, JSON.stringify({
          version: schema.getDbSchemaVersion(), objects, projection,
        }));
      } finally {
        schema.closeDb();
      }
    `],
    {
      cwd: backend,
      env: {
        ...process.env,
        DB_PATH: join(directory, "native.sqlite"),
        ELECTRON_USER_DATA: directory,
        NOWEN_INSTANCE_ID: "cloudflare-storage-check",
        NOWEN_STORAGE_CHECK_SCHEMA: target,
      },
      timeout: 30_000,
    },
  );
  return readFile(target, "utf8").then(JSON.parse);
}

test("真实应用 schema 在 workerd 上的持久化和笔记写入边界", async t => {
  const directory = await mkdtemp(join(tmpdir(), "nowen-cloudflare-check-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const schema = await exportSchema(directory);
  assert.ok(schema.objects.length > 0);
  t.diagnostic(`Nowen SQLite schema v${schema.version}，${schema.objects.length} 个对象`);

  const createRuntime = () => new Miniflare({
    modules: true,
    scriptPath: fileURLToPath(new URL("./storage-fixture.mjs", import.meta.url)),
    compatibilityDate: "2026-07-30", // 与锁定的本地 workerd 版本对齐。
    durableObjects: { STORAGE: { className: "StorageFixture", useSQLite: true } },
    durableObjectsPersist: join(directory, "workerd"),
  });
  let runtime = createRuntime();
  try {
    let namespace = await runtime.getDurableObjectNamespace("STORAGE");
    let store = namespace.get(namespace.idFromName("fixture"));

    const created = await store.initialize(JSON.stringify(schema.objects));
    assert.equal(created, schema.objects.length);
    assert.deepEqual(JSON.parse(await store.seed()), { users: 1, notebooks: 1, notes: 0, changes: 0 });
    const before = await store.counts();
    // 记录已知迁移缺口。修复后改为断言真实笔记和 Change Feed 一起提交。
    assert.match(await store.noteWriteError(), /no such function: nowen_search_normalize/);
    assert.equal(await store.counts(), before);
    assert.equal(await store.readNotebook(), "合成测试目录");

    // 仅在测试库替换三条搜索触发器，检查由应用写入搜索投影的事务是否可行。
    await store.useApplicationSearchProjection();
    await store.insertWithSearchProjection(JSON.stringify(schema.projection));
    const committed = await store.counts();
    assert.deepEqual(JSON.parse(committed), { users: 1, notebooks: 1, notes: 1, changes: 1 });
    assert.equal(await store.findProjectedNote("nowen"), schema.projection.title);

    await runtime.dispose();
    runtime = createRuntime();
    namespace = await runtime.getDurableObjectNamespace("STORAGE");
    store = namespace.get(namespace.idFromName("fixture"));
    assert.equal(await store.counts(), committed);
    assert.equal(await store.findProjectedNote("nowen"), schema.projection.title);
    assert.equal(await store.readNotebook(), "合成测试目录");
    const unrelated = namespace.get(namespace.idFromName("isolated-fixture"));
    assert.equal(await unrelated.hasNotebooksTable(), false);
  } finally {
    await runtime.dispose();
  }
});
