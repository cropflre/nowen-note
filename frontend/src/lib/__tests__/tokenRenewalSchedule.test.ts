import { describe, expect, it } from "vitest";
import { tokenRenewalDelay } from "../tokenRenewalSchedule";

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const serverStart = Date.UTC(2026, 11, 22, 8);
const issue = (serverNow: number, lifetime: number) => {
  const iat = Math.floor(serverNow / 1000);
  return `h.${btoa(JSON.stringify({ iat, exp: iat + lifetime / 1000 }))}.s`;
};

/** 按真实用法走一段时间：每次续期立刻拿到新令牌；wakeEvery 模拟反复回到前台。 */
function renewals({ lifetime, skew = 0, duration, wakeEvery = Infinity }: { lifetime: number; skew?: number; duration: number; wakeEvery?: number }) {
  let token = issue(serverStart, lifetime), receivedAt: number | null = serverStart + skew, lastAttemptAt: number | null = null;
  const at: number[] = [];
  let elapsed = 0;
  while (at.length < 1000) {
    const now = serverStart + elapsed + skew;
    const delay = tokenRenewalDelay(token, now, { receivedAt, lastAttemptAt });
    if (delay > wakeEvery) { elapsed += wakeEvery; if (elapsed > duration) break; continue; }
    elapsed += delay;
    if (elapsed > duration) break;
    at.push(elapsed);
    lastAttemptAt = receivedAt = serverStart + elapsed + skew;
    token = issue(serverStart + elapsed, lifetime);
  }
  return at;
}

describe("令牌续期的间隔", () => {
  it.each([["准", 0], ["快 1 小时", HOUR], ["慢 1 小时", -HOUR]])("手机时钟%s时，15 分钟令牌都是每 14 分钟续一次", (_name, skew) => {
    expect(renewals({ lifetime: 15 * MINUTE, skew, duration: HOUR })).toEqual([14, 28, 42, 56].map((minute) => minute * MINUTE));
  });

  it("60 秒令牌在一半时间续期，两次之间不少于 30 秒", () => {
    expect(renewals({ lifetime: MINUTE, skew: HOUR, duration: 5 * MINUTE })).toHaveLength(10);
  });

  it("连续回到前台不会增加续期次数", () => {
    expect(renewals({ lifetime: 15 * MINUTE, skew: HOUR, duration: HOUR, wakeEvery: SECOND })).toHaveLength(4);
    expect(renewals({ lifetime: 20 * SECOND, duration: 5 * MINUTE, wakeEvery: SECOND }).length).toBeLessThanOrEqual(11);
  });

  it("启动时令牌已过期或读不出有效期，立即续期一次，失败后至少隔 30 秒", () => {
    const expired = issue(serverStart - HOUR, 15 * MINUTE);
    expect(tokenRenewalDelay(expired, serverStart)).toBe(0);
    expect(tokenRenewalDelay("opaque", serverStart)).toBe(0);
    expect(tokenRenewalDelay(expired, serverStart + SECOND, { lastAttemptAt: serverStart })).toBe(29 * SECOND);
  });

  it("启动时手机时钟偏慢，也不会等到超过令牌自己的有效时长", () => {
    expect(tokenRenewalDelay(issue(serverStart, 15 * MINUTE), serverStart - HOUR)).toBe(14 * MINUTE);
  });

  it("手机时钟被往回调之后，最多再等 30 秒就能续期", () => {
    expect(tokenRenewalDelay("opaque", serverStart - HOUR, { lastAttemptAt: serverStart })).toBe(30 * SECOND);
  });
});
