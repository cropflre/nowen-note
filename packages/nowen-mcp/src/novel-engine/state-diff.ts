// 由 scripts/sync-novel-engine.mjs 从 backend/src/novel-studio/engine 生成，请勿手改。
import { findCharacter, findForeshadowing } from "./context-packer.js";
import {
  CHARACTER_STATE_FIELDS,
  FORESHADOWING_STATUSES,
  type CharacterStateField,
  type ForeshadowingStatus,
  type NovelBible,
  type NovelCharacterState,
} from "./types.js";

export interface CharacterStateUpdate {
  /** 角色 id、姓名或别名 */
  character: string;
  changes: Partial<NovelCharacterState>;
  reason?: string;
}

export interface NewForeshadowing {
  title: string;
  detail?: string;
  plantedChapter?: number;
  expectedChapter?: number;
  /** 关联角色的 id、姓名或别名 */
  characters?: string[];
}

export interface ForeshadowingUpdate {
  /** 伏笔 id 或标题 */
  foreshadowing: string;
  status: ForeshadowingStatus;
  note?: string;
}

/** 章末状态变更建议；AI 输出、人工勾选与 MCP 回写都用这一种结构。 */
export interface NovelStateDiff {
  chapter?: number;
  characterUpdates: CharacterStateUpdate[];
  newForeshadowings: NewForeshadowing[];
  foreshadowingUpdates: ForeshadowingUpdate[];
}

export interface PlannedCharacterChange {
  characterId: string;
  name: string;
  field: CharacterStateField;
  before: string;
  after: string;
  reason: string;
}

export interface PlannedForeshadowingChange {
  foreshadowingId: string;
  title: string;
  before: ForeshadowingStatus;
  after: ForeshadowingStatus;
  note: string;
}

export interface PlannedNewForeshadowing {
  title: string;
  detail: string;
  plantedChapter: number | null;
  expectedChapter: number | null;
  characterIds: string[];
  characterNames: string[];
}

export interface SkippedStateChange {
  kind: "character" | "foreshadowing" | "new-foreshadowing";
  reference: string;
  reason: string;
}

export interface StateDiffPlan {
  chapter: number | null;
  characterChanges: PlannedCharacterChange[];
  newForeshadowings: PlannedNewForeshadowing[];
  foreshadowingChanges: PlannedForeshadowingChange[];
  /** 找不到对象、没有变化或已存在的条目，不会写入 */
  skipped: SkippedStateChange[];
}

const MAX_ITEMS = 100;
const MAX_FIELD = 2000;

function asText(value: unknown, max = MAX_FIELD): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function asChapter(value: unknown): number | undefined {
  const number = typeof value === "string" && /^\d{1,6}$/.test(value.trim()) ? parseInt(value, 10) : value;
  return typeof number === "number" && number > 0 && number <= 100000 && Math.floor(number) === number ? number : undefined;
}

function asObjects(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      .slice(0, MAX_ITEMS)
    : [];
}

/** 把任意输入收敛成合法的状态变更；残缺条目直接丢弃。 */
export function normalizeStateDiff(input: unknown): NovelStateDiff {
  const source = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const diff: NovelStateDiff = { characterUpdates: [], newForeshadowings: [], foreshadowingUpdates: [] };
  const chapter = asChapter(source.chapter);
  if (chapter) diff.chapter = chapter;

  for (const item of asObjects(source.characterUpdates)) {
    const character = asText(item.character, 100);
    const raw = item.changes && typeof item.changes === "object" ? item.changes as Record<string, unknown> : {};
    const changes: Partial<NovelCharacterState> = {};
    // 空字符串有意义：表示伤势痊愈、资源清空
    for (const field of CHARACTER_STATE_FIELDS) if (typeof raw[field] === "string") changes[field] = asText(raw[field]);
    if (!character || Object.keys(changes).length === 0) continue;
    const reason = asText(item.reason, 500);
    diff.characterUpdates.push({ character, changes, ...(reason ? { reason } : {}) });
  }
  for (const item of asObjects(source.newForeshadowings)) {
    const title = asText(item.title, 120);
    if (!title) continue;
    const detail = asText(item.detail);
    const plantedChapter = asChapter(item.plantedChapter);
    const expectedChapter = asChapter(item.expectedChapter);
    const characters = Array.isArray(item.characters)
      ? item.characters.map((value) => asText(value, 100)).filter(Boolean).slice(0, 30)
      : [];
    diff.newForeshadowings.push({
      title,
      ...(detail ? { detail } : {}),
      ...(plantedChapter ? { plantedChapter } : {}),
      ...(expectedChapter ? { expectedChapter } : {}),
      ...(characters.length ? { characters } : {}),
    });
  }
  for (const item of asObjects(source.foreshadowingUpdates)) {
    const foreshadowing = asText(item.foreshadowing, 120);
    const status = FORESHADOWING_STATUSES.filter((value) => value === item.status)[0];
    if (!foreshadowing || !status) continue;
    const note = asText(item.note, 500);
    diff.foreshadowingUpdates.push({ foreshadowing, status, ...(note ? { note } : {}) });
  }
  return diff;
}

export function countStateChanges(diff: NovelStateDiff): number {
  return diff.characterUpdates.length + diff.newForeshadowings.length + diff.foreshadowingUpdates.length;
}

/** 从模型输出里取出 JSON 对象；允许外面包着代码块或前后有说明文字。 */
export function parseStateDiff(output: string): NovelStateDiff | null {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return normalizeStateDiff(JSON.parse(output.slice(start, end + 1)));
  } catch {
    return null;
  }
}

/** 对照当前设定算出真正会写入的内容，供确认界面与回写共用。 */
export function planStateDiff(bible: NovelBible, diff: NovelStateDiff): StateDiffPlan {
  const chapter = diff.chapter ?? null;
  const plan: StateDiffPlan = {
    chapter,
    characterChanges: [],
    newForeshadowings: [],
    foreshadowingChanges: [],
    skipped: [],
  };

  for (const update of diff.characterUpdates) {
    const character = findCharacter(bible.characters, update.character);
    if (!character) {
      plan.skipped.push({ kind: "character", reference: update.character, reason: "设定库里没有这个角色" });
      continue;
    }
    let changed = false;
    for (const field of CHARACTER_STATE_FIELDS) {
      const after = update.changes[field];
      if (after === undefined || after === character.state[field]) continue;
      changed = true;
      // 同一角色同一字段只保留最后一次建议
      plan.characterChanges = plan.characterChanges
        .filter((item) => item.characterId !== character.id || item.field !== field);
      plan.characterChanges.push({
        characterId: character.id,
        name: character.name,
        field,
        before: character.state[field],
        after,
        reason: update.reason || "",
      });
    }
    if (!changed) plan.skipped.push({ kind: "character", reference: character.name, reason: "状态没有变化" });
  }

  for (const item of diff.newForeshadowings) {
    if (findForeshadowing(bible.foreshadowings, item.title)
      || plan.newForeshadowings.some((planned) => planned.title === item.title)) {
      plan.skipped.push({ kind: "new-foreshadowing", reference: item.title, reason: "已有同名伏笔" });
      continue;
    }
    const characters = (item.characters || [])
      .map((reference) => findCharacter(bible.characters, reference))
      .filter((character, index, all) => character !== null && all.indexOf(character) === index);
    plan.newForeshadowings.push({
      title: item.title,
      detail: item.detail || "",
      plantedChapter: item.plantedChapter ?? chapter,
      expectedChapter: item.expectedChapter ?? null,
      characterIds: characters.map((character) => (character ? character.id : "")),
      characterNames: characters.map((character) => (character ? character.name : "")),
    });
  }

  for (const update of diff.foreshadowingUpdates) {
    const item = findForeshadowing(bible.foreshadowings, update.foreshadowing);
    if (!item) {
      plan.skipped.push({ kind: "foreshadowing", reference: update.foreshadowing, reason: "设定库里没有这条伏笔" });
      continue;
    }
    const note = update.note || "";
    if (item.status === update.status && (!note || item.progressNotes.indexOf(note) >= 0)) {
      plan.skipped.push({ kind: "foreshadowing", reference: item.title, reason: "状态没有变化" });
      continue;
    }
    plan.foreshadowingChanges = plan.foreshadowingChanges.filter((planned) => planned.foreshadowingId !== item.id);
    plan.foreshadowingChanges.push({
      foreshadowingId: item.id,
      title: item.title,
      before: item.status,
      after: update.status,
      note,
    });
  }
  return plan;
}

export function countPlannedChanges(plan: StateDiffPlan): number {
  return plan.characterChanges.length + plan.newForeshadowings.length + plan.foreshadowingChanges.length;
}

/** 推进记录按行追加：第 12 章 已推进：…… */
export function appendProgressNote(existing: string, label: string, chapter: number | null, note: string): string {
  const entry = `${chapter !== null ? `第 ${chapter} 章 ` : ""}${label}${note ? `：${note}` : ""}`;
  return existing.trim() ? `${existing.trim()}\n${entry}` : entry;
}
