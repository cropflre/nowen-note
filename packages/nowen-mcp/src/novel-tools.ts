import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { NovelProjectDetail, NowenApiClient } from "./api-client.js";
import { isEncryptedContentFormat } from "./note-format.js";
import {
  analyzeLines,
  countPlannedChanges,
  findCharacter,
  findForeshadowing,
  FORESHADOWING_STATUSES,
  normalizeStateDiff,
  numberLines,
  packContext,
  parseMarkdownLines,
  parseNoteLines,
  planStateDiff,
  type NovelCharacter,
  type NovelForeshadowing,
  type NovelLine,
  type NovelLineBasis,
  type NovelStyleAnchor,
} from "./novel-engine/index.js";

/**
 * 网文工坊 MCP 工具，与应用内「网文工坊」面板读写同一套作品设定库。
 *
 * - 质检、对话指纹、上下文装包和回写预览都用本地引擎计算，只发 GET，只读模式下也能用；
 * - 写入走 /api/novel-studio，受 Token scope（notes:read / notes:write）、只读模式与笔记本白名单约束；
 * - 正文与设定是作者未发表的作品：这里绝不打印日志，仅返回给调用方。
 */
const MAX_MARKDOWN_CHARS = 500_000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const send = (body: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] });
const errorResult = (error: unknown) => ({
  content: [{ type: "text" as const, text: `错误: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true as const,
});

const projectId = z.string().trim().min(1).max(128).describe("作品 ID，也可以直接填书名");
const chapter = z.number().int().min(1).max(100_000);
const shortText = (max: number) => z.string().trim().max(max);
const words = z.array(z.string().trim().min(1).max(40)).max(200);
const references = z.array(z.string().trim().min(1).max(128)).max(300);

const rules = z.object({
  strictMode: z.boolean().describe("默认使用严格模式"),
  thresholds: z.object({
    functionWordDensity: z.number().describe("虚词密度上限（次/千字），默认 6.5"),
    strictFunctionWordDensity: z.number().describe("严格模式虚词密度上限，默认 4.5"),
    sentenceCv: z.number().describe("叙事句长变异系数下限，默认 0.36"),
    strictSentenceCv: z.number().describe("严格模式变异系数下限，默认 0.42"),
    wallTextChars: z.number().describe("单段纯叙事字数上限，默认 175"),
    maxTurnChars: z.number().describe("单轮台词字数上限，角色卡没有单独设置时使用"),
  }).partial().strict(),
  fillerWords: words.describe("本作品额外的水词"),
  bannedWords: words.describe("本作品禁用词"),
  ignoredWords: words.describe("不再提示的内置词"),
}).partial().strict();

const prompts = z.object({
  beat_sheet: shortText(8000),
  draft: shortText(8000),
  deai_polish: shortText(8000),
  state_diff: shortText(8000),
}).partial().strict();

const importJson = z.union([z.string().max(4_000_000), z.record(z.string(), z.unknown())])
  .describe("nowen_novel_get_project 以 format=export 导出的整书设定 JSON（对象或字符串）");

function parseBundle(input: z.infer<typeof importJson>): unknown {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input);
  } catch {
    throw new Error("importJson 不是有效的 JSON");
  }
}

/** 作品可以用 ID 或书名指定；书名只在当前连接可见的个人或已授权作品里找。 */
export async function loadNovelProject(api: NowenApiClient, reference: string, atChapter?: number): Promise<NovelProjectDetail> {
  const key = reference.trim();
  if (UUID.test(key)) return api.getNovelProject(key, atChapter);
  const { projects } = await api.listNovelProjects();
  const matches = projects.filter((project) => project.id === key || project.title === key);
  if (matches.length === 1) return api.getNovelProject(matches[0].id, atChapter);
  if (matches.length > 1) {
    throw new Error(`有 ${matches.length} 部同名作品，请改用作品 ID：${matches.map((project) => project.id).join("、")}`);
  }
  throw new Error(`没有找到作品「${key}」。请用 nowen_novel_list_projects 查看可用作品；团队作品需带 workspaceId 列出后填作品 ID`);
}

interface ChapterSource {
  lines: NovelLine[];
  lineBasis: NovelLineBasis;
  source: Record<string, unknown>;
}

/** 锁定、整篇加密或含加密块的笔记按 PROTECTED_DOCUMENT 拒绝；密码目录由服务端在读取时拦截。 */
export async function readChapter(api: NowenApiClient, noteId: string): Promise<ChapterSource> {
  const note = await api.getNote(noteId) as {
    id: string; title?: string; version?: number; isLocked?: number;
    content?: string | null; contentText?: string | null; contentFormat?: string | null;
  };
  const content = note.content || "";
  const contentFormat = note.contentFormat || "markdown";
  if (note.isLocked || isEncryptedContentFormat(contentFormat) || /nowen-encrypted/i.test(content)) {
    throw new Error("PROTECTED_DOCUMENT：该笔记已锁定或包含加密内容，不能质检或改写");
  }
  const parsed = parseNoteLines({ content, contentFormat, contentText: note.contentText || "" });
  if (!parsed) throw new Error("只支持文章类笔记，演示、表格和导图不能质检");
  return {
    ...parsed,
    source: { type: "note", noteId: note.id, title: note.title, version: note.version, contentFormat },
  };
}

/** 供工具与 Prompt 共用：笔记所属的作品（最近的上级笔记本优先，其次标签） */
export async function matchNovelProject(api: NowenApiClient, noteId: string): Promise<NovelProjectDetail | null> {
  const { matchedProjectId } = await api.listNovelProjects({ noteId });
  return matchedProjectId ? api.getNovelProject(matchedProjectId) : null;
}

/** 设定全集：角色卡、伏笔状态机（含超期标记）、文风锚点与生效的禁词表 */
export function describeNovelBible(detail: NovelProjectDetail) {
  const { project } = detail;
  const overdue = new Map(detail.overdue.map((item) => [item.id, item.overdueBy]));
  const { bannedWords } = packContext(detail).json;
  return {
    project,
    characters: detail.characters,
    foreshadowings: detail.foreshadowings.map((item) => ({ ...item, overdueBy: overdue.get(item.id) ?? 0 })),
    styleAnchors: detail.styleAnchors,
    bannedWords,
  };
}

export function registerNovelTools(server: McpServer, api: NowenApiClient): void {
  // ---------- 作品 ----------

  server.tool(
    "nowen_novel_list_projects",
    "列出网文作品（设定库）及角色、伏笔、超期伏笔数量。传 noteId 时 matchedProjectId 返回该章节所属的作品（只读，需 notes:read）",
    {
      noteId: z.string().trim().min(1).optional().describe("章节笔记 ID，用来自动识别所属作品"),
      workspaceId: z.string().trim().min(1).optional().describe("团队工作区 ID；不传为个人空间或 Token 已授权的范围"),
    },
    async (query) => {
      try { return send(await api.listNovelProjects(query)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_novel_get_project",
    "读取一部作品的完整设定：角色卡、伏笔状态机（含超期标记）、文风锚点、自定义规则与提示词；format=export 返回可导入的整书设定 JSON（只读，需 notes:read）",
    {
      projectId,
      chapter: chapter.optional().describe("按第几章计算超期伏笔，默认作品当前章节"),
      format: z.enum(["detail", "export"]).optional().describe("默认 detail"),
    },
    async ({ projectId, chapter, format }) => {
      try {
        const detail = await loadNovelProject(api, projectId, chapter);
        return send(format === "export" ? await api.exportNovelProject(detail.project.id) : describeNovelBible(detail));
      } catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_novel_create_project",
    "新建网文作品，可绑定笔记本或标签（绑定后该目录下的章节自动套用本作品设定）；传 importJson 可从导出的 JSON 还原整书设定（写入，需 notes:write）",
    {
      title: shortText(120).min(1).optional().describe("书名；导入时可省略，沿用文件里的书名"),
      synopsis: shortText(4000).optional().describe("一句话到几段话的故事梗概"),
      notebookId: z.string().trim().min(1).optional().describe("绑定的笔记本 ID；restricted Token 必填"),
      tagId: z.string().trim().min(1).optional().describe("绑定的标签 ID"),
      workspaceId: z.string().trim().min(1).optional().describe("团队工作区 ID；不传为个人空间"),
      currentChapter: chapter.optional().describe("当前写到第几章，用来计算超期伏笔"),
      rules: rules.optional().describe("质检规则覆写"),
      prompts: prompts.optional().describe("四个写作动作的自定义提示词"),
      importJson: importJson.optional(),
    },
    async ({ importJson, ...input }) => {
      try {
        if (importJson === undefined) {
          if (!input.title) throw new Error("请填写书名 title，或用 importJson 导入");
          return send(await api.createNovelProject(input));
        }
        if (input.synopsis || input.currentChapter || input.rules || input.prompts) {
          throw new Error("导入时只能同时指定 title、notebookId、tagId、workspaceId；其余内容以文件为准");
        }
        return send(await api.importNovelProject({ ...input, bundle: parseBundle(importJson) }));
      } catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_novel_update_project",
    "修改作品信息、自定义规则或提示词，或把导出的 JSON 合并进现有作品。rules 与 prompts 按字段合并：词表整份替换，提示词传空字符串恢复默认（写入，需 notes:write）",
    {
      projectId,
      title: shortText(120).min(1).optional(),
      synopsis: shortText(4000).optional(),
      notebookId: z.string().trim().min(1).nullable().optional().describe("改绑笔记本；null 为解除绑定"),
      tagId: z.string().trim().min(1).nullable().optional().describe("改绑标签；null 为解除绑定"),
      currentChapter: chapter.nullable().optional(),
      rules: rules.optional(),
      prompts: prompts.optional(),
      importJson: importJson.optional(),
      importMode: z.enum(["merge", "replace"]).optional()
        .describe("merge（默认）同名更新、其余保留；replace 会先清空现有角色、伏笔与锚点，必须先征得用户同意"),
    },
    async ({ projectId, importJson, importMode, ...input }) => {
      try {
        const { project } = await loadNovelProject(api, projectId);
        if (importJson !== undefined) {
          if (Object.values(input).some((value) => value !== undefined)) throw new Error("importJson 不能与其他修改同时提交，请分两次调用");
          return send(await api.importIntoNovelProject(project.id, parseBundle(importJson), importMode ?? "merge"));
        }
        const body: Record<string, unknown> = { ...input };
        if (input.rules) {
          body.rules = {
            ...project.rules,
            ...input.rules,
            thresholds: { ...project.rules.thresholds, ...input.rules.thresholds },
          };
        }
        if (input.prompts) body.prompts = { ...project.prompts, ...input.prompts };
        return send(await api.updateNovelProject(project.id, body));
      } catch (error) { return errorResult(error); }
    },
  );

  // ---------- 角色卡 ----------

  server.tool(
    "nowen_novel_upsert_character",
    "新增或修改角色卡。按 characterId、姓名或别名查找：找到就更新传入的字段，找不到就新建（写入，需 notes:write）",
    {
      projectId,
      characterId: z.string().trim().min(1).optional().describe("已有角色的 ID；要改名时必须传"),
      name: shortText(60).min(1).optional().describe("角色姓名；没有 characterId 时必填"),
      aliases: words.optional().describe("别名、称呼，用来识别台词归属"),
      goal: shortText(2000).optional().describe("核心算盘：按优先级排列的利益"),
      flaw: shortText(2000).optional().describe("缺陷或执念"),
      stressResponse: shortText(2000).optional().describe("高压下的第一反应"),
      maxSentenceChars: z.number().int().min(1).max(500).nullable().optional().describe("语言指纹：单句均长上限（字）"),
      maxTurnChars: z.number().int().min(1).max(5000).nullable().optional().describe("语言指纹：单轮台词上限（字）"),
      bannedWords: words.optional().describe("语言指纹：这个角色绝不会说的词"),
      catchphrases: words.optional().describe("语言指纹：口头禅"),
      state: z.object({
        injury: shortText(2000).describe("伤势"),
        resources: shortText(2000).describe("资源"),
        location: shortText(2000).describe("位置"),
        relations: shortText(2000).describe("关系备注"),
      }).partial().strict().optional().describe("当前状态，只更新传入的字段；空字符串表示清空"),
    },
    async ({ projectId, characterId, name, ...fields }) => {
      try {
        const detail = await loadNovelProject(api, projectId);
        const current = findCharacter(detail.characters, characterId || name || "");
        if (characterId && !current) throw new Error(`角色不存在：${characterId}`);
        if (!current && !name) throw new Error("新建角色必须填写 name");
        // 用姓名或别名找到已有角色时，name 只是引用，不改名
        const body = { ...fields, ...(name && (characterId || !current) ? { name } : {}) };
        const character = await api.saveNovelItem<NovelCharacter>(detail.project.id, "characters", body, current?.id);
        return send({ created: !current, character });
      } catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_novel_delete_character",
    "删除一张角色卡并解除伏笔对它的引用，不可恢复。默认只预览；取得用户同意后传 confirmed=true 才执行（写入，需 notes:write）",
    {
      projectId,
      character: z.string().trim().min(1).max(128).describe("角色 ID、姓名或别名"),
      confirmed: z.boolean().optional().describe("用户明确同意后传 true"),
    },
    async ({ projectId, character: reference, confirmed }) => {
      try {
        const detail = await loadNovelProject(api, projectId);
        const character = findCharacter(detail.characters, reference);
        if (!character) throw new Error(`角色不存在：${reference}`);
        const linkedForeshadowings = detail.foreshadowings
          .filter((item) => item.characterIds.includes(character.id))
          .map((item) => item.title);
        if (confirmed !== true) {
          return send({ preview: true, character, linkedForeshadowings, nextStep: "向用户确认后，以相同参数加 confirmed=true 执行删除" });
        }
        await api.deleteNovelItem(detail.project.id, "characters", character.id);
        return send({ deleted: true, name: character.name, linkedForeshadowings });
      } catch (error) { return errorResult(error); }
    },
  );

  // ---------- 伏笔 ----------

  server.tool(
    "nowen_novel_upsert_foreshadowing",
    "新增或修改伏笔。按 foreshadowingId 或标题查找：找到就更新传入的字段，找不到就新建（写入，需 notes:write）",
    {
      projectId,
      foreshadowingId: z.string().trim().min(1).optional().describe("已有伏笔的 ID；要改标题时必须传"),
      title: shortText(120).min(1).optional().describe("短标题；没有 foreshadowingId 时必填"),
      detail: shortText(4000).optional().describe("线索内容与谜底"),
      plantedChapter: chapter.nullable().optional().describe("埋设章节"),
      expectedChapter: chapter.nullable().optional().describe("预期回收章节，越过它仍未回收就算超期"),
      status: z.enum(FORESHADOWING_STATUSES).optional().describe("推进状态请优先用 nowen_novel_update_foreshadowing_status，会留下推进记录"),
      characters: references.optional().describe("关联角色的 ID、姓名或别名，整份替换"),
    },
    async ({ projectId, foreshadowingId, title, characters, ...fields }) => {
      try {
        const detail = await loadNovelProject(api, projectId);
        const current = findForeshadowing(detail.foreshadowings, foreshadowingId || title || "");
        if (foreshadowingId && !current) throw new Error(`伏笔不存在：${foreshadowingId}`);
        if (!current && !title) throw new Error("新建伏笔必须填写 title");
        const body = {
          ...fields,
          ...(title && title !== current?.title ? { title } : {}),
          ...(characters ? { characterIds: characters } : {}),
        };
        const foreshadowing = await api.saveNovelItem<NovelForeshadowing>(detail.project.id, "foreshadowings", body, current?.id);
        return send({ created: !current, foreshadowing });
      } catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_novel_update_foreshadowing_status",
    "推进伏笔状态机：open 已埋设、advanced 已推进、delayed 已延期、resolved 已回收；自动追加推进记录，并返回按章节计算的超期伏笔（写入，需 notes:write）",
    {
      projectId,
      foreshadowing: z.string().trim().min(1).max(128).describe("伏笔 ID 或标题"),
      status: z.enum(FORESHADOWING_STATUSES),
      chapter: chapter.optional().describe("发生在第几章；回收时记为回收章节"),
      note: shortText(500).optional().describe("一句话依据，写进推进记录"),
    },
    async ({ projectId, foreshadowing: reference, ...body }) => {
      try {
        const detail = await loadNovelProject(api, projectId);
        const current = findForeshadowing(detail.foreshadowings, reference);
        if (!current) throw new Error(`伏笔不存在：${reference}`);
        return send(await api.setNovelForeshadowingStatus(detail.project.id, current.id, body));
      } catch (error) { return errorResult(error); }
    },
  );

  // ---------- 文风锚点 ----------

  server.tool(
    "nowen_novel_upsert_style_anchor",
    "新增或修改文风锚点：作者亲手写的 500–800 字范文，起稿和清洗时用作语感参考，每部作品最多 2 段。按 anchorId 或标题查找（写入，需 notes:write）",
    {
      projectId,
      anchorId: z.string().trim().min(1).optional().describe("已有锚点的 ID；要改标题时必须传"),
      title: shortText(80).min(1).optional().describe("标题；没有 anchorId 时必填"),
      content: shortText(3000).min(1).optional().describe("范文正文，必须是作者本人写的，不要代写"),
      notes: shortText(1000).optional().describe("风格要点，例如“短句多、少用形容词”"),
    },
    async ({ projectId, anchorId, title, ...fields }) => {
      try {
        const detail = await loadNovelProject(api, projectId);
        const current = detail.styleAnchors.find((item) => (anchorId ? item.id === anchorId : item.title === title));
        if (anchorId && !current) throw new Error(`文风锚点不存在：${anchorId}`);
        if (!current && (!title || !fields.content)) throw new Error("新建文风锚点必须填写 title 和 content");
        const body = { ...fields, ...(title && title !== current?.title ? { title } : {}) };
        const styleAnchor = await api.saveNovelItem<NovelStyleAnchor>(detail.project.id, "style-anchors", body, current?.id);
        return send({ created: !current, styleAnchor });
      } catch (error) { return errorResult(error); }
    },
  );

  // ---------- 写作辅助：本地确定性计算 ----------

  server.tool(
    "nowen_novel_pack_context",
    "拼装本章写作上下文包：只带指定的出场角色、涉及伏笔、文风锚点与禁词黑名单，附 Token 估算。同样的输入总是得到同样的输出（只读，需 notes:read）",
    {
      projectId,
      chapterNumber: chapter.optional().describe("本章章节号，用来标注超期伏笔"),
      chapterTitle: shortText(200).optional(),
      intent: shortText(4000).optional().describe("本章意图：谁要什么、被谁拦、结果怎样"),
      pov: shortText(128).optional().describe("视角角色"),
      characters: references.optional().describe("出场角色的 ID、姓名或别名；不传为全部，空数组为不带"),
      foreshadowings: references.optional().describe("涉及伏笔的 ID 或标题；不传为所有未回收的，空数组为不带"),
      styleAnchors: references.optional().describe("文风锚点的 ID 或标题；不传为全部"),
      extraBannedWords: words.optional().describe("只在本章禁用的词"),
      format: z.enum(["markdown", "json"]).optional().describe("默认 markdown"),
    },
    async ({ projectId, format, ...request }) => {
      try {
        const detail = await loadNovelProject(api, projectId, request.chapterNumber);
        const pack = packContext(detail, request);
        const meta = {
          project: { id: detail.project.id, title: detail.project.title },
          tokenEstimate: pack.tokenEstimate,
          sections: pack.sections.map(({ key, tokens }) => ({ key, tokens })),
          missing: pack.missing,
        };
        if (format === "json") return send({ ...meta, context: pack.json });
        // 正文单独成块，不转成 JSON 字符串，省掉换行转义的 Token
        return { content: [{ type: "text" as const, text: pack.markdown }, { type: "text" as const, text: JSON.stringify(meta) }] };
      } catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_novel_lint_chapter",
    "本地确定性质检，不调用任何 AI：五维去 AI 味报告、0–100 评分（越低越好，30 起黄、60 起红）、精确行号问题列表与角色对话指纹对比表。传 noteId 或 markdown 之一；传 noteId 时自动套用所属作品的角色表与规则（只读，需 notes:read）",
    {
      noteId: z.string().trim().min(1).optional().describe("章节笔记 ID，读取最新正文"),
      markdown: z.string().max(MAX_MARKDOWN_CHARS).optional().describe("直接检查一段 Markdown 正文，例如尚未保存的清洗稿"),
      projectId: projectId.optional(),
      strictMode: z.boolean().optional().describe("严格模式；不传按作品设置"),
      includeText: z.boolean().optional().describe("同时返回带行号的正文，方便逐行对照修改"),
    },
    async ({ noteId, markdown, projectId, strictMode, includeText }) => {
      try {
        if ((noteId === undefined) === (markdown === undefined)) throw new Error("noteId 与 markdown 必须且只能传一个");
        const chapterSource: ChapterSource = noteId
          ? await readChapter(api, noteId)
          : { lines: parseMarkdownLines(markdown as string), lineBasis: "source", source: { type: "markdown" } };
        const detail = projectId
          ? await loadNovelProject(api, projectId)
          : noteId ? await matchNovelProject(api, noteId) : null;
        const { lint, dialogue } = analyzeLines(chapterSource.lines, {
          characters: detail?.characters,
          rules: detail?.project.rules,
          strictMode,
        });
        const { turns: _turns, ...dialogueReport } = dialogue;
        void _turns;
        // 问题多时缩进会占掉近一半 Token，这里用紧凑 JSON
        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({
              source: chapterSource.source,
              lineBasis: chapterSource.lineBasis,
              lineHint: chapterSource.lineBasis === "source" ? "行号即 Markdown 原文行号" : "富文本笔记：行号是第几个文本段落",
              project: detail ? { id: detail.project.id, title: detail.project.title } : null,
              lint,
              dialogue: dialogueReport,
              ...(includeText ? { numberedText: numberLines(chapterSource.lines) } : {}),
            }),
          }],
        };
      } catch (error) { return errorResult(error); }
    },
  );

  // ---------- 状态回写 ----------

  server.tool(
    "nowen_novel_apply_state_diff",
    "章末回写角色状态、新埋伏笔与伏笔推进/回收。默认只预览将要写入的内容；把预览展示给用户并得到同意后，传相同参数加 confirmed=true 与预览返回的 expectedRevision 一次性写入（写入需 notes:write）",
    {
      projectId,
      chapter: chapter.optional().describe("本章章节号；比当前章节新时会一并推进"),
      characterUpdates: z.array(z.object({
        character: z.string().trim().min(1).max(128).describe("角色 ID、姓名或别名"),
        changes: z.object({
          injury: shortText(2000).describe("伤势"),
          resources: shortText(2000).describe("资源"),
          location: shortText(2000).describe("位置"),
          relations: shortText(2000).describe("关系"),
        }).partial().strict().describe("变化之后的完整状态，只传有变化的字段；空字符串表示清空"),
        reason: shortText(500).optional().describe("正文依据"),
      }).strict()).max(100).optional(),
      newForeshadowings: z.array(z.object({
        title: shortText(120).min(1),
        detail: shortText(4000).optional(),
        plantedChapter: chapter.optional(),
        expectedChapter: chapter.optional(),
        characters: z.array(z.string().trim().min(1).max(128)).max(30).optional(),
      }).strict()).max(100).optional(),
      foreshadowingUpdates: z.array(z.object({
        foreshadowing: z.string().trim().min(1).max(128).describe("伏笔 ID 或标题"),
        status: z.enum(FORESHADOWING_STATUSES),
        note: shortText(500).optional(),
      }).strict()).max(100).optional(),
      confirmed: z.boolean().optional().describe("用户明确同意预览内容后传 true"),
      expectedRevision: z.number().int().min(1).optional().describe("预览返回的 revision；之后设定被改过会拒绝写入"),
    },
    async ({ projectId, confirmed, expectedRevision, ...input }) => {
      try {
        const detail = await loadNovelProject(api, projectId);
        const diff = normalizeStateDiff(input);
        if (confirmed !== true) {
          const plan = planStateDiff(detail, diff);
          return send({
            preview: true,
            project: { id: detail.project.id, title: detail.project.title, currentChapter: detail.project.currentChapter },
            changeCount: countPlannedChanges(plan),
            plan,
            expectedRevision: detail.project.revision,
            nextStep: "把 plan 逐条展示给用户，得到明确同意后，传相同参数加 confirmed=true 与 expectedRevision 执行",
          });
        }
        const applied = await api.applyNovelStateDiff(detail.project.id, { diff, confirmed: true, expectedRevision });
        return send({
          applied: true,
          changeCount: countPlannedChanges(applied.plan),
          plan: applied.plan,
          currentChapter: applied.project.currentChapter,
          revision: applied.project.revision,
          overdue: applied.overdue,
        });
      } catch (error) { return errorResult(error); }
    },
  );
}
