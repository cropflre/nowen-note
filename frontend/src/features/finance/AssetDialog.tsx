import { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Package,
  PenLine,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { MOTION_DURATION, MOTION_EASE, MOTION_SPRING } from "@/lib/motion";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { CategoryIcon, systemCategoryStyle } from "./financeAppearance";
import {
  bpToPercentInput,
  centsToYuanInput,
  formatMoney,
  groupCategories,
  parsePercentToBp,
  parseYuanToCents,
  shiftDateKey,
} from "./financeFormat";
import type { FinanceAsset, FinanceAssetInput, FinanceCategory, FinanceValuationMode } from "./financeTypes";
import { Field, Modal, categoryLabel, financeErrorMessage, inputClass, useFinance } from "./financeUi";

interface FormState {
  name: string;
  categoryId: string;
  purchasePrice: string;
  extraCost: string;
  valuationMode: FinanceValuationMode;
  manualValue: string;
  rate: string;
  salvage: string;
  purchasedOn: string;
  startedOn: string;
  warrantyUntil: string;
  targetDays: string;
  note: string;
}

const TARGET_PRESETS = [
  { key: "oneYear", days: "365" },
  { key: "twoYears", days: "730" },
  { key: "threeYears", days: "1095" },
] as const;

const RATE_PRESETS = ["10", "20", "30"] as const;

function initialState(today: string, item?: FinanceAsset | null): FormState {
  return {
    name: item?.name ?? "",
    categoryId: item?.categoryId ?? "",
    purchasePrice: item ? centsToYuanInput(item.purchasePriceCents) : "",
    extraCost: item && item.extraCostCents ? centsToYuanInput(item.extraCostCents) : "",
    valuationMode: item?.valuationMode ?? "manual",
    manualValue: item && item.manualValueCents !== null ? centsToYuanInput(item.manualValueCents) : "",
    rate: bpToPercentInput(item?.annualDepreciationBp ?? 2000),
    salvage: item && item.salvageValueCents ? centsToYuanInput(item.salvageValueCents) : "",
    purchasedOn: item?.purchasedOn ?? today,
    startedOn: item?.startedOn ?? "",
    warrantyUntil: item?.warrantyUntil ?? "",
    targetDays: item?.targetDays ? String(item.targetDays) : "",
    note: item?.note ?? "",
  };
}

function hasAdvancedValues(item?: FinanceAsset | null): boolean {
  if (!item) return false;
  return Boolean(
    item.extraCostCents
    || item.valuationMode === "depreciation"
    || (item.manualValueCents !== null && item.manualValueCents !== item.purchasePriceCents)
    || item.startedOn
    || item.warrantyUntil
    || item.targetDays
    || item.note.trim(),
  );
}

export default function AssetDialog({
  open,
  onClose,
  editing,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  editing?: FinanceAsset | null;
  onSaved?: (item: FinanceAsset) => void;
}) {
  const { t, i18n } = useTranslation();
  const reducedMotion = useReducedMotion();
  const { categories, today, notifyChanged } = useFinance();
  const [form, setForm] = useState<FormState>(() => initialState(today, editing));
  const [moreOpen, setMoreOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const [shakeCount, setShakeCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const yesterday = useMemo(() => shiftDateKey(today, -1), [today]);

  useEffect(() => {
    if (open) {
      setForm(initialState(today, editing));
      setMoreOpen(hasAdvancedValues(editing));
      setDateOpen(false);
      setError(null);
      window.setTimeout(() => nameRef.current?.focus(), 0);
    }
  }, [editing, open, today]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    if (error) setError(null);
  };
  const money = (value: string) => (value.trim() ? parseYuanToCents(value) : 0);

  const triggerError = (message: string, expandMore = false) => {
    setError(message);
    setShakeCount((count) => count + 1);
    if (expandMore) setMoreOpen(true);
  };

  const submit = async () => {
    if (saving) return;
    if (!form.name.trim()) {
      triggerError(t("finance.errors.nameRequired"));
      nameRef.current?.focus();
      return;
    }
    const purchasePriceCents = money(form.purchasePrice);
    if (purchasePriceCents === null) {
      triggerError(t("finance.errors.invalidAmount"));
      return;
    }
    const extraCostCents = money(form.extraCost);
    const salvageValueCents = money(form.salvage);
    const manualValueCents = form.manualValue.trim() ? parseYuanToCents(form.manualValue) : purchasePriceCents;
    if ([extraCostCents, salvageValueCents, manualValueCents].some((value) => value === null)) {
      triggerError(t("finance.errors.invalidAmount"), true);
      return;
    }
    const rate = form.valuationMode === "depreciation" ? parsePercentToBp(form.rate) : null;
    if (form.valuationMode === "depreciation" && rate === null) {
      triggerError(t("finance.errors.invalidPercent"), true);
      return;
    }
    const targetDays = form.targetDays.trim() ? Number(form.targetDays) : null;
    const payload: FinanceAssetInput = {
      name: form.name.trim(),
      categoryId: form.categoryId || null,
      purchasePriceCents,
      extraCostCents: extraCostCents!,
      valuationMode: form.valuationMode,
      manualValueCents: manualValueCents!,
      annualDepreciationBp: form.valuationMode === "depreciation" ? rate : editing?.annualDepreciationBp ?? null,
      salvageValueCents: salvageValueCents!,
      purchasedOn: form.purchasedOn || today,
      startedOn: form.startedOn || null,
      warrantyUntil: form.warrantyUntil || null,
      targetDays: targetDays && Number.isInteger(targetDays) && targetDays > 0 ? targetDays : null,
      note: form.note,
    };
    setSaving(true);
    setError(null);
    try {
      const saved = editing ? await financeApi.updateAsset(editing.id, payload) : await financeApi.createAsset(payload);
      toast.success(t("finance.common.saved"));
      notifyChanged();
      onSaved?.(saved);
      onClose();
    } catch (err) {
      triggerError(financeErrorMessage(t, err));
    } finally {
      setSaving(false);
    }
  };

  const assetCategories = categories.filter((category) => category.kind === "asset");
  const groups = groupCategories(assetCategories);
  const activeGroup = groups.find(({ parent, children }) =>
    parent.id === form.categoryId || children.some((child) => child.id === form.categoryId),
  );

  const dateChipLabel = useMemo(() => {
    if (!form.purchasedOn || form.purchasedOn === today) return t("finance.dialog.today");
    if (form.purchasedOn === yesterday) return t("finance.dialog.yesterday");
    if (form.purchasedOn.slice(0, 4) === today.slice(0, 4)) return form.purchasedOn.slice(5).replace("-", "/");
    return form.purchasedOn;
  }, [form.purchasedOn, t, today, yesterday]);

  const dailyHint = useMemo(() => {
    const price = parseYuanToCents(form.purchasePrice);
    const extra = form.extraCost.trim() ? parseYuanToCents(form.extraCost) : 0;
    const days = Number(form.targetDays);
    if (!price || price <= 0 || extra === null || !Number.isInteger(days) || days <= 0) return null;
    const perDay = Math.round((price + extra) / days);
    return t("finance.assets.perDay", { amount: formatMoney(perDay, { locale: i18n.language }) });
  }, [form.extraCost, form.purchasePrice, form.targetDays, i18n.language, t]);

  const collapsedBadges = useMemo(() => {
    const items: string[] = [];
    if (form.valuationMode === "depreciation") {
      items.push(t("finance.assets.badgeDepreciation", { rate: form.rate || "20" }));
    } else if (form.manualValue.trim() && form.manualValue.trim() !== form.purchasePrice.trim()) {
      items.push(t("finance.assets.badgeManual"));
    }
    if (form.extraCost.trim()) items.push(t("finance.assets.badgeExtra"));
    if (form.targetDays.trim()) items.push(t("finance.overview.days", { count: Number(form.targetDays) || 0 }));
    if (form.warrantyUntil) items.push(t("finance.assets.badgeWarranty"));
    if (form.note.trim()) items.push(t("finance.dialog.note"));
    return items;
  }, [form.extraCost, form.manualValue, form.note, form.purchasePrice, form.rate, form.targetDays, form.valuationMode, form.warrantyUntil, t]);

  const categoryButton = (category: FinanceCategory, expandable = false) => {
    const selected = form.categoryId === category.id;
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
        onClick={() => set("categoryId", selected ? category.parentId ?? "" : category.id)}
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

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? t("finance.assets.editTitle") : t("finance.assets.newTitle")}
      topGlowClassName="from-amber-400/14 via-violet-400/6 to-transparent dark:from-amber-500/18 dark:via-violet-500/8"
      headerContent={(
        <div className="flex items-center gap-2.5">
          <motion.span
            initial={reducedMotion ? false : { scale: 0.8, rotate: -12 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={MOTION_SPRING.snappy}
            aria-hidden
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/12 text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-300"
          >
            <Package size={16} />
          </motion.span>
          <h2 className="text-sm font-semibold text-tx-primary">
            {editing ? t("finance.assets.editTitle") : t("finance.assets.newTitle")}
          </h2>
        </div>
      )}
      footer={(
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} className="rounded-full text-tx-secondary">
            {t("finance.common.cancel")}
          </Button>
          <motion.div whileTap={reducedMotion ? undefined : { scale: 0.96 }}>
            <Button
              size="sm"
              disabled={saving}
              onClick={() => void submit()}
              className="gap-1 rounded-full border-0 bg-gradient-to-r from-amber-500 to-orange-500 px-4 font-medium text-white shadow-[0_6px_18px_-6px_rgba(245,158,11,0.55)] hover:opacity-95"
            >
              <Check size={14} strokeWidth={2.5} aria-hidden />
              {t("finance.common.save")}
            </Button>
          </motion.div>
        </div>
      )}
    >
      <form className="space-y-3.5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {/* 主角卡片：物品名称 + 购入价 + 购入日期，一步搞定核心信息 */}
        <motion.div
          key={`shake-${shakeCount}`}
          animate={!reducedMotion && shakeCount > 0 ? { x: [0, -6, 6, -4, 4, 0] } : undefined}
          transition={{ duration: 0.32 }}
          className={cn(
            "overflow-hidden rounded-[20px] border border-amber-500/20 bg-gradient-to-br from-amber-500/[0.06] via-orange-400/[0.03] to-app-surface/85 transition-all duration-200 focus-within:border-amber-500/45 focus-within:ring-2 focus-within:ring-amber-500/15",
            error && "border-accent-danger/60 ring-2 ring-accent-danger/15",
          )}
        >
          <div className="flex items-center gap-2 px-4 pt-3 pb-2.5">
            <input
              ref={nameRef}
              autoFocus
              aria-label={t("finance.accounts.name")}
              value={form.name}
              maxLength={100}
              onChange={(event) => set("name", event.target.value)}
              placeholder={t("finance.assets.namePlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-base font-semibold text-tx-primary placeholder:font-normal placeholder:text-tx-tertiary/70 focus:outline-none"
            />
            {form.name && (
              <button
                type="button"
                onClick={() => {
                  set("name", "");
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
            <span aria-hidden className="select-none text-lg font-bold text-amber-500 dark:text-amber-400">¥</span>
            <input
              inputMode="decimal"
              aria-label={t("finance.assets.purchasePrice")}
              value={form.purchasePrice}
              onChange={(event) => set("purchasePrice", event.target.value)}
              placeholder="0.00"
              className="min-w-0 flex-1 bg-transparent text-2xl font-bold tracking-tight tabular-nums text-tx-primary placeholder:text-tx-tertiary/55 focus:outline-none"
            />
            <button
              type="button"
              aria-expanded={dateOpen}
              aria-label={t("finance.assets.purchasedOn")}
              onClick={() => setDateOpen((prev) => !prev)}
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
                dateOpen || form.purchasedOn !== today
                  ? "border-amber-500/45 bg-amber-500/12 text-amber-700 dark:text-amber-200"
                  : "border-app-border/80 bg-app-surface/90 text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
              )}
            >
              <Calendar size={12} aria-hidden className="shrink-0" />
              <span className="tabular-nums">{dateChipLabel}</span>
              <ChevronDown size={11} aria-hidden className={cn("shrink-0 transition-transform duration-200", dateOpen && "rotate-180")} />
            </button>
          </div>
        </motion.div>

        {/* 快捷购入日期条 */}
        {dateOpen && (
          <motion.div
            initial={reducedMotion ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE.enter }}
            className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-app-border/70 bg-app-hover/45 p-2"
          >
            {[
              { label: t("finance.dialog.today"), value: today },
              { label: t("finance.dialog.yesterday"), value: yesterday },
            ].map((item) => {
              const selected = form.purchasedOn === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    set("purchasedOn", item.value);
                    setDateOpen(false);
                  }}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
                    selected
                      ? "bg-amber-500 text-white shadow-sm"
                      : "bg-app-surface text-tx-secondary hover:bg-app-hover hover:text-tx-primary",
                  )}
                >
                  {item.label}
                </button>
              );
            })}
            <input
              type="date"
              aria-label={t("finance.assets.purchasedOn")}
              value={form.purchasedOn}
              onChange={(event) => set("purchasedOn", event.target.value || today)}
              className="ml-auto h-7 rounded-lg border border-app-border/80 bg-app-surface px-2 text-xs text-tx-primary focus:border-accent-primary focus:outline-none"
            />
          </motion.div>
        )}

        {/* 物品分类彩色胶囊 */}
        {groups.length > 0 && (
          <div role="group" aria-label={t("finance.dialog.assetCategory")} className="space-y-2">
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
                className="flex flex-wrap gap-1.5 rounded-2xl border border-amber-500/20 bg-amber-500/[0.04] p-2"
              >
                {activeGroup.children.map((child) => categoryButton(child))}
              </motion.div>
            )}
          </div>
        )}

        {/* 进阶低频配置：默认收缩，需要时一键展开 */}
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((prev) => !prev)}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-xl border border-dashed px-3 py-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary",
              moreOpen || collapsedBadges.length > 0
                ? "border-amber-500/35 bg-amber-500/[0.04] text-tx-primary"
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
                      className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300"
                    >
                      {badge}
                    </span>
                  ))
                ) : (
                  <span className="truncate font-normal text-tx-tertiary/80">
                    {t("finance.assets.moreHint")}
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
              {/* 估值方式与附加成本 */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-tx-secondary">{t("finance.assets.valuationMode")}</span>
                  <div
                    role="radiogroup"
                    aria-label={t("finance.assets.valuationMode")}
                    className="inline-flex gap-0.5 rounded-full border border-app-border/70 bg-app-hover/75 p-0.5"
                  >
                    {(["manual", "depreciation"] as const).map((mode) => {
                      const active = form.valuationMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => set("valuationMode", mode)}
                          className={cn(
                            "relative rounded-full px-3 py-1 text-xs font-medium transition-colors",
                            active ? "text-tx-primary" : "text-tx-secondary hover:text-tx-primary",
                          )}
                        >
                          {active && (
                            <motion.span
                              layoutId={reducedMotion ? undefined : "finance-asset-valuation-pill"}
                              transition={MOTION_SPRING.snappy}
                              className="absolute inset-0 rounded-full bg-app-surface shadow-sm ring-1 ring-app-border/60"
                            />
                          )}
                          <span className="relative z-10">{t(`finance.assets.${mode}`)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {form.valuationMode === "manual" ? (
                  <div className="grid grid-cols-2 gap-2.5">
                    <Field label={t("finance.assets.manualValue")}>
                      <input
                        inputMode="decimal"
                        value={form.manualValue}
                        onChange={(event) => set("manualValue", event.target.value)}
                        placeholder={form.purchasePrice || "0.00"}
                        className={inputClass}
                      />
                    </Field>
                    <Field label={t("finance.assets.extraCost")} hint={t("finance.assets.extraCostHint")}>
                      <input
                        inputMode="decimal"
                        value={form.extraCost}
                        onChange={(event) => set("extraCost", event.target.value)}
                        placeholder="0.00"
                        className={inputClass}
                      />
                    </Field>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-2 gap-2.5">
                      <Field label={t("finance.assets.rate")}>
                        <div className="space-y-1.5">
                          <input
                            inputMode="decimal"
                            value={form.rate}
                            onChange={(event) => set("rate", event.target.value)}
                            className={inputClass}
                          />
                          <div className="flex flex-wrap gap-1">
                            {RATE_PRESETS.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => set("rate", preset)}
                                className={cn(
                                  "rounded-full px-2 py-0.5 text-[11px] transition-colors",
                                  form.rate === preset
                                    ? "bg-amber-500/15 font-medium text-amber-700 dark:text-amber-300"
                                    : "bg-app-hover/80 text-tx-tertiary hover:text-tx-primary",
                                )}
                              >
                                {preset}%
                              </button>
                            ))}
                          </div>
                        </div>
                      </Field>
                      <Field label={t("finance.assets.salvage")}>
                        <input
                          inputMode="decimal"
                          value={form.salvage}
                          onChange={(event) => set("salvage", event.target.value)}
                          placeholder="0.00"
                          className={inputClass}
                        />
                      </Field>
                    </div>
                    <Field label={t("finance.assets.extraCost")} hint={t("finance.assets.extraCostHint")}>
                      <input
                        inputMode="decimal"
                        value={form.extraCost}
                        onChange={(event) => set("extraCost", event.target.value)}
                        placeholder="0.00"
                        className={inputClass}
                      />
                    </Field>
                  </div>
                )}
              </div>

              {/* 目标使用天数（带一键预设 & 实时日均小彩蛋） */}
              <div className="space-y-1.5 border-t border-app-border/60 pt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-xs font-medium text-tx-secondary">{t("finance.assets.targetDays")}</span>
                  <div className="flex items-center gap-1">
                    {TARGET_PRESETS.map(({ key, days }) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => set("targetDays", form.targetDays === days ? "" : days)}
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors",
                          form.targetDays === days
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : "bg-app-hover/80 text-tx-tertiary hover:text-tx-primary",
                        )}
                      >
                        {t(`finance.assets.presets.${key}`)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    inputMode="numeric"
                    aria-label={t("finance.assets.targetDays")}
                    value={form.targetDays}
                    onChange={(event) => set("targetDays", event.target.value.replace(/\D/g, ""))}
                    placeholder="365"
                    className={cn(inputClass, "flex-1 tabular-nums")}
                  />
                  {dailyHint && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-1 text-[11px] font-medium tabular-nums text-emerald-700 dark:text-emerald-300">
                      <Sparkles size={11} aria-hidden />
                      ≈ {dailyHint}
                    </span>
                  )}
                </div>
              </div>

              {/* 启用日期 & 保修到期 */}
              <div className="grid grid-cols-2 gap-2.5 border-t border-app-border/60 pt-2.5">
                <Field label={t("finance.assets.startedOn")}>
                  <input
                    type="date"
                    value={form.startedOn}
                    onChange={(event) => set("startedOn", event.target.value)}
                    className={inputClass}
                  />
                </Field>
                <Field label={t("finance.assets.warrantyUntil")}>
                  <input
                    type="date"
                    value={form.warrantyUntil}
                    onChange={(event) => set("warrantyUntil", event.target.value)}
                    className={inputClass}
                  />
                </Field>
              </div>

              {/* 备注 */}
              <div className="relative border-t border-app-border/60 pt-2.5">
                <PenLine size={14} aria-hidden className="pointer-events-none absolute left-3 top-5 text-tx-tertiary" />
                <textarea
                  aria-label={t("finance.dialog.note")}
                  value={form.note}
                  maxLength={2000}
                  rows={2}
                  onChange={(event) => set("note", event.target.value)}
                  placeholder={t("finance.assets.notePlaceholder")}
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
