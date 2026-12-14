// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import { resolveRules, type CompiledRules } from "./rules.js";
import {
  countWords,
  findSpeechQuotes,
  makeSnippet,
  maskRanges,
  repeatMask,
  roundTo,
  splitSentences,
  SPEECH_VERBS,
} from "./text-utils.js";
import type {
  LintCategory,
  LintIssue,
  LintLevel,
  LintQuickFix,
  LintReport,
  LintSeverity,
  NovelLine,
  NovelRuleOverrides,
  WordCount,
} from "./types.js";

export interface LintOptions {
  rules?: NovelRuleOverrides | null;
  /** 传入时覆盖 rules.strictMode */
  strictMode?: boolean;
}

export const LINT_CATEGORIES: LintCategory[] = ["filler", "density", "emotion", "rhythm", "ending"];
export const LINT_SEVERITIES: LintSeverity[] = ["HIGH", "MEDIUM", "LOW"];

const SEVERITY_ORDER: Record<LintSeverity, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };

/** 纯粹的说话标签（他说：/ 林舟冷冷地问道）不是叙事句，留下会人为拉大句长方差。 */
const SPEECH_TAG = new RegExp(`^[^，。！？；,!?;]{0,8}${SPEECH_VERBS}(?:了|着|道)?[：:，,。]?$`);
const PUNCTUATION_EDGE = /^[\s，,：:；;、。！？!?…—-]+/;

interface NarrationSentence {
  line: number;
  column: number;
  text: string;
  words: number;
}

/** 连续的叙事句；标题、分场线会断开，中间隔着对话不断开。 */
type NarrationRun = NarrationSentence[];

interface Candidate {
  start: number;
  end: number;
  ruleId: string;
  category: LintCategory;
  severity: LintSeverity;
  advice: string;
  custom: boolean;
  fix: { label: string; find: RegExp; replace: string } | null;
}

interface TextIndex {
  lines: readonly NovelLine[];
  lineStarts: number[];
  /** 仅保留正文的整章文本，行列与原文一一对应 */
  prose: string;
  /** 在 prose 基础上再遮住台词 */
  narration: string;
}

function locate(index: TextIndex, offset: number): { line: number; column: number } {
  let low = 0;
  let high = index.lineStarts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (index.lineStarts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, column: offset - index.lineStarts[low] + 1 };
}

function collectMatches(text: string, regex: RegExp, from: number, visit: (start: number, end: number) => void) {
  regex.lastIndex = from;
  let match = regex.exec(text);
  while (match) {
    if (match[0].length === 0) regex.lastIndex += 1;
    else visit(match.index, match.index + match[0].length);
    match = regex.exec(text);
  }
}

function buildQuickFix(index: TextIndex, candidate: Candidate): LintQuickFix | undefined {
  if (!candidate.fix) return undefined;
  const { line, column } = locate(index, candidate.start);
  const text = index.lines[line - 1].text;
  const start = column - 1;
  let end = start + (candidate.end - candidate.start);
  const matched = text.slice(start, end);
  const replacement = matched.replace(candidate.fix.find, candidate.fix.replace);
  if (replacement === matched) return undefined;
  // 整词删除时连同紧跟的逗号一起删，避免句首留下孤零零的逗号
  if (!replacement && /[，,]/.test(text.charAt(end))) end += 1;
  return { label: candidate.fix.label, line, column, expected: text.slice(start, end), replacement };
}

function collectPatternCandidates(index: TextIndex, rules: CompiledRules, endingOffset: number): Candidate[] {
  const candidates: Candidate[] = [];
  for (const { group, regex, quickFix, custom } of rules.groups) {
    const text = group.scope === "narration" ? index.narration : index.prose;
    const from = group.scope === "ending" ? endingOffset : 0;
    if (from < 0) continue;
    collectMatches(text, regex, from, (start, end) => {
      const matched = text.slice(start, end);
      if (!custom && rules.ignoredWords.some((word) => matched.indexOf(word) >= 0)) return;
      candidates.push({
        start,
        end,
        ruleId: group.id,
        category: group.category,
        severity: group.severity,
        advice: group.advice,
        custom,
        fix: quickFix,
      });
    });
  }
  return candidates;
}

/** 同一处只报一次：自定义词优先，其次取覆盖更长的命中。 */
function resolveOverlaps(candidates: Candidate[]): Candidate[] {
  const ordered = candidates.slice().sort((left, right) =>
    Number(right.custom) - Number(left.custom)
    || (right.end - right.start) - (left.end - left.start)
    || SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
    || left.start - right.start);
  const accepted: Candidate[] = [];
  const occupied: Record<number, true> = {};
  for (const candidate of ordered) {
    let free = true;
    for (let offset = candidate.start; offset < candidate.end; offset += 1) {
      if (occupied[offset]) {
        free = false;
        break;
      }
    }
    if (!free) continue;
    for (let offset = candidate.start; offset < candidate.end; offset += 1) occupied[offset] = true;
    accepted.push(candidate);
  }
  return accepted;
}

function narrationSentences(text: string, original: string, line: number): NarrationSentence[] {
  const quotes = findSpeechQuotes(text);
  const result: NarrationSentence[] = [];
  let cursor = 0;
  const pushSegment = (end: number, touchesQuote: boolean) => {
    for (const sentence of splitSentences(text.slice(cursor, end), cursor)) {
      if (touchesQuote && SPEECH_TAG.test(sentence.text.replace(PUNCTUATION_EDGE, ""))) continue;
      const words = countWords(sentence.text);
      if (words > 0) {
        result.push({ line, column: sentence.start + 1, text: original.slice(sentence.start, sentence.end), words });
      }
    }
  };
  for (const quote of quotes) {
    pushSegment(quote.start, true);
    cursor = quote.end;
  }
  pushSegment(text.length, quotes.length > 0);
  return result;
}

function meanAndSd(values: readonly number[]): { mean: number; sd: number } {
  if (values.length === 0) return { mean: 0, sd: 0 };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) * (value - mean), 0) / values.length;
  return { mean, sd: Math.sqrt(variance) };
}

function sentenceRangeIssue(
  sentences: readonly NarrationSentence[],
  issue: { ruleId: string; severity: LintSeverity; advice: string },
): LintIssue {
  const first = sentences[0];
  const last = sentences[sentences.length - 1];
  return {
    id: `${issue.ruleId}:${first.line}:${first.column}`,
    ruleId: issue.ruleId,
    line: first.line,
    ...(last.line !== first.line ? { endLine: last.line } : {}),
    column: first.column,
    severity: issue.severity,
    category: "rhythm",
    match: first.text,
    snippet: makeSnippet(first.text, 0, first.text.length),
    advice: issue.advice,
  };
}

function describeLines(first: NarrationSentence, last: NarrationSentence): string {
  return first.line === last.line ? `第 ${first.line} 行` : `第 ${first.line}–${last.line} 行`;
}

/** 整章都平的时候会有几十句，提示里列前几句的字数就够了 */
const MAX_LISTED_LENGTHS = 8;

/** 滑动窗口找节拍器：窗口内句长极差够小、均长够长即命中，重叠的窗口合并成一段。 */
function findMetronomes(runs: readonly NarrationRun[], rules: CompiledRules): LintIssue[] {
  const { windowSize, windowMaxRange, windowMinMean } = rules.ruleSet.thresholds;
  const issues: LintIssue[] = [];
  for (const run of runs) {
    let from = -1;
    let to = -1;
    const flush = () => {
      if (from < 0) return;
      const sentences = run.slice(from, to + 1);
      const lengths = sentences.slice(0, MAX_LISTED_LENGTHS).map((item) => item.words).join("/");
      issues.push(sentenceRangeIssue(sentences, {
        ruleId: "metronome",
        severity: "MEDIUM",
        advice: `${describeLines(sentences[0], sentences[sentences.length - 1])}连续 ${sentences.length} 句长度几乎一样（${lengths}${sentences.length > MAX_LISTED_LENGTHS ? "…" : ""} 字）。合并两句，或插一个三五字的短句打断。`,
      }));
      from = -1;
    };
    for (let start = 0; start + windowSize <= run.length; start += 1) {
      const lengths = run.slice(start, start + windowSize).map((sentence) => sentence.words);
      const range = Math.max(...lengths) - Math.min(...lengths);
      const mean = lengths.reduce((sum, value) => sum + value, 0) / lengths.length;
      if (range > windowMaxRange || mean < windowMinMean) continue;
      if (from >= 0 && start > to) flush();
      if (from < 0) from = start;
      to = start + windowSize - 1;
    }
    flush();
  }
  return issues;
}

/** 整章句长过于平均时，指出最平的那一段作为修改入口。 */
function flattestWindow(runs: readonly NarrationRun[], size: number): NarrationSentence[] {
  let best: NarrationSentence[] = [];
  let bestCv = Infinity;
  for (const run of runs) {
    for (let start = 0; start + size <= run.length; start += 1) {
      const window = run.slice(start, start + size);
      const { mean, sd } = meanAndSd(window.map((sentence) => sentence.words));
      if (mean > 0 && sd / mean < bestCv) {
        best = window;
        bestCv = sd / mean;
      }
    }
  }
  return best;
}

const VERDICTS: Record<LintLevel, string> = {
  green: "AI 味很淡，按问题清单扫一遍就能定稿。",
  yellow: "有明显的 AI 痕迹，先处理高危问题再看节奏。",
  red: "AI 味很浓，建议逐条清洗后复检。",
};

/** 五维去 AI 味静态质检；输入为已分类的正文行，完全本地、结果确定。 */
export function lintLines(lines: readonly NovelLine[], options: LintOptions = {}): LintReport {
  const rules = resolveRules(options.rules, options.strictMode);
  const { ruleSet, thresholds } = rules;

  const lineStarts: number[] = [];
  const proseParts: string[] = [];
  const narrationParts: string[] = [];
  const runs: NarrationRun[] = [];
  const proseLineIndexes: number[] = [];
  const wallIssues: LintIssue[] = [];
  let run: NarrationRun = [];
  let offset = 0;
  let wordCount = 0;
  let narrationWordCount = 0;

  const closeRun = () => {
    if (run.length > 0) runs.push(run);
    run = [];
  };

  lines.forEach((line, lineIndex) => {
    lineStarts.push(offset);
    offset += line.text.length + 1;
    if (line.kind !== "prose") {
      const blank = repeatMask(line.text.length);
      proseParts.push(blank);
      narrationParts.push(blank);
      if (line.kind === "heading" || line.kind === "divider" || line.kind === "code") closeRun();
      return;
    }
    const text = line.masked ?? line.text;
    const narration = maskRanges(text, findSpeechQuotes(text));
    const narrationWords = countWords(narration);
    proseParts.push(text);
    narrationParts.push(narration);
    proseLineIndexes.push(lineIndex);
    wordCount += countWords(text);
    narrationWordCount += narrationWords;
    run.push(...narrationSentences(text, line.text, lineIndex + 1));
    if (narrationWords > thresholds.wallTextChars) {
      const column = text.length - text.replace(/^\s+/, "").length + 1;
      wallIssues.push({
        id: `wall-text:${lineIndex + 1}:${column}`,
        ruleId: "wall-text",
        line: lineIndex + 1,
        column,
        severity: "LOW",
        category: "rhythm",
        match: line.text.trim().slice(0, 40),
        snippet: makeSnippet(line.text, column - 1, column + 39),
        advice: `这一段纯叙事 ${narrationWords} 字，手机上会糊成一面墙（上限 ${thresholds.wallTextChars} 字）。按动作或视线切成两三段。`,
      });
    }
  });
  closeRun();

  const index: TextIndex = {
    lines,
    lineStarts,
    prose: proseParts.join("\n"),
    narration: narrationParts.join("\n"),
  };
  const issues: LintIssue[] = [];

  /* ---- 1/3/5：词表类规则（水词、情绪播报、章末升华） ---- */
  const endingLines = proseLineIndexes.slice(-ruleSet.thresholds.endingParagraphs);
  const endingOffset = endingLines.length > 0 ? lineStarts[endingLines[0]] : -1;
  const candidates = collectPatternCandidates(index, rules, endingOffset);

  /* ---- 2：虚词密度 ---- */
  const functionWordHits: Array<{ word: string; start: number; end: number; deletable: boolean }> = [];
  const functionWordCounts: WordCount[] = [];
  for (const { word, regex, deletable } of rules.functionWords) {
    const before = functionWordHits.length;
    collectMatches(index.prose, regex, 0, (start, end) => functionWordHits.push({ word, start, end, deletable }));
    if (functionWordHits.length > before) {
      functionWordCounts.push({ word, count: functionWordHits.length - before });
    }
  }
  const topFunctionWords = functionWordCounts
    .sort((left, right) => right.count - left.count)
    .slice(0, 5);
  const functionWordDensity = wordCount > 0 ? functionWordHits.length / (wordCount / 1000) : 0;
  const densityExceeded = functionWordHits.length >= ruleSet.thresholds.minFunctionWordHits
    && functionWordDensity > thresholds.functionWordDensity;
  if (densityExceeded) {
    const topWords = topFunctionWords.map((entry) => entry.word);
    for (const hit of functionWordHits) {
      if (topWords.indexOf(hit.word) < 0) continue;
      candidates.push({
        start: hit.start,
        end: hit.end,
        ruleId: "function-word",
        category: "density",
        severity: "LOW",
        advice: `虚词“${hit.word}”本章出现 ${functionWordCounts.filter((entry) => entry.word === hit.word)[0].count} 次，删掉多数不影响意思。`,
        custom: false,
        fix: hit.deletable ? { label: "删除虚词", find: /^[^\n]+$/, replace: "" } : null,
      });
    }
    const first = functionWordHits.slice().sort((left, right) => left.start - right.start)[0];
    const position = locate(index, first.start);
    const text = lines[position.line - 1].text;
    issues.push({
      id: `function-word-density:${position.line}:${position.column}`,
      ruleId: "function-word-density",
      line: position.line,
      column: position.column,
      severity: functionWordDensity > thresholds.functionWordDensity * 1.5 ? "HIGH" : "MEDIUM",
      category: "density",
      match: first.word,
      snippet: makeSnippet(text, position.column - 1, position.column - 1 + (first.end - first.start)),
      advice: `虚词密度 ${roundTo(functionWordDensity, 1)} 次/千字，超过阈值 ${thresholds.functionWordDensity}。最多的是 ${topFunctionWords.map((entry) => `${entry.word}×${entry.count}`).join("、")}。`,
    });
  }

  for (const candidate of resolveOverlaps(candidates)) {
    const { line, column } = locate(index, candidate.start);
    const text = lines[line - 1].text;
    const length = candidate.end - candidate.start;
    const quickFix = buildQuickFix(index, candidate);
    issues.push({
      id: `${candidate.ruleId}:${line}:${column}`,
      ruleId: candidate.ruleId,
      line,
      column,
      severity: candidate.severity,
      category: candidate.category,
      match: text.slice(column - 1, column - 1 + length),
      snippet: makeSnippet(text, column - 1, column - 1 + length),
      advice: candidate.advice,
      ...(quickFix ? { quickFix } : {}),
    });
  }

  /* ---- 4：句长方差、节拍器、墙文 ---- */
  const sentences = runs.reduce<NarrationSentence[]>((all, current) => all.concat(current), []);
  const { mean, sd } = meanAndSd(sentences.map((sentence) => sentence.words));
  const cv = sentences.length >= 2 && mean > 0 ? sd / mean : null;
  const cvExceeded = cv !== null
    && sentences.length >= ruleSet.thresholds.minSentencesForCv
    && cv < thresholds.sentenceCv;
  if (cvExceeded && cv !== null) {
    const window = flattestWindow(runs, ruleSet.thresholds.windowSize);
    const target = window.length > 0 ? window : sentences;
    issues.push(sentenceRangeIssue(target, {
      ruleId: "sentence-variation",
      severity: cv < thresholds.sentenceCv * 0.7 ? "HIGH" : "MEDIUM",
      advice: `全章叙事句长太平均：均长 ${roundTo(mean, 1)} 字，变异系数 ${roundTo(cv, 2)}，低于 ${thresholds.sentenceCv}。最平的是${describeLines(target[0], target[target.length - 1])}，从这里开始拉开长短。`,
    }));
  }
  const metronomes = findMetronomes(runs, rules);
  issues.push(...metronomes, ...wallIssues);

  /* ---- 6：评分 ---- */
  const { scoring } = ruleSet;
  const perThousand = Math.max(1, wordCount / 1000);
  const weightOf = (category: LintCategory) => issues
    .filter((issue) => issue.category === category)
    .reduce((sum, issue) => sum + scoring.severityWeight[issue.severity], 0);
  const densityRatio = functionWordHits.length >= ruleSet.thresholds.minFunctionWordHits
    ? functionWordDensity / thresholds.functionWordDensity
    : 0;
  const rawScores: Record<LintCategory, number> = {
    filler: (weightOf("filler") / perThousand) * scoring.fillerFactor,
    density: (densityRatio - 0.5) * 20,
    emotion: (weightOf("emotion") / perThousand) * scoring.emotionFactor,
    rhythm: (cvExceeded && cv !== null ? 5 + 5 * (1 - cv / thresholds.sentenceCv) : 0)
      + metronomes.length * 3
      + wallIssues.length,
    ending: weightOf("ending") * 1.5,
  };
  const breakdown = {} as LintReport["breakdown"];
  let total = 0;
  for (const category of LINT_CATEGORIES) {
    const max = scoring.categoryMax[category];
    const score = roundTo(Math.min(max, Math.max(0, rawScores[category])), 1);
    total += score;
    breakdown[category] = {
      score,
      max,
      count: issues.filter((issue) => issue.category === category).length,
    };
  }
  const score = Math.min(100, Math.max(0, Math.round(total)));
  const level: LintLevel = score >= scoring.redFrom ? "red" : score >= scoring.yellowFrom ? "yellow" : "green";

  issues.sort((left, right) => SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
    || left.line - right.line
    || left.column - right.column);
  const truncated = issues.length > ruleSet.limits.maxIssues;

  return {
    score,
    level,
    verdict: wordCount === 0 ? "还没有可检查的正文。" : VERDICTS[level],
    strictMode: rules.strictMode,
    thresholds,
    metrics: {
      wordCount,
      narrationWordCount,
      dialogueWordCount: Math.max(0, wordCount - narrationWordCount),
      paragraphCount: proseLineIndexes.length,
      narrationSentenceCount: sentences.length,
      sentenceLengthMean: roundTo(mean, 1),
      sentenceLengthSd: roundTo(sd, 2),
      sentenceLengthCv: cv === null ? null : roundTo(cv, 3),
      functionWordCount: functionWordHits.length,
      functionWordDensity: roundTo(functionWordDensity, 2),
      topFunctionWords,
    },
    breakdown,
    issues: truncated ? issues.slice(0, ruleSet.limits.maxIssues) : issues,
    truncated,
  };
}
