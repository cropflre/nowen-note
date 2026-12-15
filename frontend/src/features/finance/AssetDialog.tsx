import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, FileText, MapPin, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { financeApi } from "./financeApi";
import { flattenCategoryTree, indentedCategoryLabel } from "./financeCategoryTree";
import { bpToPercentInput, centsToYuanInput, parsePercentToBp, parseYuanToCents } from "./financeFormat";
import type { FinanceAsset, FinanceAssetDetail, FinanceAssetInput, FinanceLinkedNote, FinanceValuationMode } from "./financeTypes";
import { Field, Modal, Segmented, financeErrorMessage, inputClass, useFinance } from "./financeUi";

/** 与服务端上限一致。 */
export const MAX_LINKED_NOTES = 20;
export const MAX_LOCATION_LENGTH = 60;
/** 常用地点预设（翻译键 finance.assets.locationPresets.*）。 */
const LOCATION_PRESETS = ["home", "bedroom", "livingRoom", "study", "kitchen", "office", "car", "storage"] as const;

type LinkedNoteDraft = Pick<FinanceLinkedNote, "id" | "title" | "status">;

/** 编辑时的初始关联：有详情摘要就带上标题和状态，否则只有 ID。 */
function initialLinkedNotes(item?: FinanceAsset | FinanceAssetDetail | null): LinkedNoteDraft[] {
  if (!item) return [];
  const summaries = ("linkedNotes" in item ? item.linkedNotes : undefined) ?? [];
  const ids = item.linkedNoteIds ?? (item.linkedNoteId ? [item.linkedNoteId] : []);
  return ids.map((id) => {
    const summary = summaries.find((note) => note.id === id);
    return { id, title: summary?.title ?? null, status: summary?.status ?? "active" };
  });
}

/** 关联笔记：按标题/内容搜索后多选，已关联的以标签显示、可逐个移除。 */
function LinkedNotesPicker({ value, onChange }: { value: LinkedNoteDraft[]; onChange: (next: LinkedNoteDraft[]) => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Array<{ id: string; title: string }> | null>(null);
  const full = value.length >= MAX_LINKED_NOTES;

  useEffect(() => {
    const keyword = query.trim();
    if (!keyword) { setResults(null); return; }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api.searchNotes(keyword, 8)
        .then((list) => { if (!cancelled) setResults(list.map(({ id, title }) => ({ id, title }))); })
        .catch(() => { if (!cancelled) setResults([]); });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query]);

  const noteLabel = (note: LinkedNoteDraft) => note.title
    || (note.status === "unavailable" ? t("finance.assets.noteUnavailable") : t("finance.assets.noteUntitled"));

  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <ul aria-label={t("finance.assets.linkedNotes")} className="flex flex-wrap gap-1.5">
          {value.map((note) => (
            <li
              key={note.id}
              className={cn(
                "inline-flex max-w-full items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-xs",
                note.status === "active" ? "border-accent-primary/30 bg-accent-primary/8 text-tx-primary" : "border-app-border text-tx-tertiary",
              )}
            >
              <FileText aria-hidden size={12} className="shrink-0" />
              <span className="min-w-0 truncate">{noteLabel(note)}</span>
              {note.status === "trashed" && <span className="shrink-0 text-[10px]">{t("finance.assets.noteTrashed")}</span>}
              <button
                type="button"
                onClick={() => onChange(value.filter((item) => item.id !== note.id))}
                aria-label={t("finance.assets.unlinkNote", { title: noteLabel(note) })}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-accent-danger/10 hover:text-accent-danger"
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        type="search"
        value={query}
        disabled={full}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={full ? t("finance.assets.linkedNotesFull", { count: MAX_LINKED_NOTES }) : t("finance.assets.searchNotes")}
        aria-label={t("finance.assets.searchNotes")}
        className={inputClass}
      />
      {results !== null && !full && (
        results.length === 0 ? (
          <p className="text-xs text-tx-tertiary">{t("finance.assets.noNotesFound")}</p>
        ) : (
          <ul className="max-h-48 space-y-0.5 overflow-y-auto rounded-xl border border-app-border/70 bg-app-surface p-1">
            {results.map((note) => {
              const linked = value.some((item) => item.id === note.id);
              return (
                <li key={note.id}>
                  <button
                    type="button"
                    disabled={linked}
                    onClick={() => onChange([...value, { id: note.id, title: note.title, status: "active" }])}
                    className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-tx-primary transition-colors hover:bg-app-hover disabled:cursor-default disabled:text-tx-tertiary disabled:hover:bg-transparent"
                  >
                    <FileText aria-hidden size={13} className="shrink-0 text-tx-tertiary" />
                    <span className="min-w-0 flex-1 truncate">{note.title || t("finance.assets.noteUntitled")}</span>
                    {linked && <Check aria-hidden size={13} className="shrink-0 text-accent-primary" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )
      )}
    </div>
  );
}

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
  location: string;
  linkedNotes: LinkedNoteDraft[];
}

function initialState(today: string, item?: FinanceAsset | FinanceAssetDetail | null): FormState {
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
    location: item?.location ?? "",
    linkedNotes: initialLinkedNotes(item),
  };
}

export default function AssetDialog({
  open,
  onClose,
  editing,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  editing?: FinanceAsset | FinanceAssetDetail | null;
  onSaved?: (item: FinanceAsset) => void;
}) {
  const { t } = useTranslation();
  const { categories, today, notifyChanged } = useFinance();
  const [form, setForm] = useState<FormState>(() => initialState(today, editing));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [locationHistory, setLocationHistory] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setForm(initialState(today, editing));
      setError(null);
    }
  }, [editing, open, today]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    financeApi.assetLocations()
      .then((list) => { if (!cancelled) setLocationHistory(list); })
      .catch(() => { /* 旧服务端没有历史地点接口：只用预设。 */ });
    return () => { cancelled = true; };
  }, [open]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((current) => ({ ...current, [key]: value }));
  const money = (value: string) => (value.trim() ? parseYuanToCents(value) : 0);

  const submit = async () => {
    if (!form.name.trim()) { setError(t("finance.errors.nameRequired")); return; }
    const purchasePriceCents = money(form.purchasePrice);
    const extraCostCents = money(form.extraCost);
    const salvageValueCents = money(form.salvage);
    const manualValueCents = form.manualValue.trim() ? parseYuanToCents(form.manualValue) : purchasePriceCents;
    if ([purchasePriceCents, extraCostCents, salvageValueCents, manualValueCents].some((value) => value === null)) {
      setError(t("finance.errors.invalidAmount"));
      return;
    }
    const rate = form.valuationMode === "depreciation" ? parsePercentToBp(form.rate) : null;
    if (form.valuationMode === "depreciation" && rate === null) { setError(t("finance.errors.invalidPercent")); return; }
    const targetDays = form.targetDays.trim() ? Number(form.targetDays) : null;
    const payload: FinanceAssetInput = {
      name: form.name.trim(),
      categoryId: form.categoryId || null,
      purchasePriceCents: purchasePriceCents!,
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
      location: form.location.trim(),
      linkedNoteIds: form.linkedNotes.map((note) => note.id),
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
      setError(financeErrorMessage(t, err));
    } finally {
      setSaving(false);
    }
  };

  const assetCategories = flattenCategoryTree(categories, "asset");
  const locationQuery = form.location.trim().toLowerCase();
  const locationSuggestions = [...new Set([...locationHistory, ...LOCATION_PRESETS.map((key) => t(`finance.assets.locationPresets.${key}`))])]
    .filter((value) => value.toLowerCase() !== locationQuery && (!locationQuery || value.toLowerCase().includes(locationQuery)))
    .slice(0, 8);

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={editing ? t("finance.assets.editTitle") : t("finance.assets.newTitle")}
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t("finance.common.cancel")}</Button>
          <Button size="sm" disabled={saving} onClick={() => void submit()}>{t("finance.common.save")}</Button>
        </>
      )}
    >
      <form className="grid grid-cols-1 gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Field label={t("finance.accounts.name")} className="sm:col-span-2">
          <input autoFocus value={form.name} maxLength={100} onChange={(event) => set("name", event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.dialog.assetCategory")}>
          <select value={form.categoryId} onChange={(event) => set("categoryId", event.target.value)} className={inputClass}>
            <option value="">{t("finance.common.none")}</option>
            {assetCategories.map(({ category, depth }) => (
              <option key={category.id} value={category.id}>{indentedCategoryLabel(t, category, depth)}</option>
            ))}
          </select>
        </Field>
        <Field label={t("finance.assets.purchasedOn")}>
          <input type="date" value={form.purchasedOn} onChange={(event) => set("purchasedOn", event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.assets.purchasePrice")}>
          <input inputMode="decimal" value={form.purchasePrice} onChange={(event) => set("purchasePrice", event.target.value)} placeholder="0.00" className={inputClass} />
        </Field>
        <Field label={t("finance.assets.extraCost")} hint={t("finance.assets.extraCostHint")}>
          <input inputMode="decimal" value={form.extraCost} onChange={(event) => set("extraCost", event.target.value)} placeholder="0.00" className={inputClass} />
        </Field>
        <div className="space-y-1 sm:col-span-2">
          <span className="text-xs font-medium text-tx-secondary">{t("finance.assets.valuationMode")}</span>
          <div>
            <Segmented<FinanceValuationMode>
              ariaLabel={t("finance.assets.valuationMode")}
              value={form.valuationMode}
              onChange={(value) => set("valuationMode", value)}
              options={[
                { value: "manual", label: t("finance.assets.manual") },
                { value: "depreciation", label: t("finance.assets.depreciation") },
              ]}
            />
          </div>
        </div>
        {form.valuationMode === "manual" ? (
          <Field label={t("finance.assets.manualValue")}>
            <input inputMode="decimal" value={form.manualValue} onChange={(event) => set("manualValue", event.target.value)} placeholder={form.purchasePrice || "0.00"} className={inputClass} />
          </Field>
        ) : (
          <>
            <Field label={t("finance.assets.rate")}>
              <input inputMode="decimal" value={form.rate} onChange={(event) => set("rate", event.target.value)} className={inputClass} />
            </Field>
            <Field label={t("finance.assets.salvage")}>
              <input inputMode="decimal" value={form.salvage} onChange={(event) => set("salvage", event.target.value)} placeholder="0.00" className={inputClass} />
            </Field>
          </>
        )}
        <Field label={t("finance.assets.startedOn")}>
          <input type="date" value={form.startedOn} onChange={(event) => set("startedOn", event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.assets.warrantyUntil")}>
          <input type="date" value={form.warrantyUntil} onChange={(event) => set("warrantyUntil", event.target.value)} className={inputClass} />
        </Field>
        <Field label={t("finance.assets.targetDays")}>
          <input inputMode="numeric" value={form.targetDays} onChange={(event) => set("targetDays", event.target.value.replace(/\D/g, ""))} className={inputClass} />
        </Field>
        {/* label 只包输入框：建议按钮放在 label 外，避免点击和读屏名称被串到输入框上。 */}
        <div className="space-y-1.5 sm:col-span-2">
          <Field label={t("finance.assets.location")}>
            <input
              value={form.location}
              maxLength={MAX_LOCATION_LENGTH}
              onChange={(event) => set("location", event.target.value)}
              placeholder={t("finance.assets.locationPlaceholder")}
              className={inputClass}
            />
          </Field>
          {locationSuggestions.length > 0 && (
            <div role="group" aria-label={t("finance.assets.locationSuggestions")} className="flex flex-wrap gap-1.5">
              {locationSuggestions.map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => set("location", value)}
                  className="inline-flex min-h-7 items-center gap-1 rounded-full border border-app-border px-2.5 py-0.5 text-[11px] text-tx-secondary transition-colors hover:border-accent-primary/40 hover:bg-app-hover hover:text-tx-primary"
                >
                  <MapPin aria-hidden size={11} />
                  {value}
                </button>
              ))}
            </div>
          )}
        </div>
        <Field label={t("finance.dialog.note")} className="sm:col-span-2">
          <textarea value={form.note} maxLength={2000} rows={2} onChange={(event) => set("note", event.target.value)} className={`${inputClass} h-auto py-2`} />
        </Field>
        <div className="space-y-1.5 sm:col-span-2">
          <span className="text-xs font-medium text-tx-secondary">{t("finance.assets.linkedNotes")}</span>
          <LinkedNotesPicker value={form.linkedNotes} onChange={(next) => set("linkedNotes", next)} />
        </div>
        {error && <p role="alert" className="text-xs text-accent-danger sm:col-span-2">{error}</p>}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}
