// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import { findOverdueForeshadowings, FORESHADOWING_STATUS_LABELS, parseChapterNumber } from "./foreshadowing.js";
import { DEFAULT_RULES, normalizeRuleOverrides, normalizeWordList } from "./rules.js";
import { estimateTokens } from "./text-utils.js";
import type {
  CharacterStateField,
  NovelBible,
  NovelCharacter,
  NovelForeshadowing,
  NovelStyleAnchor,
} from "./types.js";

export interface ContextPackRequest {
  chapterNumber?: number | null;
  chapterTitle?: string;
  /** 本章意图 */
  intent?: string;
  /** 视角角色（id、姓名或别名） */
  pov?: string;
  /** 出场角色（id、姓名或别名）；不传表示全部，空数组表示不带 */
  characters?: readonly string[];
  /** 涉及伏笔（id 或标题）；不传表示所有未回收的，空数组表示不带 */
  foreshadowings?: readonly string[];
  /** 文风锚点（id 或标题）；不传表示全部，空数组表示不带 */
  styleAnchors?: readonly string[];
  extraBannedWords?: readonly string[];
}

export interface ContextPackSection {
  key: "project" | "chapter" | "characters" | "foreshadowings" | "style" | "banned";
  title: string;
  markdown: string;
  tokens: number;
}

export interface ContextPackJson {
  project: { title: string; synopsis?: string };
  chapter: { number?: number; title?: string; intent?: string; pov?: string };
  characters: Array<{
    name: string;
    aliases?: string[];
    goal?: string;
    flaw?: string;
    stressResponse?: string;
    voice: {
      maxSentenceChars?: number;
      maxTurnChars?: number;
      bannedWords?: string[];
      catchphrases?: string[];
    };
    state: Partial<Record<CharacterStateField, string>>;
  }>;
  foreshadowings: Array<{
    title: string;
    detail?: string;
    status: string;
    plantedChapter?: number;
    expectedChapter?: number;
    overdueBy?: number;
    progressNotes?: string;
    characters?: string[];
  }>;
  styleAnchors: Array<{ title: string; notes?: string; content: string }>;
  bannedWords: { custom: string[]; defaults: string[] };
}

export interface ContextPack {
  markdown: string;
  json: ContextPackJson;
  tokenEstimate: number;
  sections: ContextPackSection[];
  /** 指定了却没找到的角色、伏笔或锚点 */
  missing: string[];
}

export const CHARACTER_STATE_LABELS: Record<CharacterStateField, string> = {
  injury: "伤势",
  resources: "资源",
  location: "位置",
  relations: "关系",
};

const STATE_ORDER: CharacterStateField[] = ["injury", "resources", "location", "relations"];

/** 去掉空字段，让 JSON 包不带噪音 */
function compact<T extends object>(value: T): T {
  const result = {} as T;
  for (const key of Object.keys(value) as Array<keyof T>) {
    const item = value[key];
    if (item === undefined || item === null || item === "") continue;
    if (Array.isArray(item) && item.length === 0) continue;
    result[key] = item;
  }
  return result;
}

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, "；").trim();
}

export function findCharacter(characters: readonly NovelCharacter[], reference: string): NovelCharacter | null {
  const key = reference.trim();
  if (!key) return null;
  return characters.filter((item) => item.id === key)[0]
    || characters.filter((item) => item.name === key)[0]
    || characters.filter((item) => item.aliases.indexOf(key) >= 0)[0]
    || null;
}

export function findForeshadowing(items: readonly NovelForeshadowing[], reference: string): NovelForeshadowing | null {
  const key = reference.trim();
  if (!key) return null;
  return items.filter((item) => item.id === key)[0] || items.filter((item) => item.title === key)[0] || null;
}

function findStyleAnchor(items: readonly NovelStyleAnchor[], reference: string): NovelStyleAnchor | null {
  const key = reference.trim();
  return items.filter((item) => item.id === key)[0] || items.filter((item) => item.title === key)[0] || null;
}

/** 保持设定库里的顺序，重复引用只保留一份，因此同样的输入总是得到同样的输出。 */
function select<T>(
  items: readonly T[],
  references: readonly string[] | undefined,
  find: (items: readonly T[], reference: string) => T | null,
  fallback: (item: T) => boolean,
  missing: string[],
): T[] {
  if (!references) return items.filter(fallback);
  const picked: T[] = [];
  for (const reference of references) {
    const item = find(items, reference);
    if (!item) missing.push(reference);
    else if (picked.indexOf(item) < 0) picked.push(item);
  }
  return items.filter((item) => picked.indexOf(item) >= 0);
}

function characterMarkdown(character: NovelCharacter): string {
  const lines = [`### ${character.name}${character.aliases.length ? `（${character.aliases.join("、")}）` : ""}`];
  const push = (label: string, value: string) => {
    if (value.trim()) lines.push(`- ${label}：${oneLine(value)}`);
  };
  push("算盘", character.goal);
  push("缺陷", character.flaw);
  push("高压反应", character.stressResponse);
  const voice: string[] = [];
  if (character.maxSentenceChars !== null) voice.push(`单句均长 ≤${character.maxSentenceChars} 字`);
  if (character.maxTurnChars !== null) voice.push(`单轮 ≤${character.maxTurnChars} 字`);
  if (character.catchphrases.length) voice.push(`口头禅 ${character.catchphrases.join("、")}`);
  if (character.bannedWords.length) voice.push(`绝不说 ${character.bannedWords.join("、")}`);
  push("语言指纹", voice.join("；"));
  push("当前状态", STATE_ORDER
    .filter((field) => character.state[field].trim())
    .map((field) => `${CHARACTER_STATE_LABELS[field]} ${oneLine(character.state[field])}`)
    .join("；"));
  return lines.join("\n");
}

/** 拼装写作上下文包：只带勾选的设定，字段为空就不输出，顺序固定。 */
export function packContext(bible: NovelBible, request: ContextPackRequest = {}): ContextPack {
  const missing: string[] = [];
  const { project } = bible;
  const chapterNumber = request.chapterNumber ?? null;
  const characters = select(bible.characters, request.characters, findCharacter, () => true, missing);
  const foreshadowings = select(
    bible.foreshadowings,
    request.foreshadowings,
    findForeshadowing,
    (item) => item.status !== "resolved",
    missing,
  );
  const anchors = select(bible.styleAnchors, request.styleAnchors, findStyleAnchor, () => true, missing);
  const povCharacter = request.pov ? findCharacter(bible.characters, request.pov) : null;
  const pov = povCharacter ? povCharacter.name : (request.pov || "").trim();
  const overdue = findOverdueForeshadowings(foreshadowings, chapterNumber ?? project.currentChapter);
  const overdueBy = (item: NovelForeshadowing) => {
    const alert = overdue.filter((entry) => entry.item === item)[0];
    return alert ? alert.overdueBy : 0;
  };
  const characterName = (id: string) => {
    const found = bible.characters.filter((item) => item.id === id)[0];
    return found ? found.name : "";
  };
  const rules = normalizeRuleOverrides(project.rules);
  const customBanned = normalizeWordList((rules.bannedWords || [])
    .concat(rules.fillerWords || [])
    .concat((request.extraBannedWords || []).slice()));
  const ignored = rules.ignoredWords || [];
  const defaultBanned = DEFAULT_RULES.promptBlacklist
    .filter((entry) => !ignored.some((word) => entry.indexOf(word) >= 0));
  const intent = (request.intent || "").trim();
  const chapterTitle = (request.chapterTitle || "").trim();
  // 标题本身就是“第 12 章 夜雨”时不再重复报章节号
  const numbered = chapterNumber !== null && parseChapterNumber(chapterTitle) !== chapterNumber;

  const sections: ContextPackSection[] = [];
  const addSection = (key: ContextPackSection["key"], title: string, body: string) => {
    if (!body.trim()) return;
    const markdown = `## ${title}\n\n${body.trim()}`;
    sections.push({ key, title, markdown, tokens: estimateTokens(markdown) });
  };

  addSection("project", "作品", [project.title ? `《${project.title}》` : "", project.synopsis.trim()].filter(Boolean).join("\n\n"));
  addSection("chapter", "本章", [
    chapterNumber !== null || chapterTitle
      ? `- 章节：${[numbered ? `第 ${chapterNumber} 章` : "", chapterTitle].filter(Boolean).join(" ")}`
      : "",
    pov ? `- 视角：${pov}（全章锁定）` : "",
    intent ? `- 意图：${oneLine(intent)}` : "",
  ].filter(Boolean).join("\n"));
  addSection("characters", "出场角色", characters.map(characterMarkdown).join("\n\n"));
  addSection("foreshadowings", "涉及伏笔", foreshadowings.map((item) => {
    const facts = [
      FORESHADOWING_STATUS_LABELS[item.status],
      item.plantedChapter !== null ? `埋于第 ${item.plantedChapter} 章` : "",
      item.expectedChapter !== null ? `预计第 ${item.expectedChapter} 章回收` : "",
      overdueBy(item) > 0 ? `已超期 ${overdueBy(item)} 章` : "",
    ].filter(Boolean).join("，");
    const related = item.characterIds.map(characterName).filter(Boolean).join("、");
    const details = [
      item.detail.trim() ? `  - ${oneLine(item.detail)}` : "",
      related ? `  - 关联角色：${related}` : "",
      item.progressNotes.trim() ? `  - 进展：${oneLine(item.progressNotes)}` : "",
    ].filter(Boolean);
    return [`- **${item.title}**（${facts}）`].concat(details).join("\n");
  }).join("\n"));
  addSection("style", "文风锚点", anchors.map((anchor) => [
    `### ${anchor.title}`,
    anchor.notes.trim() ? `要点：${oneLine(anchor.notes)}` : "",
    anchor.content.trim(),
  ].filter(Boolean).join("\n\n")).join("\n\n"));
  addSection("banned", "禁词黑名单", [
    customBanned.length ? `- 本作品：${customBanned.join("、")}` : "",
    defaultBanned.length ? `- 通用：${defaultBanned.join("、")}` : "",
  ].filter(Boolean).join("\n"));

  const markdown = `# 写作上下文包\n\n${sections.map((section) => section.markdown).join("\n\n")}\n`;
  return {
    markdown,
    json: {
      project: compact({ title: project.title, synopsis: project.synopsis.trim() }),
      chapter: compact({
        number: chapterNumber === null ? undefined : chapterNumber,
        title: chapterTitle,
        intent,
        pov,
      }),
      characters: characters.map((character) => ({
        ...compact({
          name: character.name,
          aliases: character.aliases,
          goal: character.goal.trim(),
          flaw: character.flaw.trim(),
          stressResponse: character.stressResponse.trim(),
        }),
        voice: compact({
          maxSentenceChars: character.maxSentenceChars ?? undefined,
          maxTurnChars: character.maxTurnChars ?? undefined,
          bannedWords: character.bannedWords,
          catchphrases: character.catchphrases,
        }),
        state: compact({
          injury: character.state.injury.trim(),
          resources: character.state.resources.trim(),
          location: character.state.location.trim(),
          relations: character.state.relations.trim(),
        }),
      })),
      foreshadowings: foreshadowings.map((item) => compact({
        title: item.title,
        detail: item.detail.trim(),
        status: item.status,
        plantedChapter: item.plantedChapter ?? undefined,
        expectedChapter: item.expectedChapter ?? undefined,
        overdueBy: overdueBy(item) || undefined,
        progressNotes: item.progressNotes.trim(),
        characters: item.characterIds.map(characterName).filter(Boolean),
      })),
      styleAnchors: anchors.map((anchor) => ({
        ...compact({ title: anchor.title, notes: anchor.notes.trim() }),
        content: anchor.content.trim(),
      })),
      bannedWords: { custom: customBanned, defaults: defaultBanned },
    },
    tokenEstimate: estimateTokens(markdown),
    sections,
    missing,
  };
}
