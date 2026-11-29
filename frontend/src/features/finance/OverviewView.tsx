import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Boxes, PiggyBank, TrendingUp, Wallet } from "lucide-react";
import { prompt } from "@/components/ui/confirm";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { budgetProgress, centsToYuanInput, parseYuanToCents } from "./financeFormat";
import type { FinanceOverview } from "./financeTypes";
import { Card, EmptyState, Money, categoryLabel, useFinance, useMoneyFormatter } from "./financeUi";
import { BreakdownList, TrendChart } from "./FinanceCharts";

function Kpi({ icon, label, children, hint }: { icon: ReactNode; label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <Card className="min-w-0 space-y-1">
      <div className="flex items-center gap-2 text-xs text-tx-secondary">{icon}<span className="truncate">{label}</span></div>
      <div className="truncate text-xl font-semibold text-tx-primary">{children}</div>
      {hint && <div className="truncate text-[11px] text-tx-tertiary">{hint}</div>}
    </Card>
  );
}

export default function OverviewView({
  includeAssets,
  onIncludeAssetsChange,
  budgetCents,
  onBudgetChange,
}: {
  includeAssets: boolean;
  onIncludeAssetsChange: (value: boolean) => void;
  budgetCents: number;
  onBudgetChange: (cents: number) => void;
}) {
  const { t } = useTranslation();
  const { today, changeToken } = useFinance();
  const format = useMoneyFormatter();
  const [data, setData] = useState<FinanceOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const month = today.slice(0, 7);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    financeApi.overview(month, includeAssets, today)
      .then((next) => { if (!cancelled) setData(next); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); });
    return () => { cancelled = true; };
  }, [changeToken, includeAssets, month, today]);

  const editBudget = async () => {
    const value = await prompt({
      title: t("finance.overview.setBudget"),
      description: t("finance.overview.budgetPrompt"),
      defaultValue: budgetCents > 0 ? centsToYuanInput(budgetCents) : "",
      allowEmpty: true,
      validate: (input) => (input.trim() && parseYuanToCents(input) === null ? t("finance.errors.invalidAmount") : null),
    });
    if (value === null) return;
    onBudgetChange(value.trim() ? parseYuanToCents(value) ?? 0 : 0);
  };

  if (error) return <p role="alert" className="text-sm text-accent-danger">{t("finance.errors.load", { message: error })}</p>;
  if (!data) return <EmptyState text={t("finance.common.loading")} />;

  const budget = budgetProgress(data.monthSummary.expenseCents, budgetCents);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          icon={<PiggyBank size={14} />}
          label={t("finance.overview.netWorth")}
          hint={(
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={includeAssets} onChange={(event) => onIncludeAssetsChange(event.target.checked)} />
              {t("finance.overview.includeAssets")}
            </label>
          )}
        >
          <Money cents={data.netWorthCents} />
        </Kpi>
        <Kpi
          icon={<Wallet size={14} />}
          label={t("finance.overview.funds")}
          hint={t("finance.overview.fundsHint", { assets: format(data.funds.assetsCents), liabilities: format(data.funds.liabilitiesCents) })}
        >
          <Money cents={data.funds.netCents} />
        </Kpi>
        <Kpi
          icon={<Boxes size={14} />}
          label={t("finance.overview.assetValue")}
          hint={t("finance.overview.assetHint", {
            cost: format(data.assets.totalCostCents), active: data.assets.activeCount, daily: format(data.assets.dailyCostCents),
          })}
        >
          <Money cents={data.assets.currentValueCents} />
        </Kpi>
        <Card className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 text-xs text-tx-secondary"><TrendingUp size={14} /><span className="truncate">{t("finance.overview.month")}</span></div>
          <div className="truncate text-xl font-semibold text-tx-primary"><Money cents={data.monthSummary.balanceCents} signed /></div>
          <div className="truncate text-[11px] text-tx-tertiary">
            {t("finance.overview.monthHint", { income: format(data.monthSummary.incomeCents), expense: format(data.monthSummary.expenseCents) })}
          </div>
          <button type="button" onClick={() => void editBudget()} className="block w-full space-y-1 pt-1 text-left" aria-label={t("finance.overview.setBudget")}>
            {budget ? (
              <>
                <div className="h-1.5 overflow-hidden rounded-full bg-app-hover">
                  <div className={cn("h-full rounded-full", budget.over ? "bg-accent-danger" : "bg-accent-primary")} style={{ width: `${budget.ratio * 100}%` }} />
                </div>
                <div className={cn("text-[11px]", budget.over ? "text-accent-danger" : "text-tx-tertiary")}>
                  {t("finance.overview.budget")} {format(budgetCents)} · {budget.over
                    ? t("finance.overview.budgetOver", { amount: format(-budget.remainingCents) })
                    : t("finance.overview.budgetLeft", { amount: format(budget.remainingCents) })}
                </div>
              </>
            ) : (
              <span className="text-[11px] text-accent-primary">{t("finance.overview.setBudget")}</span>
            )}
          </button>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Card>
          <h3 className="mb-3 text-sm font-medium text-tx-primary">{t("finance.overview.trend")}</h3>
          <TrendChart data={data.trend} format={(cents) => format(cents)} />
        </Card>
        <Card>
          <h3 className="mb-3 text-sm font-medium text-tx-primary">{t("finance.overview.expenseByCategory")}</h3>
          <BreakdownList
            emptyText={t("finance.overview.noData")}
            items={data.expenseByCategory.map((item) => ({
              key: item.categoryId ?? "none",
              label: categoryLabel(t, "expense", item.systemKey, item.name),
              value: item.amountCents,
              display: format(item.amountCents),
              color: item.color,
            }))}
          />
        </Card>
        <Card>
          <h3 className="mb-3 text-sm font-medium text-tx-primary">{t("finance.overview.assetByCategory")}</h3>
          <BreakdownList
            emptyText={t("finance.overview.noData")}
            items={data.assetValueByCategory.map((item) => ({
              key: item.categoryId ?? "none",
              label: categoryLabel(t, "asset", item.systemKey, item.name),
              value: item.valueCents,
              display: format(item.valueCents),
              color: item.color,
            }))}
          />
        </Card>
        <Card>
          <h3 className="mb-3 text-sm font-medium text-tx-primary">{t("finance.overview.topDailyCost")}</h3>
          <BreakdownList
            emptyText={t("finance.overview.noData")}
            items={data.topDailyCost.map((item) => ({
              key: item.id,
              label: item.name,
              hint: t("finance.overview.days", { count: item.holdingDays }),
              value: item.dailyCostCents,
              display: t("finance.assets.perDay", { amount: format(item.dailyCostCents) }),
            }))}
          />
        </Card>
      </div>
    </div>
  );
}
