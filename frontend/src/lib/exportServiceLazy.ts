/** 笔记导出（含 ZIP 打包）只在用户点导出时下载。菜单和编辑器从这里引用，避免它随首页一起下载。 */
import i18n from "i18next";
import type * as ExportService from "./exportService";

const load = () => import("./exportService").catch((error: unknown) => {
  console.error("[export] 导出模块下载失败", error);
  throw new Error(i18n.t("extensionCenter.error.network"));
});

export const exportNotebook: typeof ExportService.exportNotebook = async (...args) => (await load()).exportNotebook(...args);
export const exportSingleNote: typeof ExportService.exportSingleNote = async (...args) => (await load()).exportSingleNote(...args);
export const exportSingleNoteAsHtml: typeof ExportService.exportSingleNoteAsHtml = async (...args) => (await load()).exportSingleNoteAsHtml(...args);
export const exportSingleNoteAsImage: typeof ExportService.exportSingleNoteAsImage = async (...args) => (await load()).exportSingleNoteAsImage(...args);
export const exportSingleNoteAsPDF: typeof ExportService.exportSingleNoteAsPDF = async (...args) => (await load()).exportSingleNoteAsPDF(...args);
export const exportNoteAsImage: typeof ExportService.exportNoteAsImage = async (...args) => (await load()).exportNoteAsImage(...args);
export const printNote: typeof ExportService.printNote = async (...args) => (await load()).printNote(...args);
