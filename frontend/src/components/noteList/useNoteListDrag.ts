import React, { useEffect, useCallback, useState, useRef } from "react";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import { api } from "@/lib/api";
import type { NoteListItem } from "@/types";
import { haptic } from "@/hooks/useCapacitor";
import { toast } from "@/lib/toast";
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
import { resolveExternalDropNotebookId } from "@/lib/notebookExternalDropTarget";
import { revealCreatedKnowledgeTreeNote } from "@/lib/knowledgeTreeCreateVisibility";
import { setActiveExternalNoteDrag } from "@/lib/knowledgeTreeDrag";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import type { TFunction } from "i18next";
import type { ListState, ListActions, Setter } from "./types";
import { type SortPreference, saveSortPref, isCoarsePointer, isMobileTouchViewport } from "./preferences";

interface NoteListDragOptions {
  state: ListState;
  sortPref: SortPreference;
  touchReorderMode: boolean;
  setTouchReorderMode: Setter<boolean>;
  setSortPref: Setter<SortPreference>;
  setSelectedIds: Setter<Set<string>>;
  t: TFunction;
  selectedKnowledgeTreeParentId: string | null | undefined;
  actions: ListActions;
  sortedNotes: NoteListItem[];
  fetchNotes: () => Promise<void>;
  noteCardRefs: React.RefObject<Map<string, HTMLDivElement>>;
}

export function useNoteListDrag({
  state,
  sortPref,
  touchReorderMode,
  setTouchReorderMode,
  setSortPref,
  setSelectedIds,
  t,
  selectedKnowledgeTreeParentId,
  actions,
  sortedNotes,
  fetchNotes,
  noteCardRefs,
}: NoteListDragOptions) {
  const [dragNoteId, setDragNoteId] = useState<string | null>(null);
  const [dragOverNoteId, setDragOverNoteId] = useState<string | null>(null);

  const [touchDropZone, setTouchDropZone] = useState<NoteDropZone | null>(null);
  const desktopDropZoneRef = useRef<NoteDropZone | null>(null);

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
  }, [setTouchReorderMode]);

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
  }, [canManualSortView, exitTouchReorderMode, sortPref.by, touchReorderMode, setSelectedIds, setSortPref, setTouchReorderMode]);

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
        t("quickImport.skippedTypes", {
          count: unsupported.length,
          types: ".md / .markdown / .txt / .docx / .pptx / .xlsx / .csv / .html / .htm",
        }),
      );
    }
    if (supported.length === 0) return;

    // 多文件按顺序导入；任一条失败不阻断其它。
    const targetParentId = selectedKnowledgeTreeParentId || `notebook:${notebookId}`;

    let firstNote: any = null;
    let okCount = 0;
    let failCount = 0;

    toast.info(t("quickImport.progressFiles", { count: supported.length }));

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
      toast.success(t("quickImport.doneFiles", { count: okCount }));
    } else if (okCount > 0 && failCount > 0) {
      toast.warning(t("quickImport.partialCount", { imported: okCount, failed: failCount }));
    } else {
      toast.error(t("knowledgeTreeUi.importFailed"));
    }
  }, [state.selectedNotebookId, state.notebooks, actions, selectedKnowledgeTreeParentId, t]);

  // 拖拽排序处理（桌面端 HTML5 Drag API）
  const handleDragStart = useCallback((e: React.DragEvent, noteId: string) => {
    setDragNoteId(noteId);
    setActiveExternalNoteDrag(noteId);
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
    setActiveExternalNoteDrag(null);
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
    setActiveExternalNoteDrag(null);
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
  }, [sortedNotes, noteCardRefs]);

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

  return {
    showTouchReorderAction,
    handleToggleTouchReorderMode,
    showTouchDragHandle,
    exitTouchReorderMode,
    hasExternalFiles,
    handleListDragOver,
    handleListDrop,
    useHtmlNoteDragging,
    handleDragStart,
    handleDragOver,
    handleDragEnd,
    handleDrop,
    dragOverNoteId,
    touchDropZone,
    dragNoteId,
    handleDragHandleTouchStart,
    handleDragHandleTouchMove,
    handleDragHandleTouchEnd,
    handleDragHandleTouchCancel,
    noteDragHint,
  };
}
