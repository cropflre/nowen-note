// Reproducible source coverage; intentionally not a visual or translation-quality score.
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "frontend/package.json"));
const ts = require("typescript");
const languages = ["zh-CN", "zh-TW", "en", "ja", "ko"];
const baseline = process.argv.includes("--base");
const read = (file) => baseline
  ? execFileSync("git", ["show", "HEAD:" + file], { cwd: root, encoding: "utf8" })
  : readFileSync(path.join(root, file), "utf8");
const flatten = (value, key = "", result = new Map()) => {
  if (typeof value === "string") result.set(key, value);
  else if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [name, child] of Object.entries(value)) flatten(child, key ? key + "." + name : name, result);
  }
  return result;
};
const dictionaries = Object.fromEntries(languages.map((lang) => [lang, flatten(JSON.parse(read(`frontend/src/i18n/locales/${lang}.json`)))]));
const union = new Set(languages.flatMap((lang) => [...dictionaries[lang].keys()]));
const valid = (lang, key) => dictionaries[lang].has(key);
const percent = (part, total) => total === 0 ? null : Math.round(part / total * 10000) / 100;
const en = dictionaries.en;
const zh = dictionaries["zh-CN"];
const placeholders = (str) => [...(str ?? "").matchAll(/{{\s*([\w.-]+)\s*}}/g)].map((m) => m[1]).sort().join("|");
const byLanguage = Object.fromEntries(languages.map((lang) => {
  const translated = dictionaries[lang];
  const keys = [...union].filter((key) => valid(lang, key));
  const missing = [...union].filter((key) => !valid(lang, key));
  const blankKeys = keys.filter((key) => !translated.get(key)?.trim());
  const englishIdentical = lang === "en" ? [] : keys.filter((key) => valid("en", key) && translated.get(key) === en.get(key));
  const simplifiedIdentical = lang === "zh-CN" ? [] : keys.filter((key) => valid("zh-CN", key) && translated.get(key) === zh.get(key));
  const interpolationMismatches = keys.filter((key) => valid("en", key) && placeholders(translated.get(key)) !== placeholders(en.get(key)));
  return [lang, { present: keys.length, missing: missing.length, keyCoveragePct: percent(keys.length, union.size),
    englishIdentical: englishIdentical.length, simplifiedIdentical: simplifiedIdentical.length, blank: blankKeys.length, blankKeys,
    interpolationMismatches: interpolationMismatches.length, missingKeys: missing, interpolationMismatchKeys: interpolationMismatches }];
}));
const allKeysPresent = [...union].filter((key) => languages.every((lang) => valid(lang,key)));
const tracked = execFileSync("git", ["ls-files", "frontend/src/**/*.ts", "frontend/src/**/*.tsx"], { cwd: root, encoding: "utf8" }).trim().split("\n");
const skip = (file) => file.includes("/__tests__/") || file.includes("/i18n/") || /\.(test|spec)\./.test(file) || file.endsWith(".d.ts");
function walk(dir) {
  return readdirSync(dir, { withFileTypes:true }).flatMap((entry) => {
    const file=path.join(dir,entry.name);
    return entry.isDirectory() ? walk(file) : [path.relative(root,file)];
  });
}
const sourceFiles = [...new Set(baseline ? tracked : walk(path.join(root,"frontend/src")))].filter((file)=>/\.tsx?$/.test(file)&&!skip(file));
const references = new Set();
const hardcoded = [];
let tsx = 0, staticCalls = 0, dynamicCalls = 0;
for (const file of sourceFiles) {
  const source = read(file);
  const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,file.endsWith(".tsx")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  const hasI18n = /react-i18next|\bi18n\b|\bTFunction\b/.test(source);
  if(file.endsWith(".tsx"))tsx++;
  function visit(node) {
    if (hasI18n && ts.isCallExpression(node) && /^(?:t|tr|i18n\.t)$/.test(node.expression.getText(ast))) {
      const arg=node.arguments[0];
      if (arg && (ts.isStringLiteral(arg)||ts.isNoSubstitutionTemplateLiteral(arg))) {
        // Omit non-translation calls shadowed by an unrelated local t(), when not dotted or not a real key in any resource.
        if (arg.text.includes(".") || union.has(arg.text)) { references.add(arg.text); staticCalls++; }
      } else if (arg) dynamicCalls++;
    }
    if (file.endsWith(".tsx")) {
      let value="", kind="";
      if (ts.isJsxText(node)) { value=node.getText(ast).trim();kind="text"; }
      else if(ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer) && /^(title|aria-label|placeholder|alt|label)$/.test(node.name.getText(ast))) {value=node.initializer.text;kind="attribute";}
      else if(ts.isJsxExpression(node)&&node.expression&&ts.isStringLiteral(node.expression)){value=node.expression.text;kind="expression";}
      else if(ts.isJsxExpression(node)&&node.expression&&ts.isConditionalExpression(node.expression)) {
        for(const branch of [node.expression.whenTrue,node.expression.whenFalse]) {
          if(ts.isStringLiteral(branch)&&/[\u3400-\u9fff]/u.test(branch.text))
            hardcoded.push({file,line:ast.getLineAndCharacterOfPosition(branch.getStart(ast)).line+1,kind:"conditional",text:branch.text});
        }
      }
      if (/[\u3400-\u9fff]/u.test(value)) hardcoded.push({file,line:ast.getLineAndCharacterOfPosition(node.getStart(ast)).line+1,kind,text:value.replace(/\s+/g," ").trim()});
    }
    ts.forEachChild(node,visit);
  }
  visit(ast);
}
const refs=[...references].sort();
const referenceCoverage=Object.fromEntries(languages.map(lang=>{
  const missing=refs.filter(key=>!valid(lang,key));
  return [lang,{present:refs.length-missing.length,missing:missing.length,coveragePct:percent(refs.length-missing.length,refs.length),missingKeys:missing}];
}));
const affected=new Map();
for(const f of hardcoded) affected.set(f.file,(affected.get(f.file)??0)+1);
const cleanFiles=tsx-affected.size;
// Protect every scanned user-facing TSX component, not just the initial migration.
const guardedComponents = new Set(sourceFiles.filter(file => file.endsWith(".tsx")));
const guardedFindings = hardcoded.filter(item => guardedComponents.has(item.file)
  && !(item.file.endsWith("/SettingsModal.tsx") && /^粤ICP备\d+号-\d+A$/u.test(item.text)));
const allLiteralKeysPresent = refs.filter(key=>languages.every(lang=>valid(lang,key))).length;
const result={
  revision:execFileSync("git",["rev-parse","--short","HEAD"],{cwd:root,encoding:"utf8"}).trim(),
  source:baseline?"HEAD":"working tree (includes uncommitted edits)",
  resources:{unionKeys:union.size,allFivePresent:allKeysPresent.length,allFiveCoveragePct:percent(allKeysPresent.length,union.size),byLanguage},
  references:{uniqueLiteralKeys:refs.length,literalCallSites:staticCalls,dynamicCallSites:dynamicCalls,allFivePresent:refs.filter(key=>languages.every(lang=>valid(lang,key))).length,perLanguage:referenceCoverage},
  directChineseJsx:{tsxFiles:tsx,candidates:hardcoded.length,affectedFiles:affected.size,filesWithoutDetectedCandidates:cleanFiles,filesWithoutDetectedCandidatesPct:percent(cleanFiles,tsx),topFiles:[...affected].sort((a,b)=>b[1]-a[1]).map(([file,count])=>({file,count})),findings:hardcoded},
  guard:{guardedFiles:guardedComponents.size,guardedFindings,allKeysPresent:allKeysPresent.length===union.size,allLiteralKeysPresent:allLiteralKeysPresent===refs.length},
  limitations:["Resource key presence includes intentional blank labels/suffixes; blank values are counted separately and should be reviewed. Presence does not prove semantics or visual localization.","Identical values are diagnostic only: brands, acronyms, numbers and symbols may be intentionally unchanged.","Direct JSX Han detection includes false positives and misses strings in data tables, functions, templates and backend responses; it is not a whole-product UI coverage score.","Literal key scan does not resolve dynamic keys or all wrapper functions. Real device and conditional/error-state testing remains necessary."]
};
if(process.argv.includes("--summary")) {
  delete result.directChineseJsx.findings;
  result.directChineseJsx.topFiles=result.directChineseJsx.topFiles.slice(0,25);
  for(const lang of languages){delete result.resources.byLanguage[lang].missingKeys;delete result.resources.byLanguage[lang].blankKeys;delete result.resources.byLanguage[lang].interpolationMismatchKeys; delete result.references.perLanguage[lang].missingKeys;}
}
console.log(JSON.stringify(result,null,2));
if(process.argv.includes("--guard")&&!baseline&&(!result.guard.allKeysPresent||!result.guard.allLiteralKeysPresent
  ||guardedFindings.length||languages.some(lang=>byLanguage[lang].interpolationMismatches>0))) process.exitCode=1;
