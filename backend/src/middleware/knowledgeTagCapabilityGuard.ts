import type { Context, Next } from "hono";

import { getDb } from "../db/schema.js";
import { getUserWorkspaceRole } from "./acl.js";
import {
  hasKnowledgeCapability,
  resolveResourceKnowledgeAccess,
} from "../services/knowledgeCapabilities.js";

export function replaceJsonResponse(c: Context, payload: unknown, status = c.res.status): void {
  const headers = new Headers(c.res.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json; charset=UTF-8");
  headers.set("cache-control", "private, no-store");
  c.res = new Response(JSON.stringify(payload), {
    status,
    statusText: c.res.statusText,
    headers,
  });
}

export function teamWorkspaceId(c: Context): string | null {
  const value = (c.req.query("workspaceId") || "").trim();
  return value && value !== "personal" ? value : null;
}

export function noteAccess(noteId: string, userId: string) {
  return resolveResourceKnowledgeAccess("note", noteId, userId);
}

function canViewNote(noteId: string, userId: string): boolean {
  return hasKnowledgeCapability(noteAccess(noteId, userId), "canView");
}

async function readJsonResponse(c: Context): Promise<any | null> {
  if (!c.res.ok) return null;
  const contentType = c.res.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) return null;
  try {
    return await c.res.clone().json();
  } catch {
    return null;
  }
}

function noteIdFromTagPath(path: string): string | null {
  const match = path.match(/^\/api\/tags\/note\/([^/]+)\/tag\/[^/]+\/?$/);
  return match?.[1] || null;
}

function tagCountsForVisibleNotes(workspaceId: string, userId: string): Map<string, number> {
  const db = getDb();
  const rows = db.prepare(`
    SELECT nt.tagId, nt.noteId
    FROM note_tags nt
    JOIN notes n ON n.id = nt.noteId
    WHERE n.workspaceId = ? AND n.isTrashed = 0
  `).all(workspaceId) as Array<{ tagId: string; noteId: string }>;
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!canViewNote(row.noteId, userId)) continue;
    counts.set(row.tagId, (counts.get(row.tagId) || 0) + 1);
  }
  return counts;
}

/** Tag metadata and note-tag mutations follow the target note's effective access. */
export async function enforceKnowledgeTagCapabilities(c: Context, next: Next): Promise<void | Response> {
  const userId = c.req.header("X-User-Id") || "";
  const path = c.req.path;
  const noteId = noteIdFromTagPath(path);
  if (noteId) {
    const access = noteAccess(noteId, userId);
    if (!hasKnowledgeCapability(access, "canView")) {
      return c.json({ error: "笔记不存在", code: "NOTE_NOT_FOUND" }, 404);
    }
    if (!hasKnowledgeCapability(access, "canEdit")) {
      return c.json({ error: "没有修改该笔记标签的权限", code: "FORBIDDEN" }, 403);
    }
  }

  await next();
  if (c.req.method.toUpperCase() !== "GET") return;
  const workspaceId = teamWorkspaceId(c);
  if (!workspaceId || !/^\/api\/tags\/?$/.test(path)) return;

  const payload = await readJsonResponse(c);
  if (!Array.isArray(payload)) return;
  const counts = tagCountsForVisibleNotes(workspaceId, userId);
  const role = getUserWorkspaceRole(workspaceId, userId);
  const canManageAllTags = role === "owner" || role === "admin";
  const includeEmpty = c.req.query("includeEmpty") === "true";

  const rows = payload
    .map((tag: any) => ({ ...tag, noteCount: counts.get(tag.id) || 0 }))
    .filter((tag: any) =>
      tag.noteCount > 0
      || tag.userId === userId
      || (includeEmpty && canManageAllTags),
    );
  replaceJsonResponse(c, rows);
}
