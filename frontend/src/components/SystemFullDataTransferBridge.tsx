import { useTranslation } from "react-i18next";
import appI18n from "@/i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  DatabaseBackup,
  Download,
  FileArchive,
  Image,
  Loader2,
  PackageCheck,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { api, getBaseUrl, withSudo } from "@/lib/api";
import { getPortalHostKey, removeOwnedPortalHostSafely } from "@/lib/safePortalHost";
import { confirm as confirmDialog, prompt as promptDialog } from "@/components/ui/confirm";
import { toast } from "@/lib/toast";
import { runFullBackupJob } from "@/lib/fullBackupJobClient";
import { formatSupportError, formatSupportReference } from "@/lib/supportError";
import { createHttpRequestError } from "@/lib/httpError";

const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;
const HOST_ATTR = "data-nowen-full-data-transfer-host";

type Operation = "export" | "import" | null;
type Notice = { type: "success" | "error" | "info"; text: string; reference?: string } | null;

type BackupUploadResult = {
  filename: string;
  size: number;
  type: "full" | "db-only";
};

type RestorePreview = {
  tables: Array<{ name: string; willClear: number; willInsert: number }>;
  files: { attachments: number; fonts: number; plugins: number };
  schemaVersion: number;
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

async function isZipFile(file: File): Promise<boolean> {
  if (!/\.zip$/i.test(file.name)) return false;
  try {
    const bytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  } catch {
    return false;
  }
}

function extractDownloadFilename(response: Response, fallback: string): string {
  const disposition = response.headers.get("Content-Disposition") || "";
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (utf8) {
    try { return decodeURIComponent(utf8); } catch { /* use regular filename */ }
  }
  return disposition.match(/filename="?([^";]+)"?/i)?.[1] || fallback;
}

async function downloadBackup(
  filename: string,
  downloadToken?: string,
  knownSize?: number,
): Promise<{ filename: string; size: number; completed: boolean }> {
  if (downloadToken) {
    const anchor = document.createElement("a");
    anchor.href = `${getBaseUrl()}/backups/full-download/${encodeURIComponent(downloadToken)}`;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return { filename, size: knownSize || 0, completed: false };
  }

  const token = localStorage.getItem("nowen-token");
  const response = await fetch(`${getBaseUrl()}/backups/${encodeURIComponent(filename)}/download`, {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => ({}));
    throw createHttpRequestError(response, payload, appI18n.t("systemTransferUi.downloadFailed", { status: response.status }));
  }

  const blob = await response.blob();
  const downloadName = extractDownloadFilename(response, filename);
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = downloadName;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { filename: downloadName, size: blob.size, completed: true };
}

function findLegacyTransferSections(): {
  host: HTMLElement;
  exportSection: HTMLElement;
  importSection: HTMLElement;
} | null {
  const existing = document.querySelector<HTMLElement>(`[${HOST_ATTR}]`);
  if (existing?.isConnected) {
    const exportSection = existing.dataset.exportSectionId
      ? document.getElementById(existing.dataset.exportSectionId)
      : null;
    const importSection = existing.dataset.importSectionId
      ? document.getElementById(existing.dataset.importSectionId)
      : null;
    if (exportSection && importSection) return { host: existing, exportSection, importSection };
  }

  const input = document.querySelector<HTMLInputElement>(
    'input[type="file"][accept*=".data"][accept*=".sqlite"]',
  );
  if (!input) return null;

  const importSection = input.closest<HTMLElement>(".pt-3.border-t");
  const exportSection = importSection?.previousElementSibling instanceof HTMLElement
    ? importSection.previousElementSibling
    : null;
  const parent = importSection?.parentElement;
  if (!importSection || !exportSection || !parent) return null;

  if (!exportSection.id) exportSection.id = `nowen-legacy-data-export-${Date.now()}`;
  if (!importSection.id) importSection.id = `nowen-legacy-data-import-${Date.now()}`;

  exportSection.dataset.nowenOriginalDisplay = exportSection.style.display;
  importSection.dataset.nowenOriginalDisplay = importSection.style.display;
  exportSection.style.display = "none";
  importSection.style.display = "none";

  const host = document.createElement("div");
  host.setAttribute(HOST_ATTR, "true");
  host.dataset.exportSectionId = exportSection.id;
  host.dataset.importSectionId = importSection.id;
  parent.insertBefore(host, exportSection);
  return { host, exportSection, importSection };
}

function restoreLegacySections(binding: ReturnType<typeof findLegacyTransferSections>): void {
  if (!binding) return;
  if (binding.exportSection.isConnected) {
    binding.exportSection.style.display = binding.exportSection.dataset.nowenOriginalDisplay || "";
    delete binding.exportSection.dataset.nowenOriginalDisplay;
  }
  if (binding.importSection.isConnected) {
    binding.importSection.style.display = binding.importSection.dataset.nowenOriginalDisplay || "";
    delete binding.importSection.dataset.nowenOriginalDisplay;
  }
  removeOwnedPortalHostSafely(binding.host);
}

function useTransferHost(): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const bindingRef = useRef<ReturnType<typeof findLegacyTransferSections>>(null);

  useEffect(() => {
    let frame = 0;
    const scan = () => {
      frame = 0;
      if (bindingRef.current?.host.isConnected) {
        bindingRef.current.exportSection.style.display = "none";
        bindingRef.current.importSection.style.display = "none";
        return;
      }
      bindingRef.current = findLegacyTransferSections();
      setHost(bindingRef.current?.host || null);
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(scan);
    };

    scan();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      restoreLegacySections(bindingRef.current);
      bindingRef.current = null;
    };
  }, []);

  return host;
}

function NoticeBox({ notice }: { notice: Notice }) {
  useTranslation();
  if (!notice) return null;
  const styles = notice.type === "success"
    ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-500/10 dark:text-emerald-300"
    : notice.type === "error"
      ? "border-red-200 bg-red-50 text-red-600 dark:border-red-900/50 dark:bg-red-500/10 dark:text-red-300"
      : "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-500/10 dark:text-blue-300";
  return (
    <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-5 ${styles}`}>
      {notice.type === "success" ? <CheckCircle2 size={14} className="mt-0.5 shrink-0" /> : <AlertTriangle size={14} className="mt-0.5 shrink-0" />}
      <div className="min-w-0 flex-1">
        <p className="break-words">{notice.text}</p>
        {notice.reference && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="select-all break-all font-mono text-[11px]">{appI18n.t("systemTransferUi.reference", { id: notice.reference })}</span>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded border border-current/20 px-2 py-0.5 hover:bg-black/5 dark:hover:bg-white/5"
              title={appI18n.t("systemTransferUi.copyReferenceHint")}
              onClick={() => {
                if (!navigator.clipboard?.writeText) {
                  toast.error(appI18n.t("systemTransferUi.copyUnsupported"));
                  return;
                }
                void navigator.clipboard.writeText(notice.reference || "").then(
                  () => toast.success(appI18n.t("systemTransferUi.referenceCopied")),
                  () => toast.error(appI18n.t("systemTransferUi.copyFailed")),
                );
              }}
            >
              <Copy size={11} /> {appI18n.t("systemTransferUi.copyReference")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function FullDataTransferPanel() {
  useTranslation();
  const [busy, setBusy] = useState<Operation>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sudoTokenRef = useRef<string | null>(null);

  const askPassword = useCallback(() => promptDialog({
    title: appI18n.t("systemTransferUi.verifyAdmin"),
    description: appI18n.t("systemTransferUi.adminHint"),
    type: "password",
    placeholder: appI18n.t("systemTransferUi.adminPassword"),
    confirmText: appI18n.t("systemTransferUi.verify"),
    cancelText: appI18n.t("systemTransferUi.cancel"),
    danger: true,
  }), []);

  const handleExport = useCallback(async () => {
    setBusy("export");
    setNotice({ type: "info", text: appI18n.t("systemTransferUi.createSnapshot") });
    try {
      const out = await withSudo(
        (sudoToken) => runFullBackupJob(
          api.backup.fullJobs,
          sudoToken,
          "数据管理：完整数据手动导出",
          { onStatus: (text) => setNotice({ type: "info", text }) },
        ),
        askPassword,
        sudoTokenRef.current,
      );
      if (!out) {
        setNotice(null);
        return;
      }
      sudoTokenRef.current = out.sudoToken;
      const downloaded = await downloadBackup(
        out.result.filename,
        out.result.downloadToken,
        out.result.size,
      );
      const text = downloaded.completed
        ? appI18n.t("systemTransferUi.downloaded", { file: downloaded.filename, size: formatBytes(downloaded.size) })
        : appI18n.t("systemTransferUi.downloadStarted", { file: downloaded.filename, size: formatBytes(downloaded.size) });
      setNotice({ type: downloaded.completed ? "success" : "info", text });
      toast.success(text, 5000);
    } catch (error) {
      const failure = formatSupportError(error, appI18n.t("systemTransferUi.exportFailureHint"));
      setNotice({
        type: "error",
        text: appI18n.t("systemTransferUi.exportFailed", { message: failure.message }),
        reference: formatSupportReference(failure) || undefined,
      });
    } finally {
      setBusy(null);
    }
  }, [askPassword]);

  const handleFileSelected = useCallback(async (file: File | null | undefined) => {
    setNotice(null);
    if (!file) return;
    if (file.size <= 0 || file.size > MAX_ARCHIVE_BYTES) {
      setSelectedFile(null);
      setNotice({ type: "error", text: appI18n.t("systemTransferUi.invalidSize", { size: formatBytes(MAX_ARCHIVE_BYTES) }) });
      return;
    }
    if (!(await isZipFile(file))) {
      setSelectedFile(null);
      setNotice({ type: "error", text: appI18n.t("systemTransferUi.selectZipHint") });
      return;
    }
    setSelectedFile(file);
  }, []);

  const handleImport = useCallback(async () => {
    if (!selectedFile) return;
    const firstConfirm = await confirmDialog({
      title: appI18n.t("systemTransferUi.importTitle"),
      description:
        appI18n.t("systemTransferUi.importDialog", { file: selectedFile.name, size: formatBytes(selectedFile.size) }),
      confirmText: appI18n.t("systemTransferUi.uploadPreflight"),
      cancelText: appI18n.t("systemTransferUi.cancel"),
      danger: true,
    });
    if (!firstConfirm) return;

    setBusy("import");
    setNotice({ type: "info", text: appI18n.t("systemTransferUi.uploadValidate") });
    try {
      const uploaded = await withSudo(
        (sudoToken) => api.backup.upload(selectedFile, sudoToken, "数据管理：外部完整数据导入"),
        askPassword,
        sudoTokenRef.current,
      );
      if (!uploaded) {
        setNotice(null);
        return;
      }
      sudoTokenRef.current = uploaded.sudoToken;
      const imported = uploaded.result as BackupUploadResult;
      if (imported.type !== "full") throw new Error(appI18n.t("systemTransferUi.notFull"));

      const previewResult = await api.backup.restore(imported.filename, true);
      if (!previewResult.success || !previewResult.dryRun) {
        throw new Error(previewResult.error || appI18n.t("systemTransferUi.preflightFailed"));
      }
      const preview = previewResult.dryRun as RestorePreview;
      const totalClear = preview.tables.reduce((sum, row) => sum + row.willClear, 0);
      const totalInsert = preview.tables.reduce((sum, row) => sum + row.willInsert, 0);

      const restoreConfirmed = await confirmDialog({
        title: appI18n.t("systemTransferUi.overwriteTitle"),
        description:
          appI18n.t("systemTransferUi.overwriteDetails", { file: imported.filename, clear: totalClear.toLocaleString(appI18n.language), insert: totalInsert.toLocaleString(appI18n.language), attachments: preview.files.attachments, fonts: preview.files.fonts, plugins: preview.files.plugins }) +
          `Schema：v${preview.schemaVersion}\n\n` +
          appI18n.t("systemTransferUi.overwriteHint"),
        confirmText: appI18n.t("systemTransferUi.backupRestore"),
        cancelText: appI18n.t("systemTransferUi.notNow"),
        danger: true,
      });
      if (!restoreConfirmed) {
        setNotice({ type: "info", text: appI18n.t("systemTransferUi.importNotRestored", { file: imported.filename }) });
        return;
      }

      setNotice({ type: "info", text: appI18n.t("systemTransferUi.creatingSafety") });
      const safety = await withSudo(
        (sudoToken) => runFullBackupJob(
          api.backup.fullJobs,
          sudoToken,
          `恢复 ${imported.filename} 前的自动安全备份`,
          { onStatus: (text) => setNotice({ type: "info", text }) },
        ),
        askPassword,
        sudoTokenRef.current,
      );
      if (!safety) {
        setNotice(null);
        return;
      }
      sudoTokenRef.current = safety.sudoToken;

      setNotice({ type: "info", text: appI18n.t("systemTransferUi.restoring") });
      const restored = await withSudo(
        (sudoToken) => api.backup.restore(imported.filename, false, sudoToken),
        askPassword,
        sudoTokenRef.current,
      );
      if (!restored) {
        setNotice({ type: "info", text: appI18n.t("systemTransferUi.restoreCancelled", { file: safety.result.filename }) });
        return;
      }
      sudoTokenRef.current = restored.sudoToken;
      if (!restored.result.success) {
        throw new Error(restored.result.error || appI18n.t("systemTransferUi.restoreFailed"));
      }

      const successText = appI18n.t("systemTransferUi.restoreSuccess", { file: safety.result.filename });
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setNotice({ type: "success", text: successText });
      toast.success(successText, 8000);
    } catch (error) {
      const failure = formatSupportError(error, appI18n.t("systemTransferUi.importFailureHint"));
      setNotice({
        type: "error",
        text: appI18n.t("systemTransferUi.importFailed", { message: failure.message }),
        reference: formatSupportReference(failure) || undefined,
      });
    } finally {
      setBusy(null);
    }
  }, [askPassword, selectedFile]);

  return (
    <div className="space-y-4">
      <div className="border-t border-zinc-200 pt-3 dark:border-zinc-700">
        <div className="mb-2 flex items-center gap-2">
          <DatabaseBackup size={14} className="text-violet-500" />
          <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">{appI18n.t("systemTransferUi.export")}</span>
          <span className="ml-auto rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">{appI18n.t("systemTransferUi.recommended")}</span>
        </div>
        <p className="mb-2 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
          {appI18n.t("systemTransferUi.exportDetails")}
        </p>
        <div className="mb-2 grid grid-cols-2 gap-2 text-[11px] text-zinc-500 sm:grid-cols-4 dark:text-zinc-400">
          <span className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1.5 dark:bg-zinc-900"><DatabaseBackup size={12} /> {appI18n.t("systemTransferUi.allDatabase")}</span>
          <span className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1.5 dark:bg-zinc-900"><Image size={12} /> {appI18n.t("systemTransferUi.imagesAttachments")}</span>
          <span className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1.5 dark:bg-zinc-900"><PackageCheck size={12} /> {appI18n.t("systemTransferUi.fontsPlugins")}</span>
          <span className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1.5 dark:bg-zinc-900"><ShieldCheck size={12} /> {appI18n.t("systemTransferUi.accountsKeys")}</span>
        </div>
        <button
          type="button"
          onClick={() => void handleExport()}
          disabled={busy !== null}
          className="flex w-full items-center justify-center rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-violet-700 disabled:cursor-wait disabled:opacity-55"
        >
          {busy === "export" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
          {busy === "export" ? appI18n.t("systemTransferUi.generating") : appI18n.t("systemTransferUi.download")}
        </button>
      </div>

      <div className="border-t border-zinc-200 pt-3 dark:border-zinc-700">
        <div className="mb-2 flex items-center gap-2">
          <FileArchive size={14} className="text-amber-500" />
          <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">{appI18n.t("systemTransferUi.import")}</span>
        </div>
        <p className="mb-2 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
          {appI18n.t("systemTransferUi.restoreDetails")}
        </p>
        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(event) => void handleFileSelected(event.target.files?.[0])}
        />
        {!selectedFile ? (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy !== null}
            className="flex w-full items-center justify-center rounded-lg border border-dashed border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-600 transition-colors hover:border-amber-400 hover:text-amber-600 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400"
          >
            <Upload className="mr-2 h-4 w-4" />
            {appI18n.t("systemTransferUi.chooseZip")}
          </button>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-500/10 dark:text-amber-200">
              <FileArchive size={14} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate" title={selectedFile.name}>{selectedFile.name}</span>
              <span className="shrink-0 tabular-nums">{formatBytes(selectedFile.size)}</span>
              <button type="button" className="shrink-0 underline" onClick={() => { setSelectedFile(null); if (fileInputRef.current) fileInputRef.current.value = ""; }}>{appI18n.t("systemTransferUi.reselect")}</button>
            </div>
            <button
              type="button"
              onClick={() => void handleImport()}
              disabled={busy !== null}
              className="flex w-full items-center justify-center rounded-lg bg-amber-600 px-3 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-amber-700 disabled:cursor-wait disabled:opacity-55"
            >
              {busy === "import" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <AlertTriangle className="mr-2 h-4 w-4" />}
              {busy === "import" ? appI18n.t("systemTransferUi.validating") : appI18n.t("systemTransferUi.preflightRestore")}
            </button>
          </div>
        )}
      </div>

      <NoticeBox notice={notice} />
      <p className="text-[11px] leading-5 text-zinc-400 dark:text-zinc-500">
        {appI18n.t("systemTransferUi.excludeHint")}
      </p>
    </div>
  );
}

export default function SystemFullDataTransferBridge() {
  const host = useTransferHost();
  return host && host.isConnected
    ? createPortal(<FullDataTransferPanel />, host, getPortalHostKey(host))
    : null;
}
