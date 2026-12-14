import type Database from "better-sqlite3";
import { ROOT_DOCUMENT_NOTEBOOK_PREFIX } from "../services/knowledgeTreeRootDocuments.js";
import type { RemoteEntityPayload } from "./applyLocal";
import { logSyncWarn } from "./log";
import { fetchSnapshotEntities, type SnapshotSeekPage } from "./snapshotSeek";
import type { SyncEntityType } from "./types";

const MAX_ANCESTOR_ROUNDS = 16;

function workspaceRootContainerId(workspaceId: string | null): string | null {
  return workspaceId ? `${ROOT_DOCUMENT_NOTEBOOK_PREFIX}workspace:${workspaceId}` : null;
}

/**
 * 落库笔记前，检查本批 `note` upsert 引用的 `notebookId` 是否尚未存在于本地与本批目录中。
 *
 * 两类真实场景会导致目录暂缺但远端本身是完整的：
 * 1. 增量拉取（`/changes` 分页 + 实时 `/snapshot`）：第 1 页里的笔记后来被移入第 2 页才新建的目录，
 *    或拉取窗口内服务端并发新建了目录与笔记；
 * 2. 多页全量快照（Bootstrap / Lite 迁移 / Snapshot 重建）：目录页拉完后服务端并发新建目录与笔记。
 *
 * 对这类缺失目录，用无订阅 `/snapshot` 精确补齐目标目录及其祖先链（不碰订阅会话表）；
 * 若面对未升级的 <=1.6.4 服务端且缺失的是当前工作区确定性的根文档系统容器
 * `__nowen_root_documents__:workspace:<workspaceId>`，按服务端 hideRootContainer 同构补齐该系统容器。
 * 对真正不存在或损坏的普通目录绝不伪造，仍交给落库阶段按 DATA_STRUCTURE 失败并保护现场（DCC-005）。
 */
export async function resolveMissingNoteNotebooks(options: {
  db: Database.Database;
  items: ReadonlyArray<RemoteEntityPayload>;
  scope: { scopeKey: string; workspaceId: string | null };
  fetchSnapshotPage: (
    cursor: string | null,
    limit: number | undefined,
  ) => Promise<SnapshotSeekPage<SyncEntityType>>;
}): Promise<RemoteEntityPayload[]> {
  const { db, items, scope, fetchSnapshotPage } = options;
  const included = new Set<string>();
  for (const item of items) {
    if (item.entityType === "notebook" && item.operation === "upsert") {
      included.add(item.entityId);
    }
  }

  const hasLocalNotebook = db.prepare("SELECT 1 FROM notebooks WHERE id = ?");
  const needed = new Set<string>();
  for (const item of items) {
    if (item.entityType !== "note" || item.operation !== "upsert") continue;
    const notebookId = typeof item.payload?.notebookId === "string" ? item.payload.notebookId.trim() : "";
    if (!notebookId || included.has(notebookId)) continue;
    if (!hasLocalNotebook.get(notebookId)) needed.add(notebookId);
  }
  if (needed.size === 0) return [];

  const fetched = new Map<string, RemoteEntityPayload>();
  const attempted = new Set<string>();

  for (let round = 0; round < MAX_ANCESTOR_ROUNDS && needed.size > 0; round += 1) {
    const toFetch = [...needed].filter((id) => !attempted.has(id));
    if (toFetch.length === 0) break;
    for (const id of toFetch) attempted.add(id);

    const entries = await fetchSnapshotEntities<SyncEntityType>({
      wanted: toFetch.map((entityId) => ({ entityType: "notebook", entityId })),
      fetchPage: fetchSnapshotPage,
    });

    for (const entry of entries) {
      if (entry.entityType !== "notebook") continue;
      needed.delete(entry.entityId);
      included.add(entry.entityId);
      fetched.set(entry.entityId, {
        entityType: "notebook",
        entityId: entry.entityId,
        operation: "upsert",
        payload: entry.payload,
      });
      const parentId = typeof entry.payload?.parentId === "string" ? entry.payload.parentId.trim() : "";
      if (parentId && !included.has(parentId) && !attempted.has(parentId) && !hasLocalNotebook.get(parentId)) {
        needed.add(parentId);
      }
    }
  }

  const expectedRootId = workspaceRootContainerId(scope.workspaceId);
  if (expectedRootId && needed.has(expectedRootId)) {
    needed.delete(expectedRootId);
    fetched.set(expectedRootId, {
      entityType: "notebook",
      entityId: expectedRootId,
      operation: "upsert",
      payload: {
        id: expectedRootId,
        parentId: null,
        name: "__NOWEN_ROOT_DOCUMENTS__",
        description: null,
        icon: "📄",
        color: null,
        sortOrder: -2147483648,
        isExpanded: 0,
        isDeleted: 1,
        deletedAt: null,
        workspaceId: scope.workspaceId,
      },
    });
    logSyncWarn("apply.workspace-root-container-fallback", {
      entityType: "notebook",
      entityId: "root-documents",
      scopeKey: scope.scopeKey,
    });
  }

  return [...fetched.values()];
}
