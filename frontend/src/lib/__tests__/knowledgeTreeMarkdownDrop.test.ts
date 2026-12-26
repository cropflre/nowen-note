import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";

import {
  findKnowledgeTreeDropRow,
  formatMarkdownImportFailures,
  hasExternalFilePayload,
  isHtmlDropFile,
  isMarkdownDropFile,
  isPptDropFile,
  isSheetDropFile,
  isWordDropFile,
  knowledgeTreeFilesFromDataTransfer,
  markdownDropTitle,
  markdownFilesFromDataTransfer,
  pickMarkdownFiles,
} from "@/lib/knowledgeTreeMarkdownDrop";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("knowledgeTreeMarkdownDrop", () => {
  it("accepts md and markdown files case-insensitively", () => {
    expect(isMarkdownDropFile({ name: "README.md" })).toBe(true);
    expect(isMarkdownDropFile({ name: "说明.MARKDOWN" })).toBe(true);
    expect(isMarkdownDropFile({ name: "notes.md.txt" })).toBe(false);
    expect(isMarkdownDropFile({ name: "archive.zip" })).toBe(false);
  });

  it("accepts docx files but rejects legacy doc files", () => {
    expect(isWordDropFile({ name: "租赁合同.docx" })).toBe(true);
    expect(isWordDropFile({ name: "REPORT.DOCX" })).toBe(true);
    expect(isWordDropFile({ name: "legacy.doc" })).toBe(false);
    expect(isWordDropFile({ name: "document.docx.zip" })).toBe(false);
  });

  it("accepts pptx and sheet (xlsx/csv) files while rejecting legacy binary Office formats", () => {
    expect(isPptDropFile({ name: "产品评审.pptx" })).toBe(true);
    expect(isPptDropFile({ name: "DECK.PPTX" })).toBe(true);
    expect(isPptDropFile({ name: "legacy.ppt" })).toBe(false);
    expect(isSheetDropFile({ name: "预算.xlsx" })).toBe(true);
    expect(isSheetDropFile({ name: "DATA.CSV" })).toBe(true);
    expect(isSheetDropFile({ name: "legacy.xls" })).toBe(false);
  });

  it("derives the note title from the file name", () => {
    expect(markdownDropTitle("产品需求.md")).toBe("产品需求");
    expect(markdownDropTitle("folder\\release.notes.MARKDOWN")).toBe("release.notes");
    expect(markdownDropTitle(".md")).toBe(i18n.t("quickImport.untitledMarkdown"));
  });

  it("detects an external file payload before the drop exposes File objects", () => {
    expect(hasExternalFilePayload({
      types: ["Files"] as unknown as DataTransfer["types"],
      items: [] as unknown as DataTransferItemList,
    })).toBe(true);
    expect(hasExternalFilePayload({
      types: ["text/plain"] as unknown as DataTransfer["types"],
      items: [] as unknown as DataTransferItemList,
    })).toBe(false);
  });

  it("keeps only Markdown files from a mixed drop", () => {
    const files = [
      new File(["# A"], "a.md", { type: "text/markdown" }),
      new File(["hello"], "b.txt", { type: "text/plain" }),
      new File(["# C"], "c.markdown", { type: "text/markdown" }),
    ];
    const selected = markdownFilesFromDataTransfer({
      files: files as unknown as FileList,
    });
    expect(selected.map((file) => file.name)).toEqual(["a.md", "c.markdown"]);
  });

  it("keeps Markdown, DOCX, PPTX and sheet files for knowledge-tree drops", () => {
    const files = [
      new File(["# A"], "a.md", { type: "text/markdown" }),
      new File(["word"], "contract.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
      new File(["ppt"], "roadmap.pptx", {
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }),
      new File(["xlsx"], "budget.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      new File(["a,b\n1,2"], "metrics.csv", { type: "text/csv" }),
      new File(["legacy"], "legacy.doc", { type: "application/msword" }),
      new File(["legacy"], "legacy.ppt", { type: "application/vnd.ms-powerpoint" }),
      new File(["legacy"], "legacy.xls", { type: "application/vnd.ms-excel" }),
      new File(["hello"], "b.txt", { type: "text/plain" }),
    ];

    expect(knowledgeTreeFilesFromDataTransfer({
      files: files as unknown as FileList,
    }).map((file) => file.name)).toEqual(["a.md", "contract.docx", "roadmap.pptx", "budget.xlsx", "metrics.csv"]);
  });

  it("opens a multi-file Markdown picker", async () => {
    let picker: HTMLInputElement | null = null;
    const nativeCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
      const element = nativeCreateElement(tagName);
      if (tagName === "input") picker = element as HTMLInputElement;
      return element;
    }) as typeof document.createElement);
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function click(this: HTMLInputElement) {
      Object.defineProperty(this, "files", {
        configurable: true,
        value: [
          new File(["# A"], "a.md", { type: "text/markdown" }),
          new File(["# B"], "b.markdown", { type: "text/markdown" }),
        ],
      });
      this.onchange?.(new Event("change"));
    });

    const files = await pickMarkdownFiles();
    const pickerElement = picker as unknown as HTMLInputElement;

    expect(pickerElement.accept).toContain(".md");
    expect(pickerElement.accept).toContain(".markdown");
    expect(pickerElement.multiple).toBe(true);
    expect(files.map((file) => file.name)).toEqual(["a.md", "b.markdown"]);
  });

  it("summarizes multiple isolated import failures", () => {
    expect(formatMarkdownImportFailures([
      { name: "损坏.md", reason: "读取失败" },
      { name: "过大.markdown", reason: "文件过大" },
    ])).toBe("损坏.md：读取失败；过大.markdown：文件过大");
  });

  it("resolves a drop row only inside an embedded knowledge tree", () => {
    const tree = document.createElement("section");
    tree.dataset.nowenKnowledgeTree = "embedded";
    const row = document.createElement("div");
    row.dataset.knowledgeTreeNodeId = "folder-1";
    const label = document.createElement("span");
    row.appendChild(label);
    tree.appendChild(row);
    document.body.appendChild(tree);

    expect(findKnowledgeTreeDropRow(label)).toBe(row);

    const unrelated = document.createElement("div");
    unrelated.dataset.knowledgeTreeNodeId = "outside";
    document.body.appendChild(unrelated);
    expect(findKnowledgeTreeDropRow(unrelated)).toBeNull();
  });

  it("imports Markdown ZIP with ../assets relative paths, Windows backslashes, vault-root paths, raw %, and Obsidian embeds while blocking root escapes", async () => {
    const JSZip = (await import("jszip")).default;
    const { api } = await import("@/lib/api");
    const { knowledgeTreeApi } = await import("@/lib/knowledgeTreeApi");
    const { importMarkdownZipFileIntoKnowledgeTree } = await import("@/lib/knowledgeTreeMarkdownDrop");

    let nextAttachment = 1;
    const uploadedFiles: string[] = [];
    let savedContent = "";

    vi.spyOn(knowledgeTreeApi, "create").mockResolvedValue({
      id: "node-1",
      resourceId: "note-1",
      nodeType: "markdown",
    } as never);
    vi.spyOn(knowledgeTreeApi, "remove").mockResolvedValue({} as never);
    vi.spyOn(api.attachments, "upload").mockImplementation(async (_noteId, file) => {
      uploadedFiles.push(file.name);
      const id = `att-${nextAttachment++}`;
      return { id, url: `/api/attachments/${id}` } as never;
    });
    vi.spyOn(api.attachments, "remove").mockResolvedValue({} as never);
    vi.spyOn(api, "getNote").mockResolvedValue({ id: "note-1", version: 1 } as never);
    vi.spyOn(api, "updateNoteConfirmed").mockImplementation(async (_id, patch) => {
      savedContent = String(patch.content || "");
      return { id: "note-1", title: patch.title, content: savedContent } as never;
    });

    const zip = new JSZip();
    zip.file("公众号/文章.md", [
      "# 公众号文章",
      "![图1](../assets/pic 1.png)",
      "![图2](..\\assets\\pic2.png)",
      "![图3](assets/100%_chart.png)",
      "![[pic3.png|300]]",
      "`![[code-example.png]]`",
    ].join("\n"));
    zip.file("assets/pic 1.png", new Uint8Array([137, 80, 78, 71]));
    zip.file("assets/pic2.png", new Uint8Array([137, 80, 78, 71]));
    zip.file("assets/100%_chart.png", new Uint8Array([137, 80, 78, 71]));
    zip.file("assets/pic3.png", new Uint8Array([137, 80, 78, 71]));
    zip.file("assets/code-example.png", new Uint8Array([137, 80, 78, 71]));
    const zipBytes = await zip.generateAsync({ type: "uint8array" });
    const zipFile = new File([zipBytes], "wechat.zip", { type: "application/zip" });

    const result = await importMarkdownZipFileIntoKnowledgeTree(zipFile, null);
    expect(result.failures).toEqual([]);
    expect(result.imported).toHaveLength(1);
    expect(uploadedFiles.sort()).toEqual(["100%_chart.png", "pic 1.png", "pic2.png", "pic3.png"]);
    expect(savedContent).toContain("/api/attachments/att-1");
    expect(savedContent).toContain("/api/attachments/att-4");
    expect(savedContent).toContain("`![[code-example.png]]`");

    // 越界逃逸出 ZIP 根目录的 ../../ 仍必须严格拒绝
    const escapeZip = new JSZip();
    escapeZip.file("公众号/bad.md", "![bad](../../outside.png)");
    const escapeBytes = await escapeZip.generateAsync({ type: "uint8array" });
    const escapeFile = new File([escapeBytes], "escape.zip", { type: "application/zip" });
    await expect(importMarkdownZipFileIntoKnowledgeTree(escapeFile, null)).rejects.toThrow(i18n.t("quickImport.zipOutsideAttachment", { path: "../../outside.png" }));
  });

  it("imports Markdown ZIP with HTML <img> tags, parenthesized filenames, and wrapper root directories", async () => {
    const JSZip = (await import("jszip")).default;
    const { api } = await import("@/lib/api");
    const { knowledgeTreeApi } = await import("@/lib/knowledgeTreeApi");
    const { importMarkdownZipFileIntoKnowledgeTree } = await import("@/lib/knowledgeTreeMarkdownDrop");

    let nextAttachment = 1;
    const uploadedFiles: string[] = [];
    let savedContent = "";

    vi.spyOn(knowledgeTreeApi, "create").mockResolvedValue({
      id: "node-2",
      resourceId: "note-2",
      nodeType: "markdown",
    } as never);
    vi.spyOn(knowledgeTreeApi, "remove").mockResolvedValue({} as never);
    vi.spyOn(api.attachments, "upload").mockImplementation(async (_noteId, file) => {
      uploadedFiles.push(file.name);
      const id = `att-html-${nextAttachment++}`;
      return { id, url: `/api/attachments/${id}` } as never;
    });
    vi.spyOn(api.attachments, "remove").mockResolvedValue({} as never);
    vi.spyOn(api, "getNote").mockResolvedValue({ id: "note-2", version: 1 } as never);
    vi.spyOn(api, "updateNoteConfirmed").mockImplementation(async (_id, patch) => {
      savedContent = String(patch.content || "");
      return { id: "note-2", title: patch.title, content: savedContent } as never;
    });

    const zip = new JSZip();
    zip.file("export/sub/doc.md", [
      "# Typora 导出",
      "![截图](assets/Screenshot (1).png)",
      '<img src="../assets/inline-width.png" width="480" />',
      "```html",
      '<img src="../assets/inline-width.png" />',
      "```",
    ].join("\n"));
    zip.file("export/assets/Screenshot (1).png", new Uint8Array([137, 80, 78, 71]));
    zip.file("export/assets/inline-width.png", new Uint8Array([137, 80, 78, 71]));
    const zipBytes = await zip.generateAsync({ type: "uint8array" });
    const zipFile = new File([zipBytes], "typora.zip", { type: "application/zip" });

    const result = await importMarkdownZipFileIntoKnowledgeTree(zipFile, null);
    expect(result.failures).toEqual([]);
    expect(result.imported).toHaveLength(1);
    expect(uploadedFiles.sort()).toEqual(["Screenshot (1).png", "inline-width.png"]);
    expect(savedContent).toContain("![截图](/api/attachments/att-html-1)");
    expect(savedContent).toContain('<img src="/api/attachments/att-html-2" width="480" />');
    expect(savedContent).toContain('```html\n<img src="../assets/inline-width.png" />');
  });

  describe("HTML files", () => {
    // jsdom 的 File 没有 arrayBuffer()（浏览器、Electron 与 WebView 都有），按 sheetNoteService 测试的做法补上。
    const htmlFile = (html: string, name: string) => {
      const file = new File([html], name, { type: "text/html" });
      Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode(html).buffer });
      return file;
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("accepts .html and .htm files case-insensitively for knowledge-tree drops", () => {
      expect(isHtmlDropFile({ name: "页面.html" })).toBe(true);
      expect(isHtmlDropFile({ name: "SAVED.HTM" })).toBe(true);
      expect(isHtmlDropFile({ name: "page.xhtml" })).toBe(false);
      expect(isHtmlDropFile({ name: "page.html.txt" })).toBe(false);

      const files = [
        new File(["# A"], "a.md", { type: "text/markdown" }),
        new File(["<p>x</p>"], "页面.html", { type: "text/html" }),
        new File(["<p>y</p>"], "OLD.HTM", { type: "text/html" }),
        new File(["hello"], "b.txt", { type: "text/plain" }),
      ];
      expect(knowledgeTreeFilesFromDataTransfer({
        files: files as unknown as FileList,
      }).map((file) => file.name)).toEqual(["a.md", "页面.html", "OLD.HTM"]);
    });

    it("imports an HTML file as a display-only html note that keeps its styles", async () => {
      const { api } = await import("@/lib/api");
      const { knowledgeTreeApi } = await import("@/lib/knowledgeTreeApi");
      const { importHtmlFilesIntoKnowledgeTree } = await import("@/lib/knowledgeTreeMarkdownDrop");

      const create = vi.spyOn(knowledgeTreeApi, "create").mockResolvedValue({
        id: "node-html", resourceId: "note-html", nodeType: "note",
      } as never);
      const remove = vi.spyOn(knowledgeTreeApi, "remove").mockResolvedValue({} as never);
      vi.spyOn(api, "getNote").mockResolvedValue({ id: "note-html", version: 3 } as never);
      const update = vi.spyOn(api, "updateNoteConfirmed").mockImplementation(async (id, patch) => ({ id, ...patch }) as never);

      const page = [
        "<!DOCTYPE html><html><head><title>季度报告</title>",
        "<style>.card{color:#c00}</style><script>alert(1)</script></head>",
        '<body><div class="card" onclick="steal()">正文 <a href="javascript:alert(2)">链接</a></div></body></html>',
      ].join("");
      const result = await importHtmlFilesIntoKnowledgeTree([
        htmlFile(page, "report.html"),
        new File(["# skip"], "skip.md", { type: "text/markdown" }),
      ], "folder-1");

      expect(result.failures).toEqual([]);
      expect(result.imported).toHaveLength(1);
      expect(create).toHaveBeenCalledWith({ parentId: "folder-1", nodeType: "note", title: "季度报告" });
      expect(update).toHaveBeenCalledTimes(1);
      const [noteId, patch] = update.mock.calls[0];
      expect(noteId).toBe("note-html");
      expect(patch).toMatchObject({ title: "季度报告", contentFormat: "html", version: 3, contentText: "正文 链接" });
      expect(patch.content).toMatch(/^<!DOCTYPE html>/);
      expect(patch.content).toContain("<style>.card{color:#c00}</style>");
      expect(patch.content).toContain('class="card"');
      expect(patch.content).not.toMatch(/<script|onclick|javascript:/i);
      expect(remove).not.toHaveBeenCalled();
    });

    for (const committed of [false, true]) {
      it(`recovers an HTML save when the first connection drops (committed: ${committed})`, async () => {
        const { api } = await import("@/lib/api");
        const { knowledgeTreeApi } = await import("@/lib/knowledgeTreeApi");
        const { importHtmlFileIntoKnowledgeTree } = await import("@/lib/knowledgeTreeMarkdownDrop");

        const create = vi.spyOn(knowledgeTreeApi, "create").mockResolvedValue({
          id: "node-html", resourceId: "note-html", nodeType: "note",
        } as never);
        const remove = vi.spyOn(knowledgeTreeApi, "remove").mockResolvedValue({} as never);
        vi.spyOn(api, "getNote").mockResolvedValue({ id: "note-html", version: 1 } as never);
        const confirm = vi.spyOn(api, "getNoteConfirmed");
        const update = vi.spyOn(api, "updateNoteConfirmed").mockImplementation(async (id, patch) => {
          const saved = { id, ...patch, version: 2 } as never;
          if (update.mock.calls.length === 1) {
            if (committed) confirm.mockResolvedValue(saved);
            throw new TypeError("Failed to fetch");
          }
          if (committed) throw Object.assign(new Error("Version conflict"), { status: 409, code: "VERSION_CONFLICT" });
          return saved;
        });

        await expect(importHtmlFileIntoKnowledgeTree(
          htmlFile("<style>p{color:red}</style><p>示例正文</p>", "sample.html"),
          "folder-1",
        )).resolves.toMatchObject({ id: "note-html", version: 2, contentFormat: "html", contentText: "示例正文" });
        expect(create).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledTimes(2);
        expect(update.mock.calls[1]).toEqual(update.mock.calls[0]);
        expect(confirm).toHaveBeenCalledTimes(committed ? 1 : 0);
        expect(remove).not.toHaveBeenCalled();
      });
    }

    it("keeps the note when another writer changed it after a lost HTML save response", async () => {
      const { api } = await import("@/lib/api");
      const { knowledgeTreeApi } = await import("@/lib/knowledgeTreeApi");
      const { importHtmlFileIntoKnowledgeTree } = await import("@/lib/knowledgeTreeMarkdownDrop");
      vi.spyOn(knowledgeTreeApi, "create").mockResolvedValue({
        id: "node-html", resourceId: "note-html", nodeType: "note",
      } as never);
      const remove = vi.spyOn(knowledgeTreeApi, "remove").mockResolvedValue({} as never);
      vi.spyOn(api, "getNote").mockResolvedValue({ id: "note-html", version: 1 } as never);
      vi.spyOn(api, "getNoteConfirmed").mockResolvedValue({
        id: "note-html", version: 2, title: "sample", contentFormat: "html", content: "<p>另一份正文</p>",
      } as never);
      const conflict = Object.assign(new Error("Version conflict"), { status: 409, code: "VERSION_CONFLICT" });
      vi.spyOn(api, "updateNoteConfirmed")
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockRejectedValueOnce(conflict);

      await expect(importHtmlFileIntoKnowledgeTree(
        htmlFile("<p>示例正文</p>", "sample.html"),
        "folder-1",
      )).rejects.toMatchObject({ cause: conflict });
      expect(remove).not.toHaveBeenCalled();
    });

    it("keeps the new HTML note when the server cannot confirm either save attempt", async () => {
      const { api } = await import("@/lib/api");
      const { knowledgeTreeApi } = await import("@/lib/knowledgeTreeApi");
      const { importHtmlFileIntoKnowledgeTree } = await import("@/lib/knowledgeTreeMarkdownDrop");
      const failure = new TypeError("Failed to fetch");
      vi.spyOn(knowledgeTreeApi, "create").mockResolvedValue({
        id: "node-html", resourceId: "note-html", nodeType: "note",
      } as never);
      const remove = vi.spyOn(knowledgeTreeApi, "remove").mockResolvedValue({} as never);
      vi.spyOn(api, "getNote").mockResolvedValue({ id: "note-html", version: 1 } as never);
      const update = vi.spyOn(api, "updateNoteConfirmed").mockRejectedValue(failure);
      vi.spyOn(api, "getNoteConfirmed").mockRejectedValue(failure);

      await expect(importHtmlFileIntoKnowledgeTree(
        htmlFile("<p>示例正文</p>", "sample.html"),
        "folder-1",
      )).rejects.toMatchObject({ cause: failure });
      expect(update).toHaveBeenCalledTimes(2);
      expect(remove).not.toHaveBeenCalled();
    });

    it("removes the created tree node when the HTML save is rejected", async () => {
      const { api } = await import("@/lib/api");
      const { knowledgeTreeApi } = await import("@/lib/knowledgeTreeApi");
      const { importHtmlFileIntoKnowledgeTree } = await import("@/lib/knowledgeTreeMarkdownDrop");

      vi.spyOn(knowledgeTreeApi, "create").mockResolvedValue({
        id: "node-failed", resourceId: "note-failed", nodeType: "note",
      } as never);
      const remove = vi.spyOn(knowledgeTreeApi, "remove").mockResolvedValue({} as never);
      vi.spyOn(api, "getNote").mockResolvedValue({ id: "note-failed", version: 1 } as never);
      vi.spyOn(api, "updateNoteConfirmed").mockRejectedValue(Object.assign(new Error("FORBIDDEN"), { status: 403 }));

      await expect(importHtmlFileIntoKnowledgeTree(
        htmlFile("<p>片段</p>", "fragment.htm"),
        null,
      )).rejects.toThrow("FORBIDDEN");
      expect(remove).toHaveBeenCalledWith("node-failed", "subtree");
    });
  });
});
