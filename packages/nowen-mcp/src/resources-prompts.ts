import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { NovelProjectDetail, NowenApiClient } from "./api-client.js";
import { isEncryptedContentFormat } from "./note-format.js";
import {
  buildBeatSheetMessages,
  buildDraftMessages,
  buildStateDiffMessages,
  DEFAULT_RULES,
  linesToText,
  packContext,
  parseChapterNumber,
  resolveNovelPrompt,
  type ContextPack,
} from "./novel-engine/index.js";
import { describeNovelBible, loadNovelProject, matchNovelProject, readChapter } from "./novel-tools.js";

/**
 * 第三批体验升级：常用 MCP Resources（静态资源 + ResourceTemplate）与开箱即用 MCP Prompts。
 * 所有资源均为只读，严格走 NowenApiClient（受当前 PAT scope 与笔记本作用域保护）。
 */
export function registerResourcesAndPrompts(server: McpServer, api: NowenApiClient): void {
  // ==================== Resources ====================

  server.resource(
    "note-by-id",
    new ResourceTemplate("nowen://notes/{noteId}", { list: undefined }),
    {
      description: "按笔记 ID 读取单篇笔记的 Markdown 正文与元信息",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const rawId = variables.noteId;
      const noteId = Array.isArray(rawId) ? rawId[0] : String(rawId || "");
      const note = await api.getNote(noteId);
      if (isEncryptedContentFormat(note.contentFormat)) {
        throw new Error("加密笔记不支持通过 MCP Resource 读取明文");
      }
      const body = note.contentFormat === "markdown" && typeof note.content === "string"
        ? note.content
        : (note.contentText || note.content || "");
      const header = `# ${note.title || "未命名笔记"}\n\n`
        + `> noteId: ${note.id} | notebookId: ${note.notebookId ?? "none"} | updatedAt: ${note.updatedAt ?? ""}\n\n`;
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: `${header}${body}`,
          },
        ],
      };
    },
  );

  server.resource(
    "tasks-summary",
    "nowen://tasks/summary",
    {
      description: "当前个人空间任务数量摘要（待办、今日、逾期、已完成）",
      mimeType: "application/json",
    },
    async (uri) => {
      const summary = await api.taskSummary();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(summary, null, 2),
          },
        ],
      };
    },
  );

  server.resource(
    "finance-overview",
    "nowen://finance/overview",
    {
      description: "本月个人财务中心概览（收支、结余、净资产与近 6 个月趋势，需 finance:read）",
      mimeType: "application/json",
    },
    async (uri) => {
      const overview = await api.getFinanceOverview({});
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(overview, null, 2),
          },
        ],
      };
    },
  );

  server.resource(
    "diary-recent",
    "nowen://diary/recent",
    {
      description: "最近 20 条个人说说时间线（受限 Token 需 diary:read）",
      mimeType: "application/json",
    },
    async (uri) => {
      const timeline = await api.listDiaryTimeline({ limit: 20 });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(timeline, null, 2),
          },
        ],
      };
    },
  );

  server.resource(
    "habits-today",
    "nowen://habits/today",
    {
      description: "今日个人习惯清单与打卡状态（需 tasks:read）",
      mimeType: "application/json",
    },
    async (uri) => {
      const habits = await api.listHabits({});
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(habits, null, 2),
          },
        ],
      };
    },
  );

  // ==================== Prompts ====================

  server.prompt(
    "daily_review",
    "生成今日复盘：汇总今日任务进度、习惯打卡、最近说说，并可选写入今日日记",
    {
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("复盘日期 YYYY-MM-DD，默认今天"),
    },
    ({ date }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `请帮我做一次${date ? ` ${date} ` : "今日"}个人复盘：`,
              "1. 调用 `nowen_get_task_summary`、`nowen_list_tasks` 与 `nowen_get_task_day_plan` 查看今日任务完成情况与未完成焦点任务；",
              "2. 调用 `nowen_list_habits` 查看今日习惯打卡状态；",
              "3. 调用 `nowen_list_diary_timeline` 查看最近说说记录；",
              "4. 按「今日完成」「待推进事项」「习惯与状态」「明日建议」四部分输出简洁中文复盘；",
              "5. 输出后询问我是否需要写入今日日记（调用 `nowen_open_today_journal` + `nowen_update_note`）或发布一条总结说说，未经确认不要执行写操作。",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.prompt(
    "monthly_finance_audit",
    "月度财务与订阅体检：分析当月收支结构、固定订阅开销、遗漏周期扣费候选与信用卡对账单",
    {
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe("统计月份 YYYY-MM，默认本月"),
    },
    ({ month }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `请帮我做一次${month ? ` ${month} ` : "本月"}个人财务与订阅体检：`,
              `1. 调用 \`nowen_finance_overview\`${month ? `（month: "${month}"）` : ""}与 \`nowen_list_finance_accounts\` 汇总收支、结余与资产负债结构；`,
              "2. 调用 `nowen_list_finance_subscriptions` 统计每月/每年固定订阅支出与近期即将续费项目；",
              "3. 调用 `nowen_discover_finance_subscription_candidates` 检查历史流水里尚未建档的周期扣费候选，以及已有订阅可补全的匹配词建议；",
              "4. 调用 `nowen_list_finance_statement_summaries` 核对信用卡各月对账单是否连续无断档；",
              "5. 输出清晰简洁的中文体检报告与可执行优化建议，所有写入操作（如导入候选、补齐匹配词）必须先征得我确认。",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.prompt(
    "quick_expense_log",
    "从自然语言快速记一笔账（先匹配账户与分类，确认金额后再写入）",
    {
      description: z.string().min(1).describe("消费或收入描述，例如：中午微信支付吃了牛肉面 32.5 元"),
    },
    ({ description }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `请帮我把这条描述整理成一笔记账记录：「${description}」`,
              "1. 先调用 `nowen_list_finance_accounts` 与 `nowen_list_finance_categories` 查找最匹配的账户 ID 与分类 ID；",
              "2. 把金额精确换算成整数分（例如 32.50 元 = 3250 分）；",
              "3. 先向我展示将要记录的类型、金额、账户、分类、日期和备注，经我确认后再调用 `nowen_create_finance_transaction` 入账。",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.prompt(
    "inbox_note_triage",
    "整理收件箱与未归档笔记，给出归档、打标签与知识树整理建议",
    {
      focus: z.string().optional().describe("可选重点主题或笔记本名称"),
    },
    ({ focus }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `请帮我整理知识库中的收件箱与近期笔记${focus ? `（重点关注：${focus}）` : ""}：`,
              "1. 调用 `nowen_list_notebooks`、`nowen_list_notes` 与 `nowen_list_tags` 盘点现有目录和近期笔记；",
              "2. 识别重复主题、缺少标签或放错笔记本的笔记，给出清晰的归类整理方案；",
              "3. 如需调整目录结构，先使用 `nowen_preview_knowledge_tree_change` 预览，待我确认后再执行写入。",
            ].join("\n"),
          },
        },
      ],
    }),
  );

  registerNovelResources(server, api);
  registerNovelPrompts(server, api);
}

// ==================== 网文工坊 Resources ====================

function registerNovelResources(server: McpServer, api: NowenApiClient): void {
  const json = (uri: URL, body: unknown) => ({
    contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(body, null, 2) }],
  });
  const projectOf = (variables: Record<string, string | string[]>) => {
    const value = variables.projectId;
    return loadNovelProject(api, decodeURIComponent(Array.isArray(value) ? value[0] : value));
  };

  server.resource(
    "novel-projects",
    "nowen://novel/projects",
    { description: "当前授权空间内的网文作品列表，含角色、伏笔与超期伏笔数量（需 notes:read）", mimeType: "application/json" },
    async (uri) => json(uri, await api.listNovelProjects()),
  );

  server.resource(
    "novel-bible",
    new ResourceTemplate("nowen://novel/{projectId}/bible", { list: undefined }),
    { description: "作品设定全集：角色卡、伏笔状态机、文风锚点与禁词表（需 notes:read）", mimeType: "application/json" },
    async (uri, variables) => json(uri, describeNovelBible(await projectOf(variables))),
  );

  server.resource(
    "novel-foreshadowing-alerts",
    new ResourceTemplate("nowen://novel/{projectId}/foreshadowing-alerts", { list: undefined }),
    { description: "作品未回收与超期伏笔清单，按作品当前章节计算（需 notes:read）", mimeType: "application/json" },
    async (uri, variables) => {
      const { project, foreshadowings, overdue } = await projectOf(variables);
      return json(uri, {
        project: { id: project.id, title: project.title, currentChapter: project.currentChapter },
        overdue,
        unresolved: foreshadowings
          .filter((item) => item.status !== "resolved")
          .map(({ id, title, status, plantedChapter, expectedChapter, detail }) => ({ id, title, status, plantedChapter, expectedChapter, detail })),
      });
    },
  );
}

// ==================== 网文工坊 Prompts ====================

/** 低于它就是绿灯 */
const TARGET_SCORE = DEFAULT_RULES.scoring.yellowFrom;
const MAX_POLISH_ROUNDS = 3;

// Prompt 参数只能是字符串，很多客户端还会把没填的参数传成空字符串。
const argument = (description: string) => z.string().optional().describe(description);
const projectArgument = z.string().min(1).describe("作品 ID 或书名");
const chapterArgument = argument("章节号，例如 12 或 第十二章");
const castArgument = argument("出场角色，用逗号分隔；不填为全部，填“无”为不带");
const foreshadowingArgument = argument("涉及伏笔的标题，用逗号分隔；不填为所有未回收的，填“无”为不带");
const strictArgument = argument("填 true 使用严格模式；不填按作品设置");

const optional = (value: string | undefined) => value?.trim() || undefined;

function listArgument(value: string | undefined): string[] | undefined {
  const text = optional(value);
  if (!text) return undefined;
  if (text === "无" || text.toLowerCase() === "none") return [];
  return text.split(/[,，、;；\n]+/).map((item) => item.trim()).filter(Boolean);
}

function numberArgument(value: string | undefined, label: string): number | undefined {
  const text = optional(value);
  if (!text) return undefined;
  const number = /^\d+$/.test(text) ? Number(text) : label === "章节号" ? parseChapterNumber(text) : null;
  if (!number) throw new Error(`${label}无效：${text}`);
  return number;
}

const message = (...sections: Array<string | undefined>) => ({
  messages: [{
    role: "user" as const,
    content: { type: "text" as const, text: sections.filter(Boolean).join("\n\n") },
  }],
});

interface ChapterArguments {
  project: string;
  chapter?: string;
  title?: string;
  intent?: string;
  pov?: string;
  characters?: string;
  foreshadowings?: string;
}

async function packForPrompt(api: NowenApiClient, args: ChapterArguments): Promise<{
  detail: NovelProjectDetail;
  chapter: number | undefined;
  pack: ContextPack;
}> {
  const chapter = numberArgument(args.chapter, "章节号");
  const detail = await loadNovelProject(api, args.project, chapter);
  return {
    detail,
    chapter,
    pack: packContext(detail, {
      chapterNumber: chapter,
      chapterTitle: optional(args.title),
      intent: optional(args.intent),
      pov: optional(args.pov),
      characters: listArgument(args.characters),
      foreshadowings: listArgument(args.foreshadowings),
    }),
  };
}

function packNotes({ detail, pack }: { detail: NovelProjectDetail; pack: ContextPack }): string {
  return [
    `- 上下文包来自《${detail.project.title}》的设定库（projectId: "${detail.project.id}"，约 ${pack.tokenEstimate} Token）。`,
    pack.missing.length > 0 ? `- 设定库里没有：${pack.missing.join("、")}。先问我是新建还是写错了，不要自行编造。` : "",
    "- 需要核对前文时，用 `nowen_list_notes` 和 `nowen_read_note` 读前几章，不要凭空补情节。",
  ].filter(Boolean).join("\n");
}

/** 保存正文的步骤；作者指定了位置才写，已有内容先问再覆盖。 */
function saveSteps(target: { noteId?: string; notebookId?: string; title: string }): string {
  if (target.noteId) {
    return [
      `保存到章节笔记 \`${target.noteId}\`：先用 \`nowen_read_note\`（mode: "markdown"）查看现状。`,
      "笔记还没有正文就用 `nowen_update_note` 写入；已经有正文时，先告诉我会覆盖什么，我同意后再写。",
      "笔记是富文本（contentFormat 为 tiptap-json）时不要改它的格式，先问我是另存为 Markdown 章节还是逐段写入。",
    ].join("");
  }
  if (target.notebookId) {
    return `用 \`nowen_create_note\` 保存到笔记本 \`${target.notebookId}\`，标题「${target.title}」，contentFormat 用 "markdown"。`;
  }
  return "我没有指定保存位置，把正文直接发给我，不要写入任何笔记。";
}

function lintArguments(params: { noteId?: string; projectId?: string; strict?: boolean }): string {
  return [
    params.noteId ? `noteId: "${params.noteId}"` : "markdown: 完整正文",
    params.projectId ? `projectId: "${params.projectId}"` : "",
    params.strict === undefined ? "" : `strictMode: ${params.strict}`,
    "includeText: true",
  ].filter(Boolean).join("，");
}

const strictOf = (value: string | undefined) => {
  const text = optional(value)?.toLowerCase();
  return text === undefined ? undefined : text === "true";
};

function registerNovelPrompts(server: McpServer, api: NowenApiClient): void {
  server.prompt(
    "novel_beat_sheet",
    "网文·节拍表：自动拉取作品上下文包，把本章拆成 4–6 个带信息差、具体交锋动作与硬切钩子的场景节拍",
    {
      project: projectArgument,
      intent: z.string().min(1).describe("本章意图：谁要什么、被谁拦、结果怎样"),
      chapter: chapterArgument,
      characters: castArgument,
      foreshadowings: foreshadowingArgument,
      pov: argument("视角角色"),
      instruction: argument("补充要求"),
    },
    async (args) => {
      const packed = await packForPrompt(api, args);
      const { system, user } = buildBeatSheetMessages({
        template: packed.detail.project.prompts,
        contextMarkdown: packed.pack.markdown,
        instruction: optional(args.instruction),
      });
      return message(system, "---", user, "---", `# 说明\n\n${packNotes(packed)}\n- 只输出节拍表，然后停下来等我修改或确认，不要直接写正文。`);
    },
  );

  server.prompt(
    "novel_draft_chapter",
    "网文·起稿：挂载文风锚点、单视角锁定与禁词黑名单，按节拍写出毛坯正文，可选保存到指定章节笔记",
    {
      project: projectArgument,
      beats: argument("已确认的节拍表；不填则使用对话里刚确认的那份"),
      intent: argument("本章意图"),
      chapter: chapterArgument,
      title: argument("章节标题"),
      characters: castArgument,
      foreshadowings: foreshadowingArgument,
      pov: argument("视角角色，全章锁定"),
      targetWords: argument("目标字数，例如 3000"),
      noteId: argument("保存到这篇已有的章节笔记"),
      notebookId: argument("在这个笔记本里新建章节笔记"),
      instruction: argument("补充要求"),
    },
    async (args) => {
      const packed = await packForPrompt(api, args);
      const beats = optional(args.beats);
      const { system, user } = buildDraftMessages({
        template: packed.detail.project.prompts,
        contextMarkdown: packed.pack.markdown,
        beats,
        targetWords: numberArgument(args.targetWords, "目标字数"),
        instruction: optional(args.instruction),
      });
      const title = [packed.chapter ? `第${packed.chapter}章` : "", optional(args.title) || ""].filter(Boolean).join(" ") || "未命名章节";
      return message(system, "---", user, "---", [
        "# 说明\n",
        packNotes(packed),
        beats ? "" : "- 我没有附上节拍表：对话里有刚确认的就用那份；没有就先拆出节拍给我确认，再写正文。",
        `- ${saveSteps({ noteId: optional(args.noteId), notebookId: optional(args.notebookId), title })}`,
        `- 写完用 \`nowen_novel_lint_chapter\`（${lintArguments({ projectId: packed.detail.project.id })}）质检一次，告诉我评分和 HIGH 问题；清洗另用 novel_deai_polish。`,
      ].filter(Boolean).join("\n"));
    },
  );

  server.prompt(
    "novel_deai_polish",
    "网文·毒舌清洗：先做本地质检拿到精确行号与对话指纹问题，只做减法和精准替换，复检直到 AI 味达标",
    {
      noteId: z.string().min(1).describe("要清洗的章节笔记 ID"),
      project: argument("作品 ID 或书名；不填则按笔记所在目录或标签自动识别"),
      strictMode: strictArgument,
      targetScore: argument(`达标线，评分低于它才算通过，默认 ${TARGET_SCORE}`),
    },
    async (args) => {
      const reference = optional(args.project);
      const detail = reference ? await loadNovelProject(api, reference) : await matchNovelProject(api, args.noteId);
      const strict = strictOf(args.strictMode);
      const projectId = detail?.project.id;
      return message(
        resolveNovelPrompt("deai_polish", detail?.project.prompts),
        "---",
        `# 本次流程\n\n上面的规则约束清洗稿本身；步骤以这里为准。\n\n${[
          `1. 调用 \`nowen_novel_lint_chapter\`（${lintArguments({ noteId: args.noteId, projectId, strict })}）。\`lint.issues\` 是五维去 AI 味问题，\`dialogue.issues\` 是角色对话指纹问题，都带精确行号；\`numberedText\` 是带行号的正文。`,
          "2. 只依据这份报告和正文清洗，不参考之前的对话；能开子代理就交给一个没参与写作的子代理。只删和换，禁止加戏、水字数、补章末升华。",
          ...polishLoop({ projectId, strict, target: numberArgument(args.targetScore, "达标线") ?? TARGET_SCORE }, 3),
          "5. 把改动按「行号｜原句 → 新句」列给我，附清洗前后的评分与字数。我同意后再保存：Markdown 笔记用 `nowen_update_note` 写回全文；富文本笔记（lineBasis 为 block）用 `nowen_read_note`（mode: \"blocks\"）取得块 ID，再用 `nowen_update_block`、`nowen_delete_block` 逐块修改，保留原有样式。",
        ].join("\n")}`,
      );
    },
  );

  server.prompt(
    "novel_extract_state_diff",
    "网文·章末状态提取：扫描已定稿章节，列出物品消耗、伤势/位置/关系变化与新埋/回收伏笔，确认后回写设定库",
    {
      noteId: z.string().min(1).describe("已定稿的章节笔记 ID"),
      project: argument("作品 ID 或书名；不填则按笔记所在目录或标签自动识别"),
      chapter: argument("章节号；不填则从笔记标题识别"),
    },
    async (args) => {
      const reference = optional(args.project);
      const { lines, source } = await readChapter(api, args.noteId);
      const detail = reference ? await loadNovelProject(api, reference) : await matchNovelProject(api, args.noteId);
      if (!detail) throw new Error("这篇笔记还没有关联作品，请填写 project，或把作品绑定到它所在的笔记本");
      const chapter = numberArgument(args.chapter, "章节号") ?? parseChapterNumber(String(source.title ?? "")) ?? null;
      const { system, user } = buildStateDiffMessages({
        template: detail.project.prompts,
        text: linesToText(lines),
        chapter,
        bible: detail,
      });
      return message(system, "---", user, "---", `# 本次流程\n\n${stateDiffSteps(detail.project.id, chapter).map((step, index) => `${index + 1}. ${step}`).join("\n")}`);
    },
  );

  server.prompt(
    "novel_write_chapter_pipeline",
    "网文·一键写章：装包 → 节拍 → 起稿 → 本地质检 → 毒舌自清洗 → 复检达标 → 生成章末状态 Diff 待确认",
    {
      project: projectArgument,
      intent: z.string().min(1).describe("本章意图：谁要什么、被谁拦、结果怎样"),
      chapter: chapterArgument,
      title: argument("章节标题"),
      characters: castArgument,
      foreshadowings: foreshadowingArgument,
      pov: argument("视角角色，全章锁定"),
      targetWords: argument("目标字数，默认 3000"),
      noteId: argument("保存到这篇已有的章节笔记"),
      notebookId: argument("在这个笔记本里新建章节笔记"),
      strictMode: strictArgument,
    },
    async (args) => {
      const packed = await packForPrompt(api, args);
      const { project } = packed.detail;
      const strict = strictOf(args.strictMode);
      const targetWords = numberArgument(args.targetWords, "目标字数") ?? 3000;
      const title = [packed.chapter ? `第${packed.chapter}章` : "", optional(args.title) || ""].filter(Boolean).join(" ") || "未命名章节";
      const rule = (name: string, action: Parameters<typeof resolveNovelPrompt>[0]) =>
        `## ${name}\n\n${resolveNovelPrompt(action, project.prompts)}`;
      const stateSteps = stateDiffSteps(project.id, packed.chapter ?? null);
      return message(
        `# 任务\n\n写完《${project.title}》${title}，并走完去 AI 味闭环。按顺序做完下面的步骤，每步用一句话报进度；除了写着「等我确认」的地方，不用停下来。`,
        `# 步骤\n\n${[
          "1. 装包：下面的上下文包已经按设定库生成。中途需要增减角色或伏笔时，用 `nowen_novel_pack_context` 重新装包。",
          "2. 节拍：按「节拍规则」拆出 4–6 个场景节拍，列给我看。",
          `3. 起稿：按「起稿规则」写出约 ${targetWords} 字的毛坯正文。`,
          `4. 质检：调用 \`nowen_novel_lint_chapter\`（${lintArguments({ projectId: project.id, strict })}），拿到行号问题清单与对话指纹对比表。`,
          "5. 毒舌自清洗：换一副没参与写作的眼光，只依据质检报告和正文，按「清洗规则」做减法与精准替换；能开子代理就交给全新的子代理。",
          ...polishLoop({ projectId: project.id, strict, target: TARGET_SCORE }, 6),
          `8. 保存：${saveSteps({ noteId: optional(args.noteId), notebookId: optional(args.notebookId), title })}`,
          `9. 章末状态 Diff：按「状态提取规则」从定稿里提取变化。${stateSteps.join("")}`,
        ].join("\n")}`,
        `# 说明\n\n${packNotes(packed)}\n- 各条规则里“只输出……”的要求只约束那一步的产物，流程以上面的步骤为准。`,
        packed.pack.markdown,
        `# 规则\n\n${[
          rule("节拍规则", "beat_sheet"),
          rule("起稿规则", "draft"),
          rule("清洗规则", "deai_polish"),
          rule("状态提取规则", "state_diff"),
        ].join("\n\n")}`,
      );
    },
  );
}

/** 复检循环：两条连续的步骤，从 first 开始编号 */
function polishLoop(options: { projectId?: string; strict?: boolean; target: number }, first: number): string[] {
  return [
    `${first}. 复检：把清洗稿作为 markdown 再调用一次 \`nowen_novel_lint_chapter\`（${lintArguments(options)}）。评分低于 ${options.target} 且没有 HIGH 问题才算达标。`,
    `${first + 1}. 没达标就只针对剩余问题再清洗一轮，最多 ${MAX_POLISH_ROUNDS} 轮；仍不达标就停下来，把剩余问题列给我决定，不要为了降分删掉情节。清洗后的字数不得超过原文。`,
  ];
}

function stateDiffSteps(projectId: string, chapter: number | null): string[] {
  return [
    `规则里的 JSON 结构就是 \`nowen_novel_apply_state_diff\` 的参数，不用打印出来，直接调用它预览（projectId: "${projectId}"${chapter ? `，chapter: ${chapter}` : ""}，不带 confirmed）。`,
    "把返回的 plan 逐条展示给我：谁的什么状态从什么变成什么、新埋了哪些伏笔、推进或回收了哪些；skipped 里的条目说明原因。",
    "等我确认。我同意后，才用相同参数加 confirmed: true 和预览返回的 expectedRevision 写回；我要求修改的先改好再预览一次。",
  ];
}
