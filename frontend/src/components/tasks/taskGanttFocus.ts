import { getCurrentWorkspace, setCurrentWorkspace } from "@/lib/api";
import { pushAppPathState } from "@/lib/appPathNavigation";
import { getCurrentMindMapAppRoute } from "@/lib/mindMapDeepLink";
import { saveTaskViewMode } from "./taskViewMode";

let focusDate: string | null = null;

export const getGanttFocusDate = () => focusDate;
export function clearGanttFocusDate(): void {
  focusDate = null;
}

/** 从别的页面打开某个空间的甘特图，停在指定日期那一周。 */
export function openTaskGantt(workspaceId: string | null | undefined, startDate?: string): void {
  focusDate = startDate ?? null;
  saveTaskViewMode("timeline");
  const workspace = workspaceId || "personal";
  if (getCurrentWorkspace() !== workspace) {
    setCurrentWorkspace(workspace);
    window.dispatchEvent(new CustomEvent("nowen:workspace-changed", { detail: { workspaceId: workspace } }));
  }
  if (getCurrentMindMapAppRoute().matched) pushAppPathState("/");
  // 切换空间会回到笔记列表，所以最后再打开任务中心。
  window.dispatchEvent(new CustomEvent("nowen:open-task-center", { detail: {} }));
}
