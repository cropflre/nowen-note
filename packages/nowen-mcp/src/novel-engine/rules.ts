// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import { DEFAULT_RULES } from "./rules/default-rules.generated.js";
import { escapeRegExp } from "./text-utils.js";
import type {
  EffectiveThresholds,
  NovelRuleGroup,
  NovelRuleOverrides,
  NovelRuleSet,
  NovelThresholdOverrides,
} from "./types.js";

export { DEFAULT_RULES };

/** 分句内任意字：不跨标点，也不跨换行（遮罩字符就是换行） */
const CLAUSE_CHAR = "[^，。！？；：,!?;:\\n]";
/** 整句内任意字：可以跨逗号 */
const SENTENCE_CHAR = "[^。！？!?\\n]";

/**
 * 展开规则里的占位写法，让 JSON 保持可读：
 * - {{~6}} 分句内最多 6 个字，尽量少取；{{~1,20}} 为 1–20 个字
 * - {{+8}} 分句内最多 8 个字，尽量多取，用在末尾把命中片段补完整
 * - {{^2,24}} 整句内 2–24 个字，可以跨逗号
 * - {{emotion}} 引用 lexicon 里的词组
 */
export function expandRulePattern(pattern: string, lexicon: Record<string, string[]>): string {
  return pattern.replace(/\{\{([~^+])?([\w,]+)\}\}/g, (_whole, mode: string | undefined, body: string) => {
    if (mode) {
      const range = body.indexOf(",") >= 0 ? `{${body}}` : `{0,${body}}`;
      return `${mode === "^" ? SENTENCE_CHAR : CLAUSE_CHAR}${range}${mode === "+" ? "" : "?"}`;
    }
    const words = lexicon[body];
    if (!words) throw new Error(`未定义的词组：${body}`);
    return wordAlternation(words);
  });
}

/** 长词优先，避免“无力感”只命中“无力” */
export function wordAlternation(words: readonly string[]): string {
  const sorted = words.slice().sort((left, right) => right.length - left.length);
  return `(?:${sorted.map(escapeRegExp).join("|")})`;
}

export interface CompiledRuleGroup {
  group: NovelRuleGroup;
  regex: RegExp;
  quickFix: { label: string; find: RegExp; replace: string } | null;
  /** 用户自定义的词优先级最高，不会被更长的内置命中盖住 */
  custom: boolean;
}

export interface CompiledRules {
  ruleSet: NovelRuleSet;
  strictMode: boolean;
  thresholds: EffectiveThresholds;
  groups: CompiledRuleGroup[];
  functionWords: Array<{ word: string; regex: RegExp; deletable: boolean }>;
  bookishWords: RegExp | null;
  ignoredWords: string[];
}

const MAX_WORDS = 500;
const MAX_WORD_LENGTH = 40;

const THRESHOLD_LIMITS: Record<keyof NovelThresholdOverrides, [number, number]> = {
  functionWordDensity: [0.5, 100],
  strictFunctionWordDensity: [0.5, 100],
  sentenceCv: [0, 2],
  strictSentenceCv: [0, 2],
  wallTextChars: [40, 2000],
  maxTurnChars: [10, 2000],
};

/** 去空白、去重、限量；空串会匹配任意位置，必须剔除。 */
export function normalizeWordList(input: unknown, maxWords = MAX_WORDS): string[] {
  if (!Array.isArray(input)) return [];
  const seen: Record<string, true> = Object.create(null) as Record<string, true>;
  const words: string[] = [];
  for (const value of input) {
    if (typeof value !== "string") continue;
    const word = value.replace(/\s+/g, " ").trim().slice(0, MAX_WORD_LENGTH);
    if (!word || seen[word]) continue;
    seen[word] = true;
    words.push(word);
    if (words.length >= maxWords) break;
  }
  return words;
}

/** 把任意输入收敛成合法的规则覆写；越界的阈值会被拉回允许范围。 */
export function normalizeRuleOverrides(input: unknown): NovelRuleOverrides {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const source = input as Record<string, unknown>;
  const result: NovelRuleOverrides = {};
  if (typeof source.strictMode === "boolean") result.strictMode = source.strictMode;
  if (source.thresholds && typeof source.thresholds === "object") {
    const raw = source.thresholds as Record<string, unknown>;
    const thresholds: NovelThresholdOverrides = {};
    for (const key of Object.keys(THRESHOLD_LIMITS) as Array<keyof NovelThresholdOverrides>) {
      const value = raw[key];
      if (typeof value !== "number" || !isFinite(value)) continue;
      const [min, max] = THRESHOLD_LIMITS[key];
      thresholds[key] = Math.min(max, Math.max(min, value));
    }
    if (Object.keys(thresholds).length > 0) result.thresholds = thresholds;
  }
  for (const key of ["fillerWords", "bannedWords", "ignoredWords"] as const) {
    const words = normalizeWordList(source[key]);
    if (words.length > 0) result[key] = words;
  }
  return result;
}

function customGroup(id: "custom-banned" | "custom-filler", words: string[]): CompiledRuleGroup {
  const banned = id === "custom-banned";
  const group: NovelRuleGroup = {
    id,
    label: banned ? "自定义禁用词" : "自定义水词",
    category: "filler",
    severity: banned ? "HIGH" : "MEDIUM",
    scope: "all",
    advice: banned ? "本作品禁用词。换掉它。" : "你标记过的水词。删掉看看是否更顺。",
    patterns: [],
  };
  return {
    group,
    regex: new RegExp(wordAlternation(words), "gm"),
    quickFix: banned ? null : { label: "删除水词", find: /^[^\n]+$/, replace: "" },
    custom: true,
  };
}

function compile(ruleSet: NovelRuleSet, overrides: NovelRuleOverrides, strictMode: boolean): CompiledRules {
  const base = ruleSet.thresholds;
  const custom = overrides.thresholds || {};
  const ignoredWords = overrides.ignoredWords || [];
  const groups: CompiledRuleGroup[] = [];
  if (overrides.bannedWords && overrides.bannedWords.length) groups.push(customGroup("custom-banned", overrides.bannedWords));
  if (overrides.fillerWords && overrides.fillerWords.length) groups.push(customGroup("custom-filler", overrides.fillerWords));
  for (const group of ruleSet.groups) {
    groups.push({
      group,
      regex: new RegExp(group.patterns.map((pattern) => expandRulePattern(pattern, ruleSet.lexicon)).join("|"), "gm"),
      quickFix: group.quickFix
        ? { label: group.quickFix.label, find: new RegExp(group.quickFix.find), replace: group.quickFix.replace }
        : null,
      custom: false,
    });
  }
  const bookish = ruleSet.dialogue.bookishWords.filter((word) => ignoredWords.indexOf(word) < 0);
  return {
    ruleSet,
    strictMode,
    thresholds: {
      functionWordDensity: strictMode
        ? custom.strictFunctionWordDensity ?? base.strictFunctionWordDensity
        : custom.functionWordDensity ?? base.functionWordDensity,
      sentenceCv: strictMode
        ? custom.strictSentenceCv ?? base.strictSentenceCv
        : custom.sentenceCv ?? base.sentenceCv,
      wallTextChars: custom.wallTextChars ?? base.wallTextChars,
      maxTurnChars: custom.maxTurnChars ?? ruleSet.dialogue.maxTurnChars,
    },
    groups,
    functionWords: ruleSet.functionWords
      .filter((entry) => ignoredWords.indexOf(entry.word) < 0)
      .map((entry) => ({ word: entry.word, regex: new RegExp(entry.pattern, "g"), deletable: entry.deletable })),
    bookishWords: bookish.length > 0 ? new RegExp(wordAlternation(bookish), "g") : null,
    ignoredWords,
  };
}

let cacheKey = "";
let cacheValue: CompiledRules | null = null;

/** 编译规则；连续扫描同一作品时复用上一次的正则。 */
export function resolveRules(input?: NovelRuleOverrides | null, strictMode?: boolean): CompiledRules {
  const overrides = normalizeRuleOverrides(input);
  const strict = strictMode ?? overrides.strictMode ?? false;
  const key = `${strict}|${JSON.stringify(overrides)}`;
  if (!cacheValue || cacheKey !== key) {
    cacheValue = compile(DEFAULT_RULES, overrides, strict);
    cacheKey = key;
  }
  return cacheValue;
}

/** 默认阈值，供设置界面展示占位值 */
export const DEFAULT_THRESHOLDS: Required<NovelThresholdOverrides> = {
  functionWordDensity: DEFAULT_RULES.thresholds.functionWordDensity,
  strictFunctionWordDensity: DEFAULT_RULES.thresholds.strictFunctionWordDensity,
  sentenceCv: DEFAULT_RULES.thresholds.sentenceCv,
  strictSentenceCv: DEFAULT_RULES.thresholds.strictSentenceCv,
  wallTextChars: DEFAULT_RULES.thresholds.wallTextChars,
  maxTurnChars: DEFAULT_RULES.dialogue.maxTurnChars,
};
