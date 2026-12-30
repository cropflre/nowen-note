import AIChatMobileSettings from "./AIChatMobileSettings";
import NotebookAgentPanel from "./agent/NotebookAgentPanel";
import { getCurrentWorkspace } from "@/lib/api";
import { formatAppDateTime } from "@/lib/dateTime";
import { useTranslation } from "react-i18next";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  FileText,
  Layers3,
  RefreshCw,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import OriginalAIChatPanel from "./AIChatPanel";
import { api } from "@/lib/api";
import { useApp } from "@/store/AppContext";
import {
  exportDiagnosticsFile,
  getReliableAIStatus,
  reliableAsk,
  type ReliableAskMode,
  type ReliableDiagnostics,
  type ReliableReference,
  type ReliableStatus,
} from "@/lib/aiReliable";
import { cn } from "@/lib/utils";
import ChatSkillsPicker from "./aiCollaboration/ChatSkillsPicker";
import { collaborationScope } from "@/lib/aiCollaboration";

interface Props {
  onClose: () => void;
  onNavigateToNote?: (noteId: string) => void;
}

const CONTEXT_COLLAPSED_KEY = "nowen-ai-reliable-context-collapsed";

const MODE_OPTIONS: Array<{
  id: ReliableAskMode;
  label: string;
  description: string;
  icon: LucideIcon;
}> = [
  { id: "knowledge", label: "remainingAiUi.knowledgeMode", description: "remainingAiUi.knowledgeModeDesc", icon: Database },
  { id: "current-note", label: "remainingAiUi.currentMode", description: "remainingAiUi.currentModeDesc", icon: FileText },
  { id: "selection", label: "remainingAiUi.selectionMode", description: "remainingAiUi.selectionModeDesc", icon: Scissors },
];

function formatTime(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  return formatAppDateTime(value, undefined, value);
}

function StatusPill({ status }: { status: ReliableStatus | null }) {
  const { t } = useTranslation();
  if (!status) return null;
  const stale = status.index.stale;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium shadow-sm backdrop-blur-sm",
        !status.enabled
          ? "border-zinc-300/80 bg-zinc-100/85 text-zinc-500 dark:border-zinc-700/80 dark:bg-zinc-800/80 dark:text-zinc-400"
          : stale
            ? "border-amber-400/40 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-300"
            : "border-emerald-400/40 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-300",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          !status.enabled ? "bg-zinc-400" : stale ? "bg-amber-500 animate-pulse" : "bg-emerald-500",
        )}
      />
      <ShieldCheck size={11} />
      {!status.enabled ? t("remainingAiUi.aiOff") : stale ? t("remainingAiUi.indexUpdating") : t("remainingAiUi.indexSynced")}
    </span>
  );
}

export default function AIChatReliabilityShell(props: Props) {
  const { t } = useTranslation();
  const [isMobile, setIsMobile] = useState(() => typeof window !== "undefined" && window.innerWidth < 768);
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 767px)");
    if (!media) return;
    const changed = () => { setIsMobile(media.matches); setMobileSettingsOpen(false); };
    changed(); media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  const [selectedSkillId, setSelectedSkillId] = useState("");
  const [agentMode, setAgentMode] = useState(false);
  const [skillScope, setSkillScope] = useState(collaborationScope);
  const selectedSkill = useRef<{ id: string; scope: string } | null>(null);
  useEffect(() => {
    const changed = () => {
      const scope = collaborationScope();
      if (selectedSkill.current?.scope !== scope) { selectedSkill.current = null; setSelectedSkillId(""); setMobileSettingsOpen(false); }
      setSkillScope(scope);
    };
    const events = ["nowen:workspace-changed", "nowen:token-changed", "nowen:server-url-changed", "storage"];
    events.forEach(event => window.addEventListener(event, changed));
    return () => events.forEach(event => window.removeEventListener(event, changed));
  }, []);
  const [workflowWorkspace, setWorkflowWorkspace] = useState(getCurrentWorkspace);
  useEffect(() => {
    const changed = () => setWorkflowWorkspace(getCurrentWorkspace());
    window.addEventListener("nowen:workspace-changed", changed);
    return () => window.removeEventListener("nowen:workspace-changed", changed);
  }, []);
  const { state } = useApp("activeNote");
  const activeNote = state.activeNote;
  const [mode, setMode] = useState<ReliableAskMode>("knowledge");
  const [selectedText, setSelectedText] = useState("");
  const [status, setStatus] = useState<ReliableStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [diagnostics, setDiagnostics] = useState<ReliableDiagnostics | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [contextCollapsed, setContextCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    const saved = window.localStorage.getItem(CONTEXT_COLLAPSED_KEY);
    return saved === null ? window.innerWidth < 768 : saved === "1";
  });
  const originalAskRef = useRef(api.aiAsk);

  const refreshStatus = useCallback(async () => {
    setLoadingStatus(true);
    setStatusError("");
    try {
      setStatus(await getReliableAIStatus());
    } catch (error) {
      setStatusError((error as Error)?.message || "diagnosticFailed");
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(CONTEXT_COLLAPSED_KEY, contextCollapsed ? "1" : "0");
    } catch {
      // Storage can be unavailable in privacy mode; collapsing still works locally.
    }
  }, [contextCollapsed]);

  useEffect(() => {
    void refreshStatus();
    const timer = window.setInterval(() => void refreshStatus(), 30_000);
    const refresh = () => void refreshStatus();
    window.addEventListener("storage", refresh);
    window.addEventListener("nowen:ai-manual-enabled-changed", refresh);
    window.addEventListener("nowen:ai-profiles-changed", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("nowen:ai-manual-enabled-changed", refresh);
      window.removeEventListener("nowen:ai-profiles-changed", refresh);
    };
  }, [refreshStatus]);

  useEffect(() => {
    if (mode !== "selection" || selectedText.trim()) return;
    const browserSelection = window.getSelection()?.toString().trim();
    if (browserSelection) setSelectedText(browserSelection);
  }, [mode, selectedText]);

  // Bridge the existing mature chat/session UI to the reliable backend without
  // duplicating its history, streaming, references, upload and conversation code.
  useEffect(() => {
    const previous = api.aiAsk;
    const patched = async (
      question: string,
      history?: { role: string; content: string }[],
      onChunk?: (chunk: string) => void,
      onReferences?: (refs: any[]) => void,
      options?: { notebookId?: string; includeChildren?: boolean },
    ): Promise<string> => {
      const skill = selectedSkill.current;
      if (skill && skill.scope !== collaborationScope()) throw new Error(t("aiCollaboration.chatScopeChanged"));
      const response = await reliableAsk(
        {
          question,
          ...(skill ? { skillId: skill.id } : {}),
          history,
          mode,
          currentNoteId: activeNote?.id,
          selectedText,
          notebookId: mode === "knowledge" ? options?.notebookId : undefined,
          includeChildren: mode === "knowledge" ? options?.includeChildren : undefined,
        },
        {
          onChunk,
          onReferences: (references: ReliableReference[]) => onReferences?.(references as any[]),
          onDiagnostics: (value) => {
            setDiagnostics(value);
            setExpanded(value.context.truncated || value.index.stale);
            void refreshStatus();
          },
        },
      );
      return response;
    };
    (api as any).aiAsk = patched;
    return () => {
      if ((api as any).aiAsk === patched) (api as any).aiAsk = previous || originalAskRef.current;
    };
  }, [activeNote?.id, mode, refreshStatus, selectedText, t]);

  const currentMode = MODE_OPTIONS.find((item) => item.id === mode)!;
  const currentNoteUnavailable = mode === "current-note" && !activeNote?.id;
  const selectionUnavailable = mode === "selection" && !selectedText.trim();
  const contextWarning = currentNoteUnavailable
    ? t("remainingAiUi.noNote")
    : selectionUnavailable
      ? t("remainingAiUi.selectionWarning")
      : "";

  const statusSummary = useMemo(() => {
    if (!status) return t("remainingAiUi.loadingStatus");
    return `${status.provider || t("remainingAiUi.unconfigured")} · ${status.model || t("remainingAiUi.noModel")}`;
  }, [status, t]);

  const settingsControls = (
          <div className={agentMode ? "hidden" : isMobile ? "flex flex-col gap-3" : "contents"}>
          <div className="mr-1 hidden min-w-0 items-center gap-2 xl:flex">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500/18 to-sky-500/15 text-accent-primary ring-1 ring-inset ring-accent-primary/20">
              <Activity size={13} />
            </div>
            <div className="hidden min-w-0 lg:block">
              <div className="truncate text-xs font-semibold text-tx-primary">{t("remainingAiUi.contextSource")}</div>
              <div className="max-w-48 truncate text-[10px] text-tx-tertiary">{statusSummary}</div>
            </div>
          </div>

          <div className="order-2 flex w-full min-w-0 items-center gap-1 rounded-xl border border-app-border/60 bg-app-hover/65 p-1 shadow-inner shadow-black/[0.02] md:order-none md:w-auto">
            {MODE_OPTIONS.map((item) => {
              const Icon = item.icon;
              const disabled = item.id === "current-note" && !activeNote?.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => { setMode(item.id); if (item.id === "selection") setContextCollapsed(false); }}
                  title={t(item.description)}
                  className={cn(
                    "flex min-w-0 flex-1 md:flex-none items-center justify-center gap-1.5 rounded-lg px-2 md:px-2.5 py-1.5 text-[11px] font-semibold transition-all duration-150",
                    mode === item.id
                      ? "bg-app-surface text-accent-primary shadow-[0_2px_0_rgba(15,23,42,0.06),0_4px_12px_-4px_rgba(99,102,241,0.22)] ring-1 ring-accent-primary/20 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]"
                      : "text-tx-tertiary hover:text-tx-primary",
                    disabled && "cursor-not-allowed opacity-40",
                  )}
                >
                  <Icon size={12} className="hidden md:block" />
                  <span className="truncate">{t(item.label)}</span>
                </button>
              );
            })}
          </div>

          <div className="order-3 min-w-0 max-w-full md:order-none">
            <ChatSkillsPicker key={skillScope} scope={skillScope} value={selectedSkillId} onSelect={id => {
              setSelectedSkillId(id);
              selectedSkill.current = id ? { id, scope: skillScope } : null;
            }} />
          </div>

          <div className="order-1 ml-auto flex items-center gap-1.5 md:order-none">
            <StatusPill status={status} />
            <button
              type="button"
              onClick={() => setContextCollapsed((value) => !value)}
              className="inline-flex items-center gap-1 rounded-xl border border-transparent px-2.5 py-1.5 text-[11px] font-medium text-tx-tertiary transition-all hover:border-app-border/70 hover:bg-app-hover hover:text-tx-primary active:scale-[0.98]"
              title={contextCollapsed ? t("remainingAiUi.expandContext") : t("remainingAiUi.collapseContext")}
              aria-expanded={!contextCollapsed}
            >
              {contextCollapsed ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
              <span className="hidden xl:inline">{contextCollapsed ? t("remainingAiUi.contextDetails") : t("remainingAiUi.collapseDetails")}</span>
            </button>
            <button
              type="button"
              onClick={() => void refreshStatus()}
              className="rounded-xl border border-transparent p-1.5 text-tx-tertiary transition-all hover:border-app-border/70 hover:bg-app-hover hover:text-tx-primary active:scale-[0.96]"
              title={t("remainingAiUi.refreshStatus")}
            >
              <RefreshCw size={14} className={loadingStatus ? "animate-spin" : ""} />
            </button>
          </div>
          </div>
  );
  const settingsDetails = (
        !agentMode && !contextCollapsed && (
          <>
            {mode === "selection" && (
              <textarea
                value={selectedText}
                onChange={(event) => setSelectedText(event.target.value)}
                placeholder={t("remainingAiUi.pasteSelection")}
                rows={3}
                className="mt-2.5 max-h-[35vh] min-h-20 w-full resize-y rounded-2xl border border-app-border/80 bg-app-bg/85 px-3.5 py-2.5 text-xs leading-5 text-tx-primary outline-none placeholder:text-tx-tertiary transition-all focus:border-accent-primary/60 focus:ring-4 focus:ring-accent-primary/12"
              />
            )}

            {contextWarning && (
              <p className="mt-2.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-[11px] font-medium text-amber-700 dark:border-amber-400/25 dark:bg-amber-500/15 dark:text-amber-300">
                {contextWarning}
              </p>
            )}
            {statusError && <p className="mt-1.5 text-[11px] text-rose-500">{statusError === "diagnosticFailed" ? t("remainingAiUi.diagnosticFailed") : statusError}</p>}

            <div className="mt-2.5 max-h-[45vh] overflow-auto rounded-2xl border border-app-border/75 bg-app-bg/85 p-3.5 text-[11px] text-tx-secondary shadow-sm backdrop-blur-md">
                <div className="mb-3 flex items-center justify-between gap-3 border-b border-app-border/65 pb-2.5">
                  <div>
                    <div className="font-semibold text-tx-primary">{t("remainingAiUi.contextDetails")}</div>
                    <div className="mt-0.5 text-[10px] text-tx-tertiary">{t("remainingAiUi.detailsHint")}</div>
                  </div>
                  {diagnostics ? (
                    <button
                      type="button"
                      onClick={() => setExpanded((value) => !value)}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[10px] font-semibold transition-all",
                        expanded
                          ? "bg-accent-primary/12 text-accent-primary ring-1 ring-accent-primary/20"
                          : "bg-app-hover text-tx-secondary hover:text-tx-primary",
                      )}
                    >
                      <Layers3 size={11} />
                      {expanded ? t("remainingAiUi.hideDiagnostic") : t("remainingAiUi.showDiagnostic")}
                      {expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                    </button>
                  ) : (
                    <span className="shrink-0 text-[10px] text-tx-tertiary">{t("remainingAiUi.diagnosticHint")}</span>
                  )}
                </div>
                <div className="grid grid-cols-[auto_minmax(0,1fr)] [overflow-wrap:anywhere] gap-x-3 gap-y-1.5">
                  <span className="text-tx-tertiary">{t("remainingAiUi.scope")}</span>
                  <span>{t(currentMode.label)}{activeNote?.title && mode === "current-note" ? ` · ${activeNote.title}` : ""}</span>
                  <span className="text-tx-tertiary">{t("remainingAiUi.chatModel")}</span>
                  <span className="font-mono text-[10.5px]">{status?.provider || "—"} / {status?.model || "—"}</span>
                  <span className="text-tx-tertiary">Embedding</span>
                  <span>{status?.embeddingModel || t("remainingAiUi.embeddingFallback")}</span>
                  <span className="text-tx-tertiary">{t("remainingAiUi.indexUpdated")}</span>
                  <span>{formatTime(status?.index.lastIndexedAt, t("remainingAiUi.notBuilt"))}</span>
                  <span className="text-tx-tertiary">{t("remainingAiUi.indexCoverage")}</span>
                  <span>{status ? t("remainingAiUi.coverageCount", { notes: status.index.indexedNotes, totalNotes: status.index.totalNotes, attachments: status.index.indexedAttachments, totalAttachments: status.index.totalAttachments }) : "—"}</span>
                  {diagnostics && (
                    <>
                      <span className="text-tx-tertiary">{t("remainingAiUi.retrievalPath")}</span>
                      <span>{diagnostics.retrieval.join(" + ") || t("remainingAiUi.noHits")}</span>
                      <span className="text-tx-tertiary">{t("remainingAiUi.contextBudget")}</span>
                      <span>
                        {t("remainingAiUi.charCount", { included: diagnostics.context.includedChars.toLocaleString(), original: diagnostics.context.originalChars.toLocaleString() })}
                        {diagnostics.context.truncated ? t("remainingAiUi.truncated", { omitted: diagnostics.context.omittedChars.toLocaleString() }) : t("remainingAiUi.fullRead")}
                      </span>
                    </>
                  )}
                </div>

                {expanded && diagnostics?.hits.length ? (
                  <div className="mt-3 space-y-1.5 border-t border-app-border/65 pt-2.5">
                    <div className="font-semibold text-tx-primary">{t("remainingAiUi.hits")}</div>
                    {diagnostics.hits.map((hit, index) => (
                      <div key={`${hit.kind}-${hit.id}-${index}`} className="rounded-xl border border-app-border/50 bg-app-surface/75 px-2.5 py-2">
                        <div className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate font-medium text-tx-primary">{index + 1}. {hit.title}</span>
                          <span className="shrink-0 font-mono text-[10px] text-tx-tertiary">
                            {hit.rankReason}{hit.score !== undefined ? ` · ${hit.score.toFixed(3)}` : ""}
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-tx-tertiary">{hit.preview}</p>
                      </div>
                    ))}
                  </div>
                ) : null}

                {expanded && diagnostics && (
                  <button
                    type="button"
                    onClick={() => exportDiagnosticsFile(diagnostics)}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-app-border/80 bg-app-surface px-3 py-1.5 font-medium text-tx-secondary transition-all hover:border-accent-primary/40 hover:text-accent-primary"
                  >
                    <Download size={12} />
                    {t("remainingAiUi.exportDiagnostic")}
                  </button>
                )}
              </div>
          </>
        )
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-app-bg">
      <section className="max-md:max-h-[50dvh] shrink-0 max-md:overflow-y-auto border-b border-app-border/75 bg-app-surface/85 px-3 py-2 backdrop-blur-xl md:px-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex shrink-0 items-center gap-0.5 rounded-xl border border-app-border/60 bg-app-hover/65 p-0.5 shadow-inner shadow-black/[0.02]">
            {([false, true] as const).map(isAgent => <button key={String(isAgent)} type="button" aria-pressed={agentMode === isAgent}
              onClick={() => setAgentMode(isAgent)} className={cn("rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-150",
                agentMode === isAgent ? "bg-app-surface text-accent-primary shadow-[0_2px_0_rgba(15,23,42,0.06),0_4px_12px_-4px_rgba(99,102,241,0.22)] ring-1 ring-accent-primary/20 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]" : "text-tx-tertiary hover:text-tx-primary")}>
              {t(isAgent ? "agent.mode" : "agent.question")}
            </button>)}
          </div>
          {isMobile && !agentMode && <button ref={settingsTrigger} type="button" onClick={() => setMobileSettingsOpen(true)}
            aria-haspopup="dialog" aria-expanded={mobileSettingsOpen} aria-label={t("aiCollaboration.chatSettings")}
            className="ml-auto inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-lg px-2 text-xs text-tx-secondary hover:bg-app-hover">
            <span className="truncate">{t(currentMode.label)}</span><SlidersHorizontal size={15} className="shrink-0" />
          </button>}
          {!isMobile && settingsControls}
          {status?.localCli && <button type="button" className="inline-flex items-center gap-1 rounded-lg border border-app-border px-2 py-1.5 text-xs text-tx-secondary hover:bg-app-hover"
            onClick={() => window.dispatchEvent(new CustomEvent("nowen:open-settings", { detail: { tab: "ai" } }))}
            title={t("aiCollaboration.chatSettings")}>
            <SlidersHorizontal size={14} /> CLI
          </button>}
        </div>

        {!isMobile && settingsDetails}
      </section>
      {isMobile && <AIChatMobileSettings open={mobileSettingsOpen && !agentMode} onClose={() => setMobileSettingsOpen(false)} trigger={settingsTrigger}>
        {settingsControls}{settingsDetails}
      </AIChatMobileSettings>}

      <div hidden={!agentMode} className={cn("min-h-0", agentMode && "flex min-h-0 flex-1 flex-col overflow-hidden")}><NotebookAgentPanel key={workflowWorkspace} workspaceId={workflowWorkspace} onNavigateToNote={props.onNavigateToNote} onOpenEditor={() => {
        if (!activeNote) return;
        props.onNavigateToNote?.(activeNote.id);
        window.dispatchEvent(new Event("nowen:open-editor-agent")); props.onClose();
      }} /></div>

      <div hidden={agentMode} className={cn("min-h-0 flex-1", (currentNoteUnavailable || selectionUnavailable) && "opacity-70")}>
        <div className="h-full" hidden={agentMode}><OriginalAIChatPanel {...props} /></div>
      </div>
    </div>
  );
}
