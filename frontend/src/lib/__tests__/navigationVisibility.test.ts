import { describe, expect, it } from "vitest";
import {
  NAVIGATION_MODULE_IDS,
  NAVIGATION_PRESET_IDS,
  hiddenModulesForNavigationPreset,
  isNavigationModuleVisible,
  isTaskCenterModuleVisible,
  matchNavigationPreset,
  moveNavigationModule,
  moveNavigationModuleByOffset,
  normalizeHiddenNavigationModules,
  normalizeHiddenTaskCenterModules,
  normalizeNavigationModuleOrder,
} from "../navigationVisibility";

describe("navigation visibility", () => {
  it("hides only known navigation modules", () => {
    const hidden = normalizeHiddenNavigationModules(["tasks", "diary", "tasks", "unknown"]);
    expect(hidden).toEqual(["tasks", "diary"]);
    expect(isNavigationModuleVisible("tasks", hidden)).toBe(false);
    expect(isNavigationModuleVisible("trash", hidden)).toBe(true);
  });

  it("shows notifications by default and supports hiding and restoring the entry", () => {
    expect(isNavigationModuleVisible("notifications", [])).toBe(true);
    const hidden = normalizeHiddenNavigationModules(["notifications", "notifications"]);
    expect(hidden).toEqual(["notifications"]);
    expect(isNavigationModuleVisible("notifications", hidden)).toBe(false);
    expect(isNavigationModuleVisible("notifications", hidden.filter((id) => id !== "notifications"))).toBe(true);
  });

  it("normalizes custom navigation order and appends missing modules safely", () => {
    expect(normalizeNavigationModuleOrder(["tasks", "favorites", "tasks", "unknown"])).toEqual([
      "issues", "ai-collaboration", "ai-memory", "all",
      "tasks", "favorites", "notifications", "files", "diary", "mindmaps", "ai-chat", "shares",
      "finance", "apps", "trash",
    ]);
    expect(moveNavigationModule([], "tasks", "notifications").slice(4, 6)).toEqual(["tasks", "notifications"]);
    expect(moveNavigationModuleByOffset([], "favorites", 1).slice(4, 7)).toEqual([
      "notifications", "files", "favorites",
    ]);
  });

  it("keeps formerly pinned entries on top when reading an order saved before 1.6.3", () => {
    // 1.6.2 及更早版本只保存这 8 个可排序模块：议题、AI 协作、AI 记忆和全部笔记固定在它们上方，
    // 财务、应用和回收站固定在下方。
    const legacyOrder = ["shares", "notifications", "favorites", "files", "diary", "tasks", "mindmaps", "ai-chat"];
    expect(normalizeNavigationModuleOrder(legacyOrder)).toEqual([
      "issues", "ai-collaboration", "ai-memory", "all",
      ...legacyOrder,
      "finance", "apps", "trash",
    ]);
  });


  it("keeps core tasks available while optional task modules can be hidden", () => {
    const hidden = normalizeHiddenTaskCenterModules(["habits", "stats", "tasks"]);
    expect(hidden).toEqual(["habits", "stats"]);
    expect(isTaskCenterModuleVisible("habits", hidden)).toBe(false);
    expect(isTaskCenterModuleVisible("tasks", hidden)).toBe(true);
  });
});

describe("sidebar presets", () => {
  it.each([
    ["minimal", ["all", "favorites", "trash"]],
    ["knowledge", ["all", "favorites", "files", "mindmaps", "ai-chat", "trash"]],
    ["office", ["all", "favorites", "tasks", "issues", "files", "shares", "notifications", "trash"]],
    ["personal", ["all", "favorites", "diary", "tasks", "finance", "trash"]],
    ["full", [...NAVIGATION_MODULE_IDS]],
  ] as const)("%s shows exactly its modules", (id, expected) => {
    const hidden = hiddenModulesForNavigationPreset(id);
    expect(NAVIGATION_MODULE_IDS.filter((moduleId) => isNavigationModuleVisible(moduleId, hidden)).sort()).toEqual([...expected].sort());
  });

  it("recognizes each preset regardless of hidden order, and anything else as custom", () => {
    for (const id of NAVIGATION_PRESET_IDS) {
      expect(matchNavigationPreset(hiddenModulesForNavigationPreset(id).reverse())).toBe(id);
    }
    expect(matchNavigationPreset(["notifications"])).toBeNull();
  });
});
