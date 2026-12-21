import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(relativeUrl: string) {
  return readFileSync(new URL(relativeUrl, import.meta.url), "utf8");
}

describe("settings preferences contract", () => {
  it("exposes an account-synced note-list divider switch without changing the updated-time placement", () => {
    const settings = source("../../components/settings/preferences/PreferencesPanel.tsx");
    const noteCard = source("../../components/noteList/NoteCard.tsx");
    const noteList = source("../../components/NoteList.tsx");

    expect(settings).toContain('setPref("showNoteListDividers", checked)');
    expect(noteList).toContain("userPrefs.prefs.showNoteListDividers");
    expect(noteCard).toContain('data-note-list-divider={showDivider ? "on" : "off"}');
    expect(noteCard).toContain("border-b-app-border/70");
    expect(source("../../components/noteList/SortMenu.tsx")).toContain('t("noteList.showDividers")');
    for (const language of ["zh-CN", "en"]) {
      expect(JSON.parse(source(`../../i18n/locales/${language}.json`)).preferences.items.showNoteListDividers.title).toBeTruthy();
    }
  });

  it("removes the global updated-time switch while preserving functional note-list support", () => {
    const settings = source("../../components/settings/preferences/PreferencesPanel.tsx");
    const noteList = source("../../components/NoteList.tsx");
    const zh = source("../../i18n/locales/zh-CN.json");
    const en = source("../../i18n/locales/en.json");

    expect(settings).not.toContain("showNoteListUpdatedTime");
    expect(zh).not.toContain('"prefShowNoteListUpdatedTime"');
    expect(en).not.toContain('"prefShowNoteListUpdatedTime"');
    expect(noteList).toContain("userPrefs.prefs.showNoteListUpdatedTime");
  });
});
