import type { NoteListItem } from "@/types";
import { api } from "@/lib/api";

export type MobileSearchResource = "all" | "note" | "diagram";

export interface MobileSearchFilters {
  /** 只在打开搜索之前所在的目录里找。 */
  currentFolder: boolean;
  favorite: boolean;
  tagIds: string[];
  resource: MobileSearchResource;
}

export type ViewBeforeSearch = "all" | "notebook" | "favorites" | "tag";

export const EMPTY_SEARCH_FILTERS: MobileSearchFilters = { currentFolder: false, favorite: false, tagIds: [], resource: "all" };

export const countSearchFilters = (filters: MobileSearchFilters): number =>
  Number(filters.currentFolder) + Number(filters.favorite) + filters.tagIds.length + Number(filters.resource !== "all");

interface MobileSearchSession {
  /** 账号加空间；换了就不沿用。 */
  scope: string;
  previousView: ViewBeforeSearch;
  filters: MobileSearchFilters;
}

// 手机上打开笔记会卸载整个列表，返回后靠它恢复筛选条件和搜索之前的视图。
let session: MobileSearchSession | null = null;

export const rememberMobileSearch = (next: MobileSearchSession | null): void => { session = next; };
export const recallMobileSearch = (scope: string): MobileSearchSession | null => session?.scope === scope ? session : null;

/**
 * 按筛选条件收窄搜索结果。
 *
 * 每个条件都用列表自己的查询取得范围再求交集：目录、收藏和标签的口径，以及密码目录、
 * 团队权限的限制都与普通列表相同。任何一项读取失败就整体报错，不展示没筛过的结果。
 */
export async function narrowSearchResults(
  notes: NoteListItem[],
  filters: MobileSearchFilters,
  folder: { treeParentId: string | null | undefined; notebookId: string | null },
): Promise<NoteListItem[]> {
  if (filters.resource === "diagram") return [];
  const projection = { projection: "preview" };
  const ranges: Array<Promise<NoteListItem[]>> = [];
  if (filters.currentFolder && folder.treeParentId !== undefined) {
    ranges.push(api.getNotes({ treeParentId: folder.treeParentId || "root", ...projection }));
  } else if (filters.currentFolder && folder.notebookId) {
    ranges.push(api.getNotes({ notebookId: folder.notebookId, ...projection }));
  }
  if (filters.favorite) ranges.push(api.getNotes({ isFavorite: "1", ...projection }));
  if (filters.tagIds.length === 1) ranges.push(api.getNotesWithTag(filters.tagIds[0], projection));
  else if (filters.tagIds.length > 1) ranges.push(api.getNotesWithTags(filters.tagIds, projection));
  if (!ranges.length) return notes;
  const allowed = (await Promise.all(ranges)).map((range) => new Set(range.map((note) => note.id)));
  return notes.filter((note) => allowed.every((ids) => ids.has(note.id)));
}
