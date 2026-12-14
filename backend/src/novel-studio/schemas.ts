import { z } from "zod";
import {
  FORESHADOWING_STATUSES,
  normalizePromptTemplates,
  normalizeRuleOverrides,
  normalizeWordList,
  NOVEL_ACTIONS,
} from "./engine/index.js";
import { invalidInput } from "./errors.js";

/** 单部作品的容量上限，防止导入超大文件拖垮列表与提示词 */
export const NOVEL_LIMITS = {
  characters: 300,
  foreshadowings: 1000,
  styleAnchors: 2,
  /** 单次质检的正文上限（字符） */
  lintChars: 500_000,
  /** 单次送入 AI 的正文上限（字符），更长的章节由客户端按行区间分批 */
  aiChars: 40_000,
} as const;

const id = z.string().trim().min(1).max(128);
const text = (max: number) => z.string().trim().max(max);
const chapter = z.number().int().min(1).max(100_000);
const words = (max: number) => z.array(z.string().max(200)).max(1000).transform((value) => normalizeWordList(value, max));
const jsonObject = z.record(z.string(), z.unknown());
const rules = jsonObject.transform((value) => normalizeRuleOverrides(value));
const prompts = jsonObject.transform((value) => normalizePromptTemplates(value));

const projectFields = {
  title: text(120).min(1),
  synopsis: text(4000),
  notebookId: id.nullable(),
  tagId: id.nullable(),
  currentChapter: chapter.nullable(),
  rules,
  prompts,
};

export const createProjectSchema = z.object({
  ...projectFields,
  workspaceId: z.string().trim().max(128).nullable(),
}).partial().required({ title: true }).strict();

export const updateProjectSchema = z.object(projectFields).partial().strict();

const characterFields = {
  name: text(60).min(1),
  aliases: words(30),
  goal: text(2000),
  flaw: text(2000),
  stressResponse: text(2000),
  maxSentenceChars: z.number().int().min(1).max(500).nullable(),
  maxTurnChars: z.number().int().min(1).max(5000).nullable(),
  bannedWords: words(200),
  catchphrases: words(50),
  state: z.object({
    injury: text(2000),
    resources: text(2000),
    location: text(2000),
    relations: text(2000),
  }).partial().strict(),
};

export const updateCharacterSchema = z.object(characterFields).partial().strict();
export const createCharacterSchema = updateCharacterSchema.required({ name: true });

const foreshadowingFields = {
  title: text(120).min(1),
  detail: text(4000),
  plantedChapter: chapter.nullable(),
  status: z.enum(FORESHADOWING_STATUSES),
  expectedChapter: chapter.nullable(),
  resolvedChapter: chapter.nullable(),
  progressNotes: text(8000),
  /** 角色 id、姓名或别名 */
  characterIds: z.array(z.string().trim().min(1).max(128)).max(50),
};

export const updateForeshadowingSchema = z.object(foreshadowingFields).partial().strict();
export const createForeshadowingSchema = updateForeshadowingSchema.required({ title: true });

export const foreshadowingStatusSchema = z.object({
  status: z.enum(FORESHADOWING_STATUSES),
  chapter: chapter.nullable().optional(),
  note: text(500).optional(),
}).strict();

const anchorFields = {
  title: text(80).min(1),
  content: text(3000).min(1),
  notes: text(1000),
};

export const updateStyleAnchorSchema = z.object(anchorFields).partial().strict();
export const createStyleAnchorSchema = updateStyleAnchorSchema.required({ title: true, content: true });

/* ------------------------------------------------------------------ 导入导出 */

export const NOVEL_BUNDLE_FORMAT = "nowen-novel-bible";

/** 导出文件里用角色名关联伏笔，换一个账号或服务器导入也能对上。 */
export const bundleSchema = z.object({
  format: z.literal(NOVEL_BUNDLE_FORMAT),
  version: z.literal(1),
  exportedAt: z.string().max(64).optional(),
  project: z.object({
    title: projectFields.title,
    synopsis: projectFields.synopsis,
    currentChapter: projectFields.currentChapter,
    rules: projectFields.rules,
    prompts: projectFields.prompts,
  }).partial().required({ title: true }),
  characters: z.array(createCharacterSchema).max(NOVEL_LIMITS.characters).default([]),
  foreshadowings: z.array(
    updateForeshadowingSchema.omit({ characterIds: true })
      .extend({ characters: z.array(text(60)).max(50).optional() })
      .required({ title: true }),
  ).max(NOVEL_LIMITS.foreshadowings).default([]),
  styleAnchors: z.array(createStyleAnchorSchema).max(NOVEL_LIMITS.styleAnchors).default([]),
});
export type NovelBundle = z.infer<typeof bundleSchema>;

export const importNewProjectSchema = z.object({
  bundle: bundleSchema,
  title: projectFields.title.optional(),
  workspaceId: z.string().trim().max(128).nullable().optional(),
  notebookId: id.nullable().optional(),
  tagId: id.nullable().optional(),
}).strict();

export const importIntoProjectSchema = z.object({
  bundle: bundleSchema,
  /** merge：同名覆盖、其余保留；replace：先清空角色、伏笔与锚点 */
  mode: z.enum(["merge", "replace"]).default("merge"),
}).strict();

/* ------------------------------------------------------------------ 上下文包、质检、回写、AI */

const references = z.array(z.string().trim().min(1).max(128)).max(NOVEL_LIMITS.foreshadowings);

export const contextPackSchema = z.object({
  chapterNumber: chapter.nullable(),
  chapterTitle: text(200),
  intent: text(4000),
  pov: text(128),
  characters: references,
  foreshadowings: references,
  styleAnchors: references,
  extraBannedWords: words(200),
}).partial().strict();

export const lintSchema = z.object({
  markdown: z.string().max(NOVEL_LIMITS.lintChars).optional(),
  noteId: id.optional(),
  projectId: id.optional(),
  strictMode: z.boolean().optional(),
}).strict();

export const applyStateDiffSchema = z.object({
  diff: jsonObject,
  confirmed: z.boolean().optional(),
  expectedRevision: z.number().int().min(1).optional(),
}).strict();

const lineKind = z.enum(["prose", "blank", "heading", "code", "comment", "frontmatter", "divider"]);

/** 严格模式：不接受 messages / history 之类的字段，四个动作都没有历史上下文。 */
export const aiActionSchema = z.object({
  action: z.enum(NOVEL_ACTIONS),
  projectId: id.optional(),
  noteId: id.optional(),
  /** 编辑器里尚未保存的正文；与 noteId 同时传时以它为准 */
  lines: z.array(z.object({ text: z.string().max(NOVEL_LIMITS.aiChars), kind: lineKind }).strict()).max(20_000).optional(),
  markdown: z.string().max(NOVEL_LIMITS.lintChars).optional(),
  range: z.object({ startLine: z.number().int().min(1), endLine: z.number().int().min(1) }).strict().optional(),
  context: contextPackSchema.optional(),
  beats: text(20_000).optional(),
  targetWords: z.number().int().min(100).max(20_000).optional(),
  /** 从编辑器已有正文接着写 */
  continueFromText: z.boolean().optional(),
  instruction: text(2000).optional(),
  strictMode: z.boolean().optional(),
  /** 没有关联作品时，客户端保存在本机的质检规则；有作品时以作品的为准 */
  rules: rules.optional(),
}).strict();

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type CharacterInput = z.infer<typeof updateCharacterSchema>;
export type ForeshadowingInput = z.infer<typeof updateForeshadowingSchema>;
export type ForeshadowingStatusInput = z.infer<typeof foreshadowingStatusSchema>;
export type StyleAnchorInput = z.infer<typeof updateStyleAnchorSchema>;
export type LintInput = z.infer<typeof lintSchema>;
export type AiActionInput = z.infer<typeof aiActionSchema>;

/** 校验失败只报字段路径，不回显用户提交的内容。 */
export function parseInput<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const path = issue && issue.path.length > 0 ? issue.path.join(".") : "请求体";
  throw invalidInput(`参数无效：${path}`);
}
