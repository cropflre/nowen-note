import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, CalendarDays, GripVertical, ArrowUp, ArrowDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { useMobileBackClose } from "@/hooks/useMobileBackClose";
import type { SortBy, SortDir } from "./preferences";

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
  useMobileBackClose(true, onClose);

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
