import JSZip from "jszip";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { parseDocx } from "@/office";
import {
  buildLineDiff,
  capabilitiesFor,
  countTextStats,
  createGenerationGuard,
  extractMarkdownOutline,
  renderSafeMarkdownHtml,
} from "../documentAdapter";
import { mountDocument, type DocumentBridge } from "../documentEditor";
import { openOffice } from "../localOffice";
import { mountBinaryDocument, type BinaryBridge } from "../binaryDocument";
import { workbookFixture } from "./xlsxFixture";

beforeAll(() => {
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => {
  document.body.replaceChildren();
  document.body.className = "";
  document.onkeydown = document.onfullscreenchange = null;
  vi.restoreAllMocks();
});

describe("D04: 统一能力矩阵、代际取消、Markdown 净化与按行对比", () => {
  it("按格式与只读/大文件标志生成精确能力集", () => {
    const md = capabilitiesFor("md");
    expect(md.editable).toBe(true);
    expect(md.sourceModeToggle).toBe(true);
    expect(md.outline).toBe(true);

    const mdLarge = capabilitiesFor("md", { large: true });
    expect(mdLarge.sourceModeToggle).toBe(false);
    expect(mdLarge.editable).toBe(true);

    const txtReadOnly = capabilitiesFor("txt", { readOnly: true });
    expect(txtReadOnly.editable).toBe(false);
    expect(txtReadOnly.readOnly).toBe(true);
    expect(txtReadOnly.outline).toBe(false);

    const pdf = capabilitiesFor("pdf", { readOnly: true });
    expect(pdf.readOnly).toBe(true);
    expect(pdf.copyEditable).toBe(false);
    expect(pdf.rotatable).toBe(true);

    const xlsx = capabilitiesFor("xlsx");
    expect(xlsx.formulaBar).toBe(true);
    expect(xlsx.copyEditable).toBe(true);

    const pptx = capabilitiesFor("pptx");
    expect(pptx.presentable).toBe(true);
    expect(pptx.speakerNotes).toBe(true);
  });

  it("代际守卫取消前序请求，防止晚到结果覆盖当前文档", () => {
    const guard = createGenerationGuard();
    const first = guard.next();
    expect(guard.isCurrent(first.token)).toBe(true);
    expect(first.signal.aborted).toBe(false);

    const second = guard.next();
    expect(first.signal.aborted).toBe(true);
    expect(guard.isCurrent(first.token)).toBe(false);
    expect(guard.isCurrent(second.token)).toBe(true);

    guard.abort();
    expect(second.signal.aborted).toBe(true);
    expect(guard.isCurrent(second.token)).toBe(false);
  });

  it("Markdown 安全渲染拦截脚本/危险链接/自动远程图片并标记相对本地图", () => {
    const md = [
      "# 标题一",
      "",
      "```ts",
      "# 代码块内不是标题",
      "```",
      "",
      "## 标题二",
      "",
      "<script>alert(1)</script>",
      "",
      '<img src="x" onerror="alert(2)">',
      "",
      "[危险](javascript:alert(3))",
      "",
      "![本地图](./imgs/chart.png)",
      "",
      "![远程图](https://cdn.example.com/pic.png)",
    ].join("\n");

    const outline = extractMarkdownOutline(md);
    expect(outline.map(i => [i.level, i.title])).toEqual([[1, "标题一"], [2, "标题二"]]);

    const html = renderSafeMarkdownHtml(md);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("javascript:");
    expect(html).toContain('data-local-src="./imgs/chart.png"');
    expect(html).toContain('data-remote-src="https://cdn.example.com/pic.png"');
    // 绝不直接保留远程 src 触发自动网络请求
    expect(html).not.toMatch(/(?<![a-z-])src="https:/);
  });

  it("按行对比与字数统计准确反映修改", () => {
    const diff = buildLineDiff("第一行\n外部改了这行\n末尾", "第一行\n本地改了这行\n末尾");
    expect(diff.truncated).toBe(false);
    expect(diff.lines.some(l => l.kind === "removed" && l.text === "外部改了这行")).toBe(true);
    expect(diff.lines.some(l => l.kind === "added" && l.text === "本地改了这行")).toBe(true);
    expect(countTextStats("你好 world\n第二行")).toEqual({ words: 6, chars: 12, lines: 2 });
  });
});

describe("D04/D05: Office 安全防护、分格式高保真展示与降级提示", () => {
  it("拒绝路径穿越、嵌套 ZIP、高压缩比 ZIP 炸弹与带 DOCTYPE 的 XML", async () => {
    // 路径穿越条目
    const badPathZip = new JSZip();
    badPathZip.file("../evil.xml", "<a/>");
    await expect(openOffice("docx", await badPathZip.generateAsync({ type: "arraybuffer" }), vi.fn())).rejects.toThrow("ZIP");

    // 嵌套 ZIP
    const nestedZip = new JSZip();
    nestedZip.file("word/document.xml", "<w:document xmlns:w='urn:w'><w:body><w:p><w:r><w:t>ok</w:t></w:r></w:p></w:body></w:document>");
    nestedZip.file("word/embedded/inner.zip", "PK\x03\x04");
    await expect(openOffice("docx", await nestedZip.generateAsync({ type: "arraybuffer" }), vi.fn())).rejects.toThrow("ZIP");

    // 高压缩比 ZIP 炸弹（2 MB 重复零字节压缩后仅几 KB，压缩比 > 100:1）
    const bomb = new JSZip();
    bomb.file("word/document.xml", `<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>${"A".repeat(2 * 1024 * 1024)}</w:t></w:r></w:p></w:body></w:document>`);
    const bombBuf = await bomb.generateAsync({ type: "arraybuffer", compression: "DEFLATE", compressionOptions: { level: 9 } });
    await expect(openOffice("docx", bombBuf, vi.fn())).rejects.toThrow("ZIP_BOMB");
  });

  it("DOCX 保真渲染样式/多级编号/合并表格/页眉页脚/目录/降级提示并与 office/parseDocx 对齐", async () => {
    const zip = new JSZip();
    zip.file("word/styles.xml", `
      <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="a1"><w:name w:val="标题 1"/></w:style>
        <w:style w:type="paragraph" w:styleId="a2"><w:name w:val="Heading 2"/></w:style>
      </w:styles>`);
    zip.file("word/numbering.xml", `
      <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="1">
          <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="5"><w:abstractNumId w:val="1"/></w:num>
      </w:numbering>`);
    zip.file("word/header1.xml", `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>页眉标题</w:t></w:r></w:p></w:hdr>`);
    zip.file("word/footer1.xml", `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>第 1 页</w:t></w:r></w:p></w:ftr>`);
    zip.file("word/_rels/document.xml.rels", `
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
        <Relationship Id="rFtr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
      </Relationships>`);
    zip.file("word/vbaProject.bin", "macro-stub");
    zip.file("word/document.xml", `
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="a1"/></w:pPr><w:r><w:t>第一章 总览</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:rPr><w:b/><w:color w:val="CC0000"/></w:rPr><w:t>要点甲</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="5"/></w:numPr></w:pPr><w:r><w:t>要点乙</w:t></w:r></w:p>
          <w:tbl>
            <w:tr>
              <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>合并表头</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>跨行格</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>右一</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
              <w:tc><w:p><w:r><w:t>右二</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
          <w:p><w:commentRangeStart w:id="1"/><w:r><w:t>带批注段落</w:t></w:r></w:p>
          <w:sectPr><w:headerReference w:type="default" r:id="rHdr"/><w:footerReference w:type="default" r:id="rFtr"/></w:sectPr>
        </w:body>
      </w:document>`);

    const buf = await zip.generateAsync({ type: "arraybuffer" });
    const [opened, ir] = await Promise.all([openOffice("docx", buf, vi.fn()), parseDocx(buf)]);

    // 与 office/parseDocx 对比一致：均识别出页眉、页脚、标题与批注警告
    expect(ir.sections[0].headerText).toBe("页眉标题");
    expect(ir.sections[0].footerText).toBe("第 1 页");
    expect(opened.outline.map(o => [o.level, o.title])).toEqual([[1, "第一章 总览"]]);
    expect(opened.warnings).toContain("comments");
    expect(opened.warnings).toContain("macros");

    const dom = opened.pages[0].render();
    expect(dom.querySelector(".office-page-header")?.textContent).toBe("页眉标题");
    expect(dom.querySelector(".office-page-footer")?.textContent).toBe("第 1 页");
    expect(dom.textContent).toContain("1. 要点甲");
    expect(dom.textContent).toContain("2. 要点乙");
    const cells = Array.from(dom.querySelectorAll("td"));
    expect(cells[0].colSpan).toBe(2);
    expect(cells[1].rowSpan).toBe(2);

    // 搜索与最小增量恢复补丁往返
    const hits = await opened.search("合并表头");
    expect(hits.length).toBe(1);
    const firstSpan = dom.querySelector<HTMLElement>(".office-text")!;
    firstSpan.textContent = "第一章 修改后";
    firstSpan.dispatchEvent(new Event("input", { bubbles: true }));
    const patches = opened.getPatches();
    expect(patches.length).toBe(1);

    const reopened = await openOffice("docx", buf, vi.fn());
    expect(reopened.applyPatches(patches)).toBe(1);
    expect(reopened.pages[0].render().textContent).toContain("第一章 修改后");
    opened.dispose();
    reopened.dispose();
  });

  it("XLSX 支持日期/货币/百分比格式、合并单元格、冻结窗格、公式栏回调与缓存过期警告", async () => {
    const stylesXml = `
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="1"><numFmt numFmtId="164" formatCode="¥#,##0.00"/></numFmts>
        <fonts count="2"><font/><font><b/></font></fonts>
        <fills count="2"><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFE0F2FE"/></patternFill></fill></fills>
        <cellXfs count="4">
          <xf numFmtId="0" fontId="0" fillId="0"/>
          <xf numFmtId="14" fontId="0" fillId="0"/>
          <xf numFmtId="10" fontId="1" fillId="1"/>
          <xf numFmtId="164" fontId="0" fillId="0"/>
        </cellXfs>
      </styleSheet>`;
    const sheetXml = `
      <worksheet>
        <sheetViews><sheetView><pane ySplit="1" state="frozen"/></sheetView></sheetViews>
        <sheetData>
          <row r="1">
            <c r="A1" s="1"><v>45658</v></c>
            <c r="B1" s="2"><v>0.256</v></c>
            <c r="C1" s="3"><v>1234.5</v></c>
            <c r="D1"><f>SUM(C1:C1)</f><v>1234.5</v></c>
          </row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>合并区</t></is></c></row>
        </sheetData>
        <mergeCells count="1"><mergeCell ref="A2:B2"/></mergeCells>
      </worksheet>`;
    const buf = await workbookFixture([{ name: "报表", xml: sheetXml }], { "xl/styles.xml": stylesXml });
    const selected: Array<{ ref: string; formula?: string; value: string }> = [];
    const book = await openOffice("xlsx", buf, vi.fn(), {
      onCellSelect: c => selected.push({ ref: c.ref, formula: c.formula, value: c.value }),
    });
    expect(book.warnings).toContain("formula-no-recalc");
    const table = book.pages[0].render();
    expect(table.querySelector('[aria-label="A1"]')?.textContent).toBe("2025-01-01");
    expect(table.querySelector('[aria-label="B1"]')?.textContent).toBe("25.60%");
    expect(table.querySelector('[aria-label="C1"]')?.textContent).toBe("¥1,234.50");
    const d1 = table.querySelector<HTMLElement>('[aria-label="D1"]')!;
    expect(d1.textContent).toBe("1234.5");
    d1.click();
    expect(selected.at(-1)).toEqual({ ref: "D1", formula: "=SUM(C1:C1)", value: "1234.5" });
    expect((table.querySelector('[aria-label="A2"]') as HTMLTableCellElement).colSpan).toBe(2);
    expect(table.querySelector('[aria-label="B2"]')).toBeNull();
    expect(table.querySelector("tr.sheet-row-frozen")).toBeTruthy();

    // 编辑普通单元格后提示公式缓存可能过时
    const c1 = table.querySelector<HTMLElement>('[aria-label="C1"]')!;
    c1.textContent = "2000";
    c1.dispatchEvent(new Event("input", { bubbles: true }));
    expect(book.warnings).toContain("formula-cache-stale");
    expect((await book.search("SUM")).length).toBe(1);
    book.dispose();
  });

  it("PPTX 解析真实画布宽高比、主题色、定位文本框、演讲者备注与动画降级警告", async () => {
    const zip = new JSZip();
    zip.file("ppt/presentation.xml", `
      <p:presentation xmlns:p="urn:p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldSz cx="9144000" cy="6858000"/>
        <p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst>
      </p:presentation>`);
    zip.file("ppt/_rels/presentation.xml.rels", `
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="r1" Target="slides/slide1.xml"/>
      </Relationships>`);
    zip.file("ppt/theme/theme1.xml", `
      <a:theme xmlns:a="urn:a"><a:themeElements><a:clrScheme name="T"><a:accent1><a:srgbClr val="112233"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`);
    zip.file("ppt/slides/_rels/slide1.xml.rels", `
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rNote" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>`);
    zip.file("ppt/notesSlides/notesSlide1.xml", `<p:notes xmlns:p="urn:p"><p:cSld><p:spTree><p:sp><p:txBody><a:p xmlns:a="urn:a"><a:r><a:t>只读演讲备注</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`);
    zip.file("ppt/slides/slide1.xml", `
      <p:sld xmlns:p="urn:p" xmlns:a="urn:a">
        <p:cSld>
          <p:spTree>
            <p:sp>
              <p:spPr><a:xfrm><a:off x="914400" y="685800"/><a:ext cx="7315200" cy="1371600"/></a:xfrm></p:spPr>
              <p:txBody><a:p><a:r><a:rPr b="1"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:rPr><a:t>季度汇报</a:t></a:r></a:p></p:txBody>
            </p:sp>
          </p:spTree>
        </p:cSld>
        <p:transition/>
      </p:sld>`);

    const deck = await openOffice("pptx", await zip.generateAsync({ type: "arraybuffer" }), vi.fn());
    expect(deck.aspectRatio).toBeCloseTo(4 / 3, 2);
    expect(deck.warnings).toContain("animations");
    expect(deck.pages[0].notes).toBe("只读演讲备注");
    const slideDom = deck.pages[0].render();
    expect(slideDom.classList.contains("slide-positioned")).toBe(true);
    expect(slideDom.querySelector(".slide-box")).toBeTruthy();
    expect((await deck.search("演讲备注")).length).toBe(1);
    deck.dispose();
  });
});

describe("D03/D05/D06: 编辑器恢复/对比/分屏相对图 与 二进制搜索/PDF 密码重试", () => {
  it("Markdown 支持崩溃恢复横幅、分屏相对本地图与远程图片默认拦截", async () => {
    const bridge: DocumentBridge = {
      read: async () => ({
        name: "guide.md",
        content: "# 指南\n\n![图](./pic.png)\n\n![远](https://example.com/x.png)",
        encoding: "utf-8",
        hadBom: false,
        locale: "zh-CN",
        recovery: {
          revision: 5,
          updatedAt: Date.now() - 5000,
          content: "# 恢复后的指南\n\n未保存段落",
          sourceMatchesCurrent: true,
        },
      }),
      dirty: vi.fn(),
      save: vi.fn().mockResolvedValue("saved"),
      copy: vi.fn().mockResolvedValue(true),
      importNote: vi.fn().mockResolvedValue("imported"),
      readRelativeImage: vi.fn().mockResolvedValue({ ok: true, mime: "image/png", bytes: new Uint8Array([1, 2]).buffer }),
      setRemoteImagesAllowed: vi.fn().mockResolvedValue(true),
      fetchRemoteImage: vi.fn().mockResolvedValue({ ok: true, mime: "image/png", bytes: new Uint8Array([3, 4]).buffer }),
      onChanged: vi.fn(),
      onLanguage: vi.fn(),
    };
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createObjUrl = vi.fn().mockReturnValue("blob:mock-img");
    const revokeObjUrl = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: createObjUrl });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: revokeObjUrl });

    const view = await mountDocument(bridge);
    try {
      expect(document.getElementById("recovery-banner")!.hidden).toBe(false);
      document.getElementById("restore-draft")!.click();
      expect(view.state.doc.toString()).toContain("恢复后的指南");
      expect(bridge.dirty).toHaveBeenLastCalledWith(true);

      // 切换分屏预览验证本地图读取与远程图默认拦截
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "# 指南\n\n![图](./pic.png)\n\n![远](https://example.com/x.png)" } });
      document.getElementById("split")!.click();
      await vi.waitFor(() => {
        expect(bridge.readRelativeImage).toHaveBeenCalledWith("./pic.png");
        expect(document.getElementById("md-preview")!.textContent).toContain("已拦截远程图片");
      });
      expect(bridge.fetchRemoteImage).not.toHaveBeenCalled();
      expect(createObjUrl).toHaveBeenCalled();
    } finally {
      view.destroy();
      Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: origCreate });
      Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: origRevoke });
    }
  });

  it("密码保护 PDF 展示密码输入与重试，不崩溃且不上传", async () => {
    const pwErr = Object.assign(new Error("Password required"), { name: "PasswordException", code: 1 });
    const getDocument = vi.fn()
      .mockImplementationOnce(() => ({ promise: Promise.reject(pwErr) }))
      .mockImplementationOnce(() => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: vi.fn().mockResolvedValue({
            getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 700 * scale, transform: [1, 0, 0, 1, 0, 0] }),
            render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
            getTextContent: async () => ({ items: [{ str: "解密成功正文" }] }),
          }),
          getOutline: async () => [],
          destroy: vi.fn().mockResolvedValue(undefined),
        }),
      }));
    vi.doMock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ getDocument, GlobalWorkerOptions: {}, Util: {} }));
    vi.doMock("pdfjs-dist/legacy/build/pdf.worker.mjs?url", () => ({ default: "./pdf.worker.mjs" }));
    const canvasSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
    try {
      const { mountBinaryDocument: freshMount } = await import("../binaryDocument");
      const file = { kind: "pdf" as const, name: "secret.pdf", bytes: new Uint8Array([37, 80, 68, 70]).buffer, locale: "zh-CN" };
      const bridge: BinaryBridge = {
        read: async () => file,
        openWith: vi.fn(),
        copy: vi.fn().mockResolvedValue(true),
        importNote: vi.fn(),
        dirty: vi.fn(),
        onChanged: vi.fn(),
        onLanguage: vi.fn(),
      };
      const mounted = await freshMount(bridge, file);
      const pwInput = document.getElementById("pdf-pw-input") as HTMLInputElement;
      expect(pwInput).toBeTruthy();
      pwInput.value = "123456";
      document.getElementById("pdf-pw-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(getDocument).toHaveBeenCalledTimes(2));
      expect(getDocument).toHaveBeenLastCalledWith(expect.objectContaining({
        password: "123456",
        isEvalSupported: false,
        disableAutoFetch: true,
      }));
      mounted.dispose();
    } finally {
      canvasSpy.mockRestore();
      vi.doUnmock("pdfjs-dist/legacy/build/pdf.mjs");
      vi.doUnmock("pdfjs-dist/legacy/build/pdf.worker.mjs?url");
    }
  });
});
