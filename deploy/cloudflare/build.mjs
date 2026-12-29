// 构建前端静态资源并把后端打包为单个 Worker 模块。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const run = (cwd, cmd, args, env = process.env) => execFileSync(cmd, args, { cwd, env, stdio: "inherit", shell: process.platform === "win32" });

if (!existsSync(join(root, "backend/node_modules/esbuild"))) run(join(root, "backend"), "npm", ["install", "--ignore-scripts"]);
if (!process.env.NOWEN_SKIP_FRONTEND) {
  if (!existsSync(join(root, "frontend/node_modules"))) run(join(root, "frontend"), "npm", ["install", "--ignore-scripts"]);
  // Workers Builds can default to a 2 GiB Node heap. Use the same budget as
  // frontend-loading-performance-ci, preserving explicit builder overrides.
  const options = process.env.NODE_OPTIONS || "";
  const heapConfigured = /(?:^|\s)--max[-_]old[-_]space[-_]size(?:[-_]percentage)?(?:=|\s)/.test(options);
  run(join(root, "frontend"), "npm", ["run", "build"], {
    ...process.env,
    NODE_OPTIONS: heapConfigured ? options : (options + " --max-old-space-size=3900").trim(),
    VITE_NOWEN_CLOUDFLARE: "1",
  });
}

const stubs = join(root, "backend/src/cloudflare/stubs");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
run(join(root, "backend"), "node_modules/.bin/esbuild", [
  "src/cloudflare/worker.ts", "--bundle", "--format=esm", "--platform=node",
  "--main-fields=module,main", "--conditions=workerd,worker",
  "--external:cloudflare:workers", "--external:@aws-sdk/*",
  `--define:__NOWEN_WORKER_VERSION__=${JSON.stringify(version)}`,
  '--banner:js=import { createRequire as __cr } from "node:module"; const require = __cr("file:///worker.mjs"); const __dirname = "/bundle"; const __filename = "/bundle/worker.mjs";',
  `--alias:better-sqlite3=${stubs}/better-sqlite3.mjs`,
  `--alias:sqlite-vec=${stubs}/sqlite-vec.mjs`,
  `--outfile=${join(root, "deploy/cloudflare/dist/worker.mjs")}`, "--log-level=warning",
]);
