import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { financeApi } from "./financeApi";
import { bpToPercentInput, centsToYuanInput, parsePercentToBp, parseYuanToCents } from "./financeFormat";
import type { FinanceAsset, FinanceAssetInput, FinanceValuationMode } from "./financeTypes";
import { Field, Modal, Segmented, categoryLabel, financeErrorMessage, inputClass, useFinance } from "./financeUi";

interface FormState {
  name: string;
  categoryId: string;
  purchasePrice: string;
  extraCost: string;
  valuationMode: FinanceValuationMode;
  manualValue: string;
  rate: string;
  salvage: string;
  purchasedOn: string;
  startedOn: string;
  warrantyUntil: string;
  targetDays: string;
  note: string;
}

function initialState(today: string, item?: FinanceAsset | null): FormState {
  return {
    name: item?.name ?? "",
    categoryId: item?.categoryId ?? "",
    purchasePrice: item ? centsToYuanInput(item.purchasePriceCents) : "",
    extraCost: item && item.extraCostCents ? centsToYuanInput(item.extraCostCents) : "",
    valuationMode: item?.valuationMode ?? "manual",
    manualValue: item && item.manualValueCents !== null ? centsToYuanInput(item.manualValueCents) : "",
    rate: bpToPercentInput(item?.annualDepreciationBp ?? 2000),
    salvage: item && item.salvageValueCents ? centsToYuanInput(item.salvageValueCents) : "",
    purchasedOn: item?.purchasedOn ?? today,
    startedOn: item?.startedOn ?? "",
    warrantyUntil: item?.warrantyUntil ?? "",
    targetDays: item?.targetDays ? String(item.targetDays) : "",
    note: item?.note ?? "",
  };
}

export default function AssetDialog({
  open,
  onClose,
  editing,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  editing?: FinanceAsset | null;
  onSaved?: (item: FinanceAsset) => void;
}) {
  const { t } = useTranslation();
  const { categories, today, notifyChanged } = useFinance();
  const [form, setForm] = useState<FormState>(() => initialState(today, editing));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(initialState(today, editing));
      setError(null);
    }
  }, [editing, open, today]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((current) => ({ ...current, [key]: value }));
  const money = (value: string) => (value.trim() ? parseYuanToCents(value) : 0);

  const submit = async () => {
    if (!form.name.trim()) { setError(t("finance.errors.nameRequired")); return; }
    const purchasePriceCents = money(form.purchasePrice);
    const extraCostCents = money(form.extraCost);
    const salvageValueCents = money(form.salvage);
    const manualValueCents = form.manualValue.trim() ? parseYuanToCents(form.manualValue) : purchasePriceCents;
    if ([purchasePriceCents, extraCostCents, salvageValueCents, manualValueCents].some((value) => value === null)) {
      setError(t("finance.errors.invalidAmount"));
      return;
    }
    const rate = form.valuationMode === "depreciation" ? parsePercentToBp(form.rate) : null;
    if (form.valuationMode === "depreciation" && rate === null) { setError(t("finance.errors.invalidPercent")); return; }
    const targetDays = form.targetDays.trim() ? Number(form.targetDays) : null;
    const payload: FinanceAssetInput = {
      name: form.name.trim(),
      categoryId: form.categoryId || null,
      purchasePriceCents: purchasePriceCents!,
      extraCostCents: extraCostCents!,
      valuationMode: form.valuationMode,
      manualValueCents: manualValueCents!,
      annualDepreciationBp: form.valuationMode === "depreciation" ? rate : editing?.annualDepreciationBp ?? null,
      salvageValueCents: salvageValueCents!,
      purchasedOn: form.purchasedOn || today,
      startedOn: form.startedOn || null,
      warrantyUntil: form.warrantyUntil || null,
      targetDays: targetDays && Number.isInteger(targetDays) && targetDays > 0 ? targetDays : null,
      note: form.note,
    };
    setSaving(true);
    setError(null);
    try {
      const saved = editing ? await financeApi.updateAsset(editing.id, payload) : await financeApi.createAsset(payload);
      toast.success(t("finance.common.saved"));
      notifyChanged();
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(financeErrorMessage(t, err));
    } finally {
      setSaving(false);
    }
  };

  const assetCategories = categories.filter((category) => category.kind === "asset");

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={editing ? t("finance.assets.editTitle") : t("finance.assets.newTitle")}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t("finance.common.cancel")}</Button>
          <Button size="sm" disabled={saving} onClick={() => void submit()}>{t("finance.common.save")}</Button>
        </>
      )}
    >
      <form className="grid grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Field label={t("finance.accounts.name")} className="sm:col-span-2">
          <input autoFocus value={form.name} maxLength={100} onChange={(event) => set("name", event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.dialog.assetCategory")}>
          <select value={form.categoryId} onChange={(event) => set("categoryId", event.target.value)} className={inputClass}>
            <option value="">{t("finance.common.none")}</option>
            {assetCategories.map((category) => (
              <option key={category.id} value={category.id}>{categoryLabel(t, "asset", category.systemKey, category.name)}</option>
            ))}
          </select>
        </Field>
        <Field label={t("finance.assets.purchasedOn")}>
          <input type="date" value={form.purchasedOn} onChange={(event) => set("purchasedOn", event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.assets.purchasePrice")}>
          <input inputMode="decimal" value={form.purchasePrice} onChange={(event) => set("purchasePrice", event.target.value)} placeholder="0.00" className={inputClass} />
        </Field>
        <Field label={t("finance.assets.extraCost")} hint={t("finance.assets.extraCostHint")}>
          <input inputMode="decimal" value={form.extraCost} onChange={(event) => set("extraCost", event.target.value)} placeholder="0.00" className={inputClass} />
        </Field>
        <div className="space-y-1 sm:col-span-2">
          <span className="text-xs font-medium text-tx-secondary">{t("finance.assets.valuationMode")}</span>
          <div>
            <Segmented<FinanceValuationMode>
              ariaLabel={t("finance.assets.valuationMode")}
              value={form.valuationMode}
              onChange={(value) => set("valuationMode", value)}
              options={[
                { value: "manual", label: t("finance.assets.manual") },
                { value: "depreciation", label: t("finance.assets.depreciation") },
              ]}
            />
          </div>
        </div>
        {form.valuationMode === "manual" ? (
          <Field label={t("finance.assets.manualValue")}>
            <input inputMode="decimal" value={form.manualValue} onChange={(event) => set("manualValue", event.target.value)} placeholder={form.purchasePrice || "0.00"} className={inputClass} />
          </Field>
        ) : (
          <>
            <Field label={t("finance.assets.rate")}>
              <input inputMode="decimal" value={form.rate} onChange={(event) => set("rate", event.target.value)} className={inputClass} />
            </Field>
            <Field label={t("finance.assets.salvage")}>
              <input inputMode="decimal" value={form.salvage} onChange={(event) => set("salvage", event.target.value)} placeholder="0.00" className={inputClass} />
            </Field>
          </>
        )}
        <Field label={t("finance.assets.startedOn")}>
          <input type="date" value={form.startedOn} onChange={(event) => set("startedOn", event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.assets.warrantyUntil")}>
          <input type="date" value={form.warrantyUntil} onChange={(event) => set("warrantyUntil", event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.assets.targetDays")}>
          <input inputMode="numeric" value={form.targetDays} onChange={(event) => set("targetDays", event.target.value.replace(/\D/g, ""))} className={inputClass} />
        </Field>
        <Field label={t("finance.dialog.note")} className="sm:col-span-2">
          <textarea value={form.note} maxLength={2000} rows={2} onChange={(event) => set("note", event.target.value)} className={`${inputClass} h-auto py-2`} />
        </Field>
        {error && <p role="alert" className="text-xs text-accent-danger sm:col-span-2">{error}</p>}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}
