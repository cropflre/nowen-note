import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { financeApi } from "./financeApi";
import { centsToYuanInput, parseYuanToCents } from "./financeFormat";
import type {
  FinanceSubscription,
  FinanceSubscriptionCycle,
  FinanceSubscriptionKind,
  FinanceSubscriptionStatus,
} from "./financeTypes";
import { Field, Modal, Segmented, categoryLabel, financeErrorMessage, inputClass, useFinance } from "./financeUi";
import AccountSelect from "./AccountSelect";

interface SubscriptionDialogProps {
  open: boolean;
  editing?: FinanceSubscription | null;
  onClose: () => void;
}

const CYCLES: FinanceSubscriptionCycle[] = ["monthly", "yearly", "quarterly", "weekly", "custom"];
const STATUSES: FinanceSubscriptionStatus[] = ["active", "paused", "cancelled", "ended"];

export default function SubscriptionDialog({ open, editing, onClose }: SubscriptionDialogProps) {
  const { t } = useTranslation();
  const { accounts, categories, today, notifyChanged } = useFinance();
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts]);
  const expenseCategories = useMemo(() => categories.filter((c) => c.kind === "expense"), [categories]);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<FinanceSubscriptionKind>("membership");
  const [amount, setAmount] = useState("");
  const [cycle, setCycle] = useState<FinanceSubscriptionCycle>("monthly");
  const [cycleDays, setCycleDays] = useState("30");
  const [startedOn, setStartedOn] = useState("");
  const [nextDueOn, setNextDueOn] = useState("");
  const [autoRenew, setAutoRenew] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [matchKeywords, setMatchKeywords] = useState("");
  const [status, setStatus] = useState<FinanceSubscriptionStatus>("active");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setName(editing.name);
      setKind(editing.kind);
      setAmount(editing.amountCents > 0 ? centsToYuanInput(editing.amountCents) : "");
      setCycle(editing.cycle);
      setCycleDays(editing.cycleDays ? String(editing.cycleDays) : "30");
      setStartedOn(editing.startedOn ?? "");
      setNextDueOn(editing.nextDueOn ?? "");
      setAutoRenew(editing.autoRenew);
      setAccountId(editing.accountId ?? "");
      setCategoryId(editing.categoryId ?? "");
      setMatchKeywords(editing.matchKeywords);
      setStatus(editing.status);
      setNote(editing.note);
    } else {
      setName("");
      setKind("membership");
      setAmount("");
      setCycle("monthly");
      setCycleDays("30");
      setStartedOn(today);
      setNextDueOn("");
      setAutoRenew(false);
      setAccountId("");
      setCategoryId("");
      setMatchKeywords("");
      setStatus("active");
      setNote("");
    }
  }, [editing, open, today]);

  const submit = async () => {
    if (!name.trim()) {
      toast.error(t("finance.errors.nameRequired"));
      return;
    }
    const amountCents = amount.trim() === "" ? 0 : parseYuanToCents(amount);
    if (amountCents === null) {
      toast.error(t("finance.errors.invalidAmount"));
      return;
    }
    let parsedCycleDays: number | null = null;
    if (cycle === "custom") {
      const n = Number(cycleDays);
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        toast.error(t("finance.subscriptions.fields.cycleDays"));
        return;
      }
      parsedCycleDays = n;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        kind,
        amountCents,
        cycle,
        cycleDays: parsedCycleDays,
        startedOn: startedOn || null,
        nextDueOn: nextDueOn || null,
        autoRenew,
        accountId: accountId || null,
        categoryId: categoryId || null,
        matchKeywords: matchKeywords.trim(),
        status,
        note: note.trim(),
      };
      if (editing) {
        await financeApi.updateSubscription(editing.id, payload, today);
      } else {
        await financeApi.createSubscription(payload, today);
      }
      toast.success(t("finance.common.saved"));
      notifyChanged();
      onClose();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      wide
      title={editing ? t("finance.subscriptions.editTitle") : t("finance.subscriptions.newTitle")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            {t("finance.common.cancel")}
          </Button>
          <Button size="sm" onClick={submit} disabled={saving}>
            {t("finance.common.save")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("finance.subscriptions.fields.name")}>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("finance.subscriptions.fields.namePlaceholder")}
              className={inputClass}
              autoFocus
            />
          </Field>
          <Field label={t("finance.subscriptions.fields.kind")}>
            <Segmented
              value={kind}
              onChange={setKind}
              ariaLabel={t("finance.subscriptions.fields.kind")}
              options={[
                { value: "membership", label: t("finance.subscriptions.kind.membership") },
                { value: "utility", label: t("finance.subscriptions.kind.utility") },
              ]}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("finance.subscriptions.fields.amount")}>
            <input
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className={inputClass}
            />
          </Field>
          <Field label={t("finance.subscriptions.fields.cycle")}>
            <select
              value={cycle}
              onChange={(e) => setCycle(e.target.value as FinanceSubscriptionCycle)}
              className={inputClass}
            >
              {CYCLES.map((item) => (
                <option key={item} value={item}>
                  {item === "custom"
                    ? t("finance.subscriptions.cycle.custom", { days: cycleDays || "30" })
                    : t(`finance.subscriptions.cycle.${item}`)}
                </option>
              ))}
            </select>
          </Field>
          {cycle === "custom" ? (
            <Field label={t("finance.subscriptions.fields.cycleDays")}>
              <input
                type="number"
                min={1}
                max={3650}
                value={cycleDays}
                onChange={(e) => setCycleDays(e.target.value)}
                className={inputClass}
              />
            </Field>
          ) : (
            <Field label={t("finance.subscriptions.fields.status")}>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as FinanceSubscriptionStatus)}
                className={inputClass}
              >
                {STATUSES.map((st) => (
                  <option key={st} value={st}>{t(`finance.subscriptions.status.${st}`)}</option>
                ))}
              </select>
            </Field>
          )}
        </div>

        {cycle === "custom" && (
          <Field label={t("finance.subscriptions.fields.status")}>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as FinanceSubscriptionStatus)}
              className={inputClass}
            >
              {STATUSES.map((st) => (
                <option key={st} value={st}>{t(`finance.subscriptions.status.${st}`)}</option>
              ))}
            </select>
          </Field>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("finance.subscriptions.fields.nextDueOn")}>
            <input
              type="date"
              value={nextDueOn}
              onChange={(e) => setNextDueOn(e.target.value)}
              className={inputClass}
            />
          </Field>
          <Field label={t("finance.subscriptions.fields.startedOn")}>
            <input
              type="date"
              value={startedOn}
              onChange={(e) => setStartedOn(e.target.value)}
              className={inputClass}
            />
          </Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("finance.subscriptions.fields.account")}>
            <AccountSelect
              accounts={activeAccounts}
              value={accountId}
              onChange={setAccountId}
              emptyLabel={t("finance.common.optional")}
              label={t("finance.subscriptions.fields.account")}
              showLabel={false}
            />
          </Field>
          <Field label={t("finance.subscriptions.fields.category")}>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className={inputClass}
            >
              <option value="">{t("finance.common.optional")}</option>
              {expenseCategories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {categoryLabel(t, "expense", cat.systemKey, cat.name)}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <Field
          label={t("finance.subscriptions.fields.matchKeywords")}
          hint={t("finance.subscriptions.fields.matchKeywordsHint")}
        >
          <input
            type="text"
            value={matchKeywords}
            onChange={(e) => setMatchKeywords(e.target.value)}
            placeholder={t("finance.subscriptions.fields.matchKeywordsPlaceholder")}
            className={inputClass}
          />
        </Field>

        <div className="flex items-center justify-between rounded-2xl border border-app-border/70 bg-app-hover/40 px-3.5 py-2.5">
          <span className="text-xs font-medium text-tx-primary">{t("finance.subscriptions.fields.autoRenew")}</span>
          <input
            type="checkbox"
            checked={autoRenew}
            onChange={(e) => setAutoRenew(e.target.checked)}
            className="h-4 w-4 accent-accent-primary"
          />
        </div>

        <Field label={t("finance.subscriptions.fields.note")}>
          <textarea
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="w-full rounded-xl border border-app-border/80 bg-app-surface/90 p-3 text-sm text-tx-primary placeholder:text-tx-tertiary focus:border-accent-primary focus:outline-none focus:ring-2 focus:ring-accent-primary/20"
          />
        </Field>
      </div>
    </Modal>
  );
}
