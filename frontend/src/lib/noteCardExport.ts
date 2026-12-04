import i18n from "i18next";
import { api } from "@/lib/api";

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// 只匹配整篇笔记的摘要卡片（note:<uuid>，不带 #blk:），块引用和思维导图另有处理。
const NOTE_CARD_RE = new RegExp(
  `<div\\b[^>]*?data-nowen-block-embed=(["'])note:(${ID})\\1[^>]*>[\\s\\S]*?<\\/div>`,
  "gi",
);
const MAX_EXPORT_CARDS = 200;
const MAX_CONCURRENCY = 4;

export type NoteCardExportLoader = (href: string) => Promise<{ note?: { title?: string; excerpt?: string } | null } | null>;

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderCard(title: string, excerpt: string): string {
  const style = "margin:12px 0;padding:10px 12px;border:1px solid #d0d7de;border-radius:10px";
  const body = excerpt ? `<p style="margin:4px 0 0;color:#57606a;font-size:0.9em">${escapeHtml(excerpt)}</p>` : "";
  return `<div style="${style}"><strong>${escapeHtml(title)}</strong>${body}</div>`;
}

/**
 * 打印/PDF/图片导出时把摘要卡片冻结为「标题 + 摘要」静态块，不把 note:<uuid> 写进产物。
 * 同一笔记只请求一次；无权访问或加载失败时降级为「关联笔记」文字。
 */
export async function hydrateNoteCardEmbedsForExport(
  html: string,
  loader: NoteCardExportLoader = (href) => api.resolveNoteLink(href),
): Promise<string> {
  if (!html || !/data-nowen-block-embed=["']note:[0-9a-f-]{36}["']/i.test(html)) return html;

  const ids: string[] = [];
  for (const match of html.matchAll(NOTE_CARD_RE)) {
    const id = match[2].toLowerCase();
    if (!ids.includes(id)) ids.push(id);
    if (ids.length >= MAX_EXPORT_CARDS) break;
  }

  const rendered = new Map<string, string>();
  let cursor = 0;
  async function worker() {
    while (cursor < ids.length) {
      const id = ids[cursor++];
      try {
        const data = await loader(`note:${id}`);
        const title = String(data?.note?.title || "").trim();
        if (title) rendered.set(id, renderCard(title, String(data?.note?.excerpt || "").trim()));
      } catch {
        // 降级为占位文字
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONCURRENCY, Math.max(1, ids.length)) }, () => worker()),
  );

  const fallback = `<p>${escapeHtml(i18n.t("noteSummaryCard.exportLabel"))}</p>`;
  return html.replace(NOTE_CARD_RE, (_full, _quote, rawId: string) => rendered.get(rawId.toLowerCase()) || fallback);
}
