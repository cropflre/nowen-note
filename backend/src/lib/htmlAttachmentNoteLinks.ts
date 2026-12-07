/**
 * HTML 附件转笔记后，改写源笔记里指向这些附件的链接。
 *
 * - card：独占一段（或一个只含该链接的列表项）的附件链接换成 `blockEmbed(note:<id>)` 摘要卡片；
 *   与正文混排的链接降级为行内笔记链接。卡片只放进确认接受块节点的容器，避免写出不合 schema 的正文。
 * - link：全部换成自动标题的行内笔记链接。
 *
 * 纯函数：不读写数据库，不改动未选中的附件链接。
 */

export type AttachmentLinkReplaceMode = "card" | "link";

export interface AttachmentNoteTarget {
  noteId: string;
  title: string;
}

export interface AttachmentLinkRewriteResult<T> {
  value: T;
  /** attachmentId → 被替换的次数 */
  replaced: Map<string, number>;
}

const ATTACHMENT_HREF_RE =
  /^(?:https?:\/\/[^/\s]+)?\/api\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[/?#]|$)/i;
const NOTE_LINK_REL = "noopener noreferrer nofollow nowen-title-auto";
const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);
const ITEM_TYPES = new Set(["listItem", "taskItem"]);
// 只有这些容器的 content 表达式是 block+，可以安全放入 blockEmbed 卡片。
const CARD_CONTAINERS = new Set(["doc", "blockquote", "tableCell", "tableHeader"]);
const MARKDOWN_LINK_RE = /(!?)\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

export function attachmentIdFromHref(href: unknown): string | null {
  if (typeof href !== "string") return null;
  return href.trim().match(ATTACHMENT_HREF_RE)?.[1]?.toLowerCase() || null;
}

interface RewriteContext {
  targets: Map<string, AttachmentNoteTarget>;
  mode: AttachmentLinkReplaceMode;
  replaced: Map<string, number>;
}

function count(ctx: RewriteContext, attachmentId: string): void {
  ctx.replaced.set(attachmentId, (ctx.replaced.get(attachmentId) || 0) + 1);
}

function linkMark(node: any): any {
  return Array.isArray(node?.marks) ? node.marks.find((mark: any) => mark?.type === "link") : null;
}

function targetIdOf(node: any, ctx: RewriteContext): string | null {
  if (node?.type !== "text") return null;
  const id = attachmentIdFromHref(linkMark(node)?.attrs?.href);
  return id && ctx.targets.has(id) ? id : null;
}

function cardNode(target: AttachmentNoteTarget): Record<string, unknown> {
  return { type: "blockEmbed", attrs: { href: `note:${target.noteId}` } };
}

function noteLinkTextNode(node: any, target: AttachmentNoteTarget): Record<string, unknown> {
  return {
    ...node,
    text: target.title,
    marks: node.marks.map((mark: any) => (
      mark?.type === "link"
        ? { type: "link", attrs: { href: `note:${target.noteId}`, target: null, rel: NOTE_LINK_REL } }
        : mark
    )),
  };
}

function replaceInlineRuns(content: any[], ctx: RewriteContext): any[] | null {
  const out: any[] = [];
  let changed = false;
  for (let index = 0; index < content.length; index += 1) {
    const node = content[index];
    const id = targetIdOf(node, ctx);
    if (!id) {
      out.push(node);
      continue;
    }
    // 同一个附件链接可能被加粗等 mark 拆成多个相邻文本节点，合并成一个笔记链接。
    while (index + 1 < content.length && targetIdOf(content[index + 1], ctx) === id) index += 1;
    out.push(noteLinkTextNode(node, ctx.targets.get(id)!));
    count(ctx, id);
    changed = true;
  }
  return changed ? out : null;
}

/** 段落只由目标附件链接、空白文本和换行组成时，返回其中的附件 ID（按顺序）。 */
function standaloneTargetIds(node: any, ctx: RewriteContext): string[] | null {
  if (node?.type !== "paragraph" || !Array.isArray(node.content) || node.content.length === 0) return null;
  const ids: string[] = [];
  let previous: string | null = null;
  for (const child of node.content) {
    const id = targetIdOf(child, ctx);
    if (id) {
      if (id !== previous) ids.push(id);
      previous = id;
      continue;
    }
    previous = null;
    if (child?.type === "hardBreak") continue;
    if (child?.type === "text" && !linkMark(child) && !String(child.text || "").trim()) continue;
    return null;
  }
  return ids.length > 0 ? ids : null;
}

function pushCards(out: any[], ids: string[], ctx: RewriteContext): void {
  for (const id of ids) {
    out.push(cardNode(ctx.targets.get(id)!));
    count(ctx, id);
  }
}

/** 把只含目标附件链接的列表项抽成卡片，其余列表项按原顺序拆成多段列表（有序列表续号）。 */
function splitListAroundCards(list: any, ctx: RewriteContext): any[] | null {
  const items: any[] = Array.isArray(list.content) ? list.content : [];
  const cardIds = items.map((item) => (
    ITEM_TYPES.has(item?.type) && Array.isArray(item.content) && item.content.length === 1
      ? standaloneTargetIds(item.content[0], ctx)
      : null
  ));
  if (!cardIds.some(Boolean)) return null;

  const start = list.type === "orderedList" ? Number(list.attrs?.start ?? 1) || 1 : 1;
  const out: any[] = [];
  let segment: any[] = [];
  let segmentStart = 0;
  const flush = () => {
    if (segment.length === 0) return;
    const attrs = list.type === "orderedList" ? { ...(list.attrs || {}), start: start + segmentStart } : list.attrs;
    out.push({ ...list, ...(attrs ? { attrs } : {}), content: segment.map((item) => rewriteNode(item, ctx)) });
    segment = [];
  };
  items.forEach((item, index) => {
    const ids = cardIds[index];
    if (!ids) {
      if (segment.length === 0) segmentStart = index;
      segment.push(item);
      return;
    }
    flush();
    pushCards(out, ids, ctx);
  });
  flush();
  return out;
}

function rewriteBlocks(blocks: any[], parentType: string, ctx: RewriteContext): any[] | null {
  const canHostCards = ctx.mode === "card" && CARD_CONTAINERS.has(parentType);
  const out: any[] = [];
  let changed = false;
  for (const block of blocks) {
    if (canHostCards) {
      const ids = standaloneTargetIds(block, ctx);
      if (ids) {
        pushCards(out, ids, ctx);
        changed = true;
        continue;
      }
      if (LIST_TYPES.has(block?.type)) {
        const split = splitListAroundCards(block, ctx);
        if (split) {
          out.push(...split);
          changed = true;
          continue;
        }
      }
    }
    const next = rewriteNode(block, ctx);
    if (next !== block) changed = true;
    out.push(next);
  }
  return changed ? out : null;
}

function rewriteNode(node: any, ctx: RewriteContext): any {
  if (!node || typeof node !== "object" || !Array.isArray(node.content)) return node;
  const next = node.content.some((child: any) => child?.type === "text")
    ? replaceInlineRuns(node.content, ctx)
    : rewriteBlocks(node.content, String(node.type || ""), ctx);
  return next ? { ...node, content: next } : node;
}

export function rewriteTiptapAttachmentLinks(
  doc: Record<string, unknown>,
  targets: Map<string, AttachmentNoteTarget>,
  mode: AttachmentLinkReplaceMode,
): AttachmentLinkRewriteResult<Record<string, unknown>> {
  const ctx: RewriteContext = { targets, mode, replaced: new Map() };
  return { value: rewriteNode(doc, ctx), replaced: ctx.replaced };
}

function markdownCard(target: AttachmentNoteTarget): string {
  return `![[note:${target.noteId}]]`;
}

function markdownLink(target: AttachmentNoteTarget): string {
  return `[[note:${target.noteId}]]`;
}

export function rewriteMarkdownAttachmentLinks(
  markdown: string,
  targets: Map<string, AttachmentNoteTarget>,
  mode: AttachmentLinkReplaceMode,
): AttachmentLinkRewriteResult<string> {
  const replaced = new Map<string, number>();
  const bump = (id: string) => replaced.set(id, (replaced.get(id) || 0) + 1);
  const targetId = (prefix: string, href: string) => {
    if (prefix) return null;
    const id = attachmentIdFromHref(href);
    return id && targets.has(id) ? id : null;
  };

  const out: string[] = [];
  let fence: string | null = null;
  let blankBeforeNext = false;
  const push = (line: string) => {
    if (blankBeforeNext && line.trim() && out.length > 0 && out[out.length - 1].trim()) out.push("");
    blankBeforeNext = false;
    out.push(line);
  };

  for (const line of markdown.split("\n")) {
    const fenceMatch = line.match(/^\s{0,3}(```|~~~)/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fenceMatch[1] === fence) fence = null;
      push(line);
      continue;
    }
    if (fence) {
      push(line);
      continue;
    }

    if (mode === "card") {
      // 顶层独占一行（允许列表标记）的附件链接换成卡片；缩进或引用中的保持行内链接。
      const body = line.replace(/^ {0,3}(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "").replace(/^ {0,3}(?=\S)/, "");
      const ids: string[] = [];
      const rest = body.replace(MARKDOWN_LINK_RE, (match, prefix: string, _label: string, href: string) => {
        const id = targetId(prefix, href);
        if (!id) return match;
        ids.push(id);
        return "";
      });
      if (ids.length > 0 && !rest.trim() && !/^\s{4,}|^\s*>/.test(line)) {
        if (out.length > 0 && out[out.length - 1].trim()) out.push("");
        ids.forEach((id, index) => {
          if (index > 0) out.push("");
          out.push(markdownCard(targets.get(id)!));
          bump(id);
        });
        blankBeforeNext = true;
        continue;
      }
    }

    push(line.replace(MARKDOWN_LINK_RE, (match, prefix: string, _label: string, href: string) => {
      const id = targetId(prefix, href);
      if (!id) return match;
      bump(id);
      return markdownLink(targets.get(id)!);
    }));
  }
  return { value: out.join("\n"), replaced };
}
