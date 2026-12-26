import { Hono } from "hono";
import type { Context } from "hono";

import { getDb } from "../db/schema.js";
import { buildBlockEmbedSlice, type BlockEmbedScope } from "../lib/blockEmbedSlice.js";
import { blockExists, resolveSplitBlockTarget } from "../lib/noteBlockRedirects.js";
import { hasPermission, resolveNotePermission } from "../middleware/acl.js";
import { unlockedNoteFilter } from "../services/folderUnlockRequirement.js";

const BLOCK_LINK_REDIRECT_PATCH = Symbol.for("nowen.blockLinks.redirectRoutePatch");
const globals = globalThis as typeof globalThis & Record<symbol, boolean>;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface NoteResolutionRow {
  id: string;
  title: string;
  notebookId: string | null;
  version: number;
  updatedAt: string;
  content: string;
  contentText: string;
  contentFormat: string;
  isTrashed: number;
}

function readNote(noteId: string): NoteResolutionRow | null {
  return (getDb().prepare(`
    SELECT id, title, notebookId, version, updatedAt, content, contentText, contentFormat, isTrashed
    FROM notes WHERE id = ?
  `).get(noteId) as NoteResolutionRow | undefined) || null;
}

/** 有读取权限，而且所在的密码目录都已解锁。 */
function readableNotes(c: Context, userId: string): (noteId: string) => boolean {
  const unlocked = unlockedNoteFilter(c);
  return (noteId) => hasPermission(resolveNotePermission(noteId, userId).permission, "read") && unlocked(noteId);
}

function notePayload(note: NoteResolutionRow) {
  const notebook = note.notebookId
    ? getDb().prepare("SELECT name FROM notebooks WHERE id = ?").get(note.notebookId) as { name: string } | undefined
    : undefined;
  return {
    id: note.id,
    title: note.title,
    notebookId: note.notebookId,
    notebookName: notebook?.name || null,
    version: note.version,
    updatedAt: note.updatedAt,
    excerpt: (note.contentText || "").replace(/\s+/g, " ").trim().slice(0, 240),
    contentFormat: note.contentFormat,
  };
}

/** Fully owns /api/blocks/resolve so behavior does not depend on Hono next-route ordering. */
function resolveLink(c: Context) {
  const raw = c.req.query("link") || "";
  const rawScope = c.req.query("scope");
  const requestedScope: BlockEmbedScope | undefined =
    rawScope === "block" || rawScope === "section" ? rawScope : undefined;
  const match = raw.match(/note:([0-9a-f-]{36})(?:#blk:([A-Za-z0-9_-]+))?/i);
  if (!match || !UUID_RE.test(match[1])) {
    return c.json({ error: "无效的内部链接", code: "INVALID_LINK" }, 400);
  }

  const sourceNoteId = match[1].toLowerCase();
  const sourceBlockId = match[2] || null;
  const userId = c.req.header("X-User-Id") || "";
  const canRead = readableNotes(c, userId);
  const source = readNote(sourceNoteId);
  if (!source || !canRead(sourceNoteId)) {
    return c.json({ error: "笔记不存在或无权限", code: "NOT_FOUND" }, 404);
  }

  if (!sourceBlockId) {
    if (source.isTrashed) return c.json({ error: "笔记不存在", code: "NOT_FOUND" }, 404);
    return c.json({ note: notePayload(source), block: null });
  }

  const db = getDb();
  if (!source.isTrashed) {
    const originalBlock = blockExists(db, sourceNoteId, sourceBlockId);
    if (originalBlock) {
      const embedSlice = buildBlockEmbedSlice(db, source, originalBlock, userId, requestedScope);
      return c.json({
        note: notePayload(source),
        block: originalBlock,
        embed: embedSlice.embed,
        ...(embedSlice.accessUrls ? { accessUrls: embedSlice.accessUrls } : {}),
      });
    }
  }

  const redirected = resolveSplitBlockTarget(db, sourceNoteId, sourceBlockId);
  if (!redirected) return c.json({ error: "引用块不存在", code: "BLOCK_NOT_FOUND" }, 404);
  if (redirected.redirectedFrom.some((step) => !canRead(step.noteId))) {
    return c.json({ error: "引用块不存在", code: "BLOCK_NOT_FOUND" }, 404);
  }

  const target = readNote(redirected.noteId);
  if (!target || target.isTrashed || !canRead(target.id)) {
    return c.json({ error: "引用块不存在", code: "BLOCK_NOT_FOUND" }, 404);
  }

  const block = redirected.blockId
    ? blockExists(db, target.id, redirected.blockId)
    : null;
  if (redirected.blockId && !block) {
    return c.json({ error: "引用块不存在", code: "BLOCK_NOT_FOUND" }, 404);
  }

  const embedSlice = block
    ? buildBlockEmbedSlice(db, target, block, userId, requestedScope)
    : null;

  return c.json({
    note: notePayload(target),
    block,
    ...(embedSlice ? { embed: embedSlice.embed } : {}),
    ...(embedSlice?.accessUrls ? { accessUrls: embedSlice.accessUrls } : {}),
    redirect: {
      redirected: true,
      fromNoteId: sourceNoteId,
      fromBlockId: sourceBlockId,
      toNoteId: target.id,
      toBlockId: redirected.blockId,
      hops: redirected.hops,
    },
  });
}

/**
 * Mount the resolver before the existing /api/blocks router. Search, writes and backlinks still flow
 * through the original sub-app; only the existing resolve endpoint is replaced.
 */
if (!globals[BLOCK_LINK_REDIRECT_PATCH]) {
  globals[BLOCK_LINK_REDIRECT_PATCH] = true;
  const prototype = Hono.prototype as any;
  const nativeRoute = prototype.route as (this: Hono<any>, path: string, subApp: Hono<any>) => Hono<any>;
  prototype.route = function patchedRoute(this: Hono<any>, path: string, subApp: Hono<any>) {
    if (path !== "/api/blocks") return nativeRoute.call(this, path, subApp);
    const wrapper = new Hono<any>();
    wrapper.get("/resolve", resolveLink);
    wrapper.route("/", subApp);
    return nativeRoute.call(this, path, wrapper);
  };
}
