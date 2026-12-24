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

  if (!state || typeof document === "undefined") return null;

  const running = state.status === "running";
  const failed = state.status === "error";
  const success = state.status === "success";
  const archive = state.metrics.archiveStats;

  return createPortal(
    <div className="fixed inset-0 z-[260] flex items-end justify-center bg-black/45 backdrop-blur-sm sm:items-center sm:p-4">
      <section
        role="dialog"
        aria-modal="true"
        aria-label={appI18n.t("importShareUi.docxProgress")}
        className="w-full max-w-xl overflow-hidden rounded-t-2xl border border-app-border bg-app-elevated shadow-2xl sm:rounded-2xl"
        style={{ paddingBottom: "var(--safe-area-bottom)" }}
      >
        <header className="flex items-start justify-between gap-4 border-b border-app-border px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/10 text-blue-500">
              {running ? (
                <Loader2 size={20} className="animate-spin" />
              ) : failed ? (
                <AlertTriangle size={20} className="text-amber-500" />
              ) : (
                <CheckCircle2 size={20} className="text-emerald-500" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-tx-primary">
                {failed ? appI18n.t("importShareUi.docxFailed") : success ? appI18n.t("importShareUi.docxComplete") : appI18n.t("importShareUi.docxImporting")}
              </h2>
              <p className="mt-1 truncate text-xs text-tx-tertiary" title={state.fileName}>
                {state.fileName} · {formatImportBytes(state.fileSize)}
              </p>
            </div>
          </div>
          {!running && (
            <button
              type="button"
              onClick={dismissActiveDocxImport}
              className="rounded-md p-1.5 text-tx-tertiary transition-colors hover:bg-app-hover hover:text-tx-primary"
              aria-label={appI18n.t("importShareUi.close")}
            >
              <X size={17} />
            </button>
          )}
        </header>

        <div className="space-y-4 px-5 py-5">
          <div>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-tx-secondary">{stageLabel(state)}</span>
              <span className="tabular-nums text-tx-tertiary">{Math.round(state.percent)}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-app-hover">
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${failed ? "bg-amber-500" : success ? "bg-emerald-500" : "bg-accent-primary"}`}
                style={{ width: `${Math.max(2, Math.min(100, state.percent))}%` }}
              />
            </div>
            <p className="mt-2 text-sm leading-6 text-tx-secondary">{localizeDocxMessage(state.message)}</p>
          </div>

          {failed && state.error && (
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/8 px-4 py-3 text-sm leading-6 text-amber-700 dark:text-amber-300">
              {localizeDocxMessage(state.error)}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 rounded-xl border border-app-border bg-app-surface/60 p-3 text-xs sm:grid-cols-4">
            <div>
              <div className="text-tx-tertiary">{appI18n.t("importShareUi.internalFiles")}</div>
              <div className="mt-1 font-medium text-tx-secondary">{archive?.entryCount ?? "—"}</div>
            </div>
            <div>
              <div className="text-tx-tertiary">{appI18n.t("importShareUi.uncompressedSize")}</div>
              <div className="mt-1 font-medium text-tx-secondary">{archive ? formatImportBytes(archive.uncompressedBytes) : "—"}</div>
            </div>
            <div>
              <div className="text-tx-tertiary">{appI18n.t("importShareUi.images")}</div>
              <div className="mt-1 font-medium text-tx-secondary">
                {state.metrics.uploadedImages ?? 0}/{state.metrics.imageCount ?? archive?.imageCount ?? 0}
              </div>
            </div>
            <div>
              <div className="text-tx-tertiary">{appI18n.t("importShareUi.bodyChars")}</div>
              <div className="mt-1 font-medium text-tx-secondary">
                {state.metrics.contentChars?.toLocaleString() ?? "—"}
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-lg bg-app-hover/60 px-3 py-2 text-xs leading-5 text-tx-tertiary">
            <FileType2 size={14} className="mt-0.5 shrink-0" />
            <span>{appI18n.t("importShareUi.docxSafety")}</span>
          </div>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-app-border px-5 py-3">
          {running ? (
            <Button variant="outline" onClick={cancelActiveDocxImport}>
              {appI18n.t("importShareUi.rollback")}
            </Button>
          ) : failed ? (
            <>
              <Button variant="ghost" onClick={dismissActiveDocxImport}>{appI18n.t("importShareUi.close")}</Button>
              <Button onClick={retryActiveDocxImport} disabled={!state.canRetry}>
                <RotateCcw size={15} className="mr-1.5" />
                {appI18n.t("importShareUi.retryFile")}
              </Button>
            </>
          ) : (
            <Button onClick={dismissActiveDocxImport}>{appI18n.t("importShareUi.done")}</Button>
          )}
        </footer>
      </section>
    </div>,
    document.body,
  );
}
