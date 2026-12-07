import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, History, RotateCcw, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import AccountSelect from "./AccountSelect";
import { financeApi } from "./financeApi";
import type { FinanceImportBatch, FinanceImportPreview, FinanceImportPreviewRow } from "./financeTypes";
import { Field, Modal, Segmented, financeErrorMessage, inputClass, useFinance, useMoneyFormatter } from "./financeUi";
import { downloadBlob } from "./TransactionsView";

type DialogTab = "import" | "history";
type RowFilter = "all" | "import" | "duplicate" | "neutral" | "invalid";

export default function BillImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { accounts, reloadMeta, notifyChanged } = useFinance();
  const format = useMoneyFormatter();
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts]);

  const [tab, setTab] = useState<DialogTab>("import");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<FinanceImportPreview | null>(null);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState("");
  const [autoCreateAccount, setAutoCreateAccount] = useState(false);
  const [newAccountName, setNewAccountName] = useState("");
  const [rowFilter, setRowFilter] = useState<RowFilter>("all");
  const [batches, setBatches] = useState<FinanceImportBatch[] | null>(null);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadBatches = useCallback(async () => {
    setLoadingBatches(true);
    try {
      const list = await financeApi.importBatches();
      setBatches(list);
    } catch (err) {
      toast.error(financeErrorMessage(t, err));
    } finally {
      setLoadingBatches(false);
    }
  }, [t]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (tab === "history") {
      void loadBatches();
    }
  }, [open, tab, loadBatches]);

  const handleSelectFile = async (selected: File | null) => {
    if (!selected) return;
    setFile(selected);
    setPreview(null);
    setError(null);
    setRowFilter("all");
    setParsing(true);
    try {
      const result = await financeApi.previewImport(selected);
      setPreview(result);
      setNewAccountName(result.accountLabel);
      if (result.suggestedAccountId) {
        setAccountId(result.suggestedAccountId);
        setAutoCreateAccount(false);
      } else if (activeAccounts.length > 0) {
        setAccountId(activeAccounts[0].id);
        setAutoCreateAccount(false);
      } else {
        setAccountId("");
        setAutoCreateAccount(true);
      }
    } catch (err) {
      setError(financeErrorMessage(t, err));
    } finally {
      setParsing(false);
    }
  };

  const handleCommit = async () => {
    if (!file || !preview || committing) return;
    if (!autoCreateAccount && !accountId) {
      setError(t("finance.errors.code.ACCOUNT_REQUIRED"));
      return;
    }
    if (preview.statementReconciliation && !preview.statementReconciliation.passed) {
      setError(t("finance.errors.code.RECONCILIATION_FAILED"));
      return;
    }
    setCommitting(true);
    setError(null);
    try {
      const res = await financeApi.commitImport(file, {
        source: preview.source,
        accountId: autoCreateAccount ? undefined : accountId,
        autoCreateAccount,
        accountName: autoCreateAccount ? newAccountName.trim() || preview.accountLabel : undefined,
      });
      toast.success(
        t("finance.imports.committedToast", {
          count: res.summary.importCount,
          dup: res.summary.duplicateCount,
        }),
      );
      await reloadMeta();
      notifyChanged();
      setFile(null);
      setPreview(null);
      setTab("history");
      void loadBatches();
    } catch (err) {
      setError(financeErrorMessage(t, err));
    } finally {
      setCommitting(false);
    }
  };

  const handleDownloadRaw = async (batch: FinanceImportBatch) => {
    try {
      const blob = await financeApi.downloadImportRaw(batch.id);
      downloadBlob(blob, batch.filename);
    } catch (err) {
      toast.error(financeErrorMessage(t, err));
    }
  };

  const handleRevert = async (batch: FinanceImportBatch) => {
    const ok = await confirm({
      title: t("finance.imports.revert"),
      description: t("finance.imports.revertConfirm", {
        filename: batch.filename,
        count: batch.importedCount,
      }),
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await financeApi.revertImportBatch(batch.id);
      toast.success(t("finance.imports.revertedToast", { count: res.revertedTransactionCount }));
      await reloadMeta();
      notifyChanged();
      void loadBatches();
    } catch (err) {
      toast.error(financeErrorMessage(t, err));
    }
  };

  const filteredRows: FinanceImportPreviewRow[] = useMemo(() => {
    if (!preview) return [];
    if (rowFilter === "all") return preview.rows;
    if (rowFilter === "import") {
      return preview.rows.filter((r) => r.action === "import" || r.action === "refund_offset");
    }
    return preview.rows.filter((r) => r.action === rowFilter);
  }, [preview, rowFilter]);

  const reconcileFailed = Boolean(preview?.statementReconciliation && !preview.statementReconciliation.passed);

  const sourceLabel = (src: string) =>
    t(`finance.imports.source.${src}`, { defaultValue: src || t("finance.imports.source.generic") });

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={t("finance.imports.title")}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("finance.common.close")}
          </Button>
          {tab === "import" && preview && (
            <Button
              size="sm"
              disabled={committing || reconcileFailed || preview.summary.importCount === 0}
              onClick={() => void handleCommit()}
            >
              {committing
                ? t("finance.imports.committing")
                : reconcileFailed
                  ? t("finance.imports.reconcile.blockedButton")
                  : preview.summary.importCount === 0
                    ? t("finance.imports.nothingToImport")
                    : t("finance.imports.commit", { count: preview.summary.importCount })}
            </Button>
          )}
        </>
      )}
    >
      <div className="space-y-4">
        <Segmented<DialogTab>
          ariaLabel={t("finance.imports.title")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "import", label: t("finance.imports.tabImport") },
            { value: "history", label: t("finance.imports.tabHistory") },
          ]}
        />

        {tab === "import" && (
          <div className="space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx,.txt,.pdf,.zip"
              className="hidden"
              onChange={(event) => {
                const chosen = event.target.files?.[0] ?? null;
                void handleSelectFile(chosen);
                event.target.value = "";
              }}
            />

            <div
              onDragOver={(event) => { event.preventDefault(); }}
              onDrop={(event) => {
                event.preventDefault();
                const dropped = event.dataTransfer.files?.[0] ?? null;
                void handleSelectFile(dropped);
              }}
              className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-app-border bg-app-surface/70 px-4 py-6 text-center transition-colors hover:border-accent-primary/50"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
                {file ? <FileSpreadsheet size={20} /> : <Upload size={20} />}
              </div>
              <p className="text-xs text-tx-secondary">
                {file ? `${file.name} (${(file.size / 1024).toFixed(1)} KB)` : t("finance.imports.dropHint")}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                disabled={parsing}
                onClick={() => fileInputRef.current?.click()}
              >
                {parsing
                  ? t("finance.imports.parsing")
                  : file
                    ? t("finance.imports.reselectFile")
                    : t("finance.imports.selectFile")}
              </Button>
            </div>

            {error && (
              <div role="alert" className="flex items-start gap-2 rounded-xl border border-accent-danger/30 bg-accent-danger/10 px-3 py-2 text-xs text-accent-danger">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {preview && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-full bg-accent-primary/12 px-2.5 py-0.5 font-medium text-accent-primary">
                    {sourceLabel(preview.source)}
                  </span>
                  <span className="rounded-full bg-app-hover px-2.5 py-0.5 font-mono text-[11px] uppercase text-tx-secondary">
                    {preview.encoding}
                  </span>
                  {preview.accountRef && (
                    <span className="rounded-full bg-app-hover px-2.5 py-0.5 text-tx-secondary">
                      {preview.accountRef}
                    </span>
                  )}
                </div>

                {preview.duplicateFileBatchId && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                    <span>{t("finance.imports.duplicateFileWarn")}</span>
                  </div>
                )}

                {preview.statementReconciliation && (
                  <div
                    className={cn(
                      "space-y-2 rounded-2xl border px-3.5 py-2.5 text-xs",
                      preview.statementReconciliation.passed
                        ? "border-emerald-500/30 bg-emerald-500/8 text-emerald-800 dark:text-emerald-200"
                        : "border-accent-danger/40 bg-accent-danger/10 text-accent-danger",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        {preview.statementReconciliation.passed ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                        {t("finance.imports.reconcile.title")} ·{" "}
                        {preview.statementReconciliation.passed
                          ? t("finance.imports.reconcile.passed")
                          : t("finance.imports.reconcile.failed")}
                      </span>
                      <span className="text-[11px] opacity-80">
                        {preview.statementReconciliation.cardAccountType} ·{" "}
                        {t("finance.imports.reconcile.months", { count: preview.statementReconciliation.statementCount })}
                      </span>
                    </div>
                    <p className="text-[11px] opacity-90">
                      {t("finance.imports.reconcile.matchedRefunds", {
                        matched: preview.statementReconciliation.matchedRefundCount,
                        unmatched: preview.statementReconciliation.unmatchedRefundCount,
                        repayments: preview.statementReconciliation.repaymentCount,
                      })}
                    </p>
                    {preview.statementReconciliation.suggestedInitialBalanceCents !== null &&
                      preview.statementReconciliation.suggestedInitialBalanceCents !== 0 && (
                        <p className="text-[11px] opacity-90">
                          {t("finance.imports.reconcile.initBalanceHint", {
                            amount: format(preview.statementReconciliation.suggestedInitialBalanceCents, true),
                          })}
                        </p>
                      )}
                    <div className="space-y-1 text-[11px] font-mono opacity-90">
                      {preview.statementReconciliation.statements.slice(0, 6).map((st) => {
                        const diff = st.recursiveDiffCents ?? st.intraDiffCents;
                        return (
                          <div key={st.stmtMonth} className="flex flex-wrap items-center justify-between gap-2">
                            <span>
                              {t("finance.imports.reconcile.formulaSummary", {
                                month: st.stmtMonth,
                                bf: format(st.balanceBfCents),
                                pay: format(st.parsedPaymentsCents),
                                charges: format(st.parsedChargesCents),
                                refunds: format(st.parsedRefundsCents),
                                computed: format(st.recursiveExpectedNewBalanceCents ?? st.computedNewBalanceCents),
                                actual: format(st.newBalanceCents),
                              })}
                            </span>
                            {diff !== 0 && (
                              <span className="font-semibold">
                                {t("finance.imports.reconcile.diffLabel", { diff: format(diff, true) })}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {preview.statementReconciliation.errors.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-4 text-[11px]">
                        {preview.statementReconciliation.errors.map((err, idx) => (
                          <li key={idx}>{err}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                <div className="space-y-2 rounded-2xl border border-app-border/70 bg-app-surface/60 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-tx-secondary">{t("finance.imports.account")}</span>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-tx-secondary">
                      <input
                        type="checkbox"
                        checked={autoCreateAccount}
                        onChange={(event) => setAutoCreateAccount(event.target.checked)}
                        className="rounded border-app-border"
                      />
                      <span>{t("finance.imports.autoCreateAccount")}</span>
                    </label>
                  </div>

                  {autoCreateAccount ? (
                    <Field label={t("finance.imports.newAccountName")}>
                      <input
                        type="text"
                        value={newAccountName}
                        onChange={(event) => setNewAccountName(event.target.value)}
                        placeholder={preview.accountLabel}
                        className={inputClass}
                      />
                    </Field>
                  ) : (
                    <AccountSelect
                      accounts={activeAccounts}
                      value={accountId}
                      onChange={setAccountId}
                      label={t("finance.imports.account")}
                      emptyLabel={t("finance.common.none")}
                      showLabel={false}
                    />
                  )}

                  {preview.accountRef && (
                    <p className="text-[11px] text-tx-tertiary">
                      {preview.suggestedAccountId
                        ? t("finance.imports.accountBoundHint", { ref: preview.accountRef })
                        : t("finance.imports.accountDetectedHint", { ref: preview.accountRef })}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      { key: "import", count: preview.summary.importCount, tone: "text-emerald-600 dark:text-emerald-400" },
                      { key: "duplicate", count: preview.summary.duplicateCount, tone: "text-amber-600 dark:text-amber-400" },
                      { key: "neutral", count: preview.summary.neutralCount, tone: "text-tx-secondary" },
                      { key: "invalid", count: preview.summary.invalidCount, tone: "text-accent-danger" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setRowFilter(rowFilter === item.key ? "all" : item.key)}
                      className={cn(
                        "rounded-2xl border px-3 py-2 text-left transition-colors",
                        rowFilter === item.key
                          ? "border-accent-primary bg-accent-primary/8"
                          : "border-app-border/70 bg-app-surface/70 hover:bg-app-hover/60",
                      )}
                    >
                      <div className="text-[11px] text-tx-tertiary">{t(`finance.imports.summary.${item.key}`)}</div>
                      <div className={cn("mt-0.5 text-lg font-semibold tabular-nums", item.tone)}>{item.count}</div>
                    </button>
                  ))}
                </div>

                {preview.summary.importCount > 0 && (
                  <div className="flex flex-wrap items-center gap-3 text-xs text-tx-secondary tabular-nums">
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                      <CheckCircle2 size={13} />
                      {t("finance.overview.income")}: {format(preview.summary.incomeCents)}
                    </span>
                    <span>
                      {t("finance.overview.expense")}: {format(preview.summary.expenseCents)}
                    </span>
                  </div>
                )}

                <div className="overflow-hidden rounded-2xl border border-app-border/70">
                  <div className="max-h-64 overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-app-hover/95 text-[11px] text-tx-tertiary">
                        <tr>
                          <th className="px-2.5 py-2">{t("finance.dialog.date")}</th>
                          <th className="px-2.5 py-2">{t("finance.dialog.note")}</th>
                          <th className="px-2.5 py-2 text-right">{t("finance.dialog.amount")}</th>
                          <th className="px-2.5 py-2 text-right">{t("finance.subscriptions.fields.status")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-app-border/50">
                        {filteredRows.map((row) => (
                          <tr key={row.rowIndex} className="hover:bg-app-hover/40">
                            <td className="whitespace-nowrap px-2.5 py-1.5 font-mono text-[11px] text-tx-secondary">
                              {row.occurredOn ?? "-"}
                            </td>
                            <td className="max-w-[260px] px-2.5 py-1.5">
                              <div className="truncate font-medium text-tx-primary">
                                {row.payee || row.note || "-"}
                              </div>
                              {row.payee && row.note && (
                                <div className="truncate text-[11px] text-tx-tertiary">{row.note}</div>
                              )}
                            </td>
                            <td
                              className={cn(
                                "whitespace-nowrap px-2.5 py-1.5 text-right font-medium tabular-nums",
                                row.type === "income" || row.type === "adjustment"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-tx-primary",
                              )}
                            >
                              {row.amountCents > 0
                                ? format(
                                    row.type === "income" || row.type === "adjustment"
                                      ? row.amountCents
                                      : -row.amountCents,
                                    true,
                                  )
                                : "-"}
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
                              <span
                                className={cn(
                                  "inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium",
                                  row.action === "import" && "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
                                  row.action === "refund_offset" && "bg-sky-500/12 text-sky-700 dark:text-sky-300",
                                  row.action === "duplicate" && "bg-amber-500/12 text-amber-700 dark:text-amber-300",
                                  row.action === "neutral" && "bg-app-hover text-tx-tertiary",
                                  row.action === "invalid" && "bg-accent-danger/12 text-accent-danger",
                                )}
                                title={row.reason ?? undefined}
                              >
                                {t(`finance.imports.action.${row.action}`)}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {preview.previewTruncated && (
                  <p className="text-[11px] text-tx-tertiary">
                    {t("finance.imports.truncatedHint", {
                      shown: preview.rows.length,
                      total: preview.summary.totalRows,
                    })}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {tab === "history" && (
          <div className="space-y-2.5">
            {loadingBatches && <p className="py-6 text-center text-xs text-tx-tertiary">{t("finance.common.loading")}</p>}
            {!loadingBatches && batches && batches.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-2 py-8 text-xs text-tx-tertiary">
                <History size={20} />
                <span>{t("finance.imports.historyEmpty")}</span>
              </div>
            )}
            {!loadingBatches && batches && batches.map((batch) => (
              <div
                key={batch.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-app-border/70 bg-app-surface/75 px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-accent-primary/12 px-2 py-0.5 text-[10px] font-medium text-accent-primary">
                      {sourceLabel(batch.source)}
                    </span>
                    <span className="truncate text-xs font-medium text-tx-primary">{batch.filename}</span>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[10px] font-medium",
                        batch.status === "committed"
                          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                          : "bg-app-hover text-tx-tertiary",
                      )}
                    >
                      {batch.status === "committed"
                        ? t("finance.imports.statusCommitted")
                        : t("finance.imports.statusReverted")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-tx-tertiary">
                    {batch.accountName && <span>{batch.accountName}</span>}
                    <span>
                      {t("finance.imports.batchStats", {
                        imported: batch.importedCount,
                        dup: batch.skippedDuplicateCount,
                        neutral: batch.skippedNeutralCount,
                      })}
                    </span>
                    <span className="font-mono">{batch.createdAt.slice(0, 16).replace("T", " ")}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {batch.hasRawFile && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1 rounded-full px-2.5 text-[11px]"
                      onClick={() => void handleDownloadRaw(batch)}
                    >
                      <Download size={12} />
                      {t("finance.imports.downloadRaw")}
                    </Button>
                  )}
                  {batch.status === "committed" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1 rounded-full px-2.5 text-[11px] text-accent-danger hover:bg-accent-danger/10"
                      onClick={() => void handleRevert(batch)}
                    >
                      <RotateCcw size={12} />
                      {t("finance.imports.revert")}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
