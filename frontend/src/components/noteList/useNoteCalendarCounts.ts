import { useEffect, useState, useMemo } from "react";
import { api } from "@/lib/api";
import { noteLocalDayKey } from "@/lib/noteListTime";
import type { NoteListItem } from "@/types";
import type { ListState } from "./types";
import type { SortPreference } from "./preferences";

interface NoteCalendarCountsOptions {
  showCalendar: boolean;
  state: ListState;
  effectiveSortPref: SortPreference;
  selectedKnowledgeTreeParentId: string | null | undefined;
  currentFolderOnly: boolean;
  unlockedFolderIds: Set<string>;
  folderPasswordSessionRevision: number;
}

export function useNoteCalendarCounts({
  showCalendar,
  state,
  effectiveSortPref,
  selectedKnowledgeTreeParentId,
  currentFolderOnly,
  unlockedFolderIds,
  folderPasswordSessionRevision,
}: NoteCalendarCountsOptions) {
  // ─── 日历徽章数据源 ──────────────────────────────────────────────
  // 单独维护一份**不带 dateFilter** 的笔记列表用于日历每日数量徽章。
  // 不复用 state.notes 的原因：当用户已经选了某一天，state.notes 只剩当天，
  // 日历就只会在那一天显示数字，其他日期看起来全是 0 —— 体验崩坏。
  //
  // 拉取策略：
  //   - 仅在日历面板**首次打开**或视图维度（viewMode/notebook/tag/sortPref/
  //     refreshToken）变化时拉取；
  //   - dateFilter 切换不触发，避免与 fetchNotes 同步重复请求；
  //   - search 视图不显示日历，无需拉取。
  const [calendarNotes, setCalendarNotes] = useState<NoteListItem[]>([]);
  useEffect(() => {
    if (!showCalendar) return;
    if (state.viewMode === "search") return;
    let cancelled = false;
    const sortParams: Record<string, string> = { sortBy: effectiveSortPref.by, sortOrder: effectiveSortPref.dir, projection: "metadata" };
    const fetcher = async (): Promise<NoteListItem[]> => {
      if (state.viewMode === "notebook" && state.selectedNotebookId) {
        return api.getNotes({
          ...(selectedKnowledgeTreeParentId !== undefined
            ? { treeParentId: selectedKnowledgeTreeParentId || "root" }
            : { notebookId: state.selectedNotebookId }),
          ...(currentFolderOnly ? { includeDescendants: "0" } : {}),
          ...sortParams,
        });
      }
      if (state.viewMode === "favorites") {
        return api.getNotes({ isFavorite: "1", ...sortParams });
      }
      // TAG-FILTER-MULTI-01: 多标签联合筛选
      if (state.viewMode === "tag" && state.selectedTagIds.length > 0) {
        if (state.selectedTagIds.length === 1) {
          return api.getNotesWithTag(state.selectedTagIds[0], sortParams);
        }
        return api.getNotesWithTags(state.selectedTagIds, sortParams);
      }
      // 默认 / "所有笔记"
      return api.getNotes(sortParams);
    };
    fetcher()
      .then((notes) => { if (!cancelled) setCalendarNotes(notes); })
      .catch((err) => { console.error("[calendar] fetch failed:", err); });
    return () => { cancelled = true; };
  }, [
    showCalendar,
    state.viewMode,
    state.selectedNotebookId,
    selectedKnowledgeTreeParentId,
    state.selectedTagIds,
    effectiveSortPref.by,
    effectiveSortPref.dir,
    state.notesRefreshToken,
    currentFolderOnly,
    unlockedFolderIds,
    folderPasswordSessionRevision,
  ]);

  // 按本地日期聚合每日笔记数：YYYY-MM-DD → count。
  // 使用与列表本地日期筛选一致的 updatedAt 日期。
  const dateCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const n of calendarNotes) {
      // SQLite 的无时区时间是 UTC，ISO 也可能带 Z/偏移量；
      // 日期日历必须按用户设备的本地日历日聚合，不能直接截 UTC 日期。
      const key = noteLocalDayKey(n.updatedAt);
      if (!key) continue;
      map[key] = (map[key] || 0) + 1;
    }
    return map;
  }, [calendarNotes]);

  return dateCounts;
}
