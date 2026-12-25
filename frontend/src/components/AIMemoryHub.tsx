import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, ArrowRight, ChevronRight, Download, FileUp, History, Info, Loader2, MessageSquareText, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, setCurrentWorkspace } from "@/lib/api";
import { aiMemoryApi, type AIConversation, type AIConversationMessage, type AIImportJob, type AIMemoryImportFile, type AIMemorySource } from "@/lib/aiMemory";
import { getOfflineQueueStorageKey } from "@/lib/offlineScope";
import { isMobileLocalMode } from "@/lib/mobileLocalMode";
import { pushNoteAppPath } from "@/lib/noteDeepLink";
import { scheduleObjectUrlRevocation } from "@/lib/reliableExportDownloadBridge";
import { emitKnowledgeTreeRefresh } from "@/lib/workspaceRefreshBridge";
import { confirm } from "./ui/confirm";
import PlayfulEmptyScene from "@/components/PlayfulEmptyScene";
import "@/components/center-playful.css";
import type { Notebook } from "@/types";

type Tab = "archive" | "connections";
const surface = "nowen-center-card rounded-2xl border border-app-border/80 bg-app-surface/90 p-4 shadow-xs";
const button = "nowen-center-pill inline-flex min-h-8 items-center justify-center gap-1.5 rounded-full border border-app-border/85 bg-app-surface px-3 py-1.5 text-xs font-medium text-tx-primary hover:border-accent-primary/45 hover:bg-app-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-primary disabled:cursor-not-allowed disabled:opacity-45";
const primaryButton = "nowen-center-pill inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full bg-accent-primary px-4 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-accent-primary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-primary disabled:cursor-not-allowed disabled:opacity-45";
const input = "h-9 w-full rounded-xl border border-app-border bg-app-bg px-3 text-sm text-tx-primary placeholder:text-tx-tertiary outline-none transition-colors focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15";
const importable = (source: AIMemorySource | undefined) => !!source && source.permissionState === "granted" && !source.accountScope.startsWith("mcp:");
function downloadJson(filename: string, data: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click(); scheduleObjectUrlRevocation(url);
}

export default function AIMemoryHub({ scope, onClose, initialTab = "archive", importFile }: { scope: string; onClose?: () => void; initialTab?: Tab; importFile?: AIMemoryImportFile }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>(initialTab), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [sources, setSources] = useState<AIMemorySource[]>([]), [notebooks, setNotebooks] = useState<Notebook[]>([]);
  const [conversations, setConversations] = useState<AIConversation[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0);
  const [query, setQuery] = useState(""), [submittedQuery, setSubmittedQuery] = useState(""), [filter, setFilter] = useState(""), [deleted, setDeleted] = useState(false);
  const [selected, setSelected] = useState<string | null>(null), [messages, setMessages] = useState<AIConversationMessage[]>([]);
  const [sourceId, setSourceId] = useState(""), [provider, setProvider] = useState<string>(importFile?.provider || "chatgpt"), [name, setName] = useState(""), [notebookId, setNotebookId] = useState(""), [consent, setConsent] = useState(false);
  const [jobs, setJobs] = useState<AIImportJob[]>([]), [job, setJob] = useState<AIImportJob | null>(null), [reviewed, setReviewed] = useState(false);
  const [uploading, setUploading] = useState(false), [pendingFile, setPendingFile] = useState<File | null>(importFile?.file || null);
  const upload = useRef<AbortController | null>(null), fileInput = useRef<HTMLInputElement>(null), mounted = useRef(true), activeOperation = useRef(false), archiveRequest = useRef(0);
  const localOnly = isMobileLocalMode();
  const current = useCallback(() => mounted.current && scope === getOfflineQueueStorageKey(), [scope]);
  const errorText = (cause: unknown) => {
    const text = cause instanceof Error ? cause.message : "";
    return text === "AI_MEMORY_ACCOUNT_CHANGED" ? t("aiMemory.accountChanged") : text === "AI_MEMORY_INVALID_RESPONSE" ? t("aiMemory.invalidResponse")
      : text === "AI_IMPORT_UPLOAD_LIMIT" ? t("aiMemory.uploadLimit") : text || t("aiMemory.error");
  };
  const receive = (next: AIImportJob) => {
    if (!next?.id || !next.counts || !Array.isArray(next.items) || !Array.isArray(next.warnings)) throw new Error("AI_MEMORY_INVALID_RESPONSE");
    if (!current()) return;
    setJob(next); setJobs(previous => [next, ...previous.filter(item => item.id !== next.id)]);
  };
  const perform = async (action: () => Promise<void>) => {
    if (activeOperation.current || !current()) return;
    activeOperation.current = true; setBusy(true); setError("");
    try { await action(); } catch (cause) { if (current()) setError(errorText(cause)); }
    finally { activeOperation.current = false; if (current()) setBusy(false); }
  };
  const refreshSources = useCallback(async () => {
    const list = await aiMemoryApi.sources(); if (current()) setSources(list); return list;
  }, [current]);
  const refreshArchive = useCallback(async () => {
    const sequence = ++archiveRequest.current;
    const result = await aiMemoryApi.conversations({ sourceId: filter, q: submittedQuery, offset, includeDeleted: deleted });
    if (!Array.isArray(result.items) || !Number.isFinite(result.total)) throw new Error("AI_MEMORY_INVALID_RESPONSE");
    if (current() && sequence === archiveRequest.current) { setConversations(result.items); setTotal(result.total); }
  }, [current, filter, submittedQuery, offset, deleted]);
  useEffect(() => {
    mounted.current = true;
    if (!localOnly) {
      void refreshSources().catch(cause => { if (current()) setError(errorText(cause)); });
      void api.getNotebooks("personal").then(list => { if (current()) setNotebooks(list.filter(item => !item.workspaceId)); }).catch(cause => { if (current()) setError(errorText(cause)); });
      void aiMemoryApi.imports().then(list => { if (current()) setJobs(list); }).catch(cause => { if (current()) setError(errorText(cause)); });
    }
    return () => { mounted.current = false; upload.current?.abort(); };
  }, [scope, localOnly, current, refreshSources]);
  useEffect(() => {
    if (!localOnly && tab === "archive") void refreshArchive().catch(cause => { if (current()) setError(errorText(cause)); });
  }, [tab, localOnly, refreshArchive, current]);
  useEffect(() => {
    if (job?.status !== "IMPORTING") return;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight || !current()) return; inFlight = true;
      void aiMemoryApi.importJob(job.id).then(next => { if (current()) { receive(next); if (next.status !== "IMPORTING") void refreshSources(); } })
        .catch(cause => { if (current()) setError(errorText(cause)); }).finally(() => { inFlight = false; });
    }, 1500);
    return () => clearInterval(timer);
  }, [job?.id, job?.status, current, refreshSources]);
  const previewFile = useRef<(file: File, chosen: string) => void>(() => undefined);
  previewFile.current = (file, chosen) => {
    if (!chosen || activeOperation.current) return;
    setJob(null); setReviewed(false); setUploading(true); upload.current = new AbortController();
    void perform(async () => { try { receive(await aiMemoryApi.previewImport(chosen, file, upload.current!.signal)); } finally { if (current()) setUploading(false); upload.current = null; } });
  };
  // A file handed over from "Import notes": use the only fitting import source, then preview it once a
  // source is chosen and nothing else (such as creating that source) is still running.
  useEffect(() => {
    if (!pendingFile || sourceId || !importFile) return;
    const fitting = sources.filter(source => importable(source) && source.accountScope.startsWith("import:") && source.provider === importFile.provider);
    if (fitting.length === 1) setSourceId(fitting[0].id);
  }, [pendingFile, sourceId, sources, importFile]);
  useEffect(() => {
    if (!pendingFile || busy || !importable(sources.find(source => source.id === sourceId))) return;
    setPendingFile(null); previewFile.current(pendingFile, sourceId);
  }, [pendingFile, busy, sourceId, sources]);
  const chooseJob = (next: AIImportJob) => { setReviewed(false); setSourceId(next.sourceId); receive(next); };
  const sourceLabel = (value: string) => value === "assistant" ? t("aiMemory.assistantSource") : value === "standard" ? t("aiMemory.importedConversations") : value === "doubao" ? t("aiMemory.doubao") : "ChatGPT";
  // Without a chosen notebook, sources use the person's "AI conversations" notebook, created the first time.
  const defaultNotebook = async () => {
    const name = t("aiMemory.defaultNotebook");
    const existing = notebooks.find(item => item.name === name && !item.parentId && !item.workspaceId);
    if (existing) return existing.id;
    const created = await api.createNotebook({ name, workspaceId: null });
    if (current()) { setNotebooks(previous => [...previous, created]); emitKnowledgeTreeRefresh("ai-archive-notebook-created"); }
    return created.id;
  };
  const completeness = (value: string) => t(`aiMemory.${["complete", "partial"].includes(value) ? value : "unknown"}`);
  const openNote = (id: string) => {
    if (!current()) return;
    setCurrentWorkspace("personal"); window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: "personal" } }));
    pushNoteAppPath(id); onClose?.();
  };
  const downloadReport = () => {
    if (!job) return;
    downloadJson(`nowen-ai-import-${job.id}.json`, job);
  };
  const exportConversation = async (conversation: AIConversation) => {
    const exported = await aiMemoryApi.exportConversation(conversation.id);
    if (!current()) return;
    downloadJson(`nowen-ai-conversation-${conversation.id}.json`, exported);
  };
  return <section className="nowen-center-surface flex min-h-0 flex-1 flex-col text-tx-primary" aria-label={t("aiMemory.title")}>
    <header className="nowen-center-header shrink-0 border-b border-app-border/70 px-5 pb-3.5 pt-4 sm:px-6 sm:pt-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="nowen-center-emblem flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
            <Archive size={19}/>
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-base font-semibold tracking-tight text-tx-primary sm:text-lg">{t("aiMemory.title")}</h2>
              {total > 0 && (
                <span key={total} className="nowen-center-pop rounded-full bg-accent-primary/10 px-2 py-px font-mono text-[11px] tabular-nums text-accent-primary">{total}</span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-tx-tertiary">{t("aiMemory.description")}</p>
          </div>
        </div>
        {onClose && <button type="button" onClick={onClose} aria-label={t("aiMemory.close")} className="nowen-center-close shrink-0 rounded-full p-2 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"><X size={17}/></button>}
      </div>

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
        <nav
          data-active={tab === "connections" ? "1" : "0"}
          className="nowen-center-segment rounded-full border border-app-border/80 bg-app-hover/65 p-[3px]"
          aria-label={t("aiMemory.title")}
        >
          {(["archive", "connections"] as const).map(value => (
            <button
              type="button"
              key={value}
              aria-pressed={tab === value}
              onClick={() => setTab(value)}
              className={`min-w-[104px] whitespace-nowrap rounded-full px-4 py-1.5 text-xs font-medium transition-colors ${
                tab === value ? "text-accent-primary" : "text-tx-tertiary hover:text-tx-primary"
              }`}
            >
              {t(`aiMemory.${value}`)}
            </button>
          ))}
        </nav>

        {!localOnly && tab === "archive" && (
          <label className={`nowen-center-pill inline-flex cursor-pointer select-none items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${
            deleted
              ? "border-accent-primary/40 bg-accent-primary/10 font-medium text-accent-primary"
              : "border-app-border/80 bg-app-surface/70 text-tx-tertiary hover:text-tx-primary"
          }`}>
            <input type="checkbox" className="sr-only" checked={deleted} onChange={event => { setOffset(0); setDeleted(event.target.checked); }}/>
            <Trash2 size={12} />
            <span>{t("aiMemory.showDeleted")}</span>
          </label>
        )}
      </div>
    </header>

    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-5">
      {error && (
        <div role="alert" className="nowen-center-shake flex items-center justify-between gap-3 rounded-2xl border border-red-400/40 bg-red-500/10 px-4 py-3 text-xs leading-5 text-red-600 dark:border-red-500/30 dark:text-red-300">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void perform(tab === "archive" ? refreshArchive : async () => { await refreshSources(); })}
            className="nowen-center-pill inline-flex shrink-0 items-center gap-1 rounded-full border border-red-400/35 bg-app-surface/80 px-2.5 py-1 text-[11px] font-medium text-red-600 hover:bg-red-500/10 disabled:opacity-45 dark:text-red-300"
          >
            <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
            {t("aiMemory.refresh")}
          </button>
        </div>
      )}
      {localOnly ? (
        <div className="rounded-3xl border border-dashed border-app-border/80 bg-app-hover/20 px-5 py-10">
          <PlayfulEmptyScene variant="ai" title={t("aiMemory.title")} description={t("aiMemory.deviceOnly")} />
        </div>
      ) : tab === "archive" ? <>
        <form className="flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); setOffset(0); setSubmittedQuery(query); }}>
          <div className="flex h-10 min-w-0 flex-1 basis-52 items-center gap-2 rounded-full border border-app-border/85 bg-app-bg px-3.5 transition-colors focus-within:border-accent-primary focus-within:ring-2 focus-within:ring-accent-primary/15">
            <Search size={15} className="shrink-0 text-tx-tertiary" />
            <input
              className="min-w-0 flex-1 bg-transparent text-sm text-tx-primary outline-none placeholder:text-tx-tertiary"
              aria-label={t("aiMemory.search")}
              placeholder={t("aiMemory.search")}
              value={query}
              maxLength={200}
              onChange={event => setQuery(event.target.value)}
            />
            {query && (
              <button type="button" onClick={() => { setQuery(""); setOffset(0); setSubmittedQuery(""); }} className="rounded-full p-1 text-tx-tertiary hover:bg-app-hover hover:text-tx-primary" aria-label="Clear">
                <X size={13} />
              </button>
            )}
            <button type="submit" className="nowen-center-pill shrink-0 rounded-full bg-accent-primary/10 px-3 py-1 text-xs font-medium text-accent-primary hover:bg-accent-primary/15">
              {t("aiMemory.search")}
            </button>
          </div>
          {sources.length > 0 && (
            <select
              className="h-10 rounded-full border border-app-border/85 bg-app-bg px-3.5 text-xs text-tx-primary outline-none transition-colors focus:border-accent-primary focus:ring-2 focus:ring-accent-primary/15 sm:max-w-44"
              aria-label={t("aiMemory.allSources")}
              value={filter}
              onChange={event => { setOffset(0); setFilter(event.target.value); }}
            >
              <option value="">{t("aiMemory.allSources")}</option>
              {sources.map(source => <option key={source.id} value={source.id}>{source.displayName}</option>)}
            </select>
          )}
          <button className="nowen-center-pill flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-app-border/85 bg-app-bg text-tx-secondary hover:border-accent-primary/40 hover:text-accent-primary disabled:opacity-45" type="button" disabled={busy} onClick={() => void perform(refreshArchive)} aria-label={t("aiMemory.refresh")} title={t("aiMemory.refresh")}>
            <RefreshCw size={15} className={busy ? "animate-spin" : "nowen-center-tilt"}/>
          </button>
        </form>

        {!conversations.length ? (
          <div className="rounded-3xl border border-dashed border-app-border/80 bg-app-hover/20 px-6 py-10">
            <PlayfulEmptyScene
              variant="ai"
              title={submittedQuery ? t("aiMemory.search") : t("aiMemory.navLabel")}
              description={t("aiMemory.empty")}
              action={
                <button
                  type="button"
                  onClick={() => setTab("connections")}
                  className={primaryButton}
                >
                  <span>{t("aiMemory.connections")}</span>
                  <ArrowRight size={14} className="nowen-center-tilt" />
                </button>
              }
            />
          </div>
        ) : (
          <div className="space-y-3">
            {conversations.map((conversation, index) => {
              const sourceName = sources.find(source => source.id === conversation.sourceId)?.displayName;
              const expanded = selected === conversation.id;
              return (
                <article key={conversation.id} style={{ animationDelay: `${Math.min(index, 8) * 30}ms` }} className={`nowen-center-row ${surface} min-w-0 space-y-3`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h3 className="break-words text-sm font-semibold text-tx-primary">{conversation.title}</h3>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-tx-tertiary">
                        {sourceName && <span className="rounded-full bg-app-hover px-2 py-0.5 text-tx-secondary">{sourceName}</span>}
                        <span className="rounded-full bg-accent-primary/10 px-2 py-0.5 font-mono tabular-nums text-accent-primary">{t("aiMemory.messageCount", { count: conversation.messageCount })}</span>
                        <span className="rounded-full bg-app-hover px-2 py-0.5">{completeness(conversation.completeness)}</span>
                        <span className="font-mono tabular-nums">{t("aiMemory.savedAt")}: {conversation.lastSyncedAt}</span>
                      </div>
                    </div>
                  </div>
                  {conversation.projectionStatus === "conflict" && (
                    <p className="rounded-xl border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">{t("aiMemory.projectionConflict")}</p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {!conversation.deletedAt && conversation.noteId && <button type="button" className={primaryButton} onClick={() => openNote(conversation.noteId!)}>{t("aiMemory.openNote")}</button>}
                    {!conversation.deletedAt && <button type="button" className={button} disabled={busy} onClick={() => void perform(async () => { const next = await aiMemoryApi.messages(conversation.id); if (current()) { setSelected(conversation.id); setMessages(next); } })}><MessageSquareText size={13}/>{t("aiMemory.viewMessages")}</button>}
                    {!conversation.deletedAt && <button type="button" className={button} disabled={busy} onClick={() => void perform(() => exportConversation(conversation))}><Download size={13}/>{t("aiMemory.exportConversation")}</button>}
                    {conversation.deletedAt ? (
                      <button type="button" className={button} disabled={busy} onClick={() => void perform(async () => { await aiMemoryApi.restoreConversation(conversation.id); await refreshArchive(); })}>{t("aiMemory.restore")}</button>
                    ) : (
                      <button type="button" className={`${button} ml-auto text-red-500 hover:border-red-500/35 hover:bg-red-500/8`} disabled={busy} onClick={() => void perform(async () => { if (!await confirm({ title: t("aiMemory.deleteTitle"), description: t("aiMemory.deleteHint"), danger: true }) || !current()) return; await aiMemoryApi.deleteConversation(conversation.id); setSelected(null); setMessages([]); await refreshArchive(); })}>{t("aiMemory.delete")}</button>
                    )}
                    {!conversation.deletedAt && conversation.projectionStatus === "conflict" && <button type="button" className={button} disabled={busy} onClick={() => void perform(async () => { if (!await confirm({ title: t("aiMemory.rebuildTitle"), description: t("aiMemory.rebuildHint") }) || !current()) return; await aiMemoryApi.rebuildNote(conversation.id); await refreshArchive(); })}>{t("aiMemory.rebuild")}</button>}
                  </div>
                  {expanded && (
                    <div className="space-y-2 border-t border-app-border/75 pt-3">
                      {messages.map(message => (
                        <div key={message.id} className={`min-w-0 rounded-2xl px-3.5 py-2.5 ${message.role === "user" ? "bg-accent-primary/[0.06]" : "bg-app-hover/35"}`}>
                          <p className="text-[11px] font-medium text-tx-tertiary">{message.role} · {message.captureState}</p>
                          <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-sm leading-6 text-tx-primary [overflow-wrap:anywhere]">{message.text}</pre>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {(total > 0 || offset > 0) && (
          <div className="flex items-center justify-between gap-3 pt-1">
            <button type="button" className={button} disabled={!offset || busy} onClick={() => setOffset(Math.max(0, offset - 30))}>{t("aiMemory.previous")}</button>
            <span className="font-mono text-xs tabular-nums text-tx-tertiary">{Math.min(offset + 1, total)}–{Math.min(offset + 30, total)} / {total}</span>
            <button type="button" className={button} disabled={offset + 30 >= total || busy} onClick={() => setOffset(offset + 30)}>{t("aiMemory.next")}</button>
          </div>
        )}
      </> : <>
        {/* 来源列表 */}
        {!sources.length ? (
          <div className="rounded-3xl border border-dashed border-app-border/80 bg-app-hover/20 px-6 py-8">
            <PlayfulEmptyScene variant="ai" title={t("aiMemory.connections")} description={t("aiMemory.sourceEmpty")} />
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {sources.map((source, index) => {
              const revoked = source.permissionState === "revoked";
              const autoOn = !revoked && source.captureEnabled;
              return (
                <article key={source.id} style={{ animationDelay: `${Math.min(index, 8) * 30}ms` }} className={`nowen-center-row ${surface} flex flex-col justify-between gap-3`}>
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="break-words text-sm font-semibold text-tx-primary">
                        {[source.displayName, source.accountScope.startsWith("mcp:") ? t("aiMemory.assistantSource") : source.provider].filter((part, i, parts) => parts.indexOf(part) === i).join(" · ")}
                      </h3>
                      <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        revoked ? "bg-red-500/10 text-red-500" : autoOn ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-300" : "bg-app-hover text-tx-tertiary"
                      }`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${revoked ? "bg-red-500" : autoOn ? "bg-emerald-500 animate-pulse" : "bg-tx-tertiary/60"}`} aria-hidden="true" />
                        {t(revoked ? "aiMemory.revoked" : autoOn ? "aiMemory.autoOn" : "aiMemory.autoOff")}
                      </span>
                    </div>
                    {source.lastSyncedAt && (
                      <p className="mt-1.5 font-mono text-[11px] tabular-nums text-tx-tertiary">{t("aiMemory.savedAt")}: {source.lastSyncedAt}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" className={button} disabled={busy} onClick={() => void perform(async () => { await aiMemoryApi.updateSource(source.id, revoked ? { permissionState: "granted", captureEnabled: false } : { captureEnabled: !source.captureEnabled }); await refreshSources(); })}>
                      {t(revoked ? "aiMemory.reconnect" : autoOn ? "aiMemory.pause" : "aiMemory.enable")}
                    </button>
                    {source.permissionState === "granted" && (
                      <button type="button" className={`${button} text-red-500 hover:border-red-500/35 hover:bg-red-500/8`} disabled={busy} onClick={() => void perform(async () => { if (!await confirm({ title: t("aiMemory.revokeTitle"), description: t("aiMemory.revokeHint"), danger: true }) || !current()) return; await aiMemoryApi.revokeSource(source.id); await refreshSources(); })}>
                        {t("aiMemory.revoke")}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* 导入聊天记录卡片 */}
        <section className="rounded-3xl border border-dashed border-accent-primary/35 bg-accent-primary/[0.03] p-4 space-y-3 sm:p-5">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-primary/12 text-accent-primary">
              <FileUp size={17} />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold text-tx-primary">{t("aiMemory.import")}</h3>
              <p className="mt-0.5 text-xs leading-5 text-tx-tertiary">{t("aiMemory.importHint")}</p>
            </div>
          </div>
          {pendingFile && <p role="status" className="break-words rounded-2xl border border-accent-primary/25 bg-app-surface px-3.5 py-2.5 text-xs text-tx-primary">{t("aiMemory.pendingFile", { name: pendingFile.name })}</p>}
          <div className="flex flex-col gap-2 sm:flex-row">
            <select className={`${input} flex-1 rounded-full`} aria-label={t("aiMemory.chooseSource")} value={sourceId} disabled={busy || uploading} onChange={event => { setSourceId(event.target.value); setJob(null); setReviewed(false); }}>
              <option value="">{t("aiMemory.chooseSource")}</option>
              {sources.filter(source => source.permissionState === "granted" && !source.accountScope.startsWith("mcp:")).map(source => <option key={source.id} value={source.id}>{source.displayName}</option>)}
            </select>
            <input type="file" ref={fileInput} className="hidden" accept=".zip,.json,.md,.markdown,.txt" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) previewFile.current(file, sourceId); }}/>
            <div className="flex shrink-0 gap-2">
              <button type="button" className={primaryButton} disabled={!sourceId || busy || uploading} onClick={() => fileInput.current?.click()}>
                {uploading ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none"/> : <FileUp size={14} className="nowen-center-tilt"/>}
                {t(uploading ? "aiMemory.uploading" : "aiMemory.chooseFile")}
              </button>
              {uploading && <button type="button" className={button} onClick={() => upload.current?.abort()}>{t("aiMemory.abort")}</button>}
            </div>
          </div>
          <p className="text-[11px] leading-5 text-tx-tertiary">{t("aiMemory.importLimits")}</p>
        </section>

        {/* 导入预览与执行 */}
        {job && (
          <section className={`${surface} space-y-3`} aria-label={job.filename}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="break-words text-sm font-semibold text-tx-primary">{job.filename}</h3>
              <span className="rounded-full bg-accent-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-accent-primary">{t(`aiMemory.states.${job.status}`)}</span>
            </div>
            {job.status === "IMPORTING" && (
              <div className="h-1.5 overflow-hidden rounded-full bg-app-hover">
                <div className="nowen-center-sheen h-full w-2/3 rounded-full bg-accent-primary" />
              </div>
            )}
            <p role="status" className="text-xs text-tx-secondary">{t("aiMemory.imported", job.counts)}</p>
            {job.warnings.map((warning, index) => <p key={index} className="break-words rounded-xl bg-amber-500/8 px-3 py-1.5 text-xs leading-5 text-amber-700 dark:text-amber-300">{warning}</p>)}
            {["PARTIAL", "FAILED", "INTERRUPTED"].includes(job.status) && <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-500">{t("aiMemory.partialError")}</p>}
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {job.items.map(item => (
                <details key={item.index} className="nowen-center-details rounded-xl border border-app-border/80 bg-app-bg/60 px-3 py-2">
                  <summary className="flex cursor-pointer items-center gap-1.5 break-words text-xs leading-5 text-tx-primary">
                    <ChevronRight size={13} className="nowen-center-caret shrink-0 text-tx-tertiary" />
                    <span>{item.title} · {t("aiMemory.messageCount", { count: item.messages })} · {completeness(item.completeness)} · {t(`aiMemory.states.${item.status}`)}</span>
                  </summary>
                  <div className="mt-2 pl-4">
                    <p className="text-xs text-tx-tertiary">{item.expectedRevision ? t("aiMemory.existing", { revision: item.expectedRevision }) : t("aiMemory.newConversation")}</p>
                    {item.preview && <pre aria-label={t("aiMemory.previewText")} className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-app-hover/35 p-2.5 font-sans text-xs leading-5 [overflow-wrap:anywhere]">{item.preview}</pre>}
                    {item.error && <code className="mt-2 block break-all text-xs text-red-500">{item.error}</code>}
                    {item.noteId && <button type="button" className={`${button} mt-2`} onClick={() => openNote(item.noteId!)}>{t("aiMemory.openNote")}</button>}
                  </div>
                </details>
              ))}
            </div>
            {job.status === "PREVIEW" && (
              <label className="flex cursor-pointer items-start gap-2 rounded-xl bg-app-hover/35 px-3 py-2 text-xs leading-5 text-tx-secondary">
                <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-accent-primary" checked={reviewed} onChange={event => setReviewed(event.target.checked)}/>
                <span>{t("aiMemory.reviewed")}</span>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              {job.status === "PREVIEW" && <button type="button" className={primaryButton} disabled={!reviewed || busy || sourceId !== job.sourceId} onClick={() => void perform(async () => { receive(await aiMemoryApi.startImport(job)); setReviewed(false); })}>{t("aiMemory.start")}</button>}
              {job.status === "IMPORTING" && <button type="button" className={button} disabled={busy} onClick={() => void perform(async () => receive(await aiMemoryApi.cancelImport(job.id)))}>{t("aiMemory.cancel")}</button>}
              {["PARTIAL", "FAILED", "INTERRUPTED", "CANCELLED"].includes(job.status) && <button type="button" className={primaryButton} disabled={busy} onClick={() => void perform(async () => receive(await aiMemoryApi.retryImport(job)))}>{t("aiMemory.retry")}</button>}
              <button type="button" className={button} onClick={downloadReport}><Download size={13}/>{t("aiMemory.report")}</button>
              {job.status !== "IMPORTING" && <button type="button" className={button} disabled={busy} onClick={() => void perform(async () => { await aiMemoryApi.discardImport(job.id); if (current()) { setJobs(previous => previous.filter(item => item.id !== job.id)); setJob(null); } })}>{t("aiMemory.discard")}</button>}
            </div>
            <p className="text-[11px] leading-5 text-tx-tertiary">{t("aiMemory.cancelledHint")}</p>
          </section>
        )}

        {/* 新建来源（折叠收起） */}
        <details className="nowen-center-details rounded-2xl border border-dashed border-app-border/85 bg-app-hover/20 px-4 py-3">
          <summary className="flex cursor-pointer select-none items-center gap-2 text-xs font-semibold text-tx-primary">
            <ChevronRight size={14} className="nowen-center-caret text-tx-tertiary" />
            <Plus size={14} className="text-accent-primary" />
            <span>{t("aiMemory.createSource")}</span>
          </summary>
          <form className="mt-3.5 space-y-3" onSubmit={event => { event.preventDefault(); void perform(async () => { if (!consent) return; const assistant = provider === "assistant"; const target = notebookId || await defaultNotebook(); if (!current()) return; const next = await aiMemoryApi.createSource({ provider: assistant ? "standard" : provider, notebookId: target, displayName: name.trim() || sourceLabel(provider), accountScope: `${assistant ? "mcp" : "import"}:${crypto.randomUUID()}`, permissionState: "granted", captureEnabled: false }); if (!current()) return; setSourceId(next.id); setConsent(false); await refreshSources(); }); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs text-tx-secondary">{t("aiMemory.provider")}<select className={`${input} mt-1`} value={provider} onChange={event => { setProvider(event.target.value); setConsent(false); }}><option value="chatgpt">ChatGPT</option><option value="doubao">{t("aiBinaryI18n.memory.doubao")}</option><option value="standard">JSON / Markdown / TXT</option><option value="assistant">{t("aiMemory.assistantSource")}</option></select></label>
              <label className="block text-xs text-tx-secondary">{t("aiMemory.notebook")}<select className={`${input} mt-1`} value={notebookId} onChange={event => setNotebookId(event.target.value)}><option value="">{t("aiMemory.defaultNotebookOption", { name: t("aiMemory.defaultNotebook") })}</option>{notebooks.map(notebook => <option key={notebook.id} value={notebook.id}>{notebook.name}</option>)}</select></label>
            </div>
            <label className="block text-xs text-tx-secondary">{t("aiMemory.displayName")}<input className={`${input} mt-1`} maxLength={200} value={name} onChange={event => setName(event.target.value)}/></label>
            <p className="text-xs leading-5 text-tx-tertiary">{t(provider === "assistant" ? "aiMemory.assistantHint" : "aiMemory.accountHint")}</p>
            <label className="flex cursor-pointer items-start gap-2 text-xs leading-5 text-tx-secondary"><input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-accent-primary" checked={consent} onChange={event => setConsent(event.target.checked)}/><span>{t(provider === "assistant" ? "aiMemory.assistantConsent" : "aiMemory.sourceConsent")}</span></label>
            <button type="submit" className={primaryButton} disabled={busy || !consent}>{t("aiMemory.create")}</button>
          </form>
        </details>

        {/* 导入历史（低频折叠） */}
        {jobs.length > 0 && (
          <details className="nowen-center-details rounded-2xl border border-dashed border-app-border/80 bg-app-hover/15 px-4 py-3">
            <summary className="flex cursor-pointer select-none items-center gap-2 text-xs font-medium text-tx-secondary hover:text-tx-primary">
              <ChevronRight size={14} className="nowen-center-caret text-tx-tertiary" />
              <History size={13} className="text-tx-tertiary" />
              <span>{t("aiMemory.jobHistory")}</span>
              <span className="ml-auto rounded-full bg-app-hover px-2 py-px font-mono text-[10px] tabular-nums text-tx-tertiary">{jobs.length}</span>
            </summary>
            <div className="mt-3 space-y-1.5">
              {jobs.map(item => (
                <button type="button" key={item.id} disabled={busy} className={`${button} w-full justify-between break-words text-left`} onClick={() => void perform(async () => chooseJob(await aiMemoryApi.importJob(item.id)))}>
                  <span className="truncate">{item.filename}</span>
                  <span className="shrink-0 text-[11px] text-tx-tertiary">{t(`aiMemory.states.${item.status}`)}</span>
                </button>
              ))}
            </div>
          </details>
        )}
      </>}

      {/* 技术范围说明收敛到底部轻量脚标 */}
      <p className="flex items-start gap-1.5 pt-1 text-[11px] leading-5 text-tx-tertiary/85">
        <Info size={12} className="mt-0.5 shrink-0" />
        <span>{t("aiMemory.scope")}</span>
      </p>
    </div>
  </section>;
}
