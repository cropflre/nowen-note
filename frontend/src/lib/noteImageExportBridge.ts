import { readNoteAiProvenance, type AiProvenance } from "./aiContentProvenance";
import { parseServerTime } from "@/lib/dateTime";
import {
  isMarkdownImageExportSource,
  prepareMarkdownFootnotesForImageExport,
  refreshNoteImageAttachmentAccess,
} from "@/lib/noteImageExportPreparation";

export type NoteImageExportFormat = "png" | "jpg" | "svg";
export type NoteImageExportLayout = "auto" | "long" | "pages";
export type NoteImageExportTheme = "current" | "light" | "dark";
export type NoteImageExportDestination = "download" | "gallery" | "files" | "share";

export interface ExportableNoteImageSource {
  aiProvenance?: AiProvenance;
  id: string;
  title: string;
  content: string;
  contentText: string;
  contentFormat?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface NoteImageExportInitialOptions {
  format?: NoteImageExportFormat;
  quality?: number;
  pixelRatio?: number;
  layout?: NoteImageExportLayout;
  theme?: NoteImageExportTheme;
  destination?: NoteImageExportDestination;
}

export interface NoteImageExportRequestDetail {
  note: ExportableNoteImageSource;
  options: NoteImageExportInitialOptions;
}

export const NOTE_IMAGE_EXPORT_REQUEST_EVENT = "nowen:note-image-export-request";

/**
 * Convert backend timestamps to an unambiguous ISO UTC representation before the note
 * enters any PNG/JPG/SVG rendering path.
 *
 * SQLite returns `YYYY-MM-DD HH:mm:ss` without a zone even though the value is UTC.
 * `parseServerTime()` also preserves timestamps that already carry `Z` or an explicit
 * offset, so this normalization cannot apply the user's time-zone offset twice.
 */
export function normalizeNoteImageExportTimestamp(
  value: string | null | undefined,
): string | undefined {
  return parseServerTime(value)?.toISOString();
}

/**
 * Normalize a copy only; never mutate the active note held by the editor/store.
 * Invalid or empty timestamps are omitted so the export metadata cannot render
 * `Invalid Date`.
 */
export function normalizeNoteImageExportSource(
  note: ExportableNoteImageSource,
): ExportableNoteImageSource {
  const normalized = { ...note };
  const createdAt = normalizeNoteImageExportTimestamp(note.createdAt);
  const updatedAt = normalizeNoteImageExportTimestamp(note.updatedAt);

  if (createdAt) normalized.createdAt = createdAt;
  else delete normalized.createdAt;

  if (updatedAt) normalized.updatedAt = updatedAt;
  else delete normalized.updatedAt;

  return normalized;
}

/**
 * Prepare an isolated export copy. Markdown footnotes are converted to visual HTML for
 * the image renderer, while the editor/store keeps the original Markdown unchanged.
 */
export function prepareNoteImageExportSource(
  note: ExportableNoteImageSource,
): ExportableNoteImageSource {
  const prepared = normalizeNoteImageExportSource(note);
  const provenance = readNoteAiProvenance(note);
  if (provenance) prepared.aiProvenance = provenance;
  if (!isMarkdownImageExportSource(prepared.content || prepared.contentText || "", prepared.contentFormat)) {
    return prepared;
  }

  if (prepared.content) {
    prepared.content = prepareMarkdownFootnotesForImageExport(prepared.content);
  }
  if (prepared.contentText) {
    prepared.contentText = prepareMarkdownFootnotesForImageExport(prepared.contentText);
  }
  return prepared;
}

/** 打开图片导出面板。进度、结果和取消都由面板自己说明，这里只等到面板打开。 */
export async function requestNoteImageExport(
  note: ExportableNoteImageSource,
  options: NoteImageExportInitialOptions = {},
): Promise<void> {
  const exportNote = prepareNoteImageExportSource(note);

  // A fresh signed URL prevents Docker/NAS exports from fetching a protected attachment
  // through its bare UUID path. Failure is non-fatal: the renderer still reports the asset.
  await refreshNoteImageAttachmentAccess(
    exportNote.id,
    `${exportNote.content || ""}\n${exportNote.contentText || ""}`,
  );

  window.dispatchEvent(new CustomEvent<NoteImageExportRequestDetail>(
    NOTE_IMAGE_EXPORT_REQUEST_EVENT,
    { detail: { note: exportNote, options } },
  ));
}
