import JSZip from "jszip";
import * as mammothNamespace from "mammoth";
import {
  getDocxArchiveViolation,
  type DocxArchiveStats,
} from "./docxImportSafety";

export interface ParsedDocxImage {
  id: string;
  contentType: string;
  buffer: ArrayBuffer;
}

export interface ParsedDocxDocument {
  html: string;
  images: ParsedDocxImage[];
  archiveStats: DocxArchiveStats;
  mammothWarnings: string[];
  parseDurationMs: number;
}

export interface DocxParseProgress {
  stage: "preflight" | "parse" | "images";
  percent: number;
  message: string;
  archiveStats?: DocxArchiveStats;
  imageCount?: number;
}

interface MammothImage {
  contentType: string;
  read: (encoding: "base64") => Promise<string>;
}

interface MammothResult {
  value?: string;
  messages?: Array<{ type?: string; message?: string }>;
}

interface ZipEntryLike {
  name: string;
  dir: boolean;
  _data?: { uncompressedSize?: number };
  _dataBinary?: { uncompressedSize?: number };
}

const mammoth = ((mammothNamespace as unknown as { default?: unknown }).default || mammothNamespace) as unknown as {
  convertToHtml: (
    input: { arrayBuffer: ArrayBuffer; buffer?: Uint8Array },
    options?: { convertImage?: unknown },
  ) => Promise<MammothResult>;
  images: {
    imgElement: (
      handler: (image: MammothImage) => Promise<Record<string, string>>,
    ) => unknown;
  };
};

function base64ToArrayBuffer(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

function entryUncompressedSize(entry: ZipEntryLike): number {
  const value = entry._data?.uncompressedSize ?? entry._dataBinary?.uncompressedSize ?? 0;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

async function inspectArchive(buffer: ArrayBuffer, originalBytes: number): Promise<DocxArchiveStats> {
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: false });
  const entries = (Object.values(zip.files) as unknown as ZipEntryLike[])
    .filter((entry) => !entry.dir);
  let uncompressedBytes = 0;
  let xmlBytes = 0;
  let imageCount = 0;
  let largestImageBytes = 0;

  for (const entry of entries) {
    const size = entryUncompressedSize(entry);
    uncompressedBytes += size;
    if (/\.xml$/i.test(entry.name)) xmlBytes += size;
    if (/^word\/media\//i.test(entry.name)) {
      imageCount += 1;
      largestImageBytes = Math.max(largestImageBytes, size);
    }
  }

  return {
    originalBytes,
    entryCount: entries.length,
    uncompressedBytes,
    xmlBytes,
    imageCount,
    largestImageBytes,
  };
}

export async function parseDocxArrayBuffer(
  buffer: ArrayBuffer,
  originalBytes: number,
  onProgress?: (update: DocxParseProgress) => void,
): Promise<ParsedDocxDocument> {
  const startedAt = performance.now();
  onProgress?.({
    stage: "preflight",
    percent: 12,
    message: "正在检查 DOCX 结构与安全限制…",
  });

  const archiveStats = await inspectArchive(buffer, originalBytes);
  const violation = getDocxArchiveViolation(archiveStats);
  if (violation) {
    throw Object.assign(new Error(violation.message), {
      code: violation.code,
      archiveStats,
    });
  }

  onProgress?.({
    stage: "parse",
    percent: 25,
    message: "正在解析 Word 正文…",
    archiveStats,
  });

  const images: ParsedDocxImage[] = [];
  const convertImage = mammoth.images.imgElement(async (image) => {
    const id = `docx-image-${images.length + 1}`;
    const base64 = await image.read("base64");
    const imageBuffer = base64ToArrayBuffer(base64);
    images.push({ id, contentType: image.contentType || "application/octet-stream", buffer: imageBuffer });
    return {
      src: `nowen-docx-image://${id}`,
      "data-docx-image-id": id,
    };
  });

  const mammothInput = typeof Buffer !== "undefined"
    ? { arrayBuffer: buffer, buffer: Buffer.from(buffer) }
    : { arrayBuffer: buffer };
  const result = await mammoth.convertToHtml(
    mammothInput,
    { convertImage },
  );
  const html = result.value || "";
  if (!html.trim()) {
    throw Object.assign(new Error("文档内容为空、已损坏或 Mammoth 无法解析"), {
      code: "DOCX_EMPTY",
      archiveStats,
    });
  }

  onProgress?.({
    stage: "images",
    percent: 42,
    message: `已解析正文，发现 ${images.length} 张图片`,
    archiveStats,
    imageCount: images.length,
  });

  return {
    html,
    images,
    archiveStats,
    mammothWarnings: (result.messages || [])
      .filter((item) => item.type === "warning")
      .map((item) => item.message || "未知解析警告")
      .slice(0, 20),
    parseDurationMs: Math.round(performance.now() - startedAt),
  };
}
