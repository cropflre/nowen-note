import { getAccessToken } from "./authSession";

// 只合并同一服务和登录态下尚未完成的读取。成功、失败都不缓存结果。
export function shareCloudflareRead<T>(baseUrl: () => string, read: () => Promise<T>): () => Promise<T> {
  let pending: { server: string; token: string | null; result: Promise<T> } | undefined;
  return () => {
    if (import.meta.env.VITE_NOWEN_CLOUDFLARE !== "1") return read();
    const server = baseUrl();
    const token = getAccessToken();
    if (pending && pending.server === server && pending.token === token) return pending.result;
    const result = read().finally(() => {
      if (pending?.result === result) pending = undefined;
    });
    pending = { server, token, result };
    return result;
  };
}
