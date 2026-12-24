import { performance } from "node:perf_hooks";
import { Hono, type Context } from "hono";
import type Database from "better-sqlite3";
import { getDb } from "../db/schema";
import { getUserWorkspaceRole } from "../middleware/acl";
import { collectionVisibility } from "../middleware/knowledgeCapabilityGuard";
import {
  hasKnowledgeCapability,
  resolveResourceKnowledgeAccess,
} from "../services/knowledgeCapabilities";
import {
  findSearchCandidates,
  LIVE_NOTEBOOK_SQL,
  SEARCH_WINDOW,
  type SearchCandidate,
  type SearchScope,
} from "../lib/noteSearchCandidates";
import { normalizeSearchText, splitSearchTerms } from "../lib/searchQuery";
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
/** 不分页的旧用法返回的条数。 */
const DEFAULT_RESULT_LIMIT = 100;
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

type MatchSource = {
  field: MatchField;
  label: string;
  text: string;
  priority: number;
};

type SearchResult = Omit<SearchRow, "contentText" | "tagText" | "attachmentNames" | "attachmentText"> & {
  resourceType: "note" | "mindmap" | "sheet" | "excel";
  snippet: string;
  titleHtml: string;
  snippetHtml: string;
  matchedField: "title" | "content" | "title+content";
  matchedFields: MatchField[];
  matchReason: MatchField;
  matchCount: number;
};

/** 已经打分的结果。摘要要逐字比对全文，很慢，只为真正返回的那几条生成。 */
type RankedResult = {
  id: string;
  score: number;
  updatedAt: string;
  isPinned: number;
  matchedField: SearchResult["matchedField"];
  render: () => SearchResult;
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
  // Applied while collecting candidates, so excluded archives never take up result pages.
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

function fetchCandidateRows(
  db: Database.Database,
  candidates: SearchCandidate[],
  userId: string,
): SearchRow[] {
  if (candidates.length === 0) return [];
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
    WHERE n.id IN (SELECT value FROM json_each(?))
    ORDER BY n.updatedAt DESC, n.id ASC
  `).all(userId, JSON.stringify(candidates.map((candidate) => candidate.id))) as SearchRow[];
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

/** 读原文核对并打分；有词没找到就不是命中。 */
function rankSearchRow(
  row: SearchRow,
  terms: string[],
  normalizedQuery: string,
  ftsScore: number | undefined,
): RankedResult | null {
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
  const manualScore = primary.priority * 10
    - (primary.exactQuery ? 5 : 0)
    - Math.min(matchCount, 20) / 100;

  return {
    id: row.id,
    score: ftsScore ?? manualScore,
    updatedAt: row.updatedAt,
    isPinned: row.isPinned,
    matchedField,
    render: () => {
      const snippetHtml = buildPlainSnippet(
        primary.text,
        terms,
        primary.field === "title" || primary.field === "content" ? undefined : primary.label,
      );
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
      };
    },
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
): RankedResult[] {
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
    .map((row): RankedResult | null => {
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

      const result: SearchResult = {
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
      };
      return {
        id: row.id,
        score: (primaryField === "title" ? 0 : 10)
          - (exact ? 5 : 0)
          - Math.min(matchCount, 20) / 100,
        updatedAt: row.updatedAt,
        isPinned: result.isPinned,
        matchedField,
        render: () => result,
      };
    })
    .filter((row): row is RankedResult => Boolean(row));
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
): RankedResult[] {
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
    CROSS JOIN notes n ON n.id = sheet.noteId -- 表格很少，固定从表格找笔记，不让它反过来扫全部笔记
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
    .map((row): RankedResult | null => {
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

      const result: SearchResult = {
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
      };
      return {
        id: row.id,
        score: (primaryField === "title" ? 0 : 10)
          - (exact ? 5 : 0)
          - Math.min(matchCount, 20) / 100,
        updatedAt: row.updatedAt,
        isPinned: result.isPinned,
        matchedField,
        render: () => result,
      };
    })
    .filter((row): row is RankedResult => Boolean(row));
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

/** 只看标题命中时先在库里收窄，不必把正文命中的几千篇都读出来。 */
function titleScope(terms: string[]): SearchScope {
  return {
    sql: `(${terms.map(() => "instr(nowen_search_normalize(COALESCE(n.title, '')), ?) > 0").join(" OR ")})`,
    params: terms.map(normalizeSearchText),
  };
}

type SearchPage = { paged: boolean; size: number; window: number; offset: number };

/**
 * 分页参数与 GET /api/notes 同名。游标是“第几组.组内第几条”，只数看得见的结果。
 * 不带分页参数时返回前 100 条的数组，和以前一样。
 */
function parseSearchPage(c: Context): SearchPage | null {
  const size = c.req.query("listPageSize");
  const after = c.req.query("pageAfter");
  if (size === undefined && after === undefined) {
    return { paged: false, size: DEFAULT_RESULT_LIMIT, window: 0, offset: 0 };
  }
  const pageSize = /^\d{1,3}$/.test(size || "") ? Number(size) : 0;
  const cursor = /^(\d{1,6})\.(\d{1,6})$/.exec(after ?? "0.0");
  if (pageSize < 1 || pageSize > SEARCH_WINDOW || !cursor) return null;
  return { paged: true, size: pageSize, window: Number(cursor[1]), offset: Number(cursor[2]) };
}

app.get("/", (c) => {
  const totalStarted = performance.now();
  const db = getDb();
  ensureSearchSqlFunctions(db);

  const userId = c.req.header("X-User-Id") || "demo";
  const q = (c.req.query("q") || "").trim().slice(0, 200);
  const workspaceId = c.req.query("workspaceId");
  const includeExcluded = c.req.query("includeExcluded") === "1";
  const page = parseSearchPage(c);
  if (!page) return c.json({ error: "Invalid search page" }, 400);
  const empty = () => c.json(page.paged ? { items: [], nextCursor: null } : []);
  if (!q) return empty();

  ensureSearchNotebookExclusionsTable(db);
  const tokenNotebookScope = tokenNotebookScopeFromHeader(c.req.header(TOKEN_NOTEBOOK_SCOPE_HEADER));
  if (tokenNotebookScope && tokenNotebookScope.length === 0) return empty();
  const baseScope = tokenNotebookScope
    ? buildTokenSearchScope(workspaceId, userId, includeExcluded, tokenNotebookScope)
    : buildSearchScope(workspaceId, userId, includeExcluded);
  if (!baseScope) return c.json({ error: "无权访问该工作区" }, 403);

  const terms = splitSearchTerms(q);
  if (terms.length === 0) return empty();
  const filter = buildListFilterScope(c, db, userId);
  const matchField = c.req.query("matchField");
  const order = { recent: c.req.query("sortBy") === "updatedAt", pinnedFirst: c.req.query("pinnedFirst") === "1" };
  const conditions = [baseScope, ...(filter ? [filter] : []), ...(matchField === "title" ? [titleScope(terms)] : [])];
  const scope = {
    sql: conditions.map((condition) => condition.sql).join(" AND "),
    params: conditions.flatMap((condition) => condition.params),
  };
  const normalizedQuery = normalizeSearchText(q);

  const started = performance.now();
  const candidates = findSearchCandidates(db, normalizedQuery, terms, scope, order);
  const candidateDurationMs = performance.now() - started;
  let fetchDurationMs = 0;
  let rankDurationMs = 0;

  // 思维导图不属于任何笔记本，restricted Token 的笔记本授权不覆盖它们；带筛选条件时只找笔记。
  const others = page.window > 0 ? [] : [
    ...(tokenNotebookScope || filter ? [] : fetchMindMapResults(db, userId, workspaceId, terms, normalizedQuery)),
    ...fetchSheetResults(db, userId, scope, terms, normalizedQuery),
  ];

  // 权限只查到够用为止。看不见的笔记不占位置，也不体现在条数和游标里。
  const canView = collectionVisibility(c, "note");
  const items = candidates.items;
  const visible: SearchCandidate[] = [];
  let position = 0;
  const readVisible = (count: number) => {
    while (visible.length < count && position < items.length) {
      const candidate = items[position];
      position += 1;
      if (canView(candidate.id)) visible.push(candidate);
    }
  };

  // 每 500 条候选为一组，组内读原文精确排序；一组不够一页时接着读下一组。
  const results: RankedResult[] = [];
  let nextCursor: string | null = null;
  let { window, offset } = page;
  for (; ; window += 1, offset = 0) {
    readVisible((window + 1) * SEARCH_WINDOW + 1);
    const batch = visible.slice(window * SEARCH_WINDOW, (window + 1) * SEARCH_WINDOW);
    const more = visible.length > (window + 1) * SEARCH_WINDOW;

    const fetchStarted = performance.now();
    const rows = fetchCandidateRows(db, batch, userId);
    fetchDurationMs += performance.now() - fetchStarted;

    const rankStarted = performance.now();
    const ftsScores = new Map(batch.map((candidate) => [candidate.id, candidate.ftsScore]));
    const ranked = [
      ...rows
        .filter((row) => row.noteType !== "sheet")
        .map((row) => rankSearchRow(row, terms, normalizedQuery, ftsScores.get(row.id)))
        .filter((row): row is RankedResult => Boolean(row)),
      ...(window === 0 ? others : []),
    ]
      .filter((row) => matchField === "title" ? row.matchedField !== "content"
        : matchField === "content" ? row.matchedField !== "title" : true)
      .sort((a, b) => (order.pinnedFirst ? b.isPinned - a.isPinned : 0)
        || (order.recent ? 0 : a.score - b.score)
        || b.updatedAt.localeCompare(a.updatedAt));
    rankDurationMs += performance.now() - rankStarted;

    const end = offset + page.size - results.length;
    results.push(...ranked.slice(offset, end));
    if (results.length >= page.size) {
      if (end < ranked.length) nextCursor = `${window}.${end}`;
      else if (more) nextCursor = `${window + 1}.0`;
      break;
    }
    if (!more) break;
  }

  const renderStarted = performance.now();
  const body = results.map((result) => result.render());
  const renderDurationMs = performance.now() - renderStarted;

  const visibleIds = new Set(visible.map((candidate) => candidate.id));
  c.header("X-Search-Index-Status", candidates.degraded ? "degraded" : "ok");
  c.header("X-Search-Candidate-Count", String(visible.length + others.filter((row) => !visibleIds.has(row.id)).length));
  c.header("X-Search-Literal-Fallback", candidates.scanned ? "1" : "0");
  c.header("Server-Timing", [
    ["candidate", candidateDurationMs],
    ["fts", candidates.ftsDurationMs],
    ["metadata", candidates.metadataDurationMs],
    ["fallback", candidates.fallbackDurationMs],
    ["fetch", fetchDurationMs],
    ["rank", rankDurationMs],
    ["render", renderDurationMs],
    ["total", performance.now() - totalStarted],
  ].map(([name, duration]) => `${name};dur=${(duration as number).toFixed(1)}`).join(", "));
  return page.paged ? c.json({ items: body, nextCursor }) : c.json(body);
});

export default app;
