import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  ArrowLeftRight,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  Hash,
  Package,
  PenLine,
  Plus,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { MOTION_DURATION, MOTION_EASE, MOTION_SPRING, swapMotion } from "@/lib/motion";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import AccountSelect from "./AccountSelect";
import { financeApi } from "./financeApi";
import { CategoryIcon, systemCategoryStyle } from "./financeAppearance";
import { centsToYuanInput, groupCategories, parseYuanToCents, shiftDateKey } from "./financeFormat";
import type { FinanceCategory, FinanceTransaction, FinanceTransactionInput, FinanceTransactionType } from "./financeTypes";
import { CategoryOptions, Field, Modal, categoryLabel, financeErrorMessage, inputClass, useFinance } from "./financeUi";

type EditableType = Exclude<FinanceTransactionType, "adjustment">;
const TYPES: EditableType[] = ["expense", "income", "transfer"];

const TYPE_THEME: Record<
  FinanceTransactionType,
  {
    topGlow: string;
    heroCard: string;
    sign: string;
    signClass: string;
    pillActive: string;
    badgeBg: string;
    submitBtn: string;
    icon: typeof Coins;
  }
> = {
  expense: {
    topGlow: "from-rose-500/12 via-orange-400/5 to-transparent dark:from-rose-500/18 dark:via-orange-500/6",
    heroCard: "border-rose-500/20 bg-gradient-to-br from-rose-500/[0.06] via-orange-400/[0.03] to-app-surface/80 focus-within:border-rose-500/45 focus-within:ring-2 focus-within:ring-rose-500/15",
    sign: "-",
    signClass: "text-rose-500 dark:text-rose-400",
    pillActive: "bg-app-surface text-rose-600 shadow-sm ring-1 ring-rose-500/20 dark:text-rose-300",
    badgeBg: "bg-rose-500/12 text-rose-600 ring-1 ring-rose-500/20 dark:text-rose-300",
    submitBtn: "bg-gradient-to-r from-rose-500 to-orange-500 text-white shadow-[0_6px_18px_-6px_rgba(244,63,94,0.55)] hover:opacity-95",
    icon: Coins,
  },
  income: {
    topGlow: "from-emerald-500/14 via-teal-400/5 to-transparent dark:from-emerald-500/18 dark:via-teal-500/6",
    heroCard: "border-emerald-500/20 bg-gradient-to-br from-emerald-500/[0.07] via-teal-400/[0.03] to-app-surface/80 focus-within:border-emerald-500/45 focus-within:ring-2 focus-within:ring-emerald-500/15",
    sign: "+",
    signClass: "text-emerald-600 dark:text-emerald-400",
    pillActive: "bg-app-surface text-emerald-600 shadow-sm ring-1 ring-emerald-500/20 dark:text-emerald-300",
    badgeBg: "bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 dark:text-emerald-300",
    submitBtn: "bg-gradient-to-r from-emerald-500 to-teal-500 text-white shadow-[0_6px_18px_-6px_rgba(16,185,129,0.55)] hover:opacity-95",
    icon: Sparkles,
  },
  transfer: {
    topGlow: "from-sky-500/14 via-indigo-400/5 to-transparent dark:from-sky-500/18 dark:via-indigo-500/6",
    heroCard: "border-sky-500/20 bg-gradient-to-br from-sky-500/[0.07] via-indigo-400/[0.03] to-app-surface/80 focus-within:border-sky-500/45 focus-within:ring-2 focus-within:ring-sky-500/15",
    sign: "",
    signClass: "text-sky-600 dark:text-sky-400",
    pillActive: "bg-app-surface text-sky-600 shadow-sm ring-1 ring-sky-500/20 dark:text-sky-300",
    badgeBg: "bg-sky-500/12 text-sky-600 ring-1 ring-sky-500/20 dark:text-sky-300",
    submitBtn: "bg-gradient-to-r from-accent-primary to-indigo-500 text-white shadow-[0_6px_18px_-6px_rgba(59,130,246,0.55)] hover:opacity-95",
    icon: ArrowLeftRight,
  },
  adjustment: {
    topGlow: "from-indigo-500/12 via-sky-400/5 to-transparent dark:from-indigo-500/18 dark:via-sky-500/6",
    heroCard: "border-app-border/80 bg-app-surface/80",
    sign: "",
    signClass: "text-accent-primary",
    pillActive: "bg-app-surface text-tx-primary shadow-sm ring-1 ring-app-border/60",
    badgeBg: "bg-accent-primary/12 text-accent-primary ring-1 ring-accent-primary/20",
    submitBtn: "bg-gradient-to-r from-accent-primary to-indigo-500 text-white shadow-[0_6px_18px_-6px_rgba(59,130,246,0.55)] hover:opacity-95",
    icon: SlidersHorizontal,
  },
};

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
  const reducedMotion = useReducedMotion();
  const { accounts, categories, today, notifyChanged } = useFinance();
  const activeAccounts = useMemo(
    () => accounts.filter((account) => !account.archived || account.id === editing?.accountId || account.id === editing?.targetAccountId),
    [accounts, editing],
  );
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
  const [moreOpen, setMoreOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const [swapCount, setSwapCount] = useState(0);
  const [shakeCount, setShakeCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef("");
  const amountRef = useRef<HTMLInputElement>(null);

  const yesterday = useMemo(() => shiftDateKey(today, -1), [today]);
  const dayBeforeYesterday = useMemo(() => shiftDateKey(today, -2), [today]);

  const reset = (keepContext: boolean) => {
    requestId.current = newId();
    setAmount("");
    setNote("");
    setTags("");
    setCreateAsset(false);
    setAssetName("");
    setAssetCategoryId("");
    setMoreOpen(false);
    setDateOpen(false);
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
      setAssetName("");
      setAssetCategoryId("");
      setMoreOpen(editing.tags.length > 0);
      setDateOpen(false);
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

  const groups = groupCategories(categories.filter((category) => category.kind === type));
  const activeGroup = groups.find(({ parent, children }) =>
    parent.id === categoryId || children.some((child) => child.id === categoryId),
  );
  const assetCategories = categories.filter((category) => category.kind === "asset");
  const theme = TYPE_THEME[type] ?? TYPE_THEME.expense;
  const MoodIcon = theme.icon;

  const parsedTags = useMemo(() => tags.split(/\s+/).filter(Boolean), [tags]);

  const dateChipLabel = useMemo(() => {
    if (occurredOn === today) return t("finance.dialog.today");
    if (occurredOn === yesterday) return t("finance.dialog.yesterday");
    if (occurredOn === dayBeforeYesterday) return t("finance.dialog.dayBeforeYesterday");
    if (occurredOn.slice(0, 4) === today.slice(0, 4)) return occurredOn.slice(5).replace("-", "/");
    return occurredOn;
  }, [dayBeforeYesterday, occurredOn, t, today, yesterday]);

  const notePlaceholder =
    type === "income"
      ? t("finance.dialog.notePlaceholderIncome")
      : type === "transfer"
        ? t("finance.dialog.notePlaceholderTransfer")
        : t("finance.dialog.notePlaceholderExpense");

  const handleTypeChange = (next: FinanceTransactionType) => {
    if (next === type) return;
    setType(next);
    setCategoryId(null);
    setError(null);
    if (next !== "expense") setCreateAsset(false);
  };

  const handleSwapAccounts = () => {
    if (!targetAccountId || isAdjustment) return;
    setSwapCount((count) => count + 1);
    const prevFrom = accountId;
    setAccountId(targetAccountId);
    setTargetAccountId(prevFrom);
  };

  const triggerError = (message: string) => {
    setError(message);
    setShakeCount((count) => count + 1);
  };

  const categoryButton = (category: FinanceCategory, expandable = false) => {
    const selected = categoryId === category.id;
    const expanded = activeGroup?.parent.id === category.id;
    const Arrow = expanded ? ChevronDown : ChevronRight;
    const label = categoryLabel(t, category.kind, category.systemKey, category.name);
    const preset = systemCategoryStyle(category.systemKey);
    const PresetIcon = preset?.icon;
    return (
      <motion.button
        key={category.id}
        type="button"
        whileHover={reducedMotion ? undefined : { y: -1 }}
        whileTap={reducedMotion ? undefined : { scale: 0.94 }}
        aria-pressed={selected}
        aria-expanded={expandable ? expanded : undefined}
        onClick={() => setCategoryId(selected ? category.parentId ?? null : category.id)}
        className={cn(
          "inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary sm:min-h-8",
          selected
            ? (preset ? cn(preset.active, "shadow-sm") : "border-accent-primary bg-accent-primary/12 text-accent-primary shadow-sm")
            : expanded
              ? "border-accent-primary/50 bg-accent-primary/6 text-accent-primary"
              : "border-app-border/80 bg-app-surface/75 text-tx-secondary hover:border-app-border hover:bg-app-hover/80 hover:text-tx-primary",
        )}
      >
        {category.icon ? (
          <CategoryIcon category={category} size={12} className="h-5 w-5 rounded-full" />
        ) : PresetIcon ? (
          <span
            aria-hidden="true"
            className={cn("inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full", preset.badge)}
          >
            <PresetIcon size={12} />
          </span>
        ) : null}
        <span className="truncate" title={label}>{label}</span>
        {expandable && <Arrow aria-hidden size={12} className="shrink-0 opacity-70" />}
      </motion.button>
    );
  };

  const submit = async (andNew: boolean) => {
    if (saving) return;
    const amountCents = parseYuanToCents(amount);
    if (!isAdjustment && (amountCents === null || amountCents <= 0)) {
      triggerError(t("finance.errors.invalidAmount"));
      amountRef.current?.focus();
      return;
    }
    if (!accountId) {
      triggerError(t("finance.errors.noAccount"));
      return;
    }
    if (type === "transfer" && (!targetAccountId || targetAccountId === accountId)) {
      triggerError(t("finance.errors.sameAccount"));
      return;
    }
    if (createAsset && !assetName.trim()) {
      setMoreOpen(true);
      triggerError(t("finance.errors.nameRequired"));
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
      tags: parsedTags,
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
      triggerError(financeErrorMessage(t, err));
    } finally {
      setSaving(false);
    }
  };

  const typeSwitcher = (
    <div
      role="radiogroup"
      aria-label={t("finance.dialog.newTitle")}
      className="inline-flex items-center gap-0.5 rounded-full border border-app-border/70 bg-app-hover/75 p-0.5"
    >
      {TYPES.map((value) => {
        const active = type === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => handleTypeChange(value)}
            className={cn(
              "relative whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary sm:px-3.5",
              active ? "text-tx-primary" : "text-tx-secondary hover:text-tx-primary",
            )}
          >
            {active && (
              <motion.span
                layoutId={reducedMotion ? undefined : "finance-tx-type-pill"}
                transition={MOTION_SPRING.snappy}
                className={cn("absolute inset-0 rounded-full", TYPE_THEME[value].pillActive)}
              />
            )}
            <span className="relative z-10">{t(`finance.type.${value}`)}</span>
          </button>
        );
      })}
    </div>
  );

  const dateChip = (
    <button
      type="button"
      aria-expanded={dateOpen}
      aria-label={t("finance.dialog.date")}
      onClick={() => setDateOpen((prev) => !prev)}
      className={cn(
        "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
        dateOpen || occurredOn !== today
          ? "border-accent-primary/45 bg-accent-primary/10 text-accent-primary"
          : "border-app-border/80 bg-app-surface/90 text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
      )}
    >
      <Calendar size={13} aria-hidden className="shrink-0" />
      <span className="tabular-nums">{dateChipLabel}</span>
      <ChevronDown size={12} aria-hidden className={cn("shrink-0 transition-transform duration-200", dateOpen && "rotate-180")} />
    </button>
  );

  const quickDateStrip = dateOpen && (
    <motion.div
      initial={reducedMotion ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
      className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-app-border/70 bg-app-hover/45 p-2"
    >
      {[
        { label: t("finance.dialog.today"), value: today },
        { label: t("finance.dialog.yesterday"), value: yesterday },
        { label: t("finance.dialog.dayBeforeYesterday"), value: dayBeforeYesterday },
      ].map((item) => {
        const selected = occurredOn === item.value;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={selected}
            onClick={() => {
              setOccurredOn(item.value);
              setDateOpen(false);
            }}
            className={cn(
              "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
              selected
                ? "bg-accent-primary text-white shadow-sm"
                : "bg-app-surface text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
            )}
          >
            {item.label}
          </button>
        );
      })}
      <input
        type="date"
        aria-label={t("finance.dialog.date")}
        value={occurredOn}
        onChange={(event) => setOccurredOn(event.target.value || today)}
        className="ml-auto h-7 rounded-lg border border-app-border/80 bg-app-surface px-2 text-xs text-tx-primary focus:border-accent-primary focus:outline-none"
      />
    </motion.div>
  );

  const hasMoreContent = parsedTags.length > 0 || createAsset;

  const saveActionButton = (
    <motion.div whileTap={reducedMotion ? undefined : { scale: 0.96 }}>
      <Button
        size="sm"
        disabled={saving}
        data-finance-tx-save=""
        onClick={() => void submit(false)}
        className={cn("h-8 gap-1 rounded-full border-0 px-3 text-xs font-medium transition-all sm:px-3.5", theme.submitBtn)}
      >
        <Check size={14} strokeWidth={2.5} aria-hidden />
        {t("finance.common.save")}
      </Button>
    </motion.div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? t("finance.dialog.editTitle") : t("finance.dialog.newTitle")}
      topGlowClassName={theme.topGlow}
      closePosition="left"
      headerContent={
        !editing && !isAdjustment ? (
          <div className="flex min-w-0 items-center justify-center gap-2">
            <motion.span
              key={type}
              initial={reducedMotion ? false : { scale: 0.8, rotate: -14 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={MOTION_SPRING.snappy}
              aria-hidden
              className={cn("hidden h-7 w-7 shrink-0 items-center justify-center rounded-xl sm:inline-flex", theme.badgeBg)}
            >
              <MoodIcon size={15} />
            </motion.span>
            {typeSwitcher}
          </div>
        ) : (
          <div className="flex min-w-0 items-center justify-center gap-2">
            <span aria-hidden className={cn("inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl", theme.badgeBg)}>
              <MoodIcon size={14} />
            </span>
            <h2 className="truncate text-sm font-semibold text-tx-primary">{t("finance.dialog.editTitle")}</h2>
          </div>
        )
      }
      headerAction={saveActionButton}
      hideFooterOnKeyboard
      footer={!editing ? (
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} className="rounded-full text-tx-secondary">
            {t("finance.common.cancel")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => void submit(true)}
            className="gap-1 rounded-full border-app-border/80"
          >
            <Plus size={13} aria-hidden />
            {t("finance.dialog.submitAndNew")}
          </Button>
        </div>
      ) : undefined}
    >
      <form
        className="space-y-3.5"
        onSubmit={(event) => { event.preventDefault(); void submit(false); }}
      >
        {editing && !isAdjustment && (
          <div className="flex justify-center">{typeSwitcher}</div>
        )}

        {/* 主角金额卡片：大数字、随类型呼吸变色、校验失败微抖动 */}
        <motion.div
          key={`shake-${shakeCount}`}
          animate={!reducedMotion && shakeCount > 0 ? { x: [0, -6, 6, -4, 4, 0] } : undefined}
          transition={{ duration: 0.32 }}
          className={cn(
            "relative flex items-center gap-2 rounded-[20px] border px-4 py-3 transition-all duration-200",
            theme.heroCard,
            error && "border-accent-danger/60 ring-2 ring-accent-danger/15",
          )}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={type}
              {...(reducedMotion ? {} : swapMotion)}
              aria-hidden
              className={cn("flex shrink-0 items-baseline gap-0.5 select-none font-bold", theme.signClass)}
            >
              {theme.sign && <span className="text-xl leading-none">{theme.sign}</span>}
              <span className="text-xl leading-none">¥</span>
            </motion.span>
          </AnimatePresence>
          <input
            ref={amountRef}
            autoFocus
            inputMode="decimal"
            aria-label={t("finance.dialog.amount")}
            value={amount}
            disabled={isAdjustment}
            onChange={(event) => {
              setAmount(event.target.value);
              if (error) setError(null);
            }}
            placeholder="0.00"
            className="min-w-0 flex-1 bg-transparent text-3xl font-bold tracking-tight tabular-nums text-tx-primary placeholder:text-tx-tertiary/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:text-[34px]"
            aria-invalid={!!error}
          />
          {amount && !isAdjustment && (
            <button
              type="button"
              onClick={() => {
                setAmount("");
                amountRef.current?.focus();
              }}
              aria-label={t("finance.dialog.clearAmount")}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-app-hover/80 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
            >
              <X size={13} />
            </button>
          )}
        </motion.div>

        {/* 分类快选胶囊（带默认图标与俏皮点击弹性） */}
        {(type === "expense" || type === "income") && (
          <div role="group" aria-label={t("finance.dialog.category")} className="space-y-2">
            <div className="flex flex-wrap gap-1.5">
              {groups.map(({ parent, children }) => categoryButton(parent, children.length > 0))}
            </div>
            {activeGroup && activeGroup.children.length > 0 && (
              <motion.div
                key={activeGroup.parent.id}
                initial={reducedMotion ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
                role="group"
                aria-label={t("finance.categories.addChild")}
                className="flex flex-wrap gap-1.5 rounded-2xl border border-accent-primary/20 bg-accent-primary/[0.04] p-2"
              >
                {activeGroup.children.map((child) => categoryButton(child))}
              </motion.div>
            )}
          </div>
        )}

        {/* 账户 + 日期：单行紧凑排布，省心不啰嗦 */}
        {type === "transfer" ? (
          <div className="space-y-2">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2">
              <AccountSelect
                accounts={activeAccounts}
                value={accountId}
                onChange={setAccountId}
                label={t("finance.dialog.fromAccount")}
                emptyLabel={t("finance.common.none")}
                showLabel={false}
                disabled={isAdjustment}
              />
              <motion.button
                type="button"
                animate={reducedMotion ? undefined : { rotate: swapCount * 180 }}
                transition={MOTION_SPRING.snappy}
                disabled={!targetAccountId || isAdjustment}
                onClick={handleSwapAccounts}
                aria-label={t("finance.dialog.swapAccounts")}
                title={t("finance.dialog.swapAccounts")}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-sky-500/25 bg-sky-500/10 text-sky-600 transition-colors hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40 dark:text-sky-300"
              >
                <ArrowLeftRight size={14} />
              </motion.button>
              <AccountSelect
                accounts={activeAccounts.filter((account) => account.id !== accountId)}
                value={targetAccountId}
                onChange={setTargetAccountId}
                label={t("finance.dialog.targetAccount")}
                emptyLabel={t("finance.dialog.targetAccountPlaceholder")}
                showLabel={false}
                allowEmpty
              />
            </div>
            <div className="flex items-center justify-end">{dateChip}</div>
            {quickDateStrip}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <AccountSelect
                  accounts={activeAccounts}
                  value={accountId}
                  onChange={setAccountId}
                  label={t("finance.dialog.account")}
                  emptyLabel={t("finance.common.none")}
                  showLabel={false}
                  disabled={isAdjustment}
                />
              </div>
              {dateChip}
            </div>
            {quickDateStrip}
          </div>
        )}

        {/* 轻盈一句话备注 */}
        <div className="relative flex items-center">
          <PenLine size={14} aria-hidden className="pointer-events-none absolute left-3 text-tx-tertiary" />
          <input
            aria-label={t("finance.dialog.note")}
            enterKeyHint="done"
            value={note}
            maxLength={2000}
            onChange={(event) => setNote(event.target.value)}
            placeholder={notePlaceholder}
            className="h-9 w-full rounded-xl border border-transparent bg-app-hover/55 pl-9 pr-3 text-sm text-tx-primary placeholder:text-tx-tertiary transition-all hover:bg-app-hover/80 focus:border-accent-primary/45 focus:bg-app-surface focus:outline-none focus:ring-2 focus:ring-accent-primary/15"
          />
        </div>

        {/* 不重要的默认收缩：标签 & 同步物品 */}
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((prev) => !prev)}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-xl border border-dashed px-3 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
              moreOpen || hasMoreContent
                ? "border-accent-primary/35 bg-accent-primary/[0.04] text-tx-primary"
                : "border-app-border/80 text-tx-tertiary hover:border-app-border hover:bg-app-hover/50 hover:text-tx-secondary",
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <SlidersHorizontal size={13} aria-hidden className="shrink-0" />
              <span>{t("finance.dialog.moreOptions")}</span>
              {!moreOpen && (
                hasMoreContent ? (
                  <span className="flex flex-wrap items-center gap-1">
                    {parsedTags.length > 0 && (
                      <span className="rounded-full bg-accent-primary/12 px-2 py-0.5 text-[11px] text-accent-primary">
                        #{parsedTags.length}
                      </span>
                    )}
                    {createAsset && (
                      <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] text-emerald-600 dark:text-emerald-300">
                        {t("finance.dialog.assetBadge")}
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="truncate font-normal text-tx-tertiary/80">
                    {!editing && type === "expense" ? t("finance.dialog.moreHintExpense") : t("finance.dialog.moreHintBasic")}
                  </span>
                )
              )}
            </span>
            <ChevronDown
              size={14}
              aria-hidden
              className={cn("shrink-0 transition-transform duration-200", moreOpen && "rotate-180")}
            />
          </button>

          {moreOpen && (
            <motion.div
              initial={reducedMotion ? false : { opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
              className="space-y-2.5 rounded-2xl border border-app-border/75 bg-app-surface/65 p-3"
            >
              <div className="relative flex items-center">
                <Hash size={14} aria-hidden className="pointer-events-none absolute left-3 text-tx-tertiary" />
                <input
                  aria-label={t("finance.dialog.tags")}
                  value={tags}
                  onChange={(event) => setTags(event.target.value)}
                  placeholder={t("finance.dialog.tagsPlaceholder")}
                  className={cn(inputClass, "pl-8")}
                />
              </div>

              {!editing && type === "expense" && (
                <div className="space-y-2.5 rounded-xl border border-app-border/75 bg-app-hover/35 p-2.5">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-tx-primary">
                    <input
                      type="checkbox"
                      checked={createAsset}
                      onChange={(event) => {
                        setCreateAsset(event.target.checked);
                        if (event.target.checked && !assetName) setAssetName(note);
                      }}
                      className="rounded border-app-border accent-accent-primary"
                    />
                    <Package size={14} aria-hidden className="text-tx-secondary" />
                    <span>{t("finance.dialog.createAsset")}</span>
                  </label>
                  {createAsset && (
                    <motion.div
                      initial={reducedMotion ? false : { opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
                      className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
                    >
                      <Field label={t("finance.dialog.assetName")}>
                        <input
                          value={assetName}
                          maxLength={100}
                          onChange={(event) => setAssetName(event.target.value)}
                          className={inputClass}
                        />
                      </Field>
                      <Field label={t("finance.dialog.assetCategory")}>
                        <select
                          value={assetCategoryId}
                          onChange={(event) => setAssetCategoryId(event.target.value)}
                          className={inputClass}
                        >
                          <option value="">{t("finance.common.none")}</option>
                          <CategoryOptions categories={assetCategories} />
                        </select>
                      </Field>
                    </motion.div>
                  )}
                </div>
              )}
            </motion.div>
          )}
        </div>

        {error && (
          <motion.p
            initial={reducedMotion ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            role="alert"
            className="rounded-xl bg-accent-danger/10 px-3 py-1.5 text-xs font-medium text-accent-danger"
          >
            {error}
          </motion.p>
        )}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}
