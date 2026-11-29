import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { financeApi } from "./financeApi";
import { parseYuanToCents } from "./financeFormat";
import type { FinanceAsset } from "./financeTypes";
import { Field, Modal, financeErrorMessage, inputClass, useFinance } from "./financeUi";

export default function SellAssetDialog({ item, onClose }: { item: FinanceAsset | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { accounts, today, notifyChanged } = useFinance();
  const activeAccounts = accounts.filter((account) => !account.archived);
  const [price, setPrice] = useState("");
  const [soldOn, setSoldOn] = useState(today);
  const [accountId, setAccountId] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!item) return;
    setPrice("");
    setSoldOn(today);
    setNote("");
    setError(null);
    setAccountId((current) => (activeAccounts.some((account) => account.id === current) ? current : activeAccounts[0]?.id ?? ""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item, today]);

  const submit = async () => {
    if (!item || saving) return;
    const soldPriceCents = parseYuanToCents(price);
    if (soldPriceCents === null) { setError(t("finance.errors.invalidAmount")); return; }
    if (soldPriceCents > 0 && !accountId) { setError(t("finance.errors.noAccount")); return; }
    setSaving(true);
    setError(null);
    try {
      await financeApi.sellAsset(item.id, { soldPriceCents, soldOn, accountId: soldPriceCents > 0 ? accountId : undefined, note });
      toast.success(t("finance.sell.done"));
      notifyChanged();
      onClose();
    } catch (err) {
      setError(financeErrorMessage(t, err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={!!item}
      onClose={onClose}
      title={item ? `${t("finance.sell.title")} · ${item.name}` : t("finance.sell.title")}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t("finance.common.cancel")}</Button>
          <Button size="sm" disabled={saving} onClick={() => void submit()}>{t("finance.sell.submit")}</Button>
        </>
      )}
    >
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Field label={t("finance.sell.price")} hint={t("finance.sell.zeroHint")}>
          <input autoFocus inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} placeholder="0.00" className={inputClass} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("finance.sell.date")}>
            <input type="date" value={soldOn} onChange={(event) => setSoldOn(event.target.value || today)} className={inputClass} />
          </Field>
          <Field label={t("finance.sell.account")}>
            <select value={accountId} onChange={(event) => setAccountId(event.target.value)} className={inputClass}>
              {activeAccounts.length === 0 && <option value="">{t("finance.common.none")}</option>}
              {activeAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label={t("finance.sell.note")}>
          <input value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} className={inputClass} />
        </Field>
        {error && <p role="alert" className="text-xs text-accent-danger">{error}</p>}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}
