// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
/**
 * 网文工坊共享引擎的类型定义。
 *
 * 本目录是唯一源码：后端直接引用，前端经 frontend/src/lib/novelEngine.ts 再导出，
 * nowen-mcp 使用 scripts/sync-novel-engine.mjs 生成的镜像。
 * 因此这里只允许纯 TypeScript：不依赖第三方包、DOM 或 Node 专有 API。
 */

export type LintSeverity = "HIGH" | "MEDIUM" | "LOW";
export type LintCategory = "filler" | "density" | "emotion" | "rhythm" | "ending";
export type LintLevel = "green" | "yellow" | "red";

export type NovelLineKind =
  | "prose"
  | "blank"
  | "heading"
  | "code"
  | "comment"
  | "frontmatter"
  | "divider";

/** 正文的一行；行号从 1 起，等于它在数组中的下标 + 1。 */
export interface NovelLine {
  text: string;
  kind: NovelLineKind;
  /** 与 text 等长，行内代码、注释、链接地址已遮成换行符；没有可遮内容时省略。 */
  masked?: string;
}

/** 精确的局部替换：line/column 从 1 起，column 按 UTF-16 单元计。 */
export interface LintQuickFix {
  label: string;
  line: number;
  column: number;
  expected: string;
  replacement: string;
}

export interface LintIssue {
  id: string;
  ruleId: string;
  line: number;
  endLine?: number;
  column: number;
  severity: LintSeverity;
  category: LintCategory;
  match: string;
  snippet: string;
  advice: string;
  quickFix?: LintQuickFix;
}

export interface WordCount {
  word: string;
  count: number;
}

export interface LintMetrics {
  /** 正文字数：汉字逐字计，连续的字母数字按一个词计，不含标点空白 */
  wordCount: number;
  narrationWordCount: number;
  dialogueWordCount: number;
  paragraphCount: number;
  narrationSentenceCount: number;
  sentenceLengthMean: number;
  sentenceLengthSd: number;
  /** 叙事句不足两句时为 null */
  sentenceLengthCv: number | null;
  functionWordCount: number;
  /** 每千字虚词次数 */
  functionWordDensity: number;
  topFunctionWords: WordCount[];
}

export interface LintCategoryScore {
  score: number;
  max: number;
  count: number;
}

export interface LintReport {
  /** AI 味浓度，0 最干净，100 最浓 */
  score: number;
  level: LintLevel;
  verdict: string;
  strictMode: boolean;
  thresholds: EffectiveThresholds;
  metrics: LintMetrics;
  breakdown: Record<LintCategory, LintCategoryScore>;
  issues: LintIssue[];
  /** 问题过多时只保留最严重的一部分 */
  truncated: boolean;
}

/* ---------------------------------------------------------------- 规则 */

export interface NovelRuleGroup {
  id: string;
  label: string;
  category: LintCategory;
  severity: LintSeverity;
  /** narration 只看引号外的叙事；all 连台词一起看；ending 只看末尾几段 */
  scope: "narration" | "all" | "ending";
  advice: string;
  patterns: string[];
  quickFix?: { label: string; find: string; replace: string };
}

export interface NovelFunctionWord {
  word: string;
  pattern: string;
  deletable: boolean;
}

export interface NovelRuleThresholds {
  functionWordDensity: number;
  strictFunctionWordDensity: number;
  minFunctionWordHits: number;
  sentenceCv: number;
  strictSentenceCv: number;
  minSentencesForCv: number;
  windowSize: number;
  windowMaxRange: number;
  windowMinMean: number;
  wallTextChars: number;
  endingParagraphs: number;
}

export interface NovelDialogueThresholds {
  maxTurnChars: number;
  highFrequencyTurns: number;
  convergenceAvgDiff: number;
  convergenceQuestionDiff: number;
}

export interface NovelRuleSet {
  version: number;
  thresholds: NovelRuleThresholds;
  dialogue: NovelDialogueThresholds & { bookishWords: string[] };
  scoring: {
    severityWeight: Record<LintSeverity, number>;
    categoryMax: Record<LintCategory, number>;
    fillerFactor: number;
    emotionFactor: number;
    yellowFrom: number;
    redFrom: number;
  };
  limits: { maxIssues: number };
  functionWords: NovelFunctionWord[];
  /** 可在 patterns 中用 {{名称}} 引用的词组 */
  lexicon: Record<string, string[]>;
  groups: NovelRuleGroup[];
  /** 写进提示词与上下文包的代表性黑名单 */
  promptBlacklist: string[];
}

/** 用户可覆写的部分；自定义词一律按纯文本匹配，不接受正则。 */
export interface NovelRuleOverrides {
  strictMode?: boolean;
  thresholds?: NovelThresholdOverrides;
  /** 自定义水词：中危，可一键删除 */
  fillerWords?: string[];
  /** 自定义禁用词：高危，并写入上下文包 */
  bannedWords?: string[];
  /** 放行词：命中片段含有这些词时不再提示，也不计入虚词密度 */
  ignoredWords?: string[];
}

export interface NovelThresholdOverrides {
  functionWordDensity?: number;
  strictFunctionWordDensity?: number;
  sentenceCv?: number;
  strictSentenceCv?: number;
  wallTextChars?: number;
  maxTurnChars?: number;
}

/** 已按严格模式与用户覆写折算好的阈值 */
export interface EffectiveThresholds {
  functionWordDensity: number;
  sentenceCv: number;
  wallTextChars: number;
  maxTurnChars: number;
}

/* ---------------------------------------------------------------- 作品设定 */

export const FORESHADOWING_STATUSES = ["open", "advanced", "delayed", "resolved"] as const;
export type ForeshadowingStatus = (typeof FORESHADOWING_STATUSES)[number];

export const CHARACTER_STATE_FIELDS = ["injury", "resources", "location", "relations"] as const;
export type CharacterStateField = (typeof CHARACTER_STATE_FIELDS)[number];
export type NovelCharacterState = Record<CharacterStateField, string>;

/** 语言指纹：对话检测只需要这一部分 */
export interface NovelVoiceProfile {
  id: string;
  name: string;
  aliases: string[];
  /** 单句均长上限（字），null 表示不限 */
  maxSentenceChars: number | null;
  /** 单轮字数上限（字），null 表示使用默认值 */
  maxTurnChars: number | null;
  bannedWords: string[];
}

export interface NovelCharacter extends NovelVoiceProfile {
  /** 核心算盘（利益优先级） */
  goal: string;
  /** 缺陷 / 执念 */
  flaw: string;
  /** 高压应激反应 */
  stressResponse: string;
  catchphrases: string[];
  state: NovelCharacterState;
}

export interface NovelForeshadowing {
  id: string;
  title: string;
  detail: string;
  plantedChapter: number | null;
  status: ForeshadowingStatus;
  expectedChapter: number | null;
  resolvedChapter: number | null;
  /** 推进记录，每行一条 */
  progressNotes: string;
  characterIds: string[];
}

export interface NovelStyleAnchor {
  id: string;
  title: string;
  content: string;
  /** 风格要点 */
  notes: string;
}

export interface NovelProjectInfo {
  id: string;
  title: string;
  synopsis: string;
  /** 已写到第几章；用于计算伏笔是否超期 */
  currentChapter: number | null;
  rules: NovelRuleOverrides;
}

/** 作品设定全集 */
export interface NovelBible {
  project: NovelProjectInfo;
  characters: NovelCharacter[];
  foreshadowings: NovelForeshadowing[];
  styleAnchors: NovelStyleAnchor[];
}

/* ---------------------------------------------------------------- 对话指纹 */

export type DialogueIssueType =
  | "banned-word"
  | "long-turn"
  | "sentence-over-limit"
  | "bookish"
  | "convergence";

export interface DialogueIssue {
  id: string;
  type: DialogueIssueType;
  severity: LintSeverity;
  line: number;
  endLine?: number;
  column: number;
  characterId: string | null;
  characterName: string;
  match: string;
  snippet: string;
  advice: string;
}

export type DialogueAttribution = "tag" | "beat" | "context" | "none";

export interface DialogueTurn {
  line: number;
  endLine: number;
  column: number;
  characterId: string | null;
  attribution: DialogueAttribution;
  text: string;
  words: number;
}

export interface DialogueSpeakerStats {
  /** null 表示未能归属说话人的台词合计 */
  characterId: string | null;
  name: string;
  turns: number;
  sentences: number;
  words: number;
  avgSentenceChars: number;
  maxSentenceChars: number | null;
  longestTurnChars: number;
  maxTurnChars: number;
  questionRatio: number;
  exclamationRatio: number;
  ellipsisRatio: number;
  bannedHits: number;
  bookishHits: number;
  longTurnHits: number;
}

export interface DialogueConvergence {
  characterIds: [string, string];
  names: [string, string];
  avgDiff: number;
  questionDiff: number;
}

export interface DialogueReport {
  totalTurns: number;
  attributedTurns: number;
  speakers: DialogueSpeakerStats[];
  convergence: DialogueConvergence[];
  issues: DialogueIssue[];
  turns: DialogueTurn[];
}
