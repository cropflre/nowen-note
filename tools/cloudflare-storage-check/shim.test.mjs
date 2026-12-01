import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const here = fileURLToPath(new URL(".", import.meta.url));
const esbuild = join(here, "../../backend/node_modules/.bin/esbuild");

test("DoDatabase 垫片在 workerd 中的 better-sqlite3 语义", async t => {
  const dir = await mkdtemp(join(tmpdir(), "nowen-shim-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = join(dir, "worker.mjs");
  execFileSync(esbuild, [join(here, "shim-fixture.ts"), "--bundle", "--format=esm", "--external:cloudflare:workers", `--outfile=${bundle}`]);
  const mf = new Miniflare({
    modules: [{ type: "ESModule", path: "worker.mjs", contents: await readFile(bundle, "utf8") }], compatibilityDate: "2026-07-30",
    durableObjects: { S: { className: "ShimFixture", useSQLite: true } },
    durableObjectsPersist: join(dir, "p"),
  });
  try {
    const ns = await mf.getDurableObjectNamespace("S");
    const out = JSON.parse(await ns.get(ns.idFromName("x")).run(""));
    console.log(JSON.stringify(out));
    assert.deepEqual(out.run, { changes: 1, rowid: 1 });
    assert.deepEqual(out.afterWrite, { changes: 1, rowid: 1, indexed: { n: 2 } });
    assert.deepEqual(out.get, { v: "a" });
    assert.equal(out.getMissing, null);
    assert.deepEqual(out.iterate, [{ v: "a" }]);
    assert.deepEqual(out.bool, { b: 1 });
    assert.equal(out.txnInside, true);
    assert.equal(out.txnAfter, false);
    assert.equal(out.rollbackError, true);
    assert.deepEqual(out.afterRollback, { n: 2 });
    assert.deepEqual(out.nested, ["a", "b", "d"]);
    assert.equal(out.BEGIN, "rejected");
    assert.equal(out.fn, "rejected");
  } finally { await mf.dispose(); }
});
