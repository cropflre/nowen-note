import { useMemo } from "react";
import type { Notebook } from "@/types";
import { useTranslation } from "react-i18next";
import { resolveDefaultMoveNotebook } from "@/lib/moveNoteMemory";
import { NotebookPickerModal } from "./NotebookPickerModal";

export function MoveNoteModal({
  isOpen, noteTitle, count, currentNotebookId, notebooks, sourceWorkspaceId, onMove, onClose,
}: {
  isOpen: boolean; noteTitle: string; count?: number; currentNotebookId: string;
  notebooks: Notebook[];
  /** null 为个人空间，未传时沿用调用方提供的候选范围。 */
  sourceWorkspaceId?: string | null;
  onMove: (notebookId: string) => void | Promise<void>; onClose: () => void;
}) {
  const { t } = useTranslation();
  const scope = sourceWorkspaceId === undefined ? undefined : (sourceWorkspaceId || null);
  // 先按源笔记的工作区过滤，再构建目录树和搜索路径。
  const choices = useMemo(() => {
    if (!isOpen || scope === undefined) return notebooks;
    return notebooks.filter(nb => (nb.workspaceId || null) === scope);
  }, [isOpen, notebooks, scope]);
  if (!isOpen) return null;
  const isBulk = (count ?? 1) > 1;
  return (
    <NotebookPickerModal
      key={JSON.stringify([scope, currentNotebookId])}
      isOpen
      notebooks={choices}
      onPick={onMove}
      onClose={onClose}
      move={{
        currentNotebookId,
        title: isBulk ? t("noteList.moveNotesTitle", { count }) : t("noteList.moveNote"),
        description: isBulk ? t("noteList.selectedCount", { count }) : (noteTitle || t("common.untitledNote")),
        initialTarget: () => resolveDefaultMoveNotebook(scope, choices, currentNotebookId),
      }}
    />
  );
}
