// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import {
  COMPACT_HIDDEN_TOOLBAR_GROUPS,
  DEFAULT_EDITOR_EXPERIENCE_PREFS,
  EDITOR_EXPERIENCE_STORAGE_KEY,
  normalizeEditorExperiencePrefs,
  readEditorExperiencePrefs,
  writeEditorExperiencePrefs,
} from "@/lib/editorExperiencePreferences";

describe("editorExperiencePreferences (Issue #953)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns sensible defaults and sanitizes invalid values", () => {
    expect(readEditorExperiencePrefs()).toEqual(DEFAULT_EDITOR_EXPERIENCE_PREFS);

    const sanitized = normalizeEditorExperiencePrefs({
      hiddenToolbarGroups: ["history", "nonexistent", "history"],
      showBlockHandle: false,
      selectionMenuStyle: "vertical",
      hiddenSelectionMenuGroups: ["ai", "bogus"],
      enableEditorContextMenu: false,
      showImageBorder: false,
    });
    expect(sanitized).toEqual({
      hiddenToolbarGroups: ["history"],
      showBlockHandle: false,
      selectionMenuStyle: "vertical",
      selectionToolbarPosition: "follow",
      hiddenSelectionMenuGroups: ["ai"],
      enableEditorContextMenu: false,
      showImageBorder: false,
    });
  });

  it("remembers a docked or dragged toolbar and ignores invalid coordinates", () => {
    writeEditorExperiencePrefs({ selectionToolbarPosition: "top" });
    expect(readEditorExperiencePrefs().selectionToolbarPosition).toBe("top");
    const position = { left: 34, top: 192 };
    writeEditorExperiencePrefs({ selectionToolbarPosition: position });
    writeEditorExperiencePrefs({ showBlockHandle: false });
    expect(readEditorExperiencePrefs().selectionToolbarPosition).toEqual(position);
    for (const invalid of ["left", { left: Infinity, top: 2 }, { top: 40 }, null]) {
      expect(normalizeEditorExperiencePrefs({ selectionToolbarPosition: invalid }).selectionToolbarPosition).toBe("follow");
    }
  });

  it("persists toolbar customization, vertical menu style, and block handle toggle", () => {
    writeEditorExperiencePrefs({
      hiddenToolbarGroups: [...COMPACT_HIDDEN_TOOLBAR_GROUPS],
      showBlockHandle: false,
      selectionMenuStyle: "vertical",
    });

    const raw = localStorage.getItem(EDITOR_EXPERIENCE_STORAGE_KEY);
    expect(raw).toBeTruthy();

    const loaded = readEditorExperiencePrefs();
    expect(loaded.showBlockHandle).toBe(false);
    expect(loaded.selectionMenuStyle).toBe("vertical");
    expect(loaded.hiddenToolbarGroups).toEqual([...COMPACT_HIDDEN_TOOLBAR_GROUPS]);
    expect(loaded.enableEditorContextMenu).toBe(true);
  });
});
