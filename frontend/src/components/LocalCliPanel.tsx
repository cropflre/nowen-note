import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, RefreshCw, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { aiProfiles, type CliTool, type LocalCliConfig } from "@/lib/aiProfiles";
import { cn } from "@/lib/utils";

const tools = [
  ["codex", "Codex"], ["claude", "Claude Code"], ["workbuddy", "WorkBuddy"],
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

export default function LocalCliPanel({ config, aiEnabled }: { config: LocalCliConfig; aiEnabled: boolean }) {
  const { t } = useTranslation();
  const label = (key: string) => t("aiSettingsI18n.cli." + key);
  const [saved, setSaved] = useState(config);
  const [draft, setDraft] = useState(config);
  const [found, setFound] = useState<CliTool[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const change = (value: LocalCliConfig) => { setDraft(value); setMessage(""); setError(""); };
  const detect = useCallback(async () => {
    setBusy("detect");
    setMessage("");
    setError("");
    try {
      const result = await aiProfiles.detectCli();
      setFound(result.tools);
      setSaved(result.config);
      setDraft(previous => !result.config.enabled && !result.tools.includes(previous.tool) && result.tools.length
        ? { ...result.config, tool: result.tools[0], model: "" } : previous);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(""); }
  }, []);
  useEffect(() => { void detect(); }, [detect]);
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
  const ready = aiEnabled && found.includes(draft.tool) && !busy;
  const dirty = draft.tool !== saved.tool || draft.model !== saved.model;
  return (
    <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 text-sm shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <CliHeader enabled={saved.enabled} disabled={!!busy || (!saved.enabled && !ready)}
        onToggle={() => void save(saved.enabled ? { ...saved, enabled: false } : { ...draft, enabled: true })} />
      <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{label("description")}</p>
      <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {tools.map(([id, name]) => (
          <label key={id} className="flex items-center gap-2 py-2">
            <input type="radio" name="local-cli-tool" checked={draft.tool === id} disabled={!!busy || !found.includes(id)}
              className="accent-emerald-600" onChange={() => change({ ...draft, tool: id, model: saved.tool === id ? saved.model : "" })} />
            <span className="flex-1">{name}</span>
            {saved.enabled && saved.tool === id && aiEnabled && <Check size={15} className="text-emerald-600" />}
            <span className="text-xs text-zinc-500">{busy === "detect" ? "…" : label(found.includes(id) ? "found" : "missing")}</span>
          </label>
        ))}
      </div>
      <label className="flex items-center gap-3">{label("model")}
        <input value={draft.model} maxLength={128} placeholder={label("auto")} disabled={!!busy}
          className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-transparent px-3 py-2 dark:border-zinc-700"
          onChange={e => change({ ...draft, model: e.target.value })} />
      </label>
      <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{label("privacy")}</p>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <button type="button" disabled={!!busy} onClick={() => void detect()} className="inline-flex items-center gap-1">
          <RefreshCw size={13} />{label("detect")}
        </button>
        <button type="button" disabled={!ready} onClick={() => void test()} className="ml-auto rounded-lg border px-3 py-2 disabled:opacity-50">{label("test")}</button>
        <button type="button" disabled={!ready || !dirty} onClick={() => void save(draft)}
          className="rounded-lg bg-emerald-700 px-3 py-2 text-white disabled:opacity-50">{label("save")}</button>
        {busy && <Loader2 size={14} className="animate-spin" />}
      </div>
      {message && <p role="status" className="text-xs text-emerald-600">{label(message)}</p>}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </section>
  );
}
