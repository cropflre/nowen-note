import { describe, expect, it } from "vitest";
import {
  resolveAdaptiveNoteWorkspacePanes,
  resolveAdaptiveWindowClass,
  resolveMediumNoteListWidth,
  shouldShowMobileFocusToggle,
} from "@/lib/adaptiveWindowLayout";

describe("adaptive window layout", () => {
  it("keeps phone and short landscape windows compact", () => {
    expect(resolveAdaptiveWindowClass(412, 915)).toBe("compact");
    expect(resolveAdaptiveWindowClass(680, 479)).toBe("compact");
  });

  it("classifies unfolded phone widths as medium", () => {
    expect(resolveAdaptiveWindowClass(600, 720)).toBe("medium");
    expect(resolveAdaptiveWindowClass(680, 720)).toBe("medium");
    expect(resolveAdaptiveWindowClass(767, 1024)).toBe("medium");
  });

  it("keeps the directory workspace from the 768px sidebar breakpoint", () => {
    expect(resolveAdaptiveWindowClass(768, 1024)).toBe("expanded");
    expect(resolveAdaptiveWindowClass(800, 1280)).toBe("expanded");
    expect(resolveAdaptiveWindowClass(839, 1024)).toBe("expanded");
    expect(resolveAdaptiveWindowClass(840, 720)).toBe("expanded");
    expect(resolveAdaptiveWindowClass(1280, 800)).toBe("expanded");
  });

  it("keeps the medium note list useful without starving the editor", () => {
    expect(resolveMediumNoteListWidth(600)).toBe(264);
    expect(resolveMediumNoteListWidth(680)).toBe(286);
    expect(resolveMediumNoteListWidth(839)).toBe(320);
  });

  it("shows two panes in medium windows and full-screens the editor when focus mode is enabled", () => {
    expect(resolveAdaptiveNoteWorkspacePanes({
      windowClass: "medium",
      editorFullscreen: false,
      hasSplit: false,
      showDesktopNoteList: false,
      mobileView: "list",
    })).toEqual({
      mediumTwoPane: true,
      mountNoteList: true,
      showMobileNoteList: true,
      showEditorPane: true,
    });

    // Even if mobileView was still "list", entering focus mode must hide the note list and keep the editor visible.
    expect(resolveAdaptiveNoteWorkspacePanes({
      windowClass: "medium",
      editorFullscreen: true,
      hasSplit: false,
      showDesktopNoteList: false,
      mobileView: "list",
    })).toEqual({
      mediumTwoPane: false,
      mountNoteList: false,
      showMobileNoteList: false,
      showEditorPane: true,
    });
  });

  it("keeps compact phone panes driven by mobileView unless focus mode is active", () => {
    expect(resolveAdaptiveNoteWorkspacePanes({
      windowClass: "compact",
      editorFullscreen: false,
      hasSplit: false,
      showDesktopNoteList: false,
      mobileView: "list",
    })).toEqual({
      mediumTwoPane: false,
      mountNoteList: true,
      showMobileNoteList: true,
      showEditorPane: false,
    });

    expect(resolveAdaptiveNoteWorkspacePanes({
      windowClass: "compact",
      editorFullscreen: true,
      hasSplit: false,
      showDesktopNoteList: false,
      mobileView: "list",
    })).toEqual({
      mediumTwoPane: false,
      mountNoteList: false,
      showMobileNoteList: false,
      showEditorPane: true,
    });
  });

  it("exposes the mobile focus toggle on medium viewports and whenever focus mode is active", () => {
    expect(shouldShowMobileFocusToggle("medium", false)).toBe(true);
    expect(shouldShowMobileFocusToggle("medium", true)).toBe(true);
    expect(shouldShowMobileFocusToggle("compact", false)).toBe(false);
    expect(shouldShowMobileFocusToggle("compact", true)).toBe(true);
    expect(shouldShowMobileFocusToggle("expanded", false)).toBe(false);
    expect(shouldShowMobileFocusToggle("expanded", true)).toBe(true);
  });
});

it("does not start a hidden desktop note list just because the mobile pane defaults to list", () => {
  const desktop = {
    windowClass: "expanded" as const, editorFullscreen: false, hasSplit: false, mobileView: "list" as const,
  };
  expect(resolveAdaptiveNoteWorkspacePanes({ ...desktop, showDesktopNoteList: false }).mountNoteList).toBe(false);
  expect(resolveAdaptiveNoteWorkspacePanes({ ...desktop, showDesktopNoteList: true }).mountNoteList).toBe(true);
});
