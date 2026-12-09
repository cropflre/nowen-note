import React, { useMemo, useState } from "react";
import { ArrowRight, Plus, Sprout } from "lucide-react";
import { useTranslation } from "react-i18next";
import { confirm } from "@/components/ui/confirm";
import {
  findOverdueForeshadowings,
  FORESHADOWING_STATUSES,
  nextForeshadowingStatus,
  type ForeshadowingStatus,
  type NovelForeshadowing,
} from "@/lib/novelEngine";
import { novelStudioApi, type NovelForeshadowingInput, type NovelProjectDetail } from "@/lib/novelStudioApi";
import { cn } from "@/lib/utils";
import { useNovelStudio } from "./novelStudioContext";
import { Chip, EmptyHint, Field, FormActions, inputClass, ItemCard, MiniButton } from "./novelStudioUi";
import { parseLimit } from "./wordList";

type Filter = "pending" | "overdue" | "all";

const STATUS_TONE: Record<ForeshadowingStatus, string> = {
  open: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  advanced: "bg-violet-500/12 text-violet-700 dark:text-violet-300",
  delayed: "bg-amber-500/14 text-amber-700 dark:text-amber-300",
  resolved: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
};

function ForeshadowingForm({ detail, item, onDone }: { detail: NovelProjectDetail; item: NovelForeshadowing | null; onDone: () => void }) {
  const { t } = useTranslation();
  const { project, chapter } = useNovelStudio();
  const [draft, setDraft] = useState(() => ({
    title: item ? item.title : "",
    detail: item ? item.detail : "",
    plantedChapter: String((item ? item.plantedChapter : chapter) ?? ""),
    expectedChapter: String((item && item.expectedChapter) ?? ""),
    progressNotes: item ? item.progressNotes : "",
  }));
  const [status, setStatus] = useState<ForeshadowingStatus>(item ? item.status : "open");
  const [characterIds, setCharacterIds] = useState<string[]>(item ? item.characterIds : []);
  const [saving, setSaving] = useState(false);
  const bind = (key: keyof typeof draft) => ({
    className: inputClass,
    value: draft[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft({ ...draft, [key]: event.target.value }),
  });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft.title.trim() || saving) return;
    const input: NovelForeshadowingInput = {
      title: draft.title.trim(),
      detail: draft.detail,
      plantedChapter: parseLimit(draft.plantedChapter),
      expectedChapter: parseLimit(draft.expectedChapter),
      progressNotes: draft.progressNotes,
      characterIds,
      status,
      // 手动改成已回收时记下在哪一章收的；改回未回收则清掉
      ...(item && item.status === status ? {} : { resolvedChapter: status === "resolved" ? chapter : null }),
    };
    setSaving(true);
    const saved = await project.run((id) => novelStudioApi.saveItem(id, "foreshadowings", item && item.id, input));
    setSaving(false);
    if (saved) onDone();
  };
  const remove = async () => {
    if (!item) return;
    const confirmed = await confirm({
      title: t("novelStudio.foreshadowing.removeTitle", { title: item.title }),
      confirmText: t("novelStudio.remove"),
      danger: true,
    });
    if (confirmed) await project.run((id) => novelStudioApi.removeItem(id, "foreshadowings", item.id));
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 px-3 pb-3 pt-2">
      <Field label={t("novelStudio.foreshadowing.title")}><input {...bind("title")} maxLength={120} required autoFocus={!item} /></Field>
      <Field label={t("novelStudio.foreshadowing.detail")}>
        <textarea {...bind("detail")} rows={2} maxLength={4000} placeholder={t("novelStudio.foreshadowing.detailPlaceholder")} />
      </Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label={t("novelStudio.foreshadowing.planted")}><input {...bind("plantedChapter")} type="number" inputMode="numeric" min={1} max={100000} /></Field>
        <Field label={t("novelStudio.foreshadowing.expected")}><input {...bind("expectedChapter")} type="number" inputMode="numeric" min={1} max={100000} /></Field>
      </div>
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-medium text-tx-secondary">{t("novelStudio.foreshadowing.status")}</legend>
        <div className="flex flex-wrap gap-1">
          {FORESHADOWING_STATUSES.map((value) => (
            <Chip key={value} active={status === value} onClick={() => setStatus(value)}>{t(`novelStudio.status.${value}`)}</Chip>
          ))}
        </div>
      </fieldset>
      {detail.characters.length > 0 && (
        <fieldset className="space-y-1.5">
          <legend className="text-xs font-medium text-tx-secondary">{t("novelStudio.foreshadowing.characters")}</legend>
          <div className="flex flex-wrap gap-1">
            {detail.characters.map(({ id, name }) => (
              <Chip
                key={id}
                active={characterIds.indexOf(id) >= 0}
                onClick={() => setCharacterIds(characterIds.indexOf(id) >= 0 ? characterIds.filter((value) => value !== id) : characterIds.concat(id))}
              >
                {name}
              </Chip>
            ))}
          </div>
        </fieldset>
      )}
      <Field label={t("novelStudio.foreshadowing.notes")}>
        <textarea {...bind("progressNotes")} rows={2} maxLength={8000} placeholder={t("novelStudio.foreshadowing.notesPlaceholder")} />
      </Field>
      <FormActions saving={saving} disabled={!draft.title.trim()} onCancel={onDone} onRemove={item ? () => void remove() : undefined} />
    </form>
  );
}

export default function ForeshadowingSection({ detail }: { detail: NovelProjectDetail }) {
  const { t } = useTranslation();
  const { project, chapter } = useNovelStudio();
  const [filter, setFilter] = useState<Filter>("pending");
  const [adding, setAdding] = useState(false);
  const [advancing, setAdvancing] = useState<string | null>(null);
  const { canEdit, currentChapter } = detail.project;

  const { items, overdue, pending } = useMemo(() => {
    const alerts = new Map(findOverdueForeshadowings(detail.foreshadowings, Math.max(chapter ?? 0, currentChapter ?? 0))
      .map(({ item, overdueBy }) => [item.id, overdueBy]));
    // 拖得最久的排最前，已回收的沉底
    const rank = (item: NovelForeshadowing) => (item.status === "resolved" ? -1 : alerts.get(item.id) ?? 0);
    const due = (item: NovelForeshadowing) => item.expectedChapter ?? Infinity;
    return {
      overdue: alerts,
      pending: detail.foreshadowings.filter((item) => item.status !== "resolved").length,
      items: detail.foreshadowings.slice().sort((left, right) => rank(right) - rank(left) || (due(left) < due(right) ? -1 : due(left) > due(right) ? 1 : 0)),
    };
  }, [chapter, currentChapter, detail.foreshadowings]);
  const visible = items.filter((item) => filter === "all"
    || (filter === "overdue" ? overdue.has(item.id) : item.status !== "resolved"));

  const advance = async (item: NovelForeshadowing, status: ForeshadowingStatus) => {
    setAdvancing(item.id);
    await project.run((id) => novelStudioApi.setForeshadowingStatus(id, item.id, { status, chapter }));
    setAdvancing(null);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1">
        <Chip active={filter === "pending"} count={pending} onClick={() => setFilter("pending")}>{t("novelStudio.foreshadowing.filterPending")}</Chip>
        <Chip active={filter === "overdue"} count={overdue.size} onClick={() => setFilter("overdue")}>{t("novelStudio.foreshadowing.filterOverdue")}</Chip>
        <Chip active={filter === "all"} count={items.length} onClick={() => setFilter("all")}>{t("novelStudio.foreshadowing.filterAll")}</Chip>
        {canEdit && !adding && (
          <MiniButton tone="primary" className="ml-auto" onClick={() => setAdding(true)}>
            <Plus size={12} />
            {t("novelStudio.foreshadowing.add")}
          </MiniButton>
        )}
      </div>
      {adding && (
        <div className="rounded-2xl bg-app-hover/45">
          <ForeshadowingForm detail={detail} item={null} onDone={() => setAdding(false)} />
        </div>
      )}
      {visible.map((item) => {
        const next = nextForeshadowingStatus(item.status);
        const overdueBy = overdue.get(item.id);
        return (
          <ItemCard
            key={item.id}
            label={t("novelStudio.foreshadowing.editLabel", { title: item.title })}
            canEdit={canEdit}
            summary={(
              <>
                <span className="flex items-center gap-1.5">
                  <span className={cn("shrink-0 rounded-md px-1.5 text-[11px] leading-5", STATUS_TONE[item.status])}>{t(`novelStudio.status.${item.status}`)}</span>
                  <span className="truncate text-[13px] font-medium text-tx-primary">{item.title}</span>
                </span>
                <span className="mt-0.5 block text-[11px] leading-5 text-tx-tertiary">
                  {[
                    item.plantedChapter !== null && t("novelStudio.foreshadowing.plantedAt", { chapter: item.plantedChapter }),
                    item.status === "resolved" && item.resolvedChapter !== null && t("novelStudio.foreshadowing.resolvedAt", { chapter: item.resolvedChapter }),
                    item.status !== "resolved" && item.expectedChapter !== null && t("novelStudio.foreshadowing.expectedAt", { chapter: item.expectedChapter }),
                  ].filter(Boolean).join(" · ")}
                  {overdueBy !== undefined && (
                    <span className="ml-1.5 font-medium text-amber-700 dark:text-amber-300">{t("novelStudio.foreshadowing.overdueBy", { count: overdueBy })}</span>
                  )}
                </span>
                {item.detail && <span className="line-clamp-2 text-xs leading-5 text-tx-secondary">{item.detail}</span>}
              </>
            )}
            actions={canEdit && next && (
              <MiniButton tone="primary" busy={advancing === item.id} onClick={() => void advance(item, next)}>
                <ArrowRight size={12} />
                {t(`novelStudio.foreshadowing.advance.${next === "resolved" ? "resolved" : "advanced"}`)}
              </MiniButton>
            )}
          >
            {(close) => <ForeshadowingForm detail={detail} item={item} onDone={close} />}
          </ItemCard>
        );
      })}
      {visible.length === 0 && !adding && (
        <EmptyHint icon={<Sprout size={20} />}>
          {t(items.length === 0 ? "novelStudio.foreshadowing.empty" : "novelStudio.foreshadowing.noMatch")}
        </EmptyHint>
      )}
    </div>
  );
}
