import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { NowenApiClient } from "./api-client.js";
import { buildReadNoteResult, isEncryptedContentFormat } from "./note-format.js";

/**
 * 第二批完整度工具：
 * - 日记（Journals）：打开/创建某日日记、日记列表与归档；
 * - 任务增强：日计划（Day Plans）、时间块（Time Blocks）、任务估时、任务标签与视图、提醒更新/延后；
 * - 笔记生命周期：笔记回收站查看与恢复、笔记模板管理与套用、笔记历史版本查看与恢复。
 */
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期必须是 YYYY-MM-DD");
const send = (body: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] });
const errorResult = (error: unknown) => ({
  content: [{ type: "text" as const, text: `错误: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true as const,
});

export function registerProductivityTools(server: McpServer, api: NowenApiClient): void {
  // ---------- 日记（Journals，需 notes:read / notes:write） ----------

  server.tool(
    "nowen_open_today_journal",
    "经用户确认后打开或自动创建指定日期（默认今日）的个人日记笔记，返回笔记 ID 与内容；后续可用 nowen_update_note 写入正文（需 notes:write）",
    {
      localDate: dateKey.optional().describe("日记日期 YYYY-MM-DD，默认今日"),
    },
    async ({ localDate }) => {
      try {
        const res = await api.openTodayJournal(localDate);
        if (res?.note) {
          return send({
            ...res,
            note: buildReadNoteResult(res.note),
          });
        }
        return send(res);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "nowen_list_journals",
    "列出个人日记笔记，可按年份与月份筛选（需 notes:read）",
    {
      year: z.string().regex(/^\d{4}$/).optional().describe("年份 YYYY"),
      month: z.string().regex(/^(0[1-9]|1[0-2])$/).optional().describe("月份 MM"),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
    async (query) => {
      try { return send(await api.listJournals(query)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_get_journal_archive",
    "获取个人日记按年/月聚合的归档目录（需 notes:read）",
    {},
    async () => {
      try { return send(await api.getJournalArchive()); }
      catch (error) { return errorResult(error); }
    },
  );

  // ---------- 任务日计划 / 时间块 / 估时 / 标签 / 提醒更新（tasks:read / tasks:write） ----------

  server.tool(
    "nowen_get_task_day_plan",
    "获取某日的个人任务日计划（当日任务清单与最多 3 个焦点任务），需 tasks:read",
    { date: dateKey.describe("计划日期 YYYY-MM-DD") },
    async ({ date }) => {
      try { return send(await api.getTaskDayPlan(date)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_set_task_day_plan",
    "经用户确认后设置某日的个人任务日计划（taskIds 为当日安排，focusTaskIds 为焦点任务子集），需 tasks:write",
    {
      date: dateKey,
      taskIds: z.array(z.string().min(1)).max(100),
      focusTaskIds: z.array(z.string().min(1)).max(3).optional(),
    },
    async ({ date, taskIds, focusTaskIds = [] }) => {
      try { return send(await api.setTaskDayPlan({ date, taskIds, focusTaskIds })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_task_time_blocks",
    "按时间范围查询个人任务时间块安排（Time Blocking），需 tasks:read",
    {
      from: z.string().optional().describe("开始时间 ISO 8601 或 YYYY-MM-DD"),
      to: z.string().optional().describe("结束时间 ISO 8601 或 YYYY-MM-DD"),
    },
    async (query) => {
      try { return send(await api.listTaskTimeBlocks(query)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_create_task_time_block",
    "经用户确认后为个人任务安排一个日程时间块，需 tasks:write",
    {
      taskId: z.string().min(1),
      startAt: z.string().min(1).describe("开始时间 ISO 8601，如 2026-12-06T09:00:00Z"),
      endAt: z.string().min(1).describe("结束时间 ISO 8601，如 2026-12-06T10:30:00Z"),
      timeZone: z.string().max(64).optional().describe("可选 IANA 时区，如 Asia/Shanghai"),
    },
    async (params) => {
      try { return send(await api.createTaskTimeBlock(params)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_update_task_time_block",
    "经用户确认后调整已有任务时间块的起止时间，需 tasks:write",
    {
      blockId: z.string().min(1),
      startAt: z.string().min(1).optional(),
      endAt: z.string().min(1).optional(),
      timeZone: z.string().max(64).optional(),
    },
    async ({ blockId, ...body }) => {
      try { return send(await api.updateTaskTimeBlock(blockId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_delete_task_time_block",
    "经用户确认后删除一个个人任务时间块（不删除任务本身），需 tasks:write",
    { blockId: z.string().min(1) },
    async ({ blockId }) => {
      try { return send(await api.deleteTaskTimeBlock(blockId)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_set_task_estimate",
    "经用户确认后设置或清除个人任务的预计耗时（分钟），需 tasks:write",
    {
      taskId: z.string().min(1),
      estimatedMinutes: z.number().int().min(1).max(10080).nullable().describe("预计分钟数，传 null 清除"),
    },
    async ({ taskId, estimatedMinutes }) => {
      try { return send(await api.setTaskEstimate(taskId, estimatedMinutes)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_get_task_metadata",
    "获取个人任务标签列表、任务-标签关联映射与已保存筛选视图，需 tasks:read",
    {},
    async () => {
      try { return send(await api.getTaskMetadata()); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_create_task_label",
    "经用户确认后创建一个个人任务标签，需 tasks:write",
    {
      name: z.string().trim().min(1).max(40),
      color: z.string().max(32).optional(),
    },
    async (params) => {
      try { return send(await api.createTaskLabel(params)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_set_task_labels",
    "经用户确认后设置某条个人任务的标签 ID 列表，需 tasks:write",
    {
      taskId: z.string().min(1),
      labelIds: z.array(z.string().min(1)).max(30),
    },
    async ({ taskId, labelIds }) => {
      try { return send(await api.setTaskLabels(taskId, labelIds)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_update_task_reminder",
    "经用户确认后修改个人任务提醒的提前分钟数、启停开关或延后时间（snoozedUntil），需 tasks:write",
    {
      reminderId: z.string().min(1),
      offsetMinutes: z.number().int().min(0).max(60 * 24 * 365).optional(),
      enabled: z.boolean().optional(),
      snoozedUntil: z.string().nullable().optional().describe("延后到指定 ISO 8601 时间，传 null 取消延后"),
    },
    async ({ reminderId, ...body }) => {
      try { return send(await api.updateTaskReminder(reminderId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  // ---------- 笔记回收站 / 笔记模板 / 笔记历史版本 ----------

  server.tool(
    "nowen_list_trashed_notes",
    "列出笔记回收站中可恢复的笔记及统计摘要（只读，受笔记本权限范围约束，需 notes:read）",
    {
      limit: z.number().int().min(1).max(200).optional(),
    },
    async ({ limit = 50 }) => {
      try {
        const [items, summary] = await Promise.all([
          api.listTrashedNotes(),
          api.getNoteTrashSummary().catch(() => null),
        ]);
        const sliced = Array.isArray(items) ? items.slice(0, limit) : [];
        return send({
          total: Array.isArray(items) ? items.length : 0,
          summary,
          items: sliced.map((n: any) => ({
            id: n.id,
            title: n.title,
            notebookId: n.notebookId,
            trashedAt: n.trashedAt ?? null,
            updatedAt: n.updatedAt ?? null,
            isLocked: Boolean(n.isLocked),
          })),
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "nowen_restore_trashed_note",
    "经用户确认后从回收站恢复一篇已删除笔记（若原父笔记本也在回收站中会一并恢复），需 notes:write",
    { noteId: z.string().min(1) },
    async ({ noteId }) => {
      try { return send(await api.restoreTrashedNote(noteId)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_note_templates",
    "列出当前空间可用的笔记模板列表（需 notes:read）",
    {
      parentId: z.string().min(1).optional(),
    },
    async ({ parentId }) => {
      try { return send(await api.listNoteTemplates({ parentId })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_create_note_from_template",
    "经用户确认后基于指定笔记模板快速创建一篇新笔记，需 notes:write",
    {
      templateId: z.string().min(1),
      parentId: z.string().min(1).nullable().optional().describe("目标目录节点/笔记本 ID，可不传"),
    },
    async ({ templateId, parentId }) => {
      try { return send(await api.createNoteFromTemplate(templateId, parentId)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_create_template_from_note",
    "经用户确认后将一篇已有笔记另存为可复用的笔记模板，需 notes:write",
    {
      noteId: z.string().min(1),
      name: z.string().trim().min(1).max(80).describe("模板名称"),
    },
    async ({ noteId, name }) => {
      try { return send(await api.createTemplateFromNote(noteId, name)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_note_versions",
    "查看一篇笔记的历史版本列表（版本号、修改类型与时间），需 notes:read",
    {
      noteId: z.string().min(1),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
    async ({ noteId, limit, offset }) => {
      try { return send(await api.listNoteVersions(noteId, { limit, offset })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_read_note_version",
    "读取笔记某个历史版本的完整内容（转为 Markdown 方便对比差异），需 notes:read",
    {
      noteId: z.string().min(1),
      versionId: z.string().min(1),
    },
    async ({ noteId, versionId }) => {
      try {
        const version = await api.readNoteVersion(noteId, versionId);
        if (isEncryptedContentFormat(version?.contentFormat)) {
          throw new Error("加密笔记的历史版本不支持通过 MCP 读取明文");
        }
        return send(version);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "nowen_restore_note_version",
    "经用户明确确认后将笔记恢复到指定历史版本（恢复前服务端会自动保存当前内容快照），需 notes:write",
    {
      noteId: z.string().min(1),
      versionId: z.string().min(1),
    },
    async ({ noteId, versionId }) => {
      try { return send(await api.restoreNoteVersion(noteId, versionId)); }
      catch (error) { return errorResult(error); }
    },
  );
}
