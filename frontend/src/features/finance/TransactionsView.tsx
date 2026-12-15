import { useEffect, useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { ArrowRightLeft, CalendarDays, ChevronLeft, ChevronRight, Download, Package, ReceiptText, Scale, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import AccountSelect from "./AccountSelect";
import { financeApi } from "./financeApi";
import { AccountIcon, CategoryIcon } from "./financeAppearance";
import { categoryChainOf, categoryPathLabel, flattenCategoryTree, indentedCategoryLabel } from "./financeCategoryTree";
import { groupTransactionsByDate, shiftMonthKey, transactionSign } from "./financeFormat";
import type { FinanceTransaction, FinanceTransactionType } from "./financeTypes";
import { Card, EmptyState, Money, categoryLabel, financeErrorMessage, inputClass, useFinance, useMoneyFormatter } from "./financeUi";
import BillImportDialog from "./BillImportDialog";
import TransactionDialog from "./TransactionDialog";

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function TransactionRow({ tx, onOpen, onDelete }: { tx: FinanceTransaction; onOpen?: () => void; onDelete?: () => void }) {
  const { t } = useTranslation();
  const { accounts, categories } = useFinance();
  const sign = transactionSign(tx);
  const sourceAccount = accounts.find((account) => account.id === tx.accountId);
  const targetAccount = tx.targetAccountId ? accounts.find((account) => account.id === tx.targetAccountId) : null;
  // 子分类没有自己的图标/颜色时沿用最近的上级分类。
  const chain = categoryChainOf(categories, tx.categoryId).reverse();
  const category = chain.find((item) => item.icon) ?? null;
  const color = tx.categoryColor || chain.find((item) => item.color)?.color || null;
  const title = tx.type === "transfer" ? "" : tx.type === "adjustment"
    ? t("finance.type.adjustment")
    : categoryPathLabel(t, tx.type, tx.categoryPath, { systemKey: tx.categorySystemKey, name: tx.categoryName });
  const Icon = tx.type === "transfer" ? ArrowRightLeft : tx.type === "adjustment" ? Scale : null;

  return (
    <li className="group flex items-center gap-2 rounded-2xl px-2 py-2 transition-colors hover:bg-app-hover/65">
      <button type="button" onClick={onOpen} disabled={!onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        {!Icon && category?.icon ? (
          <CategoryIcon category={category} size={15} className="h-9 w-9 rounded-2xl" />
        ) : (
          <span
            aria-hidden
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-app-hover text-xs font-bold text-tx-secondary shadow-sm transition-transform duration-200 group-hover:scale-105"
            style={color ? { backgroundColor: `${color}20`, color } : undefined}
          >
            {Icon ? <Icon size={15} /> : title.slice(0, 1)}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 truncate text-sm font-medium text-tx-primary">
            {tx.type === "transfer" ? (
              <>
                {sourceAccount && <AccountIcon account={sourceAccount} size={11} className="h-4 w-4 rounded" />}
                <span className="min-w-0 truncate">{tx.accountName}</span>
                <span>→</span>
                {targetAccount && <AccountIcon account={targetAccount} size={11} className="h-4 w-4 rounded" />}
                <span className="min-w-0 truncate">{tx.targetAccountName}</span>
              </>
            ) : title}
          </span>
          <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-tx-tertiary">
            {tx.occurredTime && <time className="tabular-nums font-medium text-tx-secondary">{tx.occurredTime}</time>}
            {tx.type !== "transfer" && (
              <span className="inline-flex min-w-0 items-center gap-1">
                {sourceAccount && <AccountIcon account={sourceAccount} size={10} className="h-4 w-4 rounded" />}
                <span className="truncate">{tx.accountName}</span>
              </span>
            )}
            {tx.payee && <span className="max-w-[160px] truncate font-medium text-tx-secondary">· {tx.payee}</span>}
            {tx.note && <span className="truncate">· {tx.note}</span>}
            {tx.source && (
              <span className="rounded-full bg-app-hover px-1.5 py-0.5 text-[10px] font-medium text-tx-tertiary">
                {t(`finance.imports.source.${tx.source}`, { defaultValue: tx.source })}
              </span>
            )}
            {tx.linkedItemName && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                <Package size={10} />
                <span className="max-w-[120px] truncate">{tx.linkedItemName}</span>
              </span>
            )}
          </span>
        </span>
        <Money
          cents={sign === 0 ? tx.amountCents : sign * Math.abs(tx.amountCents)}
          signed={sign !== 0}
          className={cn(
            "shrink-0 rounded-full px-2.5 py-0.5 text-sm font-semibold",
            sign > 0
              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : sign < 0
                ? "text-tx-primary"
                : "text-tx-secondary",
          )}
        />
      </button>
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={t("finance.common.delete")}
          className="rounded-full p-1.5 text-tx-tertiary opacity-100 transition-all hover:bg-accent-danger/10 hover:text-accent-danger md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
        >
          <Trash2 size={14} />
        </button>
      )}
    </li>
  );
}

export default function TransactionsView() {
  const { t, i18n } = useTranslation();
  const { accounts, categories, today, changeToken, notifyChanged } = useFinance();
  const format = useMoneyFormatter();
  const reduced = useReducedMotion();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [type, setType] = useState<FinanceTransactionType | "">("");
  const [categoryId, setCategoryId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [rows, setRows] = useState<FinanceTransaction[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<FinanceTransaction | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(keywordInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);

  const filters = useMemo(() => ({ month, type, categoryId, accountId, keyword }), [accountId, categoryId, keyword, month, type]);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    financeApi.transactions(filters)
      .then((next) => { if (!cancelled) setRows(next); })
      .catch((error) => { if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error)); });
    return () => { cancelled = true; };
  }, [changeToken, filters]);

  const groups = useMemo(() => groupTransactionsByDate(rows ?? []), [rows]);

  const remove = async (tx: FinanceTransaction) => {
    const isSale = tx.type === "income" && !!tx.linkedItemId && tx.categorySystemKey === "resale";
    const ok = await confirm({
      title: t("finance.common.delete"),
      description: isSale ? t("finance.transactions.deleteSaleConfirm") : t("finance.transactions.deleteConfirm"),
      danger: true,
    });
    if (!ok) return;
    try {
      await financeApi.deleteTransaction(tx.id);
      toast.success(t("finance.common.deleted"));
      notifyChanged();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  const exportCsv = async () => {
    try {
      const blob = await financeApi.exportCsv("transactions", {
        month, txType: type || undefined, categoryId: categoryId || undefined, accountId: accountId || undefined,
        keyword: keyword || undefined, lang: i18n.language.startsWith("zh") ? "zh-CN" : "en",
      });
      downloadBlob(blob, `nowen-finance-transactions-${month}.csv`);
      toast.success(t("finance.transactions.exported"));
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  const filterKinds = (["expense", "income"] as const).filter((kind) => !type || kind === type);

  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 rounded-full border border-app-border/80 bg-app-hover/65 p-1">
            <button
              type="button"
              aria-label={t("finance.transactions.previousMonth")}
              onClick={() => setMonth(shiftMonthKey(month, -1))}
              className="rounded-full p-1.5 text-tx-secondary transition-colors hover:bg-app-surface hover:text-tx-primary"
            >
              <ChevronLeft size={15} />
            </button>
            <input
              type="month"
              aria-label={t("finance.transactions.month")}
              value={month}
              onChange={(event) => event.target.value && setMonth(event.target.value)}
              className="h-7 rounded-full bg-transparent px-2 text-center text-xs font-semibold tabular-nums text-tx-primary focus:outline-none"
            />
            <button
              type="button"
              aria-label={t("finance.transactions.nextMonth")}
              onClick={() => setMonth(shiftMonthKey(month, 1))}
              className="rounded-full p-1.5 text-tx-secondary transition-colors hover:bg-app-surface hover:text-tx-primary"
            >
              <ChevronRight size={15} />
            </button>
          </div>
          <div className="flex-1" />
          <Button variant="outline" size="sm" onClick={() => setImportOpen(true)} className="gap-1.5 rounded-full">
            <Upload size={14} />
            {t("finance.transactions.importBill")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void exportCsv()} className="gap-1.5 rounded-full">
            <Download size={14} />
            {t("finance.transactions.exportCsv")}
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <select aria-label={t("finance.transactions.allTypes")} value={type} onChange={(event) => { setType(event.target.value as FinanceTransactionType | ""); setCategoryId(""); }} className={inputClass}>
            <option value="">{t("finance.transactions.allTypes")}</option>
            {(["expense", "income", "transfer", "adjustment"] as const).map((value) => <option key={value} value={value}>{t(`finance.type.${value}`)}</option>)}
          </select>
          <select aria-label={t("finance.transactions.allCategories")} value={categoryId} onChange={(event) => setCategoryId(event.target.value)} className={inputClass}>
            <option value="">{t("finance.transactions.allCategories")}</option>
            {filterKinds.flatMap((kind) => flattenCategoryTree(categories, kind)).map(({ category, depth }) => (
              <option key={category.id} value={category.id}>
                {depth === 1
                  ? `${t(`finance.type.${category.kind}`)} · ${categoryLabel(t, category.kind, category.systemKey, category.name)}`
                  : indentedCategoryLabel(t, category, depth)}
              </option>
            ))}
          </select>
          <AccountSelect
            accounts={accounts}
            value={accountId}
            onChange={setAccountId}
            label={t("finance.transactions.allAccounts")}
            emptyLabel={t("finance.transactions.allAccounts")}
            allowEmpty
            showLabel={false}
          />
          <input type="search" value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} placeholder={t("finance.transactions.search")} className={inputClass} />
        </div>
      </Card>

      {loadError && <p role="alert" className="text-sm text-accent-danger">{t("finance.errors.load", { message: loadError })}</p>}
      {rows === null && !loadError && <EmptyState icon={<ReceiptText size={20} />} text={t("finance.common.loading")} />}
      {rows !== null && groups.length === 0 && <EmptyState icon={<ReceiptText size={20} />} text={t("finance.transactions.empty")} />}

      {groups.map((group, idx) => (
        <motion.div
          key={group.date}
          initial={reduced ? { opacity: 1 } : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: reduced ? 0 : Math.min(idx * 0.04, 0.2), duration: 0.22 }}
        >
          <Card className="px-3 py-3">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-app-border/60 px-2 pb-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-tx-secondary">
                <CalendarDays size={13} className="text-accent-primary" />
                {group.date}
              </span>
              <span className="flex items-center gap-1.5 tabular-nums">
                {group.incomeCents > 0 && (
                  <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    {t("finance.transactions.dayIncome", { amount: format(group.incomeCents) })}
                  </span>
                )}
                {group.expenseCents > 0 && (
                  <span className="rounded-full bg-app-hover/90 px-2 py-0.5 text-[11px] font-medium text-tx-secondary">
                    {t("finance.transactions.dayExpense", { amount: format(group.expenseCents) })}
                  </span>
                )}
              </span>
            </div>
            <ul className="space-y-0.5">
              {group.items.map((tx) => (
                <TransactionRow key={tx.id} tx={tx} onOpen={() => setEditing(tx)} onDelete={() => void remove(tx)} />
              ))}
            </ul>
          </Card>
        </motion.div>
      ))}

      <TransactionDialog open={!!editing} editing={editing} onClose={() => setEditing(null)} />
      <BillImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}
