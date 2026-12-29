import { useEffect, useState } from "react";
import { ExternalLink, FileText, FolderOpen, History, Loader2, ShieldCheck, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  getDesktopDocumentViewerBridge,
  type DesktopDocumentViewerPreferences,
  type DesktopDocumentViewerSettingsResponse,
} from "@/lib/desktopBridge";
import { toast } from "@/lib/toast";

const ZOOM_PRESETS = [75, 90, 100, 115, 125, 150] as const;

export default function DocumentViewerSettingsSection() {
  const { t } = useTranslation();
  const bridge = getDesktopDocumentViewerBridge();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [data, setData] = useState<DesktopDocumentViewerSettingsResponse | null>(null);

  useEffect(() => {
    if (!bridge) {
      setLoading(false);
      return;
    }
    let active = true;
    void bridge.getSettings().then(res => {
      if (!active) return;
      if (res.ok) setData(res);
      setLoading(false);
    }).catch(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [bridge]);

  if (!bridge) return null;

  const prefs = data?.preferences;
  const assoc = data?.associations;

  const savePatch = async (patch: Partial<DesktopDocumentViewerPreferences>) => {
    if (!data) return;
    setSaving(true);
    try {
      const res = await bridge.updateSettings(patch);
      if (res.ok) {
        setData({
          ...data,
          preferences: res.preferences,
          recoveryCount: res.recoveryCount,
          readingPositionCount: res.readingPositionCount,
          ...(Array.isArray(res.recentFiles) ? { recentFiles: res.recentFiles } : {}),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleOpenRecent = async (documentKey: string) => {
    if (!bridge.openRecent) return;
    const res = await bridge.openRecent(documentKey);
    if (!res.ok) {
      toast.error(t("localDocument.recentFileMissing"));
      const refreshed = await bridge.getSettings().catch(() => null);
      if (refreshed?.ok) setData(refreshed);
    }
  };

  const handleRemoveRecent = async (documentKey: string) => {
    if (!bridge.removeRecent || !data) return;
    const res = await bridge.removeRecent(documentKey);
    if (res.ok) {
      setData({
        ...data,
        recentFiles: res.recentFiles ?? data.recentFiles.filter(f => f.documentKey !== documentKey),
      });
    }
  };

  const handleClearHistory = async () => {
    setSaving(true);
    try {
      const res = await bridge.clearHistory();
      if (res.ok && data) {
        setData({ ...data, readingPositionCount: 0, recentFiles: [] });
        toast.success(t("localDocument.settingsClearHistoryDone"));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleClearRecovery = async () => {
    setSaving(true);
    try {
      const res = await bridge.clearRecovery();
      if (res.ok && data) {
        setData({ ...data, recoveryCount: 0 });
        toast.success(t("localDocument.settingsClearRecoveryDone", { count: res.removedCount ?? 0 }));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-document-viewer-settings="true"
      className="rounded-2xl border border-app-border/80 bg-app-surface/75 p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-primary/12 text-accent-primary">
            <FileText size={18} />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-tx-primary">
              {t("localDocument.settingsTitle")}
            </h3>
            <p className="mt-0.5 text-xs leading-relaxed text-tx-tertiary">
              {t("localDocument.settingsDesc")}
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={loading || saving}
          onClick={() => void bridge.openLocalFileDialog()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-bg px-3 py-1.5 text-xs font-medium text-tx-primary transition hover:bg-app-hover disabled:opacity-50"
        >
          <FolderOpen size={13} />
          {t("localDocument.settingsOpenLocal")}
        </button>
      </div>

      {loading || !prefs || !assoc ? (
        <div className="mt-4 flex items-center gap-2 text-xs text-tx-tertiary">
          <Loader2 size={14} className="animate-spin" />
          {t("common.loading")}
        </div>
      ) : (
        <div className="mt-4 space-y-4 border-t border-app-border/60 pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="doc-viewer-md-mode" className="text-xs font-medium text-tx-primary">
                {t("localDocument.settingsDefaultMode")}
              </label>
              <select
                id="doc-viewer-md-mode"
                value={prefs.defaultMarkdownMode}
                disabled={saving}
                onChange={e => void savePatch({ defaultMarkdownMode: e.target.value as DesktopDocumentViewerPreferences["defaultMarkdownMode"] })}
                className="h-9 w-full rounded-xl border border-app-border bg-app-bg px-3 text-xs text-tx-primary outline-none focus:border-accent-primary"
              >
                <option value="live">{t("editorExtra.livePreview")}</option>
                <option value="source">{t("localDocument.source")}</option>
                <option value="split">{t("localDocument.splitView")}</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="doc-viewer-zoom" className="text-xs font-medium text-tx-primary">
                {t("localDocument.settingsDefaultZoom")}
              </label>
              <select
                id="doc-viewer-zoom"
                value={String(prefs.defaultZoom)}
                disabled={saving}
                onChange={e => void savePatch({ defaultZoom: Number(e.target.value) })}
                className="h-9 w-full rounded-xl border border-app-border bg-app-bg px-3 text-xs text-tx-primary outline-none focus:border-accent-primary"
              >
                {ZOOM_PRESETS.map(z => (
                  <option key={z} value={z}>{z}%</option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="text-xs font-medium text-tx-primary">
                {t("localDocument.settingsRememberPos")}
              </div>
              <div className="mt-0.5 text-[11px] text-tx-tertiary">
                {t("localDocument.settingsRememberPosHint")}
              </div>
            </div>
            <input
              type="checkbox"
              checked={prefs.rememberReadingPosition}
              disabled={saving}
              onChange={e => void savePatch({ rememberReadingPosition: e.target.checked })}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="text-xs font-medium text-tx-primary">
                {t("localDocument.settingsCrashRecovery")}
              </div>
              <div className="mt-0.5 text-[11px] text-tx-tertiary">
                {t("localDocument.settingsCrashRecoveryHint")}
              </div>
            </div>
            <input
              type="checkbox"
              checked={prefs.crashRecoveryEnabled}
              disabled={saving}
              onChange={e => void savePatch({ crashRecoveryEnabled: e.target.checked })}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="text-xs font-medium text-tx-primary">
                {t("localDocument.settingsRecentFiles")}
              </div>
              <div className="mt-0.5 text-[11px] text-tx-tertiary">
                {t("localDocument.settingsRecentFilesHint")}
              </div>
            </div>
            <input
              type="checkbox"
              checked={prefs.recentFilesEnabled}
              disabled={saving}
              onChange={e => void savePatch({ recentFilesEnabled: e.target.checked })}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>

          {prefs.recentFilesEnabled && data.recentFiles.length > 0 && (
            <div className="rounded-xl border border-app-border/70 bg-app-bg/60 p-3 space-y-2">
              <div className="text-xs font-medium text-tx-primary">
                {t("localDocument.recentFilesTitle")}
              </div>
              <ul className="space-y-1.5">
                {data.recentFiles.map(item => (
                  <li
                    key={item.documentKey}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                      item.available === false
                        ? "border-dashed border-amber-500/50 bg-amber-500/5 text-tx-tertiary"
                        : "border-app-border/50 bg-app-surface/70 text-tx-primary"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{item.fileName}</div>
                      <div className="text-[10px] text-tx-tertiary">
                        {item.kind.toUpperCase()}
                        {item.available === false ? ` · ${t("localDocument.recentFileMissing")}` : ""}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.available !== false && bridge.openRecent && (
                        <button
                          type="button"
                          onClick={() => void handleOpenRecent(item.documentKey)}
                          className="rounded-md border border-app-border bg-app-bg px-2 py-0.5 text-[11px] hover:bg-app-hover"
                        >
                          {t("localDocument.openFile")}
                        </button>
                      )}
                      {bridge.removeRecent && (
                        <button
                          type="button"
                          onClick={() => void handleRemoveRecent(item.documentKey)}
                          className="rounded-md border border-app-border bg-app-bg px-2 py-0.5 text-[11px] text-tx-tertiary hover:bg-app-hover"
                        >
                          {t("localDocument.recentFileRemove")}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <label className="flex cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-tx-primary">
                <span>{t("localDocument.settingsLegacyConvert")}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    assoc.libreOfficeAvailable
                      ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                      : "bg-app-hover text-tx-tertiary"
                  }`}
                >
                  {assoc.libreOfficeAvailable
                    ? t("localDocument.settingsLegacyDetected")
                    : t("localDocument.settingsLegacyNotDetected")}
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-tx-tertiary">
                {t("localDocument.settingsLegacyConvertHint")}
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(prefs.legacyLibreOfficeConvertEnabled)}
              disabled={saving}
              onChange={e => void savePatch({ legacyLibreOfficeConvertEnabled: e.target.checked })}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleClearHistory()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-bg px-3 py-1.5 text-xs text-tx-secondary hover:bg-app-hover disabled:opacity-50"
            >
              <History size={13} />
              {t("localDocument.settingsClearHistory")} ({data.readingPositionCount})
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleClearRecovery()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-bg px-3 py-1.5 text-xs text-tx-secondary hover:bg-app-hover disabled:opacity-50"
            >
              <Trash2 size={13} />
              {t("localDocument.settingsClearRecovery")} ({data.recoveryCount})
            </button>
          </div>

          <div className="rounded-xl border border-app-border/70 bg-app-bg/70 p-3.5 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-tx-primary">
              <ShieldCheck size={14} className="text-emerald-500" />
              {t("localDocument.settingsAssocTitle")}
            </div>
            <p className="text-[11px] leading-relaxed text-tx-tertiary">
              {assoc.isPortable ? t("localDocument.settingsAssocPortable") : t("localDocument.settingsAssocStatus")}
            </p>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {assoc.formats.map(item => (
                <div
                  key={item.ext}
                  className="flex items-center justify-between rounded-lg border border-app-border/50 bg-app-surface/70 px-2.5 py-1.5 text-[11px]"
                >
                  <span className="font-mono font-semibold text-tx-primary">.{item.ext.toUpperCase()}</span>
                  <span className="text-tx-tertiary">
                    {item.role === "editor"
                      ? t("localDocument.settingsAssocRoleEditor")
                      : t("localDocument.settingsAssocRoleCandidate")} · ≤ {item.maxMb} MB
                  </span>
                </div>
              ))}
            </div>
            {Array.isArray(assoc.extendedFormats) && assoc.extendedFormats.length > 0 && (
              <div className="pt-1.5 border-t border-app-border/50 space-y-1.5">
                <div className="text-[11px] font-medium text-tx-primary">
                  {t("localDocument.settingsExtendedFormatsTitle")}
                </div>
                <p className="text-[11px] text-tx-tertiary">
                  {t("localDocument.settingsExtendedFormatsHint")}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {assoc.extendedFormats.map(item => (
                    <span
                      key={item.ext}
                      className="rounded-md border border-app-border/60 bg-app-surface/70 px-2 py-0.5 font-mono text-[10.5px] text-tx-secondary"
                    >
                      .{item.ext.toUpperCase()}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {assoc.canOpenSystemDefaultApps ? (
              <button
                type="button"
                onClick={() => void bridge.openDefaultApps()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-app-border bg-app-surface px-2.5 py-1 text-[11px] font-medium text-tx-primary hover:bg-app-hover"
              >
                <ExternalLink size={12} />
                {t("localDocument.settingsOpenSystemDefaultApps")}
              </button>
            ) : (
              <p className="text-[11px] text-tx-tertiary">
                {assoc.platform === "darwin"
                  ? t("localDocument.settingsManualGuideMac")
                  : t("localDocument.settingsManualGuideLinux")}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
