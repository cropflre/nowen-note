import { getAccessToken } from "./authSession";
import { normalizeServerBaseUrl } from "./serverUrl";

function currentServerUrl(): string {
  try { return normalizeServerBaseUrl(localStorage.getItem("nowen-server-url") || "").replace(/\/+$/, ""); } catch { return ""; }
}

/** 只读出令牌里的用户编号，用来防止把一个账号的本机数据用另一个账号的身份发出去；真伪由服务端验证。 */
export function tokenUserId(token: string | null | undefined): string | null {
  try {
    const body = token!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(body.padEnd(Math.ceil(body.length / 4) * 4, "="))) as Record<string, unknown>;
    const value = claims.userId || claims.id || claims.sub;
    return typeof value === "string" && value ? value : null;
  } catch { return null; }
}

/**
 * 当前登录的还是不是这个账号。续期后令牌不同但用户相同，仍是同一个账号；
 * 退出登录、换用户或换服务器后，本机队列里的内容不能再用现在的身份发出去。
 */
export function isActiveAccount(account: { token: string; userId: string; serverUrl: string }): boolean {
  const token = getAccessToken();
  if (!token || (token !== account.token && tokenUserId(token) !== account.userId)) return false;
  const serverUrl = currentServerUrl();
  return !serverUrl || serverUrl === account.serverUrl;
}
