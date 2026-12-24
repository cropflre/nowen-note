import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RotateCcw, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  ALL_SELECTION_MENU_GROUPS,
  ALL_TOOLBAR_GROUPS,
  useEditorExperiencePrefs,
  type SelectionMenuGroupId,
  type ToolbarGroupId,
} from "@/lib/editorExperiencePreferences";
import { cn } from "@/lib/utils";
import { MobileBackClose } from "@/hooks/useMobileBackClose";

interface RichTextToolbarCustomizerProps {
  iconSize?: number;
  aiAvailable: boolean;
}

/**
 * 编辑器顶部工具栏右侧的自定义浮层（Issue #953）：
 * - 一键切换完整/精简工具栏，或逐组勾选开启/关闭常用功能；
 * - 切换选区菜单风格（横向精简条 / Windows 10 风格竖向菜单）与可见项；
 * - 一键开关行首 6 个点块手柄与增强右键菜单。
 */
export default function RichTextToolbarCustomizer({
  iconSize = 15,
  aiAvailable,
}: RichTextToolbarCustomizerProps) {
  const { t } = useTranslation();
  const {
    prefs,
    updatePrefs,
    toggleToolbarGroup,
    toggleSelectionMenuGroup,
    applyToolbarPreset,
    resetPrefs,
  } = useEditorExperiencePrefs();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const rect = btnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = 304;
      setPos({
        top: Math.min(rect.bottom + 6, window.innerHeight - 420),
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      });
    };
    updatePosition();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || btnRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", updatePosition);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", updatePosition);
    };
  }, [open]);

  const menuGroups: SelectionMenuGroupId[] = aiAvailable
    ? [...ALL_SELECTION_MENU_GROUPS]
    : ALL_SELECTION_MENU_GROUPS.filter((g) => g !== "ai");

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((v) => !v)}
        title={t("editorExperience.customizeToolbar")}
        aria-label={t("editorExperience.customizeToolbar")}
        aria-expanded={open}
        className={cn(
          "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-tx-secondary transition-colors hover:bg-app-hover hover:text-tx-primary",
          open && "bg-accent-primary/12 text-accent-primary",
        )}
      >
        <SlidersHorizontal size={iconSize} />
      </button>

      {open && pos && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label={t("editorExperience.customizeToolbar")}
          className="fixed z-[95] w-[304px] max-h-[min(520px,calc(100dvh-24px))] overflow-y-auto rounded-2xl border border-app-border bg-app-elevated p-3.5 shadow-2xl space-y-3.5"
          style={{ top: pos.top, left: pos.left }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <MobileBackClose onBack={() => setOpen(false)} />
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-tx-primary">{t("editorExperience.customizeToolbar")}</h3>
            <button
              type="button"
              onClick={resetPrefs}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-tx-tertiary hover:bg-app-hover hover:text-tx-primary"
            >
              <RotateCcw size={11} />
              {t("editorExperience.resetDefaults")}
            </button>
          </div>

          {/* 顶部工具栏预设与分组开关 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-tx-secondary">{t("editorExperience.toolbarGroupsTitle")}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => applyToolbarPreset("compact")}
                  className={cn(
                    "rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors",
                    prefs.hiddenToolbarGroups.length > 0
                      ? "bg-accent-primary/12 text-accent-primary"
                      : "bg-app-hover text-tx-secondary hover:text-tx-primary",
                  )}
                >
                  {t("editorExperience.presetCompact")}
                </button>
                <button
                  type="button"
                  onClick={() => applyToolbarPreset("full")}
                  className={cn(
                    "rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors",
                    prefs.hiddenToolbarGroups.length === 0
                      ? "bg-accent-primary/12 text-accent-primary"
                      : "bg-app-hover text-tx-secondary hover:text-tx-primary",
                  )}
                >
                  {t("editorExperience.presetFull")}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {ALL_TOOLBAR_GROUPS.map((group: ToolbarGroupId) => {
                const checked = !prefs.hiddenToolbarGroups.includes(group);
                return (
                  <label
                    key={group}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-app-border/70 bg-app-surface/70 px-2 py-1.5 text-[11px] text-tx-primary hover:bg-app-hover/60"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleToolbarGroup(group)}
                      className="h-3.5 w-3.5 rounded border-app-border accent-accent-primary"
                    />
                    <span className="truncate">{t(`editorExperience.toolbarGroups.${group}`)}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="h-px bg-app-border/70" />

          {/* 选区与右键菜单风格 */}
          <div className="space-y-2">
            <span className="block text-[11px] font-medium text-tx-secondary">{t("editorExperience.selectionMenuStyleTitle")}</span>
            <div className="grid grid-cols-2 gap-1.5">
              {(["horizontal", "vertical"] as const).map((style) => (
                <button
                  key={style}
                  type="button"
                  onClick={() => updatePrefs({ selectionMenuStyle: style })}
                  className={cn(
                    "rounded-lg border px-2.5 py-1.5 text-center text-[11px] font-medium transition-colors",
                    prefs.selectionMenuStyle === style
                      ? "border-accent-primary bg-accent-primary/12 text-accent-primary"
                      : "border-app-border/70 bg-app-surface/70 text-tx-secondary hover:bg-app-hover",
                  )}
                >
                  {t(`editorExperience.menuStyle.${style}`)}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              {menuGroups.map((group) => {
                const checked = !prefs.hiddenSelectionMenuGroups.includes(group);
                return (
                  <label
                    key={group}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-app-border/70 bg-app-surface/70 px-2 py-1 text-[11px] text-tx-primary hover:bg-app-hover/60"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSelectionMenuGroup(group)}
                      className="h-3.5 w-3.5 rounded border-app-border accent-accent-primary"
                    />
                    <span className="truncate">{t(`editorExperience.menuGroups.${group}`)}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="h-px bg-app-border/70" />

          {/* 块手柄与右键菜单开关 */}
          <div className="space-y-2">
            <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-tx-primary">
              <span>{t("editorExperience.showBlockHandle")}</span>
              <input
                type="checkbox"
                checked={prefs.showBlockHandle}
                onChange={(event) => updatePrefs({ showBlockHandle: event.target.checked })}
                className="h-4 w-4 rounded border-app-border accent-accent-primary"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-tx-primary">
              <span>{t("editorExperience.enableEditorContextMenu")}</span>
              <input
                type="checkbox"
                checked={prefs.enableEditorContextMenu}
                onChange={(event) => updatePrefs({ enableEditorContextMenu: event.target.checked })}
                className="h-4 w-4 rounded border-app-border accent-accent-primary"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-tx-primary">
              <span>{t("editorExperience.showImageBorder")}</span>
              <input
                type="checkbox"
                checked={prefs.showImageBorder}
                onChange={(event) => updatePrefs({ showImageBorder: event.target.checked })}
                className="h-4 w-4 rounded border-app-border accent-accent-primary"
              />
            </label>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
