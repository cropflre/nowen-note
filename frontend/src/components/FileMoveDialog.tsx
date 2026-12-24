import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Folder, FolderInput, Search, X } from "lucide-react";
import { api } from "@/lib/api";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { chunkIds, folderPath, type AssetFolder } from "@/lib/fileExplorerModel";
import { registerMobileBackHandler } from "@/lib/mobileBackNavigation";
import "@/components/permission-dialog-playful.css";

export default function FileMoveDialog({ ids, currentFolderId, folderToMove, expectedFolderIds, onClose, onMoved }: {
  ids: string[];
  currentFolderId?: string | null;
  folderToMove?: AssetFolder;
  expectedFolderIds?: Record<string, string | null>;
  onClose: () => void;
  onMoved: (folderId: string | null, folderName: string | null) => void;
}) {
  const { t } = useTranslation();
  const [folders, setFolders] = useState<AssetFolder[]>([]);
  const [target, setTarget] = useState(folderToMove?.parentId ?? currentFolderId ?? "");
  const [search, setSearch] = useState("");
  const [expected, setExpected] = useState(expectedFolderIds);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => registerMobileBackHandler("modal", () => { if (!saving) onClose(); return true; }), [onClose, saving]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    let stale = false;
    const positions = folderToMove ? Promise.resolve(undefined)
      : expectedFolderIds && ids.every((id) => Object.hasOwn(expectedFolderIds, id)) ? Promise.resolve(expectedFolderIds)
      : Promise.all(ids.map((id) => api.files.get(id))).then((files) => Object.fromEntries(files.map((file) => [file.id, file.folderId])));
    Promise.all([api.attachmentFolders.list(), positions]).then(([result, sources]) => {
      if (stale) return;
      if (result.supported === false) throw new Error(t("fileExplorer.folderUnavailable"));
      setFolders(result.folders); setExpected(sources);
    }).catch((failure: unknown) => {
      if (!stale) setError(failure instanceof Error ? failure.message : t("fileManager.moveFailed"));
    }).finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; previous?.focus(); };
    // These values identify the operation for the lifetime of this modal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const move = async () => {
    setSaving(true);
    try {
      if (folderToMove) {
        const result = await api.attachmentFolders.move(folderToMove.id, target || null);
        toast.success(t("fileExplorer.saved"));
        onMoved(result.parentId, folders.find((folder) => folder.id === result.parentId)?.name || null);
      } else {
        let movedTotal = 0;
        let lastResult: Awaited<ReturnType<typeof api.files.move>> | null = null;
        for (const batchIds of chunkIds(ids)) {
          const batchExpected = expected
            ? Object.fromEntries(batchIds.filter((id) => Object.hasOwn(expected, id)).map((id) => [id, expected[id]]))
            : undefined;
          lastResult = await api.files.move(batchIds, target || null, batchExpected);
          movedTotal += lastResult.moved;
        }
        toast.success(t("fileManager.moved", { count: movedTotal }));
        onMoved(lastResult?.folderId ?? (target || null), lastResult?.folderName ?? null);
      }
      onClose();
    } catch (failure: unknown) {
      toast.error(failure instanceof Error ? failure.message : t("fileManager.moveFailed"));
    } finally { setSaving(false); }
  };
  const choices = folders.map((folder) => ({ ...folder, path: folderPath(folders, folder.id) }))
    .filter((folder) => !folderToMove || !folder.path.some((ancestor) => ancestor.id === folderToMove.id))
    .filter((folder) => folder.path.map((ancestor) => ancestor.name).join("/").toLowerCase().includes(search.toLowerCase()))
    .sort((left, right) => left.path.map((folder) => folder.name).join("/").localeCompare(right.path.map((folder) => folder.name).join("/")));

  return <div className="nowen-perm-backdrop fixed inset-0 z-[130] flex items-end justify-center sm:items-center sm:px-4">
    <div className="absolute inset-0 bg-black/45 backdrop-blur-sm" onClick={() => { if (!saving) onClose(); }} />
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("fileManager.moveFiles")} className="nowen-perm-panel relative flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-app-border outline-none sm:max-w-md sm:rounded-3xl" onKeyDown={(event) => {
      if (event.key === "Escape" && !saving) { event.stopPropagation(); onClose(); }
      if (event.key !== "Tab") return;
      const controls = dialogRef.current?.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled)");
      const first = controls?.[0]; const last = controls?.[controls.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) { event.preventDefault(); first.focus(); }
    }}>
      <div className="nowen-perm-header flex items-center gap-3 px-5 pb-3 pt-5">
        <span className="nowen-perm-emblem flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
          <FolderInput size={18} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-tx-primary">{t("fileManager.moveFiles")}</h2>
          <p className="mt-0.5 truncate text-xs text-tx-tertiary">{t(folderToMove ? "fileExplorer.moveFolderHint" : "fileManager.moveHint", { count: ids.length })}</p>
        </div>
        <button type="button" disabled={saving} onClick={onClose} className="nowen-perm-close rounded-full p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary disabled:opacity-40" aria-label={t("common.close")}>
          <X size={17} />
        </button>
      </div>
      <div className="px-5 pb-4 pt-1">
        {error ? <p role="alert" className="rounded-2xl border border-red-500/25 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-500">{error}</p> : <>
          <div className="flex items-center gap-2 rounded-full border border-app-border bg-app-bg px-3 py-2 focus-within:border-accent-primary focus-within:ring-2 focus-within:ring-accent-primary/20">
            <Search size={14} className="shrink-0 text-tx-tertiary" />
            <input aria-label={t("fileExplorer.searchFolders")} placeholder={t("fileExplorer.searchFolders")} value={search} onChange={(event) => setSearch(event.target.value)} disabled={loading || saving} className="min-w-0 flex-1 bg-transparent text-sm text-tx-primary outline-none placeholder:text-tx-tertiary" />
          </div>
          <div role="group" aria-label={t("fileManager.targetFolder")} className="mt-3 max-h-64 overflow-auto rounded-2xl border border-app-border bg-app-bg/50 p-1.5">
            <button disabled={loading || saving} aria-pressed={!target} className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors ${!target ? "bg-accent-primary/12 font-medium text-accent-primary" : "text-tx-secondary hover:bg-app-hover"}`} onClick={() => setTarget("")}>
              <Folder size={15} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t(folderToMove ? "fileExplorer.rootFolder" : "fileExplorer.unorganized")}</span>
              {!target && <Check size={14} className="nowen-perm-badge shrink-0" />}
            </button>
            {choices.map((folder) => {
              const selected = target === folder.id;
              return (
                <button key={folder.id} disabled={loading || saving} aria-pressed={selected} title={folder.path.map((ancestor) => ancestor.name).join(" / ")} className={`mt-0.5 flex w-full items-center gap-2 rounded-xl py-2 pr-3 text-left text-sm transition-colors ${selected ? "bg-accent-primary/12 font-medium text-accent-primary" : "text-tx-secondary hover:bg-app-hover"}`} style={{ paddingLeft: 12 + (folder.path.length - 1) * 14 }} onClick={() => setTarget(folder.id)}>
                  <Folder size={14} className="shrink-0 opacity-75" />
                  <span className="min-w-0 flex-1 truncate">{folder.path.map((ancestor) => ancestor.name).join(" / ")}</span>
                  {selected && <Check size={14} className="nowen-perm-badge shrink-0" />}
                </button>
              );
            })}
            {!loading && !choices.length && <p className="py-6 text-center text-xs text-tx-tertiary">{t("fileExplorer.noResults")}</p>}
          </div>
        </>}
      </div>
      <div className="flex justify-end gap-2 border-t border-app-border/75 bg-app-hover/20 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3">
        <Button size="sm" variant="outline" className="nowen-perm-pill rounded-full px-4" disabled={saving} onClick={onClose}>{t("common.cancel")}</Button>
        <Button size="sm" className="nowen-perm-pill rounded-full bg-accent-primary px-4 text-white hover:bg-accent-primary/90" disabled={loading || saving || !!error} onClick={move}>{t(saving ? "fileManager.moving" : "fileManager.moveFiles")}</Button>
      </div>
    </div>
  </div>;
}
