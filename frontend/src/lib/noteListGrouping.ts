import { parseServerTime } from "@/lib/dateTime";
import type { NoteListItem } from "@/types";

export const RECENT_NOTES_LIMIT = 100;
export const PINNED_COLLAPSE_THRESHOLD = 3;
export const PINNED_FIRST_STORAGE_KEY = "nowen-notelist-pinned-first";

export type RecentTimeBucketId = "today" | "yesterday" | "last7Days" | "last30Days" | "earlier";

export interface RecentTimeGroup<T> {
  bucket: RecentTimeBucketId;
  items: T[];
}

export const RECENT_BUCKET_ORDER: readonly RecentTimeBucketId[] = [
  "today",
  "yesterday",
  "last7Days",
  "last30Days",
  "earlier",
];

export function loadPinnedFirstPref(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(PINNED_FIRST_STORAGE_KEY);
    return raw === "0" ? false : true;
  } catch {
    return true;
  }
}

export function savePinnedFirstPref(value: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PINNED_FIRST_STORAGE_KEY, value ? "1" : "0");
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

function startOfLocalDayMs(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Pure chronological sort by last updated timestamp descending, ignoring `isPinned`
 * so pinned notes never hijack the "Recently Edited" timeline.
 */
export function sortNotesByRecentUpdatedAt<T extends Pick<NoteListItem, "id" | "updatedAt">>(
  notes: readonly T[],
): T[] {
  return [...notes].sort((a, b) => {
    const ta = parseServerTime(a.updatedAt)?.getTime() ?? 0;
    const tb = parseServerTime(b.updatedAt)?.getTime() ?? 0;
    if (tb !== ta) return tb - ta;
    const rawA = a.updatedAt || "";
    const rawB = b.updatedAt || "";
    if (rawB !== rawA) return rawB.localeCompare(rawA);
    return a.id.localeCompare(b.id);
  });
}

export function classifyRecentTimeBucket(updatedAt: string | null | undefined, now: Date = new Date()): RecentTimeBucketId {
  const parsed = parseServerTime(updatedAt);
  if (!parsed) return "earlier";
  const todayStart = startOfLocalDayMs(now);
  const targetStart = startOfLocalDayMs(parsed);
  const diffDays = Math.round((todayStart - targetStart) / 86_400_000);
  if (diffDays <= 0) return "today";
  if (diffDays === 1) return "yesterday";
  if (diffDays <= 7) return "last7Days";
  if (diffDays <= 30) return "last30Days";
  return "earlier";
}

export function groupNotesByRecentTime<T extends Pick<NoteListItem, "id" | "updatedAt">>(
  notes: readonly T[],
  now: Date = new Date(),
): RecentTimeGroup<T>[] {
  const buckets = new Map<RecentTimeBucketId, T[]>();
  for (const note of notes) {
    const bucket = classifyRecentTimeBucket(note.updatedAt, now);
    const list = buckets.get(bucket);
    if (list) list.push(note);
    else buckets.set(bucket, [note]);
  }
  return RECENT_BUCKET_ORDER
    .map((bucket) => ({ bucket, items: buckets.get(bucket) || [] }))
    .filter((group) => group.items.length > 0);
}

/**
 * Partition pinned notes when pinned-first is active and the pinned count exceeds `threshold`,
 * allowing the UI to render a collapsible pinned banner without burying freshly edited notes.
 */
export function partitionCollapsiblePinnedNotes<T extends Pick<NoteListItem, "isPinned">>(
  notes: readonly T[],
  options: { enabled: boolean; threshold?: number },
): { pinned: T[]; rest: T[]; shouldCollapseGroup: boolean } {
  if (!options.enabled) {
    return { pinned: [], rest: [...notes], shouldCollapseGroup: false };
  }
  const threshold = options.threshold ?? PINNED_COLLAPSE_THRESHOLD;
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const note of notes) {
    if (note.isPinned) pinned.push(note);
    else rest.push(note);
  }
  return {
    pinned,
    rest,
    shouldCollapseGroup: pinned.length > threshold,
  };
}
