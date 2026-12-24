import type { AppState, useAppActions } from "@/store/AppContext";
import type { Dispatch, SetStateAction } from "react";

/** 笔记列表和它的子 hook 读到的全局字段；保存状态、面板宽度等变化不会重画列表。 */
export type ListState = Pick<AppState,
  | "activeNote" | "folderTreeRefreshToken" | "isLoading" | "noteListCollapsed" | "noteLoadingState"
  | "notebooks" | "notes" | "notesRefreshToken" | "searchQuery" | "selectedKnowledgeTreeParentId"
  | "selectedNotebookId" | "selectedTagIds" | "tags" | "viewMode">;
export type ListActions = ReturnType<typeof useAppActions>;
export type Setter<T> = Dispatch<SetStateAction<T>>;
export type ShareTarget = { id: string; title: string; resourceType?: "note" | "mindmap" };
