import type Database from "better-sqlite3";
import type { CallAIOptions, ChatMessage } from "../services/ai-client.js";
import {
  analyzeLines,
  buildBeatSheetMessages,
  buildDraftMessages,
  buildPolishMessages,
  buildStateDiffMessages,
  countWords,
  linesToText,
  packContext,
  parseMarkdownLines,
  type NovelBible,
  type NovelLine,
  type NovelPromptMessages,
} from "./engine/index.js";
import { invalidInput, NovelStudioError } from "./errors.js";
import { NOVEL_LIMITS, type AiActionInput } from "./schemas.js";
import { containsEncryptedBlocks, NovelStudioService } from "./service.js";

/** 长章节逐字输出很慢，默认的 60 秒不够 */
const AI_TIMEOUT_MS = 5 * 60_000;
/** 多数兼容接口把单次输出限制在 8192，超过会直接报错；更长的章节由客户端分批。 */
const MAX_OUTPUT_TOKENS = 8000;
const MIN_OUTPUT_TOKENS = 4096;
/** 续写时只带结尾一段用于衔接 */
const CONTINUE_TAIL_CHARS = 3000;

const EMPTY_BIBLE: NovelBible = {
  project: { id: "", title: "", synopsis: "", currentChapter: null, rules: {} },
  characters: [],
  foreshadowings: [],
  styleAnchors: [],
};

export interface PreparedAiAction {
  messages: ChatMessage[];
  options: CallAIOptions;
}

function outputTokens(words: number): number {
  return Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, Math.ceil(words * 1.6) + 800));
}

function chapterLines(service: NovelStudioService, input: AiActionInput): NovelLine[] | null {
  if (input.noteId) service.assertNoteNotProtected(input.noteId);
  if (input.lines) return input.lines;
  if (input.markdown !== undefined) return parseMarkdownLines(input.markdown);
  return input.noteId ? service.readNote(input.noteId).lines : null;
}

/**
 * 组装四个写作动作的请求。
 *
 * 每次只有“系统提示词 + 一条用户消息”，不接受也不拼接任何历史对话；
 * deai_polish 由服务端现场质检，把带行号的问题清单直接注入，不信任客户端传来的结论。
 */
export function prepareAiAction(db: Database.Database, userId: string, input: AiActionInput): PreparedAiAction {
  const service = new NovelStudioService(db, userId);
  const loaded = input.projectId ? service.loadBible(input.projectId) : null;
  const bible = loaded ? loaded.bible : EMPTY_BIBLE;
  const template = loaded ? loaded.project.prompts : null;
  const lines = chapterLines(service, input);

  if (lines && containsEncryptedBlocks(linesToText(lines), "markdown")) {
    throw new NovelStudioError(403, "PROTECTED_DOCUMENT", "正文包含加密内容，不能交给 AI 处理");
  }

  const finish = (prompt: NovelPromptMessages, temperature: number, words: number): PreparedAiAction => ({
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    options: { temperature, max_tokens: outputTokens(words), timeout_ms: AI_TIMEOUT_MS },
  });

  if (input.action === "beat_sheet" || input.action === "draft") {
    const contextMarkdown = packContext(bible, input.context).markdown;
    if (!loaded && !input.context?.intent && !input.beats && !input.instruction) {
      throw invalidInput("请先填写本章意图，或选择一部作品");
    }
    if (input.action === "beat_sheet") {
      return finish(buildBeatSheetMessages({ template, contextMarkdown, instruction: input.instruction }), 0.8, 1500);
    }
    const written = input.continueFromText && lines ? linesToText(lines).trim().slice(-CONTINUE_TAIL_CHARS) : "";
    return finish(buildDraftMessages({
      template,
      contextMarkdown,
      beats: input.beats,
      previousText: written,
      targetWords: input.targetWords ?? null,
      instruction: input.instruction,
    }), 0.85, input.targetWords ?? 3000);
  }

  if (!lines || !lines.some((line) => line.kind === "prose")) throw invalidInput("没有可处理的正文");
  const range = input.range ?? null;
  if (range && (range.endLine < range.startLine || range.endLine > lines.length)) throw invalidInput("行号区间无效");
  const scoped = range ? lines.slice(range.startLine - 1, range.endLine) : lines;
  const scopedText = linesToText(scoped);
  if (scopedText.length > NOVEL_LIMITS.aiChars) {
    throw new NovelStudioError(413, "CONTENT_TOO_LARGE", `单次最多处理 ${NOVEL_LIMITS.aiChars} 字，请分段处理`);
  }

  if (input.action === "deai_polish") {
    const analysis = analyzeLines(lines, {
      characters: bible.characters,
      rules: loaded ? bible.project.rules : input.rules,
      strictMode: input.strictMode,
    });
    return finish(buildPolishMessages({
      template,
      lines,
      analysis,
      range,
      styleAnchors: bible.styleAnchors,
      instruction: input.instruction,
    }), 0.3, countWords(scopedText));
  }

  return finish(buildStateDiffMessages({
    template,
    text: scopedText,
    chapter: input.context?.chapterNumber ?? null,
    bible,
    instruction: input.instruction,
  }), 0.1, 2000);
}
