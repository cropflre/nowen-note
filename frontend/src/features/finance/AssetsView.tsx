import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Box, ChevronRight, Download, FileText, MapPin, Pencil, Plus, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { overlayMotion } from "@/lib/motion";
import { pushNoteAppPath } from "@/lib/noteDeepLink";
import { useAppActions } from "@/store/AppContext";
import { financeApi } from "./financeApi";
import { categoryPathLabel } from "./financeCategoryTree";
import { ASSET_STATUSES, type FinanceAsset, type FinanceAssetDetail, type FinanceAssetStatus } from "./financeTypes";
import { Card, EmptyState, Money, Segmented, categoryLabel, financeErrorMessage, inputClass, useFinance, useMoneyFormatter } from "./financeUi";
import AssetDialog from "./AssetDialog";
import SellAssetDialog from "./SellAssetDialog";
import { TransactionRow, downloadBlob } from "./TransactionsView";

const STATUS_TONE: Record<FinanceAssetStatus, { pill: string; dot: string }> = {
  active: {
    pill: "bg-emerald-500/12 text-emerald-700 ring-1 ring-emerald-500/20 dark:text-emerald-300",
    dot: "bg-emerald-500 motion-safe:animate-pulse",
  },
  idle: {
    pill: "bg-amber-500/12 text-amber-700 ring-1 ring-amber-500/20 dark:text-amber-300",
    dot: "bg-amber-500",
  },
  sold: {
    pill: "bg-sky-500/12 text-sky-700 ring-1 ring-sky-500/20 dark:text-sky-300",
    dot: "bg-sky-500",
  },
  retired: {
    pill: "bg-app-hover text-tx-tertiary ring-1 ring-app-border/70",
    dot: "bg-tx-tertiary/60",
  },
};

export function StatusChip({ status }: { status: FinanceAssetStatus }) {
  const { t } = useTranslation();
  const tone = STATUS_TONE[status];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium", tone.pill)}>
      <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", tone.dot)} />
      {t(`finance.status.${status}`)}
    </span>
  );
}

function AssetCard({ item, index, onOpen }: { item: FinanceAsset; index: number; onOpen: () => void }) {
  const { t } = useTranslation();
  const format = useMoneyFormatter();
  const reduced = useReducedMotion();
  const progress = item.metrics.targetProgress;
  const catName = categoryLabel(t, "asset", item.categorySystemKey, item.categoryName);

  return (
    <motion.button
      type="button"
      onClick={onOpen}
      initial={reduced ? { opacity: 1 } : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: reduced ? 0 : Math.min(index * 0.04, 0.2), duration: 0.24 }}
      whileHover={reduced ? undefined : { y: -3 }}
      whileTap={reduced ? undefined : { scale: 0.99 }}
      className="block w-full text-left"
    >
      <Card interactive className="group relative flex h-full flex-col justify-between gap-3.5 overflow-hidden p-5">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-10 -top-10 h-28 w-28 rounded-full bg-gradient-to-br from-amber-400/12 via-indigo-400/8 to-transparent blur-2xl transition-transform duration-300 group-hover:scale-125"
        />

        <div className="relative flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400/18 to-orange-500/15 text-sm font-bold text-amber-700 ring-1 ring-amber-400/25 transition-transform duration-200 group-hover:-rotate-6 group-hover:scale-105 dark:text-amber-300"
            >
              {catName.slice(0, 1)}
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-tx-primary">{item.name}</div>
              <div className="mt-0.5 truncate text-[11px] text-tx-tertiary">
                {catName} · {t("finance.overview.days", { count: item.metrics.holdingDays })}
              </div>
              {item.location && (
                <div className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-tx-tertiary">
                  <MapPin aria-hidden size={11} className="shrink-0" />
                  <span className="truncate">{item.location}</span>
                </div>
              )}
            </div>
          </div>
          <StatusChip status={item.status} />
        </div>

        <div className="relative grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-2xl bg-app-hover/65 px-3 py-2">
            <div className="text-[11px] text-tx-tertiary">{t("finance.assets.dailyCost")}</div>
            <div className="mt-0.5 truncate font-bold tabular-nums text-tx-primary">
              {t("finance.assets.perDay", { amount: format(item.metrics.dailyCostCents) })}
            </div>
          </div>
          <div className="rounded-2xl bg-app-hover/65 px-3 py-2">
            <div className="text-[11px] text-tx-tertiary">
              {item.status === "sold" ? t("finance.assets.soldPrice") : t("finance.assets.currentValue")}
            </div>
            <div className="mt-0.5 truncate">
              <Money cents={item.status === "sold" ? item.soldPriceCents ?? 0 : item.metrics.currentValueCents} className="font-bold text-tx-primary" />
            </div>
          </div>
        </div>

        {progress !== null && (
          <div className="relative space-y-1">
            <div className="flex items-center justify-between text-[10px] font-medium text-tx-tertiary">
              <span>{t("finance.assets.progress")}</span>
              <span className="tabular-nums text-accent-primary">{Math.round(progress * 100)}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-app-hover">
              <div
                className="h-full rounded-full bg-gradient-to-r from-accent-primary to-emerald-400"
                style={{ width: `${Math.min(100, progress * 100)}%` }}
              />
            </div>
          </div>
        )}
      </Card>
    </motion.button>
  );
}

function Metric({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-app-border/60 bg-app-hover/55 px-3.5 py-2.5">
      <div className="text-[11px] text-tx-tertiary">{label}</div>
      <div className="mt-0.5 truncate text-sm font-bold text-tx-primary">{children}</div>
    </div>
  );
}

function AssetDetailDrawer({ itemId, onClose }: { itemId: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { today, changeToken, notifyChanged } = useFinance();
  const actions = useAppActions();
  const format = useMoneyFormatter();
  const [detail, setDetail] = useState<FinanceAssetDetail | null>(null);
  const [editing, setEditing] = useState(false);
  const [selling, setSelling] = useState(false);

  useEffect(() => {
    if (!itemId) { setDetail(null); return; }
    let cancelled = false;
    financeApi.asset(itemId, today)
      .then((next) => { if (!cancelled) setDetail(next); })
      .catch((error) => { if (!cancelled) { toast.error(financeErrorMessage(t, error)); onClose(); } });
    return () => { cancelled = true; };
  }, [changeToken, itemId, onClose, t, today]);

  const setStatus = async (status: FinanceAssetStatus) => {
    if (!detail) return;
    try {
      await financeApi.updateAsset(detail.id, { status });
      notifyChanged();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  const remove = async () => {
    if (!detail) return;
    if (!(await confirm({ title: t("finance.common.delete"), description: t("finance.assets.deleteConfirm"), danger: true }))) return;
    try {
      await financeApi.deleteAsset(detail.id);
      toast.success(t("finance.common.deleted"));
      notifyChanged();
      onClose();
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  /** 与工作台卡片相同：切回笔记视图并走 /notes/:id 深链，由 NoteDeepLinkBridge 加载笔记。 */
  const openNote = (noteId: string) => {
    onClose();
    actions.setViewMode("all");
    pushNoteAppPath(noteId);
  };

  const warrantyExpired = detail?.warrantyUntil ? detail.warrantyUntil < today : false;
  const held = detail && (detail.status === "active" || detail.status === "idle");

  return createPortal(
    <AnimatePresence>
      {itemId && (
        <motion.div
          {...overlayMotion}
          className="fixed inset-0 z-[100] flex justify-end bg-black/35 backdrop-blur-[2px]"
          onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
        >
          <motion.aside
            initial={{ x: 36, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 36, opacity: 0 }}
            transition={{ type: "spring", stiffness: 360, damping: 32 }}
            role="dialog"
            aria-modal="true"
            aria-label={detail?.name ?? t("finance.common.loading")}
            className="flex h-full w-full max-w-md flex-col border-l border-app-border/80 bg-app-elevated shadow-2xl"
            style={{ paddingTop: "var(--safe-area-top, 0px)" }}
          >
            <div className="flex items-center gap-2 border-b border-app-border/70 px-5 py-3.5">
              <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-tx-primary">{detail?.name ?? t("finance.common.loading")}</h2>
              {detail && <StatusChip status={detail.status} />}
              <Button variant="ghost" size="sm" onClick={onClose} className="rounded-full">{t("finance.common.close")}</Button>
            </div>
            {detail ? (
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <div className="grid grid-cols-2 gap-2.5">
                  <Metric label={t("finance.assets.dailyCost")}>{t("finance.assets.perDay", { amount: format(detail.metrics.dailyCostCents) })}</Metric>
                  <Metric label={t("finance.assets.holdingDays")}>{t("finance.overview.days", { count: detail.metrics.holdingDays })}</Metric>
                  <Metric label={t("finance.assets.currentValue")}><Money cents={detail.metrics.currentValueCents} /></Metric>
                  <Metric label={t("finance.assets.totalCost")}><Money cents={detail.metrics.totalCostCents} /></Metric>
                  <Metric label={t("finance.assets.netCost")}><Money cents={detail.metrics.netCostCents} /></Metric>
                  {detail.status === "sold"
                    ? <Metric label={t("finance.assets.soldPrice")}><Money cents={detail.soldPriceCents ?? 0} /></Metric>
                    : <Metric label={t("finance.assets.valuationMode")}>{detail.valuationMode === "manual" ? t("finance.assets.manual") : t("finance.assets.depreciation")}</Metric>}
                </div>
                {detail.metrics.targetProgress !== null && (
                  <div className="space-y-1.5 rounded-2xl bg-app-hover/55 p-3">
                    <div className="flex justify-between text-xs text-tx-secondary">
                      <span className="font-medium">{t("finance.assets.progress")}</span>
                      <span className="font-semibold tabular-nums text-accent-primary">
                        {Math.round(detail.metrics.targetProgress * 100)}% · {detail.metrics.holdingDays}/{detail.targetDays}
                      </span>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-app-surface">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-accent-primary to-emerald-400"
                        style={{ width: `${Math.min(100, detail.metrics.targetProgress * 100)}%` }}
                      />
                    </div>
                  </div>
                )}
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 rounded-2xl border border-app-border/60 bg-app-surface/60 p-3.5 text-xs">
                  <dt className="text-tx-tertiary">{t("finance.dialog.assetCategory")}</dt>
                  <dd className="font-medium text-tx-primary">
                    {categoryPathLabel(t, "asset", detail.categoryPath, { systemKey: detail.categorySystemKey, name: detail.categoryName })}
                  </dd>
                  {detail.location && (
                    <>
                      <dt className="text-tx-tertiary">{t("finance.assets.location")}</dt>
                      <dd className="inline-flex min-w-0 items-center gap-1 text-tx-primary">
                        <MapPin aria-hidden size={12} className="shrink-0 text-tx-tertiary" />
                        <span className="truncate">{detail.location}</span>
                      </dd>
                    </>
                  )}
                  <dt className="text-tx-tertiary">{t("finance.assets.purchasedOn")}</dt>
                  <dd className="tabular-nums text-tx-primary">{detail.purchasedOn}</dd>
                  {detail.startedOn && <><dt className="text-tx-tertiary">{t("finance.assets.startedOn")}</dt><dd className="tabular-nums text-tx-primary">{detail.startedOn}</dd></>}
                  {detail.endedOn && <><dt className="text-tx-tertiary">{t("finance.assets.endedOn")}</dt><dd className="tabular-nums text-tx-primary">{detail.endedOn}</dd></>}
                  {detail.warrantyUntil && (
                    <>
                      <dt className="text-tx-tertiary">{t("finance.assets.warrantyUntil")}</dt>
                      <dd className={cn("inline-flex items-center gap-1 tabular-nums", warrantyExpired ? "text-accent-danger" : "text-tx-primary")}>
                        {warrantyExpired && <ShieldAlert size={12} />}{detail.warrantyUntil}{warrantyExpired && ` · ${t("finance.assets.warrantyExpired")}`}
                      </dd>
                    </>
                  )}
                </dl>
                {detail.note && <p className="whitespace-pre-wrap rounded-2xl bg-app-hover/60 px-3.5 py-2.5 text-xs text-tx-secondary">{detail.note}</p>}
                <div className="flex flex-wrap gap-2">
                  {detail.status !== "sold" && <Button size="sm" onClick={() => setSelling(true)} className="rounded-full">{t("finance.assets.sell")}</Button>}
                  {detail.status === "active" && <Button size="sm" variant="outline" onClick={() => void setStatus("idle")} className="rounded-full">{t("finance.assets.setIdle")}</Button>}
                  {(detail.status === "idle" || detail.status === "retired") && <Button size="sm" variant="outline" onClick={() => void setStatus("active")} className="rounded-full">{t("finance.assets.setActive")}</Button>}
                  {held && <Button size="sm" variant="outline" onClick={() => void setStatus("retired")} className="rounded-full">{t("finance.assets.retire")}</Button>}
                  <Button size="sm" variant="ghost" onClick={() => setEditing(true)} className="gap-1 rounded-full"><Pencil size={13} />{t("finance.common.edit")}</Button>
                  <Button size="sm" variant="ghost" onClick={() => void remove()} className="gap-1 rounded-full text-accent-danger"><Trash2 size={13} />{t("finance.common.delete")}</Button>
                </div>
                {detail.linkedNotes && detail.linkedNotes.length > 0 && (
                  <div>
                    <h3 className="mb-1.5 text-xs font-semibold text-tx-secondary">{t("finance.assets.linkedNotes")}</h3>
                    <ul className="space-y-0.5">
                      {detail.linkedNotes.map((note) => (
                        <li key={note.id}>
                          {note.status === "active" ? (
                            <button
                              type="button"
                              onClick={() => openNote(note.id)}
                              className="group/note flex min-h-9 w-full items-center gap-2 rounded-xl px-2 py-1 text-left text-xs transition-colors hover:bg-app-hover/70"
                            >
                              <FileText aria-hidden size={13} className="shrink-0 text-accent-primary" />
                              <span className="min-w-0 flex-1 truncate font-medium text-tx-primary">{note.title || t("finance.assets.noteUntitled")}</span>
                              <ChevronRight aria-hidden size={13} className="shrink-0 text-tx-tertiary transition-transform group-hover/note:translate-x-0.5" />
                            </button>
                          ) : (
                            // 回收站里或已无权访问的笔记只展示状态，不提供跳转。
                            <span className="flex min-h-9 items-center gap-2 rounded-xl px-2 py-1 text-xs text-tx-tertiary">
                              <FileText aria-hidden size={13} className="shrink-0" />
                              <span className="min-w-0 flex-1 truncate">
                                {note.status === "trashed" ? note.title || t("finance.assets.noteUntitled") : t("finance.assets.noteUnavailable")}
                              </span>
                              {note.status === "trashed" && (
                                <span className="shrink-0 rounded-full bg-app-hover px-1.5 py-0.5 text-[10px]">{t("finance.assets.noteTrashed")}</span>
                              )}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div>
                  <h3 className="mb-1.5 text-xs font-semibold text-tx-secondary">{t("finance.assets.linkedTransactions")}</h3>
                  {detail.transactions.length === 0
                    ? <p className="text-xs text-tx-tertiary">{t("finance.overview.noData")}</p>
                    : <ul className="space-y-0.5">{detail.transactions.map((tx) => <TransactionRow key={tx.id} tx={tx} />)}</ul>}
                </div>
              </div>
            ) : (
              <EmptyState text={t("finance.common.loading")} />
            )}
          </motion.aside>
          <AssetDialog open={editing} editing={detail} onClose={() => setEditing(false)} />
          <SellAssetDialog item={selling ? detail : null} onClose={() => setSelling(false)} />
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export default function AssetsView() {
  const { t, i18n } = useTranslation();
  const { today, changeToken } = useFinance();
  const [status, setStatus] = useState<FinanceAssetStatus | "all">("all");
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [location, setLocation] = useState("");
  const [locations, setLocations] = useState<string[]>([]);
  const [items, setItems] = useState<FinanceAsset[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const closeDetail = useCallback(() => setOpenId(null), []);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(keywordInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [keywordInput]);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    financeApi.assets({ status: status === "all" ? undefined : status, keyword: keyword || undefined, location: location || undefined, today })
      .then((next) => { if (!cancelled) setItems(next); })
      .catch((error) => { if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error)); });
    return () => { cancelled = true; };
  }, [changeToken, keyword, location, status, today]);

  useEffect(() => {
    let cancelled = false;
    financeApi.assetLocations()
      .then((next) => { if (!cancelled) setLocations(next); })
      .catch(() => { if (!cancelled) setLocations([]); });
    return () => { cancelled = true; };
  }, [changeToken]);
  // 当前筛选的地点即使已不在历史里（例如刚被改名）也保留为可选项。
  const locationOptions = [...new Set([location, ...locations].filter(Boolean))];

  const exportCsv = async () => {
    try {
      const blob = await financeApi.exportCsv("assets", {
        status: status === "all" ? undefined : status, keyword: keyword || undefined, location: location || undefined, today,
        lang: i18n.language.startsWith("zh") ? "zh-CN" : "en",
      });
      downloadBlob(blob, `nowen-finance-assets-${today}.csv`);
      toast.success(t("finance.transactions.exported"));
    } catch (error) {
      toast.error(financeErrorMessage(t, error));
    }
  };

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center gap-2.5 py-3">
        <Segmented<FinanceAssetStatus | "all">
          ariaLabel={t("finance.tabs.assets")}
          value={status}
          onChange={setStatus}
          options={[{ value: "all", label: t("finance.assets.all") }, ...ASSET_STATUSES.map((value) => ({ value, label: t(`finance.status.${value}`) }))]}
        />
        <input type="search" value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} placeholder={t("finance.assets.search")} className={cn(inputClass, "w-full sm:w-52")} />
        {locationOptions.length > 0 && (
          <select
            aria-label={t("finance.assets.locationFilter")}
            value={location}
            onChange={(event) => setLocation(event.target.value)}
            className={cn(inputClass, "w-full sm:w-40")}
          >
            <option value="">{t("finance.assets.allLocations")}</option>
            {locationOptions.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        )}
        <div className="flex-1" />
        <Button variant="outline" size="sm" onClick={() => void exportCsv()} className="gap-1.5 rounded-full">
          <Download size={14} />
          {t("finance.transactions.exportCsv")}
        </Button>
        <Button size="sm" onClick={() => setCreating(true)} className="gap-1.5 rounded-full">
          <Plus size={14} />
          {t("finance.assets.new")}
        </Button>
      </Card>

      {loadError && <p role="alert" className="text-sm text-accent-danger">{t("finance.errors.load", { message: loadError })}</p>}
      {items === null && !loadError && <EmptyState icon={<Box size={20} />} text={t("finance.common.loading")} />}
      {items !== null && items.length === 0 && (
        <EmptyState
          icon={<Sparkles size={20} />}
          text={t("finance.assets.empty")}
          action={(
            <Button size="sm" onClick={() => setCreating(true)} className="gap-1.5 rounded-full">
              <Plus size={14} />
              {t("finance.assets.new")}
            </Button>
          )}
        />
      )}
      {items && items.length > 0 && (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item, idx) => <AssetCard key={item.id} item={item} index={idx} onOpen={() => setOpenId(item.id)} />)}
        </div>
      )}
      <AssetDialog open={creating} onClose={() => setCreating(false)} onSaved={(item) => setOpenId(item.id)} />
      <AssetDetailDrawer itemId={openId} onClose={closeDetail} />
    </div>
  );
}
