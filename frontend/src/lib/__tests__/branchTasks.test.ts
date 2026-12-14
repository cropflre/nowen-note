import { describe, expect, it, vi } from "vitest";
import { BRANCH_TASK_LIMIT, planBranchTasks, runBranchTasks, withNodeTaskIds, withoutNodeTaskIds, type BranchTaskRequest } from "@/lib/diagram/branchTasks";
import type { MindMapData, MindMapNode, Task } from "@/types";

const node = (id: string, children: MindMapNode[] = [], patch: Partial<MindMapNode> = {}): MindMapNode => ({ id, text: id, children, ...patch });
const task = (id: string, patch: Partial<Task> = {}): Task => ({ id, title: id, isCompleted: 0, parentId: null, projectId: null, archivedAt: null, ...patch } as Task);
const options = { startDate: "2026-12-30", daysPerTask: 2, recreateMissing: false, untitled: "未命名", describe: (note: string) => note };
const plan = (root: MindMapNode, nodeId: string, tasks: Task[] = [], patch: Partial<typeof options> = {}) => planBranchTasks(root, nodeId, tasks, { ...options, ...patch });
const dates = (result: ReturnType<typeof plan>) => result.drafts.map((draft) => [draft.nodeId, draft.startDate, draft.dueDate]);

describe("planBranchTasks", () => {
  const tree = node("root", [
    node("设计", [node("交互稿"), node("视觉稿")]),
    node("开发", [node("接口", [node("鉴权")])]),
    node("分支外"),
  ]);

  it("schedules the leaves one after another and lets parents span their children", () => {
    const result = plan(tree, "root");
    expect(dates(result)).toEqual([
      ["root", "2026-12-30", "2027-01-06"],
      ["设计", "2026-12-30", "2027-01-02"],
      ["交互稿", "2026-12-30", "2026-12-31"],
      ["视觉稿", "2027-01-01", "2027-01-02"],
      ["开发", "2027-01-03", "2027-01-04"],
      ["接口", "2027-01-03", "2027-01-04"],
      ["鉴权", "2027-01-03", "2027-01-04"],
      ["分支外", "2027-01-05", "2027-01-06"],
    ]);
    expect(result).toMatchObject({ converted: 0, convertedFrom: null, missing: 0, remaining: 0, nextStartDate: null });
  });

  it("converts only the selected branch, parents first and in the order shown on the map", () => {
    const result = plan(tree, "开发");
    expect(result.drafts.map(({ nodeId, parentNodeId, depth, sortOrder }) => [nodeId, parentNodeId, depth, sortOrder])).toEqual([
      ["开发", null, 0, 1],
      ["接口", "开发", 1, 0],
      ["鉴权", "接口", 2, 0],
    ]);
  });

  it("uses the node text as title and its note as description", () => {
    const [draft, empty] = plan(node("root", [node("a", [node("b", [], { text: "  \n " })], { text: " 第一行\n第二行 ", note: "备注" })]), "a").drafts;
    expect(draft).toMatchObject({ title: "第一行 第二行", description: "备注" });
    expect(empty).toMatchObject({ title: "未命名", description: "" });
  });

  it("skips nodes that already have a task and hangs new children under that task", () => {
    const root = node("root", [node("阶段", [node("旧的", [], { taskId: "task-old" }), node("新的", [node("更细")])], { taskId: "task-stage" })]);
    const result = plan(root, "阶段", [task("task-stage", { projectId: "project", startDate: "2026-12-20T09:00" }), task("task-old", { dueDate: "2026-12-19" })]);
    expect(result).toMatchObject({ converted: 2, convertedFrom: "2026-12-19", missing: 0 });
    expect(result.drafts).toMatchObject([
      { nodeId: "新的", parentNodeId: null, parentTaskId: "task-stage", projectId: "project", sortOrder: 1 },
      { nodeId: "更细", parentNodeId: "新的", parentTaskId: null, projectId: "project" },
    ]);
  });

  it("finds the parent task above the selected branch and passes over archived ones", () => {
    const root = node("root", [node("阶段", [node("归档", [node("新的")], { taskId: "task-archived" })], { taskId: "task-stage" })]);
    const tasks = [task("task-stage"), task("task-archived", { archivedAt: "2026-12-01" })];
    expect(plan(root, "新的", tasks).drafts).toMatchObject([{ nodeId: "新的", parentTaskId: "task-stage" }]);
    expect(plan(root, "归档", tasks)).toMatchObject({ converted: 1, drafts: [{ nodeId: "新的", parentTaskId: "task-stage" }] });
  });

  it("leaves nodes alone when their task cannot be found, unless asked to create it again", () => {
    const root = node("root", [node("删过", [node("新的")], { taskId: "task-gone" })]);
    expect(plan(root, "删过")).toMatchObject({ converted: 0, missing: 1, drafts: [{ nodeId: "新的", parentNodeId: null, parentTaskId: null }] });
    expect(plan(root, "删过", [], { recreateMissing: true })).toMatchObject({
      converted: 0, missing: 1, drafts: [{ nodeId: "删过" }, { nodeId: "新的", parentNodeId: "删过" }],
    });
  });

  it("stops at the limit without orphaning a child, and continues where it stopped", () => {
    const root = node("root", Array.from({ length: 60 }, (_, index) => node(`g${index}`, [node(`g${index}-a`)])));
    const first = plan(root, "root");
    expect(first.drafts).toHaveLength(BRANCH_TASK_LIMIT);
    expect(first.remaining).toBe(121 - BRANCH_TASK_LIMIT);
    const included = new Set(first.drafts.map((draft) => draft.nodeId));
    expect(first.drafts.every((draft) => !draft.parentNodeId || included.has(draft.parentNodeId))).toBe(true);

    const ids = new Map(first.drafts.map((draft) => [draft.nodeId, `task-${draft.nodeId}`]));
    const { root: converted } = withNodeTaskIds({ root } as MindMapData, ids);
    const second = plan(converted, "root", [...ids.values()].map((id) => task(id)), { startDate: first.nextStartDate! });
    expect(second).toMatchObject({ converted: BRANCH_TASK_LIMIT, remaining: 0, nextStartDate: null });
    expect(second.drafts).toHaveLength(21);
    // 上层任务的日期按整个分支算，两次的子任务正好排满，不重叠。
    expect(second.drafts[second.drafts.length - 1].dueDate).toBe(first.drafts[0].dueDate);
    const leaves = (drafts: typeof first.drafts) => drafts.filter((draft) => draft.nodeId.endsWith("-a"));
    expect(new Set([...leaves(first.drafts), ...leaves(second.drafts)].map((draft) => draft.startDate)).size).toBe(60);
  });

  it("plans nothing for a node that is gone", () => {
    expect(plan(tree, "不存在")).toMatchObject({ drafts: [], converted: 0, missing: 0 });
  });
});

describe("runBranchTasks", () => {
  const tree = node("root", [node("a", [node("a1"), node("a2")]), node("b", [node("b1")]), node("c")]);
  const { drafts } = plan(tree, "root");
  const ids = new Map(drafts.map((draft) => [draft.nodeId, `id-${draft.nodeId}`]));
  const states = (outcomes: Map<string, { state: string }>) => Object.fromEntries([...outcomes].map(([id, { state }]) => [id, state]));
  const failure = (status?: number, message = "失败") => Object.assign(new Error(message), { status });

  it("creates parents before children and links them by the ids reserved beforehand", async () => {
    const requests: BranchTaskRequest[] = [];
    const progress: number[] = [];
    const outcomes = await runBranchTasks(drafts, ids, async (request) => { requests.push(request); return request.requestId; }, { onProgress: (count) => progress.push(count) });
    expect(requests.map(({ requestId, parentId, title }) => [requestId, parentId, title])).toEqual([
      ["id-root", null, "root"], ["id-a", "id-root", "a"], ["id-a1", "id-a", "a1"], ["id-a2", "id-a", "a2"],
      ["id-b", "id-root", "b"], ["id-b1", "id-b", "b1"], ["id-c", "id-root", "c"],
    ]);
    expect(requests[2]).toMatchObject({ startDate: "2026-12-30", dueDate: "2026-12-31", sortOrder: 0, description: "", projectId: null });
    expect([...outcomes.values()].every(({ state }) => state === "created")).toBe(true);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("follows the ids of an older server that chooses its own", async () => {
    const reserved = new Map(ids);
    const requests: BranchTaskRequest[] = [];
    await runBranchTasks(drafts, reserved, async (request) => { requests.push(request); return `server-${request.title}`; });
    expect(requests.map(({ parentId }) => parentId)).toEqual([null, "server-root", "server-a", "server-a", "server-root", "server-b", "server-root"]);
    expect([...reserved.values()]).toEqual(drafts.map(({ title }) => `server-${title}`));
  });

  it("records a rejected task, skips its children and goes on with the others", async () => {
    const create = vi.fn(async ({ title, requestId }: BranchTaskRequest) => { if (title === "a") throw failure(409, "请先恢复已归档任务"); return requestId; });
    const outcomes = await runBranchTasks(drafts, ids, create);
    expect(states(outcomes)).toEqual({ root: "created", a: "rejected", a1: "skipped", a2: "skipped", b: "created", b1: "created", c: "created" });
    expect(outcomes.get("a")).toEqual({ state: "rejected", message: "请先恢复已归档任务" });
  });

  it.each([
    ["unknown", undefined], ["unknown", 500], ["unknown", 408], ["rejected", 403], ["rejected", 401], ["rejected", 429],
  ])("stops the whole run as %s after status %s", async (state, status) => {
    const create = vi.fn(async ({ title, requestId }: BranchTaskRequest) => { if (title === "a1") throw failure(status); return requestId; });
    const outcomes = await runBranchTasks(drafts, ids, create);
    expect(create).toHaveBeenCalledTimes(3);
    expect(states(outcomes)).toEqual({ root: "created", a: "created", a1: state, a2: "skipped", b: "skipped", b1: "skipped", c: "skipped" });
  });

  it("retries only what is missing and keeps the reserved ids", async () => {
    let offline = true;
    const create = vi.fn(async ({ title, requestId }: BranchTaskRequest) => { if (offline && title === "a2") throw failure(); return requestId; });
    const first = await runBranchTasks(drafts, ids, create);
    create.mockClear();
    offline = false;
    const second = await runBranchTasks(drafts, ids, create, { previous: first });
    expect(create.mock.calls.map(([request]) => [request.requestId, request.parentId])).toEqual([
      ["id-a2", "id-a"], ["id-b", "id-root"], ["id-b1", "id-b"], ["id-c", "id-root"],
    ]);
    expect([...second.values()].every(({ state }) => state === "created")).toBe(true);
  });

  it("finishes the current task and then stops when asked to", async () => {
    let stopped = false;
    const create = vi.fn(async ({ title, requestId }: BranchTaskRequest) => { if (title === "a") stopped = true; return requestId; });
    const outcomes = await runBranchTasks(drafts, ids, create, { isStopped: () => stopped });
    expect(create).toHaveBeenCalledTimes(2);
    expect(states(outcomes)).toMatchObject({ a: "created", a1: "skipped", c: "skipped" });
  });
});

describe("node task ids", () => {
  it("sets and clears ids without touching anything else", () => {
    const data = { root: node("root", [node("a", [], { note: "备注", taskId: "old" }), node("b")]), theme: "x" } as MindMapData;
    const next = withNodeTaskIds(data, new Map<string, string | null>([["a", null], ["b", "new"]]));
    expect(next).toEqual({ root: node("root", [node("a", [], { note: "备注" }), node("b", [], { taskId: "new" })]), theme: "x" });
    expect("taskId" in next.root.children[0]).toBe(false);
    expect(data.root.children[0].taskId).toBe("old");
  });

  it("drops the ids from a whole branch", () => {
    expect(withoutNodeTaskIds(node("a", [node("b", [], { taskId: "2" })], { taskId: "1" }))).toEqual(node("a", [node("b")]));
  });
});
