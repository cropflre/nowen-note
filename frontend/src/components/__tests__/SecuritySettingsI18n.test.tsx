import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import zhCN from "../../i18n/locales/zh-CN.json";
import zhTW from "../../i18n/locales/zh-TW.json";
import en from "../../i18n/locales/en.json";
import ja from "../../i18n/locales/ja.json";
import ko from "../../i18n/locales/ko.json";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("@/lib/api", () => ({
  api: {
    getMe: vi.fn(async () => ({ id: "test-user", username: "test", displayName: "Test", email: "test@example.test" })),
    getTwoFactorStatus: vi.fn(async () => ({ enabled: true, enabledAt: "2026-11-01T00:00:00Z", recoveryCodesRemaining: 8 })),
    listSessions: vi.fn(async () => ({ sessions: [] })),
    journals: {
      getPrivacyStatus: vi.fn(async () => ({ isPasswordProtected: true, unlocked: true, rootNodeId: "test-journal", title: "Journal" })),
      ensurePrivacyRoot: vi.fn(async () => ({ isPasswordProtected: true, unlocked: true, rootNodeId: "test-journal", title: "Journal" })),
    },
  },
  broadcastAuthChanged: vi.fn(),
  withSudo: vi.fn(),
}));
vi.mock("@/lib/desktopBridge", () => ({ getAppInfo: vi.fn(async () => null) }));
vi.mock("@/lib/dateTime", () => ({ formatAppDateTime: (value: string) => value }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn(), prompt: vi.fn() }));
vi.mock("@/components/ui/QRCode", () => ({ default: () => null }));
vi.mock("@/hooks/useUserPreferences", () => ({
  useUserPreferences: () => ({ prefs: { folderAutoLockMinutes: 15, folderLockOnBackground: true, journalLockOnEntry: false }, setPref: vi.fn() }),
}));
vi.mock("@/lib/knowledgeTreePassword", () => ({
  loadUnlockedFolderIds: () => new Set(["mock-folder"]),
  clearFolderUnlockTokens: vi.fn(),
  KNOWLEDGE_TREE_PASSWORD_SESSION_CHANGED_EVENT: "mock-lock-changed",
}));
vi.mock("@/lib/knowledgeTreeApi", () => ({ knowledgeTreeApi: {} }));
vi.mock("@/hooks/useMobileBackClose", () => ({ useMobileBackClose: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import SecuritySettings from "../SecuritySettings";

const locales = { "zh-CN": zhCN, "zh-TW": zhTW, en, ja, ko };
const resources = Object.fromEntries(Object.entries(locales).map(([lang, translation]) => [lang, { translation }]));

afterEach(() => { document.body.innerHTML = ""; });
describe("Security settings localization", () => {
  it.each(Object.entries(locales))("renders all five sections and password dialog in %s", async (language, messages) => {
    const instance = createInstance();
    await instance.init({ lng: language, resources, fallbackLng: false, interpolation: { escapeValue: false } });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => { root.render(<I18nextProvider i18n={instance}><SecuritySettings /></I18nextProvider>); });
      const copy = messages.securitySettings;
      for (const label of [copy.overview.title, copy.overview.subtitle, copy.overview.profile, copy.overview.twoFactor,
        copy.overview.folderLock, copy.overview.journalLock, copy.overview.devices,
        copy.title, copy.status.enabled, copy.folderLock.title, copy.folderLock.backgroundLabel,
        copy.folderLock.idle0, copy.folderLock.idle5, copy.folderLock.idle15, copy.folderLock.idle30, copy.folderLock.idle60,
        copy.journalPrivacy.sessionUnlocked, messages.settings.journalPrivacyTitle,
      ]) expect(host.textContent).toContain(label);
      const shield = host.querySelector<HTMLButtonElement>("button[title]")!;
      await act(async () => { shield.click(); });
      expect(host.textContent).toContain(copy.overview.tip1);
      const manage = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === messages.settings.journalPrivacyManage);
      expect(manage).toBeDefined();
      await act(async () => { manage!.click(); });
      const dialog = document.querySelector("[role=dialog]");
      expect(dialog?.textContent).toContain(copy.folderPassword.changeTitle);
      expect(dialog?.textContent).toContain(copy.folderPassword.warning);
      expect(dialog?.textContent).toContain(copy.folderPassword.remove);
      // Changing language while the page and dialog remain mounted updates the visible strings.
      const alternate = language === "en" ? "zh-CN" : "en";
      await act(async () => { await instance.changeLanguage(alternate); });
      expect(host.textContent).toContain(locales[alternate].securitySettings.overview.tip1);
      expect(dialog?.textContent).toContain(locales[alternate].securitySettings.folderPassword.changeTitle);
      if (language === "en") expect(copy.overview.title).toBe("Security guardian");
      if (alternate === "en") {
        expect(host.textContent).not.toMatch(/\p{Script=Han}/u);
        expect(dialog?.textContent).not.toMatch(/\p{Script=Han}/u);
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("has identical keys and interpolation in all five security resource groups", () => {
    const groups = ["overview", "strength", "status", "folderLock", "journalPrivacy", "folderPassword"] as const;
    for (const [lang, messages] of Object.entries(locales)) {
      for (const group of groups) {
        const reference = zhCN.securitySettings[group] as Record<string, string>;
        const translated = messages.securitySettings[group] as Record<string, string>;
        expect(Object.keys(translated)).toEqual(Object.keys(reference));
        for (const key of Object.keys(reference)) {
          expect(translated[key], lang + "." + group + "." + key).toMatch(/\S/);
          expect(translated[key].match(/{{[^}]+}}/g)?.sort() ?? []).toEqual(reference[key].match(/{{[^}]+}}/g)?.sort() ?? []);
        }
      }
    }
  });
});
