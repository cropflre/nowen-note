#!/usr/bin/env node
/**
 * 弄文轻阅（v1.7.0）同条件性能基准测试脚本：
 * - 在独立临时目录生成合成 1 MB MD/TXT、~5 MB DOCX/XLSX/PPTX/PDF 样本
 * - 执行 >= 3 轮冷/热采样，统计打开耗时、P95 延迟、原子保存耗时、峰值 RSS/Heap 与反复打开/关闭后的内存回落
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const JSZip = require("jszip");
const { openDocumentAsync } = require("../electron/externalDocument");

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, idx)].toFixed(2));
}

function mb(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

async function generateFixtures(dir) {
  // 1 MB Markdown
  const mdBlock = "## 性能基准章节\n\n这是一段用于同条件基线测试的中英混合 Markdown 正文，包含 **加粗**、`code` 和 [链接](https://example.com)。\n\n";
  const mdPath = path.join(dir, "bench-1mb.md");
  fs.writeFileSync(mdPath, mdBlock.repeat(Math.ceil((1024 * 1024) / Buffer.byteLength(mdBlock))), "utf8");

  // 1 MB TXT
  const txtPath = path.join(dir, "bench-1mb.txt");
  fs.writeFileSync(txtPath, "Plain text line for benchmark 0123456789\r\n".repeat(26000), "utf8");

  // ~5 MB DOCX (包含真实段落 XML + 非压缩嵌入媒体块模拟常见图文 Word)
  const docxZip = new JSZip();
  const paragraphs = Array.from({ length: 400 }, (_, i) => `<w:p><w:r><w:t>第 ${i + 1} 段正文内容 Benchmark paragraph</w:t></w:r></w:p>`).join("");
  docxZip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`);
  docxZip.file("word/media/photo.bin", crypto.randomBytes(4.8 * 1024 * 1024), { compression: "STORE" });
  const docxPath = path.join(dir, "bench-5mb.docx");
  fs.writeFileSync(docxPath, await docxZip.generateAsync({ type: "nodebuffer", compression: "STORE" }));

  // ~5 MB XLSX (含 500 行 × 10 列 + 媒体填充)
  const xlsxZip = new JSZip();
  const rows = Array.from({ length: 500 }, (_, r) => {
    const cells = Array.from({ length: 10 }, (_, c) => `<c r="${String.fromCharCode(65 + c)}${r + 1}"><v>${r * 10 + c}</v></c>`).join("");
    return `<row r="${r + 1}">${cells}</row>`;
  }).join("");
  xlsxZip.file("xl/workbook.xml", `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="r1"/></sheets></workbook>`);
  xlsxZip.file("xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  xlsxZip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`);
  xlsxZip.file("xl/media/blob.bin", crypto.randomBytes(4.8 * 1024 * 1024), { compression: "STORE" });
  const xlsxPath = path.join(dir, "bench-5mb.xlsx");
  fs.writeFileSync(xlsxPath, await xlsxZip.generateAsync({ type: "nodebuffer", compression: "STORE" }));

  // ~5 MB PPTX (20 张幻灯片 + 媒体填充)
  const pptxZip = new JSZip();
  const sldIds = Array.from({ length: 20 }, (_, i) => `<p:sldId id="${256 + i}" r:id="r${i + 1}"/>`).join("");
  const sldRels = Array.from({ length: 20 }, (_, i) => `<Relationship Id="r${i + 1}" Target="slides/slide${i + 1}.xml"/>`).join("");
  pptxZip.file("ppt/presentation.xml", `<p:presentation xmlns:p="urn:p" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst>${sldIds}</p:sldIdLst></p:presentation>`);
  pptxZip.file("ppt/_rels/presentation.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sldRels}</Relationships>`);
  for (let i = 1; i <= 20; i += 1) {
    pptxZip.file(`ppt/slides/slide${i}.xml`, `<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Slide ${i} benchmark content</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  }
  pptxZip.file("ppt/media/bg.bin", crypto.randomBytes(4.8 * 1024 * 1024), { compression: "STORE" });
  const pptxPath = path.join(dir, "bench-5mb.pptx");
  fs.writeFileSync(pptxPath, await pptxZip.generateAsync({ type: "nodebuffer", compression: "STORE" }));

  // ~5 MB PDF
  const pdfHeader = Buffer.from("%PDF-1.7\n1 0 obj<<>>endobj\n", "utf8");
  const pdfPad = Buffer.alloc(5 * 1024 * 1024 - pdfHeader.length - 10, 0x20);
  const pdfTail = Buffer.from("\n%%EOF\n", "utf8");
  const pdfPath = path.join(dir, "bench-5mb.pdf");
  fs.writeFileSync(pdfPath, Buffer.concat([pdfHeader, pdfPad, pdfTail]));

  return { mdPath, txtPath, docxPath, xlsxPath, pptxPath, pdfPath };
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nowen-doc-bench-"));
  try {
    const fixtures = await generateFixtures(dir);
    const results = {};
    const memStart = process.memoryUsage();
    let peakRss = memStart.rss;

    for (const [label, filePath] of Object.entries(fixtures)) {
      const sizeBytes = fs.statSync(filePath).size;
      const openTimes = [];
      const saveTimes = [];
      for (let round = 0; round < 5; round += 1) {
        const t0 = performance.now();
        const doc = await openDocumentAsync(filePath);
        const snap = doc.snapshot();
        const openMs = performance.now() - t0;
        openTimes.push(openMs);
        if (!snap.kind) {
          const s0 = performance.now();
          await doc.saveAsync(snap.content + (round === 4 ? "\nbench" : ""));
          saveTimes.push(performance.now() - s0);
        }
        peakRss = Math.max(peakRss, process.memoryUsage().rss);
      }
      results[label] = {
        sizeMB: mb(sizeBytes),
        coldMs: Number(openTimes[0].toFixed(2)),
        warmMedianMs: percentile(openTimes.slice(1), 50),
        p95Ms: percentile(openTimes, 95),
        ...(saveTimes.length ? { saveMedianMs: percentile(saveTimes, 50), saveP95Ms: percentile(saveTimes, 95) } : {}),
      };
    }

    // 10 轮连续打开/释放内存回落检查
    const beforeLoop = process.memoryUsage().rss;
    for (let i = 0; i < 10; i += 1) {
      await openDocumentAsync(fixtures.pdfPath);
      await openDocumentAsync(fixtures.docxPath);
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }
    const afterLoop = process.memoryUsage().rss;

    const report = {
      machine: `${os.platform()}/${os.arch()} · ${os.cpus()[0]?.model || "unknown"} · Node ${process.version}`,
      timestamp: new Date().toISOString(),
      fixtures: results,
      memoryMB: {
        startRss: mb(memStart.rss),
        beforeLoopRss: mb(beforeLoop),
        peakRss: mb(peakRss),
        afterLoopRss: mb(afterLoop),
      },
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
