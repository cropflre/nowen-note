// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import { analyzeDialogue } from "./dialogue-engine.js";
import { parseMarkdownLines } from "./document.js";
import { lintLines } from "./lint-engine.js";
import type { DialogueReport, LintReport, NovelLine, NovelRuleOverrides, NovelVoiceProfile } from "./types.js";

export interface AnalyzeOptions {
  characters?: readonly NovelVoiceProfile[];
  rules?: NovelRuleOverrides | null;
  strictMode?: boolean;
}

export interface ChapterAnalysis {
  lint: LintReport;
  dialogue: DialogueReport;
}

/** 一次完成五维质检与对话指纹检测 */
export function analyzeLines(lines: readonly NovelLine[], options: AnalyzeOptions = {}): ChapterAnalysis {
  return {
    lint: lintLines(lines, options),
    dialogue: analyzeDialogue(lines, options),
  };
}

export function analyzeMarkdown(markdown: string, options: AnalyzeOptions = {}): ChapterAnalysis {
  return analyzeLines(parseMarkdownLines(markdown), options);
}
