import { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  Calendar,
  Check,
  ChevronDown,
  Crown,
  Flag,
  PenLine,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { MOTION_DURATION, MOTION_EASE, MOTION_SPRING } from "@/lib/motion";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import AccountSelect from "./AccountSelect";
import { financeApi } from "./financeApi";
import {
  addMonthsDateKey,
  centsToYuanInput,
  computeSubscriptionEndByCount,
  formatMoney,
  parseYuanToCents,
  shiftDateKey,
} from "./financeFormat";
import type {
  FinanceSubscription,
  FinanceSubscriptionCycle,
  FinanceSubscriptionKind,
  FinanceSubscriptionStatus,
} from "./financeTypes";
import { CategoryOptions, Field, Modal, financeErrorMessage, inputClass, useFinance } from "./financeUi";

interface SubscriptionDialogProps {
  open: boolean;
  editing?: FinanceSubscription | null;
  onClose: () => void;
}

type EndRuleMode = "none" | "count" | "duration" | "date";
type DurationUnit = "month" | "year";

const KINDS: FinanceSubscriptionKind[] = ["membership", "utility"];
const CYCLES: FinanceSubscriptionCycle[] = ["monthly", "yearly", "quarterly", "weekly", "custom"];
const STATUSES: FinanceSubscriptionStatus[] = ["active", "paused", "cancelled", "ended"];
const END_MODES: EndRuleMode[] = ["none", "count", "duration", "date"];
const COUNT_PRESETS = ["3", "6", "12"] as const;
const DURATION_PRESETS: ReadonlyArray<{ value: string; unit: DurationUnit; key: string }> = [
  { value: "1", unit: "month", key: "m1" },
  { value: "3", unit: "month", key: "m3" },
  { value: "6", unit: "month", key: "m6" },
  { value: "1", unit: "year", key: "y1" },
  { value: "2", unit: "year", key: "y2" },
];

const KIND_THEME: Record<
  FinanceSubscriptionKind,
  {
    topGlow: string;
    heroCard: string;
    pillActive: string;
    badgeBg: string;
    accentText: string;
    chipActive: string;
    submitBtn: string;
    icon: typeof Crown;
  }
> = {
  membership: {
    topGlow: "from-violet-500/14 via-indigo-400/6 to-transparent dark:from-violet-500/20 dark:via-indigo-500/8",
    heroCard: "border-violet-500/20 bg-gradient-to-br from-violet-500/[0.06] via-indigo-400/[0.03] to-app-surface/85 focus-within:border-violet-500/45 focus-within:ring-2 focus-within:ring-violet-500/15",
    pillActive: "bg-app-surface text-violet-600 shadow-sm ring-1 ring-violet-500/20 dark:text-violet-300",
    badgeBg: "bg-violet-500/12 text-violet-600 ring-1 ring-violet-500/20 dark:text-violet-300",
    accentText: "text-violet-500 dark:text-violet-400",
    chipActive: "border-violet-500/45 bg-violet-500/14 text-violet-700 shadow-sm dark:text-violet-200",
    submitBtn: "bg-gradient-to-r from-violet-500 to-indigo-500 text-white shadow-[0_6px_18px_-6px_rgba(139,92,246,0.55)] hover:opacity-95",
    icon: Crown,
  },
  utility: {
    topGlow: "from-cyan-500/14 via-sky-400/6 to-transparent dark:from-cyan-500/18 dark:via-sky-500/8",
    heroCard: "border-cyan-500/20 bg-gradient-to-br from-cyan-500/[0.07] via-sky-400/[0.03] to-app-surface/85 focus-within:border-cyan-500/45 focus-within:ring-2 focus-within:ring-cyan-500/15",
    pillActive: "bg-app-surface text-cyan-600 shadow-sm ring-1 ring-cyan-500/20 dark:text-cyan-300",
    badgeBg: "bg-cyan-500/12 text-cyan-600 ring-1 ring-cyan-500/20 dark:text-cyan-300",
    accentText: "text-cyan-600 dark:text-cyan-400",
    chipActive: "border-cyan-500/45 bg-cyan-500/14 text-cyan-700 shadow-sm dark:text-cyan-200",
    submitBtn: "bg-gradient-to-r from-cyan-500 to-sky-500 text-white shadow-[0_6px_18px_-6px_rgba(6,182,212,0.55)] hover:opacity-95",
    icon: Zap,
  },
};

function hasAdvancedSubscriptionFields(item?: FinanceSubscription | null): boolean {
  if (!item) return false;
  return Boolean(
    item.status !== "active"
    || item.accountId
    || item.categoryId
    || item.matchKeywords.trim()
    || item.note.trim(),
  );
}

export default function SubscriptionDialog({ open, editing, onClose }: SubscriptionDialogProps) {
  const { t, i18n } = useTranslation();
  const reducedMotion = useReducedMotion();
  const { accounts, categories, today, notifyChanged } = useFinance();
  const activeAccounts = useMemo(
    () => accounts.filter((a) => !a.archived || a.id === editing?.accountId),
    [accounts, editing?.accountId],
  );
  const expenseCategories = useMemo(() => categories.filter((c) => c.kind === "expense"), [categories]);

  const [name, setName] = useState("");
  const [kind, setKind] = useState<FinanceSubscriptionKind>("membership");
  const [amount, setAmount] = useState("");
  const [cycle, setCycle] = useState<FinanceSubscriptionCycle>("monthly");
  const [cycleDays, setCycleDays] = useState("30");
  const [startedOn, setStartedOn] = useState("");
  const [nextDueOn, setNextDueOn] = useState("");
  const [endMode, setEndMode] = useState<EndRuleMode>("none");
  const [totalCountInput, setTotalCountInput] = useState("6");
  const [durationValue, setDurationValue] = useState("1");
  const [durationUnit, setDurationUnit] = useState<DurationUnit>("year");
  const [manualEndedOn, setManualEndedOn] = useState("");
  const [autoRenew, setAutoRenew] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [matchKeywords, setMatchKeywords] = useState("");
  const [status, setStatus] = useState<FinanceSubscriptionStatus>("active");
  const [note, setNote] = useState("");
  const [endOpen, setEndOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [dueOpen, setDueOpen] = useState(false);
  const [shakeCount, setShakeCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const nextWeek = useMemo(() => shiftDateKey(today, 7), [today]);
  const nextMonth = useMemo(() => addMonthsDateKey(today, 1), [today]);
  const nextYear = useMemo(() => addMonthsDateKey(today, 12), [today]);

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
      if (editing.totalCount) {
        setEndMode("count");
        setTotalCountInput(String(editing.totalCount));
        setManualEndedOn(editing.endedOn ?? "");
      } else if (editing.endedOn) {
        setEndMode("date");
        setManualEndedOn(editing.endedOn);
      } else {
        setEndMode("none");
        setTotalCountInput("6");
        setManualEndedOn("");
      }
      setDurationValue("1");
      setDurationUnit("year");
      setAutoRenew(editing.autoRenew);
      setAccountId(editing.accountId ?? "");
      setCategoryId(editing.categoryId ?? "");
      setMatchKeywords(editing.matchKeywords);
      setStatus(editing.status);
      setNote(editing.note);
      setEndOpen(false);
      setMoreOpen(hasAdvancedSubscriptionFields(editing));
    } else {
      setName("");
      setKind("membership");
      setAmount("");
      setCycle("monthly");
      setCycleDays("30");
      setStartedOn(today);
      setNextDueOn("");
      setEndMode("none");
      setTotalCountInput("6");
      setDurationValue("1");
      setDurationUnit("year");
      setManualEndedOn("");
      setAutoRenew(false);
      setAccountId("");
      setCategoryId("");
      setMatchKeywords("");
      setStatus("active");
      setNote("");
      setEndOpen(false);
      setMoreOpen(false);
    }
    setDueOpen(false);
    setError(null);
    window.setTimeout(() => nameRef.current?.focus(), 0);
  }, [editing, open, today]);

  const theme = KIND_THEME[kind] ?? KIND_THEME.membership;
  const MoodIcon = theme.icon;

  const baseStart = startedOn || today;

  const resolvedEnd = useMemo<{ endedOn: string | null; totalCount: number | null }>(() => {
    if (endMode === "none") return { endedOn: null, totalCount: null };
    if (endMode === "count") {
      const count = Number(totalCountInput);
      if (!Number.isInteger(count) || count < 1 || count > 999) {
        return { endedOn: null, totalCount: null };
      }
      const parsedDays = Number(cycleDays);
      return {
        endedOn: computeSubscriptionEndByCount(baseStart, cycle, count, parsedDays),
        totalCount: count,
      };
    }
    if (endMode === "duration") {
      const n = Number(durationValue);
      if (!Number.isInteger(n) || n < 1 || n > 600) {
        return { endedOn: null, totalCount: null };
      }
      const months = durationUnit === "year" ? n * 12 : n;
      return {
        endedOn: addMonthsDateKey(baseStart, months),
        totalCount: null,
      };
    }
    return {
      endedOn: manualEndedOn || null,
      totalCount: null,
    };
  }, [baseStart, cycle, cycleDays, durationUnit, durationValue, endMode, manualEndedOn, totalCountInput]);

  const endChipSummary = useMemo(() => {
    if (endMode === "none") return null;
    if (endMode === "count" && resolvedEnd.totalCount) {
      return resolvedEnd.endedOn
        ? t("finance.subscriptions.dialog.endSummaryCountDate", { count: resolvedEnd.totalCount, date: resolvedEnd.endedOn })
        : t("finance.subscriptions.dialog.endSummaryCount", { count: resolvedEnd.totalCount });
    }
    if (endMode === "duration" && resolvedEnd.endedOn) {
      const unitLabel = durationUnit === "year"
        ? t("finance.subscriptions.dialog.unitYear")
        : t("finance.subscriptions.dialog.unitMonth");
      return t("finance.subscriptions.dialog.endSummaryDuration", {
        value: durationValue,
        unit: unitLabel,
        date: resolvedEnd.endedOn,
      });
    }
    if (endMode === "date" && resolvedEnd.endedOn) {
      return t("finance.subscriptions.card.endedOnTag", { date: resolvedEnd.endedOn });
    }
    return null;
  }, [durationUnit, durationValue, endMode, resolvedEnd.endedOn, resolvedEnd.totalCount, t]);

  const costHint = useMemo(() => {
    const cents = parseYuanToCents(amount);
    if (!cents || cents <= 0) return null;
    if (cycle === "monthly") {
      return t("finance.subscriptions.dialog.perYearHint", {
        amount: formatMoney(cents * 12, { locale: i18n.language }),
      });
    }
    let monthlyCents: number | null = null;
    if (cycle === "yearly") monthlyCents = Math.round(cents / 12);
    else if (cycle === "quarterly") monthlyCents = Math.round(cents / 3);
    else if (cycle === "weekly") monthlyCents = Math.round((cents * 52) / 12);
    else if (cycle === "custom") {
      const days = Number(cycleDays);
      if (Number.isInteger(days) && days > 0) monthlyCents = Math.round((cents * 30) / days);
    }
    if (!monthlyCents || monthlyCents <= 0) return null;
    return t("finance.subscriptions.dialog.perMonthHint", {
      amount: formatMoney(monthlyCents, { locale: i18n.language }),
    });
  }, [amount, cycle, cycleDays, i18n.language, t]);

  const dueChipLabel = useMemo(() => {
    if (!nextDueOn) return t("finance.subscriptions.dialog.nextDuePlaceholder");
    if (nextDueOn === today) return t("finance.dialog.today");
    if (nextDueOn.slice(0, 4) === today.slice(0, 4)) return nextDueOn.slice(5).replace("-", "/");
    return nextDueOn;
  }, [nextDueOn, t, today]);

  const collapsedBadges = useMemo(() => {
    const items: string[] = [];
    if (status !== "active") items.push(t(`finance.subscriptions.status.${status}`));
    const acc = activeAccounts.find((a) => a.id === accountId);
    if (acc) items.push(acc.name);
    if (categoryId) items.push(t("finance.subscriptions.fields.category"));
    if (matchKeywords.trim()) items.push(t("finance.subscriptions.fields.matchKeywords"));
    if (note.trim()) items.push(t("finance.subscriptions.fields.note"));
    return items;
  }, [accountId, activeAccounts, categoryId, matchKeywords, note, status, t]);

  const triggerError = (message: string, openPanel?: "end" | "more") => {
    setError(message);
    setShakeCount((count) => count + 1);
    if (openPanel === "end") setEndOpen(true);
    if (openPanel === "more") setMoreOpen(true);
  };

  const submit = async () => {
    if (saving) return;
    if (!name.trim()) {
      triggerError(t("finance.errors.nameRequired"));
      nameRef.current?.focus();
      return;
    }
    const amountCents = amount.trim() === "" ? 0 : parseYuanToCents(amount);
    if (amountCents === null) {
      triggerError(t("finance.errors.invalidAmount"));
      return;
    }
    let parsedCycleDays: number | null = null;
    if (cycle === "custom") {
      const n = Number(cycleDays);
      if (!Number.isInteger(n) || n < 1 || n > 3650) {
        triggerError(t("finance.subscriptions.fields.cycleDays"));
        return;
      }
      parsedCycleDays = n;
    }
    if (endMode === "count" && !resolvedEnd.totalCount) {
      triggerError(t("finance.subscriptions.dialog.invalidCount"), "end");
      return;
    }
    if (endMode === "duration" && !resolvedEnd.endedOn) {
      triggerError(t("finance.subscriptions.dialog.invalidDuration"), "end");
      return;
    }
    if (startedOn && resolvedEnd.endedOn && resolvedEnd.endedOn < startedOn) {
      triggerError(t("finance.subscriptions.dialog.invalidEndDate"), "end");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const payload = {
        name: name.trim(),
        kind,
        amountCents,
        cycle,
        cycleDays: parsedCycleDays,
        startedOn: startedOn || null,
        endedOn: resolvedEnd.endedOn,
        totalCount: resolvedEnd.totalCount,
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
    } catch (err) {
      triggerError(financeErrorMessage(t, err));
    } finally {
      setSaving(false);
    }
  };

  const kindSwitcher = (
    <div
      role="radiogroup"
      aria-label={t("finance.subscriptions.fields.kind")}
      className="inline-flex items-center gap-0.5 rounded-full border border-app-border/70 bg-app-hover/75 p-0.5"
    >
      {KINDS.map((value) => {
        const active = kind === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setKind(value)}
            className={cn(
              "relative rounded-full px-3.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
              active ? "text-tx-primary" : "text-tx-secondary hover:text-tx-primary",
            )}
          >
            {active && (
              <motion.span
                layoutId={reducedMotion ? undefined : "finance-sub-kind-pill"}
                transition={MOTION_SPRING.snappy}
                className={cn("absolute inset-0 rounded-full", KIND_THEME[value].pillActive)}
              />
            )}
            <span className="relative z-10">{t(`finance.subscriptions.kind.${value}`)}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <Modal
      open={open}
      title={editing ? t("finance.subscriptions.editTitle") : t("finance.subscriptions.newTitle")}
      topGlowClassName={theme.topGlow}
      onClose={onClose}
      headerContent={
        !editing ? (
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <motion.span
              key={kind}
              initial={reducedMotion ? false : { scale: 0.8, rotate: -14 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={MOTION_SPRING.snappy}
              aria-hidden
              className={cn("inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl", theme.badgeBg)}
            >
              <MoodIcon size={16} />
            </motion.span>
            {kindSwitcher}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span aria-hidden className={cn("inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl", theme.badgeBg)}>
              <MoodIcon size={14} />
            </span>
            <h2 className="text-sm font-semibold text-tx-primary">{t("finance.subscriptions.editTitle")}</h2>
          </div>
        )
      }
      footer={(
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving} className="rounded-full text-tx-secondary">
            {t("finance.common.cancel")}
          </Button>
          <motion.div whileTap={reducedMotion ? undefined : { scale: 0.96 }}>
            <Button
              size="sm"
              onClick={() => void submit()}
              disabled={saving}
              className={cn("gap-1 rounded-full border-0 px-4 font-medium transition-all", theme.submitBtn)}
            >
              <Check size={14} strokeWidth={2.5} aria-hidden />
              {t("finance.common.save")}
            </Button>
          </motion.div>
        </div>
      )}
    >
      <form className="space-y-3.5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {editing && <div className="flex justify-center">{kindSwitcher}</div>}

        {/* 主角卡片：订阅名称 + 每期金额 + 折合月/年小彩蛋 */}
        <motion.div
          key={`shake-${shakeCount}`}
          animate={!reducedMotion && shakeCount > 0 ? { x: [0, -6, 6, -4, 4, 0] } : undefined}
          transition={{ duration: 0.32 }}
          className={cn(
            "overflow-hidden rounded-[20px] border transition-all duration-200",
            theme.heroCard,
            error && "border-accent-danger/60 ring-2 ring-accent-danger/15",
          )}
        >
          <div className="flex items-center gap-2 px-4 pt-3 pb-2.5">
            <input
              ref={nameRef}
              type="text"
              autoFocus
              aria-label={t("finance.subscriptions.fields.name")}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError(null);
              }}
              placeholder={
                kind === "utility"
                  ? t("finance.subscriptions.dialog.namePlaceholderUtility")
                  : t("finance.subscriptions.dialog.namePlaceholderMembership")
              }
              className="min-w-0 flex-1 bg-transparent text-base font-semibold text-tx-primary placeholder:font-normal placeholder:text-tx-tertiary/70 focus:outline-none"
            />
            {name && (
              <button
                type="button"
                onClick={() => {
                  setName("");
                  nameRef.current?.focus();
                }}
                aria-label={t("finance.assets.clearName")}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-app-hover/80 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 border-t border-app-border/50 bg-app-surface/40 px-4 py-2.5">
            <span aria-hidden className={cn("select-none text-lg font-bold", theme.accentText)}>¥</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label={t("finance.subscriptions.fields.amount")}
              value={amount}
              onChange={(event) => {
                setAmount(event.target.value);
                if (error) setError(null);
              }}
              placeholder="0.00"
              className="min-w-0 flex-1 bg-transparent text-2xl font-bold tracking-tight tabular-nums text-tx-primary placeholder:text-tx-tertiary/55 focus:outline-none"
            />
            {costHint && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-app-surface/90 px-2.5 py-1 text-[11px] font-medium tabular-nums text-tx-secondary ring-1 ring-app-border/60">
                <Sparkles size={11} aria-hidden className={theme.accentText} />
                {costHint}
              </span>
            )}
          </div>
        </motion.div>

        {/* 扣费周期一键胶囊 */}
        <div role="group" aria-label={t("finance.subscriptions.fields.cycle")} className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {CYCLES.map((item) => {
              const selected = cycle === item;
              const label = item === "custom"
                ? t("finance.subscriptions.dialog.cycleCustomShort")
                : t(`finance.subscriptions.cycle.${item}`);
              return (
                <motion.button
                  key={item}
                  type="button"
                  whileHover={reducedMotion ? undefined : { y: -1 }}
                  whileTap={reducedMotion ? undefined : { scale: 0.94 }}
                  aria-pressed={selected}
                  onClick={() => setCycle(item)}
                  className={cn(
                    "inline-flex min-h-9 items-center rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary sm:min-h-8",
                    selected
                      ? theme.chipActive
                      : "border-app-border/80 bg-app-surface/75 text-tx-secondary hover:border-app-border hover:bg-app-hover/80 hover:text-tx-primary",
                  )}
                >
                  {label}
                </motion.button>
              );
            })}
          </div>

          {cycle === "custom" && (
            <motion.div
              initial={reducedMotion ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
              className="flex items-center gap-2 rounded-2xl border border-app-border/75 bg-app-hover/40 px-3 py-2 text-xs text-tx-secondary"
            >
              <span>{t("finance.subscriptions.fields.cycleDays")}</span>
              <input
                type="number"
                min={1}
                max={3650}
                aria-label={t("finance.subscriptions.fields.cycleDays")}
                value={cycleDays}
                onChange={(event) => setCycleDays(event.target.value)}
                className="ml-auto h-7 w-20 rounded-lg border border-app-border/80 bg-app-surface px-2 text-right text-xs font-medium tabular-nums text-tx-primary focus:border-accent-primary focus:outline-none"
              />
            </motion.div>
          )}
        </div>

        {/* 下次付费日 + 自动续费：一行搞定核心提醒 */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-expanded={dueOpen}
              aria-label={t("finance.subscriptions.fields.nextDueOn")}
              onClick={() => setDueOpen((prev) => !prev)}
              className={cn(
                "flex h-9 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                dueOpen || nextDueOn
                  ? theme.chipActive
                  : "border-app-border/80 bg-app-surface/90 text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Calendar size={13} aria-hidden className="shrink-0" />
                <span className="truncate tabular-nums">{dueChipLabel}</span>
              </span>
              <ChevronDown size={12} aria-hidden className={cn("shrink-0 transition-transform duration-200", dueOpen && "rotate-180")} />
            </button>

            <motion.button
              type="button"
              role="switch"
              aria-checked={autoRenew}
              whileTap={reducedMotion ? undefined : { scale: 0.95 }}
              onClick={() => setAutoRenew((prev) => !prev)}
              className={cn(
                "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                autoRenew
                  ? theme.chipActive
                  : "border-app-border/80 bg-app-surface/90 text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
              )}
            >
              <RefreshCw size={13} aria-hidden className={cn("shrink-0 transition-transform duration-300", autoRenew && "rotate-180")} />
              <span>{t("finance.subscriptions.fields.autoRenew")}</span>
            </motion.button>
          </div>

          {dueOpen && (
            <motion.div
              initial={reducedMotion ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
              className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-app-border/70 bg-app-hover/45 p-2"
            >
              {[
                { label: t("finance.subscriptions.dialog.inOneWeek"), value: nextWeek },
                { label: t("finance.subscriptions.dialog.inOneMonth"), value: nextMonth },
                { label: t("finance.subscriptions.dialog.inOneYear"), value: nextYear },
              ].map((preset) => {
                const selected = nextDueOn === preset.value;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setNextDueOn(preset.value);
                      setDueOpen(false);
                    }}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                      selected
                        ? "bg-accent-primary text-white shadow-sm"
                        : "bg-app-surface text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
                    )}
                  >
                    {preset.label}
                  </button>
                );
              })}
              {nextDueOn && (
                <button
                  type="button"
                  onClick={() => {
                    setNextDueOn("");
                    setDueOpen(false);
                  }}
                  className="rounded-full px-2 py-1 text-xs text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
                >
                  {t("finance.subscriptions.dialog.clearDue")}
                </button>
              )}
              <input
                type="date"
                aria-label={t("finance.subscriptions.fields.nextDueOn")}
                value={nextDueOn}
                onChange={(event) => setNextDueOn(event.target.value)}
                className="ml-auto h-7 rounded-lg border border-app-border/80 bg-app-surface px-2 text-xs text-tx-primary focus:border-accent-primary focus:outline-none"
              />
            </motion.div>
          )}
        </div>

        {/* 结束日期：支持长期、按次数、按年/月、指定日期，默认一行收缩 */}
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={endOpen}
            onClick={() => setEndOpen((prev) => !prev)}
            className={cn(
              "flex h-9 w-full items-center justify-between gap-2 rounded-xl border px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
              endOpen || endMode !== "none"
                ? theme.chipActive
                : "border-app-border/80 bg-app-surface/90 text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <Flag size={13} aria-hidden className="shrink-0" />
              <span className="shrink-0">{t("finance.subscriptions.fields.endedOn")}</span>
              {endChipSummary ? (
                <span className="truncate font-normal tabular-nums opacity-90">{endChipSummary}</span>
              ) : (
                <span className="truncate font-normal text-tx-tertiary">
                  {t("finance.subscriptions.dialog.endForeverHint")}
                </span>
              )}
            </span>
            <ChevronDown size={13} aria-hidden className={cn("shrink-0 transition-transform duration-200", endOpen && "rotate-180")} />
          </button>

          {endOpen && (
            <motion.div
              initial={reducedMotion ? false : { opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
              className="space-y-2.5 rounded-2xl border border-app-border/75 bg-app-surface/70 p-3"
            >
              {/* 4 种结束模式切换 */}
              <div
                role="radiogroup"
                aria-label={t("finance.subscriptions.fields.endedOn")}
                className="grid grid-cols-4 gap-1 rounded-full border border-app-border/70 bg-app-hover/70 p-0.5"
              >
                {END_MODES.map((mode) => {
                  const active = endMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        setEndMode(mode);
                        if (mode === "date" && !manualEndedOn) {
                          setManualEndedOn(addMonthsDateKey(baseStart, 12));
                        }
                        if (error) setError(null);
                      }}
                      className={cn(
                        "rounded-full px-2 py-1 text-xs font-medium transition-colors",
                        active ? theme.pillActive : "text-tx-secondary hover:text-tx-primary",
                      )}
                    >
                      {t(`finance.subscriptions.dialog.endMode.${mode}`)}
                    </button>
                  );
                })}
              </div>

              {endMode === "count" && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={1}
                        max={999}
                        inputMode="numeric"
                        aria-label={t("finance.subscriptions.fields.totalCount")}
                        value={totalCountInput}
                        onChange={(event) => {
                          setTotalCountInput(event.target.value.replace(/\D/g, ""));
                          if (error) setError(null);
                        }}
                        className="h-8 w-20 rounded-xl border border-app-border/80 bg-app-surface px-2.5 text-center text-sm font-semibold tabular-nums text-tx-primary focus:border-accent-primary focus:outline-none"
                      />
                      <span className="text-xs text-tx-secondary">{t("finance.subscriptions.dialog.unitTimes")}</span>
                    </div>
                    <div className="ml-auto flex items-center gap-1">
                      {COUNT_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setTotalCountInput(preset)}
                          className={cn(
                            "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                            totalCountInput === preset
                              ? theme.chipActive
                              : "bg-app-hover/80 text-tx-secondary hover:text-tx-primary",
                          )}
                        >
                          {t("finance.subscriptions.dialog.timesPreset", { count: Number(preset) })}
                        </button>
                      ))}
                    </div>
                  </div>
                  {resolvedEnd.endedOn && (
                    <div className="flex items-center gap-1 text-[11px] text-tx-secondary">
                      <Sparkles size={11} aria-hidden className={theme.accentText} />
                      <span className="tabular-nums">
                        {t("finance.subscriptions.dialog.estimatedEndOn", { date: resolvedEnd.endedOn })}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {endMode === "duration" && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={durationUnit === "year" ? 50 : 600}
                      inputMode="numeric"
                      aria-label={t("finance.subscriptions.dialog.durationLabel")}
                      value={durationValue}
                      onChange={(event) => {
                        setDurationValue(event.target.value.replace(/\D/g, ""));
                        if (error) setError(null);
                      }}
                      className="h-8 w-20 rounded-xl border border-app-border/80 bg-app-surface px-2.5 text-center text-sm font-semibold tabular-nums text-tx-primary focus:border-accent-primary focus:outline-none"
                    />
                    <div className="inline-flex rounded-full border border-app-border/70 bg-app-hover/70 p-0.5">
                      {(["month", "year"] as const).map((unit) => (
                        <button
                          key={unit}
                          type="button"
                          aria-pressed={durationUnit === unit}
                          onClick={() => setDurationUnit(unit)}
                          className={cn(
                            "rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors",
                            durationUnit === unit ? theme.pillActive : "text-tx-secondary hover:text-tx-primary",
                          )}
                        >
                          {unit === "year"
                            ? t("finance.subscriptions.dialog.unitYear")
                            : t("finance.subscriptions.dialog.unitMonth")}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {DURATION_PRESETS.map((preset) => {
                      const active = durationUnit === preset.unit && durationValue === preset.value;
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => {
                            setDurationUnit(preset.unit);
                            setDurationValue(preset.value);
                          }}
                          className={cn(
                            "rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                            active
                              ? theme.chipActive
                              : "bg-app-hover/80 text-tx-secondary hover:text-tx-primary",
                          )}
                        >
                          {t(`finance.subscriptions.dialog.durationPresets.${preset.key}`)}
                        </button>
                      );
                    })}
                  </div>
                  {resolvedEnd.endedOn && (
                    <div className="flex items-center gap-1 text-[11px] text-tx-secondary">
                      <Sparkles size={11} aria-hidden className={theme.accentText} />
                      <span className="tabular-nums">
                        {t("finance.subscriptions.dialog.estimatedEndOn", { date: resolvedEnd.endedOn })}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {endMode === "date" && (
                <Field label={t("finance.subscriptions.fields.endedOn")}>
                  <input
                    type="date"
                    aria-label={t("finance.subscriptions.fields.endedOn")}
                    value={manualEndedOn}
                    min={startedOn || undefined}
                    onChange={(event) => {
                      setManualEndedOn(event.target.value);
                      if (error) setError(null);
                    }}
                    className={inputClass}
                  />
                </Field>
              )}

              {/* 开始日期紧邻起算，便于按次数/按年月推算 */}
              <div className="flex items-center justify-between gap-2 border-t border-app-border/60 pt-2 text-xs">
                <span className="text-tx-secondary">{t("finance.subscriptions.fields.startedOn")}</span>
                <input
                  type="date"
                  aria-label={t("finance.subscriptions.fields.startedOn")}
                  value={startedOn}
                  onChange={(event) => setStartedOn(event.target.value)}
                  className="h-7 rounded-lg border border-app-border/80 bg-app-surface px-2 text-xs text-tx-primary focus:border-accent-primary focus:outline-none"
                />
              </div>
            </motion.div>
          )}
        </div>

        {/* 低频进阶全收起来：账户、分类、状态、流水匹配词、备注 */}
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((prev) => !prev)}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-xl border border-dashed px-3 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
              moreOpen || collapsedBadges.length > 0
                ? "border-accent-primary/35 bg-accent-primary/[0.04] text-tx-primary"
                : "border-app-border/80 text-tx-tertiary hover:border-app-border hover:bg-app-hover/50 hover:text-tx-secondary",
            )}
          >
            <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium">
              <SlidersHorizontal size={13} aria-hidden className="shrink-0" />
              <span>{t("finance.dialog.moreOptions")}</span>
              {!moreOpen && (
                collapsedBadges.length > 0 ? (
                  collapsedBadges.slice(0, 3).map((badge) => (
                    <span
                      key={badge}
                      className="max-w-[96px] truncate rounded-full bg-accent-primary/12 px-2 py-0.5 text-[11px] text-accent-primary"
                    >
                      {badge}
                    </span>
                  ))
                ) : (
                  <span className="truncate font-normal text-tx-tertiary/80">
                    {t("finance.subscriptions.dialog.moreHint")}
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
              className="space-y-3 rounded-2xl border border-app-border/75 bg-app-surface/65 p-3"
            >
              {/* 扣费账户 & 记账分类 */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <Field label={t("finance.subscriptions.fields.account")}>
                  <AccountSelect
                    accounts={activeAccounts}
                    value={accountId}
                    onChange={setAccountId}
                    emptyLabel={t("finance.common.optional")}
                    label={t("finance.subscriptions.fields.account")}
                    allowEmpty
                    showLabel={false}
                  />
                </Field>
                <Field label={t("finance.subscriptions.fields.category")}>
                  <select
                    value={categoryId}
                    onChange={(event) => setCategoryId(event.target.value)}
                    className={inputClass}
                  >
                    <option value="">{t("finance.common.optional")}</option>
                    <CategoryOptions categories={expenseCategories} />
                  </select>
                </Field>
              </div>

              {/* 状态胶囊 */}
              <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-app-border/60 pt-2.5">
                <span className="text-xs font-medium text-tx-secondary">{t("finance.subscriptions.fields.status")}</span>
                <div role="radiogroup" aria-label={t("finance.subscriptions.fields.status")} className="flex flex-wrap gap-1">
                  {STATUSES.map((st) => {
                    const active = status === st;
                    return (
                      <button
                        key={st}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setStatus(st)}
                        className={cn(
                          "rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                          active
                            ? theme.chipActive
                            : "bg-app-hover/80 text-tx-secondary hover:text-tx-primary",
                        )}
                      >
                        {t(`finance.subscriptions.status.${st}`)}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 流水匹配词 */}
              <div className="space-y-1 border-t border-app-border/60 pt-2.5">
                <span className="text-xs font-medium text-tx-secondary">{t("finance.subscriptions.fields.matchKeywords")}</span>
                <div className="relative flex items-center">
                  <Search size={13} aria-hidden className="pointer-events-none absolute left-3 text-tx-tertiary" />
                  <input
                    type="text"
                    aria-label={t("finance.subscriptions.fields.matchKeywords")}
                    value={matchKeywords}
                    onChange={(event) => setMatchKeywords(event.target.value)}
                    placeholder={t("finance.subscriptions.fields.matchKeywordsPlaceholder")}
                    className={cn(inputClass, "pl-8")}
                  />
                </div>
                <p className="text-[11px] leading-relaxed text-tx-tertiary">
                  {t("finance.subscriptions.fields.matchKeywordsHint")}
                </p>
              </div>

              {/* 备注 */}
              <div className="relative border-t border-app-border/60 pt-2.5">
                <PenLine size={14} aria-hidden className="pointer-events-none absolute left-3 top-5 text-tx-tertiary" />
                <textarea
                  rows={2}
                  aria-label={t("finance.subscriptions.fields.note")}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder={t("finance.subscriptions.dialog.notePlaceholder")}
                  className={cn(inputClass, "h-auto py-2 pl-9")}
                />
              </div>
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
