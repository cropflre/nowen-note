import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const here = fileURLToPath(new URL(".", import.meta.url));

test("真实 schema、迁移与搜索投影经 DoDatabase 在 workerd 运行并可重启读回", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nowen-appdb-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = join(dir, "worker.mjs");
  execFileSync(join(here, "build-fixture.sh"), ["migrate-fixture.ts", bundle]);
  const contents = await readFile(bundle, "utf8");
  const create = () => new Miniflare({
    modules: [{ type: "ESModule", path: "worker.mjs", contents }],
    compatibilityDate: "2026-07-30", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { M: { className: "MigrateFixture", useSQLite: true } },
    durableObjectsPersist: join(dir, "p"),
  });
  let mf = create();
  try {
    let ns = await mf.getDurableObjectNamespace("M");
    let s = ns.get(ns.idFromName("a"));
    const v = JSON.parse(await s.migrate());
    assert.equal(v.version, v.target);
    await s.seed();

    assert.equal(await s.addNote("n1", "合成 Ｎｏｗｅｎ 笔记", "测试正文"), "ok");
    assert.deepEqual(JSON.parse(await s.counts()), { notes: 1, changes: 1, pending: 0 });
    assert.deepEqual(JSON.parse(await s.search("nowen")), ["n1"]); // 全角标题可被半角关键词命中

    // 事务内失败：笔记、同步变更、搜索投影全部回滚。
    assert.equal(await s.addNote("n2", "回滚", "x", true), "boom");
    assert.deepEqual(JSON.parse(await s.counts()), { notes: 1, changes: 1, pending: 0 });
    assert.deepEqual(JSON.parse(await s.search("回滚")), []);

    await s.updateTitle("n1", "改名后 Ｒｅｎａｍｅ");
    assert.deepEqual(JSON.parse(await s.search("rename")), ["n1"]);
    assert.deepEqual(JSON.parse(await s.search("nowen")), []);

    await mf.dispose();
    mf = create();
    ns = await mf.getDurableObjectNamespace("M");
    s = ns.get(ns.idFromName("a"));
    assert.equal(JSON.parse(await s.migrate()).version, v.target);
    assert.deepEqual(JSON.parse(await s.search("rename")), ["n1"]);

    await s.deleteNote("n1");
    assert.deepEqual(JSON.parse(await s.search("rename")), []);
    assert.equal(JSON.parse(await s.counts()).pending, 0);
  } finally { await mf.dispose(); }
});
