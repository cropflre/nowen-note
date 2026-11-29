import { useTranslation } from "react-i18next";
import { EmptyState } from "./financeUi";

/** 近 N 个月收支柱状图（纯 SVG，无图表依赖）。 */
export function TrendChart({
  data,
  format,
}: {
  data: Array<{ month: string; incomeCents: number; expenseCents: number }>;
  format: (cents: number) => string;
}) {
  const { t } = useTranslation();
  const max = Math.max(1, ...data.flatMap((item) => [item.incomeCents, item.expenseCents]));
  const height = 120;
  return (
    <div>
      <div className="mb-2 flex gap-3 text-[11px] text-tx-tertiary">
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-emerald-500" />{t("finance.overview.income")}</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-accent-primary" />{t("finance.overview.expense")}</span>
      </div>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))` }}>
        {data.map((item) => (
          <div key={item.month} className="flex flex-col items-center gap-1">
            <svg viewBox={`0 0 24 ${height}`} preserveAspectRatio="none" className="h-28 w-full" role="img" aria-label={`${item.month} ${t("finance.overview.income")} ${format(item.incomeCents)} ${t("finance.overview.expense")} ${format(item.expenseCents)}`}>
              <title>{`${item.month}\n${t("finance.overview.income")} ${format(item.incomeCents)}\n${t("finance.overview.expense")} ${format(item.expenseCents)}`}</title>
              <rect x="2" width="9" y={height - (item.incomeCents / max) * height} height={(item.incomeCents / max) * height} rx="1.5" className="fill-emerald-500" />
              <rect x="13" width="9" y={height - (item.expenseCents / max) * height} height={(item.expenseCents / max) * height} rx="1.5" className="fill-accent-primary" />
            </svg>
            <span className="text-[10px] tabular-nums text-tx-tertiary">{item.month.slice(5)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 横向占比条列表，用于分类占比与排行。 */
export function BreakdownList({
  items,
  emptyText,
}: {
  items: Array<{ key: string; label: string; value: number; display: string; color?: string | null; hint?: string }>;
  emptyText: string;
}) {
  if (items.length === 0) return <EmptyState text={emptyText} />;
  const total = items.reduce((sum, item) => sum + Math.max(0, item.value), 0) || 1;
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <ul className="space-y-2.5">
      {items.map((item) => (
        <li key={item.key} className="space-y-1">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate text-tx-primary">{item.label}{item.hint && <span className="ml-1 text-tx-tertiary">{item.hint}</span>}</span>
            <span className="shrink-0 tabular-nums text-tx-secondary">
              {item.display}
              <span className="ml-1 text-tx-tertiary">{Math.round((Math.max(0, item.value) / total) * 100)}%</span>
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-app-hover">
            <div
              className="h-full rounded-full bg-accent-primary"
              style={{ width: `${(Math.max(0, item.value) / max) * 100}%`, ...(item.color ? { backgroundColor: item.color } : {}) }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
