import { describe, expect, it } from "vitest";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import type { MindMapListItem, Notebook, NoteListItem } from "@/types";
import {
  buildFavoriteItems,
  classifyNoteFavoriteKind,
  countFavoritesByKind,
  filterAndSortFavorites,
} from "../favoritesModel";

function makeNote(overrides: Partial<NoteListItem> = {}): NoteListItem {
  return {
    id: "n-1",
    userId: "u-1",
    notebookId: "nb-1",
    workspaceId: null,
    title: "默认笔记",
    contentText: "一些正文内容",
    contentFormat: "tiptap-json",
    noteType: "normal",
    isPinned: 0,
    isFavorite: 1,
    isLocked: 0,
    isArchived: 0,
    isTrashed: 0,
    version: 1,
    createdAt: "2026-10-01T10:00:00Z",
    updatedAt: "2026-10-02T10:00:00Z",
    ...overrides,
  };
}

function makeMap(overrides: Partial<MindMapListItem> = {}): MindMapListItem {
  return {
    id: "m-1",
    userId: "u-1",
    workspaceId: null,
    title: "产品架构图",
    starred: 1,
    kind: "mindmap",
    createdAt: "2026-10-01T08:00:00Z",
    updatedAt: "2026-10-03T08:00:00Z",
    ...overrides,
  };
}

function makeTreeNode(overrides: Partial<KnowledgeTreeNode>): KnowledgeTreeNode {
  return {
    id: "node-1",
    parentId: null,
    title: "目录",
    nodeType: "folder",
    resourceType: "notebook",
    resourceId: "nb-1",
    sortOrder: 0,
    isPasswordProtected: 0,
    access: {
      role: "owner",
      capabilities: {
        canView: true,
        canEdit: true,
        canCreate: true,
        canDelete: true,
        canManagePermissions: true,
        canShare: true,
      },
    },
    ...overrides,
  } as KnowledgeTreeNode;
}

describe("favoritesModel", () => {
  it("classifies notes, markdown, sheets and excel accurately", () => {
    expect(classifyNoteFavoriteKind({ noteType: "normal", contentFormat: "tiptap-json" })).toBe("note");
    expect(classifyNoteFavoriteKind({ noteType: "normal", contentFormat: "markdown" })).toBe("markdown");
    expect(classifyNoteFavoriteKind({ noteType: "sheet", contentFormat: "tiptap-json" })).toBe("sheet");
    expect(classifyNoteFavoriteKind({ noteType: "excel", contentFormat: "tiptap-json" })).toBe("sheet");
  });

  it("hides locked-folder descendants and masks encrypted note previews", () => {
    const lockedFolder = makeTreeNode({
      id: "folder-secret",
      title: "机密目录",
      isPasswordProtected: 1,
    });
    const secretNoteNode = makeTreeNode({
      id: "node-secret-note",
      parentId: "folder-secret",
      title: "机密笔记",
      nodeType: "note",
      resourceType: "note",
      resourceId: "n-secret",
    });
    const secretMapNode = makeTreeNode({
      id: "node-secret-map",
      parentId: "folder-secret",
      title: "机密导图",
      nodeType: "mindmap",
      resourceType: "mindmap",
      resourceId: "m-secret",
    });
    const openFolder = makeTreeNode({
      id: "folder-open",
      title: "前端笔记",
      resourceId: "nb-open",
    });
    const openNoteNode = makeTreeNode({
      id: "node-open-note",
      parentId: "folder-open",
      title: "加密笔记",
      nodeType: "note",
      resourceType: "note",
      resourceId: "n-locked",
    });

    const items = buildFavoriteItems({
      notes: [
        makeNote({ id: "n-secret", title: "机密笔记" }),
        makeNote({ id: "n-locked", title: "加密笔记", contentText: "不应该展示的明文", isLocked: 1 }),
        makeNote({ id: "n-trashed", title: "已删笔记", isTrashed: 1 }),
      ],
      mindMaps: [
        makeMap({ id: "m-secret", title: "机密导图", starred: 1 }),
        makeMap({ id: "m-unstarred", title: "未收藏导图", starred: 0 }),
        makeMap({ id: "m-public", title: "公开导图", starred: 1 }),
      ],
      treeNodes: [lockedFolder, secretNoteNode, secretMapNode, openFolder, openNoteNode],
      notebooks: [{ id: "nb-open", name: "前端笔记" } as Notebook],
      unlockedFolderIds: new Set<string>(),
    });

    expect(items.map((item) => item.key)).toEqual(["note:n-locked", "mindmap:m-public"]);
    expect(items[0].preview).toBe("");
    expect(items[0].path).toBe("前端笔记");
    expect(items[0].isLocked).toBe(true);
  });

  it("filters by kind, matches multi-term queries across title/preview/path and sorts deterministically", () => {
    const items = buildFavoriteItems({
      notes: [
        makeNote({
          id: "n-1",
          title: "Tiptap 编辑器集成指南",
          contentText: "快速开始集成富文本编辑器",
          notebookId: "nb-fe",
          updatedAt: "2026-10-05T10:00:00Z",
          createdAt: "2026-10-01T10:00:00Z",
        }),
        makeNote({
          id: "n-2",
          title: "SQLite 索引调优",
          contentText: "WAL 与查询计划",
          contentFormat: "markdown",
          notebookId: "nb-be",
          updatedAt: "2026-10-02T10:00:00Z",
          createdAt: "2026-10-04T10:00:00Z",
        }),
      ],
      mindMaps: [
        makeMap({
          id: "m-1",
          title: "前端知识图谱",
          starred: 1,
          kind: "flowchart",
          updatedAt: "2026-10-06T10:00:00Z",
          createdAt: "2026-10-02T10:00:00Z",
        }),
      ],
      treeNodes: [],
      notebooks: [
        { id: "nb-fe", name: "前端笔记", parentId: null } as Notebook,
        { id: "nb-be", name: "后端架构", parentId: null } as Notebook,
      ],
    });

    expect(countFavoritesByKind(items)).toEqual({
      all: 3,
      note: 1,
      markdown: 1,
      sheet: 0,
      mindmap: 1,
    });

    expect(
      filterAndSortFavorites(items, { filter: "all", query: "前端", sort: "updated_desc" }).map((item) => item.key),
    ).toEqual(["mindmap:m-1", "note:n-1"]);

    expect(
      filterAndSortFavorites(items, { filter: "markdown", query: "WAL 后端", sort: "updated_desc" }).map((item) => item.key),
    ).toEqual(["note:n-2"]);

    expect(
      filterAndSortFavorites(items, { filter: "all", query: "", sort: "created_desc" }).map((item) => item.key),
    ).toEqual(["note:n-2", "mindmap:m-1", "note:n-1"]);

    expect(
      filterAndSortFavorites(items, { filter: "all", query: "", sort: "updated_asc" }).map((item) => item.key),
    ).toEqual(["note:n-2", "note:n-1", "mindmap:m-1"]);
  });
});
