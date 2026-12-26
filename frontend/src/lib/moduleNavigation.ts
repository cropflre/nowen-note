import type { ViewMode } from "@/types";
import { pushAppPathState, replaceAppPathState, resolveCurrentAppPathname } from "@/lib/appPathNavigation";
import { getModuleRoutePath, parseStaticModulePath } from "@/lib/moduleRoutes";
import { parseMindMapAppPath } from "@/lib/mindMapDeepLink";
import { parseNoteAppPath } from "@/lib/noteDeepLink";
import { parsePluginAppPath } from "@/lib/pluginApps";
import { parseIssueAppPath } from "@/lib/workspaceIssueNavigation";

/**
 * 离开当前笔记前同步通知打开中的编辑器把待防抖保存的输入刷出（DCC-002）。
 */
export function dispatchBeforeNoteSwitch(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent("nowen:before-note-switch"));
  } catch {
    /* ignore */
  }
}

/** 判断指定 pathname 是否属于任一非笔记整页模块路由（含静态模块、导图列表、议题、插件应用）。 */
export function isAnyModuleRoutePath(pathname: string): boolean {
  if (parseStaticModulePath(pathname) !== null) return true;
  if (parseIssueAppPath(pathname).matched) return true;
  if (parsePluginAppPath(pathname).matched) return true;
  const mindMapRoute = parseMindMapAppPath(pathname);
  return mindMapRoute.matched && mindMapRoute.mindMapId === null;
}

/**
 * 将地址栏导航到指定 ViewMode 对应的模块路径（默认 pushState，支持浏览器前进/后退）。
 *
 * - 目标为整页模块时：若当前正打开笔记路由则先触发 `nowen:before-note-switch` 保存输入，再推入目标模块路径。
 * - 目标为笔记工作区（`all`/`notebook`/`tag`/`search`）时：仅在当前位于非笔记模块或导图/表格文档路由时切回 `/`，
 *   避免在笔记区内点击“所有笔记”清筛选时误擦掉正在阅读的 `/notes/:id`。
 */
export function navigateToModulePath(
  mode: ViewMode,
  options?: { replace?: boolean; forceRoot?: boolean },
): void {
  const currentPath = resolveCurrentAppPathname();
  const targetPath = getModuleRoutePath(mode);
  const commit = options?.replace ? replaceAppPathState : pushAppPathState;

  if (targetPath) {
    if (parseNoteAppPath(currentPath).matched) {
      dispatchBeforeNoteSwitch();
    }
    commit(targetPath);
    return;
  }

  if (options?.forceRoot || !parseNoteAppPath(currentPath).matched) {
    if (currentPath !== "/") {
      commit("/");
    }
  }
}
