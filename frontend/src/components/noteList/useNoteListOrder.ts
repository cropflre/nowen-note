import { useEffect, useMemo } from "react";
import { groupNotesByRecentTime, partitionCollapsiblePinnedNotes, type RecentTimeBucketId } from "@/lib/noteListGrouping";
import type { NoteListItem } from "@/types";
import { sortNotesPinnedFirst } from "@/lib/notePinnedOrder";
import type { TFunction } from "i18next";
import type { ListState, Setter } from "./types";
import type { SortPreference } from "./preferences";

interface NoteListOrderOptions {
  state: ListState;
  effectiveSortPref: SortPreference;
  pinnedFirst: boolean;
  touchReorderMode: boolean;
  dateFilter: string | null;
  t: TFunction;
  setPinnedSectionExpanded: Setter<boolean>;
}

export function useNoteListOrder({
  state,
  effectiveSortPref,
  pinnedFirst,
  touchReorderMode,
  dateFilter,
  t,
  setPinnedSectionExpanded,
}: NoteListOrderOptions) {
  // ─── 本地排序：确保 updateNoteInList 后列表立即按选定顺序排列 ───────
  // 后端返回的列表已排序，但保存后 EditorPane 只做了 updateNoteInList（原地更新
  // 字段）不重新拉列表，导致被编辑笔记的 updatedAt 更新了却没挪位置——看起来排序没生效。
  // 这里用 useMemo 派生一份 sortedNotes，每次 state.notes 变化都重算顺序。
  const sortedNotes = useMemo(() => {
    // 搜索视图保留 FTS 相关性，只按置顶状态做稳定分组。
    if (state.viewMode === "search") {
      return sortNotesPinnedFirst(state.notes);
    }
    const baseComparator = (a: NoteListItem, b: NoteListItem) => {
      if (effectiveSortPref.by === "manual") {
        return (a.sortOrder || 0) - (b.sortOrder || 0);
      }
      const dir = effectiveSortPref.dir === "asc" ? 1 : -1;
      if (effectiveSortPref.by === "title") {
        const cmp = (a.title || "").localeCompare(b.title || "", undefined, { sensitivity: "base" });
        return cmp * dir || a.id.localeCompare(b.id);
      }
      const field = effectiveSortPref.by as "updatedAt" | "createdAt";
      const ta = a[field] || "";
      const tb = b[field] || "";
      const cmp = ta < tb ? -1 : ta > tb ? 1 : 0;
      return cmp * dir || a.id.localeCompare(b.id);
    };
    if (!pinnedFirst) {
      return [...state.notes].sort(baseComparator);
    }
    return sortNotesPinnedFirst(state.notes, baseComparator);
  }, [state.notes, effectiveSortPref.by, effectiveSortPref.dir, state.viewMode, pinnedFirst]);

  const pinnedPartition = useMemo(
    () => partitionCollapsiblePinnedNotes(sortedNotes, {
      enabled: pinnedFirst && state.viewMode !== "search" && !touchReorderMode,
    }),
    [pinnedFirst, sortedNotes, state.viewMode, touchReorderMode],
  );
  const mainListNotes = pinnedPartition.shouldCollapseGroup ? pinnedPartition.rest : sortedNotes;
  const showAllNotesTimeGroups =
    state.viewMode === "all"
    && effectiveSortPref.by === "updatedAt"
    && effectiveSortPref.dir === "desc"
    && !dateFilter
    && !touchReorderMode;
  const timeBucketLabels = useMemo<Record<RecentTimeBucketId, string>>(() => ({
    today: t("noteList.recentGroupToday", { defaultValue: "今天" }),
    yesterday: t("noteList.recentGroupYesterday", { defaultValue: "昨天" }),
    last7Days: t("noteList.recentGroupLast7Days", { defaultValue: "近 7 天" }),
    last30Days: t("noteList.recentGroupLast30Days", { defaultValue: "近 30 天" }),
    earlier: t("noteList.recentGroupEarlier", { defaultValue: "更早" }),
  }), [t]);
  const groupedMainListNotes = useMemo(
    () => (showAllNotesTimeGroups && mainListNotes.length <= 100 ? groupNotesByRecentTime(mainListNotes) : []),
    [mainListNotes, showAllNotesTimeGroups],
  );

  useEffect(() => {
    setPinnedSectionExpanded(false);
  }, [state.viewMode, state.selectedNotebookId, setPinnedSectionExpanded]);

  return {
    sortedNotes,
    pinnedPartition,
    mainListNotes,
    showAllNotesTimeGroups,
    timeBucketLabels,
    groupedMainListNotes,
  };
}
