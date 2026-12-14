import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { defineFrontendPlugin, defineServerPlugin } from "../dist/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("define helpers return the plugin unchanged", () => {
  const server = { register() {} };
  const frontend = { onload() {} };
  assert.equal(defineServerPlugin(server), server);
  assert.equal(defineFrontendPlugin(frontend), frontend);
});

test("a V4 plugin typed against the published declarations compiles", () => {
  const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  const result = spawnSync(process.execPath, [tsc, "--noEmit", "--strict", "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext", "--lib", "ES2022,DOM", "tests/fixtures/unrestricted-plugin.ts"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
