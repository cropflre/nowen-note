import { performance } from "node:perf_hooks";
import { Hono, type Context } from "hono";
import type Database from "better-sqlite3";
import { getDb } from "../db/schema";
import { getUserWorkspaceRole } from "../middleware/acl";
import {
  hasKnowledgeCapability,
  resolveResourceKnowledgeAccess,
} from "../services/knowledgeCapabilities";
import {
  buildFtsSearchTerm,
  hasHanText,
  normalizeSearchText,
  splitSearchTerms,
} from "../lib/searchQuery";
import {
  getSearchIndexRebuiltAt,
  inspectSearchContentText,
  markSearchIndexRebuilt,
  rebuildNormalizedSearchFts,
  repairSearchContentText,
} from "../lib/searchIndex";
import { ensureSearchNotebookExclusionsTable } from "../services/searchNotebookExclusions";
import { TOKEN_NOTEBOOK_SCOPE_HEADER, tokenNotebookScopeFromHeader } from "../services/apiTokenNotebookAccess";
import { ROOT_DOCUMENT_NOTEBOOK_PREFIX } from "../services/knowledgeTreeRootDocuments";
import { collectFlowchartTexts, isFlowchartData } from "../lib/flowchartData";
import { resolveKnowledgeTreeNoteScopeIds } from "../lib/knowledgeTreeNoteScope";
import { resolveNotebookNoteScopeIds } from "../lib/notebookNoteScope";
import searchExclusionsRouter from "./search-exclusions";

const app = new Hono();
const registeredSearchDatabases = new WeakSet<object>();
const MAX_TERM_CANDIDATES = 1000;
const MAX_FETCH_CANDIDATES = 500;
// 根级文档（含根目录导入的表格与笔记）挂在隐藏兼容容器 __nowen_root_documents__:* 下，
// 该容器常年 isDeleted = 1，必须显式放行，否则根目录文档全部无法被全局搜索检索。
const LIVE_NOTEBOOK_SQL = `(nb.isDeleted = 0 OR nb.id LIKE '${ROOT_DOCUMENT_NOTEBOOK_PREFIX}%')`;
const VISIBLE_NOTEBOOK_NAME_SQL = `CASE WHEN nb.id LIKE '${ROOT_DOCUMENT_NOTEBOOK_PREFIX}%' THEN NULL ELSE nb.name END`;

type MatchField = "title" | "content" | "tag" | "attachment";

type SearchRow = {
  id: string;
  userId: string;
  notebookId: string;
  workspaceId: string | null;
  title: string;
  contentText: string;
  updatedAt: string;
  isFavorite: number;
  isPinned: number;
  contentFormat?: string;
  noteType?: string | null;
  notebookName?: string | null;
  tagText: string;
  attachmentNames: string;
  attachmentText: string;
};

type SearchScope = {
  sql: string;
  params: unknown[];
};

type MatchSource = {
  field: MatchField;
  label: string;
  text: string;
  priority: number;
};

type SearchResultWithScore = Omit<SearchRow, "contentText" | "tagText" | "attachmentNames" | "attachmentText"> & {
  resourceType: "note" | "mindmap" | "sheet" | "excel";
  snippet: string;
  titleHtml: string;
  snippetHtml: string;
  matchedField: "title" | "content" | "title+content";
  matchedFields: MatchField[];
  matchReason: MatchField;
  matchCount: number;
  score: number;
};

type CandidateCollection = {
  ids: Set<string>;
  degraded: boolean;
  literalFallback: boolean;
  ftsDurationMs: number;
  metadataDurationMs: number;
  fallbackDurationMs: number;
};

function escapeHtml(text: string): string {
  return (text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeWithSourceMap(source: string): {
  normalized: string;
  starts: number[];
  ends: number[];
} {
  let normalized = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let sourceOffset = 0;

  for (const char of source || "") {
    const normalizedChar = char
      .normalize("NFKC")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .toLocaleLowerCase();
    for (let i = 0; i < normalizedChar.length; i += 1) {
      normalized += normalizedChar[i];
      starts.push(sourceOffset);
      ends.push(sourceOffset + char.length);
    }
    sourceOffset += char.length;
  }

  return { normalized, starts, ends };
}

function findMatchRanges(source: string, terms: string[]): Array<{ start: number; end: number }> {
  if (!source || terms.length === 0) return [];
  const mapped = normalizeWithSourceMap(source);
  const ranges: Array<{ start: number; end: number }> = [];

  for (const rawTerm of terms) {
    const term = normalizeSearchText(rawTerm);
    if (!term) continue;
    let from = 0;
    while (from < mapped.normalized.length) {
      const index = mapped.normalized.indexOf(term, from);
      if (index < 0) break;
      const endIndex = index + term.length - 1;
      const start = mapped.starts[index];
      const end = mapped.ends[endIndex];
      if (start !== undefined && end !== undefined) ranges.push({ start, end });
      from = index + Math.max(term.length, 1);
    }
  }

  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (!previous || range.start > previous.end) {
      merged.push({ ...range });
    } else {
      previous.end = Math.max(previous.end, range.end);
    }
  }
  return merged;
}

function markPlainText(text: string, terms: string[]): string {
  if (!text) return "";
  const ranges = findMatchRanges(text, terms);
  if (ranges.length === 0) return escapeHtml(text);

  let output = "";
  let cursor = 0;
  for (const range of ranges) {
    output += escapeHtml(text.slice(cursor, range.start));
    output += `<mark>${escapeHtml(text.slice(range.start, range.end))}</mark>`;
    cursor = range.end;
  }
  output += escapeHtml(text.slice(cursor));
  return output;
}

function findFirstMatch(source: string, terms: string[]): { index: number; length: number } | null {
  const ranges = findMatchRanges(source, terms);
  const first = ranges[0];
  return first ? { index: first.start, length: first.end - first.start } : null;
}

function buildPlainSnippet(source: string, terms: string[], label?: string): string {
  const match = findFirstMatch(source, terms);
  if (!match) {
    return label
      ? `${escapeHtml(label)}：${escapeHtml(source.slice(0, 220))}`
      : escapeHtml(source.slice(0, 220));
  }

  const start = Math.max(0, match.index - 70);
  const end = Math.min(source.length, match.index + match.length + 150);
  const prefix = start > 0 ? "..." : "";
  const suffix = end < source.length ? "..." : "";
  const marked = markPlainText(source.slice(start, end), terms);
  return `${label ? `${escapeHtml(label)}：` : ""}${prefix}${marked}${suffix}`;
}

function ensureSearchSqlFunctions(db: Database.Database): void {
  if (registeredSearchDatabases.has(db as object)) return;
  // Durable Object 运行时无法注册函数；DoDatabase 会把它改写为 lower() 的降级实现。
  if ((db as unknown as { supportsCustomFunctions?: boolean }).supportsCustomFunctions === false) {
    registeredSearchDatabases.add(db as object);
    return;
  }
  db.function(
    "nowen_search_normalize",
    { deterministic: true },
    (value: unknown) => normalizeSearchText(value === null || value === undefined ? "" : String(value)),
  );
  registeredSearchDatabases.add(db as object);
}

function exclusionSearchScope(userId: string, includeExcluded: boolean): SearchScope {
  if (includeExcluded) return { sql: "1 = 1", params: [] };
  // Materialized by SQLite as a list subquery for each candidate statement. This keeps the
  // exclusion inside FTS/metadata/literal candidate collection, so large archives cannot consume
  // MAX_TERM_CANDIDATES before active notes are considered.
  return {
    sql: `n.notebookId NOT IN (
      WITH RECURSIVE excluded(id, expand) AS (
        SELECT e.notebookId, e.includeDescendants
        FROM user_search_notebook_exclusions e
        JOIN notebooks root ON root.id = e.notebookId
        WHERE e.userId = ? AND root.isDeleted = 0

        UNION

        SELECT child.id, excluded.expand
        FROM notebooks child
        JOIN excluded ON child.parentId = excluded.id
        WHERE excluded.expand = 1 AND child.isDeleted = 0
      )
      SELECT id FROM excluded
    )`,
    params: [userId],
  };
}

function buildSearchScope(
  workspaceId: string | undefined,
  userId: string,
  includeExcluded = false,
): SearchScope | null {
  const exclusion = exclusionSearchScope(userId, includeExcluded);
  if (workspaceId && workspaceId !== "personal") {
    const role = getUserWorkspaceRole(workspaceId, userId);
    if (!role) return null;
    return {
      sql: `(n.workspaceId = ?) AND (${exclusion.sql})`,
      params: [workspaceId, ...exclusion.params],
    };
  }

  return {
    sql: `(((n.userId = ? AND n.workspaceId IS NULL)
      OR EXISTS (
        SELECT 1
        FROM notebook_members nm
        JOIN notebooks shared_nb ON shared_nb.id = nm.notebookId
        WHERE nm.notebookId = n.notebookId
          AND nm.userId = ?
          AND nm.status = 'active'
          AND shared_nb.userId <> ?
          AND shared_nb.isDeleted = 0
      ))) AND (${exclusion.sql})`,
    params: [userId, userId, userId, ...exclusion.params],
  };
}

/**
 * restricted API Token 的搜索范围：中间件下发的笔记本白名单已按当前团队成员身份、
 * 角色和 ACL 复核。未指定空间时跨个人与团队授权笔记本检索；指定空间时再与该空间求交。
 */
function buildTokenSearchScope(
  workspaceId: string | undefined,
  userId: string,
  includeExcluded: boolean,
  notebookIds: string[],
): SearchScope | null {
  const exclusion = exclusionSearchScope(userId, includeExcluded);
  const notebooks = `n.notebookId IN (${notebookIds.map(() => "?").join(",")})`;
  if (workspaceId && workspaceId !== "personal") {
    if (!getUserWorkspaceRole(workspaceId, userId)) return null;
    return {
      sql: `(n.workspaceId = ?) AND ${notebooks} AND (${exclusion.sql})`,
      params: [workspaceId, ...notebookIds, ...exclusion.params],
    };
  }
  return {
    sql: `${workspaceId === "personal" ? "(n.workspaceId IS NULL) AND " : ""}${notebooks} AND (${exclusion.sql})`,
    params: [...notebookIds, ...exclusion.params],
  };
}

/**
 * 目录（含子目录）、收藏和标签条件，参数与 GET /api/notes 同名，这里要求同时满足。
 * 只会缩小已有范围；在收集候选之前生效，较旧的匹配才不会先被条数上限截掉。
 */
function buildListFilterScope(c: Context, db: Database.Database, userId: string): SearchScope | null {
  const conditions: string[] = [];
  const params: unknown[] = [];
  const treeParentId = c.req.query("treeParentId");
  const notebookId = c.req.query("notebookId");
  if (treeParentId !== undefined) {
    const workspaceId = c.req.query("workspaceId");
    // 目录不存在或无权查看时得到 null，按没有匹配处理。
    const noteIds = resolveKnowledgeTreeNoteScopeIds(
      db,
      userId,
      workspaceId && workspaceId !== "personal" ? workspaceId : null,
      treeParentId === "root" ? null : treeParentId || null,
      true,
    ) ?? [];
    conditions.push("n.id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(noteIds));
  } else if (notebookId) {
    conditions.push("n.notebookId IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(resolveNotebookNoteScopeIds(db, notebookId, true)));
  }
  if (c.req.query("isFavorite") === "1") {
    conditions.push("EXISTS (SELECT 1 FROM favorites fav WHERE fav.noteId = n.id AND fav.userId = ?)");
    params.push(userId);
  }
  const tagIds = [...new Set((c.req.query("tagIds") || "").split(",").map((id) => id.trim()).filter(Boolean))];
  if (tagIds.length > 0) {
    conditions.push(`(SELECT COUNT(*) FROM note_tags ft
      WHERE ft.noteId = n.id AND ft.tagId IN (SELECT value FROM json_each(?))) = ?`);
    params.push(JSON.stringify(tagIds), tagIds.length);
  }
  return conditions.length > 0 ? { sql: conditions.join(" AND "), params } : null;
}

function getUserRole(db: Database.Database, userId: string): string | null {
  const row = db.prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role?: string } | undefined;
  return row?.role || null;
}

function checkFtsIntegrity(db: Database.Database): { healthy: boolean; detail: string } {
  try {
    db.prepare("INSERT INTO notes_fts(notes_fts, rank) VALUES('integrity-check', 1)").run();
    return { healthy: true, detail: "ok" };
  } catch (error) {
    return {
      healthy: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

function getFtsRowCount(db: Database.Database): number {
  try {
    const row = db.prepare("SELECT COUNT(*) AS count FROM notes_search_fts").get() as { count?: number } | undefined;
    return Number(row?.count) || 0;
  } catch {
    return 0;
  }
}

const TERM_CANDIDATE_PAGE_SIZE = 500;

function canViewSearchCandidate(
  db: Database.Database,
  noteId: string,
  userId: string,
): boolean {
  const access = resolveResourceKnowledgeAccess("note", noteId, userId, db);
  return hasKnowledgeCapability(access, "canView");
}

function fetchFtsTermCandidates(
  db: Database.Database,
  term: string,
  scope: SearchScope,
  userId: string,
): { ids: Set<string>; degraded: boolean } {
  const ids = new Set<string>();
  const searchTerm = buildFtsSearchTerm(term);
  if (!searchTerm) return { ids, degraded: false };

  try {
    let offset = 0;
    while (ids.size < MAX_TERM_CANDIDATES) {
      const rows = db.prepare(`
        SELECT n.id
        FROM notes_search_fts
        JOIN notes n ON notes_search_fts.rowid = n.rowid
        JOIN notebooks nb ON nb.id = n.notebookId
        WHERE notes_search_fts MATCH ?
AND ${scope.sql}
AND n.isTrashed = 0
AND ${LIVE_NOTEBOOK_SQL}
        ORDER BY bm25(notes_search_fts, 8.0, 1.0), n.id ASC
        LIMIT ? OFFSET ?
      `).all(
        searchTerm,
        ...scope.params,
        TERM_CANDIDATE_PAGE_SIZE,
        offset,
      ) as Array<{ id: string }>;
      for (const row of rows) {
        if (canViewSearchCandidate(db, row.id, userId)) ids.add(row.id);
        if (ids.size >= MAX_TERM_CANDIDATES) break;
      }
      if (rows.length < TERM_CANDIDATE_PAGE_SIZE) break;
      offset += rows.length;
    }
    return { ids, degraded: false };
  } catch (error) {
    console.warn("[search] FTS candidate lookup unavailable; enabling bounded literal fallback:", error);
    return { ids, degraded: true };
  }
}

function fetchMetadataTermCandidates(
  db: Database.Database,
  term: string,
  scope: SearchScope,
  userId: string,
): Set<string> {
  const ids = new Set<string>();
  let offset = 0;
  while (ids.size < MAX_TERM_CANDIDATES) {
    const rows = db.prepare(`
      SELECT id FROM (
        SELECT n.id AS id
        FROM note_tags nt
        JOIN tags t ON t.id = nt.tagId
        JOIN notes n ON n.id = nt.noteId
        JOIN notebooks nb ON nb.id = n.notebookId
        WHERE ${scope.sql}
AND n.isTrashed = 0
AND ${LIVE_NOTEBOOK_SQL}
AND instr(nowen_search_normalize(COALESCE(t.name, '')), ?) > 0

        UNION

        SELECT n.id AS id
        FROM attachments a
        LEFT JOIN attachment_chunks ac ON ac.attachmentId = a.id
        JOIN notes n ON n.id = a.noteId
        JOIN notebooks nb ON nb.id = n.notebookId
        WHERE ${scope.sql}
AND n.isTrashed = 0
AND ${LIVE_NOTEBOOK_SQL}
AND (
  instr(nowen_search_normalize(COALESCE(a.filename, '')), ?) > 0
  OR instr(nowen_search_normalize(COALESCE(ac.chunkText, '')), ?) > 0
)
      )
      ORDER BY id ASC
      LIMIT ? OFFSET ?
    `).all(
      ...scope.params,
      term,
      ...scope.params,
      term,
      term,
      TERM_CANDIDATE_PAGE_SIZE,
      offset,
    ) as Array<{ id: string }>;
    for (const row of rows) {
      if (canViewSearchCandidate(db, row.id, userId)) ids.add(row.id);
      if (ids.size >= MAX_TERM_CANDIDATES) break;
    }
    if (rows.length < TERM_CANDIDATE_PAGE_SIZE) break;
    offset += rows.length;
  }
  return ids;
}

function fetchLiteralTermCandidates(
  db: Database.Database,
  term: string,
  scope: SearchScope,
  userId: string,
): Set<string> {
  const ids = new Set<string>();
  let offset = 0;
  while (ids.size < MAX_TERM_CANDIDATES) {
    const rows = db.prepare(`
      SELECT n.id
      FROM notes n
      JOIN notebooks nb ON nb.id = n.notebookId
      WHERE ${scope.sql}
        AND n.isTrashed = 0
        AND ${LIVE_NOTEBOOK_SQL}
        AND (
instr(nowen_search_normalize(COALESCE(n.title, '')), ?) > 0
OR instr(nowen_search_normalize(COALESCE(n.contentText, '')), ?) > 0
        )
      ORDER BY n.updatedAt DESC, n.id ASC
      LIMIT ? OFFSET ?
    `).all(
      ...scope.params,
      term,
      term,
      TERM_CANDIDATE_PAGE_SIZE,
      offset,
    ) as Array<{ id: string }>;
    for (const row of rows) {
      if (canViewSearchCandidate(db, row.id, userId)) ids.add(row.id);
      if (ids.size >= MAX_TERM_CANDIDATES) break;
    }
    if (rows.length < TERM_CANDIDATE_PAGE_SIZE) break;
    offset += rows.length;
  }
  return ids;
}

function shouldUseLiteralFallback(
  term: string,
  ftsCandidateCount: number,
  degraded: boolean,
): boolean {
  if (degraded) return true;
  const normalized = normalizeSearchText(term);
  const tokens = normalized.match(/[\p{L}\p{N}_]+/gu) || [];
  const tokenizerPreservesTerm = tokens.length === 1 && tokens[0] === normalized;
  return normalized.length < 3 || hasHanText(normalized) || !tokenizerPreservesTerm;
}

function intersectCandidateSets(sets: Set<string>[]): Set<string> {
  if (sets.length === 0) return new Set();
  const result = new Set(sets[0]);
  for (let i = 1; i < sets.length; i += 1) {
    for (const id of result) {
      if (!sets[i].has(id)) result.delete(id);
    }
  }
  return result;
}

function collectCandidates(
  db: Database.Database,
  terms: string[],
  scope: SearchScope,
  userId: string,
): CandidateCollection {
  const termSets: Set<string>[] = [];
  let degraded = false;
  let literalFallback = false;
  let ftsDurationMs = 0;
  let metadataDurationMs = 0;
  let fallbackDurationMs = 0;

  for (const term of terms) {
    const ftsStarted = performance.now();
    const fts = fetchFtsTermCandidates(db, term, scope, userId);
    ftsDurationMs += performance.now() - ftsStarted;
    degraded ||= fts.degraded;

    const metadataStarted = performance.now();
    const metadata = fetchMetadataTermCandidates(db, term, scope, userId);
    metadataDurationMs += performance.now() - metadataStarted;

    const ids = new Set<string>([...fts.ids, ...metadata]);
    if (shouldUseLiteralFallback(term, fts.ids.size, fts.degraded)) {
      literalFallback = true;
      const fallbackStarted = performance.now();
      for (const id of fetchLiteralTermCandidates(db, term, scope, userId)) ids.add(id);
      fallbackDurationMs += performance.now() - fallbackStarted;
    }
    termSets.push(ids);
  }

  return {
    ids: intersectCandidateSets(termSets),
    degraded,
    literalFallback,
    ftsDurationMs,
    metadataDurationMs,
    fallbackDurationMs,
  };
}

function filterVisibleCandidates(
  db: Database.Database,
  candidateIds: Set<string>,
  userId: string,
): Set<string> {
  const visible = new Set<string>();
  for (const noteId of candidateIds) {
    const access = resolveResourceKnowledgeAccess("note", noteId, userId, db);
    if (hasKnowledgeCapability(access, "canView")) visible.add(noteId);
  }
  return visible;
}

function fetchFtsScores(
  db: Database.Database,
  searchTerm: string,
  scope: SearchScope,
  candidateIds: Set<string>,
): { scores: Map<string, number>; degraded: boolean } {
  const scores = new Map<string, number>();
  const ids = Array.from(candidateIds).slice(0, MAX_FETCH_CANDIDATES);
  if (!searchTerm || ids.length === 0) return { scores, degraded: false };
  const placeholders = ids.map(() => "?").join(",");

  try {
    const rows = db.prepare(`
      SELECT n.id, bm25(notes_search_fts, 8.0, 1.0) AS score
      FROM notes_search_fts
      JOIN notes n ON notes_search_fts.rowid = n.rowid
      JOIN notebooks nb ON nb.id = n.notebookId
      WHERE notes_search_fts MATCH ?
        AND ${scope.sql}
        AND n.id IN (${placeholders})
        AND n.isTrashed = 0
        AND ${LIVE_NOTEBOOK_SQL}
      ORDER BY score
    `).all(searchTerm, ...scope.params, ...ids) as Array<{ id: string; score: number }>;
    for (const row of rows) scores.set(row.id, Number(row.score) || 0);
    return { scores, degraded: false };
  } catch (error) {
    console.warn("[search] FTS ranking unavailable; using verified literal ranking:", error);
    return { scores, degraded: true };
  }
}

function fetchCandidateRows(
  db: Database.Database,
  candidateIds: Set<string>,
  userId: string,
  scope: SearchScope,
): SearchRow[] {
  const ids = Array.from(candidateIds).slice(0, MAX_FETCH_CANDIDATES);
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");

  return db.prepare(`
    SELECT
      n.id,
      n.userId,
      n.notebookId,
      n.workspaceId,
      n.title,
      COALESCE(n.contentText, '') AS contentText,
      n.updatedAt,
      CASE WHEN EXISTS(
        SELECT 1 FROM favorites f WHERE f.noteId = n.id AND f.userId = ?
      ) THEN 1 ELSE 0 END AS isFavorite,
      n.isPinned,
      n.contentFormat,
      n.note_type AS noteType,
      ${VISIBLE_NOTEBOOK_NAME_SQL} AS notebookName,
      COALESCE((
        SELECT group_concat(t.name, char(10))
        FROM note_tags nt
        JOIN tags t ON t.id = nt.tagId
        WHERE nt.noteId = n.id
      ), '') AS tagText,
      COALESCE((
        SELECT group_concat(a.filename, char(10))
        FROM attachments a
        WHERE a.noteId = n.id
      ), '') AS attachmentNames,
      COALESCE((
        SELECT group_concat(ac.chunkText, char(10))
        FROM attachments a
        JOIN attachment_chunks ac ON ac.attachmentId = a.id
        WHERE a.noteId = n.id
      ), '') AS attachmentText
    FROM notes n
    JOIN notebooks nb ON nb.id = n.notebookId
    WHERE n.id IN (${placeholders})
      AND ${scope.sql}
      AND n.isTrashed = 0
      AND ${LIVE_NOTEBOOK_SQL}
    ORDER BY n.updatedAt DESC
  `).all(userId, ...ids, ...scope.params) as SearchRow[];
}

function countNormalizedOccurrences(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  let count = 0;
  let from = 0;
  while (from < haystack.length) {
    const index = haystack.indexOf(needle, from);
    if (index < 0) break;
    count += 1;
    from = index + Math.max(needle.length, 1);
  }
  return count;
}

function buildSearchResult(
  row: SearchRow,
  terms: string[],
  normalizedQuery: string,
  ftsScore: number | undefined,
): SearchResultWithScore | null {
  const normalizedTerms = terms.map(normalizeSearchText).filter(Boolean);
  const sources: MatchSource[] = [
    { field: "title", label: "标题", text: row.title || "", priority: 0 },
    { field: "content", label: "正文", text: row.contentText || "", priority: 1 },
    { field: "tag", label: "标签", text: row.tagText || "", priority: 2 },
    {
      field: "attachment",
      label: "附件",
      text: [row.attachmentNames, row.attachmentText].filter(Boolean).join("\n"),
      priority: 3,
    },
  ];

  const evaluated = sources.map((source) => {
    const normalized = normalizeSearchText(source.text);
    const termCounts = normalizedTerms.map((term) => countNormalizedOccurrences(normalized, term));
    return {
      ...source,
      normalized,
      termCounts,
      matchCount: termCounts.reduce((sum, count) => sum + count, 0),
      coverage: termCounts.filter((count) => count > 0).length,
      exactQuery: normalizedQuery ? normalized.includes(normalizedQuery) : false,
    };
  });

  const allTermsExplained = normalizedTerms.every((_, termIndex) =>
    evaluated.some((source) => source.termCounts[termIndex] > 0),
  );
  if (!allTermsExplained) return null;

  const matchedSources = evaluated
    .filter((source) => source.matchCount > 0)
    .sort((a, b) =>
      Number(b.exactQuery) - Number(a.exactQuery)
      || b.coverage - a.coverage
      || a.priority - b.priority,
    );

  const primary = matchedSources[0];
  if (!primary) return null;

  const matchedFields = matchedSources.map((source) => source.field);
  const matchCount = matchedSources.reduce((sum, source) => sum + source.matchCount, 0);
  const hasTitle = matchedFields.includes("title");
  const hasContent = matchedFields.includes("content");
  const matchedField = hasTitle && hasContent ? "title+content" : hasTitle ? "title" : "content";
  const snippetHtml = buildPlainSnippet(
    primary.text,
    terms,
    primary.field === "title" || primary.field === "content" ? undefined : primary.label,
  );

  const manualScore = primary.priority * 10
    - (primary.exactQuery ? 5 : 0)
    - Math.min(matchCount, 20) / 100;

  return {
    resourceType: row.noteType === "sheet" ? "sheet" : row.noteType === "excel" ? "excel" : "note",
    id: row.id,
    userId: row.userId,
    notebookId: row.notebookId,
    workspaceId: row.workspaceId,
    title: row.title,
    updatedAt: row.updatedAt,
    isFavorite: row.isFavorite,
    isPinned: row.isPinned,
    contentFormat: row.contentFormat,
    notebookName: row.notebookName,
    snippet: snippetHtml,
    titleHtml: markPlainText(row.title, terms),
    snippetHtml,
    matchedField,
    matchedFields,
    matchReason: primary.field,
    matchCount,
    score: ftsScore ?? manualScore,
  };
}

type MindMapSearchRow = {
  id: string;
  userId: string;
  workspaceId: string | null;
  title: string;
  data: string;
  updatedAt: string;
};

function parseMindMapSearchValues(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as { root?: unknown };
    if (isFlowchartData(parsed)) return collectFlowchartTexts(parsed);
    const root = parsed && typeof parsed === "object" && "root" in parsed ? parsed.root : parsed;
    const values: string[] = [];
    const stack: unknown[] = root ? [root] : [];
    let visited = 0;
    while (stack.length > 0 && visited < 20_000) {
      const current = stack.pop();
      visited += 1;
      if (!current || typeof current !== "object" || Array.isArray(current)) continue;
      const node = current as { text?: unknown; children?: unknown };
      if (typeof node.text === "string" && node.text) values.push(node.text);
      if (Array.isArray(node.children)) {
        for (let index = node.children.length - 1; index >= 0; index -= 1) {
          stack.push(node.children[index]);
        }
      }
    }
    return values;
  } catch {
    return [];
  }
}

function fetchMindMapResults(
  db: Database.Database,
  userId: string,
  workspaceId: string | undefined,
  terms: string[],
  normalizedQuery: string,
): SearchResultWithScore[] {
  const normalizedTerms = terms.map(normalizeSearchText).filter(Boolean);
  if (normalizedTerms.length === 0) return [];

  const workspaceScope = workspaceId && workspaceId !== "personal";
  const scopeSql = workspaceScope
    ? "m.workspaceId = ?"
    : "m.workspaceId IS NULL AND m.userId = ?";
  const scopeParams = workspaceScope ? [workspaceId] : [userId];
  const termSql = normalizedTerms
    .map(() => `(
      instr(nowen_search_normalize(COALESCE(m.title, '')), ?) > 0
      OR instr(nowen_search_normalize(COALESCE(m.data, '')), ?) > 0
    )`)
    .join(" AND ");
  const termParams = normalizedTerms.flatMap((term) => [term, term]);

  const rows = db.prepare(`
    SELECT m.id, m.userId, m.workspaceId, m.title, m.data, m.updatedAt
    FROM mindmaps m
    WHERE ${scopeSql}
      AND ${termSql}
    ORDER BY m.updatedAt DESC, m.id ASC
    LIMIT 200
  `).all(...scopeParams, ...termParams) as MindMapSearchRow[];

  return rows
    .filter((row) => {
      const access = resolveResourceKnowledgeAccess("mindmap", row.id, userId, db);
      return hasKnowledgeCapability(access, "canView");
    })
    .map((row): SearchResultWithScore | null => {
      const titleNormalized = normalizeSearchText(row.title || "");
      const titleTermCounts = normalizedTerms.map((term) =>
        countNormalizedOccurrences(titleNormalized, term)
      );
      const contentTermCounts = normalizedTerms.map(() => 0);
      const matchingValues: string[] = [];
      let contentExact = false;

      for (const rawValue of parseMindMapSearchValues(row.data)) {
        const normalized = normalizeSearchText(rawValue);
        if (!normalized) continue;
        let matched = false;
        normalizedTerms.forEach((term, index) => {
          const count = countNormalizedOccurrences(normalized, term);
          if (count > 0) {
            contentTermCounts[index] += count;
            matched = true;
          }
        });
        if (normalizedQuery && normalized.includes(normalizedQuery)) contentExact = true;
        if (matched && matchingValues.length < 8) matchingValues.push(rawValue.slice(0, 500));
      }

      const allTermsExplained = normalizedTerms.every((_, index) =>
        titleTermCounts[index] > 0 || contentTermCounts[index] > 0
      );
      if (!allTermsExplained) return null;

      const titleCount = titleTermCounts.reduce((sum, count) => sum + count, 0);
      const contentCount = contentTermCounts.reduce((sum, count) => sum + count, 0);
      const titleCoverage = titleTermCounts.filter((count) => count > 0).length;
      const contentCoverage = contentTermCounts.filter((count) => count > 0).length;
      const titleExact = normalizedQuery ? titleNormalized.includes(normalizedQuery) : false;
      const hasTitle = titleCount > 0;
      const hasContent = contentCount > 0;
      const primaryField: "title" | "content" =
        titleExact || (!contentExact && titleCoverage >= contentCoverage && hasTitle)
          ? "title"
          : "content";
      const matchedField = hasTitle && hasContent ? "title+content" : hasTitle ? "title" : "content";
      const snippetHtml = hasContent
        ? buildPlainSnippet(matchingValues.join(" · "), terms, "脑图")
        : "";
      const matchCount = titleCount + contentCount;
      const exact = primaryField === "title" ? titleExact : contentExact;

      return {
        resourceType: "mindmap",
        id: row.id,
        userId: row.userId,
        notebookId: "",
        workspaceId: row.workspaceId,
        title: row.title,
        updatedAt: row.updatedAt,
        isFavorite: 0,
        isPinned: 0,
        contentFormat: "mindmap",
        notebookName: null,
        snippet: snippetHtml,
        titleHtml: markPlainText(row.title, terms),
        snippetHtml,
        matchedField,
        matchedFields: [
          ...(hasTitle ? ["title" as const] : []),
          ...(hasContent ? ["content" as const] : []),
        ],
        matchReason: primaryField,
        matchCount,
        score: (primaryField === "title" ? 0 : 10)
          - (exact ? 5 : 0)
          - Math.min(matchCount, 20) / 100,
      };
    })
    .filter((row): row is SearchResultWithScore => Boolean(row));
}

type SheetSearchRow = {
  id: string;
  userId: string;
  notebookId: string;
  workspaceId: string | null;
  title: string;
  updatedAt: string;
  isFavorite: number;
  isPinned: number;
  notebookName: string | null;
  data: string;
};

function parseSheetSearchValues(raw: string): string[] {
  try {
    const data = JSON.parse(raw) as {
      columns?: Array<{ title?: unknown }>;
      cells?: Record<string, unknown>;
    };
    const values: string[] = [];
    if (Array.isArray(data.columns)) {
      for (const column of data.columns.slice(0, 200)) {
        if (typeof column?.title === "string" && column.title) values.push(column.title);
      }
    }
    if (data.cells && typeof data.cells === "object" && !Array.isArray(data.cells)) {
      let seen = 0;
      for (const value of Object.values(data.cells)) {
        if (seen >= 50_000) break;
        if (value !== null && value !== undefined && String(value) !== "") {
          values.push(String(value));
        }
        seen += 1;
      }
    }
    return values;
  } catch {
    return [];
  }
}

function fetchSheetResults(
  db: Database.Database,
  userId: string,
  scope: SearchScope,
  terms: string[],
  normalizedQuery: string,
): SearchResultWithScore[] {
  const normalizedTerms = terms.map(normalizeSearchText).filter(Boolean);
  if (normalizedTerms.length === 0) return [];

  // Keep the SQL pass bounded to sheet documents whose title or serialized cells contain every
  // term. The JS pass below verifies only user-visible values so JSON keys/ids cannot become hits.
  const termSql = normalizedTerms
    .map(() => `(
      instr(nowen_search_normalize(COALESCE(n.title, '')), ?) > 0
      OR instr(nowen_search_normalize(COALESCE(sheet.data, '')), ?) > 0
    )`)
    .join(" AND ");
  const termParams = normalizedTerms.flatMap((term) => [term, term]);

  const rows = db.prepare(`
    SELECT
      n.id,
      n.userId,
      n.notebookId,
      n.workspaceId,
      n.title,
      n.updatedAt,
      CASE WHEN EXISTS(
        SELECT 1 FROM favorites f WHERE f.noteId = n.id AND f.userId = ?
      ) THEN 1 ELSE 0 END AS isFavorite,
      n.isPinned,
      ${VISIBLE_NOTEBOOK_NAME_SQL} AS notebookName,
      sheet.data
    FROM sheets sheet
    JOIN notes n ON n.id = sheet.noteId
    JOIN notebooks nb ON nb.id = n.notebookId
    WHERE ${scope.sql}
      AND n.note_type = 'sheet'
      AND n.isTrashed = 0
      AND ${LIVE_NOTEBOOK_SQL}
      AND ${termSql}
    ORDER BY n.updatedAt DESC, n.id ASC
    LIMIT 200
  `).all(userId, ...scope.params, ...termParams) as SheetSearchRow[];

  return rows
    .filter((row) => {
      const access = resolveResourceKnowledgeAccess("note", row.id, userId, db);
      return hasKnowledgeCapability(access, "canView");
    })
    .map((row): SearchResultWithScore | null => {
      const titleNormalized = normalizeSearchText(row.title || "");
      const titleTermCounts = normalizedTerms.map((term) =>
        countNormalizedOccurrences(titleNormalized, term)
      );
      const contentTermCounts = normalizedTerms.map(() => 0);
      const matchingValues: string[] = [];
      let contentExact = false;

      for (const rawValue of parseSheetSearchValues(row.data)) {
        const normalized = normalizeSearchText(rawValue);
        if (!normalized) continue;
        let matched = false;
        normalizedTerms.forEach((term, index) => {
          const count = countNormalizedOccurrences(normalized, term);
          if (count > 0) {
            contentTermCounts[index] += count;
            matched = true;
          }
        });
        if (normalizedQuery && normalized.includes(normalizedQuery)) contentExact = true;
        if (matched && matchingValues.length < 8) matchingValues.push(rawValue.slice(0, 500));
      }

      const allTermsExplained = normalizedTerms.every((_, index) =>
        titleTermCounts[index] > 0 || contentTermCounts[index] > 0
      );
      if (!allTermsExplained) return null;

      const titleCount = titleTermCounts.reduce((sum, count) => sum + count, 0);
      const contentCount = contentTermCounts.reduce((sum, count) => sum + count, 0);
      const titleCoverage = titleTermCounts.filter((count) => count > 0).length;
      const contentCoverage = contentTermCounts.filter((count) => count > 0).length;
      const titleExact = normalizedQuery ? titleNormalized.includes(normalizedQuery) : false;
      const hasTitle = titleCount > 0;
      const hasContent = contentCount > 0;
      const primaryField: "title" | "content" =
        titleExact || (!contentExact && titleCoverage >= contentCoverage && hasTitle)
          ? "title"
          : "content";
      const matchedField = hasTitle && hasContent ? "title+content" : hasTitle ? "title" : "content";
      const snippetText = matchingValues.join(" · ");
      const snippetHtml = hasContent
        ? buildPlainSnippet(snippetText, terms, "表格")
        : "";
      const matchCount = titleCount + contentCount;
      const exact = primaryField === "title" ? titleExact : contentExact;

      return {
        resourceType: "sheet",
        id: row.id,
        userId: row.userId,
        notebookId: row.notebookId,
        workspaceId: row.workspaceId,
        title: row.title,
        updatedAt: row.updatedAt,
        isFavorite: row.isFavorite,
        isPinned: row.isPinned,
        contentFormat: "sheet",
        notebookName: row.notebookName,
        snippet: snippetHtml,
        titleHtml: markPlainText(row.title, terms),
        snippetHtml,
        matchedField,
        matchedFields: [
          ...(hasTitle ? ["title" as const] : []),
          ...(hasContent ? ["content" as const] : []),
        ],
        matchReason: primaryField,
        matchCount,
        score: (primaryField === "title" ? 0 : 10)
          - (exact ? 5 : 0)
          - Math.min(matchCount, 20) / 100,
      };
    })
    .filter((row): row is SearchResultWithScore => Boolean(row));
}

function setSearchTimingHeaders(
  c: Context,
  timings: {
    candidate: CandidateCollection;
    candidateDurationMs: number;
    fetchDurationMs: number;
    rankDurationMs: number;
    renderDurationMs: number;
    totalDurationMs: number;
    additionalCandidateCount?: number;
  },
): void {
  const { candidate } = timings;
  c.header("X-Search-Index-Status", candidate.degraded ? "degraded" : "ok");
  c.header(
    "X-Search-Candidate-Count",
    String(candidate.ids.size + (timings.additionalCandidateCount || 0)),
  );
  c.header("X-Search-Literal-Fallback", candidate.literalFallback ? "1" : "0");
  c.header(
    "Server-Timing",
    [
      `candidate;dur=${timings.candidateDurationMs.toFixed(1)}`,
      `fts;dur=${candidate.ftsDurationMs.toFixed(1)}`,
      `metadata;dur=${candidate.metadataDurationMs.toFixed(1)}`,
      `fallback;dur=${candidate.fallbackDurationMs.toFixed(1)}`,
      `fetch;dur=${timings.fetchDurationMs.toFixed(1)}`,
      `rank;dur=${timings.rankDurationMs.toFixed(1)}`,
      `render;dur=${timings.renderDurationMs.toFixed(1)}`,
      `total;dur=${timings.totalDurationMs.toFixed(1)}`,
    ].join(", "),
  );
}

app.route("/excluded-notebooks", searchExclusionsRouter);

app.get("/health", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "demo";
  const integrity = checkFtsIntegrity(db);
  const diagnostics = inspectSearchContentText(db);
  return c.json({
    ...integrity,
    ...diagnostics,
    ftsRowCount: getFtsRowCount(db),
    lastRebuiltAt: getSearchIndexRebuiltAt(db),
    canRebuild: getUserRole(db, userId) === "admin",
    checkedAt: new Date().toISOString(),
  });
});

app.post("/rebuild", (c) => {
  const db = getDb();
  const userId = c.req.header("X-User-Id") || "demo";
  if (getUserRole(db, userId) !== "admin") {
    return c.json({ error: "仅管理员可以重建全文搜索索引" }, 403);
  }

  try {
    const rebuiltAt = new Date().toISOString();
    const repair = db.transaction(() => {
      const result = repairSearchContentText(db);
      db.prepare("INSERT INTO notes_fts(notes_fts) VALUES('rebuild')").run();
      rebuildNormalizedSearchFts(db);
      markSearchIndexRebuilt(db, rebuiltAt);
      return result;
    })();
    const integrity = checkFtsIntegrity(db);
    const diagnostics = inspectSearchContentText(db);
    console.info(
      `[search] index rebuilt by user ${userId}; repaired=${repair.repairedCount}; healthy=${integrity.healthy}`,
    );
    return c.json({
      success: integrity.healthy && diagnostics.staleContentTextCount === 0,
      ...integrity,
      ...diagnostics,
      repairedCount: repair.repairedCount,
      ftsRowCount: getFtsRowCount(db),
      rebuiltAt,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[search] notes_fts rebuild failed:", error);
    return c.json({ success: false, healthy: false, detail }, 500);
  }
});

app.get("/", (c) => {
  const totalStarted = performance.now();
  const db = getDb();
  ensureSearchSqlFunctions(db);

  const userId = c.req.header("X-User-Id") || "demo";
  const q = (c.req.query("q") || "").trim().slice(0, 200);
  const workspaceId = c.req.query("workspaceId");
  const includeExcluded = c.req.query("includeExcluded") === "1";
  if (!q) return c.json([]);

  ensureSearchNotebookExclusionsTable(db);
  const tokenNotebookScope = tokenNotebookScopeFromHeader(c.req.header(TOKEN_NOTEBOOK_SCOPE_HEADER));
  if (tokenNotebookScope && tokenNotebookScope.length === 0) return c.json([]);
  const baseScope = tokenNotebookScope
    ? buildTokenSearchScope(workspaceId, userId, includeExcluded, tokenNotebookScope)
    : buildSearchScope(workspaceId, userId, includeExcluded);
  if (!baseScope) return c.json({ error: "无权访问该工作区" }, 403);

  const terms = splitSearchTerms(q);
  if (terms.length === 0) return c.json([]);
  const filter = buildListFilterScope(c, db, userId);
  const scope = filter
    ? { sql: `${baseScope.sql} AND ${filter.sql}`, params: [...baseScope.params, ...filter.params] }
    : baseScope;
  const normalizedQuery = normalizeSearchText(q);

  const candidateStarted = performance.now();
  const candidate = collectCandidates(db, terms, scope, userId);
  candidate.ids = filterVisibleCandidates(db, candidate.ids, userId);
  const candidateDurationMs = performance.now() - candidateStarted;
  // 思维导图不属于任何笔记本，restricted Token 的笔记本授权不覆盖它们；带筛选条件时只找笔记。
  const mindMapResults = tokenNotebookScope || filter ? [] : fetchMindMapResults(
    db,
    userId,
    workspaceId,
    terms,
    normalizedQuery,
  );

  const sheetResults = fetchSheetResults(
    db,
    userId,
    scope,
    terms,
    normalizedQuery,
  );
  const additionalResultCount = mindMapResults.length
    + sheetResults.filter((row) => !candidate.ids.has(row.id)).length;

  if (candidate.ids.size === 0) {
    setSearchTimingHeaders(c, {
      candidate,
      candidateDurationMs,
      fetchDurationMs: 0,
      rankDurationMs: 0,
      renderDurationMs: 0,
      totalDurationMs: performance.now() - totalStarted,
      additionalCandidateCount: additionalResultCount,
    });
    return c.json(
      [...mindMapResults, ...sheetResults]
        .sort((a, b) => a.score - b.score || b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 100)
        .map(({ score: _score, ...row }) => row),
    );
  }

  const fetchStarted = performance.now();
  const rows = fetchCandidateRows(db, candidate.ids, userId, scope);
  const fetchDurationMs = performance.now() - fetchStarted;

  const rankStarted = performance.now();
  const fts = fetchFtsScores(
    db,
    buildFtsSearchTerm(q),
    scope,
    new Set(rows.map((row) => row.id)),
  );
  candidate.degraded ||= fts.degraded;
  const rankDurationMs = performance.now() - rankStarted;

  const renderStarted = performance.now();
  const results = [
    ...rows
      .filter((row) => row.noteType !== "sheet")
      .map((row) => buildSearchResult(row, terms, normalizedQuery, fts.scores.get(row.id)))
      .filter((row): row is SearchResultWithScore => Boolean(row)),
    ...mindMapResults,
    ...sheetResults,
  ]
    .sort((a, b) => a.score - b.score || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 100)
    .map(({ score: _score, ...row }) => row);
  const renderDurationMs = performance.now() - renderStarted;

  setSearchTimingHeaders(c, {
    candidate,
    candidateDurationMs,
    fetchDurationMs,
    rankDurationMs,
    renderDurationMs,
    totalDurationMs: performance.now() - totalStarted,
    additionalCandidateCount: additionalResultCount,
  });
  return c.json(results);
});

export default app;
