import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TaskCenter from "../TaskCenter";
import type { ContextMenuItem } from "../ContextMenu";
import { MOBILE_SYNC_APPLIED_EVENT } from "@/lib/mobileSyncStatus";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const apiMocks = vi.hoisted(() => ({
    currentWorkspace: "personal",
    getTasks: vi.fn(),
    getTask: vi.fn(),
    getTaskStats: vi.fn(),
    getTaskDependencies: vi.fn(),
    getReminderOverview: vi.fn(),
    getHabits: vi.fn(),
    getHabitStats: vi.fn(),
    getHabitCheckinLog: vi.fn(),
    createTask: vi.fn(),
    createTaskReminder: vi.fn(),
    toggleTask: vi.fn(),
    deleteTask: vi.fn(),
    archiveTask: vi.fn(),
    updateTask: vi.fn(),
    createTaskDependency: vi.fn(),
    deleteTaskDependency: vi.fn(),
    batchTasks: vi.fn(),
    reorderTasks: vi.fn(),
    getTaskProjects: vi.fn(),
    createTaskProject: vi.fn(),
    updateTaskProject: vi.fn(),
    deleteTaskProject: vi.fn(),
    archiveHabit: vi.fn(),
    deleteHabit: vi.fn(),
    checkInHabit: vi.fn(),
    createHabit: vi.fn(),
    taskAttachmentsBind: vi.fn(),
    childQuickAddTitle: "今天下午3点 子任务 提前3小时",
    statsCenterProps: [] as any[],
}));

const i18nMocks = vi.hoisted(() => ({
    t: (key: string) => key,
}));

const reportExport = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/taskReportExport", () => ({ exportTaskReport: reportExport }));

const realtimeEvents = vi.hoisted(() => new EventTarget());
vi.mock("@/lib/realtime", () => ({
    realtime: {
        on: (name: string, handler: (payload: unknown) => void) => {
            const listener = (event: Event) => handler((event as CustomEvent).detail);
            realtimeEvents.addEventListener(name, listener);
            return () => realtimeEvents.removeEventListener(name, listener);
        },
    },
}));

vi.mock("react-i18next", () => ({
    initReactI18next: { type: "3rdParty", init: () => undefined },
    useTranslation: () => ({ t: i18nMocks.t, i18n: { language: "zh-CN" } }),
}));

vi.mock("@/lib/toast", () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock("@/lib/api", () => ({
    getBaseUrl: () => "/api",
    getCurrentWorkspace: () => apiMocks.currentWorkspace,
    api: {
        getTasks: apiMocks.getTasks,
        getTask: apiMocks.getTask,
        getTaskStats: apiMocks.getTaskStats,
        getTaskDependencies: apiMocks.getTaskDependencies,
        getReminderOverview: apiMocks.getReminderOverview,
        getHabits: apiMocks.getHabits,
        getHabitStats: apiMocks.getHabitStats,
        getHabitCheckinLog: apiMocks.getHabitCheckinLog,
        createTask: apiMocks.createTask,
        createTaskReminder: apiMocks.createTaskReminder,
        toggleTask: apiMocks.toggleTask,
        deleteTask: apiMocks.deleteTask,
        archiveTask: apiMocks.archiveTask,
        updateTask: apiMocks.updateTask,
        createTaskDependency: apiMocks.createTaskDependency,
        deleteTaskDependency: apiMocks.deleteTaskDependency,
        batchTasks: apiMocks.batchTasks,
        reorderTasks: apiMocks.reorderTasks,
        getTaskProjects: apiMocks.getTaskProjects,
        createTaskProject: apiMocks.createTaskProject,
        updateTaskProject: apiMocks.updateTaskProject,
        deleteTaskProject: apiMocks.deleteTaskProject,
        archiveHabit: apiMocks.archiveHabit,
        deleteHabit: apiMocks.deleteHabit,
        checkInHabit: apiMocks.checkInHabit,
        createHabit: apiMocks.createHabit,
        taskAttachments: {
            bind: apiMocks.taskAttachmentsBind,
        },
    },
}));

vi.mock("../ContextMenu", () => ({
    default: ({ isOpen, items, menuRef, onAction, header }: { isOpen: boolean; items: ContextMenuItem[]; menuRef: React.RefObject<HTMLDivElement>; onAction: (id: string) => void; header?: string }) => isOpen ? <div role="menu" ref={menuRef} aria-label={header}>
        {items.flatMap(item => item.children ? [item, ...item.children] : [item]).filter(item => !item.separator).map(item => <button key={item.id} disabled={item.disabled} onClick={() => onAction(item.id)}>{item.label}</button>)}
    </div> : null,
}));

vi.mock("../tasks/useReminderNotifier", () => ({
    useReminderNotifier: () => { },
}));

vi.mock("../tasks/taskSearch", () => ({
    taskMatchesSearch: () => true,
}));

vi.mock("../tasks/useTaskTree", () => ({
    useTaskTree: (tasks: any[]) => ({
        flatOrderedTasks: tasks.map((node) => ({ node, depth: 0 })),
        expandedTaskIds: new Set<string>(),
        toggleExpand: vi.fn(),
        isTreeMode: false,
    }),
}));

vi.mock("../tasks/TaskOverview", () => ({ TaskOverview: () => null }));
vi.mock("../tasks/TaskTreeRow", () => ({ TaskTreeRow: () => null }));
vi.mock("../tasks/TaskEmptyState", () => ({ TaskEmptyState: () => null }));
vi.mock("../tasks/TaskDetailPanel", () => ({ TaskDetailPanel: () => null }));
vi.mock("../tasks/FlatTaskRow", () => ({
    FlatTaskRow: ({ task, onCreateChild }: any) => (
        <button
            data-testid={`create-child-${task.id}`}
            onClick={() => void onCreateChild(apiMocks.childQuickAddTitle, task.id)}
        >
            create child
        </button>
    ),
}));
vi.mock("../tasks/TaskBoardView", () => ({ TaskBoardView: () => null }));
vi.mock("../tasks/TaskCalendarView", () => ({ TaskCalendarView: () => null }));
vi.mock("../tasks/TaskGanttView", () => ({ default: () => null }));
vi.mock("../tasks/TaskTemplatePicker", () => ({ TaskTemplatePicker: () => null }));
vi.mock("../tasks/ReminderCenter", () => ({ ReminderCenter: () => null }));
vi.mock("../tasks/TaskCalendarFeedSettings", () => ({ TaskCalendarFeedSettings: () => null }));
vi.mock("../tasks/CalendarExportTargetSettings", () => ({ CalendarExportTargetSettings: () => null }));
vi.mock("../tasks/MobileProjectPicker", () => ({
    MobileProjectTrigger: () => null,
    MobileProjectPicker: () => null,
}));
vi.mock("../tasks/HabitStatsOverview", () => ({ HabitStatsOverview: () => null }));
vi.mock("../tasks/HabitRow", () => ({
    HabitRow: ({ habit, onArchiveToggle, onDelete }: any) => (
        <div>
            <span>{habit.title}</span>
            <button data-testid={`archive-toggle-${habit.id}`} onClick={() => void onArchiveToggle(habit, !habit.archivedAt)}>
                archive toggle
            </button>
            <button data-testid={`delete-habit-${habit.id}`} onClick={() => void onDelete(habit)}>
                delete habit
            </button>
        </div>
    ),
}));
vi.mock("../tasks/StatsCenter", () => ({
    StatsCenter: (props: any) => {
        apiMocks.statsCenterProps.push(props);
        return <div data-testid="stats-center">stats center</div>;
    },
}));


function makeTask(overrides: Record<string, any> = {}) {
    return {
        id: "task-1",
        userId: "u1",
        workspaceId: null,
        title: "task",
        description: "",
        isCompleted: 0,
        priority: 2,
        dueDate: null,
        dueAt: null,
        noteId: null,
        parentId: null,
        sortOrder: 0,
        projectId: null,
        status: "todo",
        createdAt: "2026-01-01T00:00:00",
        updatedAt: "2026-01-01T00:00:00",
        ...overrides,
    };
}

function makeHabit(overrides: Record<string, any> = {}) {
    return {
        id: "habit-1",
        userId: "u1",
        workspaceId: null,
        title: "habit",
        icon: "check-circle",
        color: "#10b981",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00",
        updatedAt: "2026-01-01T00:00:00",
        todayStatus: null,
        todayNote: null,
        todayCheckinDate: null,
        canManage: true,
        ...overrides,
    };
}

function makeHabitStats() {
    return {
        totalCheckins: 0,
        checkinDays: 0,
        currentStreak: 0,
        successCount: 0,
        partialCount: 0,
        failureCount: 0,
    };
}

function makeHabitCheckinLogItem(overrides: Record<string, any> = {}) {
    return {
        id: "checkin-1",
        habitId: "habit-1",
        userId: "u1",
        workspaceId: null,
        checkinDate: "2026-07-08",
        status: "success",
        note: "done",
        createdAt: "2026-07-08T08:00:00",
        updatedAt: "2026-07-08T08:00:00",
        habitTitle: "habit",
        habitColor: "#10b981",
        habitIcon: "check-circle",
        habitArchivedAt: null,
        canManage: true,
        ...overrides,
    };
}

function makeStats(overrides: Record<string, any> = {}) {
    return { total: 0, completed: 0, pending: 0, today: 0, overdue: 0, week: 0, ...overrides };
}

function setInputValue(input: HTMLInputElement, value: string) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
}

async function flush() {
    await Promise.resolve();
    await Promise.resolve();
}

async function renderTaskCenter(root: Root) {
    await act(async () => {
        root.render(<TaskCenter />);
        await flush();
    });
}

describe("TaskCenter quick-add integration", () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(async () => {
        localStorage.clear();
        apiMocks.currentWorkspace = "personal";
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-07-08T10:00:00"));

        apiMocks.getTasks.mockResolvedValue([]);
        apiMocks.getTaskProjects.mockResolvedValue([]);
        apiMocks.getTaskStats.mockResolvedValue(makeStats());
        apiMocks.getTaskDependencies.mockResolvedValue([]);
        apiMocks.getReminderOverview.mockResolvedValue({ missed: [], today: [], upcoming: [], disabled: [] });
        apiMocks.getHabits.mockResolvedValue([]);
        apiMocks.getHabitStats.mockResolvedValue(makeHabitStats());
        apiMocks.getHabitCheckinLog.mockResolvedValue([]);
        apiMocks.createTask.mockResolvedValue(makeTask({ id: "new-task" }));
        apiMocks.createTaskReminder.mockResolvedValue({ id: "r1" });
        apiMocks.archiveHabit.mockImplementation(async (id: string, archived: boolean) => makeHabit({ id, archivedAt: archived ? "2026-07-08T00:00:00" : null }));
        apiMocks.deleteHabit.mockResolvedValue({ success: true });
        apiMocks.checkInHabit.mockResolvedValue({ id: "check-1", habitId: "habit-1", status: "success", note: "", checkinDate: "2026-07-08" });
        apiMocks.createHabit.mockResolvedValue(makeHabit({ id: "habit-new" }));
        apiMocks.childQuickAddTitle = "今天下午3点 子任务 提前3小时";
        apiMocks.statsCenterProps.length = 0;

        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => root.unmount());
        host.remove();
        document.body.innerHTML = "";
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it("retries hidden desktop task images and refreshes the open attachment list after sync", async () => {
        vi.stubGlobal("nowenDesktop", { isDesktop: true });
        await renderTaskCenter(root);
        const panel = document.createElement("div");
        panel.dataset.taskId = "image-task";
        const image = document.createElement("img");
        image.src = "/api/task-attachments/image";
        image.style.display = "none";
        panel.append(image);
        host.append(panel);
        const changed = vi.fn();
        window.addEventListener("nowen:task-attachments-changed", changed);
        try {
            const notify = (workspaceId: string | null) => realtimeEvents.dispatchEvent(new CustomEvent("tasks:changed", {
                detail: { workspaceId, attachmentTaskIds: ["image-task"] },
            }));
            await act(async () => { notify("other-workspace"); });
            expect(changed).not.toHaveBeenCalled();
            expect(image.style.display).toBe("none");
            await act(async () => { notify(null); });
            expect(changed).toHaveBeenCalledOnce();
            expect(image.style.display).toBe("");
        } finally {
            window.removeEventListener("nowen:task-attachments-changed", changed);
        }
    });

    it("refreshes open desktop projects, counts and filtered tasks after local sync", async () => {
        vi.stubGlobal("nowenDesktop", { isDesktop: true });
        const project = { id: "project", name: "Current project", taskCount: 0, completedCount: 0 };
        apiMocks.getTaskProjects.mockResolvedValue([project]);
        await renderTaskCenter(root);
        const projectButton = Array.from(host.querySelectorAll("button"))
            .find((button) => button.textContent?.includes("Current project"))!;
        await act(async () => { projectButton.click(); });
        expect(apiMocks.getTasks).toHaveBeenLastCalledWith("all", undefined, project.id, undefined);

        apiMocks.getTasks.mockResolvedValue([makeTask({ id: "remote-task", projectId: project.id })]);
        apiMocks.getTaskProjects.mockResolvedValue([
            { ...project, taskCount: 1, completedCount: 1 },
            { id: "empty", name: "New empty project" },
        ]);
        apiMocks.getTasks.mockClear();
        apiMocks.getTaskProjects.mockClear();
        await act(async () => {
            realtimeEvents.dispatchEvent(new CustomEvent("tasks:changed", { detail: { workspaceId: "other-workspace" } }));
        });
        expect(apiMocks.getTasks).not.toHaveBeenCalled();
        expect(apiMocks.getTaskProjects).not.toHaveBeenCalled();

        await act(async () => {
            realtimeEvents.dispatchEvent(new CustomEvent("tasks:changed", { detail: { workspaceId: null } }));
        });
        expect(apiMocks.getTasks).toHaveBeenCalledWith("all", undefined, project.id, undefined);
        expect(host.querySelector('[data-task-context-id="remote-task"]')).not.toBeNull();
        expect(projectButton.textContent).toContain("1/1");
        expect(host.textContent).toContain("New empty project");
    });

    it("DCC-005 / DCC-006: refreshes open mobile tasks and projects on matching mobile sync events and ignores note-only or other-workspace events", async () => {
        const project = { id: "m-project", name: "Mobile project", taskCount: 0, completedCount: 0 };
        apiMocks.getTaskProjects.mockResolvedValue([project]);
        await renderTaskCenter(root);
        const projectButton = Array.from(host.querySelectorAll("button"))
            .find((button) => button.textContent?.includes("Mobile project"))!;
        await act(async () => { projectButton.click(); });
        expect(apiMocks.getTasks).toHaveBeenLastCalledWith("all", undefined, project.id, undefined);

        apiMocks.getTasks.mockResolvedValue([makeTask({ id: "synced-mobile-task", projectId: project.id })]);
        apiMocks.getTaskProjects.mockResolvedValue([
            { ...project, taskCount: 1, completedCount: 0 },
            { id: "m-project-2", name: "Synced Android project" },
        ]);
        apiMocks.getTasks.mockClear();
        apiMocks.getTaskProjects.mockClear();

        // Note-only sync and other workspace sync must not refresh open tasks.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(MOBILE_SYNC_APPLIED_EVENT, {
                detail: { scopeKey: "personal", noteIds: ["n1"], deletedNoteIds: [], tasksChanged: false },
            }));
            window.dispatchEvent(new CustomEvent(MOBILE_SYNC_APPLIED_EVENT, {
                detail: { scopeKey: "workspace:other", noteIds: [], deletedNoteIds: [], tasksChanged: true },
            }));
        });
        expect(apiMocks.getTasks).not.toHaveBeenCalled();
        expect(apiMocks.getTaskProjects).not.toHaveBeenCalled();

        // Matching personal task/project sync refreshes tasks and projects.
        await act(async () => {
            window.dispatchEvent(new CustomEvent(MOBILE_SYNC_APPLIED_EVENT, {
                detail: { scopeKey: "personal", noteIds: [], deletedNoteIds: [], tasksChanged: true },
            }));
        });
        expect(apiMocks.getTasks).toHaveBeenCalledWith("all", undefined, project.id, undefined);
        expect(host.querySelector('[data-task-context-id="synced-mobile-task"]')).not.toBeNull();
        expect(host.textContent).toContain("Synced Android project");
    });

    it("keeps the current desktop workspace when earlier task and project reads finish late", async () => {
        vi.stubGlobal("nowenDesktop", { isDesktop: true });
        await renderTaskCenter(root);
        let finishTasks!: (rows: ReturnType<typeof makeTask>[]) => void;
        let finishProjects!: (rows: { id: string; name: string }[]) => void;
        apiMocks.getTasks.mockImplementationOnce(() => new Promise((resolve) => { finishTasks = resolve; }));
        apiMocks.getTaskProjects.mockImplementationOnce(() => new Promise((resolve) => { finishProjects = resolve; }));
        await act(async () => {
            realtimeEvents.dispatchEvent(new CustomEvent("tasks:changed", { detail: { workspaceId: null } }));
        });

        apiMocks.currentWorkspace = "team";
        apiMocks.getTasks.mockResolvedValue([makeTask({ id: "team-task", workspaceId: "team" })]);
        apiMocks.getTaskProjects.mockResolvedValue([{ id: "team-project", name: "Team project" }]);
        await act(async () => { window.dispatchEvent(new Event("nowen:workspace-changed")); });
        expect(host.querySelector('[data-task-context-id="team-task"]')).not.toBeNull();
        expect(host.textContent).toContain("Team project");

        apiMocks.getTaskProjects.mockResolvedValue([{ id: "reconnected-project", name: "Reconnected project" }]);
        await act(async () => { realtimeEvents.dispatchEvent(new Event("open")); });
        await act(async () => {
            finishTasks([makeTask({ id: "stale-task" })]);
            finishProjects([{ id: "stale-project", name: "Stale project" }]);
        });
        expect(host.querySelector('[data-task-context-id="team-task"]')).not.toBeNull();
        expect(host.querySelector('[data-task-context-id="stale-task"]')).toBeNull();
        expect(host.textContent).toContain("Reconnected project");
        expect(host.textContent).not.toContain("Stale project");
    });

    it("creates task with parsed fields and creates reminders", async () => {
        await renderTaskCenter(root);

        const input = host.querySelector<HTMLInputElement>("[aria-label='tasks.newTask']");
        const submit = host.querySelector<HTMLButtonElement>("[aria-label='tasks.add']");
        expect(input).not.toBeNull();
        expect(submit).not.toBeNull();

        await act(async () => {
            setInputValue(input!, "今天下午3点 开会 提前3小时");
            input!.dispatchEvent(new Event("input", { bubbles: true }));
            await flush();
        });

        await act(async () => {
            submit!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        expect(apiMocks.createTask).toHaveBeenCalledTimes(1);
        expect(apiMocks.createTask).toHaveBeenCalledWith(expect.objectContaining({
            title: "开会",
            dueDate: "2026-07-08",
            dueAt: "2026-07-08T15:00",
        }));

        expect(apiMocks.createTaskReminder).toHaveBeenCalledTimes(2);
        expect(apiMocks.createTaskReminder).toHaveBeenNthCalledWith(1, "new-task", 0);
        expect(apiMocks.createTaskReminder).toHaveBeenNthCalledWith(2, "new-task", 180);

        expect(input!.value).toBe("");
    });

    it("DCC-002: quick add preserves title commas in the create payload while parsing a reminder", async () => {
        await renderTaskCenter(root);
        const input = host.querySelector<HTMLInputElement>("[aria-label='tasks.newTask']")!;
        const submit = host.querySelector<HTMLButtonElement>("[aria-label='tasks.add']")!;
        await act(async () => {
            setInputValue(input, "今天下午3点，确认报价，联系客户, 发邮件，提前3小时");
            input.dispatchEvent(new Event("input", { bubbles: true }));
            await flush();
        });
        await act(async () => {
            submit.click();
            await flush();
        });
        expect(apiMocks.createTask).toHaveBeenCalledOnce();
        expect(apiMocks.createTask).toHaveBeenCalledWith(expect.objectContaining({
            title: "确认报价，联系客户, 发邮件",
            dueAt: "2026-07-08T15:00",
        }));
        expect(apiMocks.createTaskReminder).toHaveBeenCalledWith("new-task", 180);
    });

    it("creates a task using manual date, time and reminders over recognized fields", async () => {
        await renderTaskCenter(root);
        const title = host.querySelector<HTMLInputElement>("[aria-label='tasks.newTask']")!;
        await act(async () => {
            setInputValue(title, "明天晚上8点 开会 提前3小时");
            title.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const quickAdd = host.querySelector<HTMLElement>("[data-task-quick-add]")!;
        const clickButton = async (text: string) => {
            const button = Array.from(quickAdd.querySelectorAll("button")).find((item) => item.textContent?.includes(text))!;
            await act(async () => { button.click(); await flush(); });
        };
        await clickButton("2026-07-09");
        await act(async () => {
            const date = quickAdd.querySelector<HTMLInputElement>("input[type='date']")!;
            setInputValue(date, "2026-07-10");
            date.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await act(async () => {
            const time = quickAdd.querySelector<HTMLInputElement>("input[type='time']")!;
            setInputValue(time, "21:00");
            time.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await clickButton("tasks.reminder.atDue");
        await clickButton("tasks.quickAdd.noReminder");
        await act(async () => {
            // 选项按分钟升序排列：0、10、30、60、1440。
            quickAdd.querySelectorAll<HTMLInputElement>("input[type='checkbox']")[2].click();
        });
        await act(async () => { quickAdd.querySelector<HTMLButtonElement>("[aria-label='tasks.add']")!.click(); await flush(); });
        expect(apiMocks.createTask).toHaveBeenCalledWith(expect.objectContaining({
            title: "开会", dueDate: "2026-07-10", dueAt: "2026-07-10T21:00",
        }));
        expect(apiMocks.createTaskReminder).toHaveBeenCalledTimes(1);
        expect(apiMocks.createTaskReminder).toHaveBeenCalledWith("new-task", 30);
        expect(title.value).toBe("");
        expect(quickAdd.textContent).not.toContain("2026-07-10");
    });

    it.each(["board", "calendar", "timeline"])("restores %s after remounting", async (mode) => {
        await renderTaskCenter(root);
        const select = host.querySelector<HTMLSelectElement>("select")!;
        await act(async () => {
            select.value = mode;
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(localStorage.getItem("nowen.taskCenter.viewMode.v1")).toBe(mode);
        act(() => root.unmount());
        root = createRoot(host);
        await renderTaskCenter(root);
        expect(host.querySelector<HTMLSelectElement>("select")!.value).toBe(mode);
    });

    it("persists mobile view changes through all four views", async () => {
        await renderTaskCenter(root);
        const toggle = host.querySelector<HTMLButtonElement>("button[aria-label='tasks.view']")!;
        for (const mode of ["board", "calendar", "timeline", "list"]) {
            await act(async () => { toggle.click(); await flush(); });
            expect(localStorage.getItem("nowen.taskCenter.viewMode.v1")).toBe(mode);
        }
    });

    it("continues when one reminder creation fails", async () => {
        await renderTaskCenter(root);

        apiMocks.createTaskReminder
            .mockRejectedValueOnce(new Error("network"))
            .mockResolvedValueOnce({ id: "r-ok" });

        const input = host.querySelector<HTMLInputElement>("[aria-label='tasks.newTask']");
        const submit = host.querySelector<HTMLButtonElement>("[aria-label='tasks.add']");

        await act(async () => {
            setInputValue(input!, "今天下午3点 开会 提前3小时");
            input!.dispatchEvent(new Event("input", { bubbles: true }));
            await flush();
        });

        await act(async () => {
            submit!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        expect(apiMocks.createTask).toHaveBeenCalledTimes(1);
        expect(apiMocks.createTaskReminder).toHaveBeenCalledTimes(2);
        expect(input!.value).toBe("");
    });

    it("creates custom repeat task with object repeatRuleJson payload", async () => {
        await renderTaskCenter(root);

        const input = host.querySelector<HTMLInputElement>("[aria-label='tasks.newTask']");
        const submit = host.querySelector<HTMLButtonElement>("[aria-label='tasks.add']");

        await act(async () => {
            setInputValue(input!, "每个工作日 写日报");
            input!.dispatchEvent(new Event("input", { bubbles: true }));
            await flush();
        });

        await act(async () => {
            submit!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        expect(apiMocks.createTask).toHaveBeenCalledWith(expect.objectContaining({
            title: "写日报",
            repeatRule: "custom",
            repeatRuleJson: { frequency: "week", interval: 1, weekdays: [1, 2, 3, 4, 5] },
        }));
    });

    it("creates child task with parsed fields and reminders", async () => {
        apiMocks.getTasks.mockResolvedValueOnce([makeTask({ id: "parent-task", title: "parent" })]);

        await renderTaskCenter(root);

        const childButton = host.querySelector<HTMLButtonElement>("[data-testid='create-child-parent-task']");
        expect(childButton).not.toBeNull();

        await act(async () => {
            childButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        expect(apiMocks.createTask).toHaveBeenCalledWith(expect.objectContaining({
            title: "子任务",
            parentId: "parent-task",
            dueDate: "2026-07-08",
            dueAt: "2026-07-08T15:00",
        }));

        expect(apiMocks.createTaskReminder).toHaveBeenCalledTimes(2);
        expect(apiMocks.createTaskReminder).toHaveBeenNthCalledWith(1, "new-task", 0);
        expect(apiMocks.createTaskReminder).toHaveBeenNthCalledWith(2, "new-task", 180);
    });

    it("does not inherit parent recognized fields when child title has none", async () => {
        apiMocks.childQuickAddTitle = "子任务";
        apiMocks.getTasks.mockResolvedValueOnce([
            makeTask({
                id: "parent-task",
                title: "parent",
                projectId: "project-1",
                dueDate: "2026-07-08",
                dueAt: "2026-07-08T15:00",
                repeatRule: "daily",
                repeatInterval: 1,
                repeatRuleJson: JSON.stringify({ frequency: "day", interval: 1 }),
            }),
        ]);

        await renderTaskCenter(root);

        const childButton = host.querySelector<HTMLButtonElement>("[data-testid='create-child-parent-task']");
        expect(childButton).not.toBeNull();

        await act(async () => {
            childButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        const payload = apiMocks.createTask.mock.calls[0][0];
        expect(payload).toMatchObject({
            title: "子任务",
            parentId: "parent-task",
            projectId: "project-1",
        });
        expect(payload).not.toHaveProperty("dueDate");
        expect(payload).not.toHaveProperty("dueAt");
        expect(payload).not.toHaveProperty("repeatRule");
        expect(payload).not.toHaveProperty("repeatInterval");
        expect(payload).not.toHaveProperty("repeatRuleJson");
        expect(apiMocks.createTaskReminder).not.toHaveBeenCalled();
    });

    it("unarchives habit and keeps it visible in active list", async () => {
        apiMocks.getHabits.mockResolvedValueOnce([
            makeHabit({ id: "habit-archived", title: "已归档习惯", archivedAt: "2026-07-07T00:00:00" }),
        ]);
        apiMocks.archiveHabit.mockResolvedValueOnce(
            makeHabit({ id: "habit-archived", title: "已归档习惯", archivedAt: null }),
        );

        await renderTaskCenter(root);

        const habitsTab = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("habits.title"));
        expect(habitsTab).not.toBeUndefined();

        await act(async () => {
            habitsTab!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        const archivedFilter = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "habits.filters.archived");
        expect(archivedFilter).not.toBeUndefined();

        await act(async () => {
            archivedFilter!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        const toggle = host.querySelector<HTMLButtonElement>("[data-testid='archive-toggle-habit-archived']");
        expect(toggle).not.toBeNull();

        await act(async () => {
            toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        const activeFilter = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "habits.filters.active");
        expect(activeFilter).not.toBeUndefined();

        await act(async () => {
            activeFilter!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        expect(apiMocks.archiveHabit).toHaveBeenCalledWith("habit-archived", false);
        expect(host.textContent).toContain("已归档习惯");
    });

    it("deletes habit from archived list", async () => {
        apiMocks.getHabits.mockResolvedValueOnce([
            makeHabit({ id: "habit-delete", title: "待删除习惯", archivedAt: "2026-07-07T00:00:00" }),
        ]);

        await renderTaskCenter(root);

        const habitsTab = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("habits.title"));
        await act(async () => {
            habitsTab!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        const archivedFilter = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "habits.filters.archived");
        await act(async () => {
            archivedFilter!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        const del = host.querySelector<HTMLButtonElement>("[data-testid='delete-habit-habit-delete']");
        expect(del).not.toBeNull();

        await act(async () => {
            del!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        expect(apiMocks.deleteHabit).toHaveBeenCalledWith("habit-delete");
        expect(host.textContent).not.toContain("待删除习惯");
    });

    it("loads statistics data and passes it to stats center", async () => {
        vi.useRealTimers();
        apiMocks.getTasks.mockResolvedValue([makeTask({ id: "task-stats", title: "统计任务", completedAt: "2026-07-08T09:00:00" })]);
        apiMocks.getTaskStats.mockResolvedValue({ total: 1, completed: 1, pending: 0, today: 0, overdue: 0, week: 1 });
        apiMocks.getHabits.mockResolvedValue([makeHabit({ id: "habit-stats", title: "统计习惯" })]);
        apiMocks.getHabitStats.mockResolvedValue({ totalCheckins: 2, checkinDays: 2, currentStreak: 2, successCount: 2, partialCount: 0, failureCount: 0 });
        apiMocks.getHabitCheckinLog.mockResolvedValue([makeHabitCheckinLogItem({ habitId: "habit-stats", habitTitle: "统计习惯" })]);

        await renderTaskCenter(root);

        const statsTab = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("stats.title"));
        expect(statsTab).not.toBeUndefined();

        await act(async () => {
            statsTab!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        await vi.waitFor(() => {
            expect(apiMocks.getHabitCheckinLog).toHaveBeenCalledTimes(1);
            expect(apiMocks.statsCenterProps.at(-1)).toMatchObject({
                tasks: [expect.objectContaining({ id: "task-stats" })],
                habits: [expect.objectContaining({ id: "habit-stats" })],
                checkins: [expect.objectContaining({ habitId: "habit-stats" })],
                loading: false,
            });
        });

        expect(host.querySelector("[data-testid='stats-center']")).not.toBeNull();
    });

    it("reloads statistics data after workspace change while staying on stats tab", async () => {
        vi.useRealTimers();
        let workspacePhase = 0;

        apiMocks.getTasks.mockImplementation(async (filter?: string) => {
            if (filter === "all" || filter === "history") {
                return workspacePhase === 0
                    ? [makeTask({ id: "task-old", title: "旧工作区任务", completedAt: "2026-07-08T09:00:00" })]
                    : [makeTask({ id: "task-new", title: "新工作区任务", completedAt: "2026-07-09T09:00:00" })];
            }
            return [];
        });
        apiMocks.getTaskStats.mockImplementation(async () => (
            workspacePhase === 0
                ? { total: 1, completed: 1, pending: 0, today: 0, overdue: 0, week: 1 }
                : { total: 1, completed: 0, pending: 1, today: 0, overdue: 0, week: 0 }
        ));
        apiMocks.getHabits.mockImplementation(async () => (
            workspacePhase === 0
                ? [makeHabit({ id: "habit-old", title: "旧工作区习惯" })]
                : [makeHabit({ id: "habit-new", title: "新工作区习惯" })]
        ));
        apiMocks.getHabitStats.mockImplementation(async () => (
            workspacePhase === 0
                ? { totalCheckins: 1, checkinDays: 1, currentStreak: 1, successCount: 1, partialCount: 0, failureCount: 0 }
                : { totalCheckins: 2, checkinDays: 2, currentStreak: 2, successCount: 2, partialCount: 0, failureCount: 0 }
        ));
        apiMocks.getHabitCheckinLog.mockImplementation(async () => (
            workspacePhase === 0
                ? [makeHabitCheckinLogItem({ id: "check-old", habitId: "habit-old", habitTitle: "旧工作区习惯" })]
                : [makeHabitCheckinLogItem({ id: "check-new", habitId: "habit-new", habitTitle: "新工作区习惯", checkinDate: "2026-07-09" })]
        ));

        await renderTaskCenter(root);

        const statsTab = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("stats.title"));
        expect(statsTab).not.toBeUndefined();

        await act(async () => {
            statsTab!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await flush();
        });

        await vi.waitFor(() => {
            expect(apiMocks.statsCenterProps.at(-1)).toMatchObject({
                tasks: [expect.objectContaining({ id: "task-old" })],
                habits: [expect.objectContaining({ id: "habit-old" })],
                checkins: [expect.objectContaining({ id: "check-old" })],
            });
        });

        workspacePhase = 1;

        await act(async () => {
            window.dispatchEvent(new Event("nowen:workspace-changed"));
            await flush();
        });

        await vi.waitFor(() => {
            expect(apiMocks.statsCenterProps.at(-1)).toMatchObject({
                tasks: [expect.objectContaining({ id: "task-new" })],
                habits: [expect.objectContaining({ id: "habit-new" })],
                checkins: [expect.objectContaining({ id: "check-new" })],
            });
        });
        expect(apiMocks.getHabitCheckinLog).toHaveBeenCalledTimes(2);
    });

    async function openTaskMenu(id: string, keyboard = false) {
        await import("../tasks/TaskContextMenu");
        const row = host.querySelector<HTMLElement>(`[data-task-context-id="${id}"]`)!;
        await act(async () => {
            if (keyboard) row.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
            else row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
            await flush();
        });
        expect(host.querySelector("[role=menu]")).not.toBeNull();
    }
    async function chooseTaskAction(label: string) {
        const button = Array.from(host.querySelectorAll<HTMLButtonElement>("[role=menu] button")).find(button => button.textContent === label)!;
        expect(button).toBeDefined();
        await act(async () => { button.click(); await flush(); });
    }

    it("right-click completes only the clicked task without creating another task", async () => {
        apiMocks.getTasks.mockResolvedValue([makeTask({ id: "first" }), makeTask({ id: "second" })]);
        apiMocks.toggleTask.mockResolvedValue({ task: makeTask({ id: "second", isCompleted: 1, status: "done" }) });
        await renderTaskCenter(root);
        await openTaskMenu("second");
        await chooseTaskAction("tasks.contextMenu.complete");
        expect(apiMocks.toggleTask).toHaveBeenCalledOnce();
        expect(apiMocks.toggleTask).toHaveBeenCalledWith("second");
        expect(apiMocks.createTask).not.toHaveBeenCalled();
        expect(host.querySelector("[role=menu]")).toBeNull();
    });

    it("keyboard context menu updates priority through the existing task API", async () => {
        apiMocks.getTasks.mockResolvedValue([makeTask()]);
        apiMocks.updateTask.mockResolvedValue({ task: makeTask({ priority: 3 }) });
        await renderTaskCenter(root);
        await openTaskMenu("task-1", true);
        await chooseTaskAction("tasks.high");
        expect(apiMocks.updateTask).toHaveBeenCalledOnce();
        expect(apiMocks.updateTask).toHaveBeenCalledWith("task-1", { priority: 3 });
    });

    it.each(["xlsx", "md"])("exports the clicked subtask as %s without exporting its parent", async format => {
        apiMocks.getTasks.mockResolvedValue([makeTask({ id: "parent" }), makeTask({ id: "child", parentId: "parent" })]);
        await renderTaskCenter(root);
        const expand = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.title === "tasks.expand");
        await act(async () => { expand?.click(); await flush(); });
        await openTaskMenu("child");
        await chooseTaskAction(format === "xlsx" ? "tasks.report.exportExcel" : "tasks.report.exportMarkdown");
        expect(reportExport).toHaveBeenLastCalledWith(format, expect.any(Function), "child");
        expect(host.querySelector("[role=menu]")).toBeNull();
    });

    async function chooseCopyToNoProject() {
        const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>("[role=menu] button"));
        const copyTarget = buttons[buttons.findIndex(button => button.textContent === "tasks.contextMenu.copyProject") + 1];
        expect(copyTarget.textContent).toBe("tasks.noProject");
        expect(copyTarget.disabled).toBe(false);
        await act(async () => { copyTarget.click(); await flush(); });
    }

    it("copies a task and its whole subtree into a project as new todo tasks without changing the originals", async () => {
        const original = makeTask({ title: "reuse me", description: "details", priority: 3, startDate: "2026-02-01", dueDate: "2026-02-03", dueAt: "2026-02-03T18:00", projectId: "p1", status: "doing", isCompleted: 0 });
        const child = makeTask({ id: "child", parentId: "task-1", title: "child", priority: 1, projectId: "p1", status: "done", isCompleted: 1 });
        const child2 = makeTask({ id: "child-2", parentId: "task-1", title: "child 2", projectId: "p1" });
        const grandchild = makeTask({ id: "grandchild", parentId: "child", title: "grandchild", dueDate: "2026-02-02", projectId: "p1" });
        apiMocks.getTasks.mockResolvedValue([original]);
        apiMocks.getTask.mockImplementation(async (id: string) => ({
            "task-1": { ...original, children: [child, child2] },
            child: { ...child, children: [grandchild] },
            "child-2": { ...child2, children: [] },
            grandchild: { ...grandchild, children: [] },
        } as Record<string, unknown>)[id]);
        let seq = 0;
        apiMocks.createTask.mockImplementation(async (data: Record<string, unknown>) => makeTask({ ...data, id: `copy-${++seq}` }));
        await renderTaskCenter(root);
        await openTaskMenu("task-1");
        await chooseCopyToNoProject();
        const plain = { description: "", priority: 2, startDate: null, dueDate: null, dueAt: null, projectId: null };
        expect(apiMocks.createTask.mock.calls.map(([data]) => data)).toEqual([
            { title: "reuse me", description: "details", priority: 3, startDate: "2026-02-01", dueDate: "2026-02-03", dueAt: "2026-02-03T18:00", projectId: null },
            { ...plain, title: "child", priority: 1, parentId: "copy-1" },
            { ...plain, title: "grandchild", dueDate: "2026-02-02", parentId: "copy-2" },
            { ...plain, title: "child 2", parentId: "copy-1" },
        ]);
        expect(apiMocks.updateTask).not.toHaveBeenCalled();
        expect(apiMocks.deleteTask).not.toHaveBeenCalled();
    });

    it("creates nothing when the subtree cannot be read", async () => {
        apiMocks.getTasks.mockResolvedValue([makeTask()]);
        apiMocks.getTask.mockImplementation(async (id: string) => {
            if (id === "task-1") return { ...makeTask(), children: [makeTask({ id: "child", parentId: "task-1" })] };
            throw new Error("offline");
        });
        await renderTaskCenter(root);
        await openTaskMenu("task-1");
        await chooseCopyToNoProject();
        expect(apiMocks.createTask).not.toHaveBeenCalled();
    });

    it("archived task menu restores the task tree and omits editing actions", async () => {
        apiMocks.getTasks.mockResolvedValue([makeTask({ archivedAt: "archived", isCompleted: 1 })]);
        apiMocks.archiveTask.mockResolvedValue({ success: true });
        await renderTaskCenter(root);
        await openTaskMenu("task-1");
        expect(host.querySelector("[role=menu]")!.textContent).not.toContain("tasks.contextMenu.reopen");
        expect(host.querySelector("[role=menu]")!.textContent).not.toContain("tasks.addChild");
        await chooseTaskAction("tasks.lifecycle.restore");
        expect(apiMocks.archiveTask).toHaveBeenCalledOnce();
        expect(apiMocks.archiveTask).toHaveBeenCalledWith("task-1", false);
        expect(apiMocks.updateTask).not.toHaveBeenCalled();
    });

    it("canceling delete leaves the task untouched", async () => {
        apiMocks.getTasks.mockResolvedValue([makeTask()]);
        const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
        try {
            await renderTaskCenter(root);
            await openTaskMenu("task-1");
            await chooseTaskAction("tasks.deleteTask");
            expect(confirm).toHaveBeenCalledOnce();
            expect(apiMocks.deleteTask).not.toHaveBeenCalled();
            expect(host.querySelector('[data-task-context-id="task-1"]')).not.toBeNull();
        } finally { confirm.mockRestore(); }
    });

    it("switching workspace closes the context menu before any action can run", async () => {
        apiMocks.getTasks.mockResolvedValue([makeTask()]);
        await renderTaskCenter(root);
        await openTaskMenu("task-1");
        await act(async () => { window.dispatchEvent(new Event("nowen:workspace-changed")); await flush(); });
        expect(host.querySelector("[role=menu]")).toBeNull();
        expect(apiMocks.toggleTask).not.toHaveBeenCalled();
        expect(apiMocks.deleteTask).not.toHaveBeenCalled();
    });

    it("does not offer archiving while a loaded descendant is still incomplete", async () => {
        apiMocks.getTasks.mockResolvedValue([makeTask({ isCompleted: 1 }), makeTask({ id: "child", parentId: "task-1" })]);
        await renderTaskCenter(root);
        await openTaskMenu("task-1");
        const archive = Array.from(host.querySelectorAll<HTMLButtonElement>("[role=menu] button")).find(button => button.textContent === "tasks.lifecycle.archive")!;
        expect(archive.disabled).toBe(true);
        expect(apiMocks.archiveTask).not.toHaveBeenCalled();
    });

    describe("calendar view", () => {
        const createPanel = () => host.querySelector<HTMLElement>("#task-calendar-create-panel")!;
        const createButton = () => host.querySelector<HTMLButtonElement>("button[aria-controls='task-calendar-create-panel']")!;
        const titleInput = () => host.querySelector<HTMLInputElement>("input[aria-label='tasks.newTask']")!;
        const isOpen = (element: HTMLElement) => !element.classList.contains("hidden");
        const typeTitle = async (value: string) => {
            await act(async () => {
                setInputValue(titleInput(), value);
                titleInput().dispatchEvent(new Event("input", { bubbles: true }));
                await flush();
            });
        };
        const submit = async () => {
            await act(async () => {
                host.querySelector<HTMLButtonElement>("[aria-label='tasks.add']")!.click();
                await flush();
            });
        };

        beforeEach(() => {
            localStorage.setItem("nowen.taskCenter.viewMode.v1", "calendar");
        });

        it("puts search and tools in one toolbar and opens quick add only on demand", async () => {
            await renderTaskCenter(root);

            const toolbar = host.querySelector<HTMLElement>("[data-task-calendar-toolbar]")!;
            expect(toolbar).not.toBeNull();
            expect(toolbar.querySelector("input[aria-label='tasks.search']")).not.toBeNull();
            expect(host.querySelectorAll("input[placeholder='tasks.searchPlaceholder']")).toHaveLength(1);
            // The separate 「更多工具」 row is gone; its tools live in the toolbar menu.
            expect(host.querySelector("details")).toBeNull();
            expect(toolbar.querySelector("#task-calendar-more-tools")?.textContent).toContain("tasks.templates.button");

            const panel = createPanel();
            expect(panel.getAttribute("role")).toBe("dialog");
            expect(panel.hasAttribute("data-task-create-popover")).toBe(true);
            expect(isOpen(panel)).toBe(false);
            expect(createButton().getAttribute("aria-expanded")).toBe("false");

            await act(async () => { createButton().click(); await flush(); });
            expect(isOpen(panel)).toBe(true);
            expect(createButton().getAttribute("aria-expanded")).toBe("true");
            expect(document.activeElement).toBe(titleInput());
        });

        it("keeps an unsent draft when the popover closes and returns focus to 「＋」", async () => {
            await renderTaskCenter(root);
            await act(async () => { createButton().click(); await flush(); });
            await typeTitle("明天上午9点 写周报");

            await act(async () => {
                titleInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
                await flush();
            });
            expect(isOpen(createPanel())).toBe(false);
            expect(document.activeElement).toBe(createButton());
            expect(titleInput().value).toBe("明天上午9点 写周报");
            expect(createButton().title).toBe("tasks.calendarCreateDraft");
            expect(apiMocks.createTask).not.toHaveBeenCalled();

            // A click elsewhere also closes it without dropping the draft.
            await act(async () => { createButton().click(); await flush(); });
            await act(async () => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); await flush(); });
            expect(isOpen(createPanel())).toBe(false);
            expect(titleInput().value).toBe("明天上午9点 写周报");
        });

        it("ignores Escape while an input method is composing", async () => {
            await renderTaskCenter(root);
            await act(async () => { createButton().click(); await flush(); });
            await act(async () => {
                titleInput().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, isComposing: true }));
                await flush();
            });
            expect(isOpen(createPanel())).toBe(true);
        });

        it("creates once, closes the popover and keeps the calendar context", async () => {
            const { toast } = await import("@/lib/toast");
            await renderTaskCenter(root);
            await act(async () => { createButton().click(); await flush(); });
            await typeTitle("明天上午9点 写周报");
            await submit();

            expect(apiMocks.createTask).toHaveBeenCalledOnce();
            expect(apiMocks.createTask).toHaveBeenCalledWith(expect.objectContaining({
                title: "写周报",
                dueDate: "2026-07-09",
                dueAt: "2026-07-09T09:00",
            }));
            expect(isOpen(createPanel())).toBe(false);
            expect(document.activeElement).toBe(createButton());
            expect(titleInput().value).toBe("");
            expect(toast.success).toHaveBeenCalledWith("tasks.toast.created");
            expect(localStorage.getItem("nowen.taskCenter.viewMode.v1")).toBe("calendar");
            expect(host.querySelector("[data-task-calendar-toolbar]")).not.toBeNull();
        });

        it("keeps the input and says so when creating fails, then retries once", async () => {
            await renderTaskCenter(root);
            await act(async () => { createButton().click(); await flush(); });
            await typeTitle("提交报销");
            apiMocks.createTask.mockRejectedValueOnce(new Error("offline"));
            const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
            try {
                await submit();
            } finally {
                consoleError.mockRestore();
            }

            expect(isOpen(createPanel())).toBe(true);
            expect(titleInput().value).toBe("提交报销");
            expect(createPanel().querySelector("[role='alert']")?.textContent).toBe("tasks.calendarCreateFailed");

            await submit();
            expect(apiMocks.createTask).toHaveBeenCalledTimes(2);
            expect(isOpen(createPanel())).toBe(false);
            expect(createPanel().querySelector("[role='alert']")).toBeNull();
        });

        it("does not report a created task as failed when the stats refresh fails", async () => {
            await renderTaskCenter(root);
            await act(async () => { createButton().click(); await flush(); });
            await typeTitle("提交报销");
            apiMocks.getTaskStats.mockRejectedValueOnce(new Error("stats offline"));
            const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
            try {
                await submit();
            } finally {
                consoleError.mockRestore();
            }

            expect(apiMocks.createTask).toHaveBeenCalledOnce();
            expect(isOpen(createPanel())).toBe(false);
            expect(createPanel().querySelector("[role='alert']")).toBeNull();
            expect(titleInput().value).toBe("");
        });

        it("opens the popover from the N shortcut", async () => {
            await renderTaskCenter(root);
            await act(async () => {
                document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
                await flush();
            });
            expect(isOpen(createPanel())).toBe(true);
            expect(document.activeElement).toBe(titleInput());
        });

        it("closes the tools menu with Escape and returns focus to its button", async () => {
            await renderTaskCenter(root);
            const menuButton = host.querySelector<HTMLButtonElement>("button[aria-controls='task-calendar-more-tools']")!;
            const menu = host.querySelector<HTMLElement>("#task-calendar-more-tools")!;
            await act(async () => { menuButton.click(); await flush(); });
            expect(isOpen(menu)).toBe(true);
            expect(menuButton.getAttribute("aria-expanded")).toBe("true");

            await act(async () => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
                await flush();
            });
            expect(isOpen(menu)).toBe(false);
            expect(document.activeElement).toBe(menuButton);
        });

        it("brings the inline quick add back, with its draft, after switching to the list view", async () => {
            await renderTaskCenter(root);
            await act(async () => { createButton().click(); await flush(); });
            await typeTitle("整理发票");

            const select = host.querySelector<HTMLSelectElement>("select")!;
            await act(async () => {
                select.value = "list";
                select.dispatchEvent(new Event("change", { bubbles: true }));
                await flush();
            });

            expect(host.querySelector("[data-task-calendar-toolbar]")).toBeNull();
            expect(host.querySelector("[data-task-toolbar]")).not.toBeNull();
            const section = host.querySelector<HTMLElement>("[data-task-quick-add]")!.parentElement!;
            expect(section.hasAttribute("data-task-create-popover")).toBe(false);
            expect(section.getAttribute("role")).toBeNull();
            expect(section.classList.contains("hidden")).toBe(false);
            expect(titleInput().value).toBe("整理发票");
            expect(host.querySelector("details")).toBeNull();
            expect(host.querySelector("#task-more-tools")).not.toBeNull();
        });
    });

    describe("unified toolbar and quick filters", () => {
        it("renders search and grouped tools in a single toolbar in list view without legacy rows", async () => {
            await renderTaskCenter(root);

            const toolbar = host.querySelector<HTMLElement>("[data-task-toolbar]")!;
            expect(toolbar).not.toBeNull();
            expect(toolbar.querySelector("input[aria-label='tasks.search']")).not.toBeNull();
            expect(host.querySelectorAll("input[placeholder='tasks.searchPlaceholder']")).toHaveLength(1);
            expect(host.querySelector("details")).toBeNull();

            const menuButton = toolbar.querySelector<HTMLButtonElement>("button[aria-controls='task-more-tools']")!;
            const menu = toolbar.querySelector<HTMLElement>("#task-more-tools")!;
            expect(menu.textContent).toContain("tasks.quickCaptureToInbox");
            expect(menu.textContent).toContain("tasks.templates.button");
            expect(menu.textContent).toContain("tasks.selectMode");
            expect(menu.textContent).toContain("tasks.report.open");

            await act(async () => { menuButton.click(); await flush(); });
            expect(menu.classList.contains("hidden")).toBe(false);
            expect(menuButton.getAttribute("aria-expanded")).toBe("true");
            const quickAddContainer = host.querySelector<HTMLElement>("[data-task-quick-add]")!.parentElement!;
            expect(toolbar.className).toContain("z-50");
            expect(quickAddContainer.className).toContain("z-30");

            await act(async () => {
                window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
                await flush();
            });
            expect(menu.classList.contains("hidden")).toBe(true);
            expect(document.activeElement).toBe(menuButton);
        });

        it("keeps every batch action in a narrow toolbar as a named icon instead of wrapping its text", async () => {
            apiMocks.getTasks.mockResolvedValue([makeTask({ id: "task-batch", title: "Batch me" })]);
            const measured = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 348, 56));
            try {
                await renderTaskCenter(root);
                const toolbar = host.querySelector<HTMLElement>("[data-task-toolbar]")!;
                const enter = [...toolbar.querySelectorAll<HTMLButtonElement>("#task-more-tools button")].find((button) => button.textContent === "tasks.selectMode")!;
                await act(async () => { enter.click(); await flush(); });
                for (const name of ["tasks.selectAll", "tasks.batchComplete", "tasks.batchDelete", "tasks.batchCancel"]) {
                    const button = toolbar.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
                    expect(button, name).not.toBeNull();
                    expect(button!.title).toBe(name);
                    expect(button!.textContent?.trim()).toBe("");
                }
                await act(async () => { toolbar.querySelector<HTMLButtonElement>('button[aria-label="tasks.batchCancel"]')!.click(); await flush(); });
                expect(toolbar.querySelector('button[aria-label="tasks.batchCancel"]')).toBeNull();
            } finally {
                measured.mockRestore();
            }
        });

        it("filters the task list with the contextual quick-filter strip and resets cleanly", async () => {
            apiMocks.getTasks.mockResolvedValue([
                makeTask({ id: "t-high", title: "紧急发布", priority: 3, dueDate: "2026-07-09", projectId: "p1" }),
                makeTask({ id: "t-plain", title: "普通整理", priority: 2, dueDate: null, projectId: null }),
            ]);
            await renderTaskCenter(root);

            const bar = host.querySelector<HTMLElement>("[data-task-quick-filter-bar]")!;
            expect(bar).not.toBeNull();
            expect(host.querySelectorAll("[data-task-context-id]")).toHaveLength(2);

            const highButton = Array.from(bar.querySelectorAll<HTMLButtonElement>("button"))
                .find((button) => button.textContent?.includes("tasks.toolbar.filterHighPriority"))!;
            await act(async () => { highButton.click(); await flush(); });
            expect(host.querySelectorAll("[data-task-context-id]")).toHaveLength(1);
            expect(host.querySelector('[data-task-context-id="t-high"]')).not.toBeNull();

            const unassignedButton = Array.from(bar.querySelectorAll<HTMLButtonElement>("button"))
                .find((button) => button.textContent?.includes("tasks.toolbar.filterUnassigned"))!;
            await act(async () => { unassignedButton.click(); await flush(); });
            expect(host.querySelectorAll("[data-task-context-id]")).toHaveLength(1);
            expect(host.querySelector('[data-task-context-id="t-plain"]')).not.toBeNull();

            const allButton = Array.from(bar.querySelectorAll<HTMLButtonElement>("button"))
                .find((button) => button.textContent?.includes("tasks.toolbar.filterAll"))!;
            await act(async () => { allButton.click(); await flush(); });
            expect(host.querySelectorAll("[data-task-context-id]")).toHaveLength(2);
        });
    });

    describe("assigned to me view", () => {
        it("updates sidebar active state, toolbar header, and task requests cleanly for assigned-to-me and project switching", async () => {
            apiMocks.currentWorkspace = "ws-team";
            const project = { id: "proj-1", name: "cardputerZero", color: "#3b82f6", taskCount: 2, completedCount: 0, progress: 0 };
            apiMocks.getTaskProjects.mockResolvedValue([project]);
            apiMocks.getTaskStats.mockResolvedValue(makeStats({ total: 2, pending: 2, assignedToMe: 2 }));
            const myTask = makeTask({ id: "t-mine", workspaceId: "ws-team", title: "指派给我的任务", assigneeId: "user-1", assigneeName: "alice" });
            const otherTask = makeTask({ id: "t-other", workspaceId: "ws-team", title: "别人的任务", assigneeId: "user-2", assigneeName: "bob" });
            apiMocks.getTasks.mockImplementation(async (_filter?: string, _noteId?: string, projectId?: string, assigneeId?: string) => {
                if (assigneeId === "me") return [myTask];
                if (projectId === project.id) return [otherTask];
                return [myTask, otherTask];
            });

            await renderTaskCenter(root);
            expect(host.querySelectorAll("[data-task-context-id]")).toHaveLength(2);
            expect(host.querySelector("[data-task-toolbar] h1")?.textContent).toBe("tasks.allTasks");

            const desktopNav = host.querySelector<HTMLElement>("nav")!;
            const allTasksBtn = Array.from(desktopNav.querySelectorAll<HTMLButtonElement>("button"))
                .find((b) => b.textContent?.includes("tasks.allTasks"))!;
            const assignedButtons = Array.from(host.querySelectorAll<HTMLButtonElement>("button"))
                .filter((b) => b.textContent?.includes("editorTaskAudit.taskCenterImpl1"));
            // Both desktop sidebar and mobile filter bar should expose the assigned-to-me entry with its count badge
            expect(assignedButtons.length).toBeGreaterThanOrEqual(2);
            for (const btn of assignedButtons) {
                expect(btn.querySelector("[data-assigned-count]")?.textContent).toBe("2");
            }
            const desktopAssignedBtn = Array.from(desktopNav.querySelectorAll<HTMLButtonElement>("button"))
                .find((b) => b.textContent?.includes("editorTaskAudit.taskCenterImpl1"))!;

            await act(async () => { desktopAssignedBtn.click(); await flush(); });

            expect(apiMocks.getTasks).toHaveBeenLastCalledWith("all", undefined, undefined, "me");
            expect(host.querySelectorAll("[data-task-context-id]")).toHaveLength(1);
            expect(host.querySelector('[data-task-context-id="t-mine"]')).not.toBeNull();
            expect(desktopAssignedBtn.getAttribute("aria-pressed")).toBe("true");
            expect(allTasksBtn.className).not.toContain("text-accent-primary");
            expect(host.querySelector("[data-task-toolbar] h1")?.textContent).toBe("editorTaskAudit.taskCenterImpl1");

            // Switching from assigned-to-me to a desktop project clears assignedToMeOnly
            const projectBtn = Array.from(desktopNav.querySelectorAll<HTMLButtonElement>("button"))
                .find((b) => b.textContent?.includes("cardputerZero"))!;
            await act(async () => { projectBtn.click(); await flush(); });

            expect(apiMocks.getTasks).toHaveBeenLastCalledWith("all", undefined, project.id, undefined);
            expect(desktopAssignedBtn.getAttribute("aria-pressed")).toBe("false");
            expect(host.querySelector("[data-task-toolbar] h1")?.textContent).toBe("cardputerZero");

            // Switching to another centerMode (e.g. habits) and then clicking assigned-to-me activates it cleanly
            await act(async () => { desktopAssignedBtn.click(); await flush(); });
            expect(desktopAssignedBtn.getAttribute("aria-pressed")).toBe("true");
            const habitsBtn = Array.from(desktopNav.querySelectorAll<HTMLButtonElement>("button"))
                .find((b) => b.textContent?.includes("habits.title"))!;
            await act(async () => { habitsBtn.click(); await flush(); });
            await act(async () => { desktopAssignedBtn.click(); await flush(); });
            expect(desktopAssignedBtn.getAttribute("aria-pressed")).toBe("true");
            expect(host.querySelector("[data-task-toolbar] h1")?.textContent).toBe("editorTaskAudit.taskCenterImpl1");
        });
    });

});
