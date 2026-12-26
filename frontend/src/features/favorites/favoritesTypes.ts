import type { DiagramKind, NoteColorMark } from "@/types";

export type FavoriteResourceKind = "note" | "markdown" | "sheet" | "mindmap";
export type FavoriteFilter = "all" | FavoriteResourceKind;
export type FavoriteSort = "updated_desc" | "updated_asc" | "created_desc" | "title_asc";
export type FavoriteViewLayout = "grid" | "list";

export interface FavoriteItem {
  /** 跨资源全局唯一键（避免 notes.id 与 mindmaps.id 碰撞） */
  key: string;
  id: string;
  source: "note" | "mindmap";
  kind: FavoriteResourceKind;
  diagramKind?: DiagramKind | null;
  noteType?: string | null;
  contentFormat?: string;
  title: string;
  preview: string;
  path: string;
  notebookId?: string;
  colorMark?: NoteColorMark | null;
  isPinned: boolean;
  isLocked: boolean;
  isTemplate: boolean;
  creatorName?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FavoriteMutationFailure {
  key: string;
  title: string;
  error: string;
}

export interface FavoriteUnfavoriteResult {
  succeededKeys: string[];
  failures: FavoriteMutationFailure[];
}
