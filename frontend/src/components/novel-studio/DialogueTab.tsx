import { MessagesSquare, Sparkles, UserRoundPlus, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import { issueLabel, type DialogueSpeakerStats } from "@/lib/novelEngine";
import { cn } from "@/lib/utils";
import { useNovelStudio } from "./novelStudioContext";
import { EmptyHint, IssueRow, MiniButton } from "./novelStudioUi";

const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;
const overLimit = (speaker: DialogueSpeakerStats) =>
  speaker.maxSentenceChars !== null && speaker.avgSentenceChars > speaker.maxSentenceChars;

const COLUMNS = ["turns", "average", "question", "exclamation", "ellipsis", "banned", "bookish"] as const;

/** 各角色台词的统计对比：遮住名字还能不能听出是谁 */
export default function DialogueTab() {
  const { t } = useTranslation();
  const { scan, project, canWrite, locate, requestPolish, openBible } = useNovelStudio();
  const canRewrite = useAIConnectionAvailable() && canWrite;
  if (!scan) return null;
  const { totalTurns, attributedTurns, speakers, convergence, issues } = scan.analysis.dialogue;
  const hasCast = Boolean(project.detail && project.detail.characters.length > 0);
  const alarm = "font-semibold text-red-600 dark:text-red-300";

  if (totalTurns === 0) {
    return (
      <div role="tabpanel" aria-label={t("novelStudio.tabs.dialogue")} className="min-h-0 flex-1 overflow-y-auto">
        <EmptyHint icon={<MessagesSquare size={20} />}>{t("novelStudio.dialogue.empty")}</EmptyHint>
      </div>
    );
  }

  return (
    <div
      role="tabpanel"
      aria-label={t("novelStudio.tabs.dialogue")}
      className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3 pb-4"
    >
      {!hasCast && (
        <div className="flex items-center gap-2 rounded-xl bg-app-hover/60 py-1.5 pl-3 pr-1.5 text-xs leading-5 text-tx-secondary">
          <span className="min-w-0 flex-1">{t("novelStudio.dialogue.needCast")}</span>
          <MiniButton tone="primary" onClick={() => openBible("characters")}>
            <UserRoundPlus size={12} />
            {t("novelStudio.dialogue.addCast")}
          </MiniButton>
        </div>
      )}
      <div className="overflow-x-auto rounded-xl bg-app-hover/45">
        <table className="w-full min-w-[360px] border-collapse text-right text-xs tabular-nums text-tx-secondary">
          <caption className="px-3 pb-1 pt-2 text-left text-[11px] text-tx-tertiary">
            {t("novelStudio.dialogue.summary", { total: totalTurns, attributed: attributedTurns })}
          </caption>
          <thead className="text-[11px] text-tx-tertiary">
            <tr>
              <th scope="col" className="py-1.5 pl-3 pr-1 text-left font-medium">{t("novelStudio.dialogue.columns.name")}</th>
              {COLUMNS.map((column) => (
                <th key={column} scope="col" className="px-1.5 py-1.5 font-medium last:pr-3" title={t(`novelStudio.dialogue.columnHints.${column}`)}>
                  {t(`novelStudio.dialogue.columns.${column}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {speakers.map((speaker) => (
              <tr key={speaker.characterId || "unknown"} className="border-t border-app-border/50">
                <th scope="row" className="max-w-[84px] truncate py-1.5 pl-3 pr-1 text-left font-medium text-tx-primary" title={speaker.name}>
                  {speaker.name}
                </th>
                <td className="px-1.5">{speaker.turns}</td>
                <td className={cn("px-1.5", overLimit(speaker) && alarm)}>
                  {speaker.avgSentenceChars}
                  {speaker.maxSentenceChars !== null && <span className="font-normal opacity-70">/{speaker.maxSentenceChars}</span>}
                </td>
                <td className="px-1.5">{percent(speaker.questionRatio)}</td>
                <td className="px-1.5">{percent(speaker.exclamationRatio)}</td>
                <td className="px-1.5">{percent(speaker.ellipsisRatio)}</td>
                <td className={cn("px-1.5", speaker.bannedHits > 0 && alarm)}>{speaker.bannedHits}</td>
                <td className={cn("px-1.5 pr-3", speaker.bookishHits > 0 && alarm)}>{speaker.bookishHits}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {convergence.map((pair) => (
        <div key={pair.characterIds.join()} role="alert" className="flex gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-200">
          <Users size={14} className="mt-0.5 shrink-0" />
          <p>
            <strong className="font-semibold">{t("novelStudio.dialogue.convergence", { a: pair.names[0], b: pair.names[1] })}</strong>
            {" "}
            {t("novelStudio.dialogue.convergenceDetail", { average: pair.avgDiff, question: percent(pair.questionDiff) })}
          </p>
        </div>
      ))}
      {issues.length > 0 ? (
        <ul className="-mx-1 space-y-0.5">
          {issues.map((issue) => (
            <IssueRow
              key={issue.id}
              issue={issue}
              label={`${issueLabel(issue)} · ${issue.characterName}`}
              onLocate={() => locate(issue)}
              actions={canRewrite && issue.type !== "convergence" && (
                <MiniButton onClick={() => requestPolish({ startLine: issue.line, endLine: issue.endLine ?? issue.line })}>
                  <Sparkles size={12} />
                  {t("novelStudio.lint.rewrite")}
                </MiniButton>
              )}
            />
          ))}
        </ul>
      ) : (
        <p className="px-1 text-xs leading-5 text-tx-tertiary">{t("novelStudio.dialogue.clean")}</p>
      )}
    </div>
  );
}
