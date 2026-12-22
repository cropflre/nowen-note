import React, { useCallback, useState, useRef } from "react";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";
import { findNoteListViewport } from "./listPosition";

/* ===== P6: 下拉刷新组件 ===== */
function findPullRefreshScrollViewport(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null;
  const explicitViewport = findNoteListViewport(container);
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
  const touchStart = useRef({ x: 0, y: 0 });
  // 当前手势能否下拉：按下时列表在顶部；判定为横滑或长按后就放弃，直到下次按下。
  const canPull = useRef(false);
  const directionKnown = useRef(false);
  const { t } = useTranslation();

  const THRESHOLD = 70; // 触发刷新的下拉距离
  const MAX_PULL = 120; // 最大下拉距离
  const DIRECTION_SLOP = 8; // 移动超过该距离才判断是下拉还是横滑

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    canPull.current = false;
    if (disabled || refreshing) return;
    const scrollContainer = findPullRefreshScrollViewport(containerRef.current);
    canPull.current = !scrollContainer || scrollContainer.scrollTop <= 0;
    directionKnown.current = false;
    touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, [disabled, refreshing]);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (disabled || !canPull.current || refreshing) return;
    const deltaY = e.touches[0].clientY - touchStart.current.y;
    if (!directionKnown.current) {
      const horizontal = Math.abs(e.touches[0].clientX - touchStart.current.x);
      const vertical = Math.abs(deltaY);
      if (Math.max(horizontal, vertical) < DIRECTION_SLOP) return;
      if (horizontal > vertical) {
        canPull.current = false;
        return;
      }
      directionKnown.current = true;
    }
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
    if (!pulling || refreshing) return;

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
  }, [pulling, pullDistance, refreshing, onRefresh]);

  // 触摸被系统中断，或长按已经弹出菜单：放弃这次下拉，列表归位。
  const abandonPull = useCallback(() => {
    canPull.current = false;
    if (refreshing) return;
    setPulling(false);
    setPullDistance(0);
  }, [refreshing]);

  return (
    <div
      ref={containerRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={abandonPull}
      onContextMenuCapture={abandonPull}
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
