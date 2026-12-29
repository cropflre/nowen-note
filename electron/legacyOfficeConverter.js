"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const LEGACY_EXT_TO_MODERN = new Map([
  ["doc", "docx"],
  ["xls", "xlsx"],
  ["ppt", "pptx"],
]);

const MAX_LEGACY_BYTES = 50 * 1024 * 1024;
const CONVERT_TIMEOUT_MS = 30_000;

function candidateBinaries(platform = process.platform) {
  if (platform === "darwin") {
    return [
      "/Applications/LibreOffice.app/Contents/MacOS/soffice",
      "/opt/homebrew/bin/soffice",
      "/usr/local/bin/soffice",
    ];
  }
  if (platform === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    return [
      path.join(pf, "LibreOffice", "program", "soffice.exe"),
      path.join(pf86, "LibreOffice", "program", "soffice.exe"),
    ];
  }
  return [
    "/usr/bin/soffice",
    "/usr/local/bin/soffice",
    "/snap/bin/libreoffice",
    "/usr/bin/libreoffice",
  ];
}

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform !== "win32") {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 仅检测用户本机已安装的 LibreOffice 可执行文件。
 * 不自带、不下载、不联网、不增大默认安装包体积。
 */
function detectLocalLibreOffice(platform = process.platform) {
  for (const bin of candidateBinaries(platform)) {
    if (isExecutableFile(bin)) {
      return { available: true, binaryPath: bin };
    }
  }
  const pathEnv = String(process.env.PATH || "");
  const sep = platform === "win32" ? ";" : ":";
  const names = platform === "win32" ? ["soffice.exe"] : ["soffice", "libreoffice"];
  for (const dir of pathEnv.split(sep).filter(Boolean)) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (isExecutableFile(full)) {
        return { available: true, binaryPath: full };
      }
    }
  }
  return { available: false, binaryPath: null };
}

function isLegacyOfficeExtension(filePath) {
  if (typeof filePath !== "string") return false;
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return LEGACY_EXT_TO_MODERN.has(ext);
}

/**
 * 在隔离临时目录与独立 UserInstallation 配置下调用本机 LibreOffice，
 * 将旧版 .doc/.xls/.ppt 转换为只读临时 OOXML 预览副本。
 * 绝不修改原文件、绝不连接第三方在线转换服务；调用方须在关闭窗口时清理 tempDir。
 */
async function convertLegacyOfficeLocally(sourceFile, { binaryPath, timeoutMs = CONVERT_TIMEOUT_MS } = {}) {
  const ext = path.extname(sourceFile).slice(1).toLowerCase();
  const targetExt = LEGACY_EXT_TO_MODERN.get(ext);
  if (!targetExt) {
    return { ok: false, error: "UNSUPPORTED_LEGACY_EXT" };
  }

  let stat;
  try {
    stat = await fs.promises.lstat(sourceFile);
  } catch {
    return { ok: false, error: "NOT_FOUND" };
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_LEGACY_BYTES) {
    return { ok: false, error: "INVALID_SOURCE" };
  }

  const resolvedBin = binaryPath || detectLocalLibreOffice().binaryPath;
  if (!resolvedBin) {
    return { ok: false, error: "LIBREOFFICE_NOT_INSTALLED" };
  }

  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nowen-lo-convert-"));
  const profileDir = path.join(tempDir, "profile");
  const outDir = path.join(tempDir, "out");
  await fs.promises.mkdir(profileDir, { recursive: true, mode: 0o700 });
  await fs.promises.mkdir(outDir, { recursive: true, mode: 0o700 });

  // 复制输入样本到隔离目录，避免 LibreOffice 在原目录产生锁文件或写入副作用。
  const safeInput = path.join(tempDir, `input.${ext}`);
  await fs.promises.copyFile(sourceFile, safeInput);

  const args = [
    "--headless",
    "--nologo",
    "--nodefault",
    "--nolockcheck",
    "--norestore",
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    "--convert-to",
    targetExt,
    "--outdir",
    outDir,
    safeInput,
  ];

  try {
    await new Promise((resolve, reject) => {
      execFile(resolvedBin, args, {
        timeout: timeoutMs,
        windowsHide: true,
        cwd: tempDir,
        env: {
          ...process.env,
          HOME: profileDir,
          TMPDIR: tempDir,
          TEMP: tempDir,
          TMP: tempDir,
        },
        maxBuffer: 2 * 1024 * 1024,
      }, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    const convertedPath = path.join(outDir, `input.${targetExt}`);
    const outStat = await fs.promises.lstat(convertedPath);
    if (!outStat.isFile() || outStat.size === 0 || outStat.size > MAX_LEGACY_BYTES) {
      throw new Error("EMPTY_OUTPUT");
    }

    return {
      ok: true,
      tempDir,
      convertedPath,
      targetExt,
      cleanup: () => {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
      },
    };
  } catch {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, error: "CONVERT_FAILED" };
  }
}

module.exports = {
  LEGACY_EXT_TO_MODERN,
  detectLocalLibreOffice,
  isLegacyOfficeExtension,
  convertLegacyOfficeLocally,
};
