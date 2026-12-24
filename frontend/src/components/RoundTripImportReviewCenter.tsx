import { useTranslation } from "react-i18next";
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { formatAppDateTime } from "@/lib/dateTime";
import {
  AlertTriangle,
  ArrowRight,
  Copy,
  FileArchive,
  FileText,
  FolderInput,
  FolderPlus,
  FolderTree,
  Hash,
  Loader2,
  PackageCheck,
  Paperclip,
  PencilLine,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Tags,
  X,
} from "lucide-react";
import {
  resolveRoundTripImportReview,
  subscribeRoundTripImportReviews,
  type RoundTripImportConflictAction,
  type RoundTripImportReviewRequest,
  type RoundTripImportStrategy,
  type RoundTripPackagePreview,
} from "@/lib/roundTripImportReview";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

function formatDate(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return formatAppDateTime(date, undefined, value);
}

function count(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function RoundTripImportReviewDialog({ request }: { request: RoundTripImportReviewRequest }) {
  const { t } = useTranslation();
  const [strategy, setStrategy] = useState<RoundTripImportStrategy>(request.initialStrategy);
  const [previews, setPreviews] = useState<Partial<Record<RoundTripImportStrategy, RoundTripPackagePreview>>>(() => ({
    [request.initialStrategy]: request.preview,
  }));
  const [loadingStrategy, setLoadingStrategy] = useState<RoundTripImportStrategy | null>(null);
  const [loadError, setLoadError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const preview = previews[strategy] || request.preview;
  const pkg = preview.package || {};
  const counts = pkg.counts || preview.counts || {};
  const actionCounts = preview.counts || {};
  const formats = pkg.formatStats || {};
  const conflicts = preview.conflicts || [];
  const warnings = preview.warnings || [];
  const errors = [...(preview.errors || []), ...(loadError ? [loadError] : [])];
  const canChooseStrategy = typeof request.loadPreview === "function";
  const syncAvailability = request.preview.package?.sync;
  const syncEnabled = syncAvailability?.available === true;

  const copy = {
    title: t("roundTripReviewUi.importPreflightReport"),
    subtitle: t("roundTripReviewUi.chooseAnImportModeAnd"),
    packageFile: t("roundTripReviewUi.package"),
    target: t("roundTripReviewUi.importTarget"),
    exportedAt: t("roundTripReviewUi.exportTime"),
    protocol: t("roundTripReviewUi.protocol"),
    sourceInstance: t("roundTripReviewUi.sourceInstance"),
    notebooks: t("importBatchUi.folders"),
    notes: t("importBatchUi.notes"),
    tags: t("importBatchUi.tags"),
    attachments: t("importBatchUi.attachments"),
    formatTitle: t("roundTripReviewUi.contentFormat"),
    markdown: "Markdown",
    richText: t("obsidianUi.richText"),
    html: "HTML",
    strategyTitle: t("roundTripReviewUi.importMode"),
    copyTitle: t("importBatchUi.copy"),
    copyBadge: t("systemTransferUi.recommended"),
    copyDesc: t("roundTripReviewUi.existingContentIsUnchangedConflicting"),
    mergeTitle: t("roundTripReviewUi.mergeIntoExistingFolders"),
    mergeDesc: t("roundTripReviewUi.mergeMatchingFoldersHierarchicallyExisting"),
    syncTitle: t("importBatchUi.sync"),
    syncDesc: t("roundTripReviewUi.useStableMappingsFromFirst"),
    syncUnavailable: syncAvailability?.reason || t("roundTripReviewUi.thisPackageOrTargetWorkspace"),
    linkedResources: t("roundTripReviewUi.linkedResources"),
    planTitle: strategy === "sync" ? t("roundTripReviewUi.incrementalSyncPlan") : strategy === "merge" ? t("roundTripReviewUi.mergeAndRenamePlan") : t("roundTripReviewUi.folderRenamePlan"),
    copyPlanDesc: t("roundTripReviewUi.renameOnlyTheHighestConflicting"),
    mergePlanDesc: t("roundTripReviewUi.matchingFoldersAreReusedIncoming"),
    syncPlanDesc: t("roundTripReviewUi.keepLocalEditsWhenBoth"),
    noPlan: strategy === "sync" ? t("roundTripReviewUi.noResourcesNeedCreationUpdates") : strategy === "merge" ? t("roundTripReviewUi.nothingNeedsMergingOrRenaming") : t("roundTripReviewUi.noMatchingRootFoldersFound"),
    mergeDirectory: t("roundTripReviewUi.reuseFolder"),
    renameRoot: t("roundTripReviewUi.renameRootFolder"),
    renameNote: t("roundTripReviewUi.renameNote"),
    syncCreateDirectory: t("roundTripReviewUi.createFolder"),
    syncUpdateDirectory: t("roundTripReviewUi.updateFolder"),
    syncCreateNote: t("roundTripReviewUi.createNote"),
    syncUpdateNote: t("roundTripReviewUi.updateNote"),
    syncLocalConflict: t("roundTripReviewUi.keepLocal"),
    syncReplaceAttachment: t("roundTripReviewUi.replaceAttachment"),
    actionSummary: t("roundTripReviewUi.actionSummary"),
    createdDirectories: t("roundTripReviewUi.newFolders"),
    mergedDirectories: t("roundTripReviewUi.reuseFolder"),
    renamedNotes: t("roundTripReviewUi.renamedNotes"),
    createdNotes: t("roundTripReviewUi.createNote"),
    updatedDirectories: t("roundTripReviewUi.updateFolder"),
    updatedNotes: t("roundTripReviewUi.updateNote"),
    unchangedNotes: t("roundTripReviewUi.unchanged"),
    localConflicts: t("roundTripReviewUi.localConflicts"),
    recreatedResources: t("roundTripReviewUi.recreateResources"),
    warningsTitle: t("roundTripReviewUi.needsAttention"),
    noWarnings: t("roundTripReviewUi.noMissingAttachmentsValidationFailures"),
    safetyTitle: t("roundTripReviewUi.importSafetyPolicy"),
    copySafety: t("roundTripReviewUi.createAnIndependentCopyWithout"),
    mergeSafety: t("roundTripReviewUi.onlyMatchingSiblingFoldersAre"),
    syncSafety: t("roundTripReviewUi.updateOnlyStablyMappedResources"),
    safetyB: strategy === "sync" ? t("roundTripReviewUi.keepTheLocalVersionWhen") : t("roundTripReviewUi.assignNewAttachmentIdsAnd"),
    safetyC: strategy === "sync" ? t("roundTripReviewUi.syncDoesNotDeleteTarget") : t("roundTripReviewUi.anyFailureRollsBackThe"),
    safetyD: t("roundTripReviewUi.anyFailureRollsBackThe"),
    cancel: t("aiMemory.cancel"),
    confirm: strategy === "sync" ? t("roundTripReviewUi.confirmSafeSync") : strategy === "merge" ? t("roundTripReviewUi.confirmMergeImport") : t("roundTripReviewUi.confirmIndependentCopy"),
    currentSpace: t("roundTripReviewUi.currentImportWorkspace"),
    packageKindMarkdown: t("importBatchUi.markdownPackage"),
    packageKindNowen: t("importBatchUi.losslessPackage"),
    loadingPlan: t("roundTripReviewUi.recalculatingImportPlan"),
    loadFailed: t("roundTripReviewUi.unableToGeneratePreflightResults"),
  };

  const packageKind = pkg.packageKind === "markdown" ? copy.packageKindMarkdown : copy.packageKindNowen;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || submitting || loadingStrategy) return;
      event.preventDefault();
      resolveRoundTripImportReview(request.id, { accepted: false });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [loadingStrategy, request.id, submitting]);

  const chooseStrategy = async (next: RoundTripImportStrategy) => {
    if (next === "sync" && !syncEnabled) return;
    if (next === strategy || submitting || loadingStrategy) return;
    setStrategy(next);
    setLoadError("");
    if (previews[next] || !request.loadPreview) return;
    setLoadingStrategy(next);
    try {
      const loaded = await request.loadPreview(next);
      setPreviews((current) => ({ ...current, [next]: loaded }));
    } catch (error) {
      setLoadError(`${copy.loadFailed}：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setLoadingStrategy(null);
    }
  };

  const decide = (accepted: boolean) => {
    if (submitting || loadingStrategy) return;
    setSubmitting(true);
    resolveRoundTripImportReview(
      request.id,
      accepted ? { accepted: true, strategy } : { accepted: false },
    );
  };

  const actionLabel = (action?: RoundTripImportConflictAction): string => {
    if (action === "merge-directory") return copy.mergeDirectory;
    if (action === "rename-note") return copy.renameNote;
    if (action === "sync-create-directory") return copy.syncCreateDirectory;
    if (action === "sync-update-directory") return copy.syncUpdateDirectory;
    if (action === "sync-create-note") return copy.syncCreateNote;
    if (action === "sync-update-note") return copy.syncUpdateNote;
    if (action === "sync-local-conflict") return copy.syncLocalConflict;
    if (action === "sync-replace-attachment") return copy.syncReplaceAttachment;
    return copy.renameRoot;
  };

  const stats = [
    { label: copy.notebooks, value: count(counts.notebooks), icon: FolderTree },
    { label: copy.notes, value: count(counts.notes), icon: FileText },
    { label: copy.tags, value: count(counts.tags), icon: Tags },
    { label: copy.attachments, value: count(counts.attachments), icon: Paperclip },
  ];

  const strategyClass = strategy === "sync"
    ? "bg-blue-600 hover:bg-blue-700"
    : strategy === "merge"
      ? "bg-violet-600 hover:bg-violet-700"
      : "bg-emerald-600 hover:bg-emerald-700";

  return createPortal(
    <div className="fixed inset-0 z-[12000] flex items-end justify-center bg-black/45 backdrop-blur-[1px] sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="round-trip-import-review-title">
      <MobileBackClose onBack={() => { if (!submitting && !loadingStrategy) resolveRoundTripImportReview(request.id, { accepted: false }); }} />
      <div className="flex max-h-[calc(100dvh-0.75rem)] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900 sm:max-h-[min(92dvh,880px)] sm:rounded-2xl">
        <header className="flex items-start gap-3 border-b border-zinc-200 px-4 py-4 dark:border-zinc-800 sm:px-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400"><PackageCheck size={21} /></span>
          <div className="min-w-0 flex-1">
            <h2 id="round-trip-import-review-title" className="text-base font-bold text-zinc-900 dark:text-zinc-100">{copy.title}</h2>
            <p className="mt-0.5 text-xs leading-5 text-zinc-500 dark:text-zinc-400">{copy.subtitle}</p>
          </div>
          <button type="button" onClick={() => decide(false)} disabled={submitting || !!loadingStrategy} className="rounded-lg p-2 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-50 dark:hover:bg-zinc-800 dark:hover:text-zinc-200" aria-label={copy.cancel}><X size={18} /></button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
          <section className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/35">
            <div className="grid gap-2 text-xs sm:grid-cols-2">
              <div className="flex min-w-0 items-center gap-2"><FileArchive size={14} className="shrink-0 text-zinc-400" /><span className="shrink-0 text-zinc-500 dark:text-zinc-400">{copy.packageFile}</span><span className="truncate font-medium text-zinc-800 dark:text-zinc-200" title={request.fileName}>{request.fileName}</span></div>
              <div className="flex min-w-0 items-center gap-2"><ShieldCheck size={14} className="shrink-0 text-zinc-400" /><span className="shrink-0 text-zinc-500 dark:text-zinc-400">{copy.target}</span><span className="truncate font-medium text-zinc-800 dark:text-zinc-200">{request.targetLabel || copy.currentSpace}</span></div>
              <div className="flex min-w-0 items-center gap-2"><Hash size={14} className="shrink-0 text-zinc-400" /><span className="shrink-0 text-zinc-500 dark:text-zinc-400">{copy.protocol}</span><span className="font-medium text-zinc-800 dark:text-zinc-200">{packageKind} · v{pkg.formatVersion || "?"}{pkg.schemaVersion ? ` · schema ${pkg.schemaVersion}` : ""}</span></div>
              <div className="flex min-w-0 items-center gap-2"><span className="shrink-0 text-zinc-500 dark:text-zinc-400">{copy.exportedAt}</span><span className="truncate font-medium text-zinc-800 dark:text-zinc-200">{formatDate(pkg.exportedAt)}</span></div>
              {pkg.sourceInstanceId && <div className="flex min-w-0 items-center gap-2 sm:col-span-2"><RefreshCw size={14} className="shrink-0 text-zinc-400" /><span className="shrink-0 text-zinc-500 dark:text-zinc-400">{copy.sourceInstance}</span><code className="truncate text-[11px] text-zinc-700 dark:text-zinc-300">{pkg.sourceInstanceId}</code></div>}
            </div>
          </section>

          {canChooseStrategy && (
            <section>
              <h3 className="mb-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200">{copy.strategyTitle}</h3>
              <div className="grid gap-2 lg:grid-cols-3">
                <button type="button" onClick={() => void chooseStrategy("copy")} disabled={submitting || !!loadingStrategy} className={`rounded-xl border p-3 text-left transition-colors ${strategy === "copy" ? "border-emerald-400 bg-emerald-50/70 ring-2 ring-emerald-500/10 dark:border-emerald-700 dark:bg-emerald-500/10" : "border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700"}`}>
                  <div className="flex items-center gap-2"><Copy size={17} className="text-emerald-600 dark:text-emerald-400" /><span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{copy.copyTitle}</span><span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">{copy.copyBadge}</span></div>
                  <p className="mt-1.5 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{copy.copyDesc}</p>
                </button>
                <button type="button" onClick={() => void chooseStrategy("merge")} disabled={submitting || !!loadingStrategy} className={`rounded-xl border p-3 text-left transition-colors ${strategy === "merge" ? "border-violet-400 bg-violet-50/70 ring-2 ring-violet-500/10 dark:border-violet-700 dark:bg-violet-500/10" : "border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700"}`}>
                  <div className="flex items-center gap-2"><FolderInput size={17} className="text-violet-600 dark:text-violet-400" /><span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{copy.mergeTitle}</span>{loadingStrategy === "merge" && <Loader2 size={14} className="animate-spin text-violet-500" />}</div>
                  <p className="mt-1.5 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{copy.mergeDesc}</p>
                </button>
                <button type="button" onClick={() => void chooseStrategy("sync")} disabled={submitting || !!loadingStrategy || !syncEnabled} className={`rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${strategy === "sync" ? "border-blue-400 bg-blue-50/70 ring-2 ring-blue-500/10 dark:border-blue-700 dark:bg-blue-500/10" : "border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700"}`}>
                  <div className="flex items-center gap-2"><RefreshCw size={17} className="text-blue-600 dark:text-blue-400" /><span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{copy.syncTitle}</span>{loadingStrategy === "sync" && <Loader2 size={14} className="animate-spin text-blue-500" />}</div>
                  <p className="mt-1.5 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{copy.syncDesc}</p>
                  {syncEnabled ? <p className="mt-1 text-[10px] font-medium text-blue-600 dark:text-blue-300">{copy.linkedResources}：{count(syncAvailability?.linkedResources)}</p> : <p className="mt-1 text-[10px] leading-4 text-amber-600 dark:text-amber-300">{copy.syncUnavailable}</p>}
                </button>
              </div>
            </section>
          )}

          <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stats.map(({ label, value, icon: Icon }) => <div key={label} className="rounded-xl border border-zinc-200 px-3 py-3 dark:border-zinc-800"><div className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400"><Icon size={14} />{label}</div><div className="mt-1 text-xl font-bold tabular-nums text-zinc-900 dark:text-zinc-100">{value}</div></div>)}
          </section>

          <section className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">{copy.formatTitle}</h3>
            <div className="mt-2 flex flex-wrap gap-2 text-xs"><span className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-sky-700 dark:bg-sky-500/10 dark:text-sky-300">{copy.markdown} {count(formats.markdown)}</span><span className="rounded-lg bg-violet-50 px-2.5 py-1.5 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300">{copy.richText} {count(formats.richText)}</span><span className="rounded-lg bg-orange-50 px-2.5 py-1.5 text-orange-700 dark:bg-orange-500/10 dark:text-orange-300">{copy.html} {count(formats.html)}</span></div>
          </section>

          {strategy === "merge" && (
            <section className="rounded-xl border border-violet-200 bg-violet-50/45 p-3 dark:border-violet-900/45 dark:bg-violet-500/5">
              <h3 className="text-xs font-semibold text-violet-800 dark:text-violet-200">{copy.actionSummary}</h3>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center text-[11px]"><div className="rounded-lg bg-white/75 p-2 dark:bg-zinc-900/50"><div className="text-lg font-bold text-zinc-900 dark:text-zinc-100">{count(actionCounts.notebooks)}</div><div className="text-zinc-500">{copy.createdDirectories}</div></div><div className="rounded-lg bg-white/75 p-2 dark:bg-zinc-900/50"><div className="text-lg font-bold text-violet-700 dark:text-violet-300">{count(actionCounts.mergedNotebooks)}</div><div className="text-zinc-500">{copy.mergedDirectories}</div></div><div className="rounded-lg bg-white/75 p-2 dark:bg-zinc-900/50"><div className="text-lg font-bold text-amber-700 dark:text-amber-300">{count(actionCounts.renamedNotes)}</div><div className="text-zinc-500">{copy.renamedNotes}</div></div></div>
            </section>
          )}

          {strategy === "sync" && (
            <section className="rounded-xl border border-blue-200 bg-blue-50/45 p-3 dark:border-blue-900/45 dark:bg-blue-500/5">
              <h3 className="text-xs font-semibold text-blue-800 dark:text-blue-200">{copy.actionSummary}</h3>
              <div className="mt-2 grid grid-cols-2 gap-2 text-center text-[11px] sm:grid-cols-3 lg:grid-cols-6">
                {[
                  [copy.createdDirectories, actionCounts.notebooks, FolderPlus],
                  [copy.createdNotes, actionCounts.notes, FileText],
                  [copy.updatedDirectories, actionCounts.updatedNotebooks, FolderTree],
                  [copy.updatedNotes, actionCounts.updatedNotes, PencilLine],
                  [copy.unchangedNotes, actionCounts.unchangedNotes, ShieldCheck],
                  [copy.localConflicts, actionCounts.localConflicts, ShieldAlert],
                ].map(([label, value, Icon]) => {
                  const SummaryIcon = Icon as React.ComponentType<{ size?: number; className?: string }>;
                  return <div key={String(label)} className="rounded-lg bg-white/75 p-2 dark:bg-zinc-900/50"><SummaryIcon size={14} className="mx-auto mb-1 text-blue-500" /><div className="text-lg font-bold text-zinc-900 dark:text-zinc-100">{count(value)}</div><div className="text-zinc-500">{String(label)}</div></div>;
                })}
              </div>
              {count(actionCounts.recreatedResources) > 0 && <p className="mt-2 text-[11px] text-blue-700 dark:text-blue-300">{copy.recreatedResources}：{count(actionCounts.recreatedResources)}</p>}
            </section>
          )}

          <section className={`rounded-xl border p-3 ${conflicts.length > 0 ? "border-amber-200 bg-amber-50/45 dark:border-amber-900/50 dark:bg-amber-500/5" : "border-emerald-200 bg-emerald-50/45 dark:border-emerald-900/50 dark:bg-emerald-500/5"}`}>
            <div className="flex items-start gap-2">{conflicts.length > 0 ? <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" /> : <ShieldCheck size={16} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />}<div className="min-w-0 flex-1"><h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">{copy.planTitle} · {conflicts.length}</h3><p className="mt-1 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{conflicts.length > 0 ? (strategy === "sync" ? copy.syncPlanDesc : strategy === "merge" ? copy.mergePlanDesc : copy.copyPlanDesc) : copy.noPlan}</p>{conflicts.length > 0 && <div className="mt-2 max-h-52 space-y-1.5 overflow-y-auto pr-1">{conflicts.map((conflict, index) => <div key={`${conflict.sourceId || index}-${index}`} className="flex min-w-0 items-center gap-2 rounded-lg border border-amber-200/70 bg-white/75 px-2.5 py-2 text-xs dark:border-amber-900/45 dark:bg-zinc-900/60"><span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">{actionLabel(conflict.action)}</span><span className="min-w-0 flex-1 truncate text-zinc-700 dark:text-zinc-300" title={conflict.originalName || ""}>{conflict.originalName || "—"}</span>{conflict.importedName !== conflict.originalName && <><ArrowRight size={13} className="shrink-0 text-amber-500" /><span className="min-w-0 flex-1 truncate font-semibold text-amber-700 dark:text-amber-300" title={conflict.importedName || ""}>{conflict.importedName || "—"}</span></>}</div>)}</div>}</div></div>
          </section>

          <section className={`rounded-xl border p-3 ${warnings.length || errors.length ? "border-red-200 bg-red-50/40 dark:border-red-900/50 dark:bg-red-500/5" : "border-zinc-200 dark:border-zinc-800"}`}><h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">{copy.warningsTitle} · {warnings.length + errors.length}</h3>{warnings.length || errors.length ? <div className="mt-2 max-h-36 space-y-1 overflow-y-auto text-[11px] leading-5 text-red-700 dark:text-red-300">{errors.map((message, index) => <p key={`error-${index}`}>• {message}</p>)}{warnings.map((warning, index) => <p key={`${warning.type || "warning"}-${index}`}>• {warning.message || warning.type || "warning"}</p>)}</div> : <p className="mt-1 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{copy.noWarnings}</p>}</section>

          <section className="rounded-xl border border-blue-200 bg-blue-50/45 p-3 dark:border-blue-900/45 dark:bg-blue-500/5"><h3 className="flex items-center gap-1.5 text-xs font-semibold text-blue-800 dark:text-blue-200"><ShieldCheck size={15} />{copy.safetyTitle}</h3><div className="mt-2 space-y-1 text-[11px] leading-5 text-blue-700/90 dark:text-blue-300/90"><p>• {strategy === "sync" ? copy.syncSafety : strategy === "merge" ? copy.mergeSafety : copy.copySafety}</p><p>• {copy.safetyB}</p><p>• {copy.safetyC}</p>{strategy === "sync" && <p>• {copy.safetyD}</p>}</div></section>
        </div>

        <footer className="flex shrink-0 gap-2 border-t border-zinc-200 px-4 pt-3 pb-[max(0.9rem,env(safe-area-inset-bottom))] dark:border-zinc-800 sm:justify-end sm:px-5 sm:pb-4">
          <button type="button" onClick={() => decide(false)} disabled={submitting || !!loadingStrategy} className="flex-1 rounded-lg border border-zinc-300 px-4 py-2.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 sm:flex-none">{copy.cancel}</button>
          <button type="button" onClick={() => decide(true)} disabled={submitting || !!loadingStrategy || errors.length > 0} className={`flex flex-1 items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none ${strategyClass}`}>{submitting || loadingStrategy ? <Loader2 size={16} className="mr-2 animate-spin" /> : strategy === "sync" ? <RefreshCw size={16} className="mr-2" /> : strategy === "merge" ? <FolderInput size={16} className="mr-2" /> : <PackageCheck size={16} className="mr-2" />}{loadingStrategy ? copy.loadingPlan : copy.confirm}</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

export default function RoundTripImportReviewCenter() {
  const [requests, setRequests] = useState<RoundTripImportReviewRequest[]>([]);
  useEffect(() => subscribeRoundTripImportReviews(setRequests), []);
  const current = requests[0];
  if (!current || typeof document === "undefined") return null;
  return <RoundTripImportReviewDialog key={current.id} request={current} />;
}
