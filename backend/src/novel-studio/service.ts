import type Database from "better-sqlite3";
import { encryptedBlocksInContent, isEncryptedNoteFormat } from "../lib/encryptedNotes.js";
import { canViewNoteThroughFolderPasswords } from "../lib/knowledgeTreePasswordAccess.js";
import { projectMarkdownNoteForUser } from "../lib/markdownUserContent.js";
import {
  canManageResource,
  getUserWorkspaceRole,
  hasPermission,
  resolveNotebookPermission,
  resolveNotePermission,
  roleToPermission,
  type Permission,
} from "../middleware/acl.js";
import {
  analyzeLines,
  appendProgressNote,
  countPlannedChanges,
  findCharacter,
  findOverdueForeshadowings,
  FORESHADOWING_STATUS_LABELS,
  normalizeStateDiff,
  packContext,
  parseMarkdownLines,
  parseNoteLines,
  planStateDiff,
  type ChapterAnalysis,
  type ContextPack,
  type ContextPackRequest,
  type NovelBible,
  type NovelCharacter,
  type NovelForeshadowing,
  type NovelLine,
  type NovelLineBasis,
  type NovelStyleAnchor,
  type StateDiffPlan,
} from "./engine/index.js";
import { invalidInput, noteNotFound, NovelStudioError, projectNotFound } from "./errors.js";
import { NovelStudioRepository, type NovelProject, type NovelProjectCounts } from "./repository.js";
import {
  NOVEL_BUNDLE_FORMAT,
  NOVEL_LIMITS,
  type CharacterInput,
  type CreateProjectInput,
  type ForeshadowingInput,
  type ForeshadowingStatusInput,
  type LintInput,
  type NovelBundle,
  type StyleAnchorInput,
  type UpdateProjectInput,
} from "./schemas.js";

export interface NovelProjectSummary extends Omit<NovelProject, "userId" | "rules" | "prompts"> {
  counts: NovelProjectCounts;
  canEdit: boolean;
  canDelete: boolean;
}

export interface OverdueForeshadowing {
  id: string;
  title: string;
  expectedChapter: number;
  overdueBy: number;
}

export interface NovelProjectDetail {
  project: Omit<NovelProject, "userId"> & { canEdit: boolean; canDelete: boolean };
  characters: NovelCharacter[];
  foreshadowings: NovelForeshadowing[];
  styleAnchors: NovelStyleAnchor[];
  overdue: OverdueForeshadowing[];
}

export interface ReadableNovelNote {
  id: string;
  title: string;
  version: number;
  contentFormat: string;
  notebookId: string;
  workspaceId: string | null;
  lines: NovelLine[];
  lineBasis: NovelLineBasis;
}

interface NoteRow {
  id: string;
  title: string;
  content: string;
  contentText: string | null;
  contentFormat: string;
  notebookId: string;
  workspaceId: string | null;
  version: number;
  isLocked: number;
  isTrashed: number;
}

const lower = (left: Permission, right: Permission): Permission => (hasPermission(left, right) ? right : left);

const protectedDocument = () =>
  new NovelStudioError(403, "PROTECTED_DOCUMENT", "该笔记已锁定、加密或位于密码保护目录，不能读取或改写");

/** 加密块只有客户端能解开；标记损坏时同样按受保护处理。 */
export function containsEncryptedBlocks(content: string, contentFormat: string): boolean {
  try {
    return encryptedBlocksInContent(content, contentFormat).length > 0;
  } catch {
    return true;
  }
}

export class NovelStudioService {
  private readonly repository: NovelStudioRepository;

  constructor(private readonly db: Database.Database, private readonly userId: string) {
    this.repository = new NovelStudioRepository(db);
  }

  /* ---------------------------------------------------------------- 权限 */

  /**
   * 个人空间的作品只有本人可见；工作区的作品取“成员角色”与“所绑笔记本权限”的较低者。
   * 返回 null 表示看不见，对外统一表现为不存在。
   */
  private permissionFor(project: NovelProject): Permission | null {
    if (!project.workspaceId) return project.userId === this.userId ? "manage" : null;
    const role = getUserWorkspaceRole(project.workspaceId, this.userId);
    if (!role) return null;
    const isManager = canManageResource(project.userId, project.workspaceId, this.userId);
    let permission = roleToPermission(role);
    if (project.notebookId) {
      const notebook = this.repository.getNotebook(project.notebookId);
      if (!notebook || notebook.isDeleted) {
        // 笔记本在回收站里时权限无从继承，只留给创建者和管理员
        if (!isManager) return null;
      } else {
        const inherited = resolveNotebookPermission(project.notebookId, this.userId).permission;
        if (!inherited) return null;
        permission = lower(permission, inherited);
      }
    }
    return isManager && hasPermission(permission, "write") ? "manage" : lower(permission, "write");
  }

  private requireProject(id: string, required: "read" | "write" | "manage"): NovelProject {
    const project = this.repository.getProject(id);
    const permission = project ? this.permissionFor(project) : null;
    if (!project || !hasPermission(permission, "read")) throw projectNotFound();
    if (!hasPermission(permission, required)) {
      throw new NovelStudioError(403, "FORBIDDEN", required === "manage" ? "只有创建者或管理员可以删除作品" : "没有修改该作品的权限");
    }
    return project;
  }

  private resolveWorkspace(workspaceId: string | null | undefined, required: "read" | "write"): string | null {
    const id = (workspaceId || "").trim();
    if (!id || id === "personal" || id === "null") return null;
    const role = getUserWorkspaceRole(id, this.userId);
    if (!role || !hasPermission(roleToPermission(role), required)) {
      throw new NovelStudioError(403, "FORBIDDEN", "没有该工作区的权限");
    }
    return id;
  }

  private assertBinding(workspaceId: string | null, binding: { notebookId?: string | null; tagId?: string | null }): void {
    if (binding.notebookId) {
      const notebook = this.repository.getNotebook(binding.notebookId);
      const { permission } = resolveNotebookPermission(binding.notebookId, this.userId);
      if (!notebook || notebook.isDeleted || !hasPermission(permission, "read")) {
        throw new NovelStudioError(404, "NOTEBOOK_NOT_FOUND", "笔记本不存在或无权访问");
      }
      if (notebook.workspaceId !== workspaceId) throw invalidInput("笔记本与作品不在同一空间");
      // 工作区作品对其他成员可见，绑定者必须能写该笔记本
      if (workspaceId && !hasPermission(permission, "write")) {
        throw new NovelStudioError(403, "FORBIDDEN", "没有该笔记本的写权限");
      }
    }
    if (binding.tagId) {
      const tag = this.repository.getTag(binding.tagId);
      const visible = tag && (workspaceId ? tag.workspaceId === workspaceId : !tag.workspaceId && tag.userId === this.userId);
      if (!visible) throw new NovelStudioError(404, "TAG_NOT_FOUND", "标签不存在或不在同一空间");
    }
  }

  /* ---------------------------------------------------------------- 笔记 */

  private requireNote(noteId: string): NoteRow {
    const note = this.db.prepare(`
      SELECT id, title, content, contentText, contentFormat, notebookId, workspaceId, version, isLocked, isTrashed
        FROM notes WHERE id = ?
    `).get(noteId) as NoteRow | undefined;
    if (!note || note.isTrashed || !hasPermission(resolveNotePermission(noteId, this.userId).permission, "read")) {
      throw noteNotFound();
    }
    return note;
  }

  /**
   * 锁定、加密（整篇或局部）、位于密码保护目录的笔记一律拒绝，
   * 与 AI 助手的 PROTECTED_DOCUMENT 规则一致，不看本次请求是否带了目录解锁凭证。
   */
  assertNoteNotProtected(noteId: string): NoteRow {
    const note = this.requireNote(noteId);
    if (note.isLocked
      || isEncryptedNoteFormat(note.contentFormat)
      || containsEncryptedBlocks(note.content, note.contentFormat)
      || !canViewNoteThroughFolderPasswords(this.db, noteId, new Set())
      || this.db.prepare("SELECT 1 FROM notebook_passwords WHERE notebookId = ?").get(note.notebookId)) {
      throw protectedDocument();
    }
    return note;
  }

  readNote(noteId: string): ReadableNovelNote {
    const note = this.assertNoteNotProtected(noteId);
    if (note.content.length > NOVEL_LIMITS.lintChars * 4) {
      throw new NovelStudioError(413, "CONTENT_TOO_LARGE", "笔记内容过大，请拆分章节后再检查");
    }
    // 与读取笔记接口返回的正文一致，行号才对得上
    const parsed = parseNoteLines(projectMarkdownNoteForUser(this.db, { ...note }));
    if (!parsed) throw new NovelStudioError(400, "UNSUPPORTED_NOTE_FORMAT", "只支持文章类笔记，演示、表格和导图不能质检");
    return {
      id: note.id,
      title: note.title,
      version: note.version,
      contentFormat: note.contentFormat,
      notebookId: note.notebookId,
      workspaceId: note.workspaceId,
      lines: parsed.lines,
      lineBasis: parsed.lineBasis,
    };
  }

  /* ---------------------------------------------------------------- 作品 */

  private summarize(projects: readonly NovelProject[]): NovelProjectSummary[] {
    const counts = this.repository.countSettings(projects.map((project) => project.id));
    return projects.map(({ userId: _userId, rules: _rules, prompts: _prompts, ...project }, index) => {
      void _userId; void _rules; void _prompts;
      const permission = this.permissionFor(projects[index]);
      return {
        ...project,
        counts: counts.get(project.id) || { characters: 0, foreshadowings: 0, overdue: 0, styleAnchors: 0 },
        canEdit: hasPermission(permission, "write"),
        canDelete: hasPermission(permission, "manage"),
      };
    });
  }

  private visible(projects: readonly NovelProject[]): NovelProject[] {
    return projects.filter((project) => hasPermission(this.permissionFor(project), "read"));
  }

  listProjects(query: {
    workspaceId?: string | null;
    noteId?: string | null;
    /** API Token 仅能看到绑定在这些笔记本上的作品；undefined 表示不限制 */
    notebookScope?: readonly string[];
  }): { projects: NovelProjectSummary[]; matchedProjectId: string | null } {
    const note = query.noteId ? this.requireNote(query.noteId) : null;
    const ancestors = note ? this.repository.notebookAncestors(note.notebookId) : [];
    const inScope = (project: NovelProject) => !query.notebookScope
      || (project.notebookId !== null && query.notebookScope.includes(project.notebookId));

    let candidates: NovelProject[];
    if (note) {
      const spaceProjects = note.workspaceId && getUserWorkspaceRole(note.workspaceId, this.userId)
        ? this.repository.listWorkspace(note.workspaceId)
        : this.repository.listPersonal(this.userId);
      // 笔记本后来移进了别的空间时，作者自己的设定仍要能找到
      const bound = this.repository.listByNotebooks(ancestors)
        .filter((project) => !spaceProjects.some((item) => item.id === project.id));
      candidates = spaceProjects.concat(bound);
    } else if (query.notebookScope && !query.workspaceId) {
      candidates = this.repository.listByNotebooks(query.notebookScope);
    } else {
      const workspaceId = this.resolveWorkspace(query.workspaceId, "read");
      candidates = workspaceId ? this.repository.listWorkspace(workspaceId) : this.repository.listPersonal(this.userId);
    }
    const projects = this.visible(candidates).filter(inScope);
    return {
      projects: this.summarize(projects),
      matchedProjectId: note ? this.matchProject(projects, note.id, ancestors) : null,
    };
  }

  /** 最近的上级笔记本优先，其次看标签；同级取最近更新的一部。 */
  private matchProject(projects: readonly NovelProject[], noteId: string, ancestors: readonly string[]): string | null {
    for (const notebookId of ancestors) {
      const match = projects.find((project) => project.notebookId === notebookId);
      if (match) return match.id;
    }
    const tagIds = this.repository.noteTagIds(noteId);
    return projects.find((project) => project.tagId !== null && tagIds.includes(project.tagId))?.id ?? null;
  }

  private detail(project: NovelProject, chapter?: number | null): NovelProjectDetail {
    const { userId: _userId, ...rest } = project;
    void _userId;
    const permission = this.permissionFor(project);
    const { characters, foreshadowings, styleAnchors } = this.repository.loadBible(project);
    return {
      project: {
        ...rest,
        canEdit: hasPermission(permission, "write"),
        canDelete: hasPermission(permission, "manage"),
      },
      characters,
      foreshadowings,
      styleAnchors,
      overdue: findOverdueForeshadowings(foreshadowings, chapter ?? project.currentChapter).map(({ item, overdueBy }) => ({
        id: item.id,
        title: item.title,
        expectedChapter: item.expectedChapter as number,
        overdueBy,
      })),
    };
  }

  private reload(projectId: string): NovelProjectDetail {
    return this.detail(this.repository.getProject(projectId) as NovelProject);
  }

  getProject(projectId: string, chapter?: number | null): NovelProjectDetail {
    return this.detail(this.requireProject(projectId, "read"), chapter);
  }

  createProject(input: CreateProjectInput): NovelProjectDetail {
    const workspaceId = this.resolveWorkspace(input.workspaceId, "write");
    this.assertBinding(workspaceId, input);
    const id = this.repository.insertProject({
      userId: this.userId,
      workspaceId,
      notebookId: input.notebookId ?? null,
      tagId: input.tagId ?? null,
      title: input.title,
      synopsis: input.synopsis ?? "",
      currentChapter: input.currentChapter ?? null,
      rules: input.rules ?? {},
      prompts: input.prompts ?? {},
    });
    return this.reload(id);
  }

  updateProject(projectId: string, input: UpdateProjectInput): NovelProjectDetail {
    const project = this.requireProject(projectId, "write");
    this.assertBinding(project.workspaceId, {
      notebookId: input.notebookId !== project.notebookId ? input.notebookId : null,
      tagId: input.tagId !== project.tagId ? input.tagId : null,
    });
    this.repository.transaction(() => {
      this.repository.updateProject({ ...project, ...withoutUndefined(input) });
      this.repository.touchProject(projectId);
    });
    return this.reload(projectId);
  }

  deleteProject(projectId: string): void {
    this.requireProject(projectId, "manage");
    this.repository.deleteProject(projectId);
  }

  /* ---------------------------------------------------------------- 角色 */

  /** 在一个事务里改设定并递增 revision；重名由唯一约束兜底。 */
  private mutate<T>(projectId: string, run: (project: NovelProject) => T): T {
    const project = this.requireProject(projectId, "write");
    try {
      return this.repository.transaction(() => {
        const result = run(project);
        this.repository.touchProject(projectId);
        return result;
      });
    } catch (error) {
      if ((error as { code?: string })?.code === "SQLITE_CONSTRAINT_UNIQUE") {
        throw new NovelStudioError(409, "NOVEL_NAME_CONFLICT", "同一部作品里已经有同名的角色或伏笔");
      }
      throw error;
    }
  }

  private requireItem<T extends { id: string }>(items: readonly T[], id: string, label: string): T {
    const item = items.find((entry) => entry.id === id);
    if (!item) throw new NovelStudioError(404, "NOVEL_ITEM_NOT_FOUND", `${label}不存在`);
    return item;
  }

  createCharacter(projectId: string, input: CharacterInput): NovelCharacter {
    return this.mutate(projectId, () => {
      const existing = this.repository.listCharacters(projectId);
      if (existing.length >= NOVEL_LIMITS.characters) throw invalidInput(`一部作品最多 ${NOVEL_LIMITS.characters} 个角色`);
      const id = this.repository.insertCharacter(projectId, mergeCharacter(EMPTY_CHARACTER, input));
      return this.requireItem(this.repository.listCharacters(projectId), id, "角色");
    });
  }

  updateCharacter(projectId: string, characterId: string, input: CharacterInput): NovelCharacter {
    return this.mutate(projectId, () => {
      const current = this.requireItem(this.repository.listCharacters(projectId), characterId, "角色");
      const next = { ...mergeCharacter(current, input), id: current.id };
      this.repository.updateCharacter(next);
      return next;
    });
  }

  deleteCharacter(projectId: string, characterId: string): void {
    this.mutate(projectId, () => {
      this.requireItem(this.repository.listCharacters(projectId), characterId, "角色");
      for (const item of this.repository.listForeshadowings(projectId)) {
        if (!item.characterIds.includes(characterId)) continue;
        this.repository.updateForeshadowing({ ...item, characterIds: item.characterIds.filter((id) => id !== characterId) });
      }
      this.repository.deleteCharacter(characterId);
    });
  }

  /* ---------------------------------------------------------------- 伏笔 */

  private resolveCharacterIds(projectId: string, references: readonly string[]): string[] {
    const characters = this.repository.listCharacters(projectId);
    const ids = references.map((reference) => {
      const character = findCharacter(characters, reference);
      if (!character) throw new NovelStudioError(400, "NOVEL_CHARACTER_NOT_FOUND", "关联角色不在设定库里，请先创建角色卡");
      return character.id;
    });
    return Array.from(new Set(ids));
  }

  private mergeForeshadowing(
    projectId: string,
    current: Omit<NovelForeshadowing, "id">,
    input: ForeshadowingInput,
  ): Omit<NovelForeshadowing, "id"> {
    const { characterIds, ...rest } = input;
    const next = { ...current, ...withoutUndefined(rest) };
    if (characterIds) next.characterIds = this.resolveCharacterIds(projectId, characterIds);
    if (next.status !== "resolved") next.resolvedChapter = null;
    return next;
  }

  createForeshadowing(projectId: string, input: ForeshadowingInput): NovelForeshadowing {
    return this.mutate(projectId, () => {
      const existing = this.repository.listForeshadowings(projectId);
      if (existing.length >= NOVEL_LIMITS.foreshadowings) throw invalidInput(`一部作品最多 ${NOVEL_LIMITS.foreshadowings} 条伏笔`);
      const id = this.repository.insertForeshadowing(projectId, this.mergeForeshadowing(projectId, EMPTY_FORESHADOWING, input));
      return this.requireItem(this.repository.listForeshadowings(projectId), id, "伏笔");
    });
  }

  updateForeshadowing(projectId: string, foreshadowingId: string, input: ForeshadowingInput): NovelForeshadowing {
    return this.mutate(projectId, () => {
      const current = this.requireItem(this.repository.listForeshadowings(projectId), foreshadowingId, "伏笔");
      const next = { ...this.mergeForeshadowing(projectId, current, input), id: current.id };
      this.repository.updateForeshadowing(next);
      return next;
    });
  }

  /** 推进状态机，并在推进记录里留一行 */
  setForeshadowingStatus(
    projectId: string,
    foreshadowingId: string,
    input: ForeshadowingStatusInput,
  ): { foreshadowing: NovelForeshadowing; overdue: OverdueForeshadowing[] } {
    const foreshadowing = this.mutate(projectId, (project) => {
      const current = this.requireItem(this.repository.listForeshadowings(projectId), foreshadowingId, "伏笔");
      const next = advanceForeshadowing(current, input.status, input.chapter ?? null, input.note ?? "", project.currentChapter);
      this.repository.updateForeshadowing(next);
      return next;
    });
    return { foreshadowing, overdue: this.getProject(projectId, input.chapter).overdue };
  }

  deleteForeshadowing(projectId: string, foreshadowingId: string): void {
    this.mutate(projectId, () => {
      this.requireItem(this.repository.listForeshadowings(projectId), foreshadowingId, "伏笔");
      this.repository.deleteForeshadowing(foreshadowingId);
    });
  }

  /* ---------------------------------------------------------------- 文风锚点 */

  createStyleAnchor(projectId: string, input: StyleAnchorInput): NovelStyleAnchor {
    return this.mutate(projectId, () => {
      if (this.repository.listStyleAnchors(projectId).length >= NOVEL_LIMITS.styleAnchors) {
        throw new NovelStudioError(400, "NOVEL_STYLE_ANCHOR_LIMIT", `文风锚点最多 ${NOVEL_LIMITS.styleAnchors} 段，请修改已有的`);
      }
      const id = this.repository.insertStyleAnchor(projectId, { title: "", content: "", notes: "", ...withoutUndefined(input) });
      return this.requireItem(this.repository.listStyleAnchors(projectId), id, "文风锚点");
    });
  }

  updateStyleAnchor(projectId: string, anchorId: string, input: StyleAnchorInput): NovelStyleAnchor {
    return this.mutate(projectId, () => {
      const current = this.requireItem(this.repository.listStyleAnchors(projectId), anchorId, "文风锚点");
      const next = { ...current, ...withoutUndefined(input) };
      this.repository.updateStyleAnchor(next);
      return next;
    });
  }

  deleteStyleAnchor(projectId: string, anchorId: string): void {
    this.mutate(projectId, () => {
      this.requireItem(this.repository.listStyleAnchors(projectId), anchorId, "文风锚点");
      this.repository.deleteStyleAnchor(anchorId);
    });
  }

  /* ---------------------------------------------------------------- 导入导出 */

  exportProject(projectId: string): NovelBundle {
    const project = this.requireProject(projectId, "read");
    const bible = this.repository.loadBible(project);
    const nameOf = new Map(bible.characters.map((character) => [character.id, character.name]));
    return {
      format: NOVEL_BUNDLE_FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      project: {
        title: project.title,
        synopsis: project.synopsis,
        currentChapter: project.currentChapter,
        rules: project.rules,
        prompts: project.prompts,
      },
      characters: bible.characters.map(({ id: _id, ...character }) => {
        void _id;
        return character;
      }),
      foreshadowings: bible.foreshadowings.map(({ id: _id, characterIds, ...item }) => {
        void _id;
        return { ...item, characters: characterIds.map((id) => nameOf.get(id) || "").filter(Boolean) };
      }),
      styleAnchors: bible.styleAnchors.map(({ title, content, notes }) => ({ title, content, notes })),
    };
  }

  importAsNewProject(
    bundle: NovelBundle,
    target: { title?: string; workspaceId?: string | null; notebookId?: string | null; tagId?: string | null },
  ): NovelProjectDetail {
    const id = this.repository.transaction(() => {
      const created = this.createProject({ ...bundle.project, ...withoutUndefined(target), title: target.title || bundle.project.title });
      this.writeBundle(created.project.id, bundle);
      return created.project.id;
    });
    return this.reload(id);
  }

  importIntoProject(projectId: string, bundle: NovelBundle, mode: "merge" | "replace"): NovelProjectDetail {
    this.mutate(projectId, (project) => {
      const imported = bundle.project;
      if (mode === "replace") {
        this.repository.clearSettings(projectId);
        this.repository.updateProject({
          ...project,
          synopsis: imported.synopsis ?? "",
          currentChapter: imported.currentChapter ?? null,
          rules: imported.rules ?? {},
          prompts: imported.prompts ?? {},
        });
      } else {
        // 合并时只补空缺，不覆盖已经写好的简介、规则和提示词
        this.repository.updateProject({
          ...project,
          synopsis: project.synopsis || (imported.synopsis ?? ""),
          currentChapter: project.currentChapter ?? imported.currentChapter ?? null,
          rules: Object.keys(project.rules).length > 0 ? project.rules : imported.rules ?? {},
          prompts: { ...imported.prompts, ...project.prompts },
        });
      }
      this.writeBundle(projectId, bundle);
    });
    return this.reload(projectId);
  }

  /** 按名字覆盖或新增；调用方负责事务 */
  private writeBundle(projectId: string, bundle: NovelBundle): void {
    const byName = new Map(this.repository.listCharacters(projectId).map((item) => [item.name, item]));
    for (const input of bundle.characters) {
      const current = byName.get(input.name);
      const next = mergeCharacter(current ?? EMPTY_CHARACTER, input);
      const id = current ? current.id : this.repository.insertCharacter(projectId, next);
      if (current) this.repository.updateCharacter({ ...next, id });
      byName.set(input.name, { ...next, id });
    }
    const characters = this.repository.listCharacters(projectId);
    if (characters.length > NOVEL_LIMITS.characters) throw invalidInput(`一部作品最多 ${NOVEL_LIMITS.characters} 个角色`);

    const foreshadowings = new Map(this.repository.listForeshadowings(projectId).map((item) => [item.title, item]));
    for (const { characters: names, ...input } of bundle.foreshadowings) {
      const characterIds = names
        ? names.map((name) => findCharacter(characters, name)?.id || "").filter(Boolean)
        : undefined;
      const current = foreshadowings.get(input.title);
      const next = this.mergeForeshadowing(projectId, current ?? EMPTY_FORESHADOWING, { ...input, characterIds });
      const id = current ? current.id : this.repository.insertForeshadowing(projectId, next);
      if (current) this.repository.updateForeshadowing({ ...next, id });
      foreshadowings.set(input.title, { ...next, id });
    }
    if (foreshadowings.size > NOVEL_LIMITS.foreshadowings) throw invalidInput(`一部作品最多 ${NOVEL_LIMITS.foreshadowings} 条伏笔`);

    for (const input of bundle.styleAnchors) {
      const current = this.repository.listStyleAnchors(projectId).find((item) => item.title === input.title);
      if (current) this.repository.updateStyleAnchor({ ...current, ...withoutUndefined(input) });
      else this.repository.insertStyleAnchor(projectId, { ...input, notes: input.notes ?? "" });
    }
    if (this.repository.listStyleAnchors(projectId).length > NOVEL_LIMITS.styleAnchors) {
      throw new NovelStudioError(400, "NOVEL_STYLE_ANCHOR_LIMIT", `文风锚点最多 ${NOVEL_LIMITS.styleAnchors} 段，请先删除多余的`);
    }
  }

  /* ---------------------------------------------------------------- 上下文包与质检 */

  loadBible(projectId: string): { project: NovelProject; bible: NovelBible } {
    const project = this.requireProject(projectId, "read");
    return { project, bible: this.repository.loadBible(project) };
  }

  contextPack(projectId: string, request: ContextPackRequest): ContextPack {
    return packContext(this.loadBible(projectId).bible, request);
  }

  lint(input: LintInput, notebookScope?: readonly string[]) {
    if ((input.markdown === undefined) === (input.noteId === undefined)) {
      throw invalidInput("markdown 与 noteId 必须且只能传一个");
    }
    const note = input.noteId ? this.readNote(input.noteId) : null;
    const projectId = input.projectId
      ?? (note ? this.listProjects({ noteId: note.id, notebookScope }).matchedProjectId : null);
    const loaded = projectId ? this.loadBible(projectId) : null;
    const analysis: ChapterAnalysis = analyzeLines(
      note ? note.lines : parseMarkdownLines(input.markdown as string),
      {
        characters: loaded?.bible.characters,
        rules: loaded?.project.rules,
        strictMode: input.strictMode,
      },
    );
    const { turns: _turns, ...dialogue } = analysis.dialogue;
    void _turns;
    return {
      source: note
        ? { type: "note" as const, noteId: note.id, title: note.title, version: note.version, contentFormat: note.contentFormat }
        : { type: "markdown" as const },
      /** source：行号即原文行号；block：富文本的第几个文本块 */
      lineBasis: note ? note.lineBasis : ("source" as const),
      project: loaded ? { id: loaded.project.id, title: loaded.project.title } : null,
      lint: analysis.lint,
      dialogue,
    };
  }

  /* ---------------------------------------------------------------- 状态回写 */

  /** 全部写入或全部不写；找不到对象、没有变化的条目列在 plan.skipped 里返回。 */
  applyStateDiff(
    projectId: string,
    input: { diff: unknown; confirmed?: boolean; expectedRevision?: number },
  ): NovelProjectDetail & { plan: StateDiffPlan } {
    this.requireProject(projectId, "write");
    if (input.confirmed !== true) {
      throw new NovelStudioError(400, "CONFIRMATION_REQUIRED", "回写设定前需要用户确认，请传 confirmed: true");
    }
    const diff = normalizeStateDiff(input.diff);
    const plan = this.repository.transaction(() => {
      const project = this.repository.getProject(projectId) as NovelProject;
      if (input.expectedRevision !== undefined && input.expectedRevision !== project.revision) {
        throw new NovelStudioError(409, "NOVEL_PROJECT_CONFLICT", "设定库在预览之后被修改过，请重新预览");
      }
      const bible = this.repository.loadBible(project);
      const planned = planStateDiff(bible, diff);
      const advancesChapter = planned.chapter !== null && planned.chapter > (project.currentChapter ?? 0);
      if (countPlannedChanges(planned) === 0 && !advancesChapter) return planned;

      const characters = new Map(bible.characters.map((character) => [character.id, character]));
      for (const change of planned.characterChanges) {
        const character = characters.get(change.characterId) as NovelCharacter;
        characters.set(change.characterId, { ...character, state: { ...character.state, [change.field]: change.after } });
      }
      for (const id of new Set(planned.characterChanges.map((change) => change.characterId))) {
        this.repository.updateCharacter(characters.get(id) as NovelCharacter);
      }
      if (bible.foreshadowings.length + planned.newForeshadowings.length > NOVEL_LIMITS.foreshadowings) {
        throw invalidInput(`一部作品最多 ${NOVEL_LIMITS.foreshadowings} 条伏笔`);
      }
      for (const { characterNames: _names, ...item } of planned.newForeshadowings) {
        void _names;
        this.repository.insertForeshadowing(projectId, { ...EMPTY_FORESHADOWING, ...item });
      }
      for (const change of planned.foreshadowingChanges) {
        const current = this.requireItem(bible.foreshadowings, change.foreshadowingId, "伏笔");
        this.repository.updateForeshadowing(
          advanceForeshadowing(current, change.after, planned.chapter, change.note, project.currentChapter),
        );
      }
      if (advancesChapter) this.repository.updateProject({ ...project, currentChapter: planned.chapter });
      this.repository.touchProject(projectId);
      return planned;
    });
    return { ...this.reload(projectId), plan };
  }
}

/* ------------------------------------------------------------------ 合并工具 */

const EMPTY_CHARACTER: Omit<NovelCharacter, "id"> = {
  name: "",
  aliases: [],
  goal: "",
  flaw: "",
  stressResponse: "",
  maxSentenceChars: null,
  maxTurnChars: null,
  bannedWords: [],
  catchphrases: [],
  state: { injury: "", resources: "", location: "", relations: "" },
};

const EMPTY_FORESHADOWING: Omit<NovelForeshadowing, "id"> = {
  title: "",
  detail: "",
  plantedChapter: null,
  status: "open",
  expectedChapter: null,
  resolvedChapter: null,
  progressNotes: "",
  characterIds: [],
};

function withoutUndefined<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}

function mergeCharacter(current: Omit<NovelCharacter, "id">, input: CharacterInput): Omit<NovelCharacter, "id"> {
  const { state, ...rest } = input;
  return { ...current, ...withoutUndefined(rest), state: { ...current.state, ...withoutUndefined(state ?? {}) } };
}

function advanceForeshadowing(
  current: NovelForeshadowing,
  status: NovelForeshadowing["status"],
  chapter: number | null,
  note: string,
  currentChapter: number | null,
): NovelForeshadowing {
  return {
    ...current,
    status,
    resolvedChapter: status === "resolved" ? chapter ?? current.resolvedChapter ?? currentChapter : null,
    progressNotes: status !== current.status || note
      ? appendProgressNote(current.progressNotes, FORESHADOWING_STATUS_LABELS[status], chapter, note)
      : current.progressNotes,
  };
}
