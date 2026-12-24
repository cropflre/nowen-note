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
import { CalendarExportTargetSettings } from "../CalendarExportTargetSettings";
import TaskDescriptionRichEditor from "../TaskDescriptionRichEditor";

const locales = { "zh-CN": zhCN, "zh-TW": zhTW, en, ja, ko };
const mocks = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), test: vi.fn(), exportNow: vi.fn(), save: vi.fn(), upload: vi.fn() }));
vi.mock("@/lib/api", () => ({ api: { calendarExportTargets: mocks, taskCalendarFeed: { get: async () => ({ feed: { id: "mock-feed" } }) } } }));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/components/ui/confirm", () => ({ confirm: vi.fn() }));
vi.mock("@/lib/taskAttachmentClient", () => ({ uploadTaskAttachment: mocks.upload, resolveTaskAttachmentMarkdownForEditor: (s: string) => s, stabilizeTaskAttachmentMarkdown: (s: string) => s }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function render(component: React.ReactElement) {
  const instance = createInstance();
  await instance.use(initReactI18next).init({
    lng: "zh-CN", fallbackLng: false, interpolation: { escapeValue: false },
    resources: Object.fromEntries(Object.entries(locales).map(([key, translation]) => [key, { translation }])),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<I18nextProvider i18n={instance}>{component}</I18nextProvider>));
  return { instance, host, close: async () => { await act(async () => root.unmount()); host.remove(); } };
}

describe("task settings i18n", () => {
  it.each(Object.entries(locales))("localizes calendar mirror export and its add form in %s", async (language, messages) => {
    mocks.list.mockResolvedValue({ targets: [] });
    const { instance, host, close } = await render(<CalendarExportTargetSettings />);
    try {
      await act(async () => { await instance.changeLanguage(language); });
      await act(async () => host.querySelector("button")!.click());
      const expected = messages.calendarExportTarget;
      for (const label of [expected.mirror, expected.add, expected.desc, expected.empty, expected.emptyHint, expected.hint]) expect(host.textContent).toContain(label);
      const add = Array.from(host.querySelectorAll("button")).find(b => b.textContent === expected.add)!;
      await act(async () => add.click());
      for (const label of [expected.addTarget, expected.security, expected.pathStyle, expected.enabled, expected.name, expected.save === expected.create ? expected.save : expected.create]) expect(host.textContent).toContain(label);
      expect(host.querySelector('input[placeholder="' + expected.namePlaceholder + '"]')).toBeTruthy();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.delete).not.toHaveBeenCalled();
      expect(mocks.test).not.toHaveBeenCalled();
      expect(mocks.exportNow).not.toHaveBeenCalled();
      if (language === "en" || language === "ko") expect(host.textContent).not.toMatch(/[\p{Script=Han}]/u);
    } finally { await close(); }
  });

  it.each(Object.entries(locales))("localizes the real Tiptap task toolbar and leaves draft unchanged in %s", async (language, messages) => {
    const { instance, host, close } = await render(<TaskDescriptionRichEditor taskId="mock-task" value="Original draft" placeholder="Draft" onSave={mocks.save} />);
    try {
      await act(async () => { await instance.changeLanguage(language); });
      const expected = messages.taskDescriptionEditor;
      for (const key of ["heading1", "heading2", "heading3", "bold", "italic", "strike", "inlineCode", "bulletList", "orderedList", "taskList", "quote", "codeBlock", "link", "table", "image", "attachment", "undo", "redo"] as const) {
        expect(Array.from(host.querySelectorAll("button")).some(button => button.getAttribute("aria-label") === expected[key])).toBe(true);
      }
      expect(host.textContent).toContain(expected.hint);
      expect(host.textContent).toContain("Original draft");
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.upload).not.toHaveBeenCalled();
    } finally { await close(); }
  });
});
