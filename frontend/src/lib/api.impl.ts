import type { BranchTaskRequest } from "./diagram/branchTasks";
import type { MindMap, FileSortKey, FileListResponse, FileDetail, FileItem, Task } from "@/types";
import { withAttachmentAccess, type AttachmentAccessResponse } from "./api/attachmentAccess";
import { request } from "./api/client";
import { agentsApi } from "./api/agents";
import { trashApi } from "./api/trash";
import { financeApi } from "./api/finance";
import { accountApi } from "./api/account";
import { notebooksApi } from "./api/notebooks";
import { notesApi } from "./api/notes";
import { tagsAndSearchApi } from "./api/tagsAndSearch";
import { tasksApi } from "./api/tasks";
import { foldersApi } from "./api/folders";
import { securityApi } from "./api/security";
import { exportsApi } from "./api/exports";
import { importsApi } from "./api/imports";
import { settingsApi } from "./api/settings";
import { attachmentsApi } from "./api/attachments";
import { cloudImportsApi } from "./api/cloudImports";
import { mindMapsApi } from "./api/mindMaps";
import { journalsApi } from "./api/journals";
import { filesApi } from "./api/files";
import { sharingApi } from "./api/sharing";
import { aiApi } from "./api/ai";
import { workspacesApi } from "./api/workspaces";
import { dataFileApi } from "./api/dataFile";
import { backupApi } from "./api/backup";
import { emailApi } from "./api/email";
import { attachmentAdminApi } from "./api/attachmentAdmin";
import { tokensApi } from "./api/tokens";

export { type TaskMutationResponse } from "./api/tasks";
export { type YjsSubdocumentManifest, type YjsSubdocumentUpdateResult } from "./api/notes";
export {
  SERVER_URL_CHANGED_EVENT,
  getCurrentWorkspace,
  setCurrentWorkspace,
  clearCurrentWorkspace,
  getServerUrl,
  setServerUrl,
  clearServerUrl,
  initializeServerUrlFromRuntime,
  getBaseUrl,
  isNativeCapacitor,
  isAndroidInvalidServerUrl,
  shouldTryNativeHttpFallback,
} from "./api/connection";
export { resolveAttachmentUrl } from "./api/attachmentAccess";
export { broadcastLogout, broadcastAuthChanged } from "./api/client";
export { type DiaryMediaLimits } from "./api/journals";
export { type EmbeddedMcpStatus } from "./api/agents";
export {
  type ServerProbeResult,
  testServerConnection,
  discoverNowenApiPath,
  resolveWebSocketPathAfterLogin,
  type DiagnosisResult,
  diagnoseConnection,
  registerAccount,
  fetchRegisterConfig,
} from "./api/serverProbe";

// 各端会在启动时替换部分方法。保留同一个可变对象，跨模块调用也从这个对象读取当前实现。
export const api = {
  ...agentsApi,
  ...trashApi,
  ...financeApi,
  ...accountApi,
  ...notebooksApi,
  ...notesApi,
  ...tagsAndSearchApi,
  ...tasksApi,
  ...foldersApi,
  ...securityApi,
  ...exportsApi,
  ...importsApi,
  ...settingsApi,
  ...attachmentsApi,
  ...cloudImportsApi,
  ...mindMapsApi,
  ...journalsApi,
  ...filesApi,

  /** 图节点的附件：空间跟着图走，与当前打开的工作区无关。 */
  mindMapFiles: {
    list: (map: Pick<MindMap, "workspaceId">, params: { q?: string; sort?: FileSortKey; page?: number; pageSize?: number } = {}): Promise<FileListResponse> =>
      api.files.list({ ...params, workspaceId: map.workspaceId || "personal" }),
    get: (id: string): Promise<FileDetail> => api.files.get(encodeURIComponent(id)),
    /** 上传可能按内容去重到某篇笔记名下的文件，所以之后一律再 attach 一次。 */
    upload: async (map: Pick<MindMap, "id" | "workspaceId">, file: File): Promise<FileItem> => {
      const { id } = await api.files.upload(file, { workspaceId: map.workspaceId || "personal" });
      return api.mindMapFiles.attach(map, id);
    },
    /** 校验权限和空间。笔记名下的文件会在文件库里另存一份，返回的 id 可能与传入的不同，节点要记返回的这个。 */
    attach: (map: Pick<MindMap, "id" | "workspaceId">, id: string): Promise<FileItem> =>
      withAttachmentAccess(request<FileItem & AttachmentAccessResponse>(`/files/${encodeURIComponent(id)}/prepare-insert`, {
        method: "POST", body: JSON.stringify({ mindmapId: map.id }),
      })),
  },

  /**
   * 脑图分支转成的任务：空间跟着图走。重复提交同一个 requestId 不会重复创建。
   * 不进离线队列：离线任务用的是临时编号，不能写进图里。
   */
  mindMapTasks: {
    /** 包括已归档的任务。 */
    list: (map: Pick<MindMap, "workspaceId">): Promise<Task[]> =>
      request<Task[]>(`/tasks?filter=history${map.workspaceId ? `&workspaceId=${encodeURIComponent(map.workspaceId)}` : ""}`),
    create: (map: Pick<MindMap, "workspaceId">, data: BranchTaskRequest): Promise<Task> =>
      request<Task>(`/tasks${map.workspaceId ? `?workspaceId=${encodeURIComponent(map.workspaceId)}` : ""}`, {
        method: "POST", body: JSON.stringify(data), _skipOfflineQueue: true,
      }),
    /** 当前设备的任务中心能否显示这个空间的任务。 */
    canOpen: (() => true) as (map: Pick<MindMap, "workspaceId">) => boolean,
  },

  ...sharingApi,
  ...aiApi,
  ...workspacesApi,
  ...dataFileApi,
  ...backupApi,
  ...emailApi,
  ...attachmentAdminApi,
  ...tokensApi,
};

// 桌面待办小窗直接复用已确认的 REST 路径，避免第二个窗口并行重放主窗的离线队列。
export const confirmedTaskApi = {
  getTasks: api.getTasks,
  createTask: api.createTask,
  updateTask: api.updateTask,
};

/**
 * H2: 通用的「先走 sudo，再跑敏感操作」包装器。
 *
 * 用法：
 *   await withSudo(
 *     (t) => api.adminDeleteUser(id, t),
 *     () => prompt("请输入当前密码以确认删除"),
 *   );
 *
 * - `action` 拿到 sudoToken 后执行真实业务请求；
 * - `askPassword` 由 UI 负责弹对话框；返回 null/空串表示用户取消；
 * - 如果后端抛 SUDO_REQUIRED / SUDO_INVALID，会再次调 askPassword 并重试一次；
 * - 其它错误（密码错误、429 等）直接抛给调用方，让 UI 给出提示。
 *
 * 多次敏感动作可以让 UI 层自己缓存 sudoToken（例如一次会话内连续改 3 个用户）。
 */
export async function withSudo<T>(
  action: (sudoToken: string) => Promise<T>,
  askPassword: () => string | null | Promise<string | null>,
  cachedToken?: string | null,
): Promise<{ result: T; sudoToken: string } | null> {
  // 先尝试使用已缓存的 sudoToken（若有）
  if (cachedToken) {
    try {
      const result = await action(cachedToken);
      return { result, sudoToken: cachedToken };
    } catch (e: any) {
      if (e?.code !== "SUDO_REQUIRED" && e?.code !== "SUDO_INVALID") throw e;
      // 过期 / 无效，走下面的询问流程
    }
  }

  const password = await askPassword();
  if (!password) return null; // 用户取消

  const { sudoToken } = await api.requestSudoToken(password);
  const result = await action(sudoToken);
  return { result, sudoToken };
}
