import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { NowenApiClient } from "./api-client.js";

/**
 * 个人财务与资产中心 MCP 工具：
 * - 只读工具需要 Token scope `finance:read`；
 * - 写入工具需要 Token scope `finance:write` 且遵循用户审批边界；
 * - 金额、备注、对手方和物品名称属于隐私数据：这里绝不打印日志，仅返回给调用方。
 */
const MAX_PAGE_SIZE = 200;
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month 必须是 YYYY-MM");
const dateKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期必须是 YYYY-MM-DD");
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
  // ---------- 只读查询（finance:read） ----------

  server.tool(
    "nowen_finance_overview",
    "获取个人财务月度概览：收支、结余、近 6 个月趋势与净资产（只读，需 finance:read）",
    {
      month: month.optional().describe("统计月份 YYYY-MM，默认服务器当月"),
      includeAssets: z.boolean().optional().describe("净资产是否计入物品现值，默认 true"),
    },
    async ({ month, includeAssets }) => {
      try { return send(await api.getFinanceOverview({ month, includeAssets })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_finance_accounts",
    "列出个人财务账户及当前余额（只读，需 finance:read）",
    {
      includeArchived: z.boolean().optional().describe("是否包含已归档账户，默认 true"),
    },
    async ({ includeArchived }) => {
      try { return send(await api.listFinanceAccounts({ includeArchived })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_finance_categories",
    "列出个人财务的支出、收入与物品分类，记账和筛选流水前可先查询（只读，需 finance:read）",
    {
      kind: z.enum(["expense", "income", "asset"]).optional().describe("按分类类型筛选"),
    },
    async ({ kind }) => {
      try { return send(await api.listFinanceCategories({ kind })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_finance_transactions",
    "按月份分页列出个人收支流水，可按类型、账户、分类、物品或关键词筛选（只读，需 finance:read）",
    {
      month: month.describe("查询月份 YYYY-MM，一次只查一个月"),
      type: z.enum(["expense", "income", "transfer", "adjustment"]).optional(),
      accountId: z.string().min(1).optional(),
      categoryId: z.string().min(1).optional(),
      itemId: z.string().min(1).optional().describe("关联物品 ID"),
      source: z.string().trim().min(1).max(40).optional().describe("按来源标识筛选（如 alipay / wechat / cmb）"),
      keyword: z.string().trim().min(1).max(100).optional().describe("匹配备注、商户或标签"),
      ...page,
    },
    async ({ limit, offset, ...query }) => {
      try { return send({ month: query.month, ...paginate(await api.listFinanceTransactions(query), limit, offset) }); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_finance_assets",
    "分页列出个人物品资产及现值、折旧与回本进度（只读，需 finance:read）",
    {
      status: z.enum(["active", "idle", "sold", "retired"]).optional(),
      categoryId: z.string().min(1).optional(),
      keyword: z.string().trim().min(1).max(100).optional().describe("匹配物品名称或备注"),
      ...page,
    },
    async ({ limit, offset, ...query }) => {
      try { return send(paginate(await api.listFinanceAssets(query), limit, offset)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_get_finance_asset",
    "获取单个物品的折旧、回本进度、日均成本及关联流水（只读，需 finance:read）",
    { assetId: z.string().min(1) },
    async ({ assetId }) => {
      try { return send(await api.getFinanceAsset(assetId)); }
      catch (error) { return errorResult(error); }
    },
  );

  // ---------- 记账、账户与资产写入（finance:write） ----------

  server.tool(
    "nowen_create_finance_transaction",
    "经用户确认后记录一笔个人收支或转账流水，金额单位为整数分（如 ¥35.50 传 3550）；需 finance:write",
    {
      type: z.enum(["expense", "income", "transfer"]).describe("流水类型：expense 支出 / income 收入 / transfer 转账"),
      amountCents: z.number().int().positive().describe("正整数分，如 3550 表示 35.50 元"),
      accountId: z.string().min(1).describe("账户 ID（转账时为转出账户）"),
      targetAccountId: z.string().min(1).optional().describe("转账目标账户 ID（仅 transfer 必填）"),
      categoryId: z.string().min(1).optional().describe("分类 ID（可先调 nowen_list_finance_categories 获取）"),
      occurredOn: dateKey.describe("发生日期 YYYY-MM-DD"),
      note: z.string().max(2000).optional().describe("备注说明"),
      tags: z.array(z.string().trim().min(1).max(32)).max(20).optional().describe("标签数组"),
      payee: z.string().max(200).optional().describe("交易对方 / 商户名称"),
      source: z.string().max(40).optional().describe("来源平台或账单标识（如 alipay / wechat / cmb-daily）"),
      externalId: z.string().max(160).nullable().optional().describe("外部单号（同用户下唯一，用于去重）"),
      importHash: z.string().max(128).nullable().optional().describe("外部导入行指纹（用于去重协同）"),
      timeAmountHash: z.string().max(128).nullable().optional().describe("时间+金额指纹（用于跨平台去重）"),
      amountGrossCents: z.number().int().nonnegative().nullable().optional().describe("退款前原金额（整数分）"),
      refundCents: z.number().int().nonnegative().optional().describe("累计退款金额（整数分）"),
      createAssetItem: z.object({
        name: z.string().trim().min(1).max(80),
        categoryId: z.string().min(1).optional(),
      }).optional().describe("仅支出可用：同时录入「我的物品」"),
    },
    async (params) => {
      try { return send(await api.createFinanceTransaction(params)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_update_finance_transaction",
    "经用户确认后修改已有个人流水（金额单位为整数分），需 finance:write",
    {
      transactionId: z.string().min(1),
      amountCents: z.number().int().positive().optional(),
      accountId: z.string().min(1).optional(),
      targetAccountId: z.string().min(1).nullable().optional(),
      categoryId: z.string().min(1).nullable().optional(),
      occurredOn: dateKey.optional(),
      note: z.string().max(2000).optional(),
      tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
      payee: z.string().max(200).optional(),
      source: z.string().max(40).optional(),
      externalId: z.string().max(160).nullable().optional(),
      importHash: z.string().max(128).nullable().optional(),
      timeAmountHash: z.string().max(128).nullable().optional(),
      amountGrossCents: z.number().int().nonnegative().nullable().optional(),
      refundCents: z.number().int().nonnegative().optional(),
    },
    async ({ transactionId, ...body }) => {
      try { return send(await api.updateFinanceTransaction(transactionId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_delete_finance_transaction",
    "经用户明确确认后软删除一笔个人流水并自动回滚账户余额，需 finance:write",
    { transactionId: z.string().min(1) },
    async ({ transactionId }) => {
      try { return send(await api.deleteFinanceTransaction(transactionId)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_create_finance_account",
    "经用户确认后新建个人资金账户（信用卡欠款初始余额传负数分），需 finance:write",
    {
      name: z.string().trim().min(1).max(60),
      type: z.enum(["cash", "bank", "ewallet", "credit", "investment", "other"]),
      initialBalanceCents: z.number().int().optional().describe("期初余额（整数分，信用卡欠款填负数），默认 0"),
      includeInNetWorth: z.boolean().optional().describe("是否计入总净值，默认 true"),
      note: z.string().max(200).optional(),
    },
    async (params) => {
      try { return send(await api.createFinanceAccount(params)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_adjust_finance_account",
    "经用户确认后按实际余额校准账户余额（系统自动生成差额校准流水，不改动历史账目），需 finance:write",
    {
      accountId: z.string().min(1),
      actualBalanceCents: z.number().int().describe("校准后的目标实际余额（整数分，信用卡欠款为负数）"),
      occurredOn: dateKey.optional().describe("校准日期 YYYY-MM-DD"),
      note: z.string().max(200).optional(),
    },
    async ({ accountId, ...body }) => {
      try { return send(await api.adjustFinanceAccount(accountId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_sell_finance_asset",
    "经用户确认后将一件在役/闲置物品标记为「卖出回血」并按成交价生成收入流水，需 finance:write",
    {
      assetId: z.string().min(1),
      soldPriceCents: z.number().int().min(0).describe("成交价（整数分，0 表示仅标已售出不入账）"),
      soldOn: dateKey.describe("售出日期 YYYY-MM-DD"),
      accountId: z.string().min(1).optional().describe("收款账户 ID（成交价 > 0 时必填）"),
      note: z.string().max(200).optional(),
    },
    async ({ assetId, ...body }) => {
      try { return send(await api.sellFinanceAsset(assetId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  // ---------- 订阅服务与候选自动识别（#949 / #957） ----------

  server.tool(
    "nowen_list_finance_subscriptions",
    "列出个人周期性订阅与水电网账单（含月均/年均固定支出、到期倒计时与历史统计），需 finance:read",
    {
      kind: z.enum(["membership", "utility"]).optional(),
      status: z.enum(["active", "paused", "cancelled", "ended"]).optional(),
      keyword: z.string().trim().min(1).max(100).optional(),
      withStats: z.boolean().optional().describe("是否附带历史自动对账统计，默认 true"),
      today: dateKey.optional(),
    },
    async ({ withStats = true, ...query }) => {
      try { return send(await api.listFinanceSubscriptions({ ...query, withStats: withStats ? "1" : undefined })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_get_finance_subscription",
    "获取单个订阅的详情、近 12 个月消费趋势、缴费记录与强弱匹配流水，需 finance:read",
    {
      subscriptionId: z.string().min(1),
      today: dateKey.optional(),
    },
    async ({ subscriptionId, today }) => {
      try { return send(await api.getFinanceSubscription(subscriptionId, { today })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_create_finance_subscription",
    "经用户确认后创建一个周期性订阅或水电网账单，需 finance:write",
    {
      name: z.string().trim().min(1).max(80),
      kind: z.enum(["membership", "utility"]).optional(),
      amountCents: z.number().int().min(0).describe("每期金额（整数分）"),
      cycle: z.enum(["weekly", "monthly", "quarterly", "yearly", "custom"]).optional(),
      cycleDays: z.number().int().min(1).max(3650).optional().describe("仅 cycle=custom 时必填"),
      startedOn: dateKey.optional(),
      endedOn: dateKey.optional().describe("可选结束日期 YYYY-MM-DD"),
      totalCount: z.number().int().min(1).max(999).optional().describe("可选计划扣费总次数"),
      nextDueOn: dateKey.optional(),
      autoRenew: z.boolean().optional(),
      accountId: z.string().min(1).optional(),
      categoryId: z.string().min(1).optional(),
      matchKeywords: z.string().max(400).optional().describe("逗号分隔的流水匹配词"),
      status: z.enum(["active", "paused", "cancelled", "ended"]).optional(),
      note: z.string().max(500).optional(),
    },
    async (params) => {
      try { return send(await api.createFinanceSubscription(params)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_update_finance_subscription",
    "经用户确认后修改已有订阅（例如补全 matchKeywords、调整金额/周期或暂停/恢复），需 finance:write",
    {
      subscriptionId: z.string().min(1),
      name: z.string().trim().min(1).max(80).optional(),
      kind: z.enum(["membership", "utility"]).optional(),
      amountCents: z.number().int().min(0).optional(),
      cycle: z.enum(["weekly", "monthly", "quarterly", "yearly", "custom"]).optional(),
      cycleDays: z.number().int().min(1).max(3650).nullable().optional(),
      startedOn: dateKey.nullable().optional(),
      endedOn: dateKey.nullable().optional(),
      totalCount: z.number().int().min(1).max(999).nullable().optional(),
      nextDueOn: dateKey.nullable().optional(),
      autoRenew: z.boolean().optional(),
      matchKeywords: z.string().max(400).optional(),
      status: z.enum(["active", "paused", "cancelled", "ended"]).optional(),
      note: z.string().max(500).optional(),
    },
    async ({ subscriptionId, ...body }) => {
      try { return send(await api.updateFinanceSubscription(subscriptionId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_renew_finance_subscription",
    "经用户确认后标记订阅已续费、推进下次到期日，并可选同步生成一笔支出流水，需 finance:write",
    {
      subscriptionId: z.string().min(1),
      paidOn: dateKey.optional().describe("实付日期 YYYY-MM-DD"),
      amountCents: z.number().int().min(0).optional(),
      createTransaction: z.boolean().optional().describe("是否同步写入支出流水"),
      accountId: z.string().min(1).optional(),
      note: z.string().max(500).optional(),
    },
    async ({ subscriptionId, ...body }) => {
      try { return send(await api.renewFinanceSubscription(subscriptionId, body)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_discover_finance_subscription_candidates",
    "扫描历史支出流水自动发现周期扣费候选（跨账户聚合+中位数周期推断）及已有订阅漏匹配补词建议（只读，需 finance:read）",
    {
      today: dateKey.optional(),
      includeStopped: z.boolean().optional().describe("是否包含超过 100 天未扣费的可能已停用候选，默认 true"),
      minCount: z.number().int().min(2).max(20).optional().describe("最少出现次数，默认 2"),
    },
    async (query) => {
      try { return send(await api.discoverFinanceSubscriptionCandidates(query)); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_import_finance_subscription_candidates",
    "经用户逐项确认后，将识别出的订阅候选批量原子导入为正式订阅，需 finance:write",
    {
      items: z.array(
        z.object({
          name: z.string().trim().min(1).max(80),
          kind: z.enum(["membership", "utility"]).optional(),
          amountCents: z.number().int().min(0),
          cycle: z.enum(["weekly", "monthly", "quarterly", "yearly", "custom"]).optional(),
          cycleDays: z.number().int().min(1).max(3650).nullable().optional(),
          startedOn: dateKey.nullable().optional(),
          endedOn: dateKey.nullable().optional(),
          totalCount: z.number().int().min(1).max(999).nullable().optional(),
          nextDueOn: dateKey.nullable().optional(),
          autoRenew: z.boolean().optional(),
          accountId: z.string().min(1).nullable().optional(),
          categoryId: z.string().min(1).nullable().optional(),
          matchKeywords: z.union([z.string().max(400), z.array(z.string().max(80))]).optional(),
          status: z.enum(["active", "paused", "cancelled", "ended"]).optional(),
          note: z.string().max(500).optional(),
        }),
      ).min(1).max(100),
      today: dateKey.optional(),
    },
    async ({ items, today }) => {
      try { return send(await api.importFinanceSubscriptionCandidates(items, { today })); }
      catch (error) { return errorResult(error); }
    },
  );

  // ---------- 账单导入批次与银行对账单摘要（#956） ----------

  server.tool(
    "nowen_list_finance_import_batches",
    "查看历史账单导入批次记录及入账/重复/状态统计（只读，需 finance:read）",
    {},
    async () => {
      try { return send(await api.listFinanceImportBatches()); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_list_finance_statement_summaries",
    "查看已导入的银行/信用卡各月对账单结构化摘要与对账差额（只读，需 finance:read）",
    {
      accountId: z.string().min(1).optional().describe("按信用卡账户 ID 筛选"),
    },
    async ({ accountId }) => {
      try { return send(await api.listFinanceStatementSummaries({ accountId })); }
      catch (error) { return errorResult(error); }
    },
  );

  server.tool(
    "nowen_revert_finance_import_batch",
    "经用户明确确认后撤销一个已导入的账单批次（软删除该批流水并无损恢复跨期退款冲减的原消费），需 finance:write",
    { batchId: z.string().min(1) },
    async ({ batchId }) => {
      try { return send(await api.revertFinanceImportBatch(batchId)); }
      catch (error) { return errorResult(error); }
    },
  );
}
