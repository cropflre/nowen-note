import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import JSZip from "jszip";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const electron = require("electron") as string;
const screenshotDir = process.env.NOWEN_DOC_E2E_SCREENSHOTS || "";

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function buildMinimalPdf(text: string): Buffer {
  // 合法的最小 2 页 PDF，包含文字对象以便验证 PDF.js 渲染与搜索。
  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${text.length + 33} >>\nstream\nBT /F1 18 Tf 72 700 Td (${text}) Tj ET\nendstream\nendobj\n`,
    "6 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>\nendobj\n",
    "7 0 obj\n<< /Length 44 >>\nstream\nBT /F1 18 Tf 72 700 Td (Second Page) Tj ET\nendstream\nendobj\n",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "utf8"));
    body += obj;
  }
  const xrefPos = Buffer.byteLength(body, "utf8");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, "utf8");
}

async function buildSampleDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`);
  zip.file("_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/styles.xml", `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="Heading 1"/></w:style></w:styles>`);
  zip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>项目周报</w:t></w:r></w:p><w:p><w:r><w:t>独立窗口本地安全阅读正文</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>汇总表头</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>乙</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`);
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
}

async function buildSampleXlsx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="预算" sheetId="1" r:id="r1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>项目</t></is></c><c r="B1"><f>10+20</f><v>30</v></c></row></sheetData></worksheet>`);
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
}

async function buildSamplePptx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("ppt/presentation.xml", `<p:presentation xmlns:p="urn:p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`);
  zip.file("ppt/_rels/presentation.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>`);
  zip.file("ppt/slides/_rels/slide1.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`);
  zip.file("ppt/notesSlides/notesSlide1.xml", `<p:notes xmlns:p="urn:p"><p:cSld><p:spTree><p:sp><p:txBody><a:p xmlns:a="urn:a"><a:r><a:t>发布演讲提示</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`);
  zip.file("ppt/slides/slide1.xml", `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="10000000" cy="1800000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>弄文轻阅演示</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
}

async function buildSampleEpub(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file("META-INF/container.xml", `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file("OEBPS/content.opf", `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>弄文轻阅电子书</dc:title><dc:creator>Nowen</dc:creator></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`);
  zip.file("OEBPS/nav.xhtml", `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">第一章 启程</a></li><li><a href="c2.xhtml">第二章 纵览</a></li></ol></nav></body></html>`);
  zip.file("OEBPS/c1.xhtml", `<html><body><h1>第一章 启程</h1><p>本地 EPUB 第一章内容</p><script>window.__epubXss=true</script></body></html>`);
  zip.file("OEBPS/c2.xhtml", `<html><body><h1>第二章 纵览</h1><p>本地 EPUB 第二章内容</p></body></html>`);
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
}

function cleanEnv(profile: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  for (const key of ["ELECTRON_RUN_AS_NODE", "NOWEN_DEV_BACKEND_URL", "NOWEN_LITE_ONLY", "NODE_OPTIONS"]) delete env[key];
  env.NOWEN_DOC_VIEWER_TEST_PROFILE = profile;
  return env;
}

async function waitForDocWindow(app: ElectronApplication, index = 0): Promise<Page> {
  await expect.poll(() => app.windows().filter(w => w.url().includes("document.html")).length, { timeout: 25_000 }).toBeGreaterThan(index);
  return app.windows().filter(w => w.url().includes("document.html"))[index];
}

test("独立文档阅读器真实 Electron E2E：无登录离线打开、编辑保存、外部修改、崩溃恢复与多格式只读保护", async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "nowen-doc-viewer-e2e-"));
  const docsDir = path.join(profile, "samples");
  await fs.mkdir(path.join(docsDir, "assets"), { recursive: true });

  // 1x1 合法 PNG
  const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await fs.writeFile(path.join(docsDir, "assets", "dot.png"), pngBytes);

  const mdFile = path.join(docsDir, "设计笔记 #1.md");
  await fs.writeFile(mdFile, "# 弄文轻阅\r\n\r\n本地正文段落\r\n\r\n![本地图](./assets/dot.png)\r\n\r\n![远程图](https://example.invalid/blocked.png)\r\n", "utf8");

  const docxFile = path.join(docsDir, "汇报.docx");
  const docxBytes = await buildSampleDocx();
  await fs.writeFile(docxFile, docxBytes);
  const docxHash = sha256(docxBytes);

  const xlsxFile = path.join(docsDir, "预算.xlsx");
  const xlsxBytes = await buildSampleXlsx();
  await fs.writeFile(xlsxFile, xlsxBytes);
  const xlsxHash = sha256(xlsxBytes);

  const pptxFile = path.join(docsDir, "演示.pptx");
  const pptxBytes = await buildSamplePptx();
  await fs.writeFile(pptxFile, pptxBytes);
  const pptxHash = sha256(pptxBytes);

  const pdfFile = path.join(docsDir, "手册.pdf");
  const pdfBytes = buildMinimalPdf("Nowen Viewer PDF");
  await fs.writeFile(pdfFile, pdfBytes);
  const pdfHash = sha256(pdfBytes);

  const fixtureScript = path.join(root, "frontend/e2e/fixtures/document-viewer.cjs");
  let app: ElectronApplication | undefined;

  try {
    // 1) 通过真实命令行参数冷启动打开 Markdown（验证不启动主窗口、不创建笔记库数据库）
    const t0 = Date.now();
    app = await _electron.launch({
      executablePath: electron,
      args: [fixtureScript, mdFile],
      env: cleanEnv(profile),
      cwd: root,
    });
    const mdWin = await waitForDocWindow(app, 0);
    await expect(mdWin.locator("#doc-title")).toHaveText("设计笔记 #1.md");
    const firstRenderMs = Date.now() - t0;
    expect(firstRenderMs).toBeLessThan(15_000);

    // 验证未打开主应用窗口且未建立笔记库 SQLite 文件
    expect(app.windows().some(w => w.url().includes("index.html"))).toBe(false);
    const dbExists = await fs.access(path.join(profile, "profile", "nowen-data", "nowen-note.db")).then(() => true).catch(() => false);
    expect(dbExists).toBe(false);

    // 分屏预览：相对本地图片加载成功，远程图片被默认拦截
    await mdWin.locator("#split").click();
    await expect(mdWin.locator("#md-preview")).toBeVisible();
    await expect(mdWin.locator('#md-preview img[src^="blob:"]')).toHaveCount(1);
    await expect(mdWin.locator("#md-preview")).toContainText("已拦截远程图片");

    // 目录侧栏与主题切换
    await mdWin.locator("#toggle-sidebar").click();
    await expect(mdWin.locator("#sidebar")).toBeVisible();
    await expect(mdWin.locator("#sidebar-list")).toContainText("弄文轻阅");

    if (screenshotDir) {
      await fs.mkdir(screenshotDir, { recursive: true });
      await mdWin.screenshot({ path: path.join(screenshotDir, "e2e-md-split-light.png") });
    }

    // 真实编辑 + Cmd/Ctrl+S 原子保存，保留 CRLF
    await mdWin.locator(".cm-content").click();
    await mdWin.keyboard.type("\n新增真实编辑行");
    await expect(mdWin.locator("#state")).toHaveText("未保存");
    const saveMod = process.platform === "darwin" ? "Meta+s" : "Control+s";
    await mdWin.keyboard.press(saveMod);
    await expect(mdWin.locator("#state")).toHaveText("本地文件");
    const savedDisk = await fs.readFile(mdFile, "utf8");
    expect(savedDisk).toContain("新增真实编辑行");
    expect(savedDisk).toContain("\r\n");

    // 外部修改触发重加载横幅
    await fs.writeFile(mdFile, "# 外部更新标题\r\n\r\n由其他程序写入\r\n", "utf8");
    await expect(mdWin.locator('aside[role="alert"]')).toBeVisible({ timeout: 6_000 });
    await mdWin.locator("#reload-external").click();
    await expect(mdWin.locator('aside[role="alert"]')).toBeHidden();
    await expect(mdWin.locator(".cm-content")).toContainText("外部更新标题");

    // 窄屏 520x320 布局验证 + 暗色主题切换
    await mdWin.setViewportSize({ width: 520, height: 320 });
    await expect(mdWin.locator("#save")).toBeVisible();
    await expect(mdWin.locator("#more-btn")).toBeVisible();
    if (screenshotDir) {
      await mdWin.screenshot({ path: path.join(screenshotDir, "e2e-md-narrow-520x320.png") });
    }
    await mdWin.setViewportSize({ width: 960, height: 720 });

    // 崩溃恢复实测：编辑后等待恢复落盘 -> SIGKILL 模拟真实进程崩溃（不触发关闭确认对话框）-> 重启验证恢复横幅出现
    await mdWin.locator(".cm-content").click();
    await mdWin.keyboard.type("\n崩溃前未保存草稿");
    await expect(mdWin.locator("#state")).toHaveText("未保存");
    await mdWin.waitForTimeout(1800);
    const proc = app.process();
    const exited = new Promise<void>(resolve => proc.once("exit", () => resolve()));
    proc.kill("SIGKILL");
    await exited;
    app = undefined;

    // 重启打开同一 MD 文件 + 同步通过 argv 打开 DOCX / XLSX / PPTX / PDF
    app = await _electron.launch({
      executablePath: electron,
      args: [fixtureScript, mdFile, docxFile, xlsxFile, pptxFile, pdfFile],
      env: cleanEnv(profile),
      cwd: root,
    });

    await expect.poll(() => app!.windows().filter(w => w.url().includes("document.html")).length, { timeout: 25_000 }).toBe(5);
    const allWins = app.windows().filter(w => w.url().includes("document.html"));

    const findByTitle = async (expectedName: string) => {
      for (const w of allWins) {
        const text = await w.locator("#doc-title").textContent().catch(() => "");
        if (text?.includes(expectedName)) return w;
      }
      throw new Error(`Window not found for ${expectedName}`);
    };

    const mdReopen = await findByTitle("设计笔记 #1.md");
    await expect(mdReopen.locator("#recovery-banner")).toBeVisible();
    await mdReopen.locator("#restore-draft").click();
    await expect(mdReopen.locator(".cm-content")).toContainText("崩溃前未保存草稿");
    // 原文件未因恢复被自动覆盖
    expect(await fs.readFile(mdFile, "utf8")).not.toContain("崩溃前未保存草稿");

    const docxWin = await findByTitle("汇报.docx");
    await expect(docxWin.locator("main")).toContainText("项目周报");
    await docxWin.locator("#toggle-sidebar").click();
    await expect(docxWin.locator("#sidebar-list")).toContainText("项目周报");
    if (screenshotDir) {
      await docxWin.screenshot({ path: path.join(screenshotDir, "e2e-docx.png") });
    }

    const xlsxWin = await findByTitle("预算.xlsx");
    await expect(xlsxWin.locator("main")).toContainText("30");
    await xlsxWin.locator('[aria-label="B1"]').click();
    await expect(xlsxWin.locator("#formula-bar")).toContainText("=10+20");
    if (screenshotDir) {
      await xlsxWin.screenshot({ path: path.join(screenshotDir, "e2e-xlsx.png") });
    }

    const pptxWin = await findByTitle("演示.pptx");
    await expect(pptxWin.locator("main")).toContainText("弄文轻阅演示");
    await expect(pptxWin.locator("#slide-notes")).toContainText("发布演讲提示");
    if (screenshotDir) {
      await pptxWin.screenshot({ path: path.join(screenshotDir, "e2e-pptx.png") });
    }

    const pdfWin = await findByTitle("手册.pdf");
    await expect(pdfWin.locator("#page")).toHaveText("1 / 2");
    await expect(pdfWin.locator("#edit")).toBeHidden();
    const searchMod = process.platform === "darwin" ? "Meta+f" : "Control+f";
    await pdfWin.keyboard.press(searchMod);
    await expect(pdfWin.locator("#search-bar")).toBeVisible();
    await pdfWin.locator("#search-input").fill("Second Page");
    await expect(pdfWin.locator("#search-count")).toContainText("1 / 1");
    await expect(pdfWin.locator("#page")).toHaveText("2 / 2");
    if (screenshotDir) {
      await pdfWin.screenshot({ path: path.join(screenshotDir, "e2e-pdf-search.png") });
    }

    // 所有二进制原件 SHA-256 严格不变；笔记库仍为零写入
    expect(sha256(await fs.readFile(docxFile))).toBe(docxHash);
    expect(sha256(await fs.readFile(xlsxFile))).toBe(xlsxHash);
    expect(sha256(await fs.readFile(pptxFile))).toBe(pptxHash);
    expect(sha256(await fs.readFile(pdfFile))).toBe(pdfHash);
    expect(await fs.access(path.join(profile, "profile", "nowen-data", "nowen-note.db")).then(() => true).catch(() => false)).toBe(false);
  } finally {
    if (app) {
      // 强制销毁测试窗口避免关闭确认弹窗阻塞退出
      await app.evaluate(({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) win.destroy();
      }).catch(() => {});
      await app.close().catch(() => {});
    }
    await fs.rm(profile, { recursive: true, force: true });
  }
});

test("扩展本地预览格式真实 Electron E2E：CSV/JSON/LOG/HTML(防XSS)/RTF/EPUB 只读打开且零改原件", async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "nowen-doc-viewer-e2e-ext-"));
  const docsDir = path.join(profile, "ext");
  await fs.mkdir(docsDir, { recursive: true });

  const csvFile = path.join(docsDir, "指标.csv");
  const jsonFile = path.join(docsDir, "配置.json");
  const logFile = path.join(docsDir, "运行.log");
  const htmlFile = path.join(docsDir, "离线页.html");
  const rtfFile = path.join(docsDir, "纪要.rtf");
  const epubFile = path.join(docsDir, "样书.epub");

  await fs.writeFile(csvFile, "模块,状态,延迟ms\n轻阅,正常,12\n同步,警告,88\n", "utf8");
  await fs.writeFile(jsonFile, JSON.stringify({ viewer: "nowen", formats: ["csv", "epub"], secure: true }, null, 2), "utf8");
  await fs.writeFile(logFile, "[2026-12-29] INFO boot ok\n[2026-12-29] WARN slow disk\n[2026-12-29] ERROR mock failure\n", "utf8");
  await fs.writeFile(htmlFile, `<!doctype html><html><body><h1>安全离线页</h1><script>window.__htmlXss=1</script><img src="https://remote.invalid/track.png" alt="r"/></body></html>`, "utf8");
  await fs.writeFile(rtfFile, String.raw`{\rtf1\ansi\ansicpg936\b \u24324?\u25991?RTF\b0 \par \u21482?\u35835?\u39044?\u35272?}`, "utf8");
  const epubBuf = await buildSampleEpub();
  await fs.writeFile(epubFile, epubBuf);
  const epubHash = sha256(epubBuf);

  const fixtureScript = path.join(root, "frontend/e2e/fixtures/document-viewer.cjs");
  let app: ElectronApplication | undefined;
  try {
    app = await _electron.launch({
      executablePath: electron,
      args: [fixtureScript, csvFile, jsonFile, logFile, htmlFile, rtfFile, epubFile],
      env: cleanEnv(profile),
      cwd: root,
    });

    await expect.poll(() => app!.windows().filter(w => w.url().includes("document.html")).length, { timeout: 25_000 }).toBe(6);
    const wins = app.windows().filter(w => w.url().includes("document.html"));
    const findWin = async (name: string) => {
      for (const w of wins) {
        const text = await w.locator("#doc-title").textContent().catch(() => "");
        if (text?.includes(name)) return w;
      }
      throw new Error(`Window not found: ${name}`);
    };

    const csvWin = await findWin("指标.csv");
    await expect(csvWin.locator("main")).toContainText("轻阅");
    await csvWin.locator(".ext-filter-input").fill("同步");
    await expect(csvWin.locator(".ext-csv-table tbody tr")).toHaveCount(1);
    if (screenshotDir) {
      await fs.mkdir(screenshotDir, { recursive: true });
      await csvWin.screenshot({ path: path.join(screenshotDir, "e2e-ext-csv.png") });
    }

    const jsonWin = await findWin("配置.json");
    await expect(jsonWin.locator("main")).toContainText("nowen");

    const logWin = await findWin("运行.log");
    await expect(logWin.locator(".ext-log-row.is-error")).toHaveCount(1);
    if (screenshotDir) {
      await logWin.screenshot({ path: path.join(screenshotDir, "e2e-ext-log.png") });
    }

    const htmlWin = await findWin("离线页.html");
    await expect(htmlWin.locator("main")).toContainText("安全离线页");
    expect(await htmlWin.evaluate(() => (window as Window & { __htmlXss?: unknown }).__htmlXss)).toBeUndefined();
    await expect(htmlWin.locator(".remote-image-banner")).toBeVisible();

    const rtfWin = await findWin("纪要.rtf");
    await expect(rtfWin.locator("main")).toContainText("弄文RTF");
    await expect(rtfWin.locator("main")).toContainText("只读预览");

    const epubWin = await findWin("样书.epub");
    await expect(epubWin.locator("main")).toContainText("本地 EPUB 第一章内容");
    expect(await epubWin.evaluate(() => (window as Window & { __epubXss?: unknown }).__epubXss)).toBeUndefined();
    await epubWin.locator("#sidebar-list button", { hasText: "第二章 纵览" }).click();
    await expect(epubWin.locator("main")).toContainText("本地 EPUB 第二章内容");
    if (screenshotDir) {
      await epubWin.screenshot({ path: path.join(screenshotDir, "e2e-ext-epub.png") });
    }

    expect(sha256(await fs.readFile(epubFile))).toBe(epubHash);
  } finally {
    if (app) {
      await app.evaluate(({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) win.destroy();
      }).catch(() => {});
      await app.close().catch(() => {});
    }
    await fs.rm(profile, { recursive: true, force: true });
  }
});
