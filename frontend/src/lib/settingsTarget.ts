const OPENABLE_TABS = ["extensions", "sync", "preferences", "ai", "shortcuts", "diagnostics"] as const;
export type OpenableSettingsTab = typeof OPENABLE_TABS[number];

/** `nowen:open-settings` 事件要打开设置里的哪一页；没有指定时为空。 */
export function requestedSettingsTab(event: Event): OpenableSettingsTab | undefined {
  const tab = (event as CustomEvent<{ tab?: string } | null>).detail?.tab;
  return OPENABLE_TABS.find((id) => id === tab);
}
