import { SyncError } from "./errors";

/**
 * 校验用户填写的 Nowen 服务器地址，不合规时抛出 INVALID_PAYLOAD。
 *
 * 不按网段限制：桌面端连接家里的 NAS、局域网或本机服务都是正常用法。
 * 返回用户填写的原样（只去掉首尾空白和末尾斜杠）：已有的同步配置按字符串匹配，
 * 改写成规范形式会让它们对不上，变成重新全量同步。
 */
export function parseServerUrl(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  // 参数和 # 会吞掉后面拼接的接口路径；写在地址里的账号密码会随配置落库和显示。
  if (/^https?:\/\/[^/]/i.test(text) && !/[\s\\?#]/.test(text)) {
    try {
      const url = new URL(text);
      if (!url.username && !url.password) return text;
    } catch {
      // 地址写错，走下面的统一提示。
    }
  }
  throw new SyncError("INVALID_PAYLOAD", "服务器地址应以 http:// 或 https:// 开头，不能带账号、参数或 #");
}

/**
 * 服务器要求跳转时返回对应的错误，否则返回 null。
 *
 * 带着密码、令牌或笔记内容的请求都用 redirect: "manual" 发出，从不跟随跳转：
 * 307/308 会把请求体原样转给服务器指定的任意地址，包括内网里的其他服务。
 * 跨源跳转本来就会丢掉授权头，同步从来没有靠它成功过，所以正常部署不受影响。
 *
 * 归为可重试：公共 Wi-Fi 的登录页同样表现为跳转，网络恢复后应自动继续。
 */
export function redirectError(response: { status: number }): SyncError | null {
  if (![301, 302, 303, 307, 308].includes(response.status)) return null;
  return new SyncError(
    "SERVER_ERROR",
    "服务器把请求转到了另一个地址，请直接填写最终地址（通常以 https:// 开头）",
    { reason: `HTTP_${response.status}_REDIRECT` },
  );
}
