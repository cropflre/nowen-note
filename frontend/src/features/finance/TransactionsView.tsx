import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRightLeft, ChevronLeft, ChevronRight, Download, Package, Scale, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { groupTransactionsByDate, shiftMonthKey, transactionSign } from "./financeFormat";
import type { FinanceTransaction, FinanceTransactionType } from "./financeTypes";
import { Card, EmptyState, Money, categoryLabel, financeErrorMessage, inputClass, useFinance, useMoneyFormatter } from "./financeUi";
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
  const sign = transactionSign(tx);
  const title = tx.type === "transfer"
    ? `${tx.accountName ?? ""} → ${tx.targetAccountName ?? ""}`
    : tx.type === "adjustment"
      ? t("finance.type.adjustment")
      : categoryLabel(t, tx.type, tx.categorySystemKey, tx.categoryName);
  const Icon = tx.type === "transfer" ? ArrowRightLeft : tx.type === "adjustment" ? Scale : null;
  return (
    <li className="group flex items-center gap-3 px-1 py-2">
      <button type="button" onClick={onOpen} disabled={!onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span
          aria-hidden
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-app-hover text-xs font-semibold text-tx-secondary"
          style={tx.categoryColor ? { backgroundColor: `${tx.categoryColor}22`, color: tx.categoryColor } : undefined}
        >
          {Icon ? <Icon size={14} /> : title.slice(0, 1)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-tx-primary">{title}</span>
          <span className="flex min-w-0 items-center gap-1 truncate text-xs text-tx-tertiary">
            {tx.type !== "transfer" && <span className="truncate">{tx.accountName}</span>}
            {tx.note && <span className="truncate">· {tx.note}</span>}
            {tx.linkedItemName && <span className="inline-flex items-center gap-0.5 truncate"><Package size={11} />{tx.linkedItemName}</span>}
          </span>
        </span>
        <Money
          cents={sign === 0 ? tx.amountCents : sign * Math.abs(tx.amountCents)}
          signed={sign !== 0}
          className={cn("shrink-0 text-sm font-medium", sign > 0 ? "text-emerald-600 dark:text-emerald-400" : sign < 0 ? "text-tx-primary" : "text-tx-secondary")}
        />
      </button>
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={t("finance.common.delete")}
          className="rounded-md p-1.5 text-tx-tertiary opacity-100 hover:bg-app-hover hover:text-accent-danger md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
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
  const [month, setMonth] = useState(today.slice(0, 7));
  const [type, setType] = useState<FinanceTransactionType | "">("");
  const [categoryId, setCategoryId] = useState("");
  const [accountId, setAccountId] = useState("");
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [rows, setRows] = useState<FinanceTransaction[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<FinanceTransaction | null>(null);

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

  const filterCategories = categories.filter((category) => category.kind !== "asset" && (!type || category.kind === type));

  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <button type="button" aria-label={t("finance.transactions.previousMonth")} onClick={() => setMonth(shiftMonthKey(month, -1))} className="rounded-md p-1.5 text-tx-secondary hover:bg-app-hover"><ChevronLeft size={16} /></button>
            <input type="month" aria-label={t("finance.transactions.month")} value={month} onChange={(event) => event.target.value && setMonth(event.target.value)} className={cn(inputClass, "w-40")} />
            <button type="button" aria-label={t("finance.transactions.nextMonth")} onClick={() => setMonth(shiftMonthKey(month, 1))} className="rounded-md p-1.5 text-tx-secondary hover:bg-app-hover"><ChevronRight size={16} /></button>
          </div>
          <div className="flex-1" />
          <Button variant="outline" size="sm" onClick={() => void exportCsv()} className="gap-1"><Download size={14} />{t("finance.transactions.exportCsv")}</Button>
        </div>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          <select aria-label={t("finance.transactions.allTypes")} value={type} onChange={(event) => { setType(event.target.value as FinanceTransactionType | ""); setCategoryId(""); }} className={inputClass}>
            <option value="">{t("finance.transactions.allTypes")}</option>
            {(["expense", "income", "transfer", "adjustment"] as const).map((value) => <option key={value} value={value}>{t(`finance.type.${value}`)}</option>)}
          </select>
          <select aria-label={t("finance.transactions.allCategories")} value={categoryId} onChange={(event) => setCategoryId(event.target.value)} className={inputClass}>
            <option value="">{t("finance.transactions.allCategories")}</option>
            {filterCategories.map((category) => (
              <option key={category.id} value={category.id}>
                {`${t(`finance.type.${category.kind}`)} · ${categoryLabel(t, category.kind, category.systemKey, category.name)}`}
              </option>
            ))}
          </select>
          <select aria-label={t("finance.transactions.allAccounts")} value={accountId} onChange={(event) => setAccountId(event.target.value)} className={inputClass}>
            <option value="">{t("finance.transactions.allAccounts")}</option>
            {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
          </select>
          <input type="search" value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} placeholder={t("finance.transactions.search")} className={inputClass} />
        </div>
      </Card>

      {loadError && <p role="alert" className="text-sm text-accent-danger">{t("finance.errors.load", { message: loadError })}</p>}
      {rows === null && !loadError && <EmptyState text={t("finance.common.loading")} />}
      {rows !== null && groups.length === 0 && <EmptyState text={t("finance.transactions.empty")} />}

      {groups.map((group) => (
        <Card key={group.date} className="py-2">
          <div className="flex items-center justify-between border-b border-app-border/60 px-1 pb-2 text-xs text-tx-tertiary">
            <span className="font-medium text-tx-secondary">{group.date}</span>
            <span className="tabular-nums">
              {group.incomeCents > 0 && <span className="mr-2">{t("finance.transactions.dayIncome", { amount: format(group.incomeCents) })}</span>}
              {group.expenseCents > 0 && <span>{t("finance.transactions.dayExpense", { amount: format(group.expenseCents) })}</span>}
            </span>
          </div>
          <ul className="divide-y divide-app-border/40">
            {group.items.map((tx) => (
              <TransactionRow key={tx.id} tx={tx} onOpen={() => setEditing(tx)} onDelete={() => void remove(tx)} />
            ))}
          </ul>
        </Card>
      ))}

      <TransactionDialog open={!!editing} editing={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
