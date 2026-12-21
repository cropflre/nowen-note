import React from "react";
import { motion } from "framer-motion";
import { Pin, Star, Clock, FileText, Folder, Lock, Share2, GripVertical, User as UserIcon } from "lucide-react";
import type { SidebarTextStyle } from "@/hooks/useSidebarTextStyle";
import { getCurrentWorkspace } from "@/lib/api";
import type { NoteListItem } from "@/types";
import { cn } from "@/lib/utils";
import { MOTION_SPRING } from "@/lib/motion";
import { useTranslation } from "react-i18next";
import { highlightTextNode, sanitizeSearchHtml } from "@/lib/searchHighlight";
import type { NoteDropZone } from "@/lib/noteManualSort";
import { noteListPreview, noteListRowHeight } from "@/lib/noteListPresentation";
import { NOTE_VISUAL_META, resolveNoteVisualKind } from "@/lib/noteTypeIcon";
import NoteColorMarkDot from "@/components/NoteColorMarkDot";
import { formatTime } from "./formatTime";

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
