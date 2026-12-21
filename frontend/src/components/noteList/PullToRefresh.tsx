import React, { useCallback, useState, useRef } from "react";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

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
