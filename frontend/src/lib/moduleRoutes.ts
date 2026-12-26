import type { ViewMode, WorkspaceFeatures } from "@/types";

/**
 * 整页型单段静态模块路由表（单一数据源）。
 *
 * 新增或调整整页侧边模块路由时只需修改此处：
 *   - `serverUrl.ts` 会自动把这些路径段加入反代子路径剥离白名单；
 *   - `App.tsx` 与各端导航入口共用此处完成 URL ↔ ViewMode 映射。
 */
export const STATIC_MODULE_ROUTES = {
  favorites: "/favorites",
  trash: "/trash",
  finance: "/finance",
  diary: "/diary",
  tasks: "/tasks",
  files: "/files",
  shares: "/shares",
  "ai-chat": "/ai-chat",
} as const satisfies Partial<Record<ViewMode, `/${string}`>>;

export type StaticModuleViewMode = keyof typeof STATIC_MODULE_ROUTES;

export const STATIC_MODULE_ROUTE_SEGMENTS: readonly string[] = Object.values(STATIC_MODULE_ROUTES)
  .map((routePath) => routePath.slice(1));

const PATH_TO_STATIC_MODULE = new Map<string, StaticModuleViewMode>(
  (Object.entries(STATIC_MODULE_ROUTES) as Array<[StaticModuleViewMode, string]>).map(
    ([viewMode, routePath]) => [routePath, viewMode],
  ),
);

export interface ModuleRouteGuardMeta {
  /** 模块默认入口路径 */
  path: `/${string}`;
  /** 本地离线模式（仅此设备）下是否允许访问 */
  offline: boolean;
  /** 对应的团队空间 WorkspaceFeatures 开关名 */
  feature?: keyof WorkspaceFeatures;
  /** 是否要求 AI 连接已验证可用 */
  requiresAI?: boolean;
  /** 是否仅团队工作区可用（个人空间不可访问） */
  teamWorkspaceOnly?: boolean;
}

/**
 * 所有路由化整页模块的前置守卫配置。
 * `offline` 与 `feature` 须与 `BUILTIN_MODULES` 保持一致（由 moduleRoutes.test.ts 校验）。
 */
export const MODULE_ROUTE_GUARDS: Partial<Record<ViewMode, ModuleRouteGuardMeta>> = {
  favorites: { path: "/favorites", offline: true, feature: "favorites" },
  trash: { path: "/trash", offline: true },
  finance: { path: "/finance", offline: false },
  diary: { path: "/diary", offline: true, feature: "diaries" },
  tasks: { path: "/tasks", offline: true, feature: "tasks" },
  files: { path: "/files", offline: true, feature: "files" },
  shares: { path: "/shares", offline: false },
  "ai-chat": { path: "/ai-chat", offline: false, requiresAI: true },
  mindmaps: { path: "/mindmaps", offline: true, feature: "mindmaps" },
  issues: { path: "/issues", offline: false, teamWorkspaceOnly: true },
  "plugin-apps": { path: "/apps", offline: false },
};

export type WorkspaceFeaturesLoadStatus = "idle" | "loading" | "ready" | "error";
export type AIConnectionGuardStatus = "checking" | "available" | "unavailable";

export interface ModuleRouteGuardContext {
  localDeviceMode: boolean;
  workspaceId: string;
  workspaceFeatures: WorkspaceFeatures | null;
  workspaceFeaturesStatus: WorkspaceFeaturesLoadStatus;
  aiStatus: AIConnectionGuardStatus;
}

export type ModuleRouteAccessDecision =
  | { status: "allow" }
  | { status: "pending"; reason: "ai" | "workspace-features" }
  | {
    status: "deny";
    reason: "offline" | "ai-unavailable" | "feature-disabled" | "personal-workspace";
  };

/** 将单段静态模块 pathname 解析为对应 ViewMode；未命中返回 null。 */
export function parseStaticModulePath(pathname: string): StaticModuleViewMode | null {
  const normalized = String(pathname || "/").replace(/\/+$/, "") || "/";
  return PATH_TO_STATIC_MODULE.get(normalized) ?? null;
}

/** 返回指定 ViewMode 的规范入口路由；笔记工作区视图返回 null（由 `/` 或 `/notes/:id` 承载）。 */
export function getModuleRoutePath(viewMode: ViewMode): `/${string}` | null {
  return MODULE_ROUTE_GUARDS[viewMode]?.path ?? null;
}

/**
 * 评估目标模块路由在当前运行环境与工作区下的可访问性。
 *
 * 异步依赖（AI 探测、团队空间功能开关）在加载阶段返回 `pending`，
 * 防止页面刷新深链时因为初始态尚未就绪而被误踢回 `/`。
 */
export function evaluateModuleRouteAccess(
  viewMode: ViewMode,
  context: ModuleRouteGuardContext,
): ModuleRouteAccessDecision {
  const meta = MODULE_ROUTE_GUARDS[viewMode];
  if (!meta) return { status: "allow" };

  if (context.localDeviceMode && !meta.offline) {
    return { status: "deny", reason: "offline" };
  }

  const isTeamWorkspace = Boolean(context.workspaceId) && context.workspaceId !== "personal";
  if (meta.teamWorkspaceOnly && !isTeamWorkspace) {
    return { status: "deny", reason: "personal-workspace" };
  }

  if (meta.requiresAI) {
    if (context.aiStatus === "checking") {
      return { status: "pending", reason: "ai" };
    }
    if (context.aiStatus === "unavailable") {
      return { status: "deny", reason: "ai-unavailable" };
    }
  }

  if (!context.localDeviceMode && isTeamWorkspace && meta.feature) {
    if (context.workspaceFeatures && context.workspaceFeatures[meta.feature] === false) {
      return { status: "deny", reason: "feature-disabled" };
    }
    if (!context.workspaceFeatures && (context.workspaceFeaturesStatus === "idle" || context.workspaceFeaturesStatus === "loading")) {
      return { status: "pending", reason: "workspace-features" };
    }
  }

  return { status: "allow" };
}
