import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const dir = fileURLToPath(new URL("../frontend/src/i18n/locales/", import.meta.url));
const languages = readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
const [language, section] = process.argv.slice(2);
const read = (code) => JSON.parse(readFileSync(join(dir, code + ".json"), "utf8"));
const source = read("en");

if (!languages.includes(language) || (section && !Object.hasOwn(source, section))) {
  console.error(`用法：npm run i18n:missing -- <${languages.join("|")}> [模块名，如 tasks]`);
  process.exit(1);
}

// 只输出未翻译的英文原文，保留键的层级，不覆盖社区译文。
function missing(reference, translated) {
  const result = {};
  for (const [key, value] of Object.entries(reference)) {
    const target = translated?.[key];
    if (typeof value === "string") {
      if (typeof target !== "string" && value) result[key] = value;
    } else {
      const children = missing(value, target);
      if (Object.keys(children).length) result[key] = children;
    }
  }
  return result;
}

console.log(JSON.stringify(missing(section ? { [section]: source[section] } : source, read(language)), null, 2));
