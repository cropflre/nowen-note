import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, it, expect, vi } from "vitest";
import i18n from "@/i18n";
import SheetEditor from "@/components/SheetEditor";
import ExcelEditor from "@/components/ExcelEditor";
import { localizeSheetMessage } from "@/lib/sheetEditorLocalization";

const fixture = vi.hoisted(() => {
  const data = { id: "book", sheetOrder: ["s"], sheets: { s: { name: "原始工作表", cellData: { 0: { 0: { v: "中文数据", f: "=1+1" } } } } } };
  const workbook = { save: vi.fn(() => data), getId: () => "book" };
  const api = {
    createWorkbook: vi.fn(() => workbook), getActiveWorkbook: () => workbook,
    addEvent: vi.fn(() => ({ dispose: vi.fn() })), Event: { CommandExecuted: "command" },
    loadLocales: vi.fn(), setLocale: vi.fn(),
  };
  return {
    data, workbook, api, createUniver: vi.fn<[config: unknown], unknown>(() => ({ univer: { dispose: vi.fn() }, univerAPI: api })),
    sheetData: { rows: [{ id: "r", height: 32 }], columns: [{ id: "c", title: "原始标题", type: "text", align: "left", width: 100 }], cells: { "r:c": "中文数据" } },
    getSheet: vi.fn(), saveSheet: vi.fn(), getExcel: vi.fn(), saveExcel: vi.fn(),
  };
});
vi.mock("@/lib/sheetApi", () => ({ getSheet: fixture.getSheet, saveSheet: fixture.saveSheet }));
vi.mock("@/lib/excelApi", () => ({ getExcelDocument: fixture.getExcel, saveExcelDocument: fixture.saveExcel }));
vi.mock("@univerjs/presets", () => ({ createUniver: fixture.createUniver, mergeLocales: (v: unknown) => v, LocaleType: {}, defaultTheme: {} }));
vi.mock("@univerjs/preset-sheets-core", () => ({ UniverSheetsCorePreset: () => ({}) }));
vi.mock("@univerjs/preset-sheets-core/locales/zh-CN", () => ({ default: {} }));
vi.mock("@univerjs/preset-sheets-core/locales/zh-TW", () => ({ default: {} }));
vi.mock("@univerjs/preset-sheets-core/locales/en-US", () => ({ default: {} }));
vi.mock("@univerjs/preset-sheets-core/locales/ja-JP", () => ({ default: {} }));
vi.mock("@univerjs/preset-sheets-core/locales/ko-KR", () => ({ default: {} }));
vi.mock("@univerjs/preset-sheets-core/lib/index.css", () => ({}));
vi.mock("@/components/agent/EditorAgentPanel", () => ({ default: () => null }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const languages = [
  ["zh-CN", "zhCN", "新增行", "导入 XLSX"],
  ["zh-TW", "zhTW", "新增列", "匯入 XLSX"],
  ["en", "enUS", "Add row", "Import XLSX"],
  ["ja", "jaJP", "行を追加", "XLSX をインポート"],
  ["ko", "koKR", "행 추가", "XLSX 가져오기"],
] as const;

async function settle(assertion: () => void) {
  await vi.waitFor(assertion, { timeout: 3000, interval: 20 });
}

describe("spreadsheet editor UI language", () => {
  it("localizes known diagnostics without translating sheet names or unknown server text", async () => {
    await i18n.changeLanguage("en");
    const t = (key: string, options?: Record<string, string | number>) => i18n.t(key, options);
    expect(localizeSheetMessage("条件格式", t)).toBe("Conditional formatting");
    expect(localizeSheetMessage("非数据工作表「原始标题」", t)).toBe("Non-data worksheet “原始标题”");
    expect(localizeSheetMessage("工作表「原始标题」超过 100 行或 50 列", t)).toBe("Worksheet “原始标题” exceeds 100 rows or 50 columns");
    expect(localizeSheetMessage("自定义服务器错误", t)).toBe("自定义服务器错误");
  });
  it("switches SheetEditor and real SheetGrid in-place without translating data or saving", async () => {
    fixture.getSheet.mockResolvedValue({ title: "原始笔记名", data: fixture.sheetData, canEdit: true, updatedAt: "2026-01-01" });
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => { await i18n.changeLanguage("zh-CN"); root.render(<SheetEditor noteId="sheet" />); });
      await settle(() => expect(host.querySelector("[data-sheet-editor]")).not.toBeNull());
      const input = host.querySelector<HTMLInputElement>('input[value="中文数据"]');
      expect(input).not.toBeNull();
      for (const [language,, addRow, importXlsx] of languages) {
        await act(async () => { await i18n.changeLanguage(language); });
        expect(host.textContent).toContain(addRow);
        expect(host.textContent).toContain(importXlsx);
        expect(host.textContent).toContain("原始笔记名");
        expect(host.textContent).toContain("原始标题");
        expect(host.querySelector('input[value="中文数据"]')).toBe(input);
      }
      expect(fixture.getSheet).toHaveBeenCalledTimes(1);
      expect(fixture.saveSheet).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

  it("switches Excel UI and Univer locale without re-creating workbooks or changing formula snapshots", async () => {
    fixture.getExcel.mockResolvedValue({ title: "原始 Excel 名称", data: fixture.data, canEdit: true, updatedAt: "2026-01-01", revision: 1 });
    const original = structuredClone(fixture.data);
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => { await i18n.changeLanguage("en"); root.render(<ExcelEditor noteId="excel" />); });
      await settle(() => expect(fixture.api.createWorkbook).toHaveBeenCalledTimes(1));
      expect(fixture.createUniver.mock.calls[0][0]).toMatchObject({ locale: "enUS" });
      for (const [language, locale,, importXlsx] of languages) {
        await act(async () => { await i18n.changeLanguage(language); });
        await settle(() => expect(fixture.api.setLocale).toHaveBeenLastCalledWith(locale));
        expect(host.textContent).toContain(importXlsx);
        expect(host.textContent).toContain("原始 Excel 名称");
      }
      expect(fixture.getExcel).toHaveBeenCalledTimes(1);
      expect(fixture.api.createWorkbook).toHaveBeenCalledTimes(1);
      expect(fixture.api.createWorkbook).toHaveBeenCalledWith(original);
      expect(fixture.data).toEqual(original);
      expect(fixture.saveExcel).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); host.remove(); }
  });
});
