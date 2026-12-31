import { createHash } from "node:crypto";
import type { Context } from "hono";
import { getDb, getDbPath } from "../db/schema";
import { userSessionsRepository } from "../repositories/userSessionsRepository";
import { isManualAIEnabled, setUserAISettings } from "../services/user-ai-settings";

// The login session authorizes this request. The runner profile belongs to
// the Nowen user on this instance, independent of the browser or device.
export function sessionActive(user: string, session: string) {
  try {
    const row = userSessionsRepository.getByIdAndUser(session, user);
    const account = getDb().prepare("SELECT isDisabled FROM users WHERE id = ?").get(user) as { isDisabled: number } | undefined;
    return !!account && !account.isDisabled && !!row && !row.revokedAt &&
      (!row.expiresAt || Date.parse(row.expiresAt) > Date.now()) && isManualAIEnabled(user);
  } catch { return false; }
}

export function accountIdentity(c: Context) {
  const user = c.req.header("X-User-Id"), session = c.req.header("X-Session-Id");
  if (!user || !session || c.req.header("X-Auth-Mode") === "api-token" || !sessionActive(user, session)) return;
  const id = createHash("sha256").update(JSON.stringify([getDbPath(), user])).digest("hex");
  return { user, session, id };
}

export function activateAccount(user: string, provider: "doubao" | "workbuddy") {
  setUserAISettings(user, [
    { key: "ai_server_workbuddy_enabled", value: String(provider === "workbuddy") },
    { key: "ai_server_doubao_enabled", value: String(provider === "doubao") },
  ]);
}
