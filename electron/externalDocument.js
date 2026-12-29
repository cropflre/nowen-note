"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const iconv = require("iconv-lite");
const { decodeTextBuffer } = require("./textEncoding");

const MAX_BYTES = 10 * 1024 * 1024;

const binaryLimits = new Map([["docx", 50], ["xlsx", 20], ["pptx", 50], ["pdf", 100]]);

function isDocument(arg) {
  return typeof arg === "string" && !arg.startsWith("-") && /\.(md|markdown|txt|docx|xlsx|pptx|pdf)$/i.test(arg);
}

function readSource(file, limit = MAX_BYTES) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limit || fs.realpathSync.native(file) !== file) {
    throw new Error("INVALID_SOURCE");
  }
  const bytes = fs.readFileSync(file);
  if (bytes.length > limit) throw new Error("TOO_LARGE");
  return { stat, bytes };
}

function encode(content, { encoding, hadBom }) {
  const bytes = iconv.encode(content, encoding, { addBOM: hadBom });
  // 旧编码无法表示的字符可能被静默替换成问号。
  if (iconv.decode(bytes, encoding, { stripBOM: hadBom }) !== content) throw new Error("ENCODING");
  return bytes;
}

// 二进制文件固定使用打开时的快照。另存和导入共用校验，PDF 不接受替换数据。
function openBinary(file, kind, limit) {
  const { bytes, stat } = readSource(file, limit);
  const magic = Buffer.from(kind === "pdf" ? "%PDF-" : "PK\x03\x04");
  const valid = data => data.subarray(0, magic.length).equals(magic);
  if (!valid(bytes)) throw new Error("INVALID_SOURCE");
  return {
    file, kind,
    snapshot: () => ({ name: path.basename(file), kind, bytes: Uint8Array.from(bytes).buffer }),
    save: () => "denied",
    exportBytes(value) {
      if (value === null) return bytes;
      if (kind === "pdf" || !(value instanceof ArrayBuffer) || value.byteLength > limit) return null;
      const data = Buffer.from(value);
      return valid(data) ? data : null;
    },
    changed() {
      try {
        const next = fs.lstatSync(file);
        return !next.isFile() || next.dev !== stat.dev || next.ino !== stat.ino ||
          next.size !== stat.size || next.mtimeMs !== stat.mtimeMs || next.ctimeMs !== stat.ctimeMs;
      } catch { return true; }
    },
  };
}

// 只允许从主进程收到的文件路径建立会话。前端不能指定写入目标。
function openDocument(input) {
  if (!isDocument(input) || fs.lstatSync(input).isSymbolicLink()) throw new Error("INVALID_SOURCE");
  const file = fs.realpathSync.native(input);
  const kind = path.extname(file).slice(1).toLowerCase();
  if (binaryLimits.has(kind)) return openBinary(file, kind, binaryLimits.get(kind) * 1024 * 1024);
  const { bytes, stat } = readSource(file);
  const format = decodeTextBuffer(bytes);
  if (format.content.includes("\0")) throw new Error("BINARY");
  let baseline = bytes;
  let identity = stat;
  function unchanged() {
    try {
      const current = readSource(file);
      return current.stat.dev === identity.dev && current.stat.ino === identity.ino &&
        current.bytes.equals(baseline) ? current.stat : null;
    } catch { return null; }
  }

  function save(content) {
    if (typeof content !== "string" || content.length > MAX_BYTES) return "size";
    const current = unchanged();
    if (!current) return "conflict";
    if (current.nlink !== 1 || !(current.mode & 0o222)) return "readonly";
    let next;
    try {
      // 原文也必须能按同一编码逐字节还原，否则仅允许另存副本。
      if (!encode(format.content, format).equals(baseline)) return "encoding";
      next = encode(content, format);
      if (next.length > MAX_BYTES) return "size";
    } catch { return "encoding"; }
    if (next.equals(baseline)) return "saved";

    // 同目录临时文件落盘后再替换。写入失败或期间源文件发生变化都不截断原件。
    const temp = path.join(path.dirname(file), ".nowen-" + randomUUID() + ".tmp");
    let created = false;
    try {
      fs.accessSync(file, fs.constants.W_OK);
      const fd = fs.openSync(temp, "wx", 0o600);
      created = true;
      let replacement;
      try {
        fs.writeFileSync(fd, next);
        fs.fchmodSync(fd, current.mode & 0o777);
        fs.fsyncSync(fd);
        replacement = fs.fstatSync(fd);
      } finally { fs.closeSync(fd); }
      const latest = unchanged();
      if (!latest || latest.mode !== current.mode || latest.nlink !== 1) return "conflict";
      fs.renameSync(temp, file);
      created = false;
      identity = replacement;
      baseline = next;
      format.content = content;
      return "saved";
    } catch { return "error"; }
    finally {
      if (created) {
        try { fs.unlinkSync(temp); } catch { /* 不触碰原件 */ }
      }
    }
  }
  return {
    file,
    snapshot: () => ({ name: path.basename(file), content: format.content, encoding: format.encoding, hadBom: format.hadBom }),
    changed: () => !unchanged(),
    save,
  };
}

module.exports = { isDocument, openDocument, MAX_BYTES };
