// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import { resolveRules, wordAlternation } from "./rules.js";
import {
  countWords,
  findSpeechQuotes,
  makeSnippet,
  roundTo,
  splitSentences,
  SPEECH_VERBS,
  type QuoteSpan,
} from "./text-utils.js";
import type {
  DialogueAttribution,
  DialogueConvergence,
  DialogueIssue,
  DialogueReport,
  DialogueSpeakerStats,
  DialogueTurn,
  LintSeverity,
  NovelLine,
  NovelRuleOverrides,
  NovelVoiceProfile,
} from "./types.js";

export interface DialogueOptions {
  characters?: readonly NovelVoiceProfile[];
  rules?: NovelRuleOverrides | null;
  strictMode?: boolean;
}

/** 未能归属说话人的台词在报告里的名字 */
export const UNKNOWN_SPEAKER = "未识别";

/* ------------------------------------------------------------------ 人名 */

interface NameHit {
  index: number;
  end: number;
  speaker: number;
  /** 前面是“对/看着/拉住……”这类介词动词时，这个名字是宾语而不是说话人 */
  isObject: boolean;
}

interface NameMatcher {
  find(text: string): NameHit[];
}

const OBJECT_LEAD = /(?:对|朝|向|冲|跟|和|与|给|把|将|被|让|替|叫|喊|找|看着|望着|盯着|瞪着|看了|看向|望向|瞥了|瞥向|扫了|拉着|拉住|拽着|拽住|扶着|扶住|抱着|抱住|推开|拍了拍|指着|指了指)$/;

function createNameMatcher(characters: readonly NovelVoiceProfile[]): NameMatcher {
  const owner: Record<string, number> = Object.create(null) as Record<string, number>;
  const names: string[] = [];
  characters.forEach((character, index) => {
    for (const name of [character.name].concat(character.aliases)) {
      const trimmed = name.trim();
      if (!trimmed || trimmed in owner) continue;
      owner[trimmed] = index;
      names.push(trimmed);
    }
  });
  if (names.length === 0) return { find: () => [] };
  const regex = new RegExp(wordAlternation(names), "g");
  return {
    find(text) {
      const hits: NameHit[] = [];
      regex.lastIndex = 0;
      let match = regex.exec(text);
      while (match) {
        hits.push({
          index: match.index,
          end: match.index + match[0].length,
          speaker: owner[match[0]],
          isObject: OBJECT_LEAD.test(text.slice(Math.max(0, match.index - 4), match.index)),
        });
        match = regex.exec(text);
      }
      return hits;
    },
  };
}

/* ------------------------------------------------------------------ 归属 */

interface Guess {
  speaker: number;
  attribution: DialogueAttribution;
}

const NAME_TO_VERB = new RegExp(`^[^，。！？；：:,!?;]{0,14}?${SPEECH_VERBS}`);
const VERB_TO_QUOTE = new RegExp(`^[^，。！？；,!?;]{0,16}?(?:${SPEECH_VERBS}[^，。！？；,!?;]{0,6})?[：:，,]?\\s*$`);
const ENDS_WITH_INTRO = /[：:，,]\s*$/;

function firstSubject(hits: readonly NameHit[]): NameHit | null {
  for (const hit of hits) if (!hit.isObject) return hit;
  return null;
}

/** 引号前的文字：优先取紧挨引号、引出台词的人，其次取最近一句的主语。 */
function speakerFromLead(lead: string, names: NameMatcher): Guess | null {
  const sentences = splitSentences(lead);
  for (let index = sentences.length - 1; index >= 0; index -= 1) {
    const text = sentences[index].text;
    const hits = names.find(text);
    if (hits.length === 0) continue;
    const isLast = index === sentences.length - 1;
    if (isLast && ENDS_WITH_INTRO.test(lead)) {
      for (let position = hits.length - 1; position >= 0; position -= 1) {
        const hit = hits[position];
        if (!hit.isObject && VERB_TO_QUOTE.test(text.slice(hit.end))) return { speaker: hit.speaker, attribution: "tag" };
      }
      const subject = firstSubject(hits);
      if (subject) return { speaker: subject.speaker, attribution: "tag" };
      continue;
    }
    const subject = firstSubject(hits);
    if (subject) return { speaker: subject.speaker, attribution: "beat" };
  }
  return null;
}

/** 引号后的文字：“……”林舟说 / “……”林舟把杯子放下。 */
function speakerFromTail(tail: string, names: NameMatcher): Guess | null {
  const sentence = splitSentences(tail)[0];
  if (!sentence) return null;
  const text = sentence.text.replace(/^[，,\s]+/, "");
  const hits = names.find(text);
  for (const hit of hits) {
    if (!hit.isObject && NAME_TO_VERB.test(text.slice(hit.end))) return { speaker: hit.speaker, attribution: "tag" };
  }
  const firstClause = text.search(/[，,；;：:]/);
  const subject = firstSubject(hits);
  return subject && (firstClause < 0 || subject.index < firstClause)
    ? { speaker: subject.speaker, attribution: "beat" }
    : null;
}

interface DraftTurn {
  speaker: number | null;
  attribution: DialogueAttribution;
  parts: Array<{ line: number; column: number; text: string }>;
}

interface PreviousLine {
  text: string;
  hasSpeech: boolean;
  /** 上一行最后一个引号没有闭合：长台词分段 */
  unclosed: boolean;
}

const MAX_CONTEXT_GAP = 3;

class AttributionContext {
  private previous: PreviousLine | null = null;
  /** 最近几轮的说话人，供两人轮流时推断 */
  private recent: Array<number | null> = [];
  private recentMentions: number[] = [];
  private narrationGap = 0;

  constructor(private readonly names: NameMatcher) {}

  reset() {
    this.previous = null;
    this.recent = [];
    this.recentMentions = [];
    this.narrationGap = 0;
  }

  get continuesQuote(): boolean {
    return Boolean(this.previous && this.previous.unclosed);
  }

  noteSpeaker(speaker: number | null) {
    this.recent.push(speaker);
    if (this.recent.length > 4) this.recent.shift();
    this.narrationGap = 0;
  }

  noteLine(text: string, quotes: readonly QuoteSpan[]) {
    this.previous = {
      text,
      hasSpeech: quotes.length > 0,
      unclosed: quotes.length > 0 && quotes[quotes.length - 1].unclosed,
    };
    if (quotes.length === 0) this.narrationGap += 1;
    for (const hit of this.names.find(text)) {
      this.recentMentions = this.recentMentions.filter((speaker) => speaker !== hit.speaker);
      this.recentMentions.push(hit.speaker);
    }
    if (this.recentMentions.length > 4) this.recentMentions = this.recentMentions.slice(-4);
  }

  /** 台词所在行没有任何人名时，依次看上一行叙述与两人轮流的惯例。 */
  guess(): Guess | null {
    if (!this.previous) return null;
    if (!this.previous.hasSpeech) {
      const lead = speakerFromLead(this.previous.text, this.names);
      if (lead) return { speaker: lead.speaker, attribution: "context" };
      if (this.narrationGap > MAX_CONTEXT_GAP) return null;
    }
    const last = this.recent[this.recent.length - 1];
    const before = this.recent[this.recent.length - 2];
    if (before !== undefined && before !== null && before !== last) return { speaker: before, attribution: "context" };
    if (last === undefined || last === null) return null;
    const others = this.recentMentions.filter((speaker) => speaker !== last);
    return others.length === 1 ? { speaker: others[0], attribution: "context" } : null;
  }
}

function collectTurns(lines: readonly NovelLine[], names: NameMatcher): DraftTurn[] {
  const turns: DraftTurn[] = [];
  const context = new AttributionContext(names);
  lines.forEach((line, lineIndex) => {
    if (line.kind === "heading" || line.kind === "divider") {
      context.reset();
      return;
    }
    if (line.kind !== "prose") return;
    const text = line.masked ?? line.text;
    const quotes = findSpeechQuotes(text);
    let current: DraftTurn | null = null;
    quotes.forEach((quote, index) => {
      const part = {
        line: lineIndex + 1,
        column: quote.innerStart + 1,
        text: line.text.slice(quote.innerStart, quote.innerEnd),
      };
      const lead = text.slice(index === 0 ? 0 : quotes[index - 1].end, quote.start);
      const tail = text.slice(quote.end, index + 1 < quotes.length ? quotes[index + 1].start : text.length);

      if (current) {
        // 同一段里的第二段引号：只有明确换了引出人才算新的一轮
        const next = ENDS_WITH_INTRO.test(lead) ? speakerFromLead(lead, names) : null;
        if (!next || next.speaker === current.speaker) {
          current.parts.push(part);
          return;
        }
        current = { speaker: next.speaker, attribution: next.attribution, parts: [part] };
      } else if (!lead.trim() && context.continuesQuote && turns.length > 0) {
        current = turns[turns.length - 1];
        current.parts.push(part);
        return;
      } else {
        const fromLead = lead.trim() ? speakerFromLead(lead, names) : null;
        const fromTail = tail.trim() ? speakerFromTail(tail, names) : null;
        const guess = fromLead && fromLead.attribution === "tag"
          ? fromLead
          : fromTail && fromTail.attribution === "tag"
            ? fromTail
            : fromLead || fromTail || context.guess();
        current = guess
          ? { speaker: guess.speaker, attribution: guess.attribution, parts: [part] }
          : { speaker: null, attribution: "none", parts: [part] };
      }
      turns.push(current);
      context.noteSpeaker(current.speaker);
    });
    context.noteLine(text, quotes);
  });
  return turns;
}

/* ------------------------------------------------------------------ 统计 */

interface SpeakerAccumulator {
  stats: DialogueSpeakerStats;
  spokenSentences: number;
  questions: number;
  exclamations: number;
  ellipses: number;
  firstTurn: DialogueTurn;
}

const QUESTION = /[？?]/;
const EXCLAMATION = /[！!]/;
const ELLIPSIS = /…|\.{3,}/;

function eachMatch(regex: RegExp, text: string, visit: (word: string, index: number) => void) {
  regex.lastIndex = 0;
  let match = regex.exec(text);
  while (match) {
    if (match[0].length === 0) regex.lastIndex += 1;
    else visit(match[0], match.index);
    match = regex.exec(text);
  }
}

/** 角色对话指纹：提取台词、归属说话人、统计口吻并检出越界、说教、书面腔与趋同。 */
export function analyzeDialogue(lines: readonly NovelLine[], options: DialogueOptions = {}): DialogueReport {
  const rules = resolveRules(options.rules, options.strictMode);
  const limits = rules.ruleSet.dialogue;
  const characters = options.characters || [];
  const names = createNameMatcher(characters);
  const bannedRegexes = characters.map((character) => {
    const words = character.bannedWords.map((word) => word.trim()).filter(Boolean);
    return words.length > 0 ? new RegExp(wordAlternation(words), "g") : null;
  });

  const issues: DialogueIssue[] = [];
  const turns: DialogueTurn[] = [];
  const speakers: Record<string, SpeakerAccumulator> = {};
  let attributedTurns = 0;

  const pushIssue = (
    issue: Omit<DialogueIssue, "id" | "snippet"> & { snippet?: string },
    lineText: string,
  ) => {
    const start = issue.column - 1;
    issues.push({
      ...issue,
      id: `${issue.type}:${issue.line}:${issue.column}:${issue.match.slice(0, 12)}`,
      snippet: issue.snippet ?? makeSnippet(lineText, start, start + issue.match.length),
    });
  };

  for (const draft of collectTurns(lines, names)) {
    const character = draft.speaker === null ? null : characters[draft.speaker];
    const characterId = character ? character.id : null;
    const characterName = character ? character.name : UNKNOWN_SPEAKER;
    const first = draft.parts[0];
    const last = draft.parts[draft.parts.length - 1];
    const text = draft.parts.map((part) => part.text).join("");
    const words = countWords(text);
    const turn: DialogueTurn = {
      line: first.line,
      endLine: last.line,
      column: first.column,
      characterId,
      attribution: draft.attribution,
      text,
      words,
    };
    turns.push(turn);
    if (character) attributedTurns += 1;

    const key = characterId || "";
    const maxTurnChars = character?.maxTurnChars ?? rules.thresholds.maxTurnChars;
    const entry: SpeakerAccumulator = speakers[key] || (speakers[key] = {
      stats: {
        characterId,
        name: characterName,
        turns: 0,
        sentences: 0,
        words: 0,
        avgSentenceChars: 0,
        maxSentenceChars: character?.maxSentenceChars ?? null,
        longestTurnChars: 0,
        maxTurnChars,
        questionRatio: 0,
        exclamationRatio: 0,
        ellipsisRatio: 0,
        bannedHits: 0,
        bookishHits: 0,
        longTurnHits: 0,
      },
      spokenSentences: 0,
      questions: 0,
      exclamations: 0,
      ellipses: 0,
      firstTurn: turn,
    });
    const { stats } = entry;
    stats.turns += 1;
    stats.words += words;
    stats.longestTurnChars = Math.max(stats.longestTurnChars, words);

    for (const part of draft.parts) {
      const lineText = lines[part.line - 1].text;
      for (const sentence of splitSentences(part.text)) {
        stats.sentences += 1;
        if (countWords(sentence.text) > 0) entry.spokenSentences += 1;
        if (QUESTION.test(sentence.text)) entry.questions += 1;
        if (EXCLAMATION.test(sentence.text)) entry.exclamations += 1;
        if (ELLIPSIS.test(sentence.text)) entry.ellipses += 1;
      }
      const banned = draft.speaker === null ? null : bannedRegexes[draft.speaker];
      if (banned) {
        eachMatch(banned, part.text, (word, offset) => {
          stats.bannedHits += 1;
          pushIssue({
            type: "banned-word",
            severity: "HIGH",
            line: part.line,
            column: part.column + offset,
            characterId,
            characterName,
            match: word,
            advice: `${characterName}不会说“${word}”，这是角色卡里的禁用词。`,
          }, lineText);
        });
      }
      if (rules.bookishWords) {
        eachMatch(rules.bookishWords, part.text, (word, offset) => {
          stats.bookishHits += 1;
          pushIssue({
            type: "bookish",
            severity: "LOW",
            line: part.line,
            column: part.column + offset,
            characterId,
            characterName,
            match: word,
            advice: `“${word}”是书面语，活人开口很少这么说。`,
          }, lineText);
        });
      }
    }

    if (words > maxTurnChars) {
      stats.longTurnHits += 1;
      pushIssue({
        type: "long-turn",
        severity: "MEDIUM",
        line: first.line,
        ...(last.line !== first.line ? { endLine: last.line } : {}),
        column: first.column,
        characterId,
        characterName,
        match: first.text,
        advice: `${characterName}这一轮说了 ${words} 字，超过上限 ${maxTurnChars} 字，像在说教。拆开，或让对方打断。`,
      }, lines[first.line - 1].text);
    }
  }

  const entries = Object.keys(speakers).map((key) => speakers[key]);
  for (const entry of entries) {
    const { stats } = entry;
    const average = entry.spokenSentences > 0 ? stats.words / entry.spokenSentences : 0;
    stats.avgSentenceChars = roundTo(average, 1);
    if (stats.sentences > 0) {
      stats.questionRatio = roundTo(entry.questions / stats.sentences, 3);
      stats.exclamationRatio = roundTo(entry.exclamations / stats.sentences, 3);
      stats.ellipsisRatio = roundTo(entry.ellipses / stats.sentences, 3);
    }
    if (stats.maxSentenceChars !== null && entry.spokenSentences >= 2 && average > stats.maxSentenceChars) {
      const { firstTurn } = entry;
      pushIssue({
        type: "sentence-over-limit",
        severity: "MEDIUM",
        line: firstTurn.line,
        column: firstTurn.column,
        characterId: stats.characterId,
        characterName: stats.name,
        match: firstTurn.text,
        advice: `${stats.name}本章台词均长 ${stats.avgSentenceChars} 字，超过设定的 ${stats.maxSentenceChars} 字。`,
        snippet: makeSnippet(firstTurn.text, 0, firstTurn.text.length),
      }, "");
    }
  }

  const convergence: DialogueConvergence[] = [];
  const frequent = entries.filter((entry) => entry.stats.characterId !== null
    && entry.stats.turns >= limits.highFrequencyTurns
    && entry.spokenSentences > 0);
  for (let left = 0; left < frequent.length; left += 1) {
    for (let right = left + 1; right < frequent.length; right += 1) {
      const a = frequent[left];
      const b = frequent[right];
      const avgDiff = Math.abs(a.stats.words / a.spokenSentences - b.stats.words / b.spokenSentences);
      const questionDiff = Math.abs(a.questions / a.stats.sentences - b.questions / b.stats.sentences);
      // 浮点误差不应让恰好等于阈值的情况漏报
      if (avgDiff > limits.convergenceAvgDiff + 1e-9 || questionDiff > limits.convergenceQuestionDiff + 1e-9) continue;
      convergence.push({
        characterIds: [a.stats.characterId as string, b.stats.characterId as string],
        names: [a.stats.name, b.stats.name],
        avgDiff: roundTo(avgDiff, 1),
        questionDiff: roundTo(questionDiff, 3),
      });
      pushIssue({
        type: "convergence",
        severity: "MEDIUM",
        line: b.firstTurn.line,
        column: b.firstTurn.column,
        characterId: b.stats.characterId,
        characterName: `${a.stats.name} / ${b.stats.name}`,
        match: b.firstTurn.text,
        advice: `${a.stats.name}和${b.stats.name}腔调趋同：均长只差 ${roundTo(avgDiff, 1)} 字，疑问句占比只差 ${Math.round(questionDiff * 100)}%。给其中一人换一种开口方式。`,
        snippet: makeSnippet(b.firstTurn.text, 0, b.firstTurn.text.length),
      }, "");
    }
  }

  const severityOrder: Record<LintSeverity, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  issues.sort((left, right) => severityOrder[left.severity] - severityOrder[right.severity]
    || left.line - right.line
    || left.column - right.column);

  return {
    totalTurns: turns.length,
    attributedTurns,
    speakers: entries
      .map((entry) => entry.stats)
      .sort((left, right) => Number(left.characterId === null) - Number(right.characterId === null)
        || right.turns - left.turns
        || right.words - left.words),
    convergence,
    issues,
    turns,
  };
}
