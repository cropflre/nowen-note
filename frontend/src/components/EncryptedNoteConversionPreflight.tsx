import { useTranslation } from "react-i18next";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "@/lib/api";
import { getOfflineQueueStorageKey } from "@/lib/offlineQueue";
import { inspectBrowserConversionCopies, type BrowserConversionCopies, type EncryptionConversionPreflight } from "@/lib/encryptedNotes/conversionPreflight";
import { Button } from "./ui/button";
import { MobileBackClose } from "@/hooks/useMobileBackClose";


export default function EncryptedNoteConversionPreflight({ noteId, onClose }: { noteId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const labels: Record<string, string> = { history: t("platformUi.pre_history"), blocks: t("platformUi.pre_blocks"), collaboration: t("platformUi.pre_collaboration"), search: t("platformUi.pre_search"), embeddings: t("platformUi.pre_embeddings"), sync: t("platformUi.pre_sync"), attachments: t("platformUi.pre_attachments"), sharing: t("platformUi.pre_sharing"), templates: t("platformUi.pre_templates"), links: t("platformUi.pre_links"), imports: t("platformUi.pre_imports"), folderSync: t("platformUi.pre_folderSync"), embeddedData: t("platformUi.pre_embeddedData"), aiReferences: t("platformUi.pre_aiReferences") };
  const blockers: Record<string, string> = { conversion_not_enabled: t("platformUi.pre_conversion_not_enabled"), unsupported_format: t("platformUi.pre_unsupported_format"), shared_workspace: t("platformUi.pre_shared_workspace"), note_unavailable: t("platformUi.pre_note_unavailable"), active_collaboration: t("platformUi.pre_active_collaboration"), audit_incomplete: t("platformUi.pre_audit_incomplete") };
  const presence = (value: boolean | null) => value === null ? t("platformUi.pre_unknown") : value ? t("platformUi.pre_present") : t("platformUi.pre_absent");
  const headingId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<{ noteId: string; scope: string; server: EncryptionConversionPreflight; browser: BrowserConversionCopies } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const scope = getOfflineQueueStorageKey();
    setLoading(true); setError(false); setResult(null);
    void Promise.all([api.getEncryptionConversionPreflight(noteId), api.getMe()])
      .then(async ([server, user]) => {
        if (cancelled || scope !== getOfflineQueueStorageKey() || server.noteId !== noteId) return;
        const browser = await inspectBrowserConversionCopies(noteId, user.id);
        if (!cancelled && scope === getOfflineQueueStorageKey()) setResult({ noteId, scope, server, browser });
      })
      .catch(() => { if (!cancelled) setError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    const invalidate = () => { cancelled = true; setResult(null); close.current(); };
    const storageChanged = (event: StorageEvent) => {
      if (event.key === null || event.key === "nowen-token" || event.key === "nowen-server-url") invalidate();
    };
    window.addEventListener("nowen:token-changed", invalidate);
    window.addEventListener("nowen:server-url-changed", invalidate);
    window.addEventListener("storage", storageChanged);
    return () => {
      cancelled = true;
      window.removeEventListener("nowen:token-changed", invalidate);
      window.removeEventListener("nowen:server-url-changed", invalidate);
      window.removeEventListener("storage", storageChanged);
    };
  }, [noteId, revision]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    return () => { previous?.focus(); };
  }, []);
  const visible = result?.noteId === noteId && result.scope === getOfflineQueueStorageKey() ? result : null;

  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-3" onClick={(event) => { if (event.target === event.currentTarget) close.current(); }}>
    <MobileBackClose onBack={() => close.current()} />
    <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={headingId}
      className="w-full max-w-xl max-h-[85dvh] overflow-y-auto rounded-xl border border-app-border bg-app-elevated p-5 text-sm text-tx-primary shadow-xl"
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.stopPropagation(); close.current(); }
        if (event.key === "Tab") {
          const buttons = panel.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
          if (!buttons?.length) return;
          const first = buttons[0]; const last = buttons[buttons.length - 1];
          if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      }}>
      <h2 id={headingId} className="text-base font-semibold">{t("platformUi.pre_title")}</h2>
      <p className="mt-2 text-tx-secondary">{t("platformUi.pre_hint")}</p>
      {loading && <p role="status" className="mt-4">{t("platformUi.pre_checking")}</p>}
      {error && <p role="alert" className="mt-4 text-red-500">{t("platformUi.pre_failure")}</p>}
      {visible && <>
        <p className="mt-4 text-tx-secondary">{t("platformUi.pre_server", { version: visible.server.version })}</p>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          <dt>{t("platformUi.pre_preview")}</dt><dd>{presence(visible.server.previewPresent)}</dd>
          {visible.server.copies.map((copy) => <span key={copy.kind} className="contents"><dt>{labels[copy.kind] || t("platformUi.pre_other")}</dt><dd>{copy.records}{!copy.complete && t("platformUi.pre_incomplete")}</dd></span>)}
          <dt>{t("platformUi.pre_unreviewed")}</dt><dd>{t("platformUi.pre_kind", { count: visible.server.unreviewed.length })}</dd>
          <dt>{t("platformUi.pre_connections")}</dt><dd>{visible.server.activeCollaborators}</dd>
        </dl>
        <p className="mt-4 font-medium">{t("platformUi.pre_browser")}</p>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          <dt>{t("platformUi.pre_draft")}</dt><dd>{presence(visible.browser.draft)}</dd>
          <dt>{t("platformUi.pre_queue")}</dt><dd>{visible.browser.queue ?? t("platformUi.pre_unknown")}</dd>
          <dt>{t("platformUi.pre_cache")}</dt><dd>{presence(visible.browser.cache)}</dd>
          <dt>{t("platformUi.pre_collabCache")}</dt><dd>{presence(visible.browser.collaboration)}</dd>
        </dl>
        <ul className="mt-4 list-disc space-y-1 pl-5 text-amber-600">
          {visible.server.blockers.map((blocker) => <li key={blocker}>{blockers[blocker] || (labels[blocker] ? t("platformUi.pre_separate", { label: labels[blocker] }) : t("platformUi.pre_audit"))}</li>)}
        </ul>
      </>}
      <p className="mt-4 text-tx-secondary">{t("platformUi.pre_disclaimer")}</p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={loading} onClick={() => setRevision((value) => value + 1)}>{t("platformUi.pre_recheck")}</Button>
        <Button disabled>{t("platformUi.pre_unavailable")}</Button>
        <Button variant="outline" onClick={() => close.current()}>{t("platformUi.pre_close")}</Button>
      </div>
    </div>
  </div>;
}
