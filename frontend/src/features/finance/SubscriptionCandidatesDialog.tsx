import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Sparkles,
  Wand2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { centsToYuanInput, parseYuanToCents } from "./financeFormat";
import type {
  FinanceSubscriptionCandidate,
  FinanceSubscriptionCycle,
  FinanceSubscriptionInput,
  FinanceSubscriptionKeywordSuggestion,
  FinanceSubscriptionKind,
} from "./financeTypes";
import { Modal, Money, financeErrorMessage, inputClass, useFinance, useMoneyFormatter } from "./financeUi";

interface EditableCandidateRow {
  source: FinanceSubscriptionCandidate;
  selected: boolean;
  name: string;
  kind: FinanceSubscriptionKind;
  cycle: FinanceSubscriptionCycle;
  cycleDays: string;
  amount: string;
  nextDueOn: string;
  matchKeywords: string;
  expanded: boolean;
}

function toEditable(candidate: FinanceSubscriptionCandidate): EditableCandidateRow {
  return {
    source: candidate,
    // 默认不勾选（Issue #957：把判断权留给用户，避免误判直接建成订阅）
    selected: false,
    name: candidate.name,
    kind: candidate.kind,
    cycle: candidate.cycle,
    cycleDays: candidate.cycleDays ? String(candidate.cycleDays) : "30",
    amount: centsToYuanInput(candidate.amountCents),
    nextDueOn: candidate.nextDueOn ?? "",
    matchKeywords: candidate.matchKeywords.join(", "),
    expanded: false,
  };
}

export default function SubscriptionCandidatesDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { today, notifyChanged } = useFinance();
  const format = useMoneyFormatter();

  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [applyingSuggestionId, setApplyingSuggestionId] = useState<string | null>(null);
  const [analyzedCount, setAnalyzedCount] = useState(0);
  const [rows, setRows] = useState<EditableCandidateRow[]>([]);
  const [suggestions, setSuggestions] = useState<FinanceSubscriptionKeywordSuggestion[]>([]);
  const [showStopped, setShowStopped] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await financeApi.subscriptionCandidates({ today, includeStopped: true });
      setAnalyzedCount(res.analyzedTransactionCount);
      setRows(res.candidates.map(toEditable));
      setSuggestions(res.keywordSuggestions);
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    } finally {
      setLoading(false);
    }
  }, [t, today]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  const visibleRows = useMemo(
    () => (showStopped ? rows : rows.filter((r) => !r.source.possiblyStopped)),
    [rows, showStopped],
  );

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);

  const updateRow = (groupKey: string, patch: Partial<EditableCandidateRow>) => {
    setRows((prev) =>
      prev.map((row) => (row.source.groupKey === groupKey ? { ...row, ...patch } : row)),
    );
  };

  const toggleAllVisible = (checked: boolean) => {
    const visibleKeys = new Set(visibleRows.map((r) => r.source.groupKey));
    setRows((prev) =>
      prev.map((row) => (visibleKeys.has(row.source.groupKey) ? { ...row, selected: checked } : row)),
    );
  };

  const handleApplyKeywordSuggestion = async (suggestion: FinanceSubscriptionKeywordSuggestion) => {
    if (applyingSuggestionId) return;
    setApplyingSuggestionId(suggestion.subscriptionId);
    try {
      await financeApi.updateSubscription(
        suggestion.subscriptionId,
        { matchKeywords: suggestion.mergedMatchKeywords },
        today,
      );
      toast.success(
        t("finance.subscriptions.candidates.keywordApplied", {
          name: suggestion.subscriptionName,
          count: suggestion.additionalCount,
        }),
      );
      notifyChanged();
      await load();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    } finally {
      setApplyingSuggestionId(null);
    }
  };

  const handleImport = async () => {
    if (selectedRows.length === 0 || importing) return;

    const payload: FinanceSubscriptionInput[] = [];
    for (const row of selectedRows) {
      const name = row.name.trim();
      if (!name) {
        toast.error(t("finance.errors.nameRequired"));
        return;
      }
      const amountCents = row.amount.trim() === "" ? 0 : parseYuanToCents(row.amount);
      if (amountCents === null) {
        toast.error(t("finance.errors.invalidAmount"));
        return;
      }
      const parsedDays = row.cycle === "custom" ? Number.parseInt(row.cycleDays, 10) : null;
      if (row.cycle === "custom" && (!parsedDays || parsedDays < 1 || parsedDays > 3650)) {
        toast.error(t("finance.errors.invalidAmount"));
        return;
      }

      payload.push({
        name,
        kind: row.kind,
        amountCents,
        cycle: row.cycle,
        cycleDays: row.cycle === "custom" ? parsedDays : null,
        startedOn: row.source.firstOn,
        nextDueOn: row.nextDueOn.trim() || null,
        autoRenew: !row.source.possiblyStopped,
        accountId: row.source.suggestedAccountId,
        categoryId: row.source.suggestedCategoryId,
        matchKeywords: row.matchKeywords.trim(),
        status: row.source.possiblyStopped ? "ended" : "active",
      });
    }

    setImporting(true);
    try {
      const res = await financeApi.importSubscriptionCandidates(payload, today);
      toast.success(
        t("finance.subscriptions.candidates.importedToast", { count: res.createdCount }),
      );
      notifyChanged();
      onClose();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    } finally {
      setImporting(false);
    }
  };

  const compactInput = cn(inputClass, "h-8 rounded-xl px-2.5 text-xs");

  return (
    <Modal
      open={open}
      wide
      title={t("finance.subscriptions.candidates.title")}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={importing}>
            {t("finance.common.close")}
          </Button>
          <Button
            size="sm"
            disabled={importing || selectedRows.length === 0}
            onClick={() => void handleImport()}
          >
            {importing
              ? t("finance.subscriptions.candidates.importing")
              : t("finance.subscriptions.candidates.importSelected", { count: selectedRows.length })}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {/* 顶部统计与操作条 */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-app-border/70 bg-app-hover/40 px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-tx-secondary">
            <span className="inline-flex items-center gap-1.5 font-medium text-tx-primary">
              <Wand2 size={14} className="text-accent-primary" />
              {t("finance.subscriptions.candidates.summary", {
                txCount: analyzedCount,
                candidateCount: rows.length,
              })}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-tx-secondary">
              <input
                type="checkbox"
                checked={showStopped}
                onChange={(e) => setShowStopped(e.target.checked)}
                className="h-3.5 w-3.5 accent-accent-primary"
              />
              <span>{t("finance.subscriptions.candidates.showStopped")}</span>
            </label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 rounded-full px-2.5 text-[11px]"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={12} className={cn("mr-1", loading && "animate-spin")} />
              {t("finance.subscriptions.candidates.rescan")}
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="py-12 text-center text-xs text-tx-tertiary">{t("finance.subscriptions.candidates.scanning")}</div>
        ) : (
          <>
            {/* 附加价值：已有订阅补全匹配词建议 */}
            {suggestions.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-accent-primary/25 bg-accent-primary/6 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-accent-primary">
                  <Sparkles size={14} />
                  <span>{t("finance.subscriptions.candidates.keywordSuggestTitle")}</span>
                </div>
                <div className="space-y-2">
                  {suggestions.map((sug) => (
                    <div
                      key={`${sug.subscriptionId}:${sug.groupKey}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-app-border/60 bg-app-surface/85 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-medium text-tx-primary">
                          {t("finance.subscriptions.candidates.keywordSuggestDesc", {
                            name: sug.subscriptionName,
                            keywords: sug.suggestedKeywords.join("、"),
                          })}
                        </div>
                        <div className="text-[11px] text-tx-tertiary">
                          {t("finance.subscriptions.candidates.keywordSuggestImpact", {
                            count: sug.additionalCount,
                            amount: format(sug.additionalAmountCents),
                          })}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 rounded-full px-3 text-[11px]"
                        disabled={applyingSuggestionId === sug.subscriptionId}
                        onClick={() => void handleApplyKeywordSuggestion(sug)}
                      >
                        <Check size={12} className="mr-1" />
                        {t("finance.subscriptions.candidates.applyKeywords")}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 候选列表 */}
            {visibleRows.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-app-border/80 bg-app-hover/25 px-4 py-10 text-center text-xs text-tx-tertiary">
                {t("finance.subscriptions.candidates.empty")}
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-[11px] text-tx-tertiary">
                  <span>{t("finance.subscriptions.candidates.hint")}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => toggleAllVisible(true)}
                      className="text-accent-primary hover:underline"
                    >
                      {t("finance.subscriptions.candidates.selectAll")}
                    </button>
                    <span>·</span>
                    <button
                      type="button"
                      onClick={() => toggleAllVisible(false)}
                      className="text-tx-secondary hover:underline"
                    >
                      {t("finance.subscriptions.candidates.clearAll")}
                    </button>
                  </div>
                </div>

                <div className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
                  {visibleRows.map((row) => {
                    const c = row.source;
                    return (
                      <div
                        key={c.groupKey}
                        className={cn(
                          "rounded-2xl border p-3 transition-colors",
                          row.selected
                            ? "border-accent-primary/60 bg-accent-primary/5"
                            : "border-app-border/70 bg-app-surface/70",
                        )}
                      >
                        {/* 顶行：勾选框 + 名称 + 次数/时间跨度/置信度/标签 */}
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            onChange={(e) => updateRow(c.groupKey, { selected: e.target.checked })}
                            aria-label={row.name}
                            className="h-4 w-4 shrink-0 accent-accent-primary"
                          />
                          <input
                            type="text"
                            value={row.name}
                            onChange={(e) => updateRow(c.groupKey, { name: e.target.value })}
                            className={cn(compactInput, "min-w-[140px] flex-1 font-semibold")}
                          />
                          <span className="rounded-full bg-app-hover px-2 py-0.5 font-mono text-[11px] font-medium text-tx-primary">
                            ×{c.count}
                          </span>
                          <span className="font-mono text-[11px] text-tx-tertiary">
                            {c.firstOn.slice(0, 7)} ~ {c.lastOn.slice(0, 7)}
                          </span>
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                              c.cycleConfidence >= 75
                                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                                : c.cycleConfidence >= 50
                                  ? "bg-amber-500/12 text-amber-700 dark:text-amber-300"
                                  : "bg-app-hover text-tx-tertiary",
                            )}
                          >
                            {t("finance.subscriptions.candidates.confidence", { score: c.cycleConfidence })}
                          </span>
                          {c.cycleUncertain && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              <AlertTriangle size={10} />
                              {t("finance.subscriptions.candidates.cycleUncertain")}
                            </span>
                          )}
                          {c.possiblyStopped && (
                            <span className="rounded-full bg-app-hover px-2 py-0.5 text-[10px] font-medium text-tx-tertiary">
                              {t("finance.subscriptions.candidates.possiblyStopped")}
                            </span>
                          )}
                        </div>

                        {/* 第二行：类型 / 周期 / 金额 / 下次到期 */}
                        <div className="mt-2.5 grid grid-cols-2 gap-2 pl-6 sm:grid-cols-4">
                          <select
                            value={row.kind}
                            onChange={(e) => updateRow(c.groupKey, { kind: e.target.value as FinanceSubscriptionKind })}
                            className={compactInput}
                          >
                            <option value="membership">{t("finance.subscriptions.kind.membership")}</option>
                            <option value="utility">{t("finance.subscriptions.kind.utility")}</option>
                          </select>

                          <div className="flex items-center gap-1">
                            <select
                              value={row.cycle}
                              onChange={(e) => updateRow(c.groupKey, { cycle: e.target.value as FinanceSubscriptionCycle })}
                              className={compactInput}
                            >
                              <option value="weekly">{t("finance.subscriptions.cycle.weekly")}</option>
                              <option value="monthly">{t("finance.subscriptions.cycle.monthly")}</option>
                              <option value="quarterly">{t("finance.subscriptions.cycle.quarterly")}</option>
                              <option value="yearly">{t("finance.subscriptions.cycle.yearly")}</option>
                              <option value="custom">{t("finance.subscriptions.fields.cycleDays")}</option>
                            </select>
                            {row.cycle === "custom" && (
                              <input
                                type="number"
                                min={1}
                                max={3650}
                                value={row.cycleDays}
                                onChange={(e) => updateRow(c.groupKey, { cycleDays: e.target.value })}
                                className={cn(compactInput, "w-16")}
                              />
                            )}
                          </div>

                          <input
                            type="text"
                            inputMode="decimal"
                            value={row.amount}
                            onChange={(e) => updateRow(c.groupKey, { amount: e.target.value })}
                            placeholder={t("finance.subscriptions.fields.amount")}
                            className={cn(compactInput, "tabular-nums")}
                          />

                          <input
                            type="date"
                            value={row.nextDueOn}
                            onChange={(e) => updateRow(c.groupKey, { nextDueOn: e.target.value })}
                            className={compactInput}
                          />
                        </div>

                        {/* 第三行：匹配词 + 展开样本 */}
                        <div className="mt-2 flex flex-wrap items-center gap-2 pl-6">
                          <span className="shrink-0 text-[11px] text-tx-tertiary">
                            {t("finance.subscriptions.fields.matchKeywords")}
                          </span>
                          <input
                            type="text"
                            value={row.matchKeywords}
                            onChange={(e) => updateRow(c.groupKey, { matchKeywords: e.target.value })}
                            placeholder={t("finance.subscriptions.fields.matchKeywordsPlaceholder")}
                            className={cn(compactInput, "min-w-[180px] flex-1")}
                          />
                          <button
                            type="button"
                            onClick={() => updateRow(c.groupKey, { expanded: !row.expanded })}
                            className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-tx-secondary hover:text-tx-primary"
                          >
                            {t("finance.subscriptions.candidates.samples")}
                            {row.expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          </button>
                        </div>

                        {row.expanded && c.samples.length > 0 && (
                          <div className="mt-2 ml-6 divide-y divide-app-border/40 rounded-xl border border-app-border/50 bg-app-hover/35 text-[11px]">
                            {c.samples.map((sample) => (
                              <div
                                key={sample.transactionId}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                              >
                                <span className="shrink-0 font-mono text-tx-tertiary">{sample.occurredOn}</span>
                                <span className="min-w-0 flex-1 truncate text-tx-secondary">
                                  {sample.payee ? `${sample.payee} · ${sample.note}` : sample.note}
                                </span>
                                {sample.accountName && (
                                  <span className="hidden shrink-0 text-[10px] text-tx-tertiary sm:inline">
                                    {sample.accountName}
                                  </span>
                                )}
                                <Money cents={sample.amountCents} className="shrink-0 font-medium text-tx-primary" />
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
