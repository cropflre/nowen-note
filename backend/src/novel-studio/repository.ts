import crypto from "node:crypto";
import type Database from "better-sqlite3";
import {
  normalizePromptTemplates,
  normalizeRuleOverrides,
  normalizeWordList,
  type ForeshadowingStatus,
  type NovelBible,
  type NovelCharacter,
  type NovelForeshadowing,
  type NovelPromptTemplates,
  type NovelRuleOverrides,
  type NovelStyleAnchor,
} from "./engine/index.js";

export interface NovelProject {
  id: string;
  userId: string;
  workspaceId: string | null;
  notebookId: string | null;
  tagId: string | null;
  title: string;
  synopsis: string;
  currentChapter: number | null;
  rules: NovelRuleOverrides;
  prompts: NovelPromptTemplates;
  /** 任何设定改动都会递增 */
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface NovelProjectCounts {
  characters: number;
  foreshadowings: number;
  /** 按作品当前章节计算的超期未回收伏笔 */
  overdue: number;
  styleAnchors: number;
}

interface ProjectRow extends Omit<NovelProject, "rules" | "prompts"> {
  rulesJson: string;
  promptsJson: string;
}

interface CharacterRow {
  id: string;
  name: string;
  aliasesJson: string;
  goal: string;
  flaw: string;
  stressResponse: string;
  maxSentenceChars: number | null;
  maxTurnChars: number | null;
  bannedWordsJson: string;
  catchphrasesJson: string;
  injury: string;
  resources: string;
  location: string;
  relations: string;
}

interface ForeshadowingRow extends Omit<NovelForeshadowing, "characterIds" | "status"> {
  status: ForeshadowingStatus;
  characterIdsJson: string;
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function toProject(row: ProjectRow): NovelProject {
  const { rulesJson, promptsJson, ...rest } = row;
  return {
    ...rest,
    rules: normalizeRuleOverrides(parseJson(rulesJson)),
    prompts: normalizePromptTemplates(parseJson(promptsJson)),
  };
}

function toCharacter(row: CharacterRow): NovelCharacter {
  return {
    id: row.id,
    name: row.name,
    aliases: normalizeWordList(parseJson(row.aliasesJson)),
    goal: row.goal,
    flaw: row.flaw,
    stressResponse: row.stressResponse,
    maxSentenceChars: row.maxSentenceChars,
    maxTurnChars: row.maxTurnChars,
    bannedWords: normalizeWordList(parseJson(row.bannedWordsJson)),
    catchphrases: normalizeWordList(parseJson(row.catchphrasesJson)),
    state: { injury: row.injury, resources: row.resources, location: row.location, relations: row.relations },
  };
}

function toForeshadowing(row: ForeshadowingRow): NovelForeshadowing {
  const { characterIdsJson, ...rest } = row;
  const ids = parseJson(characterIdsJson);
  return { ...rest, characterIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [] };
}

/** 只负责读写，不做权限判断；权限在 NovelStudioService。 */
export class NovelStudioRepository {
  constructor(private readonly db: Database.Database) {}

  transaction<T>(run: () => T): T {
    return this.db.transaction(run)();
  }

  /* ---- 作品 ---- */

  getProject(id: string): NovelProject | null {
    const row = this.db.prepare("SELECT * FROM novel_projects WHERE id = ?").get(id) as ProjectRow | undefined;
    return row ? toProject(row) : null;
  }

  listPersonal(userId: string): NovelProject[] {
    return (this.db.prepare(
      "SELECT * FROM novel_projects WHERE userId = ? AND workspaceId IS NULL ORDER BY updatedAt DESC, rowid DESC",
    ).all(userId) as ProjectRow[]).map(toProject);
  }

  listWorkspace(workspaceId: string): NovelProject[] {
    return (this.db.prepare(
      "SELECT * FROM novel_projects WHERE workspaceId = ? ORDER BY updatedAt DESC, rowid DESC",
    ).all(workspaceId) as ProjectRow[]).map(toProject);
  }

  listByNotebooks(notebookIds: readonly string[]): NovelProject[] {
    if (notebookIds.length === 0) return [];
    return (this.db.prepare(
      "SELECT * FROM novel_projects WHERE notebookId IN (SELECT value FROM json_each(?)) ORDER BY updatedAt DESC, rowid DESC",
    ).all(JSON.stringify(notebookIds)) as ProjectRow[]).map(toProject);
  }

  insertProject(project: Omit<NovelProject, "id" | "revision" | "createdAt" | "updatedAt">): string {
    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO novel_projects (id, userId, workspaceId, notebookId, tagId, title, synopsis, currentChapter, rulesJson, promptsJson)
      VALUES (@id, @userId, @workspaceId, @notebookId, @tagId, @title, @synopsis, @currentChapter, @rulesJson, @promptsJson)
    `).run({
      id,
      userId: project.userId,
      workspaceId: project.workspaceId,
      notebookId: project.notebookId,
      tagId: project.tagId,
      title: project.title,
      synopsis: project.synopsis,
      currentChapter: project.currentChapter,
      rulesJson: JSON.stringify(project.rules),
      promptsJson: JSON.stringify(project.prompts),
    });
    return id;
  }

  updateProject(project: NovelProject): void {
    this.db.prepare(`
      UPDATE novel_projects
         SET notebookId = @notebookId, tagId = @tagId, title = @title, synopsis = @synopsis,
             currentChapter = @currentChapter, rulesJson = @rulesJson, promptsJson = @promptsJson
       WHERE id = @id
    `).run({
      id: project.id,
      notebookId: project.notebookId,
      tagId: project.tagId,
      title: project.title,
      synopsis: project.synopsis,
      currentChapter: project.currentChapter,
      rulesJson: JSON.stringify(project.rules),
      promptsJson: JSON.stringify(project.prompts),
    });
  }

  touchProject(id: string): void {
    this.db.prepare(
      "UPDATE novel_projects SET revision = revision + 1, updatedAt = datetime('now') WHERE id = ?",
    ).run(id);
  }

  deleteProject(id: string): void {
    this.db.prepare("DELETE FROM novel_projects WHERE id = ?").run(id);
  }

  /* ---- 设定 ---- */

  listCharacters(projectId: string): NovelCharacter[] {
    return (this.db.prepare(
      "SELECT * FROM novel_characters WHERE projectId = ? ORDER BY sortOrder, rowid",
    ).all(projectId) as CharacterRow[]).map(toCharacter);
  }

  listForeshadowings(projectId: string): NovelForeshadowing[] {
    return (this.db.prepare(`
      SELECT id, title, detail, plantedChapter, status, expectedChapter, resolvedChapter, progressNotes, characterIdsJson
        FROM novel_foreshadowings
       WHERE projectId = ?
       ORDER BY plantedChapter IS NULL, plantedChapter, rowid
    `).all(projectId) as ForeshadowingRow[]).map(toForeshadowing);
  }

  listStyleAnchors(projectId: string): NovelStyleAnchor[] {
    return this.db.prepare(
      "SELECT id, title, content, notes FROM novel_style_anchors WHERE projectId = ? ORDER BY createdAt, rowid",
    ).all(projectId) as NovelStyleAnchor[];
  }

  loadBible(project: NovelProject): NovelBible {
    return {
      project: {
        id: project.id,
        title: project.title,
        synopsis: project.synopsis,
        currentChapter: project.currentChapter,
        rules: project.rules,
      },
      characters: this.listCharacters(project.id),
      foreshadowings: this.listForeshadowings(project.id),
      styleAnchors: this.listStyleAnchors(project.id),
    };
  }

  /** 列表页要显示的数量，一次查完避免逐个作品读全集 */
  countSettings(projectIds: readonly string[]): Map<string, NovelProjectCounts> {
    const rows = this.db.prepare(`
      SELECT project.id,
             (SELECT COUNT(*) FROM novel_characters WHERE projectId = project.id) AS characters,
             (SELECT COUNT(*) FROM novel_foreshadowings WHERE projectId = project.id) AS foreshadowings,
             (SELECT COUNT(*) FROM novel_foreshadowings
               WHERE projectId = project.id AND status <> 'resolved'
                 AND expectedChapter < project.currentChapter) AS overdue,
             (SELECT COUNT(*) FROM novel_style_anchors WHERE projectId = project.id) AS styleAnchors
        FROM novel_projects project
       WHERE project.id IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify(projectIds)) as Array<NovelProjectCounts & { id: string }>;
    return new Map(rows.map(({ id, ...counts }) => [id, counts]));
  }

  insertCharacter(projectId: string, character: Omit<NovelCharacter, "id">): string {
    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO novel_characters (
        id, projectId, name, aliasesJson, goal, flaw, stressResponse, maxSentenceChars, maxTurnChars,
        bannedWordsJson, catchphrasesJson, injury, resources, location, relations, sortOrder
      ) VALUES (
        @id, @projectId, @name, @aliasesJson, @goal, @flaw, @stressResponse, @maxSentenceChars, @maxTurnChars,
        @bannedWordsJson, @catchphrasesJson, @injury, @resources, @location, @relations,
        (SELECT COALESCE(MAX(sortOrder), 0) + 1 FROM novel_characters WHERE projectId = @projectId)
      )
    `).run({ id, projectId, ...this.characterParams(character) });
    return id;
  }

  updateCharacter(character: NovelCharacter): void {
    this.db.prepare(`
      UPDATE novel_characters
         SET name = @name, aliasesJson = @aliasesJson, goal = @goal, flaw = @flaw, stressResponse = @stressResponse,
             maxSentenceChars = @maxSentenceChars, maxTurnChars = @maxTurnChars,
             bannedWordsJson = @bannedWordsJson, catchphrasesJson = @catchphrasesJson,
             injury = @injury, resources = @resources, location = @location, relations = @relations,
             updatedAt = datetime('now')
       WHERE id = @id
    `).run({ id: character.id, ...this.characterParams(character) });
  }

  deleteCharacter(id: string): void {
    this.db.prepare("DELETE FROM novel_characters WHERE id = ?").run(id);
  }

  private characterParams(character: Omit<NovelCharacter, "id">) {
    return {
      name: character.name,
      aliasesJson: JSON.stringify(character.aliases),
      goal: character.goal,
      flaw: character.flaw,
      stressResponse: character.stressResponse,
      maxSentenceChars: character.maxSentenceChars,
      maxTurnChars: character.maxTurnChars,
      bannedWordsJson: JSON.stringify(character.bannedWords),
      catchphrasesJson: JSON.stringify(character.catchphrases),
      injury: character.state.injury,
      resources: character.state.resources,
      location: character.state.location,
      relations: character.state.relations,
    };
  }

  insertForeshadowing(projectId: string, item: Omit<NovelForeshadowing, "id">): string {
    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO novel_foreshadowings (
        id, projectId, title, detail, plantedChapter, status, expectedChapter, resolvedChapter, progressNotes, characterIdsJson
      ) VALUES (
        @id, @projectId, @title, @detail, @plantedChapter, @status, @expectedChapter, @resolvedChapter, @progressNotes, @characterIdsJson
      )
    `).run({ id, projectId, ...this.foreshadowingParams(item) });
    return id;
  }

  updateForeshadowing(item: NovelForeshadowing): void {
    this.db.prepare(`
      UPDATE novel_foreshadowings
         SET title = @title, detail = @detail, plantedChapter = @plantedChapter, status = @status,
             expectedChapter = @expectedChapter, resolvedChapter = @resolvedChapter,
             progressNotes = @progressNotes, characterIdsJson = @characterIdsJson, updatedAt = datetime('now')
       WHERE id = @id
    `).run({ id: item.id, ...this.foreshadowingParams(item) });
  }

  deleteForeshadowing(id: string): void {
    this.db.prepare("DELETE FROM novel_foreshadowings WHERE id = ?").run(id);
  }

  private foreshadowingParams(item: Omit<NovelForeshadowing, "id">) {
    return {
      title: item.title,
      detail: item.detail,
      plantedChapter: item.plantedChapter,
      status: item.status,
      expectedChapter: item.expectedChapter,
      resolvedChapter: item.resolvedChapter,
      progressNotes: item.progressNotes,
      characterIdsJson: JSON.stringify(item.characterIds),
    };
  }

  insertStyleAnchor(projectId: string, anchor: Omit<NovelStyleAnchor, "id">): string {
    const id = crypto.randomUUID();
    this.db.prepare(
      "INSERT INTO novel_style_anchors (id, projectId, title, content, notes) VALUES (?, ?, ?, ?, ?)",
    ).run(id, projectId, anchor.title, anchor.content, anchor.notes);
    return id;
  }

  updateStyleAnchor(anchor: NovelStyleAnchor): void {
    this.db.prepare(
      "UPDATE novel_style_anchors SET title = ?, content = ?, notes = ?, updatedAt = datetime('now') WHERE id = ?",
    ).run(anchor.title, anchor.content, anchor.notes, anchor.id);
  }

  deleteStyleAnchor(id: string): void {
    this.db.prepare("DELETE FROM novel_style_anchors WHERE id = ?").run(id);
  }

  clearSettings(projectId: string): void {
    this.db.prepare("DELETE FROM novel_characters WHERE projectId = ?").run(projectId);
    this.db.prepare("DELETE FROM novel_foreshadowings WHERE projectId = ?").run(projectId);
    this.db.prepare("DELETE FROM novel_style_anchors WHERE projectId = ?").run(projectId);
  }

  /* ---- 绑定关系 ---- */

  getNotebook(id: string): { id: string; workspaceId: string | null; isDeleted: number } | null {
    return (this.db.prepare("SELECT id, workspaceId, isDeleted FROM notebooks WHERE id = ?").get(id) as
      | { id: string; workspaceId: string | null; isDeleted: number }
      | undefined) ?? null;
  }

  getTag(id: string): { id: string; userId: string; workspaceId: string | null } | null {
    return (this.db.prepare("SELECT id, userId, workspaceId FROM tags WHERE id = ?").get(id) as
      | { id: string; userId: string; workspaceId: string | null }
      | undefined) ?? null;
  }

  /** 笔记所在笔记本及其上级，由近到远 */
  notebookAncestors(notebookId: string): string[] {
    return (this.db.prepare(`
      WITH RECURSIVE ancestors(id, parentId, depth) AS (
        SELECT id, parentId, 0 FROM notebooks WHERE id = ?
        UNION
        SELECT parent.id, parent.parentId, child.depth + 1
          FROM notebooks parent JOIN ancestors child ON child.parentId = parent.id
         WHERE child.depth < 100
      )
      SELECT id FROM ancestors ORDER BY depth
    `).all(notebookId) as Array<{ id: string }>).map((row) => row.id);
  }

  noteTagIds(noteId: string): string[] {
    return (this.db.prepare("SELECT tagId FROM note_tags WHERE noteId = ?").all(noteId) as Array<{ tagId: string }>)
      .map((row) => row.tagId);
  }
}

/**
 * 删除工作区时，作品设定跟着笔记本一起回到所有者的个人空间，
 * 否则会被 workspaces 的级联删除清掉。
 */
export function transferWorkspaceNovelProjectsToOwner(db: Database.Database, workspaceId: string, ownerId: string): void {
  db.prepare("UPDATE novel_projects SET workspaceId = NULL, userId = ? WHERE workspaceId = ?").run(ownerId, workspaceId);
}
