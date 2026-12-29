import { api, getCurrentWorkspace, getServerUrl } from "./api";
import { getOfflineQueueStorageKey } from "./offlineScope";

const types = new Map([
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["pdf", "application/pdf"],
]);

/** 为 v1.7.1 扩展导入方式预留的结构化选项（当前 v1.7.0 保持显式自动导入）。 */
export interface LocalImportRequestOptions {
  requestId?: string;
  sourceKey?: string;
  contentHash?: string;
  mode?: "auto" | "note" | "attachment";
  notebookId?: string;
}

export function localFileScope() {
  return { workspaceId: getCurrentWorkspace(), server: getServerUrl(), account: getOfflineQueueStorageKey() };
}

export function isSameLocalFileScope(scope: ReturnType<typeof localFileScope>): boolean {
  return scope.workspaceId === getCurrentWorkspace()
    && scope.server === getServerUrl()
    && scope.account === getOfflineQueueStorageKey();
}

const MAX_REMEMBERED_REQUESTS = 200;
const inFlightRequests = new Map<string, Promise<boolean>>();
const completedRequests = new Set<string>();

function requestScopeKey(requestId: string, scope: ReturnType<typeof localFileScope>): string {
  return `${scope.server}|${scope.account}|${scope.workspaceId ?? ""}|${requestId}`;
}

/**
 * 同一账号/空间/服务器作用域内按 requestId 保证显式导入幂等：
 * - 在途重复投递复用同一次执行；
 * - 已完成的 requestId 不再重复建笔记或重复上传附件；
 * - 失败的 requestId 不缓存，允许用户确认后重试；
 * - 切换账号/空间/服务器前后的校验失败直接拒收，绝不静默重放。
 */
export async function runIdempotentLocalImport(
  requestId: string | undefined,
  scope: ReturnType<typeof localFileScope>,
  execute: () => Promise<boolean>,
): Promise<boolean> {
  if (!isSameLocalFileScope(scope)) return false;
  if (!requestId) {
    const ok = await execute();
    return ok && isSameLocalFileScope(scope);
  }
  const key = requestScopeKey(requestId, scope);
  if (completedRequests.has(key)) return true;
  const existing = inFlightRequests.get(key);
  if (existing) return existing;

  const task = (async () => {
    const ok = await execute();
    if (!ok || !isSameLocalFileScope(scope)) return false;
    completedRequests.add(key);
    if (completedRequests.size > MAX_REMEMBERED_REQUESTS) {
      const oldest = completedRequests.values().next().value;
      if (oldest) completedRequests.delete(oldest);
    }
    return true;
  })();

  inFlightRequests.set(key, task);
  try {
    return await task;
  } finally {
    inFlightRequests.delete(key);
  }
}

export function resetLocalImportIdempotencyForTests(): void {
  inFlightRequests.clear();
  completedRequests.clear();
}

// 文件管理按原格式接收副本。退出登录、切换服务端或工作区时不重试，不在新范围展示成功。
export async function importLocalFile(
  { name, bytes }: { name: string; bytes: ArrayBuffer },
  scope: ReturnType<typeof localFileScope>,
) {
  const type = types.get(name.split(".").pop()?.toLowerCase() ?? "");
  if (!type || !bytes.byteLength) throw new Error();
  if (!isSameLocalFileScope(scope)) throw new Error();
  await api.files.upload(new File([bytes], name, { type }), { workspaceId: scope.workspaceId });
  if (!isSameLocalFileScope(scope)) throw new Error();
}
