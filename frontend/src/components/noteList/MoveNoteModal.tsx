import { useEffect, useState, useRef } from "react";
import { FolderInput, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Notebook } from "@/types";
import { useTranslation } from "react-i18next";
import { resolveDefaultMoveNotebook } from "@/lib/moveNoteMemory";
import { buildNotebookTree } from "./notebookTree";
import { NotebookTreeItem } from "./NotebookTreeItem";

export function MoveNoteModal({
  isOpen, noteTitle, count, currentNotebookId, notebooks, sourceWorkspaceId, onMove, onClose,
}: {
  isOpen: boolean; noteTitle: string; count?: number; currentNotebookId: string;
  notebooks: Notebook[];
  /**
   * 源笔记所在的工作区（null = 个人空间）。候选目标会被严格限制到同一个
   * workspace，以匹配后端 PUT /notes/:id 的 "CROSS_WORKSPACE_MOVE_FORBIDDEN"
   * 校验——避免用户在"混合列表"状态下选到另一空间的笔记本后收到 400。
   *
   * 不传（undefined） → 不做过滤，回落到旧行为（给所有 notebooks）。
   */
  sourceWorkspaceId?: string | null;
  onMove: (notebookId: string) => void; onClose: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { t } = useTranslation();
  // 归一化：workspaceId 为 undefined/"" 都视作 null（= 个人空间）
  const normalizedSrc = sourceWorkspaceId === undefined ? undefined : (sourceWorkspaceId || null);
  const filteredNotebooks =
    normalizedSrc === undefined
      ? notebooks
      : notebooks.filter((nb) => (nb.workspaceId || null) === normalizedSrc);
  const tree = buildNotebookTree(filteredNotebooks);
  const isBulk = (count || 1) > 1;

  const filteredNotebooksRef = useRef(filteredNotebooks);
  filteredNotebooksRef.current = filteredNotebooks;

  useEffect(() => {
    if (isOpen) {
      setSelectedId(
        resolveDefaultMoveNotebook(normalizedSrc, filteredNotebooksRef.current, currentNotebookId),
      );
    }
  }, [isOpen, normalizedSrc, currentNotebookId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-[360px] mx-4 max-h-[80vh] bg-app-elevated border border-app-border rounded-xl shadow-2xl flex flex-col overflow-hidden"
        style={{ animation: "contextMenuIn 0.15s ease-out" }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-app-border">
          <div className="flex items-center gap-2 min-w-0">
            <FolderInput size={16} className="text-accent-primary shrink-0" />
            <span className="text-sm font-medium text-tx-primary truncate">
              {isBulk ? t('noteList.moveNotesTitle', { count }) : t('noteList.moveNote')}
            </span>
          </div>
          <button onClick={onClose} className="p-1 rounded-md hover:bg-app-hover text-tx-tertiary">
            <X size={16} />
          </button>
        </div>
        <div className="px-4 py-2 text-xs text-tx-tertiary truncate border-b border-app-border">
          {isBulk
            ? t('noteList.selectedCount', { count })
            : (noteTitle || t('common.untitledNote'))}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <div className="p-2">
            {tree.map((nb) => (
              <NotebookTreeItem
                key={nb.id}
                notebook={nb}
                depth={0}
                selectedId={selectedId}
                currentNotebookId={currentNotebookId}
                onSelect={setSelectedId}
              />
            ))}
            {tree.length === 0 && (
              <p className="text-xs text-tx-tertiary text-center py-4">{t('noteList.noNotebooks')}</p>
            )}
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-app-border">
          <Button variant="ghost" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            size="sm"
            disabled={!selectedId || selectedId === currentNotebookId}
            onClick={() => selectedId && onMove(selectedId)}
            className="bg-accent-primary text-white hover:bg-accent-primary/90 disabled:opacity-40"
          >
            {t('noteList.moveButton')}
          </Button>
        </div>
      </div>
    </div>
  );
}
