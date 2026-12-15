import { useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { EmptyState } from "./financeUi";

/** 近 N 个月收支灵动胶囊柱状图（纯 SVG/CSS，无图表依赖）。 */
export function TrendChart({
  data,
  format,
}: {
  data: Array<{ month: string; incomeCents: number; expenseCents: number }>;
  format: (cents: number) => string;
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const [hoveredMonth, setHoveredMonth] = useState<string | null>(null);
  const rawMax = Math.max(0, ...data.flatMap((item) => [item.incomeCents, item.expenseCents]));
  const max = Math.max(1, rawMax);
  const hasAny = rawMax > 0;
  const activeItem = data.find((item) => item.month === hoveredMonth) ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-tx-tertiary">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            {t("finance.overview.income")}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-primary/10 px-2.5 py-0.5 font-medium text-accent-primary">
            <span className="h-2 w-2 rounded-full bg-accent-primary" />
            {t("finance.overview.expense")}
          </span>
        </div>
        {activeItem && (
          <span className="rounded-full bg-app-hover/90 px-2.5 py-0.5 font-medium tabular-nums text-tx-secondary">
            {activeItem.month} · {t("finance.overview.income")} {format(activeItem.incomeCents)} · {t("finance.overview.expense")} {format(activeItem.expenseCents)}
          </span>
        )}
      </div>

      <div className="relative pt-2">
        {/* 柔和虚线背景参考线 */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-7 top-2 flex flex-col justify-between">
          <div className="border-t border-dashed border-app-border/60" />
          <div className="border-t border-dashed border-app-border/45" />
          <div className="border-t border-app-border/70" />
        </div>

        <div
          className="relative grid gap-2 sm:gap-3"
          style={{ gridTemplateColumns: `repeat(${Math.max(1, data.length)}, minmax(0, 1fr))` }}
        >
          {data.map((item, idx) => {
            const incomePct = hasAny ? (item.incomeCents / max) * 100 : 0;
            const expensePct = hasAny ? (item.expenseCents / max) * 100 : 0;
            const isHovered = hoveredMonth === item.month;
            return (
              <div
                key={item.month}
                onMouseEnter={() => setHoveredMonth(item.month)}
                onMouseLeave={() => setHoveredMonth(null)}
                className={cn(
                  "group flex flex-col items-center gap-1.5 rounded-2xl px-1 py-1 transition-colors",
                  isHovered && "bg-app-hover/65",
                )}
                role="img"
                aria-label={`${item.month} ${t("finance.overview.income")} ${format(item.incomeCents)} ${t("finance.overview.expense")} ${format(item.expenseCents)}`}
              >
                <div className="flex h-28 w-full items-end justify-center gap-1.5 px-1">
                  <div className="flex h-full w-3.5 items-end rounded-full bg-app-hover/55 p-0.5 sm:w-4">
                    <motion.div
                      initial={reduced ? false : { height: 0 }}
                      animate={{ height: item.incomeCents > 0 ? `${Math.max(8, incomePct)}%` : "5px" }}
                      transition={{ delay: reduced ? 0 : idx * 0.04, type: "spring", stiffness: 260, damping: 24 }}
                      className={cn(
                        "w-full rounded-full transition-opacity",
                        item.incomeCents > 0
                          ? "bg-gradient-to-t from-emerald-500 to-teal-400 shadow-[0_2px_8px_rgba(16,185,129,0.35)]"
                          : "bg-emerald-500/20",
                      )}
                    />
                  </div>
                  <div className="flex h-full w-3.5 items-end rounded-full bg-app-hover/55 p-0.5 sm:w-4">
                    <motion.div
                      initial={reduced ? false : { height: 0 }}
                      animate={{ height: item.expenseCents > 0 ? `${Math.max(8, expensePct)}%` : "5px" }}
                      transition={{ delay: reduced ? 0 : idx * 0.04 + 0.04, type: "spring", stiffness: 260, damping: 24 }}
                      className={cn(
                        "w-full rounded-full transition-opacity",
                        item.expenseCents > 0
                          ? "bg-gradient-to-t from-accent-primary to-indigo-400 shadow-[0_2px_8px_rgba(59,130,246,0.35)]"
                          : "bg-accent-primary/20",
                      )}
                    />
                  </div>
                </div>
                <span className={cn(
                  "rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors",
                  isHovered ? "bg-app-surface text-tx-primary shadow-sm" : "text-tx-tertiary",
                )}>
                  {item.month.slice(5)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const RANK_BADGE = [
  "bg-amber-400/20 text-amber-700 ring-1 ring-amber-400/40 dark:text-amber-300",
  "bg-slate-400/20 text-slate-700 ring-1 ring-slate-400/35 dark:text-slate-300",
  "bg-orange-400/20 text-orange-700 ring-1 ring-orange-400/35 dark:text-orange-300",
];

/** 横向灵动占比条列表，用于分类占比与排行。 */
export function BreakdownList({
  items,
  emptyText,
  emptyAction,
  ranked,
}: {
  /** onSelect 存在时整行可点（用于分类下钻）。 */
  items: Array<{ key: string; label: string; value: number; display: string; color?: string | null; hint?: string; onSelect?: () => void }>;
  emptyText: string;
  emptyAction?: ReactNode;
  ranked?: boolean;
}) {
  const reduced = useReducedMotion();
  if (items.length === 0) return <EmptyState compact text={emptyText} action={emptyAction} />;
  const total = items.reduce((sum, item) => sum + Math.max(0, item.value), 0) || 1;
  const max = Math.max(1, ...items.map((item) => item.value));

  return (
    <ul className="space-y-3">
      {items.map((item, idx) => {
        const pct = Math.round((Math.max(0, item.value) / total) * 100);
        const barPct = Math.max(4, (Math.max(0, item.value) / max) * 100);
        const content = (
          <>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex min-w-0 items-center gap-2">
                {ranked ? (
                  <span
                    className={cn(
                      "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums",
                      RANK_BADGE[idx] ?? "bg-app-hover text-tx-tertiary",
                    )}
                  >
                    {idx + 1}
                  </span>
                ) : (
                  <span
                    aria-hidden
                    className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-app-surface"
                    style={{ backgroundColor: item.color || "var(--color-accent-primary, #3b82f6)" }}
                  />
                )}
                <span className="truncate font-medium text-tx-primary">
                  {item.label}
                  {item.hint && <span className="ml-1.5 font-normal text-tx-tertiary">{item.hint}</span>}
                </span>
                {item.onSelect && <ChevronRight aria-hidden size={13} className="shrink-0 text-tx-tertiary transition-transform group-hover:translate-x-0.5" />}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                <span className="font-semibold text-tx-primary">{item.display}</span>
                <span className="rounded-full bg-app-hover/85 px-1.5 py-0.5 text-[10px] font-medium text-tx-tertiary">
                  {pct}%
                </span>
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-app-hover/80">
              <motion.div
                initial={reduced ? false : { width: 0 }}
                animate={{ width: `${barPct}%` }}
                transition={{ delay: reduced ? 0 : idx * 0.04, duration: 0.45, ease: "easeOut" }}
                className="h-full rounded-full bg-gradient-to-r from-accent-primary to-indigo-400"
                style={item.color ? { background: item.color } : undefined}
              />
            </div>
          </>
        );
        return (
          <li key={item.key} className="group space-y-1.5">
            {item.onSelect ? (
              <button
                type="button"
                onClick={item.onSelect}
                className="-mx-1.5 block w-[calc(100%+0.75rem)] space-y-1.5 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-app-hover/60"
              >
                {content}
              </button>
            ) : content}
          </li>
        );
      })}
    </ul>
  );
}
