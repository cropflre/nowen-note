/**
 * 网文工坊共享引擎的生成与镜像。
 *
 *   node scripts/sync-novel-engine.mjs          重新生成
 *   node scripts/sync-novel-engine.mjs --check  只检查是否漂移（测试与 CI 使用）
 *
 * 唯一源码在 backend/src/novel-studio/engine：
 *   1. rules/default-rules.json → rules/default-rules.generated.ts
 *      （后端是 CommonJS、nowen-mcp 是 Node16 ESM、前端是打包器，直接 import JSON 三边写法不兼容）
 *   2. 整个引擎 → packages/nowen-mcp/src/novel-engine
 *      （nowen-mcp 要能单独构建和发布，不能引用包外文件）
 */
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE = path.join(ROOT, "backend/src/novel-studio/engine");
const MIRROR = path.join(ROOT, "packages/nowen-mcp/src/novel-engine");
const RULES_JSON = path.join(ENGINE, "rules/default-rules.json");
const RULES_TS = path.join(ENGINE, "rules/default-rules.generated.ts");
const MIRROR_BANNER = "// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。\n";

const check = process.argv.includes("--check");
const normalize = (text) => text.replace(/\r\n/g, "\n");

function validateRules(rules) {
  const ids = new Set();
  for (const group of rules.groups) {
    if (ids.has(group.id)) throw new Error(`规则组重复：${group.id}`);
    ids.add(group.id);
    for (const pattern of group.patterns) {
      // 前端仍需支持 Safari 13 内核，后行断言与命名组会让整个脚本加载失败
      if (/\(\?<|\\[pPk]/.test(pattern)) throw new Error(`规则 ${group.id} 使用了旧内核不支持的正则语法：${pattern}`);
      for (const [, name] of pattern.matchAll(/\{\{(\w+)\}\}/g)) {
        if (!rules.lexicon[name]) throw new Error(`规则 ${group.id} 引用了未定义的词组：${name}`);
      }
    }
  }
}

async function listSources(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await listSources(path.join(directory, entry.name), relative));
    else if (entry.name.endsWith(".ts")) files.push(relative);
  }
  return files.sort();
}

async function readOptional(file) {
  try {
    return normalize(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

const drift = [];
async function emit(file, content) {
  if (await readOptional(file) === content) return;
  drift.push(path.relative(ROOT, file));
  if (check) return;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

const rules = JSON.parse(await readFile(RULES_JSON, "utf8"));
validateRules(rules);
await emit(RULES_TS, `// 由 scripts/sync-novel-engine.mjs 从 default-rules.json 生成，请勿手改。
import type { NovelRuleSet } from "../types.js";

export const DEFAULT_RULES: NovelRuleSet = ${JSON.stringify(rules, null, 2)};
`);

const sources = await listSources(ENGINE);
for (const relative of sources) {
  const content = normalize(await readFile(path.join(ENGINE, relative), "utf8"));
  await emit(path.join(MIRROR, relative), MIRROR_BANNER + content);
}
const stale = (await listSources(MIRROR).catch(() => [])).filter((relative) => !sources.includes(relative));
for (const relative of stale) {
  drift.push(path.relative(ROOT, path.join(MIRROR, relative)));
  if (!check) await rm(path.join(MIRROR, relative));
}

if (check && drift.length > 0) {
  console.error(`网文引擎生成物已过期，请运行 node scripts/sync-novel-engine.mjs：\n${drift.map((file) => `  - ${file}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(check ? "网文引擎生成物与源码一致" : `网文引擎已同步，更新 ${drift.length} 个文件`);
}
