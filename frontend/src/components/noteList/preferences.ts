/* ===== 排序模式 ===== */
export type SortBy = "manual" | "updatedAt" | "createdAt" | "title";
export type SortDir = "asc" | "desc";
export type SortPreference = { by: SortBy; dir: SortDir };
const SORT_STORAGE_KEY = "nowen.noteList.sort";

export function loadSortPref(): SortPreference {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return { by: "manual", dir: "desc" };
    const parsed = JSON.parse(raw);
    const by: SortBy =
      parsed.by === "updatedAt" || parsed.by === "createdAt" || parsed.by === "title" || parsed.by === "manual"
        ? parsed.by
        : "manual";
    const dir: SortDir = parsed.dir === "asc" ? "asc" : "desc";
    return { by, dir };
  } catch {
    return { by: "manual", dir: "desc" };
  }
}

export function saveSortPref(pref: SortPreference) {
  try { localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(pref)); } catch {}
}

export function isCoarsePointer(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;
}

export function isMobileTouchViewport(): boolean {
  if (isCoarsePointer()) return true;
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 767px)").matches;
}

const TIME_VISIBILITY_STORAGE_KEY = "nowen.noteList.showTime";

function loadShowTimePref(): boolean {
  try {
    const raw = localStorage.getItem(TIME_VISIBILITY_STORAGE_KEY);
    if (raw === null) return true;
    return raw === "true";
  } catch {
    return true;
  }
}

function saveShowTimePref(value: boolean) {
  try { localStorage.setItem(TIME_VISIBILITY_STORAGE_KEY, String(value)); } catch {}
}
