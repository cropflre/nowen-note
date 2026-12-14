import type { MindMapData, MindMapNode, Task } from "@/types";

/** 一次最多创建的任务数。 */
export const BRANCH_TASK_LIMIT = 100;
export const BRANCH_TASK_MAX_DAYS = 365;

/** 上级任务：要么在这次一起创建（nodeId），要么早就有了（taskId）。 */
interface ParentTask {
  parentNodeId: string | null;
  parentTaskId: string | null;
  projectId: string | null;
}

export interface BranchTaskDraft extends ParentTask {
  nodeId: string;
  title: string;
  description: string;
  startDate: string;
  dueDate: string;
  sortOrder: number;
  /** 离所选节点的层数。 */
  depth: number;
}

export interface BranchTaskPlan {
  /** 这次要创建的任务，上级在前。 */
  drafts: BranchTaskDraft[];
  /** 超出单次上限、留到下一次的节点数。 */
  remaining: number;
  /** 下一次从这一天接着排。 */
  nextStartDate: string | null;
  /** 已经有任务的节点数。 */
  converted: number;
  /** 这些任务里最早的日期。 */
  convertedFrom: string | null;
  /** 转过、但在任务列表里找不到的节点数。 */
  missing: number;
}

export interface BranchTaskPlanOptions {
  startDate: string;
  daysPerTask: number;
  /** 找不到任务的节点默认跳过：可能是删了，也可能是还没同步到这台设备。 */
  recreateMissing: boolean;
  untitled: string;
  describe: (note: string) => string;
}

export interface BranchTaskRequest {
  requestId: string;
  title: string;
  description: string;
  startDate: string;
  dueDate: string;
  parentId: string | null;
  projectId: string | null;
  sortOrder: number;
}

export type BranchTaskOutcome =
  | { state: "created" }
  /** 明确没有建成。 */
  | { state: "rejected"; message: string }
  /** 请求发出去了，但不知道有没有建成。 */
  | { state: "unknown"; message: string }
  /** 没有发出请求。 */
  | { state: "skipped" };

export type BranchTaskOutcomes = Map<string, BranchTaskOutcome>;

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(year, month - 1, day + days);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
}

function findPath(node: MindMapNode, nodeId: string): MindMapNode[] | null {
  if (node.id === nodeId) return [node];
  for (const child of node.children ?? []) {
    const path = findPath(child, nodeId);
    if (path) return [node, ...path];
  }
  return null;
}

/**
 * 把所选分支排成任务：最末级的节点从开始日期起一个接一个，上级的日期盖住它的全部下级。
 * 日期按整个分支算，所以超出单次上限分几次转时，前后能接上。
 */
export function planBranchTasks(root: MindMapNode, nodeId: string, tasks: Task[], options: BranchTaskPlanOptions): BranchTaskPlan {
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  const existingTask = (node: MindMapNode) => (node.taskId ? tasksById.get(node.taskId) : undefined);
  /** 归档的任务不能再加子任务，往上再找一级。 */
  const parentFor = (node: MindMapNode, above: ParentTask): ParentTask => {
    const task = existingTask(node);
    return task && !task.archivedAt ? { parentNodeId: null, parentTaskId: task.id, projectId: task.projectId ?? null } : above;
  };

  const drafts: BranchTaskDraft[] = [];
  let converted = 0;
  let convertedFrom: string | null = null;
  let missing = 0;
  let slots = 0;

  const visit = (node: MindMapNode, depth: number, sortOrder: number, above: ParentTask) => {
    const firstSlot = slots;
    const task = existingTask(node);
    let parent = parentFor(node, above);
    let draft: BranchTaskDraft | null = null;
    if (task) {
      converted += 1;
      const date = (task.startDate || task.dueDate || "").slice(0, 10);
      if (date && (!convertedFrom || date < convertedFrom)) convertedFrom = date;
    } else {
      if (node.taskId) missing += 1;
      if (!node.taskId || options.recreateMissing) {
        draft = {
          ...above,
          nodeId: node.id,
          title: node.text.replace(/\s+/g, " ").trim() || options.untitled,
          description: options.describe(node.note ?? ""),
          startDate: options.startDate,
          dueDate: options.startDate,
          sortOrder,
          depth,
        };
        drafts.push(draft);
        parent = { parentNodeId: node.id, parentTaskId: null, projectId: above.projectId };
      }
    }
    (node.children ?? []).forEach((child, index) => visit(child, depth + 1, index, parent));
    if (!draft) return;
    if (slots === firstSlot) slots += 1;
    draft.startDate = addDays(options.startDate, firstSlot * options.daysPerTask);
    draft.dueDate = addDays(options.startDate, slots * options.daysPerTask - 1);
  };

  const path = findPath(root, nodeId);
  if (path) {
    const node = path[path.length - 1];
    const ancestors = path.slice(0, -1);
    const above = ancestors.reduce((parent, ancestor) => parentFor(ancestor, parent), { parentNodeId: null, parentTaskId: null, projectId: null } as ParentTask);
    const siblings = ancestors[ancestors.length - 1]?.children ?? [];
    visit(node, 0, Math.max(0, siblings.indexOf(node)), above);
  }
  return {
    drafts: drafts.slice(0, BRANCH_TASK_LIMIT),
    remaining: Math.max(0, drafts.length - BRANCH_TASK_LIMIT),
    nextStartDate: drafts[BRANCH_TASK_LIMIT]?.startDate ?? null,
    converted,
    convertedFrom,
    missing,
  };
}

/** 服务端明确拒绝、没有创建任务的状态码。 */
const REJECTED_STATUS = [400, 401, 403, 404, 409, 413, 422, 429];
/** 对后面的任务也一样会失败，不用再试。 */
const BLOCKING_STATUS = [401, 403, 429];

/**
 * 按顺序创建任务。ids 是事先写进图里的编号，同时作为 requestId：重试用同一个编号，服务端不会重复创建。
 * create 返回任务实际的编号：旧版服务端不认 requestId，会用自己的编号，这时 ids 里改成它返回的。
 * previous 是上一次的结果，已创建的不再发送。
 */
export async function runBranchTasks(
  drafts: BranchTaskDraft[],
  ids: Map<string, string>,
  create: (request: BranchTaskRequest) => Promise<string>,
  { previous, isStopped, onProgress }: {
    previous?: BranchTaskOutcomes;
    isStopped?: () => boolean;
    onProgress?: (created: number) => void;
  } = {},
): Promise<BranchTaskOutcomes> {
  const isCreated = (nodeId: string) => outcomes.get(nodeId)?.state === "created";
  const outcomes: BranchTaskOutcomes = new Map(
    drafts.map(({ nodeId }) => [nodeId, previous?.get(nodeId)?.state === "created" ? { state: "created" } : { state: "skipped" }]),
  );
  let created = drafts.filter(({ nodeId }) => isCreated(nodeId)).length;
  for (const draft of drafts) {
    if (isStopped?.()) break;
    if (isCreated(draft.nodeId) || (draft.parentNodeId && !isCreated(draft.parentNodeId))) continue;
    try {
      const taskId = await create({
        requestId: ids.get(draft.nodeId)!,
        title: draft.title,
        description: draft.description,
        startDate: draft.startDate,
        dueDate: draft.dueDate,
        parentId: draft.parentNodeId ? ids.get(draft.parentNodeId)! : draft.parentTaskId,
        projectId: draft.projectId,
        sortOrder: draft.sortOrder,
      });
      ids.set(draft.nodeId, taskId);
      outcomes.set(draft.nodeId, { state: "created" });
      created += 1;
      onProgress?.(created);
    } catch (reason) {
      const { status = 0, message = "" } = reason as { status?: number; message?: string };
      const rejected = REJECTED_STATUS.includes(status);
      outcomes.set(draft.nodeId, { state: rejected ? "rejected" : "unknown", message });
      if (!rejected || BLOCKING_STATUS.includes(status)) break;
    }
  }
  return outcomes;
}

/** 把任务编号写到节点上，值为 null 时清掉。 */
export function withNodeTaskIds(data: MindMapData, ids: ReadonlyMap<string, string | null>): MindMapData {
  const visit = (node: MindMapNode): MindMapNode => {
    const next = { ...node, children: (node.children ?? []).map(visit) };
    const taskId = ids.get(node.id);
    if (taskId) next.taskId = taskId;
    else if (taskId === null) delete next.taskId;
    return next;
  };
  return { ...data, root: visit(data.root) };
}

/** 复制出来的节点是新内容，不再对应原来的任务。 */
export function withoutNodeTaskIds(node: MindMapNode): MindMapNode {
  const copy = { ...node, children: (node.children ?? []).map(withoutNodeTaskIds) };
  delete copy.taskId;
  return copy;
}
