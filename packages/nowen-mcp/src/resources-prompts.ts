import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { NowenApiClient } from "./api-client.js";
import { isEncryptedContentFormat } from "./note-format.js";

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
}
