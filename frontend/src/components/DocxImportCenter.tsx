import { useTranslation } from "react-i18next";
import appI18n from "@/i18n";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  FileType2,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  cancelActiveDocxImport,
  dismissActiveDocxImport,
  retryActiveDocxImport,
  subscribeDocxImportProgress,
  type DocxImportUiState,
} from "@/lib/docxImportProgress";
import { formatImportBytes } from "@/lib/docxImportSafety";
import "@/components/center-playful.css";
import { useOverlayEscape } from "@/hooks/useOverlayEscape";

// Localize known UI progress text at display time; preserve unknown diagnostic messages.
function localizeDocxMessage(message: string): string {
  const known: Record<string, string> = {
    "正在读取 Word 文档…": "importKnownUi.readWord",
    "Word 文档已安全导入并完成持久化校验": "importKnownUi.wordVerified",
    "导入已取消，未完成数据已回滚": "importKnownUi.wordCancelled",
    "用户取消了导入，可直接重试同一文件或关闭。": "importKnownUi.wordCancelledHint",
    "正在异步读取 DOCX 文件…": "importKnownUi.readDocx",
    "正在解析 Word 文档…": "importKnownUi.parseWord",
    "解析完成，正在创建可回滚的导入事务…": "importKnownUi.createTransaction",
    "正在转换为可编辑富文本…": "importKnownUi.convertWord",
    "正在保存完整正文到本机…": "importKnownUi.saveLocalWord",
    "正在等待服务器确认完整正文写入…": "importKnownUi.saveServerWord",
    "正在重新读取本机数据并校验完整性…": "importKnownUi.verifyLocalWord",
    "正在重新读取服务器数据并校验刷新后完整性…": "importKnownUi.verifyServerWord",
    "导入完成，刷新后内容校验通过": "importKnownUi.wordCompleteVerified",
    "Word 文档导入失败": "importShareUi.docxFailed",
  };
  if (known[message]) return appI18n.t(known[message]);
  let match = /^正在重试第 (\d+) 次导入…$/.exec(message);
  if (match) return appI18n.t("importKnownUi.retryWord", { count: Number(match[1]) });
  match = /^正在保存 Word 图片 (\d+)\/(\d+)…$/.exec(message);
  if (match) return appI18n.t("importKnownUi.saveImages", { current: Number(match[1]), total: Number(match[2]) });
  match = /^正在把 (\d+) 张图片存入附件库…$/.exec(message);
  if (match) return appI18n.t("importKnownUi.storeImages", { count: Number(match[1]) });
  return message;
}

function stageLabel(state: DocxImportUiState): string {
  const labels: Record<DocxImportUiState["stage"], string> = {
    read: appI18n.t("importShareUi.readFile"),
    preflight: appI18n.t("importShareUi.preflight"),
    parse: appI18n.t("importShareUi.parse"),
    images: appI18n.t("importShareUi.extractImages"),
    convert: appI18n.t("importShareUi.convertRich"),
    create: appI18n.t("importShareUi.transaction"),
    upload: appI18n.t("importShareUi.upload"),
    save: appI18n.t("importShareUi.save"),
    verify: appI18n.t("importShareUi.verify"),
    complete: appI18n.t("importShareUi.complete"),
  };
  return labels[state.stage];
}

export default function DocxImportCenter() {
  useTranslation();
  const [state, setState] = useState<DocxImportUiState | null>(null);

  useEffect(() => subscribeDocxImportProgress(setState), []);
  const panelRef = useOverlayEscape<HTMLElement>(!!state, () => { if (state?.status !== "running") dismissActiveDocxImport(); });

  if (!state || typeof document === "undefined") return null;

  const running = state.status === "running";
  const failed = state.status === "error";
  const success = state.status === "success";
  const archive = state.metrics.archiveStats;

  return createPortal(
    <div className="fixed inset-0 z-[260] flex items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:p-4">
      <section
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={appI18n.t("importShareUi.docxProgress")}
        className="nowen-center-surface outline-none w-full max-w-xl overflow-hidden rounded-t-3xl border border-app-border shadow-2xl sm:rounded-3xl"
        style={{ paddingBottom: "var(--safe-area-bottom)" }}
      >
        <header className="nowen-center-header flex items-start justify-between gap-4 border-b border-app-border/75 px-5 py-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <div className={`nowen-center-emblem flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${failed ? "bg-amber-500/12 text-amber-500" : success ? "nowen-center-pop bg-emerald-500/12 text-emerald-500" : "bg-accent-primary/12 text-accent-primary"}`}>
              {running ? (
                <Loader2 size={20} className="animate-spin" />
              ) : failed ? (
                <AlertTriangle size={20} />
              ) : (
                <CheckCircle2 size={20} />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-tx-primary">
                {failed ? appI18n.t("importShareUi.docxFailed") : success ? appI18n.t("importShareUi.docxComplete") : appI18n.t("importShareUi.docxImporting")}
              </h2>
              <p className="mt-0.5 truncate font-mono text-xs tabular-nums text-tx-tertiary" title={state.fileName}>
                {state.fileName} · {formatImportBytes(state.fileSize)}
              </p>
            </div>
          </div>
          {!running && (
            <button
              type="button"
              onClick={dismissActiveDocxImport}
              className="nowen-center-close rounded-full p-1.5 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
              aria-label={appI18n.t("importShareUi.close")}
            >
              <X size={17} />
            </button>
          )}
        </header>

        <div className="space-y-4 px-5 py-5">
          <div>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-tx-secondary">
                {running && <span className="h-1.5 w-1.5 rounded-full bg-accent-primary animate-pulse" aria-hidden="true" />}
                {stageLabel(state)}
              </span>
              <span className="font-mono tabular-nums text-tx-tertiary">{Math.round(state.percent)}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-app-hover" role="progressbar" aria-valuenow={Math.round(state.percent)} aria-valuemin={0} aria-valuemax={100}>
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${failed ? "bg-amber-500" : success ? "bg-emerald-500" : "nowen-center-sheen bg-accent-primary"}`}
                style={{ width: `${Math.max(2, Math.min(100, state.percent))}%` }}
              />
            </div>
            <p className="mt-2.5 text-sm leading-6 text-tx-secondary">{localizeDocxMessage(state.message)}</p>
          </div>

          {failed && state.error && (
            <div className="rounded-2xl border border-amber-500/25 bg-amber-500/8 px-4 py-3 text-sm leading-6 text-amber-700 dark:text-amber-300">
              {localizeDocxMessage(state.error)}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5 rounded-2xl border border-app-border/80 bg-app-hover/25 p-3.5 text-xs sm:grid-cols-4">
            <div>
              <div className="text-tx-tertiary">{appI18n.t("importShareUi.internalFiles")}</div>
              <div className="mt-1 font-mono font-medium tabular-nums text-tx-primary">{archive?.entryCount ?? "—"}</div>
            </div>
            <div>
              <div className="text-tx-tertiary">{appI18n.t("importShareUi.uncompressedSize")}</div>
              <div className="mt-1 font-mono font-medium tabular-nums text-tx-primary">{archive ? formatImportBytes(archive.uncompressedBytes) : "—"}</div>
            </div>
            <div>
              <div className="text-tx-tertiary">{appI18n.t("importShareUi.images")}</div>
              <div className="mt-1 font-mono font-medium tabular-nums text-tx-primary">
                {state.metrics.uploadedImages ?? 0}/{state.metrics.imageCount ?? archive?.imageCount ?? 0}
              </div>
            </div>
            <div>
              <div className="text-tx-tertiary">{appI18n.t("importShareUi.bodyChars")}</div>
              <div className="mt-1 font-mono font-medium tabular-nums text-tx-primary">
                {state.metrics.contentChars?.toLocaleString() ?? "—"}
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-2xl bg-app-hover/45 px-3.5 py-2.5 text-xs leading-5 text-tx-tertiary">
            <FileType2 size={14} className="mt-0.5 shrink-0" />
            <span>{appI18n.t("importShareUi.docxSafety")}</span>
          </div>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-app-border/75 bg-app-hover/20 px-5 py-3">
          {running ? (
            <Button variant="outline" className="nowen-center-pill rounded-full px-4" onClick={cancelActiveDocxImport}>
              {appI18n.t("importShareUi.rollback")}
            </Button>
          ) : failed ? (
            <>
              <Button variant="ghost" className="nowen-center-pill rounded-full px-4" onClick={dismissActiveDocxImport}>{appI18n.t("importShareUi.close")}</Button>
              <Button className="nowen-center-pill rounded-full px-4" onClick={retryActiveDocxImport} disabled={!state.canRetry}>
                <RotateCcw size={15} className="mr-1.5" />
                {appI18n.t("importShareUi.retryFile")}
              </Button>
            </>
          ) : (
            <Button className="nowen-center-pill rounded-full px-5" onClick={dismissActiveDocxImport}>{appI18n.t("importShareUi.done")}</Button>
          )}
        </footer>
      </section>
    </div>,
    document.body,
  );
}
