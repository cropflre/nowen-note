/**
 * 个人日记档案。
 *
 * 只消费 /journals/list 的轻量 DTO，不拉完整正文。日期是事实主标题，
 * notes.title 仅在与 journal_date 不同时作为副标题显示。
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CalendarDays,
  ChevronDown,
  Loader2,
  Search,
  SlidersHorizontal,
} from "lucide-react";

import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

type JournalSort = "date_desc" | "date_asc" | "updated_desc" | "updated_asc";

interface JournalItem {
  id: string;
  title: string;
  subtitle: string;
  journalDate: string;
  preview: string;
  moods: string[];
  createdAt: string;
  updatedAt: string;
}

interface ArchiveGroup {
  year: string;
  months: Array<{ month: string; items: JournalItem[] }>;
}

const MOODS = [
  ["happy", "😊"],
  ["excited", "🥳"],
  ["peaceful", "😌"],
  ["thinking", "🤔"],
  ["tired", "😴"],
  ["sad", "😢"],
  ["angry", "😤"],
  ["sick", "🤒"],
  ["love", "🥰"],
  ["cool", "😎"],
  ["laugh", "🤣"],
  ["shock", "😱"],
] as const;

function groupItems(items: JournalItem[]): ArchiveGroup[] {
  const years = new Map<string, Map<string, JournalItem[]>>();
  for (const item of items) {
    const year = item.journalDate.slice(0, 4);
    const month = item.journalDate.slice(5, 7);
    const months = years.get(year) || new Map<string, JournalItem[]>();
    const list = months.get(month) || [];
    list.push(item);
    months.set(month, list);
    years.set(year, months);
  }
  return Array.from(years.entries()).map(([year, months]) => ({
    year,
    months: Array.from(months.entries()).map(([month, monthItems]) => ({ month, items: monthItems })),
  }));
}

export default function JournalArchive({
  selectedDate,
  onSelectDate,
  refreshToken = 0,
}: {
  selectedDate: string;
  onSelectDate: (dateKey: string) => void;
  refreshToken?: number;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const yearLabel = (value: string) => new Intl.DateTimeFormat(locale, { year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(Number(value), 0, 1)));
  const monthLabel = (value: string) => new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(2024, Number(value) - 1, 1)));
  const moodLabel = (value: string) => t(`diary.mood${value.charAt(0).toUpperCase()}${value.slice(1)}`, { defaultValue: value });
  const [items, setItems] = useState<JournalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [mood, setMood] = useState("");
  const [sort, setSort] = useState<JournalSort>("date_desc");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [availableYears, setAvailableYears] = useState<string[]>([]);

  const loadYears = useCallback(async () => {
    try {
      const archive = await api.journals.getArchive();
      setAvailableYears((archive.years || []).map((item) => item.year));
    } catch {
      setAvailableYears([]);
    }
  }, []);

  const load = useCallback(async (offset = 0, append = false) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    try {
      const result = await api.journals.list({
        year: year || undefined,
        month: month || undefined,
        from: from || undefined,
        to: to || undefined,
        mood: mood || undefined,
        q: q.trim() || undefined,
        sort,
        offset,
        limit: 50,
      });
      setItems((current) => append ? [...current, ...result.items] : result.items);
      setHasMore(result.hasMore);
      setNextOffset(result.nextOffset);
    } catch (caughtError: unknown) {
      const error = caughtError as Error & { code?: string };
      if (error?.code !== "FOLDER_UNLOCK_REQUIRED") console.error("[JournalArchive] load failed", error);
      if (!append) setItems([]);
      setHasMore(false);
      setNextOffset(null);
    } finally {
      if (append) setLoadingMore(false);
      else setLoading(false);
    }
  }, [from, month, mood, q, sort, to, year]);

  useEffect(() => { void loadYears(); }, [loadYears, refreshToken]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(0, false), q ? 220 : 0);
    return () => window.clearTimeout(timer);
  }, [load, q, refreshToken]);

  const groups = useMemo(() => groupItems(items), [items]);

  return (
    <div className="space-y-3" data-journal-archive="">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tx-tertiary" />
          <input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder={t("dailyRecords.archiveSearch")}
            className="h-9 w-full rounded-xl border border-app-border/80 bg-app-bg/85 pl-8.5 pr-3 text-xs text-tx-primary outline-none transition-all focus:border-accent-primary/60 focus:ring-4 focus:ring-accent-primary/12"
          />
        </div>
        <button
          type="button"
          onClick={() => setFiltersOpen((value) => !value)}
          className={cn(
            "rounded-xl border border-app-border/80 bg-app-bg/85 p-2.5 text-tx-tertiary shadow-sm transition-all hover:bg-app-hover hover:text-tx-primary active:scale-95",
            filtersOpen && "border-accent-primary/40 bg-accent-primary/12 text-accent-primary",
          )}
          title={t("dailyRecords.archiveFilter")} aria-label={t("dailyRecords.archiveFilter")}
        >
          <SlidersHorizontal size={13} />
        </button>
      </div>

      {filtersOpen && (
        <div className="grid grid-cols-2 gap-2 rounded-2xl border border-app-border/65 bg-app-hover/40 p-2.5 backdrop-blur-sm">
          <select value={year} onChange={(e) => { setYear(e.target.value); if (!e.target.value) setMonth(""); }} className="h-8 rounded-xl border border-app-border/80 bg-app-surface px-2.5 text-xs text-tx-secondary">
            <option value="">{t("dailyRecords.allYears")}</option>
            {availableYears.map((value) => <option key={value} value={value}>{yearLabel(value)}</option>)}
          </select>
          <select value={month} onChange={(e) => setMonth(e.target.value)} className="h-8 rounded-xl border border-app-border/80 bg-app-surface px-2.5 text-xs text-tx-secondary">
            <option value="">{t("dailyRecords.allMonths")}</option>
            {Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, "0")).map((value) => <option key={value} value={value}>{monthLabel(value)}</option>)}
          </select>
          <select value={mood} onChange={(e) => setMood(e.target.value)} className="h-8 rounded-xl border border-app-border/80 bg-app-surface px-2.5 text-xs text-tx-secondary">
            <option value="">{t("dailyRecords.allMoods")}</option>
            {MOODS.map(([value, emoji]) => <option key={value} value={value}>{emoji} {moodLabel(value)}</option>)}
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as JournalSort)} className="h-8 rounded-xl border border-app-border/80 bg-app-surface px-2.5 text-xs text-tx-secondary">
            <option value="date_desc">{t("dailyRecords.dateDesc")}</option>
            <option value="date_asc">{t("dailyRecords.dateAsc")}</option>
            <option value="updated_desc">{t("dailyRecords.updatedDesc")}</option>
            <option value="updated_asc">{t("dailyRecords.updatedAsc")}</option>
          </select>
          <label className="col-span-1 text-[10px] font-medium text-tx-tertiary">{t("diary.filterFrom")}
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 h-8 w-full rounded-xl border border-app-border/80 bg-app-surface px-2 text-xs text-tx-secondary" />
          </label>
          <label className="col-span-1 text-[10px] font-medium text-tx-tertiary">{t("diary.filterTo")}
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 h-8 w-full rounded-xl border border-app-border/80 bg-app-surface px-2 text-xs text-tx-secondary" />
          </label>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-6"><Loader2 size={16} className="animate-spin text-accent-primary" /></div>
      ) : groups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-app-border/80 bg-app-bg/50 px-3 py-6 text-center text-xs text-tx-tertiary">{t("dailyRecords.archiveEmpty")}</div>
      ) : (
        <div className="max-h-[420px] space-y-3 overflow-y-auto pr-1">
          {groups.map((group) => (
            <div key={group.year}>
              <div className="mb-1.5 flex items-center gap-1 text-[11px] font-bold text-tx-tertiary">
                <ChevronDown size={11} /> {yearLabel(group.year)}
              </div>
              <div className="space-y-2">
                {group.months.map((monthGroup) => (
                  <div key={monthGroup.month}>
                    <div className="mb-1 px-1 text-[10px] font-semibold text-tx-tertiary">{monthLabel(monthGroup.month)}</div>
                    <div className="space-y-1.5">
                      {monthGroup.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => onSelectDate(item.journalDate)}
                          className={cn(
                            "w-full rounded-2xl border px-3 py-2.5 text-left transition-all duration-150",
                            selectedDate === item.journalDate
                              ? "border-accent-primary/35 bg-gradient-to-r from-indigo-500/12 to-violet-500/8 shadow-sm"
                              : "border-transparent bg-app-hover/45 hover:-translate-y-[1px] hover:border-app-border/80 hover:bg-app-hover/80",
                          )}
                        >
                          <div className="flex items-center gap-2">
                            <CalendarDays size={12} className="shrink-0 text-accent-primary" />
                            <span className="font-mono text-xs font-semibold tabular-nums text-tx-primary">{item.journalDate}</span>
                            {item.moods.length > 0 && (
                              <span className="ml-auto text-xs" title={item.moods.map(moodLabel).join(", ")}>
                                {item.moods.slice(0, 3).map((value) => MOODS.find(([key]) => key === value)?.[1] || "💬").join("")}
                              </span>
                            )}
                          </div>
                          {(item.subtitle || item.preview) && (
                            <div className="mt-1 truncate pl-5 text-[11px] text-tx-secondary">{item.subtitle || item.preview}</div>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {hasMore && nextOffset !== null && (
            <button
              type="button"
              onClick={() => void load(nextOffset, true)}
              disabled={loadingMore}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface/85 px-3 py-2.5 text-xs font-semibold text-tx-secondary shadow-sm transition-all hover:border-accent-primary/40 hover:text-accent-primary disabled:opacity-60"
            >
              {loadingMore && <Loader2 size={12} className="animate-spin" />}
              {t(loadingMore ? "diary.loadingMore" : "diary.loadMore")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
