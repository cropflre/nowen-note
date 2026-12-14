import { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, Folder, Keyboard, Loader2, StickyNote } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, getBaseUrl } from "@/lib/api";
import { getDesktopQuickNoteBridge, type DesktopQuickNoteMainAPI } from "@/lib/desktopBridge";
import { toast } from "@/lib/toast";
import type { Notebook } from "@/types";

const SHORTCUT_PRESETS = [
  { value: "CommandOrControl+Shift+N", label: "Ctrl / Cmd + Shift + N" },
  { value: "Alt+N", label: "Alt / Option + N" },
  { value: "CommandOrControl+Alt+N", label: "Ctrl / Cmd + Alt + N" },
  { value: "", labelKey: "quickNote.settings.shortcutDisabled" },
] as const;

export default function QuickNoteSettingsSection() {
  const { t } = useTranslation();
  const rawBridge = getDesktopQuickNoteBridge();
  const bridge: DesktopQuickNoteMainAPI | null = rawBridge && "getSettings" in rawBridge ? rawBridge : null;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [shortcut, setShortcut] = useState("CommandOrControl+Shift+N");
  const [defaultNotebookId, setDefaultNotebookId] = useState("");
  const [showModeInTray, setShowModeInTray] = useState(false);
  const [shortcutConflict, setShortcutConflict] = useState(false);
  const [notebooks, setNotebooks] = useState<Notebook[]>([]);

  useEffect(() => {
    if (!bridge) {
      setLoading(false);
      return;
    }
    let active = true;
    void Promise.all([
      bridge.getSettings(),
      api.getNotebooks().catch(() => [] as Notebook[]),
    ]).then(([settingsRes, list]) => {
      if (!active) return;
      if (settingsRes.ok) {
        setEnabled(settingsRes.enabled);
        setShortcut(settingsRes.shortcut);
        setDefaultNotebookId(settingsRes.defaultNotebookId);
        setShowModeInTray(settingsRes.showModeInTray);
        setShortcutConflict(Boolean(settingsRes.enabled && settingsRes.shortcut && !settingsRes.shortcutRegistered));
      }
      const writable = (list || []).filter((nb) => (
        Boolean(nb?.id)
        && !nb.id.startsWith("__nowen_root_documents__")
        && nb.myRole !== "viewer"
        && (!nb.permission || nb.permission === "write" || nb.permission === "manage")
      ));
      setNotebooks(writable);
      setLoading(false);
    });
    return () => { active = false; };
  }, [bridge]);

  if (!bridge) return null;

  const savePatch = async (patch: Parameters<DesktopQuickNoteMainAPI["updateSettings"]>[0], successTip?: string) => {
    setSaving(true);
    try {
      const res = await bridge.updateSettings(patch);
      if (!res.ok) {
        toast.error(t("quickNote.settings.saveFailed", { defaultValue: "保存快速笔记设置失败" }));
        return;
      }
      setEnabled(res.enabled);
      setShortcut(res.shortcut);
      setDefaultNotebookId(res.defaultNotebookId);
      setShowModeInTray(res.showModeInTray);
      setShortcutConflict(Boolean(res.shortcutConflict));
      if (res.shortcutConflict) {
        toast.warning(t("quickNote.settings.shortcutConflictToast", { defaultValue: "全局快捷键可能被其他应用占用，请更换组合键" }));
      } else if (successTip) {
        toast.success(successTip);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleOpenPreview = async () => {
    const apiBaseUrl = new URL(getBaseUrl(), window.location.href).href;
    const res = await bridge.open(apiBaseUrl);
    if (!res.ok) {
      toast.error(t("quickNote.settings.openFailed", { defaultValue: "暂时无法打开快速笔记小窗" }));
    }
  };

  return (
    <section
      data-quick-note-settings="true"
      className="rounded-2xl border border-app-border/80 bg-app-surface/75 p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-primary/12 text-accent-primary">
            <StickyNote size={18} />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-tx-primary">
              {t("quickNote.settings.title", { defaultValue: "桌面快速笔记" })}
            </h3>
            <p className="mt-0.5 text-xs leading-relaxed text-tx-tertiary">
              {t("quickNote.settings.desc", {
                defaultValue: "右键系统托盘图标或按下全局快捷键，呼出独立小窗快速记录，无需切回主窗口。",
              })}
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={loading || saving || !enabled}
          onClick={() => void handleOpenPreview()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-app-border bg-app-bg px-3 py-1.5 text-xs font-medium text-tx-primary transition hover:bg-app-hover disabled:opacity-50"
        >
          <ExternalLink size={13} />
          {t("quickNote.settings.openNow", { defaultValue: "打开快速笔记" })}
        </button>
      </div>

      {loading ? (
        <div className="mt-4 flex items-center gap-2 text-xs text-tx-tertiary">
          <Loader2 size={14} className="animate-spin" />
          {t("common.loading", { defaultValue: "加载中…" })}
        </div>
      ) : (
        <div className="mt-4 space-y-4 border-t border-app-border/60 pt-4">
          {/* 总开关 */}
          <label className="flex cursor-pointer items-center justify-between gap-4">
            <div>
              <div className="text-xs font-medium text-tx-primary">
                {t("quickNote.settings.enableLabel", { defaultValue: "启用快速笔记（替换托盘“新建笔记”）" })}
              </div>
              <div className="mt-0.5 text-[11px] text-tx-tertiary">
                {t("quickNote.settings.enableHint", {
                  defaultValue: "关闭后，托盘右键菜单恢复为打开主窗口新建笔记，同时注销全局快捷键。",
                })}
              </div>
            </div>
            <input
              type="checkbox"
              checked={enabled}
              disabled={saving}
              onChange={(event) => void savePatch({ enabled: event.target.checked })}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>

          {/* 默认保存目录 */}
          <div className="space-y-1.5">
            <label htmlFor="quick-note-default-notebook" className="flex items-center gap-1.5 text-xs font-medium text-tx-primary">
              <Folder size={13} className="text-amber-500" />
              {t("quickNote.settings.defaultNotebook", { defaultValue: "默认保存位置" })}
            </label>
            <select
              id="quick-note-default-notebook"
              value={defaultNotebookId}
              disabled={saving || !enabled}
              onChange={(event) => void savePatch(
                { defaultNotebookId: event.target.value },
                t("quickNote.settings.savedToast", { defaultValue: "快速笔记设置已保存" }),
              )}
              className="h-9 w-full rounded-xl border border-app-border bg-app-bg px-3 text-xs text-tx-primary outline-none focus:border-accent-primary disabled:opacity-50"
            >
              <option value="">
                {t("quickNote.settings.autoFirstNotebook", { defaultValue: "自动选择默认个人笔记本" })}
              </option>
              {notebooks.map((nb) => (
                <option key={nb.id} value={nb.id}>
                  {nb.icon ? `${nb.icon} ` : ""}{nb.name}
                </option>
              ))}
            </select>
          </div>

          {/* 全局呼出快捷键 */}
          <div className="space-y-1.5">
            <label htmlFor="quick-note-shortcut" className="flex items-center gap-1.5 text-xs font-medium text-tx-primary">
              <Keyboard size={13} className="text-indigo-500" />
              {t("quickNote.settings.shortcutLabel", { defaultValue: "全局呼出快捷键" })}
            </label>
            <select
              id="quick-note-shortcut"
              value={SHORTCUT_PRESETS.some((p) => p.value === shortcut) ? shortcut : "CommandOrControl+Shift+N"}
              disabled={saving || !enabled}
              onChange={(event) => void savePatch(
                { shortcut: event.target.value },
                t("quickNote.settings.savedToast", { defaultValue: "快速笔记设置已保存" }),
              )}
              className="h-9 w-full rounded-xl border border-app-border bg-app-bg px-3 text-xs text-tx-primary outline-none focus:border-accent-primary disabled:opacity-50"
            >
              {SHORTCUT_PRESETS.map((preset) => (
                <option key={preset.value || "none"} value={preset.value}>
                  {"labelKey" in preset
                    ? t(preset.labelKey, { defaultValue: "不启用全局快捷键" })
                    : preset.label}
                </option>
              ))}
            </select>
            {shortcutConflict && enabled && shortcut && (
              <p className="flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                <AlertTriangle size={12} />
                {t("quickNote.settings.shortcutConflictHint", {
                  defaultValue: "当前快捷键可能与其他程序冲突，请切换其他组合键。",
                })}
              </p>
            )}
          </div>

          {/* 托盘菜单精简开关 */}
          <label className="flex cursor-pointer items-center justify-between gap-4 border-t border-app-border/50 pt-3">
            <div>
              <div className="text-xs font-medium text-tx-primary">
                {t("quickNote.settings.showModeInTrayLabel", { defaultValue: "在托盘右键菜单显示“切换模式”" })}
              </div>
              <div className="mt-0.5 text-[11px] text-tx-tertiary">
                {t("quickNote.settings.showModeInTrayHint", {
                  defaultValue: "默认隐藏以精简系统托盘菜单，仍可在顶部应用菜单中随时切换本地/轻量模式。",
                })}
              </div>
            </div>
            <input
              type="checkbox"
              checked={showModeInTray}
              disabled={saving}
              onChange={(event) => void savePatch({ showModeInTray: event.target.checked })}
              className="h-4 w-4 accent-indigo-600"
            />
          </label>
        </div>
      )}
    </section>
  );
}
