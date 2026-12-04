import { describe, expect, it } from "vitest";
import type { Task } from "@/types";
import { isTaskDescendant, planTaskDrop, resolveTaskDropPosition } from "@/lib/taskDragHierarchy";

function makeTask(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    userId: "u1",
    title: `Task ${id}`,
    isCompleted: 0,
    priority: 2,
    sortOrder: 0,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    parentId: null,
    projectId: null,
    ...overrides,
  } as Task;
}

describe("taskDragHierarchy", () => {
  it("resolves top 25% as before, middle 50% as inside, bottom 25% as after", () => {
    expect(resolveTaskDropPosition(105, 100, 40, true)).toBe("before");
    expect(resolveTaskDropPosition(120, 100, 40, true)).toBe("inside");
    expect(resolveTaskDropPosition(135, 100, 40, true)).toBe("after");
    expect(resolveTaskDropPosition(119, 100, 40, false)).toBe("before");
    expect(resolveTaskDropPosition(121, 100, 40, false)).toBe("after");
  });

  it("detects descendants and prevents dropping a parent inside its own child", () => {
    const tasks = [
      makeTask("a"),
      makeTask("b", { parentId: "a" }),
      makeTask("c", { parentId: "b" }),
    ];
    expect(isTaskDescendant(tasks, "a", "c")).toBe(true);
    expect(isTaskDescendant(tasks, "c", "a")).toBe(false);
    expect(planTaskDrop(tasks, "a", "c", "inside")).toBeNull();
    expect(planTaskDrop(tasks, "a", "b", "before")).toBeNull();
  });

  it("reparents a top-level task into another task as a subtask and inherits projectId", () => {
    const tasks = [
      makeTask("p1", { title: "父任务", projectId: "proj-1", sortOrder: 0 }),
      makeTask("child-1", { parentId: "p1", projectId: "proj-1", sortOrder: 0 }),
      makeTask("t2", { title: "待归类任务", projectId: null, sortOrder: 1 }),
    ];
    const plan = planTaskDrop(tasks, "t2", "p1", "inside");
    expect(plan).toEqual({
      kind: "reparent",
      taskId: "t2",
      newParentId: "p1",
      targetTitle: "父任务",
      inheritProjectId: "proj-1",
      reorderItems: [
        { id: "child-1", sortOrder: 0 },
        { id: "t2", sortOrder: 1 },
      ],
    });
  });

  it("promotes a subtask out to root level when dropped before or after a root task", () => {
    const tasks = [
      makeTask("p1", { sortOrder: 0 }),
      makeTask("c1", { parentId: "p1", sortOrder: 0 }),
      makeTask("p2", { sortOrder: 1 }),
    ];
    const plan = planTaskDrop(tasks, "c1", "p2", "after");
    expect(plan).toEqual({
      kind: "reparent",
      taskId: "c1",
      newParentId: null,
      targetTitle: "Task p2",
      reorderItems: [
        { id: "p1", sortOrder: 0 },
        { id: "p2", sortOrder: 1 },
        { id: "c1", sortOrder: 2 },
      ],
    });
  });

  it("keeps same-parent reordering working for before and after drops", () => {
    const tasks = [
      makeTask("a", { sortOrder: 0 }),
      makeTask("b", { sortOrder: 1 }),
      makeTask("c", { sortOrder: 2 }),
    ];
    const plan = planTaskDrop(tasks, "a", "c", "after");
    expect(plan?.kind).toBe("reorder");
    expect(plan?.reorderItems).toEqual([
      { id: "b", sortOrder: 0 },
      { id: "c", sortOrder: 1 },
      { id: "a", sortOrder: 2 },
    ]);
  });
});
