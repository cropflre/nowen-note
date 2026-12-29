import JSZip from "jszip";
import { boundedPartReader, columnIndexFromRef, columnRef, normalizeZipPath, rowIndexFromRef } from "./sheetXlsx";

export type OfficeKind = "docx" | "xlsx" | "pptx";
export type OfficePage = { sheet?: string; render(): HTMLElement };

function all(parent: Element | Document, tag: string) {
  return Array.from(parent.getElementsByTagNameNS("*", tag));
}

function first(parent: Element | Document, tag: string) {
  return parent.getElementsByTagNameNS("*", tag)[0];
}

function relationId(node: Element, name = "id") {
  return Array.from(node.attributes).find(a => a.localName === name && a.namespaceURI?.endsWith("/relationships"))?.value;
}

function xmlPart(bytes: Uint8Array) {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (/<!DOCTYPE/i.test(source)) throw new Error("DOCTYPE");
  const xml = new DOMParser().parseFromString(source, "application/xml");
  if (first(xml, "parsererror")) throw new Error("XML");
  return xml;
}

// 仅展示白名单中的文字、表格和内嵌位图。原始 XML 不作为 HTML 挂载，也不跟随外部关系。
export async function openOffice(kind: OfficeKind, bytes: ArrayBuffer, changed: () => void) {
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  if (entries.length > 5000 || entries.some(entry => entry.unsafeOriginalName && entry.unsafeOriginalName !== entry.name)) {
    throw new Error("ZIP");
  }
  // 原样保留的媒体和其他部件也计入上限，避免另存时处理异常大的压缩包。
  let expanded = 0;
  for (const item of entries) {
    const metadata = item as JSZip.JSZipObject & { _data?: { uncompressedSize?: number } };
    expanded += metadata._data?.uncompressedSize ?? 0;
    if (expanded > 300 * 1024 * 1024) throw new Error("LIMIT");
  }
  const read = boundedPartReader(zip);
  const pages: OfficePage[] = [];
  const edits = new Map<string, Document>();
  const images = new Map<string, string>();
  async function xml(path: string) {
    const data = await read(path);
    if (!data) throw new Error("MISSING");
    return xmlPart(data);
  }
  async function relations(part: string) {
    const paths = new Map<string, string>();
    const path = part.replace(/([^/]+)$/, "_rels/$1.rels");
    if (!zip.file(path)) return paths;
    for (const rel of all(await xml(path), "Relationship")) {
      const target = rel.getAttribute("Target");
      if (target && rel.getAttribute("TargetMode") !== "External" && !target.includes(":")) {
        paths.set(rel.getAttribute("Id")!, normalizeZipPath(part, target));
      }
    }
    return paths;
  }

  function editable(node: HTMLElement, value: string, part: string, source: Element, update: (text: string) => void) {
    node.textContent = value;
    node.classList.add("office-text");
    node.oninput = () => {
      update(node.innerText ?? node.textContent ?? "");
      edits.set(part, source.ownerDocument);
      changed();
    };
  }

  async function textPage(part: string) {
    const doc = await xml(part);
    const word = kind === "docx";
    if (doc.documentElement.localName !== (word ? "document" : "sld")) throw new Error("FORMAT");
    const root = first(doc, word ? "body" : "spTree");
    if (!root || all(root, "p").length > 30000) throw new Error("LIMIT");
    const links = await relations(part);
    const page = document.createElement("article");
    page.className = word ? "word-page" : "slide-page";
    async function picture(blip: Element, container: HTMLElement) {
      const path = links.get(relationId(blip, "embed") ?? "");
      if (!path || !/\.(png|jpe?g|gif|webp|bmp)$/i.test(path)) return;
      if (!images.has(path)) {
        const data = await read(path);
        if (!data) return;
        images.set(path, URL.createObjectURL(new Blob([data.slice()])));
      }
      const image = document.createElement("img");
      image.src = images.get(path)!;
      image.alt = "";
      container.append(image);
    }

    function paragraph(p: Element, container: HTMLElement, title = false) {
      const line = document.createElement("p");
      const style = first(p, "pStyle")?.getAttribute("w:val") ?? "";
      if (title || /^(title|heading1)$/i.test(style)) line.className = "office-title";
      else if (/^heading/i.test(style)) line.className = "office-heading";
      if (first(p, "numPr") || first(p, "buChar")) line.classList.add("office-bullet");
      for (const child of p.querySelectorAll("*")) {
        if (child.localName === "br") line.append(document.createElement("br"));
        if (child.localName === "tab") line.append("\t");
        if (child.localName !== "t") continue;
        const span = document.createElement("span");
        const run = child.parentElement!;
        const props = first(run, "rPr");
        if (first(run, "b") || props?.getAttribute("b") === "1") span.style.fontWeight = "bold";
        if (first(run, "i") || props?.getAttribute("i") === "1") span.style.fontStyle = "italic";
        editable(span, child.textContent ?? "", part, child, text => {
          child.textContent = text;
          child.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
        });
        line.append(span);
      }
      container.append(line);
    }

    for (const node of root.children) {
      const table = node.localName === "tbl" ? node : first(node, "tbl");
      if (table) {
        const grid = document.createElement("table");
        for (const row of all(table, "tr")) {
          const tr = grid.insertRow();
          for (const cell of all(row, "tc")) {
            const td = tr.insertCell();
            for (const p of all(cell, "p")) paragraph(p, td);
          }
        }
        page.append(grid);
      } else {
        const placeholder = first(node, "ph")?.getAttribute("type") ?? "";
        const title = !word && (/title/i.test(placeholder) || !page.children.length);
        const lines = node.localName === "p" ? [node] : all(node, "p");
        for (const p of lines) paragraph(p, page, title);
      }
      for (const blip of all(node, "blip")) await picture(blip, page);
    }
    pages.push({ render: () => page });
  }

  if (kind === "docx") {
    await textPage("word/document.xml");
  } else {
    const excel = kind === "xlsx";
    const main = excel ? "xl/workbook.xml" : "ppt/presentation.xml";
    const manifest = await xml(main);
    const paths = await relations(main);
    const parts = all(manifest, excel ? "sheet" : "sldId");
    if (parts.length > (excel ? 100 : 500)) throw new Error("LIMIT");
    const strings = excel && zip.file("xl/sharedStrings.xml")
      ? all(await xml("xl/sharedStrings.xml"), "si").map(si => all(si, "t").map(t => t.textContent).join("")) : [];
    for (const item of parts) {
      const part = paths.get(relationId(item) ?? "");
      if (!part) throw new Error("RELATION");
      if (!excel) {
        await textPage(part);
        continue;
      }
      if (item.getAttribute("state")?.endsWith("idden")) continue;
      const doc = await xml(part);
      const data = first(doc, "sheetData");
      if (!data) throw new Error("SHEET");
      const sheet = item.getAttribute("name")!;
      const protectedSheet = !!first(doc, "sheetProtection");
      const rows = new Map<number, Element>();
      const textCells = new Set<string>();
      const cells = new Map<string, Element>();
      let height = 20, width = 8;
      for (const row of all(data, "row")) rows.set(Number(row.getAttribute("r")), row);
      for (const cell of all(data, "c")) {
        const ref = cell.getAttribute("r") ?? "";
        if (!/^[A-Z]{1,3}[1-9]\d*$/.test(ref)) throw new Error("CELL");
        height = Math.max(height, rowIndexFromRef(ref) + 1);
        width = Math.max(width, columnIndexFromRef(ref) + 1);
        if (height > 20000 || width > 1000 || cells.size >= 200000) throw new Error("LIMIT");
        if (["s", "str", "inlineStr"].includes(cell.getAttribute("t") ?? "")) textCells.add(ref);
        cells.set(ref, cell);
      }
      const make = (tag: string) => doc.createElementNS(data.namespaceURI, tag);
      function setCell(ref: string, rowNumber: number, col: number, value: string) {
        let row = rows.get(rowNumber);
        if (!row) {
          row = make("row");
          row.setAttribute("r", String(rowNumber));
          data.insertBefore(row, Array.from(data.children).find(r => Number(r.getAttribute("r")) > rowNumber) ?? null);
          rows.set(rowNumber, row);
        }
        let cell = cells.get(ref);
        if (!cell) {
          cell = make("c");
          cell.setAttribute("r", ref);
          row.insertBefore(cell, Array.from(row.children).find(c => columnIndexFromRef(c.getAttribute("r") ?? "") > col) ?? null);
          cells.set(ref, cell);
          first(doc, "dimension")?.setAttribute("ref", "A1:" + columnRef(width - 1) + height);
        }
        // 只更新当前单元格，不能修改多个单元格引用的共享字符串，也不把输入升级成公式。
        const numeric = /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) && value.length <= 15 &&
          !textCells.has(ref);
        cell.setAttribute("t", numeric ? "n" : "inlineStr");
        const text = make(numeric ? "v" : "t");
        text.textContent = value;
        if (numeric) cell.replaceChildren(text);
        else {
          text.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
          const inline = make("is");
          inline.append(text);
          cell.replaceChildren(inline);
        }
      }
      // 分块创建可见网格，不为稀疏表一次性分配全部 DOM。
      for (let y = 0; y < height; y += 50) {
        for (let x = 0; x < width; x += 26) {
          const right = Math.min(x + 26, width), bottom = Math.min(y + 50, height);
          const range = columnRef(x) + (y + 1) + "–" + columnRef(right - 1) + bottom;
          pages.push({ sheet, render() {
            const grid = document.createElement("table");
            grid.className = "sheet-page";
            const head = grid.insertRow();
            head.insertCell().textContent = range;
            for (let c = x; c < right; c++) head.insertCell().textContent = columnRef(c);
            for (let r = y + 1; r <= bottom; r++) {
              const row = grid.insertRow();
              row.insertCell().textContent = String(r);
              for (let c = x; c < right; c++) {
                const ref = columnRef(c) + r;
                const cell = cells.get(ref);
                const td = row.insertCell();
                td.setAttribute("aria-label", ref);
                const type = cell?.getAttribute("t");
                const raw = cell && first(cell, "v")?.textContent || "";
                const value = type === "s" ? strings[Number(raw)] : type === "inlineStr" ? cell?.textContent : raw;
                const formula = cell && first(cell, "f");
                if (formula) td.textContent = td.title = formula.textContent ? "=" + formula.textContent : raw;
                else if (protectedSheet) td.textContent = value ?? "";
                else editable(td, value ?? "", part, data, text => setCell(ref, r, c, text));
              }
            }
            return grid;
          } });
        }
      }
    }
  }
  if (!pages.length) throw new Error("EMPTY");
  return {
    pages,
    async exportCopy() {
      if (!edits.size) return null;
      for (const [path, doc] of edits) {
        // 同一版本多次导出应产生相同字节，不添加目录条目或当前时间戳。
        zip.file(path, new XMLSerializer().serializeToString(doc), {
          date: zip.file(path)!.date, createFolders: false,
        });
      }
      return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    },
  };
}
