import React, { useMemo, useState } from "react";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { parseStateDiff, planStateDiff, type NovelStateDiff } from "@/lib/novelEngine";
import { novelStudioApi } from "@/lib/novelStudioApi";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useNovelStudio } from "./novelStudioContext";
import { Disclosure } from "./novelStudioUi";

function ChangeRow({ checked, onToggle, title, children, reason }: {
  checked: boolean;
  onToggle: () => void;
  title: React.ReactNode;
  children?: React.ReactNode;
  reason?: string;
}) {
  return (
    <li className={cn("rounded-xl bg-app-hover/45 transition-opacity", !checked && "opacity-60")}>
      <label className="flex cursor-pointer gap-2.5 px-2.5 py-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={onToggle}
          className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--color-accent-primary)] max-md:h-5 max-md:w-5"
        />
        <span className="min-w-0 flex-1 text-[13px] leading-5 text-tx-primary">
          <span className="font-medium">{title}</span>
          {children && <span className="mt-0.5 block break-words">{children}</span>}
          {reason && <span className="mt-0.5 block text-xs leading-5 text-tx-tertiary">{reason}</span>}
        </span>
      </label>
    </li>
  );
}

const Removed = ({ children }: { children: React.ReactNode }) => (
  <del className="rounded bg-red-500/14 px-0.5 text-red-700 dark:text-red-300">{children}</del>
);
const Added = ({ children }: { children: React.ReactNode }) => (
  <ins className="rounded bg-emerald-500/16 px-0.5 text-emerald-800 no-underline dark:text-emerald-200">{children}</ins>
);

/** 章末状态变更：逐条勾选，确认后一次性回写设定库 */
export default function StateDiffReview({ output, onApplied }: { output: string; onApplied: () => void }) {
  const { t } = useTranslation();
  const { project, pack } = useNovelStudio();
  const { detail } = project;
  const [unchecked, setUnchecked] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const diff = useMemo(() => parseStateDiff(output), [output]);
  const plan = useMemo(() => (detail && diff ? planStateDiff(detail, diff) : null), [detail, diff]);

  if (!diff) {
    return (
      <div className="space-y-2">
        <p role="alert" className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-200">
          {t("novelStudio.writer.stateUnreadable")}
        </p>
        <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-app-hover/45 p-3 font-sans text-xs leading-5 text-tx-secondary">{output}</pre>
      </div>
    );
  }
  if (!detail || !plan) return null;

  const row = (key: string) => ({
    checked: !unchecked[key],
    onToggle: () => setUnchecked({ ...unchecked, [key]: !unchecked[key] }),
  });
  const characterKey = (item: { characterId: string; field: string }) => `c:${item.characterId}:${item.field}`;
  const characterChanges = plan.characterChanges.filter((item) => !unchecked[characterKey(item)]);
  const planted = plan.newForeshadowings.filter((item) => !unchecked[`n:${item.title}`]);
  const moved = plan.foreshadowingChanges.filter((item) => !unchecked[`f:${item.foreshadowingId}`]);
  const total = plan.characterChanges.length + plan.newForeshadowings.length + plan.foreshadowingChanges.length;
  const count = characterChanges.length + planted.length + moved.length;

  const apply = async () => {
    const chapter = plan.chapter ?? pack.chapterNumber;
    const selected: NovelStateDiff = {
      ...(chapter ? { chapter } : {}),
      characterUpdates: characterChanges.map(({ characterId, field, after, reason }) => ({
        character: characterId,
        changes: { [field]: after },
        ...(reason ? { reason } : {}),
      })),
      newForeshadowings: planted.map(({ title, detail: text, plantedChapter, expectedChapter, characterIds }) => ({
        title,
        detail: text,
        ...(plantedChapter ? { plantedChapter } : {}),
        ...(expectedChapter ? { expectedChapter } : {}),
        characters: characterIds,
      })),
      foreshadowingUpdates: moved.map(({ foreshadowingId, after, note }) => ({
        foreshadowing: foreshadowingId,
        status: after,
        ...(note ? { note } : {}),
      })),
    };
    setSaving(true);
    const saved = await project.run((id) => novelStudioApi.applyStateDiff(id, selected, detail.project.revision));
    setSaving(false);
    if (!saved) return;
    toast.success(t("novelStudio.writer.stateApplied", { count }));
    onApplied();
  };

  return (
    <section aria-label={t("novelStudio.writer.stateReview")} className="space-y-2">
      {total === 0 && <p className="px-1 text-[13px] leading-6 text-tx-secondary">{t("novelStudio.writer.stateNothing")}</p>}
      <ul className="space-y-1.5">
        {plan.characterChanges.map((item) => (
          <ChangeRow key={characterKey(item)} {...row(characterKey(item))} title={`${item.name} · ${t(`novelStudio.state.${item.field}`)}`} reason={item.reason}>
            {item.before && <><Removed>{item.before}</Removed>{" "}</>}
            {item.after ? <Added>{item.after}</Added> : <span className="text-tx-tertiary">{t("novelStudio.writer.stateCleared")}</span>}
          </ChangeRow>
        ))}
        {plan.foreshadowingChanges.map((item) => (
          <ChangeRow key={item.foreshadowingId} {...row(`f:${item.foreshadowingId}`)} title={item.title} reason={item.note}>
            {item.before !== item.after && <><Removed>{t(`novelStudio.status.${item.before}`)}</Removed>{" "}</>}
            <Added>{t(`novelStudio.status.${item.after}`)}</Added>
          </ChangeRow>
        ))}
        {plan.newForeshadowings.map((item) => (
          <ChangeRow key={`n:${item.title}`} {...row(`n:${item.title}`)} title={t("novelStudio.writer.stateNew", { title: item.title })} reason={item.characterNames.join("、")}>
            <Added>{item.detail || item.title}</Added>
            {item.expectedChapter !== null && (
              <span className="ml-1.5 text-xs text-tx-tertiary">{t("novelStudio.foreshadowing.expectedAt", { chapter: item.expectedChapter })}</span>
            )}
          </ChangeRow>
        ))}
      </ul>
      {plan.skipped.length > 0 && (
        <Disclosure title={t("novelStudio.writer.stateSkipped", { count: plan.skipped.length })}>
          <ul className="space-y-1 text-xs leading-5 text-tx-tertiary">
            {plan.skipped.map((item, index) => <li key={index}>{item.reference}：{item.reason}</li>)}
          </ul>
        </Disclosure>
      )}
      {total > 0 && (
        <div className="sticky bottom-0 bg-app-surface pb-1 pt-2">
          <Button size="sm" className="w-full max-md:h-11" disabled={saving || count === 0 || !detail.project.canEdit} onClick={() => void apply()}>
            <Check size={14} className="mr-1.5" />
            {t("novelStudio.writer.stateApply", { count })}
          </Button>
        </div>
      )}
    </section>
  );
}
