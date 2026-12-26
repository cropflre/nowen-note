// Use the same Markdown parser and marker projection as the host. No runtime CDN.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { build } = require("esbuild");
const license = readFileSync("../../frontend/node_modules/marked/LICENSE.md", "utf8");
const options = {
  bundle: true, target: "es2022", nodePaths: ["../../frontend/node_modules"],
  tsconfig: "../../frontend/tsconfig.json", banner: { js: "/*!\n" + license + "\n*/" },
};
await build({ ...options, entryPoints: ["src/index.js"], format: "esm", outfile: "frontend/index.js" });
const cli = "../../packages/nowen-plugin-cli/bin/nowen-plugin.mjs";
for (const command of ["validate", "doctor", "pack"]) execFileSync(process.execPath, [cli, command], { stdio: "inherit" });

const demo = await build({ ...options, entryPoints: ["src/demo.js"], format: "iife", write: false });
const css = readFileSync("frontend/style.css", "utf8");
mkdirSync("dist", { recursive: true });
writeFileSync("dist/wechat-publisher.html", `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>弄文笔记 · 公众号排版助手</title>
<style>body{margin:0;background:#f4f5f7}${css}</style><body><main></main>
<script>${demo.outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script></body></html>`);
