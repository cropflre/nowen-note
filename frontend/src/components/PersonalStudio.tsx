import { useEffect, useState } from "react";
import { ArrowLeft, Check, LayoutDashboard, LayoutGrid, List, Pencil, Plus, Save, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAIConnectionAvailable } from "@/lib/aiConnection";
import { getCurrentWorkspace } from "@/lib/api";
import { pushAppPathState } from "@/lib/appPathNavigation";
import { pluginApi } from "@/lib/pluginApi";
import { queueDashboardCard, studioWidgetId } from "@/lib/pluginDashboard";
import { PersonalStudioAI, PersonalStudioVersionHistory } from "./PersonalStudioAI";
import { CreateAppLanding } from "./extension-center/CreateAppLanding";
import { addStudioField, addStudioItem, removeStudioField, updateStudioItem, newStudioId, type StudioApp, type StudioField, type StudioSpec } from "@/lib/personalApps";

const UI_KEYS = ["back","create","template","edit","name","description","layout","list","board","fields","field","fieldType","text","checkbox","addField","preview","save","saving","saved","error","addRecord","empty","deleted","deleteConfirm","editApp","personal","count","noCode","view","busy","failed","remove","close","required","limit","maxItems","untitled"] as const;
function useCopy() { const { t } = useTranslation(); return Object.fromEntries(UI_KEYS.map(key => [key, t(`personalStudioUi.${key}`)])) as Record<(typeof UI_KEYS)[number], string>; }

const inputClass = "w-full rounded-lg border border-app-border bg-app-surface px-3 py-2 text-sm text-tx-primary focus:outline-none focus:ring-2 focus:ring-accent-primary/40";
const actionClass = "rounded-lg border border-app-border px-3 py-2 text-sm hover:bg-app-hover disabled:cursor-not-allowed disabled:opacity-50";
const primaryClass = "inline-flex items-center justify-center gap-2 rounded-lg bg-accent-primary px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50";

export function StudioSpecPreview({ spec, onChange, disabled = false }: { spec: StudioSpec; onChange?: (next: StudioSpec) => void; disabled?: boolean }) {
  const t = useCopy();
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const commit = (next: StudioSpec) => { if (!disabled) onChange?.(next); };
  const add = () => {
    if (!onChange || disabled || spec.items.length >= 100) return;
    commit(addStudioItem(spec, draft, newStudioId()));
    setDraft({});
  };
  return <div className="space-y-4">
    <header className="space-y-1"><h2 className="text-lg font-semibold text-tx-primary">{spec.name || t.untitled}</h2><p className="text-sm text-tx-secondary">{spec.description}</p></header>
    {onChange && <div className="rounded-xl border border-app-border p-3">
      <div className="grid gap-2 sm:grid-cols-2">{spec.fields.map(field => <label key={field.id} className="block text-xs text-tx-secondary">{field.label}
        {field.type === "checkbox" ? <input className="ml-2 mt-2" type="checkbox" checked={draft[field.id] === true} onChange={e => setDraft(v => ({ ...v, [field.id]: e.target.checked }))} /> :
          <input className={inputClass + " mt-1"} maxLength={240} value={String(draft[field.id] || "")} onChange={e => setDraft(v => ({ ...v, [field.id]: e.target.value }))} />}
      </label>)}</div>
      <button type="button" onClick={add} disabled={disabled || spec.items.length >= 100} className={primaryClass + " mt-3"}><Plus size={15}/>{t.addRecord}</button>
    </div>}
    <div className={spec.layout === "board" ? "grid gap-3 sm:grid-cols-2 xl:grid-cols-3" : "space-y-2"}>
      {spec.items.map(item => <div key={item.id} className="flex items-start justify-between gap-2 rounded-xl border border-app-border bg-app-surface p-3">
        <div className="min-w-0 flex-1 space-y-2">{spec.fields.map(field => <div key={field.id} className="text-sm">
          {field.type === "checkbox" ? <label className="flex items-center gap-2"><input type="checkbox" disabled={!onChange || disabled} checked={item.values[field.id] === true} onChange={e => commit(updateStudioItem(spec, item.id, field.id, e.target.checked))}/><span>{field.label}</span></label>
            : <div><span className="text-xs text-tx-secondary">{field.label}</span><p className="break-words text-tx-primary">{String(item.values[field.id] || "—")}</p></div>}
        </div>)}</div>
        {onChange && <button type="button" className="rounded p-1 text-tx-secondary hover:text-red-500" aria-label={pendingDelete === item.id ? t.remove + "?" : t.remove} disabled={disabled} onClick={() => {
          if (pendingDelete !== item.id) { setPendingDelete(item.id); return; }
          commit({ ...spec, items: spec.items.filter(row => row.id !== item.id) }); setPendingDelete(null);
        }}><Trash2 size={15}/>{pendingDelete === item.id && <span className="ml-1 text-xs">{t.remove}?</span>}</button>}
      </div>)}
    </div>
    {spec.items.length === 0 && <p className="rounded-xl border border-dashed border-app-border p-8 text-center text-sm text-tx-secondary">{t.empty}</p>}
    <p className="text-xs text-tx-secondary">{spec.items.length}/100</p>
  </div>;
}

export function PersonalStudio({ appId }: { appId?: string }) {
  const t = useCopy();
  const aiAvailable = useAIConnectionAvailable();
  const [spec, setSpec] = useState<StudioSpec | null>(null);
  const [app, setApp] = useState<StudioApp | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [newField, setNewField] = useState("");
  const [newType, setNewType] = useState<StudioField["type"]>("text");
  const [loading, setLoading] = useState(Boolean(appId));
  useEffect(() => {
    if (!appId) return;
    let active = true;
    setLoading(true); setError(""); setSpec(null);
    void pluginApi.personalApp(appId).then(value => { if (active) { setApp(value); setSpec(value.spec); } }).catch(() => { if (active) setError(t.failed); }).finally(() => { if (active) setLoading(false); });
    const leave = () => { active = false; setSpec(null); pushAppPathState("/apps"); };
    window.addEventListener("nowen:token-changed", leave);
    return () => { active = false; window.removeEventListener("nowen:token-changed", leave); };
  }, [appId]);
  const save = async () => {
    if (!spec || !spec.name.trim() || spec.fields.some(f => !f.label.trim())) { setError(t.required); return; }
    setBusy(true); setError("");
    try {
      const result = app ? await pluginApi.updatePersonalApp(app.id, app.revision, spec) : await pluginApi.createPersonalApp(spec);
      setApp(result); setSpec(result.spec); pushAppPathState("/apps/personal/" + result.id);
    } catch (e) { setError(e instanceof Error ? e.message : t.error); }
    finally { setBusy(false); }
  };
  if (loading) return <div role="status" className="p-8">{t.busy}</div>;
  // A new app is created inside the Extension Center ("Create app"); an existing app that failed to load shows why.
  if (!spec) return appId ? <section className="mx-auto max-w-4xl space-y-5 p-4 sm:p-8">
    <button className={actionClass} onClick={() => pushAppPathState("/apps")}><ArrowLeft size={15} className="inline"/> {t.back}</button>
    {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
  </section> : <div className="space-y-5">
    {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
    <CreateAppLanding onPick={next => { setSpec(next); setError(""); }} />
  </div>;
  // A new draft stays in the Extension Center frame, which already provides the page padding.
  return <section className={appId ? "mx-auto w-full max-w-6xl space-y-5 p-4 pb-14 sm:p-6" : "space-y-5"}>
    <div className="flex flex-wrap items-center justify-between gap-3"><button className={actionClass} onClick={() => pushAppPathState("/apps")}><ArrowLeft size={15} className="inline"/> {t.back}</button><div className="flex items-center gap-2"><span className="text-xs text-tx-secondary">{t.personal}</span><button className={primaryClass} disabled={busy} onClick={() => void save()}><Save size={16}/>{busy ? t.saving : t.save}</button></div></div>
    <div><h1 className="text-xl font-semibold">{t.edit}</h1><p className="mt-1 text-sm text-tx-secondary">{t.noCode}</p></div>
    {error && <p role="alert" className="rounded-lg bg-red-500/10 p-3 text-sm text-red-500">{error}</p>}
    {aiAvailable && <PersonalStudioAI spec={spec} onAccept={next => { setSpec(next); setError(""); }} />}
    {app && <PersonalStudioVersionHistory app={app} onRestored={next => { setApp(next); setSpec(next.spec); setError(""); }} />}
    <div className="grid gap-5 lg:grid-cols-[minmax(0,380px)_1fr]">
      <div className="space-y-4 rounded-2xl border border-app-border bg-app-surface p-4">
        <label className="block text-sm">{t.name}<input className={inputClass + " mt-1"} maxLength={64} value={spec.name} onChange={e => setSpec(s => s ? { ...s, name: e.target.value } : s)} /></label>
        <label className="block text-sm">{t.description}<textarea className={inputClass + " mt-1"} maxLength={200} rows={2} value={spec.description} onChange={e => setSpec(s => s ? { ...s, description: e.target.value } : s)} /></label>
        <fieldset><legend className="mb-2 text-sm">{t.layout}</legend><div className="flex gap-2">
          {(["list","board"] as const).map(layout => <button type="button" key={layout} aria-pressed={spec.layout === layout} className={actionClass + (spec.layout === layout ? " border-accent-primary text-accent-primary" : "")} onClick={() => setSpec(s => s ? { ...s, layout } : s)}>{layout === "list" ? <List size={14} className="mr-1 inline"/> : <LayoutGrid size={14} className="mr-1 inline"/>}{t[layout]}</button>)}</div></fieldset>
        <div><h2 className="font-medium">{t.fields}</h2><p className="mb-2 text-xs text-tx-secondary">{t.count}</p>
          <div className="space-y-2">{spec.fields.map(field => <div key={field.id} className="flex items-center gap-2">
            <input aria-label={t.fields + " " + field.id} className={inputClass} maxLength={40} value={field.label} onChange={e => setSpec(s => s ? { ...s, fields: s.fields.map(f => f.id === field.id ? { ...f, label: e.target.value } : f) } : s)}/>
            <span className="shrink-0 text-xs text-tx-secondary">{t[field.type]}</span>
            <button type="button" className="rounded p-2 text-tx-secondary hover:text-red-500 disabled:opacity-30" disabled={spec.fields.length <= 1} aria-label={t.remove + " " + field.label} onClick={() => setSpec(s => s ? removeStudioField(s, field.id) : s)}><Trash2 size={15}/></button>
          </div>)}</div>
          <div className="mt-3 flex flex-wrap gap-2"><input aria-label={t.field} placeholder={t.field} maxLength={40} className={inputClass + " min-w-0 flex-1"} value={newField} onChange={e => setNewField(e.target.value)}/>
            <select aria-label={t.fieldType} className={actionClass} value={newType} onChange={e => setNewType(e.target.value as StudioField["type"])}><option value="text">{t.text}</option><option value="checkbox">{t.checkbox}</option></select>
            <button className={actionClass} disabled={!newField.trim() || spec.fields.length >= 8} onClick={() => { setSpec(s => s ? addStudioField(s, newField, newType, "f_" + newStudioId().slice(0, 8)) : s); setNewField(""); }}><Plus size={15} className="inline"/> {t.addField}</button>
          </div>
        </div>
      </div>
      <div className="min-w-0 space-y-3 rounded-2xl border border-app-border bg-app-surface p-4">
        <div className="flex items-center gap-2 text-sm font-medium"><Check size={15} className="text-accent-primary"/>{t.preview}</div>
        <StudioSpecPreview key={app?.id || "draft"} spec={spec} onChange={setSpec}/>
      </div>
    </div>
  </section>;
}

export function PersonalStudioRuntime({ appId, dashboardEnabled = false }: { appId: string; dashboardEnabled?: boolean }) {
  const t = useCopy();
  const { t: translate } = useTranslation();
  const [app, setApp] = useState<StudioApp | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setApp(null); setError("");
    void pluginApi.personalApp(appId).then(result => { if (active) setApp(result); }).catch(() => { if (active) setError(t.failed); });
    const leave = () => { active = false; setApp(null); pushAppPathState("/apps"); };
    window.addEventListener("nowen:token-changed", leave);
    return () => { active = false; window.removeEventListener("nowen:token-changed", leave); };
  }, [appId]);
  const change = async (spec: StudioSpec) => {
    if (!app || busy) return;
    setBusy(true); setError("");
    try { setApp(await pluginApi.updatePersonalApp(app.id, app.revision, spec)); }
    catch { setError(t.error); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!app || busy || !window.confirm(t.deleteConfirm)) return;
    setBusy(true);
    try { await pluginApi.deletePersonalApp(app.id, app.revision); pushAppPathState("/apps"); }
    catch { setError(t.error); }
    finally { setBusy(false); }
  };
  // The workbench inserts the card itself, with the same checks as its own "Add card" picker.
  const addToDashboard = () => {
    const id = app && studioWidgetId(app.id);
    if (!id) return;
    queueDashboardCard(getCurrentWorkspace(), id);
    pushAppPathState("/apps/dashboard");
  };
  if (!app) return <div role={error ? "alert" : "status"} className="p-8">{error || t.busy}</div>;
  return <section className="mx-auto w-full max-w-5xl space-y-5 p-4 pb-16 sm:p-8">
    <div className="flex flex-wrap items-center justify-between gap-3"><button className={actionClass} onClick={() => pushAppPathState("/apps")}><ArrowLeft size={15} className="inline"/> {t.back}</button><div className="flex flex-wrap gap-2">
      {dashboardEnabled && <button className={actionClass} onClick={addToDashboard}><LayoutDashboard size={14} className="mr-1 inline"/>{translate("extensionCenter.workbench.studio.add")}</button>}
      <button className={actionClass} onClick={() => pushAppPathState("/apps/studio/" + app.id)}><Pencil size={14} className="mr-1 inline"/>{t.editApp}</button>
      <button className={actionClass} disabled={busy} onClick={() => void remove()}><Trash2 size={14} className="mr-1 inline"/>{t.deleted}</button>
    </div></div>
    <p className="text-xs text-tx-secondary">{t.personal}</p>
    {error && <p role="alert" className="rounded-lg bg-red-500/10 p-3 text-sm text-red-500">{error}</p>}
    <StudioSpecPreview spec={app.spec} onChange={change} disabled={busy}/>
  </section>;
}
