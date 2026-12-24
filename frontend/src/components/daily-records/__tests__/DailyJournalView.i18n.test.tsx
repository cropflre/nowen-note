// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({
  checkToday: vi.fn(), checkWorkspace: vi.fn(), getNote: vi.fn(), getBacklinks: vi.fn(),
  getDiaryTimeline: vi.fn(), listTree: vi.fn(), getArchive: vi.fn(), list: vi.fn(),
  getPrivacyStatus: vi.fn(), previewCleanup: vi.fn(), cleanup: vi.fn(), confirm: vi.fn(),
  getOrCreate: vi.fn(), update: vi.fn(), organize: vi.fn(), createChild: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/lib/api", () => ({
  api: {
    getNote: mocks.getNote, getBacklinks: mocks.getBacklinks, getDiaryTimeline: mocks.getDiaryTimeline,
    updateNote: mocks.update,
    journals: {
      checkToday: mocks.checkToday, checkWorkspace: mocks.checkWorkspace,
      getArchive: mocks.getArchive, list: mocks.list, getPrivacyStatus: mocks.getPrivacyStatus,
      previewArchiveCleanup: mocks.previewCleanup, cleanupArchive: mocks.cleanup,
      getOrCreateToday: mocks.getOrCreate, organizeArchive: mocks.organize,
    },
  },
  getCurrentWorkspace: () => "personal",
  setCurrentWorkspace: vi.fn(),
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({
  knowledgeTreeApi: { listForWorkspace: mocks.listTree, createForWorkspace: mocks.createChild },
}));
vi.mock("@/store/AppContext", () => ({ useAppActions: () => ({}) }));
vi.mock("@/components/ui/confirm", () => ({ confirm: mocks.confirm }));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/components/daily-records/DailyJournalContentPreview", () => ({ default: () => null }));
vi.mock("@/components/ShareModal", () => ({ default: () => null }));
vi.mock("@/components/FolderPasswordDialog", () => ({ default: () => null }));
vi.mock("@/hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { journalLockOnEntry: false } }) }));
vi.mock("@/lib/knowledgeTreePassword", () => ({
  forgetUnlockedFolder: vi.fn(), rememberUnlockedFolder: vi.fn(), KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT: "test-password",
}));

import DailyJournalView from "../DailyJournalView";
import JournalPrivacyGate from "../JournalPrivacyGate";
import { resolveJournalScope } from "@/lib/journalScope";

const dateKey = "2026-12-20";
const languages = ["zh-CN", "zh-TW", "en", "ja", "ko"] as const;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
describe("Daily journal uses the app's chosen locale", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.checkToday.mockResolvedValue({ exists: false });
    mocks.checkWorkspace.mockResolvedValue({ exists: false, canWrite: false });
    mocks.getDiaryTimeline.mockResolvedValue({ items: [] });
    mocks.listTree.mockResolvedValue({ nodes: [] });
    mocks.getBacklinks.mockResolvedValue({ backlinks: [] });
    mocks.getArchive.mockResolvedValue({ years: [] });
    mocks.list.mockResolvedValue({ items: [], hasMore: false, nextOffset: null });
    mocks.getPrivacyStatus.mockResolvedValue({
      exists: true, rootNotebookId: "root", rootNodeId: "node-root", title: "个人日记",
      isPasswordProtected: true, unlocked: false,
    });
    localStorage.removeItem("nowen.journalArchive.lastCleanupId");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const render = async (workspace = false) => {
    await act(async () => root.render(createElement(DailyJournalView, {
      selectedDate: dateKey, onDateChange: vi.fn(), onWriteMoment: vi.fn(),
      journalScope: resolveJournalScope(workspace ? "workspace" : "personal"),
      onJournalScopeChange: vi.fn(), activeWorkspaceId: "workspace",
    })));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  };

  it.each(languages)("renders localized journal/calendar/archive controls in %s", async (language) => {
    await i18n.changeLanguage(language);
    await render();
    for (const key of ["scope", "scopeHint", "personalJournal", "workspaceJournal", "previousDay", "nextDay",
      "noJournal", "noJournalHint", "createJournal", "dayMoments", "emptyMoments", "backlinks", "archive", "calendar",
      "overview", "subpages", "emptySubpages", "organize", "cleanup"]) {
      expect(host.textContent).toContain(i18n.t("dailyRecords." + key));
    }
    const filter = host.querySelector<HTMLButtonElement>('button[title="' + i18n.t("dailyRecords.archiveFilter") + '"]')!;
    await act(async () => filter.click());
    expect(host.textContent).toContain(i18n.t("dailyRecords.allMoods"));
    expect(host.textContent).toContain(i18n.t("dailyRecords.updatedDesc"));
    const moodSelect = host.querySelector<HTMLSelectElement>('select:has(option[value="happy"])')!;
    expect(moodSelect.querySelector('option[value="happy"]')?.textContent).toContain(i18n.t("diary.moodHappy"));
    expect(moodSelect.querySelector('option[value="happy"]')?.getAttribute("value")).toBe("happy");
    if (language === "en") expect(host.textContent).not.toMatch(/\p{Script=Han}/u);
    expect(mocks.getOrCreate).not.toHaveBeenCalled();
    expect(mocks.cleanup).not.toHaveBeenCalled();
  });

  it("keeps an original journal subtitle and moment content when switching language", async () => {
    await i18n.changeLanguage("zh-CN");
    mocks.checkToday.mockResolvedValue({ exists: true, noteId: "note-1" });
    mocks.getNote.mockResolvedValue({
      id: "note-1", title: "原始副标题", content: "", contentText: "",
      updatedAt: "2026-12-20T14:00:00.000Z", notebookId: "nb", version: 1,
    });
    mocks.getDiaryTimeline.mockResolvedValue({ items: [{
      id: "moment-1", mood: "happy", contentText: "原始瞬间", createdAt: "2026-12-20T13:00:00.000Z",
    }] });
    await render();
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(host.querySelector<HTMLInputElement>("#journal-subtitle")?.value).toBe("原始副标题");
    expect(host.textContent).toContain("原始瞬间");
    expect(host.textContent).toContain("Open editor");
    expect(host.textContent).toContain("Journal archive");
    expect(mocks.checkToday).toHaveBeenCalledTimes(1);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("keeps the shared journal read-only and personal cleanup controls hidden", async () => {
    await i18n.changeLanguage("en");
    await render(true);
    expect(host.textContent).toContain("Workspace journal");
    const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "Your role is read-only");
    expect(button?.disabled).toBe(true);
    expect(host.textContent).not.toContain("Clean empty folders");
    expect(host.textContent).not.toContain("Journal archive");
  });

  it("tells Chinese readers why the server refused and keeps other languages free of Chinese", async () => {
    mocks.getOrCreate.mockRejectedValue(Object.assign(new Error("日记所在目录已锁定，请先解锁"), { status: 403, code: "FOLDER_UNLOCK_REQUIRED" }));
    for (const [language, message] of [["zh-CN", "日记所在目录已锁定，请先解锁"], ["en", i18n.getFixedT("en")("dailyRecords.createFailed")]]) {
      await i18n.changeLanguage(language);
      await render();
      const create = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === i18n.t("dailyRecords.createJournal"))!;
      await act(async () => create.click());
      expect(mocks.toast.error).toHaveBeenLastCalledWith(message);
    }
  });

  it("localizes the cleanup safety confirmation and does not clean without approval", async () => {
    await i18n.changeLanguage("en");
    mocks.previewCleanup.mockResolvedValue({
      candidateCount: 1, blockedCount: 0, candidates: [{ id: "old-folder", name: "旧目录原名" }],
      previewToken: "preview-token",
    });
    mocks.confirm.mockResolvedValue(false);
    await render();
    const clean = [...host.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === "Clean empty folders")!;
    await act(async () => clean.click());
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: "Clean 1 empty old folders?",
      description: expect.stringContaining("• 旧目录原名"),
      confirmText: "Clean safely",
      danger: true,
    }));
    expect(mocks.confirm.mock.calls[0][0].description).toContain("No notes will be deleted.");
    expect(mocks.cleanup).not.toHaveBeenCalled();
  });

  it.each(languages)("localizes the privacy gate in %s without opening protected content", async (language) => {
    await i18n.changeLanguage(language);
    await act(async () => root.render(createElement(JournalPrivacyGate, {
      scope: resolveJournalScope("personal"), activeWorkspaceId: "workspace", onUseWorkspace: vi.fn(),
      children: createElement("div", {}, "private-test-content"),
    })));
    expect(host.textContent).toContain(i18n.t("dailyRecords.journalLocked"));
    expect(host.textContent).toContain(i18n.t("dailyRecords.unlockJournal"));
    expect(host.textContent).toContain(i18n.t("dailyRecords.switchWorkspaceJournal"));
    expect(host.textContent).not.toContain("private-test-content");
    if (language === "en") expect(host.textContent).not.toMatch(/\p{Script=Han}/u);
  });
});
