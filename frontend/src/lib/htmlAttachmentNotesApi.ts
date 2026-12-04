import { api, resolveAttachmentUrl } from "@/lib/api";
import { decodeHtmlAttachmentBytes } from "@/lib/attachmentHtmlPreview";
import { convertHtmlToTiptapNote, type ConvertedHtmlAttachment } from "@/lib/htmlAttachmentNote";

export type HtmlAttachmentPlacement = "notebook-root" | "child" | "folder";
export type HtmlAttachmentReplaceMode = "card" | "link" | "keep";

export interface HtmlAttachmentConvertItem {
  attachmentId: string;
  title: string;
  content: string;
  contentText: string;
}

export interface HtmlAttachmentConvertRequest {
  sourceNoteId: string;
  sourceVersion?: number;
  placement: HtmlAttachmentPlacement;
  targetParentId?: string | null;
  replaceMode: HtmlAttachmentReplaceMode;
  items: HtmlAttachmentConvertItem[];
}

export interface HtmlAttachmentCreatedNote {
  attachmentId: string;
  noteId: string;
  title: string;
  treeNodeId: string;
  treeParentId: string | null;
  replacedLinks: number;
  version: number;
  updatedAt: string;
  contentText: string;
  notebookId: string | null;
  workspaceId: string | null;
}

export interface HtmlAttachmentConvertResponse {
  source: {
    id: string;
    title: string;
    version: number;
    updatedAt: string;
    contentText: string;
    contentFormat: string;
    changed: boolean;
  };
  created: HtmlAttachmentCreatedNote[];
}

/** 下载 HTML 附件并在本地转换为 tiptap-json（编码探测、清洗、正文提取都在浏览器内完成）。 */
export async function loadHtmlAttachmentAsNote(attachmentId: string, fallbackFilename = ""): Promise<ConvertedHtmlAttachment> {
  const detail = await api.files.get(attachmentId);
  const response = await fetch(resolveAttachmentUrl(detail.url));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { text } = decodeHtmlAttachmentBytes(
    await response.arrayBuffer(),
    response.headers.get("Content-Type") || detail.mimeType,
  );
  return convertHtmlToTiptapNote(text, { filename: detail.filename || fallbackFilename });
}

// 单个请求控制在几 MB 以内，避免大批量公众号图片把一次写入拖过请求超时。
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_CHUNK_ITEMS = 10;

export function chunkHtmlAttachmentItems(items: HtmlAttachmentConvertItem[]): HtmlAttachmentConvertItem[][] {
  const chunks: HtmlAttachmentConvertItem[][] = [];
  let current: HtmlAttachmentConvertItem[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = item.content.length + item.contentText.length + item.title.length;
    if (current.length > 0 && (current.length >= MAX_CHUNK_ITEMS || bytes + size > MAX_CHUNK_BYTES)) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export interface HtmlAttachmentBatchResult {
  source: HtmlAttachmentConvertResponse["source"] | null;
  created: HtmlAttachmentCreatedNote[];
  /** 部分批次失败时的错误；已完成的批次不会回滚。 */
  error: unknown;
}

/** 分批提交；每批的 sourceVersion 承接上一批返回的版本，任一批失败即停止。 */
export async function submitHtmlAttachmentConversion(
  base: Omit<HtmlAttachmentConvertRequest, "items">,
  items: HtmlAttachmentConvertItem[],
  onProgress?: (done: number) => void,
): Promise<HtmlAttachmentBatchResult> {
  const created: HtmlAttachmentCreatedNote[] = [];
  let source: HtmlAttachmentConvertResponse["source"] | null = null;
  let version = base.sourceVersion;
  for (const chunk of chunkHtmlAttachmentItems(items)) {
    try {
      const response = await api.convertHtmlAttachmentsToNotes({ ...base, sourceVersion: version, items: chunk });
      created.push(...response.created);
      source = response.source;
      version = response.source.version;
      onProgress?.(created.length);
    } catch (error) {
      return { source, created, error };
    }
  }
  return { source, created, error: null };
}
