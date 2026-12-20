import { openAICollaboration } from "@/lib/aiCollaboration";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import React, { useEffect, useCallback, useState, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, Pin, PinOff, Star, StarOff, Clock, FileText, FileCode, FileType2, Trash2, Menu, SlidersHorizontal, FolderInput, ChevronRight, ChevronDown, ChevronLeft, Folder, X, Check, Lock, Unlock, CalendarDays, RefreshCw, Share2, GripVertical, Download, ArrowUpDown, ArrowUp, ArrowDown, Image as ImageIcon, Printer, User as UserIcon, Sparkles, Tag as TagIcon, Loader2, FileUp, AlertTriangle, Copy, LayoutTemplate, SplitSquareHorizontal, SplitSquareVertical, ArrowLeftRight, Pencil, ShieldCheck, Palette, Search, BrainCircuit, Presentation, FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import ContextMenu, { ContextMenuItem } from "@/components/ContextMenu";
import KnowledgeTreePermissionsDialog from "@/components/KnowledgeTreePermissionsDialog";
import EncryptedNoteCreateDialog from "@/components/EncryptedNoteCreateDialog";
import NoteTemplatePickerDialog from "@/components/NoteTemplatePickerDialog";
import ShareModal from "@/components/ShareModal";
import { buildNoteContextMenuLayout } from "@/components/noteContextMenuLayout";
import { useContextMenu } from "@/hooks/useContextMenu";
import MobileLiteWorkspaceSwitcher from "@/components/mobileLite/MobileLiteWorkspaceSwitcher";
import { useMobileLiteMode } from "@/hooks/useMobileLiteMode";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import {
  MOBILE_LITE_CLOSE_SEARCH_EVENT,
  MOBILE_LITE_OPEN_SEARCH_EVENT,
  MOBILE_LITE_SCROLL_LIST_TOP_EVENT,
  MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT,
} from "@/lib/mobileLiteMode";
import { useUserPreferences } from "@/hooks/useUserPreferences";
import { useNoteLoader } from "@/hooks/useNoteLoader";
import { useApp, useAppActions } from "@/store/AppContext";
import { useSidebarTextStyle, type SidebarTextStyle } from "@/hooks/useSidebarTextStyle";
import { api, broadcastLogout, getBaseUrl, getCurrentWorkspace, getServerUrl, isAndroidInvalidServerUrl, isNativeCapacitor } from "@/lib/api";
import { markNewNoteForImmediateEdit } from "@/lib/newNoteImmediateEdit";
import { formatAppDate, parseServerTime } from "@/lib/dateTime";
import { useAppTimeZone } from "@/hooks/useAppTimeZone";
import { noteLocalDayKey } from "@/lib/noteListTime";
import {
  classifyRecentTimeBucket,
  groupNotesByRecentTime,
  loadPinnedFirstPref,
  partitionCollapsiblePinnedNotes,
  savePinnedFirstPref,
  type RecentTimeBucketId,
} from "@/lib/noteListGrouping";
import { NoteListItem, Notebook } from "@/types";
import { cn } from "@/lib/utils";
import { MOTION_SPRING } from "@/lib/motion";
import { useTranslation } from "react-i18next";
import { haptic } from "@/hooks/useCapacitor";
import CreateNoteMenu from "@/components/CreateNoteMenu";
import { toast } from "@/lib/toast";
import { exportSingleNote, exportSingleNoteAsPDF, exportSingleNoteAsImage, exportNoteAsImage } from "@/lib/exportService";
import { exportSingleNoteAsHtml } from "@/lib/exportService";
import { realtime } from "@/lib/realtime"
import { syncNow } from "@/lib/syncEngine"
import { deleteNote as deleteLocalNote, getNote as getLocalNote, putNote as putLocalNote } from "@/lib/localStore"
import { confirm, prompt } from "@/components/ui/confirm";
import { highlightTextNode, sanitizeSearchHtml, stripSearchMarks } from "@/lib/searchHighlight";
import { requestSearchLocate } from "@/lib/searchLocate";
import { rememberLastMoveNotebook, resolveDefaultMoveNotebook } from "@/lib/moveNoteMemory";
import {
  canNotesBeReorderedTogether,
  findTouchDropTarget,
  getDropZoneFromClientY,
  getNoteListDragHint,
  reorderNotesWithinNotebook,
  shouldShowTouchReorderAction,
  shouldUseHtmlNoteDragging,
  shouldUseTouchDragHandle,
  type NoteDropZone,
} from "@/lib/noteManualSort";
import { sortNotesPinnedFirst } from "@/lib/notePinnedOrder";
import { resolveExternalDropNotebookId } from "@/lib/notebookExternalDropTarget";
import {
  loadNoteWorkspaceLayoutMode,
  NOTE_WORKSPACE_LAYOUT_CHANGED_EVENT,
  NOTE_WORKSPACE_LAYOUT_STORAGE_KEY,
  usesThreeColumnFolderNavigation,
  type NoteWorkspaceLayoutMode,
} from "@/lib/noteWorkspaceLayout";
import { useKnowledgeTreeReload } from "@/hooks/useKnowledgeTreeReload";
import { knowledgeTreeApi, type KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";
import { APP_PATH_CHANGED_EVENT } from "@/lib/appPathNavigation";
import { getCurrentExcelAppRoute, pushExcelAppPath } from "@/lib/excelDeepLink";
import { getCurrentSheetAppRoute, pushSheetAppPath } from "@/lib/sheetDeepLink";
import { pushNoteAppPath } from "@/lib/noteDeepLink";
import {
  hideLockedFolderDescendants,
  KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT,
  loadUnlockedFolderIds,
} from "@/lib/knowledgeTreePassword";
import {
  buildThreeColumnFolderContents,
  loadThreeColumnFolderScopeMode,
  requestKnowledgeTreeFolderOpen,
  saveThreeColumnFolderScopeMode,
  type ThreeColumnFolderScopeMode,
} from "@/lib/threeColumnFolderContents";
import { isRootDocumentNotebookId } from "@/lib/rootDocumentCreatePolicy";
import { noteTemplatesApi } from "@/lib/noteTemplatesApi";
import { isExcelCreationEnabled } from "@/lib/excelApi";
import { defaultInlineCreateTitle, type KnowledgeTreeInlineCreateKind } from "@/lib/knowledgeTreeInlineCreate";
import { pluginApi } from "@/lib/pluginApi";
import {
  convertNoteContent,
  getNoteFormatConversionTarget,
  requestActiveNoteFormatConversion,
} from "@/lib/noteFormatConversion";
import { KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { getCurrentMindMapAppId, pushMindMapAppPath, subscribeMindMapAppPath } from "@/lib/mindMapDeepLink";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { isMobileWebStartupBridgeInstalled } from "@/lib/mobileWebStartupBridge";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { compactNotebookLabels, noteListPreview, noteListRowHeight } from "@/lib/noteListPresentation";
import { NOTE_VISUAL_META, resolveNoteVisualKind } from "@/lib/noteTypeIcon";
import {
  buildNoteParentMetaMap,
  buildNotebookPathMap,
  findNotesMatchingParentPath,
  type NoteParentDisplayMeta,
} from "@/lib/noteParentContext";
import NoteColorMarkDot from "@/components/NoteColorMarkDot";
import { NOTE_COLOR_MARK_OPTIONS, isNoteColorMark } from "@/lib/noteColorMark";
// "导入 Word 文档" 走 dynamic import（见 createNoteInNotebook），减少首屏 bundle 体积。

/* ===== 排序模式 ===== */
type SortBy = "manual" | "updatedAt" | "createdAt" | "title";
type SortDir = "asc" | "desc";
const SORT_STORAGE_KEY = "nowen.noteList.sort";

function loadSortPref(): { by: SortBy; dir: SortDir } {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return { by: "manual", dir: "desc" };
    const parsed = JSON.parse(raw);
    const by: SortBy =
      parsed.by === "updatedAt" || parsed.by === "createdAt" || parsed.by === "title" || parsed.by === "manual"
        ? parsed.by
        : "manual";
    const dir: SortDir = parsed.dir === "asc" ? "asc" : "desc";
    return { by, dir };
  } catch {
    return { by: "manual", dir: "desc" };
  }
}

function saveSortPref(pref: { by: SortBy; dir: SortDir }) {
  try { localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(pref)); } catch {}
}

function isCoarsePointer(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;
}

function isMobileTouchViewport(): boolean {
  if (isCoarsePointer()) return true;
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 767px)").matches;
}

const TIME_VISIBILITY_STORAGE_KEY = "nowen.noteList.showTime";

function loadShowTimePref(): boolean {
  try {
    const raw = localStorage.getItem(TIME_VISIBILITY_STORAGE_KEY);
    if (raw === null) return true;
    return raw === "true";
  } catch {
    return true;
  }
}

function saveShowTimePref(value: boolean) {
  try { localStorage.setItem(TIME_VISIBILITY_STORAGE_KEY, String(value)); } catch {}
}

/* ===== 排序下拉菜单 =====
 * 设计要点（针对历史踩坑）：
 *   1) 用 createPortal 挂到 document.body，绕过任何祖先的 stacking context / overflow 限制；
 *   2) 用一个全屏透明 backdrop 承载 click-outside 关闭（点 backdrop 时 onMouseDown 关闭），
 *      不再依赖 document 级 mousedown 监听，避免与菜单内部的 click 事件竞态；
 *   3) 菜单项的 onClick 用 e.stopPropagation 防止冒泡到 backdrop；
 *   4) 菜单项使用真正的 <button>，不附加 onMouseDown 干扰 click；
 *   5) 位置在每次 anchor 变化或 window resize/scroll 时重新计算。
 */
export function SortMenu({
  value,
  onChange,
  onClose,
  anchorRef,
  showNoteTime,
  onToggleShowTime,
  showDividers,
  onToggleDividers,
  titleOnly,
  onToggleTitleOnly,
  pinnedFirst,
  onTogglePinnedFirst,
  allowManualSort = true,
  onToggleCalendar,
  touchReorderMode,
  onToggleTouchReorderMode,
}: {
  value: { by: SortBy; dir: SortDir };
  onChange: (next: { by: SortBy; dir: SortDir }) => void;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
  showNoteTime: boolean;
  onToggleShowTime: () => void;
  showDividers: boolean;
  onToggleDividers: () => void;
  titleOnly?: boolean;
  onToggleTitleOnly?: () => void;
  pinnedFirst?: boolean;
  onTogglePinnedFirst?: () => void;
  allowManualSort?: boolean;
  onToggleCalendar?: () => void;
  touchReorderMode?: boolean;
  onToggleTouchReorderMode?: () => void;
}) {
  const { t } = useTranslation();
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // 根据 anchor 按钮位置计算菜单坐标；监听 resize/scroll 保持跟随
  useEffect(() => {
    const compute = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      // 菜单宽度 176px（w-44），右对齐于按钮
      const left = Math.max(4, Math.min(window.innerWidth - 180, rect.right - 176));
      const top = Math.min(window.innerHeight - 8, rect.bottom + 4);
      setPos({ top, left });
    };
    compute();
    window.addEventListener("resize", compute);
    window.addEventListener("scroll", compute, true);
    return () => {
      window.removeEventListener("resize", compute);
      window.removeEventListener("scroll", compute, true);
    };
  }, [anchorRef]);

  // ESC 键关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const options: { id: SortBy; label: string }[] = [
    ...(allowManualSort ? [{ id: "manual" as const, label: t("noteList.sortManual") }] : []),
    { id: "updatedAt", label: t("noteList.sortUpdatedAt") },
    { id: "createdAt", label: t("noteList.sortCreatedAt") },
    { id: "title", label: t("noteList.sortTitle") },
  ];

  const handleOptionClick = (
    e: React.MouseEvent,
    opt: { id: SortBy; label: string },
    active: boolean
  ) => {
    e.preventDefault();
    e.stopPropagation();
    let next: { by: SortBy; dir: SortDir };
    if (active && opt.id !== "manual") {
      next = { by: opt.id, dir: value.dir === "asc" ? "desc" : "asc" };
    } else {
      const defaultDir: SortDir = opt.id === "title" ? "asc" : "desc";
      next = { by: opt.id, dir: opt.id === "manual" ? "desc" : defaultDir };
    }
    onChange(next);
    onClose();
  };

  // pos 还没计算完就先不渲染，避免闪现在 (0,0)
  if (!pos) return null;

  return createPortal(
    <>
      {/* 全屏 backdrop：捕获外部点击关闭，不要遮盖菜单本身 */}
      <div
        onMouseDown={(e) => {
          // 仅当点击的是 backdrop 自身（不是菜单子元素）才关闭
          if (e.target === e.currentTarget) {
            e.preventDefault();
            onClose();
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 9998,
          background: "transparent",
        }}
      >
        {/* 菜单本体 */}
        <div
          role="menu"
          className="rounded-lg border border-app-border bg-app-elevated shadow-xl py-1 overflow-y-auto overscroll-contain"
          style={{
            position: "fixed",
            top: pos.top,
            left: pos.left,
            width: 176,
            maxHeight: Math.max(80, window.innerHeight - pos.top - 8),
            zIndex: 9999,
            animation: "contextMenuIn 0.12s ease-out",
          }}
          // 阻止菜单上的 mousedown 冒泡到 backdrop（双保险，因为已用 e.target===currentTarget 判断）
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1 text-[10px] uppercase tracking-wide text-tx-tertiary select-none">
            {t("noteList.sortBy")}
          </div>
          {options.map((opt) => {
            const active = value.by === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="menuitem"
                onClick={(e) => handleOptionClick(e, opt, active)}
                className={cn(
                  "w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs transition-colors text-left",
                  active
                    ? "text-accent-primary bg-accent-primary/10"
                    : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
                )}
              >
                <span className="flex items-center gap-2">
                  {active ? <Check size={12} className="shrink-0" /> : <span className="w-3 shrink-0" />}
                  <span>{opt.label}</span>
                </span>
                {active && opt.id !== "manual" && (
                  <span className="flex items-center gap-1 text-[10px] text-tx-tertiary">
                    {value.dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
                    {value.dir === "asc" ? t("noteList.sortAsc") : t("noteList.sortDesc")}
                  </span>
                )}
              </button>
            );
          })}

          {onToggleTouchReorderMode && (
            <button
              type="button"
              role="menuitem"
              data-sort-menu-reorder-toggle=""
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onToggleTouchReorderMode();
                onClose();
              }}
              className={cn(
                "w-full flex items-center gap-2 px-3 py-1.5 text-xs transition-colors text-left",
                touchReorderMode
                  ? "text-accent-primary bg-accent-primary/10 font-medium"
                  : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
              )}
            >
              <GripVertical size={12} className="shrink-0" />
              <span>{touchReorderMode ? t("noteList.doneReordering") : t("noteList.reorderNotes")}</span>
            </button>
          )}

          {/* 分割线 */}
          <div className="my-1 border-t border-app-border" />

          <div className="px-3 py-1 text-[10px] uppercase tracking-wide text-tx-tertiary select-none">
            {t("noteList.displaySettings")}
          </div>

          {onTogglePinnedFirst && (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={!!pinnedFirst}
              data-sort-menu-pinned-first=""
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); onTogglePinnedFirst(); }}
              className={cn(
                "w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs transition-colors text-left",
                pinnedFirst
                  ? "text-accent-primary bg-accent-primary/10"
                  : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
              )}
            >
              <span className="flex items-center gap-2">
                {pinnedFirst ? <Check size={12} className="shrink-0" /> : <span className="w-3 shrink-0" />}
                <span>{t("noteList.pinnedFirst", { defaultValue: "置顶笔记优先" })}</span>
              </span>
            </button>
          )}

          {/* 显示更新时间开关 */}
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={showNoteTime}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onToggleShowTime(); }}
            className={cn(
              "w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs transition-colors text-left",
              showNoteTime
                ? "text-accent-primary bg-accent-primary/10"
                : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
            )}
          >
            <span className="flex items-center gap-2">
              {showNoteTime ? <Check size={12} className="shrink-0" /> : <span className="w-3 shrink-0" />}
              <span>{t("noteList.showUpdatedTime")}</span>
            </span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={showDividers}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onToggleDividers(); }}
            className={cn(
              "w-full flex items-center gap-2 px-3 py-1.5 text-xs transition-colors text-left",
              showDividers
                ? "text-accent-primary bg-accent-primary/10"
                : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
            )}
          >
            {showDividers ? <Check size={12} /> : <span className="w-3" />}
            {t("noteList.showDividers")}
          </button>
          {onToggleTitleOnly && (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={!!titleOnly}
              onClick={onToggleTitleOnly}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-tx-secondary hover:bg-app-hover text-left"
            >
              {titleOnly ? <Check size={12} /> : <span className="w-3" />}
              {t("noteList.titleOnly")}
            </button>
          )}
          {onToggleCalendar && (
            <>
              <div className="my-1 border-t border-app-border" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wide text-tx-tertiary select-none">
                {t("noteList.filters")}
              </div>
              <button type="button" role="menuitem" onClick={() => { onToggleCalendar(); onClose(); }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-tx-secondary hover:bg-app-hover text-left">
                <CalendarDays size={12} />{t("noteList.dateFilter")}
              </button>
            </>
          )}
        </div>
      </div>
    </>,
    document.body
  );
}

function formatTime(dateStr: string, t: (key: string, opts?: any) => string) {
  const d = parseServerTime(dateStr);
  if (!d) return "";
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return t('common.justNow');
  if (diffMin < 60) return t('common.minutesAgo', { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t('common.hoursAgo', { count: diffHr });
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return t('common.daysAgo', { count: diffDay });
  return formatAppDate(d);
}

/* ===== 笔记本树形选择 ===== */
function buildNotebookTree(notebooks: Notebook[]): Notebook[] {
  const map = new Map<string, Notebook>();
  const roots: Notebook[] = [];
  for (const nb of notebooks) {
    map.set(nb.id, { ...nb, children: [] });
  }
  for (const nb of notebooks) {
    const node = map.get(nb.id)!;
    if (nb.parentId && map.has(nb.parentId)) {
      map.get(nb.parentId)!.children!.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

function NotebookTreeItem({
  notebook, depth, selectedId, currentNotebookId, onSelect,
}: {
  notebook: Notebook; depth: number; selectedId: string | null;
  currentNotebookId: string; onSelect: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const { t } = useTranslation();
  const hasChildren = notebook.children && notebook.children.length > 0;
  const isCurrent = notebook.id === currentNotebookId;
  const isSelected = notebook.id === selectedId;

  return (
    <div>
      <button
        onClick={() => !isCurrent && onSelect(notebook.id)}
        disabled={isCurrent}
        className={cn(
          "w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-sm transition-colors",
          isCurrent
            ? "opacity-40 cursor-not-allowed"
            : isSelected
            ? "bg-accent-primary/10 text-accent-primary"
            : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
        )}
        style={{ paddingLeft: `${depth * 16 + 8}px` }}
      >
        {hasChildren ? (
          <span
            onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
            className="w-4 h-4 flex items-center justify-center shrink-0 cursor-pointer"
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </span>
        ) : (
          <span className="w-4 h-4 shrink-0" />
        )}
        <Folder size={14} className="shrink-0" />
        <span className="truncate flex-1 text-left">{notebook.name}</span>
        {isCurrent && <span className="text-[10px] text-tx-tertiary shrink-0">{t('common.current')}</span>}
        {isSelected && <Check size={14} className="text-accent-primary shrink-0" />}
      </button>
      {hasChildren && expanded && notebook.children!.map((child) => (
        <NotebookTreeItem
          key={child.id}
          notebook={child}
          depth={depth + 1}
          selectedId={selectedId}
          currentNotebookId={currentNotebookId}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

function MoveNoteModal({
  isOpen, noteTitle, count, currentNotebookId, notebooks, sourceWorkspaceId, onMove, onClose,
}: {
  isOpen: boolean; noteTitle: string; count?: number; currentNotebookId: string;
  notebooks: Notebook[];
  /**
   * 源笔记所在的工作区（null = 个人空间）。候选目标会被严格限制到同一个
   * workspace，以匹配后端 PUT /notes/:id 的 "CROSS_WORKSPACE_MOVE_FORBIDDEN"
   * 校验——避免用户在"混合列表"状态下选到另一空间的笔记本后收到 400。
   *
   * 不传（undefined） → 不做过滤，回落到旧行为（给所有 notebooks）。
   */
  sourceWorkspaceId?: string | null;
  onMove: (notebookId: string) => void; onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { t } = useTranslation();
  // 归一化：workspaceId 为 undefined/"" 都视作 null（= 个人空间）
  const normalizedSrc = sourceWorkspaceId === undefined ? undefined : (sourceWorkspaceId || null);
  const filteredNotebooks =
    normalizedSrc === undefined
      ? notebooks
      : notebooks.filter((nb) => (nb.workspaceId || null) === normalizedSrc);
  const tree = buildNotebookTree(filteredNotebooks);
  const isBulk = (count || 1) > 1;

  const filteredNotebooksRef = useRef(filteredNotebooks);
  filteredNotebooksRef.current = filteredNotebooks;

  useEffect(() => {
    if (isOpen) {
      setSelectedId(
        resolveDefaultMoveNotebook(normalizedSrc, filteredNotebooksRef.current, currentNotebookId),
      );
    }
  }, [isOpen, normalizedSrc, currentNotebookId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-[360px] mx-4 max-h-[80vh] bg-app-elevated border border-app-border rounded-xl shadow-2xl flex flex-col overflow-hidden"
        style={{ animation: "contextMenuIn 0.15s ease-out" }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-app-border">
          <div className="flex items-center gap-2 min-w-0">
            <FolderInput size={16} className="text-accent-primary shrink-0" />
            <span className="text-sm font-medium text-tx-primary truncate">
              {isBulk ? t('noteList.moveNotesTitle', { count }) : t('noteList.moveNote')}
            </span>
          </div>
          <button onClick={onClose} className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary">
            <X size={16} />
          </button>
        </div>
        <div className="px-4 py-2 text-xs text-tx-tertiary truncate border-b border-app-border">
          {isBulk
            ? t('noteList.selectedCount', { count })
            : (noteTitle || t('common.untitledNote'))}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <div className="p-2">
            {tree.map((nb) => (
              <NotebookTreeItem
                key={nb.id}
                notebook={nb}
                depth={0}
                selectedId={selectedId}
                currentNotebookId={currentNotebookId}
                onSelect={setSelectedId}
              />
            ))}
            {tree.length === 0 && (
              <p className="text-xs text-tx-tertiary text-center py-4">{t('noteList.noNotebooks')}</p>
            )}
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-app-border">
          <Button variant="ghost" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            size="sm"
            disabled={!selectedId || selectedId === currentNotebookId}
            onClick={() => selectedId && onMove(selectedId)}
            className="bg-accent-primary text-white hover:bg-accent-primary/90 disabled:opacity-40"
          >
            {t('noteList.moveButton')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ===== AI 批量归类确认面板 =====
 * 用途：批量 "AI 归类" 按钮扫描出建议后，弹此面板让用户人工确认是否执行移动。
 * 设计要点：
 *   - 只读展示「笔记标题 → 目标笔记本（置信度）」；原笔记本也标出，方便对照；
 *   - 每行一个 checkbox，默认全部勾选；支持一键全选/取消；
 *   - 点"确认移动"才真的调接口，点"取消"丢弃整个计划；
 *   - plan=null 时不渲染，避免空弹窗。
 */
function AiClassifyConfirmModal({
  plan,
  onCancel,
  onToggle,
  onToggleAll,
  onConfirm,
}: {
  plan: Array<{
    noteId: string;
    noteTitle: string;
    fromNotebookName: string;
    toNotebookName: string;
    toPath?: string;
    confidence: number;
    checked: boolean;
  }> | null;
  onCancel: () => void;
  onToggle: (noteId: string) => void;
  onToggleAll: (checked: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  if (!plan) return null;
  const checkedCount = plan.filter((p) => p.checked).length;
  const allChecked = checkedCount === plan.length;
  // ESC 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm" onClick={onCancel}>
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ duration: 0.15 }}
        className="w-full max-w-lg max-h-[80vh] flex flex-col bg-app-surface rounded-xl shadow-2xl border border-app-border overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="px-4 py-3 border-b border-app-border flex items-center gap-2">
          <Sparkles size={16} className="text-violet-500" />
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold text-tx-primary">
              {t('noteList.bulkAiClassifyConfirmTitle') || "AI 归类建议确认"}
            </div>
            <div className="text-[11px] text-tx-tertiary mt-0.5">
              {t('noteList.bulkAiClassifyConfirmSubtitle', { count: plan.length })
                || `共 ${plan.length} 条建议，取消勾选即可跳过，点击确认后才会移动`}
            </div>
          </div>
          <button
            className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary"
            onClick={onCancel}
            aria-label="close"
          >
            <X size={16} />
          </button>
        </div>

        {/* 全选行 */}
        <div className="px-4 py-2 border-b border-app-border flex items-center gap-2 bg-app-subtle/50">
          <input
            type="checkbox"
            checked={allChecked}
            // indeterminate 只能通过 ref 设置；这里简化不做三态视觉，功能上 toggleAll 够用
            onChange={(e) => onToggleAll(e.target.checked)}
            className="cursor-pointer"
          />
          <span className="text-xs text-tx-secondary">
            {allChecked
              ? (t('noteList.bulkAiClassifyUnselectAll') || "取消全选")
              : (t('noteList.bulkAiClassifySelectAll') || "全选")}
          </span>
          <span className="ml-auto text-[11px] text-tx-tertiary tabular-nums">
            {checkedCount}/{plan.length}
          </span>
        </div>

        {/* 列表 */}
        <div className="flex-1 overflow-auto">
          {plan.map((item) => (
            <label
              key={item.noteId}
              className="flex items-start gap-2 px-4 py-2.5 border-b border-app-border/50 hover:bg-app-hover cursor-pointer"
            >
              <input
                type="checkbox"
                checked={item.checked}
                onChange={() => onToggle(item.noteId)}
                className="mt-0.5 cursor-pointer"
              />
              <div className="flex-1 min-w-0">
                <div className="text-[13px] text-tx-primary truncate">
                  {item.noteTitle}
                </div>
                <div className="text-[11px] text-tx-tertiary mt-0.5 flex items-center gap-1 flex-wrap">
                  <span className="truncate max-w-[40%]">{item.fromNotebookName}</span>
                  <ChevronRight size={10} className="shrink-0 text-tx-tertiary/70" />
                  <span className="text-violet-600 dark:text-violet-400 truncate max-w-[45%]" title={item.toPath || item.toNotebookName}>
                    {item.toPath || item.toNotebookName}
                  </span>
                  <span className="ml-auto tabular-nums text-tx-tertiary">
                    {(item.confidence * 100).toFixed(0)}%
                  </span>
                </div>
              </div>
            </label>
          ))}
        </div>

        {/* 底部操作栏 */}
        <div className="px-4 py-3 border-t border-app-border flex items-center gap-2 justify-end">
          <button
            className="px-3 py-1.5 text-xs rounded-md text-tx-secondary hover:bg-app-hover"
            onClick={onCancel}
          >
            {t('common.cancel') || "取消"}
          </button>
          <button
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            onClick={onConfirm}
            disabled={checkedCount === 0}
          >
            {t('noteList.bulkAiClassifyConfirmMove', { count: checkedCount })
              || `确认移动 (${checkedCount})`}
          </button>
        </div>
      </motion.div>
    </div>,
    document.body,
  );
}

/* ===== 新建笔记时选择笔记本 ===== */
function NotebookPickerModal({
  isOpen, notebooks, onPick, onClose,
}: {
  isOpen: boolean; notebooks: Notebook[];
  onPick: (notebookId: string) => void; onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { t } = useTranslation();
  const tree = buildNotebookTree(notebooks);

  useEffect(() => {
    if (isOpen) setSelectedId(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-[360px] mx-4 max-h-[80vh] bg-app-elevated border border-app-border rounded-xl shadow-2xl flex flex-col overflow-hidden"
        style={{ animation: "contextMenuIn 0.15s ease-out" }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-app-border">
          <div className="flex items-center gap-2 min-w-0">
            <Folder size={16} className="text-accent-primary shrink-0" />
            <span className="text-sm font-medium text-tx-primary truncate">{t('common.selectNotebook')}</span>
          </div>
          <button onClick={onClose} className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary">
            <X size={16} />
          </button>
        </div>
        <div className="px-4 py-2 text-xs text-tx-tertiary border-b border-app-border">
          {t('common.selectNotebookHint')}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <div className="p-2">
            {tree.map((nb) => (
              <NotebookTreeItem
                key={nb.id}
                notebook={nb}
                depth={0}
                selectedId={selectedId}
                currentNotebookId=""
                onSelect={setSelectedId}
              />
            ))}
            {tree.length === 0 && (
              <p className="text-xs text-tx-tertiary text-center py-4">{t('noteList.noNotebooks')}</p>
            )}
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-app-border">
          <Button variant="ghost" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            size="sm"
            disabled={!selectedId}
            onClick={() => selectedId && onPick(selectedId)}
            className="bg-accent-primary text-white hover:bg-accent-primary/90 disabled:opacity-40"
          >
            {t('common.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ===== 迷你日历筛选器 =====
 * dateCounts：每个日期（YYYY-MM-DD）对应当天的笔记数量。
 *   - 由父组件根据**不含 dateFilter** 的笔记列表聚合传入，这样切日期筛选
 *     不会把日历徽章也过滤到只剩当天；
 *   - 未传或某日期无命中则不显示徽章，避免 0 挤占格子。
 */
function MiniCalendarFilter({
  selectedDate,
  onSelect,
  onClear,
  dateCounts,
}: {
  selectedDate: string | null; // YYYY-MM-DD
  onSelect: (date: string) => void;
  onClear: () => void;
  dateCounts?: Record<string, number>;
}) {
  const { t } = useTranslation();
  const today = new Date();
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth()); // 0-based

  const weekDays = [
    t("noteList.weekSun"),
    t("noteList.weekMon"),
    t("noteList.weekTue"),
    t("noteList.weekWed"),
    t("noteList.weekThu"),
    t("noteList.weekFri"),
    t("noteList.weekSat"),
  ];

  // 构建日历格子
  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();

  const cells: { day: number; current: boolean; dateStr: string }[] = [];

  // 上月补齐
  for (let i = firstDay - 1; i >= 0; i--) {
    const d = prevMonthDays - i;
    const m = viewMonth === 0 ? 12 : viewMonth;
    const y = viewMonth === 0 ? viewYear - 1 : viewYear;
    cells.push({ day: d, current: false, dateStr: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` });
  }
  // 当月
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      day: d,
      current: true,
      dateStr: `${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
    });
  }
  // 下月补齐到 42 或至少填满最后一行
  const remaining = 7 - (cells.length % 7);
  if (remaining < 7) {
    for (let d = 1; d <= remaining; d++) {
      const m = viewMonth === 11 ? 1 : viewMonth + 2;
      const y = viewMonth === 11 ? viewYear + 1 : viewYear;
      cells.push({ day: d, current: false, dateStr: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` });
    }
  }

  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const prevMonth = () => {
    if (viewMonth === 0) { setViewYear(viewYear - 1); setViewMonth(11); }
    else setViewMonth(viewMonth - 1);
  };
  const nextMonth = () => {
    if (viewMonth === 11) { setViewYear(viewYear + 1); setViewMonth(0); }
    else setViewMonth(viewMonth + 1);
  };
  const goToday = () => {
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
  };

  return (
    <div className="px-3 py-2 select-none">
      <p className="mb-1 text-xs font-medium text-tx-secondary">{t("noteList.calendarTitle")}</p>
      <p className="mb-2 text-[10px] text-tx-tertiary">{t("noteList.calendarSubtitle")}</p>
      {/* 月份导航 */}
      <div className="flex items-center justify-between mb-2">
        <button onClick={prevMonth} className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary">
          <ChevronLeft size={14} />
        </button>
        <button onClick={goToday} className="text-xs font-medium text-tx-secondary hover:text-tx-primary transition-colors">
          {viewYear}{t("noteList.calendarYear")}{viewMonth + 1}{t("noteList.calendarMonth")}
        </button>
        <button onClick={nextMonth} className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary">
          <ChevronRight size={14} />
        </button>
      </div>

      {/* 星期头 */}
      <div className="grid grid-cols-7 mb-1">
        {weekDays.map((wd) => (
          <div key={wd} className="text-center text-[10px] text-tx-tertiary py-0.5">{wd}</div>
        ))}
      </div>

      {/* 日期格子 */}
      <div className="grid grid-cols-7">
        {cells.map(({ day, current, dateStr }, idx) => {
          const isToday = dateStr === todayStr;
          const isSelected = dateStr === selectedDate;
          // 当日笔记数量（仅在 current 月内显示徽章；非当月格子保持简洁）
          const count = current ? (dateCounts?.[dateStr] || 0) : 0;
          return (
            <button
              key={idx}
              aria-label={dateStr}
              onClick={() => {
                if (isSelected) onClear();
                else onSelect(dateStr);
              }}
              className={cn(
                // 高度从 h-7 增到 h-9，给底部数量徽章留位置
                "h-9 text-[11px] rounded-md transition-all flex flex-col items-center justify-center gap-0.5",
                !current && "text-tx-tertiary/40",
                current && !isSelected && !isToday && "text-tx-secondary hover:bg-app-hover",
                isToday && !isSelected && "text-accent-primary font-bold",
                isSelected && "bg-accent-primary text-white font-medium shadow-sm"
              )}
            >
              <span className="leading-none">{day}</span>
              {/* 数量徽章：
                  - 仅当当月、count>0 时显示；
                  - 未选中：用 accent 主色（半透明）小圆点风格数字；
                  - 选中：白底蓝字反转，避免在蓝色高亮上看不清。 */}
              {count > 0 && (
                <span
                  className={cn(
                    "text-[8px] leading-none px-1 min-w-[12px] h-3 rounded-full inline-flex items-center justify-center tabular-nums font-medium",
                    isSelected
                      ? "bg-white/90 text-accent-primary"
                      : "bg-accent-primary/15 text-accent-primary"
                  )}
                >
                  {count > 99 ? "99+" : count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 已选日期提示 + 清除 */}
      {selectedDate && (
        <div className="flex items-center justify-between mt-2 pt-2 border-t border-app-border/50">
          <span className="text-[10px] text-tx-tertiary">
            {t("noteList.filterDate")}: {selectedDate}
          </span>
          <button
            onClick={onClear}
            className="text-[10px] text-accent-primary hover:text-accent-primary/80 transition-colors"
          >
            {t("noteList.clearFilter")}
          </button>
        </div>
      )}
    </div>
  );
}

/* ===== P6: 下拉刷新组件 ===== */
function findPullRefreshScrollViewport(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null;
  const explicitViewport =
    container.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]") ||
    container.querySelector<HTMLElement>('[data-note-list-scroll-viewport="virtual"]');
  if (explicitViewport) return explicitViewport;

  const candidates = Array.from(container.querySelectorAll<HTMLElement>("*"));
  return candidates.find((element) => {
    const overflowY = window.getComputedStyle(element).overflowY;
    return overflowY === "auto" || overflowY === "scroll";
  }) || null;
}

export function PullToRefresh({
  onRefresh,
  disabled = false,
  children,
}: {
  onRefresh: () => Promise<void>;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pulling, setPulling] = useState(false);
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const touchStartY = useRef(0);
  const isAtTop = useRef(false);
  const { t } = useTranslation();

  const THRESHOLD = 70; // 触发刷新的下拉距离
  const MAX_PULL = 120; // 最大下拉距离

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (disabled || refreshing) return;
    const scrollContainer = findPullRefreshScrollViewport(containerRef.current);
    isAtTop.current = !scrollContainer || scrollContainer.scrollTop <= 0;
    if (isAtTop.current) {
      touchStartY.current = e.touches[0].clientY;
    }
  }, [disabled, refreshing]);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (disabled || !isAtTop.current || refreshing) return;
    const deltaY = e.touches[0].clientY - touchStartY.current;
    if (deltaY > 0) {
      // 应用阻尼效果：越往下拉越难拉
      const dampedDistance = Math.min(MAX_PULL, deltaY * 0.45);
      setPullDistance(dampedDistance);
      setPulling(true);
    } else {
      setPulling(false);
      setPullDistance(0);
    }
  }, [disabled, refreshing]);

  const handleTouchEnd = useCallback(async () => {
    if (!pulling) return;

    if (pullDistance >= THRESHOLD) {
      setRefreshing(true);
      setPullDistance(THRESHOLD * 0.6); // 刷新时保持一定偏移显示 loading
      try {
        await onRefresh();
      } catch {
        // 刷新失败由调用方或后续同步兜底处理，这里只负责结束下拉状态。
      } finally {
        setRefreshing(false);
      }
    }

    setPulling(false);
    setPullDistance(0);
  }, [pulling, pullDistance, onRefresh]);

  return (
    <div
      ref={containerRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className="relative flex-1 flex flex-col overflow-hidden"
    >
      {/* 下拉刷新指示器 */}
      <div
        className="absolute top-0 left-0 right-0 flex items-center justify-center z-10 pointer-events-none transition-opacity"
        style={{
          height: `${Math.max(pullDistance, 0)}px`,
          opacity: pullDistance > 10 ? 1 : 0,
        }}
      >
        <div className="flex items-center gap-2 text-tx-tertiary">
          <RefreshCw
            size={16}
            className={cn(
              "transition-transform",
              refreshing && "animate-spin",
              pullDistance >= THRESHOLD && !refreshing && "text-accent-primary"
            )}
            style={{
              transform: refreshing
                ? undefined
                : `rotate(${Math.min(pullDistance / THRESHOLD, 1) * 360}deg)`,
            }}
          />
          <span className="text-xs">
            {refreshing
              ? t("noteList.refreshing") || "刷新中..."
              : pullDistance >= THRESHOLD
              ? t("noteList.releaseToRefresh") || "释放刷新"
              : t("noteList.pullToRefresh") || "下拉刷新"}
          </span>
        </div>
      </div>

      {/* 内容区域 */}
      <div
        className="flex-1 flex flex-col min-h-0 transition-transform"
        style={{
          transform: pullDistance > 0 ? `translateY(${pullDistance}px)` : undefined,
          transition: pulling ? "none" : "transform 0.3s ease-out",
        }}
      >
        {children}
      </div>
    </div>
  );
}


// 这里刻意不用 React.forwardRef：framer-motion v12 的 <AnimatePresence> 内部
// PopChild 会通过 `child.ref` 读取子元素 ref 转交给自己的 wrapper，而 React 18.3
// 起把 `ref` 视为非普通 prop，访问会触发
//   `Warning: ref is not a prop. Trying to access it will result in undefined`。
// 解决方案：把 ref 改成普通 prop（cardRef），由组件内部直接挂到 motion.div 上，
// PopChild 检测到 child 没有 ref 属性时就跳过转发路径，警告也就消失了。
export const NoteCard = React.memo(function NoteCard({
  note, isActive, onClick, onContextMenu, isContextTarget, isShared, isSelected,
  draggable, onDragStart, onDragOver, onDragEnd, onDrop, isDragOver, dropZone,
  showTouchDragHandle = false, isTouchDragging = false,
  onDragHandleTouchStart, onDragHandleTouchMove, onDragHandleTouchEnd, onDragHandleTouchCancel,
  cardRef, searchQuery,
  showNoteTime, showDivider = false, notebookLabel, notebookPath, parentIsDocument = false, dragHint, titleOnly = false,
  sidebarTextStyle, rowHeight,
  animateEnter = true, layoutDependency,
}: {
  /** 虚拟列表滚动时会反复挂载行，进入淡入会造成闪烁，虚拟行传 false。 */
  animateEnter?: boolean;
  /**
   * 列表布局签名。传入后启用位置布局动画：插入 / 删除 / 置顶等重排时卡片沿弹簧滑到新位置；
   * 签名不变的重渲染（自动保存、实时刷新）不做任何布局测量。
   */
  layoutDependency?: string;
  rowHeight?: number;
  note: NoteListItem; isActive: boolean; onClick: (e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  isContextTarget: boolean;
  isShared?: boolean;
  isSelected?: boolean;
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent) => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragEnd?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  isDragOver?: boolean;
  dropZone?: NoteDropZone | null;
  showTouchDragHandle?: boolean;
  isTouchDragging?: boolean;
  onDragHandleTouchStart?: (e: React.TouchEvent) => void;
  onDragHandleTouchMove?: (e: React.TouchEvent) => void;
  onDragHandleTouchEnd?: (e: React.TouchEvent) => void;
  onDragHandleTouchCancel?: (e: React.TouchEvent) => void;
  cardRef?: (el: HTMLDivElement | null) => void;
  searchQuery?: string;
  showNoteTime?: boolean;
  showDivider?: boolean;
  notebookLabel?: string;
  notebookPath?: string;
  parentIsDocument?: boolean;
  titleOnly?: boolean;
  dragHint?: string;
  sidebarTextStyle: SidebarTextStyle;
}) {
  const classicText = sidebarTextStyle === "classic";
  const { t } = useTranslation();
  const isSearchResult = !!searchQuery;
  const compactTitleOnly = titleOnly && !isSearchResult;
  const preview = isSearchResult
    ? (note.snippetHtml || note.contentText || "").replace(/\s+/g, " ").trim()
    : noteListPreview(note.contentText || "", { mindmap: t("noteList.mindmapPreview"), diagram: t("noteList.diagramPreview") });
  // 工作区保留创建者提示，使用图标和 tooltip，避免挤占目录与时间。
  const showCreator =
    !!note.creatorName && getCurrentWorkspace() !== "personal";

  return (
    <motion.div
      ref={cardRef}
      data-note-list-card
      data-note-list-note-id={note.id}
      style={{ minHeight: (rowHeight ?? noteListRowHeight(titleOnly, searchQuery)) - 4 }}
      // 仅做轻量淡入。早期版本用了 y:4 → y:0 的位移，会造成切换笔记本时
      // 整列卡片"先在面板底部出现再上移"的错觉（尤其当 list 项很少、
      // 列表内容贴近底部时尤为明显）。这里去掉 y 位移，让卡片就地淡入。
      initial={animateEnter ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      layout={layoutDependency !== undefined ? "position" : undefined}
      layoutDependency={layoutDependency}
      transition={{ duration: 0.12, ease: "easeOut", layout: MOTION_SPRING.layout }}
      onClick={onClick}
      onContextMenu={onContextMenu}
      // motion.div consumes onDragStart/onDragEnd as Framer Motion gesture
      // props, so native HTML5 drag events must live on a plain DOM element.
      className={cn(
        // 只过渡颜色与阴影：transition-all 会把 framer 写入的 transform / opacity 再平滑一遍，布局动画会拖影。
        "relative flex flex-row items-stretch w-full min-w-0 max-w-full rounded-lg cursor-pointer border transition-[color,background-color,border-color,box-shadow] duration-fast ease-standard group overflow-hidden",
        isSelected
          ? "bg-accent-primary/10 border-accent-primary/40 shadow-sm"
          : isActive
          ? "bg-app-active border-accent-primary/30 shadow-sm"
          : isContextTarget
          ? "bg-app-hover border-accent-primary/20"
          : showDivider
          ? "bg-transparent border-x-transparent border-t-transparent border-b-app-border/70 hover:bg-app-hover"
          : "bg-transparent border-transparent hover:bg-app-hover",
        isTouchDragging && "opacity-60 ring-1 ring-inset ring-accent-primary/40 bg-accent-primary/5",
        isDragOver && !dropZone && "border-accent-primary/50 bg-accent-primary/5",
        isDragOver && dropZone === "before" && "before:absolute before:inset-x-0 before:top-0 before:z-10 before:h-0.5 before:bg-accent-primary",
        isDragOver && dropZone === "after" && "after:absolute after:inset-x-0 after:bottom-0 after:z-10 after:h-0.5 after:bg-accent-primary",
      )}
      data-note-list-divider={showDivider ? "on" : "off"}
      data-note-touch-dragging={isTouchDragging ? "true" : undefined}
      data-note-drop-zone={isDragOver && dropZone ? dropZone : undefined}
    >
      {/* 左侧彩色指示条 */}
      <div className={cn(
        "absolute left-0 top-0 bottom-0 w-[3px] rounded-l-lg transition-colors",
        isSelected
          ? "bg-accent-primary"
          : isActive
          ? "bg-accent-primary"
          : note.isFavorite === 1
          ? "bg-amber-400"
          : note.isPinned === 1
          ? "bg-accent-primary/50"
          : "bg-transparent group-hover:bg-app-border"
      )} />

      <div
        className="flex-1 flex flex-col justify-center pl-3 pr-2.5 py-1.5 min-w-0"
        draggable={draggable}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDrop={onDrop}
        data-note-native-drag-surface={draggable ? "enabled" : "disabled"}
      >
        {/* 标题行 + 状态图标 */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          {draggable && <span
            title={dragHint}
            className="absolute left-0 top-2 inline-flex text-tx-tertiary opacity-0 group-hover:opacity-70 transition-opacity cursor-grab active:cursor-grabbing"
            aria-hidden="true"
          >
            <GripVertical size={12} />
          </span>}
          <NoteColorMarkDot value={note.colorMark} title={note.colorMark ? t(`note.colorMark.${note.colorMark}`) : undefined} />
          <h3 className={cn(
            // 标题强制单行：这里**故意**不用 `truncate`（white-space: nowrap）。
            // 历史踩坑：`truncate` 在 flex item 里偶发被外层富文本/prose 全局样式覆盖
            // （某些主题会把 h3 的 white-space 重置为 normal），导致超长英文+空格的标题
            // 仍然在空格处折行变成 2 行，把后面的 line-clamp-2 预览挤成只剩 1 行。
            // 改用 line-clamp-1：基于 -webkit-box 实现，不依赖 nowrap，对 flex 容器
            // 和 CJK/英文/空格混排都稳定，并自带省略号。
            // break-all：兜底——遇到极长不可断词（连续超长英文/无空格 URL）也强制裁断，
            // 不让一行的"内容宽度"超过容器，导致 flex 容器再被撑变形。
            "note-card-title text-sm leading-normal font-medium line-clamp-1 break-all flex-1 min-w-0",
            classicText ? (isActive ? "text-tx-primary" : "text-tx-secondary group-hover:text-tx-primary") : "text-tx-primary"
          )} title={note.title || t('common.untitledNote')}>
            {searchQuery && note.titleHtml ? (
              <span dangerouslySetInnerHTML={{ __html: sanitizeSearchHtml(note.titleHtml) }} />
            ) : searchQuery ? (
              <span>{highlightTextNode(note.title || t('common.untitledNote'), searchQuery)}</span>
            ) : (
              note.title || t('common.untitledNote')
            )}
          </h3>
          <div className="flex items-center gap-1 shrink-0">
            {(() => {
              const visual = NOTE_VISUAL_META[resolveNoteVisualKind(note)];
              const Icon = visual.Icon;
              const label = t(visual.labelKey, { defaultValue: visual.defaultLabel });
              return (
                <span className={visual.className} title={label} aria-label={label}>
                  <Icon size={12} />
                </span>
              );
            })()}
            {isShared && <Share2 size={11} className="text-emerald-500" />}
            {note.isLocked === 1 && <Lock size={11} className="text-orange-500" />}
            {note.isPinned === 1 && <Pin size={11} className="text-accent-primary" />}
            {note.isFavorite === 1 && <Star size={11} className="text-amber-400 fill-amber-400" />}
          </div>
        </div>

        {/* 内容预览
            折行策略：
            - 用 break-words 而非 break-all：CJK 默认就能在任意字符间折行，
              break-all 会让英文也按字符硬切，反而更难读；break-words 只在
              "整行装不下的长不可断词"时才强制打破，对中英混排最友好。
            - overflow-wrap-anywhere 避免极长 URL 撑破容器。 */}
        {!compactTitleOnly && preview && (
          searchQuery ? (
            <div className="mt-1.5">
              {/* 命中字段提示 */}
              {note.matchedField && note.matchedField !== "title+content" && (
                <div className="flex items-center gap-1 mb-1">
                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-accent-primary/10 text-accent-primary">
                    {note.matchedField === "title" ? t('noteList.matchedTitle') : t('noteList.matchedContent')}
                  </span>
                </div>
              )}
              <p className={cn("note-card-preview line-clamp-2 break-words [overflow-wrap:anywhere]", classicText ? "text-xs text-tx-tertiary" : "text-[13px] text-tx-secondary", "leading-normal")} dangerouslySetInnerHTML={{ __html: sanitizeSearchHtml(preview) }} />
            </div>
          ) : (
            <p className={cn("note-card-preview mt-1 line-clamp-1 break-words [overflow-wrap:anywhere]", classicText ? "text-xs text-tx-tertiary" : "text-[13px] text-tx-secondary", "leading-snug")}>{preview}</p>
          )
        )}

        {!compactTitleOnly && (showNoteTime || notebookLabel || showCreator) && (
          <div className={cn("note-card-metadata flex min-w-0 items-center gap-2 mt-auto", classicText ? "text-[10px] text-tx-tertiary" : "text-xs text-tx-secondary", "leading-snug")}>
            {notebookLabel && (
              <span className="flex flex-1 min-w-0 items-center gap-1 text-tx-tertiary" title={notebookPath || notebookLabel}>
                {parentIsDocument ? <FileText size={10} className="shrink-0" /> : <Folder size={10} className="shrink-0" />}
                <span className="truncate">
                  {isSearchResult && searchQuery ? highlightTextNode(notebookLabel, searchQuery) : notebookLabel}
                </span>
              </span>
            )}
            {showCreator && <span className="shrink-0" title={t('common.createdBy', { name: note.creatorName })} aria-label={t('common.createdBy', { name: note.creatorName })}><UserIcon size={11} /></span>}
            {showNoteTime && (
              <span className="flex shrink-0 items-center gap-1 ml-auto" title={note.updatedAt}>
                <Clock size={10} />
                <span>{formatTime(note.updatedAt, t)}</span>
              </span>
            )}
          </div>
        )}
      </div>

      {showTouchDragHandle && note.isLocked !== 1 && (
        <button
          type="button"
          data-note-touch-drag-handle=""
          aria-label={t("noteList.dragHandleAria")}
          title={t("noteList.dragHandleAria")}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onTouchStart={onDragHandleTouchStart}
          onTouchMove={onDragHandleTouchMove}
          onTouchEnd={onDragHandleTouchEnd}
          onTouchCancel={onDragHandleTouchCancel}
          className={cn(
            "flex w-10 shrink-0 items-center justify-center border-l border-app-border/50 text-tx-tertiary touch-none select-none transition-colors active:bg-accent-primary/15 active:text-accent-primary",
            isTouchDragging && "bg-accent-primary/15 text-accent-primary",
          )}
        >
          <GripVertical size={16} aria-hidden="true" />
        </button>
      )}
    </motion.div>
  );
});
NoteCard.displayName = "NoteCard";

/* ===== 虚拟滚动笔记列表 ===== */
const OVERSCAN = 8; // 上下额外渲染的条目数

export function VirtualNoteList({
  notes,
  scrollScopeKey,
  activeNoteId,
  menuState,
  sharedNoteIds,
  selectedIds,
  onSelectNote,
  onContextMenu,
  useHtmlNoteDragging,
  showTouchDragHandle,
  dragNoteId,
  dragOverNoteId,
  dragDropZone,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDrop,
  onDragHandleTouchStart,
  onDragHandleTouchMove,
  onDragHandleTouchEnd,
  onDragHandleTouchCancel,
  noteCardRefs,
  searchQuery,
  showNoteTime,
  showDividers,
  showNotebookLabel,
  notebookLabels,
  noteParentMetaMap,
  resolveParentLabel,
  dragHint,
  sidebarTextStyle,
  titleOnly = false,
  revealNoteId,
  onNoteRevealed,
  timeBucketLabels,
  onNearEnd,
}: {
  notes: NoteListItem[];
  scrollScopeKey: string;
  activeNoteId: string | undefined;
  menuState: { isOpen: boolean; targetId: string | null };
  sharedNoteIds: Set<string>;
  selectedIds: Set<string>;
  onSelectNote: (noteId: string, e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent, noteId: string) => void;
  useHtmlNoteDragging?: boolean;
  showTouchDragHandle?: boolean;
  dragNoteId?: string | null;
  dragOverNoteId?: string | null;
  dragDropZone?: NoteDropZone | null;
  onDragStart?: (e: React.DragEvent, noteId: string) => void;
  onDragOver?: (e: React.DragEvent, noteId: string) => void;
  onDragEnd?: () => void;
  onDrop?: (e: React.DragEvent, noteId: string) => void;
  onDragHandleTouchStart?: (noteId: string, e: React.TouchEvent) => void;
  onDragHandleTouchMove?: (e: React.TouchEvent) => void;
  onDragHandleTouchEnd?: (e: React.TouchEvent) => void;
  onDragHandleTouchCancel?: (e: React.TouchEvent) => void;
  noteCardRefs?: React.MutableRefObject<Map<string, HTMLDivElement>>;
  searchQuery?: string;
  showNoteTime?: boolean;
  showDividers?: boolean;
  showNotebookLabel?: boolean;
  notebookLabels?: Map<string, { text: string; path: string }>;
  noteParentMetaMap?: Map<string, NoteParentDisplayMeta>;
  resolveParentLabel?: (note: NoteListItem) => { label?: string; path?: string; parentIsDocument?: boolean };
  dragHint?: string;
  sidebarTextStyle: SidebarTextStyle;
  titleOnly?: boolean;
  revealNoteId?: string | null;
  onNoteRevealed?: (noteId: string) => void;
  timeBucketLabels?: Record<RecentTimeBucketId, string>;
  onNearEnd?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(600);
  const textMeasureRef = useRef<HTMLSpanElement>(null);
  const [textScale, setTextScale] = useState(1);

  // 只在列表语义 scope 真正变化时复位。自动保存、realtime、后台同步、
  // notesRefreshToken 等同 scope 刷新会替换 notes 引用，但不能打断用户浏览位置。
  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = 0;
    }
    setScrollTop(0);
  }, [scrollScopeKey]);

  // 监听容器尺寸变化
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const textMeasure = textMeasureRef.current;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === textMeasure) {
          // 14px × 1.5 at the default size. Measure layout rather than device pixels:
          // Android text zoom can enlarge glyphs without enlarging fixed px boxes.
          setTextScale(Math.max(1, entry.contentRect.height / 21));
        } else {
          setContainerHeight(entry.contentRect.height);
        }
      }
    });
    observer.observe(container);
    if (textMeasure) observer.observe(textMeasure);
    setContainerHeight(container.clientHeight);
    return () => observer.disconnect();
  }, []);

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const itemHeight = noteListRowHeight(titleOnly, searchQuery, textScale);
  const totalHeight = notes.length * itemHeight;
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // 切到仅标题或列表变短后，旧 scrollTop 可能落到新的总高度之外。
    const nextTop = Math.min(container.scrollTop, Math.max(0, totalHeight - container.clientHeight));
    container.scrollTop = nextTop;
    setScrollTop(nextTop);
  }, [totalHeight]);
  useEffect(() => {
    if (!revealNoteId) return;
    const container = containerRef.current;
    const index = notes.findIndex((note) => note.id === revealNoteId);
    if (!container || index < 0) return;
    const top = index * itemHeight;
    const bottom = top + itemHeight;
    const height = container.clientHeight || containerHeight;
    const nextTop = top < container.scrollTop
      ? top
      : bottom > container.scrollTop + height
        ? Math.max(0, bottom - height)
        : container.scrollTop;
    container.scrollTop = nextTop;
    setScrollTop(nextTop);
    onNoteRevealed?.(revealNoteId);
  }, [containerHeight, itemHeight, notes, onNoteRevealed, revealNoteId]);
  const startIndex = Math.max(0, Math.floor(scrollTop / itemHeight) - OVERSCAN);
  const endIndex = Math.min(notes.length, Math.ceil((scrollTop + containerHeight) / itemHeight) + OVERSCAN);
  useEffect(() => {
    if (endIndex >= notes.length - 12) onNearEnd?.();
  }, [endIndex, notes.length, onNearEnd]);
  const visibleNotes = notes.slice(startIndex, endIndex);
  const offsetY = startIndex * itemHeight;
  const topVisibleIndex = Math.max(0, Math.min(notes.length - 1, Math.floor(scrollTop / itemHeight)));
  const currentTimeBucketLabel = timeBucketLabels && notes[topVisibleIndex]
    ? timeBucketLabels[classifyRecentTimeBucket(notes[topVisibleIndex].updatedAt)]
    : null;

  return (
    <div
      ref={containerRef}
      data-note-list-scroll-viewport="virtual"
      className="relative flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden"
      onScroll={handleScroll}
    >
      {currentTimeBucketLabel && (
        <div
          data-virtual-time-bucket=""
          className="sticky top-0 z-10 flex items-center justify-between border-b border-app-border/50 bg-app-surface/95 px-3 py-1 text-[11px] font-medium text-tx-tertiary backdrop-blur-sm"
        >
          <span>{currentTimeBucketLabel}</span>
        </div>
      )}
      <div style={{ height: totalHeight, position: "relative" }}>
        <span ref={textMeasureRef} aria-hidden="true" className="absolute invisible pointer-events-none text-sm leading-normal">字</span>
        <div className="px-2 space-y-1" style={{ position: "absolute", top: offsetY, left: 0, right: 0 }}>
          {visibleNotes.map((note, visibleIndex) => {
            const resolvedParent = resolveParentLabel
              ? resolveParentLabel(note)
              : {
                label: showNotebookLabel ? (noteParentMetaMap?.get(note.id)?.label ?? notebookLabels?.get(note.notebookId)?.text) : undefined,
                path: showNotebookLabel ? (noteParentMetaMap?.get(note.id)?.path ?? notebookLabels?.get(note.notebookId)?.path) : undefined,
                parentIsDocument: showNotebookLabel ? Boolean(noteParentMetaMap?.get(note.id)?.parentIsDocument) : false,
              };
            return (
            <NoteCard
              key={note.id}
              cardRef={(el) => {
                if (el) noteCardRefs?.current.set(note.id, el);
                else noteCardRefs?.current.delete(note.id);
              }}
              // 滚动进入视窗的行是“复用的窗口”，不是新内容，不做进入淡入。
              animateEnter={false}
              note={note}
              rowHeight={itemHeight}
              sidebarTextStyle={sidebarTextStyle}
              isActive={activeNoteId === note.id}
              isContextTarget={menuState.isOpen && menuState.targetId === note.id}
              isShared={sharedNoteIds.has(note.id)}
              isSelected={selectedIds.has(note.id)}
              onClick={(e) => onSelectNote(note.id, e)}
              onContextMenu={(e) => onContextMenu(e, note.id)}
              draggable={useHtmlNoteDragging}
              onDragStart={(e) => onDragStart?.(e, note.id)}
              onDragOver={(e) => onDragOver?.(e, note.id)}
              onDragEnd={() => onDragEnd?.()}
              onDrop={(e) => onDrop?.(e, note.id)}
              isDragOver={dragOverNoteId === note.id}
              dropZone={dragOverNoteId === note.id ? dragDropZone : null}
              showTouchDragHandle={showTouchDragHandle}
              isTouchDragging={showTouchDragHandle && dragNoteId === note.id}
              onDragHandleTouchStart={(e) => onDragHandleTouchStart?.(note.id, e)}
              onDragHandleTouchMove={onDragHandleTouchMove}
              onDragHandleTouchEnd={onDragHandleTouchEnd}
              onDragHandleTouchCancel={onDragHandleTouchCancel}
              searchQuery={searchQuery}
              showNoteTime={showNoteTime}
              showDivider={!!showDividers && startIndex + visibleIndex < notes.length - 1}
              titleOnly={titleOnly}
              notebookLabel={resolvedParent.label}
              notebookPath={resolvedParent.path}
              parentIsDocument={resolvedParent.parentIsDocument}
              dragHint={dragHint}
            />
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default function NoteList({ directorySearchActive = false }: { directorySearchActive?: boolean } = {}) {
  useAppTimeZone();
  const { state } = useApp();
  const actions = useAppActions();
  const aiAvailable = useAIConnectionAvailable();
  const [sidebarTextStyle] = useSidebarTextStyle();
  const [layoutMode, setLayoutMode] = useState<NoteWorkspaceLayoutMode>(() =>
    loadNoteWorkspaceLayoutMode(state.noteListCollapsed),
  );
  const [desktopFolderNavigationSurface, setDesktopFolderNavigationSurface] = useState(() =>
    typeof window === "undefined" ? true : window.matchMedia("(min-width: 840px)").matches,
  );
  const [folderScopeMode, setFolderScopeMode] = useState<ThreeColumnFolderScopeMode>(
    loadThreeColumnFolderScopeMode,
  );
  const { nodes: folderTreeNodes } = useKnowledgeTreeReload(
    "list", !isMobileLocalMode(), undefined, state.folderTreeRefreshToken,
  );
  const [unlockedFolderIds, setUnlockedFolderIds] = useState<Set<string>>(
    loadUnlockedFolderIds,
  );
  const [folderPasswordSessionRevision, setFolderPasswordSessionRevision] = useState(0);

  useEffect(() => {
    const onLayoutChanged = (event: Event) => {
      const mode = (event as CustomEvent<NoteWorkspaceLayoutMode>).detail;
      if (mode === "standard" || mode === "three-column") setLayoutMode(mode);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === NOTE_WORKSPACE_LAYOUT_STORAGE_KEY) {
        setLayoutMode(loadNoteWorkspaceLayoutMode(state.noteListCollapsed));
      }
    };
    window.addEventListener(NOTE_WORKSPACE_LAYOUT_CHANGED_EVENT, onLayoutChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(NOTE_WORKSPACE_LAYOUT_CHANGED_EVENT, onLayoutChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, [state.noteListCollapsed]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 840px)");
    const update = () => setDesktopFolderNavigationSurface(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const directNotebookScope = usesThreeColumnFolderNavigation({
    mode: layoutMode,
    noteListCollapsed: state.noteListCollapsed,
    desktopSurface: desktopFolderNavigationSurface,
  });
  const showThreeColumnFolderContents = directNotebookScope
    && state.viewMode === "notebook"
    && !!state.selectedNotebookId;
  const currentFolderOnly = showThreeColumnFolderContents && folderScopeMode === "current";

  useEffect(() => {
    const syncUnlockedFolders = () => {
      setUnlockedFolderIds(loadUnlockedFolderIds());
      setFolderPasswordSessionRevision((current) => current + 1);
    };
    window.addEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, syncUnlockedFolders);
    return () => window.removeEventListener(KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT, syncUnlockedFolders);
  }, []);

  const visibleFolderTreeNodes = useMemo(
    () => hideLockedFolderDescendants(folderTreeNodes, unlockedFolderIds),
    [folderTreeNodes, unlockedFolderIds],
  );
  const visibleFolderTreeNodesRef = useRef<KnowledgeTreeNode[]>(visibleFolderTreeNodes);
  visibleFolderTreeNodesRef.current = visibleFolderTreeNodes;
  const selectedKnowledgeTreeParentId = useMemo((): string | null | undefined => {
    if (state.selectedKnowledgeTreeParentId !== undefined) {
      return state.selectedKnowledgeTreeParentId;
    }

    const selectedFolder = visibleFolderTreeNodes.find((node) => (
      node.nodeType === "folder"
      && node.resourceType === "notebook"
      && node.resourceId === state.selectedNotebookId
    ));
    if (selectedFolder) return selectedFolder.id;

    if (isRootDocumentNotebookId(state.selectedNotebookId)) return null;
    return undefined;
  }, [state.selectedKnowledgeTreeParentId, state.selectedNotebookId, visibleFolderTreeNodes]);
  const threeColumnFolderContents = useMemo(
    () => buildThreeColumnFolderContents(
      visibleFolderTreeNodes,
      state.selectedNotebookId,
      selectedKnowledgeTreeParentId,
    ),
    [selectedKnowledgeTreeParentId, state.selectedNotebookId, visibleFolderTreeNodes],
  );
  const visibleChildFolders = showThreeColumnFolderContents
    ? threeColumnFolderContents.childFolders
    : [];
  const hasVisibleChildFolders = visibleChildFolders.length > 0;
  const [activeMindMapId, setActiveMindMapId] = useState<string | null>(() => getCurrentMindMapAppId());
  useEffect(() => subscribeMindMapAppPath(() => setActiveMindMapId(getCurrentMindMapAppId())), []);

  const { loadNote, cancelNoteLoad } = useNoteLoader();
  const { menu, menuRef, openMenu, closeMenu } = useContextMenu();
  const [contextShareNote, setContextShareNote] = useState<{ id: string; title: string; resourceType?: "note" | "mindmap" } | null>(null);
  const [contextPermissionsNode, setContextPermissionsNode] = useState<KnowledgeTreeNode | null>(null);
  const [contextExcelEnabled, setContextExcelEnabled] = useState(true);
  const [contextTemplateParent, setContextTemplateParent] = useState<{ parentId: string | null } | null>(null);
  const [contextEncryptedParent, setContextEncryptedParent] = useState<{ parentId: string | null } | null>(null);

  useEffect(() => {
    if (!menu.isOpen) return;
    let cancelled = false;
    void isExcelCreationEnabled().then((enabled) => { if (!cancelled) setContextExcelEnabled(enabled); });
    return () => { cancelled = true; };
  }, [menu.isOpen]);
  // moveModal 新增 sourceWorkspaceId：源笔记所在工作区（null = 个人空间）。
  // 后端已强制"源/目标同 workspace"，这里把 UI 候选也按同一规则过滤，避免让用户
  // 选到必然会被 400 拒绝的跨空间笔记本。
  const [moveModal, setMoveModal] = useState<{
    noteIds: string[];
    noteTitle: string;
    notebookId: string;
    sourceWorkspaceId: string | null;
  } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // 三个入口复用目录树的新建菜单，各自的锚点保证菜单位置正确。
  const [createMenuOpen, setCreateNoteMenuOpen] = useState(false);
  const [createMenuSource, setCreateNoteMenuSource] = useState<"desktop" | "mobile" | "fab" | null>(null);
  const createMenuAnchorDesktopRef = useRef<HTMLButtonElement>(null);
  const createMenuAnchorMobileRef = useRef<HTMLButtonElement>(null);
  const createMenuAnchorFabRef = useRef<HTMLButtonElement>(null);
  // picker 模式下记住即将创建的笔记类型；用户选 notebook 后据此分支。
  const [pendingNoteType, setPendingNoteType] = useState<"normal" | "markdown" | "plaintext" | "word">("normal");
  const [dateFilter, setDateFilter] = useState<string | null>(null); // YYYY-MM-DD
  const [notesLoadError, setNotesLoadError] = useState<string | null>(null);
  const [loadedNotesQueryKey, setLoadedNotesQueryKey] = useState<string | null>(null);
  const [pendingRevealNoteId, setPendingRevealNoteId] = useState<string | null>(null);
  const explicitRevealNoteIdRef = useRef<string | null>(null);
  const [showCalendar, setShowCalendar] = useState(false);
  const notesFetchSeqRef = useRef(0);
  const notesQueryKeyRef = useRef("");
  // 排序偏好（持久化到 localStorage，不入 store；用户在不同设备/浏览器下可独立设置）
  const [sortPref, setSortPref] = useState<{ by: SortBy; dir: SortDir }>(() => loadSortPref());
  // 「所有笔记」全库视图默认按修改时间倒序，避免上千篇笔记走无意义的全局手动排序；具体目录内仍保留手动排序。
  const effectiveSortPref = useMemo<{ by: SortBy; dir: SortDir }>(
    () => (state.viewMode === "all" && sortPref.by === "manual" ? { by: "updatedAt", dir: "desc" } : sortPref),
    [sortPref, state.viewMode],
  );
  const [pinnedFirst, setPinnedFirst] = useState<boolean>(() => loadPinnedFirstPref());
  const [pinnedSectionExpanded, setPinnedSectionExpanded] = useState<boolean>(false);
  const [routedTableNoteId, setRoutedTableNoteId] = useState<string | null>(() => {
    const excel = getCurrentExcelAppRoute();
    if (excel.matched && excel.excelId) return excel.excelId;
    const sheet = getCurrentSheetAppRoute();
    if (sheet.matched && sheet.sheetId) return sheet.sheetId;
    return null;
  });
  useEffect(() => {
    const syncRoutedTable = () => {
      const excel = getCurrentExcelAppRoute();
      if (excel.matched && excel.excelId) {
        setRoutedTableNoteId(excel.excelId);
        return;
      }
      const sheet = getCurrentSheetAppRoute();
      if (sheet.matched && sheet.sheetId) {
        setRoutedTableNoteId(sheet.sheetId);
        return;
      }
      setRoutedTableNoteId(null);
    };
    window.addEventListener("popstate", syncRoutedTable);
    window.addEventListener(APP_PATH_CHANGED_EVENT, syncRoutedTable);
    return () => {
      window.removeEventListener("popstate", syncRoutedTable);
      window.removeEventListener(APP_PATH_CHANGED_EVENT, syncRoutedTable);
    };
  }, []);
  const activeListItemId = routedTableNoteId || state.noteLoadingState.pendingNoteId || state.activeNote?.id;
  const userPrefs = useUserPreferences();
  const showNoteTime = userPrefs.prefs.showNoteListUpdatedTime;
  const showDividers = userPrefs.prefs.showNoteListDividers;
  const titleOnly = userPrefs.prefs.noteListTitleOnly;
  const [showSortMenu, setShowSortMenu] = useState(false);
  const sortBtnRef = useRef<HTMLButtonElement | null>(null);
  const { active: mobileLiteActive } = useMobileLiteMode();
  const [liteSearchOpen, setLiteSearchOpen] = useState(false);
  const [liteSearchText, setLiteSearchText] = useState("");
  const liteSearchInputRef = useRef<HTMLInputElement | null>(null);
  const previousViewBeforeLiteSearchRef = useRef<"all" | "notebook" | "favorites" | "tag">("all");
  const isMobileInlineSearchActive = liteSearchOpen || (mobileLiteActive && state.viewMode === "search");

  const openMobileInlineSearch = useCallback(() => {
    if (state.viewMode === "all" || state.viewMode === "notebook" || state.viewMode === "favorites" || state.viewMode === "tag") {
      previousViewBeforeLiteSearchRef.current = state.viewMode;
    }
    setLiteSearchText(state.viewMode === "search" ? state.searchQuery : "");
    setLiteSearchOpen(true);
    requestAnimationFrame(() => {
      liteSearchInputRef.current?.focus();
    });
  }, [state.searchQuery, state.viewMode]);

  const closeLiteSearch = useCallback(() => {
    setLiteSearchOpen(false);
    setLiteSearchText("");
    window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: false } }));
    if (state.viewMode === "search" || state.searchQuery) {
      actions.setSearchQuery("");
      const fallbackView = previousViewBeforeLiteSearchRef.current === "notebook" && !state.selectedNotebookId
        ? "all"
        : previousViewBeforeLiteSearchRef.current;
      actions.setViewMode(fallbackView);
    }
  }, [actions, state.searchQuery, state.selectedNotebookId, state.viewMode]);

  useEffect(() => {
    const onOpenSearch = () => openMobileInlineSearch();
    const onCloseSearch = () => {
      setLiteSearchOpen(false);
      setLiteSearchText("");
      window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: false } }));
    };
    const onScrollTop = () => {
      const viewport = scrollAreaRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
      viewport?.scrollTo({ top: 0, behavior: "smooth" });
    };
    window.addEventListener(MOBILE_LITE_OPEN_SEARCH_EVENT, onOpenSearch);
    window.addEventListener(MOBILE_LITE_CLOSE_SEARCH_EVENT, onCloseSearch);
    window.addEventListener(MOBILE_LITE_SCROLL_LIST_TOP_EVENT, onScrollTop);
    return () => {
      window.removeEventListener(MOBILE_LITE_OPEN_SEARCH_EVENT, onOpenSearch);
      window.removeEventListener(MOBILE_LITE_CLOSE_SEARCH_EVENT, onCloseSearch);
      window.removeEventListener(MOBILE_LITE_SCROLL_LIST_TOP_EVENT, onScrollTop);
    };
  }, [openMobileInlineSearch]);

  useEffect(() => {
    if (!isMobileInlineSearchActive) return;
    return registerMobileBackHandler("sheet", () => {
      closeLiteSearch();
      return true;
    });
  }, [closeLiteSearch, isMobileInlineSearchActive]);

  useEffect(() => {
    if (!liteSearchOpen) return;
    const trimmed = liteSearchText.trim();
    const timer = window.setTimeout(() => {
      if (trimmed) {
        actions.setSearchQuery(trimmed);
        if (state.viewMode !== "search") actions.setViewMode("search");
      } else if (state.viewMode === "search") {
        actions.setSearchQuery("");
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [actions, liteSearchOpen, liteSearchText, state.viewMode]);
  const [sharedNoteIds, setSharedNoteIds] = useState<Set<string>>(new Set());
  const [dragNoteId, setDragNoteId] = useState<string | null>(null);
  const [dragOverNoteId, setDragOverNoteId] = useState<string | null>(null);
  const [touchReorderMode, setTouchReorderMode] = useState(false);
  const [touchDropZone, setTouchDropZone] = useState<NoteDropZone | null>(null);
  const desktopDropZoneRef = useRef<NoteDropZone | null>(null);
  // 外部文件拖拽状态：用于渲染列表上的拖拽接收 overlay。
  // 与内部排序拖拽（dragNoteId / dragOverNoteId）互斥，允许同时存在但不同时激活。
  const [isFileDragging, setIsFileDragging] = useState(false);
  // dragenter / dragleave 在子元素边界会重复触发。计数器（1 入 / -1 出）才能准确
  // 给出“是否还在区域内”。不走 React state 是为了避免拖拽期间频繁重渲染。
  const fileDragDepthRef = useRef(0);
  // 多选：Ctrl/Cmd+Click 切换、Shift+Click 范围；为空即未进入多选
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lastClickedId, setLastClickedId] = useState<string | null>(null);
  // P4：批量 AI 操作运行时状态
  //   kind     当前正在跑的批量动作；非 null 时禁用按钮防止并发启动
  //   progress 已完成数 / 总数，用于底部工具栏显示 "AI 处理中 3/10"
  const [bulkAiRunning, setBulkAiRunning] = useState<{
    kind: "tags" | "classify";
    done: number;
    total: number;
  } | null>(null);
  // 移动端触摸拖拽状态（仅在排序模式下通过固定拖动手柄触发）
  const touchDragRef = useRef<{
    noteId: string;
    startY: number;
    startX: number;
    currentY: number;
    isDragging: boolean;
    targetId: string | null;
    zone: NoteDropZone | null;
    rawTargetId: string | null;
  } | null>(null);
  const noteCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  // 非虚拟列表分支用 Radix ScrollArea 包裹，需要在切换筛选条件时把内部 viewport
  // 滚动复位。Radix 的 ScrollArea forwardRef 暴露的是 Root 节点，真正的滚动容器
  // 是它内部带 data-radix-scroll-area-viewport 的子节点。
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  // 给 WebSocket 列表更新监听使用，避免每次 state.notes 变化都重订阅事件。
  const notesRef = useRef<NoteListItem[]>([]);
  useEffect(() => { notesRef.current = state.notes; }, [state.notes]);
  const { t } = useTranslation();
  const currentServerUrl = getServerUrl();
  const showAndroidLocalhostHint =
    isNativeCapacitor() && !!currentServerUrl && isAndroidInvalidServerUrl(currentServerUrl);

  const workspaceId = getCurrentWorkspace();
  const accountScope = getOfflineQueueStorageKey();
  // 分享状态接口返回整个账号的集合，翻页、自动保存和逐行更新不需要重新请求。
  useEffect(() => {
    setSharedNoteIds(new Set());
  }, [accountScope, workspaceId]);

  useEffect(() => {
    if (contextShareNote) return;
    let active = true;
    api.getSharedNoteIds().then((ids) => {
      if (active) setSharedNoteIds(new Set(ids));
    }).catch(() => {});
    return () => { active = false; };
  }, [accountScope, workspaceId, state.notesRefreshToken, contextShareNote]);

  // 原生端走本机仓库，移动 Web 已有包含列表摘要的合并启动请求。
  const compactBootstrap = isMobileWebStartupBridgeInstalled();
  const paged = !isNativeCapacitor() && !compactBootstrap && state.viewMode === "all" && !dateFilter
    && (effectiveSortPref.by === "updatedAt" || effectiveSortPref.by === "createdAt");
  const [pageCursor, setPageCursor] = useState<string | null>(null);
  const [pageStatus, setPageStatus] = useState<"idle" | "loading" | "failed">("idle");
  const loadingPage = useRef(false);
  const notesQueryKey = useMemo(() => JSON.stringify({
    accountScope, workspaceId, paged, pinnedFirst: paged && pinnedFirst,
    viewMode: state.viewMode,
    selectedNotebookId: state.selectedNotebookId,
    selectedKnowledgeTreeParentId,
    // RV1: 排序确保 A+B 和 B+A 产生相同 queryKey
    selectedTagIds: [...state.selectedTagIds].sort(),
    searchQuery: state.searchQuery,
    dateFilter,
    sortBy: effectiveSortPref.by,
    sortDir: effectiveSortPref.dir,
    folderScope: currentFolderOnly ? "current" : "recursive",
    unlockedFolderIds: [...unlockedFolderIds].sort(),
    folderPasswordSessionRevision,
  }), [
    accountScope, workspaceId, paged, pinnedFirst,
    state.viewMode,
    state.selectedNotebookId,
    selectedKnowledgeTreeParentId,
    state.selectedTagIds,
    state.searchQuery,
    dateFilter,
    effectiveSortPref.by,
    effectiveSortPref.dir,
    currentFolderOnly,
    unlockedFolderIds,
    folderPasswordSessionRevision,
  ]);

  const fetchNotes = useCallback(async () => {
    const requestSeq = ++notesFetchSeqRef.current;
    const queryChanged = notesQueryKeyRef.current !== notesQueryKey;
    notesQueryKeyRef.current = notesQueryKey;
    actions.setLoading(true);
    setNotesLoadError(null);
    if (queryChanged) {
      actions.setNotes([]);
      setPageCursor(null);
    }
    setPageStatus("idle");
    loadingPage.current = false;
    let nextPage: string | null = null;
    let notes: NoteListItem[] = [];
    try {
      // 通用排序参数：除"搜索"外的视图都附加。
      // - 搜索：后端走 FTS rowid IN(...)，排序由命中相关性决定，强行覆盖会破坏体验。
      const sortParams: Record<string, string> = {
        sortBy: effectiveSortPref.by,
        sortOrder: effectiveSortPref.dir,
      };
      if (paged) {
        const params = { sortBy: effectiveSortPref.by, sortOrder: effectiveSortPref.dir, pinnedFirst };
        // 同一视图刷新时，保留用户已经滚动到的深度，一次性替换，避免滚动位置跳回首页。
        const target = queryChanged ? 0 : notesRef.current.length;
        const rows = new Map<string, NoteListItem>();
        let cursor: string | undefined;
        do {
          const result = await api.getNotesPage(params, cursor);
          if (requestSeq !== notesFetchSeqRef.current || workspaceId !== getCurrentWorkspace()
            || accountScope !== getOfflineQueueStorageKey()) return;
          for (const note of result.items) rows.set(note.id, note);
          cursor = result.nextCursor || undefined;
        } while (cursor && rows.size < target);
        notes = [...rows.values()];
        nextPage = cursor ?? null;
      } else if (state.viewMode === "notebook" && state.selectedNotebookId) {
        const params: Record<string, string> = {
          ...(selectedKnowledgeTreeParentId !== undefined
            ? { treeParentId: selectedKnowledgeTreeParentId || "root" }
            : { notebookId: state.selectedNotebookId }),
          ...(currentFolderOnly ? { includeDescendants: "0" } : {}),
          ...sortParams,
        };
        notes = await api.getNotes(params);
      } else if (state.viewMode === "favorites") {
        const params: Record<string, string> = { isFavorite: "1", ...sortParams };
        notes = await api.getNotes(params);
      } else if (state.viewMode === "search" && state.searchQuery) {
        // 这里是笔记列表，脑图结果只在搜索中心展示。
        const results = (await api.search(state.searchQuery)).filter((r) => r.resourceType !== "mindmap");
        notes = results.map((r) => ({
          id: r.id,
          userId: r.userId || "",
          notebookId: r.notebookId,
          workspaceId: r.workspaceId ?? null,
          title: r.title,
          contentText: stripSearchMarks(r.snippetHtml || r.snippet),
          titleHtml: r.titleHtml,
          snippetHtml: r.snippetHtml || r.snippet,
          isPinned: r.isPinned,
          isFavorite: r.isFavorite,
          isArchived: 0,
          isTrashed: 0,
          isLocked: 0,
          version: 0,
          createdAt: r.updatedAt,
          updatedAt: r.updatedAt,
          matchedField: r.matchedField,
        }));
        if (!isMobileLocalMode()) {
          let treeNodesForSearch = visibleFolderTreeNodesRef.current;
          if (treeNodesForSearch.length === 0) {
            try {
              const [ownedResult, sharedResult] = await Promise.allSettled([
                knowledgeTreeApi.list(),
                knowledgeTreeApi.listShared(),
              ]);
              if (ownedResult.status === "fulfilled") {
                const sharedNodes = sharedResult.status === "fulfilled" ? sharedResult.value.nodes : [];
                const merged = Array.from(new Map(
                  [...ownedResult.value.nodes, ...sharedNodes].map((node) => [node.id, node]),
                ).values());
                treeNodesForSearch = hideLockedFolderDescendants(merged, loadUnlockedFolderIds());
              }
            } catch {
              // 知识树不可用时不影响原有全文搜索结果
            }
          }
          if (treeNodesForSearch.length > 0) {
            const parentMatchedNotes = findNotesMatchingParentPath({
              visibleTreeNodes: treeNodesForSearch,
              query: state.searchQuery,
              existingNoteIds: new Set(notes.map((item) => item.id)),
            });
            if (parentMatchedNotes.length > 0) {
              notes = [...notes, ...parentMatchedNotes];
            }
          }
        }
      } else if (state.viewMode === "tag" && state.selectedTagIds.length > 0) {
        // TAG-FILTER-MULTI-01: 多标签联合筛选
        const params: Record<string, string> = { ...sortParams, projection: "preview" };
        if (state.selectedTagIds.length === 1) {
          notes = await api.getNotesWithTag(state.selectedTagIds[0], params);
        } else {
          notes = await api.getNotesWithTags(state.selectedTagIds, params);
        }
      } else {
        notes = await api.getNotes(compactBootstrap ? sortParams : { ...sortParams, projection: "preview" });
      }
      // Use the badge's local-day rule; older servers filter dateFrom/dateTo as UTC days.
      if (dateFilter && state.viewMode !== "search") {
        notes = notes.filter(note => noteLocalDayKey(note.updatedAt) === dateFilter);
      }
      if (requestSeq !== notesFetchSeqRef.current || workspaceId !== getCurrentWorkspace()) return;
      setPageCursor(nextPage);
      actions.setNotes(notes);
      setLoadedNotesQueryKey(notesQueryKey);
    } catch (err: any) {
      if (requestSeq !== notesFetchSeqRef.current || workspaceId !== getCurrentWorkspace()) return;
      console.warn("[NoteList] fetch notes failed", err);
      if (isNativeCapacitor()) {
        console.warn("[NoteList] Android notes load failed", {
          baseUrl: getBaseUrl(),
          serverUrl: getServerUrl(),
          online: navigator.onLine,
          viewMode: state.viewMode,
          selectedNotebookId: state.selectedNotebookId,
        });
      }
      setNotesLoadError(err?.message || t("noteList.loadFailed", { defaultValue: "Failed to load notes" }));
    } finally {
      if (requestSeq === notesFetchSeqRef.current) {
        actions.setLoading(false);
      }
    }
  }, [actions, accountScope, compactBootstrap, paged, pinnedFirst, workspaceId, notesQueryKey, state.viewMode, state.selectedNotebookId, selectedKnowledgeTreeParentId, state.searchQuery, state.selectedTagIds, dateFilter, effectiveSortPref.by, effectiveSortPref.dir, currentFolderOnly, t]);

  useEffect(() => {
    void fetchNotes();
    return () => { notesFetchSeqRef.current++; };
    // 追加依赖：notesRefreshToken 递增时强制刷新当前视图
  }, [fetchNotes, state.notesRefreshToken]);

  const loadMore = useCallback(async () => {
    if (!pageCursor || !paged || loadingPage.current || state.isLoading || notesQueryKey !== loadedNotesQueryKey) return;
    const seq = notesFetchSeqRef.current;
    const current = () => seq === notesFetchSeqRef.current && workspaceId === getCurrentWorkspace()
      && accountScope === getOfflineQueueStorageKey();
    if (!current()) return;
    loadingPage.current = true;
    setPageStatus("loading");
    try {
      const result = await api.getNotesPage({
        sortBy: effectiveSortPref.by, sortOrder: effectiveSortPref.dir, pinnedFirst,
      }, pageCursor);
      if (!current()) return;
      // 保留请求期间本地编辑的版本；一篇笔记跨过排序边界后也只显示一次。
      const existing = new Set(notesRef.current.map(note => note.id));
      const added = result.items.filter(note => !existing.has(note.id));
      actions.setNotes([...notesRef.current, ...added]);
      setPageCursor(result.nextCursor);
      setPageStatus("idle");
    } catch {
      if (current()) setPageStatus("failed");
    } finally {
      if (current()) loadingPage.current = false;
    }
  }, [accountScope, actions, effectiveSortPref, loadedNotesQueryKey, notesQueryKey, pageCursor, paged, pinnedFirst, state.isLoading, workspaceId]);

  const handlePullRefresh = useCallback(async () => {
    try {
      await fetchNotes();
      actions.refreshNotebooks();
      api.getTags().then(tags => { if (getCurrentWorkspace() === workspaceId) actions.setTags(tags); }).catch(() => {});
    } catch (err) {
      console.warn("[NoteList] pull refresh failed", err);
    }
  }, [actions, fetchNotes, workspaceId]);

  const handleReloginOrChangeServer = useCallback(async () => {
    await import("@/lib/rememberLogin")
      .then((m) => m.clearRememberedCredentials())
      .catch(() => {});
    await broadcastLogout("android_server_unreachable");
    window.location.reload();
  }, []);

  // ─── 日历徽章数据源 ──────────────────────────────────────────────
  // 单独维护一份**不带 dateFilter** 的笔记列表用于日历每日数量徽章。
  // 不复用 state.notes 的原因：当用户已经选了某一天，state.notes 只剩当天，
  // 日历就只会在那一天显示数字，其他日期看起来全是 0 —— 体验崩坏。
  //
  // 拉取策略：
  //   - 仅在日历面板**首次打开**或视图维度（viewMode/notebook/tag/sortPref/
  //     refreshToken）变化时拉取；
  //   - dateFilter 切换不触发，避免与 fetchNotes 同步重复请求；
  //   - search 视图不显示日历，无需拉取。
  const [calendarNotes, setCalendarNotes] = useState<NoteListItem[]>([]);
  useEffect(() => {
    if (!showCalendar) return;
    if (state.viewMode === "search") return;
    let cancelled = false;
    const sortParams: Record<string, string> = { sortBy: effectiveSortPref.by, sortOrder: effectiveSortPref.dir, projection: "metadata" };
    const fetcher = async (): Promise<NoteListItem[]> => {
      if (state.viewMode === "notebook" && state.selectedNotebookId) {
        return api.getNotes({
          ...(selectedKnowledgeTreeParentId !== undefined
            ? { treeParentId: selectedKnowledgeTreeParentId || "root" }
            : { notebookId: state.selectedNotebookId }),
          ...(currentFolderOnly ? { includeDescendants: "0" } : {}),
          ...sortParams,
        });
      }
      if (state.viewMode === "favorites") {
        return api.getNotes({ isFavorite: "1", ...sortParams });
      }
      // TAG-FILTER-MULTI-01: 多标签联合筛选
      if (state.viewMode === "tag" && state.selectedTagIds.length > 0) {
        if (state.selectedTagIds.length === 1) {
          return api.getNotesWithTag(state.selectedTagIds[0], sortParams);
        }
        return api.getNotesWithTags(state.selectedTagIds, sortParams);
      }
      // 默认 / "所有笔记"
      return api.getNotes(sortParams);
    };
    fetcher()
      .then((notes) => { if (!cancelled) setCalendarNotes(notes); })
      .catch((err) => { console.error("[calendar] fetch failed:", err); });
    return () => { cancelled = true; };
  }, [
    showCalendar,
    state.viewMode,
    state.selectedNotebookId,
    selectedKnowledgeTreeParentId,
    state.selectedTagIds,
    effectiveSortPref.by,
    effectiveSortPref.dir,
    state.notesRefreshToken,
    currentFolderOnly,
    unlockedFolderIds,
    folderPasswordSessionRevision,
  ]);

  // 按本地日期聚合每日笔记数：YYYY-MM-DD → count。
  // 使用与列表本地日期筛选一致的 updatedAt 日期。
  const dateCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const n of calendarNotes) {
      // SQLite 的无时区时间是 UTC，ISO 也可能带 Z/偏移量；
      // 日期日历必须按用户设备的本地日历日聚合，不能直接截 UTC 日期。
      const key = noteLocalDayKey(n.updatedAt);
      if (!key) continue;
      map[key] = (map[key] || 0) + 1;
    }
    return map;
  }, [calendarNotes]);


  // ─── 本地排序：确保 updateNoteInList 后列表立即按选定顺序排列 ───────
  // 后端返回的列表已排序，但保存后 EditorPane 只做了 updateNoteInList（原地更新
  // 字段）不重新拉列表，导致被编辑笔记的 updatedAt 更新了却没挪位置——看起来排序没生效。
  // 这里用 useMemo 派生一份 sortedNotes，每次 state.notes 变化都重算顺序。
  const sortedNotes = useMemo(() => {
    // 搜索视图保留 FTS 相关性，只按置顶状态做稳定分组。
    if (state.viewMode === "search") {
      return sortNotesPinnedFirst(state.notes);
    }
    const baseComparator = (a: NoteListItem, b: NoteListItem) => {
      if (effectiveSortPref.by === "manual") {
        return (a.sortOrder || 0) - (b.sortOrder || 0);
      }
      const dir = effectiveSortPref.dir === "asc" ? 1 : -1;
      if (effectiveSortPref.by === "title") {
        const cmp = (a.title || "").localeCompare(b.title || "", undefined, { sensitivity: "base" });
        return cmp * dir || a.id.localeCompare(b.id);
      }
      const field = effectiveSortPref.by as "updatedAt" | "createdAt";
      const ta = a[field] || "";
      const tb = b[field] || "";
      const cmp = ta < tb ? -1 : ta > tb ? 1 : 0;
      return cmp * dir || a.id.localeCompare(b.id);
    };
    if (!pinnedFirst) {
      return [...state.notes].sort(baseComparator);
    }
    return sortNotesPinnedFirst(state.notes, baseComparator);
  }, [state.notes, effectiveSortPref.by, effectiveSortPref.dir, state.viewMode, pinnedFirst]);

  const pinnedPartition = useMemo(
    () => partitionCollapsiblePinnedNotes(sortedNotes, {
      enabled: pinnedFirst && state.viewMode !== "search" && !touchReorderMode,
    }),
    [pinnedFirst, sortedNotes, state.viewMode, touchReorderMode],
  );
  const mainListNotes = pinnedPartition.shouldCollapseGroup ? pinnedPartition.rest : sortedNotes;
  const showAllNotesTimeGroups =
    state.viewMode === "all"
    && effectiveSortPref.by === "updatedAt"
    && effectiveSortPref.dir === "desc"
    && !dateFilter
    && !touchReorderMode;
  const timeBucketLabels = useMemo<Record<RecentTimeBucketId, string>>(() => ({
    today: t("noteList.recentGroupToday", { defaultValue: "今天" }),
    yesterday: t("noteList.recentGroupYesterday", { defaultValue: "昨天" }),
    last7Days: t("noteList.recentGroupLast7Days", { defaultValue: "近 7 天" }),
    last30Days: t("noteList.recentGroupLast30Days", { defaultValue: "近 30 天" }),
    earlier: t("noteList.recentGroupEarlier", { defaultValue: "更早" }),
  }), [t]);
  const groupedMainListNotes = useMemo(
    () => (showAllNotesTimeGroups && mainListNotes.length <= 100 ? groupNotesByRecentTime(mainListNotes) : []),
    [mainListNotes, showAllNotesTimeGroups],
  );

  useEffect(() => {
    setPinnedSectionExpanded(false);
  }, [state.viewMode, state.selectedNotebookId]);
  // 非虚拟列表（≤100 条，与下方渲染分支阈值一致）的布局签名：只在插入 / 删除 / 重排时变化，
  // 驱动卡片布局动画；虚拟列表不计算，避免大列表每次渲染拼接长字符串。
  // 删除的卡片先原地淡出，退出完成时 tick +1：与 AnimatePresence 移除节点在同一次提交里，
  // 其余卡片先测量旧位置再弹簧合拢（先淡出、再合拢），而不是淡出后瞬跳。
  const [listExitSettleTick, setListExitSettleTick] = useState(0);
  const noteOrderSignature = useMemo(
    () => (sortedNotes.length > 100 ? "" : `${sortedNotes.map((note) => note.id).join("|")}#${listExitSettleTick}`),
    [sortedNotes, listExitSettleTick],
  );

  const visibleMindmaps = useMemo(() => {
    if (dateFilter || state.selectedTagIds.length > 0) return [];
    let list: KnowledgeTreeNode[] = [];
    if (state.viewMode === "notebook") {
      list = currentFolderOnly
        ? threeColumnFolderContents.directMindmaps
        : threeColumnFolderContents.recursiveMindmaps;
    } else if (state.viewMode === "all" || state.viewMode === "search") {
      list = visibleFolderTreeNodes
        .filter((node) => !node.isDeleted && node.resourceType === "mindmap")
        .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    }
    const query = (state.searchQuery || "").trim().toLocaleLowerCase();
    if (query) {
      list = list.filter((node) => node.title.toLocaleLowerCase().includes(query));
    }
    return list;
  }, [
    currentFolderOnly,
    dateFilter,
    state.searchQuery,
    state.selectedTagIds.length,
    state.viewMode,
    threeColumnFolderContents.directMindmaps,
    threeColumnFolderContents.recursiveMindmaps,
    visibleFolderTreeNodes,
  ]);

  const displayedDirectNoteCount = currentFolderOnly
    ? sortedNotes.length + visibleMindmaps.length
    : threeColumnFolderContents.directNoteCount + threeColumnFolderContents.directMindmaps.length;
  const displayedTotalNoteCount = currentFolderOnly
    ? Math.max(
        sortedNotes.length + visibleMindmaps.length,
        threeColumnFolderContents.totalNoteCount
          - threeColumnFolderContents.directNoteCount
          + sortedNotes.length
          + threeColumnFolderContents.recursiveMindmaps.length,
      )
    : sortedNotes.length + visibleMindmaps.length;

  const hasActiveFilters = directorySearchActive || !!dateFilter || state.selectedTagIds.length > 0;
  const showNotebookLabel = state.viewMode === "all"
    || state.viewMode === "search"
    || state.viewMode === "favorites"
    || state.viewMode === "tag";
  const notebookPaths = useMemo(() => buildNotebookPathMap(state.notebooks), [state.notebooks]);
  const notebookLabels = useMemo(() => {
    const paths = new Map<string, string>();
    if (!showNotebookLabel) return compactNotebookLabels(paths);
    for (const [id, entry] of notebookPaths) paths.set(id, entry.path);
    return compactNotebookLabels(paths);
  }, [showNotebookLabel, notebookPaths]);

  const noteParentMetaMap = useMemo(() => buildNoteParentMetaMap({
    notes: sortedNotes,
    visibleTreeNodes: visibleFolderTreeNodes,
    notebookPaths,
    unknownNotebookLabel: t("noteList.unknownNotebook"),
  }), [sortedNotes, notebookPaths, t, visibleFolderTreeNodes]);

  const resolveNoteParentLabel = useCallback((note: NoteListItem): {
    label?: string;
    path?: string;
    parentIsDocument?: boolean;
  } => {
    const meta = noteParentMetaMap.get(note.id);
    if (showNotebookLabel) {
      if (meta) {
        return {
          label: meta.label,
          path: meta.path,
          parentIsDocument: meta.parentIsDocument,
        };
      }
      const fallback = notebookLabels.get(note.notebookId);
      return { label: fallback?.text, path: fallback?.path, parentIsDocument: false };
    }
    // 目录视图下：如果笔记挂在某个父文档或子目录下，同样带出其直接上级名称（如产品规格名）
    if (
      state.viewMode === "notebook"
      && meta
      && (meta.parentIsDocument || (meta.parentNodeId && meta.parentNodeId !== selectedKnowledgeTreeParentId))
    ) {
      return {
        label: meta.label,
        path: meta.path,
        parentIsDocument: meta.parentIsDocument,
      };
    }
    return {};
  }, [noteParentMetaMap, notebookLabels, selectedKnowledgeTreeParentId, showNotebookLabel, state.viewMode]);

  // 监听 WebSocket：外部导入 / 同账号其它设备保存后自动刷新列表
  useEffect(() => {
    realtime.connect();
    const offImported = realtime.on("notes:imported", () => {
      actions.refreshNotes();
      actions.refreshNotebooks();
    });
    const offListUpdated = realtime.on("note:list-updated", (msg: any) => {
      const note = msg?.note;
      if (!note?.id) return;
      const exists = notesRef.current.some((n) => n.id === note.id);
      if (exists) {
        actions.updateNoteInList({
          id: note.id,
          title: note.title,
          contentText: note.contentText,
          updatedAt: note.updatedAt,
          version: note.version,
          isPinned: note.isPinned,
          isTrashed: note.isTrashed,
          notebookId: note.notebookId,
          workspaceId: note.workspaceId,
          ...(note.colorMark !== undefined ? { colorMark: note.colorMark } : {}),
        } as any);
      } else {
        // 当前筛选下原本没有这条笔记；可能是移动/恢复/新建，低频场景全量刷新更稳。
        actions.refreshNotes();
      }
    });
    // 全局监听笔记删除/回收站事件（SYNC-DELETE-01-B）
    // 服务端通过 broadcastToUser 推送，列表页也能收到
    const offNoteDeleted = realtime.on("note:deleted", (msg: any) => {
      const noteId = msg?.noteId || msg?.id;
      if (!noteId) return;
      // 排除自己触发的回声
      const myConnectionId = realtime.getConnectionId();
      if (myConnectionId && msg.actorConnectionId === myConnectionId) return;
      console.log("[NoteList] note:deleted received", { noteId, trashed: msg.trashed, myConnectionId });
      // 立即从列表移除
      actions.removeNoteFromList(noteId);
      actions.removeNoteTab(noteId);
      if (msg.trashed === true) {
        // 移入回收站：同步更新 IndexedDB 中的 isTrashed 字段，
        // 防止关闭/重启后旧缓存把笔记"复活"到普通列表
        void getLocalNote(noteId).then((existing) => {
          if (existing) {
            void putLocalNote({ ...existing, isTrashed: 1, trashedAt: new Date().toISOString() }).catch(() => {});
          }
        }).catch(() => {});
      } else {
        // 永久删除：直接从 IndexedDB 移除
        void deleteLocalNote(noteId).catch(() => {});
      }
      // 异步 syncNow 兜底：确保 IndexedDB 中的 isTrashed / 删除状态与服务端一致
      void syncNow().catch(() => {});
    });

    return () => {
      offImported();
      offListUpdated();
      offNoteDeleted();
    };
  }, [actions]);

  // viewMode 切换时自动收起日历并清除筛选
  useEffect(() => {
    setDateFilter(null);
    setShowCalendar(false);
  }, [state.viewMode, workspaceId]);

  // 切 viewMode / notebook / 搜索 / 日期 时清空多选
  useEffect(() => {
    setSelectedIds(new Set());
    setLastClickedId(null);
  }, [state.viewMode, state.selectedNotebookId, state.searchQuery, state.selectedTagIds, dateFilter]);

  // 普通列表与虚拟列表共用 notesQueryKey 作为滚动 scope；同 scope 数据刷新不改变滚动位置。
  useEffect(() => {
    const root = scrollAreaRef.current;
    if (!root) return;
    const viewport = root.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
    if (viewport) viewport.scrollTop = 0;
  }, [notesQueryKey]);

  useEffect(() => {
    if (!directNotebookScope) {
      if (!explicitRevealNoteIdRef.current) setPendingRevealNoteId(null);
      return;
    }
    setPendingRevealNoteId(explicitRevealNoteIdRef.current || state.activeNote?.id || null);
  }, [directNotebookScope, state.activeNote?.id]);

  useEffect(() => {
    const reveal = (event: Event) => {
      const noteId = (event as CustomEvent<{ noteId?: string }>).detail?.noteId;
      if (!noteId) return;
      explicitRevealNoteIdRef.current = noteId;
      setDateFilter(null);
      setPendingRevealNoteId(noteId);
    };
    window.addEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, reveal);
    return () => window.removeEventListener(KNOWLEDGE_TREE_REVEAL_NOTE_EVENT, reveal);
  }, []);

  const finishNoteReveal = useCallback((noteId: string) => {
    if (explicitRevealNoteIdRef.current === noteId) {
      explicitRevealNoteIdRef.current = null;
    }
    setPendingRevealNoteId((current) => current === noteId ? null : current);
  }, []);
  const readyRevealNoteId = directNotebookScope && loadedNotesQueryKey === notesQueryKey && !state.isLoading
    ? pendingRevealNoteId
    : null;
  useEffect(() => {
    if (!readyRevealNoteId || sortedNotes.length > 100) return;
    const card = noteCardRefs.current.get(readyRevealNoteId);
    if (!card || !sortedNotes.some((note) => note.id === readyRevealNoteId)) return;
    card.scrollIntoView({ block: "nearest", inline: "nearest" });
    finishNoteReveal(readyRevealNoteId);
  }, [finishNoteReveal, readyRevealNoteId, sortedNotes]);

  // 全局 ESC 清空多选（多选状态下）
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedIds(new Set());
        setLastClickedId(null);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedIds.size]);


  const handleSelectNote = async (noteId: string, e?: React.MouseEvent) => {
    if (touchReorderMode && e) return;
    const isCtrl = !!e && (e.ctrlKey || e.metaKey);
    const isShift = !!e && e.shiftKey;

    // Ctrl/Cmd 点击：切换此项在多选集合中的状态，不打开笔记
    if (isCtrl) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(noteId)) next.delete(noteId);
        else next.add(noteId);
        return next;
      });
      setLastClickedId(noteId);
      return;
    }

    // Shift 点击：以 lastClickedId → noteId 的可见范围全部选中
    if (isShift && lastClickedId && lastClickedId !== noteId) {
      const ids = sortedNotes.map((n) => n.id);
      const a = ids.indexOf(lastClickedId);
      const b = ids.indexOf(noteId);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) next.add(ids[i]);
          return next;
        });
        setLastClickedId(noteId);
        return;
      }
    }

    // 普通点击：如果当前在多选状态，仅清空多选而不打开笔记（避免误触打开被选的 50 条之一）
    if (selectedIds.size > 0) {
      setSelectedIds(new Set());
      setLastClickedId(noteId);
      // 若用户点击的是已选中的唯一一项以外的项目，继续打开
      // 这里选择"先退出多选、再正常打开"：更直观
    }

    const activeSearchQuery = state.viewMode === "search" ? state.searchQuery.trim() : "";
    if (activeSearchQuery) {
      requestSearchLocate(noteId, activeSearchQuery);
    }

    const pending = sortedNotes.find((note) => note.id === noteId);
    if (pending?.noteType === "sheet" || pending?.noteType === "excel") {
      haptic.selection();
      setLastClickedId(noteId);
      try { window.dispatchEvent(new CustomEvent("nowen:before-note-switch")); } catch { /* ignore */ }
      if (pending.noteType === "excel") pushExcelAppPath(noteId);
      else pushSheetAppPath(noteId);
      return;
    }

    // 如果点击的是当前已激活的笔记，跳过重复加载；但若当前路由停留在表格/Excel，需要切回该笔记路由
    if (state.activeNote?.id === noteId) {
      if (getCurrentExcelAppRoute().matched || getCurrentSheetAppRoute().matched) {
        pushNoteAppPath(noteId);
      }
      if (state.noteLoadingState.pendingNoteId && state.noteLoadingState.pendingNoteId !== noteId) {
        cancelNoteLoad();
      }
      if (userPrefs.prefs.enableNoteTabs) {
        actions.openNoteTab({
          id: state.activeNote.id,
          title: state.activeNote.title,
          notebookId: state.activeNote.notebookId,
          workspaceId: state.activeNote.workspaceId,
          contentFormat: state.activeNote.contentFormat,
          isLocked: state.activeNote.isLocked,
          isTrashed: state.activeNote.isTrashed,
          updatedAt: state.activeNote.updatedAt,
        });
      }
      actions.setMobileView("editor");
      return;
    }

    haptic.selection();
    setLastClickedId(noteId);
    try { window.dispatchEvent(new CustomEvent("nowen:before-note-switch")); } catch { /* ignore */ }

    // 移动端立即进入编辑器，但视觉 Loading 延迟 150ms；快请求不会闪烁。
    actions.setMobileView("editor");

    await loadNote({
      noteId,
      summary: {
        title: pending?.title || t("common.untitledNote"),
        notebookId: pending?.notebookId || "",
        contentFormat: pending?.contentFormat,
      },
      request: () => api.getNote(noteId),
      onSuccess: (note) => {
        if (activeSearchQuery) {
          requestSearchLocate(note.id, activeSearchQuery);
        }
        if (note.noteType === "sheet") {
          pushSheetAppPath(note.id);
          return;
        }
        if (note.noteType === "excel") {
          pushExcelAppPath(note.id);
          return;
        }
        actions.setActiveNote(note);
        if (userPrefs.prefs.enableNoteTabs) {
          actions.openNoteTab({
            id: note.id,
            title: note.title,
            notebookId: note.notebookId,
            workspaceId: note.workspaceId,
            contentFormat: note.contentFormat,
            isLocked: note.isLocked,
            isTrashed: note.isTrashed,
            colorMark: note.colorMark,
            updatedAt: note.updatedAt,
          });
        }
      },
    });
  };

  const handleCreateNote = async (noteType: "normal" | "markdown" | "plaintext" | "word" | "journal" = "normal") => {
    haptic.light();
    // 今日日记：不需要选择笔记本，直接调用 API
    if (noteType === "journal") {
      await handleOpenTodayJournal();
      return;
    }

    // Android 本地模式首次使用时自动建立默认笔记本，避免把用户卡在空状态。
    if (state.notebooks.length === 0) {
      if (isMobileLocalMode()) {
        try {
          const notebook = await api.createNotebook({ name: "我的笔记", icon: "📒" });
          actions.addNotebook(notebook);
          actions.setSelectedNotebook(notebook.id);
          await createNoteInNotebook(notebook.id, noteType);
        } catch (err: any) {
          toast.error(err?.message || t("common.needNotebookFirst"));
        }
        return;
      }
      toast.warning(t('common.needNotebookFirst'));
      return;
    }

    // 决策归属笔记本：
    // 1. 当前已选中某个笔记本 -> 直接归属
    // 2. 标签/收藏视图下，仅一个笔记本 -> 默认归属第一个并提示
    // 3. 所有笔记视图下有多个笔记本 -> 弹出选择器
    let notebookId = state.selectedNotebookId;

    if (!notebookId) {
      if (state.notebooks.length === 1) {
        notebookId = state.notebooks[0].id;
      } else {
        // 多个笔记本，弹选择器让用户决定
        setPendingNoteType(noteType);
        setPickerOpen(true);
        return;
      }
    }

    await createNoteInNotebook(notebookId, noteType);
  };

  // 一键打开/创建今日日记
  const handleOpenTodayJournal = async () => {
    try {
      const result = await api.journals.getOrCreateToday();
      if (!result.existed) {
        toast.success(t("journal.created", { defaultValue: "今日日记已创建" }));
      } else {
        toast.info(t("journal.opened", { defaultValue: "已打开今日日记" }));
      }
      // 打开笔记
      if (!result.existed) markNewNoteForImmediateEdit(result.id);
      actions.setActiveNote(result as any);
      // 如果笔记不在列表中，添加到列表
      actions.addNoteToList({
        id: result.id,
        userId: result.userId,
        title: result.title,
        contentText: result.contentText || "",
        isPinned: result.isPinned || 0,
        isFavorite: result.isFavorite || 0,
        isLocked: result.isLocked || 0,
        isArchived: result.isArchived || 0,
        isTrashed: result.isTrashed || 0,
        version: result.version || 1,
        createdAt: result.createdAt,
        updatedAt: result.updatedAt,
      } as any);
    } catch (err: any) {
      console.error("Failed to open today journal:", err);
      toast.error(err?.message || t("journal.error", { defaultValue: "打开今日日记失败" }));
    }
  };

  // 实际执行创建笔记的逻辑，抽出供选择器回调复用
  // noteType="word" 时：弹文件选择器，走 importDocxAsNote（解析 .docx 为富文本笔记）。
  const createNoteInNotebook = async (
    notebookId: string,
    noteType: "normal" | "markdown" | "plaintext" | "word" | "journal" = "normal",
  ) => {
    try {
      let note: any;
      if (noteType === "word") {
        const { pickDocxFile, importDocxAsNote } = await import("@/lib/wordNoteService");
        const file = await pickDocxFile();
        if (!file) return; // 用户取消
        toast.info("正在导入 Word 文档…");
        const result = await importDocxAsNote({ notebookId, file });
        note = result.note;
        toast.success(t("dataManager.importSuccess"));
      } else if (noteType === "plaintext") {
        note = await api.createNote({ notebookId, title: t("common.untitledNote"), contentFormat: "plaintext", content: "", contentText: "" });
      } else if (noteType === "markdown") {
        // 新建原生 Markdown 笔记
        note = await api.createNote({
          notebookId,
          title: "无标题 Markdown",
          contentFormat: "markdown",
          content: "# 无标题 Markdown\n\n",
          contentText: "无标题 Markdown",
        } as any);
      } else {
        note = await api.createNote({ notebookId, title: t('common.untitledNote') });
      }

      // BUG-FAVORITE-CREATE-01: 收藏视图中新建笔记默认设为收藏
      let isFavorite = note.isFavorite || 0;
      if (state.viewMode === "favorites" && !isFavorite) {
        try {
          const updated = await api.updateNote(note.id, { isFavorite: 1 } as any);
          note = updated;
          isFavorite = 1;
        } catch {
          // 收藏设置失败不阻断创建流程
        }
      }

      markNewNoteForImmediateEdit(note.id);
      actions.setActiveNote(note);
      actions.addNoteToList({
        id: note.id,
        userId: note.userId,
        title: note.title,
        contentText: note.contentText || "",
        notebookId: note.notebookId,
        workspaceId: note.workspaceId ?? null,
        isPinned: note.isPinned || 0,
        isFavorite,
        isLocked: note.isLocked || 0,
        isArchived: note.isArchived || 0,
        isTrashed: note.isTrashed || 0,
        version: note.version || 1,
        sortOrder: note.sortOrder || 0,
        updatedAt: note.updatedAt,
        createdAt: note.createdAt,
        contentFormat: note.contentFormat,
        colorMark: note.colorMark ?? null,
      } as NoteListItem);
      actions.setMobileView("editor");
      revealCreatedKnowledgeTreeNote(selectedKnowledgeTreeParentId);
      emitKnowledgeTreeRefresh("note-created-from-note-list");
      actions.refreshNotebooks();

      // 若新建发生在「所有笔记/收藏/标签」视图且系统自动选择了归属，提示用户
      if (!state.selectedNotebookId && state.viewMode !== "notebook") {
        const nb = state.notebooks.find((n) => n.id === notebookId);
        if (nb) {
          toast.info(t('noteList.noteCreatedInNotebook', { name: nb.name }));
        }
      }
    } catch (err: any) {
      console.error("创建笔记失败:", err);
      toast.error(err?.message || t('noteList.createFailed'));
    }
  };

  // =========================================================================
  // P4：批量 AI 操作
  // -------------------------------------------------------------------------
  // 两个动作：
  //   1) 批量 AI 标签 —— 对选中的每条笔记生成标签并关联；已有标签会被复用，不会
  //      重复创建；失败条目独立计入错误数不阻断其他。
  //   2) 批量 AI 归类 —— 调 /ai/classify 拿 top-1 建议；仅当 confidence >= 0.6
  //      且建议的 notebookId 与当前不同，才自动移动。阈值保守，避免把用户笔记
  //      错误移走；低于阈值视作"跳过"并单独计数。
  //
  // 并发控制：LLM API 容易撞 rate-limit，硬编码并发上限 3；总量超过 20 直接 toast
  //   提示用户分批操作（避免一次发 100 个请求）。
  //
  // 容错：每条独立 try/catch；最终只用一个汇总 toast，不刷屏。
  // =========================================================================

  /** 将数组切成每批 concurrency 大小，串行推进，每项独立容错 */
  const runInBatches = async <T,>(
    items: T[],
    concurrency: number,
    fn: (item: T, index: number) => Promise<void>,
    onProgress?: (done: number, total: number) => void,
  ) => {
    let done = 0;
    for (let i = 0; i < items.length; i += concurrency) {
      const batch = items.slice(i, i + concurrency);
      await Promise.all(batch.map((it, k) => fn(it, i + k).catch(() => { /* swallow */ })));
      done += batch.length;
      onProgress?.(done, items.length);
    }
  };

  const BULK_AI_HARD_LIMIT = 20;
  const BULK_AI_CONCURRENCY = 3;
  const BULK_CLASSIFY_THRESHOLD = 0.6;

  const bulkAiGenerateTags = useCallback(async () => {
    if (!aiAvailable || bulkAiRunning) return;
    const ids = Array.from(selectedIds).filter((id) => {
      const n = state.notes.find((x) => x.id === id);
      return n && !n.isLocked && n.contentText;
    });
    if (ids.length === 0) {
      toast.warning(t('noteList.bulkAiNoEligible') || "没有可处理的笔记（空白或已锁定的不参与）");
      return;
    }
    if (ids.length > BULK_AI_HARD_LIMIT) {
      toast.warning(t('noteList.bulkAiTooMany', { limit: BULK_AI_HARD_LIMIT }) || `单次最多处理 ${BULK_AI_HARD_LIMIT} 条，请分批操作`);
      return;
    }

    setBulkAiRunning({ kind: "tags", done: 0, total: ids.length });
    let okCount = 0;
    let failCount = 0;

    await runInBatches(ids, BULK_AI_CONCURRENCY, async (id) => {
      const note = state.notes.find((x) => x.id === id);
      if (!note || !note.contentText) { failCount++; return; }
      try {
        // 复用单笔记 aiChat("tags") 流程：一次 LLM 调用 + 解析 + 批量加标签
        const result = await api.aiChat("tags", note.contentText.slice(0, 2000));
        const tagNames = result.split(/[,，、\s]+/).map((s) => s.replace(/^#/, "").trim()).filter(Boolean);
        // 逐个确保 tag 存在并关联；此处串行是为避免并发对同一 tag 名重复 INSERT
        for (const name of tagNames) {
          const existing = state.tags.find((t) => t.name === name);
          let tagId: string;
          if (existing) {
            tagId = existing.id;
          } else {
            const newTag = await api.createTag({ name });
            tagId = newTag.id;
          }
          // 轻量防重：后端对已存在关联会返回 409/200，都视作成功
          try {
            await api.addTagToNote(id, tagId);
          } catch { /* ignore already-linked */ }
        }
        okCount++;
      } catch {
        failCount++;
      }
    }, (done, total) => {
      setBulkAiRunning({ kind: "tags", done, total });
    });

    setBulkAiRunning(null);
    // 刷新 tags & notes 以让左侧标签栏和笔记卡片上的 tag 胶囊立刻更新
    api.getTags().then(actions.setTags).catch(() => { /* ignore */ });
    actions.refreshNotes();
    if (failCount === 0) {
      toast.success(t('noteList.bulkAiTagsDone', { count: okCount }) || `已为 ${okCount} 条笔记生成标签`);
    } else {
      toast.warning(t('noteList.bulkAiTagsPartial', { ok: okCount, fail: failCount }) || `完成 ${okCount} 条，失败 ${failCount} 条`);
    }
  }, [aiAvailable, bulkAiRunning, selectedIds, state.notes, state.tags, actions, t]);

  // ── 批量 AI 归类：改为"扫描 → 用户确认 → 执行"两段式 ─────────────────
  // 原本是「扫描后直接移动」，用户看到结果时笔记已经被搬走，找不回来也无法反悔。
  // 现在先把 AI 建议收集到 pendingClassify，弹一个确认面板让用户审核/勾选，
  // 确认后才真正调 updateNote。单条归类入口（编辑器内）本来就是列表式交互，
  // 无需改动；此改动仅影响多选底部工具栏的 "AI 归类" 按钮。
  //
  // 数据结构：每一项代表一条"AI 建议移动"的候选，包含置信度与目标笔记本信息。
  // checked=false 可让用户逐条反选；<阈值 / 建议就是当前笔记本 的条目不会进入列表。
  type ClassifyPlanItem = {
    noteId: string;
    noteTitle: string;
    fromNotebookId: string | null;
    fromNotebookName: string;
    toNotebookId: string;
    toNotebookName: string;
    toPath?: string;           // 目标笔记本完整路径（"父/子"），有就展示
    confidence: number;        // 0~1
    checked: boolean;
  };
  const [pendingClassify, setPendingClassify] = useState<ClassifyPlanItem[] | null>(null);
  // 扫描阶段进度：done/total，用于弹窗 loading 态
  const [classifyScanning, setClassifyScanning] = useState<{ done: number; total: number } | null>(null);

  const bulkAiClassify = useCallback(async () => {
    if (!aiAvailable || bulkAiRunning || classifyScanning) return;
    const ids = Array.from(selectedIds).filter((id) => {
      const n = state.notes.find((x) => x.id === id);
      return n && !n.isLocked;
    });
    if (ids.length === 0) {
      toast.warning(t('noteList.bulkAiNoEligible') || "没有可处理的笔记（已锁定的不参与）");
      return;
    }
    if (ids.length > BULK_AI_HARD_LIMIT) {
      toast.warning(t('noteList.bulkAiTooMany', { limit: BULK_AI_HARD_LIMIT }) || `单次最多处理 ${BULK_AI_HARD_LIMIT} 条，请分批操作`);
      return;
    }
    // 跨工作区的笔记不允许批量归类——候选集是单 scope 的，
    // 混着的话后半段 notebook 会被 cross-workspace move 拒绝。
    const wsSet = new Set<string | null>(
      ids.map((id) => {
        const n = state.notes.find((x) => x.id === id);
        return (n?.workspaceId || null) as string | null;
      }),
    );
    if (wsSet.size > 1) {
      toast.warning(t('noteList.bulkAiCrossWs') || "所选笔记跨多个工作区，请分别操作");
      return;
    }

    // 阶段 1：扫描 —— 并发调 /ai/classify 收集 top-1 建议，不做任何移动
    setClassifyScanning({ done: 0, total: ids.length });
    const plan: ClassifyPlanItem[] = [];
    let skippedCount = 0; // 建议相同 / 置信度不足 / 无建议
    let failCount = 0;

    await runInBatches(ids, BULK_AI_CONCURRENCY, async (id) => {
      const note = state.notes.find((x) => x.id === id);
      if (!note) { failCount++; return; }
      try {
        const res = await api.aiClassify({ noteId: id });
        const top = res.suggestions.find((s) => s.notebookId !== note.notebookId);
        if (!top || top.confidence < BULK_CLASSIFY_THRESHOLD) {
          skippedCount++;
          return;
        }
        const fromNb = state.notebooks.find((n) => n.id === note.notebookId);
        plan.push({
          noteId: id,
          noteTitle: note.title || (t('noteList.untitled') as string) || "未命名",
          fromNotebookId: note.notebookId,
          fromNotebookName: fromNb?.name || "—",
          toNotebookId: top.notebookId,
          toNotebookName: top.notebookName,
          toPath: (top as any).path,
          confidence: top.confidence,
          checked: true, // 默认勾选，用户只需反选不想移的
        });
      } catch {
        failCount++;
      }
    }, (done, total) => {
      setClassifyScanning({ done, total });
    });

    setClassifyScanning(null);

    if (plan.length === 0) {
      // 全部没建议 / 相同 / 失败——不弹窗，直接汇总
      toast.info(
        t('noteList.bulkAiClassifyNoPlan', { skipped: skippedCount, failed: failCount })
          || `AI 未给出可移动的建议（跳过 ${skippedCount} 条，失败 ${failCount} 条）`,
      );
      return;
    }

    // 阶段 2：展示确认面板，等待用户决策；真正的移动在 confirmClassifyPlan 里
    setPendingClassify(plan);
    if (skippedCount > 0 || failCount > 0) {
      // 侧附提示：有部分条目跳过/失败，避免用户疑惑
      toast.info(
        t('noteList.bulkAiClassifyPartial', { matched: plan.length, skipped: skippedCount, failed: failCount })
          || `AI 给出 ${plan.length} 条建议，另有 ${skippedCount} 条跳过、${failCount} 条失败`,
      );
    }
  }, [aiAvailable, bulkAiRunning, classifyScanning, selectedIds, state.notes, state.notebooks, t]);

  /** 用户确认后执行真正的移动。由 pendingClassify 面板的"确认"按钮触发。 */
  const confirmClassifyPlan = useCallback(async () => {
    if (!pendingClassify || bulkAiRunning) return;
    const toMove = pendingClassify.filter((p) => p.checked);
    if (toMove.length === 0) {
      setPendingClassify(null);
      return;
    }
    setPendingClassify(null);
    setBulkAiRunning({ kind: "classify", done: 0, total: toMove.length });
    let movedCount = 0;
    let failCount = 0;

    await runInBatches(toMove, BULK_AI_CONCURRENCY, async (item) => {
      try {
        await api.updateNote(item.noteId, { notebookId: item.toNotebookId } as any);
        movedCount++;
        actions.updateNoteInList({ id: item.noteId, notebookId: item.toNotebookId });
      } catch {
        failCount++;
      }
    }, (done, total) => {
      setBulkAiRunning({ kind: "classify", done, total });
    });

    setBulkAiRunning(null);
    actions.refreshNotebooks();
    actions.refreshNotes();
    toast.success(
      t('noteList.bulkAiClassifyDone2', { moved: movedCount, failed: failCount })
        || `批量归类完成：已移动 ${movedCount} 条，失败 ${failCount} 条`,
    );
  }, [pendingClassify, bulkAiRunning, actions, t]);

  // 根据当前视图和目标笔记动态构建菜单项
  const getMenuItems = (): ContextMenuItem[] => {
    const targetNote = state.notes.find((n) => n.id === menu.targetId);
    if (!targetNote) return [];

    // 若右键点击的是多选中的一员，批量操作；否则针对该条
    const bulkMode = menu.targetId && selectedIds.has(menu.targetId) && selectedIds.size > 1;
    const bulkCount = bulkMode ? selectedIds.size : 0;

    if (bulkMode) {
      return [
        {
          id: "toggle_pin",
          label: targetNote.isPinned === 1 ? t('noteList.unpin') : t('noteList.pin'),
          icon: targetNote.isPinned === 1 ? <PinOff size={14} /> : <Pin size={14} />,
        },
        {
          id: "toggle_fav",
          label: targetNote.isFavorite === 1 ? t('noteList.unfavorite') : t('noteList.favorite'),
          icon: targetNote.isFavorite === 1 ? <StarOff size={14} /> : <Star size={14} />,
        },
        {
          id: "toggle_lock",
          label: targetNote.isLocked === 1 ? t('noteList.unlock') : t('noteList.lock'),
          icon: targetNote.isLocked === 1 ? <Unlock size={14} /> : <Lock size={14} />,
        },
        { id: "sep1", label: "", separator: true },
        {
          id: "move",
          label: t('noteList.moveNotesTitle', { count: bulkCount }),
          icon: <FolderInput size={14} />,
        },
        { id: "sep2", label: "", separator: true },
        {
          id: "trash",
          label: `${t('noteList.moveToTrash')} (${bulkCount})`,
          icon: <Trash2 size={14} />,
          danger: true,
        },
      ];
    }

    return buildNoteContextMenuLayout({
      open: { id: "open", label: t("common.open"), icon: <FileText size={14} /> },
      split: [
        { id: "split_right", label: t("note.contextMenu.splitRight"), icon: <SplitSquareHorizontal size={14} /> },
        { id: "split_down", label: t("note.contextMenu.splitDown"), icon: <SplitSquareVertical size={14} /> },
      ],
      duplicate: {
        id: "duplicate",
        label: t("note.contextMenu.duplicate"),
        icon: <Copy size={14} />,
        disabled: targetNote.isLocked === 1,
      },
      create: [
        { id: "new_note", label: t("note.contextMenu.document"), icon: <FileText size={14} className="text-accent-primary" /> },
        { id: "new_word", label: t("note.contextMenu.wordDocument"), icon: <FileType2 size={14} className="text-blue-500" /> },
        { id: "new_markdown", label: t("note.contextMenu.markdownDocument"), icon: <FileCode size={14} className="text-emerald-500" /> },
        { id: "new_folder", label: t("note.contextMenu.folder"), icon: <Folder size={14} className="text-amber-500" /> },
        { id: "sep-note-create-template", label: "", separator: true },
        { id: "new_from_template", label: t("note.contextMenu.fromTemplate"), icon: <LayoutTemplate size={14} className="text-violet-500" /> },
        { id: "sep-note-create-more", label: "", separator: true },
        { id: "new_ppt", label: t("note.contextMenu.pptDocument"), icon: <Presentation size={14} className="text-orange-500" /> },
        { id: "new_plaintext", label: t("note.format.plainTextDocument"), icon: <FileText size={14} className="text-accent-primary" /> },
        { id: "new_mindmap", label: t("note.contextMenu.mindmap"), icon: <BrainCircuit size={14} className="text-accent-primary" /> },
        ...(contextExcelEnabled ? [{ id: "new_excel", label: t("note.contextMenu.excelDocument"), icon: <FileSpreadsheet size={14} className="text-emerald-600" /> }] : []),
        { id: "new_encrypted", label: t("note.contextMenu.encryptedNote"), icon: <Lock size={14} className="text-amber-500" /> },
      ],
      flags: [
        {
          id: "color_mark",
          label: t("note.colorMark.action"),
          icon: <Palette size={14} />,
          children: NOTE_COLOR_MARK_OPTIONS.map((option) => ({
            id: `color_mark_${option.value || "none"}`,
            label: t(option.labelKey),
            icon: option.value
              ? <span className="h-3 w-3 rounded-full ring-1 ring-black/10 dark:ring-white/15" style={{ backgroundColor: option.hex }} />
              : <X size={13} />,
          })),
        },
        {
          id: "toggle_pin",
          label: targetNote.isPinned === 1 ? t('noteList.unpin') : t('noteList.pin'),
          icon: targetNote.isPinned === 1 ? <PinOff size={14} /> : <Pin size={14} />,
        },
        {
          id: "toggle_fav",
          label: targetNote.isFavorite === 1 ? t('noteList.unfavorite') : t('noteList.favorite'),
          icon: targetNote.isFavorite === 1 ? <StarOff size={14} /> : <Star size={14} />,
        },
      ],
      management: [
        { id: "rename_note", label: t("common.rename"), icon: <Pencil size={14} />, disabled: targetNote.isLocked === 1 },
        { id: "move", label: t('noteList.moveTo'), icon: <FolderInput size={14} />, disabled: targetNote.isLocked === 1 },
        { id: "share_note", label: t("note.contextMenu.share"), icon: <Share2 size={14} /> },
      ],
      more: [
        {
          id: "toggle_lock",
          label: targetNote.isLocked === 1 ? t('noteList.unlock') : t('noteList.lock'),
          icon: targetNote.isLocked === 1 ? <Unlock size={14} /> : <Lock size={14} />,
        },
        {
          id: "convert_format",
          label: targetNote.contentFormat === "markdown" ? t("note.contextMenu.convertToRichText") : t("note.contextMenu.convertToMarkdown"),
          icon: <ArrowLeftRight size={14} />,
          disabled: targetNote.isLocked === 1
            || targetNote.contentFormat === "plaintext"
            || targetNote.noteType === "sheet"
            || targetNote.noteType === "excel"
            || targetNote.noteType === "word",
        },
        {
          id: "save_as_template",
          label: t("note.contextMenu.saveAsTemplate"),
          icon: <LayoutTemplate size={14} />,
          disabled: targetNote.isLocked === 1
            || targetNote.noteType === "sheet"
            || targetNote.noteType === "excel"
            || targetNote.noteType === "word"
            || (targetNote.contentFormat !== "markdown" && targetNote.contentFormat !== "tiptap-json"),
        },
        { id: "permissions", label: t("note.contextMenu.permissions"), icon: <ShieldCheck size={14} /> },
        {
          id: "export_submenu",
          label: t("noteList.export") || "导出",
          icon: <Download size={14} />,
          children: [
            { id: "export_md", label: t("noteList.exportAsMarkdown") || "Markdown", icon: <Download size={14} /> },
            { id: "export_md_zip", label: t("noteList.exportAsMarkdownZip") || "Markdown + 附件（ZIP）", icon: <Download size={14} /> },
            { id: "export_pdf", label: t("noteList.exportAsPDF") || "PDF", icon: <Printer size={14} /> },
            { id: "export_png", label: t("note.exportAsPng") || "图片 PNG", icon: <ImageIcon size={14} /> },
            { id: "export_jpg", label: t("note.exportAsJpg") || "图片 JPG", icon: <ImageIcon size={14} /> },
            { id: "export_word", label: t("noteList.exportAsWord") || "Word", icon: <FileType2 size={14} /> },
            { id: "export_html", label: t("htmlNoteFormat.exportAsHtml"), icon: <FileCode size={14} /> },
          ],
        },
      ],
      trash: {
        id: "trash",
        label: t('noteList.moveToTrash'),
        icon: <Trash2 size={14} />,
        danger: true,
        disabled: targetNote.isLocked === 1,
      },
    }, t);
  };

  const loadContextTreeNode = async (noteId: string): Promise<KnowledgeTreeNode> => {
    const cached = folderTreeNodes.find((node) => (
      node.resourceType === "note" && node.resourceId === noteId && node.isDeleted !== 1
    ));
    if (cached) return cached;

    const [ownedResult, sharedResult] = await Promise.allSettled([
      knowledgeTreeApi.list(),
      knowledgeTreeApi.listShared(),
    ]);
    const nodes = [
      ...(ownedResult.status === "fulfilled" ? ownedResult.value.nodes : []),
      ...(sharedResult.status === "fulfilled" ? sharedResult.value.nodes : []),
    ];
    const found = nodes.find((node) => (
      node.resourceType === "note" && node.resourceId === noteId && node.isDeleted !== 1
    ));
    if (!found) throw new Error("未找到笔记对应的知识树节点");
    return found;
  };

  const createFromContextNote = async (
    noteId: string,
    kind: KnowledgeTreeInlineCreateKind,
  ) => {
    const sourceNode = await loadContextTreeNode(noteId);
    const title = kind === "note" ? t("common.untitledNote") : defaultInlineCreateTitle(kind);
    const payload = {
      parentId: sourceNode.id,
      nodeType: (kind === "plaintext" ? "note" : kind) as "folder" | "note" | "markdown" | "word" | "ppt" | "mindmap" | "sheet" | "excel",
      ...(kind === "plaintext" ? { contentFormat: "plaintext" as const } : {}),
      title,
    };
    const created = sourceNode.workspaceId
      ? await knowledgeTreeApi.createForWorkspace(sourceNode.workspaceId, payload)
      : await knowledgeTreeApi.create(payload);

    actions.setSelectedKnowledgeTreeParent(sourceNode.id);
    revealCreatedKnowledgeTreeNote(sourceNode.id, created.id);
    emitKnowledgeTreeRefresh("note-context-menu-created");
    actions.refreshNotes();
    actions.refreshNotebooks();

    if (kind === "mindmap") {
      pushMindMapAppPath(created.resourceId);
      actions.setMobileView("editor");
    } else if (kind === "excel") {
      pushExcelAppPath(created.resourceId);
      actions.setMobileView("editor");
    } else if (created.resourceType === "note") {
      await handleSelectNote(created.resourceId);
    } else {
      toast.success(t("fileManager.folderCreated"));
    }
  };

  const convertContextNote = async (noteId: string) => {
    const current = await api.getNote(noteId);
    const targetFormat = getNoteFormatConversionTarget(current.contentFormat);
    const targetLabel = targetFormat === "markdown" ? "Markdown" : t("noteTemplatePicker.richText");
    const accepted = await confirm({
      title: t("note.format.convertTitle", { target: targetLabel }),
      description: t("noteList.conversionHint"),
      confirmText: t("note.format.convertConfirm"),
    });
    if (!accepted) return;

    if (state.activeNote?.id === current.id) {
      requestActiveNoteFormatConversion({ noteId: current.id, targetFormat });
      return;
    }

    const converted = convertNoteContent(current.content, current.contentText, targetFormat);
    const updated = await api.updateNoteConfirmed(current.id, {
      ...converted,
      version: current.version,
      ...(targetFormat === "markdown" ? { syncToYjs: true } : {}),
    } as any);
    if (targetFormat === "tiptap-json") {
      try { await api.releaseYjsRoom(current.id); } catch { /* 下次打开时会重新建立房间 */ }
    }
    actions.updateNoteInList({
      id: updated.id,
      contentText: updated.contentText,
      contentFormat: updated.contentFormat,
      updatedAt: updated.updatedAt,
      version: updated.version,
    });
    actions.updateNoteTab({
      id: updated.id,
      contentFormat: updated.contentFormat,
      updatedAt: updated.updatedAt,
    });
    actions.refreshNotes();
    emitKnowledgeTreeRefresh("note-format-converted-from-note-list");
    toast.success(t("noteList.converted", { target: targetLabel }));
  };

  const handleMenuAction = async (actionId: string) => {
    const targetId = menu.targetId;
    closeMenu();
    if (!targetId) return;

    const targetNote = state.notes.find((n) => n.id === targetId);
    if (!targetNote) return;

    if (actionId.startsWith("color_mark_")) {
      const raw = actionId.slice("color_mark_".length);
      const nextColor = raw === "none" ? null : (isNoteColorMark(raw) ? raw : null);
      haptic.light();
      const updated = await api.updateNote(targetId, { colorMark: nextColor });
      actions.updateNoteInList({ id: targetId, colorMark: updated.colorMark ?? nextColor });
      actions.updateNoteTab({ id: targetId, colorMark: updated.colorMark ?? nextColor } as unknown as Partial<import("@/store/AppContext").OpenNoteTab> & { id: string; });
      if (state.activeNote?.id === targetId) {
        actions.setActiveNote({ ...state.activeNote, colorMark: updated.colorMark ?? nextColor });
      }
      emitKnowledgeTreeRefresh("note-color-mark-changed");
      return;
    }

    switch (actionId) {
      case "open": {
        await handleSelectNote(targetId);
        break;
      }
      case "split_right":
      case "split_down": {
        haptic.light();
        actions.splitEditor({
          noteId: targetId,
          direction: actionId === "split_right" ? "right" : "down",
        });
        actions.setMobileView("editor");
        break;
      }
      case "new_note":
      case "new_word":
      case "new_markdown":
      case "new_plaintext":
      case "new_ppt":
      case "new_mindmap":
      case "new_excel":
      case "new_folder": {
        haptic.light();
        const kindMap: Record<string, KnowledgeTreeInlineCreateKind> = {
          new_note: "note",
          new_word: "word",
          new_markdown: "markdown",
          new_plaintext: "plaintext",
          new_ppt: "ppt",
          new_mindmap: "mindmap",
          new_excel: "excel",
          new_folder: "folder",
        };
        try {
          await createFromContextNote(targetId, kindMap[actionId] || "note");
        } catch (error: any) {
          toast.error(error?.message || t("knowledgeTreeUi.createFailed"));
        }
        break;
      }
      case "new_from_template":
      case "new_encrypted": {
        haptic.light();
        try {
          const sourceNode = await loadContextTreeNode(targetId);
          if (actionId === "new_from_template") {
            setContextTemplateParent({ parentId: sourceNode.id });
          } else {
            setContextEncryptedParent({ parentId: sourceNode.id });
          }
        } catch (error: any) {
          toast.error(error?.message || t("knowledgeTreeUi.invalidTarget"));
        }
        break;
      }
      case "share_note": {
        haptic.light();
        setContextShareNote({ id: targetId, title: targetNote.title });
        break;
      }
      case "permissions": {
        haptic.light();
        try {
          setContextPermissionsNode(await loadContextTreeNode(targetId));
        } catch (error: any) {
          toast.error(error?.message || t("noteList.permissionsFailed"));
        }
        break;
      }
      case "convert_format": {
        haptic.light();
        try {
          await convertContextNote(targetId);
        } catch (error: any) {
          toast.error(error?.message || t("noteList.convertFailed"));
        }
        break;
      }
      case "duplicate": {
        haptic.light();
        try {
          const duplicated = await api.duplicateNote(targetId);
          actions.setSelectedNotebook(duplicated.notebookId);
          actions.setSelectedKnowledgeTreeParent(duplicated.treeParentId);
          actions.clearSelectedTags();
          actions.addNoteToList({
            id: duplicated.id,
            userId: duplicated.userId,
            title: duplicated.title,
            contentText: duplicated.contentText || "",
            notebookId: duplicated.notebookId,
            workspaceId: duplicated.workspaceId ?? null,
            isPinned: duplicated.isPinned || 0,
            isFavorite: duplicated.isFavorite || 0,
            isLocked: duplicated.isLocked || 0,
            isArchived: duplicated.isArchived || 0,
            isTrashed: duplicated.isTrashed || 0,
            version: duplicated.version || 1,
            sortOrder: duplicated.sortOrder || 0,
            updatedAt: duplicated.updatedAt,
            createdAt: duplicated.createdAt,
            contentFormat: duplicated.contentFormat,
            noteType: duplicated.noteType,
          } as NoteListItem);
          if (duplicated.noteType === "excel") {
            pushExcelAppPath(duplicated.id);
          } else if (duplicated.noteType === "sheet") {
            pushSheetAppPath(duplicated.id);
          } else {
            actions.setViewMode("notebook");
            actions.setActiveNote(duplicated);
            if (userPrefs.prefs.enableNoteTabs) {
              actions.openNoteTab({
                id: duplicated.id,
                title: duplicated.title,
                notebookId: duplicated.notebookId,
                workspaceId: duplicated.workspaceId,
                contentFormat: duplicated.contentFormat,
                isLocked: duplicated.isLocked,
                isTrashed: duplicated.isTrashed,
                updatedAt: duplicated.updatedAt,
              });
            }
          }
          actions.setMobileView("editor");
          window.requestAnimationFrame(() => revealCreatedKnowledgeTreeNote(duplicated.treeParentId));
          emitKnowledgeTreeRefresh("note-duplicated-from-note-list");
          actions.refreshNotes();
          actions.refreshNotebooks();
          toast.success(t("noteList.copyCreated"));
        } catch (error: any) {
          toast.error(error?.message || t("knowledgeTreeUi.copyFailed"));
        }
        break;
      }
      case "save_as_template": {
        haptic.light();
        const name = await prompt({
          title: t("note.contextMenu.saveAsTemplate"),
          description: t("noteList.templateSnapshot"),
          defaultValue: targetNote.title,
          confirmText: t("common.save"),
          validate: (value) => {
            const length = value.trim().length;
            if (length === 0) return t("noteList.templateNameRequired");
            return length > 200 ? t("noteList.templateNameTooLong") : null;
          },
        });
        if (name == null) break;
        try {
          await noteTemplatesApi.createFromNote(targetId, name.trim());
          toast.success(t("noteList.templateSaved"));
        } catch (error) {
          toast.error((error as { message?: string } | null)?.message || t("noteList.saveTemplateFailed"));
        }
        break;
      }
      case "toggle_pin": {
        haptic.light();
        const newVal = targetNote.isPinned === 1 ? 0 : 1;
        await api.updateNote(targetId, { isPinned: newVal } as any);
        actions.updateNoteInList({ id: targetId, isPinned: newVal });
        if (state.activeNote?.id === targetId) {
          actions.setActiveNote({ ...state.activeNote, isPinned: newVal });
        }
        break;
      }
      case "toggle_fav": {
        haptic.light();
        const newVal = targetNote.isFavorite === 1 ? 0 : 1;
        await api.updateNote(targetId, { isFavorite: newVal } as any);
        actions.updateNoteInList({ id: targetId, isFavorite: newVal });
        break;
      }
      case "toggle_lock": {
        haptic.medium();
        const newVal = targetNote.isLocked === 1 ? 0 : 1;
        await api.updateNote(targetId, { isLocked: newVal } as any);
        actions.updateNoteInList({ id: targetId, isLocked: newVal });
        if (state.activeNote?.id === targetId) {
          actions.setActiveNote({ ...state.activeNote, isLocked: newVal });
        }
        break;
      }
      case "export_md":
      case "export_md_zip": {
        // 单笔记导出：锁定态允许（只读操作，不涉及修改）。
        // 显式 ZIP 入口即使没有附件也保持 .zip；原 Markdown 行为继续兼容自动打包。
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          const ok = await exportSingleNote(targetId, {
            forceZip: actionId === "export_md_zip",
          });
          toast.dismiss(toastId);
          if (ok) {
            toast.success(t('export.exportComplete'));
          } else {
            toast.error(t('export.exportFailed', { error: '' }));
          }
        } catch (err: any) {
          toast.dismiss(toastId);
          toast.error(err?.message || t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "export_pdf": {
        // 单笔记导出 PDF：
        //   - Electron 桌面端：直接保存矢量 PDF（走主进程 printToPDF）；
        //   - 浏览器：html2canvas + jsPDF 直接生成并下载 PDF（光栅，中文正常）。
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          const res = await exportSingleNoteAsPDF(targetId);
          toast.dismiss(toastId);
          if (res.ok && (res.mode === "desktop" || res.mode === "web")) {
            toast.success(t('export.exportComplete'));
          } else if (!res.ok && res.mode === "canceled") {
            // 用户主动取消保存对话框，不提示错误
          } else {
            toast.error(t('export.exportFailed', { error: (res as { error?: string }).error || '' }));
          }
        } catch (err: any) {
          toast.dismiss(toastId);
          toast.error(err?.message || t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "export_png":
      case "export_jpg": {
        // 单笔记导出 PNG / JPG：复用编辑器/侧边栏已有的 html2canvas 链路。
        haptic.light();
        const format = actionId === "export_png" ? "png" : "jpg";
        const toastId = toast.info(t('note.exportImageExporting') || '导出中...', 0);
        try {
          const fresh = await api.getNote(targetId);
          const ok = await exportNoteAsImage(
            {
              id: fresh.id,
              title: fresh.title,
              content: fresh.content,
              contentText: fresh.contentText,
              contentFormat: fresh.contentFormat,
              updatedAt: fresh.updatedAt,
            },
            { format }
          );
          toast.dismiss(toastId);
          ok
            ? toast.success(t('note.exportImageSuccess') || '导出成功')
            : toast.error(t('note.exportImageFailed') || '导出失败');
        } catch (err: any) {
          toast.dismiss(toastId);
          toast.error(err?.message || t('note.exportImageFailed') || '导出失败');
        }
        break;
      }
      case "export_word": {
        // 单笔记导出 .docx：
        //   - 复用 wordNoteService 已有的 exportNoteAsDocx + downloadDocxBlob（TiptapEditor 工具栏同款）
        //   - 走 dynamic import 避免把 office IR / docx 生成模块计入首屏 bundle
        //   - 老笔记 content 可能是 HTML / Markdown / 纯文本，exportNoteAsDocx 内部已做兜底
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          // 右键菜单只持有 noteId，需要先拉一次完整笔记拿到 content
          const fresh = await api.getNote(targetId);
          const { exportNoteAsDocx, downloadDocxBlob } = await import("@/lib/wordNoteService");
          const blob = await exportNoteAsDocx(fresh.content || "", fresh.title || "未命名笔记", undefined, fresh.id);
          await downloadDocxBlob(blob, fresh.title || "未命名笔记");
          toast.dismiss(toastId);
          toast.success(t('export.exportComplete'));
        } catch (err: any) {
          toast.dismiss(toastId);
          toast.error(err?.message || t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "export_html": {
        // 单笔记导出独立 .html：图片内联、脚本剥除；用户在系统保存面板取消时不提示。
        haptic.light();
        const toastId = toast.info(t('export.exportingNote', { name: targetNote.title }), 0);
        try {
          const saved = await exportSingleNoteAsHtml(targetId);
          toast.dismiss(toastId);
          if (saved) toast.success(t('export.exportComplete'));
        } catch (err) {
          toast.dismiss(toastId);
          toast.error(err instanceof Error && err.message ? err.message : t('export.exportFailed', { error: String(err) }));
        }
        break;
      }
      case "trash": {
        haptic.heavy();
        // 若右键目标在多选中且多选 >1，批量移入回收站
        if (selectedIds.has(targetId) && selectedIds.size > 1) {
          const ids = Array.from(selectedIds);
          // 过滤掉已锁定的笔记（不允许操作）
          const movable = ids.filter((id) => {
            const n = state.notes.find((x) => x.id === id);
            return n && !n.isLocked;
          });
          if (movable.length === 0) {
            toast.warning(t('common.noteLockedCannotEdit') || t('editor.lockedBanner'));
            break;
          }
          if (state.activeNote && movable.includes(state.activeNote.id)) actions.setActiveNote(null);
          for (const id of movable) {
            actions.removeNoteFromList(id);
            actions.removeNoteTab(id);
          }
          setSelectedIds(new Set());
          setLastClickedId(null);
          Promise.all(movable.map((id) => api.updateNote(id, { isTrashed: 1 } as any)))
            .then(() => {
              actions.refreshNotebooks();
              actions.refreshNotes();
              // TAG-CLEANUP-ON-NOTE-DELETE-01: 批量软删除后刷新标签列表
              api.getTags().then(actions.setTags).catch(() => {});
              toast.success(t('noteList.bulkTrashSuccess', { count: movable.length }));
            })
            .catch((err) => {
              console.error(err);
              actions.refreshNotes();
            });
          break;
        }
        if (state.activeNote?.id === targetId) actions.setActiveNote(null);
        actions.removeNoteFromList(targetId);
        actions.removeNoteTab(targetId);
        api.updateNote(targetId, { isTrashed: 1 } as any)
          .then(() => {
            actions.refreshNotebooks();
            actions.refreshNotes();
            // TAG-PRUNE-UNUSED-ON-NOTE-DELETE-01: 软删除后刷新标签列表并清理失效筛选
            api.getTags().then((tags) => {
              actions.setTags(tags);
              // 清理 selectedTagIds 中已消失的标签
              const validTagIds = new Set(tags.map((t: any) => t.id));
              const currentSelected = state.selectedTagIds;
              const invalidIds = currentSelected.filter(id => !validTagIds.has(id));
              if (invalidIds.length > 0) {
                const remaining = currentSelected.filter(id => validTagIds.has(id));
                if (remaining.length > 0) {
                  actions.setSelectedTags(remaining);
                } else {
                  actions.clearSelectedTags();
                  // RV2: 只在当前是标签视图时才回退，不破坏笔记本/搜索等上下文
                  if (state.viewMode === "tag") {
                    if (state.selectedNotebookId) {
                      actions.setViewMode("notebook");
                    } else {
                      actions.setViewMode("all");
                    }
                  }
                }
              }
            }).catch(() => {});
          })
          .catch(console.error);
        break;
      }
      case "move": {
        // 多选批量移动
        if (selectedIds.has(targetId) && selectedIds.size > 1) {
          const ids = Array.from(selectedIds).filter((id) => {
            const n = state.notes.find((x) => x.id === id);
            return n && !n.isLocked;
          });
          if (ids.length === 0) {
            toast.warning(t('common.noteLockedCannotEdit') || t('editor.lockedBanner'));
            break;
          }
          // 批量移动要求源都在同一个 workspace，否则直接拒绝（后端反正也会拒）。
          // 用 Set 收集所有涉及到的 workspaceId（归一化 undefined/"" → null）。
          const wsSet = new Set<string | null>(
            ids.map((id) => {
              const n = state.notes.find((x) => x.id === id);
              return (n?.workspaceId || null) as string | null;
            }),
          );
          if (wsSet.size > 1) {
            toast.warning(t("noteList.moveSeparately"));
            break;
          }
          const [sourceWs] = Array.from(wsSet);
          setMoveModal({
            noteIds: ids,
            noteTitle: targetNote.title,
            notebookId: targetNote.notebookId,
            sourceWorkspaceId: sourceWs ?? null,
          });
        } else {
          setMoveModal({
            noteIds: [targetId],
            noteTitle: targetNote.title,
            notebookId: targetNote.notebookId,
            sourceWorkspaceId: (targetNote.workspaceId || null) as string | null,
          });
        }
        break;
      }

    }
  };

  const handleMoveNote = async (targetNotebookId: string) => {
    if (!moveModal) return;
    const ids = moveModal.noteIds;
    const results = await Promise.allSettled(
      ids.map((id) => api.updateNote(id, { notebookId: targetNotebookId } as any))
    );
    const failed = results.filter((r) => r.status === "rejected").length;
    const success = ids.length - failed;
    if (success > 0) {
      rememberLastMoveNotebook(moveModal.sourceWorkspaceId, targetNotebookId);
    }

    // 识别"跨工作区被后端拒绝"的专属错误码，给出显式提示——否则会落到
    // bulkMoveFailed 的通用"移动失败"文案，让用户不知道问题是什么。
    // 后端返回形如 { error, code: "CROSS_WORKSPACE_MOVE_FORBIDDEN", ... }，
    // api.ts 的 request() 会把该 body 序列化后塞进 Error.message。
    const crossWsRejected = results.filter(
      (r) =>
        r.status === "rejected" &&
        /CROSS_WORKSPACE_MOVE_FORBIDDEN/.test(String((r as PromiseRejectedResult).reason?.message || "")),
    ).length;

    // 同步 activeNote（若它也在被移动的列表里）
    if (state.activeNote && ids.includes(state.activeNote.id)) {
      actions.setActiveNote({ ...state.activeNote, notebookId: targetNotebookId });
    }

    setMoveModal(null);
    setSelectedIds(new Set());
    setLastClickedId(null);
    await fetchNotes();
    actions.refreshNotebooks();

    if (ids.length === 1) {
      if (failed) {
        if (crossWsRejected > 0) {
          toast.error(t("noteList.crossWorkspaceMove"));
        } else {
          toast.error(t('noteList.bulkMoveFailed', { error: '' }));
        }
      }
    } else if (failed === 0) {
      toast.success(t('noteList.bulkMoveSuccess', { count: success }));
    } else if (success === 0) {
      if (crossWsRejected === failed) {
        toast.error(t("noteList.crossWorkspaceMove"));
      } else {
        toast.error(t('noteList.bulkMoveFailed', { error: '' }));
      }
    } else {
      toast.warning(t('noteList.bulkMovePartial', { success, failed }));
    }
  };

  // 是否允许拖拽排序：仅在 manual 排序模式 + 笔记本/全部/收藏/标签 视图下生效。
  // 非 manual 模式下，列表顺序由后端 ORDER BY 决定，拖拽完一刷新就被覆盖，没意义。
  const canManualSortView = (
    state.viewMode === "notebook" || state.viewMode === "all" || state.viewMode === "favorites" || state.viewMode === "tag"
  );
  const canDragSort = sortPref.by === "manual" && canManualSortView;
  const useHtmlNoteDragging = shouldUseHtmlNoteDragging(canDragSort, isCoarsePointer());
  const showTouchReorderAction = shouldShowTouchReorderAction(canManualSortView, isMobileTouchViewport());
  const showTouchDragHandle = shouldUseTouchDragHandle(canDragSort, touchReorderMode);
  const noteDragHint = getNoteListDragHint(canDragSort);

  const exitTouchReorderMode = useCallback(() => {
    touchDragRef.current = null;
    setDragNoteId(null);
    setDragOverNoteId(null);
    setTouchDropZone(null);
    setTouchReorderMode(false);
  }, []);

  const handleToggleTouchReorderMode = useCallback(() => {
    if (touchReorderMode) {
      exitTouchReorderMode();
      return;
    }
    if (!canManualSortView) return;
    if (sortPref.by !== "manual") {
      const nextPref = { by: "manual" as const, dir: "desc" as const };
      setSortPref(nextPref);
      saveSortPref(nextPref);
    }
    setSelectedIds(new Set());
    setTouchReorderMode(true);
  }, [canManualSortView, exitTouchReorderMode, sortPref.by, touchReorderMode]);

  useEffect(() => {
    if (!canDragSort && touchReorderMode) {
      exitTouchReorderMode();
    }
  }, [canDragSort, exitTouchReorderMode, touchReorderMode]);

  useEffect(() => {
    exitTouchReorderMode();
  }, [state.viewMode, state.selectedNotebookId, exitTouchReorderMode]);

  useEffect(() => {
    if (!touchReorderMode) return;
    const unregisterBack = registerMobileBackHandler("sheet", () => {
      exitTouchReorderMode();
      return true;
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") exitTouchReorderMode();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unregisterBack();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [exitTouchReorderMode, touchReorderMode]);

  // 判别 DataTransfer 是否带"操作系统外部文件"——
  // 这是区分"内部笔记排序拖拽 vs 用户从桌面/资源管理器拖入文件"的唯一可靠依据。
  // 注意：dragover 阶段大多数浏览器只暴露 types，files 列表为空，必须用 types 判别。
  const hasExternalFiles = (e: React.DragEvent) => {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    // types 是 DOMStringList 或 string[]，统一遍历
    for (let i = 0; i < types.length; i++) {
      if (types[i] === "Files") return true;
    }
    return false;
  };

  // 把用户拖入的一组文件按扩展名分流到对应导入器；不支持的类型统一温和拒绝。
  // 仅识别 .md / .markdown / .txt / .docx——和方案 C 商定的范围保持一致。
  const handleExternalFilesDrop = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;

    // 未选中笔记本时，导入到当前空间有序列表中的第一个笔记本。
    const notebookId = resolveExternalDropNotebookId(state.selectedNotebookId, state.notebooks);
    if (!notebookId) {
      toast.warning(t("noteList.importNoNotebook"));
      return;
    }

    const supported: File[] = [];
    const unsupported: string[] = [];
    const { classifyNoteListDropFile, importNoteListDropFile } = await import("@/lib/noteListExternalDrop");
    for (const f of list) {
      if (classifyNoteListDropFile(f.name)) {
        supported.push(f);
      } else {
        unsupported.push(f.name);
      }
    }

    if (unsupported.length > 0) {
      toast.warning(
        `已忽略 ${unsupported.length} 个不支持的文件（仅支持 .md / .markdown / .txt / .docx / .pptx / .xlsx / .csv / .html / .htm）`,
      );
    }
    if (supported.length === 0) return;

    // 多文件按顺序导入；任一条失败不阻断其它。
    const targetParentId = selectedKnowledgeTreeParentId || `notebook:${notebookId}`;

    let firstNote: any = null;
    let okCount = 0;
    let failCount = 0;

    if (supported.length > 1) {
      toast.info(`正在导入 ${supported.length} 个文件…`);
    } else {
      toast.info("正在导入文件…");
    }

    for (const f of supported) {
      try {
        const result = await importNoteListDropFile({ file: f, notebookId, targetParentId });
        const note = result.note;
        if (note) {
          if (!firstNote) firstNote = note;
          actions.addNoteToList({
            id: note.id,
            userId: note.userId,
            title: note.title,
            contentText: note.contentText || "",
            notebookId: note.notebookId,
            workspaceId: note.workspaceId ?? null,
            isPinned: note.isPinned || 0,
            isFavorite: note.isFavorite || 0,
            isLocked: note.isLocked || 0,
            isArchived: note.isArchived || 0,
            isTrashed: note.isTrashed || 0,
            version: note.version || 1,
            sortOrder: note.sortOrder || 0,
            updatedAt: note.updatedAt,
            createdAt: note.createdAt,
            contentFormat: note.contentFormat,
            colorMark: note.colorMark ?? null,
          } as NoteListItem);
        }
        okCount++;
      } catch (err: any) {
        console.error("导入文件失败:", f.name, err);
        failCount++;
      }
    }

    // 单文件成功：直接打开；多文件成功：仅汇总 toast，不强行切换打开的笔记。
    if (firstNote && supported.length === 1) {
      actions.setActiveNote(firstNote);
      actions.setMobileView("editor");
    }
    if (okCount > 0) {
      revealCreatedKnowledgeTreeNote(selectedKnowledgeTreeParentId);
      emitKnowledgeTreeRefresh("notes-imported-from-note-list");
    }
    actions.refreshNotebooks();

    if (okCount > 0 && failCount === 0) {
      toast.success(`导入成功 ${okCount} 个文件`);
    } else if (okCount > 0 && failCount > 0) {
      toast.warning(`导入完成：成功 ${okCount} 个，失败 ${failCount} 个`);
    } else {
      toast.error(t("knowledgeTreeUi.importFailed"));
    }
  }, [state.selectedNotebookId, state.notebooks, actions, selectedKnowledgeTreeParentId, t]);

  // 拖拽排序处理（桌面端 HTML5 Drag API）
  const handleDragStart = useCallback((e: React.DragEvent, noteId: string) => {
    setDragNoteId(noteId);
    desktopDropZoneRef.current = null;
    setTouchDropZone(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("application/x-nowen-note", noteId);
    e.dataTransfer.setData("text/plain", noteId);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, noteId: string) => {
    e.preventDefault();
    // 外部文件：显示 copy 光标 + 不高亮某条笔记（避免误导用户以为在替换该条）
    if (hasExternalFiles(e)) {
      e.dataTransfer.dropEffect = "copy";
      if (dragOverNoteId) setDragOverNoteId(null);
      if (desktopDropZoneRef.current !== null) {
        desktopDropZoneRef.current = null;
        setTouchDropZone(null);
      }
      return;
    }
    const source = sortedNotes.find((note) => note.id === dragNoteId);
    const target = sortedNotes.find((note) => note.id === noteId);
    if (!source || !target || !canNotesBeReorderedTogether(source, target)) {
      e.dataTransfer.dropEffect = "none";
      if (dragOverNoteId) setDragOverNoteId(null);
      if (desktopDropZoneRef.current !== null) {
        desktopDropZoneRef.current = null;
        setTouchDropZone(null);
      }
      return;
    }
    const zone = getDropZoneFromClientY(e.clientY, e.currentTarget.getBoundingClientRect());
    e.dataTransfer.dropEffect = "move";
    if (noteId !== dragOverNoteId) {
      setDragOverNoteId(noteId);
    }
    if (desktopDropZoneRef.current !== zone) {
      desktopDropZoneRef.current = zone;
      setTouchDropZone(zone);
    }
  }, [dragNoteId, dragOverNoteId, sortedNotes]);

  const handleDragEnd = useCallback(() => {
    setDragNoteId(null);
    setDragOverNoteId(null);
    desktopDropZoneRef.current = null;
    setTouchDropZone(null);
  }, []);

  // 列表空白区域兜底：用户拖文件到没有笔记的位置也能识别（方案 B：全列表都收）
  const handleListDragOver = useCallback((e: React.DragEvent) => {
    if (!hasExternalFiles(e)) return; // 内部排序拖拽走 NoteCard 的处理，不抢
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handleListDrop = useCallback((e: React.DragEvent) => {
    if (!hasExternalFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleExternalFilesDrop(e.dataTransfer.files);
    }
  }, [handleExternalFilesDrop]);

  const handleDrop = useCallback(async (e: React.DragEvent, targetNoteId: string) => {
    e.preventDefault();
    // 外部文件优先：拖到任意笔记上也走"导入到当前笔记本"，不替换/合并那条笔记
    if (hasExternalFiles(e) && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      setDragOverNoteId(null);
      handleExternalFilesDrop(e.dataTransfer.files);
      return;
    }
    const sourceId = dragNoteId;
    const dropZone = desktopDropZoneRef.current
      ?? getDropZoneFromClientY(e.clientY, e.currentTarget.getBoundingClientRect());
    setDragNoteId(null);
    setDragOverNoteId(null);
    desktopDropZoneRef.current = null;
    setTouchDropZone(null);
    if (!sourceId || sourceId === targetNoteId) return;

    const result = reorderNotesWithinNotebook(sortedNotes, sourceId, targetNoteId, dropZone);
    if (!result) {
      const source = sortedNotes.find((n) => n.id === sourceId);
      const target = sortedNotes.find((n) => n.id === targetNoteId);
      if (source && target && source.notebookId !== target.notebookId) {
        toast.warning(t("noteList.sortSameNotebook"));
      }
      return;
    }

    // 更新本地状态
    actions.setNotes(result.notes);
    try {
      await api.reorderNotes(result.items);
      emitKnowledgeTreeRefresh("notes-reordered-from-note-list");
      toast.success(t("noteList.orderSaved"));
    } catch (err) {
      console.error("Failed to reorder notes:", err);
      toast.error(t("noteList.saveOrderFailed"));
      await fetchNotes(); // 回滚
    }
  }, [dragNoteId, sortedNotes, actions, fetchNotes, t]);

  // 移动端触摸拖拽处理（仅在排序模式下通过固定拖动手柄触发，避免滑动列表误触改排序）
  const handleDragHandleTouchStart = useCallback((noteId: string, e: React.TouchEvent) => {
    if (!showTouchDragHandle) return;
    const touch = e.touches[0];
    if (!touch) return;
    const source = sortedNotes.find((note) => note.id === noteId);
    if (!source || source.isLocked === 1) return;
    e.stopPropagation();
    touchDragRef.current = {
      noteId,
      startY: touch.clientY,
      startX: touch.clientX,
      currentY: touch.clientY,
      isDragging: true,
      targetId: null,
      zone: null,
      rawTargetId: null,
    };
    setDragNoteId(noteId);
    setDragOverNoteId(null);
    setTouchDropZone(null);
    haptic.light();
  }, [showTouchDragHandle, sortedNotes]);

  const handleDragHandleTouchMove = useCallback((e: React.TouchEvent) => {
    const td = touchDragRef.current;
    if (!td || !td.isDragging) return;
    const touch = e.touches[0];
    if (!touch) return;
    e.stopPropagation();
    td.currentY = touch.clientY;

    const cardRects: [string, DOMRect][] = [];
    noteCardRefs.current.forEach((el, id) => {
      cardRects.push([id, el.getBoundingClientRect()]);
    });
    const hit = findTouchDropTarget(touch.clientY, td.noteId, cardRects);
    td.rawTargetId = hit?.noteId ?? null;

    if (!hit) {
      td.targetId = null;
      td.zone = null;
      setDragOverNoteId(null);
      setTouchDropZone(null);
      return;
    }

    const source = sortedNotes.find((note) => note.id === td.noteId);
    const target = sortedNotes.find((note) => note.id === hit.noteId);
    if (!source || !target || !canNotesBeReorderedTogether(source, target)) {
      td.targetId = null;
      td.zone = null;
      setDragOverNoteId(null);
      setTouchDropZone(null);
      return;
    }

    td.targetId = hit.noteId;
    td.zone = hit.zone;
    setDragOverNoteId(hit.noteId);
    setTouchDropZone(hit.zone);
  }, [sortedNotes]);

  const handleDragHandleTouchCancel = useCallback((e?: React.TouchEvent) => {
    e?.stopPropagation();
    touchDragRef.current = null;
    setDragNoteId(null);
    setDragOverNoteId(null);
    setTouchDropZone(null);
  }, []);

  const handleDragHandleTouchEnd = useCallback(async (e?: React.TouchEvent) => {
    e?.stopPropagation();
    const td = touchDragRef.current;
    touchDragRef.current = null;

    setDragNoteId(null);
    setDragOverNoteId(null);
    setTouchDropZone(null);

    if (!td || !td.isDragging) return;

    const sourceId = td.noteId;
    const targetId = td.targetId;
    const zone = td.zone;

    if (!targetId || !zone || sourceId === targetId) {
      if (td.rawTargetId) {
        const source = sortedNotes.find((n) => n.id === sourceId);
        const rawTarget = sortedNotes.find((n) => n.id === td.rawTargetId);
        if (source && rawTarget && source.notebookId !== rawTarget.notebookId) {
          toast.warning(t("noteList.sortSameNotebook"));
        }
      }
      return;
    }

    const result = reorderNotesWithinNotebook(sortedNotes, sourceId, targetId, zone);
    if (!result) return;

    actions.setNotes(result.notes);
    haptic.medium();

    try {
      await api.reorderNotes(result.items);
      emitKnowledgeTreeRefresh("notes-reordered-from-note-list");
      toast.success(t("noteList.orderSaved"));
    } catch (err) {
      console.error("Failed to reorder notes:", err);
      toast.error(t("noteList.saveOrderFailed"));
      await fetchNotes();
    }
  }, [sortedNotes, actions, fetchNotes, t]);

  const viewTitles: Record<string, string> = {
    all: t('noteList.allNotes'),
    notebook: (mobileLiteActive && state.selectedNotebookId && notebookPaths.get(state.selectedNotebookId)?.path)
      || state.notebooks.find((n) => n.id === state.selectedNotebookId)?.name || t('noteList.notebook'),
    favorites: t('noteList.favorite'),
    trash: t('sidebar.trash'),
    search: t('noteList.search', { query: state.searchQuery }),
    // TAG-FILTER-MULTI-01: 多标签标题
    tag: state.selectedTagIds.length === 0
      ? t('noteList.tag')
      : state.selectedTagIds.length === 1
        ? `# ${state.tags.find((tg) => tg.id === state.selectedTagIds[0])?.name || t('noteList.tag')}`
        : state.selectedTagIds.map((id) => `#${state.tags.find((tg) => tg.id === id)?.name || "?"}`).join(" + "),
  };

  return (
    <div className="w-full min-w-0 h-full bg-app-surface border-r border-app-border flex flex-col transition-colors relative">
      {/* Mobile Header */}
      {mobileLiteActive || isMobileInlineSearchActive ? (
        <header
          data-mobile-lite-list-header=""
          className="flex items-center justify-between gap-2 px-3 py-2 border-b border-app-border bg-app-surface md:hidden relative z-40 shrink-0"
          style={{ paddingTop: "calc(var(--safe-area-top) + 4px)" }}
        >
          {isMobileInlineSearchActive ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-app-border bg-app-bg px-3 min-h-[44px] focus-within:border-accent-primary">
                <Search size={16} className="shrink-0 text-tx-tertiary" aria-hidden="true" />
                <input
                  ref={liteSearchInputRef}
                  data-mobile-lite-search-input=""
                  type="search"
                  inputMode="search"
                  autoComplete="off"
                  value={liteSearchText}
                  onChange={(e) => setLiteSearchText(e.target.value)}
                  onFocus={() => {
                    window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: true } }));
                  }}
                  onBlur={() => {
                    window.dispatchEvent(new CustomEvent(MOBILE_LITE_SEARCH_FOCUS_CHANGED_EVENT, { detail: { focused: false } }));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      closeLiteSearch();
                    }
                  }}
                  placeholder={t("mobileLite.header.searchPlaceholder")}
                  aria-label={t("mobileLite.header.searchPlaceholder")}
                  className="min-w-0 flex-1 bg-transparent text-sm text-tx-primary outline-none placeholder:text-tx-tertiary"
                />
                {liteSearchText && (
                  <button
                    type="button"
                    onClick={() => {
                      setLiteSearchText("");
                      actions.setSearchQuery("");
                      liteSearchInputRef.current?.focus();
                    }}
                    aria-label={t("mobileLite.header.clearSearch")}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-tx-tertiary active:bg-app-hover"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
              <button
                type="button"
                data-mobile-lite-search-cancel=""
                onClick={closeLiteSearch}
                className="min-h-[44px] shrink-0 rounded-xl px-2.5 text-sm font-medium text-accent-primary active:bg-app-hover"
              >
                {t("mobileLite.header.cancelSearch")}
              </button>
            </div>
          ) : (
            <>
              <MobileLiteWorkspaceSwitcher viewTitle={viewTitles[state.viewMode] || t("noteList.allNotes")} />
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  data-mobile-lite-favorites-toggle=""
                  onClick={() => {
                    actions.setSelectedNotebook(null);
                    actions.clearSelectedTags();
                    actions.setViewMode(state.viewMode === "favorites" ? "all" : "favorites");
                  }}
                  aria-label={t("mobileLite.header.favoritesToggle")}
                  aria-pressed={state.viewMode === "favorites"}
                  className={cn(
                    "flex h-11 w-11 items-center justify-center rounded-xl transition-colors",
                    state.viewMode === "favorites"
                      ? "bg-amber-500/12 text-amber-500"
                      : "text-tx-secondary active:bg-app-hover",
                  )}
                >
                  <Star size={19} className={state.viewMode === "favorites" ? "fill-current" : undefined} />
                </button>
                <button
                  type="button"
                  onClick={(e) => { sortBtnRef.current = e.currentTarget; setShowSortMenu((v) => !v); }}
                  aria-expanded={showSortMenu}
                  aria-haspopup="menu"
                  aria-label={t("noteList.sortBy")}
                  className={cn(
                    "flex h-11 w-11 items-center justify-center rounded-xl transition-colors",
                    sortPref.by !== "manual"
                      ? "bg-accent-primary/10 text-accent-primary"
                      : "text-tx-secondary active:bg-app-hover",
                  )}
                >
                  <ArrowUpDown size={19} />
                </button>
              </div>
            </>
          )}
        </header>
      ) : (
      <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-app-border md:hidden relative z-40" style={{ paddingTop: 'calc(var(--safe-area-top) + 4px)' }}>
        <button
          onClick={() => actions.setMobileSidebar(true)}
          className="shrink-0 p-2 -ml-2 rounded-lg text-tx-secondary hover:bg-app-hover active:bg-app-active"
        >
          <Menu size={24} />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-center text-sm font-semibold text-tx-primary">{viewTitles[state.viewMode]}</h2>
        <div className="flex shrink-0 items-center gap-1 relative">
          <button
            type="button"
            data-mobile-list-search-trigger=""
            onClick={openMobileInlineSearch}
            aria-label={t("mobileLite.nav.search")}
            title={t("mobileLite.nav.search")}
            className={cn(
              "p-1.5 rounded-md transition-colors",
              state.viewMode === "search"
                ? "text-accent-primary bg-accent-primary/10"
                : "text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary",
            )}
          >
            <Search size={18} />
          </button>
          {aiAvailable && <button onClick={openAICollaboration} aria-label={t("aiCollaboration.entry")} title={t("aiCollaboration.entry")} className="shrink-0 rounded-lg p-2 text-accent-primary hover:bg-app-hover"><Sparkles size={18} /></button>}
          {/* 移动端排序按钮（搜索/回收站不显示） */}
          {state.viewMode !== "search" && (
            <button
              onClick={(e) => { sortBtnRef.current = e.currentTarget; setShowSortMenu((v) => !v); }}
              aria-expanded={showSortMenu}
              aria-haspopup="menu"
              className={cn(
                "p-1.5 rounded-md transition-colors relative",
                sortPref.by !== "manual"
                  ? "text-accent-primary bg-accent-primary/10"
                  : "text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary"
              )}
              title={t("noteList.sortBy")}
            >
              <ArrowUpDown size={18} />
            </button>
          )}
          {/* 移动端日历筛选按钮 */}
          {state.viewMode !== "search" && (
            <button
              onClick={() => setShowCalendar(!showCalendar)}
              title={t("noteList.calendarTitle")}
              aria-label={t("noteList.calendarTitle")}
              className={cn(
                "p-1.5 rounded-md transition-colors relative",
                showCalendar || dateFilter
                  ? "text-accent-primary bg-accent-primary/10"
                  : "text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary"
              )}
            >
              <CalendarDays size={18} />
              {dateFilter && (
                <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-accent-primary" />
              )}
            </button>
          )}
            <button
              ref={createMenuAnchorDesktopRef}
              type="button"
              className="h-8 px-2 flex items-center gap-1 rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary transition-colors"
              title={t("note.contextMenu.create")}
              aria-label={t("note.contextMenu.create")}
              aria-haspopup="menu"
              aria-expanded={createMenuOpen && createMenuSource === "desktop"}
              onClick={() => {
                setCreateNoteMenuSource("desktop");
                setCreateNoteMenuOpen((v) => !v);
              }}
            >
              <Plus size={18} />
            </button>

        </div>
      </header>
      )}

      {/* Desktop Header */}
      <div
        className="hidden md:flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 py-2 border-b border-app-border relative z-40"
        data-note-list-desktop-header
        data-note-workspace-layout={layoutMode}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <FileText size={16} className="shrink-0 text-accent-primary" />
          <h2 className="min-w-0 truncate text-sm font-medium text-tx-primary" title={viewTitles[state.viewMode]}>{viewTitles[state.viewMode]}</h2>
        </div>
        <div className="flex shrink-0 items-center gap-1 relative">
          {/* 列表选项保持可辨认；排序本身不代表筛选已开启。 */}
          {state.viewMode !== "search" && (
            <button
              type="button"
              onClick={(e) => { sortBtnRef.current = e.currentTarget; setShowSortMenu((v) => !v); }}
              aria-expanded={showSortMenu}
              aria-haspopup="menu"
              className={cn(
                "h-7 px-2 inline-flex shrink-0 items-center gap-1 rounded-md text-xs transition-colors relative",
                showSortMenu || hasActiveFilters
                  ? "text-accent-primary bg-accent-primary/10"
                  : "text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary"
              )}
              title={t("noteList.listOptions")}
              aria-label={t("noteList.listOptions")}
            >
              <SlidersHorizontal size={14} className="shrink-0" />
              <span>{t("noteList.listOptions")}</span>
              <ChevronDown size={12} className="shrink-0" />
            </button>
          )}
            <button
              ref={createMenuAnchorMobileRef}
              type="button"
              className="h-7 px-1.5 flex items-center gap-0.5 rounded-md text-tx-tertiary hover:bg-app-hover hover:text-tx-secondary transition-colors"
              title={t("note.contextMenu.create")}
              aria-label={t("note.contextMenu.create")}
              aria-haspopup="menu"
              aria-expanded={createMenuOpen && createMenuSource === "mobile"}
              onClick={() => {
                setCreateNoteMenuSource("mobile");
                setCreateNoteMenuOpen((v) => !v);
              }}
            >
              <Plus size={15} />
            </button>

        </div>
      </div>

      {showSortMenu && (
        <SortMenu value={effectiveSortPref} anchorRef={sortBtnRef}
          onChange={(next) => { setSortPref(next); saveSortPref(next); }}
          onClose={() => setShowSortMenu(false)}
          showNoteTime={showNoteTime}
          onToggleShowTime={() => userPrefs.setPref("showNoteListUpdatedTime", !showNoteTime)}
          showDividers={showDividers}
          onToggleDividers={() => userPrefs.setPref("showNoteListDividers", !showDividers)}
          titleOnly={titleOnly}
          onToggleTitleOnly={() => userPrefs.setPref("noteListTitleOnly", !titleOnly)}
          pinnedFirst={pinnedFirst}
          onTogglePinnedFirst={() => {
            setPinnedFirst((prev) => {
              const next = !prev;
              savePinnedFirstPref(next);
              return next;
            });
          }}
          allowManualSort={state.viewMode !== "all"}
          onToggleCalendar={() => setShowCalendar((v) => !v)}
          touchReorderMode={touchReorderMode}
          onToggleTouchReorderMode={showTouchReorderAction ? handleToggleTouchReorderMode : undefined}
        />
      )}

      {dateFilter && state.viewMode !== "search" && (
        <div className="flex items-center gap-1.5 px-3 py-1 border-b border-app-border/50 text-xs text-accent-primary">
          <CalendarDays size={12} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{t("noteList.activeDateFilter", { date: dateFilter })}</span>
          <button type="button" onClick={() => setDateFilter(null)} title={t("noteList.clearFilter")} aria-label={t("noteList.clearFilter")} className="p-1 rounded hover:bg-app-hover"><X size={12} /></button>
        </div>
      )}

      {/* 日历筛选面板 */}
      {showCalendar && state.viewMode !== "search" && (
        <div className="border-b border-app-border bg-app-surface max-md:animate-in max-md:slide-in-from-top max-md:duration-200">
          <MiniCalendarFilter
            selectedDate={dateFilter}
            onSelect={(d) => setDateFilter(d)}
            onClear={() => setDateFilter(null)}
            dateCounts={dateCounts}
          />
        </div>
      )}

      {showTouchDragHandle && (
        <div
          data-note-list-reorder-banner=""
          className="flex shrink-0 items-center justify-between gap-2 border-b border-accent-primary/25 bg-accent-primary/10 px-3 py-1.5"
        >
          <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-accent-primary">
            <GripVertical size={14} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{t("noteList.reorderModeHint")}</span>
          </span>
          <button
            type="button"
            data-note-list-reorder-done=""
            onClick={exitTouchReorderMode}
            className="shrink-0 rounded-md bg-accent-primary px-2.5 py-1 text-xs font-medium text-white transition-opacity active:opacity-80"
          >
            {t("noteList.reorderDone")}
          </button>
        </div>
      )}

      {/* TAG-FILTER-MULTI-01: 已选标签 chip 区域 */}
      {state.selectedTagIds.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 py-1.5 border-b border-app-border/50">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {state.selectedTagIds.map((tagId) => {
              const tag = state.tags.find((t) => t.id === tagId);
              if (!tag) return null;
              return (
                <span
                  key={tag.id}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-accent-primary/10 text-accent-primary shrink-0 max-w-[120px]"
                  title={tag.name}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: tag.color }}
                  />
                  <span className="truncate">{tag.name}</span>
                  <button
                    type="button"
                    aria-label={t("noteList.removeTagFilter", { name: tag.name })}
                    onClick={() => {
                      actions.toggleSelectedTag(tag.id);
                      // 如果移除后没有标签了，回到之前的视图（笔记本 or 全部）
                      if (state.selectedTagIds.length <= 1) {
                        if (state.selectedNotebookId) {
                          actions.setViewMode("notebook");
                        } else {
                          actions.setViewMode("all");
                        }
                      }
                    }}
                    className="ml-0.5 hover:text-accent-primary/70 transition-colors shrink-0"
                  >
                    <X size={10} />
                  </button>
                </span>
              );
            })}
          </div>
          {state.selectedTagIds.length > 1 && (
            <button
              onClick={() => {
                actions.clearSelectedTags();
                // RV1 修复：清空标签不改变 viewMode 上下文
                // 回到笔记本视图或全部笔记，不误伤笔记本筛选
                if (state.selectedNotebookId) {
                  actions.setViewMode("notebook");
                } else {
                  actions.setViewMode("all");
                }
              }}
              className="text-[10px] text-tx-tertiary hover:text-accent-primary transition-colors shrink-0"
            >
              {t('noteList.clearFilter') || "清空"}
            </button>
          )}
        </div>
      )}

      {/* 三栏布局：明确区分当前层级和递归范围，避免左侧总数与中栏结果产生“文件丢失”错觉。 */}
      {showThreeColumnFolderContents ? (
        <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-app-border/50 px-3 py-1.5">
          <span className="min-w-0 text-xs text-tx-secondary" role="status">
            {hasActiveFilters
              ? t("noteList.matchCount", { count: sortedNotes.length })
              : currentFolderOnly
              ? t("noteList.currentFolderCount", {
                  direct: displayedDirectNoteCount,
                  total: displayedTotalNoteCount,
                  defaultValue: "本层 {{direct}} 篇 · 共 {{total}} 篇",
                })
              : t("noteList.recursiveFolderCount", {
                  total: displayedTotalNoteCount,
                  defaultValue: "共 {{total}} 篇",
                })}
          </span>
          <div
            className="flex shrink-0 items-center rounded-md bg-app-hover p-0.5"
            role="group"
            aria-label={t("noteList.folderScope", { defaultValue: "文件夹展示范围" })}
          >
            {(["current", "recursive"] as const).map((mode) => {
              const active = folderScopeMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    const nextMode: ThreeColumnFolderScopeMode = mode;
                    setFolderScopeMode(nextMode);
                    saveThreeColumnFolderScopeMode(nextMode);
                  }}
                  className={cn(
                    "rounded px-2 py-1 text-xs font-medium transition-colors",
                    active
                      ? "bg-app-elevated text-tx-primary shadow-sm"
                      : "text-tx-tertiary hover:text-tx-secondary",
                  )}
                >
                  {mode === "current"
                    ? t("noteList.currentLevel", { defaultValue: "本层" })
                    : t("noteList.includeSubfolders", { defaultValue: "含子目录" })}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="shrink-0 border-b border-app-border/50 px-3 py-1.5">
          <span className="text-xs text-tx-secondary" role="status">{t(hasActiveFilters || state.viewMode === "search" ? "noteList.matchCount" : "common.noteCount", { count: sortedNotes.length + visibleMindmaps.length })}{pageCursor ? "+" : ""}</span>
        </div>
      )}



      {showThreeColumnFolderContents && hasVisibleChildFolders && (
        <section
          data-three-column-child-folders
          className="border-b border-app-border/50 px-2 py-2"
          aria-label={t("noteList.childFolders", { defaultValue: "子文件夹" })}
        >
          <div className="mb-1.5 flex items-center justify-between px-1">
            <span className="text-[10px] font-medium uppercase tracking-wide text-tx-tertiary">
              {t("noteList.childFolders", { defaultValue: "子文件夹" })}
            </span>
            <span className="text-[10px] text-tx-tertiary">{visibleChildFolders.length}</span>
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
            {visibleChildFolders.map((folder) => (
              <button
                key={folder.node.id}
                type="button"
                onClick={() => requestKnowledgeTreeFolderOpen(folder.node)}
                className="group flex w-full items-center gap-2 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors hover:border-app-border hover:bg-app-hover"
                title={folder.node.title}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-amber-500/10 text-amber-500">
                  {folder.node.icon
                    ? <span className="text-sm leading-none">{folder.node.icon}</span>
                    : <Folder size={15} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1">
                    <span className="truncate text-xs font-medium text-tx-primary">{folder.node.title}</span>
                    {!!folder.node.isPasswordProtected && <Lock size={11} className="shrink-0 text-tx-tertiary" />}
                  </span>
                  <span className="mt-0.5 block text-[10px] text-tx-tertiary">
                    {t("noteList.folderNoteCount", {
                      count: folder.totalNoteCount,
                      defaultValue: "{{count}} 篇笔记",
                    })}
                  </span>
                </span>
                <ChevronRight size={14} className="shrink-0 text-tx-tertiary transition-transform group-hover:translate-x-0.5" />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 多选操作栏 */}
      {selectedIds.size > 0 && (
        <div className="flex min-w-0 items-center justify-between gap-2 px-3 py-2 bg-accent-primary/10 border-y border-accent-primary/20">
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-accent-primary">
            {t('noteList.selectedCount', { count: selectedIds.size })}
          </span>
          <div className="flex min-w-0 shrink items-center gap-1 overflow-x-auto">

              <>
                <button
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-accent-primary text-white hover:bg-accent-primary/90 transition-colors"
                  onClick={() => {
                    const ids = Array.from(selectedIds).filter((id) => {
                      const n = state.notes.find((x) => x.id === id);
                      return n && !n.isLocked;
                    });
                    if (ids.length === 0) {
                      toast.warning(t('editor.lockedBanner'));
                      return;
                    }
                    const first = state.notes.find((n) => n.id === ids[0]);
                    // 与右键菜单同样做跨 workspace 防护
                    const wsSet = new Set<string | null>(
                      ids.map((id) => {
                        const n = state.notes.find((x) => x.id === id);
                        return (n?.workspaceId || null) as string | null;
                      }),
                    );
                    if (wsSet.size > 1) {
                      toast.warning(t("noteList.moveSeparately"));
                      return;
                    }
                    const [sourceWs] = Array.from(wsSet);
                    setMoveModal({
                      noteIds: ids,
                      noteTitle: first?.title || "",
                      notebookId: first?.notebookId || "",
                      sourceWorkspaceId: sourceWs ?? null,
                    });
                  }}
                  title={t('noteList.moveSelected')}
                >
                  <FolderInput size={12} />
                  <span>{t('noteList.moveSelected')}</span>
                </button>
                {/* ── P4：批量 AI 操作 ──
                    两颗按钮复用当前 selectedIds；运行中按钮 disabled 并替换为进度文本，
                    避免用户误触发二次请求把额度烧掉。 */}
                {aiAvailable && <button
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md text-violet-600 dark:text-violet-400 hover:bg-violet-500/10 disabled:opacity-50 disabled:cursor-wait transition-colors"
                  onClick={bulkAiGenerateTags}
                  disabled={!!bulkAiRunning}
                  title={t('noteList.bulkAiTagsTip') || "为所选笔记批量生成标签"}
                >
                  {bulkAiRunning?.kind === "tags" ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <TagIcon size={12} />
                  )}
                  <span>
                    {bulkAiRunning?.kind === "tags"
                      ? `${bulkAiRunning.done}/${bulkAiRunning.total}`
                      : (t('noteList.bulkAiTags') || "AI 标签")}
                  </span>
                </button>}
                {aiAvailable && <button
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md text-violet-600 dark:text-violet-400 hover:bg-violet-500/10 disabled:opacity-50 disabled:cursor-wait transition-colors"
                  onClick={bulkAiClassify}
                  disabled={!!bulkAiRunning || !!classifyScanning}
                  title={t('noteList.bulkAiClassifyTip') || "AI 自动归类（先扫描，再人工确认是否移动）"}
                >
                  {(bulkAiRunning?.kind === "classify" || classifyScanning) ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Sparkles size={12} />
                  )}
                  <span>
                    {classifyScanning
                      ? `${t('noteList.bulkAiClassifyScanning') || 'AI 扫描中'} ${classifyScanning.done}/${classifyScanning.total}`
                      : bulkAiRunning?.kind === "classify"
                      ? `${bulkAiRunning.done}/${bulkAiRunning.total}`
                      : (t('noteList.bulkAiClassify') || "AI 归类")}
                  </span>
                </button>}
                <button
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md text-red-500 hover:bg-red-500/10 transition-colors"
                  onClick={() => {
                    const ids = Array.from(selectedIds).filter((id) => {
                      const n = state.notes.find((x) => x.id === id);
                      return n && !n.isLocked;
                    });
                    if (ids.length === 0) {
                      toast.warning(t('editor.lockedBanner'));
                      return;
                    }
                    if (state.activeNote && ids.includes(state.activeNote.id)) actions.setActiveNote(null);
                    for (const id of ids) {
                      actions.removeNoteFromList(id);
                      actions.removeNoteTab(id);
                    }
                    setSelectedIds(new Set());
                    setLastClickedId(null);
                    haptic.heavy();
                    Promise.all(ids.map((id) => api.updateNote(id, { isTrashed: 1 } as any)))
                      .then(() => {
                        actions.refreshNotebooks();
                        actions.refreshNotes();
                        toast.success(t('noteList.bulkTrashSuccess', { count: ids.length }));
                      })
                      .catch((err) => {
                        console.error(err);
                        actions.refreshNotes();
                      });
                  }}
                  title={t('noteList.trashSelected')}
                >
                  <Trash2 size={12} />
                </button>
              </>

            <button
              className="inline-flex items-center p-1 rounded-md text-tx-secondary hover:bg-app-hover transition-colors"
              onClick={() => {
                setSelectedIds(new Set());
                setLastClickedId(null);
              }}
              title={t('noteList.clearSelection')}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* List - 包裹下拉刷新（仅移动端生效，桌面端不影响）。普通列表限定 Radix
          内容容器为 block，防止其默认 display:table 被长标题撑宽。 */}
      {/* 拖拽外部文件兜底层：让用户拖到列表的任意位置（含空白处、虚拟列表、骨架屏）
          都能触发文件导入（方案 B）。NoteCard 自身也在 handleDrop 里做了同源判断，
          这里只是兜底处理“没落到任何笔记上”的情况。dragover 必须 preventDefault
          才能让 drop 事件触发。

          视觉反馈：isFileDragging 为真时在列表上覆一层高亮边框 + 中央提示卡片，
          让用户明确“此区域可以接收文件”。overlay 用 pointer-events:none 以免吃事件。 */}
      <div
        className={cn(
          "flex-1 min-h-0 min-w-0 flex flex-col relative transition-colors duration-150",
          isFileDragging && "bg-accent-primary/5",
        )}
        onDragEnter={(e) => {
          if (!hasExternalFiles(e)) return;
          fileDragDepthRef.current += 1;
          if (!isFileDragging) setIsFileDragging(true);
        }}
        onDragOver={(e) => {
          handleListDragOver(e);
          // dragenter 有时丢失（拖拽从外部进入同时靶子元素）；在这里兑底一次。
          if (hasExternalFiles(e) && !isFileDragging) {
            fileDragDepthRef.current = Math.max(fileDragDepthRef.current, 1);
            setIsFileDragging(true);
          }
        }}
        onDragLeave={(e) => {
          if (!hasExternalFiles(e)) return;
          fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
          if (fileDragDepthRef.current === 0) setIsFileDragging(false);
        }}
        onDrop={(e) => {
          fileDragDepthRef.current = 0;
          setIsFileDragging(false);
          handleListDrop(e);
        }}
      >
        {/* 拖拽接收提示 Overlay：仅在 isFileDragging=true 时渲染。
            pointer-events: none 让鼠标/拖拽事件穿透到下层，避免拖拽中途 hover
            到 overlay 上触发 leave、导致提示闪烁。 */}
        {isFileDragging && (
          <div
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center p-6"
            aria-hidden="true"
          >
            {/* 虚线边框：贴边画，明确“接收区域”边界 */}
            <div className="absolute inset-2 rounded-xl border-2 border-dashed border-accent-primary/60" />
            {/* 中央提示卡片 */}
            <div className="relative flex flex-col items-center gap-2 px-5 py-4 rounded-xl bg-app-elevated/95 backdrop-blur-sm shadow-lg border border-accent-primary/30 max-w-[260px] text-center">
              <div className="w-10 h-10 rounded-full bg-accent-primary/15 flex items-center justify-center">
                <FileUp size={20} className="text-accent-primary" />
              </div>
              <p className="text-sm font-medium text-tx-primary">
                {t('noteList.dropToImportTitle', { defaultValue: '释放以导入' })}
              </p>
              <p className="text-xs text-tx-tertiary leading-relaxed">
                {t('noteList.dropToImportHint', {
                  defaultValue: '导入到《{{name}}》・支持 .md / .docx / .pptx / .xlsx / .html / .txt',
                  name: state.notebooks.find((n) => n.id === state.selectedNotebookId)?.name
                    || t('noteList.notebook', { defaultValue: '当前笔记本' }),
                })}
              </p>
            </div>
          </div>
        )}
      {/* P1：置顶笔记超过 3 篇时收拢为可折叠分区，避免霸屏遮挡刚编辑的笔记 */}
      {pinnedPartition.shouldCollapseGroup && (
        <section
          data-note-list-pinned-section=""
          className="shrink-0 border-b border-app-border/70 bg-app-surface/70"
        >
          <button
            type="button"
            data-note-list-pinned-toggle=""
            aria-expanded={pinnedSectionExpanded}
            onClick={() => setPinnedSectionExpanded((prev) => !prev)}
            className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs font-medium text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary"
          >
            {pinnedSectionExpanded ? <ChevronDown size={13} className="shrink-0 text-tx-tertiary" /> : <ChevronRight size={13} className="shrink-0 text-tx-tertiary" />}
            <Pin size={12} className="shrink-0 text-accent-primary" />
            <span className="truncate">{t("noteList.pinnedGroupTitle", { defaultValue: "已置顶" })}</span>
            <span className="rounded-full bg-accent-primary/10 px-1.5 py-0.2 text-[10px] font-medium text-accent-primary">
              {pinnedPartition.pinned.length}
            </span>
          </button>
          {pinnedSectionExpanded && (
            <div className="max-h-72 space-y-1 overflow-y-auto px-2 pb-2 pt-0.5">
              {pinnedPartition.pinned.map((note, noteIndex) => {
                const resolvedParent = resolveNoteParentLabel(note);
                return (
                  <NoteCard
                    sidebarTextStyle={sidebarTextStyle}
                    key={note.id}
                    layoutDependency={noteOrderSignature}
                    cardRef={(el) => {
                      if (el) noteCardRefs.current.set(note.id, el);
                      else noteCardRefs.current.delete(note.id);
                    }}
                    note={note}
                    isActive={activeListItemId === note.id}
                    isContextTarget={menu.isOpen && menu.targetId === note.id}
                    isShared={sharedNoteIds.has(note.id)}
                    isSelected={selectedIds.has(note.id)}
                    onClick={(e) => handleSelectNote(note.id, e)}
                    onContextMenu={(e) => {
                      if (touchReorderMode) {
                        e.preventDefault();
                        return;
                      }
                      openMenu(e, note.id, "note");
                    }}
                    draggable={useHtmlNoteDragging}
                    onDragStart={(e) => handleDragStart(e, note.id)}
                    onDragOver={(e) => handleDragOver(e, note.id)}
                    onDragEnd={handleDragEnd}
                    onDrop={(e) => handleDrop(e, note.id)}
                    isDragOver={dragOverNoteId === note.id}
                    dropZone={dragOverNoteId === note.id ? touchDropZone : null}
                    showTouchDragHandle={showTouchDragHandle}
                    isTouchDragging={showTouchDragHandle && dragNoteId === note.id}
                    onDragHandleTouchStart={(e) => handleDragHandleTouchStart(note.id, e)}
                    onDragHandleTouchMove={handleDragHandleTouchMove}
                    onDragHandleTouchEnd={handleDragHandleTouchEnd}
                    onDragHandleTouchCancel={handleDragHandleTouchCancel}
                    searchQuery={state.searchQuery || undefined}
                    showNoteTime={showNoteTime}
                    showDivider={showDividers && noteIndex < pinnedPartition.pinned.length - 1}
                    titleOnly={titleOnly}
                    notebookLabel={resolvedParent.label}
                    notebookPath={resolvedParent.path}
                    parentIsDocument={resolvedParent.parentIsDocument}
                    dragHint={noteDragHint}
                  />
                );
              })}
            </div>
          )}
        </section>
      )}
      <PullToRefresh onRefresh={handlePullRefresh} disabled={touchReorderMode}>
        {/* 笔记数量较少时使用普通渲染，较多时使用虚拟滚动 */}
        {mainListNotes.length > 100 ? (
          <VirtualNoteList
            sidebarTextStyle={sidebarTextStyle}
            notes={mainListNotes}
            onNearEnd={pageCursor && pageStatus === "idle" ? loadMore : undefined}
            scrollScopeKey={notesQueryKey}
            activeNoteId={activeListItemId}
            revealNoteId={readyRevealNoteId}
            onNoteRevealed={finishNoteReveal}
            menuState={{ isOpen: menu.isOpen, targetId: menu.targetId }}
            sharedNoteIds={sharedNoteIds}
            selectedIds={selectedIds}
            onSelectNote={handleSelectNote}
            onContextMenu={(e, noteId) => {
              if (touchReorderMode) {
                e.preventDefault();
                return;
              }
              openMenu(e, noteId, "note");
            }}
            useHtmlNoteDragging={useHtmlNoteDragging}
            showTouchDragHandle={showTouchDragHandle}
            dragNoteId={dragNoteId}
            dragOverNoteId={dragOverNoteId}
            dragDropZone={touchDropZone}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
            onDrop={handleDrop}
            onDragHandleTouchStart={handleDragHandleTouchStart}
            onDragHandleTouchMove={handleDragHandleTouchMove}
            onDragHandleTouchEnd={handleDragHandleTouchEnd}
            onDragHandleTouchCancel={handleDragHandleTouchCancel}
            noteCardRefs={noteCardRefs}
            searchQuery={state.searchQuery || undefined}
            showNoteTime={showNoteTime}
            showDividers={showDividers}
            titleOnly={titleOnly}
            showNotebookLabel={showNotebookLabel}
            notebookLabels={notebookLabels}
            noteParentMetaMap={noteParentMetaMap}
            resolveParentLabel={resolveNoteParentLabel}
            dragHint={noteDragHint}
            timeBucketLabels={showAllNotesTimeGroups ? timeBucketLabels : undefined}
          />
        ) : (
        <ScrollArea ref={scrollAreaRef} className="flex-1 min-h-0 min-w-0 [&_[data-radix-scroll-area-viewport]>div]:!block [&_[data-radix-scroll-area-viewport]>div]:w-full">
        <div className="min-w-0 w-full px-2 pb-2 space-y-1">
          {showAllNotesTimeGroups && groupedMainListNotes.length > 0 ? (
            groupedMainListNotes.map((group) => (
              <div key={group.bucket} data-recent-group={group.bucket} className="space-y-1">
                <div className="sticky top-0 z-10 flex items-center justify-between bg-app-surface/95 px-2 py-1 text-[11px] font-medium text-tx-tertiary backdrop-blur-sm">
                  <span>{timeBucketLabels[group.bucket]}</span>
                  <span className="text-[10px] opacity-75">{group.items.length}</span>
                </div>
                {group.items.map((note, noteIndex) => {
                  const resolvedParent = resolveNoteParentLabel(note);
                  return (
                    <NoteCard
                      sidebarTextStyle={sidebarTextStyle}
                      key={note.id}
                      layoutDependency={noteOrderSignature}
                      cardRef={(el) => {
                        if (el) noteCardRefs.current.set(note.id, el);
                        else noteCardRefs.current.delete(note.id);
                      }}
                      note={note}
                      isActive={activeListItemId === note.id}
                      isContextTarget={menu.isOpen && menu.targetId === note.id}
                      isShared={sharedNoteIds.has(note.id)}
                      isSelected={selectedIds.has(note.id)}
                      onClick={(e) => handleSelectNote(note.id, e)}
                      onContextMenu={(e) => {
                        if (touchReorderMode) {
                          e.preventDefault();
                          return;
                        }
                        openMenu(e, note.id, "note");
                      }}
                      draggable={useHtmlNoteDragging}
                      onDragStart={(e) => handleDragStart(e, note.id)}
                      onDragOver={(e) => handleDragOver(e, note.id)}
                      onDragEnd={handleDragEnd}
                      onDrop={(e) => handleDrop(e, note.id)}
                      isDragOver={dragOverNoteId === note.id}
                      dropZone={dragOverNoteId === note.id ? touchDropZone : null}
                      showTouchDragHandle={showTouchDragHandle}
                      isTouchDragging={showTouchDragHandle && dragNoteId === note.id}
                      onDragHandleTouchStart={(e) => handleDragHandleTouchStart(note.id, e)}
                      onDragHandleTouchMove={handleDragHandleTouchMove}
                      onDragHandleTouchEnd={handleDragHandleTouchEnd}
                      onDragHandleTouchCancel={handleDragHandleTouchCancel}
                      searchQuery={undefined}
                      showNoteTime={showNoteTime}
                      showDivider={showDividers && noteIndex < group.items.length - 1}
                      titleOnly={titleOnly}
                      notebookLabel={resolvedParent.label}
                      notebookPath={resolvedParent.path}
                      parentIsDocument={resolvedParent.parentIsDocument}
                      dragHint={noteDragHint}
                    />
                  );
                })}
              </div>
            ))
          ) : (
          /* 切换笔记本 / 视图 / 搜索 / 排序时 fetchNotes 会先清空列表：此时换一个 AnimatePresence
              实例，旧卡片立即卸载、新卡片到达后淡入，不会出现新旧两组卡片叠在一起再滑动的过渡。
              列表非空期间的插入 / 删除 / 重排仍在同一实例内走淡出与布局动画。 */
          <AnimatePresence
            key={mainListNotes.length === 0 ? "empty" : "list"}
            onExitComplete={() => setListExitSettleTick((tick) => tick + 1)}
          >
            {mainListNotes.map((note, noteIndex) => {
              const resolvedParent = resolveNoteParentLabel(note);
              return (
              <NoteCard
                sidebarTextStyle={sidebarTextStyle}
                key={note.id}
                layoutDependency={noteOrderSignature}
                cardRef={(el) => {
                  if (el) noteCardRefs.current.set(note.id, el);
                  else noteCardRefs.current.delete(note.id);
                }}
                note={note}
                isActive={activeListItemId === note.id}
                isContextTarget={menu.isOpen && menu.targetId === note.id}
                isShared={sharedNoteIds.has(note.id)}
                isSelected={selectedIds.has(note.id)}
                onClick={(e) => handleSelectNote(note.id, e)}
                onContextMenu={(e) => {
                  if (touchReorderMode) {
                    e.preventDefault();
                    return;
                  }
                  openMenu(e, note.id, "note");
                }}
                draggable={useHtmlNoteDragging}
                onDragStart={(e) => handleDragStart(e, note.id)}
                onDragOver={(e) => handleDragOver(e, note.id)}
                onDragEnd={handleDragEnd}
                onDrop={(e) => handleDrop(e, note.id)}
                isDragOver={dragOverNoteId === note.id}
                dropZone={dragOverNoteId === note.id ? touchDropZone : null}
                showTouchDragHandle={showTouchDragHandle}
                isTouchDragging={showTouchDragHandle && dragNoteId === note.id}
                onDragHandleTouchStart={(e) => handleDragHandleTouchStart(note.id, e)}
                onDragHandleTouchMove={handleDragHandleTouchMove}
                onDragHandleTouchEnd={handleDragHandleTouchEnd}
                onDragHandleTouchCancel={handleDragHandleTouchCancel}
                searchQuery={state.searchQuery || undefined}
                showNoteTime={showNoteTime}
                showDivider={showDividers && noteIndex < mainListNotes.length - 1}
                titleOnly={titleOnly}
                notebookLabel={resolvedParent.label}
                notebookPath={resolvedParent.path}
                parentIsDocument={resolvedParent.parentIsDocument}
                dragHint={noteDragHint}
              />
              );
            })}
          </AnimatePresence>
          )}
          {visibleMindmaps.length > 0 && (
            <div className="space-y-1 pt-1" data-note-list-mindmaps="true">
              {visibleMindmaps.map((mapNode) => {
                const isActiveMap = activeMindMapId === mapNode.resourceId;
                const isContextMap = menu.isOpen && menu.targetType === "mindmap" && menu.targetId === mapNode.id;
                return (
                  <button
                    key={mapNode.id}
                    type="button"
                    data-note-list-mindmap-id={mapNode.resourceId}
                    onClick={() => {
                      pushMindMapAppPath(mapNode.resourceId);
                      actions.setMobileView("editor");
                    }}
                    onContextMenu={(e) => {
                      openMenu(e, mapNode.id, "mindmap");
                    }}
                    className={cn(
                      "group relative flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition-all",
                      isActiveMap
                        ? "border-accent-primary/40 bg-accent-primary/10 text-tx-primary shadow-xs"
                        : isContextMap
                          ? "border-accent-primary/30 bg-app-hover"
                          : "border-transparent hover:border-app-border/60 hover:bg-app-hover/80",
                    )}
                    title={mapNode.title}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-tx-primary">
                        {mapNode.title || t("mindMap.untitled", { defaultValue: "无标题导图" })}
                      </span>
                      <BrainCircuit size={14} className="shrink-0 text-accent-primary" />
                    </div>
                    {!titleOnly && (
                      <div className="flex items-center justify-between gap-2 text-[11px] text-tx-tertiary">
                        <span className="truncate">{t("noteList.mindmapPreview", { defaultValue: "思维导图" })}</span>
                        {showNoteTime && mapNode.updatedAt && (
                          <span className="inline-flex shrink-0 items-center gap-1">
                            <Clock size={10} />
                            {formatTime(mapNode.updatedAt, t)}
                          </span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          {state.notes.length === 0 && visibleMindmaps.length === 0 && !state.isLoading && notesLoadError && (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <div className="w-16 h-16 rounded-2xl bg-accent-danger/10 flex items-center justify-center mb-4">
                <AlertTriangle size={28} className="text-accent-danger/60" />
              </div>
              <p className="text-sm font-semibold text-tx-primary mb-2">
                {t("noteList.loadErrorTitle")}
              </p>
              <p className="text-xs text-tx-tertiary max-w-[260px] leading-relaxed">
                {t("noteList.loadErrorDesc")}
              </p>
              {showAndroidLocalhostHint && (
                <p className="mt-3 text-xs text-accent-danger max-w-[280px] leading-relaxed">
                  {t("noteList.androidLocalhostServerError")}
                </p>
              )}
              <div className="mt-5 flex flex-col sm:flex-row items-center justify-center gap-2">
                <button
                  onClick={() => void fetchNotes()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-accent-primary text-white text-xs font-medium hover:bg-accent-primary/90 active:scale-95 transition-all shadow-sm"
                >
                  <RefreshCw size={14} />
                  {t("noteList.retryLoad")}
                </button>
                <button
                  onClick={() => void handleReloginOrChangeServer()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-app-hover text-tx-secondary text-xs font-medium hover:bg-app-active active:scale-95 transition-all"
                >
                  {t("noteList.reloginOrChangeServer")}
                </button>
              </div>
            </div>
          )}
          {state.notes.length === 0 && visibleMindmaps.length === 0 && !state.isLoading && !notesLoadError && hasVisibleChildFolders && (
            <div className="flex flex-col items-center justify-center px-6 py-8 text-center">
              <Folder size={22} className="mb-2 text-amber-500/60" />
              <p className="text-xs font-medium text-tx-secondary">
                {currentFolderOnly
                  ? t("noteList.noDirectNotes", { defaultValue: "当前层级暂无文档，可进入上方子文件夹" })
                  : t("noteList.noRecursiveNotes", { defaultValue: "当前目录及子文件夹暂无文档" })}
              </p>
            </div>
          )}
          {state.notes.length === 0 && visibleMindmaps.length === 0 && !state.isLoading && !notesLoadError && !hasVisibleChildFolders && (
            <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
              <div className={cn(
                "w-16 h-16 rounded-2xl flex items-center justify-center mb-4",
                "bg-accent-primary/10",
              )}>
                  <FileText size={28} className="text-accent-primary/40" />

              </div>
              <p className="text-sm font-medium text-tx-secondary mb-1">
                {state.viewMode === "tag" && state.selectedTagIds.length > 1
                  ? (t('noteList.noNotesForTagCombo') || "当前标签组合下没有笔记")
                  : t('common.noNotes')}
              </p>
              <p className={cn(
                "text-xs text-tx-tertiary max-w-[200px] leading-relaxed",
                "mb-5",
              )}>
                {state.viewMode === "tag" && state.selectedTagIds.length > 1
                  ? (t('noteList.noNotesForTagComboHint') || "尝试减少标签筛选条件")
                  : t('common.noNotesHint')}
              </p>

                <button
                  onClick={() => handleCreateNote("normal")}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-accent-primary text-white text-xs font-medium hover:bg-accent-primary/90 active:scale-95 transition-all shadow-sm"
                >
                  <Plus size={14} />
                  {t('common.newNote')}
                </button>

            </div>
          )}
          {/* 骨架屏 Loading */}
          {state.isLoading && state.notes.length === 0 && (
            <div className="space-y-2 px-1">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="rounded-lg border border-transparent p-3 animate-pulse">
                  <div className="flex items-center gap-2">
                    <div className="h-4 bg-app-hover rounded w-3/5" />
                    <div className="h-3 bg-app-hover rounded w-4 ml-auto" />
                  </div>
                  <div className="h-3 bg-app-hover/70 rounded w-full mt-2.5" />
                  <div className="h-3 bg-app-hover/50 rounded w-4/5 mt-1.5" />
                  <div className="flex items-center gap-1.5 mt-2.5">
                    <div className="h-2.5 w-2.5 bg-app-hover/60 rounded-full" />
                    <div className="h-2.5 bg-app-hover/40 rounded w-16" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </ScrollArea>
        )}
      </PullToRefresh>
      {pageCursor && (mainListNotes.length <= 100 || pageStatus !== "idle") && (
        <button type="button" className="shrink-0 py-2 text-xs text-tx-secondary hover:text-tx-primary"
          disabled={pageStatus === "loading" || state.isLoading} onClick={loadMore}>
          {pageStatus === "loading" ? t("common.loading") : pageStatus === "failed" ? t("noteList.retryLoad") : t("diary.loadMore")}
        </button>
      )}
      </div>

      {/* Mobile FAB - 新建笔记（精简模式下由底部操作栏中央"+ 新建"承接，避免重复按钮） */}
      {!mobileLiteActive && (
        <button
          ref={createMenuAnchorFabRef}
          aria-label={t("note.contextMenu.create")}
          onClick={() => handleCreateNote("normal")}
          onContextMenu={(e) => {
            e.preventDefault();
            setCreateNoteMenuSource("fab");
            setCreateNoteMenuOpen(true);
          }}
          className="md:hidden absolute bottom-6 right-6 w-14 h-14 bg-accent-primary rounded-2xl shadow-lg shadow-accent-primary/30 flex items-center justify-center text-white active:scale-95 transition-transform z-10"
        >
          <Plus size={24} />
        </button>
      )}


      {/* Note Context Menu */}
      <ContextMenu
        isOpen={menu.isOpen && menu.targetType === "note"}
        x={menu.x}
        y={menu.y}
        menuRef={menuRef}
        items={getMenuItems()}
        onAction={handleMenuAction}
        header={state.notes.find((n) => n.id === menu.targetId)?.title || t('noteList.note')}
      />

      {/* MindMap Context Menu */}
      {(() => {
        const targetMapNode = menu.targetType === "mindmap"
          ? visibleMindmaps.find((node) => node.id === menu.targetId) || visibleFolderTreeNodes.find((node) => node.id === menu.targetId) || null
          : null;
        const mindmapMenuItems: ContextMenuItem[] = targetMapNode
          ? [
              { id: "open", label: "打开脑图", icon: <BrainCircuit size={14} /> },
              ...((!targetMapNode.sharedRootId || targetMapNode.access?.capabilities?.canReshare)
                ? [{ id: "share_mindmap", label: t("common.share", "分享"), icon: <Share2 size={14} /> }]
                : []),
              ...(targetMapNode.access?.capabilities?.canEdit
                ? [{ id: "rename", label: t("common.rename", "重命名"), icon: <Pencil size={14} /> }]
                : []),
              ...(targetMapNode.access?.capabilities?.canDelete
                ? [{ id: "delete", label: t("noteList.moveToTrash", "移到回收站"), icon: <Trash2 size={14} />, danger: true }]
                : []),
            ]
          : [];
        return (
          <ContextMenu
            isOpen={menu.isOpen && menu.targetType === "mindmap" && !!targetMapNode}
            x={menu.x}
            y={menu.y}
            menuRef={menuRef}
            items={mindmapMenuItems}
            header={targetMapNode?.title || t("mindMap.untitled", { defaultValue: "无标题导图" })}
            onAction={async (actionId) => {
              closeMenu();
              if (!targetMapNode) return;
              try {
                if (actionId === "open") {
                  pushMindMapAppPath(targetMapNode.resourceId);
                  actions.setMobileView("editor");
                } else if (actionId === "share_mindmap") {
                  setContextShareNote({ id: targetMapNode.resourceId, title: targetMapNode.title, resourceType: "mindmap" });
                } else if (actionId === "rename") {
                  const nextTitle = await prompt({
                    title: t("common.rename", "重命名"),
                    defaultValue: targetMapNode.title,
                  });
                  if (!nextTitle?.trim() || nextTitle.trim() === targetMapNode.title) return;
                  await knowledgeTreeApi.update(targetMapNode.id, { title: nextTitle.trim() });
                  emitKnowledgeTreeRefresh("mindmap-renamed-from-note-list");
                  toast.success(t("common.saved", "已保存"));
                } else if (actionId === "delete") {
                  const ok = await confirm({
                    title: t("noteList.moveToTrash", "移到回收站"),
                    description: `确定将“${targetMapNode.title}”移到回收站吗？`,
                    danger: true,
                  });
                  if (!ok) return;
                  await knowledgeTreeApi.remove(targetMapNode.id, "subtree");
                  emitKnowledgeTreeRefresh("mindmap-deleted-from-note-list");
                  toast.success(t("noteList.movedToTrash", "已移到回收站"));
                }
              } catch (err) {
                toast.error((err as { message?: string } | null)?.message || t("common.operationFailed", "操作失败"));
              }
            }}
          />
        );
      })()}

      {contextShareNote && (
        <ShareModal
          resourceType={contextShareNote.resourceType || "note"}
          noteId={contextShareNote.id}
          noteTitle={contextShareNote.title}
          onClose={() => setContextShareNote(null)}
        />
      )}

      <NoteTemplatePickerDialog
        open={Boolean(contextTemplateParent)}
        onClose={() => setContextTemplateParent(null)}
        parentId={contextTemplateParent?.parentId ?? null}
        onCreate={async (templateId) => {
          const targetParentId = contextTemplateParent?.parentId ?? null;
          const result = await noteTemplatesApi.createNote(templateId, targetParentId);
          revealCreatedKnowledgeTreeNote(targetParentId, result.node.id);
          emitKnowledgeTreeRefresh("note-context-menu-template-created");
          actions.refreshNotes();
          actions.refreshNotebooks();
          await handleSelectNote(result.noteId);
        }}
        onCreatePlugin={async (pluginId, templateId, values) => {
          const targetParentId = contextTemplateParent?.parentId ?? null;
          const result = await pluginApi.createNoteFromTemplate(pluginId, templateId, {
            workspaceId: getCurrentWorkspace(),
            parentId: targetParentId,
            values,
          });
          revealCreatedKnowledgeTreeNote(targetParentId, result.node.id);
          emitKnowledgeTreeRefresh("note-context-menu-template-created");
          actions.refreshNotes();
          actions.refreshNotebooks();
          await handleSelectNote(result.noteId);
        }}
      />

      {contextEncryptedParent && (
        <EncryptedNoteCreateDialog
          parentId={contextEncryptedParent.parentId}
          onClose={() => setContextEncryptedParent(null)}
        />
      )}

      {contextPermissionsNode && (
        <KnowledgeTreePermissionsDialog
          node={contextPermissionsNode}
          onClose={() => setContextPermissionsNode(null)}
          onChanged={(reason) => {
            emitKnowledgeTreeRefresh(reason);
            actions.refreshNotes();
            actions.refreshNotebooks();
          }}
        />
      )}

      {/* Move Note Modal */}
      <MoveNoteModal
        isOpen={!!moveModal}
        noteTitle={moveModal?.noteTitle || ""}
        count={moveModal?.noteIds.length || 1}
        currentNotebookId={moveModal?.notebookId || ""}
        notebooks={state.notebooks}
        sourceWorkspaceId={moveModal?.sourceWorkspaceId ?? null}
        onMove={handleMoveNote}
        onClose={() => setMoveModal(null)}
      />

      {/* 新建笔记 - 笔记本选择器 */}
      <NotebookPickerModal
        isOpen={pickerOpen}
        notebooks={state.notebooks}
        onPick={async (nbId) => {
          setPickerOpen(false);
          await createNoteInNotebook(nbId, pendingNoteType);
          setPendingNoteType("normal"); // 用完归位，避免下次默认到 word
        }}
        onClose={() => {
          setPickerOpen(false);
          setPendingNoteType("normal");
        }}
      />

      {/* 保持挂载，菜单关闭后模板和加密对话框仍可继续操作。 */}
        <CreateNoteMenu
          open={createMenuOpen}
          parentId={selectedKnowledgeTreeParentId}
          anchorRef={
            createMenuSource === "desktop"
              ? createMenuAnchorDesktopRef
              : createMenuSource === "mobile"
                ? createMenuAnchorMobileRef
                : createMenuAnchorFabRef
          }
          onPick={(type) => handleCreateNote(type)}
          onClose={() => {
            setCreateNoteMenuOpen(false);
            setCreateNoteMenuSource(null);
          }}
        />

      {/* AI 批量归类确认面板：扫描完成后弹出，用户逐条审核再执行移动 */}
      {aiAvailable && <AiClassifyConfirmModal
        plan={pendingClassify}
        onCancel={() => setPendingClassify(null)}
        onToggle={(noteId) => {
          setPendingClassify((prev) =>
            prev ? prev.map((p) => p.noteId === noteId ? { ...p, checked: !p.checked } : p) : prev,
          );
        }}
        onToggleAll={(checked) => {
          setPendingClassify((prev) => prev ? prev.map((p) => ({ ...p, checked })) : prev);
        }}
        onConfirm={confirmClassifyPlan}
      />}
    </div>
  );
}
