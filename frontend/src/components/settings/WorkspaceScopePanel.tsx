import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Download, FolderInput, Loader2, RefreshCw } from "lucide-react";
import { getServerUrl } from "@/lib/api";
import { getAccessToken } from "@/lib/authSession";
import {
  fetchSyncScopes, exportSyncScope, copySyncScopeToPersonal,
  type SyncScopesResponse, type SyncScopeStatus,
} from "@/lib/syncLocalApi";

// The local transport may switch user or server while an async GET is pending.
// Never reuse the previous account's scope names, counts or recovery response.
const identity = () => JSON.stringify([getServerUrl(), getAccessToken()]);
const identityEvents = [
  "nowen:token-changed", "nowen:server-url-changed", "nowen:desktop-sync-changed",
  "nowen:mobile-sync-settings-changed", "storage",
];
const refreshEvents = ["nowen:workspace-changed", "nowen:mobile-sync-status-changed", "focus"];

type Snapshot = { identity: string; result: SyncScopesResponse };

// A workspace may have no pending records while other devices are behind.
// These states describe this local scope and its queue, never a cloud receipt.
function scopeState(scope: SyncScopeStatus) {
  if (scope.accessStatus === "access_revoked") return "accessRevoked";
  if (scope.canWrite === 0) return "workspaceReadOnly";
  if (scope.accessStatus === "replan_required") return "replanning";
  if (scope.conflictCount > 0) return "workspaceConflict";
  if (scope.lastError) return "workspaceError";
  if ((scope.inflightMutations ?? 0) > 0) return "workspaceInFlight";
  if (scope.pendingMutations > 0) return "workspacePending";
  return "workspaceNoQueued";
}

function recordedTime(time: string | null | undefined, locale: string) {
  if (!time) return null;
  // Desktop SQLite datetime('now') is UTC. Native uses ISO timestamps.
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time) ? time.replace(" ", "T") + "Z" : time;
  const value = new Date(normalized);
  return Number.isNaN(value.getTime()) ? null : value.toLocaleString(locale);
}

export function WorkspaceScopePanel({ reloadKey = 0 }: { reloadKey?: number }) {
  const { t, i18n } = useTranslation();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<"load" | "recovery" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const lifecycle = useRef(0);
  const requestSequence = useRef(0);
  const requestInFlight = useRef(false);
  const refreshPending = useRef(false);
  const live = useRef(false);
  const action = useRef(0);
  const actionBusy = useRef(false);
  const activeProfile = useRef<string | null | undefined>(undefined);

  const reload = useCallback(async () => {
    if (!live.current) return;
    if (requestInFlight.current) {
      refreshPending.current = true;
      return;
    }
    requestInFlight.current = true;
    const start = identity();
    const seq = ++requestSequence.current;
    setLoading(true);
    try {
      const result = await fetchSyncScopes();
      if (!live.current || requestSequence.current !== seq || start !== identity()) return;
      // Responses are profile-scoped. Reject internally mismatched rows rather
      // than combining diagnostics from different identities.
      if (result.profileId !== undefined && result.items.some(row => row.profileId !== result.profileId)) {
        throw new Error("Invalid scope profile");
      }
      const profile = result.profileId === undefined ? result.items[0]?.profileId : result.profileId;
      if (activeProfile.current !== undefined && activeProfile.current !== profile) {
        lifecycle.current++;
        action.current++;
        actionBusy.current = false;
        setBusy(null);
        setNotice(null);
      }
      activeProfile.current = profile;
      setSnapshot({ identity: start, result });
      setError(null);
    } catch {
      if (!live.current || requestSequence.current !== seq || start !== identity()) return;
      activeProfile.current = null;
      actionBusy.current = false;
      setBusy(null);
      setNotice(null);
      setSnapshot(null);
      setError("load");
    } finally {
      if (live.current && requestSequence.current === seq) {
        requestInFlight.current = false;
        setLoading(false);
        if (refreshPending.current) {
          refreshPending.current = false;
          void reload();
        }
      }
    }
  }, []);

  useEffect(() => {
    live.current = true;
    const resetIdentity = (event: Event) => {
      if (event.type === "storage" && (event as StorageEvent).key
        && !["nowen-token", "nowen-server-url", "nowen-refresh-token"].includes((event as StorageEvent).key!)) return;
      lifecycle.current++;
      requestSequence.current++;
      requestInFlight.current = false;
      refreshPending.current = false;
      action.current++;
      actionBusy.current = false;
      activeProfile.current = undefined;
      setSnapshot(null);
      setError(null);
      setNotice(null);
      setBusy(null);
      void reload();
    };
    const refresh = () => { void reload(); };
    identityEvents.forEach(event => window.addEventListener(event, resetIdentity));
    refreshEvents.forEach(event => window.addEventListener(event, refresh));
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 10_000);
    void reload();
    return () => {
      live.current = false;
      requestSequence.current++;
      lifecycle.current++;
      action.current++;
      requestInFlight.current = false;
      refreshPending.current = false;
      window.clearInterval(timer);
      identityEvents.forEach(event => window.removeEventListener(event, resetIdentity));
      refreshEvents.forEach(event => window.removeEventListener(event, refresh));
    };
  }, [reload]);

  useEffect(() => { if (reloadKey > 0) void reload(); }, [reloadKey, reload]);

  const visible = snapshot?.identity === identity() ? snapshot : null;
  const items = visible?.result.items.filter(item => item.workspaceId) ?? [];
  const known = new Set(items.map(item => item.scopeKey));
  const unknown = visible?.result.recovery?.scopes.filter(scope =>
    scope.scopeKey !== "personal" && !known.has(scope.scopeKey)
      && scope.pendingMutations + scope.inflightMutations + scope.conflictCount > 0) ?? [];

  const recover = async (scope: SyncScopeStatus, copy: boolean) => {
    if (!visible || loading || busy || actionBusy.current || scope.accessStatus !== "access_revoked") return;
    const startIdentity = identity();
    const epoch = lifecycle.current;
    const profileId = visible.result.profileId ?? scope.profileId;
    // Keep recovery bound to the profile and identity that supplied the row.
    const current = () => live.current && startIdentity === identity() && lifecycle.current === epoch
      && activeProfile.current === (profileId || undefined);
    if (!current()) return;
    if (copy && !window.confirm(t("conflictCenter.confirmCopyRecovery"))) return;
    if (!current()) return;
    const id = ++action.current;
    actionBusy.current = true;
    setBusy(scope.scopeKey);
    setError(null);
    setNotice(null);
    try {
      if (copy) {
        await copySyncScopeToPersonal(scope.scopeKey, profileId || undefined);
        if (!current() || action.current !== id) return;
        setNotice(t("syncSettingsTab.workspaceCopySuccess"));
        await reload();
      } else {
        const payload = await exportSyncScope(scope.scopeKey, profileId || undefined);
        if (!current() || action.current !== id) return;
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        try {
          const anchor = document.createElement("a");
          anchor.href = url;
          const name = (scope.workspaceName || scope.workspaceId || "workspace").replace(/[<>:"/\\|?*]/g, "_");
          anchor.download = `nowen-${name}-recovery.json`;
          anchor.click();
          setNotice(t("conflictCenter.recoveryExported"));
        } finally { URL.revokeObjectURL(url); }
      }
    } catch {
      if (current() && action.current === id) setError("recovery");
    } finally {
      if (action.current === id) {
        actionBusy.current = false;
        if (live.current) setBusy(null);
      }
    }
  };

  const openConflicts = () => {
    const panel = document.getElementById("workspace-sync-conflict-center");
    panel?.scrollIntoView?.({ block: "start" });
    panel?.focus();
  };

  if (loading && !visible) return <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
    <Loader2 className="h-3.5 w-3.5 animate-spin" />{t("syncSettingsTab.loadingWorkspace")}
  </div>;
  if (!items.length && !unknown.length && !error) return null;

  return (
    <section className="space-y-3" aria-label={t("syncSettingsTab.workspaceSync")}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t("syncSettingsTab.workspaceSync")}</h3>
        <button type="button" disabled={loading || !!busy}
          onClick={() => { void reload(); }}
          className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs hover:bg-accent disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />{t("syncSettingsTab.workspaceRefresh")}
        </button>
      </div>
      <p className="text-xs text-muted-foreground">{t("syncSettingsTab.workspaceEvidenceHint")}</p>
      <div className="space-y-2">
        {items.map(scope => {
          const frozen = scope.accessStatus !== "active" || scope.canWrite === 0;
          const inflight = scope.inflightMutations;
          const time = recordedTime(scope.lastSyncAt, i18n.language);
          return (
            <div key={scope.scopeKey} className="rounded-lg border p-3 text-xs" data-testid="workspace-sync-scope">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="break-words font-medium">{scope.workspaceName || scope.workspaceId}</p>
                  <p className="mt-1 text-muted-foreground">
                    {t("syncSettingsTab.workspaceSummary", {
                      role: scope.role ? t(`workspaceMembers.roles.${scope.role}`, { defaultValue: scope.role }) : t("syncSettingsTab.member"),
                      pending: scope.pendingMutations, conflicts: scope.conflictCount,
                    })}
                  </p>
                </div>
                <span className={`shrink-0 ${scope.accessStatus === "access_revoked" || scope.lastError || scope.conflictCount > 0 ? "text-destructive" : frozen ? "text-amber-600" : "text-muted-foreground"}`}>
                  {t(`syncSettingsTab.${scopeState(scope)}`)}
                </span>
              </div>
              <div className="mt-3 grid gap-1.5 text-muted-foreground sm:grid-cols-2">
                <span>{t(`syncSettingsTab.${frozen ? "workspaceFrozenQueue" : "workspaceActiveQueue"}`, { count: scope.pendingMutations })}</span>
                <span>{inflight === undefined ? t("syncSettingsTab.workspaceInFlightUnknown") : t("syncSettingsTab.workspaceInFlightCount", { count: inflight })}</span>
                <span>{t(`syncSettingsTab.${frozen ? "workspaceFrozenConflicts" : "workspaceActiveConflicts"}`, { count: scope.conflictCount })}</span>
                <span>{time ? t("syncSettingsTab.workspaceLastCheck", { time }) : t("syncSettingsTab.workspaceLastCheckUnknown")}</span>
              </div>
              {frozen ? <p className="mt-3 flex gap-2 text-muted-foreground">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                {scope.accessStatus === "access_revoked" ? t("syncSettingsTab.workspaceRevokedSafeHint") : t("conflictCenter.frozenHint")}
              </p> : null}
              {scope.accessStatus === "access_revoked" ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" disabled={loading || !!busy} onClick={() => { void recover(scope, false); }}
                    className="inline-flex items-center gap-1 rounded border px-2 py-1 hover:bg-accent disabled:opacity-50">
                    <Download className="h-3.5 w-3.5" />{t("syncSettingsTab.exportLocal")}
                  </button>
                  <button type="button" disabled={loading || !!busy} onClick={() => { void recover(scope, true); }}
                    className="inline-flex items-center gap-1 rounded border px-2 py-1 hover:bg-accent disabled:opacity-50">
                    <FolderInput className="h-3.5 w-3.5" />{t("syncSettingsTab.copyPersonal")}
                  </button>
                </div>
              ) : null}
              {scope.conflictCount > 0 ? <button type="button" onClick={openConflicts} className="mt-2 rounded border px-2 py-1 hover:bg-accent">
                {t("syncSettingsTab.workspaceOpenConflicts")}
              </button> : null}
            </div>
          );
        })}
        {unknown.map(scope => <div key={scope.scopeKey} className="rounded-lg border p-3 text-xs">
          <p className="font-medium">{t("syncSettingsTab.workspaceUnverified")}</p>
          <p className="mt-1 text-muted-foreground">{t("syncSettingsTab.workspaceUnknownRecords", {
            pending: scope.pendingMutations, inflight: scope.inflightMutations, conflicts: scope.conflictCount,
          })}</p>
          <button type="button" onClick={openConflicts} className="mt-2 rounded border px-2 py-1 hover:bg-accent">
            {t("syncSettingsTab.workspaceOpenConflicts")}
          </button>
        </div>)}
      </div>
      {notice ? <p role="status" className="text-xs text-muted-foreground">{notice}</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{t(error === "recovery" ? "syncSettingsTab.workspaceRecoveryFailed" : "syncSettingsTab.workspaceLoadFailed")}</p> : null}
    </section>
  );
}
