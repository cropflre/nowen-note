import { describe, expect, it } from "vitest";
import {
  replaceMarkdownLocalAssetsSafe,
  resolveLocalAssetFromMap,
  summarizeUnresolvedLocalImages,
} from "../markdownImportImages";
import { markdownToSimpleHtml } from "../importService";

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
});
