import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { centsToYuanInput, parseYuanToCents } from "./financeFormat";
import type { FinanceTransaction, FinanceTransactionInput, FinanceTransactionType } from "./financeTypes";
import { Field, Modal, Segmented, categoryLabel, financeErrorMessage, inputClass, useFinance } from "./financeUi";

type EditableType = Exclude<FinanceTransactionType, "adjustment">;
const TYPES: EditableType[] = ["expense", "income", "transfer"];

function newId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : "";
}

export default function TransactionDialog({
  open,
  onClose,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  editing?: FinanceTransaction | null;
}) {
  const { t } = useTranslation();
  const { accounts, categories, today, notifyChanged } = useFinance();
  const activeAccounts = useMemo(() => accounts.filter((account) => !account.archived || account.id === editing?.accountId || account.id === editing?.targetAccountId), [accounts, editing]);
  const isAdjustment = editing?.type === "adjustment";

  const [type, setType] = useState<FinanceTransactionType>("expense");
  const [amount, setAmount] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [accountId, setAccountId] = useState("");
  const [targetAccountId, setTargetAccountId] = useState("");
  const [occurredOn, setOccurredOn] = useState(today);
  const [note, setNote] = useState("");
  const [tags, setTags] = useState("");
  const [createAsset, setCreateAsset] = useState(false);
  const [assetName, setAssetName] = useState("");
  const [assetCategoryId, setAssetCategoryId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef("");
  const amountRef = useRef<HTMLInputElement>(null);

  const reset = (keepContext: boolean) => {
    requestId.current = newId();
    setAmount("");
    setNote("");
    setTags("");
    setCreateAsset(false);
    setAssetName("");
    setError(null);
    if (!keepContext) {
      setType("expense");
      setCategoryId(null);
      setOccurredOn(today);
      setTargetAccountId("");
    }
    window.setTimeout(() => amountRef.current?.focus(), 0);
  };

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setType(editing.type);
      setAmount(centsToYuanInput(Math.abs(editing.amountCents)));
      setCategoryId(editing.categoryId);
      setAccountId(editing.accountId);
      setTargetAccountId(editing.targetAccountId ?? "");
      setOccurredOn(editing.occurredOn);
      setNote(editing.note);
      setTags(editing.tags.join(" "));
      setCreateAsset(false);
      setError(null);
    } else {
      reset(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);

  useEffect(() => {
    if (!open || editing) return;
    if (!activeAccounts.some((account) => account.id === accountId)) setAccountId(activeAccounts[0]?.id ?? "");
  }, [accountId, activeAccounts, editing, open]);

  const kindCategories = categories.filter((category) => category.kind === type);
  const assetCategories = categories.filter((category) => category.kind === "asset");

  const submit = async (andNew: boolean) => {
    if (saving) return;
    const amountCents = parseYuanToCents(amount);
    if (!isAdjustment && (amountCents === null || amountCents <= 0)) {
      setError(t("finance.errors.invalidAmount"));
      return;
    }
    if (!accountId) {
      setError(t("finance.errors.noAccount"));
      return;
    }
    if (type === "transfer" && (!targetAccountId || targetAccountId === accountId)) {
      setError(t("finance.errors.sameAccount"));
      return;
    }
    if (createAsset && !assetName.trim()) {
      setError(t("finance.errors.nameRequired"));
      return;
    }
    const payload: FinanceTransactionInput = {
      type,
      amountCents: amountCents!,
      accountId,
      targetAccountId: type === "transfer" ? targetAccountId : null,
      categoryId: type === "expense" || type === "income" ? categoryId : null,
      occurredOn,
      note,
      tags: tags.split(/\s+/).filter(Boolean),
    };
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        const patch: Partial<FinanceTransactionInput> = { ...payload };
        if (isAdjustment) {
          delete patch.type;
          delete patch.amountCents;
          delete patch.accountId;
        }
        await financeApi.updateTransaction(editing.id, patch);
      } else {
        await financeApi.createTransaction({
          ...payload,
          ...(requestId.current ? { id: requestId.current } : {}),
          ...(createAsset && type === "expense"
            ? { createAssetItem: { name: assetName.trim(), categoryId: assetCategoryId || null } }
            : {}),
        });
      }
      toast.success(t("finance.common.saved"));
      notifyChanged();
      if (andNew && !editing) reset(true);
      else onClose();
    } catch (err) {
      setError(financeErrorMessage(t, err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? t("finance.dialog.editTitle") : t("finance.dialog.newTitle")}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t("finance.common.cancel")}</Button>
          {!editing && <Button variant="outline" size="sm" disabled={saving} onClick={() => void submit(true)}>{t("finance.dialog.submitAndNew")}</Button>}
          <Button size="sm" disabled={saving} onClick={() => void submit(false)}>{t("finance.common.save")}</Button>
        </>
      )}
    >
      <form
        className="space-y-3"
        onSubmit={(event) => { event.preventDefault(); void submit(false); }}
      >
        {!isAdjustment && (
          <Segmented<FinanceTransactionType>
            ariaLabel={t("finance.dialog.newTitle")}
            value={type}
            onChange={(next) => { setType(next); setCategoryId(null); if (next !== "expense") setCreateAsset(false); }}
            options={TYPES.map((value) => ({ value, label: t(`finance.type.${value}`) }))}
          />
        )}
        <Field label={t("finance.dialog.amount")}>
          <input
            ref={amountRef}
            autoFocus
            inputMode="decimal"
            value={amount}
            disabled={isAdjustment}
            onChange={(event) => setAmount(event.target.value)}
            placeholder="0.00"
            className={cn(inputClass, "h-12 text-2xl font-semibold tabular-nums")}
            aria-invalid={!!error}
          />
        </Field>
        {(type === "expense" || type === "income") && (
          <div className="space-y-1">
            <span className="text-xs font-medium text-tx-secondary">{t("finance.dialog.category")}</span>
            <div className="flex flex-wrap gap-1.5">
              {kindCategories.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  aria-pressed={categoryId === category.id}
                  onClick={() => setCategoryId(categoryId === category.id ? null : category.id)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-xs transition-colors",
                    categoryId === category.id
                      ? "border-accent-primary bg-accent-primary/12 text-accent-primary"
                      : "border-app-border text-tx-secondary hover:bg-app-hover",
                  )}
                >
                  {categoryLabel(t, category.kind, category.systemKey, category.name)}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label={type === "transfer" ? t("finance.dialog.fromAccount") : t("finance.dialog.account")}>
            <select value={accountId} disabled={isAdjustment} onChange={(event) => setAccountId(event.target.value)} className={inputClass}>
              {activeAccounts.length === 0 && <option value="">{t("finance.common.none")}</option>}
              {activeAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select>
          </Field>
          {type === "transfer" ? (
            <Field label={t("finance.dialog.targetAccount")}>
              <select value={targetAccountId} onChange={(event) => setTargetAccountId(event.target.value)} className={inputClass}>
                <option value="">{t("finance.common.none")}</option>
                {activeAccounts.filter((account) => account.id !== accountId).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select>
            </Field>
          ) : (
            <Field label={t("finance.dialog.date")}>
              <input type="date" value={occurredOn} onChange={(event) => setOccurredOn(event.target.value || today)} className={inputClass} />
            </Field>
          )}
        </div>
        {type === "transfer" && (
          <Field label={t("finance.dialog.date")}>
            <input type="date" value={occurredOn} onChange={(event) => setOccurredOn(event.target.value || today)} className={inputClass} />
          </Field>
        )}
        <Field label={t("finance.dialog.note")}>
          <input value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.dialog.tags")} hint={t("finance.dialog.tagsHint")}>
          <input value={tags} onChange={(event) => setTags(event.target.value)} className={inputClass} />
        </Field>
        {!editing && type === "expense" && (
          <div className="space-y-2 rounded-xl border border-app-border p-3">
            <label className="flex items-center gap-2 text-sm text-tx-primary">
              <input
                type="checkbox"
                checked={createAsset}
                onChange={(event) => {
                  setCreateAsset(event.target.checked);
                  if (event.target.checked && !assetName) setAssetName(note);
                }}
              />
              {t("finance.dialog.createAsset")}
            </label>
            {createAsset && (
              <div className="grid grid-cols-2 gap-3">
                <Field label={t("finance.dialog.assetName")}>
                  <input value={assetName} maxLength={100} onChange={(event) => setAssetName(event.target.value)} className={inputClass} />
                </Field>
                <Field label={t("finance.dialog.assetCategory")}>
                  <select value={assetCategoryId} onChange={(event) => setAssetCategoryId(event.target.value)} className={inputClass}>
                    <option value="">{t("finance.common.none")}</option>
                    {assetCategories.map((category) => (
                      <option key={category.id} value={category.id}>{categoryLabel(t, "asset", category.systemKey, category.name)}</option>
                    ))}
                  </select>
                </Field>
              </div>
            )}
          </div>
        )}
        {error && <p role="alert" className="text-xs text-accent-danger">{error}</p>}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}
