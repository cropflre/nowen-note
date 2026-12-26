import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, Clock3, Loader2, Plus, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import {
  SCHEDULE_TYPES,
  type MonthlyNthWeekdayRule,
  type MonthlyWeekOccurrence,
  type ScheduleApplyMode,
  type SchedulePlanInput,
  type SchedulePlanRule,
  type SchedulePlanType,
  type TaskSchedulePlan,
} from "@/lib/taskSchedulePlansApi";
import {
  DEFAULT_PRIORITY_BY_TYPE,
  SCHEDULE_PLAN_COLORS,
  timeToMinutes,
} from "./taskSchedulePlans";
import { formatLocalDateKey } from "./taskTimePlanning";

interface EditableSlot {
  localKey: string;
  id?: string;
  startTime: string;
  endTime: string;
  title: string;
  note: string;
  priority: 1 | 2 | 3;
}

interface TaskSchedulePlanEditorProps {
  open: boolean;
  initialPlan?: TaskSchedulePlan | null;
  saving?: boolean;
  onClose: () => void;
  onSubmit: (input: SchedulePlanInput) => Promise<void>;
}

const WEEK_OCCURRENCES: MonthlyWeekOccurrence[] = [1, 2, 3, 4, -1];
const MONTHS = Array.from({ length: 12 }, (_, idx) => idx + 1);
const MONTH_DAYS = Array.from({ length: 31 }, (_, idx) => idx + 1);

function makeKey(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function addMinutesToTimeText(time: string, deltaMinutes: number): string {
  const total = Math.min(23 * 60 + 55, Math.max(0, timeToMinutes(time) + deltaMinutes));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function defaultSlots(): EditableSlot[] {
  return [
    {
      localKey: makeKey(),
      startTime: "09:00",
      endTime: "10:00",
      title: "",
      note: "",
      priority: 2,
    },
  ];
}

export function TaskSchedulePlanEditor({
  open,
  initialPlan,
  saving = false,
  onClose,
  onSubmit,
}: TaskSchedulePlanEditorProps) {
  const { t } = useTranslation();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [color, setColor] = useState<string>(SCHEDULE_PLAN_COLORS[0]);
  const [enabled, setEnabled] = useState(true);
  const [scheduleType, setScheduleType] = useState<SchedulePlanType>("weekdays");
  const [applyMode, setApplyMode] = useState<ScheduleApplyMode>("replace");
  const [priority, setPriority] = useState<number>(DEFAULT_PRIORITY_BY_TYPE.weekdays);
  const [priorityTouched, setPriorityTouched] = useState(false);

  // Rule state
  const [months, setMonths] = useState<number[]>([]);
  const [weekOccurrences, setWeekOccurrences] = useState<MonthlyWeekOccurrence[]>([]);
  const [weekdays, setWeekdays] = useState<number[]>([1, 3, 5]);
  const [weekInterval, setWeekInterval] = useState<number>(1);
  const [anchorDate, setAnchorDate] = useState<string>("");
  const [monthDays, setMonthDays] = useState<number[]>([1]);
  const [includeLastDay, setIncludeLastDay] = useState<boolean>(false);
  const [nthWeekdays, setNthWeekdays] = useState<MonthlyNthWeekdayRule[]>([]);
  const [newNth, setNewNth] = useState<MonthlyWeekOccurrence>(1);
  const [newNthWeekday, setNewNthWeekday] = useState<number>(6);
  const [customDates, setCustomDates] = useState<string[]>([]);
  const [dateDraft, setDateDraft] = useState<string>(() => formatLocalDateKey());

  // Slots
  const [slots, setSlots] = useState<EditableSlot[]>(defaultSlots);
  const [error, setError] = useState<string>("");

  const weekdayLabels = useMemo(
    () => [
      t("tasks.schedulePlans.weekdaysShort.0"),
      t("tasks.schedulePlans.weekdaysShort.1"),
      t("tasks.schedulePlans.weekdaysShort.2"),
      t("tasks.schedulePlans.weekdaysShort.3"),
      t("tasks.schedulePlans.weekdaysShort.4"),
      t("tasks.schedulePlans.weekdaysShort.5"),
      t("tasks.schedulePlans.weekdaysShort.6"),
    ],
    [t],
  );

  useEffect(() => {
    if (!open) return;
    setError("");
    if (initialPlan) {
      setName(initialPlan.name);
      setDescription(initialPlan.description || "");
      setColor(initialPlan.color || SCHEDULE_PLAN_COLORS[0]);
      setEnabled(initialPlan.enabled);
      setScheduleType(initialPlan.scheduleType);
      setApplyMode(initialPlan.applyMode);
      setPriority(initialPlan.priority);
      setPriorityTouched(true);

      const rule = initialPlan.rule || {};
      setMonths(rule.months ?? []);
      setWeekOccurrences(rule.weekOccurrences ?? []);
      setWeekdays(rule.weekdays && rule.weekdays.length > 0 ? rule.weekdays : [1, 3, 5]);
      setWeekInterval(rule.weekInterval ?? 1);
      setAnchorDate(rule.anchorDate ?? "");
      setMonthDays(rule.monthDays ?? []);
      setIncludeLastDay(Boolean(rule.includeLastDay));
      setNthWeekdays(rule.nthWeekdays ?? []);
      setCustomDates(rule.dates ?? []);
      setSlots(
        initialPlan.slots.length > 0
          ? initialPlan.slots.map((slot) => ({
              localKey: makeKey(),
              id: slot.id,
              startTime: slot.startTime,
              endTime: slot.endTime || "",
              title: slot.title,
              note: slot.note || "",
              priority: slot.priority,
            }))
          : defaultSlots(),
      );
    } else {
      setName("");
      setDescription("");
      setColor(SCHEDULE_PLAN_COLORS[0]);
      setEnabled(true);
      setScheduleType("weekdays");
      setApplyMode("replace");
      setPriority(DEFAULT_PRIORITY_BY_TYPE.weekdays);
      setPriorityTouched(false);
      setMonths([]);
      setWeekOccurrences([]);
      setWeekdays([1, 3, 5]);
      setWeekInterval(1);
      setAnchorDate("");
      setMonthDays([1]);
      setIncludeLastDay(false);
      setNthWeekdays([]);
      setCustomDates([formatLocalDateKey()]);
      setDateDraft(formatLocalDateKey());
      setSlots(defaultSlots());
    }
  }, [initialPlan, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open, saving]);

  if (!open) return null;

  const handleScheduleTypeChange = (nextType: SchedulePlanType) => {
    setScheduleType(nextType);
    if (!priorityTouched) {
      setPriority(DEFAULT_PRIORITY_BY_TYPE[nextType]);
    }
    setError("");
  };

  const toggleNumberInList = <T extends number>(list: T[], value: T): T[] => {
    if (list.includes(value)) return list.filter((item) => item !== value);
    return [...list, value].sort((a, b) => a - b);
  };

  const addCustomDate = () => {
    if (!dateDraft) return;
    setCustomDates((prev) => (prev.includes(dateDraft) ? prev : [...prev, dateDraft].sort()));
    setError("");
  };

  const addNthWeekdayRule = () => {
    setNthWeekdays((prev) => {
      if (prev.some((item) => item.nth === newNth && item.weekday === newNthWeekday)) {
        return prev;
      }
      return [...prev, { nth: newNth, weekday: newNthWeekday }];
    });
    setError("");
  };

  const addSlotRow = () => {
    const last = slots[slots.length - 1];
    const nextStart = last
      ? last.endTime || addMinutesToTimeText(last.startTime, 60)
      : "09:00";
    const nextEnd = addMinutesToTimeText(nextStart, 60);
    setSlots((prev) => [
      ...prev,
      {
        localKey: makeKey(),
        startTime: nextStart,
        endTime: timeToMinutes(nextEnd) > timeToMinutes(nextStart) ? nextEnd : "",
        title: "",
        note: "",
        priority: 2,
      },
    ]);
  };

  const updateSlot = (localKey: string, patch: Partial<EditableSlot>) => {
    setSlots((prev) =>
      prev.map((slot) => (slot.localKey === localKey ? { ...slot, ...patch } : slot)),
    );
  };

  const removeSlot = (localKey: string) => {
    setSlots((prev) => (prev.length <= 1 ? prev : prev.filter((slot) => slot.localKey !== localKey)));
  };

  const buildRulePayload = (): SchedulePlanRule => {
    switch (scheduleType) {
      case "daily":
      case "weekdays":
      case "weekends":
        return {};
      case "monthly_weekends":
      case "monthly_weekdays":
        return {
          ...(months.length > 0 ? { months } : {}),
          ...(weekOccurrences.length > 0 ? { weekOccurrences } : {}),
        };
      case "custom_weekly":
        return {
          weekdays,
          weekInterval: Math.max(1, weekInterval),
          ...(anchorDate ? { anchorDate } : {}),
        };
      case "custom_monthly":
        return {
          ...(months.length > 0 ? { months } : {}),
          ...(monthDays.length > 0 ? { monthDays } : {}),
          ...(includeLastDay ? { includeLastDay: true } : {}),
          ...(nthWeekdays.length > 0 ? { nthWeekdays } : {}),
        };
      case "custom_dates":
        return {
          dates: customDates,
        };
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("tasks.schedulePlans.fields.namePlaceholder"));
      return;
    }

    if (scheduleType === "custom_weekly" && weekdays.length === 0) {
      setError(t("tasks.schedulePlans.fields.weekdays"));
      return;
    }
    if (
      scheduleType === "custom_monthly" &&
      monthDays.length === 0 &&
      !includeLastDay &&
      nthWeekdays.length === 0
    ) {
      setError(t("tasks.schedulePlans.fields.monthDays"));
      return;
    }
    if (scheduleType === "custom_dates" && customDates.length === 0) {
      setError(t("tasks.schedulePlans.fields.noDatesSelected"));
      return;
    }

    const cleanedSlots: SchedulePlanInput["slots"] = [];
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i];
      if (!slot.title.trim()) {
        setError(`${t("tasks.schedulePlans.fields.slots")} #${i + 1}: ${t("tasks.schedulePlans.fields.slotTitle")}`);
        return;
      }
      if (slot.endTime && timeToMinutes(slot.endTime) <= timeToMinutes(slot.startTime)) {
        setError(`${t("tasks.schedulePlans.fields.slots")} #${i + 1}: ${t("tasks.schedulePlans.fields.endTime")} > ${t("tasks.schedulePlans.fields.startTime")}`);
        return;
      }
      cleanedSlots.push({
        ...(slot.id ? { id: slot.id } : {}),
        startTime: slot.startTime,
        endTime: slot.endTime || null,
        title: slot.title.trim(),
        note: slot.note.trim(),
        priority: slot.priority,
      });
    }

    setError("");
    try {
      await onSubmit({
        name: trimmedName,
        description: description.trim(),
        color,
        enabled,
        scheduleType,
        rule: buildRulePayload(),
        applyMode,
        priority,
        slots: cleanedSlots,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("tasks.schedulePlans.saveFailed"));
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50 p-3 sm:p-5 backdrop-blur-[3px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-plan-editor-title"
        className="flex max-h-[min(88vh,820px)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-app-border/90 bg-app-surface shadow-2xl"
      >
        {/* Fixed Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-app-border px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-white shadow-sm"
              style={{ backgroundColor: color }}
            >
              <CalendarDays size={18} />
            </span>
            <div className="min-w-0">
              <h2 id="schedule-plan-editor-title" className="truncate text-base font-semibold text-tx-primary">
                {initialPlan ? t("tasks.schedulePlans.editPlan") : t("tasks.schedulePlans.createPlan")}
              </h2>
              <p className="truncate text-xs text-tx-tertiary">
                {t("tasks.schedulePlans.subtitle")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label={t("tasks.schedulePlans.fields.cancel")}
            className="rounded-xl p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
          >
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <form id="schedule-plan-editor-form" onSubmit={handleSubmit} className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {error && (
            <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}

          {/* Basic info */}
          <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-tx-secondary">{t("tasks.schedulePlans.fields.name")}</span>
              <input
                type="text"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("tasks.schedulePlans.fields.namePlaceholder")}
                className="w-full rounded-xl border border-app-border bg-app-bg px-3 py-2 text-sm text-tx-primary outline-none transition-all focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15"
              />
            </label>
            <div className="space-y-1">
              <span className="block text-xs font-medium text-tx-secondary">{t("tasks.schedulePlans.fields.color")}</span>
              <div className="flex h-[38px] items-center gap-1.5 rounded-xl border border-app-border bg-app-bg px-2.5">
                {SCHEDULE_PLAN_COLORS.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setColor(swatch)}
                    aria-label={swatch}
                    className={cn(
                      "h-5 w-5 rounded-full transition-transform active:scale-90",
                      color === swatch ? "scale-110 ring-2 ring-offset-2 ring-offset-app-bg ring-tx-primary" : "opacity-80 hover:opacity-100",
                    )}
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </div>
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-tx-secondary">{t("tasks.schedulePlans.fields.description")}</span>
            <input
              type="text"
              maxLength={500}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("tasks.schedulePlans.fields.descriptionPlaceholder")}
              className="w-full rounded-xl border border-app-border bg-app-bg px-3 py-2 text-sm text-tx-primary outline-none transition-all focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15"
            />
          </label>

          {/* Schedule Pattern Selector (all 8 types) */}
          <div className="space-y-2">
            <span className="block text-xs font-semibold uppercase tracking-wider text-tx-tertiary">
              {t("tasks.schedulePlans.fields.scheduleType")}
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SCHEDULE_TYPES.map((type) => {
                const active = scheduleType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => handleScheduleTypeChange(type)}
                    className={cn(
                      "flex flex-col items-start rounded-xl border px-3 py-2.5 text-left transition-all active:scale-[0.98]",
                      active
                        ? "border-accent-primary bg-accent-primary/10 text-accent-primary shadow-xs"
                        : "border-app-border bg-app-bg text-tx-primary hover:border-accent-primary/40 hover:bg-app-hover/60",
                    )}
                  >
                    <span className="text-xs font-semibold">{t(`tasks.schedulePlans.types.${type}`)}</span>
                    <span className="mt-0.5 text-[10px] leading-snug text-tx-tertiary">
                      {t(`tasks.schedulePlans.typeHints.${type}`)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Pattern-specific rule panel */}
          {(scheduleType === "monthly_weekends" ||
            scheduleType === "monthly_weekdays" ||
            scheduleType === "custom_weekly" ||
            scheduleType === "custom_monthly" ||
            scheduleType === "custom_dates") && (
            <div className="space-y-3 rounded-xl border border-app-border bg-app-bg/75 p-3.5">
              {/* Months filter for monthly types */}
              {(scheduleType === "monthly_weekends" ||
                scheduleType === "monthly_weekdays" ||
                scheduleType === "custom_monthly") && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-tx-secondary">
                      {t("tasks.schedulePlans.fields.monthsFilter")}
                    </span>
                    {months.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setMonths([])}
                        className="text-[11px] text-accent-primary hover:underline"
                      >
                        {t("tasks.schedulePlans.fields.allMonths")}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {MONTHS.map((m) => {
                      const active = months.includes(m);
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setMonths((prev) => toggleNumberInList(prev, m))}
                          className={cn(
                            "rounded-lg border px-2.5 py-1 text-xs font-medium tabular-nums transition-colors",
                            active
                              ? "border-accent-primary bg-accent-primary text-white"
                              : "border-app-border bg-app-surface text-tx-secondary hover:border-accent-primary/40",
                          )}
                        >
                          {m}{t("tasks.schedulePlans.fields.monthUnit")}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Week occurrences for monthly_weekends & monthly_weekdays */}
              {(scheduleType === "monthly_weekends" || scheduleType === "monthly_weekdays") && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-tx-secondary">
                      {t("tasks.schedulePlans.fields.weekOccurrences")}
                    </span>
                    {weekOccurrences.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setWeekOccurrences([])}
                        className="text-[11px] text-accent-primary hover:underline"
                      >
                        {t("tasks.schedulePlans.fields.allOccurrences")}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {WEEK_OCCURRENCES.map((occ) => {
                      const active = weekOccurrences.includes(occ);
                      return (
                        <button
                          key={occ}
                          type="button"
                          onClick={() =>
                            setWeekOccurrences((prev) =>
                              prev.includes(occ) ? prev.filter((item) => item !== occ) : [...prev, occ],
                            )
                          }
                          className={cn(
                            "rounded-lg border px-3 py-1 text-xs font-medium transition-colors",
                            active
                              ? "border-accent-primary bg-accent-primary text-white"
                              : "border-app-border bg-app-surface text-tx-secondary hover:border-accent-primary/40",
                          )}
                        >
                          {t(`tasks.schedulePlans.occurrences.${occ}`)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Custom weekly */}
              {scheduleType === "custom_weekly" && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-tx-secondary">
                      {t("tasks.schedulePlans.fields.weekdays")}
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {[1, 2, 3, 4, 5, 6, 0].map((wd) => {
                        const active = weekdays.includes(wd);
                        return (
                          <button
                            key={wd}
                            type="button"
                            onClick={() => setWeekdays((prev) => toggleNumberInList(prev, wd))}
                            className={cn(
                              "rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                              active
                                ? "border-accent-primary bg-accent-primary text-white"
                                : "border-app-border bg-app-surface text-tx-secondary hover:border-accent-primary/40",
                            )}
                          >
                            {weekdayLabels[wd]}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-tx-secondary">
                        {t("tasks.schedulePlans.fields.weekInterval")}
                      </span>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={52}
                          value={weekInterval}
                          onChange={(e) => setWeekInterval(Math.max(1, Math.min(52, Number(e.target.value) || 1)))}
                          className="w-24 rounded-xl border border-app-border bg-app-surface px-3 py-1.5 text-sm text-tx-primary outline-none focus:border-accent-primary"
                        />
                        <span className="text-xs text-tx-tertiary">
                          {t("tasks.schedulePlans.fields.weekIntervalUnit")}
                        </span>
                      </div>
                    </label>
                    {weekInterval > 1 && (
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-tx-secondary">
                          {t("tasks.schedulePlans.fields.anchorDate")}
                        </span>
                        <input
                          type="date"
                          value={anchorDate}
                          onChange={(e) => setAnchorDate(e.target.value)}
                          className="w-full rounded-xl border border-app-border bg-app-surface px-3 py-1.5 text-sm text-tx-primary outline-none focus:border-accent-primary"
                        />
                      </label>
                    )}
                  </div>
                </div>
              )}

              {/* Custom monthly */}
              {scheduleType === "custom_monthly" && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-tx-secondary">
                      {t("tasks.schedulePlans.fields.monthDays")}
                    </span>
                    <div className="grid grid-cols-7 gap-1 sm:grid-cols-11">
                      {MONTH_DAYS.map((day) => {
                        const active = monthDays.includes(day);
                        return (
                          <button
                            key={day}
                            type="button"
                            onClick={() => setMonthDays((prev) => toggleNumberInList(prev, day))}
                            className={cn(
                              "h-8 rounded-lg border text-xs font-medium tabular-nums transition-colors",
                              active
                                ? "border-accent-primary bg-accent-primary text-white"
                                : "border-app-border bg-app-surface text-tx-secondary hover:border-accent-primary/40",
                            )}
                          >
                            {day}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-tx-primary">
                    <input
                      type="checkbox"
                      checked={includeLastDay}
                      onChange={(e) => setIncludeLastDay(e.target.checked)}
                      className="h-4 w-4 rounded accent-accent-primary"
                    />
                    <span>{t("tasks.schedulePlans.fields.includeLastDay")}</span>
                  </label>

                  <div className="space-y-2 border-t border-app-border/70 pt-2.5">
                    <span className="block text-xs font-medium text-tx-secondary">
                      {t("tasks.schedulePlans.fields.nthWeekdays")}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={newNth}
                        onChange={(e) => setNewNth(Number(e.target.value) as MonthlyWeekOccurrence)}
                        className="rounded-xl border border-app-border bg-app-surface px-2.5 py-1.5 text-xs text-tx-primary outline-none"
                      >
                        {WEEK_OCCURRENCES.map((occ) => (
                          <option key={occ} value={occ}>
                            {t(`tasks.schedulePlans.occurrences.${occ}`)}
                          </option>
                        ))}
                      </select>
                      <select
                        value={newNthWeekday}
                        onChange={(e) => setNewNthWeekday(Number(e.target.value))}
                        className="rounded-xl border border-app-border bg-app-surface px-2.5 py-1.5 text-xs text-tx-primary outline-none"
                      >
                        {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
                          <option key={wd} value={wd}>
                            {weekdayLabels[wd]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={addNthWeekdayRule}
                        className="inline-flex items-center gap-1 rounded-xl border border-accent-primary/40 bg-accent-primary/10 px-3 py-1.5 text-xs font-medium text-accent-primary transition-colors hover:bg-accent-primary/15"
                      >
                        <Plus size={12} />
                        {t("tasks.schedulePlans.fields.addNthWeekday")}
                      </button>
                    </div>
                    {nthWeekdays.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {nthWeekdays.map((item) => (
                          <span
                            key={`${item.nth}-${item.weekday}`}
                            className="inline-flex items-center gap-1.5 rounded-full bg-accent-primary/12 px-2.5 py-1 text-xs font-medium text-accent-primary"
                          >
                            {t(`tasks.schedulePlans.occurrences.${item.nth}`)}
                            {weekdayLabels[item.weekday]}
                            <button
                              type="button"
                              onClick={() =>
                                setNthWeekdays((prev) =>
                                  prev.filter((r) => !(r.nth === item.nth && r.weekday === item.weekday)),
                                )
                              }
                              className="rounded-full p-0.5 hover:bg-accent-primary/20"
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Custom dates */}
              {scheduleType === "custom_dates" && (
                <div className="space-y-2.5">
                  <span className="block text-xs font-medium text-tx-secondary">
                    {t("tasks.schedulePlans.fields.customDates")}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="date"
                      value={dateDraft}
                      onChange={(e) => setDateDraft(e.target.value)}
                      className="rounded-xl border border-app-border bg-app-surface px-3 py-1.5 text-sm text-tx-primary outline-none focus:border-accent-primary"
                    />
                    <button
                      type="button"
                      onClick={addCustomDate}
                      className="inline-flex items-center gap-1 rounded-xl bg-accent-primary px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90"
                    >
                      <Plus size={13} />
                      {t("tasks.schedulePlans.fields.addDate")}
                    </button>
                  </div>
                  {customDates.length === 0 ? (
                    <p className="text-xs text-tx-tertiary">
                      {t("tasks.schedulePlans.fields.noDatesSelected")}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {customDates.map((d) => (
                        <span
                          key={d}
                          className="inline-flex items-center gap-1.5 rounded-full border border-app-border bg-app-surface px-2.5 py-1 font-mono text-xs text-tx-primary"
                        >
                          {d}
                          <button
                            type="button"
                            onClick={() => setCustomDates((prev) => prev.filter((item) => item !== d))}
                            className="text-tx-tertiary hover:text-red-500"
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Apply Mode & Priority */}
          <div className="grid gap-3 rounded-xl border border-app-border bg-app-bg/60 p-3.5 sm:grid-cols-[1fr_160px]">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-tx-secondary">
                {t("tasks.schedulePlans.fields.applyMode")}
              </span>
              <div className="grid grid-cols-2 gap-2">
                {(["replace", "merge"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setApplyMode(mode)}
                    className={cn(
                      "rounded-xl border px-3 py-2 text-left transition-colors",
                      applyMode === mode
                        ? "border-accent-primary bg-accent-primary/10 text-accent-primary"
                        : "border-app-border bg-app-surface text-tx-secondary hover:bg-app-hover",
                    )}
                  >
                    <div className="text-xs font-semibold">
                      {mode === "replace"
                        ? t("tasks.schedulePlans.fields.applyReplace")
                        : t("tasks.schedulePlans.fields.applyMerge")}
                    </div>
                    <div className="mt-0.5 text-[10px] leading-snug text-tx-tertiary">
                      {mode === "replace"
                        ? t("tasks.schedulePlans.fields.applyReplaceHint")
                        : t("tasks.schedulePlans.fields.applyMergeHint")}
                    </div>
                  </button>
                ))}
              </div>
            </div>
            <label className="block space-y-1.5">
              <span className="block text-xs font-medium text-tx-secondary">
                {t("tasks.schedulePlans.fields.priority")}
              </span>
              <input
                type="number"
                min={0}
                max={1000}
                value={priority}
                onChange={(e) => {
                  setPriorityTouched(true);
                  setPriority(Math.max(0, Math.min(1000, Number(e.target.value) || 0)));
                }}
                className="w-full rounded-xl border border-app-border bg-app-surface px-3 py-2 font-mono text-sm text-tx-primary outline-none focus:border-accent-primary"
              />
              <span className="block text-[10px] leading-snug text-tx-tertiary">
                {t("tasks.schedulePlans.fields.priorityHint")}
              </span>
            </label>
          </div>

          {/* Time Slots Editor */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Clock3 size={14} className="text-accent-primary" />
                <span className="text-xs font-semibold uppercase tracking-wider text-tx-tertiary">
                  {t("tasks.schedulePlans.fields.slots")}
                </span>
              </div>
              <button
                type="button"
                onClick={addSlotRow}
                className="inline-flex items-center gap-1 rounded-xl border border-accent-primary/40 bg-accent-primary/10 px-3 py-1.5 text-xs font-medium text-accent-primary transition-all hover:bg-accent-primary/15 active:scale-[0.98]"
              >
                <Plus size={13} />
                {t("tasks.schedulePlans.fields.addSlot")}
              </button>
            </div>

            <div className="space-y-2">
              {slots.map((slot, index) => (
                <div
                  key={slot.localKey}
                  className="rounded-xl border border-app-border bg-app-bg/75 p-3 space-y-2"
                >
                  <div className="grid gap-2 sm:grid-cols-[112px_112px_1fr_92px_34px] sm:items-end">
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-tx-tertiary">
                        {t("tasks.schedulePlans.fields.startTime")}
                      </span>
                      <input
                        type="time"
                        required
                        aria-label={`${t("tasks.schedulePlans.fields.startTime")} ${index + 1}`}
                        value={slot.startTime}
                        onChange={(e) => updateSlot(slot.localKey, { startTime: e.target.value })}
                        className="w-full rounded-lg border border-app-border bg-app-surface px-2 py-1.5 font-mono text-xs text-tx-primary outline-none focus:border-accent-primary"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-tx-tertiary">
                        {t("tasks.schedulePlans.fields.endTime")}
                      </span>
                      <input
                        type="time"
                        aria-label={`${t("tasks.schedulePlans.fields.endTime")} ${index + 1}`}
                        value={slot.endTime}
                        onChange={(e) => updateSlot(slot.localKey, { endTime: e.target.value })}
                        className="w-full rounded-lg border border-app-border bg-app-surface px-2 py-1.5 font-mono text-xs text-tx-primary outline-none focus:border-accent-primary"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-tx-tertiary">
                        {t("tasks.schedulePlans.fields.slotTitle")}
                      </span>
                      <input
                        type="text"
                        maxLength={200}
                        aria-label={`${t("tasks.schedulePlans.fields.slotTitle")} ${index + 1}`}
                        value={slot.title}
                        onChange={(e) => updateSlot(slot.localKey, { title: e.target.value })}
                        placeholder={t("tasks.schedulePlans.fields.slotTitlePlaceholder")}
                        className="w-full rounded-lg border border-app-border bg-app-surface px-2.5 py-1.5 text-xs text-tx-primary outline-none focus:border-accent-primary"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[10px] text-tx-tertiary">
                        {t("tasks.schedulePlans.fields.slotPriority")}
                      </span>
                      <select
                        aria-label={`${t("tasks.schedulePlans.fields.slotPriority")} ${index + 1}`}
                        value={slot.priority}
                        onChange={(e) => updateSlot(slot.localKey, { priority: Number(e.target.value) as 1 | 2 | 3 })}
                        className="w-full rounded-lg border border-app-border bg-app-surface px-2 py-1.5 text-xs text-tx-primary outline-none"
                      >
                        <option value={3}>{t("tasks.high")}</option>
                        <option value={2}>{t("tasks.medium")}</option>
                        <option value={1}>{t("tasks.low")}</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => removeSlot(slot.localKey)}
                      disabled={slots.length <= 1}
                      title={t("tasks.schedulePlans.fields.removeSlot")}
                      aria-label={`${t("tasks.schedulePlans.fields.removeSlot")} ${index + 1}`}
                      className="flex h-[30px] w-[34px] items-center justify-center rounded-lg text-tx-tertiary transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:opacity-30"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <input
                    type="text"
                    maxLength={1000}
                    value={slot.note}
                    onChange={(e) => updateSlot(slot.localKey, { note: e.target.value })}
                    placeholder={t("tasks.schedulePlans.fields.slotNotePlaceholder")}
                    className="w-full rounded-lg border border-app-border/70 bg-app-surface/70 px-2.5 py-1 text-[11px] text-tx-secondary outline-none focus:border-accent-primary"
                  />
                </div>
              ))}
            </div>
          </div>
        </form>

        {/* Fixed Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-app-border bg-app-bg/50 px-5 py-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-tx-secondary">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded accent-accent-primary"
            />
            <span>{t("tasks.schedulePlans.enablePlan")}</span>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="rounded-xl border border-app-border px-3.5 py-2 text-xs font-medium text-tx-secondary transition-colors hover:bg-app-hover"
            >
              {t("tasks.schedulePlans.fields.cancel")}
            </button>
            <button
              type="submit"
              form="schedule-plan-editor-form"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent-primary px-4 py-2 text-xs font-medium text-white shadow-xs transition-all hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
            >
              {saving && <Loader2 size={13} className="animate-spin" />}
              {t("tasks.schedulePlans.fields.save")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
