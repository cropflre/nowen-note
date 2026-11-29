import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff, Plus } from "lucide-react";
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
import AssetsView from "./AssetsView";
import AccountsView from "./AccountsView";
import TransactionDialog from "./TransactionDialog";

const TABS = ["overview", "transactions", "assets", "accounts"] as const;
type FinanceTab = (typeof TABS)[number];

export default function FinancePage() {
  const { t } = useTranslation();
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
      <div data-finance-page="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-app-bg">
        <header className="shrink-0 border-b border-app-border bg-app-surface/70 px-4 pt-3 md:px-6">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-lg font-semibold text-tx-primary">{t("finance.title")}</h1>
              <p className="hidden truncate text-xs text-tx-tertiary sm:block">{t("finance.subtitle")}</p>
            </div>
            <button
              type="button"
              onClick={() => updatePrefs({ privacy: !prefs.privacy })}
              aria-pressed={prefs.privacy}
              aria-label={prefs.privacy ? t("finance.privacy.show") : t("finance.privacy.hide")}
              title={prefs.privacy ? t("finance.privacy.show") : t("finance.privacy.hide")}
              className="rounded-lg p-2 text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
            >
              {prefs.privacy ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
            <Button size="sm" onClick={() => setQuickAddOpen(true)} className="gap-1">
              <Plus size={14} />
              <span>{t("finance.quickAdd")}</span>
            </Button>
          </div>
          <nav role="tablist" aria-label={t("finance.title")} className="-mb-px mt-2 flex gap-1 overflow-x-auto no-scrollbar">
            {TABS.map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={tab === item}
                onClick={() => setTab(item)}
                className={cn(
                  "shrink-0 border-b-2 px-3 py-2 text-sm transition-colors",
                  tab === item ? "border-accent-primary font-medium text-tx-primary" : "border-transparent text-tx-secondary hover:text-tx-primary",
                )}
              >
                {t(`finance.tabs.${item}`)}
              </button>
            ))}
          </nav>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6">
          <div className="mx-auto w-full max-w-6xl">
            {tab === "overview" && (
              <OverviewView
                includeAssets={prefs.includeAssets}
                onIncludeAssetsChange={(includeAssets) => updatePrefs({ includeAssets })}
                budgetCents={prefs.monthlyBudgetCents}
                onBudgetChange={(monthlyBudgetCents) => updatePrefs({ monthlyBudgetCents })}
              />
            )}
            {tab === "transactions" && <TransactionsView />}
            {tab === "assets" && <AssetsView />}
            {tab === "accounts" && <AccountsView />}
          </div>
        </main>
        <TransactionDialog open={quickAddOpen} onClose={() => setQuickAddOpen(false)} />
      </div>
    </FinanceContext.Provider>
  );
}
