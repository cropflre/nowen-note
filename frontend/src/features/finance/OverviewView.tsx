import { Fragment, useEffect, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  BarChart3,
  Boxes,
  ChevronRight,
  Flame,
  PieChart,
  PiggyBank,
  Plus,
  Sparkles,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { prompt } from "@/components/ui/confirm";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { AccountIcon } from "./financeAppearance";
import { budgetProgress, centsToYuanInput, parseYuanToCents } from "./financeFormat";
import type { FinanceCategoryTreeAmount, FinanceOverview } from "./financeTypes";
import { Card, EmptyState, Money, categoryLabel, useFinance, useMoneyFormatter } from "./financeUi";
import { BreakdownList, TrendChart } from "./FinanceCharts";

type KpiTone = "indigo" | "emerald" | "amber" | "rose";

const KPI_TONE: Record<KpiTone, {
  glow: string;
  badge: string;
  ring: string;
}> = {
  indigo: {
    glow: "from-indigo-500/14 via-sky-400/6 to-transparent dark:from-indigo-500/20",
    badge: "bg-indigo-500/12 text-indigo-600 ring-1 ring-indigo-500/20 dark:bg-indigo-400/15 dark:text-indigo-300",
    ring: "hover:border-indigo-400/45",
  },
  emerald: {
    glow: "from-emerald-500/14 via-teal-400/6 to-transparent dark:from-emerald-500/20",
    badge: "bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 dark:bg-emerald-400/15 dark:text-emerald-300",
    ring: "hover:border-emerald-400/45",
  },
  amber: {
    glow: "from-amber-500/14 via-orange-400/6 to-transparent dark:from-amber-500/20",
    badge: "bg-amber-500/14 text-amber-600 ring-1 ring-amber-500/20 dark:bg-amber-400/15 dark:text-amber-300",
    ring: "hover:border-amber-400/45",
  },
  rose: {
    glow: "from-rose-500/14 via-pink-400/6 to-transparent dark:from-rose-500/20",
    badge: "bg-rose-500/12 text-rose-600 ring-1 ring-rose-500/20 dark:bg-rose-400/15 dark:text-rose-300",
    ring: "hover:border-rose-400/45",
  },
};

function Kpi({
  icon,
  label,
  tone,
  index,
  children,
  hint,
}: {
  icon: ReactNode;
  label: string;
  tone: KpiTone;
  index: number;
  children: ReactNode;
  hint?: ReactNode;
}) {
  const reduced = useReducedMotion();
  const style = KPI_TONE[tone];
  return (
    <motion.div
      initial={reduced ? { opacity: 1 } : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: reduced ? 0 : index * 0.05, duration: 0.25 }}
      whileHover={reduced ? undefined : { y: -3 }}
      className="h-full"
    >
      <Card
        className={cn(
          "group relative flex h-full min-w-0 flex-col justify-between overflow-hidden p-5",
          style.ring,
        )}
      >
        <div
          aria-hidden
          className={cn("pointer-events-none absolute -right-8 -top-8 h-28 w-28 rounded-full bg-gradient-to-br blur-2xl transition-transform duration-300 group-hover:scale-125", style.glow)}
        />
        <div className="relative flex items-center justify-between gap-2">
          <span className="truncate text-xs font-medium text-tx-secondary">{label}</span>
          <span
            aria-hidden
            className={cn(
              "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-transform duration-300 group-hover:-rotate-6 group-hover:scale-110",
              style.badge,
            )}
          >
            {icon}
          </span>
        </div>
        <div className="relative mt-2.5 truncate text-2xl font-bold tracking-tight text-tx-primary">
          {children}
        </div>
        {hint && <div className="relative mt-2.5 truncate text-[11px] text-tx-tertiary">{hint}</div>}
      </Card>
    </motion.div>
  );
}

function SectionTitle({ icon, title, badge }: { icon: ReactNode; title: string; badge?: string }) {
  return (
    <div className="mb-3.5 flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-app-hover/90 text-accent-primary">
          {icon}
        </span>
        <h3 className="truncate text-sm font-semibold text-tx-primary">{title}</h3>
      </div>
      {badge && (
        <span className="shrink-0 rounded-full bg-app-hover/80 px-2 py-0.5 text-[11px] font-medium text-tx-tertiary">
          {badge}
        </span>
      )}
    </div>
  );
}

/**
 * 支出分类：默认按一级分类汇总，点有子分类的项逐级下钻到二、三级，面包屑返回上级。
 * 下钻层显示子分类合计，外加直接记在当前分类上的金额，合计等于上级金额、不重复计算。
 */
function ExpenseBreakdown({ data, emptyAction }: { data: FinanceOverview; emptyAction?: ReactNode }) {
  const { t } = useTranslation();
  const format = useMoneyFormatter();
  const [drillId, setDrillId] = useState<string | null>(null);
  const label = (node: { systemKey: string | null; name: string | null }) => categoryLabel(t, "expense", node.systemKey, node.name);
  // 旧服务端没有汇总树：只显示一级汇总，不支持下钻。
  const tree = data.expenseCategoryTree ?? data.expenseByCategory.map((item) => ({
    ...item, parentId: null, depth: 1, selfAmountCents: item.amountCents,
  }));
  const byId = new Map<string, FinanceCategoryTreeAmount>();
  for (const node of tree) if (node.categoryId) byId.set(node.categoryId, node);
  const current = drillId ? byId.get(drillId) : undefined;
  const trail: FinanceCategoryTreeAmount[] = [];
  let cursor = current;
  while (cursor && !trail.includes(cursor)) {
    trail.unshift(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  const hasChildren = (id: string | null) => !!id && tree.some((node) => node.parentId === id);
  const items = tree
    .filter((node) => (current ? node.parentId === current.categoryId : node.depth === 1))
    .map((node) => ({
      key: node.categoryId ?? "none",
      label: label(node),
      value: node.amountCents,
      display: format(node.amountCents),
      color: node.color,
      onSelect: hasChildren(node.categoryId) ? () => setDrillId(node.categoryId) : undefined,
    }));
  if (current && current.selfAmountCents > 0) {
    items.push({
      key: `${current.categoryId}:self`,
      label: t("finance.overview.directAmount", { name: label(current) }),
      value: current.selfAmountCents,
      display: format(current.selfAmountCents),
      color: current.color,
      onSelect: undefined,
    });
  }
  items.sort((a, b) => b.value - a.value);

  return (
    <>
      {current && (
        <nav aria-label={t("finance.overview.drillPath")} className="-mt-1 mb-3 flex flex-wrap items-center gap-0.5 text-xs">
          <button
            type="button"
            onClick={() => setDrillId(null)}
            className="rounded-full px-2 py-0.5 font-medium text-accent-primary transition-colors hover:bg-accent-primary/10"
          >
            {t("finance.overview.allCategories")}
          </button>
          {trail.map((node, index) => (
            <Fragment key={node.categoryId}>
              <ChevronRight aria-hidden size={12} className="text-tx-tertiary" />
              {index === trail.length - 1 ? (
                <span aria-current="page" className="px-1.5 font-semibold text-tx-primary">
                  {label(node)}
                  <span className="ml-1.5 font-normal tabular-nums text-tx-tertiary">{format(node.amountCents)}</span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setDrillId(node.categoryId)}
                  className="rounded-full px-2 py-0.5 font-medium text-accent-primary transition-colors hover:bg-accent-primary/10"
                >
                  {label(node)}
                </button>
              )}
            </Fragment>
          ))}
        </nav>
      )}
      <BreakdownList emptyText={t("finance.overview.noData")} emptyAction={emptyAction} items={items} />
    </>
  );
}

export default function OverviewView({
  includeAssets,
  onIncludeAssetsChange,
  budgetCents,
  onBudgetChange,
  onQuickAdd,
}: {
  includeAssets: boolean;
  onIncludeAssetsChange: (value: boolean) => void;
  budgetCents: number;
  onBudgetChange: (cents: number) => void;
  onQuickAdd?: () => void;
}) {
  const { t } = useTranslation();
  const { accounts, today, changeToken } = useFinance();
  const format = useMoneyFormatter();
  const reduced = useReducedMotion();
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
  const activeAccounts = accounts.filter((account) => !account.archived);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          index={0}
          tone="indigo"
          icon={<PiggyBank size={16} />}
          label={t("finance.overview.netWorth")}
          hint={(
            <label className="inline-flex cursor-pointer items-center gap-2 select-none">
              <input
                type="checkbox"
                className="sr-only"
                checked={includeAssets}
                onChange={(event) => onIncludeAssetsChange(event.target.checked)}
              />
              <span
                aria-hidden
                className={cn(
                  "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-200",
                  includeAssets ? "bg-indigo-500" : "bg-app-border",
                )}
              >
                <span
                  className={cn(
                    "inline-block h-3 w-3 rounded-full bg-white shadow-sm transition-transform duration-200",
                    includeAssets ? "translate-x-3.5" : "translate-x-0.5",
                  )}
                />
              </span>
              <span className="text-tx-secondary">{t("finance.overview.includeAssets")}</span>
            </label>
          )}
        >
          <Money cents={data.netWorthCents} />
        </Kpi>

        <Kpi
          index={1}
          tone="emerald"
          icon={<Wallet size={16} />}
          label={t("finance.overview.funds")}
          hint={t("finance.overview.fundsHint", { assets: format(data.funds.assetsCents), liabilities: format(data.funds.liabilitiesCents) })}
        >
          <Money cents={data.funds.netCents} />
        </Kpi>

        <Kpi
          index={2}
          tone="amber"
          icon={<Boxes size={16} />}
          label={t("finance.overview.assetValue")}
          hint={t("finance.overview.assetHint", {
            cost: format(data.assets.totalCostCents), active: data.assets.activeCount, daily: format(data.assets.dailyCostCents),
          })}
        >
          <Money cents={data.assets.currentValueCents} />
        </Kpi>

        <motion.div
          initial={reduced ? { opacity: 1 } : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: reduced ? 0 : 0.15, duration: 0.25 }}
          whileHover={reduced ? undefined : { y: -3 }}
          className="h-full"
        >
          <Card className="group relative flex h-full min-w-0 flex-col justify-between overflow-hidden p-5 hover:border-rose-400/45">
            <div
              aria-hidden
              className="pointer-events-none absolute -right-8 -top-8 h-28 w-28 rounded-full bg-gradient-to-br from-rose-500/14 via-pink-400/6 to-transparent blur-2xl transition-transform duration-300 group-hover:scale-125 dark:from-rose-500/20"
            />
            <div className="relative flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-tx-secondary">{t("finance.overview.month")}</span>
              <span
                aria-hidden
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-rose-500/12 text-rose-600 ring-1 ring-rose-500/20 transition-transform duration-300 group-hover:-rotate-6 group-hover:scale-110 dark:bg-rose-400/15 dark:text-rose-300"
              >
                <TrendingUp size={16} />
              </span>
            </div>
            <div className="relative mt-2.5 truncate text-2xl font-bold tracking-tight text-tx-primary">
              <Money cents={data.monthSummary.balanceCents} signed />
            </div>
            <div className="relative mt-1 truncate text-[11px] text-tx-tertiary">
              {t("finance.overview.monthHint", { income: format(data.monthSummary.incomeCents), expense: format(data.monthSummary.expenseCents) })}
            </div>
            <button
              type="button"
              onClick={() => void editBudget()}
              className="relative mt-2 block w-full space-y-1.5 text-left"
              aria-label={t("finance.overview.setBudget")}
            >
              {budget ? (
                <>
                  <div className="h-2 overflow-hidden rounded-full bg-app-hover/90">
                    <motion.div
                      initial={reduced ? false : { width: 0 }}
                      animate={{ width: `${Math.min(100, budget.ratio * 100)}%` }}
                      transition={{ duration: 0.45, ease: "easeOut" }}
                      className={cn(
                        "h-full rounded-full",
                        budget.over
                          ? "bg-gradient-to-r from-rose-500 to-orange-500"
                          : "bg-gradient-to-r from-accent-primary to-emerald-400",
                      )}
                    />
                  </div>
                  <div className={cn("truncate text-[11px] font-medium", budget.over ? "text-accent-danger" : "text-tx-tertiary")}>
                    {t("finance.overview.budget")} {format(budgetCents)} · {budget.over
                      ? t("finance.overview.budgetOver", { amount: format(-budget.remainingCents) })
                      : t("finance.overview.budgetLeft", { amount: format(budget.remainingCents) })}
                  </div>
                </>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-accent-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-accent-primary transition-colors hover:bg-accent-primary/15">
                  <Sparkles size={11} />
                  {t("finance.overview.setBudget")}
                </span>
              )}
            </button>
          </Card>
        </motion.div>
      </div>

      {activeAccounts.length > 0 && (
        <Card className="p-5">
          <SectionTitle icon={<Wallet size={15} />} title={t("finance.accounts.title")} />
          <ul className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {activeAccounts.map((account) => (
              <li key={account.id} className="flex min-w-0 items-center gap-2.5 rounded-xl border border-app-border/70 bg-app-hover/40 p-2.5">
                <AccountIcon account={account} className="h-9 w-9 shrink-0 rounded-xl" />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-tx-secondary" title={account.name}>{account.name}</div>
                  <Money cents={account.balanceCents} className="block truncate text-sm font-semibold text-tx-primary" />
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <SectionTitle icon={<BarChart3 size={15} />} title={t("finance.overview.trend")} badge={month} />
          <TrendChart data={data.trend} format={(cents) => format(cents)} />
        </Card>

        <Card className="p-5">
          <SectionTitle icon={<PieChart size={15} />} title={t("finance.overview.expenseByCategory")} />
          <ExpenseBreakdown
            data={data}
            emptyAction={onQuickAdd ? (
              <Button size="sm" variant="outline" onClick={onQuickAdd} className="gap-1 rounded-full">
                <Plus size={13} />
                {t("finance.quickAdd")}
              </Button>
            ) : undefined}
          />
        </Card>

        <Card className="p-5">
          <SectionTitle icon={<Boxes size={15} />} title={t("finance.overview.assetByCategory")} />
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

        <Card className="p-5">
          <SectionTitle icon={<Flame size={15} />} title={t("finance.overview.topDailyCost")} />
          <BreakdownList
            ranked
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
