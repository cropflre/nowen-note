import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { NowenApiClient } from "./api-client.js";

/**
 * 个人财务与资产中心只读工具，需要 Token scope finance:read。
 * 金额、备注和物品名称属于隐私数据：这里不写任何日志，只把结果返回给调用方。
 * 列表一次最多返回 200 条，流水必须按单个月份查询，避免一次导出海量明细。
 */
const MAX_PAGE_SIZE = 200;
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month 必须是 YYYY-MM");
const page = {
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE).optional().describe(`每页条数，默认 50，最多 ${MAX_PAGE_SIZE}`),
  offset: z.number().int().min(0).optional().describe("跳过的条数，默认 0"),
};

const send = (body: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] });
const errorResult = (error: unknown) => ({
  content: [{ type: "text" as const, text: `错误: ${error instanceof Error ? error.message : String(error)}` }],
  isError: true as const,
});

function paginate<T>(items: T[], limit = 50, offset = 0) {
  const pageItems = items.slice(offset, offset + limit);
  return { total: items.length, offset, limit, hasMore: offset + pageItems.length < items.length, items: pageItems };
}

export function registerFinanceTools(server: McpServer, api: NowenApiClient): void {
  server.tool("nowen_finance_overview",
    "获取个人财务月度概览：收支、结余、近 6 个月趋势与净资产（只读，需 finance:read）",
    {
      month: month.optional().describe("统计月份 YYYY-MM，默认服务器当月"),
      includeAssets: z.boolean().optional().describe("净资产是否计入物品现值，默认 true"),
    }, async ({ month, includeAssets }) => {
      try { return send(await api.getFinanceOverview({ month, includeAssets })); }
      catch (error) { return errorResult(error); }
    });

  server.tool("nowen_list_finance_accounts",
    "列出个人财务账户及当前余额（只读，需 finance:read）",
    {
      includeArchived: z.boolean().optional().describe("是否包含已归档账户，默认 true"),
    }, async ({ includeArchived }) => {
      try { return send(await api.listFinanceAccounts({ includeArchived })); }
      catch (error) { return errorResult(error); }
    });

  server.tool("nowen_list_finance_transactions",
    "按月份分页列出个人收支流水，可按类型、账户、分类、物品或关键词筛选（只读，需 finance:read）",
    {
      month: month.describe("查询月份 YYYY-MM，一次只查一个月"),
      type: z.enum(["expense", "income", "transfer", "adjustment"]).optional(),
      accountId: z.string().min(1).optional(),
      categoryId: z.string().min(1).optional(),
      itemId: z.string().min(1).optional().describe("关联物品 ID"),
      keyword: z.string().trim().min(1).max(100).optional().describe("匹配备注或标签"),
      ...page,
    }, async ({ limit, offset, ...query }) => {
      try { return send({ month: query.month, ...paginate(await api.listFinanceTransactions(query), limit, offset) }); }
      catch (error) { return errorResult(error); }
    });

  server.tool("nowen_list_finance_assets",
    "分页列出个人物品资产及现值、折旧与回本进度（只读，需 finance:read）",
    {
      status: z.enum(["active", "idle", "sold", "retired"]).optional(),
      categoryId: z.string().min(1).optional(),
      keyword: z.string().trim().min(1).max(100).optional().describe("匹配物品名称或备注"),
      ...page,
    }, async ({ limit, offset, ...query }) => {
      try { return send(paginate(await api.listFinanceAssets(query), limit, offset)); }
      catch (error) { return errorResult(error); }
    });

  server.tool("nowen_get_finance_asset",
    "获取单个物品的折旧、回本进度、日均成本及关联流水（只读，需 finance:read）",
    { assetId: z.string().min(1) },
    async ({ assetId }) => {
      try { return send(await api.getFinanceAsset(assetId)); }
      catch (error) { return errorResult(error); }
    });
}
