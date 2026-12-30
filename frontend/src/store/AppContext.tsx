import { isConversionMetadataSafe, isConversionNoteSafe, subscribeConversionInvalidation } from "@/lib/encryptedNotes/conversionBarrier";
import React, { createContext, use, useCallback, useContext, useEffect, useReducer, useMemo, useRef } from "react";
import { Notebook, NoteListItem, Note, Tag, ViewMode } from "@/types";
import { api, getCurrentWorkspace } from "@/lib/api";
import { NOTEBOOKS_INVALIDATED_EVENT } from "@/lib/notebookInvalidation";
import { PhaseAPerfProfiler } from "@/components/PhaseAPerfProfiler";
import { recordPhaseAPerfEvent } from "@/lib/phaseAPerfDiagnostics";
import { primaryNoteLoadCoordinator, type NoteLoadBeginPayload, type NoteLoadSummary } from "@/lib/noteLoadCoordinator";
import {
  KNOWLEDGE_TREE_PASSWORD_LOCKED_EVENT,
  KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT,
} from "@/lib/knowledgeTreePassword";
import { NoteActivationGuard } from "@/lib/noteActivationGuard";
import { rememberPageBody } from "@/lib/noteBody";
import {
  mergeAuthoritativeNotebooks,
  replaceOptimisticNotebook,
} from "@/lib/notebookCreateState";
import { prepareEditorSplitClose } from "@/lib/editorSplitMirror";
import {
  clearAllPersistedOpenNoteTabs,
  clearPersistedOpenNoteTabs,
  getOpenNoteTabsStorageScope,
  loadPersistedOpenNoteTabs,
  savePersistedOpenNoteTabs,
} from "@/lib/noteTabsPersistence";

export type SyncStatus = "idle" | "saving" | "saved" | "error" | "offline" | "queued";
export type MobileView = "list" | "editor";

export interface NoteLoadingState {
  requestId: number;
  pendingNoteId: string | null;
  pendingSummary: NoteLoadSummary | null;
  startedAt: number | null;
  visible: boolean;
  slow: boolean;
  error: string | null;
}

export interface OpenNoteTab {
  id: string;
  title: string;
  notebookId: string;
  workspaceId?: string | null;
  contentFormat?: string;
  isLocked?: number;
  isTrashed?: number;
  updatedAt?: string;
  colorMark?: import("@/types").NoteColorMark | null;
  pinned?: boolean;
}

export type EditorSplitDirection = "right" | "down";

export interface EditorSplitState {
  noteId: string;
  direction: EditorSplitDirection;
}

export interface AppState {
  notebooks: Notebook[];
  notes: NoteListItem[];
  activeNote: Note | null;
  tags: Tag[];
  selectedNotebookId: string | null;
  /** 三栏知识树当前层：undefined 表示沿用旧 notebook 选择，null 表示知识树根目录。 */
  selectedKnowledgeTreeParentId: string | null | undefined;
  selectedTagId: string | null;          // 已废弃，保留兼容；优先使用 selectedTagIds
  selectedTagIds: string[];              // TAG-FILTER-MULTI-01: 多标签联合筛选
  viewMode: ViewMode;
  searchQuery: string;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  noteListWidth: number;
  /** 桌面端：笔记列表面板是否折叠（折叠后整列消失，编辑器占满）。
   *  与 sidebarCollapsed 完全平行的开关，互不影响。 */
  noteListCollapsed: boolean;
  /** 桌面端：编辑器专注全屏。仅临时隐藏外侧导航，不改写各面板折叠偏好。 */
  editorFullscreen: boolean;
  isLoading: boolean;
  /** 兼容旧组件：仅在延迟阈值后或错误状态下为 true。 */
  noteLoading: boolean;
  /** 当前主编辑区正在打开的目标笔记及分级加载状态。 */
  noteLoadingState: NoteLoadingState;
  syncStatus: SyncStatus;
  lastSyncedAt: string | null;
  mobileView: MobileView;
  mobileSidebarOpen: boolean;
  /** 全局"笔记列表刷新"令牌：递增时 NoteList 会重新拉取当前视图的列表 */
  notesRefreshToken: number;
  /** 普通列表刷新同时更新目录上下文，已广播目录变更的操作无需再读一次。 */
  folderTreeRefreshToken: number;
  /** 顶部笔记标签页 V1：只保存元信息，不保存正文/编辑器状态。 */
  openNoteTabs: OpenNoteTab[];
  /** 桌面端编辑区分屏：V1 支持一个副分屏，主分屏仍跟随 activeNote。 */
  editorSplit: EditorSplitState | null;
}

type Action =
  | { type: "INVALIDATE_CONVERTED_NOTE"; payload: string }
  | { type: "LOCK_FOLDER_NOTES"; payload: string[] }
  | { type: "SET_NOTEBOOKS"; payload: Notebook[] }
  | { type: "ADD_NOTEBOOK"; payload: Notebook }
  | { type: "REPLACE_NOTEBOOK"; payload: { id: string; notebook: Notebook } }
  | { type: "UPDATE_NOTEBOOK"; payload: Partial<Notebook> & { id: string } }
  | { type: "REMOVE_NOTEBOOK"; payload: string }
  | { type: "SET_NOTES"; payload: NoteListItem[] }
  | { type: "SET_ACTIVE_NOTE"; payload: Note | null }
  | { type: "UPDATE_ACTIVE_NOTE"; payload: Partial<Note> & { id: string } }
  | { type: "SET_TAGS"; payload: Tag[] }
  | { type: "SET_SELECTED_NOTEBOOK"; payload: string | null }
  | { type: "SET_SELECTED_KNOWLEDGE_TREE_PARENT"; payload: string | null | undefined }
  | { type: "SET_SELECTED_TAG"; payload: string | null }
  | { type: "SET_SELECTED_TAGS"; payload: string[] }        // TAG-FILTER-MULTI-01
  | { type: "TOGGLE_SELECTED_TAG"; payload: string }        // TAG-FILTER-MULTI-01
  | { type: "CLEAR_SELECTED_TAGS" }                         // TAG-FILTER-MULTI-01
  | { type: "SET_VIEW_MODE"; payload: ViewMode }
  | { type: "SET_SEARCH_QUERY"; payload: string }
  | { type: "TOGGLE_SIDEBAR" }
  | { type: "SET_SIDEBAR_WIDTH"; payload: number }
  | { type: "SET_NOTELIST_WIDTH"; payload: number }
  | { type: "TOGGLE_NOTELIST_COLLAPSED" }
  | { type: "SET_EDITOR_FULLSCREEN"; payload: boolean }
  | { type: "TOGGLE_EDITOR_FULLSCREEN" }
  | { type: "SET_LOADING"; payload: boolean }
  | { type: "SET_NOTE_LOADING"; payload: boolean }
  | { type: "BEGIN_NOTE_LOAD"; payload: NoteLoadBeginPayload }
  | { type: "SHOW_NOTE_LOAD"; payload: number }
  | { type: "MARK_NOTE_LOAD_SLOW"; payload: number }
  | { type: "FAIL_NOTE_LOAD"; payload: { requestId: number; error: string } }
  | { type: "FINISH_NOTE_LOAD"; payload: number }
  | { type: "UPDATE_NOTE_IN_LIST"; payload: Partial<NoteListItem> & { id: string } }
  | { type: "REMOVE_NOTE_FROM_LIST"; payload: string }
  | { type: "ADD_NOTE_TO_LIST"; payload: NoteListItem }
  | { type: "SET_SYNC_STATUS"; payload: SyncStatus }
  | { type: "SET_LAST_SYNCED"; payload: string }
  | { type: "SET_MOBILE_VIEW"; payload: MobileView }
  | { type: "SET_MOBILE_SIDEBAR"; payload: boolean }
  | { type: "TRIGGER_REFRESH_NOTES"; treeNotified?: boolean }
  | { type: "OPEN_NOTE_TAB"; payload: OpenNoteTab }
  | { type: "CLOSE_NOTE_TAB"; payload: string }
  | { type: "UPDATE_NOTE_TAB"; payload: Partial<OpenNoteTab> & { id: string } }
  | { type: "REMOVE_NOTE_TAB"; payload: string }
  | { type: "CLEAR_NOTE_TABS" }
  | { type: "SET_NOTE_TABS"; payload: OpenNoteTab[] }
  | { type: "SPLIT_EDITOR"; payload: EditorSplitState }
  | { type: "CLOSE_EDITOR_SPLIT" }
  | { type: "CLEAR_EDITOR_SPLITS" };

const DEFAULT_SIDEBAR_WIDTH = 260;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 480;

const DEFAULT_NOTELIST_WIDTH = 300;
const MIN_NOTELIST_WIDTH = 220;
const MAX_NOTELIST_WIDTH = 500;
const MAX_OPEN_NOTE_TABS = 12;

const IDLE_NOTE_LOADING_STATE: NoteLoadingState = {
  requestId: 0,
  pendingNoteId: null,
  pendingSummary: null,
  startedAt: null,
  visible: false,
  slow: false,
  error: null,
};

function sortOpenNoteTabs(tabs: OpenNoteTab[]): OpenNoteTab[] {
  return [...tabs].sort((a, b) => {
    if (!!a.pinned === !!b.pinned) return 0;
    return a.pinned ? -1 : 1;
  });
}

function trimOpenNoteTabs(tabs: OpenNoteTab[], activeId?: string | null): OpenNoteTab[] {
  if (tabs.length <= MAX_OPEN_NOTE_TABS) return tabs;
  const removableIndex = tabs.findIndex((tab) => !tab.pinned && tab.id !== activeId);
  const fallbackIndex = tabs.findIndex((tab) => tab.id !== activeId);
  const index = removableIndex >= 0 ? removableIndex : fallbackIndex;
  if (index < 0) return tabs.slice(-MAX_OPEN_NOTE_TABS);
  return tabs.filter((_, tabIndex) => tabIndex !== index);
}

function getSavedSidebarWidth(): number {
  try {
    const saved = localStorage.getItem("nowen-sidebar-width");
    if (saved) {
      const w = Number(saved);
      if (w >= MIN_SIDEBAR_WIDTH && w <= MAX_SIDEBAR_WIDTH) return w;
    }
  } catch {}
  return DEFAULT_SIDEBAR_WIDTH;
}

function getSavedNoteListWidth(): number {
  try {
    const saved = localStorage.getItem("nowen-notelist-width");
    if (saved) {
      const w = Number(saved);
      if (w >= MIN_NOTELIST_WIDTH && w <= MAX_NOTELIST_WIDTH) return w;
    }
  } catch {}
  return DEFAULT_NOTELIST_WIDTH;
}

function getSavedNoteListCollapsed(): boolean {
  try {
    return localStorage.getItem("nowen-notelist-collapsed") === "1";
  } catch {
    return false;
  }
}

const initialState: AppState = {
  notebooks: [],
  notes: [],
  activeNote: null,
  tags: [],
  selectedNotebookId: null,
  selectedKnowledgeTreeParentId: undefined,
  selectedTagId: null,
  selectedTagIds: [],
  viewMode: "all",
  searchQuery: "",
  sidebarCollapsed: false,
  sidebarWidth: getSavedSidebarWidth(),
  noteListWidth: getSavedNoteListWidth(),
  noteListCollapsed: getSavedNoteListCollapsed(),
  editorFullscreen: false,
  isLoading: false,
  noteLoading: false,
  noteLoadingState: IDLE_NOTE_LOADING_STATE,
  syncStatus: "idle",
  lastSyncedAt: null,
  mobileView: "list",
  mobileSidebarOpen: false,
  notesRefreshToken: 0,
  folderTreeRefreshToken: 0,
  openNoteTabs: [],
  editorSplit: null,
};

const STATE_FIELDS = Object.keys(initialState) as (keyof AppState)[];

function createInitialAppState(): AppState {
  return {
    ...initialState,
    sidebarWidth: getSavedSidebarWidth(),
    noteListWidth: getSavedNoteListWidth(),
    noteListCollapsed: getSavedNoteListCollapsed(),
    openNoteTabs: loadPersistedOpenNoteTabs(),
  };
}

export { MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH, DEFAULT_SIDEBAR_WIDTH, MIN_NOTELIST_WIDTH, MAX_NOTELIST_WIDTH, DEFAULT_NOTELIST_WIDTH };

/** 实时消息往往只带一部分字段。没带的（undefined）保持原值，不能把标题、星标盖成空；要清空须明确传空值。 */
function mergeKnownFields<T extends object>(current: T, patch: Partial<T>): T {
  const known = Object.entries(patch).filter(([, value]) => value !== undefined);
  if (known.every(([key, value]) => Object.is(current[key as keyof T], value))) return current;
  return { ...current, ...Object.fromEntries(known) };
}

function isSameValue(current: unknown, next: unknown): boolean {
  if (Array.isArray(current) && Array.isArray(next)) {
    return current === next || (current.length === next.length && current.every((item, index) => Object.is(item, next[index])));
  }
  return Object.is(current, next);
}

/**
 * 没变的字段沿用原来的引用：重复设置同样的值、内容相同的新数组都不该让界面重画。
 * 所有字段都没变时返回原状态，React 会跳过这次更新。
 */
function reducer(state: AppState, action: Action): AppState {
  const next = reduce(state, action);
  if (next === state) return state;
  const kept = STATE_FIELDS.filter((field) => isSameValue(state[field], next[field]));
  if (kept.length === STATE_FIELDS.length) return state;
  return { ...next, ...Object.fromEntries(kept.map((field) => [field, state[field]])) };
}

function reduce(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "LOCK_FOLDER_NOTES": {
      const locked = new Set(action.payload);
      const pendingLocked = !!state.noteLoadingState.pendingNoteId && locked.has(state.noteLoadingState.pendingNoteId);
      return {
        ...state,
        activeNote: state.activeNote && locked.has(state.activeNote.id) ? null : state.activeNote,
        notes: state.notes.filter((note) => !locked.has(note.id)),
        openNoteTabs: state.openNoteTabs.filter((tab) => !locked.has(tab.id)),
        editorSplit: state.editorSplit && locked.has(state.editorSplit.noteId) ? null : state.editorSplit,
        noteLoading: pendingLocked ? false : state.noteLoading,
        noteLoadingState: pendingLocked ? IDLE_NOTE_LOADING_STATE : state.noteLoadingState,
        notesRefreshToken: state.notesRefreshToken + 1,
        folderTreeRefreshToken: state.folderTreeRefreshToken + 1,
      };
    }
    case "INVALIDATE_CONVERTED_NOTE":
      return {
        ...state,
        activeNote: state.activeNote?.id === action.payload ? null : state.activeNote,
        notes: state.notes.filter((note) => note.id !== action.payload),
        openNoteTabs: state.openNoteTabs.filter((tab) => tab.id !== action.payload),
        editorSplit: state.editorSplit?.noteId === action.payload ? null : state.editorSplit,
        noteLoading: state.noteLoadingState.pendingNoteId === action.payload ? false : state.noteLoading,
        noteLoadingState: state.noteLoadingState.pendingNoteId === action.payload ? IDLE_NOTE_LOADING_STATE : state.noteLoadingState,
        notesRefreshToken: state.notesRefreshToken + 1,
        folderTreeRefreshToken: state.folderTreeRefreshToken + 1,
      };
    case "SET_NOTEBOOKS":
      return {
        ...state,
        notebooks: mergeAuthoritativeNotebooks(state.notebooks, action.payload),
      };
    case "ADD_NOTEBOOK":
      if (state.notebooks.some((notebook) => notebook.id === action.payload.id)) return state;
      return { ...state, notebooks: [...state.notebooks, action.payload] };
    case "REPLACE_NOTEBOOK": {
      const notebooks = replaceOptimisticNotebook(
        state.notebooks,
        action.payload.id,
        action.payload.notebook,
      );
      return notebooks === state.notebooks ? state : { ...state, notebooks };
    }
    case "UPDATE_NOTEBOOK":
      return {
        ...state,
        notebooks: state.notebooks.map((notebook) =>
          notebook.id === action.payload.id ? { ...notebook, ...action.payload } : notebook
        ),
      };
    case "REMOVE_NOTEBOOK":
      return { ...state, notebooks: state.notebooks.filter((notebook) => notebook.id !== action.payload) };
    case "SET_NOTES":
      return { ...state, notes: action.payload.filter(isConversionNoteSafe) };
    case "SET_ACTIVE_NOTE":
      if (action.payload && !isConversionNoteSafe(action.payload)) return state;
      if (state.activeNote?.id === action.payload?.id) return { ...state, activeNote: action.payload };
      return { ...state, activeNote: action.payload, syncStatus: "idle", lastSyncedAt: null };
    case "UPDATE_ACTIVE_NOTE": {
      if (state.activeNote?.id !== action.payload.id) return state;
      const activeNote = { ...state.activeNote, ...action.payload };
      return isConversionNoteSafe(activeNote) ? { ...state, activeNote } : state;
    }
    case "SET_TAGS":
      return { ...state, tags: action.payload };
    case "SET_SELECTED_NOTEBOOK":
      return {
        ...state,
        selectedNotebookId: action.payload,
        selectedKnowledgeTreeParentId: undefined,
      };
    case "SET_SELECTED_KNOWLEDGE_TREE_PARENT":
      return { ...state, selectedKnowledgeTreeParentId: action.payload };
    case "SET_SELECTED_TAG": {
      // 兼容旧调用：同步更新 selectedTagId + selectedTagIds
      const id = action.payload;
      return {
        ...state,
        selectedTagId: id,
        selectedTagIds: id ? [id] : [],
      };
    }
    case "SET_SELECTED_TAGS": {
      const ids = action.payload;
      return {
        ...state,
        selectedTagIds: ids,
        selectedTagId: ids.length === 1 ? ids[0] : null,
      };
    }
    case "TOGGLE_SELECTED_TAG": {
      const tagId = action.payload;
      const exists = state.selectedTagIds.includes(tagId);
      const next = exists
        ? state.selectedTagIds.filter((id) => id !== tagId)
        : [...state.selectedTagIds, tagId];
      return {
        ...state,
        selectedTagIds: next,
        selectedTagId: next.length === 1 ? next[0] : null,
      };
    }
    case "CLEAR_SELECTED_TAGS":
      return {
        ...state,
        selectedTagIds: [],
        selectedTagId: null,
      };
    case "SET_VIEW_MODE":
      return { ...state, viewMode: action.payload };
    case "SET_SEARCH_QUERY":
      return { ...state, searchQuery: action.payload };
    case "TOGGLE_SIDEBAR":
      return { ...state, sidebarCollapsed: !state.sidebarCollapsed };
    case "SET_SIDEBAR_WIDTH": {
      const w = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, action.payload));
      try { localStorage.setItem("nowen-sidebar-width", String(w)); } catch {}
      return { ...state, sidebarWidth: w };
    }
    case "SET_NOTELIST_WIDTH": {
      const w = Math.max(MIN_NOTELIST_WIDTH, Math.min(MAX_NOTELIST_WIDTH, action.payload));
      try { localStorage.setItem("nowen-notelist-width", String(w)); } catch {}
      return { ...state, noteListWidth: w };
    }
    case "TOGGLE_NOTELIST_COLLAPSED": {
      const next = !state.noteListCollapsed;
      try { localStorage.setItem("nowen-notelist-collapsed", next ? "1" : "0"); } catch {}
      return { ...state, noteListCollapsed: next };
    }
    case "SET_EDITOR_FULLSCREEN":
      return { ...state, editorFullscreen: action.payload };
    case "TOGGLE_EDITOR_FULLSCREEN":
      return { ...state, editorFullscreen: !state.editorFullscreen };
    case "SET_LOADING":
      return { ...state, isLoading: action.payload };
    case "SET_NOTE_LOADING":
      return action.payload
        ? {
          ...state,
          noteLoading: true,
          noteLoadingState: { ...state.noteLoadingState, visible: true, error: null },
        }
        : { ...state, noteLoading: false, noteLoadingState: IDLE_NOTE_LOADING_STATE };
    case "BEGIN_NOTE_LOAD":
      if (!isConversionMetadataSafe({ id: action.payload.noteId, ...action.payload.summary })) return state;
      return {
        ...state,
        noteLoading: false,
        noteLoadingState: {
          requestId: action.payload.requestId,
          pendingNoteId: action.payload.noteId,
          pendingSummary: action.payload.summary,
          startedAt: action.payload.startedAt,
          visible: false,
          slow: false,
          error: null,
        },
      };
    case "SHOW_NOTE_LOAD":
      if (state.noteLoadingState.requestId !== action.payload) return state;
      return {
        ...state,
        noteLoading: true,
        noteLoadingState: { ...state.noteLoadingState, visible: true },
      };
    case "MARK_NOTE_LOAD_SLOW":
      if (state.noteLoadingState.requestId !== action.payload) return state;
      return {
        ...state,
        noteLoadingState: { ...state.noteLoadingState, slow: true },
      };
    case "FAIL_NOTE_LOAD":
      if (state.noteLoadingState.requestId !== action.payload.requestId) return state;
      return {
        ...state,
        noteLoading: true,
        noteLoadingState: {
          ...state.noteLoadingState,
          visible: true,
          slow: false,
          error: action.payload.error,
        },
      };
    case "FINISH_NOTE_LOAD":
      if (state.noteLoadingState.requestId !== action.payload) return state;
      return { ...state, noteLoading: false, noteLoadingState: IDLE_NOTE_LOADING_STATE };
    case "UPDATE_NOTE_IN_LIST":
      return {
        ...state,
        notes: state.notes.map((n) => {
          if (n.id !== action.payload.id) return n;
          const next = mergeKnownFields(n, action.payload);
          return isConversionNoteSafe(next) ? next : n;
        }),
      };
    case "REMOVE_NOTE_FROM_LIST":
      return {
        ...state,
        notes: state.notes.filter((n) => n.id !== action.payload),
      };
    case "ADD_NOTE_TO_LIST":
      // 如果笔记已存在，不重复添加（避免 AnimatePresence 中出现重复 key）
      if (!isConversionNoteSafe(action.payload) || state.notes.some((n) => n.id === action.payload.id)) {
        return state;
      }
      return {
        ...state,
        notes: [action.payload, ...state.notes],
      };
    case "SET_SYNC_STATUS":
      return { ...state, syncStatus: action.payload };
    case "SET_LAST_SYNCED":
      return { ...state, lastSyncedAt: action.payload };
    case "SET_MOBILE_VIEW":
      return { ...state, mobileView: action.payload };
    case "SET_MOBILE_SIDEBAR":
      return { ...state, mobileSidebarOpen: action.payload };
    case "TRIGGER_REFRESH_NOTES":
      return {
        ...state,
        notesRefreshToken: state.notesRefreshToken + 1,
        folderTreeRefreshToken: action.treeNotified ? state.folderTreeRefreshToken : state.folderTreeRefreshToken + 1,
      };
    case "OPEN_NOTE_TAB": {
      const incoming = action.payload;
      if (!isConversionMetadataSafe(incoming)) return state;
      const existingIndex = state.openNoteTabs.findIndex((tab) => tab.id === incoming.id);
      let tabs = existingIndex >= 0
        ? state.openNoteTabs.map((tab) =>
          tab.id === incoming.id ? { ...tab, ...incoming, pinned: incoming.pinned ?? tab.pinned } : tab
        )
        : [...state.openNoteTabs, incoming];
      tabs = trimOpenNoteTabs(sortOpenNoteTabs(tabs), state.activeNote?.id);
      return { ...state, openNoteTabs: tabs };
    }
    case "CLOSE_NOTE_TAB":
    case "REMOVE_NOTE_TAB":
      return {
        ...state,
        openNoteTabs: state.openNoteTabs.filter((tab) => tab.id !== action.payload),
        editorSplit: state.editorSplit?.noteId === action.payload ? null : state.editorSplit,
      };
    case "UPDATE_NOTE_TAB":
      return {
        ...state,
        openNoteTabs: sortOpenNoteTabs(state.openNoteTabs.map((tab) => {
          if (tab.id !== action.payload.id) return tab;
          const next = mergeKnownFields(tab, action.payload);
          return isConversionMetadataSafe(next) ? next : tab;
        })),
      };
    case "CLEAR_NOTE_TABS":
      return { ...state, openNoteTabs: [], editorSplit: null };
    case "SET_NOTE_TABS":
      return {
        ...state,
        openNoteTabs: trimOpenNoteTabs(sortOpenNoteTabs(action.payload.filter(isConversionMetadataSafe)), state.activeNote?.id),
        editorSplit: state.editorSplit && action.payload.some((tab) => tab.id === state.editorSplit?.noteId)
          ? state.editorSplit
          : null,
      };
    case "SPLIT_EDITOR":
      return { ...state, editorSplit: action.payload };
    case "CLOSE_EDITOR_SPLIT":
    case "CLEAR_EDITOR_SPLITS":
      return { ...state, editorSplit: null };
    default:
      return state;
  }
}

/**
 * 状态只有 reducer 里这一份。除了整份状态，每个顶层字段各有一个 context：组件用
 * useApp("tags", "viewMode") 只订阅自己读的字段，别的字段变化时不会跟着重画。
 * 派发函数和“当前状态”的引用永远不变，单独放一个 context。
 */
const AppStoreContext = createContext<{
  dispatch: React.Dispatch<Action>;
  stateRef: React.RefObject<AppState>;
} | null>(null);
const AppStateContext = createContext<AppState>(initialState);
const FIELD_CONTEXTS = Object.fromEntries(
  STATE_FIELDS.map((field) => [field, createContext<unknown>(undefined)]),
) as Record<keyof AppState, React.Context<unknown>>;

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, createInitialAppState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const openNoteTabsScopeRef = useRef<string | null>(getOpenNoteTabsStorageScope());
  const noteActivationGuard = useMemo(() => new NoteActivationGuard(), []);
  const profiledDispatch = useCallback<React.Dispatch<Action>>((action) => {
    if (action.type === "BEGIN_NOTE_LOAD") {
      noteActivationGuard.begin(action.payload, stateRef.current.activeNote?.id ?? null);
    } else if (action.type === "FAIL_NOTE_LOAD") {
      noteActivationGuard.fail(action.payload.requestId);
    } else if (action.type === "FINISH_NOTE_LOAD") {
      noteActivationGuard.finish(action.payload);
    }

    if (
      action.type === "SET_ACTIVE_NOTE"
      && !noteActivationGuard.allowActiveNote(action.payload?.id ?? null)
    ) {
      recordPhaseAPerfEvent({
        type: "app-context-dispatch",
        detail: { action: action.type, changedFields: "blocked-stale-note-activation" },
      });
      return;
    }

    const current = stateRef.current;
    const leavingNote = current.activeNote && (
      (action.type === "SET_ACTIVE_NOTE" && current.activeNote.id !== action.payload?.id)
      || (action.type === "SET_VIEW_MODE" && current.viewMode !== action.payload)
      || (action.type === "SET_MOBILE_VIEW" && action.payload !== "editor")
      || ((action.type === "CLOSE_NOTE_TAB" || action.type === "REMOVE_NOTE_TAB") && action.payload === current.activeNote.id)
      || action.type === "CLEAR_NOTE_TABS"
      || (action.type === "SET_NOTE_TABS" && !action.payload.some((tab) => tab.id === current.activeNote!.id))
    );
    if (leavingNote) {
      if (!window.dispatchEvent(new Event("nowen:encrypted-note-before-leave", { cancelable: true }))) return;
    }
    let changedFields = "";
    if (action.type === "SET_ACTIVE_NOTE" || action.type === "UPDATE_ACTIVE_NOTE") {
      const previous = current.activeNote;
      const next = action.payload;
      if (previous && next) {
        changedFields = Object.keys(next)
          .filter((key) => previous[key as keyof Note] !== next[key as keyof Note])
          .join(",");
      } else if (previous !== next) {
        changedFields = "activeNote";
      }
    }
    recordPhaseAPerfEvent({
      type: "app-context-dispatch",
      detail: { action: action.type, changedFields },
    });
    dispatch(action);
  }, [noteActivationGuard]);

  useEffect(() => subscribeConversionInvalidation((noteId) => {
    dispatch({ type: "INVALIDATE_CONVERTED_NOTE", payload: noteId });
  }), []);

  useEffect(() => {
    const lockNotes = (event: Event) => {
      const { noteIds } = (event as CustomEvent<{ noteIds: string[] }>).detail;
      const pendingId = stateRef.current.noteLoadingState.pendingNoteId;
      if (pendingId && noteIds.includes(pendingId)) primaryNoteLoadCoordinator.cancel();
      // 权限收回必须直接隐藏正文，不能被编辑器的离开确认阻止。
      dispatch({ type: "LOCK_FOLDER_NOTES", payload: noteIds });
    };
    // Until a fresh server list is fetched, immediately hide note titles/body
    // from a session that was just locked. Do not wait for a network roundtrip.
    const lockFolderSession = () => {
      const current = stateRef.current;
      const noteIds = Array.from(new Set([
        ...current.notes.map((note) => note.id),
        ...current.openNoteTabs.map((tab) => tab.id),
        ...(current.activeNote ? [current.activeNote.id] : []),
        ...(current.noteLoadingState.pendingNoteId ? [current.noteLoadingState.pendingNoteId] : []),
      ]));
      primaryNoteLoadCoordinator.cancel();
      clearPersistedOpenNoteTabs(openNoteTabsScopeRef.current);
      clearPersistedOpenNoteTabs();
      dispatch({ type: "LOCK_FOLDER_NOTES", payload: noteIds });
    };
    window.addEventListener(KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, lockNotes);
    window.addEventListener(KNOWLEDGE_TREE_PASSWORD_LOCKED_EVENT, lockFolderSession);
    return () => {
      window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_NOTES_LOCKED_EVENT, lockNotes);
      window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_LOCKED_EVENT, lockFolderSession);
    };
  }, []);

  useEffect(() => {
    const scope = getOpenNoteTabsStorageScope();
    openNoteTabsScopeRef.current = scope;
    savePersistedOpenNoteTabs(state.openNoteTabs, scope);
  }, [state.openNoteTabs]);

  useEffect(() => {
    const onWorkspaceChanged = () => {
      clearPersistedOpenNoteTabs(openNoteTabsScopeRef.current);
      const nextScope = getOpenNoteTabsStorageScope();
      openNoteTabsScopeRef.current = nextScope;
      clearPersistedOpenNoteTabs(nextScope);
    };
    const onAuthScopeChanged = () => {
      const nextScope = getOpenNoteTabsStorageScope();
      if (!nextScope) {
        clearAllPersistedOpenNoteTabs();
      }
      openNoteTabsScopeRef.current = nextScope;
    };
    window.addEventListener("nowen:workspace-changed", onWorkspaceChanged);
    window.addEventListener("nowen:token-changed", onAuthScopeChanged);
    window.addEventListener("nowen:server-url-changed", onAuthScopeChanged);
    return () => {
      window.removeEventListener("nowen:workspace-changed", onWorkspaceChanged);
      window.removeEventListener("nowen:token-changed", onAuthScopeChanged);
      window.removeEventListener("nowen:server-url-changed", onAuthScopeChanged);
    };
  }, []);

  useEffect(() => {
    noteActivationGuard.commit(state.activeNote?.id ?? null);
  }, [noteActivationGuard, state.activeNote?.id]);

  // 编辑器里接着写的内容都是从这里显示过的改来的；别的标签页写的不在其中，不能当成旧内容盖掉。
  useEffect(() => {
    if (state.activeNote) rememberPageBody(state.activeNote.id, state.activeNote);
  }, [state.activeNote]);

  useEffect(() => {
    let refreshTimer: number | null = null;
    let requestVersion = 0;

    const reconcileNotebookTree = () => {
      const version = ++requestVersion;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      // Drag-and-drop performs move then sibling reorder as two confirmed requests.
      // Debounce both invalidations so the final read cannot race the reorder write.
      refreshTimer = window.setTimeout(async () => {
        refreshTimer = null;
        try {
          const workspaceId = getCurrentWorkspace();
          const notebooks = await api.getNotebooks();
          if (version !== requestVersion || workspaceId !== getCurrentWorkspace()) return;
          dispatch({ type: "SET_NOTEBOOKS", payload: notebooks });
          // The selected notebook query includes descendants. Moving a folder changes
          // that scope even though no note row changed, so refresh the main list and
          // every expanded notebook's direct-note cache as one reconciliation step.
          dispatch({ type: "TRIGGER_REFRESH_NOTES" });
        } catch (error) {
          console.error("[AppContext] failed to reconcile notebook tree:", error);
        }
      }, 250);
    };

    window.addEventListener(NOTEBOOKS_INVALIDATED_EVENT, reconcileNotebookTree);
    return () => {
      requestVersion++;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      window.removeEventListener(NOTEBOOKS_INVALIDATED_EVENT, reconcileNotebookTree);
    };
  }, []);

  const store = useMemo(() => ({ dispatch: profiledDispatch, stateRef }), [profiledDispatch]);
  const content = STATE_FIELDS.reduce<React.ReactNode>((tree, field) => {
    const Field = FIELD_CONTEXTS[field];
    return <Field.Provider value={state[field]}>{tree}</Field.Provider>;
  }, <PhaseAPerfProfiler id="AppProvider">{children}</PhaseAPerfProfiler>);
  return (
    <AppStoreContext.Provider value={store}>
      <AppStateContext.Provider value={state}>{content}</AppStateContext.Provider>
    </AppStoreContext.Provider>
  );
}

function useAppStore() {
  const store = useContext(AppStoreContext);
  if (!store) throw new Error("useApp must be used within AppProvider");
  return store;
}

/** 只订阅列出的字段；state 上只有这些字段，漏写的字段编译时就会报错。 */
export function useApp<K extends keyof AppState>(field: K, ...more: K[]): { state: Pick<AppState, K>; dispatch: React.Dispatch<Action> };
/** 订阅整份状态：任何字段变化都会重画，只留给确实要读很多字段的组件。 */
export function useApp(): { state: AppState; dispatch: React.Dispatch<Action> };
export function useApp(...fields: (keyof AppState)[]) {
  const { dispatch } = useAppStore();
  const values: unknown[] = [];
  if (fields.length === 0) values.push(use(AppStateContext));
  for (const field of fields) values.push(use(FIELD_CONTEXTS[field]));
  return useMemo(() => ({
    state: fields.length === 0 ? values[0] : Object.fromEntries(fields.map((field, index) => [field, values[index]])),
    dispatch,
  // 每个调用处的字段是固定的，值不变就沿用同一个对象，依赖整个 state 的地方不会白跑。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [dispatch, ...values]);
}

/** 在事件和异步回调里读当前状态，不订阅，状态变化不会让组件重画。 */
export function useAppStateRef(): React.RefObject<AppState> {
  return useAppStore().stateRef;
}

export function useAppActions() {
  const { dispatch } = useAppStore();

  // 用 useMemo 让返回对象保持稳定引用 —— 只要 dispatch 不变，整个 actions 对象也稳定。
  // 这样依赖 `[actions]` 的 useCallback / useEffect 不会在每次 render 都失效，
  // 从而避免保存期间频繁 dispatch 导致的编辑器状态抖动（如光标跳行）。
  return useMemo(() => ({
    setNotebooks: (v: Notebook[]) => dispatch({ type: "SET_NOTEBOOKS", payload: v }),
    addNotebook: (v: Notebook) => dispatch({ type: "ADD_NOTEBOOK", payload: v }),
    replaceNotebook: (id: string, notebook: Notebook) => dispatch({ type: "REPLACE_NOTEBOOK", payload: { id, notebook } }),
    updateNotebook: (v: Partial<Notebook> & { id: string }) => dispatch({ type: "UPDATE_NOTEBOOK", payload: v }),
    removeNotebook: (id: string) => dispatch({ type: "REMOVE_NOTEBOOK", payload: id }),
    setNotes: (v: NoteListItem[]) => dispatch({ type: "SET_NOTES", payload: v }),
    /** 打开一篇笔记，或者关掉当前这篇。 */
    setActiveNote: (v: Note | null) => dispatch({ type: "SET_ACTIVE_NOTE", payload: v }),
    /** 把修改或请求的结果写回还开着的那一篇；用户已经换到别的笔记时什么也不做。 */
    updateActiveNote: (v: Partial<Note> & { id: string }) => dispatch({ type: "UPDATE_ACTIVE_NOTE", payload: v }),
    setTags: (v: Tag[]) => dispatch({ type: "SET_TAGS", payload: v }),
    setSelectedNotebook: (v: string | null) => dispatch({ type: "SET_SELECTED_NOTEBOOK", payload: v }),
    setSelectedKnowledgeTreeParent: (v: string | null | undefined) => dispatch({
      type: "SET_SELECTED_KNOWLEDGE_TREE_PARENT",
      payload: v,
    }),
    setSelectedTag: (v: string | null) => dispatch({ type: "SET_SELECTED_TAG", payload: v }),
    setSelectedTags: (v: string[]) => dispatch({ type: "SET_SELECTED_TAGS", payload: v }),
    toggleSelectedTag: (v: string) => dispatch({ type: "TOGGLE_SELECTED_TAG", payload: v }),
    clearSelectedTags: () => dispatch({ type: "CLEAR_SELECTED_TAGS" }),
    setViewMode: (v: ViewMode) => dispatch({ type: "SET_VIEW_MODE", payload: v }),
    setSearchQuery: (v: string) => dispatch({ type: "SET_SEARCH_QUERY", payload: v }),
    toggleSidebar: () => dispatch({ type: "TOGGLE_SIDEBAR" }),
    setSidebarWidth: (v: number) => dispatch({ type: "SET_SIDEBAR_WIDTH", payload: v }),
    setNoteListWidth: (v: number) => dispatch({ type: "SET_NOTELIST_WIDTH", payload: v }),
    toggleNoteListCollapsed: () => dispatch({ type: "TOGGLE_NOTELIST_COLLAPSED" }),
    setEditorFullscreen: (v: boolean) => dispatch({ type: "SET_EDITOR_FULLSCREEN", payload: v }),
    toggleEditorFullscreen: () => dispatch({ type: "TOGGLE_EDITOR_FULLSCREEN" }),
    setLoading: (v: boolean) => dispatch({ type: "SET_LOADING", payload: v }),
    setNoteLoading: (v: boolean) => dispatch({ type: "SET_NOTE_LOADING", payload: v }),
    beginNoteLoad: (payload: NoteLoadBeginPayload) => dispatch({ type: "BEGIN_NOTE_LOAD", payload }),
    showNoteLoad: (requestId: number) => dispatch({ type: "SHOW_NOTE_LOAD", payload: requestId }),
    markNoteLoadSlow: (requestId: number) => dispatch({ type: "MARK_NOTE_LOAD_SLOW", payload: requestId }),
    failNoteLoad: (requestId: number, error: string) => dispatch({ type: "FAIL_NOTE_LOAD", payload: { requestId, error } }),
    finishNoteLoad: (requestId: number) => dispatch({ type: "FINISH_NOTE_LOAD", payload: requestId }),
    updateNoteInList: (v: Partial<NoteListItem> & { id: string }) => dispatch({ type: "UPDATE_NOTE_IN_LIST", payload: v }),
    removeNoteFromList: (id: string) => dispatch({ type: "REMOVE_NOTE_FROM_LIST", payload: id }),
    addNoteToList: (v: NoteListItem) => dispatch({ type: "ADD_NOTE_TO_LIST", payload: v }),
    setSyncStatus: (v: SyncStatus) => dispatch({ type: "SET_SYNC_STATUS", payload: v }),
    setLastSynced: (v: string) => dispatch({ type: "SET_LAST_SYNCED", payload: v }),
    setMobileView: (v: MobileView) => dispatch({ type: "SET_MOBILE_VIEW", payload: v }),
    setMobileSidebar: (v: boolean) => dispatch({ type: "SET_MOBILE_SIDEBAR", payload: v }),
    openNoteTab: (v: OpenNoteTab) => dispatch({ type: "OPEN_NOTE_TAB", payload: v }),
    closeNoteTab: (id: string) => dispatch({ type: "CLOSE_NOTE_TAB", payload: id }),
    updateNoteTab: (v: Partial<OpenNoteTab> & { id: string }) => dispatch({ type: "UPDATE_NOTE_TAB", payload: v }),
    removeNoteTab: (id: string) => dispatch({ type: "REMOVE_NOTE_TAB", payload: id }),
    clearNoteTabs: () => dispatch({ type: "CLEAR_NOTE_TABS" }),
    setNoteTabs: (v: OpenNoteTab[]) => dispatch({ type: "SET_NOTE_TABS", payload: v }),
    splitEditor: (v: EditorSplitState) => {
      prepareEditorSplitClose(); // 打开分屏和关闭一样，会把主栏的编辑器重新装一遍
      dispatch({ type: "SPLIT_EDITOR", payload: v });
    },
    closeEditorSplit: () => {
      prepareEditorSplitClose();
      dispatch({ type: "CLOSE_EDITOR_SPLIT" });
    },
    clearEditorSplits: () => {
      prepareEditorSplitClose();
      dispatch({ type: "CLEAR_EDITOR_SPLITS" });
    },
    refreshNotebooks: () => {
      const workspaceId = getCurrentWorkspace();
      api.getNotebooks().then((v) => {
        if (workspaceId === getCurrentWorkspace()) dispatch({ type: "SET_NOTEBOOKS", payload: v });
      }).catch(console.error);
    },
    /** 触发 NoteList 重新拉取当前视图的笔记列表 */
    refreshNotes: (options?: { treeNotified?: boolean }) =>
      dispatch({ type: "TRIGGER_REFRESH_NOTES", treeNotified: options?.treeNotified }),
  }), [dispatch]);
}
