import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Sparkles,
  Trash2,
  Wand2,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { centsToYuanInput, parseYuanToCents } from "./financeFormat";
import type {
  FinanceSubscription,
  FinanceSubscriptionCycle,
  FinanceSubscriptionDetail,
  FinanceSubscriptionKind,
} from "./financeTypes";
import { Card, EmptyState, Field, Modal, Money, Segmented, financeErrorMessage, inputClass, useFinance, useMoneyFormatter } from "./financeUi";
import AccountSelect from "./AccountSelect";
import SubscriptionCandidatesDialog from "./SubscriptionCandidatesDialog";
import SubscriptionDialog from "./SubscriptionDialog";

type SubscriptionFilterGroup = "all" | "active" | "ended";

function cycleLabel(t: (key: string, opts?: Record<string, unknown>) => string, cycle: FinanceSubscriptionCycle, cycleDays: number | null): string {
  if (cycle === "custom") return t("finance.subscriptions.cycle.custom", { days: cycleDays ?? 30 });
  return t(`finance.subscriptions.cycle.${cycle}`);
}

function DueBadge({ sub }: { sub: FinanceSubscription }) {
  const { t } = useTranslation();
  if (sub.status !== "active") {
    return (
      <span className="inline-flex shrink-0 items-center rounded-full bg-app-hover px-2.5 py-0.5 text-[11px] font-medium text-tx-tertiary ring-1 ring-app-border/70">
        {t(`finance.subscriptions.status.${sub.status}`)}
      </span>
    );
  }
  if (sub.daysUntilDue === null) {
    return (
      <span className="inline-flex shrink-0 items-center rounded-full bg-app-hover px-2.5 py-0.5 text-[11px] font-medium text-tx-tertiary">
        {t("finance.subscriptions.due.unset")}
      </span>
    );
  }
  if (sub.daysUntilDue < 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-rose-600 ring-1 ring-rose-500/25 dark:text-rose-300">
        <AlertTriangle size={11} />
        {t("finance.subscriptions.due.overdue", { days: Math.abs(sub.daysUntilDue) })}
      </span>
    );
  }
  if (sub.daysUntilDue === 0) {
    return (
      <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-amber-500/30 dark:text-amber-300">
        {t("finance.subscriptions.due.today")}
      </span>
    );
  }
  if (sub.daysUntilDue <= 7) {
    return (
      <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-amber-500/25 dark:text-amber-300">
        {t("finance.subscriptions.due.inDays", { days: sub.daysUntilDue })}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-500/20 dark:text-emerald-300">
      {t("finance.subscriptions.due.inDays", { days: sub.daysUntilDue })}
    </span>
  );
}

function RenewSubscriptionDialog({
  sub,
  onClose,
}: {
  sub: FinanceSubscription | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { accounts, today, notifyChanged } = useFinance();
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts]);
  const [paidOn, setPaidOn] = useState(today);
  const [amount, setAmount] = useState("");
  const [createTx, setCreateTx] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sub) return;
    setPaidOn(today);
    setAmount(sub.amountCents > 0 ? centsToYuanInput(sub.amountCents) : "");
    setAccountId(sub.accountId || activeAccounts[0]?.id || "");
    setCreateTx(Boolean(sub.accountId));
    setNote(sub.name);
  }, [activeAccounts, sub, today]);

  const submit = async () => {
    if (!sub) return;
    const amountCents = amount.trim() === "" ? 0 : parseYuanToCents(amount);
    if (amountCents === null) {
      toast.error(t("finance.errors.invalidAmount"));
      return;
    }
    if (createTx && !accountId) {
      toast.error(t("finance.subscriptions.renewDialog.accountRequired"));
      return;
    }
    setSaving(true);
    try {
      await financeApi.renewSubscription(
        sub.id,
        {
          paidOn,
          amountCents,
          note: note.trim() || sub.name,
          createTransaction: createTx,
          accountId: createTx ? accountId : null,
        },
        today,
      );
      toast.success(t("finance.subscriptions.actions.renewDone"));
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
      open={Boolean(sub)}
      title={sub ? t("finance.subscriptions.renewDialog.title", { name: sub.name }) : ""}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            {t("finance.common.cancel")}
          </Button>
          <Button size="sm" onClick={submit} disabled={saving}>
            {t("finance.subscriptions.renewDialog.confirm")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("finance.subscriptions.renewDialog.paidOn")}>
            <input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className={inputClass} />
          </Field>
          <Field label={t("finance.subscriptions.renewDialog.amount")}>
            <input
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className={inputClass}
            />
          </Field>
        </div>

        <label className="flex cursor-pointer items-center justify-between rounded-2xl border border-app-border/70 bg-app-hover/40 px-3.5 py-2.5">
          <span className="text-xs font-medium text-tx-primary">{t("finance.subscriptions.renewDialog.createTx")}</span>
          <input
            type="checkbox"
            checked={createTx}
            onChange={(e) => setCreateTx(e.target.checked)}
            className="h-4 w-4 accent-accent-primary"
          />
        </label>

        {createTx && (
          <Field label={t("finance.subscriptions.fields.account")}>
            <AccountSelect
              accounts={activeAccounts}
              value={accountId}
              onChange={setAccountId}
              label={t("finance.subscriptions.fields.account")}
              emptyLabel={t("finance.common.none")}
              showLabel={false}
            />
          </Field>
        )}

        <Field label={t("finance.subscriptions.fields.note")}>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
    </Modal>
  );
}

function MetricTile({ label, children, sub }: { label: string; children: ReactNode; sub?: string | null }) {
  return (
    <div className="rounded-2xl border border-app-border/60 bg-app-hover/55 px-3.5 py-2.5">
      <div className="text-[11px] text-tx-tertiary">{label}</div>
      <div className="mt-0.5 truncate text-sm font-bold text-tx-primary">{children}</div>
      {sub && <div className="mt-0.5 truncate text-[10px] text-tx-tertiary">{sub}</div>}
    </div>
  );
}

function TwelveMonthBarChart({ series }: { series: Array<{ month: string; amountCents: number }> }) {
  const { t } = useTranslation();
  const format = useMoneyFormatter();
  const maxCents = Math.max(0, ...series.map((s) => s.amountCents));

  if (maxCents === 0) {
    return (
      <div className="flex h-32 items-center justify-center rounded-2xl border border-dashed border-app-border/75 bg-app-hover/30 px-4 text-center text-xs text-tx-tertiary">
        {t("finance.subscriptions.detail.chartEmpty")}
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-app-border/60 bg-app-hover/35 px-3 pb-2.5 pt-4">
      <div className="flex h-28 items-end gap-1.5">
        {series.map((bar) => {
          const pct = bar.amountCents > 0 ? Math.max(8, Math.round((bar.amountCents / maxCents) * 100)) : 0;
          return (
            <div key={bar.month} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
              <div
                title={`${bar.month}: ${format(bar.amountCents)}`}
                className="relative flex w-full flex-1 items-end justify-center"
              >
                <div
                  style={{ height: `${pct}%` }}
                  className={cn(
                    "w-full max-w-[20px] rounded-t-md transition-all",
                    bar.amountCents > 0
                      ? "bg-gradient-to-t from-accent-primary to-indigo-400 group-hover:brightness-110"
                      : "h-[2px] bg-app-border/60",
                  )}
                />
              </div>
              <span className="text-[10px] tabular-nums text-tx-tertiary">{bar.month.slice(5)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SubscriptionDetailModal({
  subId,
  onClose,
  onEdit,
  onRenew,
}: {
  subId: string | null;
  onClose: () => void;
  onEdit: (sub: FinanceSubscription) => void;
  onRenew: (sub: FinanceSubscription) => void;
}) {
  const { t } = useTranslation();
  const { today, changeToken, notifyChanged } = useFinance();
  const [detail, setDetail] = useState<FinanceSubscriptionDetail | null>(null);

  useEffect(() => {
    if (!subId) { setDetail(null); return; }
    let cancelled = false;
    financeApi.subscription(subId, today)
      .then((next) => { if (!cancelled) setDetail(next); })
      .catch((error) => { if (!cancelled) { toast.error(financeErrorMessage(t, error)); onClose(); } });
    return () => { cancelled = true; };
  }, [changeToken, onClose, subId, t, today]);

  const togglePause = async () => {
    if (!detail) return;
    try {
      await financeApi.updateSubscription(
        detail.id,
        { status: detail.status === "active" ? "paused" : "active" },
        today,
      );
      toast.success(t("finance.common.saved"));
      notifyChanged();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  const remove = async () => {
    if (!detail) return;
    const ok = await confirm({
      title: t("finance.common.delete"),
      description: t("finance.subscriptions.actions.deleteConfirm", { name: detail.name }),
      confirmText: t("finance.common.delete"),
      cancelText: t("finance.common.cancel"),
      danger: true,
    });
    if (!ok) return;
    try {
      await financeApi.deleteSubscription(detail.id);
      toast.success(t("finance.common.deleted"));
      notifyChanged();
      onClose();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  // 合并手工缴费 + 匹配流水（按日期倒序展示，弱匹配淡化）
  const timeline = useMemo(() => {
    if (!detail) return [];
    const linkedIds = new Set(detail.payments.map((p) => p.transactionId).filter(Boolean));
    const items: Array<{
      key: string;
      date: string;
      amountCents: number;
      note: string;
      badge: string;
      weak: boolean;
    }> = [];
    for (const p of detail.payments) {
      items.push({
        key: `pay-${p.id}`,
        date: p.paidOn,
        amountCents: p.amountCents,
        note: p.note || detail.name,
        badge: p.transactionId ? t("finance.subscriptions.detail.linkedTx") : t("finance.subscriptions.detail.manualPayment"),
        weak: false,
      });
    }
    for (const m of detail.matches) {
      if (linkedIds.has(m.transactionId)) continue;
      items.push({
        key: `match-${m.transactionId}`,
        date: m.occurredOn,
        amountCents: m.amountCents,
        note: m.note || m.keyword,
        badge: m.strength === "strong"
          ? `${t("finance.subscriptions.detail.strongMatch")} · ${m.keyword}`
          : `${t("finance.subscriptions.detail.weakMatch")} · ${m.keyword}`,
        weak: m.strength === "weak",
      });
    }
    return items.sort((a, b) => b.date.localeCompare(a.date));
  }, [detail, t]);

  return (
    <Modal
      open={Boolean(subId)}
      wide
      title={detail ? detail.name : t("finance.common.loading")}
      onClose={onClose}
      footer={
        detail ? (
          <>
            <Button size="sm" variant="ghost" onClick={remove} className="mr-auto text-rose-500 hover:text-rose-600">
              <Trash2 size={14} className="mr-1" />
              {t("finance.common.delete")}
            </Button>
            <Button size="sm" variant="outline" onClick={togglePause}>
              {detail.status === "active"
                ? <><PauseCircle size={14} className="mr-1" />{t("finance.subscriptions.actions.pause")}</>
                : <><PlayCircle size={14} className="mr-1" />{t("finance.subscriptions.actions.resume")}</>}
            </Button>
            <Button size="sm" variant="outline" onClick={() => onEdit(detail)}>
              <Pencil size={14} className="mr-1" />
              {t("finance.common.edit")}
            </Button>
            <Button size="sm" onClick={() => onRenew(detail)}>
              <RefreshCw size={14} className="mr-1" />
              {t("finance.subscriptions.actions.renew")}
            </Button>
          </>
        ) : undefined
      }
    >
      {!detail ? (
        <div className="py-12 text-center text-sm text-tx-tertiary">{t("finance.common.loading")}</div>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-accent-primary">
              {detail.kind === "utility" ? <Zap size={11} /> : <Sparkles size={11} />}
              {t(`finance.subscriptions.kind.${detail.kind}`)}
            </span>
            <DueBadge sub={detail} />
            <span className="rounded-full bg-app-hover px-2.5 py-0.5 text-[11px] text-tx-secondary">
              {detail.autoRenew ? t("finance.subscriptions.card.autoRenewTag") : t("finance.subscriptions.card.manualRenewTag")}
            </span>
            {detail.accountName && (
              <span className="rounded-full bg-app-hover px-2.5 py-0.5 text-[11px] text-tx-secondary">
                {detail.accountName}
              </span>
            )}
            {detail.endedOn && (
              <span className="rounded-full bg-app-hover px-2.5 py-0.5 text-[11px] tabular-nums text-tx-secondary">
                {t("finance.subscriptions.card.endedOnTag", { date: detail.endedOn })}
              </span>
            )}
            {detail.totalCount && (
              <span className="rounded-full bg-app-hover px-2.5 py-0.5 text-[11px] tabular-nums text-tx-secondary">
                {t("finance.subscriptions.card.totalCountProgress", { done: detail.stats.count, total: detail.totalCount })}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <MetricTile label={cycleLabel(t, detail.cycle, detail.cycleDays)}>
              <Money cents={detail.amountCents} />
            </MetricTile>
            <MetricTile label={t("finance.subscriptions.card.monthlyEq")}>
              <Money cents={detail.monthlyEquivalentCents} />
            </MetricTile>
            <MetricTile
              label={t("finance.subscriptions.card.nextDue")}
              sub={detail.daysUntilDue !== null && detail.daysUntilDue < 0
                ? t("finance.subscriptions.due.overdue", { days: Math.abs(detail.daysUntilDue) })
                : undefined}
            >
              {detail.nextDueOn || "—"}
            </MetricTile>
            <MetricTile
              label={t("finance.subscriptions.card.history")}
              sub={`${t("finance.subscriptions.card.count", { count: detail.stats.count })}${detail.stats.since ? ` · ${t("finance.subscriptions.card.since", { month: detail.stats.since.slice(0, 7) })}` : ""}`}
            >
              <Money cents={detail.stats.totalCents} />
            </MetricTile>
          </div>

          {detail.keywords.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-tx-tertiary">{t("finance.subscriptions.fields.matchKeywords")}:</span>
              {detail.keywords.map((kw) => (
                <span key={kw} className="rounded-full border border-app-border/70 bg-app-hover/60 px-2.5 py-0.5 text-[11px] text-tx-secondary">
                  {kw}
                </span>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <div className="text-xs font-semibold text-tx-primary">{t("finance.subscriptions.detail.monthlyChart")}</div>
            <TwelveMonthBarChart series={detail.monthlySeries} />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-tx-primary">{t("finance.subscriptions.detail.recordsTitle")}</span>
              <span className="text-[11px] text-tx-tertiary">{timeline.length}</span>
            </div>
            {timeline.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-app-border/75 bg-app-hover/25 px-4 py-6 text-center text-xs text-tx-tertiary">
                {t("finance.subscriptions.detail.recordsEmpty")}
              </div>
            ) : (
              <div className="divide-y divide-app-border/50 overflow-hidden rounded-2xl border border-app-border/70 bg-app-surface/60">
                {timeline.slice(0, 50).map((row) => (
                  <div
                    key={row.key}
                    className={cn(
                      "flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs",
                      row.weak && "opacity-55",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-tx-tertiary">{row.date}</span>
                        <span className="truncate font-medium text-tx-primary">{row.note}</span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-tx-tertiary">{row.badge}</div>
                    </div>
                    <Money cents={row.amountCents} className="shrink-0 font-semibold text-tx-primary" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function SubscriptionCard({
  sub,
  index,
  onOpen,
  onRenew,
  onEdit,
}: {
  sub: FinanceSubscription;
  index: number;
  onOpen: () => void;
  onRenew: () => void;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const reduced = useReducedMotion();
  const format = useMoneyFormatter();
  const stats = sub.stats;
  const isUtility = sub.kind === "utility";

  return (
    <motion.div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      initial={reduced ? { opacity: 1 } : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: reduced ? 0 : Math.min(index * 0.04, 0.2), duration: 0.22 }}
      whileHover={reduced ? undefined : { y: -3 }}
      className="block w-full cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/40 rounded-3xl"
    >
      <Card interactive className="group relative flex h-full flex-col justify-between gap-3.5 overflow-hidden p-5">
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full blur-2xl transition-transform duration-300 group-hover:scale-125",
            isUtility
              ? "bg-gradient-to-br from-sky-400/14 via-emerald-400/10 to-transparent"
              : "bg-gradient-to-br from-violet-400/14 via-indigo-400/10 to-transparent",
          )}
        />

        {/* 顶行：状态点 + 名称 + 类型胶囊 + 到期倒计时 */}
        <div className="relative flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden
              className={cn(
                "h-2.5 w-2.5 shrink-0 rounded-full",
                sub.status === "active"
                  ? (sub.daysUntilDue !== null && sub.daysUntilDue < 0 ? "bg-rose-500" : "bg-emerald-500")
                  : "bg-tx-tertiary/50",
              )}
            />
            <span className="truncate text-sm font-semibold text-tx-primary">{sub.name}</span>
            <span
              className={cn(
                "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium",
                isUtility
                  ? "bg-sky-500/12 text-sky-700 dark:text-sky-300"
                  : "bg-violet-500/12 text-violet-700 dark:text-violet-300",
              )}
            >
              {t(`finance.subscriptions.kind.${sub.kind}`)}
            </span>
          </div>
          <DueBadge sub={sub} />
        </div>

        {/* 常显三项：周期金额 / 下次付费 / 历史消费合计 */}
        <div className="relative grid grid-cols-3 gap-2 text-xs">
          <div className="rounded-2xl bg-app-hover/65 px-2.5 py-2">
            <div className="text-[10px] text-tx-tertiary">{cycleLabel(t, sub.cycle, sub.cycleDays)}</div>
            <div className="mt-0.5 truncate font-bold text-tx-primary">
              <Money cents={sub.amountCents} />
            </div>
          </div>
          <div className="rounded-2xl bg-app-hover/65 px-2.5 py-2">
            <div className="text-[10px] text-tx-tertiary">{t("finance.subscriptions.card.nextDue")}</div>
            <div className="mt-0.5 truncate font-semibold tabular-nums text-tx-primary">
              {sub.nextDueOn || "—"}
            </div>
          </div>
          <div className="rounded-2xl bg-app-hover/65 px-2.5 py-2">
            <div className="text-[10px] text-tx-tertiary">{t("finance.subscriptions.card.history")}</div>
            <div className="mt-0.5 truncate font-bold text-tx-primary">
              <Money cents={stats?.totalCents ?? 0} />
            </div>
            <div className="text-[10px] text-tx-tertiary">
              {sub.totalCount
                ? t("finance.subscriptions.card.totalCountProgress", { done: stats?.count ?? 0, total: sub.totalCount })
                : t("finance.subscriptions.card.count", { count: stats?.count ?? 0 })}
            </div>
          </div>
        </div>

        {/* 底部展开信息与快捷操作 */}
        <div className="relative flex flex-wrap items-center justify-between gap-2 border-t border-app-border/50 pt-2.5 text-[11px] text-tx-tertiary">
          <div className="min-w-0 flex-1 truncate">
            {stats?.lastOn && stats.lastAmountCents !== null
              ? t("finance.subscriptions.card.lastPaid", { date: stats.lastOn, amount: format(stats.lastAmountCents) })
              : [
                  sub.autoRenew ? t("finance.subscriptions.card.autoRenewTag") : t("finance.subscriptions.card.manualRenewTag"),
                  sub.endedOn ? t("finance.subscriptions.card.endedOnTag", { date: sub.endedOn }) : null,
                  sub.accountName,
                  sub.keywords.length > 0 ? sub.keywords.slice(0, 2).join(" / ") : null,
                ].filter(Boolean).join(" · ")}
          </div>
          <div className="flex shrink-0 items-center gap-1 opacity-85 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onRenew(); }}
              title={t("finance.subscriptions.actions.renew")}
              className="inline-flex items-center gap-1 rounded-full bg-accent-primary/10 px-2.5 py-1 text-[11px] font-medium text-accent-primary transition-colors hover:bg-accent-primary/20"
            >
              <CheckCircle2 size={12} />
              <span>{t("finance.subscriptions.actions.renew")}</span>
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onEdit(); }}
              title={t("finance.common.edit")}
              aria-label={t("finance.common.edit")}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
            >
              <Pencil size={12} />
            </button>
          </div>
        </div>
      </Card>
    </motion.div>
  );
}

export default function SubscriptionsView() {
  const { t } = useTranslation();
  const { today, changeToken } = useFinance();
  const [statusFilter, setStatusFilter] = useState<SubscriptionFilterGroup>("all");
  const [kindFilter, setKindFilter] = useState<"" | FinanceSubscriptionKind>("");
  const [keyword, setKeyword] = useState("");
  const [items, setItems] = useState<FinanceSubscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [candidatesOpen, setCandidatesOpen] = useState(false);
  const [editing, setEditing] = useState<FinanceSubscription | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [renewing, setRenewing] = useState<FinanceSubscription | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await financeApi.subscriptions({
        withStats: true,
        today,
      });
      setItems(list);
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    } finally {
      setLoading(false);
    }
  }, [t, today]);

  useEffect(() => { void load(); }, [changeToken, load]);

  const summary = useMemo(() => {
    let monthlyCents = 0;
    let yearlyCents = 0;
    let activeCount = 0;
    let stoppedCount = 0;
    let overdueCount = 0;
    let dueSoonCount = 0;
    for (const sub of items) {
      if (sub.status === "active") {
        activeCount += 1;
        monthlyCents += sub.monthlyEquivalentCents;
        yearlyCents += sub.yearlyEquivalentCents;
        if (sub.daysUntilDue !== null) {
          if (sub.daysUntilDue < 0) overdueCount += 1;
          else if (sub.daysUntilDue <= 7) dueSoonCount += 1;
        }
      } else {
        stoppedCount += 1;
      }
    }
    return { monthlyCents, yearlyCents, activeCount, stoppedCount, overdueCount, dueSoonCount };
  }, [items]);

  const visibleItems = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return items.filter((sub) => {
      if (statusFilter === "active" && sub.status !== "active") return false;
      if (statusFilter === "ended" && sub.status === "active") return false;
      if (kindFilter && sub.kind !== kindFilter) return false;
      if (q) {
        const hay = `${sub.name} ${sub.matchKeywords} ${sub.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, keyword, kindFilter, statusFilter]);

  return (
    <div className="space-y-5">
      {/* 汇总卡 */}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <div className="flex items-center gap-1.5 text-xs text-tx-tertiary">
            <Repeat size={13} className="text-accent-primary" />
            <span>{t("finance.subscriptions.summary.monthly")}</span>
          </div>
          <div className="mt-1.5 text-2xl font-bold text-tx-primary">
            <Money cents={summary.monthlyCents} />
          </div>
          <div className="mt-1 text-[11px] text-tx-tertiary">
            {t("finance.subscriptions.summary.counts", { active: summary.activeCount, stopped: summary.stoppedCount })}
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center gap-1.5 text-xs text-tx-tertiary">
            <Sparkles size={13} className="text-violet-500" />
            <span>{t("finance.subscriptions.summary.yearly")}</span>
          </div>
          <div className="mt-1.5 text-2xl font-bold text-tx-primary">
            <Money cents={summary.yearlyCents} />
          </div>
          <div className="mt-1 text-[11px] text-tx-tertiary">
            {t("finance.subscriptions.kind.membership")} · {t("finance.subscriptions.kind.utility")}
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center gap-1.5 text-xs text-tx-tertiary">
            <CalendarClock size={13} className="text-amber-500" />
            <span>{t("finance.subscriptions.card.nextDue")}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold",
                summary.overdueCount > 0
                  ? "bg-rose-500/15 text-rose-600 dark:text-rose-300"
                  : "bg-app-hover text-tx-secondary",
              )}
            >
              {t("finance.subscriptions.summary.overdue", { count: summary.overdueCount })}
            </span>
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold",
                summary.dueSoonCount > 0
                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  : "bg-app-hover text-tx-secondary",
              )}
            >
              {t("finance.subscriptions.summary.dueSoon", { count: summary.dueSoonCount })}
            </span>
          </div>
        </Card>
      </div>

      {/* 筛选工具条 */}
      <div className="flex flex-wrap items-center gap-2.5">
        <Segmented
          value={statusFilter}
          onChange={setStatusFilter}
          ariaLabel={t("finance.tabs.subscriptions")}
          options={[
            { value: "all", label: t("finance.subscriptions.filterAll") },
            { value: "active", label: t("finance.subscriptions.filterActive") },
            { value: "ended", label: t("finance.subscriptions.filterStopped") },
          ]}
        />

        <select
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as "" | FinanceSubscriptionKind)}
          aria-label={t("finance.subscriptions.fields.kind")}
          className={cn(inputClass, "w-auto min-w-[116px]")}
        >
          <option value="">{t("finance.subscriptions.kindAll")}</option>
          <option value="membership">{t("finance.subscriptions.kind.membership")}</option>
          <option value="utility">{t("finance.subscriptions.kind.utility")}</option>
        </select>

        <div className="relative min-w-[180px] flex-1">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tx-tertiary" />
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={t("finance.subscriptions.search")}
            className={cn(inputClass, "pl-8")}
          />
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={() => setCandidatesOpen(true)}
          className="h-9 gap-1.5 rounded-full px-3.5"
        >
          <Wand2 size={14} />
          <span>{t("finance.subscriptions.candidates.trigger")}</span>
        </Button>

        <Button
          size="sm"
          onClick={() => { setEditing(null); setDialogOpen(true); }}
          className="h-9 gap-1.5 rounded-full px-4"
        >
          <Plus size={15} />
          <span>{t("finance.subscriptions.new")}</span>
        </Button>
      </div>

      {/* 卡片列表 */}
      {loading ? (
        <div className="py-16 text-center text-sm text-tx-tertiary">{t("finance.common.loading")}</div>
      ) : visibleItems.length === 0 ? (
        <EmptyState
          icon={<Repeat size={26} className="text-accent-primary" />}
          text={t("finance.subscriptions.empty")}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setCandidatesOpen(true)}>
                <Wand2 size={14} className="mr-1" />
                {t("finance.subscriptions.candidates.trigger")}
              </Button>
              <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true); }}>
                <Plus size={14} className="mr-1" />
                {t("finance.subscriptions.new")}
              </Button>
            </div>
          }
        />
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {visibleItems.map((sub, index) => (
            <SubscriptionCard
              key={sub.id}
              sub={sub}
              index={index}
              onOpen={() => setDetailId(sub.id)}
              onRenew={() => setRenewing(sub)}
              onEdit={() => { setEditing(sub); setDialogOpen(true); }}
            />
          ))}
        </div>
      )}

      <SubscriptionDialog
        open={dialogOpen}
        editing={editing}
        onClose={() => { setDialogOpen(false); setEditing(null); }}
      />

      <SubscriptionDetailModal
        subId={detailId}
        onClose={() => setDetailId(null)}
        onEdit={(sub) => { setEditing(sub); setDialogOpen(true); }}
        onRenew={(sub) => setRenewing(sub)}
      />

      <RenewSubscriptionDialog
        sub={renewing}
        onClose={() => setRenewing(null)}
      />

      <SubscriptionCandidatesDialog
        open={candidatesOpen}
        onClose={() => setCandidatesOpen(false)}
      />
    </div>
  );
}
