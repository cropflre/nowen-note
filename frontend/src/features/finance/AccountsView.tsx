import { useEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  Archive,
  CornerDownRight,
  Pencil,
  Plus,
  Scale,
  Smile,
  Sparkles,
  Tag,
  Trash2,
  Wallet,
} from "lucide-react";
import EmojiPicker from "@/components/EmojiPicker";
import { PRESET_TAG_COLORS } from "@/components/TagColorPopover";
import { Button } from "@/components/ui/button";
import { confirm, prompt } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { ACCOUNT_STYLE, AccountIcon, CategoryIcon, FINANCE_ICONS, financeColor } from "./financeAppearance";
import { financeApi } from "./financeApi";
import { MAX_CATEGORY_DEPTH, childCategories, flattenCategoryTree } from "./financeCategoryTree";
import { centsToYuanInput, parseYuanToCents } from "./financeFormat";
import { ACCOUNT_TYPES, type FinanceAccount, type FinanceAccountType, type FinanceCategory, type FinanceCategoryKind } from "./financeTypes";
import { Card, EmptyState, Field, Modal, Money, Segmented, categoryLabel, financeErrorMessage, inputClass, useFinance } from "./financeUi";

function AccountDialog({ open, editing, onClose }: { open: boolean; editing: FinanceAccount | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { notifyChanged } = useFinance();
  const [name, setName] = useState("");
  const [type, setType] = useState<FinanceAccountType>("cash");
  const [initial, setInitial] = useState("");
  const [icon, setIcon] = useState("");
  const [color, setColor] = useState("");
  const [emojiPosition, setEmojiPosition] = useState<{ top: number; left: number } | null>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const [includeInNetWorth, setIncludeInNetWorth] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setType(editing?.type ?? "cash");
    setIcon(editing?.icon ?? "");
    setColor(editing?.color ?? "");
    setEmojiPosition(null);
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
      if (!editing || icon !== editing.icon) data.icon = icon;
      if (!editing || color !== editing.color) data.color = color;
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

  const selectedIcon = icon.trim().toLowerCase();
  const selectedColor = financeColor(color);
  const closeEmojiPicker = () => {
    setEmojiPosition(null);
    emojiButton.current?.focus();
  };

  return (
    <Modal
      open={open}
      onClose={emojiPosition ? closeEmojiPicker : onClose}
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
        <div className="space-y-3 rounded-xl border border-app-border/80 bg-app-surface/55 p-3">
          <div className="flex items-center gap-2">
            <AccountIcon account={{ type, icon, color }} className="h-8 w-8 rounded-lg" />
            <span className="flex-1 text-sm font-medium text-tx-primary">{t("finance.accounts.appearance")}</span>
            <Button type="button" variant="ghost" size="sm" disabled={!icon && !color}
              onClick={() => { setIcon(""); setColor(""); }}>
              {t("finance.accounts.resetAppearance")}
            </Button>
          </div>
          <fieldset className="min-w-0 space-y-1.5">
            <legend className="text-xs font-medium text-tx-secondary">{t("finance.accounts.icon")}</legend>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(FINANCE_ICONS).map(([name, Icon]) => (
                <button key={name} type="button"
                  aria-label={t(`finance.accounts.icons.${name}`)} title={t(`finance.accounts.icons.${name}`)}
                  aria-pressed={selectedIcon === name}
                  className={cn("flex h-9 w-9 items-center justify-center rounded-lg border border-app-border text-tx-secondary hover:bg-app-hover focus-visible:outline-accent-primary",
                    selectedIcon === name && "border-accent-primary bg-accent-primary/12 text-accent-primary")}
                  onClick={() => setIcon(name)}>
                  <Icon size={16} aria-hidden="true" />
                </button>
              ))}
              <button
                ref={emojiButton}
                type="button"
                aria-label={t("emojiPicker.title")}
                title={t("emojiPicker.title")}
                aria-haspopup="dialog"
                aria-expanded={!!emojiPosition}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setEmojiPosition({ top: rect.bottom + 8, left: rect.left });
                }}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-app-border text-tx-secondary hover:bg-app-hover focus-visible:outline-accent-primary"
              >
                <Smile size={16} aria-hidden="true" />
              </button>
            </div>
          </fieldset>
          <fieldset className="min-w-0 space-y-1.5">
            <legend className="text-xs font-medium text-tx-secondary">{t("finance.accounts.color")}</legend>
            <div className="flex flex-wrap items-center gap-1.5">
              {PRESET_TAG_COLORS.slice(0, 8).map((swatch) => (
                <button key={swatch} type="button"
                  aria-label={swatch} title={swatch} aria-pressed={selectedColor === swatch}
                  onClick={() => setColor(swatch)}
                  className={cn("h-8 w-8 rounded-lg border border-app-border p-1 focus-visible:outline-accent-primary",
                    selectedColor === swatch && "border-accent-primary ring-1 ring-accent-primary")}>
                  <span aria-hidden="true" className="block h-full rounded-md" style={{ backgroundColor: swatch }} />
                </button>
              ))}
              <input
                type="color"
                aria-label={t("finance.accounts.color")}
                title={t("finance.accounts.color")}
                value={selectedColor ?? "#6366f1"}
                onChange={(event) => setColor(event.target.value)}
                className="h-8 w-8 cursor-pointer rounded-lg border border-app-border bg-app-surface p-0.5 focus-visible:outline-accent-primary"
              />
            </div>
          </fieldset>
        </div>
        {emojiPosition && <EmojiPicker currentIcon={icon} onSelect={setIcon} onClose={closeEmojiPicker} position={emojiPosition} />}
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
  // 按一级分类分组，组内按层级缩进。
  const groups: Array<Array<{ category: FinanceCategory; depth: number }>> = [];
  for (const entry of flattenCategoryTree(categories, kind)) {
    if (entry.depth === 1 || groups.length === 0) groups.push([]);
    groups[groups.length - 1].push(entry);
  }

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      notifyChanged();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  const askName = (defaultValue = "", title = t("finance.categories.name")) => prompt({
    title,
    defaultValue,
    validate: (value) => (value.trim() ? null : t("finance.errors.nameRequired")),
  });

  const create = async (parent?: FinanceCategory) => {
    const name = await askName("", parent
      ? t("finance.categories.newChildTitle", { name: categoryLabel(t, parent.kind, parent.systemKey, parent.name) })
      : undefined);
    if (name) await run(() => financeApi.createCategory({ kind, name: name.trim(), ...(parent ? { parentId: parent.id } : {}) }));
  };
  const rename = async (category: FinanceCategory) => {
    const name = await askName(categoryLabel(t, category.kind, category.systemKey, category.name));
    if (name && name.trim() !== categoryLabel(t, category.kind, category.systemKey, category.name)) {
      await run(() => financeApi.updateCategory(category.id, { name: name.trim() }));
    }
  };
  const remove = async (category: FinanceCategory) => {
    const label = categoryLabel(t, category.kind, category.systemKey, category.name);
    if (childCategories(categories, category.id).length > 0) {
      toast.error(t("finance.errors.code.CATEGORY_HAS_CHILDREN"));
      return;
    }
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
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {groups.map((group) => (
          <li key={group[0].category.id} className="rounded-2xl border border-app-border/75 bg-app-hover/35 p-1.5">
            <ul className="space-y-0.5">
              {group.map(({ category, depth }) => (
                <li
                  key={category.id}
                  style={{ marginInlineStart: `${(depth - 1) * 1.1}rem` }}
                  className={cn(
                    "group flex min-h-8 items-center gap-1.5 rounded-xl py-0.5 pl-2 pr-1 text-xs text-tx-primary transition-colors hover:bg-app-surface",
                    depth === 1 && "font-semibold",
                  )}
                >
                  {depth > 1 && <CornerDownRight aria-hidden size={12} className="shrink-0 text-tx-tertiary" />}
                  <CategoryIcon category={category} />
                  <span className="min-w-0 flex-1 truncate">{categoryLabel(t, category.kind, category.systemKey, category.name)}</span>
                  {depth < MAX_CATEGORY_DEPTH && (
                    <button
                      type="button"
                      onClick={() => void create(category)}
                      aria-label={t("finance.categories.addChildFor", { name: categoryLabel(t, category.kind, category.systemKey, category.name) })}
                      className="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-1 text-[11px] font-normal text-tx-tertiary transition-colors hover:bg-accent-primary/10 hover:text-accent-primary"
                    >
                      <Plus size={11} />
                      {t("finance.categories.addChild")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void rename(category)}
                    aria-label={t("finance.common.edit")}
                    className="shrink-0 rounded-full p-1 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
                  >
                    <Pencil size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(category)}
                    aria-label={t("finance.common.delete")}
                    className="shrink-0 rounded-full p-1 text-tx-tertiary transition-colors hover:bg-accent-danger/10 hover:text-accent-danger"
                  >
                    <Trash2 size={11} />
                  </button>
                </li>
              ))}
            </ul>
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
              const color = financeColor(account.color);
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
                    className={cn("pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full bg-gradient-to-br blur-2xl", !color && style.accent)}
                    style={color ? { backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)` } : undefined}
                  />
                  <div className="relative flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <AccountIcon account={account} className="h-9 w-9 rounded-xl transition-transform duration-200 group-hover:-rotate-6" />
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
