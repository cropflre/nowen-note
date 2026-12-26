import type { DiagramAttachment } from "@/types";
import { DIAGRAM_FONT_FAMILY, escapeXml } from "./svg";
import { estimateCharWidth, estimateTextWidth } from "./text";

/** 脑图节点和流程图节点的附件：读取、增删，以及快照里“回形针 + 文件名”那一行。 */

export const MAX_ATTACHMENTS_PER_NODE = 10;
export const ATTACHMENT_ROW_HEIGHT = 16;

const CAPTION_FONT_SIZE = 11;
const CLIP_WIDTH = 14;
const PAPERCLIP_PATH = "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48";

type RawAttachment = Partial<Record<keyof DiagramAttachment, unknown>> | null | undefined;

function toList(raw: unknown): RawAttachment[] {
  return Array.isArray(raw) ? raw : [];
}

/** 图数据可能来自导入或外部工具：没有编号或名字的条目不显示，同一个文件只算一次。 */
export function resolveNodeAttachments(raw: unknown): DiagramAttachment[] {
  const files = new Map<string, DiagramAttachment>();
  for (const item of toList(raw)) {
    if (typeof item?.id !== "string" || !item.id || typeof item.name !== "string" || !item.name || files.has(item.id)) continue;
    files.set(item.id, {
      id: item.id,
      ...(typeof item.noteKey === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(item.noteKey) ? { noteKey: item.noteKey } : {}),
      ...(typeof item.previewWidth === "number" && Number.isFinite(item.previewWidth)
        ? { previewWidth: Math.max(80, Math.min(400, Math.round(item.previewWidth))), previewHidden: item.previewHidden === true }
        : {}),
      name: item.name,
      mimeType: typeof item.mimeType === "string" ? item.mimeType : "",
      size: typeof item.size === "number" && Number.isFinite(item.size) ? item.size : 0,
    });
  }
  return Array.from(files.values());
}

/** 快照只用文件名；公开页面拿到的数据里也只有名字，没有编号。 */
export function getAttachmentNames(raw: unknown): string[] {
  return toList(raw).flatMap((item) => typeof item?.name === "string" && item.name ? [item.name] : []);
}

/** 已经有的文件不重复加，数量到上限时返回 null。看不懂的条目原样保留。 */
export function addNodeAttachment(raw: unknown, attachment: DiagramAttachment): DiagramAttachment[] | null {
  const current = toList(raw) as DiagramAttachment[];
  if (current.some((item) => item?.id === attachment.id)) return current;
  return resolveNodeAttachments(current).length >= MAX_ATTACHMENTS_PER_NODE ? null : [...current, attachment];
}

export function removeNodeAttachment(raw: unknown, id: string): DiagramAttachment[] | undefined {
  const rest = (toList(raw) as DiagramAttachment[]).filter((item) => item?.id !== id);
  return rest.length > 0 ? rest : undefined;
}

/** 截短文件名时保留扩展名，还看得出是什么文件。 */
function fitFileName(name: string, maxWidth: number): string {
  if (estimateTextWidth(name, CAPTION_FONT_SIZE) <= maxWidth) return name;
  const tail = `…${/\.([^.\s]{1,8})$/.exec(name)?.[1] ?? ""}`;
  let head = "";
  let width = estimateTextWidth(tail, CAPTION_FONT_SIZE);
  for (const char of name) {
    width += estimateCharWidth(char, CAPTION_FONT_SIZE);
    if (width > maxWidth) break;
    head += char;
  }
  return head ? head + tail : "";
}

/** 第一个文件名，多个时后面加数量。 */
export function formatAttachmentCaption(names: string[], maxWidth: number): string {
  const count = names.length > 1 ? `+${names.length - 1}` : "";
  const reserved = count ? estimateTextWidth(` ${count}`, CAPTION_FONT_SIZE) : 0;
  return [fitFileName(names[0] ?? "", maxWidth - reserved), count].filter(Boolean).join(" ");
}

export interface AttachmentCaption {
  text: string;
  /** 连同回形针的总宽。 */
  width: number;
}

export function layoutAttachmentCaption(names: string[], maxWidth: number): AttachmentCaption {
  const text = formatAttachmentCaption(names, maxWidth - CLIP_WIDTH);
  return { text, width: CLIP_WIDTH + Math.ceil(estimateTextWidth(text, CAPTION_FONT_SIZE)) };
}

/** x、y 是这一行的左上角。画布、快照和导出共用。 */
export function renderAttachmentCaption(caption: AttachmentCaption, position: { x: number; y: number }, color: string): string {
  const { x, y } = position;
  return `<g data-diagram-attachments="true" opacity="0.8"><path d="${PAPERCLIP_PATH}" transform="translate(${x} ${y + 2}) scale(0.46)" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
    + `<text x="${x + CLIP_WIDTH}" y="${y + 11.5}" font-family="${DIAGRAM_FONT_FAMILY}" font-size="${CAPTION_FONT_SIZE}" fill="${color}">${escapeXml(caption.text)}</text></g>`;
}
