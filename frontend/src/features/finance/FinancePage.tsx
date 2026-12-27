import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff, Package, PiggyBank, Plus, ReceiptText, Repeat, Sparkles, WalletCards } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { localDateKey } from "./financeFormat";
import type { FinanceAccount, FinanceCategory } from "./financeTypes";
import { FinanceContext, type FinanceContextValue } from "./financeUi";
import { useFinancePrefs } from "./useFinancePrefs";
import OverviewView from "./OverviewView";
import TransactionsView from "./TransactionsView";
import SubscriptionsView from "./SubscriptionsView";
import AssetsView from "./AssetsView";
import AccountsView from "./AccountsView";
import TransactionDialog from "./TransactionDialog";

const TABS: ReadonlyArray<{ id: FinanceTab; icon: ComponentType<{ size?: number; className?: string }> }> = [
  { id: "overview", icon: Sparkles },
  { id: "transactions", icon: ReceiptText },
  { id: "subscriptions", icon: Repeat },
  { id: "assets", icon: Package },
  { id: "accounts", icon: WalletCards },
];
type FinanceTab = "overview" | "transactions" | "subscriptions" | "assets" | "accounts";

export default function FinancePage() {
  const { t } = useTranslation();
  const reducedMotion = useReducedMotion();
  const [tab, setTab] = useState<FinanceTab>("overview");
  const [prefs, updatePrefs] = useFinancePrefs();
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [categories, setCategories] = useState<FinanceCategory[]>([]);
  const [changeToken, setChangeToken] = useState(0);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const today = localDateKey();

  const reloadMeta = useCallback(async () => {
    try {
      const [nextAccounts, nextCategories] = await Promise.all([financeApi.accounts(), financeApi.categories()]);
      setAccounts(nextAccounts);
      setCategories(nextCategories);
    } catch (error) {
      toast.error(t("finance.errors.load", { message: error instanceof Error ? error.message : String(error) }));
    }
  }, [t]);

  useEffect(() => { void reloadMeta(); }, [reloadMeta]);

  const notifyChanged = useCallback(() => {
    setChangeToken((value) => value + 1);
    void reloadMeta();
  }, [reloadMeta]);

  const context = useMemo<FinanceContextValue>(() => ({
    masked: prefs.privacy, accounts, categories, today, reloadMeta, notifyChanged, changeToken,
  }), [accounts, categories, changeToken, notifyChanged, prefs.privacy, reloadMeta, today]);

  return (
    <FinanceContext.Provider value={context}>
      <div
        data-finance-page=""
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-app-bg"
      >
        {/* 柔和氛围光晕层（仅装饰，不拦截点击） */}
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute -left-24 -top-24 h-72 w-72 rounded-full bg-gradient-to-br from-sky-400/14 via-indigo-400/10 to-transparent blur-3xl dark:from-indigo-500/18 dark:via-sky-500/10" />
          <div className="absolute -right-20 top-12 h-80 w-80 rounded-full bg-gradient-to-bl from-emerald-400/12 via-amber-300/10 to-transparent blur-3xl dark:from-emerald-500/14 dark:via-amber-500/8" />
          <div className="hidden md:block absolute bottom-0 left-1/3 h-64 w-96 rounded-full bg-gradient-to-t from-rose-400/8 via-violet-400/6 to-transparent blur-3xl dark:from-violet-500/10" />
        </div>

        <header data-desktop-drag-region="" className="relative z-10 shrink-0 border-b border-app-border/70 bg-app-surface/75 px-4 pb-3 pt-4 backdrop-blur-md md:px-6">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-3.5">
            <div className="flex items-center gap-3">
              {/* 俏皮可互动存钱罐徽章 */}
              <motion.button
                type="button"
                aria-hidden
                tabIndex={-1}
                whileHover={reducedMotion ? undefined : { rotate: [0, -12, 10, -6, 0], scale: 1.06 }}
                whileTap={reducedMotion ? undefined : { scale: 0.92 }}
                transition={{ duration: 0.45 }}
                onClick={() => setTab("overview")}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400/20 via-rose-400/15 to-indigo-500/20 text-amber-600 shadow-sm ring-1 ring-amber-400/30 dark:from-amber-400/20 dark:via-rose-400/15 dark:to-indigo-400/25 dark:text-amber-300"
              >
                <PiggyBank size={22} />
              </motion.button>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h1 className="truncate text-lg font-bold tracking-tight text-tx-primary sm:text-xl">
                    {t("finance.title")}
                  </h1>
                  <span className="hidden rounded-full bg-accent-primary/10 px-2 py-0.5 text-[11px] font-medium text-accent-primary sm:inline-flex items-center gap-1">
                    <Sparkles size={11} />
                    {today.slice(0, 7)}
                  </span>
                </div>
                <p className="hidden truncate text-xs text-tx-tertiary sm:block">{t("finance.subtitle")}</p>
              </div>

              <motion.button
                type="button"
                whileHover={reducedMotion ? undefined : { scale: 1.06 }}
                whileTap={reducedMotion ? undefined : { scale: 0.92 }}
                onClick={() => updatePrefs({ privacy: !prefs.privacy })}
                aria-pressed={prefs.privacy}
                aria-label={prefs.privacy ? t("finance.privacy.show") : t("finance.privacy.hide")}
                title={prefs.privacy ? t("finance.privacy.show") : t("finance.privacy.hide")}
                className={cn(
                  "flex h-9 w-9 items-center justify-center rounded-full border transition-colors",
                  prefs.privacy
                    ? "border-amber-400/40 bg-amber-500/10 text-amber-600 dark:text-amber-300"
                    : "border-app-border/80 bg-app-surface/80 text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
                )}
              >
                {prefs.privacy ? <EyeOff size={17} /> : <Eye size={17} />}
              </motion.button>

              <motion.div
                whileHover={reducedMotion ? undefined : { y: -1, scale: 1.02 }}
                whileTap={reducedMotion ? undefined : { scale: 0.96 }}
              >
                <Button
                  size="sm"
                  onClick={() => setQuickAddOpen(true)}
                  className="h-9 gap-1.5 rounded-full bg-gradient-to-r from-accent-primary to-indigo-500 px-4 font-medium text-white shadow-[0_6px_18px_-6px_rgba(59,130,246,0.65)] hover:opacity-95"
                >
                  <Plus size={15} strokeWidth={2.5} />
                  <span>{t("finance.quickAdd")}</span>
                </Button>
              </motion.div>
            </div>

            {/* 灵动弹性胶囊导航 */}
            <nav
              role="tablist"
              aria-label={t("finance.title")}
              className="inline-flex w-fit max-w-full gap-1 overflow-x-auto rounded-full border border-app-border/75 bg-app-hover/70 p-1 no-scrollbar"
            >
              {TABS.map(({ id, icon: Icon }) => {
                const active = tab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(id)}
                    className={cn(
                      "relative flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors sm:text-sm",
                      active ? "text-tx-primary" : "text-tx-secondary hover:text-tx-primary",
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId={reducedMotion ? undefined : "finance-tab-pill"}
                        transition={{ type: "spring", stiffness: 460, damping: 34 }}
                        className="absolute inset-0 rounded-full bg-app-surface shadow-sm ring-1 ring-app-border/60"
                      />
                    )}
                    <Icon
                      size={14}
                      className={cn("relative z-10 transition-transform", active && "text-accent-primary")}
                    />
                    <span className="relative z-10">{t(`finance.tabs.${id}`)}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </header>

        <main className="relative z-10 min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6">
          <div className="mx-auto w-full max-w-6xl">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={tab}
                initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
              >
                {tab === "overview" && (
                  <OverviewView
                    includeAssets={prefs.includeAssets}
                    onIncludeAssetsChange={(includeAssets) => updatePrefs({ includeAssets })}
                    budgetCents={prefs.monthlyBudgetCents}
                    onBudgetChange={(monthlyBudgetCents) => updatePrefs({ monthlyBudgetCents })}
                    onQuickAdd={() => setQuickAddOpen(true)}
                  />
                )}
                {tab === "transactions" && <TransactionsView />}
                {tab === "subscriptions" && <SubscriptionsView />}
                {tab === "assets" && <AssetsView />}
                {tab === "accounts" && <AccountsView />}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
        <TransactionDialog open={quickAddOpen} onClose={() => setQuickAddOpen(false)} />
      </div>
    </FinanceContext.Provider>
  );
}
