const ATTACHMENT_SRC_RE =
  /^(?:https?:\/\/[^/\s]+)?\/api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[/?#]|$)/i;
const MARKDOWN_IMAGE_RE = /!\[[^\]\n]*\]\(\s*<?([^)\s>]+)/g;

/** 附件图片归一成持久地址（去掉签名参数），远程图片原样返回；其他来源（data:、相对路径）不做封面。 */
function normalizeCoverSource(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const source = raw.trim();
  const attachment = source.match(ATTACHMENT_SRC_RE);
  if (attachment) return `/api/attachments/${attachment[1].toLowerCase()}`;
  return /^https?:\/\//i.test(source) ? source : null;
}

function firstTiptapImage(node: any): string | null {
  if (!node || typeof node !== "object") return null;
  if (node.type === "image") {
    const source = normalizeCoverSource(node.attrs?.src);
    if (source) return source;
  }
  if (!Array.isArray(node.content)) return null;
  for (const child of node.content) {
    const source = firstTiptapImage(child);
    if (source) return source;
  }
  return null;
}

/** 摘要卡片封面：正文里第一张可展示的图片。 */
export function findNoteCoverImage(content: string | null | undefined, contentFormat: string): string | null {
  if (!content) return null;
  if (contentFormat === "tiptap-json") {
    try {
      return firstTiptapImage(JSON.parse(content));
    } catch {
      return null;
    }
  }
  if (contentFormat === "markdown") {
    for (const match of content.matchAll(MARKDOWN_IMAGE_RE)) {
      const source = normalizeCoverSource(match[1]);
      if (source) return source;
    }
  }
  return null;
}
