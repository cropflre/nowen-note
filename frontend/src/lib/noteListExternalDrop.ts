import type { Note } from "@/types";
import type { KnowledgeTreeNode } from "@/lib/knowledgeTreeApi";

export type NoteListDropFileKind = "markdown" | "docx" | "pptx" | "sheet" | "html";

export function classifyNoteListDropFile(fileName: string): NoteListDropFileKind | null {
  const lower = String(fileName || "").trim().toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".txt")) return "markdown";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".pptx")) return "pptx";
  if (lower.endsWith(".xlsx") || lower.endsWith(".csv")) return "sheet";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  return null;
}

export interface NoteListDropImportResult {
  kind: NoteListDropFileKind;
  note?: Note;
  node?: KnowledgeTreeNode;
}

export async function importNoteListDropFile(params: {
  file: File;
  notebookId: string;
  targetParentId: string;
}): Promise<NoteListDropImportResult> {
  const kind = classifyNoteListDropFile(params.file.name);
  if (!kind) {
    throw new Error(`不支持的文件格式：${params.file.name}`);
  }
  if (kind === "docx") {
    const { importDocxAsNote } = await import("@/lib/wordNoteService");
    const { note } = await importDocxAsNote({ notebookId: params.notebookId, file: params.file });
    return { kind, note };
  }
  if (kind === "pptx") {
    const { importPptxAsNote } = await import("@/lib/pptNoteService");
    const { note } = await importPptxAsNote({ parentId: params.targetParentId, file: params.file });
    return { kind, note };
  }
  if (kind === "sheet") {
    const { importSheetFileAsNode } = await import("@/lib/sheetNoteService");
    const node = await importSheetFileAsNode({ parentId: params.targetParentId, file: params.file });
    return { kind, node };
  }
  if (kind === "html") {
    const { importHtmlFileIntoKnowledgeTree } = await import("@/lib/knowledgeTreeMarkdownDrop");
    const note = await importHtmlFileIntoKnowledgeTree(params.file, params.targetParentId);
    return { kind, note };
  }
  const { importMarkdownAsNote } = await import("@/lib/importService");
  const { note } = await importMarkdownAsNote({ notebookId: params.notebookId, file: params.file });
  return { kind, note };
}
