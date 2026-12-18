import { describe, expect, it } from "vitest";
import {
  replaceMarkdownLocalAssetsSafe,
  resolveLocalAssetFromMap,
  sniffImageMimeFromBytes,
  summarizeUnresolvedLocalImages,
} from "../markdownImportImages";
import {
  convertToTiptapJson,
  markdownToSimpleHtml,
  readMarkdownFromZipWithMeta,
} from "../importService";

describe("markdownImportImages", () => {
  it("resolves spaces, angle brackets, parentheses, backslashes, relative ../, NFD Chinese, wiki embeds and HTML img without corrupting Markdown", () => {
    const nfdKey = `docs/assets/${"截图.png".normalize("NFD")}`;
    const imageMap: Record<string, string> = {
      "docs/assets/my image.png": "data:image/png;base64,SPACE",
      "docs/assets/Screenshot (1).png": "data:image/png;base64,PAREN",
      "docs/assets/win.avif": "data:image/avif;base64,AVIF",
      "docs/sub/image.png": "data:image/png;base64,SUBIMG",
      "other/image.png": "data:image/png;base64,OTHERIMG",
      [nfdKey]: "data:image/png;base64,NFD",
    };

    const md = [
      "> 这是一段引用 && 保留原样",
      "",
      '![空格](assets/my image.png "标题")',
      "![尖括号](<../assets/my image.png>)",
      "![括号](../assets/Screenshot (1).png)",
      "![反斜杠](..\\assets\\win.avif)",
      "![同目录优先](image.png)",
      "![[截图.png|300]]",
      '<img src="../assets/Screenshot (1).png" width="480" />',
      "",
      "```md",
      "![代码示例不应被替换](assets/my image.png)",
      "![[截图.png]]",
      '<img src="../assets/Screenshot (1).png" />',
      "```",
    ].join("\n");

    const rewritten = replaceMarkdownLocalAssetsSafe(md, imageMap, "docs/sub/note.md");

    // 引用块与特殊字符不得被 DOMParser 破坏
    expect(rewritten).toContain("> 这是一段引用 && 保留原样");
    expect(rewritten).not.toContain("&gt;");
    expect(rewritten).toContain("![空格](data:image/png;base64,SPACE)");
    expect(rewritten).toContain("![尖括号](data:image/png;base64,SPACE)");
    expect(rewritten).toContain("![括号](data:image/png;base64,PAREN)");
    expect(rewritten).toContain("![反斜杠](data:image/avif;base64,AVIF)");
    expect(rewritten).toContain("![同目录优先](data:image/png;base64,SUBIMG)");
    expect(rewritten).toContain("![截图.png](data:image/png;base64,NFD)");
    expect(rewritten).toContain('<img src="data:image/png;base64,PAREN" width="480" />');
    // 代码块内保持原样
    expect(rewritten).toContain("![代码示例不应被替换](assets/my image.png)");
    expect(rewritten).toContain("![[截图.png]]");
  });

  it("matches assets under a single wrapper directory when referenced from root", () => {
    const imageMap = {
      "导出目录/assets/chart.png": "data:image/png;base64,CHART",
    };
    expect(
      resolveLocalAssetFromMap("assets/chart.png", imageMap, "导出目录/子目录/文档.md"),
    ).toBe("data:image/png;base64,CHART");
  });

  it("renders spaced paths, wiki embeds and avif images in markdownToSimpleHtml", () => {
    const html = markdownToSimpleHtml(
      [
        "![图1](assets/my pic (1).png)",
        "",
        "![[diagram.avif|240]]",
      ].join("\n"),
      {
        "assets/my pic (1).png": "data:image/png;base64,PIC1",
        "assets/diagram.avif": "data:image/avif;base64,DIAG",
      },
      "note.md",
    );
    expect(html).toContain('src="data:image/png;base64,PIC1"');
    expect(html).toContain('src="data:image/avif;base64,DIAG"');
  });

  it("summarizes unresolved local images while ignoring remote, inline, and resolved assets", () => {
    const summary = summarizeUnresolvedLocalImages([
      {
        name: "doc.md",
        content: [
          "![ok](assets/found.png)",
          "![missing1](assets/missing-1.png)",
          '<img src="./images/missing-2.jpg" />',
          "![[missing-3.webp|200]]",
          "![remote](https://example.com/a.png)",
          "![data](data:image/png;base64,AAAA)",
          "`![code](assets/ignored.png)`",
        ].join("\n"),
        selected: true,
        source: "md",
        imageMap: {
          "assets/found.png": "data:image/png;base64,OK",
        },
      },
    ]);

    expect(summary.affectedNotes).toBe(1);
    expect(summary.unresolvedCount).toBe(3);
    expect(summary.samplePaths).toEqual([
      "assets/missing-1.png",
      "missing-3.webp",
      "./images/missing-2.jpg",
    ]);
  });

  it("imports Trilium Notes Markdown ZIP with <figure><img>, escaped spaces/parens, jfif, extensionless images, sibling-folder disambiguation, and api/attachments fallback", async () => {
    const JSZip = (await import("jszip")).default;
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7, 8]);
    const otherPngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9]);

    expect(sniffImageMimeFromBytes(pngBytes)).toBe("image/png");
    expect(sniffImageMimeFromBytes(jpgBytes)).toBe("image/jpeg");

    const zip = new JSZip();
    zip.file("!!!meta.json", JSON.stringify({ formatVersion: 2, appVersion: "0.90.0" }));
    zip.file("Root/My Note.md", [
      "# My Note",
      "![图 [1]](My\\ Note/image\\ \\(1\\).jfif)",
      '<figure class="image"><img style="aspect-ratio:800/600;" src="My%20Note/image.png" width="500"></figure>',
      '<img src="My &amp; Note/raw_img">',
      "![internal](api/attachments/z50RceuHXe9J/image/1_image)",
    ].join("\n\n"));
    zip.file("Root/My Note/image (1).jfif", jpgBytes);
    zip.file("Root/My Note/image.png", pngBytes);
    zip.file("Root/My Note/1_image", pngBytes);
    zip.file("Root/My & Note/raw_img", jpgBytes);
    zip.file("Root/Other Note.md", "# Other\n\n![](Other Note/image.png)");
    zip.file("Root/Other Note/image.png", otherPngBytes);

    const zipBytes = await zip.generateAsync({ type: "uint8array" });
    const zipFile = new File([zipBytes], "trilium-export.zip", { type: "application/zip" });

    const { files } = await readMarkdownFromZipWithMeta(zipFile);
    expect(files).toHaveLength(2);

    const myNote = files.find((f) => f.title === "My Note")!;
    expect(myNote).toBeDefined();

    // 验证未解析计数为 0（全部 4 张图都被识别）
    const unresolved = summarizeUnresolvedLocalImages([myNote]);
    expect(unresolved.unresolvedCount).toBe(0);

    // 验证 Markdown 模式替换正确
    const mdOut = replaceMarkdownLocalAssetsSafe(myNote.content, myNote.imageMap, myNote.name);
    expect(mdOut).not.toContain("image (1).jfif");
    expect(mdOut).not.toContain("My%20Note/image.png");
    expect(mdOut).not.toContain("raw_img");
    expect(mdOut).not.toContain("api/attachments/z50RceuHXe9J");
    expect(mdOut).toContain("data:image/jpeg;base64,");
    expect(mdOut).toContain("data:image/png;base64,");

    // 验证富文本 TipTap JSON 模式下 <figure><img> 等全部 4 张图片都能保留（不被 schema 吞掉）
    const tiptapJsonStr = convertToTiptapJson(myNote);
    const parsed = JSON.parse(tiptapJsonStr);
    const imgSrcs: string[] = [];
    const walk = (node: import("@tiptap/core").JSONContent) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "image" && typeof node.attrs?.src === "string") imgSrcs.push(node.attrs.src);
      if (Array.isArray(node.content)) node.content.forEach(walk);
    };
    walk(parsed);
    expect(imgSrcs).toHaveLength(4);
    expect(imgSrcs.every((src) => src.startsWith("data:image/"))).toBe(true);
  });
});
