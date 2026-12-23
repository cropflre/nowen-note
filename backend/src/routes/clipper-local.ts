import { createHmac, randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { getDb } from "../db/schema";
import {
  ensureClipperCredentialTable,
  hasScope,
  issueClipperCredential,
  listClipperCredentials,
  revokeClipperCredential,
  verifyClipperCredential,
  type ClipperScope,
} from "../services/clipper-credential";
import { broadcastToUser } from "../services/realtime";
import { syncChangeNoticeMiddleware } from "../sync/feedNotifier";
import { importNotes } from "./export";

type PairMessage = { type: "clipper:pair"; requestId: string; code: string; origin: string; expiresAt: number };

function desktopUser(c: Context): string | undefined {
  const socket = c.env?.incoming?.socket;
  if (
    !process.env.ELECTRON_LOCAL_ACCOUNT_SECRET ||
    !socket ||
    !["127.0.0.1", "::ffff:127.0.0.1"].includes(socket.remoteAddress) ||
    c.req.header("host") !== "127.0.0.1:" + socket.localPort ||
    ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip"].some((h) => c.req.header(h))
  )
    return;
  const row = getDb().prepare("SELECT id FROM users WHERE username = 'desktop' AND isDisabled = 0").get() as
    { id: string } | undefined;
  return row?.id;
}

function authenticate(c: Context, scope?: ClipperScope) {
  const userId = desktopUser(c);
  if (!userId) return;
  const token = c.req.header("authorization")?.match(/^Bearer (nwclip_[\w-]+)$/)?.[1];
  const grant = token && verifyClipperCredential(getDb(), token);
  if (grant && grant.userId === userId && (!scope || hasScope(grant.scopes, scope))) return userId;
}

// Pending requests live only in this backend process. Only the requesting
// extension receives the credential, never the event or the approval response.
export function createClipperRouters(notify: (id: string, message: PairMessage) => void = broadcastToUser) {
  const channel = new Hono();
  const management = new Hono();
  let pending:
    | {
        requestId: string;
        userId: string;
        expiresAt: number;
        message: PairMessage;
        finish: (approved: boolean) => void;
      }
    | undefined;

  channel.post("/discover", async (c) => {
    const userId = desktopUser(c);
    if (!userId) return c.json({ error: "仅支持桌面本地模式" }, 403);
    const body = await c.req.json().catch(() => null);
    if (!body?.credentialId) return c.json({ service: "nowen-clipper-v1" });
    if (!/^[a-f0-9]{16}$/.test(body.credentialId) || !/^[a-f0-9-]{36}$/.test(body.nonce)) return c.json({}, 400);
    const db = getDb();
    ensureClipperCredentialTable(db);
    const grant = db
      .prepare("SELECT tokenHash FROM clipper_credentials WHERE id = ? AND userId = ? AND revokedAt IS NULL")
      .get(body.credentialId, userId) as { tokenHash: string } | undefined;
    if (!grant) return c.json({ service: "nowen-clipper-v1", revoked: true }, 401);
    // Prove this is the paired instance on this port before receiving a token or note.
    const proof = createHmac("sha256", Buffer.from(grant.tokenHash, "hex"))
      .update(body.nonce + "@" + c.req.header("host"))
      .digest("hex");
    return c.json({ service: "nowen-clipper-v1", proof });
  });

  channel.post("/connect", async (c) => {
    const userId = desktopUser(c);
    const origin = c.req.header("origin") || "";
    if (!userId || !/^(chrome-extension:\/\/[a-p]{32}|moz-extension:\/\/[\da-f-]{36})$/.test(origin)) {
      return c.json({ error: "请从浏览器扩展发起配对" }, 403);
    }
    const body = await c.req.json().catch(() => null);
    if (typeof body?.code !== "string" || !/^\d{6}$/.test(body.code)) return c.json({}, 400);
    if (pending) return c.json({ error: "已有配对请求，请稍后重试" }, 409);
    const requestId = randomUUID();
    const expiresAt = Date.now() + 60_000;
    const signal = c.req.raw.signal;
    const accepted = await new Promise<boolean>((resolve) => {
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, 60_000);
      function finish(approved: boolean) {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        if (pending?.requestId === requestId) pending = undefined;
        resolve(approved);
      }
      const message: PairMessage = { type: "clipper:pair", requestId, code: body.code, origin, expiresAt };
      pending = { requestId, userId, expiresAt, message, finish };
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
      notify(userId, message);
    });
    if (!accepted || Date.now() >= expiresAt || userId !== desktopUser(c)) {
      return c.json({ error: "未获授权或配对已超时，请在桌面端登录本地账号后重试" }, 403);
    }
    const label = (origin.startsWith("moz-") ? "Firefox" : "Chromium") + " · " + body.code;
    const grant = issueClipperCredential(getDb(), userId, label);
    c.header("Cache-Control", "no-store");
    return c.json({ userId, credentialId: grant.id, token: grant.token });
  });

  // Mounted after JWT verification and identity header sanitization.
  management.use("*", async (c, next) => {
    const userId = desktopUser(c);
    if (!userId || userId !== c.req.header("X-User-Id") || c.req.header("X-Auth-Mode") === "api-token") {
      return c.json({ error: "需要本机 desktop 账号登录" }, 403);
    }
    await next();
  });
  // The event is pushed once. A page that was still loading or reconnecting reads the request it missed here.
  management.get("/pair", (c) => {
    const waiting = pending && pending.userId === c.req.header("X-User-Id") && Date.now() < pending.expiresAt;
    c.header("Cache-Control", "no-store");
    return c.json({ request: waiting ? pending?.message : null });
  });
  management.post("/pair/:id", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (
      !pending ||
      pending.requestId !== c.req.param("id") ||
      pending.userId !== c.req.header("X-User-Id") ||
      Date.now() >= pending.expiresAt
    )
      return c.json({ error: "配对已过期" }, 404);
    pending.finish(body?.approve === true);
    return c.json({ ok: true });
  });
  management.get("/credentials", (c) =>
    c.json({ items: listClipperCredentials(getDb(), c.req.header("X-User-Id")!) }),
  );
  management.delete("/credentials/:id", (c) => {
    revokeClipperCredential(getDb(), c.req.param("id"), c.req.header("X-User-Id")!);
    return c.json({ ok: true });
  });

  channel.get("/ping", (c) => {
    const id = authenticate(c);
    if (!id) return c.json({ error: "请重新连接本机" }, 401);
    return c.json({ id, username: "desktop", role: "本机剪藏" });
  });
  channel.get("/notebooks", (c) => {
    const id = authenticate(c, "notebooks:list");
    if (!id) return c.json({ error: "请重新连接本机" }, 401);
    const items = getDb()
      .prepare(
        `
      SELECT id, name, parentId, icon FROM notebooks
      WHERE userId = ? AND workspaceId IS NULL AND isDeleted = 0
      ORDER BY sortOrder ASC, name ASC
    `,
      )
      .all(id);
    return c.json({ items });
  });

  channel.post("/clip", syncChangeNoticeMiddleware, async (c) => {
    if (!authenticate(c, "note:create")) {
      return c.json({ error: "请重新连接本机" }, 401);
    }
    const body = await c.req.json().catch(() => null);
    // Revocation or a database switch may happen during a large upload.
    const userId = authenticate(c, "note:create");
    if (!userId) return c.json({ error: "请重新连接本机" }, 401);
    if (
      !body ||
      body.workspaceId ||
      c.req.query("workspaceId") ||
      typeof body.content !== "string" ||
      !body.content
    ) {
      return c.json({ error: "请选择个人空间并提供剪藏内容" }, 400);
    }
    const tags = Array.isArray(body.tags)
      ? body.tags
          .filter((v: unknown) => typeof v === "string")
          .slice(0, 20)
          .map((v: string) => v.trim().slice(0, 64))
          .filter(Boolean)
      : [];
    return importNotes(
      c,
      userId,
      null,
      {
        notes: [
          {
            title:
              typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 500) : "网页剪藏",
            content: body.content,
            contentText: typeof body.contentText === "string" ? body.contentText : "",
            contentFormat: body.contentFormat === "tiptap-json" ? "tiptap-json" : "markdown",
            notebookName:
              typeof body.notebookName === "string" ? body.notebookName.trim() || "网页剪藏" : "网页剪藏",
          },
        ],
        notebookId: typeof body.notebookId === "string" ? body.notebookId : undefined,
      },
      { tags, pinned: body.pinned === true },
    );
  });
  return { channel, management };
}
