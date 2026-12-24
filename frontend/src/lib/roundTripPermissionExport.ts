import { AndroidSaveError, canUseAndroidFiles, saveServerAndroidFile } from "./androidFileActions";
import { api, getBaseUrl, getCurrentWorkspace } from "./api";
import { PACKAGE_BUILD_WAIT_MS } from "./api/exports";
import { filenameFromDisposition } from "./contentDisposition";
import { clearFolderUnlockTokens, folderUnlockRequestHeaders } from "./knowledgeTreePassword";

export interface RoundTripPermissionExportRequest {
  id: number;
  workspaceId: string;
}

type Listener = (requests: RoundTripPermissionExportRequest[]) => void;

let sequence = 1;
let requests: RoundTripPermissionExportRequest[] = [];
const listeners = new Set<Listener>();
const resolvers = new Map<number, (includePermissions: boolean) => void>();
let installed = false;

function emit(): void {
  const snapshot = requests.slice();
  for (const listener of listeners) listener(snapshot);
}

function readToken(): string | null {
  try { return localStorage.getItem("nowen-token"); }
  catch { return null; }
}

export async function downloadRoundTripPermissionPackage(options: {
  workspaceId?: string;
  includePermissions?: boolean;
}): Promise<{ blob: Blob; filename: string } | { saved: boolean }> {
  const params = new URLSearchParams();
  if (options.workspaceId && options.workspaceId !== "personal") params.set("workspaceId", options.workspaceId);
  if (options.includePermissions) params.set("includePermissions", "true");
  const address = `${getBaseUrl()}/settings/import-batches/package?${params.toString()}`;
  if (canUseAndroidFiles()) {
    try {
      return { saved: await saveServerAndroidFile({ url: address, headers: folderUnlockRequestHeaders(), waitMs: PACKAGE_BUILD_WAIT_MS }) };
    } catch (error) {
      if (error instanceof AndroidSaveError && error.code === "FOLDER_UNLOCK_REQUIRED") clearFolderUnlockTokens();
      throw error;
    }
  }
  const token = readToken();
  const response = await fetch(address, {
    credentials: "include",
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...folderUnlockRequestHeaders() },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string; code?: string } | null;
    if (payload?.code === "FOLDER_UNLOCK_REQUIRED") clearFolderUnlockTokens();
    throw new Error(payload?.error || `HTTP ${response.status}`);
  }
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(response.headers.get("Content-Disposition"))
      || `nowen-note-${new Date().toISOString().slice(0, 10)}.nowen.zip`,
  };
}

export function requestRoundTripPermissionExport(workspaceId: string): Promise<boolean> {
  const id = sequence++;
  requests = [...requests, { id, workspaceId }];
  emit();
  return new Promise((resolve) => resolvers.set(id, resolve));
}

export function resolveRoundTripPermissionExport(id: number, includePermissions: boolean): void {
  const resolve = resolvers.get(id);
  resolvers.delete(id);
  requests = requests.filter((request) => request.id !== id);
  emit();
  resolve?.(includePermissions);
}

export function subscribeRoundTripPermissionExports(listener: Listener): () => void {
  listeners.add(listener);
  listener(requests.slice());
  return () => listeners.delete(listener);
}

export function installRoundTripPermissionExportBridge(): void {
  if (installed) return;
  installed = true;
  const nativeDownload = api.downloadNowenPackage.bind(api);
  api.downloadNowenPackage = (async (options) => {
    // 数据管理里选的范围和侧栏当前空间是两回事，以调用方明确传入的为准。
    const workspace = options?.workspaceId ?? getCurrentWorkspace() ?? "personal";
    // 只有带成员与权限的包要走专用接口；其余走后台任务，才有实时进度，也不用让一个请求等到打包结束。
    if (workspace === "personal" || !(await requestRoundTripPermissionExport(workspace))) {
      return nativeDownload({ ...options, workspaceId: workspace });
    }
    return downloadRoundTripPermissionPackage({ workspaceId: workspace, includePermissions: true });
  }) as typeof api.downloadNowenPackage;
}

export const roundTripPermissionExportTestUtils = {
  reset(): void {
    for (const resolve of resolvers.values()) resolve(false);
    resolvers.clear();
    requests = [];
    sequence = 1;
    emit();
  },
};
