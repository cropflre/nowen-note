import { useEffect, useMemo, useRef, useState } from "react";
import { Folder, FolderInput, Loader2, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useVisibleViewport } from "@/hooks/useVisibleViewport";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import type { Notebook } from "@/types";
import { useTranslation } from "react-i18next";
import { buildNotebookTree } from "./notebookTree";
import { NotebookTreeItem } from "./NotebookTreeItem";

interface PickerProps {
  notebooks: Notebook[];
  onPick: (notebookId: string) => void | Promise<void>;
  onClose: () => void;
  move?: {
    currentNotebookId: string;
    title: string;
    description: string;
    initialTarget: () => string | null;
  };
}

export function NotebookPickerModal({ isOpen, ...props }: PickerProps & { isOpen: boolean }) {
  return isOpen ? <NotebookPicker {...props} /> : null;
}

function NotebookPicker({ notebooks, onPick, onClose, move }: PickerProps) {
  const { t } = useTranslation();
  const [selectedId, setSelectedId] = useState<string | null>(move?.initialTarget ?? null);
  const [query, setQuery] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useVisibleViewport(true);
  const tree = useMemo(() => buildNotebookTree(notebooks), [notebooks]);
  const term = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!term) return null;
    const matches: { notebook: Notebook; parentPath: string }[] = [];
    function visit(nodes: Notebook[], parentPath: string) {
      for (const notebook of nodes) {
        const path = parentPath ? `${parentPath} / ${notebook.name}` : notebook.name;
        if (path.toLowerCase().includes(term)) matches.push({ notebook, parentPath });
        if (notebook.children?.length) visit(notebook.children, path);
      }
    }
    visit(tree, "");
    return matches;
  }, [term, tree]);

  const canSubmit = !!selectedId && selectedId !== move?.currentNotebookId && !submitting && (
    results ? results.some(item => item.notebook.id === selectedId) : notebooks.some(nb => nb.id === selectedId)
  );
  const back = useRef<() => void>(onClose);
  back.current = () => {
    if (submitting) return;
    if (query) setQuery("");
    else onClose();
  };
  useEffect(() => {
    const sheet = dialog.current!;
    sheet.showModal();
    const unregister = registerMobileBackHandler("modal", () => back.current());
    return () => {
      unregister();
      sheet.close();
    };
  }, []);

  const title = move?.title ?? t("common.selectNotebook");
  // 横屏键盘可能只留下一两行高度，将关闭、搜索和确认合并到一行，保留可滚动的目录区。
  const compact = viewport.height < 300;
  const Icon = move ? FolderInput : Folder;
  const rowProps = { selectedId, currentNotebookId: move?.currentNotebookId, onSelect: setSelectedId };
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      aria-busy={submitting}
      data-swipe-blocker="notebook-picker"
      onCancel={event => { event.preventDefault(); back.current(); }}
      onClick={event => { if (event.target === event.currentTarget && !submitting) onClose(); }}
      className="fixed inset-auto m-0 max-h-none max-w-none border-0 bg-transparent p-0 text-tx-primary backdrop:bg-black/40"
      style={viewport}
    >
      <div
        className="pointer-events-none flex h-full items-end justify-center pt-[var(--safe-area-top)] md:items-center md:p-4"
      >
        <div className={cn(
          "pointer-events-auto max-h-full w-full overflow-hidden rounded-t-2xl border border-app-border bg-app-elevated pb-[var(--safe-area-bottom)] shadow-2xl md:max-w-[380px] md:rounded-xl md:pb-0",
          compact ? "grid grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)]" : "flex flex-col",
        )}>
          <div className={cn("flex shrink-0 items-center gap-2 py-1", compact ? "pl-1" : "px-4")}>
            {!compact && <>
              <Icon size={18} className="shrink-0 text-accent-primary" />
              <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
            </>}
            <button type="button" aria-label={t("common.close")} disabled={submitting} onClick={onClose}
              className="flex size-11 shrink-0 items-center justify-center rounded-lg text-tx-secondary hover:bg-app-hover focus-visible:ring-2 focus-visible:ring-accent-primary md:[@media(pointer:fine)]:size-8">
              <X size={18} />
            </button>
          </div>
          {viewport.height >= 360 && (
            <p className="shrink-0 truncate px-4 pb-2 text-xs text-tx-secondary">{move?.description ?? t("common.selectNotebookHint")}</p>
          )}
          <div className={cn("flex shrink-0 items-center gap-2 rounded-lg border border-app-border bg-app-bg pl-3 focus-within:border-accent-primary",
            compact ? "my-auto" : "mx-3 mb-2")}>
            <Search size={16} className="shrink-0 text-tx-tertiary" />
            <input type="search" value={query} onChange={event => setQuery(event.target.value)}
              aria-label={t("fileExplorer.searchFolders")} placeholder={t("fileExplorer.searchFolders")}
              className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none md:[@media(pointer:fine)]:h-9 md:[@media(pointer:fine)]:text-sm [&::-webkit-search-cancel-button]:hidden" />
            {query && (
              <button type="button" aria-label={t("auditI18n.clearSearch")} onClick={() => setQuery("")}
                className="flex size-11 shrink-0 items-center justify-center text-tx-secondary md:[@media(pointer:fine)]:size-9">
                <X size={16} />
              </button>
            )}
          </div>
          <div className={cn("min-h-0 overflow-y-auto overscroll-contain border-y border-app-border px-2",
            compact ? "col-span-full row-start-2" : "py-2")}>
            {results ? results.map(({ notebook, parentPath }) => (
              <NotebookTreeItem key={notebook.id} notebook={notebook} parentPath={parentPath} depth={0} {...rowProps} />
            )) : tree.map(notebook => (
              <NotebookTreeItem key={notebook.id} notebook={notebook} depth={0} {...rowProps} />
            ))}
            {(results ?? tree).length === 0 && (
              <p role="status" className="py-4 text-center text-xs text-tx-secondary">
                {results ? t("mindMap.noResults") : t("noteList.noNotebooks")}
              </p>
            )}
          </div>
          <div className={cn("flex shrink-0 justify-end gap-2", compact ? "col-start-3 row-start-1 items-center px-2" : "px-4 py-2")}>
            {!compact && <Button variant="ghost" size="sm" className="h-11 flex-1 md:[@media(pointer:fine)]:h-8 md:flex-none" disabled={submitting} onClick={onClose}>
              {t("common.cancel")}
            </Button>}
            <Button size="sm" className="h-11 flex-1 gap-2 md:[@media(pointer:fine)]:h-8 md:flex-none" disabled={!canSubmit}
              onClick={async () => {
                if (!canSubmit) return;
                setSubmitting(true);
                try { await onPick(selectedId); } finally { setSubmitting(false); }
              }}>
              {submitting && <Loader2 size={16} className="motion-safe:animate-spin" />}
              {move ? t("noteList.moveButton") : t("common.confirm")}
            </Button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
