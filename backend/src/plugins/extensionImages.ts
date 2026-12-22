import fs from "node:fs";
import path from "node:path";

export interface ExtensionImage { bytes: Buffer; type: string }

export const EXTENSION_IMAGE_LIMITS = { iconBytes: 256 * 1024, screenshotBytes: 2 * 1024 * 1024, screenshots: 6 } as const;

export function extensionImageError(message: string, code: string): Error { return Object.assign(new Error(message), { code }); }

/** Bitmap formats only, judged by content: SVG and HTML could carry scripts. */
function imageType(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export function checkExtensionImage(bytes: Buffer, slot: number): ExtensionImage {
  if (bytes.length > (slot === 0 ? EXTENSION_IMAGE_LIMITS.iconBytes : EXTENSION_IMAGE_LIMITS.screenshotBytes)) {
    throw extensionImageError("图片过大", "PLUGIN_IMAGE_TOO_LARGE");
  }
  const type = imageType(bytes);
  if (!type) throw extensionImageError("图片只支持 PNG、JPEG 和 WebP", "PLUGIN_IMAGE_TYPE_DENIED");
  return { bytes, type };
}

/** A picture named by the manifest of an installed package; its files were verified when it was installed. */
export function readInstalledImage(installedPath: string, manifest: { icon?: string; screenshots?: string[] }, slot: number): ExtensionImage {
  const name = slot === 0 ? manifest.icon : manifest.screenshots?.slice(0, EXTENSION_IMAGE_LIMITS.screenshots)[slot - 1];
  if (!name) throw extensionImageError("图片不存在", "PLUGIN_IMAGE_NOT_FOUND");
  let file: string;
  try {
    const root = fs.realpathSync(installedPath);
    file = fs.realpathSync(path.resolve(root, name));
    const relative = path.relative(root, file);
    if (relative.startsWith("..") || path.isAbsolute(relative) || !fs.statSync(file).isFile()) throw new Error("outside the package");
  } catch { throw extensionImageError("图片不存在", "PLUGIN_IMAGE_NOT_FOUND"); }
  // Checked before reading, so a huge file is never loaded.
  if (fs.statSync(file).size > EXTENSION_IMAGE_LIMITS.screenshotBytes) throw extensionImageError("图片过大", "PLUGIN_IMAGE_TOO_LARGE");
  return checkExtensionImage(fs.readFileSync(file), slot);
}
