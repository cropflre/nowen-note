import { describe, expect, it, vi } from "vitest";
import { classifyNoteListDropFile, importNoteListDropFile } from "@/lib/noteListExternalDrop";

const mocks = vi.hoisted(() => ({
  importDocxAsNote: vi.fn(),
  importPptxAsNote: vi.fn(),
  importSheetFileAsNode: vi.fn(),
  importHtmlFileIntoKnowledgeTree: vi.fn(),
  importMarkdownAsNote: vi.fn(),
}));

vi.mock("@/lib/wordNoteService", () => ({ importDocxAsNote: mocks.importDocxAsNote }));
vi.mock("@/lib/pptNoteService", () => ({ importPptxAsNote: mocks.importPptxAsNote }));
vi.mock("@/lib/sheetNoteService", () => ({ importSheetFileAsNode: mocks.importSheetFileAsNode }));
vi.mock("@/lib/knowledgeTreeMarkdownDrop", () => ({
  importHtmlFileIntoKnowledgeTree: mocks.importHtmlFileIntoKnowledgeTree,
}));
vi.mock("@/lib/importService", () => ({ importMarkdownAsNote: mocks.importMarkdownAsNote }));

describe("noteListExternalDrop", () => {
  it("classifies supported extensions and rejects unsupported legacy binary formats", () => {
    expect(classifyNoteListDropFile("notes.md")).toBe("markdown");
    expect(classifyNoteListDropFile("README.MARKDOWN")).toBe("markdown");
    expect(classifyNoteListDropFile("plain.txt")).toBe("markdown");
    expect(classifyNoteListDropFile("report.docx")).toBe("docx");
    expect(classifyNoteListDropFile("slides.pptx")).toBe("pptx");
    expect(classifyNoteListDropFile("budget.xlsx")).toBe("sheet");
    expect(classifyNoteListDropFile("table.csv")).toBe("sheet");
    expect(classifyNoteListDropFile("page.html")).toBe("html");
    expect(classifyNoteListDropFile("clip.htm")).toBe("html");

    expect(classifyNoteListDropFile("legacy.ppt")).toBeNull();
    expect(classifyNoteListDropFile("legacy.xls")).toBeNull();
    expect(classifyNoteListDropFile("archive.zip")).toBeNull();
  });

  it("routes html, pptx, and xlsx drops to their canonical importers", async () => {
    const htmlNote = { id: "n-html", title: "Page" };
    const pptNote = { id: "n-ppt", title: "Deck" };
    const sheetNode = { id: "sheet:s1", title: "Budget" };
    mocks.importHtmlFileIntoKnowledgeTree.mockResolvedValueOnce(htmlNote);
    mocks.importPptxAsNote.mockResolvedValueOnce({ note: pptNote });
    mocks.importSheetFileAsNode.mockResolvedValueOnce(sheetNode);

    const htmlFile = new File(["<h1>Hi</h1>"], "page.html", { type: "text/html" });
    const pptxFile = new File(["pptx"], "deck.pptx");
    const xlsxFile = new File(["xlsx"], "budget.xlsx");

    expect(await importNoteListDropFile({ file: htmlFile, notebookId: "nb-1", targetParentId: "folder:1" }))
      .toEqual({ kind: "html", note: htmlNote });
    expect(mocks.importHtmlFileIntoKnowledgeTree).toHaveBeenCalledWith(htmlFile, "folder:1");

    expect(await importNoteListDropFile({ file: pptxFile, notebookId: "nb-1", targetParentId: "folder:1" }))
      .toEqual({ kind: "pptx", note: pptNote });
    expect(mocks.importPptxAsNote).toHaveBeenCalledWith({ parentId: "folder:1", file: pptxFile });

    expect(await importNoteListDropFile({ file: xlsxFile, notebookId: "nb-1", targetParentId: "folder:1" }))
      .toEqual({ kind: "sheet", node: sheetNode });
    expect(mocks.importSheetFileAsNode).toHaveBeenCalledWith({ parentId: "folder:1", file: xlsxFile });
  });
});
