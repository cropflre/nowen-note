import { safeDecode } from "@/lib/obsidianPath";

export interface LocalImageScanSummary {
  /** 本次预览中未在同批文件/ZIP 中找到的本地图片引用数 */
  unresolvedCount: number;
  /** 涉及缺失本地图片的笔记数 */
  affectedNotes: number;
  /** 示例路径（最多 3 个，便于提示用户） */
  samplePaths: string[];
}

interface NormalizedImageIndex {
  exact: Map<string, string>;
  lower: Map<string, string>;
  byBasename: Map<string, Array<{ path: string; value: string }>>;
  commonTopDir: string | null;
}

const indexCache = new WeakMap<Record<string, string>, NormalizedImageIndex>();

function normalizePathSlashes(raw: string): string {
  // 先还原 Turndown / Pandoc / Trilium 常见的 Markdown 路径转义（如 `\ `, `\(`, `\)`），
  // 再把剩余 Windows 反斜杠转换为 `/`，避免 `image\(1\).png` 被错改成 `image/(1/).png`。
  return String(raw || "")
    .normalize("NFC")
    .replace(/\\([ ()[\]#%_+*!'"])/g, "$1")
    .replace(/\\/g, "/");
}

function decodeHtmlAttrEntities(raw: string): string {
  if (!raw || !raw.includes("&")) return raw;
  return raw
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

/**
 * 通过文件头魔数嗅探无扩展名文件是否为常见图片（Trilium Notes 导出附件常见无扩展名，如 `1_image`）。
 */
export function sniffImageMimeFromBytes(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length < 4) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  // JPEG / JFIF: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  // GIF: GIF87a / GIF89a
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  // BMP: BM
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "image/bmp";
  }
  // AVIF / HEIC: ....ftypavif / ....ftypheic
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (brand === "heic" || brand === "heix" || brand === "mif1") return "image/heic";
  }
  // SVG: 以 <svg 或 <?xml 开头（跳过空白与 BOM）
  const headText = new TextDecoder("utf-8", { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 256)))
    .replace(/^\uFEFF/, "")
    .trimStart()
    .toLowerCase();
  if (headText.startsWith("<svg") || (headText.startsWith("<?xml") && headText.includes("<svg"))) {
    return "image/svg+xml";
  }
  return null;
}

function normalizeRelativeSegments(baseSegments: string[], targetSegments: string[]): string | null {
  const out = [...baseSegments];
  for (const seg of targetSegments) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join("/");
}

function getNormalizedImageIndex(imageMap: Record<string, string>): NormalizedImageIndex {
  const cached = indexCache.get(imageMap);
  if (cached) return cached;

  const exact = new Map<string, string>();
  const lower = new Map<string, string>();
  const byBasename = new Map<string, Array<{ path: string; value: string }>>();
  const topDirs = new Set<string>();
  let pathedCount = 0;

  for (const [rawKey, value] of Object.entries(imageMap)) {
    if (!rawKey || !value) continue;
    const normalized = normalizePathSlashes(rawKey).replace(/^\.\//, "").replace(/^\/+/, "");
    if (!normalized) continue;
    if (!exact.has(normalized)) exact.set(normalized, value);
    const lowerKey = normalized.toLowerCase();
    if (!lower.has(lowerKey)) lower.set(lowerKey, value);

    const decoded = normalizePathSlashes(safeDecode(normalized)).replace(/^\.\//, "").replace(/^\/+/, "");
    if (decoded && !exact.has(decoded)) exact.set(decoded, value);
    if (decoded && !lower.has(decoded.toLowerCase())) lower.set(decoded.toLowerCase(), value);

    if (normalized.includes("/")) {
      pathedCount += 1;
      topDirs.add(normalized.split("/")[0]);
    }

    const base = (decoded || normalized).split("/").pop()?.toLowerCase();
    if (base) {
      const list = byBasename.get(base) ?? [];
      if (!list.some((item) => item.path === normalized)) {
        list.push({ path: normalized, value });
      }
      byBasename.set(base, list);
    }
  }

  const commonTopDir = pathedCount > 0 && topDirs.size === 1 ? Array.from(topDirs)[0] : null;
  const built: NormalizedImageIndex = { exact, lower, byBasename, commonTopDir };
  indexCache.set(imageMap, built);
  return built;
}

export function isRemoteOrInlineAssetUrl(raw: string): boolean {
  const value = String(raw || "").trim();
  // 注意：Trilium 内部未改写的图片引用形如 `api/attachments/<id>/image/<name>`（带 `/image/` 段），
  // 不能误判为 Nowen 已入库附件 `/api/attachments/<id>`，需交给本地匹配或缺失提醒处理。
  const isNowenAttachment = /^\/api\/(?:attachments|files)\/[^/?#]+(?:[?#].*)?$/i.test(value);
  return /^(?:https?:|data:|blob:|\/\/)/i.test(value) || isNowenAttachment;
}

export function isUnsupportedDiskImagePath(raw: string): boolean {
  const value = String(raw || "").trim();
  return /^file:/i.test(value) || /^[A-Za-z]:[\\/]/.test(value) || /^\/(?!api\/)/.test(value);
}

/**
 * 解析 Markdown 图片目标（支持尖括号、含空格、含单层平衡括号与可选 title）。
 * 返回目标路径的精确区间 [destStart, destEnd]（不包含尖括号）。
 */
export function parseMarkdownImageDestination(
  inner: string,
): { dest: string; destStart: number; destEnd: number; wrapped: boolean } | null {
  const leading = inner.length - inner.trimStart().length;
  const trimmed = inner.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("<")) {
    const closeIdx = trimmed.indexOf(">");
    if (closeIdx > 1) {
      return {
        dest: trimmed.slice(1, closeIdx).trim(),
        destStart: leading + 1,
        destEnd: leading + closeIdx,
        wrapped: true,
      };
    }
  }

  // 剥离尾部可选 title："..." / '...' / (...)（要求 title 前至少有一个空白）
  const titleMatch = trimmed.match(/^(.+?)\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/);
  const rawDest = titleMatch ? titleMatch[1].trimEnd() : trimmed;
  if (!rawDest) return null;
  return {
    dest: rawDest,
    destStart: leading,
    destEnd: leading + rawDest.length,
    wrapped: false,
  };
}

/**
 * 标记 Markdown 字符串中位于围栏代码块或行内代码中的字符偏移，避免误改写代码示例。
 */
export function computeMarkdownCodeMask(content: string): Uint8Array {
  const mask = new Uint8Array(content.length);
  let fenceChar = "";
  let fenceLen = 0;
  let offset = 0;
  const lines = content.split("\n");

  for (const line of lines) {
    const lineEnd = Math.min(content.length, offset + line.length + 1);
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceLen > 0) {
      mask.fill(1, offset, lineEnd);
      if (
        fenceMatch
        && fenceMatch[1][0] === fenceChar
        && fenceMatch[1].length >= fenceLen
        && !fenceMatch[2].trim()
      ) {
        fenceChar = "";
        fenceLen = 0;
      }
    } else if (fenceMatch) {
      fenceChar = fenceMatch[1][0];
      fenceLen = fenceMatch[1].length;
      mask.fill(1, offset, lineEnd);
    } else {
      const inlineCodeRe = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g;
      for (let m = inlineCodeRe.exec(line); m; m = inlineCodeRe.exec(line)) {
        mask.fill(1, offset + m.index, Math.min(content.length, offset + m.index + m[0].length));
      }
    }
    offset += line.length + 1;
  }

  return mask;
}

/**
 * 扫描 Markdown 中的所有图片语法 `![alt](...)`，正确处理目标路径中含单层成对括号
 * （例如 `assets/Screenshot (1).png`）与尖括号 `<assets/my image.png>` 的场景。
 */
export function scanMarkdownImageSyntax(
  content: string,
  codeMask?: Uint8Array,
): Array<{ start: number; end: number; alt: string; inner: string; innerStart: number }> {
  const results: Array<{ start: number; end: number; alt: string; inner: string; innerStart: number }> = [];
  const mask = codeMask ?? computeMarkdownCodeMask(content);
  const len = content.length;
  let i = 0;

  while (i < len) {
    const bang = content.indexOf("![", i);
    if (bang < 0) break;
    if (mask[bang] || (bang > 0 && content[bang - 1] === "\\")) {
      i = bang + 2;
      continue;
    }
    // 跳过双链 ![[...]]
    if (content[bang + 2] === "[") {
      i = bang + 3;
      continue;
    }

    // 匹配 alt 的闭合 ]（允许转义 \] 与嵌套 [...]，不跨行）
    let j = bang + 2;
    let bracketDepth = 1;
    let altEnd = -1;
    while (j < len && content[j] !== "\n" && content[j] !== "\r") {
      if (content[j] === "\\" && j + 1 < len) {
        j += 2;
        continue;
      }
      if (content[j] === "[") {
        bracketDepth += 1;
      } else if (content[j] === "]") {
        bracketDepth -= 1;
        if (bracketDepth === 0) {
          altEnd = j;
          break;
        }
      }
      j += 1;
    }
    if (altEnd < 0 || content[altEnd + 1] !== "(") {
      i = bang + 2;
      continue;
    }

    const innerStart = altEnd + 2;
    let k = innerStart;
    let parenDepth = 1;
    let inAngle = false;
    let quote: string | null = null;
    let closeParen = -1;

    while (k < len && content[k] !== "\n" && content[k] !== "\r") {
      const ch = content[k];
      if (ch === "\\" && k + 1 < len) {
        k += 2;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = null;
      } else if (inAngle) {
        if (ch === ">") inAngle = false;
      } else {
        if (ch === "<" && k === innerStart) {
          inAngle = true;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "(") {
          parenDepth += 1;
        } else if (ch === ")") {
          parenDepth -= 1;
          if (parenDepth === 0) {
            closeParen = k;
            break;
          }
        }
      }
      k += 1;
    }

    if (closeParen < 0) {
      i = bang + 2;
      continue;
    }

    results.push({
      start: bang,
      end: closeParen + 1,
      alt: content.slice(bang + 2, altEnd),
      inner: content.slice(innerStart, closeParen),
      innerStart,
    });
    i = closeParen + 1;
  }

  return results;
}

/**
 * 结合当前 Markdown 文件路径，在 imageMap 中解析本地图片资源。
 */
export function resolveLocalAssetFromMap(
  rawSrc: string,
  imageMap?: Record<string, string>,
  notePath?: string,
): string {
  if (!imageMap || !rawSrc) return rawSrc;
  let trimmed = decodeHtmlAttrEntities(rawSrc).trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed || isRemoteOrInlineAssetUrl(trimmed)) return rawSrc;

  // Trilium Notes 内部附件/图片引用兜底（如 `api/attachments/<id>/image/foo.png` 或 `api/images/<id>/foo.png`）
  const triliumInternalMatch = trimmed.match(/^\/?api\/(?:attachments|images)\/[^/]+\/(?:image\/)?(.+)$/i);
  const lookupSource = triliumInternalMatch ? triliumInternalMatch[1] : trimmed;

  // 去掉 query / hash（保留原始值以防无命中时回退）
  const cleanRaw = lookupSource.split(/[?#]/, 1)[0];
  const decodedClean = normalizePathSlashes(safeDecode(cleanRaw));
  const rawSlash = normalizePathSlashes(cleanRaw);
  const index = getNormalizedImageIndex(imageMap);

  const normalizedNotePath = notePath
    ? normalizePathSlashes(notePath).replace(/^\.\//, "").replace(/^\/+/, "")
    : "";
  const noteDirSegments = normalizedNotePath
    ? normalizedNotePath.split("/").slice(0, -1).filter(Boolean)
    : [];
  // Trilium 常见把笔记的附件放在与 `.md` 同名的同级子目录中（如 `Root/笔记A.md` → `Root/笔记A/1_image.png`）
  const noteStemPath = normalizedNotePath
    ? normalizedNotePath.replace(/\.(?:md|markdown)$/i, "")
    : "";
  const noteStemSegments = noteStemPath ? noteStemPath.split("/").filter(Boolean) : [];

  const candidates: string[] = [];
  const pushCandidate = (candidate: string | null | undefined) => {
    if (!candidate) return;
    const normalized = candidate.replace(/^\.\//, "").replace(/^\/+/, "");
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  for (const variant of [decodedClean, rawSlash]) {
    const segs = variant.split("/").filter(Boolean);
    if (noteDirSegments.length > 0 && !variant.startsWith("/")) {
      pushCandidate(normalizeRelativeSegments(noteDirSegments, segs));
    }
    if (noteStemSegments.length > 0 && !variant.startsWith("/")) {
      pushCandidate(normalizeRelativeSegments(noteStemSegments, segs));
    }
    pushCandidate(normalizeRelativeSegments([], segs));
    pushCandidate(variant);
    if (index.commonTopDir) {
      const rootRel = normalizeRelativeSegments([], segs);
      if (rootRel && !rootRel.startsWith(`${index.commonTopDir}/`)) {
        pushCandidate(`${index.commonTopDir}/${rootRel}`);
      }
    }
  }

  for (const candidate of candidates) {
    const hit = index.exact.get(candidate) ?? index.lower.get(candidate.toLowerCase());
    if (hit) return hit;
  }

  // 后缀路径匹配（如 `notes/a/assets/pic.png` 命中 `assets/pic.png`）
  const suffixTargets = candidates
    .filter((c) => c.includes("/"))
    .map((c) => `/${c.toLowerCase()}`);
  if (suffixTargets.length > 0) {
    const allEntries = Array.from(index.exact.entries());
    for (const suffix of suffixTargets) {
      const hits = allEntries.filter(([k]) => k.toLowerCase().endsWith(suffix));
      if (hits.length === 1) return hits[0][1];
      if (hits.length > 1 && noteStemPath) {
        const stemPrefix = `${noteStemPath}/`.toLowerCase();
        const inOwnFolder = hits.filter(([k]) => k.toLowerCase().startsWith(stemPrefix));
        if (inOwnFolder.length === 1) return inOwnFolder[0][1];
      }
      if (hits.length > 1 && noteDirSegments.length > 0) {
        const prefix = `${noteDirSegments.join("/")}/`.toLowerCase();
        const sameBranch = hits.filter(([k]) => k.toLowerCase().startsWith(prefix));
        if (sameBranch.length === 1) return sameBranch[0][1];
      }
    }
  }

  // 文件名回退（优先笔记同名子目录，再优先同目录）
  const base = decodedClean.split("/").pop()?.toLowerCase();
  if (base) {
    const matches = index.byBasename.get(base);
    if (matches && matches.length > 0) {
      if (matches.length === 1) return matches[0].value;
      if (noteStemPath) {
        const stemPrefix = `${noteStemPath}/`.toLowerCase();
        const inOwnFolder = matches.find((m) => m.path.toLowerCase().startsWith(stemPrefix));
        if (inOwnFolder) return inOwnFolder.value;
      }
      if (noteDirSegments.length > 0) {
        const notePrefix = `${noteDirSegments.join("/")}/`.toLowerCase();
        const inSameTree = matches.find((m) => m.path.toLowerCase().startsWith(notePrefix));
        if (inSameTree) return inSameTree.value;
      }
      const directBase = imageMap[decodedClean.split("/").pop() || ""];
      if (directBase) return directBase;
      return matches[0].value;
    }
  }

  return rawSrc;
}

/**
 * 将 Markdown 中的 Obsidian / 思源双链图片 `![[image.png|300]]` 转换为标准 Markdown 图片，
 * 跳过代码块，并在 imageMap 命中时直接内联 data URI。
 */
export function expandWikiImageEmbeds(
  md: string,
  imageMap?: Record<string, string>,
  notePath?: string,
  codeMask?: Uint8Array,
): string {
  if (!md || !md.includes("![[")) return md;
  const mask = codeMask ?? computeMarkdownCodeMask(md);
  return md.replace(/!\[\[([^[\]\r\n]+?)\]\]/g, (fullMatch, inner: string, offset: number) => {
    if (mask[offset]) return fullMatch;
    const [targetWithAnchor, ...aliasParts] = inner.split("|");
    const target = targetWithAnchor.split("#", 1)[0].trim();
    if (!target) return fullMatch;
    const resolved = resolveLocalAssetFromMap(target, imageMap, notePath);
    if (resolved === target) return fullMatch;
    const alias = aliasParts.join("|").trim();
    const label = alias && !/^\d+(?:x\d+)?$/.test(alias)
      ? alias
      : (target.replace(/\\/g, "/").split("/").pop() || target);
    return `![${label.replace(/([\\[\]])/g, "\\$1")}](${resolved})`;
  });
}

/**
 * 在不破坏 Markdown 语法（引用块 >、代码块、特殊字符）的前提下，
 * 替换 Markdown 中所有本地图片与媒体引用（标准 Markdown 语法、![[...]]、以及 HTML <img>/<video>/<audio>）。
 */
export function replaceMarkdownLocalAssetsSafe(
  md: string,
  imageMap?: Record<string, string>,
  notePath?: string,
): string {
  if (!md || !imageMap || Object.keys(imageMap).length === 0) return md;

  const mask = computeMarkdownCodeMask(md);
  const matches = scanMarkdownImageSyntax(md, mask);
  let output = md;
  if (matches.length > 0) {
    const parts: string[] = [];
    let cursor = 0;
    for (const m of matches) {
      parts.push(md.slice(cursor, m.start));
      const parsed = parseMarkdownImageDestination(m.inner);
      if (parsed && !isRemoteOrInlineAssetUrl(parsed.dest)) {
        const resolved = resolveLocalAssetFromMap(parsed.dest, imageMap, notePath);
        if (resolved !== parsed.dest) {
          parts.push(`![${m.alt}](${resolved})`);
          cursor = m.end;
          continue;
        }
      }
      parts.push(md.slice(m.start, m.end));
      cursor = m.end;
    }
    parts.push(md.slice(cursor));
    output = parts.join("");
  }

  const maskAfterLinks = computeMarkdownCodeMask(output);
  output = expandWikiImageEmbeds(output, imageMap, notePath, maskAfterLinks);

  // 替换 Markdown 内嵌的 HTML <img>/<video>/<audio>/<source> 标签（纯属性替换，不经 DOMParser）
  if (/<(?:img|video|audio|source)\b/i.test(output)) {
    const maskForHtml = computeMarkdownCodeMask(output);
    output = output.replace(
      /<(img|video|audio|source)\b[^>]*>/gi,
      (tag: string, tagName: string, offset: number) => {
        if (maskForHtml[offset]) return tag;
        return tag.replace(
          /(\ssrc\s*=\s*)(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/i,
          (attrMatch, prefix: string, dq?: string, sq?: string, bare?: string) => {
            const rawAttrSrc = dq ?? sq ?? bare ?? "";
            const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';
            if (isRemoteOrInlineAssetUrl(rawAttrSrc)) return attrMatch;
            const resolved = resolveLocalAssetFromMap(rawAttrSrc, imageMap, notePath);
            if (resolved === rawAttrSrc) return attrMatch;
            if (resolved.startsWith("data:audio/") && tagName.toLowerCase() !== "audio" && tagName.toLowerCase() !== "source") {
              return attrMatch;
            }
            return `${prefix}${quote}${resolved}${quote}`;
          },
        );
      },
    );
  }

  return output;
}

/**
 * 扫描待导入的 Markdown 文件，统计未在同批文件/ZIP 中匹配到的本地图片路径，
 * 便于 UI 明确提醒用户改用「选择文件夹」或「ZIP（含图片目录）」导入。
 */
export function summarizeUnresolvedLocalImages(
  files: ReadonlyArray<{
    name: string;
    content: string;
    selected?: boolean;
    source?: string;
    imageMap?: Record<string, string>;
  }>,
): LocalImageScanSummary {
  let unresolvedCount = 0;
  let affectedNotes = 0;
  const samplePaths: string[] = [];
  const seenSamples = new Set<string>();

  const recordMissing = (rawPath: string) => {
    unresolvedCount += 1;
    const sample = rawPath.trim().slice(0, 80);
    if (sample && !seenSamples.has(sample) && samplePaths.length < 3) {
      seenSamples.add(sample);
      samplePaths.push(sample);
    }
  };

  for (const file of files) {
    if (file.selected === false) continue;
    const srcType = String(file.source || "md").toLowerCase();
    if (!["md", "markdown", "siyuan", ""].includes(srcType)) continue;
    const content = file.content || "";
    if (!content) continue;

    let noteHasMissing = false;
    const mask = computeMarkdownCodeMask(content);

    for (const m of scanMarkdownImageSyntax(content, mask)) {
      const parsed = parseMarkdownImageDestination(m.inner);
      if (!parsed || !parsed.dest || isRemoteOrInlineAssetUrl(parsed.dest)) continue;
      const resolved = resolveLocalAssetFromMap(parsed.dest, file.imageMap, file.name);
      if (resolved === parsed.dest) {
        noteHasMissing = true;
        recordMissing(parsed.dest);
      }
    }

    if (content.includes("![[")) {
      const wikiRe = /!\[\[([^[\]\r\n]+?)\]\]/g;
      for (let m = wikiRe.exec(content); m; m = wikiRe.exec(content)) {
        if (mask[m.index]) continue;
        const target = m[1].split("|", 1)[0].split("#", 1)[0].trim();
        if (!target || /\.(?:md|markdown)$/i.test(target)) continue;
        const resolved = resolveLocalAssetFromMap(target, file.imageMap, file.name);
        if (resolved === target) {
          noteHasMissing = true;
          recordMissing(target);
        }
      }
    }

    if (/<img\b/i.test(content)) {
      const imgRe = /<img\b[^>]*\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi;
      for (let m = imgRe.exec(content); m; m = imgRe.exec(content)) {
        if (mask[m.index]) continue;
        const imgSrc = (m[1] ?? m[2] ?? m[3] ?? "").trim();
        if (!imgSrc || isRemoteOrInlineAssetUrl(imgSrc)) continue;
        const resolved = resolveLocalAssetFromMap(imgSrc, file.imageMap, file.name);
        if (resolved === imgSrc) {
          noteHasMissing = true;
          recordMissing(imgSrc);
        }
      }
    }

    if (noteHasMissing) affectedNotes += 1;
  }

  return { unresolvedCount, affectedNotes, samplePaths };
}

/**
 * 递归展开拖拽进来的文件与文件夹（基于 webkitGetAsEntry），
 * 并保留相对路径到 File.webkitRelativePath，确保同目录/子目录图片能随 Markdown 一起导入。
 */
export async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items || []);
  const entries = items
    .map((item) => {
      const withEntry = item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null };
      return typeof withEntry.webkitGetAsEntry === "function" ? withEntry.webkitGetAsEntry() : null;
    })
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0 || !entries.some((entry) => entry.isDirectory)) {
    return Array.from(dataTransfer.files || []);
  }

  const collected: File[] = [];
  const attachRelativePath = (file: File, relPath: string): File => {
    const clean = relPath.replace(/^\/+/, "");
    if (!clean || (file as any).webkitRelativePath) return file;
    try {
      Object.defineProperty(file, "webkitRelativePath", {
        value: clean,
        configurable: true,
      });
    } catch {
      // 只读环境忽略
    }
    return file;
  };

  const readFileEntry = (entry: FileSystemFileEntry, prefix: string): Promise<void> =>
    new Promise((resolve) => {
      entry.file(
        (file) => {
          collected.push(attachRelativePath(file, prefix ? `${prefix}/${file.name}` : file.name));
          resolve();
        },
        () => resolve(),
      );
    });

  const readAllDirectoryEntries = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> =>
    new Promise((resolve) => {
      const all: FileSystemEntry[] = [];
      const pump = () => {
        reader.readEntries(
          (batch) => {
            if (!batch || batch.length === 0) {
              resolve(all);
              return;
            }
            all.push(...batch);
            pump();
          },
          () => resolve(all),
        );
      };
      pump();
    });

  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.name === "__MACOSX" || entry.name.startsWith(".")) return;
    if (entry.isFile) {
      await readFileEntry(entry as FileSystemFileEntry, prefix);
      return;
    }
    if (entry.isDirectory) {
      const dir = entry as FileSystemDirectoryEntry;
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      const children = await readAllDirectoryEntries(dir.createReader());
      for (const child of children) {
        await walk(child, nextPrefix);
      }
    }
  };

  for (const entry of entries) {
    await walk(entry, "");
  }

  return collected.length > 0 ? collected : Array.from(dataTransfer.files || []);
}
