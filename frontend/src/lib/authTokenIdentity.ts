/** 只读出令牌里的用户编号，用来防止把一个账号的本机数据用另一个账号的身份发出去；真伪由服务端验证。 */
export function tokenUserId(token: string | null | undefined): string | null {
  try {
    const body = token!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(body.padEnd(Math.ceil(body.length / 4) * 4, "="))) as Record<string, unknown>;
    const value = claims.userId || claims.id || claims.sub;
    return typeof value === "string" && value ? value : null;
  } catch { return null; }
}

/** 续期后令牌不同但用户相同，仍是同一个账号。 */
export function belongsToAccount(activeToken: string | null, account: { token: string; userId: string }): boolean {
  return activeToken === account.token || tokenUserId(activeToken) === account.userId;
}
