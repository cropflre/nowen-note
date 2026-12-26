// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_MODULES, type BuiltinModuleId } from "@/lib/builtinModules";
import {
  evaluateModuleRouteAccess,
  getModuleRoutePath,
  MODULE_ROUTE_GUARDS,
  parseStaticModulePath,
  STATIC_MODULE_ROUTES,
  STATIC_MODULE_ROUTE_SEGMENTS,
  type ModuleRouteGuardContext,
} from "@/lib/moduleRoutes";
import { isAnyModuleRoutePath, navigateToModulePath } from "@/lib/moduleNavigation";
import type { ViewMode } from "@/types";

const NOTE_ID = "123e4567-e89b-42d3-a456-426614174216";

function baseContext(overrides: Partial<ModuleRouteGuardContext> = {}): ModuleRouteGuardContext {
  return {
    localDeviceMode: false,
    workspaceId: "personal",
    workspaceFeatures: null,
    workspaceFeaturesStatus: "ready",
    aiStatus: "available",
    ...overrides,
  };
}

describe("moduleRoutes", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("parses and builds all static full-page module routes including trailing slashes", () => {
    for (const [viewMode, routePath] of Object.entries(STATIC_MODULE_ROUTES) as Array<[ViewMode, string]>) {
      expect(parseStaticModulePath(routePath)).toBe(viewMode);
      expect(parseStaticModulePath(`${routePath}/`)).toBe(viewMode);
      expect(getModuleRoutePath(viewMode)).toBe(routePath);
      expect(STATIC_MODULE_ROUTE_SEGMENTS).toContain(routePath.slice(1));
      expect(isAnyModuleRoutePath(routePath)).toBe(true);
    }

    expect(parseStaticModulePath("/")).toBeNull();
    expect(parseStaticModulePath(`/notes/${NOTE_ID}`)).toBeNull();
    expect(parseStaticModulePath("/tasks/123")).toBeNull();
    expect(getModuleRoutePath("all")).toBeNull();
    expect(getModuleRoutePath("notebook")).toBeNull();
    expect(getModuleRoutePath("mindmaps")).toBe("/mindmaps");
    expect(getModuleRoutePath("issues")).toBe("/issues");
    expect(getModuleRoutePath("plugin-apps")).toBe("/apps");
  });

  it("keeps guard metadata in sync with BUILTIN_MODULES offline and feature flags", () => {
    const viewToBuiltinId: Partial<Record<ViewMode, BuiltinModuleId>> = {
      favorites: "favorites",
      trash: "trash",
      finance: "finance",
      diary: "diary",
      tasks: "tasks",
      files: "files",
      shares: "shares",
      "ai-chat": "ai-chat",
      mindmaps: "mindmaps",
      issues: "issues",
      "plugin-apps": "apps",
    };

    for (const [viewMode, builtinId] of Object.entries(viewToBuiltinId) as Array<[ViewMode, BuiltinModuleId]>) {
      const guard = MODULE_ROUTE_GUARDS[viewMode];
      const builtin = BUILTIN_MODULES[builtinId];
      expect(guard, `missing guard meta for ${viewMode}`).toBeDefined();
      expect(guard!.offline).toBe(builtin.offline);
      expect(guard!.feature).toBe(builtin.feature);
    }
  });

  it("denies cloud-only modules in mobile local mode and allows offline-capable modules", () => {
    const localCtx = baseContext({ localDeviceMode: true });
    for (const cloudOnly of ["shares", "ai-chat", "finance", "issues", "plugin-apps"] as ViewMode[]) {
      expect(evaluateModuleRouteAccess(cloudOnly, localCtx)).toEqual({
        status: "deny",
        reason: "offline",
      });
    }
    for (const offlineCapable of ["favorites", "trash", "diary", "tasks", "files", "mindmaps"] as ViewMode[]) {
      expect(evaluateModuleRouteAccess(offlineCapable, localCtx)).toEqual({ status: "allow" });
    }
  });

  it("uses three-state AI guard so refreshing /ai-chat waits for probe before deciding", () => {
    expect(evaluateModuleRouteAccess("ai-chat", baseContext({ aiStatus: "checking" }))).toEqual({
      status: "pending",
      reason: "ai",
    });
    expect(evaluateModuleRouteAccess("ai-chat", baseContext({ aiStatus: "available" }))).toEqual({
      status: "allow",
    });
    expect(evaluateModuleRouteAccess("ai-chat", baseContext({ aiStatus: "unavailable" }))).toEqual({
      status: "deny",
      reason: "ai-unavailable",
    });
  });

  it("uses three-state workspace feature guard in team spaces and allows fallback on network error", () => {
    expect(evaluateModuleRouteAccess("tasks", baseContext({
      workspaceId: "team-1",
      workspaceFeatures: null,
      workspaceFeaturesStatus: "loading",
    }))).toEqual({ status: "pending", reason: "workspace-features" });

    expect(evaluateModuleRouteAccess("tasks", baseContext({
      workspaceId: "team-1",
      workspaceFeatures: {
        notes: true,
        diaries: true,
        tasks: false,
        mindmaps: true,
        files: true,
        favorites: true,
      },
      workspaceFeaturesStatus: "ready",
    }))).toEqual({ status: "deny", reason: "feature-disabled" });

    expect(evaluateModuleRouteAccess("tasks", baseContext({
      workspaceId: "team-1",
      workspaceFeatures: null,
      workspaceFeaturesStatus: "error",
    }))).toEqual({ status: "allow" });
  });

  it("restricts issues route to team workspaces only", () => {
    expect(evaluateModuleRouteAccess("issues", baseContext({ workspaceId: "personal" }))).toEqual({
      status: "deny",
      reason: "personal-workspace",
    });
    expect(evaluateModuleRouteAccess("issues", baseContext({ workspaceId: "team-1" }))).toEqual({
      status: "allow",
    });
  });

  it("DCC-002: flushes active note before navigating to a module route and preserves pushState history", () => {
    window.history.replaceState(null, "", `/notes/${NOTE_ID}`);
    const order: string[] = [];
    const onBeforeSwitch = () => order.push("save");
    const onPathChanged = (event: Event) => {
      order.push(`path:${(event as CustomEvent<{ appPath: string; replace: boolean }>).detail.appPath}:${(event as CustomEvent<{ replace: boolean }>).detail.replace ? "replace" : "push"}`);
    };
    window.addEventListener("nowen:before-note-switch", onBeforeSwitch);
    window.addEventListener("nowen:app-path-changed", onPathChanged);
    try {
      navigateToModulePath("tasks");
      expect(window.location.pathname).toBe("/tasks");
      expect(order).toEqual(["save", "path:/tasks:push"]);

      navigateToModulePath("diary");
      expect(window.location.pathname).toBe("/diary");
      expect(order).toEqual(["save", "path:/tasks:push", "path:/diary:push"]);
    } finally {
      window.removeEventListener("nowen:before-note-switch", onBeforeSwitch);
      window.removeEventListener("nowen:app-path-changed", onPathChanged);
    }
  });

  it("preserves active note URL when clearing filters with all-notes view, and returns to / from module routes", () => {
    window.history.replaceState(null, "", `/notes/${NOTE_ID}`);
    const pushSpy = vi.spyOn(window.history, "pushState");
    try {
      navigateToModulePath("all");
      expect(window.location.pathname).toBe(`/notes/${NOTE_ID}`);
      expect(pushSpy).not.toHaveBeenCalled();

      window.history.replaceState(null, "", "/files");
      navigateToModulePath("all");
      expect(window.location.pathname).toBe("/");
      expect(pushSpy).toHaveBeenCalledTimes(1);
    } finally {
      pushSpy.mockRestore();
    }
  });
});
