// lib/pptNoteService.ts —— PPT 演示文稿导入与 .pptx 导出服务

import i18n from "i18next";
import { api, getBaseUrl, resolveAttachmentUrl } from "./api";
import { saveGeneratedFile, type ExportResult } from "./generatedFileDownload";
import { knowledgeTreeApi } from "./knowledgeTreeApi";
import {
  createPptx,
  extractPptPlainText,
  parsePptDeckJson,
  parsePptx,
  serializePptDeckJson,
  type PptDeckIR,
} from "@/office";
import type { Note } from "@/types";

export function pickPptxFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation";
    let settled = false;
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener("change", () => finish(input.files?.[0] || null));
    input.addEventListener("cancel", () => finish(null));
    input.style.display = "none";
    document.body.appendChild(input);
    input.click();
  });
}

/** 直接建在选定的位置：手机上新建的笔记服务器还没有，先建到别的目录就移不过来。 */
export async function importPptxAsNote(params: {
  parentId: string | null;
  file: File;
}): Promise<{ note: Note; deck: PptDeckIR }> {
  const deck = await parsePptx(params.file);
  const rawName = params.file.name.replace(/\.pptx$/i, "").trim();
  const title = rawName || deck.slides[0]?.title?.trim() || "导入的 PPT 演示文稿";
  const content = serializePptDeckJson(deck);
  const contentText = extractPptPlainText(deck);
  const node = await knowledgeTreeApi.create({ parentId: params.parentId, nodeType: "ppt", title });
  try {
    const { version } = await api.getNote(node.resourceId);
    const note = await api.updateNoteConfirmed(node.resourceId, { title, content, contentText, contentFormat: "ppt-json", version });
    return { note, deck };
  } catch (error) {
    await knowledgeTreeApi.remove(node.id, "subtree").catch(() => undefined);
    throw error;
  }
}

async function resolveAttachmentImage(url: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  try {
    const token = typeof localStorage !== "undefined" ? localStorage.getItem("nowen-token") || "" : "";
    const resolvedUrl = resolveAttachmentUrl(url);
    const headers: Record<string, string> = {};
    if (token && resolvedUrl.startsWith(getBaseUrl())) {
      headers.Authorization = `Bearer ${token}`;
    }
    const resp = await fetch(resolvedUrl, { headers });
    if (!resp.ok) return null;
    const mime = resp.headers.get("content-type") || "image/png";
    const buf = await resp.arrayBuffer();
    return { bytes: new Uint8Array(buf), mime };
  } catch {
    return null;
  }
}

/** 菜单里导出整篇演示文稿。 */
export async function exportPptNote(noteId: string): Promise<ExportResult> {
  const note = await api.getNote(noteId);
  const title = note.title || i18n.t("knowledgeTreeMenu.untitledPresentation");
  return exportPptDeckToFile(parsePptDeckJson(note.content, title), title);
}

export async function exportPptDeckToFile(deck: PptDeckIR, title: string): Promise<ExportResult> {
  const bytes = await createPptx(deck, { resolveImage: resolveAttachmentImage });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], {
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });
  const safeName = (title || "演示文稿")
    .replace(/[\\/:*?"<>|]+/g, "_")
    .trim() || "演示文稿";
  const filename = safeName.toLowerCase().endsWith(".pptx") ? safeName : `${safeName}.pptx`;
  return saveGeneratedFile(blob, filename);
}
