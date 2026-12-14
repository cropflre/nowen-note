// @vitest-environment jsdom

import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import type { BranchTaskRequest } from "@/lib/diagram/branchTasks";
import { installMobileLocalFirstBridge } from "@/lib/mobileLocalFirstBridge";
import type { NativeAttachmentStore } from "@/lib/nativeAttachmentStore";
import { openNativeDatabase, type NativeDatabase } from "@/lib/nativeDatabase";
import { createNativeLocalRepository } from "@/lib/nativeLocalRepository";

const fixture = vi.hoisted(() => ({ raw: undefined as unknown as DatabaseSync }));
const { DatabaseSync: SQLiteDatabase } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } }));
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
      };
    }
  },
}));

type Call = { method: string; path: string; body: unknown };

function stubServer(status = 201): Call[] {
  const calls: Call[] = [];
  const respond = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input), "https://notes.example");
    const method = init.method ?? "GET";
    calls.push({ method, path: url.pathname + url.search, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify(method === "GET" ? [] : { error: "该功能在当前工作区已被管理员关闭", code: "FEATURE_DISABLED" }), {
      status: method === "GET" ? 200 : status, headers: { "Content-Type": "application/json" },
    });
  };
  vi.stubGlobal("fetch", vi.fn(respond));
  Object.assign(window, { CapacitorWebFetch: vi.fn(respond) });
  return calls;
}

const REQUEST: BranchTaskRequest = {
  requestId: "11111111-1111-4111-8111-111111111111", title: "设计", description: "备注",
  startDate: "2026-12-14", dueDate: "2026-12-15", parentId: null, projectId: null, sortOrder: 2,
};
const team = { id: "map-1", workspaceId: "team" };
const personal = { id: "map-2", workspaceId: null };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  Reflect.deleteProperty(window, "Capacitor");
  Reflect.deleteProperty(window, "CapacitorWebFetch");
});

describe("tasks created from a mind map", () => {
  beforeEach(() => {
    localStorage.setItem("nowen-server-url", "https://notes.example");
    localStorage.setItem("nowen-token", "token");
    localStorage.setItem("nowen-current-workspace", "somewhere-else");
  });

  it("belong to the map's space, not the workspace that happens to be open", async () => {
    const calls = stubServer();
    await api.mindMapTasks.list(team);
    await api.mindMapTasks.list(personal);
    await api.mindMapTasks.create(team, REQUEST);
    await api.mindMapTasks.create(personal, REQUEST);
    expect(calls).toEqual([
      { method: "GET", path: "/api/tasks?filter=history&workspaceId=team", body: undefined },
      { method: "GET", path: "/api/tasks?filter=history", body: undefined },
      { method: "POST", path: "/api/tasks?workspaceId=team", body: REQUEST },
      { method: "POST", path: "/api/tasks", body: REQUEST },
    ]);
    expect([api.mindMapTasks.canOpen(team), api.mindMapTasks.canOpen(personal)]).toEqual([true, true]);
  });

  it("report a refusal instead of pretending to be saved for later", async () => {
    stubServer(403);
    await expect(api.mindMapTasks.create(team, REQUEST)).rejects.toMatchObject({ status: 403, code: "FEATURE_DISABLED" });

    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(api.mindMapTasks.create(personal, REQUEST)).rejects.toThrow();
    expect(Object.keys(localStorage).filter((key) => /queue/i.test(key))).toEqual([]);
  });
});

describe("tasks created from a mind map on Android", () => {
  let db: NativeDatabase;
  let restore: () => void;

  beforeEach(async () => {
    Reflect.deleteProperty(globalThis, "__nowenNoteNativeDatabaseState");
    Object.assign(window, { Capacitor: { platform: "android", isNativePlatform: () => true } });
    localStorage.setItem("nowen-server-url", "https://notes.example");
    localStorage.setItem("nowen-token", "token");
    fixture.raw = new SQLiteDatabase(":memory:");
    db = await openNativeDatabase("mind-map-tasks-test");
    const userId = "user-1";
    await db.run("INSERT INTO sync_profiles (id,name,serverUrl,remoteUserId,enabled,createdAt,updatedAt) VALUES ('profile','A','https://notes.example',?,1,'1','1')", [userId]);
    await db.run("INSERT INTO sync_devices (profileId,deviceId,platform,createdAt) VALUES ('profile','device','android','1')");
    const repository = createNativeLocalRepository({ db, attachments: {} as NativeAttachmentStore, accountId: "account", userId, getScopeKey: () => "personal" });
    restore = installMobileLocalFirstBridge(repository, db, userId);
  });

  afterEach(async () => {
    restore();
    await db.close();
    fixture.raw.close();
  });

  const outbox = () => db.query<{ entityId: string; operation: string }>("SELECT entityId,operation FROM sync_outbox WHERE entityType='task'");

  it("are saved on the device once, however often the request is repeated", async () => {
    const calls = stubServer();
    const created = await api.mindMapTasks.create(personal, REQUEST);
    expect(created).toMatchObject({ id: REQUEST.requestId, title: "设计", description: "备注", startDate: "2026-12-14", dueDate: "2026-12-15", sortOrder: 2 });
    await api.updateTask(created.id, { title: "改过" });
    expect(await api.mindMapTasks.create(personal, REQUEST)).toMatchObject({ id: REQUEST.requestId, title: "改过" });
    expect((await api.mindMapTasks.list(personal)).map((task) => task.id)).toEqual([REQUEST.requestId]);
    // 一次新建、一次改名；重复的请求不再产生新的上传。
    expect(await outbox()).toHaveLength(2);
    expect(calls).toEqual([]);

    // 普通的新建任务不受影响。
    expect((await api.createTask({ title: "另一个" })).id).not.toBe(REQUEST.requestId);
  });

  it("list archived tasks too, and never bring back a deleted one", async () => {
    stubServer();
    await api.mindMapTasks.create(personal, REQUEST);
    await api.toggleTask(REQUEST.requestId);
    await api.archiveTask(REQUEST.requestId);
    expect(await api.mindMapTasks.list(personal)).toHaveLength(1);
    await api.deleteTask(REQUEST.requestId);
    await expect(api.mindMapTasks.create(personal, REQUEST)).rejects.toMatchObject({ status: 409, code: "TASK_DELETED" });
    expect(await api.mindMapTasks.list(personal)).toEqual([]);
  });

  it("go to the server for a team map, which the phone's task list cannot show", async () => {
    const calls = stubServer();
    await api.mindMapTasks.list(team);
    await api.mindMapTasks.create(team, REQUEST);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /api/tasks?filter=history&workspaceId=team", "POST /api/tasks?workspaceId=team"]);
    expect(await outbox()).toEqual([]);
    expect([api.mindMapTasks.canOpen(team), api.mindMapTasks.canOpen(personal)]).toEqual([false, true]);
  });
});
