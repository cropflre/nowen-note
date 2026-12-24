import { assertConversionAttachments, convertedNoteVersion } from "./encryptedNotes/conversionBarrier";
import {
  reportTransientNoteImageSource,
  stabilizeNoteContentForPersistence,
} from "@/lib/noteContentPersistence";
import { PAGE_ID } from "@/lib/noteBody";

const DRAFT_KEY_PREFIX = "nowen-draft-";
const DRAFT_INDEX_KEY = "nowen-draft-index";
const KEPT_KEY_PREFIX = "nowen-draft-kept-";
/**
 * A successful request may resolve while the editor already contains a newer debounce generation.
 * Keep the acknowledged draft briefly and delete it only if no newer local snapshot replaces it.
 */
export const ACKNOWLEDGED_DRAFT_CLEAR_GRACE_MS = 10_000;

export interface NoteDraft {
  noteId: string;
  editorMode: "tiptap" | "md";
  contentFormat?: "plaintext";
  content: string;
  contentText: string;
  title: string;
  /** Oldest server revision this exact local body was based on. */
  baseVersion: number;
  savedAt: number;
  /** A conflict must be explicitly resolved; later autosaves cannot silently clear it. */
  conflicted?: boolean;
  serverVersion?: number;
  /** The server confirmed exactly this body as this version, so nothing is left to recover from the draft. */
  confirmedVersion?: number;
  /** Page that wrote it. All tabs share one draft per note, so another tab's text may be in here. */
  writer?: string;
}

export interface DraftAcknowledgement {
  noteId: string;
  title: string;
  content: string;
  contentText?: string;
  serverVersion: number;
  acknowledgedAt?: number;
}

const acknowledgements = new Map<string, Required<DraftAcknowledgement>>();
const pendingClearTimers = new Map<string, ReturnType<typeof setTimeout>>();

function getIndex(): string[] {
  try {
    const raw = localStorage.getItem(DRAFT_INDEX_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function setIndex(noteIds: string[]): void {
  try {
    if (noteIds.length === 0) localStorage.removeItem(DRAFT_INDEX_KEY);
    else localStorage.setItem(DRAFT_INDEX_KEY, JSON.stringify(noteIds));
  } catch {
    /* storage unavailable */
  }
}

function addToIndex(noteId: string): void {
  const ids = getIndex();
  if (!ids.includes(noteId)) {
    ids.push(noteId);
    setIndex(ids);
  }
}

function removeFromIndex(noteId: string): void {
  setIndex(getIndex().filter((id) => id !== noteId));
}

function keyOf(noteId: string): string {
  return `${DRAFT_KEY_PREFIX}${noteId}`;
}

function readRawDraft(noteId: string): NoteDraft | null {
  try {
    const raw = localStorage.getItem(keyOf(noteId));
    return raw ? JSON.parse(raw) as NoteDraft : null;
  } catch {
    return null;
  }
}

/** Drafts set aside because they differ from the note; the editor's next autosave would overwrite them under the main key. */
export function keptDrafts(noteId: string): NoteDraft[] {
  try {
    const kept = JSON.parse(localStorage.getItem(KEPT_KEY_PREFIX + noteId) || "[]");
    return Array.isArray(kept) ? kept : [];
  } catch {
    return [];
  }
}

export function hasStoredDraft(noteId: string): boolean {
  return localStorage.getItem(keyOf(noteId)) !== null || localStorage.getItem(KEPT_KEY_PREFIX + noteId) !== null;
}

function setKeptDrafts(noteId: string, drafts: NoteDraft[]): void {
  if (drafts.length) localStorage.setItem(KEPT_KEY_PREFIX + noteId, JSON.stringify(drafts));
  else localStorage.removeItem(KEPT_KEY_PREFIX + noteId);
}

type DraftBody = Pick<NoteDraft, "title" | "content">;
const sameBody = (left: DraftBody, right: DraftBody) => left.content === right.content && left.title === right.title;

function mergeDraft(previous: NoteDraft | null, incoming: NoteDraft): NoteDraft {
  if (!previous) return incoming;
  if (!sameBody(previous, incoming) || previous.contentText !== incoming.contentText) return incoming;

  const attemptedRebase = incoming.baseVersion > previous.baseVersion;
  return {
    ...incoming,
    baseVersion: Math.min(previous.baseVersion, incoming.baseVersion),
    conflicted: previous.conflicted || incoming.conflicted || attemptedRebase || undefined,
    serverVersion: Math.max(
      previous.serverVersion || 0,
      incoming.serverVersion || 0,
      attemptedRebase ? incoming.baseVersion : 0,
    ) || undefined,
  };
}

function matchesAcknowledgement(
  draft: NoteDraft,
  acknowledgement: Required<DraftAcknowledgement>,
): boolean {
  // content + title are the authoritative user-authored body. contentText may be normalized by
  // the server/search projection and must not keep an otherwise confirmed draft forever.
  return draft.content === acknowledgement.content
    && draft.title === acknowledgement.title;
}

function cancelPendingClear(noteId: string): void {
  const timer = pendingClearTimers.get(noteId);
  if (timer !== undefined) clearTimeout(timer);
  pendingClearTimers.delete(noteId);
}

function removeDraftNow(noteId: string): void {
  cancelPendingClear(noteId);
  acknowledgements.delete(noteId);
  try {
    localStorage.removeItem(keyOf(noteId));
    removeFromIndex(noteId);
  } catch {
    /* ignore */
  }
}

export function saveDraft(draft: NoteDraft): void {
  if (!draft.noteId || draft.noteId.startsWith("local-")) return;
  // Ordinary drafts must never resurrect a confirmed converted body.
  assertConversionAttachments(draft.noteId);
  let stableDraft = draft;
  try {
    const content = stabilizeNoteContentForPersistence(
      draft.content,
      draft.contentFormat || (draft.editorMode === "tiptap" ? "tiptap-json" : "markdown"),
    );
    if (content !== draft.content) stableDraft = { ...draft, content };
  } catch (error) {
    reportTransientNoteImageSource(error, { operation: "saveDraft", noteId: draft.noteId });
    return;
  }
  // A new editor snapshot invalidates any delayed cleanup created by an older ACK.
  cancelPendingClear(stableDraft.noteId);
  const merged = { ...mergeDraft(readRawDraft(stableDraft.noteId), stableDraft), writer: PAGE_ID };
  try {
    localStorage.setItem(keyOf(stableDraft.noteId), JSON.stringify(merged));
    addToIndex(stableDraft.noteId);
  } catch (error) {
    try {
      pruneConfirmed();
      localStorage.setItem(keyOf(stableDraft.noteId), JSON.stringify(merged));
      addToIndex(stableDraft.noteId);
    } catch {
      console.warn("[draftStorage] saveDraft failed:", error);
    }
  }
}

/** Record the exact body that the server has durably acknowledged. */
export function markDraftAcknowledged(input: DraftAcknowledgement): void {
  if (!input.noteId || !Number.isFinite(input.serverVersion)) return;
  cancelPendingClear(input.noteId);
  acknowledgements.set(input.noteId, {
    ...input,
    contentText: input.contentText || "",
    acknowledgedAt: input.acknowledgedAt || Date.now(),
  });
}

export function loadDraft(noteId: string): NoteDraft | null {
  if (convertedNoteVersion(noteId) !== null) return null;
  if (!noteId) return null;
  return readRawDraft(noteId);
}

/**
 * Clear a draft after save success without allowing an older response to delete newer local text.
 *
 * - Conflicted draft: explicit conflict resolution is the only allowed cleanup path.
 * - No ACK marker: preserve historical/manual cleanup behavior and delete immediately.
 * - ACK body differs from current draft: refuse cleanup; the draft is newer than the response.
 * - ACK body matches: delay deletion and re-check savedAt/body after the editor debounce window.
 */
export function clearDraft(noteId: string): boolean {
  const draft = readRawDraft(noteId);
  if (!draft) {
    removeDraftNow(noteId);
    return true;
  }

  if (draft.conflicted) return false;

  const acknowledgement = acknowledgements.get(noteId);
  if (!acknowledgement) {
    removeDraftNow(noteId);
    return true;
  }
  if (!matchesAcknowledgement(draft, acknowledgement)) {
    return false;
  }
  if (pendingClearTimers.has(noteId)) return true;
  // Written down at once: the page may close before the grace period ends.
  try { localStorage.setItem(keyOf(noteId), JSON.stringify({ ...draft, confirmedVersion: acknowledgement.serverVersion })); }
  catch { /* the timer below still clears it */ }

  const expectedSavedAt = draft.savedAt;
  const expectedVersion = acknowledgement.serverVersion;
  const timer = setTimeout(() => {
    pendingClearTimers.delete(noteId);
    const current = readRawDraft(noteId);
    const currentAcknowledgement = acknowledgements.get(noteId);
    if (!current || !currentAcknowledgement) return;
    if (current.savedAt !== expectedSavedAt) return;
    if (currentAcknowledgement.serverVersion !== expectedVersion) return;
    if (!matchesAcknowledgement(current, currentAcknowledgement)) return;
    removeDraftNow(noteId);
  }, ACKNOWLEDGED_DRAFT_CLEAR_GRACE_MS);
  pendingClearTimers.set(noteId, timer);
  return true;
}

/** Explicit user/system discard path. Never use this for an asynchronous save response. */
export function forceClearDraft(noteId: string): void {
  removeDraftNow(noteId);
}

/**
 * Looks at the drafts of a note that is being opened and returns the newest one that still has to be offered to the user.
 * A draft is deleted only when the server confirmed exactly its body, or when it is the note's body and nothing for the
 * note waits to be sent. Any other draft is set aside, where neither autosaves nor its age can remove it.
 */
export function reviewDraftsOnOpen(note: DraftBody & { id: string }, hasPendingWrites: boolean): NoteDraft | null {
  const draft = loadDraft(note.id);
  if (draft) {
    const settled = !draft.conflicted && !hasPendingWrites;
    if (settled && (draft.confirmedVersion !== undefined || sameBody(draft, note))) removeDraftNow(note.id);
    else if (!sameBody(draft, note)) {
      const kept = keptDrafts(note.id);
      if (!kept.some((other) => sameBody(other, draft))) {
        try { setKeptDrafts(note.id, [...kept, draft]); }
        catch (error) { console.warn("[draftStorage] keeping a draft failed:", error); return draft; }
      }
    }
  }
  return newestKeptDraft(note);
}

/** Drops kept drafts that by now are the note's body, e.g. after the server's version arrived. */
export function newestKeptDraft(note: DraftBody & { id: string }): NoteDraft | null {
  if (convertedNoteVersion(note.id) !== null) return null;
  const kept = keptDrafts(note.id);
  const open = kept.filter((draft) => !sameBody(draft, note));
  if (open.length !== kept.length) setKeptDrafts(note.id, open);
  return open.sort((left, right) => right.savedAt - left.savedAt)[0] ?? null;
}

export function removeKeptDraft(draft: NoteDraft): void {
  setKeptDrafts(draft.noteId, keptDrafts(draft.noteId).filter((other) => !sameBody(other, draft)));
}

/** The user does not want this draft any more. A conflict is still settled in its own dialog. */
export function discardDraft(draft: NoteDraft): void {
  removeKeptDraft(draft);
  const main = readRawDraft(draft.noteId);
  if (main && !main.conflicted && sameBody(main, draft)) removeDraftNow(draft.noteId);
}

/** Conversion-only discard: propagate storage failures and remove in-memory ACKs. */
export function clearDraftForEncryptionConversion(noteId: string): void {
  const ids = inspectDraftIndexForEncryptionConversion();
  cancelPendingClear(noteId);
  acknowledgements.delete(noteId);
  localStorage.removeItem(keyOf(noteId));
  localStorage.removeItem(KEPT_KEY_PREFIX + noteId);
  const remaining = ids.filter((id) => id !== noteId);
  if (remaining.length) localStorage.setItem(DRAFT_INDEX_KEY, JSON.stringify(remaining));
  else localStorage.removeItem(DRAFT_INDEX_KEY);
  if (hasStoredDraft(noteId) || inspectDraftIndexForEncryptionConversion().includes(noteId)) throw new Error("DRAFT_CLEANUP_FAILED");
}

/** Validate before deleting any storage; unlike getIndex, corruption is an error. */
export function inspectDraftIndexForEncryptionConversion(): string[] {
  const raw = localStorage.getItem(DRAFT_INDEX_KEY);
  const ids: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) throw new Error("INVALID_DRAFT_INDEX");
  return ids;
}

/** Frees space by removing drafts the server has confirmed; one that may hold unsaved work is never given up for another. */
function pruneConfirmed(): void {
  for (const id of getIndex()) {
    const draft = readRawDraft(id);
    if (draft && !draft.conflicted && draft.confirmedVersion !== undefined) removeDraftNow(id);
  }
}

export function listDrafts(): NoteDraft[] {
  const drafts: NoteDraft[] = [];
  for (const id of getIndex()) {
    const draft = loadDraft(id);
    if (draft) drafts.push(draft);
  }
  return drafts;
}

export function clearAllDrafts(): void {
  for (const id of getIndex()) forceClearDraft(id);
  for (const key of Object.keys(localStorage)) if (key.startsWith(KEPT_KEY_PREFIX)) localStorage.removeItem(key);
  for (const timer of pendingClearTimers.values()) clearTimeout(timer);
  pendingClearTimers.clear();
  acknowledgements.clear();
  setIndex([]);
}
