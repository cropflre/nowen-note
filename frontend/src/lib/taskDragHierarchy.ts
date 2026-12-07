import type { Task } from "@/types";
import { haveSameTaskCompletionState } from "@/components/tasks/taskCompletionOrder";

export type TaskDropPosition = "before" | "inside" | "after";

export interface TaskDropPlan {
  kind: "reorder" | "reparent";
  taskId: string;
  newParentId: string | null;
  targetTitle: string;
  inheritProjectId?: string | null;
  reorderItems: Array<{ id: string; sortOrder: number }>;
}

/** 判断 candidateId 是否为 ancestorId 的子孙节点（含循环保护）。 */
export function isTaskDescendant(
  tasks: ReadonlyArray<Pick<Task, "id" | "parentId">>,
  ancestorId: string,
  candidateId: string,
): boolean {
  if (!ancestorId || !candidateId || ancestorId === candidateId) return false;
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visited = new Set<string>([candidateId]);
  let current = byId.get(candidateId)?.parentId ?? null;
  while (current) {
    if (current === ancestorId) return true;
    if (visited.has(current)) return false;
    visited.add(current);
    current = byId.get(current)?.parentId ?? null;
  }
  return false;
}

/**
 * 三段式落点计算：
 * - 上 25% -> before（移到目标前面）
 * - 中 50% -> inside（成为目标任务的子任务）
 * - 下 25% -> after（移到目标后面）
 */
export function resolveTaskDropPosition(
  clientY: number,
  rectTop: number,
  rectHeight: number,
  allowInside: boolean,
): TaskDropPosition {
  if (rectHeight <= 0) return allowInside ? "inside" : "before";
  const ratio = (clientY - rectTop) / rectHeight;
  if (!allowInside) return ratio < 0.5 ? "before" : "after";
  if (ratio < 0.25) return "before";
  if (ratio > 0.75) return "after";
  return "inside";
}

function sortSiblings(list: Task[]): Task[] {
  return [...list].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || (b.createdAt || "").localeCompare(a.createdAt || ""),
  );
}

/**
 * 规划任务拖拽落点：
 * - inside：把拖动的任务变成目标任务的子任务（支持同步归属目标父任务的项目）；
 * - before / after：同级调序，或跨层级移动到目标同级（例如把子任务拖出来变成独立顶级任务）。
 */
export function planTaskDrop(
  tasks: Task[],
  dragId: string,
  targetId: string,
  position: TaskDropPosition,
): TaskDropPlan | null {
  if (!dragId || !targetId || dragId === targetId) return null;
  const dragTask = tasks.find((task) => task.id === dragId);
  const targetTask = tasks.find((task) => task.id === targetId);
  if (!dragTask || !targetTask) return null;
  if (dragTask.archivedAt || targetTask.archivedAt) return null;
  if (isTaskDescendant(tasks, dragId, targetId)) return null;

  if (position === "inside") {
    const existingChildren = sortSiblings(
      tasks.filter((task) => (task.parentId ?? null) === targetId && task.id !== dragId),
    );
    const reordered = [...existingChildren, dragTask];
    const reorderItems = reordered.map((task, index) => ({ id: task.id, sortOrder: index }));
    const inheritProjectId = targetTask.projectId !== undefined
      && targetTask.projectId !== dragTask.projectId
      ? (targetTask.projectId ?? null)
      : undefined;
    return {
      kind: "reparent",
      taskId: dragId,
      newParentId: targetId,
      targetTitle: targetTask.title,
      ...(inheritProjectId !== undefined ? { inheritProjectId } : {}),
      reorderItems,
    };
  }

  const newParentId = targetTask.parentId ?? null;
  const sameParent = (dragTask.parentId ?? null) === newParentId;
  if (sameParent && !haveSameTaskCompletionState(dragTask, targetTask)) {
    return null;
  }

  const siblings = sortSiblings(
    tasks.filter((task) => (task.parentId ?? null) === newParentId && task.id !== dragId),
  );
  const targetIdx = siblings.findIndex((task) => task.id === targetId);
  if (targetIdx < 0) return null;
  const insertAt = position === "after" ? targetIdx + 1 : targetIdx;
  const reordered = [...siblings];
  reordered.splice(insertAt, 0, dragTask);
  const reorderItems = reordered.map((task, index) => ({ id: task.id, sortOrder: index }));

  return {
    kind: sameParent ? "reorder" : "reparent",
    taskId: dragId,
    newParentId,
    targetTitle: targetTask.title,
    reorderItems,
  };
}
