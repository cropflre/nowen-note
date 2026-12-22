import { useState } from "react";
import { ChevronRight, ChevronDown, Folder, Check } from "lucide-react";
import type { Notebook } from "@/types";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

export function NotebookTreeItem({
  notebook, depth, selectedId, currentNotebookId, onSelect, parentPath,
}: {
  notebook: Notebook; depth: number; selectedId: string | null;
  currentNotebookId?: string; onSelect: (id: string) => void;
  /** 搜索结果以平铺方式显示，并提供上级路径以区分同名目录。 */
  parentPath?: string;
}) {
  const [expanded, setExpanded] = useState(true);
  const { t } = useTranslation();
  const hasChildren = parentPath === undefined && !!notebook.children?.length;
  const isCurrent = notebook.id === currentNotebookId;
  const isSelected = notebook.id === selectedId;

  return (
    <div>
      <div className="flex items-center" style={{ paddingLeft: `min(${depth * 16}px, 30%)` }}>
        {hasChildren ? (
          <button
            type="button"
            aria-label={`${t(expanded ? "tasks.collapse" : "tasks.expand")} ${notebook.name}`}
            aria-expanded={expanded}
            onClick={() => setExpanded(value => !value)}
            className="flex size-11 shrink-0 items-center justify-center rounded-lg text-tx-secondary hover:bg-app-hover focus-visible:ring-2 focus-visible:ring-accent-primary md:[@media(pointer:fine)]:size-8"
          >
            {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
        ) : parentPath === undefined && <span className="w-11 shrink-0 md:[@media(pointer:fine)]:w-8" />}
        <button
          type="button"
          onClick={() => onSelect(notebook.id)}
          disabled={isCurrent}
          aria-pressed={isSelected}
          className={cn(
            "flex !min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-sm focus-visible:ring-2 focus-visible:ring-accent-primary md:[@media(pointer:fine)]:!min-h-8",
            isCurrent
              ? "opacity-50 cursor-not-allowed"
              : isSelected
                ? "bg-accent-primary/10 text-accent-primary"
                : "text-tx-secondary hover:bg-app-hover hover:text-tx-primary"
          )}
        >
          <Folder size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate">{notebook.name}</span>
            {parentPath && <span className="block truncate text-xs text-tx-secondary" title={parentPath}>{parentPath}</span>}
          </span>
          {isCurrent && <span className="shrink-0 text-xs">{t("common.current")}</span>}
          {isSelected && <Check size={16} className="shrink-0 text-accent-primary" />}
        </button>
      </div>
      {hasChildren && expanded && notebook.children?.map(child => (
        <NotebookTreeItem
          key={child.id}
          notebook={child}
          depth={depth + 1}
          selectedId={selectedId}
          currentNotebookId={currentNotebookId}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}
