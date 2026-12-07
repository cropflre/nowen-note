const STORAGE_KEY = "nowen_last_move_notebook_v1";

function workspaceBucket(workspaceId: string | null | undefined): string {
  return workspaceId && workspaceId.trim() ? workspaceId.trim() : "personal";
}

function readMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.trim()) {
        result[key] = value.trim();
      }
    }
    return result;
  } catch {
    return {};
  }
}

/** 记住该工作区上一次移动笔记的目标笔记本 ID */
export function rememberLastMoveNotebook(
  workspaceId: string | null | undefined,
  notebookId: string,
): void {
  const trimmed = notebookId.trim();
  if (!trimmed) return;
  try {
    const map = readMap();
    map[workspaceBucket(workspaceId)] = trimmed;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // localStorage 不可用时静默降级
  }
}

/** 读取该工作区上一次移动的目标笔记本 ID */
export function getLastMoveNotebook(
  workspaceId: string | null | undefined,
): string | null {
  const map = readMap();
  return map[workspaceBucket(workspaceId)] || null;
}

/**
 * 解析移动弹窗的默认选中目标：
 * 仅当上次记录的笔记本仍存在于候选列表中，且不是当前笔记本时自动选中。
 */
export function resolveDefaultMoveNotebook(
  workspaceId: string | null | undefined,
  notebooks: ReadonlyArray<{ id: string }>,
  currentNotebookId: string | null | undefined,
): string | null {
  const lastId = getLastMoveNotebook(workspaceId);
  if (!lastId) return null;
  if (currentNotebookId && lastId === currentNotebookId) return null;
  return notebooks.some((nb) => nb.id === lastId) ? lastId : null;
}
