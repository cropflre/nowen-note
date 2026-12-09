import React, { useMemo, useState } from "react";
import { Eraser, FileSearch, RefreshCw, SlidersHorizontal, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import type { EditorTextEdit } from "@/lib/editorLineModel";
import { issueLabel, type LintCategory, type LintIssue, type LintSeverity } from "@/lib/novelEngine";
import { cn } from "@/lib/utils";
import { useNovelStudio } from "./novelStudioContext";
import { Chip, EmptyHint, IssueRow, LEVEL_TONE, MiniButton } from "./novelStudioUi";
import RulesDialog from "./RulesDialog";

const SEVERITIES: readonly LintSeverity[] = ["HIGH", "MEDIUM", "LOW"];
const CATEGORIES: readonly LintCategory[] = ["filler", "density", "emotion", "rhythm", "ending"];
/** 这两条说的是整章，改一行解决不了 */
const WHOLE_CHAPTER_RULES = ["function-word-density", "sentence-variation"];

/** 把可直接删除的问题换算成编辑；同一处被多条规则命中时只删一次 */
function quickFixEdits(issues: readonly LintIssue[]): EditorTextEdit[] {
  const edits: EditorTextEdit[] = [];
  const fixes = issues.map((issue) => issue.quickFix).filter((fix) => fix !== undefined);
  fixes.sort((left, right) => left.line - right.line || left.column - right.column);
  for (const { line, column, expected, replacement } of fixes) {
    const previous = edits[edits.length - 1];
    if (previous && previous.line === line && column < previous.column + previous.expected.length) continue;
    edits.push({ type: "text", line, column, expected, replacement });
  }
  return edits;
}

function Metric({ label, value, warn, title }: { label: string; value: React.ReactNode; warn?: boolean; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <dt className="truncate text-[11px] leading-4 text-tx-tertiary">{label}</dt>
      <dd className={cn("truncate text-[13px] font-medium tabular-nums", warn ? "text-amber-600 dark:text-amber-300" : "text-tx-primary")}>
        {value}
      </dd>
    </div>
  );
}

/** 五维去 AI 味质检：全部在本机计算，不联网 */
export default function LintTab() {
  const { t } = useTranslation();
  const { scan, scanning, scanNow, strictMode, setStrictMode, canWrite, locate, applyEdits, requestPolish } = useNovelStudio();
  const canRewrite = useAIConnectionAvailable() && canWrite;
  const [severity, setSeverity] = useState<LintSeverity | null>(null);
  const [category, setCategory] = useState<LintCategory | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);

  const report = scan ? scan.analysis.lint : null;
  const issues = useMemo(() => (report ? report.issues : []), [report]);
  const visible = useMemo(() => issues.filter((issue) => (!severity || issue.severity === severity)
    && (!category || issue.category === category)), [category, issues, severity]);
  const deletions = useMemo(() => quickFixEdits(visible), [visible]);

  if (!scan || !report) return null;
  const rewriteRange = (issue: LintIssue) => (WHOLE_CHAPTER_RULES.indexOf(issue.ruleId) >= 0
    ? { startLine: 1, endLine: scan.lines.length }
    : { startLine: issue.line, endLine: issue.endLine ?? issue.line });
  const { metrics, thresholds } = report;
  // 计数跟着另一个维度的筛选走，点哪个都能预知会剩几条
  const countBySeverity = (value: LintSeverity) =>
    issues.filter((issue) => issue.severity === value && (!category || issue.category === category)).length;
  const countByCategory = (value: LintCategory) =>
    issues.filter((issue) => issue.category === value && (!severity || issue.severity === severity)).length;

  return (
    // 窄屏高度有限，指标和筛选跟着问题列表一起滚；宽屏固定在上方
    <div role="tabpanel" aria-label={t("novelStudio.tabs.lint")} className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain md:overflow-hidden">
      <div className="shrink-0 space-y-2 px-3 pb-2">
        <div className="flex items-center gap-2.5">
          <span
            data-testid="novel-score"
            className={cn("flex h-11 min-w-11 shrink-0 items-center justify-center rounded-2xl px-2 text-lg font-semibold tabular-nums", LEVEL_TONE[report.level])}
            title={t("novelStudio.lint.scoreHint")}
          >
            {report.score}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] leading-4 text-tx-tertiary">{scanning ? t("novelStudio.lint.waiting") : t("novelStudio.lint.score")}</p>
            <p className="line-clamp-2 text-[13px] leading-5 text-tx-primary">{report.verdict}</p>
          </div>
        </div>
        <dl className="grid grid-cols-4 gap-2 rounded-xl bg-app-hover/45 px-3 py-2">
          <Metric label={t("novelStudio.lint.words")} value={metrics.wordCount.toLocaleString()} />
          <Metric label={t("novelStudio.lint.sentenceMean")} value={t("novelStudio.lint.chars", { count: metrics.sentenceLengthMean })} />
          <Metric
            label="CV"
            title={t("novelStudio.lint.cvHint", { threshold: thresholds.sentenceCv })}
            value={metrics.sentenceLengthCv === null ? "–" : metrics.sentenceLengthCv.toFixed(2)}
            warn={metrics.sentenceLengthCv !== null && metrics.sentenceLengthCv < thresholds.sentenceCv}
          />
          <Metric
            label={t("novelStudio.lint.density")}
            title={t("novelStudio.lint.densityHint", { threshold: thresholds.functionWordDensity })}
            value={t("novelStudio.lint.perThousand", { value: metrics.functionWordDensity })}
            warn={metrics.functionWordDensity > thresholds.functionWordDensity}
          />
        </dl>
        {metrics.topFunctionWords.length > 0 && (
          <p className="flex flex-wrap gap-x-2.5 gap-y-0.5 px-1 text-[11px] leading-4 text-tx-tertiary" aria-label={t("novelStudio.lint.topWords")}>
            {metrics.topFunctionWords.map(({ word, count }) => (
              <span key={word}><span className="text-tx-secondary">{word}</span> ×{count}</span>
            ))}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            role="switch"
            aria-checked={strictMode}
            onClick={() => setStrictMode(!strictMode)}
            title={t("novelStudio.lint.strictHint")}
            className="mr-auto inline-flex h-7 items-center gap-2 whitespace-nowrap rounded-lg px-1 text-xs text-tx-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50 max-md:h-11"
          >
            <span className={cn("flex h-4 w-7 items-center rounded-full p-0.5 transition-colors", strictMode ? "bg-accent-primary" : "bg-tx-tertiary/40")}>
              <span className={cn("h-3 w-3 rounded-full bg-white shadow-sm transition-transform", strictMode && "translate-x-3")} />
            </span>
            {t("novelStudio.lint.strict")}
          </button>
          <MiniButton onClick={() => setRulesOpen(true)}>
            <SlidersHorizontal size={12} />
            {t("novelStudio.rules.open")}
          </MiniButton>
          <MiniButton onClick={() => scanNow()}>
            <RefreshCw size={12} />
            {t("novelStudio.lint.refresh")}
          </MiniButton>
        </div>
        {issues.length > 0 && (
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("novelStudio.lint.filters")}>
            {SEVERITIES.map((value) => (
              <Chip key={value} active={severity === value} count={countBySeverity(value)} onClick={() => setSeverity(severity === value ? null : value)}>
                {t(`novelStudio.severity.${value}`)}
              </Chip>
            ))}
            <span className="mx-0.5 w-px self-stretch bg-app-border/80" aria-hidden />
            {CATEGORIES.map((value) => (
              <Chip key={value} active={category === value} count={countByCategory(value)} onClick={() => setCategory(category === value ? null : value)}>
                {t(`novelStudio.category.${value}`)}
              </Chip>
            ))}
          </div>
        )}
        {canWrite && deletions.length > 1 && (
          <MiniButton
            tone="primary"
            className="w-full"
            onClick={() => applyEdits(deletions, t("novelStudio.lint.cleared", { count: deletions.length }))}
          >
            <Eraser size={12} />
            {t("novelStudio.lint.clearAll", { count: deletions.length })}
          </MiniButton>
        )}
      </div>
      <div className="px-2 pb-4 md:min-h-0 md:flex-1 md:overflow-y-auto md:overscroll-contain">
        {visible.length > 0 ? (
          <ul className="space-y-0.5">
            {visible.map((issue) => (
              <IssueRow
                key={issue.id}
                issue={issue}
                label={issueLabel(issue)}
                onLocate={() => locate(issue)}
                actions={canWrite && (canRewrite || issue.quickFix) && (
                  <>
                    {issue.quickFix && (
                      <MiniButton
                        onClick={() => applyEdits(quickFixEdits([issue]), t("novelStudio.lint.deleted", { word: issue.quickFix?.expected }))}
                      >
                        <Eraser size={12} />
                        {issue.quickFix.label}
                      </MiniButton>
                    )}
                    {canRewrite && (
                      <MiniButton onClick={() => requestPolish(rewriteRange(issue))}>
                        <Sparkles size={12} />
                        {t("novelStudio.lint.rewrite")}
                      </MiniButton>
                    )}
                  </>
                )}
              />
            ))}
            {report.truncated && <li className="px-3 py-2 text-xs text-tx-tertiary">{t("novelStudio.lint.truncated")}</li>}
          </ul>
        ) : (
          <EmptyHint icon={<FileSearch size={20} />}>
            {metrics.wordCount === 0
              ? t("novelStudio.lint.emptyChapter")
              : issues.length === 0 ? t("novelStudio.lint.clean") : t("novelStudio.lint.noMatch")}
          </EmptyHint>
        )}
      </div>
      {rulesOpen && <RulesDialog onClose={() => setRulesOpen(false)} />}
    </div>
  );
}
