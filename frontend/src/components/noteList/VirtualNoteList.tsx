import React, { useEffect, useCallback, useLayoutEffect, useState, useRef } from "react";
import type { SidebarTextStyle } from "@/hooks/useSidebarTextStyle";
import { classifyRecentTimeBucket, type RecentTimeBucketId } from "@/lib/noteListGrouping";
import type { NoteListItem } from "@/types";
import type { NoteDropZone } from "@/lib/noteManualSort";
import { noteListRowHeight } from "@/lib/noteListPresentation";
import type { NoteParentDisplayMeta } from "@/lib/noteParentContext";
import { NoteCard } from "./NoteCard";

/* ===== 虚拟滚动笔记列表 ===== */
const MEASURE_GLYPH = "字"; // Hidden CJK sample for measuring row-height, never displayed.
const OVERSCAN = 8; // 上下额外渲染的条目数
// 上次量到的文字缩放。系统放大字体时，重新挂载的首帧就按正确行高计算，滚动位置才对得上。
let measuredTextScale = 1;

export function VirtualNoteList({
  notes,
  scrollScopeKey,
  initialScrollTop = 0,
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
  initialScrollTop?: number;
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
  const initialScrollTopRef = useRef(initialScrollTop);
  const scrollScopeRef = useRef(scrollScopeKey);
  const [scrollTop, setScrollTop] = useState(initialScrollTop);
  const [containerHeight, setContainerHeight] = useState(600);
  const textMeasureRef = useRef<HTMLSpanElement>(null);
  const [textScale, setTextScale] = useState(measuredTextScale);

  // 只在列表语义 scope 真正变化时复位。自动保存、realtime、后台同步、
  // notesRefreshToken 等同 scope 刷新会替换 notes 引用，但不能打断用户浏览位置。
  // 首次挂载则停在要恢复的位置，赶在首帧之前设置，不先闪一下顶部。
  useLayoutEffect(() => {
    const top = scrollScopeRef.current === scrollScopeKey ? initialScrollTopRef.current : 0;
    scrollScopeRef.current = scrollScopeKey;
    if (containerRef.current) {
      containerRef.current.scrollTop = top;
    }
    setScrollTop(top);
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
          measuredTextScale = Math.max(1, entry.contentRect.height / 21);
          setTextScale(measuredTextScale);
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
        <span ref={textMeasureRef} aria-hidden="true" className="absolute invisible pointer-events-none text-sm leading-normal">{MEASURE_GLYPH}</span>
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
