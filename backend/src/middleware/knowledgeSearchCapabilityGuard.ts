import type { Context, Next } from "hono";

import { getDb } from "../db/schema.js";
import {
  canViewNoteThroughFolderPasswords,
  resolveUnlockedFolderNodeIds,
} from "../lib/knowledgeTreePasswordAccess.js";
import {
  hasKnowledgeCapability,
  resolveResourceKnowledgeAccess,
} from "../services/knowledgeCapabilities.js";

/** Prevent the standalone full-text search route from leaking restricted notes. */
export async function enforceKnowledgeSearchVisibility(c: Context, next: Next): Promise<void> {
  if (c.req.method.toUpperCase() !== "GET") {
    await next();
    return;
  }

  await next();
  if (!c.res.ok) return;
  const contentType = c.res.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) return;

  let payload: unknown;
  try {
    payload = await c.res.clone().json();
  } catch {
    return;
  }
  // 分页响应是 { items, nextCursor }，不分页的旧响应直接是数组，两种都要过滤。
  const paged = payload && typeof payload === "object" && Array.isArray((payload as any).items)
    ? payload as { items: unknown[] }
    : null;
  const rows = paged ? paged.items : payload;
  if (!Array.isArray(rows)) return;

  const userId = c.req.header("X-User-Id") || "";
  const db = getDb();
  const unlockedFolderNodeIds = resolveUnlockedFolderNodeIds(
    db,
    userId,
    c.req.header("X-Folder-Unlock-Tokens"),
  );
  const filtered = rows.filter((row) => {
    const id = row && typeof row === "object" && typeof (row as any).id === "string"
      ? (row as any).id
      : "";
    if (!id) return false;
    // 脑图不是笔记，按笔记查权限会把它们全部滤掉；表格类结果的 id 仍是笔记 id。
    const resourceType = (row as any).resourceType === "mindmap" ? "mindmap" : "note";
    const access = resolveResourceKnowledgeAccess(resourceType, id, userId);
    return hasKnowledgeCapability(access, "canView")
      && canViewNoteThroughFolderPasswords(db, id, unlockedFolderNodeIds, { resourceType });
  });

  if (filtered.length === rows.length) return;
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  // The original candidate count is calculated before access filtering and could
  // reveal that hidden matches exist. Expose only the number delivered to the user.
  headers.set("X-Search-Candidate-Count", String(filtered.length));
  headers.set("content-type", "application/json; charset=UTF-8");
  const response = new Response(JSON.stringify(paged ? { ...paged, items: filtered } : filtered), {
    status: c.res.status,
    statusText: c.res.statusText,
    headers,
  });
  // 直接替换时 Hono 会把旧响应头抄回来，过滤前的条数又会露出去，所以先清空。
  c.res = undefined;
  c.res = response;
}
