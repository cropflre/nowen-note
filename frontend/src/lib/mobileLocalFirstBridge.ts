import { getCurrentWorkspace } from "./api.impl";
import { api, getBaseUrl, type SearchPage, type SearchPageOptions } from "./api";
import { newLocalId, type AttachmentSource, type NoteQuery } from "./localRepository";
import { knowledgeTreeDescendantIds } from "./knowledgeTreeMultiSelect";
import type { KnowledgeTreeNode } from "./knowledgeTreeApi";
import { ROOT_DOCUMENT_NOTEBOOK_PREFIX } from "./rootDocumentCreatePolicy";
import type { NativeLocalRepository } from "./nativeLocalRepository";
import type { Note, NoteListItem, Notebook, Tag, Workspace } from "@/types";
import { getMobileLocalUser, isMobileLocalMode } from "./mobileLocalMode";
import { installMobileLocalKnowledgeTreeBridge } from "./mobileLocalKnowledgeTreeBridge";
import { ensureFileLibraryNote, installMobileLocalModuleBridge } from "./mobileLocalModuleBridge";
import { installMobileLocalAdvancedTaskBridge } from "./mobileLocalAdvancedTaskBridge";
import { installMobileLocalAttachmentFolderBridge } from "./mobileLocalAttachmentFolderBridge";
import { installMobileLocalNoteRelationsBridge } from "./mobileLocalNoteRelationsBridge";
import type { NativeDatabase } from "./nativeDatabase";
import { resolvePhotoUploadMime } from "./photoUploadMime";
import { assertNativeAttachmentSize } from "./attachmentUploadPolicy";
import { stabilizeNoteMutationPayload } from "./noteContentPersistence";
import { handOverLastWords } from "./noteSaves";
import { createMobileLocalNotePasswordGuard } from "./mobileLocalNotePasswordGuard";
import { decideLegacyFavorites, listLegacyFavoriteIds } from "./nativeLegacyFavorites";
import { setLegacyFavoritesSource } from "./legacyFavoritesPrompt";
import { setReadableNotes } from "./mobileSyncOverview";
import { setNativeAttachmentResolver } from "./noteAttachmentAccessBridge";
import { setStoredFileSaver } from "./storedDeviceFile";

let installed = false;

/** 登录后按服务端树或离线快照定位，子笔记和移动后的节点不能靠 notebookId 判断。 */
async function resolveTreeNoteIds(
  repository: NativeLocalRepository,
  workspaceId: string,
  nodes: KnowledgeTreeNode[],
  parentId: string | null,
  includeDescendants: boolean,
): Promise<string[]> {
  const active = nodes.filter((node) => !node.isDeleted && node.access?.capabilities.canView !== false);
  if (parentId !== null && !active.some((node) => node.id === parentId)) return [];

  const parents: Set<string | null> = includeDescendants && parentId !== null
    ? knowledgeTreeDescendantIds([parentId], active)
    : new Set([parentId]);
  const all = parentId === null && includeDescendants;
  const noteIds: string[] = [];
  const notebooks = new Set<string>();
  for (const node of active) {
    if (node.resourceType === "note" && (all || parents.has(node.parentId))) noteIds.push(node.resourceId);
    if (node.resourceType === "notebook" && (all || parents.has(node.id))) notebooks.add(node.resourceId);
  }
  if (notebooks.size) {
    const drafts = await repository.listUnsentNoteParents(workspaceId);
    if (drafts.length) {
      const known = new Set(nodes.filter((node) => node.resourceType === "note").map((node) => node.resourceId));
      for (const draft of drafts) {
        if (!known.has(draft.id) && notebooks.has(draft.notebookId)) noteIds.push(draft.id);
      }
    }
  }
  return noteIds;
}

/**
 * 将 Android Native 的核心业务门面切到 Native Repository。
 *
 * 注意：该 Bridge 在“设备本地模式”和“已登录服务器的 Local-first 模式”都会安装。
 * 只有纯设备本地模式才能覆盖 getMe / 版本 / 站点设置等服务端只读信息；登录模式
 * 必须保留真实账号与真实服务器信息。
 */
export function installMobileLocalFirstBridge(
  repository: NativeLocalRepository,
  db: NativeDatabase,
  userId: string,
): () => void {
  if (installed) return () => undefined;
  installed = true;
  let active = true;
  const serverBase = getBaseUrl();
  const assertActive = () => {
    if (!active || getBaseUrl() !== serverBase) throw new Error("笔记读取会话已改变，请重新打开");
  };

  const target = api as Omit<typeof api, "getVersion" | "getSiteSettings" | "duplicateNote"> & {
    getVersion: () => Promise<Partial<Awaited<ReturnType<typeof api.getVersion>>>>;
    getSiteSettings: () => Promise<Partial<Awaited<ReturnType<typeof api.getSiteSettings>>>>;
    duplicateNote: (id: string) => Promise<Note>;
  };
  // 必须在任何子 Bridge 安装前保存服务器原始门面。历史实现先装 ModuleBridge 再快照，
  // teardown 时会把 ModuleBridge 的本地 attachment 函数误当成“原始函数”重新装回去，
  // 导致退出 Native Runtime 后仍残留本地实现。
  const originals = {
    getMe: target.getMe,
    getVersion: target.getVersion,
    getLatestRelease: target.getLatestRelease,
    getContributors: target.getContributors,
    getSiteSettings: target.getSiteSettings,
    getFonts: target.getFonts,
    getFontsPublic: target.getFontsPublic,
    getWorkspaces: target.getWorkspaces,
    getNotebooks: target.getNotebooks,
    createNotebook: target.createNotebook,
    updateNotebook: target.updateNotebook,
    deleteNotebook: target.deleteNotebook,
    reorderNotebooks: target.reorderNotebooks,
    moveNotebook: target.moveNotebook,
    getNotes: target.getNotes,
    getNotesPage: target.getNotesPage,
    getNote: target.getNote,
    getNoteSlim: target.getNoteSlim,
    createNote: target.createNote,
    createNoteConfirmed: target.createNoteConfirmed,
    updateNote: target.updateNote,
    updateNoteConfirmed: target.updateNoteConfirmed,
    deleteNote: target.deleteNote,
    duplicateNote: target.duplicateNote,
    reorderNotes: target.reorderNotes,
    getTrashSummary: target.getTrashSummary,
    emptyTrash: target.emptyTrash,
    getTags: target.getTags,
    createTag: target.createTag,
    updateTag: target.updateTag,
    deleteTag: target.deleteTag,
    addTagToNote: target.addTagToNote,
    removeTagFromNote: target.removeTagFromNote,
    getNotesWithTag: target.getNotesWithTag,
    getNotesWithTags: target.getNotesWithTags,
    search: target.search,
    searchPage: target.searchPage,
    searchNotes: target.searchNotes,
    attachmentUpload: target.attachments.upload,
    attachmentUrlFor: target.attachments.urlFor,
    attachmentRemove: target.attachments.remove,
  };

  const deviceOnlyMode = isMobileLocalMode();
  const passwordGuard = createMobileLocalNotePasswordGuard(originals.getNoteSlim, db);
  setReadableNotes(passwordGuard.filterReadable);
  const restoreKnowledgeTreeBridge = installMobileLocalKnowledgeTreeBridge(repository, { deviceOnly: deviceOnlyMode }, db);
  const restoreModuleBridge = installMobileLocalModuleBridge(repository, db, userId);
  // ModuleBridge 为模板/依赖/习惯提供兼容空实现，同时为待办项目提供本地读取与远端写透镜像。
  // 纯设备模式再由持久化 Bridge 覆盖全部高级任务本地 CRUD；登录模式仅写透服务端，
  // 避免制造“本地写成功但无法同步到服务器”的数据分叉。
  const restoreAdvancedTaskBridge = deviceOnlyMode
    ? installMobileLocalAdvancedTaskBridge(db, userId)
    : () => undefined;
  const restoreAttachmentFolderBridge = installMobileLocalAttachmentFolderBridge(db,userId,deviceOnlyMode?undefined:{
    onCommitted: () => { void repository.sync.requestSync(); }, assertActive: () => {
      assertActive();
      if(getCurrentWorkspace()!=="personal") throw Object.assign(new Error("工作区暂不支持附件目录整理"),{code:"WORKSPACE_ATTACHMENT_FOLDER_UNSUPPORTED"});
    },
  });
  // 块索引 / 反链 / 关系图都是 notes.content 的派生数据。纯设备模式直接从本地权威
  // 内容计算，彻底阻断编辑器侧栏对 /blocks、/backlinks、Yjs release-room 的请求。
  const restoreNoteRelationsBridge = deviceOnlyMode
    ? installMobileLocalNoteRelationsBridge(db)
    : () => undefined;

  if (deviceOnlyMode) {
    target.getMe = async () => getMobileLocalUser();
    target.getVersion = async () => ({
      appVersion: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0",
      frontendBuildId: undefined,
      minClientVersion: undefined,
    });
    target.getLatestRelease = async () => ({ available: false, reason: "mobile_local_mode" });
    target.getContributors = async () => ({ available: false, reason: "mobile_local_mode" });
    target.getSiteSettings = async () => ({ web_ui_enabled: "false" });
    // 打开设置页不再为了字体列表触发服务器请求。设备本地模式只支持内置字体，
    // SiteSettingsProvider 会把自定义字体 id 自动降级为默认字体。
    target.getFonts = async () => [];
    target.getFontsPublic = async () => [];
  }

  target.getWorkspaces = async (): Promise<Workspace[]> => repository.listWorkspaces();

  const currentWorkspace = () => deviceOnlyMode ? "personal" : getCurrentWorkspace();
  target.getNotebooks = async (workspaceId = currentWorkspace()): Promise<Notebook[]> =>
    repository.listNotebooksForWorkspace(workspaceId);
  target.createNotebook = async (data: Partial<Notebook>): Promise<Notebook> => {
    const id = data.id || newLocalId();
    await repository.notebooks.create({ ...data, id });
    return (await repository.notebooks.get(id))!;
  };
  target.updateNotebook = async (id: string, data: Partial<Notebook>): Promise<Notebook> => {
    await repository.notebooks.update(id, data);
    return (await repository.notebooks.get(id))!;
  };
  target.deleteNotebook = async (id: string) => {
    await repository.notebooks.remove(id);
    return { success: true };
  };
  target.reorderNotebooks = async (items: Array<{ id: string; sortOrder: number }>) => {
    await repository.reorderNotebooks(items);
    return { success: true };
  };
  target.moveNotebook = async (id: string, data: { parentId?: string | null; sortOrder?: number }) => {
    await repository.notebooks.update(id, data);
    return (await repository.notebooks.get(id))!;
  };

  /** 列表和搜索共用：把列表参数换成本机查询。目录和密码目录对着同一次读取的树判断。 */
  const readNotes = async <T extends Pick<NoteListItem, "id" | "notebookId" | "workspaceId">>(
    params: Record<string, string>, workspaceId: string, read: (query: NoteQuery) => Promise<T[]>,
  ): Promise<T[]> => {
    const includeDescendants = params.includeDescendants !== "0";
    const query: NoteQuery = {
      ...(params.projection === "metadata" ? { metadataOnly: true } : {}),
      notebookId: params.notebookId,
      includeDescendants,
      tagId: params.tagId,
      ...(params.tagIds ? { tagIds: params.tagIds.split(",") } : {}),
      ...(params.noteIds ? { noteIds: JSON.parse(params.noteIds) as string[] } : {}),
      keyword: params.q || params.keyword,
      favoriteOnly: params.isFavorite === "1" || params.isFavorite === "true",
      trashedOnly: params.isTrashed === "1" || params.isTrashed === "true",
      includeTrashed: params.includeTrashed === "true" || params.isTrashed === "true",
      includeArchived: params.includeArchived === "true",
      limit: params.limit ? Number(params.limit) : undefined,
      offset: params.offset ? Number(params.offset) : undefined,
    };
    if (params.treeParentId !== undefined) {
      const parentId = params.treeParentId === "root" ? null : params.treeParentId;
      if (deviceOnlyMode) {
        // 仅此设备的目录节点由 notebook.id 投影，父子关系以本机 SQLite 为准。
        if (parentId === null) {
          query.notebookId = includeDescendants ? undefined : `${ROOT_DOCUMENT_NOTEBOOK_PREFIX}personal:${userId}`;
        } else {
          if (!parentId.startsWith("notebook:") || parentId === "notebook:") return [];
          query.notebookId = parentId.slice("notebook:".length);
        }
      } else {
        return passwordGuard.filterReadable(async (nodes) => {
          assertActive();
          const inFolder = await resolveTreeNoteIds(repository, workspaceId, nodes, parentId, includeDescendants);
          const wanted = query.noteIds && new Set(query.noteIds);
          return read({ ...query, notebookId: undefined, noteIds: wanted ? inFolder.filter((id) => wanted.has(id)) : inFolder });
        }, workspaceId);
      }
    }
    const notes = await read(query);
    return deviceOnlyMode ? notes : passwordGuard.filterReadable(notes, workspaceId);
  };
  target.getNotes = async (params: Record<string, string> = {}) => {
    const workspaceId = params.workspaceId || currentWorkspace();
    return readNotes(params, workspaceId, (query) => repository.listNotesForWorkspace(workspaceId, query));
  };
  target.getNotesPage = async ({ sortBy, sortOrder, pinnedFirst, atLeast = 0 }, cursor) => {
    const workspaceId = currentWorkspace();
    const size = Math.max(500, atLeast);
    let nextCursor: string | null = null;
    const items = await readNotes({}, workspaceId, async () => {
      // 多读一篇，只用来判断后面还有没有。
      const rows = await repository.listNotesPage(workspaceId, { sortBy, descending: sortOrder !== "asc", pinnedFirst, size: size + 1 }, cursor ? JSON.parse(cursor) : undefined);
      if (rows.length <= size) return rows;
      // 锁着的目录里的笔记随后会被去掉，所以位置按去掉之前的最后一篇算。
      const last = rows[size - 1];
      nextCursor = JSON.stringify({ id: last.id, isPinned: last.isPinned, time: sortBy === "createdAt" ? last.createdAt : last.updatedAt });
      return rows.slice(0, size);
    });
    return { items, nextCursor };
  };
  // Advanced tree operations still create on the server before native Pull.
  // Read missing content through live authorization, then persist personal
  // owned bodies so subsequent saves use the transactional Native Outbox.
  const readRemoteMissingNote = async (id: string): Promise<Note> => {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw new Error("这篇笔记尚未同步到本机，请联网后重试");
    }
    // Require an actual server authorization check before the original getNote
    // (which may have an IndexedDB offline fallback). Never bypass folder ACL.
    const slim = await originals.getNoteSlim(id);
    if (slim.id !== id) throw new Error("笔记身份校验失败");
    const remote = await originals.getNote(id);
    if (remote.id !== id) throw new Error("笔记身份校验失败");
    assertActive();
    // Shared/workspace documents still need the complete native ACL/structure
    // capability. Personal owned notes can be persisted without another create.
    if (remote.workspaceId || remote.userId !== userId) return remote;
    const notebook = (await repository.listNotebooksForWorkspace("personal"))
      .find((item) => item.id === remote.notebookId)
      || (await originals.getNotebooks("personal")).find((item) => item.id === remote.notebookId);
    assertActive();
    const hydrated = await repository.hydrateAuthorizedNote(remote, notebook);
    await passwordGuard.assertReadable(hydrated);
    assertActive();
    return hydrated;
  };

  target.getNote = async (id: string): Promise<Note> => {
    const note = await repository.notes.get(id);
    if (!note) {
      if (deviceOnlyMode) throw new Error("笔记不存在");
      return readRemoteMissingNote(id);
    }
    if (!deviceOnlyMode) await passwordGuard.assertReadable(note);
    return note;
  };
  target.getNoteSlim = async (id: string) => {
    const note = await repository.notes.get(id);
    if (!note) {
      if (deviceOnlyMode) throw new Error("笔记不存在");
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        throw new Error("这篇笔记尚未同步到本机，请联网后重试");
      }
      return originals.getNoteSlim(id);
    }
    if (!deviceOnlyMode) await passwordGuard.assertReadable(note);
    return note;
  };
  target.createNote = async (data: Partial<Note>): Promise<Note> => {
    const id = data.id || newLocalId();
    await repository.notes.create(stabilizeNoteMutationPayload({ ...data, id }));
    return (await repository.notes.get(id))!;
  };
  target.updateNote = async (id: string, data: Partial<Note>): Promise<Note> => {
    handOverLastWords(id, data);
    // If the tree created this note on the server but it has not reached the
    // local repository yet, save through the server too. Otherwise editing a
    // successfully opened remote note would still fail with "笔记不存在".
    if (!deviceOnlyMode && !(await repository.notes.get(id))) {
      return originals.updateNote(id, data);
    }
    await repository.notes.update(id, stabilizeNoteMutationPayload(data));
    return (await repository.notes.get(id))!;
  };
  target.deleteNote = async (id: string) => {
    if (!deviceOnlyMode && !(await repository.notes.get(id))) {
      return originals.deleteNote(id);
    }
    await repository.notes.remove(id);
    return { success: true };
  };
  target.createNoteConfirmed = target.createNote;
  target.updateNoteConfirmed = target.updateNote;
  target.duplicateNote = async (id: string) => {
    if (!deviceOnlyMode && !(await repository.notes.get(id))) {
      return originals.duplicateNote(id);
    }
    return repository.duplicateNote(id);
  };
  target.reorderNotes = async (items: Array<{ id: string; sortOrder: number }>) => {
    await repository.reorderNotes(items);
    return { success: true };
  };
  target.getTrashSummary = async () => repository.trashSummary();
  target.emptyTrash = async () => repository.emptyTrash();

  if (!deviceOnlyMode) {
    const scopeOf = (workspaceId: string) => workspaceId === "personal" ? "personal" : `workspace:${workspaceId}`;
    setLegacyFavoritesSource({
      list: async () => {
        const workspaceId = currentWorkspace(), scopeKey = scopeOf(workspaceId);
        // 只读空间不能改收藏，提示了也加不进去。
        if (scopeKey !== "personal" && !(await db.query("SELECT 1 FROM sync_workspace_scopes WHERE scopeKey=? AND canWrite=1 AND accessStatus='active' LIMIT 1", [scopeKey])).length) return [];
        const noteIds = await listLegacyFavoriteIds(db, userId, scopeKey);
        if (!noteIds.length) return [];
        const notes = await repository.listNotesForWorkspace(workspaceId, { noteIds, includeArchived: true, metadataOnly: true, limit: noteIds.length });
        // 锁着的目录不露出标题，解锁后再提示。
        return (await passwordGuard.filterReadable(notes, workspaceId)).map(({ id, title }) => ({ id, title }));
      },
      decide: (noteIds, add) => decideLegacyFavorites(db, repository, scopeOf(currentWorkspace()), noteIds, add),
    });
  }

  target.getTags = async (workspaceId = currentWorkspace()): Promise<Tag[]> => repository.listTagsForWorkspace(workspaceId);
  target.createTag = async (data: Partial<Tag>): Promise<Tag> => {
    const id = data.id || newLocalId();
    await repository.tags.create({ ...data, id });
    return (await repository.tags.list()).find((tag) => tag.id === id)!;
  };
  target.updateTag = async (id: string, data: Partial<Tag>): Promise<Tag> => {
    await repository.tags.update(id, data);
    return (await repository.tags.list()).find((tag) => tag.id === id)!;
  };
  target.deleteTag = async (id: string) => {
    await repository.tags.remove(id);
    return { success: true };
  };
  target.addTagToNote = async (noteId: string, tagId: string) => {
    await repository.tags.attach(noteId, tagId);
    return { success: true };
  };
  target.removeTagFromNote = async (noteId: string, tagId: string) => {
    await repository.tags.detach(noteId, tagId);
    return { success: true };
  };
  target.getNotesWithTag = async (tagId: string, params: Record<string, string> = {}) =>
    target.getNotes({ ...params, tagId });
  target.getNotesWithTags = async (tagIds: string[], params: Record<string, string> = {}) => {
    const workspaceId = params.workspaceId || currentWorkspace();
    const notes = await repository.listNotesWithTags(tagIds, workspaceId, params.limit ? Number(params.limit) : undefined);
    return deviceOnlyMode ? notes : passwordGuard.filterReadable(notes, workspaceId);
  };
  const searchNotes = (text: string, limit?: number, filter?: Record<string, string>, after?: { id: string; updatedAt: string }) =>
    readNotes(filter ?? {}, currentWorkspace(), (query) => repository.searchNotes(text, limit, filter && query, after));
  target.search = (query: string) => searchNotes(query);
  target.searchPage = async (text: string, { filter, cursor }: SearchPageOptions = {}): Promise<SearchPage> => {
    const size = 150;
    let nextCursor: string | null = null;
    const items = await readNotes(filter ?? {}, currentWorkspace(), async (query) => {
      const rows = await repository.searchNotes(text, size, filter && query, cursor ? JSON.parse(cursor) : undefined);
      // 锁着的目录里的笔记随后会被去掉，所以位置按去掉之前的最后一篇算。
      if (rows.length === size) nextCursor = JSON.stringify({ id: rows[size - 1].id, updatedAt: rows[size - 1].updatedAt });
      return rows;
    });
    return { items: items as SearchPage["items"], nextCursor, filtered: true };
  };
  target.searchNotes = async (query: string, limit = 10) => (await searchNotes(query, limit))
    .map(({ id, title, notebookId, updatedAt }) => ({ id, title, notebookId, updatedAt }));

  const saveAttachment = async (
    input: { noteId: string; filename: string; mimeType: string; size: number; uploadSource?: string },
    source: AttachmentSource,
  ) => {
    if (!deviceOnlyMode) await assertNativeAttachmentSize(input.size);
    const id = newLocalId();
    const { noteId, filename, mimeType, uploadSource } = input;
    const record = await repository.attachments.save({ id, noteId, filename, mimeType, uploadSource, ...source });
    // 登记「附件编号对应哪个本机文件」，界面靠它显示；正文只写稳定地址。
    await repository.attachments.resolveUrl(id);
    return {
      ...record,
      url: `/api/attachments/${id}`,
      category: record.mimeType.startsWith("image/") ? "image" as const : "file" as const,
      // 只存进了手机，由附件队列在后台上传。
      pendingUpload: !deviceOnlyMode,
    };
  };
  target.attachments.upload = async (noteId: string, file: File, options?: { signal?: AbortSignal }) => {
    // Word 导入、团队空间新建等流程先在服务器建笔记，手机还没拉到它；附件跟着笔记直接交给服务器。
    if (!deviceOnlyMode && !(await repository.notes.get(noteId))) return originals.attachmentUpload(noteId, file, options);
    return saveAttachment({ noteId, filename: file.name, mimeType: await resolvePhotoUploadMime(file), size: file.size }, { blob: file });
  };
  setStoredFileSaver(async ({ path, filename, mimeType, size, sha256 }, noteId) => {
    if (noteId && !(await repository.notes.get(noteId))) return null;
    return saveAttachment(noteId ? { noteId, filename, mimeType, size }
      : { noteId: await ensureFileLibraryNote(repository), filename, mimeType, size, uploadSource: "file_manager" }, { file: { path, size, sha256 } });
  });
  const prepareAttachment = (id: string) => { void repository.prepareAttachmentUrl(id).catch(() => undefined); };
  setNativeAttachmentResolver(prepareAttachment);
  target.attachments.urlFor = (id: string) => {
    const cached = repository.getCachedAttachmentUrl(id);
    if (cached) return cached;
    prepareAttachment(id);
    return isMobileLocalMode() ? "about:blank" : originals.attachmentUrlFor(id);
  };
  target.attachments.remove = async (id: string) => {
    await repository.attachments.remove(id);
    return { success: true };
  };

  return () => {
    active = false;
    setLegacyFavoritesSource(null);
    setNativeAttachmentResolver(null);
    setStoredFileSaver(null);
    setReadableNotes(null);
    passwordGuard.dispose();
    // 子 Bridge 按安装的逆序恢复，避免 wrapper 恢复到另一个 wrapper 上。
    restoreNoteRelationsBridge();
    restoreAttachmentFolderBridge();
    restoreAdvancedTaskBridge();
    restoreModuleBridge();
    restoreKnowledgeTreeBridge();
    Object.assign(target, {
      getMe: originals.getMe,
      getVersion: originals.getVersion,
      getLatestRelease: originals.getLatestRelease,
      getContributors: originals.getContributors,
      getSiteSettings: originals.getSiteSettings,
      getFonts: originals.getFonts,
      getFontsPublic: originals.getFontsPublic,
      getWorkspaces: originals.getWorkspaces,
      getNotebooks: originals.getNotebooks,
      createNotebook: originals.createNotebook,
      updateNotebook: originals.updateNotebook,
      deleteNotebook: originals.deleteNotebook,
      reorderNotebooks: originals.reorderNotebooks,
      moveNotebook: originals.moveNotebook,
      getNotes: originals.getNotes,
      getNotesPage: originals.getNotesPage,
      getNote: originals.getNote,
      getNoteSlim: originals.getNoteSlim,
      createNote: originals.createNote,
      createNoteConfirmed: originals.createNoteConfirmed,
      updateNote: originals.updateNote,
      updateNoteConfirmed: originals.updateNoteConfirmed,
      deleteNote: originals.deleteNote,
      duplicateNote: originals.duplicateNote,
      reorderNotes: originals.reorderNotes,
      getTrashSummary: originals.getTrashSummary,
      emptyTrash: originals.emptyTrash,
      getTags: originals.getTags,
      createTag: originals.createTag,
      updateTag: originals.updateTag,
      deleteTag: originals.deleteTag,
      addTagToNote: originals.addTagToNote,
      removeTagFromNote: originals.removeTagFromNote,
      getNotesWithTag: originals.getNotesWithTag,
      getNotesWithTags: originals.getNotesWithTags,
      search: originals.search,
      searchPage: originals.searchPage,
      searchNotes: originals.searchNotes,
    });
    target.attachments.upload = originals.attachmentUpload;
    target.attachments.urlFor = originals.attachmentUrlFor;
    target.attachments.remove = originals.attachmentRemove;
    installed = false;
  };
}
