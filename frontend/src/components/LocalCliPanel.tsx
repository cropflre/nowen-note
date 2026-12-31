import { useCallback, useEffect, useRef, useState } from "react";
import { Check, LogIn, Loader2, RefreshCw, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { aiProfiles, type CliAuthState, type CliModel, type CliTool, type LocalCliConfig } from "@/lib/aiProfiles";
import { cn } from "@/lib/utils";

const tools = [
  ["codex", "Codex"], ["claude", "Claude Code"], ["workbuddy", "WorkBuddy"], ["qwen", "Qwen Code"],
] as const;

function CliHeader({ enabled, disabled, onToggle }: { enabled: boolean; disabled: boolean; onToggle?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-3">
      <Terminal size={18} className="text-emerald-600" />
      <h3 className="flex-1 font-semibold">{t("aiSettingsI18n.cli.title")}</h3>
      <button type="button" role="switch" aria-label={t("aiSettingsI18n.cli.title")} aria-checked={enabled}
        disabled={disabled}
        onClick={onToggle}
        className={cn("relative h-7 w-12 shrink-0 rounded-full transition disabled:opacity-50", enabled ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-700")}>
        <span className={cn("absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all", enabled ? "left-6" : "left-1")} />
      </button>
    </div>
  );
}

// Keep the setting discoverable without calling CLI endpoints on a remote server.
export function UnavailableLocalCliPanel() {
  const { t } = useTranslation();
  return (
    <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 text-sm shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <CliHeader enabled={false} disabled />
      <p className="text-xs leading-5 text-zinc-600 dark:text-zinc-400">{t("aiSettingsI18n.cli.unavailable", { action: t("sidebar.switchToLocal") })}</p>
    </section>
  );
}

function CliModelPicker({ tool, signedIn, value, disabled, onChange }: {
  tool: CliTool; signedIn: boolean; value: string; disabled: boolean; onChange: (model: string) => void;
}) {
  const { t } = useTranslation();
  const label = (key: string) => t("aiSettingsI18n.cli." + key);
  const [models, setModels] = useState<CliModel[]>([]);
  const [custom, setCustom] = useState(false);
  const [loading, setLoading] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!signedIn) {
      setModels([]);
      setUnavailable(false);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setUnavailable(false);
    void aiProfiles.cliModels(tool, controller.signal).then(({ models: list }) => {
      if (controller.signal.aborted) return;
      if (list.length) setModels(list);
      else setUnavailable(true);
    }).catch(() => {
      if (!controller.signal.aborted) setUnavailable(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [signedIn, tool, version]);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <label className="flex min-w-0 flex-1 items-center gap-3">
          <span className="shrink-0">{label("model")}</span>
          {signedIn ? (
            <select value={custom ? "@manual" : value} disabled={disabled} aria-busy={loading}
              className="min-w-0 flex-1 truncate rounded-lg border border-zinc-200 bg-app-surface px-3 py-2 text-tx-primary dark:border-zinc-700"
              onChange={event => {
                const next = event.target.value;
                setCustom(next === "@manual");
                if (next !== "@manual") onChange(next);
              }}>
              <option value="">{label("follow")}</option>
              {value && !custom && !models.some(m => m.id === value) && <option value={value}>{value}</option>}
              {models.map(({ id, name }) => (
                <option key={id} value={id}>{name === id ? id : name + " · " + id}</option>
              ))}
              <option value="@manual">{label("customModel")}</option>
            </select>
          ) : (
            <input value={value} maxLength={128} placeholder={label("auto")} disabled={disabled}
              className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-transparent px-3 py-2 dark:border-zinc-700"
              onChange={event => onChange(event.target.value)} />
          )}
        </label>
        {signedIn && <button type="button" disabled={disabled || loading} onClick={() => setVersion(v => v + 1)}
          className="inline-flex shrink-0 items-center gap-1 text-xs text-tx-secondary disabled:opacity-60">
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          {loading ? label("loadingModels") : label("refreshModels")}
        </button>}
      </div>
      {signedIn && custom && <input aria-label={label("customModel")} value={value} maxLength={128}
        placeholder={label("auto")} disabled={disabled} onChange={event => onChange(event.target.value)}
        className="w-full rounded-lg border border-zinc-200 bg-transparent px-3 py-2 dark:border-zinc-700" />}
      {unavailable && <p className="text-xs text-tx-secondary" role="status">{label("noModels")}</p>}
    </div>
  );
}

export default function LocalCliPanel({ config, aiEnabled }: { config: LocalCliConfig; aiEnabled: boolean }) {
  const { t } = useTranslation();
  const label = (key: string) => t("aiSettingsI18n.cli." + key);
  const [saved, setSaved] = useState(config);
  const [draft, setDraft] = useState(config);
  const [found, setFound] = useState<CliTool[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [auth, setAuth] = useState<Partial<Record<CliTool, CliAuthState | "checking">>>({});
  const checking = useRef<AbortController | null>(null);
  const pending = useRef<AbortController | null>(null);
  const login = async (tool: CliTool) => {
    setBusy("login");
    change({ ...draft, tool, model: tool === draft.tool ? draft.model : tool === saved.tool ? saved.model : "" });
    const controller = new AbortController();
    pending.current = controller;
    try {
      const { state } = await aiProfiles.cliAuth(tool, "login", controller.signal);
      if (controller.signal.aborted) return;
      setAuth(previous => ({ ...previous, [tool]: state }));
      if (state === "signedIn") setMessage("authorized");
      else setError(label(state === "unsupported" || state === "timeout" || state === "busy" ? state : "failed"));
    } catch {
      if (!controller.signal.aborted) setError(label("failed"));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy("");
      }
    }
  };
  const change = (value: LocalCliConfig) => { setDraft(value); setMessage(""); setError(""); };
  const detect = useCallback(async () => {
    const controller = new AbortController();
    checking.current?.abort();
    checking.current = controller;
    setAuth({});
    setBusy("detect");
    setMessage("");
    setError("");
    try {
      const result = await aiProfiles.detectCli();
      if (controller.signal.aborted) return;
      setFound(result.tools);
      setSaved(result.config);
      setDraft(previous => !result.config.enabled && !result.tools.includes(previous.tool) && result.tools.length
        ? { ...result.config, tool: result.tools[0], model: "" } : previous);
      if (!aiEnabled) return;
      setBusy("");
      setAuth(Object.fromEntries(result.tools.map(tool => [tool, "checking"])));
      await Promise.all(result.tools.map(async tool => {
        let state: CliAuthState = "unknown";
        try { state = (await aiProfiles.cliAuth(tool, "status", controller.signal)).state; }
        catch { /* Older desktop releases may only support program detection. */ }
        if (!controller.signal.aborted) setAuth(previous => ({ ...previous, [tool]: state }));
      }));
    } catch (e) { if (!controller.signal.aborted) setError((e as Error).message); }
    finally {
      if (checking.current === controller) {
        checking.current = null;
        setBusy(previous => previous === "detect" ? "" : previous);
      }
    }
  }, [aiEnabled]);
  useEffect(() => {
    void detect();
    return () => { checking.current?.abort(); pending.current?.abort(); pending.current = null; };
  }, [detect]);
  const save = async (next: LocalCliConfig) => {
    setBusy("save");
    setError("");
    setMessage("");
    try {
      const response = await aiProfiles.saveCli(next);
      setSaved(response.config);
      setDraft(response.config);
      setMessage("saved");
      window.dispatchEvent(new Event("nowen:ai-profiles-changed"));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  };
  const test = async () => {
    setBusy("test");
    setMessage("");
    setError("");
    try { await aiProfiles.testCli(draft); setMessage("passed"); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  };
  const selectedAuth = auth[draft.tool];
  const ready = aiEnabled && found.includes(draft.tool) && !busy && selectedAuth !== "signedOut" && selectedAuth !== "checking";
  const dirty = draft.tool !== saved.tool || draft.model !== saved.model;
  return (
    <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 text-sm shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <CliHeader enabled={saved.enabled} disabled={!!busy || (!saved.enabled && !ready)}
        onToggle={() => void save(saved.enabled ? { ...saved, enabled: false } : { ...draft, enabled: true })} />
      <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{label("description")}</p>
      <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {tools.map(([id, name]) => {
          const state = auth[id];
          const installed = found.includes(id);
          const status = busy === "detect" ? "…" : !installed ? label("missing") :
            !state ? label("found") : label(["failed", "timeout", "busy", "unsupported"].includes(state) ? "unknown" : state);
          return (
            <div key={id} className="flex flex-wrap items-center gap-2 py-2">
              <label className="flex min-w-32 flex-1 cursor-pointer items-center gap-2">
                <input type="radio" name="local-cli-tool" checked={draft.tool === id} disabled={!!busy || !installed}
                  className="accent-emerald-600" onChange={() => change({ ...draft, tool: id, model: saved.tool === id ? saved.model : "" })} />
                {name}
                {saved.enabled && saved.tool === id && aiEnabled && <Check size={15} aria-label={label("active")} className="text-emerald-600" />}
              </label>
              <span className={cn("text-xs", state === "signedIn" ? "text-emerald-600" : "text-zinc-500")}>{status}</span>
              {installed && aiEnabled && state !== "signedIn" && (
                <button type="button" disabled={!!busy || state === "checking"} onClick={() => void login(id)}
                  aria-label={label("login") + " " + name}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-600/25 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-500/10 disabled:opacity-50 dark:text-emerald-400">
                  <LogIn size={13} />{label("login")}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {busy === "login" && (
        <div role="status" className="flex items-center gap-3 rounded-xl bg-emerald-500/10 p-3 text-xs leading-5">
          <Loader2 size={15} className="shrink-0 animate-spin" />
          <span className="flex-1">{label("waiting")}</span>
          <button type="button" className="rounded-md border px-2 py-1" onClick={() => pending.current?.abort()}>{label("cancel")}</button>
        </div>
      )}
      {draft.tool === "workbuddy" && <p className="text-xs leading-5 text-tx-secondary">{label("workbuddy")}</p>}
      {draft.tool === "qwen" && <p className="text-xs leading-5 text-tx-secondary">{label("qwen")}</p>}
      <CliModelPicker key={draft.tool} tool={draft.tool} value={draft.model} disabled={!!busy}
        signedIn={aiEnabled && selectedAuth === "signedIn"} onChange={model => change({ ...draft, model })} />
      <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{label("privacy")}</p>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <button type="button" disabled={!!busy} onClick={() => void detect()} className="inline-flex items-center gap-1">
          <RefreshCw size={13} />{label("detect")}
        </button>
        <button type="button" disabled={!ready} onClick={() => void test()} className="ml-auto rounded-lg border px-3 py-2 disabled:opacity-50">{label("test")}</button>
        <button type="button" disabled={!ready || !dirty} onClick={() => void save(draft)}
          className="rounded-lg bg-emerald-700 px-3 py-2 text-white disabled:opacity-50">{label("save")}</button>
        {busy && busy !== "login" && <Loader2 size={14} className="animate-spin" />}
      </div>
      {message && <p role="status" className="text-xs text-emerald-600">{label(message)}</p>}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </section>
  );
}
