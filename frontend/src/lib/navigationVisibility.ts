export const NAVIGATION_MODULE_IDS = [
  "issues",
  "ai-collaboration",
  "ai-memory",
  "all",
  "notifications",
  "favorites",
  "files",
  "diary",
  "tasks",
  "mindmaps",
  "ai-chat",
  "shares",
  "finance",
  "apps",
  "trash",
] as const;

export type NavigationModuleId = typeof NAVIGATION_MODULE_IDS[number];

export const TASK_CENTER_OPTIONAL_MODULE_IDS = [
  "inbox",
  "my-day",
  "planner",
  "habits",
  "stats",
] as const;

export type TaskCenterOptionalModuleId = typeof TASK_CENTER_OPTIONAL_MODULE_IDS[number];

const NAVIGATION_MODULE_SET = new Set<string>(NAVIGATION_MODULE_IDS);
const TASK_CENTER_OPTIONAL_MODULE_SET = new Set<string>(TASK_CENTER_OPTIONAL_MODULE_IDS);

function normalizeStringIds<T extends string>(value: unknown, allowed: Set<string>): T[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !allowed.has(item) || seen.has(item)) continue;
    seen.add(item);
    result.push(item as T);
  }
  return result;
}

export function normalizeHiddenNavigationModules(value: unknown): NavigationModuleId[] {
  return normalizeStringIds<NavigationModuleId>(value, NAVIGATION_MODULE_SET);
}

export function normalizeHiddenTaskCenterModules(value: unknown): TaskCenterOptionalModuleId[] {
  return normalizeStringIds<TaskCenterOptionalModuleId>(value, TASK_CENTER_OPTIONAL_MODULE_SET);
}

// Before 1.6.3 these entries were pinned above the customizable modules, so orders saved by
// older clients never contain them. Restore them to the top instead of appending them.
const LEADING_NAVIGATION_MODULE_SET = new Set<string>(["issues", "ai-collaboration", "ai-memory", "all"]);

/**
 * Ordering is intentionally independent from visibility. Saved partial orders from older
 * clients are accepted and any newly introduced module is appended in canonical order,
 * except the formerly pinned leading entries, which go back to the top.
 */
export function normalizeNavigationModuleOrder(value: unknown): NavigationModuleId[] {
  const saved = normalizeStringIds<NavigationModuleId>(value, NAVIGATION_MODULE_SET);
  const seen = new Set(saved);
  const missing = NAVIGATION_MODULE_IDS.filter((id) => !seen.has(id));
  return [
    ...missing.filter((id) => LEADING_NAVIGATION_MODULE_SET.has(id)),
    ...saved,
    ...missing.filter((id) => !LEADING_NAVIGATION_MODULE_SET.has(id)),
  ];
}

export function moveNavigationModule(
  value: unknown,
  sourceId: NavigationModuleId,
  targetId: NavigationModuleId,
): NavigationModuleId[] {
  const order = normalizeNavigationModuleOrder(value);
  if (sourceId === targetId) return order;
  const from = order.indexOf(sourceId);
  const to = order.indexOf(targetId);
  if (from < 0 || to < 0) return order;
  const next = [...order];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function moveNavigationModuleByOffset(
  value: unknown,
  id: NavigationModuleId,
  offset: -1 | 1,
): NavigationModuleId[] {
  const order = normalizeNavigationModuleOrder(value);
  const from = order.indexOf(id);
  if (from < 0) return order;
  const to = Math.max(0, Math.min(order.length - 1, from + offset));
  if (to === from) return order;
  const next = [...order];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function isNavigationModuleVisible(moduleId: string, hidden: readonly NavigationModuleId[]): boolean {
  return !NAVIGATION_MODULE_SET.has(moduleId) || !hidden.includes(moduleId as NavigationModuleId);
}

export function isTaskCenterModuleVisible(moduleId: string, hidden: readonly TaskCenterOptionalModuleId[]): boolean {
  return !TASK_CENTER_OPTIONAL_MODULE_SET.has(moduleId) || !hidden.includes(moduleId as TaskCenterOptionalModuleId);
}

export const NAVIGATION_PRESET_IDS = ["minimal", "knowledge", "office", "personal", "full"] as const;

export type NavigationPresetId = typeof NAVIGATION_PRESET_IDS[number];

const NAVIGATION_PRESET_VISIBLE_MODULES: Record<NavigationPresetId, readonly NavigationModuleId[]> = {
  minimal: ["all", "favorites", "trash"],
  knowledge: ["all", "favorites", "files", "mindmaps", "ai-chat", "trash"],
  office: ["all", "favorites", "tasks", "issues", "files", "shares", "notifications", "trash"],
  personal: ["all", "favorites", "diary", "tasks", "finance", "trash"],
  full: NAVIGATION_MODULE_IDS,
};

export function hiddenModulesForNavigationPreset(id: NavigationPresetId): NavigationModuleId[] {
  return NAVIGATION_MODULE_IDS.filter((moduleId) => !NAVIGATION_PRESET_VISIBLE_MODULES[id].includes(moduleId));
}

/** The preset whose visible modules match exactly, or null when the user customized them. */
export function matchNavigationPreset(hidden: readonly NavigationModuleId[]): NavigationPresetId | null {
  return NAVIGATION_PRESET_IDS.find((id) => {
    const presetHidden = hiddenModulesForNavigationPreset(id);
    return presetHidden.length === hidden.length && presetHidden.every((moduleId) => hidden.includes(moduleId));
  }) ?? null;
}
