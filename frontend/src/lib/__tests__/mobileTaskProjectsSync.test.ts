import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { api } from "../api";
import { setCurrentWorkspace } from "../api.impl";
import { openNativeDatabase, type NativeDatabase } from "../nativeDatabase";
import { installMobileLocalModuleBridge } from "../mobileLocalModuleBridge";
import { MobileSyncEngine } from "../mobileSyncEngine";
import type { MobileSyncAppliedDetail } from "../mobileSyncStatus";
import type { TaskProject } from "@/types";

vi.mock("../taskComposerApi", () => ({
  registerTaskComposerCache: () => () => undefined,
  updateRepeatingTaskOnline: vi.fn(),
  getTaskComposerContext: () => ({}),
  isTaskComposerContextCurrent: () => true,
  TaskComposerApiError: class extends Error {},
}));

const modeMock = vi.hoisted(() => ({ deviceOnly: false }));
vi.mock("../mobileLocalMode", () => ({ isMobileLocalMode: () => modeMock.deviceOnly }));

const fixture = vi.hoisted(() => ({ raw: undefined as unknown as DatabaseSync }));
const { DatabaseSync: SQLiteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@capacitor-community/sqlite", () => ({
  CapacitorSQLite: {},
  SQLiteConnection: class {
    async checkConnectionsConsistency() { return { result: true }; }
    async isConnection() { return { result: false }; }
    async closeConnection() {}
    async createConnection() {
      return {
        isDBOpen: async () => ({ result: true }),
        close: async () => {},
        execute: async (sql: string) => { fixture.raw.exec(sql); return {}; },
        run: async (sql: string, values: never[] = []) => ({ changes: fixture.raw.prepare(sql).run(...values) }),
        query: async (sql: string, values: never[] = []) => ({ values: fixture.raw.prepare(sql).all(...values) }),
        executeSet: async (set: Array<{ statement: string; values: never[] }>) => { for (const { statement, values } of set) fixture.raw.prepare(statement).run(...values); return {}; },
      };
    }
  },
}));

const personalScope = {
  scopeKey: "personal",
  workspaceId: null,
  workspaceName: null,
  role: null,
  canWrite: true,
  accessFingerprint: "fp-personal",
};

// 引擎只在当前登录身份与本机数据所属账号一致时才发请求。
beforeEach(() => { localStorage.setItem("nowen-token", "sync-token"); });
describe("Android synced task projects bridge & sync notifications", () => {
  let db: NativeDatabase;
  let restoreBridge: (() => void) | null = null;
  let savedOriginals: Pick<typeof api, "getTaskProjects" | "createTaskProject" | "updateTaskProject" | "deleteTaskProject">;

  beforeEach(async () => {
    Reflect.deleteProperty(globalThis, "__nowenNoteNativeDatabaseState");
    modeMock.deviceOnly = false;
    setCurrentWorkspace("personal");
    fixture.raw = new SQLiteDatabase(":memory:");
    fixture.raw.exec("PRAGMA foreign_keys=ON");
    db = await openNativeDatabase("mobile-task-projects-sync-test");
    savedOriginals = {
      getTaskProjects: api.getTaskProjects,
      createTaskProject: api.createTaskProject,
      updateTaskProject: api.updateTaskProject,
      deleteTaskProject: api.deleteTaskProject,
    };
  });

  afterEach(async () => {
    restoreBridge?.();
    restoreBridge = null;
    Object.assign(api, savedOriginals);
    setCurrentWorkspace("personal");
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    await db.close();
  });

  it("DCC-005 / DCC-007: Android syncTaskProjects persists remote projects, notifies only on changes, keeps local projects, and serves them via getTaskProjects", async () => {
    const appliedEvents: MobileSyncAppliedDetail[] = [];
    const engine = new MobileSyncEngine({
      db,
      attachments: {} as never,
      serverUrl: "https://nas.example.test",
      token: "sync-token",
      userId: "user-android",
      profileId: "profile-1",
      deviceId: "device-1",
      onApplied: (detail) => appliedEvents.push(detail),
    });

    // Insert a pre-existing local project that is absent from remote list.
    await db.run(`CREATE TABLE IF NOT EXISTS mobile_local_task_projects (
      id TEXT PRIMARY KEY, userId TEXT NOT NULL, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '📋',
      color TEXT NOT NULL DEFAULT '#6366f1', sortOrder INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    )`);
    await db.run(
      `INSERT INTO mobile_local_task_projects(id,userId,name,icon,color,sortOrder,createdAt,updatedAt)
       VALUES ('local-only','user-android','本机保留项目','📋','#10b981',9,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
    );

    const remoteProjects = [
      { id: "proj-work", name: "工作项目", icon: "💼", color: "#3b82f6", sortOrder: 1, workspaceId: null, createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:00.000Z" },
      { id: "proj-team", name: "团队项目", icon: "👥", color: "#f59e0b", sortOrder: 2, workspaceId: "ws-1", createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:00.000Z" },
    ];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => remoteProjects }));

    const internal = engine as unknown as {
      stopped: boolean;
      syncTaskProjects: () => Promise<void>;
      applyEntries: (scope: typeof personalScope, entries: Array<{ entityType: string; entityId: string; payload: Record<string, unknown> }>, bootstrap: boolean) => Promise<void>;
    };
    internal.stopped = false;

    // 1. First sync inserts remote personal project and fires tasksChanged=true.
    await internal.syncTaskProjects();
    expect(appliedEvents).toEqual([
      { scopeKey: "personal", noteIds: [], deletedNoteIds: [], tasksChanged: true },
    ]);

    // 2. Identical repeat pull must not fire duplicate notifications.
    await internal.syncTaskProjects();
    expect(appliedEvents).toHaveLength(1);

    // 3. Apply a remote task assigned to proj-work -> tasksChanged=true; note-only -> tasksChanged=false.
    await internal.applyEntries(personalScope, [
      { entityType: "task", entityId: "t-1", payload: { title: "周报", projectId: "proj-work", isCompleted: 1, status: "done", createdAt: "2026-05-02T00:00:00.000Z", updatedAt: "2026-05-02T00:00:00.000Z" } },
      { entityType: "task", entityId: "t-2", payload: { title: "需求评审", projectId: "proj-work", isCompleted: 0, status: "todo", createdAt: "2026-05-02T00:00:00.000Z", updatedAt: "2026-05-02T00:00:00.000Z" } },
    ], false);
    expect(appliedEvents.at(-1)?.tasksChanged).toBe(true);

    await internal.applyEntries(personalScope, [
      { entityType: "notebook", entityId: "nb-1", payload: { name: "笔记本", createdAt: "2026-05-02T00:00:00.000Z", updatedAt: "2026-05-02T00:00:00.000Z" } },
      { entityType: "note", entityId: "n-1", payload: { notebookId: "nb-1", title: "随记", content: "{}", contentText: "", createdAt: "2026-05-02T00:00:00.000Z", updatedAt: "2026-05-02T00:00:00.000Z" } },
    ], false);
    expect(appliedEvents.at(-1)?.tasksChanged).toBe(false);

    // 4. Signed-in module bridge reads synced local projects with live stats & preserves local-only project.
    restoreBridge = installMobileLocalModuleBridge({ sync: { requestSync: vi.fn() } } as never, db, "user-android");
    const projects = await api.getTaskProjects();
    expect(projects.map((p) => p.id)).toEqual(["proj-work", "local-only"]);
    expect(projects[0]).toMatchObject({
      id: "proj-work",
      name: "工作项目",
      taskCount: 2,
      completedCount: 1,
      progress: 50,
    });
    const projectTasks = await api.getTasks("all", undefined, "proj-work");
    expect(projectTasks.map((t) => t.id).sort()).toEqual(["t-1", "t-2"]);
  });

  it("DCC-006: Android module bridge isolates workspace projects and mirrors only server-confirmed personal project mutations", async () => {
    const serverProjects: TaskProject[] = [
      { id: "team-proj", userId: "u", workspaceId: "ws-team", name: "团队清单", icon: "folder", color: "#ef4444", sortOrder: 0, createdAt: "2026-05-01T00:00:00.000Z", updatedAt: "2026-05-01T00:00:00.000Z" },
    ];
    const remoteGet = vi.fn().mockResolvedValue(serverProjects);
    const remoteCreate = vi.fn();
    const remoteUpdate = vi.fn();
    const remoteDelete = vi.fn();
    api.getTaskProjects = remoteGet;
    api.createTaskProject = remoteCreate;
    api.updateTaskProject = remoteUpdate;
    api.deleteTaskProject = remoteDelete;

    restoreBridge = installMobileLocalModuleBridge({ sync: { requestSync: vi.fn() } } as never, db, "user-android");

    // Failed server creation must not dirty local SQLite.
    remoteCreate.mockRejectedValueOnce(new Error("403 Forbidden"));
    await expect(api.createTaskProject({ name: "被拒项目" })).rejects.toThrow("403 Forbidden");
    expect(await api.getTaskProjects()).toEqual([]);

    // Confirmed server creation mirrors into local SQLite.
    const created: TaskProject = {
      id: "srv-proj-1",
      userId: "user-android",
      workspaceId: null,
      name: "服务端新项目",
      icon: "📋",
      color: "#6366f1",
      sortOrder: 0,
      createdAt: "2026-05-03T00:00:00.000Z",
      updatedAt: "2026-05-03T00:00:00.000Z",
    };
    remoteCreate.mockResolvedValueOnce(created);
    await api.createTaskProject({ name: "服务端新项目" });
    expect((await api.getTaskProjects()).map((p) => p.name)).toEqual(["服务端新项目"]);

    // Switching to a team workspace delegates to server API without leaking personal projects.
    setCurrentWorkspace("ws-team");
    expect(await api.getTaskProjects()).toEqual(serverProjects);
    expect(remoteGet).toHaveBeenCalledTimes(1);

    // Back in personal scope, confirmed update and delete mirror locally.
    setCurrentWorkspace("personal");
    remoteUpdate.mockResolvedValueOnce({ ...created, name: "已重命名项目", updatedAt: "2026-05-04T00:00:00.000Z" });
    await api.updateTaskProject("srv-proj-1", { name: "已重命名项目" });
    expect((await api.getTaskProjects()).map((p) => p.name)).toEqual(["已重命名项目"]);

    remoteDelete.mockResolvedValueOnce({ success: true });
    await api.deleteTaskProject("srv-proj-1");
    expect(await api.getTaskProjects()).toEqual([]);
  });
});
