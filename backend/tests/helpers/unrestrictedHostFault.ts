/** Child process: a stray plugin error must be survived, the same error from Nowen's own code must not. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { v4Manifest, writePlugin } from "./unrestrictedPluginFixture";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-v4-fault-"));
process.on("exit", () => fs.rmSync(directory, { recursive: true, force: true }));
Object.assign(process.env, { NODE_ENV: "test", NOWEN_PLUGIN_OPEN_MODE: "1", ELECTRON_USER_DATA: directory, DB_PATH: path.join(directory, "test.db") });

void (async () => {
  const { getPluginService } = await import("../../src/plugins/pluginService");
  writePlugin(path.join(directory, "plugin"), {
    "manifest.json": JSON.stringify(v4Manifest("dev.fault")),
    "server/index.mjs": "export function register() { setTimeout(() => { throw new Error('stray plugin error'); }, 1); }",
  });
  await getPluginService().loadDevelopmentDirectory(path.join(directory, "plugin"), "admin");
  setTimeout(() => console.log("survived the plugin"), 50);
  setTimeout(() => { throw new Error("fault in Nowen"); }, 100);
  setTimeout(() => console.log("survived Nowen"), 400);
})();
