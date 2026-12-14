import { useMemo, useState } from "react";
import { Check, MapPin, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { analyzeLines, type NovelLine } from "@/lib/novelEngine";
import { previewEdits, rebaseHunks, rewriteDiffSegments, rewriteToEdits, type RewriteHunk } from "@/lib/novelRewrite";
import { cn } from "@/lib/utils";
import { useNovelStudio } from "./novelStudioContext";
import { DiffText, LEVEL_TONE, MiniButton } from "./novelStudioUi";

export interface PolishResult {
  /** 生成时的正文，改动块的行号以它为准 */
  lines: readonly NovelLine[];
  hunks: RewriteHunk[];
  /** 有批次疑似被截断 */
  incomplete: boolean;
}

function HunkCard({ hunk, checked, onToggle, onLocate }: {
  hunk: RewriteHunk;
  checked: boolean;
  onToggle: () => void;
  onLocate: () => void;
}) {
  const { t } = useTranslation();
  const segments = useMemo(() => rewriteDiffSegments(hunk.before, hunk.after), [hunk.after, hunk.before]);
  return (
    <li className={cn("rounded-xl bg-app-hover/45 px-2.5 py-2 transition-opacity", !checked && "opacity-60")}>
      <div className="flex items-center gap-2 text-[11px] text-tx-tertiary">
        <label className="flex min-h-6 cursor-pointer items-center gap-2 max-md:min-h-10">
          <input
            type="checkbox"
            checked={checked}
            onChange={onToggle}
            className="h-3.5 w-3.5 accent-[var(--color-accent-primary)] max-md:h-5 max-md:w-5"
          />
          <span className="tabular-nums">{t("novelStudio.lineNumber", { line: hunk.line })}</span>
        </label>
        {hunk.risky && (
          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
            <TriangleAlert size={11} />
            {t(hunk.before ? "novelStudio.writer.risky" : "novelStudio.writer.added")}
          </span>
        )}
        <MiniButton className="ml-auto h-6" onClick={onLocate}>
          <MapPin size={11} />
          {t("novelStudio.locate.action")}
        </MiniButton>
      </div>
      <DiffText segments={segments} className="mt-1" />
    </li>
  );
}

/** 清洗结果的红绿对比：逐块勾选，确认后一次写入，可整体撤回 */
export default function PolishReview({ result, busy, onApplied }: { result: PolishResult; busy: boolean; onApplied: () => void }) {
  const { t } = useTranslation();
  const { scan, scanNow, rules, strictMode, project, canWrite, locate, applyEdits } = useNovelStudio();
  const [flipped, setFlipped] = useState<Record<string, boolean>>({});
  // 疑似漏抄或凭空新增的改动默认不勾，其余默认全收
  const isChecked = (hunk: RewriteHunk) => Boolean(flipped[hunk.id]) === hunk.risky;

  const lines = scan ? scan.lines : result.lines;
  const { hunks, dropped } = useMemo(() => rebaseHunks(result.lines, lines, result.hunks), [lines, result]);
  const selected = hunks.filter(isChecked);
  const selection = selected.map((hunk) => hunk.id).join();
  const preview = useMemo(
    () => analyzeLines(previewEdits(lines, rewriteToEdits(lines, hunks.filter((hunk) => selection.split(",").indexOf(hunk.id) >= 0))), {
      characters: project.detail?.characters,
      rules,
      strictMode,
    }).lint,
    [hunks, lines, project.detail, rules, selection, strictMode],
  );

  const apply = () => {
    // 写入前再核对一次最新正文，刚刚敲的字也不会被覆盖
    const latest = scanNow().lines;
    const rebased = rebaseHunks(result.lines, latest, result.hunks).hunks.filter(isChecked);
    if (rebased.length > 0 && applyEdits(rewriteToEdits(latest, rebased), t("novelStudio.writer.polished", { count: rebased.length }))) onApplied();
  };

  if (result.hunks.length === 0) {
    return busy ? null : <p className="px-1 text-[13px] leading-6 text-tx-secondary">{t("novelStudio.writer.nothingToPolish")}</p>;
  }
  return (
    <section aria-label={t("novelStudio.writer.review")} className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-tx-secondary">
        <span>{t("novelStudio.writer.selected", { selected: selected.length, total: hunks.length })}</span>
        {scan && (
          <span className="inline-flex items-center gap-1 tabular-nums">
            <span className={cn("rounded-md px-1.5 leading-5", LEVEL_TONE[scan.analysis.lint.level])}>{scan.analysis.lint.score}</span>
            →
            <span data-testid="novel-preview-score" className={cn("rounded-md px-1.5 leading-5", LEVEL_TONE[preview.level])}>{preview.score}</span>
          </span>
        )}
        <MiniButton
          className="ml-auto h-6"
          onClick={() => {
            const next: Record<string, boolean> = {};
            // 全选时连同存疑的一起勾上，全不选时反过来
            hunks.forEach((hunk) => { next[hunk.id] = selected.length === hunks.length ? !hunk.risky : hunk.risky; });
            setFlipped(next);
          }}
        >
          {t(selected.length === hunks.length ? "novelStudio.writer.selectNone" : "novelStudio.writer.selectAll")}
        </MiniButton>
      </div>
      {(result.incomplete || dropped > 0) && (
        <p role="alert" className="flex gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-200">
          <TriangleAlert size={13} className="mt-1 shrink-0" />
          <span>
            {result.incomplete && t("novelStudio.writer.incomplete")}
            {dropped > 0 && t("novelStudio.writer.dropped", { count: dropped })}
          </span>
        </p>
      )}
      <ul className="space-y-1.5">
        {hunks.map((hunk) => (
          <HunkCard
            key={hunk.id}
            hunk={hunk}
            checked={isChecked(hunk)}
            onToggle={() => setFlipped({ ...flipped, [hunk.id]: !flipped[hunk.id] })}
            onLocate={() => locate({ line: hunk.line }, lines)}
          />
        ))}
      </ul>
      {!busy && (
        <div className="sticky bottom-0 bg-app-surface pb-1 pt-2">
          <Button size="sm" className="w-full max-md:h-11" disabled={!canWrite || selected.length === 0} onClick={apply}>
            <Check size={14} className="mr-1.5" />
            {t("novelStudio.writer.applySelected", { count: selected.length })}
          </Button>
        </div>
      )}
    </section>
  );
}
