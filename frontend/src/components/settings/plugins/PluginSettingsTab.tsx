import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { motion } from "framer-motion";
import { formatAppDateTime } from "@/lib/dateTime";
import JSZip from "jszip";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Code2, ImageUp, KeyRound, Loader2, PackagePlus, Play, Puzzle, RefreshCw, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import { NOVEL_STUDIO_PLUGIN_ID, pluginApi, type ActiveImageUploadHandler, type BundledOfficialPlugin, type InstalledPlugin, type PluginAction, type PluginConnection, type PluginExecution, type PluginImageUploadHandlerOption, type PluginUpdate, type RegistrySource } from "@/lib/pluginApi";
import { getPluginRuntimePresentation, type PluginRuntimeLike, type PluginRuntimePresentation } from "@/lib/pluginRuntimePresentation";
import { WechatCaptureSettings } from "./WechatCaptureSettings";
import { PluginInboundSettings } from "./PluginInboundSettings";
import { PluginRuntimePolicySettings } from "./PluginRuntimePolicySettings";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

function permissionLabel(t: TFunction, permission: string): string {
  return t(`extensionCenter.permission.${permission.replace(/[:-]/g, "_")}`, { defaultValue: permission });
}

type PendingManifest = {
  id?: string;
  name?: string;
  version?: string;
  apiVersion?: number;
  runtime?: string;
  executionMode?: string;
  permissions?: string[];
  permissionConfig?: { externalFetchHosts?: string[]; allowLocalHttp?: boolean; allowAnyHost?: boolean };
};

function describeExternalFetchConfig(t: TFunction, configJson?: string): string | null {
  if (!configJson) return null;
  try {
    const parsed = JSON.parse(configJson) as { hosts?: string[]; allowLocalHttp?: boolean; allowAnyHost?: boolean };
    const notes: string[] = [];
    if (parsed.allowAnyHost) notes.push(t("extensionSettings.anyHost"));
    else if (parsed.hosts?.length) notes.push(t("extensionSettings.hosts", { hosts: parsed.hosts.join(", ") }));
    if (parsed.allowLocalHttp) notes.push(t("extensionSettings.localHttp"));
    return notes.length ? notes.join(" · ") : null;
  } catch {
    return null;
  }
}

type PendingPackage = { file: File; manifest: PendingManifest; nodeRuntimeConfirmationRequired: boolean };
function localizedRuntimeCopy(t: TFunction, plugin: PluginRuntimeLike, presentation: PluginRuntimePresentation) {
  const sandboxed = plugin.apiVersion === 3 || plugin.executionMode === "sandboxed-ui";
  const open = plugin.apiVersion === 4 || plugin.executionMode === "unrestricted";
  const declarative = presentation.declarative;
  return {
    runtimeLabel: sandboxed ? t("extensionSettings.sandboxApp") : open ? t("extensionSettings.openPlugin") : declarative ? t("extensionSettings.declarative") : presentation.runtimeLabel,
    executionLabel: sandboxed ? t("extensionSettings.sandboxUi") : open ? t("extensionSettings.runsInside") : declarative ? t("extensionSettings.noCode") : t("extensionSettings.actionsCount", { count: plugin.actions?.length ?? 0 }),
    permissionLabel: open ? t("extensionSettings.unrestricted") : declarative ? t("extensionSettings.zeroData") : sandboxed || plugin.permissions?.length ? t("extensionSettings.permissionsRequired") : t("extensionCenter.detail.noPermissions"),
    enableLabel: open || declarative ? t("extensionSettings.enableExtension") : t("extensionCenter.confirm.enableConfirm"),
  };
}


function statusLabel(t: TFunction, status: InstalledPlugin["status"]): string {
  return t(`extensionCenter.state.${status === "quarantined" ? "pending" : status}`);
}

function ActionTester({ plugin, action }: { plugin: InstalledPlugin; action: PluginAction }) {
  const { t } = useTranslation();
  const initial = useMemo(() => Object.fromEntries(Object.entries(action.input || {}).map(([key, field]) => [key, field.type === "boolean" ? false : field.type === "number" ? 0 : ""])), [action]);
  const [input, setInput] = useState(JSON.stringify(initial, null, 2));
  const [result, setResult] = useState("");
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true); setResult("");
    try { setResult(JSON.stringify(await pluginApi.execute(plugin.id, action.id, JSON.parse(input)), null, 2)); }
    catch (error) { setResult(error instanceof Error ? error.message : String(error)); }
    finally { setRunning(false); }
  };
  return <div className="space-y-2.5 rounded-xl border border-app-border/80 bg-app-surface/75 p-3.5">
    <div><div className="text-sm font-semibold text-tx-primary">{action.name}</div><div className="text-xs text-tx-secondary">{action.description || action.id}</div></div>
    <textarea value={input} onChange={(event) => setInput(event.target.value)} className="min-h-24 w-full rounded-xl border border-app-border/80 bg-app-elevated p-2.5 font-mono text-xs text-tx-primary outline-none focus:border-purple-400" aria-label={t("extensionSettings.actionInput", { name: action.name })} />
    <button onClick={run} disabled={running || plugin.status !== "enabled"} className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-purple-500 via-fuchsia-500 to-pink-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-all hover:-translate-y-0.5 disabled:translate-y-0 disabled:opacity-50"><Play size={13} />{running ? t("extensionSettings.running") : t("extensionSettings.run")}</button>
    {result && <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-xl border border-app-border/60 bg-app-elevated p-2.5 text-xs text-tx-primary">{result}</pre>}
  </div>;
}

function PluginCard({ plugin, isAdmin, refresh }: { plugin: InstalledPlugin; isAdmin: boolean; refresh: () => Promise<void> }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [executions, setExecutions] = useState<PluginExecution[]>([]);
  const [connections, setConnections] = useState<PluginConnection[]>([]);
  const [connectionValues, setConnectionValues] = useState<Record<string, string>>({});
  const [settingValues, setSettingValues] = useState<Record<string, unknown>>({});
  const [settingDraft, setSettingDraft] = useState<Record<string, unknown>>({});
  const runtimePresentation = getPluginRuntimePresentation(plugin);
  const runtimeCopy = localizedRuntimeCopy(t, plugin, runtimePresentation);
  const act = async (operation: () => Promise<unknown>) => { setBusy(true); try { await operation(); await refresh(); } catch (error) { window.alert(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); } };
  const toggleDetails = async () => {
    const next = !expanded; setExpanded(next);
    if (next) {
      const [runs, configured, settings] = await Promise.all([
        runtimePresentation.canExecuteActions ? pluginApi.executions(plugin.id).catch(() => []) : Promise.resolve([] as PluginExecution[]),
        runtimePresentation.canExecuteActions ? pluginApi.connections(plugin.id).catch(() => []) : Promise.resolve([] as PluginConnection[]),
        pluginApi.settings(plugin.id).catch(() => ({})),
      ]);
      setExecutions(runs); setConnections(configured); setSettingValues(settings);
    }
  };
  return <div className="space-y-3.5 rounded-2xl border border-app-border/80 bg-app-elevated/80 p-5 shadow-xs backdrop-blur-sm transition-all hover:border-purple-400/40 hover:shadow-sm">
    {plugin.id === "nowenlab.wechat-capture" && <WechatCaptureSettings />}
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-purple-500/20 via-pink-400/18 to-violet-500/20 text-purple-600 ring-1 ring-purple-500/20 dark:text-purple-300">
          <Puzzle size={18} />
        </span>
        <div className="min-w-0">
          <h3 className="font-bold text-tx-primary">{plugin.id === "nowenlab.wechat-capture" ? t("wechatCapture.title") : plugin.id === NOVEL_STUDIO_PLUGIN_ID ? t("novelStudio.title") : plugin.name}</h3>
          <p className="truncate font-mono text-[11px] text-tx-tertiary">{plugin.id}</p>
          <p className="mt-1.5 text-xs leading-relaxed text-tx-secondary">{plugin.id === "nowenlab.wechat-capture" ? t("wechatCapture.cardDescription") : plugin.id === NOVEL_STUDIO_PLUGIN_ID ? t("extensionSettings.novelDescription") : plugin.description}</p>
        </div>
      </div>
      <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${plugin.status === "enabled" ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" : plugin.status === "error" ? "bg-rose-500/12 text-rose-600 dark:text-rose-300" : "bg-amber-500/12 text-amber-700 dark:text-amber-300"}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${plugin.status === "enabled" ? "bg-emerald-500" : plugin.status === "error" ? "bg-rose-500" : "bg-amber-500"}`} />
        {statusLabel(t, plugin.status)}
      </span>
    </div>
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-tx-secondary">
      <span className="rounded-full bg-app-surface px-2.5 py-0.5 font-mono font-semibold ring-1 ring-app-border/60">v{plugin.version}</span>
      <span className="inline-flex items-center gap-1 rounded-full bg-app-surface px-2.5 py-0.5 font-medium ring-1 ring-app-border/60"><ShieldCheck size={11} className="text-purple-500" />{plugin.trustLevel}</span>
      {plugin.signatureState === "verified" && <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">{t("extensionSettings.signatureVerified")}</span>}
      {plugin.advisoryState && plugin.advisoryState !== "unknown" && <span className="rounded-full bg-rose-500/12 px-2.5 py-0.5 font-semibold text-rose-600 dark:text-rose-300">{t("extensionSettings.safetyState", { state: plugin.advisoryState })}</span>}
      {!!plugin.contributes?.imageUploadHandlers?.length && <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/12 px-2.5 py-0.5 font-semibold text-sky-700 dark:text-sky-300"><ImageUp size={11} />{t("extensionSettings.imageExtension")}</span>}
      {runtimePresentation.declarative ? <>
        <span className="rounded-full bg-purple-500/12 px-2.5 py-0.5 font-medium text-purple-700 dark:text-purple-300">{runtimeCopy.runtimeLabel}</span>
        <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">{runtimeCopy.executionLabel}</span>
        <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">{runtimeCopy.permissionLabel}</span>
      </> : <span className="rounded-full bg-app-surface px-2.5 py-0.5 ring-1 ring-app-border/60">{plugin.apiVersion === 3 ? t("pluginApps.executionLabel") : runtimeCopy.executionLabel}</span>}
    </div>
    {runtimePresentation.declarative && <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.07] p-3 text-xs leading-relaxed text-emerald-800 dark:text-emerald-200"><div className="flex gap-2"><ShieldCheck className="mt-0.5 shrink-0 text-emerald-500" size={14} /><span>{t("extensionSettings.declarativeDescription")}</span></div></div>}
    {plugin.nodeRuntimeConfirmedAt && <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">{t("extensionSettings.nodeConfirmation", { user: plugin.nodeRuntimeConfirmedBy || t("extensionSettings.administrator"), date: formatAppDateTime(plugin.nodeRuntimeConfirmedAt) })}</div>}
    {plugin.compatibility?.allowed === false && <div className="rounded-xl border border-rose-400/35 bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-300">{t("extensionSettings.compatibilityDenied", { reason: plugin.compatibility.reason, code: plugin.compatibility.code })}</div>}
    {!!plugin.probationRemaining && <div className="rounded-xl border border-sky-400/35 bg-sky-500/10 p-2.5 text-xs text-sky-800 dark:text-sky-200">{t("extensionSettings.probation", { count: plugin.probationRemaining })}</div>}
    {!!plugin.permissionDiff?.added.length && <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">{t("extensionSettings.addedPermissionsConfirm", { permissions: plugin.permissionDiff.added.map((permission) => permissionLabel(t, permission)).join(", ") })}</div>}
    <div className="flex flex-wrap gap-2">
      <button onClick={toggleDetails} className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-xl border border-app-border/80 bg-app-surface px-3 py-1.5 text-xs font-semibold text-tx-primary transition-colors hover:border-purple-400/50 hover:text-purple-600 dark:hover:text-purple-300"> {t("extensionCenter.detail.info")} {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}</button>
      {isAdmin && plugin.status === "enabled" && <button disabled={busy} onClick={() => act(() => pluginApi.disable(plugin.id))} className="shrink-0 whitespace-nowrap rounded-xl border border-app-border/80 bg-app-surface px-3 py-1.5 text-xs font-semibold text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary">{t("extensionCenter.action.disable")}</button>}
      {isAdmin && plugin.status !== "enabled" && <button disabled={busy} onClick={() => act(async () => { if (runtimePresentation.requiresPermissionConfirmation) await pluginApi.grant(plugin.id, plugin.permissions.map((item) => item.permission)); await pluginApi.enable(plugin.id); })} className="shrink-0 whitespace-nowrap rounded-xl bg-gradient-to-r from-purple-500 via-fuchsia-500 to-pink-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-all hover:-translate-y-0.5">{runtimeCopy.enableLabel}</button>}
      {isAdmin && runtimePresentation.canExecuteActions && <button disabled={busy} onClick={() => act(() => pluginApi.reload(plugin.id))} aria-label={t("extensionCenter.action.reload")} className="rounded-xl border border-app-border/80 bg-app-surface px-2.5 py-1.5 text-xs text-tx-secondary transition-colors hover:border-purple-400/50 hover:text-purple-600 disabled:opacity-40"><RefreshCw size={12} /></button>}
      {isAdmin && plugin.previousVersion && <button disabled={busy} onClick={() => window.confirm(t("extensionSettings.rollbackConfirm", { version: plugin.previousVersion })) && act(() => pluginApi.rollback(plugin.id, plugin.previousVersion || undefined))} className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-xl border border-app-border/80 bg-app-surface px-3 py-1.5 text-xs font-semibold text-tx-secondary transition-colors hover:border-amber-400/50 hover:text-amber-600"><RotateCcw size={12} />{t("extensionSettings.rollback", { version: plugin.previousVersion })}</button>}
      {isAdmin && <button disabled={busy} onClick={() => {
        const retainable = Boolean(plugin.contributes?.appPages?.length || plugin.id === NOVEL_STUDIO_PLUGIN_ID || plugin.hasPersistentData);
        if (window.confirm(retainable ? t("pluginApps.uninstallRetain", { name: plugin.name }) : t("extensionCenter.confirm.uninstallTitle", { name: plugin.name }))) {
          void act(() => pluginApi.uninstall(plugin.id, false, retainable));
        }
      }} aria-label={t(plugin.contributes?.appPages?.length || plugin.id === NOVEL_STUDIO_PLUGIN_ID || plugin.hasPersistentData ? "extensionCenter.action.uninstallRetain" : "extensionCenter.action.uninstall")} className="rounded-xl border border-rose-400/35 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-600 transition-colors hover:bg-rose-500/15 dark:text-rose-300"><Trash2 size={12} /></button>}
      {isAdmin && (plugin.contributes?.appPages?.length || plugin.id === NOVEL_STUDIO_PLUGIN_ID || plugin.hasPersistentData) && <button disabled={busy} onClick={() => window.confirm(t("pluginApps.uninstallData", { name: plugin.name })) && act(() => pluginApi.uninstall(plugin.id, true))} className="shrink-0 whitespace-nowrap rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-500/15 dark:text-rose-300">{t("pluginApps.deleteWithData")}</button>}
    </div>
    {expanded && <div className="space-y-4 border-t border-app-border/70 pt-3.5">
      {plugin.id !== "nowenlab.wechat-capture" && !!plugin.contributes?.inboundWebhooks?.length && <PluginInboundSettings plugin={plugin} />}
      <div><h4 className="mb-2 text-xs font-bold text-tx-primary">{t("extensionCenter.detail.permissions")}</h4><ul className="space-y-1.5">{plugin.permissions.length ? plugin.permissions.map((item) => { const fetchNote = item.permission === "external:fetch" ? describeExternalFetchConfig(t, item.configJson) : null; return <li key={item.permission} className="flex flex-wrap items-center gap-2 rounded-lg bg-app-surface/65 px-2.5 py-1.5 text-xs text-tx-secondary">{item.granted ? <CheckCircle2 size={13} className="shrink-0 text-emerald-500" /> : <AlertTriangle size={13} className="shrink-0 text-amber-500" />}<span>{permissionLabel(t, item.permission)}</span>{fetchNote && <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">{fetchNote}</span>}<span className="ml-auto font-mono text-[10px] text-tx-tertiary">{item.permission}</span></li>; }) : <li className="text-xs text-tx-tertiary">{plugin.apiVersion === 4 ? runtimeCopy.permissionLabel : runtimePresentation.declarative ? t("extensionSettings.zeroPermissions") : t("extensionCenter.detail.noPermissions")}</li>}</ul></div>
      {plugin.id !== "nowenlab.wechat-capture" && (runtimePresentation.canExecuteActions ? <div className="space-y-2"><h4 className="text-xs font-bold text-tx-primary">{t("extensionSettings.actions")}</h4>{plugin.actions.map((action) => <ActionTester key={action.id} plugin={plugin} action={action} />)}</div> : <div className="rounded-xl border border-app-border/70 bg-app-surface/65 p-3 text-xs text-tx-secondary">{t("extensionSettings.declarativeNoActions")}</div>)}
      {plugin.id !== "nowenlab.wechat-capture" && !!connections.length && <div className="space-y-2"><h4 className="flex items-center gap-1.5 text-xs font-bold text-tx-primary"><KeyRound size={13} className="text-purple-500" />{t("extensionSettings.connections")}</h4>{connections.map((connection) => <div key={connection.id} className="rounded-xl border border-app-border/80 bg-app-surface/75 p-3"><div className="flex items-center justify-between text-xs"><span className="font-semibold text-tx-primary">{connection.name} · {connection.type}</span><span className={connection.configured ? "font-semibold text-emerald-600 dark:text-emerald-400" : "text-tx-tertiary"}>{connection.configured ? t("extensionSettings.configured") : t("extensionSettings.unconfigured")}</span></div><div className="mt-2 flex gap-2"><input type="password" value={connectionValues[connection.id] || ""} onChange={(event) => setConnectionValues((current) => ({ ...current, [connection.id]: event.target.value }))} placeholder={t("extensionSettings.secretPlaceholder")} className="min-w-0 flex-1 rounded-xl border border-app-border/80 bg-app-elevated px-3 py-1.5 text-xs text-tx-primary outline-none focus:border-purple-400" /><button onClick={() => act(async () => { await pluginApi.setConnection(plugin.id, connection.id, connectionValues[connection.id] || ""); setConnections(await pluginApi.connections(plugin.id)); setConnectionValues((current) => ({ ...current, [connection.id]: "" })); })} className="rounded-xl border border-app-border/80 bg-app-elevated px-3 text-xs font-semibold text-tx-primary hover:border-purple-400/50">{t("common.save")}</button>{connection.configured && <button onClick={() => act(async () => { await pluginApi.removeConnection(plugin.id, connection.id); setConnections(await pluginApi.connections(plugin.id)); })} className="rounded-xl border border-rose-400/35 px-3 text-xs font-semibold text-rose-500 hover:bg-rose-500/10">{t("common.clear")}</button>}</div></div>)}</div>}
      {plugin.id !== "nowenlab.wechat-capture" && !!plugin.contributes?.settings?.length && <div className="space-y-2"><h4 className="text-xs font-bold text-tx-primary">{t("extensionCenter.detail.settings")}</h4>{plugin.contributes.settings.map((setting) => <label key={setting.key} className="block rounded-xl border border-app-border/80 bg-app-surface/75 p-3 text-xs"><span className="font-semibold text-tx-primary">{setting.title}</span>{setting.description && <span className="ml-2 text-tx-secondary">{setting.description}</span>}{setting.type === "boolean" ? <input type="checkbox" className="ml-3 accent-purple-600" checked={Boolean(settingDraft[setting.key] ?? settingValues[setting.key] ?? setting.default)} onChange={(event) => setSettingDraft((current) => ({ ...current, [setting.key]: event.target.checked }))} /> : setting.type === "select" ? <select className="mt-2 block w-full rounded-xl border border-app-border/80 bg-app-elevated px-3 py-1.5 text-tx-primary outline-none" value={String(settingDraft[setting.key] ?? settingValues[setting.key] ?? setting.default ?? "")} onChange={(event) => setSettingDraft((current) => ({ ...current, [setting.key]: event.target.value }))}>{(setting.options || []).map((option) => <option key={String(option)} value={String(option)}>{option}</option>)}</select> : <input type={setting.secret ? "password" : setting.type === "number" ? "number" : "text"} className="mt-2 block w-full rounded-xl border border-app-border/80 bg-app-elevated px-3 py-1.5 text-tx-primary outline-none focus:border-purple-400" value={String(settingDraft[setting.key] ?? (setting.secret ? "" : settingValues[setting.key] ?? setting.default ?? ""))} placeholder={setting.secret && settingValues[setting.key] ? t("extensionCenter.detail.secretSaved") : ""} onChange={(event) => setSettingDraft((current) => ({ ...current, [setting.key]: setting.type === "number" ? Number(event.target.value) : event.target.value }))} />}</label>)}<button disabled={!Object.keys(settingDraft).length} onClick={() => act(async () => { setSettingValues(await pluginApi.setSettings(plugin.id, settingDraft)); setSettingDraft({}); })} className="rounded-xl bg-gradient-to-r from-purple-500 to-pink-500 px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40">{t("extensionCenter.action.saveSettings")}</button></div>}
      {!!plugin.contributes?.automationTemplates?.length && <div className="space-y-2"><h4 className="text-xs font-bold text-tx-primary">{t("extensionSettings.automationTemplates")}</h4>{plugin.contributes.automationTemplates.map((template) => <div key={template.id} className="flex items-center justify-between gap-2 rounded-xl border border-app-border/80 bg-app-surface/75 p-3 text-xs"><div><div className="font-semibold text-tx-primary">{template.title}</div><div className="text-tx-secondary">{template.description || t("extensionSettings.automationTemplateHint")}</div></div><button onClick={() => act(() => pluginApi.installAutomationTemplate(plugin.id, template.id))} className="shrink-0 whitespace-nowrap rounded-xl border border-purple-500/30 bg-purple-500/10 px-3 py-1.5 font-semibold text-purple-700 hover:bg-purple-500/15 dark:text-purple-300">{t("extensionSettings.installTemplate")}</button></div>)}</div>}
      <div><h4 className="mb-2 text-xs font-bold text-tx-primary">{t("extensionCenter.detail.version")}</h4><div className="flex flex-wrap gap-1.5">{plugin.versions?.map((version) => <span key={version.version} className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold ${version.version === plugin.version ? "bg-purple-500/15 text-purple-700 dark:text-purple-300" : "bg-app-surface text-tx-secondary ring-1 ring-app-border/60"}`}>{version.version}</span>)}</div></div>
      <div><h4 className="mb-2 text-xs font-bold text-tx-primary">{t("extensionCenter.detail.runs")}</h4>{runtimePresentation.declarative ? <p className="text-xs text-tx-tertiary">{t("extensionSettings.declarativeNoRuns")}</p> : executions.length ? <div className="max-h-48 space-y-1.5 overflow-auto">{executions.map((item) => { const progress = item.progressTotal ? Math.min(100, Math.round(((item.progressCurrent || 0) / item.progressTotal) * 100)) : null; return <div key={item.id} className="rounded-xl border border-app-border/60 bg-app-surface/75 p-2.5 text-[11px]"><span className="font-mono font-semibold text-tx-primary">{item.actionId}</span> · <span className="text-tx-secondary">{item.status} · {item.durationMs ?? "—"}ms</span>{progress !== null && <div className="mt-1.5"><div className="h-1.5 overflow-hidden rounded-full bg-app-hover"><div className="h-full rounded-full bg-gradient-to-r from-purple-500 to-pink-500" style={{ width: `${progress}%` }} /></div><div className="mt-1 text-tx-tertiary">{item.progressMessage || `${item.progressCurrent || 0} / ${item.progressTotal}`}</div></div>}{item.errorMessage && <div className="mt-1 text-rose-500">{item.errorMessage}</div>}</div>; })}</div> : <p className="text-xs text-tx-tertiary">{t("extensionCenter.detail.noRuns")}</p>}</div>
    </div>}
  </div>;
}

export default function PluginSettingsTab({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"installed" | "updates" | "developer">("installed");
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<PendingPackage | null>(null);
  const [openMode, setOpenMode] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [developerMode, setDeveloperMode] = useState(false);
  const [developerModeAvailable, setDeveloperModeAvailable] = useState(false);
  const [devDirectory, setDevDirectory] = useState("");
  const [sources, setSources] = useState<RegistrySource[]>([]);
  const [newSourceName, setNewSourceName] = useState("");
  const [newSourceUrl, setNewSourceUrl] = useState("");
  const [newSourceKeyId, setNewSourceKeyId] = useState("");
  const [newSourcePublicKey, setNewSourcePublicKey] = useState("");
  const [updates, setUpdates] = useState<PluginUpdate[]>([]);
  const [updateSource, setUpdateSource] = useState("official-v2");
  const [imageHandlers, setImageHandlers] = useState<PluginImageUploadHandlerOption[]>([]);
  const [activeImageHandler, setActiveImageHandler] = useState<ActiveImageUploadHandler | null>(null);
  const [savingImageHandler, setSavingImageHandler] = useState(false);
  const [bundledPlugins, setBundledPlugins] = useState<BundledOfficialPlugin[]>([]);
  const [installingBundledId, setInstallingBundledId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const refresh = useCallback(async () => {
    const [listed, uploadState, bundled] = await Promise.all([
      pluginApi.list(),
      pluginApi.imageUploadHandlers().catch(() => ({ handlers: [] as PluginImageUploadHandlerOption[], active: null })),
      pluginApi.bundled ? pluginApi.bundled().catch(() => [] as BundledOfficialPlugin[]) : Promise.resolve([] as BundledOfficialPlugin[]),
    ]);
    setPlugins(listed);
    setImageHandlers(uploadState.handlers);
    setActiveImageHandler(uploadState.active);
    setBundledPlugins(bundled);
    setLoading(false);
  }, []);
  useEffect(() => { void refresh().catch(() => setLoading(false)); if (isAdmin) void pluginApi.getDeveloperMode().then((value) => { setDeveloperMode(value.enabled); setDeveloperModeAvailable(value.available); }).catch(() => {}); }, [isAdmin, refresh]);
  // Browsing and installing from sources happens in the Extension Center's "Discover"; this page keeps the administrator tooling.
  useEffect(() => {
    if (tab !== "developer") return;
    void pluginApi.registrySources().then(setSources).catch(() => setSources([]));
  }, [tab]);
  useEffect(() => { void pluginApi.features().then((features) => setOpenMode(features.openMode === true)).catch(() => {}); }, []);
  const pendingRuntimePresentation = pending ? getPluginRuntimePresentation(pending.manifest) : null;
  const pendingRuntimeCopy = pending && pendingRuntimePresentation ? localizedRuntimeCopy(t, pending.manifest, pendingRuntimePresentation) : null;
  const choosePackage = async (file?: File) => {
    if (!file) return;
    try {
      const zip = await JSZip.loadAsync(file);
      const manifestFile = zip.file("manifest.json");
      if (!manifestFile) throw new Error(t("extensionSettings.missingManifest"));
      setPending({ file, manifest: JSON.parse(await manifestFile.async("string")) as PendingManifest, nodeRuntimeConfirmationRequired: false });
    } catch (error) { window.alert(error instanceof Error ? error.message : String(error)); }
  };
  const install = async () => {
    if (!pending) return;
    setInstalling(true);
    try {
      await pluginApi.install(pending.file, pending.nodeRuntimeConfirmationRequired);
      setPending(null);
      if (inputRef.current) inputRef.current.value = "";
      await refresh();
    } catch (error) {
      const coded = error as Error & { code?: string; confirmNodeRuntimeAllowed?: boolean };
      if (coded.code === "PLUGIN_NODE_RUNTIME_CONFIRMATION_REQUIRED" && coded.confirmNodeRuntimeAllowed) {
        setPending((current) => current ? { ...current, nodeRuntimeConfirmationRequired: true } : current);
      } else {
        window.alert(coded.message || String(error));
      }
    } finally {
      setInstalling(false);
    }
  };
  const loadDevelopment = async () => {
    try {
      await pluginApi.loadDevelopment(devDirectory);
    } catch (error) {
      const coded = error as Error & { code?: string; confirmNodeRuntimeAllowed?: boolean };
      if (coded.code !== "PLUGIN_NODE_RUNTIME_CONFIRMATION_REQUIRED" || !coded.confirmNodeRuntimeAllowed) throw error;
      const confirmed = window.confirm(t("extensionSettings.nodeDevelopmentConfirm"));
      if (!confirmed) return;
      await pluginApi.loadDevelopment(devDirectory, true);
    }
    await refresh();
    setTab("installed");
  };
  return (
    <div className="space-y-5">
      <div className="relative overflow-hidden rounded-2xl border border-app-border/80 bg-gradient-to-br from-purple-500/[0.08] via-app-elevated/85 to-pink-500/[0.07] p-5 shadow-xs backdrop-blur-sm">
        <div className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-pink-400/15 blur-2xl" />
        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3.5">
            <motion.span
              whileHover={{ rotate: [0, -10, 10, 0], scale: 1.08 }}
              transition={{ duration: 0.45 }}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-purple-500/20 via-pink-400/18 to-violet-500/20 text-purple-600 shadow-xs ring-1 ring-purple-500/25 dark:text-purple-300"
            >
              <Puzzle size={20} />
            </motion.span>
            <div>
              <h2 className="text-base font-bold tracking-tight text-tx-primary">{t("extensionCenter.advanced.title")}</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-tx-secondary">{t("extensionCenter.advanced.description")}</p>
            </div>
          </div>
          {isAdmin && tab === "installed" && (
            <>
              <input ref={inputRef} type="file" accept=".nowen-plugin" className="hidden" onChange={(event) => void choosePackage(event.target.files?.[0])} />
              <button
                onClick={() => inputRef.current?.click()}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-xl bg-gradient-to-r from-purple-500 via-fuchsia-500 to-pink-500 px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-purple-500/20 transition-all hover:-translate-y-0.5 hover:shadow-md"
              >
                <PackagePlus size={14} />{t("pluginApps.install")}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex gap-1 rounded-2xl border border-app-border/80 bg-app-surface/80 p-1 shadow-xs">
        {(["installed", "updates", "developer"] as const).map((item) => (
          <button
            key={item}
            onClick={() => setTab(item)}
            className={`flex-1 rounded-xl px-3 py-2 text-xs font-semibold transition-all ${tab === item ? "bg-app-elevated text-purple-600 shadow-xs dark:text-purple-300" : "text-tx-secondary hover:text-tx-primary"}`}
          >
            {item === "installed" ? t("extensionSettings.debug") : item === "updates" ? t("extensionSettings.updates") : t("extensionSettings.sources")}
          </button>
        ))}
      </div>

      {isAdmin && tab === "installed" && bundledPlugins.some((item) => !item.installed) && (
        <div className="space-y-3 rounded-2xl border border-app-border/80 bg-app-elevated/80 p-5 shadow-xs backdrop-blur-sm">
          <div>
            <h3 className="text-sm font-bold text-tx-primary">{t("extensionSettings.bundledTitle")}</h3>
            <p className="mt-0.5 text-xs text-tx-secondary">{t("extensionSettings.bundledDescription")}</p>
          </div>
          <div className="grid gap-2.5">
            {bundledPlugins.filter((item) => !item.installed).map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-app-border/75 bg-app-surface/75 p-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-tx-primary">{item.id === NOVEL_STUDIO_PLUGIN_ID ? t("novelStudio.title") : item.name}</span>
                    <span className="rounded-full bg-purple-500/12 px-2 py-0.5 font-mono text-[10px] font-semibold text-purple-700 dark:text-purple-300">v{item.version}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-tx-secondary">{item.id === NOVEL_STUDIO_PLUGIN_ID ? t("extensionSettings.novelDescription") : item.description}</p>
                </div>
                <button
                  disabled={installingBundledId !== null}
                  onClick={async () => {
                    setInstallingBundledId(item.id);
                    try {
                      await pluginApi.installBundled(item.id);
                      await refresh();
                    } catch (error) {
                      window.alert(error instanceof Error ? error.message : String(error));
                    } finally {
                      setInstallingBundledId(null);
                    }
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-gradient-to-r from-purple-500 via-fuchsia-500 to-pink-500 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:-translate-y-0.5 disabled:opacity-50"
                >
                  {installingBundledId === item.id ? <Loader2 size={13} className="animate-spin" /> : <PackagePlus size={13} />}
                  {installingBundledId === item.id ? t("extensionSettings.installing") : t("extensionSettings.installEnable")}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {isAdmin && tab === "installed" && <PluginRuntimePolicySettings />}

      {tab === "installed" && (
        <div className="space-y-3 rounded-2xl border border-app-border/80 bg-app-elevated/80 p-5 shadow-xs backdrop-blur-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-300">
                <ImageUp size={16} />
              </span>
              <div>
                <h3 className="text-sm font-bold text-tx-primary">{t("extensionSettings.imageHandlerTitle")}</h3>
                <p className="mt-0.5 text-xs leading-relaxed text-tx-secondary">
                  {t("extensionSettings.imageHandlerDescription")}
                </p>
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <select
              aria-label={t("extensionSettings.imageHandlerSelect")}
              disabled={savingImageHandler}
              value={activeImageHandler ? `${activeImageHandler.pluginId}::${activeImageHandler.handlerId}` : ""}
              onChange={async (event) => {
                const value = event.target.value;
                const next: ActiveImageUploadHandler | null = value
                  ? { pluginId: value.split("::")[0], handlerId: value.split("::")[1] }
                  : null;
                setSavingImageHandler(true);
                try {
                  const updated = await pluginApi.setActiveImageUploadHandler(next);
                  setImageHandlers(updated.handlers);
                  setActiveImageHandler(updated.active);
                } catch (error) {
                  window.alert(error instanceof Error ? error.message : String(error));
                } finally {
                  setSavingImageHandler(false);
                }
              }}
              className="min-w-0 flex-1 rounded-xl border border-app-border/80 bg-app-surface px-3.5 py-2 text-xs font-medium text-tx-primary outline-none focus:border-purple-400"
            >
              <option value="">{t("extensionSettings.imageHandlerDefault")}</option>
              {imageHandlers.map((item) => (
                <option key={`${item.pluginId}::${item.handlerId}`} value={`${item.pluginId}::${item.handlerId}`}>
                  {item.pluginName} · {item.label}
                </option>
              ))}
            </select>
            {savingImageHandler && <Loader2 size={14} className="shrink-0 animate-spin text-purple-500" />}
          </div>
          {!imageHandlers.length && (
            <p className="text-[11px] text-tx-tertiary">
              {t("extensionSettings.imageHandlerEmpty", { handler: "contributes.imageUploadHandlers" })}
            </p>
          )}
        </div>
      )}

      {tab === "installed" && (
        loading ? (
          <div className="flex items-center justify-center gap-2 rounded-2xl border border-app-border/70 bg-app-elevated/60 py-12 text-sm text-tx-tertiary">
            <Loader2 className="animate-spin text-purple-500" size={16} />{t("extensionSettings.loading")}
          </div>
        ) : plugins.length ? (
          <div className="grid gap-3.5">{plugins.map((plugin) => <PluginCard key={plugin.id} plugin={plugin} isAdmin={isAdmin} refresh={refresh} />)}</div>
        ) : (
          <div className="flex flex-col items-center rounded-2xl border border-dashed border-app-border/80 bg-app-elevated/55 py-12 text-center">
            <span className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-2xl bg-purple-500/10 text-purple-500">
              <Puzzle size={22} />
            </span>
            <p className="text-sm font-medium text-tx-secondary">{t("extensionSettings.empty")}</p>
          </div>
        )
      )}

      {tab === "updates" && (
        <div className="space-y-3.5 rounded-2xl border border-app-border/80 bg-app-elevated/80 p-5 shadow-xs backdrop-blur-sm">
          <div>
            <h3 className="text-sm font-bold text-tx-primary">{t("extensionSettings.updates")}</h3>
            <p className="mt-1 text-xs text-tx-secondary">{t("extensionSettings.updatesDescription")}</p>
          </div>
          <div className="flex gap-2">
            <input
              value={updateSource}
              onChange={(event) => setUpdateSource(event.target.value)}
              placeholder="V2 Registry Source ID"
              className="min-w-0 flex-1 rounded-xl border border-app-border/80 bg-app-surface px-3.5 py-2 text-xs text-tx-primary outline-none focus:border-purple-400 focus:ring-2 focus:ring-purple-500/15"
            />
            <button
              disabled={!isAdmin}
              onClick={async () => { try { setUpdates(await pluginApi.checkUpdates(updateSource)); } catch (error) { window.alert(error instanceof Error ? error.message : String(error)); } }}
              className="shrink-0 whitespace-nowrap rounded-xl bg-gradient-to-r from-purple-500 via-fuchsia-500 to-pink-500 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-all hover:-translate-y-0.5 disabled:translate-y-0 disabled:opacity-50"
            >
              {t("extensionSettings.checkUpdates")}
            </button>
          </div>
          {updates.length ? (
            <div className="space-y-2">
              {updates.map((update) => (
                <div key={update.pluginId} className="rounded-xl border border-app-border/75 bg-app-surface/75 p-3.5 text-xs">
                  <div className="font-mono font-semibold text-tx-primary">{update.pluginId}</div>
                  <div className="mt-1 text-tx-secondary">{update.currentVersion} → {update.availableVersion}</div>
                  {update.permissionDiff.added.length > 0 && <div className="mt-1 text-amber-600 dark:text-amber-400">{t("extensionSettings.addedPermissions", { permissions: update.permissionDiff.added.map((permission) => permissionLabel(t, permission)).join(", ") })}</div>}
                  <div className="mt-1 text-tx-tertiary">{update.confirmationRequired ? t("extensionSettings.confirmationRequired") : t("extensionSettings.automaticUpdate")}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-tx-tertiary">{t("extensionSettings.noUpdates")}</p>
          )}
        </div>
      )}

      {tab === "developer" && (
        isAdmin && developerModeAvailable ? (
          <div className="space-y-3.5 rounded-2xl border border-app-border/80 bg-app-elevated/80 p-5 shadow-xs backdrop-blur-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-bold text-tx-primary"><Code2 size={15} className="text-purple-500" />{t("extensionSettings.developerMode")}</h3>
                <p className="mt-1 text-xs text-tx-secondary">{t("extensionSettings.developerDescription")}</p>
              </div>
              <input
                type="checkbox"
                checked={developerMode}
                onChange={async (event) => { const enabled = event.target.checked; await pluginApi.setDeveloperMode(enabled); setDeveloperMode(enabled); }}
                className="h-4 w-4 rounded accent-purple-600"
              />
            </div>
            {developerMode && (
              <div className="flex gap-2">
                <input
                  value={devDirectory}
                  onChange={(event) => setDevDirectory(event.target.value)}
                  placeholder="D:\\Projects\\nowen-plugin-test"
                  className="min-w-0 flex-1 rounded-xl border border-app-border/80 bg-app-surface px-3.5 py-2 text-xs text-tx-primary outline-none focus:border-purple-400"
                />
                <button
                  onClick={() => void loadDevelopment().catch((error) => window.alert(error instanceof Error ? error.message : String(error)))}
                  className="shrink-0 whitespace-nowrap rounded-xl border border-purple-500/35 bg-purple-500/10 px-3.5 py-2 text-xs font-semibold text-purple-700 hover:bg-purple-500/15 dark:text-purple-300"
                 >
                  {t("extensionSettings.validateLoad")}
                </button>
                <button
                  onClick={() => void pluginApi.scanDevelopment().then(async (result) => {
                    await refresh();
                    const failed = result.plugins.filter((plugin) => plugin.status === "error");
                    window.alert([t("extensionSettings.scanResult", { root: result.root, loaded: result.plugins.length - failed.length, failed: failed.length }), ...failed.map((plugin) => `${plugin.directory}: ${plugin.error || plugin.code}`)].join("\n"));
                  }).catch((error) => window.alert(error instanceof Error ? error.message : String(error)))}
                  title={t("extensionSettings.scanTitle")}
                  className="shrink-0 whitespace-nowrap rounded-xl border border-app-border/80 bg-app-surface px-3.5 py-2 text-xs font-semibold text-tx-secondary hover:border-purple-400/50 hover:text-purple-600"
                >
                  {t("extensionSettings.scanDev")}
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-app-border/80 bg-app-elevated/55 py-10 text-center text-sm text-tx-tertiary">
            {t("extensionSettings.developerUnavailable")}
          </div>
        )
      )}

      {tab === "developer" && isAdmin && (
        <div className="rounded-2xl border border-app-border/80 bg-app-elevated/80 p-5 shadow-xs backdrop-blur-sm">
          <h3 className="text-sm font-bold text-tx-primary">{t("extensionSettings.registryTitle")}</h3>
          <p className="mt-1 text-xs text-tx-secondary">{t("extensionSettings.registryDescription")}</p>
          <div className="mt-3 space-y-1.5">
            {sources.map((source) => (
              <div key={source.id} className="rounded-xl border border-app-border/70 bg-app-surface/75 px-3 py-2 text-[11px]">
                <div className="truncate font-semibold text-tx-primary">{source.name} · {source.indexUrl}</div>
                <div className="mt-0.5 text-tx-tertiary">{source.official ? t("extensionSettings.trustRoot") : t("extensionSettings.pinnedKey", { key: source.registryKeyId })}</div>
              </div>
            ))}
          </div>
          <div className="mt-3.5 grid gap-2.5 sm:grid-cols-2">
            <input value={newSourceName} onChange={(event) => setNewSourceName(event.target.value)} placeholder={t("extensionSettings.mirrorName")} className="rounded-xl border border-app-border/80 bg-app-surface px-3 py-2 text-xs text-tx-primary outline-none focus:border-purple-400" />
            <input value={newSourceUrl} onChange={(event) => setNewSourceUrl(event.target.value)} placeholder="https://mirror.example/v2/index.json" className="rounded-xl border border-app-border/80 bg-app-surface px-3 py-2 text-xs text-tx-primary outline-none focus:border-purple-400" />
            <input value={newSourceKeyId} onChange={(event) => setNewSourceKeyId(event.target.value)} placeholder="Registry Key ID" className="rounded-xl border border-app-border/80 bg-app-surface px-3 py-2 text-xs text-tx-primary outline-none focus:border-purple-400" />
            <textarea value={newSourcePublicKey} onChange={(event) => setNewSourcePublicKey(event.target.value)} placeholder="-----BEGIN PUBLIC KEY-----" className="min-h-20 rounded-xl border border-app-border/80 bg-app-surface px-3 py-2 font-mono text-xs text-tx-primary outline-none focus:border-purple-400" />
          </div>
          <button
            onClick={async () => {
              const id = `mirror-${Date.now().toString(36)}`;
              const updated = await pluginApi.setRegistrySource({ id, name: newSourceName || "Custom Registry", indexUrl: newSourceUrl, registryKeyId: newSourceKeyId, registryPublicKey: newSourcePublicKey });
              setSources(updated); setNewSourceName(""); setNewSourceUrl(""); setNewSourceKeyId(""); setNewSourcePublicKey("");
            }}
            className="mt-3 rounded-xl border border-purple-500/35 bg-purple-500/10 px-4 py-2 text-xs font-semibold text-purple-700 transition-colors hover:bg-purple-500/15 dark:text-purple-300"
          >
            {t("extensionSettings.addSource")}
          </button>
        </div>
      )}

      {pending && pendingRuntimePresentation && (
        <div className="fixed inset-0 z-[10001] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <MobileBackClose onBack={() => { if (!installing) { setPending(null); if (inputRef.current) inputRef.current.value = ""; } }} />
          <div className="w-full max-w-lg space-y-4 rounded-2xl border border-app-border/80 bg-app-elevated p-5 shadow-2xl">
            <div>
              <h3 className="text-base font-bold text-tx-primary">{t("extensionSettings.installTitle", { name: pending.manifest.name || t("extensionSettings.communityPlugin") })}</h3>
              <p className="mt-1 font-mono text-xs text-tx-tertiary">{pending.manifest.id} · v{pending.manifest.version}</p>
            </div>
            {pendingRuntimePresentation.declarative ? (
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-xs leading-relaxed text-emerald-800 dark:text-emerald-200">
                <div className="flex gap-2"><ShieldCheck className="mt-0.5 shrink-0 text-emerald-500" size={16} /><span>{t("extensionSettings.zeroCodeWarning")}</span></div>
              </div>
            ) : (
              <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-800 dark:text-amber-200">
                <div className="flex gap-2"><AlertTriangle className="mt-0.5 shrink-0 text-amber-500" size={16} /><span>{pending.nodeRuntimeConfirmationRequired ? t("extensionCenter.confirm.nodeWarning") : pending.manifest.apiVersion === 4 ? t("extensionCenter.confirm.unrestrictedWarning") : t("extensionSettings.thirdPartyWarning")}</span></div>
              </div>
            )}
            <div>
              <h4 className="mb-2 text-xs font-bold text-tx-primary">{t("extensionSettings.permissionsBoundary")}</h4>
              <ul className="space-y-1 text-xs text-tx-secondary">{pending.manifest.apiVersion === 4 ? <li>{pendingRuntimeCopy?.permissionLabel}</li> : pending.manifest.permissions?.length ? pending.manifest.permissions.map((permission: string) => <li key={permission}>✓ {permissionLabel(t, permission)}</li>) : <li className="text-tx-tertiary">{pendingRuntimePresentation.declarative ? t("extensionSettings.zeroPermissions") : t("extensionCenter.detail.noPermissions")}</li>}</ul>
              {(pending.manifest.permissionConfig?.externalFetchHosts?.length ?? 0) > 0 && <p className="mt-2 text-xs text-tx-tertiary">{t("extensionSettings.hosts", { hosts: pending.manifest.permissionConfig?.externalFetchHosts?.join(", ") })}</p>}
              {pending.manifest.permissionConfig?.allowAnyHost && <p className="mt-1 text-xs font-medium text-amber-600 dark:text-amber-300">{t("extensionSettings.anyHostWarning")}</p>}
              {pending.manifest.permissionConfig?.allowLocalHttp && <p className="mt-1 text-xs font-medium text-amber-600 dark:text-amber-300">{t("extensionSettings.localHttpWarning")}</p>}
            </div>
            <p className="text-xs text-tx-secondary">{openMode ? t("extensionCenter.confirm.installBodyOpen") : pendingRuntimePresentation.declarative ? t("extensionSettings.zeroCodeInstallBody") : pending.nodeRuntimeConfirmationRequired ? t("extensionSettings.nodeInstallBody") : t("extensionCenter.confirm.installBody")}</p>
            <div className="flex justify-end gap-2">
              <button onClick={() => { setPending(null); if (inputRef.current) inputRef.current.value = ""; }} className="rounded-xl border border-app-border/80 bg-app-surface px-4 py-2 text-xs font-semibold text-tx-secondary hover:bg-app-hover">{t("common.cancel")}</button>
              <button disabled={installing} onClick={install} className="rounded-xl bg-gradient-to-r from-purple-500 via-fuchsia-500 to-pink-500 px-4 py-2 text-xs font-semibold text-white shadow-sm disabled:opacity-50">{installing ? t("extensionSettings.validating") : pendingRuntimePresentation.declarative ? t("extensionSettings.installDeclarative") : pending.nodeRuntimeConfirmationRequired ? t("extensionCenter.confirm.nodeConfirm") : t("extensionCenter.confirm.installConfirm")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
