import type Database from "better-sqlite3";
import { isEncryptedNoteFormat, isEncryptedBlockLanguage } from "./encryptedNotes.js";
import { plainTextFromNoteContent, syncNoteBlocks } from "./noteBlocks";
import { stripLegacyInternalMarkdownMarkers } from "./markdownUserContent";
import { normalizeSearchText } from "./searchQuery";
import { serializeExcelText } from "../services/excelData";

const SEARCH_REBUILT_AT_KEY = "search_index_last_rebuilt_at";
const SEARCH_CONTENT_EXTRACTOR_VERSION_KEY = "search_content_extractor_version";
// Bump when user-visible text extraction semantics change. Startup will then
// normalize affected Markdown, repair contentText and rebuild both search indexes once.
// v3 deliberately reruns the legacy marker repair for databases that already
// recorded v2 before stale Markdown contentText was discovered in note-list previews.
const SEARCH_CONTENT_EXTRACTOR_VERSION = "3";
const normalizedSearchFunctionDatabases = new WeakSet<object>();

type SearchSourceRow = {
  id: string;
  content: string | null;
  contentText: string | null;
  contentFormat: string | null;
  noteType?: string | null;
  excelData?: string | null;
};

export type SearchContentDiagnostics = {
  noteCount: number;
  indexedNoteCount: number;
  emptyContentTextCount: number;
  staleContentTextCount: number;
};

export type SearchContentRepairResult = SearchContentDiagnostics & {
  repairedCount: number;
};

function normalizeContentFormat(value: string | null | undefined): string {
  if (value === "plaintext" || value === "markdown" || value === "html" || value === "tiptap-json") return value;
  return "tiptap-json";
}

function collectFallbackJsonText(value: unknown, output: string[]): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectFallbackJsonText(item, output);
    return;
  }

  const record = value as Record<string, unknown>;
  if (record.type === "codeBlock" && isEncryptedBlockLanguage((record.attrs as any)?.language)) return;
  if (record.type === "text" && typeof record.text === "string") output.push(record.text);
  if (record.type === "hardBreak") output.push("\n");
  if (Array.isArray(record.content)) collectFallbackJsonText(record.content, output);
}

function extractPptJsonText(source: string): string {
  try {
    const parsed = JSON.parse(source) as { slides?: Array<Record<string, unknown>> };
    if (!parsed || !Array.isArray(parsed.slides)) return "";
    const parts: string[] = [];
    for (const slide of parsed.slides) {
      if (!slide || typeof slide !== "object") continue;
      for (const key of ["title", "subtitle", "rightTitle", "quote", "quoteAuthor", "notes"]) {
        if (typeof slide[key] === "string" && (slide[key] as string).trim()) {
          parts.push((slide[key] as string).trim());
        }
      }
      for (const listKey of ["bullets", "rightBullets"]) {
        if (Array.isArray(slide[listKey])) {
          for (const item of slide[listKey] as unknown[]) {
            if (typeof item === "string" && item.trim()) parts.push(item.trim());
          }
        }
      }
    }
    return parts.join("\n").replace(/\u0000/g, "").trim();
  } catch {
    return "";
  }
}

/**
 * The server is the source of truth for text used by literal search and FTS.
 * Client-provided contentText is treated only as transport compatibility data.
 */
export function extractSearchableText(
  content: unknown,
  contentFormat: unknown,
): string {
  if (isEncryptedNoteFormat(contentFormat)) return "";
  const source = typeof content === "string" ? content : "";
  if (contentFormat === "ppt-json") {
    return extractPptJsonText(source);
  }
  const format = normalizeContentFormat(
    typeof contentFormat === "string" ? contentFormat : undefined,
  );

  const extracted = plainTextFromNoteContent(source, format)
    .replace(/\u0000/g, "")
    .trim();
  if (extracted || !source.trim() || format !== "tiptap-json") return extracted;

  // Historical/third-party Tiptap JSON may contain node types unknown to the block
  // index. A generic text-node traversal keeps those notes searchable instead of
  // silently producing an empty contentText.
  try {
    const parsed = JSON.parse(source);
    const output: string[] = [];
    collectFallbackJsonText(parsed, output);
    return output.join("").replace(/\u0000/g, "").trim();
  } catch {
    return "";
  }
}

function listSearchSourceRows(db: Database.Database): SearchSourceRow[] {
  const hasExcelTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'excel_documents'").get(),
  );
  if (hasExcelTable) {
    return db.prepare(`
      SELECT n.id, COALESCE(n.content, '') AS content,
             COALESCE(n.contentText, '') AS contentText,
             COALESCE(n.contentFormat, 'tiptap-json') AS contentFormat,
             n.note_type AS noteType,
             ed.data AS excelData
      FROM notes n
      LEFT JOIN excel_documents ed ON ed.noteId = n.id
    `).all() as SearchSourceRow[];
  }
  return db.prepare(`
    SELECT id, COALESCE(content, '') AS content,
           COALESCE(contentText, '') AS contentText,
           COALESCE(contentFormat, 'tiptap-json') AS contentFormat,
           note_type AS noteType
    FROM notes
  `).all() as SearchSourceRow[];
}

function extractSourceRowText(row: SearchSourceRow): string {
  if (row.noteType === "excel") {
    if (typeof row.excelData === "string" && row.excelData.trim()) {
      try {
        return serializeExcelText(JSON.parse(row.excelData));
      } catch {
        return row.contentText || "";
      }
    }
    return row.contentText || "";
  }
  if (row.noteType === "sheet") {
    return row.contentText || "";
  }
  return extractSearchableText(row.content || "", row.contentFormat || "tiptap-json");
}

function isSearchTextStale(row: SearchSourceRow, extracted: string): boolean {
  return normalizeSearchText(row.contentText || "") !== normalizeSearchText(extracted);
}

export function inspectSearchContentText(db: Database.Database): SearchContentDiagnostics {
  const rows = listSearchSourceRows(db);
  let indexedNoteCount = 0;
  let emptyContentTextCount = 0;
  let staleContentTextCount = 0;

  for (const row of rows) {
    const stored = normalizeSearchText(row.contentText || "");
    const extracted = extractSourceRowText(row);
    const expected = normalizeSearchText(extracted);
    if (stored) indexedNoteCount += 1;
    if (!stored && expected) emptyContentTextCount += 1;
    if (stored !== expected) staleContentTextCount += 1;
  }

  return {
    noteCount: rows.length,
    indexedNoteCount,
    emptyContentTextCount,
    staleContentTextCount,
  };
}

/**
 * Re-extract all note bodies without changing updatedAt/version. The surrounding
 * migration or rebuild endpoint already runs inside a transaction.
 */
export function repairSearchContentText(db: Database.Database): SearchContentRepairResult {
  const rows = listSearchSourceRows(db);
  const update = db.prepare("UPDATE notes SET contentText = ? WHERE id = ?");
  let repairedCount = 0;
  let indexedNoteCount = 0;

  for (const row of rows) {
    const extracted = extractSourceRowText(row);
    if (isSearchTextStale(row, extracted)) {
      update.run(extracted, row.id);
      repairedCount += 1;
    }
    if (normalizeSearchText(extracted)) indexedNoteCount += 1;
  }

  return {
    noteCount: rows.length,
    indexedNoteCount,
    emptyContentTextCount: 0,
    staleContentTextCount: 0,
    repairedCount,
  };
}

/**
 * Upgrade obsolete compact Markdown block IDs into the current block-index model.
 * Only notes whose visible projection actually changes are touched. syncNoteBlocks
 * intentionally preserves note updatedAt/version while rebuilding block rows and
 * contentText, so links/search stop leaking the historical metadata permanently.
 */
export function repairLegacyMarkdownBlockMetadata(db: Database.Database): number {
  const rows = db.prepare(`
    SELECT id, COALESCE(content, '') AS content
    FROM notes
    WHERE contentFormat = 'markdown' AND content LIKE '%^blk%'
  `).all() as Array<{ id: string; content: string }>;

  let repairedCount = 0;
  for (const row of rows) {
    if (stripLegacyInternalMarkdownMarkers(row.content) === row.content) continue;
    syncNoteBlocks(db, row.id, row.content, "markdown");
    repairedCount += 1;
  }
  return repairedCount;
}

/** Durable Object 等不能注册 SQLite 自定义函数的运行时。 */
export function usesQueuedSearchProjection(db: Database.Database): boolean {
  return (db as unknown as { supportsCustomFunctions?: boolean }).supportsCustomFunctions === false;
}

/**
 * 无自定义函数时，触发器只把变更写入 notes_search_pending；
 * 运行时在同一事务内用 JS 规范化后写入 FTS（见 cloudflare/searchProjection.ts）。
 */
function createQueuedSearchFts(db: Database.Database): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS notes_search_fts USING fts5(
      title,
      contentText,
      content='',
      tokenize='trigram'
    );
    CREATE TABLE IF NOT EXISTS notes_search_pending (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      op TEXT NOT NULL,
      noteRowid INTEGER NOT NULL,
      title TEXT,
      contentText TEXT
    );

    DROP TRIGGER IF EXISTS notes_search_ai;
    CREATE TRIGGER notes_search_ai AFTER INSERT ON notes BEGIN
      INSERT INTO notes_search_pending(op, noteRowid, title, contentText)
      VALUES ('insert', new.rowid, new.title, new.contentText);
    END;

    DROP TRIGGER IF EXISTS notes_search_ad;
    CREATE TRIGGER notes_search_ad AFTER DELETE ON notes BEGIN
      INSERT INTO notes_search_pending(op, noteRowid, title, contentText)
      VALUES ('delete', old.rowid, old.title, old.contentText);
    END;

    DROP TRIGGER IF EXISTS notes_search_au;
    CREATE TRIGGER notes_search_au AFTER UPDATE ON notes
    WHEN old.title IS NOT new.title OR old.contentText IS NOT new.contentText
    BEGIN
      INSERT INTO notes_search_pending(op, noteRowid, title, contentText)
      VALUES ('delete', old.rowid, old.title, old.contentText);
      INSERT INTO notes_search_pending(op, noteRowid, title, contentText)
      VALUES ('insert', new.rowid, new.title, new.contentText);
    END;
  `);
}

function createNormalizedSearchFts(db: Database.Database): void {
  if (usesQueuedSearchProjection(db)) {
    createQueuedSearchFts(db);
    return;
  }
  if (!normalizedSearchFunctionDatabases.has(db as object)) {
    db.function(
      "nowen_search_normalize",
      { deterministic: true },
      (value: unknown) => normalizeSearchText(value === null || value === undefined ? "" : String(value)),
    );
    normalizedSearchFunctionDatabases.add(db as object);
  }
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS notes_search_fts USING fts5(
      title,
      contentText,
      content='',
      tokenize='trigram'
    );

    DROP TRIGGER IF EXISTS notes_search_ai;
    CREATE TRIGGER notes_search_ai AFTER INSERT ON notes BEGIN
      INSERT INTO notes_search_fts(rowid, title, contentText)
      VALUES (
        new.rowid,
        nowen_search_normalize(COALESCE(new.title, '')),
        nowen_search_normalize(COALESCE(new.contentText, ''))
      );
    END;

    DROP TRIGGER IF EXISTS notes_search_ad;
    CREATE TRIGGER notes_search_ad AFTER DELETE ON notes BEGIN
      INSERT INTO notes_search_fts(notes_search_fts, rowid, title, contentText)
      VALUES (
        'delete',
        old.rowid,
        nowen_search_normalize(COALESCE(old.title, '')),
        nowen_search_normalize(COALESCE(old.contentText, ''))
      );
    END;

    DROP TRIGGER IF EXISTS notes_search_au;
    CREATE TRIGGER notes_search_au AFTER UPDATE ON notes
    WHEN old.title IS NOT new.title OR old.contentText IS NOT new.contentText
    BEGIN
      INSERT INTO notes_search_fts(notes_search_fts, rowid, title, contentText)
      VALUES (
        'delete',
        old.rowid,
        nowen_search_normalize(COALESCE(old.title, '')),
        nowen_search_normalize(COALESCE(old.contentText, ''))
      );
      INSERT INTO notes_search_fts(rowid, title, contentText)
      VALUES (
        new.rowid,
        nowen_search_normalize(COALESCE(new.title, '')),
        nowen_search_normalize(COALESCE(new.contentText, ''))
      );
    END;
  `);
}

export function rebuildNormalizedSearchFts(db: Database.Database): void {
  db.exec(`
    DROP TRIGGER IF EXISTS notes_search_ai;
    DROP TRIGGER IF EXISTS notes_search_ad;
    DROP TRIGGER IF EXISTS notes_search_au;
    DROP TABLE IF EXISTS notes_search_fts;
  `);
  createNormalizedSearchFts(db);
  if (usesQueuedSearchProjection(db)) {
    db.exec("DELETE FROM notes_search_pending");
    const insert = db.prepare("INSERT INTO notes_search_fts(rowid, title, contentText) VALUES (?, ?, ?)");
    const rows = db.prepare("SELECT rowid AS noteRowid, title, contentText FROM notes").all() as Array<{
      noteRowid: number; title: string | null; contentText: string | null;
    }>;
    for (const row of rows) {
      insert.run(row.noteRowid, normalizeSearchText(row.title ?? ""), normalizeSearchText(row.contentText ?? ""));
    }
    return;
  }
  db.prepare(`
    INSERT INTO notes_search_fts(rowid, title, contentText)
    SELECT rowid,
           nowen_search_normalize(COALESCE(title, '')),
           nowen_search_normalize(COALESCE(contentText, ''))
    FROM notes
  `).run();
}

function readSystemSetting(db: Database.Database, key: string): string | null {
  const row = db.prepare("SELECT value FROM system_settings WHERE key = ?")
    .get(key) as { value?: string } | undefined;
  return row?.value ?? null;
}

function writeSystemSetting(db: Database.Database, key: string, value: string): void {
  db.prepare(`
    INSERT INTO system_settings (key, value, updatedAt)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updatedAt = datetime('now')
  `).run(key, value);
}

/**
 * Repair persisted user-visible text whenever extraction semantics are upgraded.
 * The version marker is written last, making an interrupted startup safely retryable.
 */
function ensureSearchContentExtractorVersion(db: Database.Database): boolean {
  if (readSystemSetting(db, SEARCH_CONTENT_EXTRACTOR_VERSION_KEY) === SEARCH_CONTENT_EXTRACTOR_VERSION) {
    return false;
  }

  const markdownRepaired = repairLegacyMarkdownBlockMetadata(db);
  const textRepair = repairSearchContentText(db);
  db.prepare("INSERT INTO notes_fts(notes_fts) VALUES('rebuild')").run();
  rebuildNormalizedSearchFts(db);
  markSearchIndexRebuilt(db);
  writeSystemSetting(db, SEARCH_CONTENT_EXTRACTOR_VERSION_KEY, SEARCH_CONTENT_EXTRACTOR_VERSION);
  console.log(
    `[search] extractor v${SEARCH_CONTENT_EXTRACTOR_VERSION}: `
      + `${markdownRepaired} markdown notes normalized, ${textRepair.repairedCount} text rows repaired`,
  );
  return true;
}

/** Ensure the normalized candidate index and its triggers exist after startup. */
export function ensureNormalizedSearchFts(db: Database.Database): void {
  createNormalizedSearchFts(db);
  if (ensureSearchContentExtractorVersion(db)) return;
  const noteCount = Number((db.prepare("SELECT COUNT(*) AS count FROM notes").get() as { count?: number })?.count) || 0;
  const indexCount = Number((db.prepare("SELECT COUNT(*) AS count FROM notes_search_fts").get() as { count?: number })?.count) || 0;
  if (noteCount !== indexCount) rebuildNormalizedSearchFts(db);
}

export function getNormalizedSearchFtsCount(db: Database.Database): number {
  try {
    const row = db.prepare("SELECT COUNT(*) AS count FROM notes_search_fts").get() as { count?: number } | undefined;
    return Number(row?.count) || 0;
  } catch {
    return 0;
  }
}

export function markSearchIndexRebuilt(
  db: Database.Database,
  rebuiltAt = new Date().toISOString(),
): void {
  db.prepare(`
    INSERT INTO system_settings (key, value, updatedAt)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updatedAt = datetime('now')
  `).run(SEARCH_REBUILT_AT_KEY, rebuiltAt);
}

export function getSearchIndexRebuiltAt(db: Database.Database): string | null {
  const row = db.prepare("SELECT value FROM system_settings WHERE key = ?")
    .get(SEARCH_REBUILT_AT_KEY) as { value?: string } | undefined;
  return row?.value || null;
}
