import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Habit,
  HabitCheckin,
  HabitStats,
  Task,
  TaskFilter,
  TaskStats,
} from "@/types";
import {
  deriveOfflineTaskStats,
  filterOfflineTasks,
  installTaskOfflineApi,
} from "@/lib/taskOfflineApi";

function setOnline(value: boolean) {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value,
  });
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    userId: "user-1",
    workspaceId: null,
    title: "任务",
    description: "",
    priority: 2,
    dueDate: null,
    dueAt: null,
    startDate: null,
    noteId: null,
    parentId: null,
    isCompleted: 0,
    completedAt: null,
    sortOrder: 0,
    projectId: null,
    status: "todo",
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  } as Task;
}

function habit(overrides: Partial<Habit> = {}): Habit {
  return {
    id: "habit-1",
    userId: "user-1",
    workspaceId: null,
    title: "喝水",
    icon: "💧",
    color: "#6366f1",
    sortOrder: 0,
    archivedAt: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeJwt(userId: string): string {
  const payload = btoa(JSON.stringify({ typ: "login", userId, username: userId }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
}

function createApi() {
  const taskStats: TaskStats = {
    total: 1,
    completed: 0,
    pending: 1,
    today: 0,
    overdue: 0,
    week: 0,
  };
  const habitStats: HabitStats = {
    totalCheckins: 0,
    checkinDays: 0,
    currentStreak: 0,
    successCount: 0,
    partialCount: 0,
    failureCount: 0,
    habitCount: 1,
  };

  const native = {
    getTasks: vi.fn<[filter?: TaskFilter, noteId?: string, projectId?: string, assigneeId?: string], Promise<Task[]>>(async () => [task()]),
    getTaskStats: vi.fn(async () => taskStats),
    createTask: vi.fn(async (data: Partial<Task>) => task({ id: "server-task", ...data })),
    updateTask: vi.fn(async (id: string, data: Partial<Task>) => ({
      task: task({ id, ...data }),
      generatedTask: null,
    })),
    toggleTask: vi.fn(async (id: string) => ({
      task: task({ id, isCompleted: 1, status: "done" }),
      generatedTask: null,
    })),
    deleteTask: vi.fn(async (_id: string) => ({ success: true })),
    stopTaskRecurrence: vi.fn<[id: string], Promise<{ success: boolean; affected: number }>>().mockResolvedValue({ success: true, affected: 2 }),
    getHabits: vi.fn(async (_includeArchived?: boolean, _checkinDate?: string) => [habit()]),
    getHabitStats: vi.fn(async (_includeArchived?: boolean, _checkinDate?: string) => habitStats),
    getHabitCheckinLog: vi.fn(async (_params?: { from?: string; to?: string; includeArchived?: boolean }) => []),
    createHabit: vi.fn(async (data: { title: string; icon?: string; color?: string; sortOrder?: number }) => (
      habit({ id: "server-habit", ...data })
    )),
    updateHabit: vi.fn(async (id: string, data: Partial<Habit>) => habit({ id, ...data })),
    archiveHabit: vi.fn(async (id: string, archived = true) => habit({
      id,
      archivedAt: archived ? "2026-08-01T01:00:00.000Z" : null,
    })),
    deleteHabit: vi.fn(async (_id: string) => ({ success: true })),
    checkInHabit: vi.fn(async (id: string, data: { status: "success" | "partial" | "failure"; note?: string; checkinDate?: string }) => ({
      id: "server-checkin",
      habitId: id,
      userId: "user-1",
      workspaceId: null,
      checkinDate: data.checkinDate || "2026-08-01",
      status: data.status,
      note: data.note || "",
      createdAt: "2026-08-01T01:00:00.000Z",
      updatedAt: "2026-08-01T01:00:00.000Z",
    } satisfies HabitCheckin)),
  };

  return { api: { ...native }, native };
}

beforeEach(() => {
  localStorage.clear();
  setOnline(true);
});

describe("taskOfflineApi", () => {
  it("DCC-006: task refresh rejects delayed data after switching workspace and preserves the new workspace cache", async () => {
    const { api, native } = createApi();
    let workspaceId = "personal";
    installTaskOfflineApi(api, { getServerUrl: () => "https://todo.test", getWorkspaceId: () => workspaceId });
    let finishTasks!: (tasks: Task[]) => void;
    let finishStats!: (stats: TaskStats) => void;
    native.getTasks.mockImplementationOnce(() => new Promise((resolve) => { finishTasks = resolve; }));
    native.getTaskStats.mockImplementationOnce(() => new Promise((resolve) => { finishStats = resolve; }));
    const staleReads = Promise.allSettled([api.getTasks("history"), api.getTaskStats()]);
    await vi.waitFor(() => {
      expect(native.getTasks).toHaveBeenCalledOnce();
      expect(native.getTaskStats).toHaveBeenCalledOnce();
    });

    workspaceId = "team";
    native.getTasks.mockResolvedValue([task({ id: "team-task", workspaceId })]);
    expect((await api.getTasks("history")).map(({ id }) => id)).toEqual(["team-task"]);

    finishTasks([task({ id: "private-task" })]);
    finishStats({ total: 100, completed: 0, pending: 100, today: 0, overdue: 0, week: 0 });
    expect((await staleReads).map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    setOnline(false);
    native.getTasks.mockRejectedValue(new TypeError("Failed to fetch"));
    native.getTaskStats.mockRejectedValue(new TypeError("Failed to fetch"));
    expect((await api.getTasks("history")).map(({ id }) => id)).toEqual(["team-task"]);
    expect(await api.getTaskStats()).toMatchObject({ total: 1 });
  });

  it("persists an offline series delete through restart, failed replay and stale server refresh", async () => {
    const fixture = createApi();
    const rows = [task({id:"root",repeatRule:"daily"}),task({id:"next",repeatGroupId:"root",repeatRule:"daily"}),task({id:"child",parentId:"next"}),task({id:"other"})];
    fixture.native.getTasks.mockResolvedValue(rows);
    const options = {getServerUrl:() => "https://repeat.test",getWorkspaceId:() => "personal",getScopeKey:() => "repeat-delete"};
    installTaskOfflineApi(fixture.api,options); await fixture.api.getTasks("history");
    setOnline(false); await (fixture.api.deleteTask as (id:string,mode:string)=>Promise<unknown>)("next","series");
    const restarted = createApi(); restarted.native.getTasks.mockResolvedValue(rows);
    restarted.native.deleteTask.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const controller = installTaskOfflineApi(restarted.api,options);
    expect((await restarted.api.getTasks("history")).map(row => row.id)).toEqual(["other"]);
    setOnline(true); await controller.flush(); expect(controller.pending()).toBe(1);
    restarted.native.deleteTask.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect((await restarted.api.getTasks("history")).map(row => row.id)).toEqual(["other"]);
    expect(controller.pending()).toBe(1);
    await controller.flush(); expect(controller.pending()).toBe(0);
    expect(restarted.native.deleteTask).toHaveBeenLastCalledWith("next","series");
    restarted.native.getTasks.mockResolvedValue([...rows,task({id:"late",repeatGroupId:"root",repeatRule:"daily"})]);
    expect((await restarted.api.getTasks("history")).map(row => row.id)).toEqual(["other"]);
  });
  it("keeps offline stop intent over old snapshots and replays it after restart", async () => {
    const fixture=createApi(); const rows=[task({id:"root",repeatRule:"daily"}),task({id:"next",repeatGroupId:"root",repeatRule:"daily"})];
    fixture.native.getTasks.mockResolvedValue(rows);
    const options={getServerUrl:() => "https://repeat.test",getWorkspaceId:() => "personal",getScopeKey:() => "repeat-stop"};
    installTaskOfflineApi(fixture.api,options); await fixture.api.getTasks("history"); setOnline(false);
    await fixture.api.stopTaskRecurrence("next");
    const restarted=createApi(); restarted.native.getTasks.mockResolvedValue(rows);
    restarted.native.stopTaskRecurrence.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const controller=installTaskOfflineApi(restarted.api,options);setOnline(true);
    expect((await restarted.api.getTasks("history")).every(row=>row.repeatRule==="none")).toBe(true);
    expect(controller.pending()).toBe(1);
    restarted.native.getTasks.mockResolvedValue(rows.map(row=>({...row,repeatRule:"none"})) as Task[]);
    await controller.flush();expect(controller.pending()).toBe(0);
    expect(restarted.native.stopTaskRecurrence).toHaveBeenLastCalledWith("next");
    restarted.native.getTasks.mockResolvedValue(rows);
    expect((await restarted.api.getTasks("history")).every(row=>row.repeatRule==="none")).toBe(true);
  });
  it("deleting while an offline create is in flight hides its delayed response and queues its server deletion",async()=>{
    const {api,native}=createApi();setOnline(false);
    const controller=installTaskOfflineApi(api,{getServerUrl:()=>"https://repeat.test",getWorkspaceId:()=>"personal",getScopeKey:()=>"inflight-create-delete"});
    const created=await api.createTask({title:"Remove me"});
    let finish:(row:Task)=>void=()=>{};native.createTask.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    setOnline(true);const flushing=controller.flush();await Promise.resolve();await api.deleteTask(created.id);
    finish(task({id:"server-task"}));await flushing;
    expect(native.deleteTask).toHaveBeenCalledWith("server-task");expect(controller.pending()).toBe(0);
    native.getTasks.mockResolvedValue([task({id:"server-task"})]);expect(await api.getTasks("history")).toEqual([]);
  });
  it("keeps an offline task-tree archive across reinitialization and failed replay", async () => {
    const fixture = createApi();
    const rows = [task({id:"root",isCompleted:1,status:"done",completedAt:new Date().toISOString()}),task({id:"child",parentId:"root",isCompleted:1,status:"done",completedAt:new Date().toISOString()})];
    fixture.native.getTasks.mockResolvedValue(rows);
    const remoteArchive = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const api = {...fixture.api,archiveTask:remoteArchive};
    const options = {getServerUrl:() => "https://archive.test",getWorkspaceId:() => "personal",getScopeKey:() => "archive-restart"};
    const controller = installTaskOfflineApi(api,options);
    await api.getTasks("all");setOnline(false);
    await api.archiveTask("root",true);
    expect(controller.pending()).toBe(1);
    expect((await api.getTasks("all")).length).toBe(0);
    expect((await api.getTasks("archived")).length).toBe(2);
    const reopened = {...createApi().api,archiveTask:remoteArchive};
    reopened.getTasks = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const restarted = installTaskOfflineApi(reopened,options);
    expect((await reopened.getTasks("archived")).length).toBe(2);
    setOnline(true);await restarted.flush();expect(restarted.pending()).toBe(1);
    expect((await reopened.getTasks("completed-today")).length).toBe(2);
  });
  it("uses cached task and habit lists when the network is unavailable", async () => {
    const { api, native } = createApi();
    installTaskOfflineApi(api, {
      getServerUrl: () => "https://example.test",
      getWorkspaceId: () => "personal",
      getScopeKey: () => "cache-fallback",
    });

    await api.getTasks("all");
    await api.getHabits(true, "2026-08-01");

    setOnline(false);
    native.getTasks.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    native.getHabits.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(api.getTasks("all")).resolves.toMatchObject([{ id: "task-1" }]);
    await expect(api.getHabits(true, "2026-08-01")).resolves.toMatchObject([{ id: "habit-1" }]);
  });

  it("queues an offline task create and remaps it after reconnect", async () => {
    setOnline(false);
    const { api, native } = createApi();
    const controller = installTaskOfflineApi(api, {
      getServerUrl: () => "https://example.test",
      getWorkspaceId: () => "personal",
      getScopeKey: () => "task-create",
    });

    const created = await api.createTask({ title: "离线创建" });
    expect(created.id).toMatch(/^local-task:/);
    expect(controller.pending()).toBe(1);
    expect(native.createTask).not.toHaveBeenCalled();

    setOnline(true);
    await controller.flush();

    expect(controller.pending()).toBe(0);
    expect(native.createTask).toHaveBeenCalledWith(expect.objectContaining({ title: "离线创建" }));
  });

  it("compacts updates into an offline create before replay", async () => {
    setOnline(false);
    const { api, native } = createApi();
    const controller = installTaskOfflineApi(api, {
      getServerUrl: () => "https://example.test",
      getWorkspaceId: () => "personal",
      getScopeKey: () => "task-compact",
    });

    const created = await api.createTask({ title: "初始标题" });
    await api.updateTask(created.id, { title: "最终标题", priority: 3 });
    expect(controller.pending()).toBe(1);

    setOnline(true);
    await controller.flush();

    expect(native.createTask).toHaveBeenCalledWith(expect.objectContaining({
      title: "最终标题",
      priority: 3,
    }));
    expect(controller.pending()).toBe(0);
  });

  it("keeps a blocked local update on top of a newer server snapshot", async () => {
    const { api, native } = createApi();
    const controller = installTaskOfflineApi(api, {
      getServerUrl: () => "https://example.test",
      getWorkspaceId: () => "personal",
      getScopeKey: () => "pending-overlay",
    });

    await api.getTasks("all");
    setOnline(false);
    await api.updateTask("task-1", { title: "离线标题" });

    setOnline(true);
    native.updateTask.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { status: 403 }));
    native.getTasks.mockResolvedValueOnce([task({ title: "服务器旧标题" })]);

    await expect(api.getTasks("all")).resolves.toMatchObject([
      { id: "task-1", title: "离线标题" },
    ]);
    expect(controller.pending()).toBe(1);
  });

  it("can delete with the original local id after the create was remapped", async () => {
    setOnline(false);
    const { api, native } = createApi();
    const controller = installTaskOfflineApi(api, {
      getServerUrl: () => "https://example.test",
      getWorkspaceId: () => "personal",
      getScopeKey: () => "mapped-delete",
    });

    const created = await api.createTask({ title: "稍后删除" });
    setOnline(true);
    await controller.flush();

    setOnline(false);
    await api.deleteTask(created.id);
    native.getTasks.mockResolvedValueOnce([task({ id: "server-task", title: "稍后删除" })]);
    await expect(api.getTasks("all")).resolves.toEqual([]);

    setOnline(true);
    await controller.flush();
    expect(native.deleteTask).toHaveBeenCalledWith("server-task");
    expect(controller.pending()).toBe(0);
  });

  it("keeps an offline habit check-in and replays it after reconnect", async () => {
    const { api, native } = createApi();
    const controller = installTaskOfflineApi(api, {
      getServerUrl: () => "https://example.test",
      getWorkspaceId: () => "personal",
      getScopeKey: () => "habit-checkin",
    });

    await api.getHabits(true, "2026-08-01");
    setOnline(false);

    const checkin = await api.checkInHabit("habit-1", {
      status: "success",
      note: "完成",
      checkinDate: "2026-08-01",
    });
    expect(checkin.id).toMatch(/^local-checkin:/);
    expect(controller.pending()).toBe(1);

    native.getHabits.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(api.getHabits(true, "2026-08-01")).resolves.toMatchObject([
      { id: "habit-1", todayStatus: "success", todayNote: "完成" },
    ]);

    setOnline(true);
    await controller.flush();
    expect(native.checkInHabit).toHaveBeenCalledWith("habit-1", expect.objectContaining({
      status: "success",
      checkinDate: "2026-08-01",
    }));
    expect(controller.pending()).toBe(0);
  });

  it("derives filters and statistics from the cached task snapshot", () => {
    const current = new Date();
    const key = [
      current.getFullYear(),
      String(current.getMonth() + 1).padStart(2, "0"),
      String(current.getDate()).padStart(2, "0"),
    ].join("-");
    const tasks = [
      task({ id: "today", dueDate: key }),
      task({ id: "done", dueDate: key, isCompleted: 1, status: "done" }),
    ];

    expect(filterOfflineTasks(tasks, "today").map((item) => item.id)).toEqual(["today"]);
    expect(deriveOfflineTaskStats(tasks)).toMatchObject({
      total: 2,
      completed: 1,
      pending: 1,
      today: 1,
    });
  });

  it("treats same-day tasks whose dueAt time has already passed as overdue in both list and stats", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 11, 23, 23, 5, 0));
      const tasks = [
        task({ id: "today-past-time", dueDate: "2026-12-23", dueAt: "2026-12-23T09:00" }),
        task({ id: "today-future-time", dueDate: "2026-12-23", dueAt: "2026-12-23T23:30" }),
        task({ id: "today-date-only", dueDate: "2026-12-23", dueAt: null }),
        task({ id: "yesterday-date-only", dueDate: "2026-12-22", dueAt: null }),
        task({ id: "today-past-done", dueDate: "2026-12-23", dueAt: "2026-12-23T08:00", isCompleted: 1, status: "done" }),
      ];

      expect(filterOfflineTasks(tasks, "overdue").map((item) => item.id)).toEqual([
        "today-past-time",
        "yesterday-date-only",
      ]);
      expect(deriveOfflineTaskStats(tasks)).toMatchObject({
        total: 5,
        overdue: 2,
        today: 3,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("filters workspace tasks by assigneeId='me', 'unassigned', and explicit user id both online and offline without truncating cache", async () => {
    localStorage.setItem("nowen-token", makeJwt("user-me"));
    const { api, native } = createApi();
    const workspaceTasks = [
      task({ id: "mine", workspaceId: "ws-1", userId: "user-other", assigneeId: "user-me", assigneeName: "Me" }),
      task({ id: "theirs", workspaceId: "ws-1", userId: "user-me", assigneeId: "user-other", assigneeName: "Other" }),
      task({ id: "unassigned", workspaceId: "ws-1", userId: "user-me", assigneeId: null, assigneeName: null }),
    ];
    native.getTasks.mockResolvedValue(workspaceTasks);

    installTaskOfflineApi(api, {
      getServerUrl: () => "https://todo.test",
      getWorkspaceId: () => "ws-1",
      getScopeKey: () => "assignee-filter",
    });

    expect((await api.getTasks("all", undefined, undefined, "me")).map((t) => t.id)).toEqual(["mine"]);
    expect((await api.getTasks("all", undefined, undefined, "unassigned")).map((t) => t.id)).toEqual(["unassigned"]);
    expect((await api.getTasks("all", undefined, undefined, "user-other")).map((t) => t.id)).toEqual(["theirs"]);
    // Full workspace cache must remain intact after assignee-filtered reads
    expect((await api.getTasks("all")).map((t) => t.id)).toEqual(["mine", "theirs", "unassigned"]);

    // Offline read & optimistic reassignment must stay consistent
    setOnline(false);
    native.getTasks.mockRejectedValue(new TypeError("Failed to fetch"));
    expect((await api.getTasks("all", undefined, undefined, "me")).map((t) => t.id)).toEqual(["mine"]);
    native.getTaskStats.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await api.getTaskStats()).toMatchObject({ total: 3, assignedToMe: 1 });

    await api.updateTask("unassigned", { assigneeId: "user-me" });
    await api.updateTask("mine", { assigneeId: "user-other" });
    expect((await api.getTasks("all", undefined, undefined, "me")).map((t) => t.id)).toEqual(["unassigned"]);
    expect(await api.getTaskStats()).toMatchObject({ total: 3, assignedToMe: 1 });

    await api.updateTask("theirs", { assigneeId: "user-me" });
    expect(await api.getTaskStats()).toMatchObject({ total: 3, assignedToMe: 2 });
  });

  it("delegates assigneeId='me' to native online when token lacks a decodable userId and hides tasks offline", async () => {
    localStorage.setItem("nowen-token", "opaque-non-jwt-token");
    const { api, native } = createApi();
    const allTasks = [
      task({ id: "mine", workspaceId: "ws-1", assigneeId: "user-me" }),
      task({ id: "theirs", workspaceId: "ws-1", assigneeId: "user-other" }),
    ];
    native.getTasks.mockImplementation(async (_filter, _noteId, _projectId, assigneeId) => (
      assigneeId === "me" ? [allTasks[0]] : allTasks
    ));

    installTaskOfflineApi(api, {
      getServerUrl: () => "https://todo.test",
      getWorkspaceId: () => "ws-1",
      getScopeKey: () => "assignee-opaque-token",
    });

    // Prime full cache first, then request assigned-to-me
    expect((await api.getTasks("all")).map((t) => t.id)).toEqual(["mine", "theirs"]);
    expect((await api.getTasks("all", undefined, undefined, "me")).map((t) => t.id)).toEqual(["mine"]);
    expect(native.getTasks).toHaveBeenLastCalledWith("all", undefined, undefined, "me");

    // Cache must still hold all tasks when offline, while 'me' without userId returns empty safely
    setOnline(false);
    native.getTasks.mockRejectedValue(new TypeError("Failed to fetch"));
    expect((await api.getTasks("all")).map((t) => t.id)).toEqual(["mine", "theirs"]);
    expect(await api.getTasks("all", undefined, undefined, "me")).toEqual([]);
  });
});
