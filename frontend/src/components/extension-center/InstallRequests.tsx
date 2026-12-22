import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Inbox } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ExtensionListing } from "@/lib/extensionCatalog";
import { pluginApi, PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, type PluginInstallRequest } from "@/lib/pluginApi";
import { formatAppDate } from "@/lib/dateTime";
import { toast } from "@/lib/toast";
import { describeExtensionError } from "./extensionCenterUi";

/** Administrators get every open request, members their own. Nothing is requested from servers without the feature. */
export function useInstallRequests(enabled: boolean) {
  const { t } = useTranslation();
  const [requests, setRequests] = useState<PluginInstallRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const current = ++generation.current;
    const rows = await pluginApi.installRequests().catch(() => null);
    if (rows && current === generation.current) setRequests(rows);
  }, []);
  useEffect(() => {
    if (!enabled) { generation.current += 1; setRequests([]); return; }
    const refresh = () => { void reload(); };
    refresh();
    window.addEventListener(PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, refresh);
    return () => { generation.current += 1; window.removeEventListener(PLUGIN_CONTRIBUTIONS_CHANGED_EVENT, refresh); };
  }, [enabled, reload]);
  const run = useCallback(async (operation: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await operation(); toast.success(done); }
    catch (error) { toast.error(describeExtensionError(error, t)); }
    finally { setBusy(false); await reload(); }
  }, [reload, t]);
  return {
    requests, busy,
    request: (listing: ExtensionListing) => void run(() => pluginApi.requestInstall(listing.id), t("extensionCenter.request.sent", { name: listing.name })),
    reject: (row: PluginInstallRequest) => void run(() => pluginApi.rejectInstallRequest(row.id), t("extensionCenter.request.rejectedToast", { name: row.pluginName })),
  };
}

/** Accepting a request is the ordinary install or permission review; there is no shortcut around it. */
export function InstallRequestList({ requests, listings, busy, onReview, onReject }: {
  requests: readonly PluginInstallRequest[]; listings: readonly ExtensionListing[]; busy: boolean;
  onReview: (listing: ExtensionListing) => void; onReject: (request: PluginInstallRequest) => void;
}) {
  const { t } = useTranslation();
  if (!requests.length) return null;
  return <section aria-labelledby="extension-requests-heading" className="space-y-2 rounded-2xl border border-app-border/85 bg-app-surface p-4">
    <h2 id="extension-requests-heading" className="flex items-center gap-1.5 text-sm font-semibold text-tx-primary">
      <Inbox size={15} aria-hidden />{t("extensionCenter.request.heading", { count: requests.length })}
    </h2>
    <ul className="divide-y divide-app-border/60">
      {requests.map((row) => {
        const listing = listings.find((item) => item.kind === "plugin" && item.id === row.pluginId);
        return <li key={row.id} className="flex flex-wrap items-center gap-2 py-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-tx-primary">{row.pluginName}</p>
            <p className="text-xs text-tx-secondary">{t("extensionCenter.request.from", { name: row.requesterName || row.requestedBy, date: formatAppDate(row.createdAt) })}</p>
          </div>
          <Button size="sm" disabled={busy || !listing} title={listing ? undefined : t("extensionCenter.request.missing")} className="min-h-10 md:min-h-8" onClick={() => listing && onReview(listing)}>
            {t("extensionCenter.request.review")}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} className="min-h-10 md:min-h-8" onClick={() => onReject(row)}>{t("extensionCenter.request.reject")}</Button>
        </li>;
      })}
    </ul>
  </section>;
}
