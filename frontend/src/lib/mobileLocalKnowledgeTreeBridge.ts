import i18n from "i18next";
import type { MindMapListItem, Note, NoteListItem, Notebook } from "@/types";
import { api, getCurrentWorkspace } from "./api";
import {
  knowledgeTreeApi,
  type EffectiveKnowledgeAccess,
  type KnowledgeTreeNode,
  type KnowledgeTreeResponse,
} from "./knowledgeTreeApi";
import { applyKnowledgeTreeSort } from "./knowledgeTreeSort";
import { newLocalId } from "./localRepository";
import { isMobileLocalMode } from "./mobileLocalMode";
import { KNOWLEDGE_TREE_SNAPSHOT_REFRESHED } from "./mobileSyncStatus";
import { ensureMobileLocalMindMapTree } from "./mobileLocalMindMapTree";
import type { NativeDatabase } from "./nativeDatabase";
import type { NativeLocalRepository } from "./nativeLocalRepository";
import { createNoteFolderPasswordResolver } from "./knowledgeTreePassword";
import { packTreeSnapshot, unpackTreeSnapshot } from "./nativeTreeSnapshot";
import { getAccessToken, isSameAuthSession } from "./authSession";
import { createServerFirstReads, isServerUnavailable } from "./nativeServerFirst";
import type { TrashItem } from "@/features/trash/trashTypes";

const snapshotTrees = new WeakSet<KnowledgeTreeResponse>();

/** 本机新建文档的类型和正文格式，与服务器建的一致。 */
function documentKind(input: { nodeType: string; contentFormat?: string }): Required<Pick<Note, "noteType" | "contentFormat">> {
  if (input.nodeType === "ppt") return { noteType: "ppt", contentFormat: "ppt-json" };
  if (input.nodeType === "word") return { noteType: "word", contentFormat: "tiptap-json" };
  if (input.nodeType === "markdown") return { noteType: "normal", contentFormat: "markdown" };
  return { noteType: "normal", contentFormat: input.nodeType === "note" && input.contentFormat === "plaintext" ? "plaintext" : "tiptap-json" };
}

/** 这份目录来自手机里的快照，不是服务器刚给的；受密码保护的笔记要另行确认。 */
export function isKnowledgeTreeSnapshot(tree: KnowledgeTreeResponse): boolean {
  return snapshotTrees.has(tree);
}

function ownerAccess(
  nodeId: string,
  options: { canCreate?: boolean; deviceOnly?: boolean } = {},
): EffectiveKnowledgeAccess {
  const deviceOnly = options.deviceOnly === true;
  return {
    nodeId,
    rolePreset: "admin",
    capabilities: {
      canView: true,
      canComment: true,
      canCreate: options.canCreate !== false,
      canEdit: true,
      canDelete: true,
      canMove: true,
      canDownload: true,
      canReshare: !deviceOnly,
      canManageMembers: !deviceOnly,
    },
    source: "owner",
    sourceNodeId: null,
  };
}

function scopeKey(userId: string, workspaceId: string | null): string {
  return workspaceId ? `workspace:${workspaceId}` : `personal:${userId}`;
}

function syncScopeKey(workspaceId?: string): string {
  return workspaceId && workspaceId !== "personal"
    ? `workspace:${workspaceId.replace(/^workspace:/, "")}` : "personal";
}

function snapshotKey(workspaceId: string | undefined, includeDeleted: boolean): string {
  return `knowledgeTreeSnapshot:v1:${syncScopeKey(workspaceId)}:${includeDeleted ? 1 : 0}`;
}

function notebookNode(item: Notebook, deviceOnly: boolean): KnowledgeTreeNode {
  const id = `notebook:${item.id}`;
  return {
    id,
    userId: item.userId,
    workspaceId: item.workspaceId,
    scopeKey: scopeKey(item.userId, item.workspaceId),
    parentId: item.parentId ? `notebook:${item.parentId}` : null,
    nodeType: "folder",
    resourceType: "notebook",
    resourceId: item.id,
    title: item.name,
    icon: item.icon,
    sortOrder: item.sortOrder,
    isExpanded: item.isExpanded,
    isDeleted: 0,
    childCount: 0,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    access: ownerAccess(id, { canCreate: true, deviceOnly }),
  };
}

function noteNode(item: NoteListItem, deviceOnly: boolean): KnowledgeTreeNode {
  const id = `note:${item.id}`;
  return {
    id,
    userId: item.userId,
    workspaceId: item.workspaceId,
    scopeKey: scopeKey(item.userId, item.workspaceId),
    parentId: `notebook:${item.notebookId}`,
    nodeType: item.noteType === "word" ? "word" : item.contentFormat === "markdown" ? "markdown" : "note",
    resourceType: "note",
    resourceId: item.id,
    title: item.title,
    noteType: item.noteType || "normal",
    isPinned: item.isPinned,
    isFavorite: item.isFavorite,
    isLocked: item.isLocked,
    contentFormat: item.contentFormat || "tiptap-json",
    sortOrder: item.sortOrder || 0,
    isExpanded: 0,
    isDeleted: item.isTrashed,
    childCount: 0,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    // 纯设备本地模式只能持久化 notebook.parentId + note.notebookId，
    // 不能可靠表达“笔记作为父节点”。登录模式保留服务端原能力。
    access: ownerAccess(id, { canCreate: !deviceOnly, deviceOnly }),
  };
}

type LocalMindMapRow = MindMapListItem & {
  treeParentId: string | null;
  treeSortOrder: number;
  treeIsDeleted: number;
};

function mindMapNode(item: LocalMindMapRow, notebookIds: Set<string>, deviceOnly: boolean): KnowledgeTreeNode {
  const id = `mindmap:${item.id}`;
  return {
    id,
    userId: item.userId,
    workspaceId: item.workspaceId,
    scopeKey: scopeKey(item.userId, item.workspaceId),
    parentId: item.treeParentId && notebookIds.has(item.treeParentId) ? item.treeParentId : null,
    nodeType: "mindmap",
    resourceType: "mindmap",
    resourceId: item.id,
    title: item.title,
    isFavorite: item.starred ? 1 : 0,
    sortOrder: item.treeSortOrder,
    isExpanded: 0,
    isDeleted: item.treeIsDeleted,
    childCount: 0,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    access: ownerAccess(id, { canCreate: false, deviceOnly }),
  };
}

function projectNodes(
  notebooks: Notebook[],
  notes: NoteListItem[],
  mindMaps: LocalMindMapRow[],
  deviceOnly: boolean,
): KnowledgeTreeNode[] {
  const notebookIds = new Set(notebooks.map((item) => `notebook:${item.id}`));
  const nodes = [
    ...notebooks.map((item) => notebookNode(item, deviceOnly)),
    ...notes.map((item) => noteNode(item, deviceOnly)),
    ...mindMaps.map((item) => mindMapNode(item, notebookIds, deviceOnly)),
  ];
  const childCounts = new Map<string, number>();
  for (const node of nodes) {
    if (node.parentId) childCounts.set(node.parentId, (childCounts.get(node.parentId) || 0) + 1);
  }
  return applyKnowledgeTreeSort(nodes.map((node) => ({
    ...node,
    childCount: childCounts.get(node.id) || 0,
  })));
}

function localOnlyUnsupported(message: string): Error & { code?: string } {
  const error = new Error(message) as Error & { code?: string };
  error.code = "MOBILE_LOCAL_UNSUPPORTED";
  return error;
}

/**
 * Android Native 知识树 Bridge。
 *
 * - 纯设备本地模式：列表从 Native Repository 投影，并接管 CRUD / batch / ACL。
 * - 已登录 Local-first：个人根级/普通文件夹的 MD/富文本可本地创建；本机创建记录
 *   补充服务端树或离线快照；已订阅的普通个人节点支持事务移动/排序。
 */
export function installMobileLocalKnowledgeTreeBridge(
  repository: NativeLocalRepository,
  options: { deviceOnly?: boolean } = {},
  db?: NativeDatabase,
): () => void {
  const target = knowledgeTreeApi;
  const originals = { ...target };
  const deviceOnly = options.deviceOnly ?? isMobileLocalMode();
  const originalTrash={...api.trash};

  const list = async (workspaceId?: string, includeDeleted = false) => {
    const [notebooks, notes] = await Promise.all([
      repository.listNotebooksForWorkspace(workspaceId),
      repository.listNotesForWorkspace(workspaceId, {
        includeTrashed: includeDeleted,
        includeArchived: includeDeleted,
        metadataOnly: true,
        limit: 10_000,
      }),
    ]);
    let mindMaps: LocalMindMapRow[] = [];
    if (deviceOnly && db && (!workspaceId || workspaceId === "personal")) {
      await ensureMobileLocalMindMapTree(db);
      mindMaps = await db.query<LocalMindMapRow>(`
        SELECT m.id,m.userId,m.workspaceId,m.title,m.starred,m.folderId,m.createdAt,m.updatedAt,
          t.parentId AS treeParentId,COALESCE(t.sortOrder,0) AS treeSortOrder,
          COALESCE(t.isDeleted,0) AS treeIsDeleted
        FROM mindmaps m LEFT JOIN mobile_local_mindmap_tree t ON t.mindmapId=m.id
        WHERE m.scopeKey='personal' ${includeDeleted ? "" : "AND COALESCE(t.isDeleted,0)=0"}
      `);
    }
    return { nodes: projectNodes(notebooks, notes, mindMaps, deviceOnly) };
  };

  // 登录态以服务端统一树为准；断网时只使用保留密码信息的服务端快照。
  // 权限或服务端错误不能当作断网，否则可能显示已撤权的工作区内容。
  if (!deviceOnly) {
    const withLocalDrafts = async (result: KnowledgeTreeResponse, scope: string, online: boolean): Promise<KnowledgeTreeResponse> => {
      if (!db || scope !== "personal") return result;
      const folderDrafts = await repository.listPersonalTreeFolderDrafts(true);
      const provisional: KnowledgeTreeNode[] = [];
      for (const draft of folderDrafts) {
        const present = result.nodes.some((node) => node.id === draft.id);
        const pending = online && !present ? (await db.query("SELECT id FROM sync_outbox WHERE scopeKey='personal' AND entityType='notebook' AND entityId=? LIMIT 1",[draft.resourceId])).length : true;
        if (present || !pending) {
          if (online) await db.run("DELETE FROM native_runtime_meta WHERE key=?",[`localTreeFolder:personal:${draft.resourceId}`]);
          continue;
        }
        provisional.push(draft);
      }
      const safeChain = (node: KnowledgeTreeNode, nodes: KnowledgeTreeNode[], allowDeleted=false) => {
        const byId = new Map(nodes.map((item) => [item.id,item]));
        const visited = new Set<string>();
        let current: KnowledgeTreeNode | undefined = node;
        while (current) {
          if (visited.has(current.id) || (!allowDeleted && current.isDeleted) || current.access?.source !== "owner"
            || !current.access.capabilities.canView || (current.resourceType === "notebook" && current.isPasswordProtected !== 0)) return false;
          visited.add(current.id);
          if (!current.parentId) return true;
          current = byId.get(current.parentId);
        }
        return false;
      };
      const combined = [...result.nodes,...provisional];
      result = {...result,nodes:[...result.nodes,...provisional.filter((node) => safeChain(node,combined,true))]};
      const overrides = await repository.listPersonalTreeOverrides();
      if (overrides.length) {
        const cached=(await db.query<{value:string}>("SELECT value FROM native_runtime_meta WHERE key=?",[snapshotKey("personal",true)]))[0];
        if(cached) {
          try {
            const proofs=unpackTreeSnapshot(cached.value) as KnowledgeTreeNode[];
            result={...result,nodes:[...result.nodes,...proofs.filter((node)=>!result.nodes.some((current)=>current.id===node.id)
              && overrides.some((override)=>override.id===node.id) && safeChain(node,proofs,true))]};
          } catch { /* A broken ACL snapshot cannot authorize a local restore. */ }
        }
        const nodes = result.nodes.map((node) => {
          const override = overrides.find((row) => row.id === node.id);
          return override ? { ...node,parentId:override.parentId as string | null,sortOrder:override.sortOrder as number,
            ...(override.isDeleted!==undefined?{isDeleted:override.isDeleted as number,deletedAt:override.deletedAt as string|null}:{}) } : node;
        });
        result = { ...result,nodes:nodes.map((node,index) =>
          safeChain(result.nodes[index],result.nodes,true) && safeChain(node,nodes,true) ? node : result.nodes[index]) };
        // A server tree can still describe the acknowledged deletion while its
        // durable local restore is waiting to Push. Only a complete ordinary
        // owner chain may authorize that retained body; never replace a live
        // password proof, grant access from a move, or persist this confirmation.
        if (Array.isArray(result.passwordAuthorizedNotes)) {
          const restored = result.nodes.filter((node) => node.resourceType === "note" && node.isDeleted === 0
            && overrides.some((override) => override.id === node.id && override.localLifecycle === "restore")
            && safeChain(node,result.nodes) && !result.passwordAuthorizedNotes!.some((proof) => proof.noteId === node.resourceId));
          result = {...result,passwordAuthorizedNotes:[...result.passwordAuthorizedNotes,
            ...restored.map((node) => ({noteId:node.resourceId,folderIds:[]}))]};
        }
      }
      const drafts = await repository.listLocalTreeDrafts();
      if (!drafts.length) {
        if (!overrides.length && !provisional.length) return result;
        const counts = new Map<string,number>();
        for (const node of result.nodes) if (node.parentId) counts.set(node.parentId,(counts.get(node.parentId)||0)+1);
        return {...result,nodes:applyKnowledgeTreeSort(result.nodes.map((node) => ({...node,childCount:counts.get(node.id)||0})))};
      }
      const nodes = [...result.nodes];
      for (const draft of drafts) {
        const key = `localTreeDraft:personal:${draft.id}`;
        const present = nodes.some((node) => node.resourceType === "note" && node.resourceId === draft.id);
        // A live tree takes over ACL/structure. An ACKed note omitted by it must
        // not be reconstructed as an unprotected local navigation node.
        const pending = online && !present ? (await db.query("SELECT id FROM sync_outbox WHERE scopeKey='personal' AND entityType='note' AND entityId=? LIMIT 1", [draft.id])).length : true;
        if (present || !pending) { await db.run("DELETE FROM native_runtime_meta WHERE key=?", [key]); continue; }
        if (draft.treeParentId) {
          const parent = nodes.find((node) => node.id === draft.treeParentId);
          if (!parent || parent.isDeleted || !parent.access?.capabilities.canView
            || createNoteFolderPasswordResolver(nodes)(draft, true)?.length !== 0) continue;
        }
        nodes.push({ ...noteNode(draft, false), parentId: draft.treeParentId,
          access: ownerAccess(`note:${draft.id}`, { canCreate: false }) });
      }
      const counts = new Map<string, number>();
      if (nodes.length === result.nodes.length) return result;
      for (const node of nodes) if (node.parentId) counts.set(node.parentId, (counts.get(node.parentId) || 0) + 1);
      return { ...result, nodes: applyKnowledgeTreeSort(nodes.map((node) => ({ ...node, childCount: counts.get(node.id) || 0 }))) };
    };
    /** 目录来自服务器或离线快照，收藏以本机为准，刚点的星标不用等推送。 */
    const withLocalFavorites = async (result: KnowledgeTreeResponse, workspaceId: string | undefined, online: boolean): Promise<KnowledgeTreeResponse> => {
      if (typeof repository.listFavoriteState !== "function") return result;
      const { noteIds, removed } = await repository.listFavoriteState(workspaceId);
      return { ...result, nodes: result.nodes.map((node) => {
        if (node.resourceType !== "note") return node;
        const isFavorite = noteIds.has(node.resourceId) || (online && node.isFavorite === 1 && !removed.has(node.resourceId)) ? 1 : 0;
        return isFavorite === (node.isFavorite || 0) ? node : { ...node, isFavorite };
      }) };
    };
    let disposed = false;
    const reads = createServerFirstReads(() => window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-changed", {
      detail: { reason: KNOWLEDGE_TREE_SNAPSHOT_REFRESHED },
    })));
    /** 请求期间退出、换账号或拆除本机数据层后，结果不能再写进这个库。 */
    const captureSession = () => {
      const token = getAccessToken() || "";
      return () => !disposed && isSameAuthSession(token, getAccessToken() || "");
    };
    const latestSaved = new Map<string, number>();
    /** 本次打开后已经和离线快照核对过的目录；updatedAt 用来发现快照被别处改过或删掉。 */
    const confirmed = new Map<string, { nodes: KnowledgeTreeNode[]; updatedAt?: string }>();
    let requestOrder = 0;
    const serverFirstList = async (
      workspaceId: string | undefined,
      includeDeleted: boolean,
      remote: () => Promise<KnowledgeTreeResponse>,
    ): Promise<KnowledgeTreeResponse> => {
      const key = snapshotKey(workspaceId, includeDeleted);
      const scope = syncScopeKey(workspaceId);
      const present=async(result:KnowledgeTreeResponse,online:boolean)=>{
        const projected=await withLocalFavorites(await withLocalDrafts(result,scope,online),workspaceId,online);
        const tree=includeDeleted?projected:{...projected,nodes:projected.nodes.filter((node)=>!node.isDeleted)};
        if(!online) snapshotTrees.add(tree);
        return tree;
      };
      const validNodes = (nodes: unknown): nodes is KnowledgeTreeNode[] => Array.isArray(nodes)
        && nodes.every((node) => node && typeof node.id === "string"
          && (scope === "personal" ? node.workspaceId == null : syncScopeKey(node.workspaceId || undefined) === scope));
      /**
       * 只核对和上一份目录不同的类型；本次打开后第一次读目录时核对所有特殊类型。没记过类型的旧记录在本机默认就是
       * 普通笔记，不用查：每查一篇都要翻过它的整篇正文，万篇笔记时要八秒多，期间本机库什么都做不了。
       */
      const backfillNoteTypes = (nodes: KnowledgeTreeNode[], before = confirmed.get(key)?.nodes) => {
        if (typeof repository.backfillRemoteNoteTypes !== "function" || nodes === before) return;
        const known = new Map(before?.map((node) => [node.id, node.noteType]));
        const noteTypes = nodes
          .filter((node) => node.resourceType === "note" && node.resourceId && node.noteType && (known.get(node.id) ?? "normal") !== node.noteType)
          .map((node) => ({ noteId: node.resourceId, noteType: node.noteType }));
        if (noteTypes.length) void repository.backfillRemoteNoteTypes(workspaceId, noteTypes).catch(() => undefined);
      };
      const readValue = async (storedKey: string) => (await db!.query<{ value: string }>(
        "SELECT value FROM native_runtime_meta WHERE key=?", [storedKey],
      ))[0]?.value;
      const accessActive = async () => scope === "personal" || (await db!.query<{ accessStatus: string }>(
        "SELECT accessStatus FROM sync_workspace_scopes WHERE scopeKey=? LIMIT 1", [scope],
      ))[0]?.accessStatus === "active";
      const load = async () => {
        const isCurrent = captureSession(), order = ++requestOrder;
        try {
          const result = await remote();
          if (!validNodes(result.nodes)) throw new Error("服务器知识树数据空间不匹配");
          let changed = false;
          // 先发出的请求可能后回来，不能用旧目录盖掉新目录。
          if (isCurrent() && order > (latestSaved.get(key) || 0)) {
            latestSaved.set(key, order);
            backfillNoteTypes(result.nodes);
            if (db) {
              try {
                const savedAt = async () => (await db.query<{ updatedAt: string }>(
                  "SELECT updatedAt FROM native_runtime_meta WHERE key=?", [key],
                ))[0]?.updatedAt;
                // 目录没变化时接口给的是同一个数组，快照也没被别处动过，就不用再写。
                const held = confirmed.get(key);
                if (held?.nodes !== result.nodes || held.updatedAt !== await savedAt()) {
                  confirmed.delete(key);
                  // 在线解锁确认不能进入离线快照；离线仍需逐篇服务端授权。
                  // 和旧快照的比较交给 SQLite，一样就不写，也不用把旧快照整份读回来。
                  changed = (await db.run(`INSERT INTO native_runtime_meta (key,value,updatedAt) VALUES (?,?,?)
                    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt
                    WHERE native_runtime_meta.value<>excluded.value`,
                  [key, packTreeSnapshot(result.nodes), new Date().toISOString()])).changes > 0;
                  confirmed.set(key, { nodes: result.nodes, updatedAt: await savedAt() });
                }
              } catch (error) {
                console.warn("[mobile knowledge tree] snapshot cache write failed", error);
              }
            }
          }
          return { value: result, changed };
        } catch (error) {
          if (db && scope !== "personal" && isCurrent() && (error as { status?: number } | null)?.status === 403) {
            try {
              await db.run("UPDATE sync_workspace_scopes SET accessStatus='access_revoked' WHERE scopeKey=?", [scope]);
            } catch (accessError) {
              console.warn("[mobile knowledge tree] offline access freeze failed", accessError);
            }
          }
          throw error;
        }
      };
      /** 缺失、损坏或已撤权的快照都不能证明目录没有密码。 */
      const saved = async (): Promise<KnowledgeTreeResponse | null> => {
        if (!db || !await accessActive()) return null;
        const value = await readValue(key) ?? (includeDeleted ? await readValue(snapshotKey(workspaceId, false)) : undefined);
        if (value === undefined) return null;
        try {
          const nodes = unpackTreeSnapshot(value);
          if (!validNodes(nodes)) return null;
          backfillNoteTypes(nodes);
          return { nodes };
        } catch { return null; }
      };
      try {
        const { value, online } = await reads.read(key, { load, saved });
        return await present(value, online);
      } catch (error) {
        if (!isServerUnavailable(error)) throw error;
        if (db && !await accessActive()) throw new Error("当前工作区的离线访问权未确认");
        // A locally created root has no inherited folder protection. This does
        // not authorize any cached remote body or project other Native rows.
        const drafts = await present({ nodes: [] }, false);
        if (drafts.nodes.length) return drafts;
        // Native 投影不含文件夹密码，缺失/损坏的服务端快照不能降级成无保护目录。
        throw new Error("目录权限和密码信息尚未缓存，请联网后重试");
      }
    };
    target.list = (includeDeleted = false) => serverFirstList(
      getCurrentWorkspace(), includeDeleted,
      () => originals.list(includeDeleted),
    );
    target.listForWorkspace = (workspaceId: string, includeDeleted = false) => serverFirstList(
      workspaceId, includeDeleted,
      () => originals.listForWorkspace(workspaceId, includeDeleted),
    );
    // 与我共享的目录和回收站没有落库的快照，只记住本次打开后服务器给过的结果，避免一直占着界面等。
    const remembered = new Map<string, string>();
    const remember = <T>(key: string, remote: () => Promise<T>, missing: () => T | Error) => ({
      load: async () => {
        const isCurrent = captureSession(), order = ++requestOrder;
        const value = await remote();
        const text = JSON.stringify(value);
        const changed = isCurrent() && order > (latestSaved.get(key) || 0) && remembered.get(key) !== text;
        if (changed) { latestSaved.set(key, order); remembered.set(key, text); }
        return { value: value as T | Error, changed };
      },
      saved: async () => remembered.has(key) ? JSON.parse(remembered.get(key)!) as T : missing(),
    });
    target.listShared = async () => {
      const key = `shared:${getCurrentWorkspace()}`;
      const { value } = await reads.read(key, remember(key, originals.listShared,
        () => new Error(i18n.t("knowledgeTreeUi.loadSharedFailed"))));
      if (value instanceof Error) throw value;
      return value;
    };
    const createPersonal = async (workspaceId: string, input: Parameters<typeof originals.create>[0]) => {
      if (workspaceId !== "personal" || !db) {
        return originals.createForWorkspace(workspaceId, input);
      }
      if (input.nodeType === "folder") {
        try { return await repository.createPersonalTreeFolder(newLocalId(),input.title.trim() || "新建文件夹",input.parentId); }
        catch (error) {
          if ((error as {code?:string})?.code === "NATIVE_TREE_WRITE_UNAVAILABLE") return originals.createForWorkspace(workspaceId,input);
          throw error;
        }
      }
      if (input.nodeType === "word" || input.nodeType === "ppt") {
        // 旧服务器收同步来的新笔记时不认识演示文稿，能连上就直接在服务器建；连不上先建在本机，和普通文档一样等同步。
        try { return await originals.createForWorkspace(workspaceId, input); }
        catch (error) { if (!isServerUnavailable(error)) throw error; }
      } else if (input.nodeType !== "note" && input.nodeType !== "markdown") return originals.createForWorkspace(workspaceId,input);
      let notebookId: string | null = null;
      if (input.parentId) {
        const { nodes } = await target.listForWorkspace("personal");
        const parent = nodes.find((node) => node.id === input.parentId);
        if (!parent || parent.resourceType !== "notebook" || parent.isDeleted || !parent.access?.capabilities.canCreate
          || createNoteFolderPasswordResolver(nodes)({ id: "", notebookId: parent.resourceId }, true)?.length !== 0) {
          return originals.createForWorkspace(workspaceId, input);
        }
        notebookId = parent.resourceId;
      }
      const id = newLocalId(), title = input.title.trim() || "无标题笔记", kind = documentKind(input);
      await repository.createPersonalTreeNote({ id, title, ...kind,
        content: kind.contentFormat === "plaintext" ? "" : kind.contentFormat === "ppt-json" ? "{}" : kind.contentFormat === "markdown" ? `# ${title}\n\n` : JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] }) }, notebookId);
      const note = (await repository.notes.get(id))!;
      return { ...noteNode(note, false), parentId: input.parentId, access: ownerAccess(`note:${id}`, { canCreate: false }) };
    };
    target.create = (input) => createPersonal(getCurrentWorkspace(), input);
    target.createForWorkspace = createPersonal;
    const localMoves = async (items: Array<{id:string;parentId?:string|null;sortOrder?:number}>) => {
      if (!db || getCurrentWorkspace() !== "personal") return null;
      try { return await repository.movePersonalTreeNodes(items); }
      catch (error) {
        if ((error as {code?:string})?.code === "NATIVE_TREE_WRITE_UNAVAILABLE") return null;
        throw error;
      }
    };
    target.move = async (id,input) => (await localMoves([{id,...input}]))?.[0] || originals.move(id,input);
    target.batchMove = async (nodeIds,input) => {
      const nodes = await localMoves(nodeIds.map((id) => ({id,...input})));
      return nodes ? {success:true,nodeIds,nodes} : originals.batchMove(nodeIds,input);
    };
    target.reorder = async (items) => await localMoves(items)
      ? {success:true,updated:items.length} : originals.reorder(items);
    const localTrash=async(ids:string[])=>{
      if(!db || getCurrentWorkspace()!=="personal") return null;
      try{return await repository.trashPersonalTreeFolders(ids);}
      catch(error){if((error as {code?:string})?.code==="NATIVE_TREE_WRITE_UNAVAILABLE") return null;throw error;}
    };
    target.remove=async(id,mode="subtree")=>mode==="subtree"?(await localTrash([id]))||originals.remove(id,mode):originals.remove(id,mode);
    target.batchRemove=async(nodeIds)=>{
      const result=await localTrash(nodeIds);
      return result?{success:true,nodeIds,affectedNodeIds:result.affectedNodeIds}:originals.batchRemove(nodeIds);
    };
    target.restore=async(id,includeSubtree=true)=>{
      if(db && getCurrentWorkspace()==="personal" && includeSubtree) {
        try{return await repository.restorePersonalTreeFolder(id);}
        catch(error){if((error as {code?:string})?.code!=="NATIVE_TREE_WRITE_UNAVAILABLE") throw error;}
      }
      return originals.restore(id,includeSubtree);
    };
    api.trash.list=async(workspaceId)=>{
      if(workspaceId!=="personal" || !db) return originalTrash.list(workspaceId);
      const {value}=await reads.read("trash",remember("trash",()=>originalTrash.list(workspaceId),()=>({items:[] as TrashItem[]})));
      if(value instanceof Error) throw value;
      const remote=value.items;
      const {nodes}=await target.listForWorkspace("personal",true), overrides=await repository.listPersonalTreeOverrides();
      const items=remote.filter((item)=>!overrides.some((node)=>node.id===item.id && !node.isDeleted));
      for(const node of nodes.filter((node)=>node.isDeleted && (node.resourceType==="notebook" || node.resourceType==="note"))) {
        const path:KnowledgeTreeNode[]=[], seen=new Set([node.id]);
        for(let parent=nodes.find((item)=>item.id===node.parentId);parent && !seen.has(parent.id);parent=nodes.find((item)=>item.id===parent!.parentId)) {
          path.unshift(parent);seen.add(parent.id);
        }
        const existing=items.find((item)=>item.id===node.id), pending=overrides.some((item)=>item.id===node.id);
        if(existing && !pending) continue;
        const item:TrashItem={id:node.id,resourceId:node.resourceId,resourceType:node.resourceType as "note"|"notebook",title:node.title,
          contentFormat:node.contentFormat||null,deletedAt:(node as KnowledgeTreeNode & {deletedAt?:string|null}).deletedAt||null,originalParentId:node.parentId,originalPath:path.map((item)=>item.title),
          originalPathHidden:false,canRestore:!!node.access?.capabilities.canDelete,canDeletePermanently:existing?.canDeletePermanently===true && !pending,
          canDeleteLocked:existing?.canDeleteLocked===true && !pending,
          isLocked:!!node.isLocked,restoreIncludesAncestors:path.some((item)=>!!item.isDeleted)};
        if(existing) Object.assign(existing,item);else items.push(item);
      }
      return {items};
    };
    api.trash.mutate=async(workspaceId,action,ids,options)=>{
      if(workspaceId!=="personal" || action!=="restore" || !db || getCurrentWorkspace()!=="personal") return originalTrash.mutate(workspaceId,action,ids,options);
      const succeededIds:string[]=[],restored=new Set<string>(),failures:Array<{id:string;code:string;error:string}>=[];
      const {nodes}=await target.listForWorkspace("personal",true),byId=new Map(nodes.map((node)=>[node.id,node]));
      for(const id of [...new Set(ids)]) {
        try{
          if(!restored.has(id)) {
            let root=byId.get(id),parent=byId.get(root?.parentId||"");const seen=new Set<string>();
            while(parent?.isDeleted && !seen.has(parent.id)) {seen.add(parent.id);root=parent;parent=byId.get(parent.parentId||"");}
            const result=await target.restore(root?.id||id);
            result.restoredNodeIds.forEach((node)=>restored.add(node));
          }
          succeededIds.push(id);
        }
        catch(error){failures.push({id,code:(error as {code?:string}).code||"RESTORE_FAILED",error:error instanceof Error?error.message:String(error)});}
      }
      // noteIds means permanently removed bodies in the existing trash contract.
      return {succeededIds,noteIds:[],failures};
    };
    for (const name of ["create","createForWorkspace","linkFile","update","move","batchMove","reorder","remove","batchRemove","restore",
      "unlockFolder","setFolderPassword","removeFolderPassword","setPermission","clearPermission","setAccessMode"] as const) {
      const write = target[name] as (...args: unknown[]) => Promise<unknown>;
      Object.assign(target, { [name]: async (...args: unknown[]) => {
        const result = await write(...args);
        reads.expectChange();
        return result;
      } });
    }
    return () => {
      disposed = true;
      reads.dispose();
      Object.assign(target, originals);Object.assign(api.trash,originalTrash);
    };
  }

  target.list = (includeDeleted = false) => list(undefined, includeDeleted);
  target.listForWorkspace = (workspaceId: string, includeDeleted = false) => list(workspaceId, includeDeleted);
  target.listShared = async () => ({ nodes: [] });

  const findNode = async (nodeId: string, workspaceId?: string): Promise<KnowledgeTreeNode> => {
    const result = await list(workspaceId, true);
    const node = result.nodes.find((candidate) => candidate.id === nodeId);
    if (!node) throw new Error("内容节点不存在");
    return node;
  };

  const requireFolderParent = async (
    parentId: string | null,
    workspaceId?: string,
  ): Promise<KnowledgeTreeNode | null> => {
    if (!parentId) return null;
    const parent = await findNode(parentId, workspaceId);
    if (parent.resourceType !== "notebook") {
      throw localOnlyUnsupported("Android 本地模式暂不支持把内容放到笔记节点下，请选择文件夹");
    }
    return parent;
  };

  const create = async (
    workspaceId: string | undefined,
    input: Parameters<typeof target.create>[0],
  ): Promise<KnowledgeTreeNode> => {
    if (input.nodeType === "sheet" || input.nodeType === "excel") throw localOnlyUnsupported("表格需要连接服务器，请先切换到账号空间");
    const parent = await requireFolderParent(input.parentId, workspaceId);
    const effectiveWorkspaceId = parent?.workspaceId
      ?? (workspaceId && workspaceId !== "personal" ? workspaceId : null);
    const title = input.title.trim() || (input.nodeType === "folder" ? "新建文件夹" : "无标题笔记");
    const id = newLocalId();

    if (input.nodeType === "folder") {
      await repository.notebooks.create({
        id,
        workspaceId: effectiveWorkspaceId,
        parentId: parent?.resourceId ?? null,
        name: title,
        icon: "📁",
      });
      return findNode(`notebook:${id}`, workspaceId);
    }

    if (input.nodeType === "mindmap") {
      if (!db) throw localOnlyUnsupported("设备本地脑图目录尚未就绪");
      if (effectiveWorkspaceId) throw localOnlyUnsupported("设备本地脑图暂不支持工作区");
      await ensureMobileLocalMindMapTree(db);
      const map = await api.createMindMap({ title: input.title.trim() || "无标题导图" });
      await db.run("INSERT INTO mobile_local_mindmap_tree (mindmapId,parentId) VALUES (?,?)", [map.id, parent?.id ?? null]);
      return findNode(`mindmap:${map.id}`, workspaceId);
    }

    if (!parent) throw localOnlyUnsupported("根级文档需要先创建文件夹");
    const kind = documentKind(input);
    await repository.notes.create({
      id,
      workspaceId: effectiveWorkspaceId,
      notebookId: parent.resourceId,
      title,
      ...kind,
      content: kind.contentFormat === "plaintext" ? "" : kind.contentFormat === "markdown" ? `# ${title}\n\n` : "{}",
      contentText: "",
    });
    return findNode(`note:${id}`, workspaceId);
  };

  const move = async (
    nodeId: string,
    input: { parentId: string | null; sortOrder?: number },
  ): Promise<KnowledgeTreeNode> => {
    const node = await findNode(nodeId);
    const parent = await requireFolderParent(input.parentId);
    if (parent && parent.workspaceId !== node.workspaceId) {
      throw localOnlyUnsupported("Android 本地模式不支持跨空间移动内容");
    }

    if (node.resourceType === "note") {
      if (!parent) throw localOnlyUnsupported("文档必须位于文件夹中");
      await repository.notes.update(node.resourceId, {
        notebookId: parent.resourceId,
        ...(typeof input.sortOrder === "number" ? { sortOrder: input.sortOrder } : {}),
      });
    } else if (node.resourceType === "notebook") {
      if (parent?.resourceId === node.resourceId) throw new Error("不能移动到自身");
      await repository.notebooks.update(node.resourceId, {
        parentId: parent?.resourceId ?? null,
        ...(typeof input.sortOrder === "number" ? { sortOrder: input.sortOrder } : {}),
      });
    } else if (node.resourceType === "mindmap" && db) {
      await ensureMobileLocalMindMapTree(db);
      await db.run(`INSERT INTO mobile_local_mindmap_tree (mindmapId,parentId,sortOrder) VALUES (?,?,?)
        ON CONFLICT(mindmapId) DO UPDATE SET parentId=excluded.parentId,sortOrder=excluded.sortOrder`,
        [node.resourceId, parent?.id ?? null, input.sortOrder ?? node.sortOrder]);
    } else {
      throw localOnlyUnsupported("当前节点类型暂不支持本地移动");
    }
    return findNode(nodeId);
  };

  const descendantsOf = (nodeId: string, nodes: KnowledgeTreeNode[]): KnowledgeTreeNode[] => {
    const result: KnowledgeTreeNode[] = [];
    const queue = [nodeId];
    while (queue.length) {
      const parentId = queue.shift()!;
      const children = nodes.filter((node) => node.parentId === parentId);
      for (const child of children) {
        result.push(child);
        queue.push(child.id);
      }
    }
    return result;
  };

  const remove = async (nodeId: string, mode: "subtree" | "promote" = "subtree") => {
    const { nodes } = await list(undefined, true);
    const node = nodes.find((candidate) => candidate.id === nodeId);
    if (!node) throw new Error("内容节点不存在");

    const affected: string[] = [];
    const promoted: string[] = [];
    if (mode === "promote" && node.resourceType === "notebook") {
      const children = nodes.filter((candidate) => candidate.parentId === node.id && candidate.isDeleted !== 1);
      for (const child of children) {
        if (child.resourceType === "note" && node.parentId === null) {
          throw localOnlyUnsupported("根级文件夹包含文档时不能提升删除，请使用“删除子树”");
        }
        await move(child.id, { parentId: node.parentId });
        promoted.push(child.id);
      }
      await repository.notebooks.remove(node.resourceId);
      affected.push(node.id);
      return { success: true as const, affectedNodeIds: affected, promotedNodeIds: promoted };
    }

    const subtree = [node, ...descendantsOf(nodeId, nodes)];
    const notes = subtree.filter((item) => item.resourceType === "note");
    const mindMaps = subtree.filter((item) => item.resourceType === "mindmap");
    const folders = subtree.filter((item) => item.resourceType === "notebook").reverse();
    const trashedAt = new Date().toISOString();
    for (const item of notes) {
      await repository.notes.update(item.resourceId, { isTrashed: 1, trashedAt });
      affected.push(item.id);
    }
    if (mindMaps.length) {
      if (!db) throw localOnlyUnsupported("设备本地脑图回收站尚未就绪");
      await ensureMobileLocalMindMapTree(db);
      for (const item of mindMaps) {
        await db.run(`INSERT INTO mobile_local_mindmap_tree (mindmapId,isDeleted) VALUES (?,1)
          ON CONFLICT(mindmapId) DO UPDATE SET isDeleted=1`, [item.resourceId]);
        affected.push(item.id);
      }
    }
    for (const item of folders) {
      await repository.notebooks.remove(item.resourceId);
      affected.push(item.id);
    }
    return { success: true as const, affectedNodeIds: affected, promotedNodeIds: promoted };
  };

  target.create = (input: Parameters<typeof create>[1]) => create(undefined, input);
  target.createForWorkspace = (workspaceId: string, input: Parameters<typeof create>[1]) => create(workspaceId, input);

  target.update = async (nodeId: string, input: { title?: string; isExpanded?: boolean }) => {
    const node = await findNode(nodeId);
    if (node.resourceType === "notebook") {
      await repository.notebooks.update(node.resourceId, {
        ...(input.title !== undefined ? { name: input.title.trim() || "未命名文件夹" } : {}),
        ...(input.isExpanded !== undefined ? { isExpanded: input.isExpanded ? 1 : 0 } : {}),
      });
    } else if (node.resourceType === "note" && input.title !== undefined) {
      await repository.notes.update(node.resourceId, { title: input.title.trim() || "无标题笔记" });
    } else if (node.resourceType === "mindmap" && input.title !== undefined) {
      await api.updateMindMap(node.resourceId, { title: input.title.trim() || "无标题导图" });
    }
    return findNode(nodeId);
  };

  target.move = move;
  target.batchMove = async (nodeIds: string[], input: { parentId: string | null }) => {
    const nodes: KnowledgeTreeNode[] = [];
    for (const nodeId of nodeIds) nodes.push(await move(nodeId, input));
    return { success: true, nodeIds, nodes };
  };
  target.reorder = async (items: Array<{ id: string; sortOrder: number }>) => {
    const nodes = await Promise.all(items.map(({ id }) => findNode(id)));
    const noteItems: Array<{ id: string; sortOrder: number }> = [];
    const notebookItems: Array<{ id: string; sortOrder: number }> = [];
    const mindMapItems: Array<{ id: string; sortOrder: number }> = [];
    items.forEach((item, index) => {
      const node = nodes[index];
      if (node.resourceType === "note") noteItems.push({ id: node.resourceId, sortOrder: item.sortOrder });
      if (node.resourceType === "notebook") notebookItems.push({ id: node.resourceId, sortOrder: item.sortOrder });
      if (node.resourceType === "mindmap") mindMapItems.push({ id: node.resourceId, sortOrder: item.sortOrder });
    });
    if (noteItems.length) await repository.reorderNotes(noteItems);
    if (notebookItems.length) await repository.reorderNotebooks(notebookItems);
    if (mindMapItems.length) {
      if (!db) throw localOnlyUnsupported("设备本地脑图排序尚未就绪");
      await ensureMobileLocalMindMapTree(db);
      for (const item of mindMapItems) {
        await db.run(`INSERT INTO mobile_local_mindmap_tree (mindmapId,sortOrder) VALUES (?,?)
          ON CONFLICT(mindmapId) DO UPDATE SET sortOrder=excluded.sortOrder`, [item.id, item.sortOrder]);
      }
    }
    return { success: true, updated: items.length };
  };
  target.remove = remove;
  target.batchRemove = async (nodeIds: string[]) => {
    const affectedNodeIds: string[] = [];
    for (const nodeId of nodeIds) {
      const result = await remove(nodeId, "subtree");
      affectedNodeIds.push(...result.affectedNodeIds);
    }
    return { success: true, nodeIds, affectedNodeIds: Array.from(new Set(affectedNodeIds)) };
  };
  target.restore = async (nodeId: string) => {
    const node = await findNode(nodeId);
    if (node.resourceType === "mindmap") {
      if (!db) throw localOnlyUnsupported("设备本地脑图回收站尚未就绪");
      await ensureMobileLocalMindMapTree(db);
      await db.run("UPDATE mobile_local_mindmap_tree SET isDeleted=0 WHERE mindmapId=?", [node.resourceId]);
      return { success: true, restoredNodeIds: [nodeId] };
    }
    if (node.resourceType !== "note") {
      throw localOnlyUnsupported("Android 本地模式暂不支持恢复已删除文件夹");
    }
    await repository.notes.update(node.resourceId, { isTrashed: 0, trashedAt: null });
    return { success: true, restoredNodeIds: [nodeId] };
  };

  // 设备本地空间没有服务端成员 ACL / 密码 / 审计历史。这些调用必须在 Bridge
  // 层终止，不能继续落回 knowledgeTreeApi.request()。
  target.getPermissions = async (nodeId: string) => ({
    direct: [],
    inheritsFromParent: null,
    accessMode: "inherit",
    isExplicit: false,
    currentUserAccess: ownerAccess(nodeId, { canCreate: false, deviceOnly: true }),
  });
  target.setAccessMode = async () => { throw localOnlyUnsupported("设备本地空间不支持成员权限设置"); };
  target.setPermission = async () => { throw localOnlyUnsupported("设备本地空间不支持成员权限设置"); };
  target.clearPermission = async () => { throw localOnlyUnsupported("设备本地空间不支持成员权限设置"); };
  target.history = async () => ({ history: [] });
  target.unlockFolder = async () => ({ success: true, isPasswordProtected: false, unlockToken: "mobile-local" });
  target.setFolderPassword = async () => { throw localOnlyUnsupported("Android 本地模式暂不支持文件夹密码"); };
  target.removeFolderPassword = async () => { throw localOnlyUnsupported("Android 本地模式暂不支持文件夹密码"); };

  return () => {
    Object.assign(target, originals);
  };
}
