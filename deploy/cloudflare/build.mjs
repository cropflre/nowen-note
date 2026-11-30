// 构建前端静态资源并把后端打包为单个 Worker 模块。
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const run = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });

if (!existsSync(join(root, "backend/node_modules/esbuild"))) run(join(root, "backend"), "npm", ["install", "--ignore-scripts"]);
if (!process.env.NOWEN_SKIP_FRONTEND) {
  if (!existsSync(join(root, "frontend/node_modules"))) run(join(root, "frontend"), "npm", ["install", "--ignore-scripts"]);
  run(join(root, "frontend"), "npm", ["run", "build"]);
}

const stubs = join(root, "backend/src/cloudflare/stubs");
run(join(root, "backend"), "node_modules/.bin/esbuild", [
  "src/cloudflare/worker.ts", "--bundle", "--format=esm", "--platform=node",
  "--main-fields=module,main", "--conditions=workerd,worker",
  "--external:cloudflare:workers", "--external:@aws-sdk/*",
  '--banner:js=import { createRequire as __cr } from "node:module"; const require = __cr("file:///worker.mjs"); const __dirname = "/bundle"; const __filename = "/bundle/worker.mjs";',
  `--alias:better-sqlite3=${stubs}/better-sqlite3.mjs`,
  `--alias:sqlite-vec=${stubs}/sqlite-vec.mjs`,
  `--outfile=${join(root, "deploy/cloudflare/dist/worker.mjs")}`, "--log-level=warning",
]);
