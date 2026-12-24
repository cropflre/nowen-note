// Production guard: prevent accidental reintroduction of eager aggregate resources.
import { readFileSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const root=fileURLToPath(new URL("../frontend/dist/",import.meta.url));
const dist=resolve(process.argv[2]||root);
const manifest=JSON.parse(readFileSync(join(dist,".vite/manifest.json"),"utf8"));
const entryKey="index.html";
assert(manifest[entryKey],"Application entry missing");
const staticKeys=new Set();
function visit(key){if(staticKeys.has(key))return;staticKeys.add(key);for(const dependency of manifest[key]?.imports||[])visit(dependency);}
visit(entryKey);
const locales=["zh-CN","zh-TW","en","ja","ko"];
const parts=["pack.ts","finance.json","novel.json","settings-details.json","mcp.json"];
for(const locale of locales)for(const part of parts){
  const key=`src/i18n/locales/${locale}/${part}`;
  assert(manifest[key]?.isDynamicEntry,`Missing lazy translation resource ${key}`);
  assert(!staticKeys.has(key),`Translation resource is eagerly loaded by application entry: ${key}`);
}
const entryBytes=statSync(join(dist,manifest[entryKey].file)).size;
assert(entryBytes<1_000_000,`Entry JS exceeds translation regression budget (1 MB): ${entryBytes} bytes`);
console.log(`i18n production bundle guard: ${locales.length*parts.length} lazy resources; entry JS ${entryBytes} bytes; no eager locale chunks.`);
