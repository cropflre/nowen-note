import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMobileLiteMode } from "@/hooks/useMobileLiteMode";
import {
  Bookmark,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  Circle,
  Filter,
  Flag,
  FolderOpen,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { Task, TaskProject } from "@/types";
import {
  createTaskLabel,
  createTaskSavedView,
  deleteTaskLabel,
  deleteTaskSavedView,
  EMPTY_TASK_SAVED_VIEW_FILTERS,
  getTaskMetadata,
  setTaskLabels,
  updateTaskLabel,
  updateTaskSavedView,
  type TaskLabel,
  type TaskMetadataDue,
  type TaskMetadataSnapshot,
  type TaskMetadataStatus,
  type TaskSavedViewFilters,
} from "@/lib/taskMetadataApi";
import {
  countTaskSavedViewFilters,
  filterTasksBySavedView,
  hasTaskSavedViewFilters,
} from "./taskSavedViewFilter";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

const COLORS = [
  "#6366f1",
  "#ef4444",
  "#f59e0b",
  "#10b981",
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#6b7280",
];

function emptyFilters(): TaskSavedViewFilters {
  return {
    ...EMPTY_TASK_SAVED_VIEW_FILTERS,
    labelIds: [],
    priorities: [],
    statuses: [],
  };
}

function emptySnapshot(): TaskMetadataSnapshot {
  return { workspaceId: "personal", labels: [], assignments: {}, views: [] };
}

function sortTasks(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    if (a.isCompleted !== b.isCompleted) return a.isCompleted - b.isCompleted;
    if (a.priority !== b.priority) return b.priority - a.priority;
    const aDate = a.dueAt || a.dueDate || "9999-12-31";
    const bDate = b.dueAt || b.dueDate || "9999-12-31";
    return aDate.localeCompare(bDate) || a.sortOrder - b.sortOrder;
  });
}

function taskDate(task: Task): string {
  return (task.dueAt || task.dueDate || "").slice(0, 16).replace("T", " ");
}

function Dialog({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-4"
      onMouseDown={onClose}
    >
      <MobileBackClose onBack={onClose} />
      <div
        className="max-h-[86vh] w-full max-w-2xl overflow-hidden rounded-xl border border-app-border bg-app-surface shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export function TaskMetadataWorkspace({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const copy = useMemo(() => ({
    smart: t("taskUiAudit.taskMetadataWorkspace_smart"),
    filter: t("assetOrganization.filters"),
    saved: t("taskUiAudit.taskMetadataWorkspace_saved"),
    noSaved: t("taskUiAudit.taskMetadataWorkspace_noSaved"),
    labels: t("taskUiAudit.taskMetadataWorkspace_labels"),
    manageLabels: t("taskUiAudit.taskMetadataWorkspace_manageLabels"),
    assignLabels: t("taskUiAudit.taskMetadataWorkspace_assignLabels"),
    saveView: t("taskUiAudit.taskMetadataWorkspace_saveView"),
    saveAs: t("taskUiAudit.taskMetadataWorkspace_saveAs"),
    updateView: t("taskUiAudit.taskMetadataWorkspace_updateView"),
    clear: t("assetOrganization.clearFilters"),
    any: t("taskUiAudit.taskMetadataWorkspace_any"),
    all: t("taskUiAudit.taskMetadataWorkspace_all"),
    due: t("taskUiAudit.taskMetadataWorkspace_due"),
    project: t("tasks.report.fields.project"),
    keyword: t("taskUiAudit.taskMetadataWorkspace_keyword"),
    anyProject: t("taskUiAudit.taskMetadataWorkspace_anyProject"),
    noProject: t("taskUiAudit.taskMetadataWorkspace_noProject"),
    priority: t("tasks.report.fields.priority"),
    status: t("userManagement.colStatus"),
    pending: t("taskUiAudit.taskMetadataWorkspace_pending"),
    today: t("finance.subscriptions.due.today"),
    week: t("tasks.next7Days"),
    overdue: t("tasks.overdue"),
    completed: t("taskTransfer.completed"),
    todo: t("tasks.statusTodo"),
    doing: t("taskUiAudit.taskMetadataWorkspace_doing"),
    blocked: t("tasks.statusBlocked"),
    done: t("tasks.statusDone"),
    high: t("tasks.high"),
    medium: t("tiptap.tableWidthMedium"),
    low: t("tasks.low"),
    results: t("taskUiAudit.taskMetadataWorkspace_results"),
    noResults: t("taskUiAudit.taskMetadataWorkspace_noResults"),
    normal: t("taskUiAudit.taskMetadataWorkspace_normal"),
    newLabel: t("taskUiAudit.taskMetadataWorkspace_newLabel"),
    labelName: t("taskUiAudit.taskMetadataWorkspace_labelName"),
    viewName: t("taskUiAudit.taskMetadataWorkspace_viewName"),
    taskSearch: t("taskUiAudit.taskMetadataWorkspace_taskSearch"),
    create: t("userManagement.create"),
    save: t("common.save"),
    cancel: t("taskTransfer.cancel"),
    close: t("remainingAiUi.close"),
    edit: t("userManagement.edit"),
    remove: t("pptEditor.delete"),
    loadFailed: t("taskUiAudit.taskMetadataWorkspace_loadFailed"),
    updateFailed: t("securitySettings.updateFailed"),
    workspaceHint: t("taskUiAudit.taskMetadataWorkspace_workspaceHint"),
  }), [t]);

  const [snapshot, setSnapshot] = useState<TaskMetadataSnapshot>(emptySnapshot);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<TaskProject[]>([]);
  const [filters, setFilters] = useState<TaskSavedViewFilters>(emptyFilters);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [loadingMetadata, setLoadingMetadata] = useState(true);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [labelDialog, setLabelDialog] = useState(false);
  const [assignDialog, setAssignDialog] = useState(false);
  const [viewDialog, setViewDialog] = useState(false);
  const [viewName, setViewName] = useState("");
  const [newLabelName, setNewLabelName] = useState("");
  const [newLabelColor, setNewLabelColor] = useState(COLORS[0]);
  const [editingLabel, setEditingLabel] = useState<TaskLabel | null>(null);
  const [editingName, setEditingName] = useState("");
  const [editingColor, setEditingColor] = useState(COLORS[0]);
  const [taskQuery, setTaskQuery] = useState("");
  const [assigningTaskId, setAssigningTaskId] = useState<string | null>(null);
  const metadataLoadGenerationRef = useRef(0);
  const tasksLoadGenerationRef = useRef(0);

  const smartActive = hasTaskSavedViewFilters(filters);
  const filterCount = countTaskSavedViewFilters(filters);

  const loadMetadata = useCallback(async () => {
    const generation = ++metadataLoadGenerationRef.current;
    setLoadingMetadata(true);
    try {
      const [metadata, projectRows] = await Promise.all([
        getTaskMetadata(),
        api.getTaskProjects(),
      ]);
      if (generation !== metadataLoadGenerationRef.current) return;
      setSnapshot(metadata);
      setProjects(projectRows);
    } catch (error) {
      if (generation !== metadataLoadGenerationRef.current) return;
      console.error("task metadata load failed", error);
      toast.error(copy.loadFailed);
    } finally {
      if (generation === metadataLoadGenerationRef.current) setLoadingMetadata(false);
    }
  }, [copy.loadFailed]);

  const loadTasks = useCallback(async () => {
    if (loadingTasks) return;
    const generation = ++tasksLoadGenerationRef.current;
    setLoadingTasks(true);
    try {
      const rows = await api.getTasks("all");
      if (generation !== tasksLoadGenerationRef.current) return;
      setTasks(rows);
      setTasksLoaded(true);
    } catch (error) {
      if (generation !== tasksLoadGenerationRef.current) return;
      console.error("task metadata task load failed", error);
      toast.error(copy.loadFailed);
      setTasksLoaded(true);
    } finally {
      if (generation === tasksLoadGenerationRef.current) setLoadingTasks(false);
    }
  }, [copy.loadFailed, loadingTasks]);

  useEffect(() => { void loadMetadata(); }, [loadMetadata]);
  useEffect(() => {
    const onWorkspaceChanged = () => {
      tasksLoadGenerationRef.current += 1;
      setSnapshot(emptySnapshot());
      setTasks([]);
      setProjects([]);
      setFilters(emptyFilters());
      setActiveViewId(null);
      setFilterOpen(false);
      setLabelDialog(false);
      setAssignDialog(false);
      setViewDialog(false);
      setTaskQuery("");
      setAssigningTaskId(null);
      setLoadingTasks(false);
      setTasksLoaded(false);
      void loadMetadata();
    };
    window.addEventListener("nowen:workspace-changed", onWorkspaceChanged);
    return () => window.removeEventListener("nowen:workspace-changed", onWorkspaceChanged);
  }, [loadMetadata]);
  useEffect(() => {
    if (smartActive && !tasksLoaded && !loadingTasks) void loadTasks();
  }, [loadTasks, loadingTasks, smartActive, tasksLoaded]);

  const labelMap = useMemo(
    () => new Map(snapshot.labels.map((label) => [label.id, label])),
    [snapshot.labels],
  );
  const projectMap = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const filteredTasks = useMemo(
    () => sortTasks(filterTasksBySavedView(tasks, filters, snapshot.assignments)),
    [filters, snapshot.assignments, tasks],
  );

  const patchFilters = (patch: Partial<TaskSavedViewFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
  };
  const toggleValue = <T,>(values: T[], value: T): T[] => (
    values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
  );

  const clearFilters = () => {
    setFilters(emptyFilters());
    setActiveViewId(null);
    setFilterOpen(false);
  };

  const applyView = (id: string) => {
    const view = snapshot.views.find((item) => item.id === id);
    if (!view) return;
    setFilters({
      ...view.filters,
      labelIds: [...view.filters.labelIds],
      priorities: [...view.filters.priorities],
      statuses: [...view.filters.statuses],
    });
    setActiveViewId(id);
    setFilterOpen(false);
  };

  const createLabel = async () => {
    if (!newLabelName.trim()) return;
    try {
      await createTaskLabel({ name: newLabelName, color: newLabelColor });
      setNewLabelName("");
      await loadMetadata();
    } catch (error) {
      toast.error((error as Error).message || copy.updateFailed);
    }
  };

  const saveLabel = async () => {
    if (!editingLabel || !editingName.trim()) return;
    try {
      await updateTaskLabel(editingLabel.id, { name: editingName, color: editingColor });
      setEditingLabel(null);
      await loadMetadata();
    } catch (error) {
      toast.error((error as Error).message || copy.updateFailed);
    }
  };

  const removeLabel = async (label: TaskLabel) => {
    const confirmed = window.confirm(
      t("taskUiAudit.deleteLabel", { name: label.name }),
    );
    if (!confirmed) return;
    try {
      await deleteTaskLabel(label.id);
      setFilters((current) => ({
        ...current,
        labelIds: current.labelIds.filter((id) => id !== label.id),
      }));
      await loadMetadata();
    } catch (error) {
      toast.error((error as Error).message || copy.updateFailed);
    }
  };

  const openAssignments = async (task?: Task) => {
    setAssignDialog(true);
    setTaskQuery(task?.title || "");
    if (!tasksLoaded) await loadTasks();
  };

  const toggleTaskLabel = async (taskId: string, labelId: string) => {
    if (assigningTaskId) return;
    const previous = snapshot.assignments[taskId] || [];
    const next = previous.includes(labelId)
      ? previous.filter((id) => id !== labelId)
      : [...previous, labelId];
    setAssigningTaskId(taskId);
    setSnapshot((current) => ({
      ...current,
      assignments: { ...current.assignments, [taskId]: next },
    }));
    try {
      await setTaskLabels(taskId, next);
      await loadMetadata();
    } catch (error) {
      setSnapshot((current) => ({
        ...current,
        assignments: { ...current.assignments, [taskId]: previous },
      }));
      toast.error((error as Error).message || copy.updateFailed);
    } finally {
      setAssigningTaskId(null);
    }
  };

  const createView = async () => {
    if (!viewName.trim() || !smartActive) return;
    try {
      const result = await createTaskSavedView({ name: viewName, filters });
      setViewName("");
      setViewDialog(false);
      await loadMetadata();
      setActiveViewId(result.view.id);
    } catch (error) {
      toast.error((error as Error).message || copy.updateFailed);
    }
  };

  const updateView = async () => {
    if (!activeViewId) return;
    try {
      await updateTaskSavedView(activeViewId, { filters });
      await loadMetadata();
    } catch (error) {
      toast.error((error as Error).message || copy.updateFailed);
    }
  };

  const removeView = async (id: string) => {
    const view = snapshot.views.find((item) => item.id === id);
    const confirmed = window.confirm(
      t("taskUiAudit.deleteView", { name: view?.name || "" }),
    );
    if (!confirmed) return;
    try {
      await deleteTaskSavedView(id);
      if (activeViewId === id) clearFilters();
      await loadMetadata();
    } catch (error) {
      toast.error((error as Error).message || copy.updateFailed);
    }
  };

  const toggleComplete = async (task: Task) => {
    try {
      const result = await api.updateTask(task.id, {
        isCompleted: task.isCompleted === 1 ? 0 : 1,
      });
      setTasks((current) => current.map((item) => item.id === task.id ? result.task : item));
    } catch (error) {
      toast.error((error as Error).message || copy.updateFailed);
    }
  };

  const visibleAssignmentTasks = useMemo(() => {
    const query = taskQuery.trim().toLocaleLowerCase();
    return (query
      ? tasks.filter((task) => `${task.title}\n${task.description || ""}`.toLocaleLowerCase().includes(query))
      : tasks
    ).slice(0, 100);
  }, [taskQuery, tasks]);

  const dueOptions: Array<{ value: TaskMetadataDue; label: string }> = [
    { value: "all", label: t("common.all") },
    { value: "pending", label: copy.pending },
    { value: "today", label: copy.today },
    { value: "week", label: copy.week },
    { value: "overdue", label: copy.overdue },
    { value: "completed", label: copy.completed },
  ];
  const statusOptions: Array<{ value: TaskMetadataStatus; label: string }> = [
    { value: "todo", label: copy.todo },
    { value: "doing", label: copy.doing },
    { value: "blocked", label: copy.blocked },
    { value: "done", label: copy.done },
  ];

  const { active: mobileLiteActive, isMobileViewport } = useMobileLiteMode();
  const [mobileHeaderSlot, setMobileHeaderSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!isMobileViewport) {
      setMobileHeaderSlot(null);
      return;
    }
    const resolveSlot = () => {
      const slot = document.querySelector<HTMLElement>("[data-mobile-task-header-slot]");
      setMobileHeaderSlot((current) => (current === slot ? current : slot));
    };
    resolveSlot();
    const frame = window.requestAnimationFrame(resolveSlot);
    return () => window.cancelAnimationFrame(frame);
  }, [isMobileViewport, mobileLiteActive]);

  const dockedToMobileTopBar = isMobileViewport && mobileHeaderSlot !== null;
  const hideMobileBarRow = dockedToMobileTopBar && snapshot.views.length === 0;

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-app-bg">
      {dockedToMobileTopBar && createPortal(
        <>
          {smartActive && (
            <button
              type="button"
              onClick={clearFilters}
              className="flex h-10 w-10 items-center justify-center rounded-xl text-tx-tertiary active:bg-app-hover"
              title={copy.clear}
              aria-label={copy.clear}
            >
              <RotateCcw size={16} />
            </button>
          )}
          <button
            type="button"
            data-mobile-task-filter-trigger=""
            onClick={() => setFilterOpen((value) => !value)}
            className={cn(
              "relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors",
              filterOpen || smartActive
                ? "bg-accent-primary/10 text-accent-primary"
                : "text-tx-secondary active:bg-app-hover",
            )}
            title={copy.filter}
            aria-label={copy.filter}
            aria-expanded={filterOpen}
          >
            <Filter size={17} />
            {filterCount > 0 && (
              <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-primary px-1 text-[9px] font-medium leading-none text-white">
                {filterCount}
              </span>
            )}
          </button>
          <button
            type="button"
            data-mobile-task-label-trigger=""
            onClick={() => setLabelDialog(true)}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-tx-secondary transition-colors active:bg-app-hover"
            title={copy.manageLabels}
            aria-label={copy.manageLabels}
          >
            <Tag size={17} />
          </button>
        </>,
        mobileHeaderSlot,
      )}

      <div
        className={cn(
          "shrink-0 border-b border-app-border bg-app-surface",
          hideMobileBarRow && !filterOpen && "hidden md:block",
        )}
      >
        <div
          className={cn(
            "flex min-h-10 items-center gap-2 px-3 md:px-4",
            hideMobileBarRow && "hidden md:flex",
          )}
        >
          {snapshot.views.length > 0 && <Bookmark size={14} className="shrink-0 text-accent-primary" />}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1 [scrollbar-width:none]">
            {snapshot.views.map((view) => (
              <div key={view.id} className="group flex shrink-0 items-center rounded-full border border-app-border bg-app-bg">
                <button
                  onClick={() => applyView(view.id)}
                  className={cn(
                    "max-w-40 truncate px-2.5 py-1 text-xs",
                    activeViewId === view.id ? "font-medium text-accent-primary" : "text-tx-secondary hover:text-tx-primary",
                  )}
                >{view.name}</button>
                <button
                  onClick={() => void removeView(view.id)}
                  className="mr-1 hidden rounded-full p-0.5 text-tx-tertiary hover:bg-app-hover hover:text-red-500 group-focus-within:inline-flex group-hover:inline-flex"
                  title={copy.remove}
                ><X size={10} /></button>
              </div>
            ))}
          </div>

          <button
            onClick={() => setFilterOpen((value) => !value)}
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-xs",
              dockedToMobileTopBar && "hidden md:flex",
              filterOpen || smartActive ? "bg-accent-primary/10 text-accent-primary" : "text-tx-secondary hover:bg-app-hover",
            )}
          >
            <Filter size={13} />
            <span className="hidden sm:inline">{copy.filter}</span>
            {filterCount > 0 && <span className="rounded-full bg-accent-primary px-1.5 text-[9px] text-white">{filterCount}</span>}
            <ChevronDown size={11} className={cn("transition-transform", filterOpen && "rotate-180")} />
          </button>
          <button
            onClick={() => setLabelDialog(true)}
            className={cn(
              "rounded-md p-1.5 text-tx-secondary hover:bg-app-hover hover:text-accent-primary",
              dockedToMobileTopBar && "hidden md:inline-flex",
            )}
            title={copy.manageLabels}
          >
            <Tag size={14} />
          </button>
          <button
            onClick={() => void openAssignments()}
            className="hidden rounded-md p-1.5 text-tx-secondary hover:bg-app-hover hover:text-accent-primary md:block"
            title={copy.assignLabels}
          >
            <Pencil size={14} />
          </button>
          {smartActive && (
            <>
              {activeViewId && (
                <button onClick={() => void updateView()} className="hidden items-center gap-1 rounded-md px-2 py-1.5 text-xs text-accent-primary hover:bg-accent-primary/10 md:flex">
                  <Check size={13} /> {copy.updateView}
                </button>
              )}
              <button onClick={() => setViewDialog(true)} className="hidden items-center gap-1 rounded-md px-2 py-1.5 text-xs text-accent-primary hover:bg-accent-primary/10 md:flex">
                <BookmarkPlus size={13} /> {activeViewId ? copy.saveAs : copy.saveView}
              </button>
              <button
                onClick={clearFilters}
                className={cn(
                  "rounded-md p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary",
                  dockedToMobileTopBar && "hidden md:inline-flex",
                )}
                title={copy.clear}
              >
                <RotateCcw size={14} />
              </button>
            </>
          )}
        </div>

        {filterOpen && (
          <div className="space-y-3 border-t border-app-border px-3 py-3 md:px-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-20 text-xs font-medium text-tx-secondary">{copy.labels}</span>
              <div className="flex flex-1 flex-wrap gap-1.5">
                {snapshot.labels.map((label) => {
                  const active = filters.labelIds.includes(label.id);
                  return (
                    <button
                      key={label.id}
                      onClick={() => patchFilters({ labelIds: toggleValue(filters.labelIds, label.id) })}
                      className={cn(
                        "flex items-center gap-1 rounded-full border px-2 py-1 text-xs",
                        active ? "border-transparent text-white" : "border-app-border text-tx-secondary hover:bg-app-hover",
                      )}
                      style={active ? { backgroundColor: label.color } : undefined}
                    >
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: label.color }} />
                      {label.name}
                    </button>
                  );
                })}
                {snapshot.labels.length === 0 && (
                  <button onClick={() => setLabelDialog(true)} className="text-xs text-accent-primary hover:underline">{copy.newLabel}</button>
                )}
              </div>
              {filters.labelIds.length > 1 && (
                <div className="flex overflow-hidden rounded-md border border-app-border text-[10px]">
                  <button onClick={() => patchFilters({ labelMode: "any" })} className={cn("px-2 py-1", filters.labelMode === "any" ? "bg-accent-primary text-white" : "text-tx-tertiary")}>{copy.any}</button>
                  <button onClick={() => patchFilters({ labelMode: "all" })} className={cn("px-2 py-1", filters.labelMode === "all" ? "bg-accent-primary text-white" : "text-tx-tertiary")}>{copy.all}</button>
                </div>
              )}
            </div>

            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <label className="space-y-1">
                <span className="text-xs font-medium text-tx-secondary">{copy.due}</span>
                <select value={filters.due} onChange={(event) => patchFilters({ due: event.target.value as TaskMetadataDue })} className="w-full rounded-md border border-app-border bg-app-bg px-2 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none">
                  {dueOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-xs font-medium text-tx-secondary">{copy.project}</span>
                <select
                  value={filters.projectId === undefined ? "__any__" : filters.projectId === null ? "__none__" : filters.projectId}
                  onChange={(event) => patchFilters({
                    projectId: event.target.value === "__any__" ? undefined : event.target.value === "__none__" ? null : event.target.value,
                  })}
                  className="w-full rounded-md border border-app-border bg-app-bg px-2 py-1.5 text-xs text-tx-primary focus:border-accent-primary focus:outline-none"
                >
                  <option value="__any__">{copy.anyProject}</option>
                  <option value="__none__">{copy.noProject}</option>
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </label>
              <label className="space-y-1 md:col-span-2">
                <span className="text-xs font-medium text-tx-secondary">{copy.keyword}</span>
                <div className="flex items-center rounded-md border border-app-border bg-app-bg px-2">
                  <Search size={12} className="text-tx-tertiary" />
                  <input value={filters.keyword} onChange={(event) => patchFilters({ keyword: event.target.value })} className="w-full bg-transparent px-2 py-1.5 text-xs text-tx-primary focus:outline-none" />
                </div>
              </label>
            </div>

            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <div className="flex items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-tx-secondary">{copy.priority}</span>
                {[
                  { value: 3, label: copy.high, color: "text-red-500" },
                  { value: 2, label: copy.medium, color: "text-amber-500" },
                  { value: 1, label: copy.low, color: "text-blue-500" },
                ].map((option) => (
                  <button key={option.value} onClick={() => patchFilters({ priorities: toggleValue(filters.priorities, option.value) })} className={cn("flex items-center gap-1 rounded-md border px-2 py-1 text-xs", filters.priorities.includes(option.value) ? "border-accent-primary bg-accent-primary/10" : "border-app-border hover:bg-app-hover", option.color)}>
                    <Flag size={11} /> {option.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-tx-secondary">{copy.status}</span>
                {statusOptions.map((option) => (
                  <button key={option.value} onClick={() => patchFilters({ statuses: toggleValue(filters.statuses, option.value) })} className={cn("rounded-md border px-2 py-1 text-xs", filters.statuses.includes(option.value) ? "border-accent-primary bg-accent-primary/10 text-accent-primary" : "border-app-border text-tx-tertiary hover:bg-app-hover")}>{option.label}</button>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-3 border-t border-app-border pt-2 md:hidden">
              {smartActive && activeViewId && <button onClick={() => void updateView()} className="text-xs text-accent-primary">{copy.updateView}</button>}
              {smartActive && <button onClick={() => setViewDialog(true)} className="text-xs text-accent-primary">{copy.saveView}</button>}
              <button onClick={() => void openAssignments()} className="text-xs text-accent-primary">{copy.assignLabels}</button>
            </div>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1">
        {!smartActive ? children : (
          <div className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 items-center justify-between border-b border-app-border px-4 py-2.5 md:px-6">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold text-tx-primary">
                  <Filter size={14} className="text-accent-primary" />
                  {activeViewId ? snapshot.views.find((view) => view.id === activeViewId)?.name || copy.smart : copy.smart}
                </div>
                <p className="mt-0.5 text-[11px] text-tx-tertiary">{copy.workspaceHint}</p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs text-tx-tertiary">{filteredTasks.length} {copy.results}</span>
                <button onClick={clearFilters} className="text-xs text-accent-primary hover:underline">{copy.normal}</button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 md:px-6">
              {loadingTasks ? (
                <div className="flex h-40 items-center justify-center"><Loader2 size={20} className="animate-spin text-tx-tertiary" /></div>
              ) : filteredTasks.length === 0 ? (
                <div className="flex h-40 flex-col items-center justify-center gap-2 text-sm text-tx-tertiary"><Filter size={24} />{copy.noResults}</div>
              ) : (
                <div className="mx-auto max-w-5xl space-y-2">
                  {filteredTasks.map((task) => (
                    <div key={task.id} className={cn("group flex items-start gap-3 rounded-lg border border-app-border bg-app-elevated px-3 py-2.5 hover:border-accent-primary/30", task.isCompleted === 1 && "opacity-60") }>
                      <button onClick={() => void toggleComplete(task)} className="mt-0.5 shrink-0">
                        {task.isCompleted === 1 ? <CheckCircle2 size={19} className="text-accent-primary" /> : <Circle size={19} className="text-tx-tertiary hover:text-accent-primary" />}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className={cn("text-sm text-tx-primary", task.isCompleted === 1 && "line-through text-tx-tertiary")}>{task.title}</div>
                        {task.description && <p className="mt-0.5 line-clamp-1 text-xs text-tx-tertiary">{task.description}</p>}
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {task.projectId && projectMap.get(task.projectId) && (
                            <span className="flex items-center gap-1 rounded-full bg-app-hover px-2 py-0.5 text-[10px] text-tx-secondary">
                              <FolderOpen size={9} style={{ color: projectMap.get(task.projectId)?.color }} />
                              {projectMap.get(task.projectId)?.name}
                            </span>
                          )}
                          {(snapshot.assignments[task.id] || []).map((labelId) => {
                            const label = labelMap.get(labelId);
                            return label ? <span key={label.id} className="rounded-full px-2 py-0.5 text-[10px] text-white" style={{ backgroundColor: label.color }}>{label.name}</span> : null;
                          })}
                          {taskDate(task) && <span className="text-[10px] text-tx-tertiary">{taskDate(task)}</span>}
                        </div>
                      </div>
                      <Flag size={13} className={task.priority === 3 ? "text-red-500" : task.priority === 2 ? "text-amber-500" : "text-blue-500"} />
                      <button onClick={() => void openAssignments(task)} className="rounded-md p-1 text-tx-tertiary opacity-0 hover:bg-app-hover hover:text-accent-primary group-hover:opacity-100" title={copy.assignLabels}><Tag size={14} /></button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {labelDialog && (
        <Dialog onClose={() => setLabelDialog(false)}>
          <div className="flex items-center justify-between border-b border-app-border px-5 py-3">
            <div><h3 className="text-sm font-semibold text-tx-primary">{copy.manageLabels}</h3><p className="mt-0.5 text-[11px] text-tx-tertiary">{copy.workspaceHint}</p></div>
            <button onClick={() => setLabelDialog(false)} className="rounded p-1 text-tx-tertiary hover:bg-app-hover"><X size={16} /></button>
          </div>
          <div className="max-h-[72vh] space-y-4 overflow-y-auto p-5">
            <div className="rounded-lg border border-app-border bg-app-bg p-3">
              <div className="flex gap-2">
                <input value={newLabelName} onChange={(event) => setNewLabelName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void createLabel(); }} placeholder={copy.labelName} className="min-w-0 flex-1 rounded-md border border-app-border bg-app-surface px-3 py-2 text-sm text-tx-primary focus:border-accent-primary focus:outline-none" />
                <button onClick={() => void createLabel()} className="flex items-center gap-1 rounded-md bg-accent-primary px-3 py-2 text-xs text-white"><Plus size={13} />{copy.create}</button>
              </div>
              <div className="mt-2 flex gap-1.5">{COLORS.map((color) => <button key={color} onClick={() => setNewLabelColor(color)} className={cn("h-5 w-5 rounded-full border-2", newLabelColor === color ? "border-tx-primary" : "border-transparent")} style={{ backgroundColor: color }} />)}</div>
            </div>
            <div className="space-y-2">
              {snapshot.labels.map((label) => (
                <div key={label.id} className="rounded-lg border border-app-border bg-app-elevated p-3">
                  {editingLabel?.id === label.id ? (
                    <div className="space-y-2">
                      <input value={editingName} onChange={(event) => setEditingName(event.target.value)} className="w-full rounded-md border border-app-border bg-app-bg px-3 py-2 text-sm text-tx-primary focus:border-accent-primary focus:outline-none" />
                      <div className="flex items-center justify-between">
                        <div className="flex gap-1.5">{COLORS.map((color) => <button key={color} onClick={() => setEditingColor(color)} className={cn("h-5 w-5 rounded-full border-2", editingColor === color ? "border-tx-primary" : "border-transparent")} style={{ backgroundColor: color }} />)}</div>
                        <div className="flex gap-2"><button onClick={() => setEditingLabel(null)} className="text-xs text-tx-tertiary">{copy.cancel}</button><button onClick={() => void saveLabel()} className="rounded-md bg-accent-primary px-3 py-1.5 text-xs text-white">{copy.save}</button></div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <span className="h-3 w-3 rounded-full" style={{ backgroundColor: label.color }} />
                      <div className="min-w-0 flex-1"><div className="truncate text-sm text-tx-primary">{label.name}</div><div className="text-[10px] text-tx-tertiary">{label.taskCount} {copy.results}</div></div>
                      <button onClick={() => { setEditingLabel(label); setEditingName(label.name); setEditingColor(label.color); }} className="rounded p-1 text-tx-tertiary hover:bg-app-hover hover:text-accent-primary" title={copy.edit}><Pencil size={14} /></button>
                      <button onClick={() => void removeLabel(label)} className="rounded p-1 text-tx-tertiary hover:bg-red-500/10 hover:text-red-500" title={copy.remove}><Trash2 size={14} /></button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </Dialog>
      )}

      {assignDialog && (
        <Dialog onClose={() => setAssignDialog(false)}>
          <div className="flex items-center justify-between border-b border-app-border px-5 py-3">
            <div><h3 className="text-sm font-semibold text-tx-primary">{copy.assignLabels}</h3><p className="mt-0.5 text-[11px] text-tx-tertiary">{copy.workspaceHint}</p></div>
            <button onClick={() => setAssignDialog(false)} className="rounded p-1 text-tx-tertiary hover:bg-app-hover"><X size={16} /></button>
          </div>
          <div className="border-b border-app-border p-4"><div className="flex items-center rounded-md border border-app-border bg-app-bg px-3"><Search size={14} className="text-tx-tertiary" /><input value={taskQuery} onChange={(event) => setTaskQuery(event.target.value)} placeholder={copy.taskSearch} className="w-full bg-transparent px-2 py-2 text-sm text-tx-primary focus:outline-none" /></div></div>
          <div className="max-h-[65vh] space-y-2 overflow-y-auto p-4">
            {loadingTasks ? <div className="flex h-24 items-center justify-center"><Loader2 size={18} className="animate-spin text-tx-tertiary" /></div> : snapshot.labels.length === 0 ? <button onClick={() => { setAssignDialog(false); setLabelDialog(true); }} className="w-full py-10 text-sm text-accent-primary">{copy.newLabel}</button> : visibleAssignmentTasks.map((task) => (
              <div key={task.id} className="rounded-lg border border-app-border bg-app-elevated p-3">
                <div className="flex items-center gap-2"><span className={cn("min-w-0 flex-1 truncate text-sm text-tx-primary", task.isCompleted === 1 && "line-through text-tx-tertiary")}>{task.title}</span>{assigningTaskId === task.id && <Loader2 size={13} className="animate-spin text-accent-primary" />}</div>
                <div className="mt-2 flex flex-wrap gap-1.5">{snapshot.labels.map((label) => {
                  const active = (snapshot.assignments[task.id] || []).includes(label.id);
                  return <button key={label.id} disabled={!!assigningTaskId} onClick={() => void toggleTaskLabel(task.id, label.id)} className={cn("flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] disabled:opacity-50", active ? "border-transparent text-white" : "border-app-border text-tx-secondary hover:bg-app-hover")} style={active ? { backgroundColor: label.color } : undefined}>{active && <Check size={10} />}{label.name}</button>;
                })}</div>
              </div>
            ))}
          </div>
        </Dialog>
      )}

      {viewDialog && (
        <Dialog onClose={() => setViewDialog(false)}>
          <div className="flex items-center justify-between border-b border-app-border px-5 py-3"><h3 className="text-sm font-semibold text-tx-primary">{copy.saveView}</h3><button onClick={() => setViewDialog(false)} className="rounded p-1 text-tx-tertiary hover:bg-app-hover"><X size={16} /></button></div>
          <div className="space-y-4 p-5"><input autoFocus value={viewName} onChange={(event) => setViewName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void createView(); }} placeholder={copy.viewName} className="w-full rounded-md border border-app-border bg-app-bg px-3 py-2 text-sm text-tx-primary focus:border-accent-primary focus:outline-none" /><div className="flex justify-end gap-2"><button onClick={() => setViewDialog(false)} className="rounded-md px-3 py-2 text-xs text-tx-secondary hover:bg-app-hover">{copy.cancel}</button><button onClick={() => void createView()} className="rounded-md bg-accent-primary px-3 py-2 text-xs text-white">{copy.save}</button></div></div>
        </Dialog>
      )}

      {loadingMetadata && <div className="pointer-events-none absolute right-3 top-3"><Loader2 size={14} className="animate-spin text-tx-tertiary" /></div>}
    </div>
  );
}
