import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle, CloudUpload, FileArchive, FolderOpen, Loader2, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import appI18n from "@/i18n";
import { api } from "@/lib/api";
import type { ImportProgress, ImportTargetContentFormat } from "@/lib/importService";
import {
  formatObsidianFileSize, runObsidianImport, scanObsidianFolder, scanObsidianZip,
  type ObsidianDuplicateStrategy, type ObsidianImportResult, type ObsidianScanResult,
} from "@/lib/obsidianImportService";
import { useAppActions } from "@/store/AppContext";

type Phase = "idle" | "scanning" | "ready" | "importing" | "done" | "error";
const OBSIDIAN_FORMAT_STORAGE_KEY = "nowen-import-format:obsidian";

function readObsidianFormat(): ImportTargetContentFormat {
  try {
    const value = window.localStorage.getItem(OBSIDIAN_FORMAT_STORAGE_KEY);
    return value === "tiptap-json" || value === "markdown" ? value : "markdown";
  } catch {
    return "markdown";
  }
}

export default function ObsidianImport() {
  const { t } = useTranslation();
  const actions = useAppActions();
  const folderRef = useRef<HTMLInputElement>(null);
  const zipRef = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [scan, setScan] = useState<ObsidianScanResult | null>(null);
  const [rootName, setRootName] = useState("");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [result, setResult] = useState<ObsidianImportResult | null>(null);
  const [contentFormat, setContentFormat] = useState<ImportTargetContentFormat>(readObsidianFormat);
  const [duplicateStrategy, setDuplicateStrategy] = useState<ObsidianDuplicateStrategy>("skip");
  const [includeUnusedAttachments, setIncludeUnusedAttachments] = useState(false);

  useEffect(() => {
    try { window.localStorage.setItem(OBSIDIAN_FORMAT_STORAGE_KEY, contentFormat); } catch { /* ignore */ }
  }, [contentFormat]);

  const reset = useCallback(() => {
    setPhase("idle"); setScan(null); setRootName(""); setMessage(""); setProgress(null); setResult(null);
    if (folderRef.current) folderRef.current.value = "";
    if (zipRef.current) zipRef.current.value = "";
  }, []);

  const accept = useCallback((value: ObsidianScanResult) => {
    setScan(value); setRootName(value.rootFolderName); setResult(null); setPhase("ready");
    setMessage(appI18n.t("obsidianUi.scanDone", { notes: value.stats.notes, folders: value.stats.folders, attachments: value.stats.attachments }));
  }, []);

  const pickFolder = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return;
    setPhase("scanning"); setMessage(appI18n.t("obsidianUi.scanning"));
    try { accept(scanObsidianFolder(e.target.files)); }
    catch (error) { setPhase("error"); setMessage((error as Error).message); }
  }, [accept]);

  const pickZip = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    setPhase("scanning"); setMessage(appI18n.t("obsidianUi.readingZip"));
    try { accept(await scanObsidianZip(file)); }
    catch (error) { setPhase("error"); setMessage((error as Error).message); }
  }, [accept]);

  const toggle = useCallback((path?: string) => setScan((current) => {
    if (!current) return current;
    const notes = current.entries.filter((entry) => entry.kind === "note");
    const next = path ? undefined : !notes.every((entry) => entry.selected);
    return { ...current, entries: current.entries.map((entry) => entry.kind !== "note" ? entry : { ...entry, selected: path ? entry.vaultPath === path ? !entry.selected : entry.selected : !!next }) };
  }), []);

  const start = useCallback(async () => {
    if (!scan) return;
    setPhase("importing"); setResult(null); setMessage(appI18n.t("obsidianUi.importingVault"));
    try {
      const imported = await runObsidianImport(scan, {
        rootName,
        contentFormat,
        duplicateStrategy,
        includeUnusedAttachments,
        onProgress: setProgress,
      });
      setResult(imported); setPhase(imported.errors.length ? "error" : "done");
      const changes = [
        imported.createdCount ? appI18n.t("obsidianUi.created", { count: imported.createdCount }) : "",
        imported.updatedCount ? appI18n.t("obsidianUi.updated", { count: imported.updatedCount }) : "",
        imported.skippedCount ? appI18n.t("obsidianUi.skipped", { count: imported.skippedCount }) : "",
      ].filter(Boolean).join(appI18n.language.startsWith("zh") ? "，" : appI18n.language === "ja" ? "、" : ", ") || appI18n.t("obsidianUi.noChanges");
      setMessage(
        imported.errors.length
          ? appI18n.t("obsidianUi.withErrors", { changes, count: imported.errors.length })
          : appI18n.t("obsidianUi.withAttachments", { changes, attachments: imported.attachmentCount, fileNodes: imported.fileNodeCount }),
      );
      try { actions.setNotebooks(await api.getNotebooks()); actions.refreshNotes(); } catch { /* next refresh */ }
    } catch (error) { setPhase("error"); setMessage((error as Error).message || appI18n.t("obsidianUi.failed")); }
  }, [actions, contentFormat, duplicateStrategy, includeUnusedAttachments, rootName, scan]);

  const notes = useMemo(() => scan?.entries.filter((entry) => entry.kind === "note") || [], [scan]);
  const selected = notes.filter((entry) => entry.selected).length;
  const report = result ? [...result.errors, ...result.warnings, ...result.missingReferences, ...result.ambiguousReferences] : [];

  return <section className="space-y-3">
    <div><h4 className="font-semibold text-zinc-900 dark:text-zinc-100">{t("obsidianUi.title")}</h4>
      <p className="text-xs text-zinc-500">{t("obsidianUi.description")}</p></div>
    <div className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-zinc-800/30">
      {phase === "idle" && <div className="grid gap-2 sm:grid-cols-2">
        <input ref={folderRef} type="file" multiple {...({ webkitdirectory: "", directory: "" } as any)} className="hidden" onChange={pickFolder} />
        <input ref={zipRef} type="file" accept=".zip,application/zip" className="hidden" onChange={pickZip} />
        <button onClick={() => folderRef.current?.click()} className="flex items-center justify-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white"><FolderOpen size={16}/>{t("obsidianUi.chooseFolder")}</button>
        <button onClick={() => zipRef.current?.click()} className="flex items-center justify-center gap-2 rounded-lg border border-violet-200 bg-white px-4 py-2.5 text-sm font-medium text-violet-700 dark:bg-zinc-900"><FileArchive size={16}/>{t("obsidianUi.chooseZip")}</button>
      </div>}
      {phase === "scanning" && <Status spin text={message} />}
      {scan && phase !== "scanning" && <div className="space-y-3">
        <label className="block text-xs text-zinc-500">{t("obsidianUi.rootName")}
          <input value={rootName} onChange={(e) => setRootName(e.target.value)} disabled={phase === "importing"} className="mt-1 w-full rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200" />
        </label>
        <div>
          <p className="mb-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300">{t("obsidianUi.format")}</p>
          <div className="inline-flex overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-700">
            <button type="button" disabled={phase === "importing"} onClick={() => setContentFormat("markdown")} className={`px-3 py-1.5 text-xs font-medium transition-colors ${contentFormat === "markdown" ? "bg-violet-600 text-white" : "bg-white text-zinc-600 hover:bg-zinc-50 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"}`}>{t("obsidianUi.markdown")}</button>
            <button type="button" disabled={phase === "importing"} onClick={() => setContentFormat("tiptap-json")} className={`border-l border-zinc-200 px-3 py-1.5 text-xs font-medium transition-colors dark:border-zinc-700 ${contentFormat === "tiptap-json" ? "bg-violet-600 text-white" : "bg-white text-zinc-600 hover:bg-zinc-50 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"}`}>{t("obsidianUi.richText")}</button>
          </div>
          <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
            {contentFormat === "markdown" ? t("obsidianUi.markdownHint") : t("obsidianUi.richHint")}
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <p className="mb-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300">{t("obsidianUi.duplicates")}</p>
            <div className="grid grid-cols-3 overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-700">
              {([
                ["skip", t("obsidianUi.skip")],
                ["update", t("obsidianUi.update")],
                ["duplicate", t("obsidianUi.duplicate")],
              ] as const).map(([value, label], index) => (
                <button
                  key={value}
                  type="button"
                  disabled={phase === "importing"}
                  onClick={() => setDuplicateStrategy(value)}
                  className={`px-2 py-1.5 text-xs font-medium transition-colors ${index ? "border-l border-zinc-200 dark:border-zinc-700" : ""} ${duplicateStrategy === value ? "bg-violet-600 text-white" : "bg-white text-zinc-600 hover:bg-zinc-50 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
              {duplicateStrategy === "skip"
                ? t("obsidianUi.skipHint")
                : duplicateStrategy === "update"
                  ? t("obsidianUi.updateHint")
                  : t("obsidianUi.duplicateHint")}
            </p>
          </div>
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900">
            <input
              type="checkbox"
              checked={includeUnusedAttachments}
              disabled={phase === "importing"}
              onChange={(event) => setIncludeUnusedAttachments(event.target.checked)}
              className="mt-0.5"
            />
            <span className="min-w-0">
              <span className="block text-xs font-medium text-zinc-700 dark:text-zinc-200">{t("obsidianUi.unused")}</span>
              <span className="mt-1 block text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
                {t("obsidianUi.unusedHint")}
              </span>
            </span>
          </label>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          <Stat n={scan.stats.notes} label={t("obsidianUi.notes")}/><Stat n={scan.stats.folders} label={t("obsidianUi.folders")}/><Stat n={scan.stats.attachments} label={t("obsidianUi.attachments")}/>
          <Stat n={scan.stats.images} label={t("obsidianUi.images")}/><Stat n={scan.stats.videos + scan.stats.pdfs} label={t("obsidianUi.videoPdf")}/><Stat n={formatObsidianFileSize(scan.stats.totalBytes)} label={t("obsidianUi.size")}/>
        </div>
        <div className="flex justify-between text-xs"><button onClick={() => toggle()} className="font-medium text-violet-600">{selected === notes.length ? t("obsidianUi.deselect") : t("obsidianUi.select")}</button><span className="text-zinc-400">{selected} / {notes.length}</span></div>
        <div className="max-h-72 overflow-y-auto rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/50">
          {notes.map((entry) => <label key={entry.vaultPath} className="flex cursor-pointer gap-2 border-b border-zinc-100 px-3 py-2 last:border-0 dark:border-zinc-800">
            <input type="checkbox" checked={entry.selected} disabled={phase === "importing"} onChange={() => toggle(entry.vaultPath)} />
            <span className="min-w-0 flex-1"><span className="block truncate text-xs text-zinc-700 dark:text-zinc-200">{entry.fileName}</span><span className="block truncate text-[10px] text-zinc-400">{entry.vaultPath}</span></span>
            <span className="text-[10px] text-zinc-400">{formatObsidianFileSize(entry.size)}</span>
          </label>)}
          {!notes.length && <p className="p-6 text-center text-xs text-zinc-400">{t("obsidianUi.noNotes")}</p>}
        </div>
        {progress && phase === "importing" && <div className="rounded-lg bg-violet-50 p-3 text-xs text-violet-700 dark:bg-violet-500/10 dark:text-violet-300"><div className="flex justify-between"><span className="truncate">{localizedProgress(progress, t)}</span><span>{progress.current}/{progress.total}</span></div></div>}
        {message && <Status spin={phase === "importing"} ok={phase === "done"} error={phase === "error"} text={message}/>} 
        {!!report.length && <details className="text-xs text-amber-700"><summary className="cursor-pointer font-medium">{t("obsidianUi.report", { count: report.length })}</summary><ul className="mt-2 max-h-36 space-y-1 overflow-y-auto rounded-lg bg-amber-50 p-2 dark:bg-amber-500/10">{report.map((line, i) => <li key={`${line}-${i}`} className="break-all">{line}</li>)}</ul></details>}
        <div className="flex gap-2"><button onClick={reset} disabled={phase === "importing"} className="flex flex-1 items-center justify-center gap-2 rounded-lg border border-zinc-200 px-4 py-2.5 text-sm"><RotateCcw size={15}/>{t("obsidianUi.pickAgain")}</button>
          <button onClick={start} disabled={phase === "importing" || !selected || phase === "done"} className="flex flex-[2] items-center justify-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white disabled:bg-zinc-300"><CloudUpload size={16}/>{phase === "importing" ? t("obsidianUi.importing") : phase === "done" ? t("obsidianUi.done") : t("obsidianUi.importSelected", { count: selected })}</button></div>
      </div>}
      {!scan && phase === "error" && <><Status error text={message}/><button onClick={reset} className="mt-3 text-xs font-medium text-violet-600">{t("obsidianUi.backPick")}</button></>}
    </div>
  </section>;
}

function localizedProgress(progress: ImportProgress, t: ReturnType<typeof useTranslation>["t"]) {
  // Only translate the service's fixed display prefix, not the source path itself.
  const match = /^(解析|上传附件|写入笔记) \d+\/\d+: ([\s\S]*)$/.exec(progress.message);
  if (!match) return progress.message;
  const key = match[1] === "解析" ? "parseProgress" : match[1] === "上传附件" ? "uploadProgress" : "writeProgress";
  return t("obsidianUi." + key, { current: progress.current, total: progress.total, path: match[2] });
}
function Stat({ n, label }: { n: number | string; label: string }) { return <div className="rounded-lg bg-zinc-100 p-2 dark:bg-zinc-800"><strong className="block text-sm">{n}</strong><span className="text-[10px] text-zinc-500">{label}</span></div>; }
function Status({ text, spin, ok, error }: { text: string; spin?: boolean; ok?: boolean; error?: boolean }) { return <div className={`flex items-start gap-2 py-2 text-sm ${error ? "text-red-600" : "text-zinc-600 dark:text-zinc-300"}`}>{spin ? <Loader2 size={15} className="mt-0.5 animate-spin"/> : ok ? <CheckCircle size={15} className="mt-0.5 text-emerald-500"/> : error ? <AlertCircle size={15} className="mt-0.5"/> : null}<span>{text}</span></div>; }
