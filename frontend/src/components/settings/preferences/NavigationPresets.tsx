import React from "react";
import { Check, Undo2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useUserPreferences } from "@/hooks/useUserPreferences";
import {
  hiddenModulesForNavigationPreset,
  matchNavigationPreset,
  NAVIGATION_PRESET_IDS,
  type NavigationModuleId,
  type NavigationPresetId,
} from "@/lib/navigationVisibility";
import { cn } from "@/lib/utils";
import { useApp, useAppActions } from "@/store/AppContext";
import { PreferenceGroup, type PreferenceScope } from "./PreferenceControls";

export interface NavigationPresetUndo {
  applied: NavigationPresetId;
  previousHidden: NavigationModuleId[];
}

/** One-tap sidebar presets. They only change which entries are shown, never their order or data. */
export function NavigationPresets({
  scope,
  undo,
  onUndoChange,
}: {
  scope: PreferenceScope;
  undo: NavigationPresetUndo | null;
  onUndoChange: (undo: NavigationPresetUndo | null) => void;
}) {
  const { t } = useTranslation();
  const { state } = useApp();
  const actions = useAppActions();
  const { prefs, setPref } = useUserPreferences();
  const hidden = prefs.hiddenNavigationModules;
  const current = matchNavigationPreset(hidden);
  // A manual change after switching makes the old snapshot stale: undoing would discard that change.
  const canUndo = undo !== null && undo.applied === current;

  const apply = (id: NavigationPresetId) => {
    if (id === current) return;
    const nextHidden = hiddenModulesForNavigationPreset(id);
    onUndoChange({ applied: id, previousHidden: hidden });
    setPref("hiddenNavigationModules", nextHidden);
    if ((nextHidden as string[]).includes(state.viewMode)) actions.setViewMode("all");
  };

  return (
    <PreferenceGroup title={t("preferences.presets.title")} scope={scope} footer={t("preferences.presets.hint")}>
      <div data-preference-id="navigation-presets" className="space-y-2.5 px-3.5 py-3">
        <div className="flex min-h-7 items-center justify-between gap-2">
          <span className="text-xs text-tx-secondary" aria-live="polite" data-navigation-preset-current={current ?? "custom"}>
            {t("preferences.presets.current", { name: t(`preferences.presets.${current ?? "custom"}.name`) })}
          </span>
          {canUndo && (
            <button
              type="button"
              data-navigation-preset-undo=""
              onClick={() => {
                setPref("hiddenNavigationModules", undo.previousHidden);
                onUndoChange(null);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs font-medium text-tx-primary transition-colors hover:bg-app-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50"
            >
              <Undo2 size={13} aria-hidden="true" />
              {t("preferences.presets.undo")}
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {NAVIGATION_PRESET_IDS.map((id) => (
            <button
              key={id}
              type="button"
              data-navigation-preset={id}
              aria-pressed={id === current}
              onClick={() => apply(id)}
              className={cn(
                "flex items-start gap-2 rounded-xl border px-3 py-2 text-left transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/50",
                id === current ? "border-accent-primary bg-app-active" : "border-app-border hover:bg-app-hover",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold text-tx-primary">{t(`preferences.presets.${id}.name`)}</span>
                <span className="mt-0.5 block text-[11px] leading-4 text-tx-secondary">{t(`preferences.presets.${id}.description`)}</span>
              </span>
              {id === current && <Check size={14} className="mt-0.5 shrink-0 text-tx-primary" aria-hidden="true" />}
            </button>
          ))}
        </div>
      </div>
    </PreferenceGroup>
  );
}
