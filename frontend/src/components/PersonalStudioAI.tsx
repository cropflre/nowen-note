import { useEffect, useRef, useState } from "react";
import { Bot, Clock3, RotateCcw, Send, Settings, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { pluginApi } from "@/lib/pluginApi";
import { formatAppDateTime } from "@/lib/dateTime";
import type { StudioApp, StudioSpec, StudioVersion } from "@/lib/personalApps";


const action = "rounded-lg border border-app-border px-3 py-2 text-sm hover:bg-app-hover disabled:opacity-50";
const primary = "inline-flex items-center justify-center gap-2 rounded-lg bg-accent-primary px-3 py-2 text-sm font-medium text-white disabled:opacity-50";
function useLabels() { const { t } = useTranslation(); return {
    ai: t("aiBinaryI18n.studio.ai"),
    modify: t("aiBinaryI18n.studio.modify"),
    helper: t("aiBinaryI18n.studio.helper"),
    external: t("aiBinaryI18n.studio.external"),
    placeholder: t("aiBinaryI18n.studio.placeholder"),
    example: t("aiBinaryI18n.studio.example"),
    improve: t("aiBinaryI18n.studio.improve"),
    generate: t("aiBinaryI18n.studio.generate"),
    generating: t("aiBinaryI18n.studio.generating"),
    accept: t("aiBinaryI18n.studio.accept"),
    discard: t("aiBinaryI18n.studio.discard"),
    preview: t("aiBinaryI18n.studio.preview"),
    saved: t("aiBinaryI18n.studio.saved"),
    error: t("aiBinaryI18n.studio.error"),
    noAI: t("aiBinaryI18n.studio.noAI"),
    invalid: t("aiBinaryI18n.studio.invalid"),
    destructive: t("aiBinaryI18n.studio.destructive"),
    busy: t("aiBinaryI18n.studio.busy"),
    history: t("aiBinaryI18n.studio.history"),
    historyEmpty: t("aiBinaryI18n.studio.historyEmpty"),
    restore: t("aiBinaryI18n.studio.restore"),
    restoreConfirm: t("aiBinaryI18n.studio.restoreConfirm"),
    latest: t("aiBinaryI18n.studio.latest"),
    record: t("aiBinaryI18n.studio.record"),
    field: t("aiBinaryI18n.studio.field"),
    restored: t("aiBinaryI18n.studio.restored"),
    restoreFailed: t("aiBinaryI18n.studio.restoreFailed"),
  }; }

type AIStatus = "checking" | "available" | "unknown" | "STUDIO_AI_UNAVAILABLE" | "STUDIO_AI_NOT_CONFIGURED";

export function PersonalStudioAI({ spec, onAccept, onPromptChange }: { spec: StudioSpec | null; onAccept: (proposal: StudioSpec) => void; onPromptChange?: (prompt: string) => void }) {
  const t = useLabels();
  const { t: translate } = useTranslation();
  const [prompt, setPrompt] = useState("");
  const [turns, setTurns] = useState<Array<{ instruction: string; result: string }>>([]);
  const [proposal, setProposal] = useState<StudioSpec | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<AIStatus>("checking");
  const request = useRef<AbortController | null>(null);
  const promptListener = useRef(onPromptChange); promptListener.current = onPromptChange;
  const changePrompt = (value: string) => { setPrompt(value); setNotice(""); promptListener.current?.(value); };
  useEffect(() => {
    request.current?.abort();
    setProposal(null);
    return () => request.current?.abort();
  }, [spec]);
  useEffect(() => {
    // Ask whether a model is usable before offering a prompt that could only fail.
    let check: AbortController | null = null;
    const load = () => {
      check?.abort();
      const controller = new AbortController(); check = controller;
      setStatus("checking");
      void pluginApi.personalAppAIStatus(controller.signal)
        .then(result => { if (!controller.signal.aborted) setStatus(result.available ? "available" : result.code ?? "STUDIO_AI_NOT_CONFIGURED"); })
        // Unknown: keep the prompt; the preview request reports the real reason.
        .catch(() => { if (!controller.signal.aborted) setStatus("unknown"); });
    };
    const cancel = () => { request.current?.abort(); setProposal(null); setTurns([]); setPrompt(""); setNotice(""); promptListener.current?.(""); load(); };
    load();
    window.addEventListener("nowen:token-changed", cancel);
    window.addEventListener("nowen:workspace-changed", cancel);
    return () => { check?.abort(); request.current?.abort(); window.removeEventListener("nowen:token-changed", cancel); window.removeEventListener("nowen:workspace-changed", cancel); };
  }, []);
  const cancelGeneration = () => {
    if (!request.current) return;
    request.current.abort();
    setNotice(translate("extensionCenter.create.ai.cancelled"));
  };
  const generate = async () => {
    if (!prompt.trim() || busy) return;
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(""); setNotice(""); setProposal(null);
    try {
      const result = await pluginApi.previewPersonalAppAI(prompt.trim(), spec || undefined, controller.signal);
      if (request.current === controller && !controller.signal.aborted) setProposal(result.spec);
    } catch (err) {
      if (!controller.signal.aborted) {
        const code = (err as { code?: string }).code || "";
        setError(code === "STUDIO_AI_NOT_CONFIGURED" || code === "STUDIO_AI_UNAVAILABLE" ? t.noAI
          : code === "STUDIO_AI_DESTRUCTIVE_CHANGE" ? t.destructive
          : code === "STUDIO_AI_INVALID_OUTPUT" ? t.invalid
          : code === "STUDIO_AI_RATE_LIMIT" || code === "STUDIO_AI_BUSY" ? t.busy : t.error);
      }
    } finally {
      if (request.current === controller) { setBusy(false); request.current = null; }
    }
  };
  const unavailable = status === "STUDIO_AI_UNAVAILABLE" || status === "STUDIO_AI_NOT_CONFIGURED";
  return <section aria-label={t.ai} className="space-y-3 rounded-2xl border border-accent-primary/30 bg-app-surface p-4">
    <div className="flex items-center gap-2"><Sparkles size={18} className="text-accent-primary"/><h2 className="font-semibold">{spec ? t.modify : t.ai}</h2></div>
    {unavailable ? <div role="note" className="space-y-2 text-sm text-tx-secondary">
      <p>{translate(`extensionCenter.create.ai.${status === "STUDIO_AI_UNAVAILABLE" ? "disabled" : "unavailable"}${spec ? "Edit" : "New"}`)}</p>
      <button type="button" className={action + " inline-flex items-center gap-1"} onClick={() => window.dispatchEvent(new CustomEvent("nowen:open-settings"))}><Settings size={14}/>{translate("extensionCenter.create.ai.openSettings")}</button>
    </div> : status !== "checking" && <>
    <p className="text-sm text-tx-secondary">{t.helper}</p>
    {turns.length > 0 && <ol className="space-y-2" aria-label={t.modify}>{turns.slice(-5).map((turn,index)=><li key={index} className="space-y-1 text-sm"><p className="ml-auto w-fit max-w-[90%] rounded-xl bg-app-hover px-3 py-2">{turn.instruction}</p><p className="mr-auto w-fit max-w-[90%] rounded-xl border border-app-border px-3 py-2"><Sparkles size={13} className="mr-2 inline text-accent-primary"/>{turn.result}</p></li>)}</ol>}
    <label className="block">
      <span className="sr-only">{t.ai}</span>
      <textarea aria-label={t.ai} value={prompt} maxLength={1200} rows={3} className="w-full rounded-lg border border-app-border bg-app-surface p-3 text-sm focus:outline-none focus:ring-2 focus:ring-accent-primary/30" placeholder={spec ? t.improve : t.placeholder} onChange={e=>changePrompt(e.target.value)}/>
    </label>
    <p className="text-xs text-tx-tertiary">{translate("extensionCenter.create.ai.boundary")}</p>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-tx-secondary">{t.external}</p>
      <div className="flex gap-2">
        {busy && <button type="button" className={action} onClick={cancelGeneration}>{translate("extensionCenter.create.ai.cancel")}</button>}
        <button type="button" disabled={busy || !prompt.trim()} className={primary} onClick={() => void generate()}><Send size={15}/>{busy?t.generating:t.generate}</button>
      </div>
    </div>
    {notice && <p role="status" className="text-xs text-tx-secondary">{notice}</p>}
    {error && <p role="alert" className="rounded-lg bg-red-500/10 p-3 text-sm text-red-500">{error}</p>}
    {proposal && <div className="space-y-3 rounded-xl border border-app-border p-3" role="region" aria-label={t.preview}>
      <div className="flex items-center gap-2"><Bot size={16}/><strong>{proposal.name}</strong></div>
      <p className="text-sm text-tx-secondary">{proposal.description}</p>
      <div className="flex flex-wrap gap-2">{proposal.fields.map(field=><span key={field.id} className="rounded-full border border-app-border px-2 py-1 text-xs">{field.label} · {field.type}</span>)}</div>
      <dl className="grid gap-x-3 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
        <dt className="font-medium text-tx-primary">{translate("extensionCenter.create.ai.willCreate")}</dt>
        <dd className="text-tx-secondary">{translate(`extensionCenter.create.ai.${spec ? "updateValue" : "createValue"}`, { layout: translate(`extensionCenter.create.layout.${proposal.layout}`), count: proposal.fields.length })}</dd>
        <dt className="font-medium text-tx-primary">{translate("extensionCenter.create.ai.permissions")}</dt>
        <dd className="text-tx-secondary">{translate("extensionCenter.create.ai.permissionsValue")}</dd>
        <dt className="font-medium text-tx-primary">{translate("extensionCenter.create.ai.data")}</dt>
        <dd className="text-tx-secondary">{translate("extensionCenter.create.ai.dataValue")}</dd>
      </dl>
      <p className="text-xs text-tx-secondary">{t.saved}</p>
      <div className="flex justify-end gap-2">
        <button type="button" className={action} onClick={()=>setProposal(null)}>{t.discard}</button>
        <button type="button" className={primary} onClick={()=>{setTurns(history=>[...history.slice(-4),{instruction:prompt.trim(),result:proposal.name}]);onAccept(proposal);setProposal(null);changePrompt("");}}>{t.accept}</button>
      </div>
    </div>}
    </>}
  </section>;
}

export function PersonalStudioVersionHistory({ app, onRestored }: { app: StudioApp; onRestored: (app: StudioApp) => void }) {
  const t = useLabels();
  const [versions, setVersions] = useState<StudioVersion[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setVersions([]); setError("");
    void pluginApi.personalAppVersions(app.id).then(items => { if(active) setVersions(items); })
      .catch(()=>{ if(active) setError(t.restoreFailed); });
    return () => { active = false; };
  }, [app.id, app.revision]);
  const restore = async (revision: number) => {
    if (busy || !window.confirm(t.restoreConfirm)) return;
    setBusy(true); setError("");
    try {
      const next = await pluginApi.restorePersonalApp(app.id, revision, app.revision);
      setVersions([]); onRestored(next);
    } catch { setError(t.restoreFailed); }
    finally { setBusy(false); }
  };
  return <details className="rounded-xl border border-app-border bg-app-surface p-4">
    <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium"><Clock3 size={16}/>{t.history}</summary>
    {error && <p role="alert" className="mt-2 text-sm text-red-500">{error}</p>}
    {versions.length===0 ? <p className="mt-3 text-xs text-tx-secondary">{t.historyEmpty}</p> :
      <ol className="mt-3 space-y-2">{versions.map(v=><li key={v.revision} className="flex items-center justify-between gap-2 rounded-lg border border-app-border p-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">v{v.revision} · {v.name}</p>
          <p className="text-xs text-tx-secondary">{v.fieldCount} {t.field} · {v.itemCount} {t.record} · {formatAppDateTime(v.createdAt)}</p>
        </div>
        {v.revision===app.revision ? <span className="shrink-0 text-xs text-tx-secondary">{t.latest}</span> :
          <button type="button" disabled={busy} className={action+" inline-flex shrink-0 items-center gap-1"} onClick={()=>void restore(v.revision)}><RotateCcw size={13}/>{t.restore}</button>}
      </li>)}</ol>}
  </details>;
}
