import { describe, expect, it } from "vitest";
import { FileCode, FileSpreadsheet, FileText, FileType2, Presentation, Table2 } from "lucide-react";
import { NOTE_VISUAL_META, resolveNoteVisualKind } from "@/lib/noteTypeIcon";

describe("noteTypeIcon", () => {
  it("maps imported HTML notes and WeChat HTML articles to the rose HTML icon", () => {
    const importedHtml = resolveNoteVisualKind({ nodeType: "note", contentFormat: "html" });
    const wechatArticle = resolveNoteVisualKind({ contentFormat: "html" });

    expect(importedHtml).toBe("html");
    expect(wechatArticle).toBe("html");
    expect(NOTE_VISUAL_META.html.Icon).toBe(FileCode);
    expect(NOTE_VISUAL_META.html.className).toContain("text-rose-500");
  });

  it("maps every document format consistently across knowledge tree nodes and note list items", () => {
    expect(resolveNoteVisualKind({ noteType: "excel", contentFormat: "tiptap-json" })).toBe("excel");
    expect(resolveNoteVisualKind({ noteType: "sheet", contentFormat: "tiptap-json" })).toBe("sheet");
    expect(resolveNoteVisualKind({ noteType: "word", contentFormat: "tiptap-json" })).toBe("word");
    expect(resolveNoteVisualKind({ noteType: "ppt", contentFormat: "html" })).toBe("ppt");
    // 1.6.6 及更早的服务器同步后会把演示文稿记成普通笔记。
    expect(resolveNoteVisualKind({ noteType: "normal", contentFormat: "ppt-json" })).toBe("ppt");
    expect(resolveNoteVisualKind({ nodeType: "markdown" })).toBe("markdown");
    expect(resolveNoteVisualKind({ contentFormat: "markdown" })).toBe("markdown");
    expect(resolveNoteVisualKind({ nodeType: "note", contentFormat: "tiptap-json" })).toBe("richtext");
    expect(resolveNoteVisualKind({ contentFormat: "plaintext" })).toBe("richtext");

    expect(NOTE_VISUAL_META.excel.Icon).toBe(FileSpreadsheet);
    expect(NOTE_VISUAL_META.sheet.Icon).toBe(Table2);
    expect(NOTE_VISUAL_META.word.Icon).toBe(FileType2);
    expect(NOTE_VISUAL_META.ppt.Icon).toBe(Presentation);
    expect(NOTE_VISUAL_META.markdown.Icon).toBe(FileCode);
    expect(NOTE_VISUAL_META.markdown.className).toContain("text-emerald-500");
    expect(NOTE_VISUAL_META.richtext.Icon).toBe(FileText);
  });
});
