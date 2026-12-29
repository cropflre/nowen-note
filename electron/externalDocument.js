"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { fileURLToPath } = require("node:url");
const { promisify } = require("node:util");
const iconv = require("iconv-lite");
const { decodeTextBuffer } = require("./textEncoding");

const realpathAsync = typeof fs.realpath?.native === "function"
  ? promisify(fs.realpath.native)
  : fs.promises.realpath;

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_RELATIVE_IMAGE_BYTES = 20 * 1024 * 1024;

const BINARY_LIMITS_MB = new Map([
  ["docx", 50],
  ["xlsx", 20],
  ["pptx", 50],
  ["pdf", 100],
  ["epub", 50],
]);

// 可原地编辑的纯文本/Markdown 格式
const EDITABLE_TEXT_EXTENSIONS = new Set(["md", "markdown", "txt"]);
// 扩展本地只读/结构化预览文本格式（不强夺系统默认关联，不默认原地写回）
const PREVIEW_TEXT_EXTENSIONS = new Set(["csv", "tsv", "json", "yaml", "yml", "log", "html", "htm", "rtf"]);

const SUPPORTED_EXTENSIONS = new Set([
  ...EDITABLE_TEXT_EXTENSIONS,
  ...PREVIEW_TEXT_EXTENSIONS,
  ...BINARY_LIMITS_MB.keys(),
]);

const DOCUMENT_EXT_RE = /\.(md|markdown|txt|docx|xlsx|pptx|pdf|csv|tsv|json|yaml|yml|log|html|htm|rtf|epub)$/i;
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_MAGIC = Buffer.from("PK\x03\x04");
const PDF_MAGIC = Buffer.from("%PDF-");

const RELATIVE_IMAGE_MIMES = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".bmp", "image/bmp"],
  [".svg", "image/svg+xml"],
]);

function makeCodedError(code, message = code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function makeDocumentKey(canonicalPath) {
  return sha256Hex(Buffer.from(String(canonicalPath || ""), "utf8"));
}

function isPathInsideRoot(rootDir, candidatePath) {
  const relative = path.relative(rootDir, candidatePath);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

/**
 * 规范化外部传入的本地文档路径或 file:// URI。
 * 拒绝命令行选项、控制字符、非 file URI、远端主机 file URI、未编码查询/锚点及不支持扩展名。
 */
function normalizeDocumentInput(arg, cwd = process.cwd(), { allowLegacyOffice = false } = {}) {
  if (typeof arg !== "string") return null;
  const trimmed = arg.trim();
  if (!trimmed || trimmed.startsWith("-")) return null;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return null;
  const baseDir = typeof cwd === "string" && cwd ? cwd : process.cwd();

  let resolved;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    if (!/^file:\/\//i.test(trimmed)) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "file:") return null;
      if (parsed.search || parsed.hash) return null;
      const host = (parsed.hostname || "").toLowerCase();
      if (host && host !== "localhost") return null;
      resolved = fileURLToPath(parsed);
    } catch {
      return null;
    }
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return null;
  } else {
    resolved = path.resolve(baseDir, trimmed);
  }

  if (!resolved || /[\x00-\x1f\x7f]/.test(resolved)) return null;
  if (DOCUMENT_EXT_RE.test(resolved)) return resolved;
  if (allowLegacyOffice && /\.(doc|xls|ppt)$/i.test(resolved)) return resolved;
  return null;
}

function isDocument(arg) {
  return normalizeDocumentInput(arg) !== null;
}

function detectReadOnlySync(file, stat) {
  if (stat.nlink !== 1) return { readOnly: true, readOnlyReason: "hardlink" };
  if (!(stat.mode & 0o222)) return { readOnly: true, readOnlyReason: "readonly" };
  try {
    fs.accessSync(file, fs.constants.W_OK);
    return { readOnly: false, readOnlyReason: null };
  } catch {
    return { readOnly: true, readOnlyReason: "readonly" };
  }
}

async function detectReadOnlyAsync(file, stat) {
  if (stat.nlink !== 1) return { readOnly: true, readOnlyReason: "hardlink" };
  if (!(stat.mode & 0o222)) return { readOnly: true, readOnlyReason: "readonly" };
  try {
    await fs.promises.access(file, fs.constants.W_OK);
    return { readOnly: false, readOnlyReason: null };
  } catch {
    return { readOnly: true, readOnlyReason: "readonly" };
  }
}

function readSourceSync(file, limit = MAX_BYTES) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    throw makeCodedError("INVALID_SOURCE");
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw makeCodedError("INVALID_SOURCE");
  }
  if (stat.size > limit) {
    throw makeCodedError("TOO_LARGE");
  }
  if (fs.realpathSync.native(file) !== file) {
    throw makeCodedError("INVALID_SOURCE");
  }
  const bytes = fs.readFileSync(file);
  if (bytes.length > limit) throw makeCodedError("TOO_LARGE");
  return { stat, bytes };
}

async function readSourceAsync(file, limit = MAX_BYTES) {
  let stat;
  try {
    stat = await fs.promises.lstat(file);
  } catch {
    throw makeCodedError("INVALID_SOURCE");
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw makeCodedError("INVALID_SOURCE");
  }
  if (stat.size > limit) {
    throw makeCodedError("TOO_LARGE");
  }
  const real = await realpathAsync(file);
  if (real !== file) {
    throw makeCodedError("INVALID_SOURCE");
  }
  const bytes = await fs.promises.readFile(file);
  if (bytes.length > limit) throw makeCodedError("TOO_LARGE");
  return { stat, bytes };
}

function encode(content, { encoding, hadBom }) {
  const bytes = iconv.encode(content, encoding, { addBOM: hadBom });
  if (iconv.decode(bytes, encoding, { stripBOM: hadBom }) !== content) {
    throw makeCodedError("ENCODING");
  }
  return bytes;
}

function fsyncParentDirSync(file) {
  if (process.platform === "win32") return;
  let dirFd = null;
  try {
    dirFd = fs.openSync(path.dirname(file), fs.constants.O_RDONLY);
    fs.fsyncSync(dirFd);
  } catch {
    // ignore
  } finally {
    if (dirFd !== null) {
      try { fs.closeSync(dirFd); } catch { /* ignore */ }
    }
  }
}

async function fsyncParentDirAsync(file) {
  if (process.platform === "win32") return;
  let handle = null;
  try {
    handle = await fs.promises.open(path.dirname(file), fs.constants.O_RDONLY);
    await handle.sync();
  } catch {
    // ignore
  } finally {
    if (handle) {
      try { await handle.close(); } catch { /* ignore */ }
    }
  }
}

async function writeExclusiveCopyAsync(targetPath, data) {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  const temp = path.join(dir, ".nowen-copy-" + randomUUID() + ".tmp");
  let tempCreated = false;
  try {
    try {
      await fs.promises.lstat(resolved);
      throw makeCodedError("TARGET_EXISTS");
    } catch (err) {
      if (err && err.code !== "ENOENT") throw err;
    }

    const handle = await fs.promises.open(temp, "wx", 0o600);
    tempCreated = true;
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }

    try {
      await fs.promises.link(temp, resolved);
      await fs.promises.unlink(temp);
      tempCreated = false;
      await fsyncParentDirAsync(resolved);
      return true;
    } catch (linkErr) {
      if (linkErr && linkErr.code === "EEXIST") {
        throw makeCodedError("TARGET_EXISTS");
      }
      const fallback = await fs.promises.open(resolved, "wx", 0o600);
      try {
        await fallback.writeFile(data);
        await fallback.sync();
      } finally {
        await fallback.close();
      }
      await fsyncParentDirAsync(resolved);
      return true;
    }
  } finally {
    if (tempCreated) {
      try { await fs.promises.unlink(temp); } catch { /* ignore */ }
    }
  }
}

function buildRelativeImageReader(docDir) {
  return async function readRelativeImageAsync(rawRelPath) {
    if (typeof rawRelPath !== "string") return { ok: false, reason: "INVALID_PATH" };
    const cleaned = rawRelPath.trim().split("#")[0].split("?")[0];
    if (!cleaned || /[\x00-\x1f\x7f]/.test(cleaned)) return { ok: false, reason: "INVALID_PATH" };
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned) || cleaned.startsWith("//") || path.isAbsolute(cleaned)) {
      return { ok: false, reason: "OUTSIDE_DOCUMENT_DIR" };
    }
    let decoded;
    try {
      decoded = decodeURIComponent(cleaned);
    } catch {
      decoded = cleaned;
    }
    if (path.isAbsolute(decoded) || decoded.includes("\\")) {
      return { ok: false, reason: "OUTSIDE_DOCUMENT_DIR" };
    }
    const candidate = path.resolve(docDir, decoded);
    if (!isPathInsideRoot(docDir, candidate)) {
      return { ok: false, reason: "OUTSIDE_DOCUMENT_DIR" };
    }
    const ext = path.extname(candidate).toLowerCase();
    const mime = RELATIVE_IMAGE_MIMES.get(ext);
    if (!mime) return { ok: false, reason: "UNSUPPORTED_IMAGE_TYPE" };

    let stat;
    try {
      stat = await fs.promises.lstat(candidate);
    } catch {
      return { ok: false, reason: "NOT_FOUND" };
    }
    if (stat.isSymbolicLink() || !stat.isFile()) return { ok: false, reason: "INVALID_IMAGE" };
    if (stat.size > MAX_RELATIVE_IMAGE_BYTES) return { ok: false, reason: "TOO_LARGE" };

    let realDir;
    let realTarget;
    try {
      realDir = await realpathAsync(docDir);
      realTarget = await realpathAsync(candidate);
    } catch {
      return { ok: false, reason: "NOT_FOUND" };
    }
    if (!isPathInsideRoot(realDir, realTarget)) return { ok: false, reason: "OUTSIDE_DOCUMENT_DIR" };

    const buf = await fs.promises.readFile(realTarget);
    if (buf.length > MAX_RELATIVE_IMAGE_BYTES) return { ok: false, reason: "TOO_LARGE" };
    return { ok: true, mime, bytes: Uint8Array.from(buf).buffer };
  };
}

function buildBinaryHandle(file, kind, limit, bytes, stat, { displayName, convertedFromLegacy = false } = {}) {
  const magic = kind === "pdf" ? PDF_MAGIC : ZIP_MAGIC;
  const valid = data => data.length >= magic.length && data.subarray(0, magic.length).equals(magic);
  if (bytes.length >= OLE_MAGIC.length && bytes.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC)) {
    throw makeCodedError("LEGACY_OLE_UNSUPPORTED");
  }
  if (!valid(bytes)) throw makeCodedError("INVALID_SOURCE");
  let baselineBytes = bytes;
  let identity = stat;
  let baselineHash = sha256Hex(bytes);
  const documentKey = makeDocumentKey(file);
  const readOnlyBinary = kind === "pdf" || kind === "epub" || convertedFromLegacy;

  function checkStatSync() {
    try {
      const next = fs.lstatSync(file);
      if (next.isSymbolicLink() || !next.isFile()) return { status: "modified", reason: "replaced" };
      if (next.dev !== identity.dev || next.ino !== identity.ino ||
        next.size !== identity.size || next.mtimeMs !== identity.mtimeMs || next.ctimeMs !== identity.ctimeMs) {
        return { status: "modified", mtimeMs: next.mtimeMs, size: next.size };
      }
      return { status: "unchanged" };
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return { status: "deleted" };
      return { status: "modified" };
    }
  }

  async function checkExternalAsync() {
    try {
      const next = await fs.promises.lstat(file);
      if (next.isSymbolicLink() || !next.isFile()) return { status: "modified", reason: "replaced" };
      if (next.dev !== identity.dev || next.ino !== identity.ino ||
        next.size !== identity.size || next.mtimeMs !== identity.mtimeMs || next.ctimeMs !== identity.ctimeMs) {
        return { status: "modified", mtimeMs: next.mtimeMs, size: next.size };
      }
      return { status: "unchanged" };
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return { status: "deleted" };
      return { status: "modified" };
    }
  }

  async function reloadAsync() {
    const next = await readSourceAsync(file, limit);
    if (next.bytes.length >= OLE_MAGIC.length && next.bytes.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC)) {
      throw makeCodedError("LEGACY_OLE_UNSUPPORTED");
    }
    if (!valid(next.bytes)) throw makeCodedError("INVALID_SOURCE");
    baselineBytes = next.bytes;
    identity = next.stat;
    baselineHash = sha256Hex(next.bytes);
    return snapshot();
  }

  function snapshot() {
    return {
      name: displayName || path.basename(file),
      kind,
      bytes: Uint8Array.from(baselineBytes).buffer,
    };
  }

  function metadata() {
    return {
      size: identity.size,
      mtimeMs: identity.mtimeMs,
      baselineHash,
      documentKey,
      readOnly: readOnlyBinary,
      readOnlyReason: convertedFromLegacy
        ? "legacy-converted-readonly"
        : readOnlyBinary
          ? "binary-readonly"
          : "binary-copy-only",
      convertedFromLegacy,
    };
  }

  return {
    file,
    kind,
    documentKey,
    get baselineHash() { return baselineHash; },
    get identity() {
      return {
        dev: identity.dev,
        ino: identity.ino,
        size: identity.size,
        mtimeMs: identity.mtimeMs,
        baselineHash,
      };
    },
    snapshot,
    metadata,
    save: () => "denied",
    saveAsync: async () => ({ status: "denied", baselineHash, mtimeMs: identity.mtimeMs, size: identity.size }),
    exportBytes(value) {
      if (value === null) return baselineBytes;
      if (readOnlyBinary || !(value instanceof ArrayBuffer) || value.byteLength > limit) return null;
      const data = Buffer.from(value);
      return valid(data) ? data : null;
    },
    changed: () => checkStatSync().status !== "unchanged",
    checkExternalAsync,
    reloadAsync,
    readRelativeImageAsync: async () => ({ ok: false, reason: "UNSUPPORTED" }),
  };
}

/**
 * 扩展本地结构化/只读文本预览格式句柄（csv/tsv/json/yaml/yml/log/html/htm/rtf）。
 * 保持原件只读安全边界，可另存副本、搜索、摘录、显式导入与文档 AI。
 */
function buildPreviewTextHandle(file, kind, bytes, stat) {
  let format = decodeTextBuffer(bytes);
  if (kind !== "rtf" && format.content.includes("\0")) throw makeCodedError("BINARY");
  let baseline = bytes;
  let baselineHash = sha256Hex(bytes);
  let identity = stat;
  const documentKey = makeDocumentKey(file);
  const docDir = path.dirname(file);

  async function checkExternalAsync() {
    try {
      const next = await fs.promises.lstat(file);
      if (next.isSymbolicLink() || !next.isFile()) return { status: "modified", reason: "replaced" };
      if (next.dev !== identity.dev || next.ino !== identity.ino ||
        next.size !== identity.size || next.mtimeMs !== identity.mtimeMs || next.ctimeMs !== identity.ctimeMs) {
        return { status: "modified", mtimeMs: next.mtimeMs, size: next.size };
      }
      return { status: "unchanged" };
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return { status: "deleted" };
      return { status: "modified" };
    }
  }

  async function reloadAsync() {
    const current = await readSourceAsync(file, MAX_BYTES);
    const decoded = decodeTextBuffer(current.bytes);
    if (kind !== "rtf" && decoded.content.includes("\0")) throw makeCodedError("BINARY");
    format = decoded;
    baseline = current.bytes;
    baselineHash = sha256Hex(current.bytes);
    identity = current.stat;
    return snapshot();
  }

  function snapshot() {
    return {
      name: path.basename(file),
      kind,
      content: format.content,
      encoding: format.encoding,
      hadBom: format.hadBom,
      bytes: Uint8Array.from(baseline).buffer,
    };
  }

  function metadata() {
    return {
      size: identity.size,
      mtimeMs: identity.mtimeMs,
      baselineHash,
      documentKey,
      readOnly: true,
      readOnlyReason: "preview-readonly",
    };
  }

  return {
    file,
    kind,
    documentKey,
    get encoding() { return format.encoding; },
    get hadBom() { return format.hadBom; },
    get baselineHash() { return baselineHash; },
    get readOnly() { return true; },
    get identity() {
      return {
        dev: identity.dev,
        ino: identity.ino,
        size: identity.size,
        mtimeMs: identity.mtimeMs,
        baselineHash,
      };
    },
    snapshot,
    metadata,
    save: () => "denied",
    saveAsync: async () => ({ status: "denied", baselineHash, mtimeMs: identity.mtimeMs, size: identity.size }),
    exportBytes(value) {
      if (value === null) return baseline;
      if (typeof value === "string" && Buffer.byteLength(value) <= MAX_BYTES) return Buffer.from(value, "utf8");
      return null;
    },
    changed: () => {
      try {
        const next = fs.lstatSync(file);
        return next.isSymbolicLink() || !next.isFile() || next.dev !== identity.dev || next.ino !== identity.ino ||
          next.size !== identity.size || next.mtimeMs !== identity.mtimeMs || next.ctimeMs !== identity.ctimeMs;
      } catch { return true; }
    },
    checkExternalAsync,
    reloadAsync,
    readRelativeImageAsync: kind === "html" || kind === "htm"
      ? buildRelativeImageReader(docDir)
      : async () => ({ ok: false, reason: "UNSUPPORTED" }),
  };
}

function buildTextHandle(file, bytes, stat, initialReadOnly) {
  let format = decodeTextBuffer(bytes);
  if (format.content.includes("\0")) throw makeCodedError("BINARY");
  let baseline = bytes;
  let baselineHash = sha256Hex(bytes);
  let identity = stat;
  let readOnlyState = initialReadOnly;
  const documentKey = makeDocumentKey(file);
  const docDir = path.dirname(file);

  function unchangedSync() {
    try {
      const current = readSourceSync(file);
      return current.stat.dev === identity.dev && current.stat.ino === identity.ino &&
        current.bytes.equals(baseline) ? current.stat : null;
    } catch {
      return null;
    }
  }

  async function unchangedAsync() {
    try {
      const current = await readSourceAsync(file);
      return current.stat.dev === identity.dev && current.stat.ino === identity.ino &&
        current.bytes.equals(baseline) ? current.stat : null;
    } catch {
      return null;
    }
  }

  async function checkExternalAsync({ fullHash = false } = {}) {
    let next;
    try {
      next = await fs.promises.lstat(file);
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return { status: "deleted" };
      return { status: "modified" };
    }
    if (next.isSymbolicLink() || !next.isFile()) return { status: "modified", reason: "replaced" };
    const statMatches = next.dev === identity.dev && next.ino === identity.ino &&
      next.size === identity.size && next.mtimeMs === identity.mtimeMs && next.ctimeMs === identity.ctimeMs;
    if (statMatches && !fullHash) {
      return { status: "unchanged" };
    }
    if (next.dev !== identity.dev || next.ino !== identity.ino || next.size !== identity.size) {
      return { status: "modified", mtimeMs: next.mtimeMs, size: next.size };
    }
    try {
      const current = await readSourceAsync(file);
      if (current.bytes.equals(baseline)) {
        identity = current.stat;
        return { status: "unchanged" };
      }
      return { status: "modified", mtimeMs: current.stat.mtimeMs, size: current.stat.size };
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return { status: "deleted" };
      return { status: "modified" };
    }
  }

  function save(content) {
    if (typeof content !== "string" || content.length > MAX_BYTES) return "size";
    const current = unchangedSync();
    if (!current) return "conflict";
    if (current.nlink !== 1 || !(current.mode & 0o222)) return "readonly";
    let next;
    try {
      if (!encode(format.content, format).equals(baseline)) return "encoding";
      next = encode(content, format);
      if (next.length > MAX_BYTES) return "size";
    } catch {
      return "encoding";
    }
    if (next.equals(baseline)) return "saved";

    const temp = path.join(docDir, ".nowen-" + randomUUID() + ".tmp");
    let created = false;
    try {
      fs.accessSync(file, fs.constants.W_OK);
      const fd = fs.openSync(temp, "wx", 0o600);
      created = true;
      let replacement;
      try {
        fs.writeFileSync(fd, next);
        if (process.platform !== "win32") {
          fs.fchmodSync(fd, current.mode & 0o777);
        }
        fs.fsyncSync(fd);
        replacement = fs.fstatSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      const latest = unchangedSync();
      if (!latest || latest.mode !== current.mode || latest.nlink !== 1) return "conflict";
      fs.renameSync(temp, file);
      created = false;
      fsyncParentDirSync(file);
      identity = replacement;
      baseline = next;
      baselineHash = sha256Hex(next);
      format.content = content;
      readOnlyState = { readOnly: false, readOnlyReason: null };
      return "saved";
    } catch (err) {
      if (err && (err.code === "EACCES" || err.code === "EPERM" || err.code === "EROFS")) return "readonly";
      return "error";
    } finally {
      if (created) {
        try { fs.unlinkSync(temp); } catch { /* 不触碰原件 */ }
      }
    }
  }

  async function saveAsync(content) {
    const meta = () => ({
      encoding: format.encoding,
      hadBom: format.hadBom,
      baselineHash,
      mtimeMs: identity.mtimeMs,
      size: identity.size,
      readOnly: readOnlyState.readOnly,
      readOnlyReason: readOnlyState.readOnlyReason,
    });
    if (typeof content !== "string" || content.length > MAX_BYTES) {
      return { status: "size", ...meta() };
    }
    const current = await unchangedAsync();
    if (!current) return { status: "conflict", ...meta() };
    if (current.nlink !== 1 || !(current.mode & 0o222)) {
      readOnlyState = { readOnly: true, readOnlyReason: current.nlink !== 1 ? "hardlink" : "readonly" };
      return { status: "readonly", ...meta() };
    }
    let next;
    try {
      if (!encode(format.content, format).equals(baseline)) return { status: "encoding", ...meta() };
      next = encode(content, format);
      if (next.length > MAX_BYTES) return { status: "size", ...meta() };
    } catch {
      return { status: "encoding", ...meta() };
    }
    if (next.equals(baseline)) return { status: "saved", ...meta() };

    const temp = path.join(docDir, ".nowen-" + randomUUID() + ".tmp");
    let created = false;
    try {
      await fs.promises.access(file, fs.constants.W_OK);
      const handle = await fs.promises.open(temp, "wx", 0o600);
      created = true;
      let replacement;
      try {
        await handle.writeFile(next);
        if (process.platform !== "win32") {
          await handle.chmod(current.mode & 0o777);
        }
        await handle.sync();
        replacement = await handle.stat();
      } finally {
        await handle.close();
      }
      const latest = await unchangedAsync();
      if (!latest || latest.mode !== current.mode || latest.nlink !== 1) {
        return { status: "conflict", ...meta() };
      }
      await fs.promises.rename(temp, file);
      created = false;
      await fsyncParentDirAsync(file);
      identity = replacement;
      baseline = next;
      baselineHash = sha256Hex(next);
      format.content = content;
      readOnlyState = { readOnly: false, readOnlyReason: null };
      return { status: "saved", ...meta() };
    } catch (err) {
      const code = err?.code || "ERROR";
      if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
        readOnlyState = { readOnly: true, readOnlyReason: "readonly" };
        return { status: "readonly", errorCode: code, ...meta() };
      }
      return { status: "error", errorCode: code, ...meta() };
    } finally {
      if (created) {
        try { await fs.promises.unlink(temp); } catch { /* 不触碰原件 */ }
      }
    }
  }

  async function readExternalTextAsync() {
    const current = await readSourceAsync(file, MAX_BYTES);
    const decoded = decodeTextBuffer(current.bytes);
    if (decoded.content.includes("\0")) throw makeCodedError("BINARY");
    return {
      content: decoded.content,
      encoding: decoded.encoding,
      hadBom: decoded.hadBom,
      size: current.stat.size,
      mtimeMs: current.stat.mtimeMs,
      baselineHash: sha256Hex(current.bytes),
    };
  }

  async function reloadAsync() {
    const current = await readSourceAsync(file, MAX_BYTES);
    const decoded = decodeTextBuffer(current.bytes);
    if (decoded.content.includes("\0")) throw makeCodedError("BINARY");
    format = decoded;
    baseline = current.bytes;
    baselineHash = sha256Hex(current.bytes);
    identity = current.stat;
    readOnlyState = await detectReadOnlyAsync(file, current.stat);
    return snapshot();
  }

  function snapshot() {
    return {
      name: path.basename(file),
      content: format.content,
      encoding: format.encoding,
      hadBom: format.hadBom,
    };
  }

  function metadata() {
    return {
      size: identity.size,
      mtimeMs: identity.mtimeMs,
      baselineHash,
      documentKey,
      readOnly: readOnlyState.readOnly,
      readOnlyReason: readOnlyState.readOnlyReason,
    };
  }

  return {
    file,
    documentKey,
    get encoding() { return format.encoding; },
    get hadBom() { return format.hadBom; },
    get baselineHash() { return baselineHash; },
    get readOnly() { return readOnlyState.readOnly; },
    get readOnlyReason() { return readOnlyState.readOnlyReason; },
    get identity() {
      return {
        dev: identity.dev,
        ino: identity.ino,
        size: identity.size,
        mtimeMs: identity.mtimeMs,
        baselineHash,
      };
    },
    snapshot,
    metadata,
    changed: () => !unchangedSync(),
    checkExternalAsync,
    save,
    saveAsync,
    readExternalTextAsync,
    reloadAsync,
    readRelativeImageAsync: buildRelativeImageReader(docDir),
  };
}

function openDocument(input, opts = {}) {
  const normalized = normalizeDocumentInput(input);
  if (!normalized) throw makeCodedError("INVALID_SOURCE");
  let lstat;
  try {
    lstat = fs.lstatSync(normalized);
  } catch {
    throw makeCodedError("INVALID_SOURCE");
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) throw makeCodedError("INVALID_SOURCE");
  const file = fs.realpathSync.native(normalized);
  const kind = path.extname(file).slice(1).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(kind)) throw makeCodedError("INVALID_SOURCE");
  if (BINARY_LIMITS_MB.has(kind)) {
    const limit = BINARY_LIMITS_MB.get(kind) * 1024 * 1024;
    const { bytes, stat } = readSourceSync(file, limit);
    return buildBinaryHandle(file, kind, limit, bytes, stat, opts);
  }
  const { bytes, stat } = readSourceSync(file, MAX_BYTES);
  if (PREVIEW_TEXT_EXTENSIONS.has(kind)) {
    return buildPreviewTextHandle(file, kind, bytes, stat);
  }
  const readOnlyState = detectReadOnlySync(file, stat);
  return buildTextHandle(file, bytes, stat, readOnlyState);
}

async function openDocumentAsync(input, opts = {}) {
  const normalized = normalizeDocumentInput(input);
  if (!normalized) throw makeCodedError("INVALID_SOURCE");
  let lstat;
  try {
    lstat = await fs.promises.lstat(normalized);
  } catch {
    throw makeCodedError("INVALID_SOURCE");
  }
  if (lstat.isSymbolicLink() || !lstat.isFile()) throw makeCodedError("INVALID_SOURCE");
  const file = await realpathAsync(normalized);
  const kind = path.extname(file).slice(1).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(kind)) throw makeCodedError("INVALID_SOURCE");
  if (BINARY_LIMITS_MB.has(kind)) {
    const limit = BINARY_LIMITS_MB.get(kind) * 1024 * 1024;
    const { bytes, stat } = await readSourceAsync(file, limit);
    return buildBinaryHandle(file, kind, limit, bytes, stat, opts);
  }
  const { bytes, stat } = await readSourceAsync(file, MAX_BYTES);
  if (PREVIEW_TEXT_EXTENSIONS.has(kind)) {
    return buildPreviewTextHandle(file, kind, bytes, stat);
  }
  const readOnlyState = await detectReadOnlyAsync(file, stat);
  return buildTextHandle(file, bytes, stat, readOnlyState);
}

module.exports = {
  isDocument,
  normalizeDocumentInput,
  openDocument,
  openDocumentAsync,
  writeExclusiveCopyAsync,
  makeDocumentKey,
  sha256Hex,
  MAX_BYTES,
  BINARY_LIMITS_MB,
  EDITABLE_TEXT_EXTENSIONS,
  PREVIEW_TEXT_EXTENSIONS,
  SUPPORTED_EXTENSIONS,
};
