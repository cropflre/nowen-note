import React, { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import type { Tag } from "@/types";

/** 超过这个数量才只画看得见的行，几十个标签时照旧全部画出来。 */
const WINDOW_THRESHOLD = 80;
/** 可见范围上下各多画几行，滚动时不会露出空白。 */
const OVERSCAN = 12;
const LONG_PRESS_MS = 500;
/** 列表最高 260px，每行约 30px；还没显示出来、量不到真实高度时按这个估。 */
const MAX_LIST_HEIGHT = 260;
const FALLBACK_ROW_PITCH = 30;
const FALLBACK_ROW_GAP = 2;
/** 浏览器按 1/64 像素排版；不取整的话，滚动到不同位置量出的行高会有极小的出入。 */
const toLayoutUnit = (pixels: number) => Math.round(pixels * 64) / 64;

interface TagRowProps {
  tag: Tag;
  active: boolean;
  position: number;
  total: number;
  onClick: (tag: Tag) => void;
  onPickColor: (tag: Tag, x: number, y: number) => void;
  onDelete: (tag: Tag) => void;
  onPressStart: (tag: Tag, touch: React.Touch) => void;
  onPressEnd: () => void;
}

const TagRow = memo(function TagRow({ tag, active, position, total, onClick, onPickColor, onDelete, onPressStart, onPressEnd }: TagRowProps) {
  const { t } = useTranslation();
  return (
    <div
      role="listitem"
      aria-posinset={position}
      aria-setsize={total}
      onClick={() => onClick(tag)}
      onContextMenu={(event) => {
        event.preventDefault();
        onPickColor(tag, event.clientX, event.clientY);
      }}
      onTouchStart={(event) => { if (event.touches[0]) onPressStart(tag, event.touches[0]); }}
      onTouchMove={onPressEnd}
      onTouchEnd={onPressEnd}
      className={cn(
        "group/tag flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs transition-colors",
        active
          ? "bg-app-active text-tx-primary"
          : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
      )}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
      <span className="min-w-0 flex-1 truncate" title={tag.name}>{tag.name}</span>
      <span className="relative flex h-4 w-5 shrink-0 items-center justify-center">
        {tag.noteCount !== undefined && tag.noteCount > 0 && (
          <span className="absolute inset-0 flex items-center justify-center text-[10px] tabular-nums text-tx-tertiary transition-opacity [@media(hover:hover)]:group-hover/tag:opacity-0">
            {tag.noteCount}
          </span>
        )}
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onDelete(tag);
          }}
          title={t("common.delete")}
          className="absolute inset-0 hidden items-center justify-center text-tx-tertiary transition-colors hover:text-accent-danger [@media(hover:hover)]:group-hover/tag:flex"
        >
          <X size={12} />
        </button>
      </span>
    </div>
  );
});

/**
 * 侧栏的标签列表。标签很多时只画看得见的几十行：两千个标签全部画出来要一万多个节点，
 * 占整个页面的八成，而且全局状态每变一次都要跟着重画。
 */
export const SidebarTagList = memo(function SidebarTagList({ tags, selectedTagIds, onToggle, onPickColor, onDelete }: {
  tags: Tag[];
  selectedTagIds: string[];
  onToggle: (tagId: string) => void;
  onPickColor: (tag: Tag, x: number, y: number) => void;
  onDelete: (tag: Tag) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressFired = useRef(false);
  const windowed = tags.length > WINDOW_THRESHOLD;
  const [view, setView] = useState({ start: 0, end: 0, pitch: FALLBACK_ROW_PITCH, gap: FALLBACK_ROW_GAP });

  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list || !windowed) return;
    // 行高随界面字号变化，按实际画出的相邻两行来量。
    const [first, second] = Array.from(rowsRef.current?.children ?? []).slice(0, 2).map((row) => row.getBoundingClientRect());
    const pitch = (first && second && toLayoutUnit(second.top - first.top)) || FALLBACK_ROW_PITCH;
    const gap = first && second && first.height ? toLayoutUnit(second.top - first.bottom) : FALLBACK_ROW_GAP;
    const start = Math.max(0, Math.floor(list.scrollTop / pitch) - OVERSCAN);
    const end = Math.min(tags.length, Math.ceil((list.scrollTop + (list.clientHeight || MAX_LIST_HEIGHT)) / pitch) + OVERSCAN);
    setView((current) => current.start === start && current.end === end && current.pitch === pitch && current.gap === gap
      ? current
      : { start, end, pitch, gap });
  }, [tags.length, windowed]);

  useLayoutEffect(() => {
    measure();
    if (!windowed || typeof ResizeObserver === "undefined") return;
    // 从隐藏变为显示、改变窗口高度或界面字号时，可见的行数会变。
    const observer = new ResizeObserver(measure);
    if (listRef.current) observer.observe(listRef.current);
    if (rowsRef.current) observer.observe(rowsRef.current);
    return () => observer.disconnect();
  }, [measure, windowed]);

  const cancelPress = useCallback(() => {
    if (pressTimer.current === null) return;
    clearTimeout(pressTimer.current);
    pressTimer.current = null;
  }, []);
  useEffect(() => cancelPress, [cancelPress]);

  const startPress = useCallback((tag: Tag, touch: React.Touch) => {
    const { clientX, clientY } = touch;
    pressFired.current = false;
    cancelPress();
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      pressFired.current = true;
      onPickColor(tag, clientX, clientY);
    }, LONG_PRESS_MS);
  }, [cancelPress, onPickColor]);

  const click = useCallback((tag: Tag) => {
    // 长按已经打开颜色面板，松手产生的点击不再切换筛选。
    if (pressFired.current) {
      pressFired.current = false;
      return;
    }
    onToggle(tag.id);
  }, [onToggle]);

  const start = windowed ? Math.min(view.start, Math.max(0, tags.length - 1)) : 0;
  const visible = windowed ? tags.slice(start, Math.max(view.end, start + OVERSCAN)) : tags;
  const rows = visible.map((tag, index) => (
    <TagRow
      key={tag.id}
      tag={tag}
      active={selectedTagIds.includes(tag.id)}
      position={start + index + 1}
      total={tags.length}
      onClick={click}
      onPickColor={onPickColor}
      onDelete={onDelete}
      onPressStart={startPress}
      onPressEnd={cancelPress}
    />
  ));

  return (
    <div ref={listRef} role="list" onScroll={windowed ? measure : undefined} className="max-h-[min(35vh,260px)] overflow-y-auto px-2 pb-2">
      {windowed ? (
        <div style={{ height: tags.length * view.pitch - view.gap, paddingTop: start * view.pitch }}>
          <div ref={rowsRef} className="space-y-0.5">{rows}</div>
        </div>
      ) : <div className="space-y-0.5">{rows}</div>}
    </div>
  );
});
