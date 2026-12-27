import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { NowenApiClient } from "./api-client.js";

/**
 * 第一批高频生活与采集工具：
 * - 说说 / 每日记录（Diary）：发布、时间线、统计、上限查询、编辑与删除；
 * - 习惯打卡（Habits）：习惯列表、统计、创建、每日打卡与历史记录；
 * - 网页剪藏（URL Import）：将微信公众号文章 URL 一键抓取存为笔记。
 */
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期必须是 YYYY-MM-DD");
const send = (body: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] });
const errorResult = (error: unknown) => ({
  content: [{ type: "text" as const, text: `错误: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true as const,
});

export function registerLifestyleTools(server: McpServer, api: NowenApiClient): void {
  // ---------- 说说 / 每日记录（Diary） ----------

  server.tool(
    "nowen_get_diary_limits",
    "查询服务端说说媒体上限配置（单条最大图片数、视频数、单文件字节数与图视频互斥策略）",
    {},
    async () => {
      try { return send(await api.getDiaryLimits()); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_publish_diary",
    "经用户确认后发布一条个人说说（支持文本、心情与可选历史补录时间；受限 Token 需 diary:publish）",
    {
      contentText: z.string().trim().min(1).max(20000).describe("说说正文内容"),
      mood: z.string().max(40).optional().describe("可选心情标识，如 happy / peaceful / thinking / tired / love"),
      createdAt: z.string().max(40).optional().describe("可选补录时间，如 2026-12-06 09:30:00 或 ISO 8601"),
      images: z.array(z.string().min(1)).max(30).optional().describe("可选已上传说说图片附件 ID 列表"),
    },
    async (params) => {
      try { return send(await api.publishDiary(params)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_diary_timeline",
    "分页查询个人说说时间线，支持按日期范围、关键词、心情筛选（受限 Token 需 diary:read）",
    {
      limit: z.number().int().min(1).max(100).optional().describe("每页条数，默认 20，最多 100"),
      before: z.string().optional().describe("游标分页：上一页最后一条的 createdAt"),
      keyword: z.string().trim().min(1).max(100).optional(),
      mood: z.string().trim().min(1).max(40).optional(),
      from: dateKey.optional().describe("开始日期 YYYY-MM-DD"),
      to: dateKey.optional().describe("结束日期 YYYY-MM-DD"),
    },
    async (query) => {
      try { return send(await api.listDiaryTimeline(query)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_get_diary_stats",
    "获取个人说说总数与今日条数统计（受限 Token 需 diary:read）",
    {
      from: dateKey.optional(),
      to: dateKey.optional(),
    },
    async (query) => {
      try { return send(await api.getDiaryStats(query)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_update_diary",
    "经用户确认后编辑已有个人说说的文本、心情或时间（受限 Token 需 diary:write）",
    {
      diaryId: z.string().min(1),
      contentText: z.string().trim().min(1).max(20000).optional(),
      mood: z.string().max(40).optional(),
      createdAt: z.string().max(40).optional(),
    },
    async ({ diaryId, ...body }) => {
      try { return send(await api.updateDiary(diaryId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_delete_diary",
    "经用户明确确认后删除一条个人说说（受限 Token 需 diary:write）",
    { diaryId: z.string().min(1) },
    async ({ diaryId }) => {
      try { return send(await api.deleteDiary(diaryId)); }
      catch (error) { return errorResult(error); }
    },
  );

  // ---------- 习惯打卡（Habits，需 tasks:read / tasks:write） ----------

  server.tool(
    "nowen_list_habits",
    "列出个人空间的所有习惯及指定日期（默认今日）的打卡状态（需 tasks:read）",
    {
      date: dateKey.optional().describe("查询哪天的打卡状态 YYYY-MM-DD，默认今日"),
      includeArchived: z.boolean().optional().describe("是否包含已归档习惯"),
    },
    async (query) => {
      try { return send(await api.listHabits(query)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_get_habit_stats",
    "获取个人习惯打卡完成率、连续天数与区间统计（需 tasks:read）",
    {
      from: dateKey.optional().describe("统计起始日期 YYYY-MM-DD（含），默认不限"),
      to: dateKey.optional().describe("统计结束日期 YYYY-MM-DD（含），默认不限"),
      date: dateKey.optional().describe("连续天数从哪天往前算 YYYY-MM-DD，默认今日；不受 from/to 影响"),
    },
    async (query) => {
      try { return send(await api.getHabitStats(query)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_create_habit",
    "经用户确认后新建一个个人打卡习惯（需 tasks:write）",
    {
      title: z.string().trim().min(1).max(80).describe("习惯名称，如：每日阅读 30 分钟"),
      icon: z.string().max(40).optional(),
      color: z.string().max(32).optional(),
    },
    async (params) => {
      try { return send(await api.createHabit(params)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_checkin_habit",
    "经用户确认后为某个个人习惯记录或更新某日打卡状态（需 tasks:write）",
    {
      habitId: z.string().min(1),
      status: z.enum(["success", "partial", "failure"]).describe("打卡状态：success 完成 / partial 部分完成 / failure 未完成"),
      checkinDate: dateKey.optional().describe("打卡日期 YYYY-MM-DD，默认今日"),
      note: z.string().max(300).optional().describe("打卡备注"),
    },
    async ({ habitId, ...body }) => {
      try { return send(await api.checkinHabit(habitId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_habit_checkins",
    "查询单个个人习惯的历史打卡记录（需 tasks:read）",
    {
      habitId: z.string().min(1),
      from: dateKey.optional(),
      to: dateKey.optional(),
    },
    async ({ habitId, ...query }) => {
      try { return send(await api.listHabitCheckins(habitId, query)); }
      catch (error) { return errorResult(error); }
    },
  );

  // ---------- 网页剪藏（URL Import，需 notes:write） ----------

  server.tool(
    "nowen_import_url_article",
    "经用户确认后将微信公众号文章链接（https://mp.weixin.qq.com/s/...）抓取并保存为笔记（需 notes:write）",
    {
      url: z.string().url().describe("微信公众号文章链接（https://mp.weixin.qq.com/s/...）"),
      notebookId: z.string().min(1).optional().describe("目标笔记本 ID（受限 Token 必填且需在授权范围内；未传则默认存入「导入的文章」）"),
    },
    async (params) => {
      try { return send(await api.importUrlArticle(params)); }
      catch (error) { return errorResult(error); }
    },
  );
}
