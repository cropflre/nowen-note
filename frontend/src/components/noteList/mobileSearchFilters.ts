import type { NoteListItem } from "@/types";
import { api } from "@/lib/api";
import { getLocalRepository } from "@/lib/localRepository";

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

interface SearchFolder { treeParentId: string | null | undefined; notebookId: string | null }

/** 目录、收藏和标签条件换成列表接口的参数；一个条件都没有时返回 undefined。 */
export function searchFilterParams(filters: MobileSearchFilters, folder: SearchFolder): Record<string, string> | undefined {
  const params: Record<string, string> = {
    ...(filters.currentFolder && folder.treeParentId !== undefined ? { treeParentId: folder.treeParentId || "root" }
      : filters.currentFolder && folder.notebookId ? { notebookId: folder.notebookId } : {}),
    ...(filters.favorite ? { isFavorite: "1" } : {}),
    ...(filters.tagIds.length ? { tagIds: [...filters.tagIds].sort().join(",") } : {}),
  };
  return Object.keys(params).length ? params : undefined;
}

/**
 * 每个条件单独读一次列表：服务器的列表一次只认一个条件，但没有条数上限。
 * 目录、收藏和标签的口径，以及密码目录、团队权限的限制都与普通列表相同。
 */
function readRanges(filters: MobileSearchFilters, folder: SearchFolder, params: Record<string, string>): Promise<NoteListItem[][]> {
  const { tagIds, ...rest } = searchFilterParams(filters, folder) ?? {};
  const ranges = Object.entries(rest).map(([name, value]) => api.getNotes({ [name]: value, ...params }));
  if (filters.tagIds.length === 1) ranges.push(api.getNotesWithTag(filters.tagIds[0], params));
  else if (tagIds) ranges.push(api.getNotesWithTags(filters.tagIds, params));
  return Promise.all(ranges);
}

const inAll = (notes: NoteListItem[], ranges: NoteListItem[][]): NoteListItem[] => {
  const allowed = ranges.map((range) => new Set(range.map((note) => note.id)));
  return notes.filter((note) => allowed.every((ids) => ids.has(note.id)));
};

/** 没有关键字、只选了条件时列出符合的笔记。任何一项读取失败就整体报错，不展示没筛过的结果。 */
export async function listFilteredNotes(
  filters: MobileSearchFilters, folder: SearchFolder, sort: Record<string, string>,
): Promise<NoteListItem[]> {
  const params = { ...sort, projection: "preview" };
  // 手机本机库的列表有条数上限，但能一次认全部条件。
  if (getLocalRepository()) return api.getNotes({ ...params, ...searchFilterParams(filters, folder) });
  const [first, ...rest] = await readRanges(filters, folder, params);
  return inAll(first, rest);
}

/** 核对找到的笔记是否符合条件：旧服务器的搜索不认条件，按目录名找到的笔记也没有筛过。 */
export async function narrowSearchResults(
  notes: NoteListItem[],
  filters: MobileSearchFilters,
  folder: SearchFolder,
): Promise<NoteListItem[]> {
  if (filters.resource === "diagram") return [];
  const params = searchFilterParams(filters, folder);
  if (!params || !notes.length) return notes;
  if (getLocalRepository()) {
    // 取整个范围会受条数上限影响而漏掉较旧的笔记，所以只核对已经找到的这些。
    return inAll(notes, [await api.getNotes({
      ...params, noteIds: JSON.stringify(notes.map((note) => note.id)), projection: "metadata", limit: String(notes.length),
    })]);
  }
  return inAll(notes, await readRanges(filters, folder, { projection: "preview" }));
}
