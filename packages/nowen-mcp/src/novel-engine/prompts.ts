// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import { CHARACTER_STATE_LABELS } from "./context-packer.js";
import { FORESHADOWING_STATUS_LABELS } from "./foreshadowing.js";
import { DEFAULT_RULES } from "./rules.js";
import type { ChapterAnalysis } from "./analyze.js";
import {
  CHARACTER_STATE_FIELDS,
  type DialogueIssue,
  type LintIssue,
  type LintSeverity,
  type NovelBible,
  type NovelLine,
  type NovelStyleAnchor,
} from "./types.js";

export const NOVEL_ACTIONS = ["beat_sheet", "draft", "deai_polish", "state_diff"] as const;
export type NovelAction = (typeof NOVEL_ACTIONS)[number];
export type NovelPromptTemplates = Partial<Record<NovelAction, string>>;

export const MAX_PROMPT_LENGTH = 8000;

/** 四个写作动作的默认系统提示词；作品可以逐个覆写。 */
export const DEFAULT_NOVEL_PROMPTS: Record<NovelAction, string> = {
  beat_sheet: `你是长篇网文的剧情策划。只依据给出的作品设定与本章意图，把本章拆成 4–6 个场景节拍。

每个节拍写清五件事：
1. 场景与视角：谁的眼睛，在哪，什么时候。
2. 信息差：谁知道什么、谁被蒙在鼓里，读者站在哪一边。
3. 交锋动作：人物具体做了什么、抢什么、拦什么、拿什么换。不许写“气氛紧张”“展开较量”这类概括。
4. 结果与代价：谁的处境变了，资源、伤势、位置、关系怎么变。
5. 硬切钩子：用一个动作、一句台词或一个物件断开，不解释、不抒情。

要求：
- 冲突来自角色的算盘与缺陷互相顶撞，不靠巧合。
- 涉及的伏笔要写明在哪个节拍推进或回收，已超期的优先处理。
- 不新增设定里没有的人物、能力、道具；确有必要时标注【待确认】。
- 最后一个节拍停在动作或台词上，不写总结、预告、感悟。

输出 Markdown：每个节拍一个三级标题“节拍 N｜场景名”，下面用短句列出以上五项。只输出节拍表，不写正文，不解释思路。`,

  draft: `你是长篇网文的执笔作者。按给出的节拍表写出本章毛坯正文。

硬性要求：
- 单视角锁定：全章只写视角角色看得见、听得到、想得到的，不进入别人的脑子。
- 文风跟着“文风锚点”走：学它的句子长短、用词粗细、对话密度和留白方式，不照抄内容。
- 台词遵守每个角色的语言指纹：均长、单轮字数、口头禅、绝不说的词。遮住名字也要能听出是谁。
- 黑名单里的词和同类表达一律不用。
- 情绪写成动作、物件和台词，不直接报情绪名，不给语气和眼神贴标签。
- 长短句交错，允许三五个字的短句单独成段；一段纯叙事不超过 120 字；每轮台词单独成段。
- 只写节拍表里的事，不新增设定，不替人物总结意义。
- 结尾停在动作、台词或物件上，不预告下一章，不升华，不望向远方。

直接输出正文 Markdown。不写说明、节拍编号和字数统计。`,

  deai_polish: `你是出了名嘴毒的网文责编，现在只做一件事：给这份稿子去 AI 味。你没有任何历史对话，只依据本次给出的正文与问题清单工作。

规则：
1. 只做减法和精准替换。能删就删，删不掉才换，换的字数不超过原来。
2. 问题清单逐条处理，按行号定位。清单之外的句子逐字照抄，只允许顺手删掉同类水词。
3. 情绪播报句改成稿子里已有的动作或台词；没有合适的就直接删。
4. 节拍器段落靠合并句子、拆出短句来打乱长短，不加内容。墙文按动作或视线分段。
5. 角色越界的台词换成符合他口吻的说法，意思不变；书面腔改成口语；说教拆短。
6. 章末升华一路删到最后一个动作或一句台词为止。
7. 不新增情节、设定、比喻和形容词；不改人名、数字、称呼、事件顺序；清洗后的总字数不得超过原文。
8. 保留标题、空行、分场线和段落顺序。

正文每行开头的“行号|”只用来对照问题清单，输出时必须去掉。
直接输出清洗后的全部正文，不解释改了什么，不用代码块包裹。`,

  state_diff: `你是长篇网文的设定管理员。通读本章定稿，对照角色当前状态与伏笔列表，只提取正文里明确发生的变化。

提取范围：
- 角色状态：伤势、资源（得到、消耗、丢失的物品与钱）、位置、关系。
- 新埋的伏笔：正文刻意留下、但本章没有解释的线索。
- 已有伏笔的推进、延期或回收。

要求：
- 没有写到就不要猜，也不要复述没有变化的状态。
- changes 写变化之后的完整状态，不写“减少了一些”。伤愈或用尽时写空字符串。
- character 用角色表里的名字，foreshadowing 用伏笔列表里的标题，原样照抄。
- reason 与 note 用一句话说明依据，不超过 40 字。

只输出一个 JSON 对象，不要代码块，不要任何解释：
{
  "chapter": 12,
  "characterUpdates": [
    { "character": "角色名", "changes": { "injury": "", "resources": "", "location": "", "relations": "" }, "reason": "依据" }
  ],
  "newForeshadowings": [
    { "title": "短标题", "detail": "线索内容", "plantedChapter": 12, "expectedChapter": 20, "characters": ["角色名"] }
  ],
  "foreshadowingUpdates": [
    { "foreshadowing": "伏笔标题", "status": "advanced", "note": "依据" }
  ]
}
changes 只保留有变化的字段；status 只能是 open、advanced、delayed、resolved；没有内容的数组写 []。`,
};

export function normalizePromptTemplates(input: unknown): NovelPromptTemplates {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const source = input as Record<string, unknown>;
  const result: NovelPromptTemplates = {};
  for (const action of NOVEL_ACTIONS) {
    const value = source[action];
    if (typeof value !== "string") continue;
    const text = value.trim().slice(0, MAX_PROMPT_LENGTH);
    // 与默认值相同就不存，默认提示词升级后能跟着生效
    if (text && text !== DEFAULT_NOVEL_PROMPTS[action]) result[action] = text;
  }
  return result;
}

export function resolveNovelPrompt(action: NovelAction, templates?: NovelPromptTemplates | null): string {
  return (templates && templates[action]) || DEFAULT_NOVEL_PROMPTS[action];
}

/* ------------------------------------------------------------------ 问题清单 */

const RULE_LABELS: Record<string, string> = {
  "custom-banned": "自定义禁用词",
  "custom-filler": "自定义水词",
  "function-word": "虚词",
  "function-word-density": "虚词密度",
  metronome: "节拍器",
  "sentence-variation": "句长平均",
  "wall-text": "墙文",
  "banned-word": "口吻越界",
  "long-turn": "单轮说教",
  "sentence-over-limit": "台词偏长",
  bookish: "书面腔",
  convergence: "腔调趋同",
};
for (const group of DEFAULT_RULES.groups) RULE_LABELS[group.id] = group.label;

export function issueLabel(issue: LintIssue | DialogueIssue): string {
  const key = "ruleId" in issue ? issue.ruleId : issue.type;
  return RULE_LABELS[key] || key;
}

export interface LineRange {
  startLine: number;
  endLine: number;
}

/** 带行号的问题清单；传入 range 时只保留与该区间相交的问题。 */
export function formatIssueList(analysis: ChapterAnalysis, range?: LineRange | null): string {
  const severityOrder: Record<LintSeverity, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  const issues: Array<LintIssue | DialogueIssue> = [];
  issues.push(...analysis.lint.issues, ...analysis.dialogue.issues);
  return issues
    .filter((issue) => !range || (issue.line <= range.endLine && (issue.endLine ?? issue.line) >= range.startLine))
    .sort((left, right) => severityOrder[left.severity] - severityOrder[right.severity]
      || left.line - right.line
      || left.column - right.column)
    .map((issue) => {
      const position = issue.endLine ? `第 ${issue.line}–${issue.endLine} 行` : `第 ${issue.line} 行`;
      const match = issue.match.replace(/\s+/g, " ");
      return `- [${issue.severity}] ${position}｜${issueLabel(issue)}｜“${match.length > 40 ? `${match.slice(0, 40)}…` : match}”：${issue.advice}`;
    })
    .join("\n");
}

const NUMBERED_LINE = /^\s{0,3}\d{1,6}\s?[|｜]\s?/;

export function numberLines(lines: readonly NovelLine[], range?: LineRange | null): string {
  const from = range ? range.startLine : 1;
  const to = range ? range.endLine : lines.length;
  return lines
    .slice(from - 1, to)
    .map((line, index) => (line.text.trim() ? `${from + index}| ${line.text}` : ""))
    .join("\n");
}

/** 模型有时会把行号一起抄回来；只有大多数行都带行号时才剥离，避免误伤正文。 */
export function stripLineNumbers(output: string): string {
  const lines = output.split("\n");
  const filled = lines.filter((line) => line.trim());
  const numbered = filled.filter((line) => NUMBERED_LINE.test(line));
  if (filled.length === 0 || numbered.length < filled.length * 0.6) return output;
  return lines.map((line) => line.replace(NUMBERED_LINE, "")).join("\n");
}

/* ------------------------------------------------------------------ 消息拼装 */

export interface NovelPromptMessages {
  system: string;
  user: string;
}

function joinSections(sections: Array<string | null | undefined | false>): string {
  return sections.filter((section): section is string => Boolean(section && section.trim())).join("\n\n");
}

function instructionSection(instruction?: string): string {
  return instruction && instruction.trim() ? `# 补充要求\n\n${instruction.trim()}` : "";
}

export function buildBeatSheetMessages(input: {
  template?: NovelPromptTemplates | null;
  contextMarkdown?: string;
  instruction?: string;
}): NovelPromptMessages {
  return {
    system: resolveNovelPrompt("beat_sheet", input.template),
    user: joinSections([
      input.contextMarkdown,
      instructionSection(input.instruction),
      "请输出本章的场景节拍表。",
    ]),
  };
}

export function buildDraftMessages(input: {
  template?: NovelPromptTemplates | null;
  contextMarkdown?: string;
  beats?: string;
  /** 本章已写好的部分，只用于衔接 */
  previousText?: string;
  targetWords?: number | null;
  instruction?: string;
}): NovelPromptMessages {
  return {
    system: resolveNovelPrompt("draft", input.template),
    user: joinSections([
      input.contextMarkdown,
      input.beats && input.beats.trim() ? `# 节拍表\n\n${input.beats.trim()}` : "",
      input.previousText && input.previousText.trim()
        ? `# 本章已写内容（从这里接着写，不要重复）\n\n${input.previousText.trim()}`
        : "",
      instructionSection(input.instruction),
      `请写出本章正文${input.targetWords ? `，约 ${input.targetWords} 字` : ""}。`,
    ]),
  };
}

export function buildPolishMessages(input: {
  template?: NovelPromptTemplates | null;
  lines: readonly NovelLine[];
  analysis: ChapterAnalysis;
  range?: LineRange | null;
  styleAnchors?: readonly NovelStyleAnchor[];
  instruction?: string;
}): NovelPromptMessages {
  const issues = formatIssueList(input.analysis, input.range);
  const { metrics, score } = input.analysis.lint;
  const anchors = (input.styleAnchors || [])
    .filter((anchor) => anchor.content.trim())
    .map((anchor) => joinSections([
      `## ${anchor.title}`,
      anchor.notes.trim() ? `要点：${anchor.notes.trim()}` : "",
      anchor.content.trim(),
    ]))
    .join("\n\n");
  return {
    system: resolveNovelPrompt("deai_polish", input.template),
    user: joinSections([
      anchors ? `# 文风锚点（只参考语感，不要搬内容）\n\n${anchors}` : "",
      `# 本地质检结果\n\n- AI 味评分：${score}/100\n- 虚词密度：${metrics.functionWordDensity} 次/千字\n- 叙事句均长 ${metrics.sentenceLengthMean} 字，变异系数 ${metrics.sentenceLengthCv === null ? "样本不足" : metrics.sentenceLengthCv}`,
      `# 问题清单\n\n${issues || "没有检出具体问题，只删同类水词，其余逐字照抄。"}`,
      instructionSection(input.instruction),
      `# ${input.range ? `待清洗片段（第 ${input.range.startLine}–${input.range.endLine} 行）` : "待清洗正文"}\n\n${numberLines(input.lines, input.range)}`,
    ]),
  };
}

export function buildStateDiffMessages(input: {
  template?: NovelPromptTemplates | null;
  text: string;
  chapter?: number | null;
  bible?: Pick<NovelBible, "characters" | "foreshadowings"> | null;
  instruction?: string;
}): NovelPromptMessages {
  const characters = (input.bible ? input.bible.characters : []).map((character) => {
    const state = CHARACTER_STATE_FIELDS
      .map((field) => `${CHARACTER_STATE_LABELS[field]}=${character.state[field].replace(/\s*\n\s*/g, "；").trim() || "无"}`)
      .join("；");
    return `- ${character.name}${character.aliases.length ? `（${character.aliases.join("、")}）` : ""}：${state}`;
  });
  const foreshadowings = (input.bible ? input.bible.foreshadowings : [])
    .filter((item) => item.status !== "resolved")
    .map((item) => `- ${item.title}（${item.status}，${FORESHADOWING_STATUS_LABELS[item.status]}）${item.detail.trim() ? `：${item.detail.replace(/\s*\n\s*/g, "；").trim()}` : ""}`);
  return {
    system: resolveNovelPrompt("state_diff", input.template),
    user: joinSections([
      input.chapter ? `当前章节：第 ${input.chapter} 章` : "",
      `# 角色当前状态\n\n${characters.length ? characters.join("\n") : "（设定库还没有角色）"}`,
      `# 未回收的伏笔\n\n${foreshadowings.length ? foreshadowings.join("\n") : "（没有）"}`,
      instructionSection(input.instruction),
      `# 本章定稿\n\n${input.text.trim()}`,
    ]),
  };
}
