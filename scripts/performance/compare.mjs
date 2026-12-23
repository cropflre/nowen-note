/**
 * 对比两组基线结果，输出 Markdown 表格。每边可以给多次运行的结果，取中位数，并用各次之间的波动判断变化是否可信。
 *
 *   node scripts/performance/compare.mjs --base a1.json,a2.json --now b1.json,b2.json [--budget 10]
 *
 * 只比较两边都有的指标。P95（没有 P95 的取数值本身）变差超过 --budget% 且超出波动的列为“变慢”，此时退出码为 1。
 * 任何一份结果里有失败的请求，直接报错。
 */
import fs from "node:fs";
import { options } from "./lib.mjs";

const args = options({ base: "", now: "", budget: "10" });
const read = (list) => list.split(",").filter(Boolean).map((file) => JSON.parse(fs.readFileSync(file, "utf8")));
const base = read(args.base), now = read(args.now), budget = Number(args.budget);
if (!base.length || !now.length) throw new Error("需要 --base 和 --now");
// 有请求失败的结果不能拿来比较：失败得快，看起来反而更快。
const failedRuns = [...base, ...now].filter((run) => run.failed > 0);
if (failedRuns.length) throw new Error(`有 ${failedRuns.length} 份结果包含失败的请求，不能比较`);

/** 数值越大越好的指标。 */
const higherIsBetter = /requestsPerSecond$/;
/** 环境、样本数和库的规模不是性能指标。 */
const ignored = /^(environment|library|kind|lowPower|network|cpuSlowdown)|(\.|^)(n|seconds|failed|errors|items|rows|complete|typed|concurrency|scrollHeight|mountedRows)$/;
const flatten = (value, prefix = "", into = {}) => {
  for (const [key, item] of Object.entries(value ?? {})) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (ignored.test(name)) continue;
    if (typeof item === "number") into[name] = item;
    else if (item && typeof item === "object" && !Array.isArray(item)) flatten(item, name, into);
  }
  return into;
};
const median = (values) => { const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1; return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };
const collect = (runs) => {
  const seen = {};
  for (const run of runs) for (const [name, value] of Object.entries(flatten(run))) (seen[name] ??= []).push(value);
  return seen;
};

const before = collect(base), after = collect(now), slower = [];
const label = (runs) => [...new Set(runs.map((run) => run.environment.commit?.slice(0, 9)))].join("、");
console.log(`原来 ${label(base)}（${base.length} 次），现在 ${label(now)}（${now.length} 次）\n\n| 指标 | 原来 | 现在 | 变化 | 判断 |\n| --- | ---: | ---: | ---: | --- |`);
for (const name of Object.keys(before)) {
  if (!after[name] || /\.(max|p99)$/.test(name)) continue;
  const from = median(before[name]), to = median(after[name]);
  if (!from && !to) continue;
  const change = from ? (to - from) / from * 100 : Infinity;
  // 同一份代码各次运行之间的差距；变化没有超过它就不能下结论。
  const noise = Math.max(...[before[name], after[name]].map((values) => Math.max(...values) - Math.min(...values)));
  const real = Math.abs(to - from) > noise, worse = higherIsBetter.test(name) ? change < 0 : change > 0;
  const verdict = !real || Math.abs(change) < 3 ? "持平" : !worse ? "变快" : Math.abs(change) > budget ? "变慢" : "略慢";
  if (verdict === "变慢" && !name.endsWith(".p50")) slower.push(name);
  console.log(`| ${name} | ${from} | ${to} | ${Number.isFinite(change) ? `${change > 0 ? "+" : ""}${change.toFixed(1)}%` : "新增"} | ${verdict} |`);
}
if (slower.length) { console.error(`\n变慢超过 ${budget}%：${slower.join("、")}`); process.exitCode = 1; }
