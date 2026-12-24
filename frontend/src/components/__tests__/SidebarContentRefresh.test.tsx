import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Sidebar from "../Sidebar";

const mocks = vi.hoisted(() => ({
  actions: { setNotebooks: vi.fn(), setTags: vi.fn(), setMobileSidebar: vi.fn() },
}));

vi.mock("react-i18next", () => ({ initReactI18next: { type: "3rdParty", init: () => undefined }, useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/store/AppContext", () => ({
  useApp: () => ({ state: { tags: [], selectedTagIds: [], viewMode: "all" } }),
  useAppActions: () => mocks.actions,
}));
vi.mock("@/components/KnowledgeTreeCreateMenuRuntime", () => ({
  default: () => <div data-tree="recursive" />,
  FOCUS_KNOWLEDGE_TREE_EVENT: "test:focus-tree",
  KNOWLEDGE_TREE_CHANGED_EVENT: "test:tree-changed",
}));
vi.mock("@/components/MobileKnowledgeTreePanel", () => ({ default: () => <div data-tree="quick" /> }));
vi.mock("@/components/KnowledgeTreeDrawer", () => ({ OPEN_KNOWLEDGE_TREE_EVENT: "test:open-tree" }));
vi.mock("@/components/WorkspaceSwitcher", () => ({ default: () => <div data-workspace-switcher="" /> }));
vi.mock("@/components/TagColorPopover", () => ({ default: () => null }));
vi.mock("@/components/NoteTemplatePickerDialog", () => ({ default: () => null }));
vi.mock("@/hooks/useRailMode", () => ({ useRailMode: () => ["icon", vi.fn()] }));
vi.mock("@/hooks/useMobileRailHidden", () => ({ useMobileRailHidden: () => [false, vi.fn()] }));
vi.mock("@/hooks/useMobileSidebarControlsCollapsed", () => ({ useMobileSidebarControlsCollapsed: () => [true, vi.fn()] }));
vi.mock("@/hooks/useSidebarTextStyle", () => ({ useSidebarTextStyle: () => ["classic"] }));
vi.mock("@/hooks/useSiteSettings", () => ({ useSiteSettings: () => ({ siteConfig: {} }) }));
vi.mock("@/hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({ prefs: { hiddenNavigationModules: [], showTemplateManagement: false } }),
}));
vi.mock("@/lib/knowledgeTreeScrollbarBridge", () => ({ refreshKnowledgeTreeScrollbars: vi.fn() }));
vi.mock("@/lib/mobileLocalMode", () => ({ isMobileLocalMode: () => false }));
vi.mock("@/hooks/useMobileLiteMode", () => ({ useMobileLiteMode: () => ({ setEnabled: vi.fn() }) }));
vi.mock("@/lib/api", () => ({
  api: { getNotebooks: vi.fn().mockResolvedValue([]), getTags: vi.fn().mockResolvedValue([]) },
  getCurrentWorkspace: () => "personal",
}));
vi.mock("@/lib/noteTemplatesApi", () => ({
  NOTE_TEMPLATES_CHANGED_EVENT: "nowen:note-templates-changed",
  noteTemplatesApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

describe("sidebar content header directory refresh", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    localStorage.clear();
    localStorage.setItem("nowen-tags-expanded", "false");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it("renders the refresh button only in the desktop content header", async () => {
    await act(async () => root.render(<Sidebar variant="desktop" />));
    const desktopButton = host.querySelector<HTMLButtonElement>("[data-sidebar-refresh-tree]");
    expect(desktopButton).not.toBeNull();
    expect(desktopButton?.getAttribute("aria-label")).toBe("auditI18n.refreshDirectory");

    await act(async () => root.render(<Sidebar variant="mobile" />));
    expect(host.querySelector("[data-sidebar-refresh-tree]")).toBeNull();
  });

  it("dispatches tree refresh and tracks desktop loading state until finished", async () => {
    await act(async () => root.render(<Sidebar variant="desktop" />));
    const button = host.querySelector<HTMLButtonElement>("[data-sidebar-refresh-tree]")!;
    const receivedReasons: string[] = [];

    const onChanged = (event: Event) => {
      receivedReasons.push((event as CustomEvent<{ reason?: string }>).detail?.reason || "");
      window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-loading", { detail: { loading: true, variant: "desktop" } }));
    };
    window.addEventListener("test:tree-changed", onChanged);

    try {
      await act(async () => button.click());
      expect(receivedReasons).toEqual(["manual-refresh"]);
      expect(button.disabled).toBe(true);
      expect(button.getAttribute("aria-busy")).toBe("true");

      // Loading events from the mobile variant should not prematurely finish desktop refresh.
      await act(async () => {
        window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-loading", { detail: { loading: false, variant: "mobile" } }));
        vi.advanceTimersByTime(400);
      });
      expect(button.disabled).toBe(true);

      await act(async () => {
        window.dispatchEvent(new CustomEvent("nowen:knowledge-tree-loading", { detail: { loading: false, variant: "desktop" } }));
      });
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-busy")).toBeNull();
    } finally {
      window.removeEventListener("test:tree-changed", onChanged);
    }
  });
});
