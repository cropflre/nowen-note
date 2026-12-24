import { useTranslation } from "react-i18next";
import appI18n from "@/i18n";
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ShieldCheck, UsersRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  resolveRoundTripPermissionExport,
  subscribeRoundTripPermissionExports,
  type RoundTripPermissionExportRequest,
} from "@/lib/roundTripPermissionExport";
import { useOverlayEscape } from "@/hooks/useOverlayEscape";

function ExportDialog({ request }: { request: RoundTripPermissionExportRequest }) {
  useTranslation();
  const [includePermissions, setIncludePermissions] = useState(false);
  const finish = (value: boolean) => resolveRoundTripPermissionExport(request.id, value);

  const panelRef = useOverlayEscape<HTMLDivElement>(true, () => finish(false));

  return createPortal(
    <div ref={panelRef} tabIndex={-1} className="fixed inset-0 z-[13000] flex items-end justify-center bg-black/50 p-0 outline-none backdrop-blur-[1px] sm:items-center sm:p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-lg overflow-hidden rounded-t-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950 sm:rounded-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="flex min-w-0 items-start gap-2.5">
            <ShieldCheck size={20} className="mt-0.5 shrink-0 text-violet-600" />
            <div>
              <h2 className="font-semibold text-zinc-900 dark:text-zinc-100">{appI18n.t("importShareUi.exportTitle")}</h2>
              <p className="mt-0.5 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
                {appI18n.t("importShareUi.exportHint")}
              </p>
            </div>
          </div>
          <button type="button" onClick={() => finish(false)} className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900" aria-label={appI18n.t("importShareUi.defaultExport")}>
            <X size={18} />
          </button>
        </header>

        <div className="p-4">
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-900/50 dark:bg-violet-500/5">
            <input
              type="checkbox"
              checked={includePermissions}
              onChange={(event) => setIncludePermissions(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-violet-600"
            />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-violet-900 dark:text-violet-200">
                <UsersRound size={15} /> {appI18n.t("importShareUi.includePermissions")}
              </span>
              <span className="mt-1 block text-xs leading-5 text-violet-700/80 dark:text-violet-300/80">
                {appI18n.t("importShareUi.exportContents")}
              </span>
            </span>
          </label>
          <p className="mt-3 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
            {appI18n.t("importShareUi.exportMappingHint")}
          </p>
        </div>

        <footer className="flex justify-end gap-2 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <Button variant="outline" onClick={() => finish(false)}>{appI18n.t("importShareUi.withoutPermissions")}</Button>
          <Button onClick={() => finish(includePermissions)}>
            {includePermissions ? appI18n.t("importShareUi.withPermissions") : appI18n.t("importShareUi.continueExport")}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

export default function RoundTripPermissionExportCenter() {
  const [requests, setRequests] = useState<RoundTripPermissionExportRequest[]>([]);
  useEffect(() => subscribeRoundTripPermissionExports(setRequests), []);
  const active = requests[0];
  return active ? <ExportDialog key={active.id} request={active} /> : null;
}
