import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Archive, ArchiveRestore, RefreshCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "@/lib/api";
import type { Workspace, WorkspaceDeletionPreview } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/lib/toast";
import { WorkspaceBackupDownload } from "@/components/WorkspaceBackupActions";

/** Shared owner/admin review. No mutation occurs before an explicit click, and
 * an unavailable preview or local replica never enables deletion. */
export default function WorkspaceLifecycleReview({
  workspace, onDeleted, onChanged, onClose, onBusy,
}: {
  workspace: Pick<Workspace, "id" | "name">;
  onDeleted: () => void;
  onChanged: () => void;
  onClose: () => void;
  onBusy?: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<WorkspaceDeletionPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const epoch = useRef(0);
  const load = useCallback(async () => {
    const request = ++epoch.current;
    setPreview(null);
    setConfirmName("");
    setError("");
    setLoading(true);
    try {
      const result = await api.getWorkspaceDeletionPreview(workspace.id);
      if (epoch.current !== request) return;
      if (result.workspaceId !== workspace.id) throw new Error("workspace preview identity mismatch");
      setPreview(result);
    } catch {
      if (epoch.current === request) setError(t("workspaceManagement.lifecycle.previewFailed"));
    } finally {
      if (epoch.current === request) setLoading(false);
    }
  }, [workspace.id, t]);
  useEffect(() => { void load(); return () => { epoch.current++; }; }, [load]);
  const begin = () => { setBusy(true); onBusy?.(true); setError(""); };
  const finish = () => { setBusy(false); onBusy?.(false); };
  const archiveOrRestore = async () => {
    if (!preview || preview.requiresServer || busy) return;
    begin();
    try {
      if (preview.archivedAt) await api.restoreWorkspace(workspace.id);
      else await api.archiveWorkspace(workspace.id);
      toast.success(t(preview.archivedAt ? "workspaceManagement.lifecycle.restored" : "workspaceManagement.lifecycle.archived"));
      onChanged();
    } catch {
      setError(t("workspaceManagement.lifecycle.changeFailed"));
    } finally { finish(); }
  };
  const deleteReviewed = async () => {
    if (!preview?.canDelete || preview.requiresServer || confirmName !== preview.workspaceName || busy) return;
    begin();
    try {
      await api.deleteWorkspace(workspace.id, { token: preview.token, confirmName });
      toast.success(t("workspaceManagement.deleteSuccess"));
      onDeleted();
    } catch {
      // Any stale/failed request must force a fresh count and a new confirmation.
      await load();
      setError(t("workspaceManagement.lifecycle.deleteFailed"));
    } finally { finish(); }
  };
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-700 dark:text-amber-300">
        <Archive className="h-4 w-4 shrink-0" />
        <span>{t("workspaceManagement.lifecycle.archiveHint")}</span>
      </div>
      {loading && <p role="status" className="flex items-center gap-2 text-xs text-tx-secondary"><Loader2 className="h-4 w-4 animate-spin" />{t("workspaceManagement.lifecycle.loading")}</p>}
      {error && <p role="alert" className="text-xs text-rose-600 dark:text-rose-300">{error}</p>}
      {preview && (
        <>
          <div className="max-h-52 overflow-auto rounded-xl border border-app-border/80 bg-app-surface/75 p-3" aria-label={t("workspaceManagement.lifecycle.impact")}>
            <h4 className="mb-2 text-xs font-semibold">{t("workspaceManagement.lifecycle.impact")}</h4>
            {preview.resources.filter(row => row.count > 0).map(row => (
              <div key={row.resource + ":" + row.disposition} className="flex items-start justify-between gap-2 py-1 text-xs">
                <span className="min-w-0 break-words">{t("workspaceManagement.lifecycle.resources." + row.resource, { defaultValue: row.resource })} · {row.count}</span>
                <span className={row.disposition === "blocked" ? "shrink-0 font-semibold text-rose-600 dark:text-rose-300" : "shrink-0 text-tx-secondary"}>
                  {t("workspaceManagement.lifecycle.disposition." + row.disposition)}
                </span>
              </div>
            ))}
          </div>
          <p className="text-xs text-tx-secondary">{t("workspaceManagement.lifecycle.backupHint")}</p>
          {preview.resources.some(row => row.resource === "workspace_operation_audit" && row.count > 0)
            && <p className="text-xs text-amber-700 dark:text-amber-300">{t("workspaceManagement.lifecycle.auditDeletionHint")}</p>}

          {!preview.requiresServer && <WorkspaceBackupDownload workspaceId={workspace.id} disabled={busy}/>}
          {preview.requiresServer ? (
            <p role="alert" className="text-xs text-rose-600">{t("workspaceManagement.lifecycle.requiresServer")}</p>
          ) : (
            <Button variant="outline" onClick={() => void archiveOrRestore()} disabled={busy} className="w-full">
              {preview.archivedAt ? <ArchiveRestore className="mr-1.5 h-4 w-4"/> : <Archive className="mr-1.5 h-4 w-4"/>}
              {t(preview.archivedAt ? "workspaceManagement.lifecycle.restoreAction" : "workspaceManagement.lifecycle.archiveAction")}
            </Button>
          )}
          {!preview.canDelete && !preview.requiresServer && <p role="alert" className="flex items-start gap-2 text-xs text-rose-600 dark:text-rose-300"><AlertTriangle className="h-4 w-4 shrink-0"/>{t("workspaceManagement.lifecycle.blocked")}</p>}
          {preview.canDelete && !preview.requiresServer && (
            <label className="block space-y-2 text-xs">
              <span className="block text-rose-600 dark:text-rose-300">{t("workspaceManagement.lifecycle.confirmHint", { name: preview.workspaceName })}</span>
              <Input value={confirmName} onChange={e => setConfirmName(e.target.value)} disabled={busy} autoComplete="off" aria-label={t("workspaceManagement.lifecycle.confirmInput")} />
            </label>
          )}
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => void load()} disabled={busy || loading}><RefreshCcw className="mr-1 h-3 w-3"/>{t("workspaceManagement.lifecycle.refresh")}</Button>
        <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button variant="destructive" size="sm" onClick={() => void deleteReviewed()} disabled={busy || loading || !preview?.canDelete || preview.requiresServer || confirmName !== preview.workspaceName}>
          {busy && <Loader2 className="mr-1 h-3 w-3 animate-spin"/>}{t("workspaceManagement.confirmDelete")}
        </Button>
      </div>
    </div>
  );
}
