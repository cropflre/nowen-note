import type { MouseEvent } from "react";
import { FileWarning, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  describeUploadFailure,
  dropFailedUpload,
  retryFailedUpload,
  useFailedUploads,
  type FailedUpload,
  type InsertionSpot,
} from "@/lib/failedUploads";

/** 点按钮时焦点留在正文，光标和输入法不受影响。 */
const keepFocus = (event: MouseEvent) => event.preventDefault();
const action = "shrink-0 rounded-md px-2 py-1 font-medium hover:bg-app-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary";

/**
 * 这篇笔记里没传上去、或传好后还没放进正文的文件。
 * 原来的位置已经不在时，重试后放到 `spotAtCursor` 给出的光标处。
 */
export default function FailedUploads({ noteId, spotAtCursor }: { noteId: string; spotAtCursor: () => InsertionSpot | null }) {
  const { t } = useTranslation();
  const uploads = useFailedUploads(noteId);
  if (!uploads.length) return null;

  const name = (upload: FailedUpload) => upload.count > 1 ? t("failedUploads.files", { name: upload.name, count: upload.count }) : upload.name;
  const status = (upload: FailedUpload) => {
    if (upload.uploading) return t("failedUploads.uploading");
    const reason = describeUploadFailure(upload);
    return upload.automatic ? t("failedUploads.automatic", { reason }) : reason;
  };
  const waiting = uploads.filter((upload) => upload.canRetry && !upload.uploading);

  return (
    <section
      data-failed-uploads=""
      aria-label={t("failedUploads.title", { count: uploads.length })}
      // 手机键盘打开时跟着正文一起抬高，不被键盘挡住。
      style={{ bottom: "var(--editor-keyboard-inset, 0px)" }}
      className="relative max-h-40 shrink-0 overflow-y-auto border-t border-amber-500/30 bg-amber-500/10 px-4 py-1 text-xs text-tx-primary md:px-8"
    >
      {uploads.length > 1 && (
        <div className="flex items-center gap-1">
          <h3 className="min-w-0 flex-1 truncate py-1 font-semibold">{t("failedUploads.title", { count: uploads.length })}</h3>
          {waiting.length > 1 && (
            <button type="button" className={`${action} text-accent-primary`} onMouseDown={keepFocus} onClick={() => waiting.forEach(({ id }) => retryFailedUpload(id, spotAtCursor))}>
              {t("failedUploads.retryAll")}
            </button>
          )}
        </div>
      )}
      <ul>
        {uploads.map((upload) => {
          const label = upload.reason === "notInserted" ? t("failedUploads.insert") : t("failedUploads.retry");
          return (
            <li key={upload.id} data-failed-upload={upload.reason} className="flex items-center gap-1">
              {upload.uploading
                ? <Loader2 size={14} className="mr-1 shrink-0 animate-spin text-tx-secondary" aria-hidden="true" />
                : <FileWarning size={14} className="mr-1 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />}
              <div className="flex min-w-0 flex-1 flex-col py-1 sm:flex-row sm:items-baseline sm:gap-2">
                <span className="truncate font-medium" title={name(upload)}>{name(upload)}</span>
                <span className="text-tx-secondary sm:shrink-0">{status(upload)}</span>
              </div>
              {upload.canRetry && !upload.uploading && (
                <button type="button" className={`${action} text-accent-primary`} aria-label={`${label} ${name(upload)}`} onMouseDown={keepFocus} onClick={() => retryFailedUpload(upload.id, spotAtCursor)}>
                  {label}
                </button>
              )}
              <button type="button" className={`${action} text-tx-secondary`} aria-label={`${t("failedUploads.remove")} ${name(upload)}`} onMouseDown={keepFocus} onClick={() => dropFailedUpload(upload.id)}>
                {t("failedUploads.remove")}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
