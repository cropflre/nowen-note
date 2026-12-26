import { withEncryptedBlocksSupport } from "../encryptedNotes/blockDocument";
import type { EncryptionConversionPreflight } from "../encryptedNotes/conversionPreflight";
import type { HtmlAttachmentConvertRequest, HtmlAttachmentConvertResponse } from "../htmlAttachmentNotesApi";
import { getOfflineQueueStorageKey } from "../offlineScope";
import { stabilizeNoteMutationPayload, reportTransientNoteImageSource } from "@/lib/noteContentPersistence";
import { readConfirmed, readNotesPage, readNotesList as _readNotesList, readNote as _readNote } from "@/lib/offlineRead";
import { formatNoteListTags, parseNoteListTags, type NoteListTags } from "@/lib/noteListBuckets";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import type { Note, NoteListItem, Tag } from "@/types";
import { withAttachmentAccess } from "./attachmentAccess";
import { request } from "./client";
import { getCurrentWorkspace } from "./connection";

export interface YjsSubdocumentManifest {
  rootGuid: string;
  generation: number;
  structureVersion: number;
  sections: Array<{
    id: string;
    guid: string;
    startBlock: number;
    endBlock: number;
  }>;
}

export interface YjsSubdocumentUpdateResult {
  success: boolean;
  content: string;
  contentText: string;
  sectionGuid: string;
  version: number;
  generation: number;
  structureVersion: number;
}

function protectNoteMutationPayload<T extends Partial<Note>>(
  data: T,
  context: Record<string, unknown>,
): T {
  try {
    return withEncryptedBlocksSupport(stabilizeNoteMutationPayload(data));
  } catch (error) {
    reportTransientNoteImageSource(error, context);
    throw error;
  }
}

export const notesApi = {
  // Notes
  // 旧服务端忽略 listPageSize 并返回完整数组，不能发送会被旧版截断的 limit。
  // atLeast 是刷新时界面已经读到的篇数，只有手机的本机数据用它一次读够；服务器仍按页给。
  getNotesPage: async ({ sortBy, sortOrder, pinnedFirst }: { sortBy: string; sortOrder: string; pinnedFirst: boolean; atLeast?: number }, cursor?: string) => {
    const workspace = getCurrentWorkspace();
    const size = 150;
    const query = new URLSearchParams({
      sortBy, sortOrder, pinnedFirst: pinnedFirst ? "1" : "0",
      listPageSize: String(size),
    });
    if (workspace !== "personal") query.set("workspaceId", workspace);
    if (cursor) query.set("pageAfter", cursor);
    return readNotesPage(async () => {
      const page = await request<NoteListItem[] | {
        items: NoteListItem[]; nextCursor: string | null;
      }>(`/notes?${query}`);
      return Array.isArray(page) ? { items: page, nextCursor: null } : page;
    }, { sortBy, sortOrder, pinnedFirst, workspace, size }, cursor);
  },
  /**
   * 同步补拉用的完整列表：带上已有的分组标记，服务端只回有变化的组。
   * 旧服务端不认识 listTags，会返回完整数组，此时 tags 为 null。
   */
  pullNotes: async (workspace: string, known: NoteListTags): Promise<{ items: NoteListItem[]; tags: NoteListTags | null }> => {
    const query = new URLSearchParams({ listTags: formatNoteListTags(known) });
    if (workspace !== "personal") query.set("workspaceId", workspace);
    const result = await readConfirmed(() => request<NoteListItem[] | { items: NoteListItem[]; tags: string }>(`/notes?${query}`));
    return Array.isArray(result)
      ? { items: result, tags: null }
      : { items: result.items, tags: parseNoteListTags(result.tags) };
  },
  getNotes: (params?: Record<string, string>) => {
    // 个人空间不传 workspaceId，兼容未支持 "personal" 标识的旧服务端。
    const finalParams: Record<string, string> = { ...(params || {}) };
    const currentWorkspace = getCurrentWorkspace();
    if (!("workspaceId" in finalParams) && currentWorkspace !== "personal") {
      finalParams.workspaceId = currentWorkspace;
    }
    const query = new URLSearchParams(finalParams).toString();
    const qs = query ? `?${query}` : "";
    // Phase C: 网络失败 -> 本地缓存 + 在客户端复刻主要 filter
    //   只覆盖三个高频场景：notebookId / isFavorite / isTrashed；
    //   其他复杂 query（全文搜索 / sort / page 等）离线不支持，让上层报错。
    const offlineWorkspace = finalParams.workspaceId ?? currentWorkspace;
    const offlineFilter = (n: any): boolean => {
      const wsMatch = offlineWorkspace === "personal"
        ? !n.workspaceId
        : n.workspaceId === offlineWorkspace;
      if (!wsMatch) return false;
      if (finalParams.treeParentId) {
        const requestedParentId = finalParams.treeParentId === "root" ? null : finalParams.treeParentId;
        const recursiveRoot = requestedParentId === null && finalParams.includeDescendants !== "0";
        // 断网时新建或移动过的笔记还没有服务器给的位置，就在所属笔记本下面。
        const cachedParentId = n.treeParentId !== undefined
          ? n.treeParentId
          : isRootDocumentNotebookId(n.notebookId)
            ? null
            : `notebook:${n.notebookId}`;
        if (!recursiveRoot && cachedParentId !== requestedParentId) return false;
      } else if (finalParams.notebookId && n.notebookId !== finalParams.notebookId) {
        return false;
      }
      if (finalParams.isFavorite === "1" && !n.isFavorite) return false;
      if (finalParams.isTrashed === "1" && !n.isTrashed) return false;
      // 默认返回未在垃圾桶的（服务端默认过滤）
      if (finalParams.isTrashed !== "1" && n.isTrashed) return false;
      return true;
    };
    return _readNotesList(
      () => request<NoteListItem[]>(`/notes${qs}`),
      offlineFilter,
      finalParams.treeParentId ? undefined : finalParams.notebookId,
    );
  },
  getEncryptionConversionPreflight: (id: string) => request<EncryptionConversionPreflight>(
    `/notes/${encodeURIComponent(id)}/encryption-preflight`, { cache: "no-store" },
  ),
  getNote: (id: string) => _readNote(id, async () => {
    const cacheScope = getOfflineQueueStorageKey();
    const note = await request<Note>(`/notes/${id}`);
    // Phase C: \u6210\u529f\u62c9\u5230\u7b14\u8bb0\u6b63\u6587 \u2192 \u5199\u5165\u672c\u5730\u7f13\u5b58\uff0c\u4f9b\u540e\u7eed\u79bb\u7ebf\u6253\u5f00
    void import("@/lib/syncEngine").then((m) => m.cacheNoteContent(note, cacheScope)).catch(() => { });
    return note;
  }),
  /**
   * 轻量版笔记 GET：不返回 content / contentText，仅元数据（含 version）。
   *
   * 使用场景：
   *   - 乐观锁 409 冲突重试时只需要 latest version
   *   - optimisticLockApi.makeFetchLatestNoteVersion
   * 背景：
   *   notes.content 可能包含大量 base64 内联图片，完整 GET 一次可能传 10+ MB，
   *   还会阻塞后端事件循环。slim 避开所有重字段。
   *
   * 注意：返回对象里 content / contentText 为 undefined，不要直接赋给 activeNote
   * 否则编辑器会拿到空内容。只在"只用 version / 元数据"的路径使用。
   */
  getNoteSlim: (id: string) =>
    request<Partial<Note> & { id: string; version: number; title: string; updatedAt: string }>(
      `/notes/${id}?slim=1`,
    ),
  // BLOCK-LINKS-UI-01: 获取笔记的标题块列表（兼容旧菜单）
  getNoteHeadings: (id: string) =>
    request<{ headings: Array<{ blockId: string; level: number; text: string; order: number }> }>(
      `/notes/${id}/headings`,
    ),
  getNoteBlocks: (id: string, limit = 500) =>
    request<{ noteId: string; blocks: Array<{
      noteId: string;
      blockId: string;
      blockType: "heading" | "paragraph" | "listItem" | "taskItem" | "blockquote" | "codeBlock";
      parentBlockId: string | null;
      blockOrder: number;
      plainText: string;
      path: string;
      startOffset: number | null;
      endOffset: number | null;
    }> }>(`/blocks/note/${id}?limit=${limit}`),
  getBlock: (noteId: string, blockId: string) =>
    request<any>(`/blocks/${noteId}/${encodeURIComponent(blockId)}`),
  resolveNoteLink: (link: string) => withAttachmentAccess(
    request<any>(`/blocks/resolve?link=${encodeURIComponent(link)}`),
  ),
  /** HTML 附件转为独立笔记，并按需把源笔记里的附件链接换成摘要卡片或笔记链接。 */
  convertHtmlAttachmentsToNotes: (body: HtmlAttachmentConvertRequest) =>
    request<HtmlAttachmentConvertResponse>("/html-attachment-notes/convert", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  getBlockBacklinks: (noteId: string, blockId: string) =>
    request<{ backlinks: any[] }>(`/blocks/${noteId}/${encodeURIComponent(blockId)}/backlinks`),
  getKnowledgeGraph: (noteId?: string) =>
    request<{ nodes: Array<{ id: string; title: string; notebookId: string }>; edges: any[] }>(
      `/blocks/graph${noteId ? `?noteId=${encodeURIComponent(noteId)}` : ""}`,
    ),
  createNote: (data: Partial<Note>) => {
    // Phase D: 客户端提前生成 UUID v4，后端接受。
    //   - 优点：离线创建不需要临时 ID + 后期映射；
    //   - 调用方依然可以显式传 id 覆盖（如导入场景）。
    const payload: Partial<Note> & { id?: string } = protectNoteMutationPayload(
      { ...data },
      { operation: "createNote" },
    );
    if (!payload.id) {
      payload.id = (typeof crypto !== "undefined" && (crypto as any).randomUUID)
        ? (crypto as any).randomUUID()
        : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}-4${Math.random().toString(16).slice(2, 5)}-${Math.random().toString(16).slice(2, 6)}-${Math.random().toString(16).slice(2, 14)}`;
    }
    return request<Note>("/notes", { method: "POST", body: JSON.stringify(payload) });
  },
  duplicateNote: (id: string, options?: { placement: "sibling" | "child" }) =>
    request<Note & {
      tags: Tag[];
      treeNodeId: string;
      treeParentId: string | null;
    }>(`/notes/${id}/duplicate`, {
      method: "POST",
      ...(options ? { body: JSON.stringify(options) } : {}),
    }),
  updateNote: (id: string, data: Partial<Note>) => {
    const cacheScope = getOfflineQueueStorageKey();
    const payload = protectNoteMutationPayload(data, { operation: "updateNote", noteId: id });
    const p = request<Note>(`/notes/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    // Phase D: 成功后同步本地缓存，保证离线重启后也能看到最新内容
    p.then((note) => {
      void import("@/lib/syncEngine").then((m) => m.cacheNoteContent(note, cacheScope)).catch(() => { });
    }).catch(() => { /* 失败不写入本地 */ });
    return p;
  },
  // Permanent deletion requires an explicit prior move to trash.
  deleteNote: (id: string) => request(`/notes/${id}/permanent`, { method: "DELETE" }),

  // BACKLINKS-02: 获取笔记的反向链接（哪些笔记引用了当前笔记）
  getBacklinks: (noteId: string, limit = 50) =>
    request<{
      backlinks: Array<{
        sourceNoteId: string;
        sourceBlockId: string | null;
        sourceNotebookId: string;
        title: string;
        updatedAt: string;
        linkText: string | null;
        linkType: "note" | "block";
        targetBlockId: string | null;
        excerpt: string | null;
      }>
    }>(
      `/notes/${noteId}/backlinks?limit=${limit}`
    ),
  getTrashSummary: () => {
    const currentWorkspace = getCurrentWorkspace();
    const qs = currentWorkspace !== "personal"
      ? `?workspaceId=${encodeURIComponent(currentWorkspace)}`
      : "";
    return request<{ count: number; skipped: number }>(`/notes/trash/summary${qs}`);
  },
  emptyTrash: () => {
    const currentWorkspace = getCurrentWorkspace();
    const qs = currentWorkspace !== "personal"
      ? `?workspaceId=${encodeURIComponent(currentWorkspace)}`
      : "";
    return request<{
      success: boolean;
      count: number;
      skipped: number;
      noteIds: string[];
      removedFiles?: number;
      /** 后端是否做了 WAL checkpoint（把 -wal 并回主文件并截断） */
      walTruncated?: boolean;
      /** 本次是否触发了 VACUUM（释放体量 >= 阈值时才做） */
      vacuumed?: boolean;
      /** 估算释放的字节数（笔记文本 + 附件 size 登记值） */
      freedBytesEstimate?: number;
    }>(`/notes/trash/empty${qs}`, { method: "DELETE" });
  },
  reorderNotes: (items: { id: string; sortOrder: number }[]) =>
    request<{ success: boolean }>("/notes/reorder/batch", { method: "PUT", body: JSON.stringify({ items }) }),
  /**
   * 搜索笔记（用于笔记引用）
   * 只返回当前用户有权限访问的笔记；传 workspaceId 时只在那个团队空间里找
   */
  searchNotes: async (query: string, limit: number = 10, workspaceId?: string | null): Promise<Array<{ id: string; title: string; notebookId: string; updatedAt: string }>> => {
    if (!query.trim()) return [];
    const params = new URLSearchParams();
    params.set("q", query.trim());
    if (workspaceId) params.set("workspaceId", workspaceId);
    const data = await request<any>(`/search?${params.toString()}`);
    // 后端返回数组或 { items: [...] }，兼容处理
    const items = Array.isArray(data) ? data : (data?.items || []);
    return items
      .filter((item: { resourceType?: string }) => item?.resourceType !== "mindmap" && item?.resourceType !== "sheet" && item?.resourceType !== "excel")
      .slice(0, limit)
      .map((item: { id: string; title: string; notebookId: string; updatedAt: string }) => ({
      id: item.id,
      title: item.title,
      notebookId: item.notebookId,
        updatedAt: item.updatedAt,
      }));
  },
  /**
   * 释放笔记的 Y.js 房间：销毁服务端内存 Doc，并清空 note_yupdates / note_ysnapshots。
   * MD→RTE 切换时调用，避免下次切回 MD 时恢复出"上次 MD 会话的旧 yDoc"。
   */
  releaseYjsRoom: (id: string) =>
    request<{ success: boolean }>(`/notes/${id}/yjs/release-room`, { method: "POST" }),
  getYjsSubdocumentManifest: (id: string) =>
    request<YjsSubdocumentManifest>(`/notes/${encodeURIComponent(id)}/yjs/subdocuments`),
  getYjsSubdocumentState: (id: string, sectionId: string) =>
    request<{ guid: string; stateBase64: string }>(
      `/notes/${encodeURIComponent(id)}/yjs/subdocuments/${encodeURIComponent(sectionId)}`,
    ),
  applyYjsSubdocumentUpdate: (id: string, sectionId: string, updateBase64: string, generation: number) =>
    request<YjsSubdocumentUpdateResult>(
      `/notes/${encodeURIComponent(id)}/yjs/subdocuments/${encodeURIComponent(sectionId)}`,
      { method: "POST", body: JSON.stringify({ updateBase64, generation }) },
    ),
};
