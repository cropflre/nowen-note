// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavigationPresets, type NavigationPresetUndo } from "../NavigationPresets";
import {
  hiddenModulesForNavigationPreset,
  type NavigationModuleId,
} from "@/lib/navigationVisibility";

const mocks = vi.hoisted(() => ({
  viewMode: "diary",
  setViewMode: vi.fn(),
  hiddenNavigationModules: [] as NavigationModuleId[],
  navigationModuleOrder: ["tasks", "favorites", "diary"] as NavigationModuleId[],
  setPref: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params?.name ? `${key}:${String(params.name)}` : key,
  }),
}));

vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: { viewMode: mocks.viewMode } }),
  useAppActions: () => ({ setViewMode: mocks.setViewMode }),
}));

vi.mock("@/hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({
    prefs: {
      hiddenNavigationModules: mocks.hiddenNavigationModules,
      navigationModuleOrder: mocks.navigationModuleOrder,
    },
    setPref: mocks.setPref,
  }),
}));

function Harness() {
  const [undo, setUndo] = React.useState<NavigationPresetUndo | null>(null);
  return <NavigationPresets scope="account" undo={undo} onUndoChange={setUndo} />;
}

describe("NavigationPresets (T8)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.viewMode = "diary";
    mocks.hiddenNavigationModules = [];
    mocks.navigationModuleOrder = ["tasks", "favorites", "diary"];
    mocks.setViewMode.mockReset();
    mocks.setPref.mockReset();
    mocks.setPref.mockImplementation((key: string, value: unknown) => {
      if (key === "hiddenNavigationModules" && Array.isArray(value)) {
        mocks.hiddenNavigationModules = value as NavigationModuleId[];
      }
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("renders all 5 presets, applies preset without mutating order, resets hidden active viewMode, and supports undo", () => {
    act(() => {
      root.render(<Harness />);
    });

    const buttons = host.querySelectorAll<HTMLButtonElement>("[data-navigation-preset]");
    expect(buttons.length).toBe(5);
    expect(host.querySelector("[data-navigation-preset='full']")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector("[data-navigation-preset-undo]")).toBeNull();

    // Switch to minimal while viewing diary -> diary is hidden so viewMode falls back to "all"
    const minimalBtn = host.querySelector<HTMLButtonElement>("[data-navigation-preset='minimal']");
    expect(minimalBtn).not.toBeNull();
    act(() => {
      minimalBtn!.click();
    });

    expect(mocks.setPref).toHaveBeenCalledWith(
      "hiddenNavigationModules",
      hiddenModulesForNavigationPreset("minimal"),
    );
    expect(mocks.setPref).not.toHaveBeenCalledWith("navigationModuleOrder", expect.anything());
    expect(mocks.navigationModuleOrder).toEqual(["tasks", "favorites", "diary"]);
    expect(mocks.setViewMode).toHaveBeenCalledWith("all");

    // Undo button appears and restores exact previous hidden modules
    const undoBtn = host.querySelector<HTMLButtonElement>("[data-navigation-preset-undo]");
    expect(undoBtn).not.toBeNull();
    expect(host.querySelector("[data-navigation-preset='minimal']")?.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      undoBtn!.click();
    });
    expect(mocks.hiddenNavigationModules).toEqual([]);
    expect(host.querySelector("[data-navigation-preset='full']")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector("[data-navigation-preset-undo]")).toBeNull();
  });

  it("hides stale undo action when modules are manually customized after switching a preset", () => {
    let rerender!: () => void;
    function ControlledHarness() {
      const [undo, setUndo] = React.useState<NavigationPresetUndo | null>(null);
      const [, bump] = React.useState(0);
      rerender = () => bump((n) => n + 1);
      return <NavigationPresets scope="account" undo={undo} onUndoChange={setUndo} />;
    }

    act(() => {
      root.render(<ControlledHarness />);
    });

    act(() => {
      host.querySelector<HTMLButtonElement>("[data-navigation-preset='knowledge']")!.click();
    });
    expect(host.querySelector("[data-navigation-preset-undo]")).not.toBeNull();

    // Simulate user manually toggling one extra module -> no longer matches preset
    mocks.hiddenNavigationModules = ["notifications"];
    act(() => {
      rerender();
    });

    expect(host.querySelector("[data-navigation-preset-current]")?.getAttribute("data-navigation-preset-current")).toBe("custom");
    expect(host.querySelector("[data-navigation-preset-undo]")).toBeNull();
  });
});
