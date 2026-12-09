/**
 * The SDK's API V4 server types (packages/nowen-plugin-sdk) describe what unrestrictedHost passes to register(ctx).
 * This compiles tests/fixtures/plugin-sdk-compat.ts, so a change on either side that breaks plugins fails here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";

test("the SDK's UnrestrictedServerContext matches what the host passes to plugins", () => {
  const backend = path.resolve(__dirname, "..");
  const result = spawnSync(process.execPath, [
    require.resolve("typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck", "--esModuleInterop", "--resolveJsonModule",
    "--target", "ES2022", "--module", "commonjs", "--moduleResolution", "node", "--lib", "ES2022,DOM",
    path.join("tests", "fixtures", "plugin-sdk-compat.ts"),
  ], { cwd: backend, encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});
