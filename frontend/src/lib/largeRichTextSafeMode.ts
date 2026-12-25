import type { Note } from "@/types";
import {
  EDITOR_RUNTIME_THRESHOLDS,
  resolveEditorRuntimeDecision,
  type EditorRuntimeDecision,
} from "@/lib/editorRuntimePolicy";
import { setActiveEditorRuntimeDecision } from "@/lib/editorRuntimeStore";
import { isFullHtmlDocument } from "@/lib/detectContentFormat";

/** Compatibility export retained for tests and callers of the previous emergency-only policy. */
export const LARGE_RICH_TEXT_THRESHOLDS = {
  serializedCharacters: EDITOR_RUNTIME_THRESHOLDS.richText.emergency.characters,
  approximateNodes: EDITOR_RUNTIME_THRESHOLDS.richText.emergency.nodes,
} as const;

/**
 * Runtime-only metadata attached to non-normal editor sessions.
 *
 * The fields are never persisted. They let the editor, diagnostics and emergency viewer consume
 * the same policy decision without recalculating or mutating the server payload.
 */
export interface RuntimeEditorPolicyNote extends Note {
  __nowenEditorRuntimeDecision: EditorRuntimeDecision;
}

/**
 * Runtime-only marker used when a pathological rich-text note must not enter Tiptap.
 *
 * EditorPane hands a marked note to LargeRichTextSafeViewer. Content and contentFormat stay as they
 * are stored: whatever saves the note writes back the format it carries.
 */
export interface RuntimeLargeRichTextSafeNote extends RuntimeEditorPolicyNote {
  __nowenLargeRichTextSafeMode: true;
}

interface RuntimeDecisionCacheEntry {
  fingerprint: string;
  decision: EditorRuntimeDecision;
}

const runtimeDecisionCache = new Map<string, RuntimeDecisionCacheEntry>();
const MAX_RUNTIME_DECISION_CACHE_ENTRIES = 32;

function runtimeDecisionFingerprint(note: Note, contentFormat: string): string {
  const content = note.content || "";
  const contentText = note.contentText || "";
  return [
    note.version,
    note.updatedAt,
    contentFormat,
    content.length,
    contentText.length,
    content.slice(0, 64),
    content.length > 64 ? content.slice(-64) : "",
  ].join("|");
}

function rememberRuntimeDecision(noteId: string, entry: RuntimeDecisionCacheEntry): void {
  runtimeDecisionCache.delete(noteId);
  runtimeDecisionCache.set(noteId, entry);
  while (runtimeDecisionCache.size > MAX_RUNTIME_DECISION_CACHE_ENTRIES) {
    const oldest = runtimeDecisionCache.keys().next().value as string | undefined;
    if (!oldest) break;
    runtimeDecisionCache.delete(oldest);
  }
}

function resolveCachedRuntimeDecision(note: Note, contentFormat: string): EditorRuntimeDecision {
  const fingerprint = runtimeDecisionFingerprint(note, contentFormat);
  const cached = runtimeDecisionCache.get(note.id);
  if (cached?.fingerprint === fingerprint) {
    rememberRuntimeDecision(note.id, cached);
    return cached.decision;
  }

  const decision = resolveEditorRuntimeDecision({
    content: note.content,
    contentText: note.contentText,
    contentFormat,
  });
  rememberRuntimeDecision(note.id, { fingerprint, decision });
  return decision;
}

const contentFormatOf = (note: Note) => note.contentFormat || "tiptap-json";

/** 会由富文本编辑器打开的笔记。网页、演示文稿和加密笔记各有自己的界面，再大也不经过它。 */
const opensInRichTextEditor = (note: Note) =>
  contentFormatOf(note) === "tiptap-json" && !isFullHtmlDocument(note.content || "");

/** 标记跟着打开的笔记走；这篇在别处换了格式以后标记就不算数了。 */
export function isLargeRichTextSafeNote(
  note: Note | null | undefined,
): note is RuntimeLargeRichTextSafeNote {
  return !!note
    && (note as RuntimeLargeRichTextSafeNote).__nowenLargeRichTextSafeMode === true
    && contentFormatOf(note) === "tiptap-json";
}

export function getEditorRuntimeDecisionForNote(
  note: Note | null | undefined,
): EditorRuntimeDecision | null {
  if (!note) return null;
  const runtime = (note as RuntimeEditorPolicyNote).__nowenEditorRuntimeDecision;
  if (runtime) return runtime;
  return resolveCachedRuntimeDecision(note, contentFormatOf(note));
}

export function prepareLargeRichTextNoteForDisplay(note: Note): Note {
  // Complexity profiling scans the complete serialized document. Cache by note version and a
  // lightweight content fingerprint so returning to A after A → B does not repeat the scan.
  const decision = resolveCachedRuntimeDecision(note, contentFormatOf(note));
  setActiveEditorRuntimeDecision(note.id, decision);

  const safeMode = decision.mode === "emergency-readonly" && opensInRichTextEditor(note);
  // The second check drops a stale marker when a previously pathological note becomes smaller again.
  if (decision.mode === "normal" && !isLargeRichTextSafeNote(note)) return note;
  return {
    ...note,
    __nowenLargeRichTextSafeMode: safeMode || undefined,
    __nowenEditorRuntimeDecision: decision,
  } as RuntimeEditorPolicyNote;
}

export function clearEditorRuntimeDecisionCache(): void {
  runtimeDecisionCache.clear();
}
