import { performance } from "node:perf_hooks";
import type Database from "better-sqlite3";

import { ROOT_DOCUMENT_NOTEBOOK_PREFIX } from "../services/knowledgeTreeRootDocuments";
import { usesQueuedSearchProjection } from "./searchIndex";
import { buildFtsSearchTerm, normalizeSearchText } from "./searchQuery";

/** 一次读入正文、精确排序的候选数。 */
export const SEARCH_WINDOW = 500;
/** 短词在索引里出现得比这还多时不再逐条列出，改为按顺序读原文核对。 */
const COMMON_TERM_HITS = 500_000;
/** 候选超过这个数，把整个范围读一遍比逐条按 rowid 查更快。 */
const ROWID_LOOKUP_LIMIT = 5_000;

// 根级文档（含根目录导入的表格与笔记）挂在隐藏兼容容器 __nowen_root_documents__:* 下，
// 该容器常年 isDeleted = 1，必须显式放行，否则根目录文档全部无法被全局搜索检索。
export const LIVE_NOTEBOOK_SQL = `(nb.isDeleted = 0 OR nb.id LIKE '${ROOT_DOCUMENT_NOTEBOOK_PREFIX}%')`;

export type SearchScope = { sql: string; params: unknown[] };

export interface SearchOrder {
  /** 按修改时间从新到旧，不看相关度。 */
  recent?: boolean;
  pinnedFirst?: boolean;
}

export interface SearchCandidate {
  id: string;
  /** 每个词都能按三字片段查到时的相关度，越小越靠前。 */
  ftsScore?: number;
}

export interface SearchCandidates {
  /** 范围内可能命中的全部笔记，已排好先后。仍需检查权限，并读原文核对。 */
  items: SearchCandidate[];
  /** 全文索引不可用。 */
  degraded: boolean;
  /** 至少有一个词是逐篇扫描得到的。 */
  scanned: boolean;
  ftsDurationMs: number;
  metadataDurationMs: number;
  fallbackDurationMs: number;
}

/** 命中某个词的笔记，元素是 notes.rowid。 */
interface TextMatches {
  title: Set<number>;
  /** null：这个词太常见，没有逐篇列出。 */
  body: Set<number> | null;
}
type TermMatches = TextMatches & { metadata: Set<number> };

const databasesWithVocabulary = new WeakSet<Database.Database>();

function matchLongText(db: Database.Database, term: string): TextMatches {
  const match = db.prepare("SELECT rowid AS docid FROM notes_search_fts WHERE notes_search_fts MATCH ?");
  const find = (column: string) => new Set(
    (match.all(`${column} : "${term.replace(/"/g, '""')}"`) as Array<{ docid: number }>).map((row) => row.docid),
  );
  return { title: find("title"), body: find("contentText") };
}

/**
 * 索引按连续三个字建立，一两个字的词不能直接查，但它必然是某个片段的开头，
 * 或者落在标题、正文的最后两个字里（notes_search_fts_ends）。
 */
function matchShortText(db: Database.Database, term: string): TextMatches {
  if (!databasesWithVocabulary.has(db)) {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.notes_search_terms USING fts5vocab('main', 'notes_search_fts', 'instance')");
    databasesWithVocabulary.add(db);
  }
  // 只有这两个字符，分词器的折叠结果和 JS 小写不同；多找到的由原文核对去掉。
  const prefix = term.replace(/\u03c2/g, "\u03c3").replace(/\u0345/g, "\u03b9");
  const hits = db.prepare(`
    SELECT doc * 2 + (col = 'title') FROM temp.notes_search_terms
    WHERE term >= ? AND term < ? LIMIT ${COMMON_TERM_HITS + 1}
  `).pluck().all(prefix, `${prefix}\u{10ffff}`) as number[];

  if (hits.length > COMMON_TERM_HITS) {
    const titles = db.prepare("SELECT rowid FROM notes WHERE instr(nowen_search_normalize(COALESCE(title, '')), ?) > 0");
    return { title: new Set(titles.pluck().all(term) as number[]), body: null };
  }
  const title = new Set<number>();
  const body = new Set<number>();
  let last = -1;
  for (const hit of hits) {
    if (hit === last) continue;
    last = hit;
    if (hit % 2 === 1) title.add((hit - 1) / 2);
    else body.add(hit / 2);
  }
  const ends = db.prepare(`
    SELECT noteRowid, instr(titleEnd, ?), instr(textEnd, ?) FROM notes_search_fts_ends
    WHERE instr(titleEnd, ?) > 0 OR instr(textEnd, ?) > 0
  `).raw().all(term, term, term, term) as Array<[number, number, number]>;
  for (const [docid, inTitle, inBody] of ends) {
    if (inTitle) title.add(docid);
    if (inBody) body.add(docid);
  }
  return { title, body };
}

/** 索引不可用，或运行时没有词表时，逐篇核对。 */
function scanText(db: Database.Database, term: string): TextMatches {
  const rows = db.prepare(`
    WITH matched AS MATERIALIZED (
      SELECT rowid AS docid,
             instr(nowen_search_normalize(COALESCE(title, '')), ?) > 0 AS inTitle,
             instr(nowen_search_normalize(COALESCE(contentText, '')), ?) > 0 AS inBody
      FROM notes WHERE isTrashed = 0
    )
    SELECT docid, inTitle, inBody FROM matched WHERE inTitle OR inBody
  `).all(term, term) as Array<{ docid: number; inTitle: number; inBody: number }>;
  return {
    title: new Set(rows.filter((row) => row.inTitle).map((row) => row.docid)),
    body: new Set(rows.filter((row) => row.inBody).map((row) => row.docid)),
  };
}

/** 标签名、附件名或附件正文里有这个词的笔记。先筛这几张小表，再找所属笔记。 */
function matchMetadata(db: Database.Database, term: string): Set<number> {
  const rows = db.prepare(`
    SELECT n.rowid AS docid
    FROM tags t CROSS JOIN note_tags nt ON nt.tagId = t.id CROSS JOIN notes n ON n.id = nt.noteId
    WHERE instr(nowen_search_normalize(COALESCE(t.name, '')), ?) > 0
    UNION
    SELECT n.rowid
    FROM attachments a CROSS JOIN notes n ON n.id = a.noteId
    WHERE instr(nowen_search_normalize(COALESCE(a.filename, '')), ?) > 0
    UNION
    SELECT n.rowid
    FROM attachment_chunks ac CROSS JOIN attachments a ON a.id = ac.attachmentId CROSS JOIN notes n ON n.id = a.noteId
    WHERE instr(nowen_search_normalize(COALESCE(ac.chunkText, '')), ?) > 0
  `).all(term, term, term) as Array<{ docid: number }>;
  return new Set(rows.map((row) => row.docid));
}

/** 整个查询的相关度；任何一段不足三个字时索引给不出，返回空。 */
function rankByRelevance(db: Database.Database, query: string): Map<number, number> {
  const expression = buildFtsSearchTerm(query);
  if (!expression) return new Map();
  const rows = db.prepare(`
    SELECT rowid AS docid, bm25(notes_search_fts, 8.0, 1.0) AS score
    FROM notes_search_fts WHERE notes_search_fts MATCH ?
  `).all(expression) as Array<{ docid: number; score: number }>;
  return new Map(rows.map((row) => [row.docid, row.score]));
}

/** 和路由里精确打分同一套先后：标题完整命中、标题、正文完整命中、正文、标签和附件。 */
function matchClass(docid: number, matches: TermMatches[], phrase: TextMatches): number {
  if (phrase.title.has(docid)) return 0;
  if (!phrase.body || phrase.body.has(docid)) return 2;
  let title = 0;
  let body = 0;
  let metadata = 0;
  for (const match of matches) {
    if (match.title.has(docid)) title += 1;
    if (!match.body || match.body.has(docid)) body += 1;
    if (match.metadata.has(docid)) metadata += 1;
  }
  if (title > 0 && title >= body && title >= metadata) return 1;
  return body > 0 && body >= metadata ? 3 : 4;
}

/**
 * 找出范围内每个词都命中的全部笔记，不设条数上限。
 * 长词命中少，先查；候选已经不多时，剩下的词留给调用方读原文核对。
 */
export function findSearchCandidates(
  db: Database.Database,
  query: string,
  terms: string[],
  scope: SearchScope,
  order: SearchOrder = {},
): SearchCandidates {
  const result: SearchCandidates = {
    items: [], degraded: false, scanned: false, ftsDurationMs: 0, metadataDurationMs: 0, fallbackDurationMs: 0,
  };
  const matchText = (term: string): TextMatches => {
    const started = performance.now();
    const long = [...term].length >= 3;
    if (!result.degraded && (long || !usesQueuedSearchProjection(db))) {
      try {
        const matches = long ? matchLongText(db, term) : matchShortText(db, term);
        result.ftsDurationMs += performance.now() - started;
        return matches;
      } catch (error) {
        console.warn("[search] full-text index unavailable; scanning note text instead:", error);
        result.degraded = true;
      }
    }
    result.scanned = true;
    const matches = scanText(db, term);
    result.fallbackDurationMs += performance.now() - started;
    return matches;
  };

  const matches: TermMatches[] = [];
  let ids: Set<number> | null = null;
  for (const term of [...terms].sort((a, b) => b.length - a.length)) {
    if (ids && ids.size <= SEARCH_WINDOW) break;
    const text = matchText(term);
    const started = performance.now();
    const match: TermMatches = { ...text, metadata: matchMetadata(db, term) };
    result.metadataDurationMs += performance.now() - started;
    matches.push(match);
    if (!match.body) continue;
    const previous: Set<number> | null = ids;
    ids = new Set<number>();
    for (const source of [match.title, match.body, match.metadata]) {
      for (const docid of source) if (!previous || previous.has(docid)) ids.add(docid);
    }
  }
  if (ids?.size === 0) return result;

  const lookup = ids && ids.size <= ROWID_LOOKUP_LIMIT;
  const rows = (db.prepare(`
    SELECT n.rowid AS docid, n.id${order.pinnedFirst ? ", n.isPinned" : ""}
    FROM notes n JOIN notebooks nb ON nb.id = n.notebookId
    WHERE ${lookup ? "n.rowid IN (SELECT value FROM json_each(?)) AND" : ""} ${scope.sql}
      AND n.isTrashed = 0 AND ${LIVE_NOTEBOOK_SQL}
    ORDER BY n.updatedAt DESC, n.id ASC
  `).all(...(lookup ? [JSON.stringify([...ids!])] : []), ...scope.params) as Array<{ docid: number; id: string; isPinned?: number }>)
    .filter((row) => !ids || ids.has(row.docid));
  if (rows.length === 0) return result;
  const pinned = new Set(order.pinnedFirst ? rows.filter((row) => row.isPinned).map((row) => row.id) : []);
  const pinnedFirst = (items: SearchCandidate[]) => pinned.size === 0 ? items
    : [...items.filter((item) => pinned.has(item.id)), ...items.filter((item) => !pinned.has(item.id))];
  if (order.recent) {
    result.items = pinnedFirst(rows.map(({ id }) => ({ id })));
    return result;
  }

  let relevance = new Map<number, number>();
  if (!result.degraded) {
    const started = performance.now();
    try {
      relevance = rankByRelevance(db, query);
    } catch (error) {
      console.warn("[search] relevance ranking unavailable; ordering by matched field instead:", error);
      result.degraded = true;
    }
    result.ftsDurationMs += performance.now() - started;
  }

  const scored: Array<SearchCandidate & { ftsScore: number }> = [];
  const classes: SearchCandidate[][] = [[], [], [], [], []];
  // 一组就能全部精确排序时，这里的先后没有影响，省掉整句的查询。
  const phrase = rows.length <= SEARCH_WINDOW ? null
    : terms.length === 1 && terms[0] === query ? matches[0] : matchText(normalizeSearchText(query));
  for (const { docid, id } of rows) {
    const ftsScore = relevance.get(docid);
    if (ftsScore !== undefined) scored.push({ id, ftsScore });
    else classes[phrase ? matchClass(docid, matches, phrase) : 0].push({ id });
  }
  scored.sort((a, b) => a.ftsScore - b.ftsScore);
  result.items = pinnedFirst([...scored, ...classes.flat()]);
  return result;
}
