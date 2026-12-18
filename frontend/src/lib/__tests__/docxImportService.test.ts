// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import type { Note } from "@/types";
import { api } from "@/lib/api";
import { runManagedDocxImport } from "@/lib/docxImportProgress";
import {
  DOCX_IMPORT_LIMITS,
  getDocxArchiveViolation,
  getDocxFileViolation,
  getImportedNoteIntegrityError,
  getImportedNoteSemanticError,
} from "@/lib/docxImportSafety";
import {
  convertDocxHtmlToTiptap,
  docxHtmlToPlainText,
  extractTitleFromDocxHtml,
  importDocxAsNoteSafe,
  replaceDocxImagePlaceholders,
} from "@/lib/docxImportService";

describe("DOCX import preflight", () => {
  it("rejects unsupported and oversized files before parsing", () => {
    expect(getDocxFileViolation({ name: "legacy.doc", size: 1024 })?.code).toBe("UNSUPPORTED_FILE");
    expect(getDocxFileViolation({
      name: "large.docx",
      size: DOCX_IMPORT_LIMITS.maxFileBytes + 1,
    })?.code).toBe("FILE_TOO_LARGE");
    expect(getDocxFileViolation({ name: "normal.docx", size: 28.5 * 1024 * 1024 })).toBeNull();
  });

  it("accepts DOCX files through 1 GB and rejects files one byte over", () => {
    const oneGiB = 1024 * 1024 * 1024;
    expect(getDocxFileViolation({ name: "large.docx", size: 50 * 1024 * 1024 + 1 })).toBeNull();
    expect(getDocxFileViolation({ name: "limit.docx", size: oneGiB })).toBeNull();
    expect(getDocxFileViolation({ name: "oversized.docx", size: oneGiB + 1 })).toEqual({
      code: "FILE_TOO_LARGE",
      message: "文件过大（1.0 GB），安全上限为 1.0 GB",
    });
  });

  it("rejects ZIP expansion, XML and image abuse with explicit reasons", () => {
    const base = {
      originalBytes: 10 * 1024 * 1024,
      entryCount: 100,
      uncompressedBytes: 50 * 1024 * 1024,
      xmlBytes: 20 * 1024 * 1024,
      imageCount: 20,
      largestImageBytes: 5 * 1024 * 1024,
    };
    expect(getDocxArchiveViolation(base)).toBeNull();
    expect(getDocxArchiveViolation({ ...base, entryCount: DOCX_IMPORT_LIMITS.maxEntries + 1 })?.code)
      .toBe("TOO_MANY_ENTRIES");
    expect(getDocxArchiveViolation({
      ...base,
      uncompressedBytes: DOCX_IMPORT_LIMITS.maxUncompressedBytes + 1,
    })?.code).toBe("UNCOMPRESSED_TOO_LARGE");
    expect(getDocxArchiveViolation({
      ...base,
      largestImageBytes: DOCX_IMPORT_LIMITS.maxSingleImageBytes + 1,
    })?.code).toBe("IMAGE_TOO_LARGE");
  });
});

describe("DOCX import conversion", () => {
  it("extracts a stable title and complete plain text", () => {
    const html = "<h1>季度 报告</h1><p>第一段</p><p>第二段</p>";
    expect(extractTitleFromDocxHtml(html, "fallback")).toBe("季度 报告");
    expect(docxHtmlToPlainText(html)).toBe("季度 报告第一段第二段");
  });

  it("replaces worker image placeholders with attachment URLs and removes Base64-free markers", () => {
    const html = [
      '<p>正文</p>',
      '<img src="nowen-docx-image://docx-image-1" data-docx-image-id="docx-image-1">',
      '<img src="nowen-docx-image://docx-image-2" data-docx-image-id="docx-image-2">',
    ].join("");
    const replaced = replaceDocxImagePlaceholders(html, new Map([
      ["docx-image-1", "/api/attachments/a1"],
      ["docx-image-2", "/api/attachments/a2"],
    ]));
    expect(replaced).toContain('/api/attachments/a1');
    expect(replaced).toContain('/api/attachments/a2');
    expect(replaced).not.toContain("nowen-docx-image://");
    expect(replaced).not.toContain("data-docx-image-id");
  });

  it("fails instead of silently deleting an image whose upload result is missing", () => {
    expect(() => replaceDocxImagePlaceholders(
      '<img src="nowen-docx-image://docx-image-1" data-docx-image-id="docx-image-1">',
      {},
    )).toThrow(/没有对应的附件地址/);
  });

  it("creates explicit Tiptap JSON for headings, tables and lists", () => {
    const content = convertDocxHtmlToTiptap(`
      <h1>费用清单</h1>
      <table><tr><th>内容</th><th>平台</th></tr><tr><td>运费</td><td>货拉拉</td></tr></table>
      <ul><li>保留列表</li></ul>
    `);
    const doc = JSON.parse(content);
    expect(doc.type).toBe("doc");
    expect(content).toContain("费用清单");
    expect(content).toContain("table");
    expect(content).toContain("bulletList");
  });
});

describe("DOCX import persistence verification", () => {
  const normalizedContent = JSON.stringify({
    type: "doc",
    content: [{
      type: "paragraph",
      attrs: { blockId: "server-added" },
      content: [{ type: "text", text: "正文" }],
    }, {
      type: "image",
      attrs: { src: "/api/attachments/a1" },
    }],
  });

  it("accepts backend block-id normalization while requiring text and attachment completeness", () => {
    expect(getImportedNoteSemanticError({
      expectedId: "note-1",
      expectedContentText: "正文",
      expectedContentFormat: "tiptap-json",
      expectedAttachmentUrls: ["/api/attachments/a1"],
      minimumVersion: 2,
      actual: {
        id: "note-1",
        content: normalizedContent,
        contentText: "正文",
        contentFormat: "tiptap-json",
        version: 2,
      },
    })).toBeNull();
  });

  it("detects missing images, truncated text and stale versions", () => {
    expect(getImportedNoteSemanticError({
      expectedId: "note-1",
      expectedContentText: "正文",
      expectedContentFormat: "tiptap-json",
      expectedAttachmentUrls: ["/api/attachments/missing"],
      minimumVersion: 2,
      actual: {
        id: "note-1",
        content: normalizedContent,
        contentText: "正文",
        contentFormat: "tiptap-json",
        version: 2,
      },
    })).toContain("缺少附件引用");

    expect(getImportedNoteSemanticError({
      expectedId: "note-1",
      expectedContentText: "完整正文",
      expectedContentFormat: "tiptap-json",
      expectedAttachmentUrls: [],
      minimumVersion: 2,
      actual: {
        id: "note-1",
        content: normalizedContent,
        contentText: "正文",
        contentFormat: "tiptap-json",
        version: 1,
      },
    })).toContain("版本");
  });

  it("requires the second GET to exactly match the server-confirmed snapshot", () => {
    expect(getImportedNoteIntegrityError({
      expectedId: "note-1",
      expectedContent: normalizedContent,
      expectedContentText: "正文",
      expectedContentFormat: "tiptap-json",
      minimumVersion: 2,
      actual: {
        id: "note-1",
        content: normalizedContent,
        contentText: "正文",
        contentFormat: "tiptap-json",
        version: 2,
      },
    })).toBeNull();

    expect(getImportedNoteIntegrityError({
      expectedId: "note-1",
      expectedContent: normalizedContent,
      expectedContentText: "正文",
      expectedContentFormat: "tiptap-json",
      minimumVersion: 2,
      actual: {
        id: "note-1",
        content: normalizedContent.slice(0, -5),
        contentText: "正文",
        contentFormat: "tiptap-json",
        version: 2,
      },
    })).toContain("刷新后正文");
  });
});

async function makeMinimalDocxFile(text: string): Promise<File> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>${text}</w:t></w:r></w:p>
  </w:body>
</w:document>`,
  );
  const bytes = await zip.generateAsync({ type: "uint8array" });
  const file = new File([bytes], "sample.docx", {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  return file;
}

describe("DOCX import mobile/Harmony local-only resilience", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (window as Window & { Capacitor?: unknown }).Capacitor;
    localStorage.clear();
  });

  it("rejects immediately when no DocxImportCenter listener is mounted instead of hanging", async () => {
    const file = new File([new Uint8Array([1, 2, 3])], "broken.docx");
    await expect(
      runManagedDocxImport(file, async () => {
        throw new Error("模拟失败");
      }),
    ).rejects.toThrow("模拟失败");
  });

  it("imports DOCX via local bridge without hitting HTTP fetch in HarmonyOS device-only mode", async () => {
    (window as Window & { Capacitor?: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => "harmony",
      platform: "harmony",
    };
    const fetchSpy = vi.fn(() => Promise.reject(new Error("local mode must not call fetch")));
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("Worker", undefined);

    const stored = new Map<string, Note>();
    vi.spyOn(api, "createNoteConfirmed").mockImplementation(async (data) => {
      if (!data.id || !data.notebookId) throw new Error("Missing local note identifiers");
      const note: Note = {
        title: "",
        content: "",
        contentText: "",
        trashedAt: null,
        sortOrder: 0,
        ...data,
        id: data.id,
        notebookId: data.notebookId,
        userId: "android-local-user",
        workspaceId: null,
        isPinned: 0,
        isFavorite: 0,
        isLocked: 0,
        isArchived: 0,
        isTrashed: 0,
        version: 1,
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:00.000Z",
      };
      stored.set(note.id, note);
      return note;
    });
    vi.spyOn(api, "updateNoteConfirmed").mockImplementation(async (id, patch) => {
      const current = stored.get(id)!;
      const next = { ...current, ...patch, version: current.version + 1 };
      stored.set(id, next);
      return next;
    });
    vi.spyOn(api, "getNote").mockImplementation(async (id: string) => stored.get(id)!);

    const file = await makeMinimalDocxFile("鸿蒙本地模式导入测试正文");
    const result = await importDocxAsNoteSafe({ notebookId: "nb-local", file });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.note.notebookId).toBe("nb-local");
    expect(result.note.contentText).toContain("鸿蒙本地模式导入测试正文");
    expect(result.note.version).toBe(2);
  });
});
