const MARGIN_MS = 60_000;
const MIN_GAP_MS = 30_000;
/** setTimeout 的上限约 24.8 天，超过会立即触发。 */
const MAX_DELAY_MS = 2_147_000_000;

interface TokenTimes { expiresAt: number; lifetime: number | null }

function readTimes(token: string | null): TokenTimes | null {
  try {
    const encoded = token!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp, iat } = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "="))) as { exp?: unknown; iat?: unknown };
    if (typeof exp !== "number") return null;
    return { expiresAt: exp * 1000, lifetime: typeof iat === "number" && exp > iat ? (exp - iat) * 1000 : null };
  } catch { return null; }
}

/**
 * 离下一次续期还有多少毫秒，0 表示现在就续。
 *
 * 本次运行中刚拿到的令牌只看它自己的有效时长，不和手机时钟比较：手机快 14 分钟以上时，
 * 15 分钟的令牌一到手就像是快过期了，会不停续期。启动时留下的旧令牌不知道何时签发，只能按手机时钟估计。
 */
export function tokenRenewalDelay(
  token: string | null,
  now: number,
  { receivedAt = null, lastAttemptAt = null }: { receivedAt?: number | null; lastAttemptAt?: number | null } = {},
): number {
  const times = readTimes(token);
  const useful = times?.lifetime == null ? null
    : times.lifetime < 2 * MARGIN_MS ? times.lifetime / 2 : times.lifetime - MARGIN_MS;
  let delay = 0;
  if (receivedAt !== null && useful !== null) delay = receivedAt + useful - now;
  else if (times) delay = Math.min(times.expiresAt - now - MARGIN_MS, useful ?? Infinity);
  // 任何触发方式（定时、回到前台、窗口聚焦）两次续期至少隔 30 秒；时钟被往回调时不会一直等下去。
  const gap = lastAttemptAt === null ? 0 : Math.min(lastAttemptAt + MIN_GAP_MS - now, MIN_GAP_MS);
  return Math.min(Math.max(0, delay, gap), MAX_DELAY_MS);
}
