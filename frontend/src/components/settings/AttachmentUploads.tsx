import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchAttachmentUploads, retryAttachmentUploads, type AttachmentUploadOverview } from "@/lib/syncLocalApi";

const KNOWN_REASONS = new Set(["PAYLOAD_TOO_LARGE", "CHECKSUM_MISMATCH", "LOCAL_FILE_MISSING", "SCOPE_FORBIDDEN", "NOT_FOUND", "APP_UPDATE_REQUIRED"]);

/** 正在上传的附件和传不上去的附件。`version` 变化时重新读取。 */
export function AttachmentUploads({ version, onOpenNote }: { version: unknown; onOpenNote: (noteId: string) => void }) {
  const { t } = useTranslation();
  const [uploads, setUploads] = useState<AttachmentUploadOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchAttachmentUploads().then((next) => { if (active) setUploads(next); }).catch(() => undefined);
    return () => { active = false; };
  }, [version]);

  const retry = useCallback(async (ids?: string[]) => {
    setBusy(true); setMessage(null);
    try {
      const { retried } = await retryAttachmentUploads(ids);
      if (!retried) setMessage("mobileSyncState.retryNothing");
      setUploads(await fetchAttachmentUploads());
    } catch {
      setMessage("mobileSyncState.retryFailed");
    } finally { setBusy(false); }
  }, []);

  if (!uploads || (!uploads.uploading && !uploads.failed.total)) return null;
  const { uploading, failed } = uploads;
  const reason = (code: string | null) => {
    if (code === "PAYLOAD_TOO_LARGE" && uploads.maxSizeBytes) {
      return t("mobileSyncState.reasons.tooLargeLimit", { limit: `${Math.round(uploads.maxSizeBytes / 1024 / 1024 * 10) / 10} MB` });
    }
    return t(`mobileSyncState.reasons.${code && KNOWN_REASONS.has(code) ? code : "other"}`);
  };
  const named = failed.items.filter((item) => item.filename !== null);
  const hidden = failed.items.filter((item) => item.filename === null);
  const retryButton = "min-h-[44px] shrink-0 rounded-xl px-3 text-sm font-medium text-accent-primary active:bg-app-hover disabled:opacity-50";
  return (
    <section data-attachment-uploads="" className="space-y-2 rounded-2xl border border-app-border/80 bg-app-surface/85 p-4 text-sm shadow-sm">
      {uploading && (
        <p className="break-words text-xs text-tx-secondary">
          {t("mobileSyncState.uploading", { name: uploading.filename ?? t("mobileSyncState.protectedFile"), index: uploading.index, total: uploading.total })}
        </p>
      )}
      {failed.total > 0 && <>
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">{t("mobileSyncState.uploadsFailed", { count: failed.total })}</h3>
          <button type="button" disabled={busy} className={retryButton} onClick={() => void retry()}>{t("mobileSyncState.retryAll")}</button>
        </div>
        <ul className="divide-y divide-app-border/60">
          {named.map((item) => (
            <li key={item.id} className="flex items-center gap-2 py-1">
              <div className="min-w-0 flex-1 space-y-0.5 py-1">
                <p className="break-all font-medium">{item.filename}</p>
                <p className="text-xs text-amber-700 dark:text-amber-400">{reason(item.code)}</p>
                {item.noteId && (
                  <button type="button" className="min-h-[44px] max-w-full truncate text-left text-xs text-accent-primary underline-offset-2 active:underline" onClick={() => onOpenNote(item.noteId!)}>
                    {item.noteTitle || t("common.untitledNote")}
                  </button>
                )}
              </div>
              <button type="button" disabled={busy} className={retryButton} aria-label={`${t("mobileSyncState.retryOne")} ${item.filename}`} onClick={() => void retry([item.id])}>{t("mobileSyncState.retryOne")}</button>
            </li>
          ))}
          {hidden.length > 0 && (
            <li className="flex items-center gap-2 py-1">
              <p className="min-w-0 flex-1 text-xs text-tx-secondary">{t("mobileSyncState.protectedUploads", { count: hidden.length })}</p>
              <button type="button" disabled={busy} className={retryButton} onClick={() => void retry(hidden.map((item) => item.id))}>{t("mobileSyncState.retryOne")}</button>
            </li>
          )}
        </ul>
        {failed.total > failed.items.length && (
          <p className="text-xs text-tx-tertiary">{t("mobileSyncState.moreFailed", { count: failed.total - failed.items.length })}</p>
        )}
      </>}
      {message && <p role="status" className="text-xs text-tx-tertiary">{t(message)}</p>}
    </section>
  );
}
