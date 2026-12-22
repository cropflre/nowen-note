import { useTranslation } from "react-i18next";

import { BUILTIN_MODULES } from "@/lib/builtinModules";
import {
  NAVIGATION_MODULE_IDS,
  TASK_CENTER_OPTIONAL_MODULE_IDS,
  type NavigationModuleId,
  type TaskCenterOptionalModuleId,
} from "@/lib/navigationVisibility";

export function useNavigationModuleLabels(): Record<NavigationModuleId, string> {
  const { t } = useTranslation();
  return Object.fromEntries(
    NAVIGATION_MODULE_IDS.map((id) => [id, t(BUILTIN_MODULES[id].labelKey)]),
  ) as Record<NavigationModuleId, string>;
}

export function useTaskCenterModuleLabels(): Record<TaskCenterOptionalModuleId, string> {
  const { t } = useTranslation();
  return {
    inbox: t("tasks.inbox"),
    "my-day": t("tasks.myDay"),
    planner: t("tasks.timePlanning"),
    habits: t("habits.title"),
    stats: t("stats.title"),
  };
}

export const navigationModuleAnchor = (id: NavigationModuleId) => `navigation-module-${id}`;
export const taskCenterModuleAnchor = (id: TaskCenterOptionalModuleId) => `task-center-module-${id}`;

export function visibleTaskCenterModuleCount(hidden: readonly TaskCenterOptionalModuleId[]): number {
  return TASK_CENTER_OPTIONAL_MODULE_IDS.filter((id) => !hidden.includes(id)).length;
}
