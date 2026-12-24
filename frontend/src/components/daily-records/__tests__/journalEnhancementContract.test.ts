import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function source(relativeUrl: string): string {
  return readFileSync(new URL(relativeUrl, import.meta.url), "utf8");
}

describe("journal enhancement contract", () => {
  it("keeps journals on note storage while exposing a lightweight filterable archive", () => {
    const archive = source("../../JournalArchive.tsx");
    const api = source("../../../lib/api/journals.ts");
    expect(archive).toContain("api.journals.list({");
    expect(archive).toContain('placeholder={t("dailyRecords.archiveSearch")}');
    expect(archive).toContain("dailyRecords.allMoods");
    expect(archive).toContain("dailyRecords.updatedDesc");
    expect(archive).toContain("diary.loadMore");
    expect(archive).toContain("limit: 50");
    expect(api).toContain("tzOffsetMinutes");
    expect(api).toContain("ensurePrivacyRoot");
  });

  it("gates the actual journal entry point and reuses note capabilities for subtitle/share", () => {
    const hub = source("../DailyRecordsHub.tsx");
    const view = source("../DailyJournalView.tsx");
    expect(hub).toContain("<JournalPrivacyGate");
    expect(view).toContain("title: nextTitle");
    expect(view).toContain("version: journal.version");
    expect(view).toContain("<ShareModal");
    expect(view).toContain("<JournalArchive");
    expect(view).toContain("dailyRecords.subtitlePlaceholder");
    expect(view).toContain("dailyRecords.workspaceJournal");
    expect(view).toContain('journalScope.kind === "workspace" ? journalScope.workspaceId : "personal"');
    expect(hub).toContain("setCurrentWorkspace(targetWorkspace)");
  });

  it("exposes journal privacy management in account settings", () => {
    const settings = source("../../SecuritySettings.tsx");
    const card = source("../../settings/JournalPrivacySettingsCard.tsx");
    expect(settings).toContain("<JournalPrivacySettingsCard");
    expect(card).toContain("api.journals.organizeArchive()");
    expect(card).toContain("api.journals.ensurePrivacyRoot()");
    expect(card).toContain("FolderPasswordDialog");
    expect(card).toContain('setPref("journalLockOnEntry"');
  });

  it("reuses folder password sessions for the personal journal gate", () => {
    const gate = source("../JournalPrivacyGate.tsx");
    expect(gate).toContain("FolderPasswordDialog");
    expect(gate).toContain("forgetUnlockedFolder");
    expect(gate).toContain("rememberUnlockedFolder");
    expect(gate).toContain("prefs.journalLockOnEntry");
    expect(gate).toContain("dailyRecords.switchWorkspaceJournal");
  });
});
