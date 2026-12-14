/** 配额可能在 DO 构造或路由查询时耗尽。仅识别平台明确报告的行数限制。 */
export function storageQuotaResponse(error: unknown): Response | undefined {
  if (!(error instanceof Error) || !/Exceeded allowed rows (read|written) in Durable Objects free tier\./.test(error.message)) {
    return undefined;
  }
  return Response.json({ code: "STORAGE_QUOTA_EXCEEDED", error: "存储服务暂不可用，请稍后重试" }, {
    status: 503, headers: { "Retry-After": "300", "Cache-Control": "no-store" },
  });
}
