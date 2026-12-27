import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("language pack validation accepts CRLF and rejects changed content", async (t) => {
  // Simulate a Windows checkout without changing the developer's working tree.
  const read = fs.readFileSync;
  let stale = false;
  const seen = new Set();
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    const content = read(file, ...args);
    if (typeof file !== "string" || path.basename(file) !== "pack.ts" || typeof content !== "string") return content;
    const locale = path.basename(path.dirname(file));
    seen.add(locale);
    const windows = content.replace(/\r?\n/g, "\r\n");
    return stale && locale === "ja" ? windows + "// stale\r\n" : windows;
  });
  await import("../i18n-modules.mjs?crlf");
  assert.deepEqual([...seen].sort(), ["en", "ja", "ko", "zh-CN", "zh-TW"]);
  stale = true;
  await assert.rejects(import("../i18n-modules.mjs?stale"), /ja pack is stale/);
});
