// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BranchTaskRequest } from "@/lib/diagram/branchTasks";
import type { MindMap, MindMapData, MindMapNode, Task } from "@/types";

const MAP = "11111111-1111-4111-8111-111111111111";
const TEAM_MAP = "22222222-2222-4222-8222-222222222222";

const mocks = vi.hoisted(() => ({
  getMindMap: vi.fn(), updateMindMap: vi.fn(), list: vi.fn(), create: vi.fn(), features: vi.fn(), canOpen: vi.fn(), openTaskGantt: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  api: {
    getMindMap: mocks.getMindMap,
    getMindMaps: async () => [],
    updateMindMap: mocks.updateMindMap,
    getWorkspaceFeatures: mocks.features,
    mindMapTasks: { list: mocks.list, create: mocks.create, canOpen: mocks.canOpen },
  },
  getCurrentWorkspace: () => "personal",
  resolveAttachmentUrl: (url: string) => url,
}));
vi.mock("@/components/tasks/taskGanttFocus", () => ({ openTaskGantt: mocks.openTaskGantt }));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: { list: async () => ({ nodes: [] }) } }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${Object.values(values).join("|")}` : key,
    i18n: { language: "zh" },
  }),
}));

import MindMapCenter from "@/components/MindMapEditor";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const node = (id: string, children: MindMapNode[] = [], patch: Partial<MindMapNode> = {}): MindMapNode => ({ id, text: `节点 ${id}`, children, ...patch });
const tree = (): MindMapData => ({ root: node("root", [node("a", [node("a1", [], { note: "备注" }), node("a2")]), node("b")]) });

describe("converting a branch to tasks", () => {
  let host: HTMLDivElement;
  let root: Root;
  let stored: Record<string, Partial<MindMap> & { data: string }>;
  /** 服务端的任务；同一个编号只会有一条。 */
  let tasks: Map<string, Task>;
  /** 依次发生的保存和创建。 */
  let events: string[];
  const onRequestClose = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 14, 9) });
    vi.clearAllMocks();
    events = [];
    tasks = new Map();
    stored = {
      [MAP]: { title: "计划", workspaceId: null, data: JSON.stringify(tree()) },
      [TEAM_MAP]: { title: "团队计划", workspaceId: "team", data: JSON.stringify(tree()) },
    };
    mocks.getMindMap.mockImplementation(async (id: string) => ({ id, canEdit: true, updatedAt: "2026-12-12 10:00:00", ...stored[id] }));
    mocks.updateMindMap.mockImplementation(async (id: string, payload: { data: string }) => {
      events.push("save");
      stored[id] = { ...stored[id], data: payload.data };
      return { id, updatedAt: "2026-12-12 10:00:00", ...stored[id] };
    });
    mocks.features.mockResolvedValue({ tasks: true });
    mocks.canOpen.mockReturnValue(true);
    mocks.list.mockImplementation(async () => [...tasks.values()]);
    mocks.create.mockImplementation(async (_map: unknown, request: BranchTaskRequest) => {
      events.push(`create ${request.title}`);
      const task = tasks.get(request.requestId) ?? { ...request, id: request.requestId, isCompleted: 0, archivedAt: null } as unknown as Task;
      tasks.set(task.id, task);
      return task;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const wait = (ms = 10) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const autosave = () => wait(1500);
  const open = async (id = MAP) => {
    await act(async () => { root.render(<MindMapCenter documentMode routeMindMapId={id} onRequestClose={onRequestClose} />); });
    for (let i = 0; i < 5; i += 1) await wait();
  };
  const click = (target: string | Element | null | undefined) => act(async () => {
    const element = typeof target === "string" ? document.querySelector(target) : target;
    element!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  const dialog = () => document.querySelector<HTMLElement>("[data-branch-tasks-dialog]");
  const button = (text: string) => Array.from(dialog()!.querySelectorAll("button")).find((element) => element.textContent?.includes(text));
  // jsdom 不会像浏览器一样从 Ctrl+C/X/V 自动派发剪贴板事件。
  const clipboardEvent = (type: "cut" | "copy" | "paste") => act(async () => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { setData: vi.fn(), files: [] } });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  const press = (key: string, options: KeyboardEventInit = {}) => act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }));
  });
  const openMenu = async (nodeId: string) => {
    await click(`[data-mindmap-node-id="${nodeId}"]`);
    await click("[data-mindmap-floating-toolbar] .relative > button");
  };
  const openDialog = async (nodeId: string) => {
    await openMenu(nodeId);
    await click("[data-mindmap-convert-tasks]");
    await wait();
  };
  const convert = async () => {
    await click(button("diagram.tasks.create:"));
    for (let i = 0; i < 12; i += 1) await wait();
  };
  const saved = (id = MAP) => (JSON.parse(stored[id].data) as MindMapData).root;
  const savedIds = (id = MAP) => {
    const ids: Record<string, string | undefined> = {};
    const visit = (item: MindMapNode) => { ids[item.id] = item.taskId; item.children.forEach(visit); };
    visit(saved(id));
    return ids;
  };
  const preview = () => Array.from(dialog()!.querySelectorAll("[data-branch-task]")).map((item) => item.textContent);

  it("previews the branch, then creates the tasks after their ids are stored in the map", async () => {
    await open();
    await openDialog("a");
    expect(dialog()!.querySelector("[data-branch-tasks-summary]")!.textContent).toBe("diagram.tasks.summary:3|2diagram.tasks.range:2026-12-14|2026-12-15");
    expect(preview()).toEqual(["节点 a12-14 → 12-15", "节点 a112-14", "节点 a212-15"]);

    // 创建第一个任务时，图里已经存好了全部编号：此刻断网或关掉页面也认得出来。
    let idsWhenCreating: ReturnType<typeof savedIds> = {};
    const create = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementationOnce(async (...args) => { idsWhenCreating = savedIds(); return create(...args); });
    await convert();

    expect(events).toEqual(["save", "create 节点 a", "create 节点 a1", "create 节点 a2"]);
    expect(Object.keys(idsWhenCreating).filter((id) => idsWhenCreating[id])).toEqual(["a", "a1", "a2"]);
    const ids = savedIds();
    expect(ids).toEqual(idsWhenCreating);
    expect(new Set([ids.a, ids.a1, ids.a2])).toEqual(new Set(tasks.keys()));
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ id: MAP, workspaceId: null });
    expect(tasks.get(ids.a1!)).toMatchObject({ title: "节点 a1", description: "备注", parentId: ids.a, startDate: "2026-12-14", dueDate: "2026-12-14" });
    expect(dialog()!.textContent).toContain("diagram.tasks.created:3");

    await click(button("diagram.tasks.openGantt"));
    await wait();
    expect(mocks.openTaskGantt).toHaveBeenCalledWith(null, "2026-12-14");
    expect(onRequestClose).toHaveBeenCalled();
  });

  it("creates nothing twice, and keeps the link when earlier edits are undone or the node is copied", async () => {
    await open();
    await openDialog("a");
    await convert();
    const ids = savedIds();
    await click(button("diagram.close"));
    expect(dialog()).toBeNull();

    await openDialog("a");
    expect(dialog()!.textContent).toContain("diagram.tasks.nothingToCreate");
    expect(dialog()!.textContent).toContain("diagram.tasks.converted:3");
    expect(button("diagram.tasks.create:")).toBeUndefined();
    expect(button("diagram.tasks.openGantt")).toBeDefined();
    await click(button("diagram.close"));

    // 复制的分支是新内容，原来的仍然对应原来的任务。
    await click('[data-mindmap-node-id="a"]');
    await clipboardEvent("copy");
    await click('[data-mindmap-node-id="b"]');
    await clipboardEvent("paste");
    await autosave();
    expect(savedIds()).toMatchObject(ids);
    const copy = saved().children[1].children[0];
    expect([copy.text, copy.taskId, copy.children.map((child) => child.taskId)]).toEqual(["节点 a", undefined, [undefined, undefined]]);

    await press("z", { ctrlKey: true });
    await autosave();
    expect(saved().children[1].children).toEqual([]);
    expect(savedIds()).toEqual(ids);

    await openDialog("root");
    expect(preview()).toEqual(["节点 root12-14", "节点 b12-14"]);
    await convert();
    expect(tasks.size).toBe(5);
    // 已有任务的分支不受影响，新任务的上下级仍然正确。
    expect(tasks.get(savedIds().b!)).toMatchObject({ parentId: savedIds().root, sortOrder: 1 });
  });

  it("schedules from the chosen day with the chosen length", async () => {
    await open();
    await openDialog("a");
    const type = (selector: string, value: string) => act(async () => {
      const input = dialog()!.querySelector<HTMLInputElement>(selector)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await type('input[type="date"]', "2026-12-31");
    await type('input[type="number"]', "3");
    expect(preview()).toEqual(["节点 a12-31 → 01-05", "节点 a112-31 → 01-02", "节点 a201-03 → 01-05"]);
    await type('input[type="date"]', "");
    expect(button("diagram.tasks.create:")!.disabled).toBe(true);
  });

  it("lists what failed and retries only that", async () => {
    await open();
    await openDialog("root");
    const create = mocks.create.getMockImplementation()!;
    let broken = true;
    mocks.create.mockImplementation(async (map, request) => {
      if (broken && request.title === "节点 a") throw Object.assign(new Error("请先恢复已归档任务"), { status: 409 });
      if (broken && request.title === "节点 b") {
        await create(map, request); // 已经建好，只是没收到响应。
        throw new TypeError("Failed to fetch");
      }
      return create(map, request);
    });
    await convert();
    expect(dialog()!.textContent).toContain("diagram.tasks.created:1");
    expect(Array.from(dialog()!.querySelectorAll("[data-branch-task-failed]")).map((item) => item.textContent)).toEqual([
      "节点 a请先恢复已归档任务", "节点 a1diagram.tasks.notStarted", "节点 a2diagram.tasks.notStarted", "节点 bdiagram.tasks.unknown",
    ]);
    // 确定没建的不留编号；不确定的留着，才能避免重复。
    const afterFailure = savedIds();
    expect(Object.keys(afterFailure).filter((id) => afterFailure[id])).toEqual(["root", "b"]);

    broken = false;
    await click(button("diagram.tasks.retryFailed:4"));
    for (let i = 0; i < 12; i += 1) await wait();
    expect(dialog()!.textContent).toContain("diagram.tasks.created:5");
    expect(dialog()!.querySelector("[data-branch-task-failed]")).toBeNull();
    expect(savedIds()).toMatchObject({ root: afterFailure.root, b: afterFailure.b });
    expect(tasks.size).toBe(5);
    expect([...tasks.values()].map((task) => task.title).sort()).toEqual(["节点 a", "节点 a1", "节点 a2", "节点 b", "节点 root"]);
  });

  it("stores the ids an older server chose by itself, so converting again still skips those nodes", async () => {
    mocks.create.mockImplementation(async (_map: unknown, request: BranchTaskRequest) => {
      const task = { ...request, id: `server-${tasks.size + 1}`, isCompleted: 0, archivedAt: null } as unknown as Task;
      tasks.set(task.id, task);
      return task;
    });
    await open();
    await openDialog("a");
    await convert();
    expect(savedIds()).toMatchObject({ a: "server-1", a1: "server-2", a2: "server-3" });
    expect(tasks.get("server-3")).toMatchObject({ title: "节点 a2", parentId: "server-1" });
    await click(button("diagram.close"));
    await openDialog("a");
    expect(dialog()!.textContent).toContain("diagram.tasks.converted:3");
  });

  it("creates nothing when the map cannot be saved", async () => {
    await open();
    await openDialog("a");
    const save = mocks.updateMindMap.getMockImplementation()!;
    mocks.updateMindMap.mockRejectedValueOnce(Object.assign(new Error("保存失败"), { status: 500 })).mockImplementation(save);
    await convert();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("diagram.tasks.saveFailed");
    expect(Object.values(savedIds()).filter(Boolean)).toEqual([]);

    await convert();
    expect(tasks.size).toBe(3);
    expect(dialog()!.textContent).not.toContain("diagram.tasks.saveFailed");
  });

  it("asks before creating a task again for a node whose task is gone", async () => {
    await open();
    await openDialog("a");
    await convert();
    await click(button("diagram.close"));
    const before = savedIds();
    tasks.delete(before.a1!);

    await openDialog("a");
    expect(dialog()!.textContent).toContain("diagram.tasks.missing:1");
    expect(button("diagram.tasks.create:")).toBeUndefined();
    await click(dialog()!.querySelector('input[type="checkbox"]'));
    expect(preview()).toEqual(["节点 a112-14"]);
    await convert();
    // 删掉的编号不能再用，其他设备会忽略它。
    expect(savedIds().a1).not.toBe(before.a1);
    expect(tasks.get(savedIds().a1!)).toMatchObject({ title: "节点 a1", parentId: before.a });
  });

  it("stops after the current task, and cannot be dismissed while creating", async () => {
    await open();
    await openDialog("root");
    let finish!: () => void;
    const create = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementationOnce(async (...args) => { await new Promise<void>((resolve) => { finish = resolve; }); return create(...args); });
    await act(async () => button("diagram.tasks.create:")!.focus());
    await click(button("diagram.tasks.create:"));
    for (let i = 0; i < 5; i += 1) await wait();
    expect(dialog()!.textContent).toContain("diagram.tasks.creating:0|5");
    // 焦点留在对话框里，删除键不会删掉画布上选中的节点。
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    await press("Delete");
    await press("Escape");
    expect(dialog()).not.toBeNull();
    await click(button("diagram.tasks.stop"));
    await act(async () => finish());
    for (let i = 0; i < 8; i += 1) await wait();
    expect(tasks.size).toBe(1);
    expect(dialog()!.textContent).toContain("diagram.tasks.notCreated:4");
    expect(Object.values(savedIds()).filter(Boolean)).toEqual([[...tasks.keys()][0]]);
    expect(saved().children).toHaveLength(2);
    await press("Escape");
    expect(dialog()).toBeNull();
  });

  it("is unavailable where tasks are turned off or the map is read-only, and says why", async () => {
    mocks.features.mockResolvedValue({ tasks: false });
    await open(TEAM_MAP);
    await openMenu("a");
    const item = () => document.querySelector<HTMLElement>("[data-mindmap-convert-tasks]")!;
    expect(mocks.features).toHaveBeenCalledWith("team");
    expect(item().getAttribute("aria-disabled")).toBe("true");
    expect(item().textContent).toContain("diagram.tasks.featureDisabled");
    await click(item());
    expect(dialog()).toBeNull();

    stored[MAP].canEdit = false;
    await open(MAP);
    await openMenu("a");
    expect(item().textContent).toContain("diagram.tasks.readOnly");
    await click(item());
    expect(dialog()).toBeNull();
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("uses the map's own space, and says where to look when this device cannot show it", async () => {
    mocks.canOpen.mockReturnValue(false);
    await open(TEAM_MAP);
    await openDialog("b");
    expect(mocks.list.mock.calls[0][0]).toMatchObject({ id: TEAM_MAP, workspaceId: "team" });
    await convert();
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ workspaceId: "team" });
    expect(dialog()!.textContent).toContain("diagram.tasks.openElsewhere");
    expect(button("diagram.tasks.openGantt")).toBeUndefined();
  });

  it("offers a retry when the existing tasks cannot be loaded", async () => {
    mocks.list.mockRejectedValueOnce(new Error("offline"));
    await open();
    await openDialog("a");
    expect(dialog()!.textContent).toContain("diagram.tasks.loadFailed");
    expect(button("diagram.tasks.create:")).toBeUndefined();
    await click(button("diagram.tasks.retry"));
    await wait();
    expect(preview()).toHaveLength(3);
  });
});
