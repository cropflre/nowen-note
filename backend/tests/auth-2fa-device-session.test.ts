import assert from "node:assert/strict";
import test from "node:test";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

import { getDb } from "../src/db/schema";
import { bumpTokenVersion } from "../src/lib/auth-security";
import { generateTotp, generateTotpSecret, verifyTotp } from "../src/lib/totp";
import { userSessionsRepository } from "../src/repositories/userSessionsRepository";
import auth from "../src/routes/auth";

const USER_ID = "two-factor-device-user";
const USERNAME = "two-factor-device-user";
const PASSWORD = "two-factor-device-password";

function post(body: unknown, ip: string): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify(body),
  };
}

async function resetUser(): Promise<string> {
  const db = getDb();
  const secret = generateTotpSecret();
  db.prepare("DELETE FROM user_sessions WHERE userId = ?").run(USER_ID);
  db.prepare("DELETE FROM users WHERE id = ?").run(USER_ID);
  db.prepare(`
    INSERT INTO users (id, username, passwordHash, role, tokenVersion, twoFactorSecret)
    VALUES (?, ?, ?, 'user', 0, ?)
  `).run(USER_ID, USERNAME, await bcrypt.hash(PASSWORD, 4), secret);
  return secret;
}

async function passwordStep(ip: string, deviceId?: unknown): Promise<string> {
  const res = await auth.request("/login", post({ username: USERNAME, password: PASSWORD, deviceId }, ip));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.requires2FA, true);
  assert.equal(typeof body.ticket, "string");
  return body.ticket;
}

function sessionIdOf(token: string): string {
  return (jwt.decode(token) as { jti: string }).jti;
}

function sessionRows(): Array<{ id: string; deviceLabel: string | null; revokedAt: string | null }> {
  return getDb()
    .prepare(`SELECT id, deviceLabel, revokedAt FROM user_sessions WHERE userId = ? ORDER BY id`)
    .all(USER_ID) as Array<{ id: string; deviceLabel: string | null; revokedAt: string | null }>;
}

test("DCC-006: 2FA sign-ins reuse the active session of the same device, keep other devices separate, and never revive a revoked one", async () => {
  const secret = await resetUser();
  const ip = "198.51.100.10";

  const first = await auth.request("/2fa/verify", post({ ticket: await passwordStep(ip, "phone-a"), code: generateTotp(secret), deviceId: "phone-a" }, ip));
  assert.equal(first.status, 200);
  const firstToken = (await first.json()).token as string;

  const again = await auth.request("/2fa/verify", post({ ticket: await passwordStep(ip, "phone-a"), code: generateTotp(secret), deviceId: "phone-a" }, ip));
  assert.equal(again.status, 200);
  assert.equal(sessionIdOf((await again.json()).token), sessionIdOf(firstToken));
  assert.deepEqual(sessionRows().map((row) => row.deviceLabel), ["device:phone-a"]);

  const tablet = await auth.request("/2fa/verify", post({ ticket: await passwordStep(ip, "tablet-b"), code: generateTotp(secret), deviceId: "tablet-b" }, ip));
  assert.equal(tablet.status, 200);
  assert.notEqual(sessionIdOf((await tablet.json()).token), sessionIdOf(firstToken));
  assert.deepEqual(sessionRows().map((row) => row.deviceLabel).sort(), ["device:phone-a", "device:tablet-b"]);

  // 用户在「登录设备」里下线了这台手机：再次登录要新建会话，被下线的令牌仍然无效。
  userSessionsRepository.revoke(sessionIdOf(firstToken), "test");
  const afterRevoke = await auth.request("/2fa/verify", post({ ticket: await passwordStep(ip, "phone-a"), code: generateTotp(secret), deviceId: "phone-a" }, ip));
  assert.equal(afterRevoke.status, 200);
  assert.notEqual(sessionIdOf((await afterRevoke.json()).token), sessionIdOf(firstToken));
  const revokedCheck = await auth.request("/verify", { headers: { Authorization: `Bearer ${firstToken}` } });
  assert.equal(revokedCheck.status, 401);
});

test("2FA verification still rejects wrong codes and stale tickets without creating a session", async () => {
  const secret = await resetUser();
  const ip = "198.51.100.11";
  let wrongCode = "000000";
  while (verifyTotp(secret, wrongCode)) wrongCode = String(Number(wrongCode) + 1).padStart(6, "0");

  const wrong = await auth.request("/2fa/verify", post({ ticket: await passwordStep(ip, "phone-a"), code: wrongCode, deviceId: "phone-a" }, ip));
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).code, "TFA_INVALID_CODE");

  const forged = await auth.request("/2fa/verify", post({ ticket: "not-a-ticket", code: generateTotp(secret), deviceId: "phone-a" }, ip));
  assert.equal(forged.status, 401);
  assert.equal((await forged.json()).code, "TFA_TICKET_EXPIRED");

  // 票据签发后改了密码（tokenVersion 变化），旧票据不能再换取令牌。
  const ticket = await passwordStep(ip, "phone-a");
  bumpTokenVersion(getDb(), USER_ID);
  const stale = await auth.request("/2fa/verify", post({ ticket, code: generateTotp(secret), deviceId: "phone-a" }, ip));
  assert.equal(stale.status, 401);
  assert.equal((await stale.json()).code, "TFA_TICKET_EXPIRED");

  assert.equal(sessionRows().length, 0);
});

test("2FA verification ignores a malformed deviceId instead of storing it as a device label", async () => {
  const secret = await resetUser();
  const ip = "198.51.100.12";

  const res = await auth.request("/2fa/verify", post({ ticket: await passwordStep(ip), code: generateTotp(secret), deviceId: { id: "phone-a" } }, ip));
  assert.equal(res.status, 200);
  assert.deepEqual(sessionRows().map((row) => row.deviceLabel), [null]);
});
