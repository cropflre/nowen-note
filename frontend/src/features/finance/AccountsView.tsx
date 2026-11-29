import { useEffect, useState, type ComponentType } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  Archive,
  Banknote,
  CreditCard,
  Landmark,
  Pencil,
  Plus,
  Scale,
  Smartphone,
  Sparkles,
  Tag,
  Trash2,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm, prompt } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { centsToYuanInput, parseYuanToCents } from "./financeFormat";
import { ACCOUNT_TYPES, type FinanceAccount, type FinanceAccountType, type FinanceCategory, type FinanceCategoryKind } from "./financeTypes";
import { Card, EmptyState, Field, Modal, Money, Segmented, categoryLabel, financeErrorMessage, inputClass, useFinance } from "./financeUi";

const ACCOUNT_STYLE: Record<FinanceAccountType, {
  icon: ComponentType<{ size?: number; className?: string }>;
  badge: string;
  accent: string;
}> = {
  cash: {
    icon: Banknote,
    badge: "bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-300",
    accent: "from-emerald-400/12 to-transparent",
  },
  bank: {
    icon: Landmark,
    badge: "bg-sky-500/12 text-sky-600 ring-1 ring-sky-500/20 dark:text-sky-300",
    accent: "from-sky-400/12 to-transparent",
  },
  ewallet: {
    icon: Smartphone,
    badge: "bg-teal-500/12 text-teal-600 ring-1 ring-teal-500/20 dark:text-teal-300",
    accent: "from-teal-400/12 to-transparent",
  },
  credit: {
    icon: CreditCard,
    badge: "bg-rose-500/12 text-rose-600 ring-1 ring-rose-500/20 dark:text-rose-300",
    accent: "from-rose-400/12 to-transparent",
  },
  investment: {
    icon: TrendingUp,
    badge: "bg-violet-500/12 text-violet-600 ring-1 ring-violet-500/20 dark:text-violet-300",
    accent: "from-violet-400/12 to-transparent",
  },
  other: {
    icon: Wallet,
    badge: "bg-amber-500/12 text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-300",
    accent: "from-amber-400/12 to-transparent",
  },
};

function AccountDialog({ open, editing, onClose }: { open: boolean; editing: FinanceAccount | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { notifyChanged } = useFinance();
  const [name, setName] = useState("");
  const [type, setType] = useState<FinanceAccountType>("cash");
  const [initial, setInitial] = useState("");
  const [includeInNetWorth, setIncludeInNetWorth] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setType(editing?.type ?? "cash");
    setInitial(editing ? centsToYuanInput(editing.initialBalanceCents) : "");
    setIncludeInNetWorth(editing?.includeInNetWorth ?? true);
    setError(null);
  }, [editing, open]);

  const submit = async () => {
    if (!name.trim()) { setError(t("finance.errors.nameRequired")); return; }
    const initialBalanceCents = initial.trim() ? parseYuanToCents(initial, { allowNegative: true }) : 0;
    if (initialBalanceCents === null) { setError(t("finance.errors.invalidAmount")); return; }
    setSaving(true);
    setError(null);
    try {
      const data: Partial<FinanceAccount> = { name: name.trim(), type, includeInNetWorth };
      // 已有账户的期初余额只在改动时提交，避免触发「请使用余额校准」。
      if (!editing || initialBalanceCents !== editing.initialBalanceCents) data.initialBalanceCents = initialBalanceCents;
      if (editing) await financeApi.updateAccount(editing.id, data);
      else await financeApi.createAccount(data);
      toast.success(t("finance.common.saved"));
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
      open={open}
      onClose={onClose}
      title={editing ? t("finance.accounts.edit") : t("finance.accounts.new")}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose} className="rounded-full">{t("finance.common.cancel")}</Button>
          <Button size="sm" disabled={saving} onClick={() => void submit()} className="rounded-full">{t("finance.common.save")}</Button>
        </>
      )}
    >
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Field label={t("finance.accounts.name")}>
          <input autoFocus value={name} maxLength={60} onChange={(event) => setName(event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.accounts.type")}>
          <select value={type} onChange={(event) => setType(event.target.value as FinanceAccountType)} className={inputClass}>
            {ACCOUNT_TYPES.map((value) => <option key={value} value={value}>{t(`finance.accountType.${value}`)}</option>)}
          </select>
        </Field>
        <Field label={t("finance.accounts.initialBalance")} hint={t("finance.accounts.initialBalanceHint")}>
          <input inputMode="decimal" value={initial} onChange={(event) => setInitial(event.target.value)} placeholder="0.00" className={inputClass} />
        </Field>
        <label className="flex items-center gap-2 text-sm text-tx-primary">
          <input type="checkbox" checked={includeInNetWorth} onChange={(event) => setIncludeInNetWorth(event.target.checked)} />
          {t("finance.accounts.includeInNetWorth")}
        </label>
        {error && <p role="alert" className="text-xs text-accent-danger">{error}</p>}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}

function AdjustDialog({ account, onClose }: { account: FinanceAccount | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { today, notifyChanged } = useFinance();
  const [actual, setActual] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!account) return;
    setActual(centsToYuanInput(account.balanceCents));
    setNote("");
    setError(null);
  }, [account]);

  const submit = async () => {
    if (!account) return;
    const actualBalanceCents = parseYuanToCents(actual, { allowNegative: true });
    if (actualBalanceCents === null) { setError(t("finance.errors.invalidAmount")); return; }
    setSaving(true);
    try {
      const result = await financeApi.adjustAccount(account.id, { actualBalanceCents, occurredOn: today, note });
      toast.success(result.transaction ? t("finance.common.saved") : t("finance.accounts.adjustNoop"));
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
      open={!!account}
      onClose={onClose}
      title={account ? `${t("finance.accounts.adjustTitle")} · ${account.name}` : t("finance.accounts.adjustTitle")}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose} className="rounded-full">{t("finance.common.cancel")}</Button>
          <Button size="sm" disabled={saving} onClick={() => void submit()} className="rounded-full">{t("finance.common.save")}</Button>
        </>
      )}
    >
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <p className="text-xs text-tx-secondary">{t("finance.accounts.adjustHint")}</p>
        <Field label={t("finance.accounts.actualBalance")}>
          <input autoFocus inputMode="decimal" value={actual} onChange={(event) => setActual(event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.dialog.note")}>
          <input value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} className={inputClass} />
        </Field>
        {error && <p role="alert" className="text-xs text-accent-danger">{error}</p>}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}

function CategoryManager() {
  const { t } = useTranslation();
  const { categories, notifyChanged } = useFinance();
  const [kind, setKind] = useState<FinanceCategoryKind>("expense");
  const list = categories.filter((category) => category.kind === kind);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      notifyChanged();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  const askName = (defaultValue = "") => prompt({
    title: t("finance.categories.name"),
    defaultValue,
    validate: (value) => (value.trim() ? null : t("finance.errors.nameRequired")),
  });

  const create = async () => {
    const name = await askName();
    if (name) await run(() => financeApi.createCategory({ kind, name: name.trim() }));
  };
  const rename = async (category: FinanceCategory) => {
    const name = await askName(categoryLabel(t, category.kind, category.systemKey, category.name));
    if (name && name.trim() !== categoryLabel(t, category.kind, category.systemKey, category.name)) {
      await run(() => financeApi.updateCategory(category.id, { name: name.trim() }));
    }
  };
  const remove = async (category: FinanceCategory) => {
    const label = categoryLabel(t, category.kind, category.systemKey, category.name);
    if (await confirm({ title: t("finance.common.delete"), description: t("finance.categories.deleteConfirm", { name: label }), danger: true })) {
      await run(() => financeApi.deleteCategory(category.id));
    }
  };

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-app-hover/90 text-accent-primary">
          <Tag size={14} />
        </span>
        <h3 className="text-sm font-semibold text-tx-primary">{t("finance.categories.title")}</h3>
        <Segmented<FinanceCategoryKind>
          ariaLabel={t("finance.categories.title")}
          value={kind}
          onChange={setKind}
          options={[
            { value: "expense", label: t("finance.type.expense") },
            { value: "income", label: t("finance.type.income") },
            { value: "asset", label: t("finance.tabs.assets") },
          ]}
        />
        <div className="flex-1" />
        <Button size="sm" variant="outline" onClick={() => void create()} className="gap-1.5 rounded-full">
          <Plus size={14} />
          {t("finance.categories.new")}
        </Button>
      </div>
      <ul className="flex flex-wrap gap-2">
        {list.map((category) => (
          <li
            key={category.id}
            className="group inline-flex items-center gap-1.5 rounded-full border border-app-border/75 bg-app-hover/45 py-1 pl-3 pr-1.5 text-xs font-medium text-tx-primary transition-all hover:-translate-y-0.5 hover:border-accent-primary/35 hover:bg-app-surface hover:shadow-xs"
          >
            <span
              className="h-2.5 w-2.5 rounded-full ring-2 ring-app-surface"
              style={{ backgroundColor: category.color || "var(--color-text-tertiary)" }}
              aria-hidden
            />
            <span>{categoryLabel(t, category.kind, category.systemKey, category.name)}</span>
            <button
              type="button"
              onClick={() => void rename(category)}
              aria-label={t("finance.common.edit")}
              className="rounded-full p-1 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
            >
              <Pencil size={11} />
            </button>
            <button
              type="button"
              onClick={() => void remove(category)}
              aria-label={t("finance.common.delete")}
              className="rounded-full p-1 text-tx-tertiary transition-colors hover:bg-accent-danger/10 hover:text-accent-danger"
            >
              <Trash2 size={11} />
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default function AccountsView() {
  const { t } = useTranslation();
  const { accounts, notifyChanged } = useFinance();
  const reduced = useReducedMotion();
  const [editing, setEditing] = useState<FinanceAccount | null>(null);
  const [creating, setCreating] = useState(false);
  const [adjusting, setAdjusting] = useState<FinanceAccount | null>(null);

  const toggleArchive = async (account: FinanceAccount) => {
    try {
      await financeApi.updateAccount(account.id, { archived: !account.archived });
      notifyChanged();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  const remove = async (account: FinanceAccount) => {
    if (!(await confirm({ title: t("finance.common.delete"), description: t("finance.accounts.deleteConfirm"), danger: true }))) return;
    try {
      await financeApi.deleteAccount(account.id);
      toast.success(t("finance.common.deleted"));
      notifyChanged();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-app-hover/90 text-accent-primary">
            <Wallet size={14} />
          </span>
          <h3 className="flex-1 text-sm font-semibold text-tx-primary">{t("finance.accounts.title")}</h3>
          <Button size="sm" onClick={() => setCreating(true)} className="gap-1.5 rounded-full">
            <Plus size={14} />
            {t("finance.accounts.new")}
          </Button>
        </div>

        {accounts.length === 0 ? (
          <EmptyState
            icon={<Sparkles size={20} />}
            text={t("finance.accounts.empty")}
            action={(
              <Button size="sm" onClick={() => setCreating(true)} className="gap-1.5 rounded-full">
                <Plus size={14} />
                {t("finance.accounts.new")}
              </Button>
            )}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {accounts.map((account, idx) => {
              const style = ACCOUNT_STYLE[account.type] ?? ACCOUNT_STYLE.other;
              const Icon = style.icon;
              return (
                <motion.div
                  key={account.id}
                  initial={reduced ? { opacity: 1 } : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: reduced ? 0 : idx * 0.04, duration: 0.22 }}
                  whileHover={reduced ? undefined : { y: -2 }}
                  className={cn(
                    "group relative flex flex-col justify-between gap-3 overflow-hidden rounded-2xl border border-app-border/75 bg-app-surface/95 p-4 transition-all hover:border-accent-primary/35 hover:shadow-sm",
                    account.archived && "opacity-60",
                  )}
                >
                  <div
                    aria-hidden
                    className={cn("pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full bg-gradient-to-br blur-2xl", style.accent)}
                  />
                  <div className="relative flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 group-hover:-rotate-6", style.badge)}>
                        <Icon size={16} />
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-tx-primary">{account.name}</div>
                        <div className="truncate text-[11px] text-tx-tertiary">
                          {t(`finance.accountType.${account.type}`)}
                          {!account.includeInNetWorth && ` · ${t("finance.accounts.excluded")}`}
                          {account.archived && ` · ${t("finance.accounts.archived")}`}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="relative flex items-end justify-between gap-2 pt-1">
                    <Money cents={account.balanceCents} className="text-lg font-bold text-tx-primary" />
                    <div className="flex items-center gap-0.5">
                      <Button variant="ghost" size="sm" onClick={() => setAdjusting(account)} className="h-7 gap-1 rounded-full px-2 text-xs">
                        <Scale size={12} />
                        {t("finance.accounts.adjust")}
                      </Button>
                      <button type="button" onClick={() => setEditing(account)} aria-label={t("finance.common.edit")} className="rounded-full p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary">
                        <Pencil size={13} />
                      </button>
                      <button type="button" onClick={() => void toggleArchive(account)} aria-label={account.archived ? t("finance.accounts.unarchive") : t("finance.accounts.archive")} className="rounded-full p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary">
                        <Archive size={13} />
                      </button>
                      <button type="button" onClick={() => void remove(account)} aria-label={t("finance.common.delete")} className="rounded-full p-1.5 text-tx-tertiary transition-colors hover:bg-accent-danger/10 hover:text-accent-danger">
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </Card>

      <CategoryManager />

      <AccountDialog open={creating || !!editing} editing={editing} onClose={() => { setCreating(false); setEditing(null); }} />
      <AdjustDialog account={adjusting} onClose={() => setAdjusting(null)} />
    </div>
  );
}
