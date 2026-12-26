import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  CalendarRange,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock3,
  Copy,
  Dumbbell,
  Layers,
  ListPlus,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { getEffectiveTimeZone } from "@/lib/dateTime";
import { useAppTimeZone } from "@/hooks/useAppTimeZone";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import { toast } from "@/lib/toast";
import type { Task } from "@/types";
import {
  createTaskTimeBlock,
  deleteTaskTimeBlock,
  getTaskTimeBlocks,
  updateTaskEstimate,
  updateTaskTimeBlock,
  type TaskTimeBlock,
} from "@/lib/taskTimePlanningApi";
import {
  createTaskSchedulePlan,
  deleteTaskSchedulePlan,
  getTaskScheduleMonthPreview,
  listTaskSchedulePlans,
  materializeTaskScheduleSlots,
  resolveTaskScheduleForDate,
  setTaskScheduleSlotCompletion,
  updateTaskSchedulePlan,
  type MonthSchedulePreviewDay,
  type MonthlyWeekOccurrence,
  type ResolvedDaySchedule,
  type ResolvedScheduleSlot,
  type SchedulePlanInput,
  type SchedulePlanType,
  type TaskSchedulePlan,
} from "@/lib/taskSchedulePlansApi";
import { cn } from "@/lib/utils";
import { confirm } from "@/components/ui/confirm";
import {
  addMinutesIso,
  combineLocalDateAndTime,
  findConflictingBlockIds,
  formatLocalDateKey,
  formatMinutes,
  localDayRange,
  minutesBetween,
  nextHalfHour,
  occupiedMinutes,
} from "./taskTimePlanning";
import {
  buildPresetPlans,
  findConflictingScheduleSlotKeys,
  formatScheduleRuleSummary,
  getMonthKeyFromDate,
  shiftMonthKey,
  slotDurationMinutes,
  timeToMinutes,
  totalScheduleMinutes,
  type RuleSummaryLabels,
  type SchedulePlanPreset,
  type SchedulePlanPresetKey,
} from "./taskSchedulePlans";
import { TaskSchedulePlanEditor } from "./TaskSchedulePlanEditor";

type PlannedTask = Task & { estimatedMinutes?: number | null };
type PlannerTab = "daily" | "plans" | "month";

const ESTIMATE_PRESETS = [15, 30, 45, 60, 90, 120, 180];
const DAY_CAPACITY_MINUTES = 8 * 60;

interface TaskTimePlannerProps {
  onTaskMutated?: () => void;
  initiallyExpanded?: boolean;
  standalone?: boolean;
}

function dateInputValue(date: Date): string {
  return formatLocalDateKey(date);
}

function moveDate(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  return dateInputValue(new Date(year, month - 1, day + days));
}

function timeText(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function dateLabel(dateKey: string, locale: string): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    weekday: "short",
  }).format(date);
}

function monthLabel(monthKey: string, locale: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(year, month - 1, 1);
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
  }).format(date);
}

export function TaskTimePlanner({
  onTaskMutated,
  initiallyExpanded = false,
  standalone = false,
}: TaskTimePlannerProps) {
  const { t, i18n } = useTranslation();
  const displayLocale = i18n.resolvedLanguage || i18n.language;
  const isZh = displayLocale.toLowerCase().startsWith("zh");

  const [expanded, setExpanded] = useState(() => {
    if (initiallyExpanded || standalone) return true;
    try {
      return localStorage.getItem("nowen-task-time-planner-expanded") === "true";
    } catch {
      return false;
    }
  });
  const [activeTab, setActiveTab] = useState<PlannerTab>("daily");
  const [dateKey, setDateKey] = useState(() => formatLocalDateKey());
  const [monthKey, setMonthKey] = useState(() => getMonthKeyFromDate(formatLocalDateKey()));

  // One-off time blocks state
  const [tasks, setTasks] = useState<PlannedTask[]>([]);
  const [blocks, setBlocks] = useState<TaskTimeBlock[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [startTime, setStartTime] = useState(() => nextHalfHour());
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editStartTime, setEditStartTime] = useState("");
  const [editDurationMinutes, setEditDurationMinutes] = useState(30);

  // Recurring schedule plans state
  const [plans, setPlans] = useState<TaskSchedulePlan[]>([]);
  const [daySchedule, setDaySchedule] = useState<ResolvedDaySchedule | null>(null);
  const [monthDays, setMonthDays] = useState<MonthSchedulePreviewDay[]>([]);
  const [monthLoading, setMonthLoading] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<TaskSchedulePlan | null>(null);
  const [savingPlan, setSavingPlan] = useState(false);
  const [togglingSlotKey, setTogglingSlotKey] = useState<string | null>(null);
  const [materializingKey, setMaterializingKey] = useState<string | null>(null);
  const [editingSlotKey, setEditingSlotKey] = useState<string | null>(null);
  const [slotEditDraft, setSlotEditDraft] = useState<{
    startTime: string;
    endTime: string;
    title: string;
    note: string;
    priority: 1 | 2 | 3;
  }>({ startTime: "09:00", endTime: "", title: "", note: "", priority: 2 });
  const [slotEditError, setSlotEditError] = useState("");
  const [savingSlot, setSavingSlot] = useState(false);
  const [slotContextMenu, setSlotContextMenu] = useState<{
    slot: ResolvedScheduleSlot;
    x: number;
    y: number;
  } | null>(null);
  const slotContextMenuRef = useRef<HTMLDivElement>(null);

  const labels = useMemo(
    () => ({
      title: t("tasks.timePlanning"),
      subtitle: t("tasks.schedulePlans.subtitle"),
      today: t("noteList.recentGroupToday"),
      task: t("taskUiAudit.taskTimePlanner_task"),
      chooseTask: t("taskUiAudit.taskTimePlanner_chooseTask"),
      estimate: t("taskUiAudit.taskTimePlanner_estimate"),
      clearEstimate: t("taskUiAudit.taskTimePlanner_clearEstimate"),
      start: t("taskUiAudit.taskTimePlanner_start"),
      duration: t("taskUiAudit.taskTimePlanner_duration"),
      add: t("taskUiAudit.taskTimePlanner_add"),
      scheduled: t("taskUiAudit.taskTimePlanner_scheduled"),
      capacity: t("taskUiAudit.taskTimePlanner_capacity"),
      conflicts: t("taskUiAudit.taskTimePlanner_conflicts"),
      noBlocks: t("taskUiAudit.taskTimePlanner_noBlocks"),
      noTasks: t("taskUiAudit.taskTimePlanner_noTasks"),
      loadFailed: t("taskUiAudit.taskTimePlanner_loadFailed"),
      saveFailed: t("taskUiAudit.taskTimePlanner_saveFailed"),
      estimateFailed: t("taskUiAudit.taskTimePlanner_estimateFailed"),
      deleteFailed: t("taskUiAudit.taskTimePlanner_deleteFailed"),
      edit: t("novelStudio.writer.adjust"),
      cancel: t("taskTransfer.cancel"),
      save: t("common.save"),
      delete: t("pptEditor.delete"),
      completed: t("taskTransfer.completed"),
      overCapacity: t("taskUiAudit.taskTimePlanner_overCapacity"),
      conflictHint: t("taskUiAudit.taskTimePlanner_conflictHint"),
      refresh: t("mindMapCardI18n.refresh"),
    }),
    [t],
  );

  const ruleSummaryLabels = useMemo<RuleSummaryLabels>(() => {
    const weekdayShort = [
      t("tasks.schedulePlans.weekdaysShort.0"),
      t("tasks.schedulePlans.weekdaysShort.1"),
      t("tasks.schedulePlans.weekdaysShort.2"),
      t("tasks.schedulePlans.weekdaysShort.3"),
      t("tasks.schedulePlans.weekdaysShort.4"),
      t("tasks.schedulePlans.weekdaysShort.5"),
      t("tasks.schedulePlans.weekdaysShort.6"),
    ];
    return {
      typeLabels: {
        daily: t("tasks.schedulePlans.types.daily"),
        weekdays: t("tasks.schedulePlans.types.weekdays"),
        weekends: t("tasks.schedulePlans.types.weekends"),
        monthly_weekends: t("tasks.schedulePlans.types.monthly_weekends"),
        monthly_weekdays: t("tasks.schedulePlans.types.monthly_weekdays"),
        custom_dates: t("tasks.schedulePlans.types.custom_dates"),
        custom_weekly: t("tasks.schedulePlans.types.custom_weekly"),
        custom_monthly: t("tasks.schedulePlans.types.custom_monthly"),
      },
      weekdayShort,
      monthUnit: t("tasks.schedulePlans.fields.monthUnit"),
      everyMonth: t("tasks.schedulePlans.fields.allMonths"),
      allOccurrences: t("tasks.schedulePlans.fields.allOccurrences"),
      occurrenceLabels: {
        1: t("tasks.schedulePlans.occurrences.1"),
        2: t("tasks.schedulePlans.occurrences.2"),
        3: t("tasks.schedulePlans.occurrences.3"),
        4: t("tasks.schedulePlans.occurrences.4"),
        [-1]: t("tasks.schedulePlans.occurrences.-1"),
      } as Record<MonthlyWeekOccurrence, string>,
      everyNWeeks: (count) => t("tasks.schedulePlans.everyNWeeks", { count }),
      monthDayUnit: (day) => t("tasks.schedulePlans.monthDayUnit", { day }),
      lastDay: t("tasks.schedulePlans.fields.includeLastDay"),
      dateCount: (count) => t("tasks.schedulePlans.dateCount", { count }),
    };
  }, [t]);

  const presets = useMemo(() => buildPresetPlans(isZh), [isZh]);

  const getPresetLabel = useCallback(
    (key: SchedulePlanPresetKey) => {
      switch (key) {
        case "workday":
          return t("tasks.schedulePlans.presetWorkday");
        case "weekend":
          return t("tasks.schedulePlans.presetWeekend");
        case "monthly_review":
          return t("tasks.schedulePlans.presetMonthlyReview");
        case "fitness":
          return t("tasks.schedulePlans.presetFitness");
        case "diet":
          return t("tasks.schedulePlans.presetDiet");
      }
    },
    [t],
  );

  const renderPresetIcon = (preset: SchedulePlanPreset, size = 12) => {
    if (preset.key === "fitness") {
      return <Dumbbell size={size} className="text-rose-500" />;
    }
    if (preset.key === "diet") {
      return <UtensilsCrossed size={size} className="text-cyan-500" />;
    }
    return <Sparkles size={size} className="text-accent-primary" />;
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const range = localDayRange(dateKey);
      const [taskRows, blockRows, planRows, resolvedDay] = await Promise.all([
        api.getTasks("all") as Promise<PlannedTask[]>,
        getTaskTimeBlocks(range.from, range.to),
        listTaskSchedulePlans().catch(() => [] as TaskSchedulePlan[]),
        resolveTaskScheduleForDate(dateKey).catch(() => null),
      ]);
      setTasks(taskRows);
      setBlocks(blockRows.blocks);
      setPlans(planRows);
      setDaySchedule(resolvedDay);
      setSelectedTaskId((current) => {
        if (current && taskRows.some((task) => task.id === current && !task.isCompleted)) return current;
        return taskRows.find((task) => !task.isCompleted)?.id || "";
      });
    } catch (error) {
      console.error("[TaskTimePlanner] load failed", error);
      toast.error(labels.loadFailed);
    } finally {
      setLoading(false);
    }
  }, [dateKey, labels.loadFailed]);

  const loadMonthPreview = useCallback(async () => {
    setMonthLoading(true);
    try {
      const preview = await getTaskScheduleMonthPreview(monthKey);
      setMonthDays(preview.days);
    } catch (error) {
      console.error("[TaskTimePlanner] month preview failed", error);
      toast.error(t("tasks.schedulePlans.loadFailed"));
    } finally {
      setMonthLoading(false);
    }
  }, [monthKey, t]);

  useEffect(() => {
    if (!expanded) return;
    void load();
  }, [expanded, load]);

  useEffect(() => {
    if (!expanded || activeTab !== "month") return;
    void loadMonthPreview();
  }, [activeTab, expanded, loadMonthPreview, plans]);

  useEffect(() => {
    try {
      localStorage.setItem("nowen-task-time-planner-expanded", String(expanded));
    } catch {
      // Keep the state in memory when storage is unavailable.
    }
  }, [expanded]);

  const availableTasks = useMemo(
    () =>
      tasks
        .filter((task) => !task.isCompleted)
        .sort((a, b) => {
          if (a.priority !== b.priority) return b.priority - a.priority;
          return (a.dueAt || a.dueDate || "9999").localeCompare(b.dueAt || b.dueDate || "9999");
        }),
    [tasks],
  );
  const selectedTask = tasks.find((task) => task.id === selectedTaskId) || null;
  const conflictIds = useMemo(() => findConflictingBlockIds(blocks), [blocks]);
  const blockMinutes = useMemo(
    () => blocks.reduce((sum, block) => sum + minutesBetween(block.startAt, block.endAt), 0),
    [blocks],
  );
  const scheduleSlots = useMemo(() => daySchedule?.slots ?? [], [daySchedule?.slots]);
  const scheduleConflictKeys = useMemo(
    () => findConflictingScheduleSlotKeys(scheduleSlots),
    [scheduleSlots],
  );
  const scheduleMinutes = useMemo(() => totalScheduleMinutes(scheduleSlots), [scheduleSlots]);
  const totalMinutes = blockMinutes + scheduleMinutes;
  const occupied = useMemo(() => occupiedMinutes(blocks), [blocks]);
  const capacityPercent = Math.min(100, Math.round((totalMinutes / DAY_CAPACITY_MINUTES) * 100));
  const completedSlotCount = scheduleSlots.filter((slot) => slot.completed).length;
  const scheduleProgress =
    scheduleSlots.length === 0 ? 0 : Math.round((completedSlotCount / scheduleSlots.length) * 100);

  const configuredTimeZone = useAppTimeZone();
  const timeZone = useMemo(() => getEffectiveTimeZone(), [configuredTimeZone]);

  const chooseTask = (taskId: string) => {
    setSelectedTaskId(taskId);
    const task = tasks.find((item) => item.id === taskId);
    if (task?.estimatedMinutes) setDurationMinutes(task.estimatedMinutes);
  };

  const setEstimate = async (minutes: number | null) => {
    if (!selectedTaskId) return;
    try {
      await updateTaskEstimate(selectedTaskId, minutes);
      setTasks((current) =>
        current.map((task) => (task.id === selectedTaskId ? { ...task, estimatedMinutes: minutes } : task)),
      );
      if (minutes) setDurationMinutes(minutes);
      onTaskMutated?.();
    } catch (error) {
      console.error("[TaskTimePlanner] estimate update failed", error);
      toast.error(labels.estimateFailed);
    }
  };

  const addBlock = async () => {
    if (!selectedTaskId || saving) return;
    const startAt = combineLocalDateAndTime(dateKey, startTime);
    const endAt = addMinutesIso(startAt, durationMinutes);
    setSaving(true);
    try {
      const block = await createTaskTimeBlock({
        taskId: selectedTaskId,
        startAt,
        endAt,
        timeZone,
      });
      setBlocks((current) => [...current, block].sort((a, b) => a.startAt.localeCompare(b.startAt)));
      setStartTime(timeText(endAt));
    } catch (error) {
      console.error("[TaskTimePlanner] create block failed", error);
      toast.error(labels.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const beginEdit = (block: TaskTimeBlock) => {
    setEditingId(block.id);
    setEditStartTime(timeText(block.startAt));
    setEditDurationMinutes(minutesBetween(block.startAt, block.endAt));
  };

  const saveEdit = async (block: TaskTimeBlock) => {
    if (saving) return;
    const startAt = combineLocalDateAndTime(dateKey, editStartTime);
    const endAt = addMinutesIso(startAt, editDurationMinutes);
    setSaving(true);
    try {
      const updated = await updateTaskTimeBlock(block.id, { startAt, endAt, timeZone });
      setBlocks((current) =>
        current
          .map((item) => (item.id === block.id ? updated : item))
          .sort((a, b) => a.startAt.localeCompare(b.startAt)),
      );
      setEditingId(null);
    } catch (error) {
      console.error("[TaskTimePlanner] update block failed", error);
      toast.error(labels.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const removeBlock = async (id: string) => {
    try {
      await deleteTaskTimeBlock(id);
      setBlocks((current) => current.filter((block) => block.id !== id));
      if (editingId === id) setEditingId(null);
    } catch (error) {
      console.error("[TaskTimePlanner] delete block failed", error);
      toast.error(labels.deleteFailed);
    }
  };

  // --- Recurring Schedule Plan handlers ---
  const refreshScheduleState = useCallback(async () => {
    const [planRows, resolvedDay] = await Promise.all([
      listTaskSchedulePlans(),
      resolveTaskScheduleForDate(dateKey),
    ]);
    setPlans(planRows);
    setDaySchedule(resolvedDay);
  }, [dateKey]);

  const handleSavePlan = async (input: SchedulePlanInput) => {
    setSavingPlan(true);
    try {
      if (editingPlan) {
        await updateTaskSchedulePlan(editingPlan.id, input);
      } else {
        await createTaskSchedulePlan(input);
      }
      await refreshScheduleState();
      toast.success(t("tasks.schedulePlans.saveSuccess"));
    } finally {
      setSavingPlan(false);
    }
  };

  const handleCreatePreset = async (presetInput: SchedulePlanInput) => {
    if (savingPlan) return;
    setSavingPlan(true);
    try {
      await createTaskSchedulePlan(presetInput);
      await refreshScheduleState();
      toast.success(t("tasks.schedulePlans.saveSuccess"));
    } catch (error) {
      console.error("[TaskTimePlanner] create preset failed", error);
      toast.error(t("tasks.schedulePlans.saveFailed"));
    } finally {
      setSavingPlan(false);
    }
  };

  const handleTogglePlanEnabled = async (plan: TaskSchedulePlan) => {
    try {
      await updateTaskSchedulePlan(plan.id, { enabled: !plan.enabled });
      await refreshScheduleState();
    } catch (error) {
      console.error("[TaskTimePlanner] toggle plan failed", error);
      toast.error(t("tasks.schedulePlans.saveFailed"));
    }
  };

  const handleDuplicatePlan = async (plan: TaskSchedulePlan) => {
    try {
      await createTaskSchedulePlan({
        name: `${plan.name} (2)`,
        description: plan.description,
        color: plan.color,
        enabled: plan.enabled,
        scheduleType: plan.scheduleType,
        rule: plan.rule,
        applyMode: plan.applyMode,
        priority: plan.priority,
        slots: plan.slots.map((slot) => ({
          startTime: slot.startTime,
          endTime: slot.endTime,
          title: slot.title,
          note: slot.note,
          priority: slot.priority,
        })),
      });
      await refreshScheduleState();
      toast.success(t("tasks.schedulePlans.saveSuccess"));
    } catch (error) {
      console.error("[TaskTimePlanner] duplicate plan failed", error);
      toast.error(t("tasks.schedulePlans.saveFailed"));
    }
  };

  const handleDeletePlan = async (plan: TaskSchedulePlan) => {
    const ok = await confirm({
      title: t("tasks.schedulePlans.deletePlan"),
      description: t("tasks.schedulePlans.deleteConfirm", { name: plan.name }),
      confirmText: t("tasks.schedulePlans.deletePlan"),
    });
    if (!ok) return;
    try {
      await deleteTaskSchedulePlan(plan.id);
      await refreshScheduleState();
      toast.success(t("tasks.schedulePlans.deleteSuccess"));
    } catch (error) {
      console.error("[TaskTimePlanner] delete plan failed", error);
      toast.error(t("tasks.schedulePlans.deleteFailed"));
    }
  };

  const handleToggleSlotComplete = async (slot: ResolvedScheduleSlot) => {
    const slotKey = `${slot.planId}:${slot.id}`;
    if (togglingSlotKey) return;
    const nextCompleted = !slot.completed;
    setTogglingSlotKey(slotKey);
    // Optimistic update
    setDaySchedule((current) =>
      current
        ? {
            ...current,
            slots: current.slots.map((item) =>
              item.planId === slot.planId && item.id === slot.id
                ? {
                    ...item,
                    completed: nextCompleted,
                    completedAt: nextCompleted ? new Date().toISOString() : null,
                  }
                : item,
            ),
          }
        : current,
    );
    try {
      const result = await setTaskScheduleSlotCompletion({
        planId: slot.planId,
        slotId: slot.id,
        date: dateKey,
        completed: nextCompleted,
      });
      setDaySchedule((current) =>
        current
          ? {
              ...current,
              slots: current.slots.map((item) =>
                item.planId === slot.planId && item.id === slot.id
                  ? { ...item, completed: result.completed, completedAt: result.completedAt }
                  : item,
              ),
            }
          : current,
      );
    } catch (error) {
      console.error("[TaskTimePlanner] toggle completion failed", error);
      toast.error(t("tasks.schedulePlans.completionFailed"));
      void refreshScheduleState();
    } finally {
      setTogglingSlotKey(null);
    }
  };

  const handleMaterialize = async (options?: { planId: string; slotId: string }) => {
    const key = options ? `${options.planId}:${options.slotId}` : "__all__";
    if (materializingKey) return;
    setMaterializingKey(key);
    try {
      const res = await materializeTaskScheduleSlots({
        date: dateKey,
        ...(options || {}),
      });
      if (res.createdTasks.length === 0) {
        toast.info(t("tasks.schedulePlans.materializeAllSkipped"));
      } else if (res.skippedCount > 0) {
        toast.success(
          t("tasks.schedulePlans.materializeSkipped", {
            created: res.createdTasks.length,
            skipped: res.skippedCount,
          }),
        );
      } else {
        toast.success(
          t("tasks.schedulePlans.materializeSuccess", {
            created: res.createdTasks.length,
          }),
        );
      }
      if (res.createdTasks.length > 0) {
        onTaskMutated?.();
        const refreshedTasks = (await api.getTasks("all")) as PlannedTask[];
        setTasks(refreshedTasks);
      }
    } catch (error) {
      console.error("[TaskTimePlanner] materialize failed", error);
      toast.error(t("tasks.schedulePlans.materializeFailed"));
    } finally {
      setMaterializingKey(null);
    }
  };

  useMobileBackClose(!!slotContextMenu, () => setSlotContextMenu(null));

  useEffect(() => {
    if (!slotContextMenu) return;
    const close = () => setSlotContextMenu(null);
    const onPointerDown = (event: MouseEvent) => {
      if (slotContextMenuRef.current?.contains(event.target as Node)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
    };
  }, [slotContextMenu]);

  const beginEditSlot = (slot: ResolvedScheduleSlot) => {
    setSlotContextMenu(null);
    setEditingSlotKey(`${slot.planId}:${slot.id}`);
    setSlotEditDraft({
      startTime: slot.startTime,
      endTime: slot.endTime || "",
      title: slot.title,
      note: slot.note || "",
      priority: slot.priority,
    });
    setSlotEditError("");
  };

  const cancelEditSlot = () => {
    setEditingSlotKey(null);
    setSlotEditError("");
  };

  const openParentPlanEditor = (planId: string) => {
    setSlotContextMenu(null);
    const owner = plans.find((plan) => plan.id === planId);
    if (!owner) return;
    setEditingPlan(owner);
    setEditorOpen(true);
  };

  const saveSlotEdit = async (slot: ResolvedScheduleSlot) => {
    if (savingSlot) return;
    const trimmedTitle = slotEditDraft.title.trim();
    if (!trimmedTitle) {
      setSlotEditError(t("tasks.schedulePlans.slotTitleRequired"));
      return;
    }
    if (
      slotEditDraft.endTime &&
      timeToMinutes(slotEditDraft.endTime) <= timeToMinutes(slotEditDraft.startTime)
    ) {
      setSlotEditError(t("tasks.schedulePlans.invalidSlotTime"));
      return;
    }
    const owner = plans.find((plan) => plan.id === slot.planId);
    if (!owner) return;

    setSavingSlot(true);
    setSlotEditError("");
    try {
      const nextSlots = owner.slots.map((item) =>
        item.id === slot.id
          ? {
              id: item.id,
              startTime: slotEditDraft.startTime,
              endTime: slotEditDraft.endTime || null,
              title: trimmedTitle,
              note: slotEditDraft.note.trim(),
              priority: slotEditDraft.priority,
              taskId: item.taskId,
            }
          : item,
      );
      await updateTaskSchedulePlan(owner.id, { slots: nextSlots });
      await refreshScheduleState();
      setEditingSlotKey(null);
      toast.success(t("tasks.schedulePlans.slotUpdated"));
    } catch (error) {
      console.error("[TaskTimePlanner] save slot failed", error);
      toast.error(t("tasks.schedulePlans.saveFailed"));
    } finally {
      setSavingSlot(false);
    }
  };

  const handleDuplicateSlot = async (slot: ResolvedScheduleSlot) => {
    setSlotContextMenu(null);
    const owner = plans.find((plan) => plan.id === slot.planId);
    if (!owner || savingSlot) return;
    const duration = slotDurationMinutes(slot);
    const baseStartMin = slot.endTime
      ? timeToMinutes(slot.endTime)
      : Math.min(23 * 60 + 30, timeToMinutes(slot.startTime) + 60);
    const nextStartMin = Math.min(23 * 60 + 50, baseStartMin);
    const nextEndMin = duration > 0 ? Math.min(23 * 60 + 55, nextStartMin + duration) : null;
    const toHHmm = (mins: number) =>
      `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

    setSavingSlot(true);
    try {
      const nextSlots = [
        ...owner.slots,
        {
          startTime: toHHmm(nextStartMin),
          endTime: nextEndMin && nextEndMin > nextStartMin ? toHHmm(nextEndMin) : null,
          title: slot.title,
          note: slot.note,
          priority: slot.priority,
        },
      ];
      await updateTaskSchedulePlan(owner.id, { slots: nextSlots });
      await refreshScheduleState();
      toast.success(t("tasks.schedulePlans.slotDuplicated"));
    } catch (error) {
      console.error("[TaskTimePlanner] duplicate slot failed", error);
      toast.error(t("tasks.schedulePlans.saveFailed"));
    } finally {
      setSavingSlot(false);
    }
  };

  const handleDeleteSlot = async (slot: ResolvedScheduleSlot) => {
    setSlotContextMenu(null);
    const owner = plans.find((plan) => plan.id === slot.planId);
    if (!owner || savingSlot) return;
    const isLastSlot = owner.slots.length <= 1;
    const ok = await confirm({
      title: t("tasks.schedulePlans.deleteSlot"),
      description: isLastSlot
        ? t("tasks.schedulePlans.deleteLastSlotConfirm", { plan: owner.name, title: slot.title })
        : t("tasks.schedulePlans.deleteSlotConfirm", { plan: owner.name, title: slot.title }),
      confirmText: t("tasks.schedulePlans.deleteSlot"),
    });
    if (!ok) return;

    setSavingSlot(true);
    try {
      if (isLastSlot) {
        await deleteTaskSchedulePlan(owner.id);
      } else {
        const remaining = owner.slots.filter((item) => item.id !== slot.id);
        await updateTaskSchedulePlan(owner.id, { slots: remaining });
      }
      if (editingSlotKey === `${slot.planId}:${slot.id}`) {
        setEditingSlotKey(null);
      }
      await refreshScheduleState();
      toast.success(t("tasks.schedulePlans.slotDeleted"));
    } catch (error) {
      console.error("[TaskTimePlanner] delete slot failed", error);
      toast.error(t("tasks.schedulePlans.deleteFailed"));
    } finally {
      setSavingSlot(false);
    }
  };

  // Build Mon-Sun aligned calendar cells for month tab
  const monthGridCells = useMemo(() => {
    if (monthDays.length === 0) return [];
    const [year, month] = monthKey.split("-").map(Number);
    const firstWeekday = new Date(year, month - 1, 1).getDay(); // 0=Sun..6=Sat
    const leadingBlanks = firstWeekday === 0 ? 6 : firstWeekday - 1;
    const cells: Array<MonthSchedulePreviewDay | null> = [];
    for (let i = 0; i < leadingBlanks; i += 1) cells.push(null);
    for (const day of monthDays) cells.push(day);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [monthDays, monthKey]);

  const monthWeekdayHeaders = useMemo(() => {
    const base = ruleSummaryLabels.weekdayShort;
    return [base[1], base[2], base[3], base[4], base[5], base[6], base[0]];
  }, [ruleSummaryLabels.weekdayShort]);

  const totalConflicts = conflictIds.size + scheduleConflictKeys.size;

  return (
    <section className="shrink-0 border-b border-app-border bg-app-surface">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 md:px-5">
        <button
          type="button"
          onClick={() => {
            if (!standalone) setExpanded((value) => !value);
          }}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-cyan-500/12 text-cyan-600 ring-1 ring-inset ring-cyan-500/20 dark:text-cyan-300">
            <CalendarClock size={18} />
          </span>
          <span className="min-w-0">
            <span className="flex items-center gap-2">
              <span className="text-sm font-semibold text-tx-primary">{labels.title}</span>
              <span className="rounded-full bg-app-elevated px-2 py-0.5 font-mono text-[10px] text-tx-tertiary">
                {dateLabel(dateKey, displayLocale)}
              </span>
            </span>
            <span className="hidden truncate text-[11px] text-tx-tertiary sm:block">{labels.subtitle}</span>
          </span>
        </button>

        <div className="flex items-center gap-2">
          <div className="hidden items-center gap-2 text-[11px] lg:flex">
            <span
              className={cn(
                "rounded-full px-2.5 py-1 font-mono",
                totalMinutes > DAY_CAPACITY_MINUTES
                  ? "bg-red-500/10 text-red-500"
                  : "bg-app-elevated text-tx-secondary",
              )}
            >
              {labels.capacity} {formatMinutes(totalMinutes, displayLocale)} / {formatMinutes(480, displayLocale)}
            </span>
            {totalConflicts > 0 && (
              <span className="flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-1 text-amber-600 dark:text-amber-400">
                <AlertTriangle size={11} /> {labels.conflicts} {totalConflicts}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setEditingPlan(null);
              setEditorOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-accent-primary px-3 py-1.5 text-xs font-medium text-white shadow-xs transition-all hover:opacity-90 active:scale-[0.98]"
          >
            <Plus size={14} />
            <span>{t("tasks.schedulePlans.createPlan")}</span>
          </button>

          {!standalone && (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className="rounded-md p-1 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
            >
              {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="border-t border-app-border/70 px-4 pb-6 pt-3.5 md:px-5 space-y-4">
          {/* Segmented Mode Tabs + Date/Month Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="inline-flex items-center rounded-xl border border-app-border bg-app-bg p-1">
              {(
                [
                  { id: "daily", icon: Clock3, label: t("tasks.schedulePlans.tabDaily") },
                  { id: "plans", icon: Layers, label: `${t("tasks.schedulePlans.tabPlans")} (${plans.length})` },
                  { id: "month", icon: CalendarRange, label: t("tasks.schedulePlans.tabMonth") },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all active:scale-[0.98]",
                      active
                        ? "bg-app-surface text-accent-primary shadow-xs ring-1 ring-app-border/70"
                        : "text-tx-secondary hover:text-tx-primary",
                    )}
                  >
                    <Icon size={13} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {activeTab === "daily" && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-xl border border-app-border bg-app-bg p-1">
                  <button
                    type="button"
                    onClick={() => setDateKey((value) => moveDate(value, -1))}
                    className="rounded-lg p-1 text-tx-secondary hover:bg-app-hover"
                    aria-label="Previous day"
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <input
                    type="date"
                    value={dateKey}
                    onChange={(event) => setDateKey(event.target.value || formatLocalDateKey())}
                    className="bg-transparent px-1 font-mono text-xs text-tx-primary outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setDateKey((value) => moveDate(value, 1))}
                    className="rounded-lg p-1 text-tx-secondary hover:bg-app-hover"
                    aria-label="Next day"
                  >
                    <ChevronRight size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDateKey(formatLocalDateKey())}
                    className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-accent-primary hover:bg-accent-primary/10"
                  >
                    <RotateCcw size={11} /> {labels.today}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void load()}
                  className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary"
                >
                  <RotateCcw size={11} /> {labels.refresh}
                </button>
              </div>
            )}

            {activeTab === "month" && (
              <div className="flex items-center gap-1 rounded-xl border border-app-border bg-app-bg p-1">
                <button
                  type="button"
                  onClick={() => setMonthKey((value) => shiftMonthKey(value, -1))}
                  className="rounded-lg p-1 text-tx-secondary hover:bg-app-hover"
                  title={t("tasks.schedulePlans.monthPrev")}
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="min-w-[110px] px-2 text-center text-xs font-semibold text-tx-primary">
                  {monthLabel(monthKey, displayLocale)}
                </span>
                <button
                  type="button"
                  onClick={() => setMonthKey((value) => shiftMonthKey(value, 1))}
                  className="rounded-lg p-1 text-tx-secondary hover:bg-app-hover"
                  title={t("tasks.schedulePlans.monthNext")}
                >
                  <ChevronRight size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => setMonthKey(getMonthKeyFromDate(formatLocalDateKey()))}
                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-accent-primary hover:bg-accent-primary/10"
                >
                  {t("tasks.schedulePlans.monthThis")}
                </button>
              </div>
            )}
          </div>

          {/* TAB 1: DAILY SCHEDULE (Recurring Plans Resolved + One-off Task Time Blocks) */}
          {activeTab === "daily" && (
            loading ? (
              <div className="flex h-32 items-center justify-center text-tx-tertiary">
                <Loader2 size={20} className="animate-spin text-accent-primary" />
              </div>
            ) : (
              <div className="space-y-5">
                {/* Recurring Schedule Section */}
                <div className="rounded-2xl border border-app-border/80 bg-app-bg/70 p-4 space-y-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-tx-primary">
                          {t("tasks.schedulePlans.scheduleItemsTitle")}
                        </h3>
                        {scheduleSlots.length > 0 && (
                          <span className="rounded-full bg-accent-primary/12 px-2.5 py-0.5 font-mono text-[11px] font-medium text-accent-primary">
                            {t("tasks.schedulePlans.completedProgress", {
                              done: completedSlotCount,
                              total: scheduleSlots.length,
                            })}
                          </span>
                        )}
                      </div>
                      {daySchedule && daySchedule.activePlans.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="text-[11px] text-tx-tertiary">
                            {t("tasks.schedulePlans.activePlansTitle")}:
                          </span>
                          {daySchedule.activePlans.map((plan) => (
                            <span
                              key={plan.id}
                              className="inline-flex items-center gap-1.5 rounded-full border border-app-border/80 bg-app-surface px-2.5 py-0.5 text-[11px] font-medium text-tx-primary"
                            >
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: plan.color }}
                              />
                              <span>{plan.name}</span>
                              <span className="text-[10px] text-tx-tertiary">
                                {t(`tasks.schedulePlans.types.${plan.scheduleType}`)}
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                      {daySchedule && daySchedule.overriddenPlans.length > 0 && (
                        <p className="text-[11px] text-tx-tertiary">
                          {t("tasks.schedulePlans.overriddenHint", {
                            names: daySchedule.overriddenPlans.map((p) => p.name).join("、"),
                          })}
                        </p>
                      )}
                    </div>

                    {scheduleSlots.length > 0 && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleMaterialize()}
                          disabled={materializingKey !== null}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-surface px-3 py-1.5 text-xs font-medium text-tx-primary transition-all hover:border-accent-primary/40 hover:text-accent-primary active:scale-[0.98] disabled:opacity-50"
                        >
                          {materializingKey === "__all__" ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <ListPlus size={13} />
                          )}
                          <span>{t("tasks.schedulePlans.materializeAll")}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {scheduleSlots.length > 0 && (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-app-border/70">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-indigo-500 transition-[width] duration-300"
                        style={{ width: `${scheduleProgress}%` }}
                      />
                    </div>
                  )}

                  {scheduleConflictKeys.size > 0 && (
                    <p className="flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                      <AlertTriangle size={12} />
                      <span>{t("tasks.schedulePlans.conflictHint")}</span>
                    </p>
                  )}

                  {scheduleSlots.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-app-border bg-app-surface/70 px-4 py-6 text-center space-y-3">
                      <Calendar size={22} className="mx-auto text-cyan-500/80" />
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-tx-primary">
                          {t("tasks.schedulePlans.noMatchedPlans")}
                        </p>
                        <p className="mx-auto max-w-md text-xs text-tx-tertiary">
                          {t("tasks.schedulePlans.noMatchedPlansHint")}
                        </p>
                      </div>
                      <div className="pt-1">
                        <p className="mb-2 text-[11px] text-tx-tertiary">
                          {t("tasks.schedulePlans.quickCreatePreset")}
                        </p>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          {presets.map((preset) => (
                            <button
                              key={preset.key}
                              type="button"
                              disabled={savingPlan}
                              onClick={() => void handleCreatePreset(preset.input)}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-bg px-3 py-1.5 text-xs font-medium text-tx-primary transition-all hover:border-accent-primary/40 hover:text-accent-primary active:scale-[0.98] disabled:opacity-50"
                            >
                              {renderPresetIcon(preset, 12)}
                              <span>{getPresetLabel(preset.key)}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {scheduleSlots.map((slot) => {
                        const slotKey = `${slot.planId}:${slot.id}`;
                        const duration = slotDurationMinutes(slot);
                        const conflicted = scheduleConflictKeys.has(slotKey);
                        const toggling = togglingSlotKey === slotKey;
                        const materializing = materializingKey === slotKey;
                        const isEditingSlot = editingSlotKey === slotKey;
                        return (
                          <div
                            key={slotKey}
                            data-schedule-slot-key={slotKey}
                            onContextMenu={(event) => {
                              if (isEditingSlot) return;
                              event.preventDefault();
                              setSlotContextMenu({
                                slot,
                                x: event.clientX,
                                y: event.clientY,
                              });
                            }}
                            onDoubleClick={() => {
                              if (!isEditingSlot) beginEditSlot(slot);
                            }}
                            className={cn(
                              "group rounded-xl border bg-app-surface px-3.5 py-2.5 transition-all hover:border-accent-primary/35",
                              conflicted ? "border-amber-400/70" : "border-app-border/80",
                              slot.completed && !isEditingSlot ? "opacity-65" : "",
                            )}
                          >
                            {isEditingSlot ? (
                              <div className="space-y-2.5">
                                <div className="flex items-center justify-between gap-2 text-[11px] text-tx-tertiary">
                                  <span>
                                    {t("tasks.schedulePlans.editSlotHint", { name: slot.planName })}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => openParentPlanEditor(slot.planId)}
                                    className="shrink-0 font-medium text-accent-primary hover:underline"
                                  >
                                    {t("tasks.schedulePlans.editParentPlan")}
                                  </button>
                                </div>
                                {slotEditError && (
                                  <p role="alert" className="text-xs text-red-500">
                                    {slotEditError}
                                  </p>
                                )}
                                <div className="grid gap-2 sm:grid-cols-[110px_110px_1fr_92px] sm:items-end">
                                  <label className="block">
                                    <span className="mb-1 block text-[10px] text-tx-tertiary">
                                      {t("tasks.schedulePlans.fields.startTime")}
                                    </span>
                                    <input
                                      type="time"
                                      aria-label={t("tasks.schedulePlans.fields.startTime")}
                                      value={slotEditDraft.startTime}
                                      onChange={(e) =>
                                        setSlotEditDraft((prev) => ({ ...prev, startTime: e.target.value }))
                                      }
                                      className="w-full rounded-lg border border-app-border bg-app-bg px-2 py-1.5 font-mono text-xs text-tx-primary outline-none focus:border-accent-primary"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="mb-1 block text-[10px] text-tx-tertiary">
                                      {t("tasks.schedulePlans.fields.endTime")}
                                    </span>
                                    <input
                                      type="time"
                                      aria-label={t("tasks.schedulePlans.fields.endTime")}
                                      value={slotEditDraft.endTime}
                                      onChange={(e) =>
                                        setSlotEditDraft((prev) => ({ ...prev, endTime: e.target.value }))
                                      }
                                      className="w-full rounded-lg border border-app-border bg-app-bg px-2 py-1.5 font-mono text-xs text-tx-primary outline-none focus:border-accent-primary"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="mb-1 block text-[10px] text-tx-tertiary">
                                      {t("tasks.schedulePlans.fields.slotTitle")}
                                    </span>
                                    <input
                                      type="text"
                                      maxLength={200}
                                      aria-label={t("tasks.schedulePlans.fields.slotTitle")}
                                      value={slotEditDraft.title}
                                      onChange={(e) =>
                                        setSlotEditDraft((prev) => ({ ...prev, title: e.target.value }))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          void saveSlotEdit(slot);
                                        } else if (e.key === "Escape") {
                                          cancelEditSlot();
                                        }
                                      }}
                                      className="w-full rounded-lg border border-app-border bg-app-bg px-2.5 py-1.5 text-xs text-tx-primary outline-none focus:border-accent-primary"
                                    />
                                  </label>
                                  <label className="block">
                                    <span className="mb-1 block text-[10px] text-tx-tertiary">
                                      {t("tasks.schedulePlans.fields.slotPriority")}
                                    </span>
                                    <select
                                      aria-label={t("tasks.schedulePlans.fields.slotPriority")}
                                      value={slotEditDraft.priority}
                                      onChange={(e) =>
                                        setSlotEditDraft((prev) => ({
                                          ...prev,
                                          priority: Number(e.target.value) as 1 | 2 | 3,
                                        }))
                                      }
                                      className="w-full rounded-lg border border-app-border bg-app-bg px-2 py-1.5 text-xs text-tx-primary outline-none"
                                    >
                                      <option value={3}>{t("tasks.high")}</option>
                                      <option value={2}>{t("tasks.medium")}</option>
                                      <option value={1}>{t("tasks.low")}</option>
                                    </select>
                                  </label>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <input
                                    type="text"
                                    maxLength={1000}
                                    aria-label={t("tasks.schedulePlans.fields.slotNote")}
                                    value={slotEditDraft.note}
                                    onChange={(e) =>
                                      setSlotEditDraft((prev) => ({ ...prev, note: e.target.value }))
                                    }
                                    placeholder={t("tasks.schedulePlans.fields.slotNotePlaceholder")}
                                    className="min-w-[180px] flex-1 rounded-lg border border-app-border/80 bg-app-bg px-2.5 py-1.5 text-xs text-tx-secondary outline-none focus:border-accent-primary"
                                  />
                                  <div className="ml-auto flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={cancelEditSlot}
                                      disabled={savingSlot}
                                      className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs text-tx-secondary hover:bg-app-hover"
                                    >
                                      <X size={12} />
                                      <span>{labels.cancel}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void saveSlotEdit(slot)}
                                      disabled={savingSlot}
                                      className="inline-flex items-center gap-1 rounded-lg bg-accent-primary px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                                    >
                                      {savingSlot ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
                                      <span>{labels.save}</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-start gap-3">
                                <button
                                  type="button"
                                  onClick={() => void handleToggleSlotComplete(slot)}
                                  disabled={toggling}
                                  aria-label={slot.title}
                                  className={cn(
                                    "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-all active:scale-90",
                                    slot.completed
                                      ? "border-emerald-500 bg-emerald-500 text-white"
                                      : "border-tx-tertiary/60 hover:border-emerald-500",
                                  )}
                                >
                                  {toggling ? (
                                    <Loader2 size={11} className="animate-spin" />
                                  ) : slot.completed ? (
                                    <Check size={12} strokeWidth={3} />
                                  ) : null}
                                </button>

                                <div className="w-[120px] shrink-0">
                                  <div className="font-mono text-sm font-semibold tabular-nums text-tx-primary">
                                    {slot.startTime}
                                  </div>
                                  <div className="whitespace-nowrap font-mono text-[10px] tabular-nums text-tx-tertiary">
                                    {slot.endTime
                                      ? `${slot.endTime} · ${formatMinutes(duration, displayLocale)}`
                                      : t("tasks.schedulePlans.timePoint")}
                                  </div>
                                </div>

                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span
                                      className={cn(
                                        "text-sm font-medium text-tx-primary",
                                        slot.completed ? "line-through text-tx-tertiary" : "",
                                      )}
                                    >
                                      {slot.title}
                                    </span>
                                    <span
                                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                                      style={{
                                        backgroundColor: `${slot.planColor}1a`,
                                        color: slot.planColor,
                                      }}
                                    >
                                      {slot.planName}
                                    </span>
                                    {slot.priority === 3 && (
                                      <span className="rounded-full bg-red-500/10 px-1.5 py-0.5 text-[10px] font-medium text-red-500">
                                        {t("tasks.high")}
                                      </span>
                                    )}
                                    {conflicted && (
                                      <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                                        {labels.conflicts}
                                      </span>
                                    )}
                                  </div>
                                  {slot.note && (
                                    <p className="mt-0.5 text-xs text-tx-tertiary">{slot.note}</p>
                                  )}
                                </div>

                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleMaterialize({ planId: slot.planId, slotId: slot.id })
                                    }
                                    disabled={materializingKey !== null}
                                    title={t("tasks.schedulePlans.materializeOne")}
                                    aria-label={t("tasks.schedulePlans.materializeOne")}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-transparent px-2 py-1 text-[11px] text-tx-tertiary transition-colors hover:border-app-border hover:bg-app-hover hover:text-accent-primary sm:opacity-75 sm:group-hover:opacity-100"
                                  >
                                    {materializing ? (
                                      <Loader2 size={12} className="animate-spin" />
                                    ) : (
                                      <ListPlus size={12} />
                                    )}
                                    <span className="hidden md:inline">
                                      {t("tasks.schedulePlans.materializeOne")}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => beginEditSlot(slot)}
                                    title={t("tasks.schedulePlans.editSlot")}
                                    aria-label={t("tasks.schedulePlans.editSlot")}
                                    className="rounded-lg p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-accent-primary sm:opacity-75 sm:group-hover:opacity-100"
                                  >
                                    <Pencil size={13} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteSlot(slot)}
                                    title={t("tasks.schedulePlans.deleteSlot")}
                                    aria-label={t("tasks.schedulePlans.deleteSlot")}
                                    className="rounded-lg p-1.5 text-tx-tertiary transition-colors hover:bg-red-500/10 hover:text-red-500 sm:opacity-75 sm:group-hover:opacity-100"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* One-off Task Time Blocks Section (preserved existing capabilities) */}
                <div className="space-y-2.5">
                  <div>
                    <h3 className="text-sm font-semibold text-tx-primary">
                      {t("tasks.schedulePlans.singleDayBlocksTitle")}
                    </h3>
                    <p className="text-[11px] text-tx-tertiary">
                      {t("tasks.schedulePlans.singleDayBlocksHint")}
                    </p>
                  </div>

                  <div className="grid gap-4 xl:grid-cols-[minmax(280px,380px)_1fr]">
                    <div className="rounded-xl border border-app-border bg-app-bg p-3">
                      <div className="space-y-3">
                        <label className="block">
                          <span className="mb-1 block text-[11px] font-medium text-tx-tertiary">{labels.task}</span>
                          <select
                            value={selectedTaskId}
                            onChange={(event) => chooseTask(event.target.value)}
                            className="w-full rounded-lg border border-app-border bg-app-surface px-3 py-2 text-sm text-tx-primary outline-none focus:border-accent-primary"
                          >
                            <option value="">{availableTasks.length ? labels.chooseTask : labels.noTasks}</option>
                            {availableTasks.map((task) => (
                              <option key={task.id} value={task.id}>
                                {task.priority === 3 ? "● " : task.priority === 2 ? "• " : ""}
                                {task.title}
                              </option>
                            ))}
                          </select>
                        </label>

                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <span className="text-[11px] font-medium text-tx-tertiary">{labels.estimate}</span>
                            {selectedTask?.estimatedMinutes ? (
                              <button
                                type="button"
                                onClick={() => void setEstimate(null)}
                                className="flex items-center gap-1 text-[10px] text-tx-tertiary hover:text-accent-danger"
                              >
                                <X size={10} /> {labels.clearEstimate}
                              </button>
                            ) : null}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {ESTIMATE_PRESETS.map((minutes) => (
                              <button
                                key={minutes}
                                type="button"
                                disabled={!selectedTaskId}
                                onClick={() => void setEstimate(minutes)}
                                className={cn(
                                  "rounded-full border px-2 py-1 text-[11px] transition-colors disabled:opacity-40",
                                  selectedTask?.estimatedMinutes === minutes
                                    ? "border-accent-primary bg-accent-primary/10 text-accent-primary"
                                    : "border-app-border text-tx-secondary hover:border-accent-primary/40",
                                )}
                              >
                                {formatMinutes(minutes, displayLocale)}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <label>
                            <span className="mb-1 block text-[11px] font-medium text-tx-tertiary">{labels.start}</span>
                            <input
                              type="time"
                              value={startTime}
                              onChange={(event) => setStartTime(event.target.value)}
                              className="w-full rounded-lg border border-app-border bg-app-surface px-3 py-2 text-sm text-tx-primary outline-none focus:border-accent-primary"
                            />
                          </label>
                          <label>
                            <span className="mb-1 block text-[11px] font-medium text-tx-tertiary">{labels.duration}</span>
                            <select
                              value={durationMinutes}
                              onChange={(event) => setDurationMinutes(Number(event.target.value))}
                              className="w-full rounded-lg border border-app-border bg-app-surface px-3 py-2 text-sm text-tx-primary outline-none focus:border-accent-primary"
                            >
                              {[15, 30, 45, 60, 90, 120, 180, 240].map((minutes) => (
                                <option key={minutes} value={minutes}>
                                  {formatMinutes(minutes, displayLocale)}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <button
                          type="button"
                          onClick={() => void addBlock()}
                          disabled={!selectedTaskId || saving}
                          className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent-primary px-3 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                        >
                          {saving ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                          {labels.add}
                        </button>
                      </div>
                    </div>

                    <div className="min-w-0 rounded-xl border border-app-border bg-app-bg">
                      <div className="border-b border-app-border px-3 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h4 className="text-sm font-semibold text-tx-primary">{labels.scheduled}</h4>
                            <p className="text-[10px] text-tx-tertiary">
                              {formatMinutes(blockMinutes, displayLocale)} · {blocks.length}{" "}
                              {t("editorTaskAudit.taskTimePlanner1")}
                              {occupied !== blockMinutes
                                ? ` · ${t("taskUiAudit.occupied")} ${formatMinutes(occupied, displayLocale)}`
                                : ""}
                            </p>
                          </div>
                          <div className="w-32">
                            <div className="mb-1 flex justify-between text-[9px] text-tx-tertiary">
                              <span>0h</span>
                              <span>8h</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-app-border">
                              <div
                                className={cn(
                                  "h-full rounded-full",
                                  totalMinutes > DAY_CAPACITY_MINUTES ? "bg-red-500" : "bg-accent-primary",
                                )}
                                style={{ width: `${capacityPercent}%` }}
                              />
                            </div>
                          </div>
                        </div>
                        {totalMinutes > DAY_CAPACITY_MINUTES && (
                          <p className="mt-2 flex items-center gap-1 text-[10px] text-red-500">
                            <AlertTriangle size={11} />
                            {labels.overCapacity}
                          </p>
                        )}
                        {conflictIds.size > 0 && (
                          <p className="mt-1 flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400">
                            <AlertTriangle size={11} />
                            {labels.conflictHint}
                          </p>
                        )}
                      </div>

                      <div className="max-h-[320px] space-y-2 overflow-y-auto p-3">
                        {blocks.length === 0 ? (
                          <div className="flex h-28 flex-col items-center justify-center gap-2 text-tx-tertiary">
                            <Clock3 size={20} />
                            <span className="text-xs">{labels.noBlocks}</span>
                          </div>
                        ) : (
                          blocks.map((block) => {
                            const duration = minutesBetween(block.startAt, block.endAt);
                            const isEditing = editingId === block.id;
                            const conflicted = conflictIds.has(block.id);
                            return (
                              <div
                                key={block.id}
                                className={cn(
                                  "rounded-lg border bg-app-surface p-3",
                                  conflicted ? "border-amber-400/60" : "border-app-border",
                                  block.isCompleted ? "opacity-60" : "",
                                )}
                              >
                                {isEditing ? (
                                  <div className="grid gap-2 sm:grid-cols-[110px_130px_1fr] sm:items-end">
                                    <label>
                                      <span className="mb-1 block text-[10px] text-tx-tertiary">{labels.start}</span>
                                      <input
                                        type="time"
                                        value={editStartTime}
                                        onChange={(event) => setEditStartTime(event.target.value)}
                                        className="w-full rounded-md border border-app-border bg-app-bg px-2 py-1.5 text-xs text-tx-primary outline-none"
                                      />
                                    </label>
                                    <label>
                                      <span className="mb-1 block text-[10px] text-tx-tertiary">{labels.duration}</span>
                                      <select
                                        value={editDurationMinutes}
                                        onChange={(event) => setEditDurationMinutes(Number(event.target.value))}
                                        className="w-full rounded-md border border-app-border bg-app-bg px-2 py-1.5 text-xs text-tx-primary outline-none"
                                      >
                                        {[15, 30, 45, 60, 90, 120, 180, 240].map((minutes) => (
                                          <option key={minutes} value={minutes}>
                                            {formatMinutes(minutes, displayLocale)}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                    <div className="flex justify-end gap-1">
                                      <button
                                        type="button"
                                        onClick={() => setEditingId(null)}
                                        className="flex items-center gap-1 rounded-md px-2 py-1.5 text-[11px] text-tx-secondary hover:bg-app-hover"
                                      >
                                        <X size={12} />
                                        {labels.cancel}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void saveEdit(block)}
                                        className="flex items-center gap-1 rounded-md bg-accent-primary px-2 py-1.5 text-[11px] text-white"
                                      >
                                        <Save size={12} />
                                        {labels.save}
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="flex items-start gap-3">
                                    <div className="w-[92px] shrink-0">
                                      <div className="text-sm font-semibold text-tx-primary">{timeText(block.startAt)}</div>
                                      <div className="text-[10px] text-tx-tertiary">
                                        {timeText(block.endAt)} · {formatMinutes(duration, displayLocale)}
                                      </div>
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <div
                                        className={cn(
                                          "truncate text-sm text-tx-primary",
                                          block.isCompleted ? "line-through" : "",
                                        )}
                                      >
                                        {block.taskTitle}
                                      </div>
                                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-tx-tertiary">
                                        {block.estimatedMinutes ? (
                                          <span>
                                            {labels.estimate} {formatMinutes(block.estimatedMinutes, displayLocale)}
                                          </span>
                                        ) : null}
                                        {block.isCompleted ? <span>{labels.completed}</span> : null}
                                        {conflicted ? (
                                          <span className="text-amber-600 dark:text-amber-400">{labels.conflicts}</span>
                                        ) : null}
                                      </div>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => beginEdit(block)}
                                        title={labels.edit}
                                        className="rounded-md p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-accent-primary"
                                      >
                                        <Pencil size={13} />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void removeBlock(block.id)}
                                        title={labels.delete}
                                        className="rounded-md p-1.5 text-tx-tertiary hover:bg-red-500/10 hover:text-red-500"
                                      >
                                        <Trash2 size={13} />
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )
          )}

          {/* TAB 2: RECURRING SCHEDULE PLANS MANAGEMENT */}
          {activeTab === "plans" && (
            <div className="space-y-4">
              {plans.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-app-border bg-app-bg/60 px-5 py-8 text-center space-y-3">
                  <Layers size={24} className="mx-auto text-accent-primary/80" />
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-tx-primary">
                      {t("tasks.schedulePlans.emptyPlans")}
                    </p>
                    <p className="mx-auto max-w-lg text-xs text-tx-tertiary">
                      {t("tasks.schedulePlans.emptyPlansHint")}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                    {presets.map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        disabled={savingPlan}
                        onClick={() => void handleCreatePreset(preset.input)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-surface px-3 py-2 text-xs font-medium text-tx-primary transition-all hover:border-accent-primary/40 hover:text-accent-primary active:scale-[0.98] disabled:opacity-50"
                      >
                        {renderPresetIcon(preset, 13)}
                        <span>{getPresetLabel(preset.key)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-app-border/80 bg-app-bg/70 px-3 py-2">
                    <span className="text-[11px] font-medium text-tx-tertiary">
                      {t("tasks.schedulePlans.quickAddPresetBar")}
                    </span>
                    {presets.map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        disabled={savingPlan}
                        onClick={() => void handleCreatePreset(preset.input)}
                        className="inline-flex items-center gap-1 rounded-lg border border-app-border bg-app-surface px-2.5 py-1 text-[11px] font-medium text-tx-secondary transition-colors hover:border-accent-primary/40 hover:text-accent-primary disabled:opacity-50"
                      >
                        {renderPresetIcon(preset, 11)}
                        <span>{getPresetLabel(preset.key)}</span>
                      </button>
                    ))}
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                  {plans.map((plan) => (
                    <div
                      key={plan.id}
                      className={cn(
                        "flex flex-col justify-between rounded-2xl border bg-app-bg p-4 transition-all hover:border-accent-primary/35",
                        plan.enabled ? "border-app-border" : "border-app-border/60 opacity-70",
                      )}
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-3 w-3 shrink-0 rounded-full"
                              style={{ backgroundColor: plan.color }}
                            />
                            <h4 className="truncate text-sm font-semibold text-tx-primary">{plan.name}</h4>
                            {!plan.enabled && (
                              <span className="rounded-full bg-app-hover px-2 py-0.5 text-[10px] text-tx-tertiary">
                                {t("tasks.schedulePlans.disabledBadge")}
                              </span>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleTogglePlanEnabled(plan)}
                              title={
                                plan.enabled
                                  ? t("tasks.schedulePlans.disablePlan")
                                  : t("tasks.schedulePlans.enablePlan")
                              }
                              className="rounded-lg p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                            >
                              {plan.enabled ? <Pause size={13} /> : <Play size={13} />}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingPlan(plan);
                                setEditorOpen(true);
                              }}
                              title={t("tasks.schedulePlans.editPlan")}
                              className="rounded-lg p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-accent-primary"
                            >
                              <Pencil size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDuplicatePlan(plan)}
                              title={t("tasks.schedulePlans.duplicatePlan")}
                              className="rounded-lg p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                            >
                              <Copy size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeletePlan(plan)}
                              title={t("tasks.schedulePlans.deletePlan")}
                              className="rounded-lg p-1.5 text-tx-tertiary hover:bg-red-500/10 hover:text-red-500"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span
                            className="rounded-full px-2 py-0.5 font-medium"
                            style={{ backgroundColor: `${plan.color}1a`, color: plan.color }}
                          >
                            {t(`tasks.schedulePlans.types.${plan.scheduleType as SchedulePlanType}`)}
                          </span>
                          <span className="rounded-full bg-app-surface px-2 py-0.5 text-tx-secondary">
                            {formatScheduleRuleSummary(plan, ruleSummaryLabels)}
                          </span>
                          <span className="rounded-full bg-app-surface px-2 py-0.5 font-mono text-[10px] text-tx-tertiary">
                            {plan.applyMode === "replace"
                              ? t("tasks.schedulePlans.fields.applyReplace")
                              : t("tasks.schedulePlans.fields.applyMerge")}
                            {" · P"}
                            {plan.priority}
                          </span>
                        </div>

                        {plan.description && (
                          <p className="text-xs text-tx-tertiary">{plan.description}</p>
                        )}

                        <div className="space-y-1 pt-1">
                          {plan.slots.slice(0, 5).map((slot) => (
                            <div
                              key={slot.id}
                              className="flex items-center gap-2 rounded-lg bg-app-surface/90 px-2.5 py-1.5 text-xs"
                            >
                              <span className="w-[82px] shrink-0 font-mono text-[11px] tabular-nums text-tx-tertiary">
                                {slot.startTime}
                                {slot.endTime ? `-${slot.endTime}` : ""}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-tx-primary">{slot.title}</span>
                            </div>
                          ))}
                          {plan.slots.length > 5 && (
                            <p className="px-1 text-[11px] text-tx-tertiary">
                              +{plan.slots.length - 5} ·{" "}
                              {t("tasks.schedulePlans.slotCount", { count: plan.slots.length })}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: MONTH DISTRIBUTION MAP */}
          {activeTab === "month" && (
            <div className="space-y-3">
              <p className="text-xs text-tx-tertiary">{t("tasks.schedulePlans.monthClickHint")}</p>
              {monthLoading ? (
                <div className="flex h-40 items-center justify-center text-tx-tertiary">
                  <Loader2 size={20} className="animate-spin text-accent-primary" />
                </div>
              ) : (
                <div className="overflow-hidden rounded-2xl border border-app-border bg-app-bg">
                  <div className="grid grid-cols-7 border-b border-app-border bg-app-surface/80">
                    {monthWeekdayHeaders.map((label) => (
                      <div
                        key={label}
                        className="py-2 text-center text-[11px] font-semibold text-tx-tertiary"
                      >
                        {label}
                      </div>
                    ))}
                  </div>
                  <div className="grid grid-cols-7">
                    {monthGridCells.map((cell, index) => {
                      if (!cell) {
                        return (
                          <div
                            key={`blank-${index}`}
                            className="min-h-[76px] border-b border-r border-app-border/50 bg-app-bg/40"
                          />
                        );
                      }
                      const dayNum = Number(cell.date.slice(8, 10));
                      const isSelected = cell.date === dateKey;
                      const isTodayCell = cell.date === formatLocalDateKey();
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          onClick={() => {
                            setDateKey(cell.date);
                            setActiveTab("daily");
                          }}
                          className={cn(
                            "flex min-h-[76px] flex-col items-start gap-1 border-b border-r border-app-border/50 p-1.5 text-left transition-colors hover:bg-app-hover/70",
                            isSelected ? "bg-accent-primary/8 ring-1 ring-inset ring-accent-primary/40" : "",
                          )}
                        >
                          <div className="flex w-full items-center justify-between">
                            <span
                              className={cn(
                                "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 font-mono text-[11px] font-medium tabular-nums",
                                isTodayCell
                                  ? "bg-accent-primary text-white"
                                  : "text-tx-primary",
                              )}
                            >
                              {dayNum}
                            </span>
                            {cell.slotCount > 0 && (
                              <span className="font-mono text-[10px] text-tx-tertiary">
                                {cell.slotCount}
                              </span>
                            )}
                          </div>
                          <div className="flex w-full flex-col gap-0.5 overflow-hidden">
                            {cell.activePlans.length === 0 ? (
                              <span className="truncate text-[10px] text-tx-tertiary/60">
                                {t("tasks.schedulePlans.monthEmptyDay")}
                              </span>
                            ) : (
                              cell.activePlans.slice(0, 2).map((plan) => (
                                <span
                                  key={plan.id}
                                  className="truncate rounded px-1 py-0.5 text-[10px] font-medium leading-tight"
                                  style={{
                                    backgroundColor: `${plan.color}1c`,
                                    color: plan.color,
                                  }}
                                >
                                  {plan.name}
                                </span>
                              ))
                            )}
                            {cell.activePlans.length > 2 && (
                              <span className="text-[9px] text-tx-tertiary">
                                +{cell.activePlans.length - 2}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <TaskSchedulePlanEditor
        open={editorOpen}
        initialPlan={editingPlan}
        saving={savingPlan}
        onClose={() => {
          setEditorOpen(false);
          setEditingPlan(null);
        }}
        onSubmit={handleSavePlan}
      />

      {slotContextMenu &&
        createPortal(
          <div
            ref={slotContextMenuRef}
            role="menu"
            data-schedule-slot-context-menu=""
            style={{
              left: Math.max(8, Math.min(slotContextMenu.x, (typeof window !== "undefined" ? window.innerWidth : 1024) - 224)),
              top: Math.max(8, Math.min(slotContextMenu.y, (typeof window !== "undefined" ? window.innerHeight : 768) - 280)),
            }}
            className="fixed z-[10000] w-52 rounded-2xl border border-app-border/80 bg-app-elevated/95 p-1.5 shadow-2xl backdrop-blur-xl"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = slotContextMenu.slot;
                setSlotContextMenu(null);
                void handleToggleSlotComplete(target);
              }}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-tx-primary transition-colors hover:bg-app-hover"
            >
              <Check size={13} className="text-emerald-500" />
              <span>
                {slotContextMenu.slot.completed
                  ? t("tasks.schedulePlans.markIncomplete")
                  : t("tasks.schedulePlans.markComplete")}
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => beginEditSlot(slotContextMenu.slot)}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-tx-primary transition-colors hover:bg-app-hover"
            >
              <Pencil size={13} className="text-accent-primary" />
              <span>{t("tasks.schedulePlans.editSlot")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => openParentPlanEditor(slotContextMenu.slot.planId)}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-tx-primary transition-colors hover:bg-app-hover"
            >
              <Layers size={13} className="text-tx-tertiary" />
              <span>{t("tasks.schedulePlans.editParentPlan")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => void handleDuplicateSlot(slotContextMenu.slot)}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-tx-primary transition-colors hover:bg-app-hover"
            >
              <Copy size={13} className="text-tx-tertiary" />
              <span>{t("tasks.schedulePlans.duplicateSlot")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = slotContextMenu.slot;
                setSlotContextMenu(null);
                void handleMaterialize({ planId: target.planId, slotId: target.id });
              }}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-tx-primary transition-colors hover:bg-app-hover"
            >
              <ListPlus size={13} className="text-sky-500" />
              <span>{t("tasks.schedulePlans.materializeOne")}</span>
            </button>
            <div className="my-1 border-t border-app-border/70" />
            <button
              type="button"
              role="menuitem"
              onClick={() => void handleDeleteSlot(slotContextMenu.slot)}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs text-red-500 transition-colors hover:bg-red-500/10"
            >
              <Trash2 size={13} />
              <span>{t("tasks.schedulePlans.deleteSlot")}</span>
            </button>
          </div>,
          document.body,
        )}
    </section>
  );
}
