import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import zhCN from "../../../i18n/locales/zh-CN.json";
import zhTW from "../../../i18n/locales/zh-TW.json";
import en from "../../../i18n/locales/en.json";
import ja from "../../../i18n/locales/ja.json";
import ko from "../../../i18n/locales/ko.json";
import TaskQuickCaptureBridge from "../TaskQuickCaptureBridge";

const locales = { "zh-CN": zhCN, "zh-TW": zhTW, en, ja, ko };
const mocks = vi.hoisted(() => ({ capture: vi.fn(), reminder: vi.fn(), changed: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { createTaskReminder: mocks.reminder } }));
vi.mock("@/lib/taskInboxApi", () => ({ captureTaskToInbox: mocks.capture, publishTaskInboxChanged: mocks.changed }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("quick capture localization", () => {
  it.each(Object.entries(locales))("switches to %s without rewriting source or saving a task", async (language, messages) => {
    const instance = createInstance();
    await instance.use(initReactI18next).init({ lng: "zh-CN", fallbackLng: false, resources: Object.fromEntries(Object.entries(locales).map(([key, translation]) => [key, { translation }])), interpolation: { escapeValue: false } });
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<I18nextProvider i18n={instance}><TaskQuickCaptureBridge /></I18nextProvider>));
      await act(async () => window.dispatchEvent(new CustomEvent("nowen:open-task-capture", { detail: { text: "Original excerpt", sourceType: "note", sourceTitle: "Original source" } })));
      await act(async () => { await instance.changeLanguage(language); });
      const expected = messages.taskUiAudit;
      expect(document.body.textContent).toContain(expected.captureTitle);
      expect(document.body.textContent).toContain(expected.captureSubtitle);
      expect(document.body.textContent).toContain(expected.captureSave);
      expect(document.body.textContent).toContain("Original source");
      expect(Array.from(document.body.querySelectorAll("input")).some(input => input.value === "Original excerpt")).toBe(true);
      expect(mocks.capture).not.toHaveBeenCalled();
      expect(mocks.reminder).not.toHaveBeenCalled();
      expect(mocks.changed).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
