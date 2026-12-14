import crypto from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import JSZip from "jszip";
import { isPluginOpenMode } from "./featureFlags.js";
import { parsePluginManifest, type ParsePluginManifestOptions } from "./manifest.js";
import { isDeclarativePluginManifest, manifestFilesV4, type PluginManifest } from "./types.js";
import { validateUiAssetPathV3 } from "./applicationV3.js";

const unzipper = require("unzipper") as { Parse(options: { forceStream: true }): NodeJS.ReadWriteStream };

export const PACKAGE_LIMITS = {
  compressedBytes: 20 * 1024 * 1024,
  extractedBytes: 50 * 1024 * 1024,
  files: 500,
  manifestBytes: 128 * 1024,
  inputBytes: 256 * 1024,
  outputBytes: 1024 * 1024,
};

/** Open mode: room for a V4 package with node_modules and for 50 MiB of V3 UI assets. */
const OPEN_ARCHIVE_LIMITS = { compressedBytes: 100 * 1024 * 1024, extractedBytes: 400 * 1024 * 1024, files: 20_000 };

export function packageArchiveLimits(): { compressedBytes: number; extractedBytes: number; files: number } {
  return isPluginOpenMode() ? OPEN_ARCHIVE_LIMITS : PACKAGE_LIMITS;
}

export interface ValidatedPluginPackage {
  zip: JSZip;
  manifest: PluginManifest;
  checksum: string;
  fileCount: number;
  extractedBytes: number;
}

interface StreamValidationResult {
  fileCount: number;
  extractedBytes: number;
}

function normalizeEntryName(name: string): string {
  const normalized = name.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) throw new Error(`非法 ZIP 路径: ${name}`);
  const segments = normalized.split("/").filter(Boolean);
  if (segments.includes("..")) throw new Error(`ZIP 路径穿越: ${name}`);
  return segments.join("/");
}

function isSymlink(file: JSZip.JSZipObject): boolean {
  const unixPermissions = typeof file.unixPermissions === "number" ? file.unixPermissions : 0;
  return (unixPermissions & 0o170000) === 0o120000;
}

function isForbidden(name: string): boolean {
  const lower = name.toLowerCase();
  const base = path.posix.basename(lower);
  return lower.split("/").includes("node_modules")
    || lower.endsWith(".node")
    || base === "install.js"
    || base === "preinstall"
    || base === "postinstall"
    || base === "package-lock.json"
    || /\.(exe|dll|so|dylib|bat|cmd|ps1|sh|com|msi)$/i.test(lower);
}

async function validateArchiveStream(bytes: Buffer): Promise<StreamValidationResult> {
  const limits = packageArchiveLimits();
  const extractedMb = limits.extractedBytes / 1024 / 1024;
  // Only V4 may ship node_modules and binaries, and the manifest is not parsed yet, so open mode checks names afterwards.
  const checkNames = !isPluginOpenMode();
  let fileCount = 0;
  let extractedBytes = 0;
  const archive = Readable.from(bytes).pipe(unzipper.Parse({ forceStream: true })) as unknown as AsyncIterable<any> & { destroy(error?: Error): void };
  try {
    for await (const entry of archive) {
      const normalized = normalizeEntryName(String(entry.path || ""));
      const directory = entry.type === "Directory" || String(entry.path || "").endsWith("/");
      const mode = Number(entry.vars?.externalFileAttributes || 0) >>> 16;
      if (entry.type === "SymbolicLink" || (mode & 0o170000) === 0o120000) throw new Error(`插件包禁止符号链接: ${normalized}`);
      if (!directory) {
        fileCount += 1;
        if (fileCount > limits.files) throw new Error(`插件包文件数量不能超过 ${limits.files}`);
        if (checkNames && isForbidden(normalized)) throw new Error(`插件包包含禁止文件: ${normalized}`);
        const declared = Number(entry.vars?.uncompressedSize || 0);
        const compressed = Number(entry.vars?.compressedSize || 0);
        if (declared > limits.extractedBytes) throw new Error(`插件 ZIP 条目超过 ${extractedMb}MB`);
        if (declared > 1024 * 1024 && compressed > 0 && declared / compressed > 200) throw new Error(`插件 ZIP 压缩比异常: ${normalized}`);
      }
      let entryBytes = 0;
      for await (const chunk of entry as AsyncIterable<Buffer>) {
        entryBytes += chunk.length;
        extractedBytes += chunk.length;
        if (entryBytes > limits.extractedBytes || extractedBytes > limits.extractedBytes) throw new Error(`插件解压后超过 ${extractedMb}MB`);
      }
    }
  } catch (error) {
    archive.destroy(error as Error);
    throw error;
  }
  if (fileCount === 0) throw new Error("插件包不能为空");
  return { fileCount, extractedBytes };
}

export async function validatePluginPackage(bytes: Buffer, options: ParsePluginManifestOptions = {}): Promise<ValidatedPluginPackage> {
  const limits = packageArchiveLimits();
  if (bytes.length === 0 || bytes.length > limits.compressedBytes) throw new Error(`插件包必须大于 0 且不超过 ${limits.compressedBytes / 1024 / 1024}MB`);
  const streamed = await validateArchiveStream(bytes);
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true, createFolders: false });
  const files = Object.values(zip.files).filter((file) => !file.dir);
  if (files.length === 0 || files.length > limits.files) throw new Error(`插件包文件数量必须在 1-${limits.files} 之间`);
  let forbiddenFile: string | null = null;
  for (const file of Object.values(zip.files)) {
    const originalName = (file as JSZip.JSZipObject & { unsafeOriginalName?: string }).unsafeOriginalName || file.name;
    const normalized = normalizeEntryName(originalName);
    if (isSymlink(file)) throw new Error(`插件包禁止符号链接: ${normalized}`);
    if (!file.dir && isForbidden(normalized)) forbiddenFile ??= normalized;
  }
  const manifestFile = zip.file("manifest.json");
  if (!manifestFile) throw new Error("插件包根目录缺少 manifest.json");
  const manifestBytes = await manifestFile.async("uint8array");
  if (manifestBytes.byteLength > PACKAGE_LIMITS.manifestBytes) throw new Error("manifest.json 超过 128KB");
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8"));
  } catch {
    throw new Error("manifest.json 不是有效 JSON");
  }
  const manifest = parsePluginManifest(rawManifest, options);
  if (forbiddenFile && manifest.apiVersion !== 4) throw new Error(`插件包包含禁止文件: ${forbiddenFile}`);
  if (manifest.apiVersion === 4) {
    for (const entry of manifestFilesV4(manifest)) if (!zip.file(entry)) throw new Error(`插件资源不存在: ${entry}`);
  } else if (manifest.apiVersion === 3) {
    const assets = manifest.contributes.uiAssets;
    const normalizedFiles = new Set<string>();
    for (const file of files) {
      const original = (file as JSZip.JSZipObject & { unsafeOriginalName?: string }).unsafeOriginalName || file.name;
      const normalized = normalizeEntryName(original);
      if (original !== normalized || normalizedFiles.has(normalized)) throw new Error(`V3 ZIP 资源路径不规范或重复: ${original}`);
      normalizedFiles.add(normalized);
      if (normalized === "manifest.json") continue;
      validateUiAssetPathV3(normalized);
      if (!Object.prototype.hasOwnProperty.call(assets, normalized)) throw new Error(`V3 UI 资源未登记 SHA-256: ${normalized}`);
    }
    for (const [asset, digest] of Object.entries(assets)) {
      validateUiAssetPathV3(asset);
      if (!normalizedFiles.has(asset)) throw new Error(`V3 UI 资源不存在: ${asset}`);
      const bytes = await zip.file(asset)!.async("nodebuffer");
      const actual = crypto.createHash("sha256").update(bytes).digest("hex");
      if (digest !== "sha256:" + actual) {
        throw Object.assign(new Error(`V3 UI 资源 SHA-256 不匹配: ${asset}`), { code: "PLUGIN_UI_INTEGRITY_INVALID" });
      }
    }
  } else if (isDeclarativePluginManifest(manifest)) {
    for (const file of files) {
      const normalized = normalizeEntryName((file as JSZip.JSZipObject & { unsafeOriginalName?: string }).unsafeOriginalName || file.name);
      if (/\.(?:mjs|cjs|js|wasm)$/i.test(normalized)) throw Object.assign(new Error(`声明式插件禁止可执行代码资源: ${normalized}`), { code: "PLUGIN_CONTRIBUTION_INVALID" });
    }
  } else {
    const main = normalizeEntryName(manifest.main);
    if (!zip.file(main)) throw new Error(`插件入口不存在: ${manifest.main}`);
    if (!main.endsWith(".mjs") && !main.endsWith(".js")) throw new Error("插件入口必须是已构建的 ESM JavaScript");
  }
  for (const asset of manifest.apiVersion === 4 ? [] : [manifest.icon, ...(manifest.screenshots || [])].filter((value): value is string => Boolean(value))) {
    const normalized = normalizeEntryName(asset);
    if (!zip.file(normalized)) throw new Error(`Manifest 资源不存在: ${asset}`);
  }
  if (manifest.apiVersion === 2) for (const template of manifest.contributes?.automationTemplates || []) {
    const normalized = normalizeEntryName(template.file);
    if (!zip.file(normalized)) throw new Error(`Automation Template 不存在: ${template.file}`);
  }
  return {
    zip,
    manifest,
    checksum: crypto.createHash("sha256").update(bytes).digest("hex"),
    fileCount: streamed.fileCount,
    extractedBytes: streamed.extractedBytes,
  };
}
