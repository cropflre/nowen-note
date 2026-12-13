import { useSyncExternalStore } from "react";

export interface NoteHistoryEntry {
  noteId: string;
  title?: string;
  blockId?: string | null;
  scrollTop?: number;
}

export interface NoteHistorySnapshot {
  entries: readonly NoteHistoryEntry[];
  index: number;
  canGoBack: boolean;
  canGoForward: boolean;
  backEntry: NoteHistoryEntry | null;
  forwardEntry: NoteHistoryEntry | null;
}

const MAX_HISTORY_ENTRIES = 50;

let entries: NoteHistoryEntry[] = [];
let index = -1;
let pendingHistoryNavigation: { noteId: string; targetIndex: number } | null = null;
const listeners = new Set<() => void>();

let cachedSnapshot: NoteHistorySnapshot = buildSnapshot();

function buildSnapshot(): NoteHistorySnapshot {
  return {
    entries: [...entries],
    index,
    canGoBack: index > 0,
    canGoForward: index >= 0 && index < entries.length - 1,
    backEntry: index > 0 ? entries[index - 1] : null,
    forwardEntry: index >= 0 && index < entries.length - 1 ? entries[index + 1] : null,
  };
}

function emit(): void {
  cachedSnapshot = buildSnapshot();
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors so history state remains consistent.
    }
  }
}

/**
 * Record a visited note in the in-app navigation stack.
 * If this visit was initiated by `stepNoteHistory`, keep the cursor intact and
 * simply refresh metadata (such as title) without truncating forward history.
 */
export function recordNoteVisit(visit: {
  noteId: string;
  title?: string;
  blockId?: string | null;
}): void {
  const noteId = visit.noteId?.trim();
  if (!noteId) return;

  if (pendingHistoryNavigation) {
    const pending = pendingHistoryNavigation;
    pendingHistoryNavigation = null;
    if (pending.noteId === noteId && entries[pending.targetIndex]?.noteId === noteId) {
      index = pending.targetIndex;
      if (visit.title !== undefined) {
        entries[index] = { ...entries[index], title: visit.title };
      }
      emit();
      return;
    }
  }

  const current = index >= 0 ? entries[index] : null;
  if (current && current.noteId === noteId) {
    const nextTitle = visit.title !== undefined ? visit.title : current.title;
    const nextBlockId = visit.blockId !== undefined ? visit.blockId : current.blockId;
    if (nextTitle !== current.title || nextBlockId !== current.blockId) {
      entries[index] = { ...current, title: nextTitle, blockId: nextBlockId };
      emit();
    }
    return;
  }

  const truncated = index >= 0 ? entries.slice(0, index + 1) : [];
  truncated.push({
    noteId,
    title: visit.title,
    blockId: visit.blockId ?? null,
  });

  if (truncated.length > MAX_HISTORY_ENTRIES) {
    truncated.splice(0, truncated.length - MAX_HISTORY_ENTRIES);
  }

  entries = truncated;
  index = entries.length - 1;
  emit();
}

/** Update the title of any history entries matching `noteId` (e.g. after rename). */
export function updateNoteHistoryTitle(noteId: string, title: string): void {
  if (!noteId) return;
  let changed = false;
  entries = entries.map((entry) => {
    if (entry.noteId !== noteId || entry.title === title) return entry;
    changed = true;
    return { ...entry, title };
  });
  if (changed) emit();
}

/** Persist the scroll offset on the active history entry before jumping away. */
export function updateCurrentNoteHistoryScroll(noteId: string, scrollTop: number): void {
  if (!noteId || index < 0 || !Number.isFinite(scrollTop)) return;
  const current = entries[index];
  if (!current || current.noteId !== noteId) return;
  const clamped = Math.max(0, Math.round(scrollTop));
  if (current.scrollTop === clamped) return;
  entries[index] = { ...current, scrollTop: clamped };
}

/** Step backward or forward in the note navigation stack. */
export function stepNoteHistory(direction: "back" | "forward"): NoteHistoryEntry | null {
  const nextIndex = direction === "back" ? index - 1 : index + 1;
  if (nextIndex < 0 || nextIndex >= entries.length) return null;
  const target = entries[nextIndex];
  if (!target) return null;
  index = nextIndex;
  pendingHistoryNavigation = { noteId: target.noteId, targetIndex: nextIndex };
  emit();
  return target;
}

/** Cancel a pending history navigation if loading the target note failed. */
export function revertPendingNoteHistory(previousIndex?: number): void {
  pendingHistoryNavigation = null;
  if (typeof previousIndex === "number" && previousIndex >= 0 && previousIndex < entries.length) {
    index = previousIndex;
    emit();
  }
}

/** Remove a deleted or trashed note from history and collapse adjacent duplicates. */
export function pruneNoteFromHistory(noteId: string): void {
  if (!noteId || entries.length === 0) return;
  const nextEntries: NoteHistoryEntry[] = [];
  let nextIndex = -1;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.noteId === noteId) continue;
    const prev = nextEntries[nextEntries.length - 1];
    if (prev && prev.noteId === entry.noteId) {
      if (i <= index) nextIndex = nextEntries.length - 1;
      continue;
    }
    nextEntries.push(entry);
    if (i <= index) nextIndex = nextEntries.length - 1;
  }

  if (nextEntries.length === 0) {
    entries = [];
    index = -1;
    pendingHistoryNavigation = null;
    emit();
    return;
  }

  if (nextIndex < 0) nextIndex = 0;
  entries = nextEntries;
  index = Math.min(nextIndex, nextEntries.length - 1);
  if (pendingHistoryNavigation?.noteId === noteId) {
    pendingHistoryNavigation = null;
  }
  emit();
}

export function getNoteHistorySnapshot(): NoteHistorySnapshot {
  return cachedSnapshot;
}

export function subscribeNoteHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useNoteNavigationHistory(): NoteHistorySnapshot {
  return useSyncExternalStore(subscribeNoteHistory, getNoteHistorySnapshot, getNoteHistorySnapshot);
}

export function resetNoteHistory(): void {
  entries = [];
  index = -1;
  pendingHistoryNavigation = null;
  emit();
}

/** Find the active editor scroll container so navigation can capture & restore scroll position. */
export function findActiveEditorScrollContainer(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const candidates = [
    document.querySelector<HTMLElement>("[data-editor-main-scroll]"),
    document.querySelector<HTMLElement>(".cm-scroller"),
    document.querySelector<HTMLElement>(".ProseMirror")?.parentElement ?? null,
  ];
  for (const el of candidates) {
    if (el && el.scrollHeight > el.clientHeight) return el;
  }
  return candidates.find((el): el is HTMLElement => !!el) ?? null;
}
